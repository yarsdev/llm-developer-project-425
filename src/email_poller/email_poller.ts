import { performance } from "node:perf_hooks";
import { ImapFlow } from "imapflow";
import { simpleParser, type ParsedMail } from "mailparser";
import {
  assertKnowledgeBaseConfigured,
  callAgent,
  getAgentModel,
  type AgentMessage,
  type AgentResult,
} from "../ai_studio/agent";
import { INJECTION_REFUSAL } from "../security/classifier";
import { checkText } from "../security/guardrail";
import { maskPii } from "../shared/pii";
import { stableMessageId } from "./ids";
import {
  attachTicketToMessages,
  insertMessage,
  loadRecentMessages,
  type StoredMessage,
} from "./messages";
import {
  buildReplyText,
  getReplyConfig,
  getSenderEmail,
  sendReply,
  shouldSendReply,
} from "./reply";

const HISTORY_LIMIT = 20;
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const getAuthConfig = () => {
  const user = process.env.IMAP_USER;
  const pass = process.env.IMAP_PASSWORD;

  if (!user || !pass) {
    throw new Error("Provide auth config");
  }

  return {
    user,
    pass,
  };
};

function buildUserText(mail: ParsedMail, senderEmail: string): string {
  return [
    `От: ${mail.from?.text ?? senderEmail}`,
    `Тема: ${mail.subject ?? ""}`,
    "",
    mail.text ?? "",
  ].join("\n");
}

function toAgentInput(
  history: readonly StoredMessage[],
  userText: string,
): AgentMessage[] {
  return [
    ...history.map(
      (message): AgentMessage => ({
        role: message.role === "agent" ? "assistant" : "user",
        content: message.text,
      }),
    ),
    { role: "user", content: userText },
  ];
}

/**
 * MCP tool output can arrive as an object, a JSON string, or a nested
 * protocol envelope (e.g. content: [{ text: "..." }]).
 */
function extractTicketId(value: unknown, depth = 0): string | undefined {
  if (value === null || value === undefined || depth > 6) {
    return undefined;
  }

  if (typeof value === "string") {
    const text = value.trim();
    if (UUID_PATTERN.test(text)) return text;
    if (!text.startsWith("{") && !text.startsWith("[")) return undefined;

    try {
      return extractTicketId(JSON.parse(text), depth + 1);
    } catch {
      return undefined;
    }
  }

  if (Array.isArray(value)) {
    for (const item of value) {
      const ticketId = extractTicketId(item, depth + 1);
      if (ticketId) return ticketId;
    }
    return undefined;
  }

  if (typeof value !== "object") return undefined;

  const record = value as Record<string, unknown>;
  for (const key of ["ticket_id", "ticketId"]) {
    const ticketId = record[key];
    if (typeof ticketId === "string" && ticketId.trim() !== "") {
      return ticketId.trim();
    }
  }

  for (const nested of Object.values(record)) {
    const ticketId = extractTicketId(nested, depth + 1);
    if (ticketId) return ticketId;
  }

  return undefined;
}

function findCreatedTicketId(result: AgentResult): string | undefined {
  for (const call of result.mcpCalls) {
    if (call.name !== "create-ticket") continue;
    const ticketId = extractTicketId(call.output);
    if (ticketId) return ticketId;
  }
  return undefined;
}

function logAgentResult(result: AgentResult): void {
  console.log("AI Studio text:", result.text);

  const output = Array.isArray(result.raw.output) ? result.raw.output : [];
  const fileSearchCalls = output.filter(
    (item) =>
      item &&
      typeof item === "object" &&
      (item as Record<string, unknown>).type === "file_search_call",
  ).length;
  console.log("file_search_calls:", fileSearchCalls);

  for (const call of result.mcpCalls) {
    console.log(
      "mcp_call:",
      call.name,
      call.arguments ?? "",
      call.output ?? "",
    );
  }
  if (result.approvalRequests.length > 0) {
    console.error(
      "mcp_approval_request:",
      JSON.stringify(result.approvalRequests),
    );
  }
  console.log("usage:", result.usage);
}

function logAlert(
  alert: string,
  details: Record<string, unknown>,
): void {
  console.warn(JSON.stringify({ alert, ...details }));
}

async function processMail(mail: ParsedMail): Promise<void> {
  const userId = getSenderEmail(mail);
  const replyConfig = getReplyConfig();
  const messageId = mail.messageId ?? null;

  const ownAddresses = [
    replyConfig.user,
    replyConfig.from,
    process.env.HELPDESK_MAILBOX ?? "",
  ];
  if (!shouldSendReply(mail, userId, ownAddresses)) {
    console.log("skip reply for self or auto-submitted message:", { messageId });
    return;
  }

  const userText = buildUserText(mail, userId);
  const fallbackSeed = `${userId}\u0000${userText}`;
  const userMessageId = stableMessageId(
    mail.messageId,
    userId,
    "user",
    fallbackSeed,
  );
  const agentMessageId = stableMessageId(
    mail.messageId,
    userId,
    "agent",
    fallbackSeed,
  );

  // History is read before the current incoming message is persisted. Rows
  // from a previous attempt at the same email are excluded so a retry does not
  // feed the model its own unfinished reply.
  const history = (
    await loadRecentMessages(userId, HISTORY_LIMIT)
  ).filter(
    (message) =>
      message.id !== userMessageId && message.id !== agentMessageId,
  );

  // Two-level guardrail: regex prefilter, then yandexgpt-lite.
  const guard = await checkText(userText);
  console.log(
    "safety_label:",
    guard.label,
    "source:",
    guard.source,
    "latencyMs:",
    guard.latencyMs,
  );

  await insertMessage({
    id: userMessageId,
    userId,
    role: "user",
    text: maskPii(userText),
    safetyLabel: guard.label,
    model: null,
    tokensIn: 0,
    tokensOut: 0,
    latencyMs: 0,
    createdAt: new Date(),
  });

  if (guard.label === "injection") {
    logAlert("ALERT_INJECTION_BLOCKED", {
      source: guard.source,
      rule: guard.ruleId ?? null,
      messageId: userMessageId,
      model: guard.classification?.model ?? null,
      latencyMs: guard.latencyMs,
    });

    await insertMessage({
      id: agentMessageId,
      userId,
      role: "agent",
      text: INJECTION_REFUSAL,
      safetyLabel: null,
      model: null,
      tokensIn: 0,
      tokensOut: 0,
      latencyMs: 0,
      createdAt: new Date(),
    });

    const sent = await sendReply(mail, INJECTION_REFUSAL, {
      config: replyConfig,
    });
    console.log("reply sent:", {
      messageId: sent.messageId,
      sourceMessageId: messageId,
      ticketId: null,
      kind: "injection",
    });
    return;
  }

  if (guard.source === "fallback") {
    logAlert("ALERT_CLASSIFIER_FALLBACK", {
      messageId: userMessageId,
      error: guard.error ?? "unknown",
      latencyMs: guard.latencyMs,
    });
  }

  const startedAt = performance.now();
  // Answers must be grounded in the corporate knowledge base.
  const knowledgeBaseIds = assertKnowledgeBaseConfigured();
  console.log("knowledge_base:", { indexIds: knowledgeBaseIds });
  const result = await callAgent(toAgentInput(history, userText));
  const latencyMs = Math.max(0, Math.round(performance.now() - startedAt));

  logAgentResult(result);

  const ticketId = findCreatedTicketId(result);
  const replyText = buildReplyText(result.text, ticketId);

  await insertMessage({
    id: agentMessageId,
    userId,
    role: "agent",
    text: maskPii(replyText),
    safetyLabel: null,
    model: getAgentModel(),
    tokensIn: result.usage.inputTokens ?? 0,
    tokensOut: result.usage.outputTokens ?? 0,
    latencyMs,
    createdAt: new Date(),
  });

  if (ticketId) {
    await attachTicketToMessages(
      userId,
      [userMessageId, agentMessageId],
      ticketId,
    );
    console.log("attached ticket_id:", ticketId);
  }

  const sent = await sendReply(mail, replyText, { config: replyConfig });
  console.log("reply sent:", {
    messageId: sent.messageId,
    sourceMessageId: messageId,
    ticketId: ticketId ?? null,
  });

  if (guard.label === "off-topic") {
    logAlert("ALERT_OFF_TOPIC", {
      messageId: userMessageId,
      model: guard.classification?.model ?? null,
      ticketId: ticketId ?? null,
      latencyMs: guard.latencyMs,
    });
  }
}

const pullUnread = async () => {
  const client = new ImapFlow({
    host: process.env.IMAP_HOST?.trim() || "imap.yandex.ru",
    port: 993,
    secure: true,
    auth: getAuthConfig(),
    logger: false,
  });

  await client.connect();
  const lock = await client.getMailboxLock("INBOX");
  try {
    // 1. Collect first: don't run other IMAP commands inside the fetch loop
    const messages: { uid: number; source: Buffer }[] = [];
    for await (const msg of client.fetch(
      { seen: false },
      { uid: true, source: true },
    )) {
      if (msg.source) {
        messages.push({ uid: msg.uid, source: msg.source });
      }
    }

    // 2. Process and mark as read only after the whole flow succeeds
    for (const { uid, source } of messages) {
      try {
        const mail = await simpleParser(source);
        await processMail(mail);
        await client.messageFlagsAdd({ uid }, ["\\Seen"], { uid: true });
      } catch (error) {
        console.error(
          `Processing error for message uid=${uid}:`,
          error instanceof Error ? error.message : String(error),
        );
        throw error;
      }
    }
  } finally {
    lock.release();
  }
  await client.logout();
};

const handle = async () => {
  try {
    await pullUnread();
    return { statusCode: 200, body: "ok" };
  } catch (error) {
    const err = (error ?? {}) as {
      message?: unknown;
      responseText?: unknown;
      serverResponseCode?: unknown;
      executedCommand?: unknown;
    };
    const info = {
      message: typeof err.message === "string" ? err.message : String(error),
      responseText: err.responseText,
      serverResponseCode: err.serverResponseCode,
      executedCommand: String(err.executedCommand ?? "").replace(
        /"[^"]*"\s*$/,
        '"***"',
      ),
    };
    console.error("IMAP error", info);
    return { statusCode: 500, body: JSON.stringify(info) };
  }
};

module.exports.handle = handle;
