import nodemailer, { type SentMessageInfo, type Transporter } from "nodemailer";
import type { ParsedMail } from "mailparser";
import { ConfigError } from "../shared/errors";
import { requireEnv } from "../shared/env";

export type ReplyConfig = {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  password: string;
  from: string;
};

export type ReplyMessage = {
  from: string;
  to: string;
  subject: string;
  text: string;
  inReplyTo?: string;
  references?: string[];
  headers?: Record<string, string>;
};

export type MailTransport = {
  sendMail(message: ReplyMessage): Promise<SentMessageInfo>;
};

const REPLY_MARKER_HEADER = "x-helpdesk-reply";
const DEFAULT_REPLY_SUBJECT = "Re: обращение в Help Desk";
const REPLY_PREFIX = /^\s*(re|fw|fwd|ответ)\s*:\s*/i;
const AUTO_REPLY_PRECEDENCE = new Set(["bulk", "auto_reply", "junk", "list"]);

export function getReplyConfig(
  source: NodeJS.ProcessEnv = process.env,
): ReplyConfig {
  const host = requireEnv("SMTP_HOST", source);
  const user = requireEnv("SMTP_USER", source);
  const password = requireEnv("SMTP_PASSWORD", source);

  const rawPort = source.SMTP_PORT?.trim() || "465";
  const port = Number(rawPort);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new ConfigError("SMTP_PORT must be a valid port number");
  }

  const secure =
    source.SMTP_SECURE?.trim().toLowerCase() === "true" || port === 465;
  const from =
    source.SMTP_FROM?.trim() || source.HELPDESK_MAILBOX?.trim() || user;

  return { host, port, secure, user, password, from };
}

export function getSenderEmail(mail: ParsedMail): string {
  const address = mail.from?.value.find((entry) => entry.address)?.address;
  if (!address?.trim()) {
    throw new Error("Cannot determine sender email");
  }
  return address.trim().toLowerCase();
}

function readHeader(mail: ParsedMail, name: string): string | undefined {
  const value = mail.headers.get(name);
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    const first = value.find((item) => typeof item === "string");
    return typeof first === "string" ? first : undefined;
  }
  return;
}

export function shouldSendReply(
  mail: ParsedMail,
  senderEmail: string,
  ownAddresses: readonly string[],
): boolean {
  const sender = senderEmail.trim().toLowerCase();
  if (!sender) return false;

  const own = new Set(
    ownAddresses
      .map((address) => address.trim().toLowerCase())
      .filter((address) => address.length > 0),
  );
  if (own.has(sender)) return false;

  const localPart = sender.split("@")[0] ?? "";
  if (localPart === "mailer-daemon" || localPart === "postmaster") {
    return false;
  }

  const autoSubmitted = readHeader(mail, "auto-submitted")?.toLowerCase();
  if (autoSubmitted && autoSubmitted !== "no") return false;

  // Our own replies carry this marker: replying to one would create a loop.
  if (readHeader(mail, REPLY_MARKER_HEADER)) return false;

  const precedence = readHeader(mail, "precedence")?.toLowerCase();
  if (precedence && AUTO_REPLY_PRECEDENCE.has(precedence)) return false;

  return true;
}

export function buildReplySubject(subject?: string): string {
  let base = subject ? subject.replace(/[\r\n]+/g, " ") : "";
  base = base.trim();

  while (REPLY_PREFIX.test(base)) {
    base = base.replace(REPLY_PREFIX, "").trim();
  }

  return base ? `Re: ${base}` : DEFAULT_REPLY_SUBJECT;
}

export function buildReplyText(text: string, ticketId?: string | null): string {
  const base =
    text.trim() ||
    (ticketId
      ? "Заявка создана."
      : "Не удалось подготовить ответ. Пожалуйста, повторите вопрос или уточните детали.");

  if (!ticketId || base.includes(ticketId)) {
    return base;
  }

  return `${base}\n\nНомер заявки: ${ticketId}`;
}

function normalizeReferences(value: string | string[] | undefined): string[] {
  if (!value) return [];
  const items = Array.isArray(value) ? value : [value];
  return items.map((item) => item.trim()).filter((item) => item.length > 0);
}

export function buildReply(
  mail: ParsedMail,
  text: string,
  config: ReplyConfig,
): ReplyMessage {
  const references = normalizeReferences(mail.references);
  if (mail.messageId && !references.includes(mail.messageId)) {
    references.push(mail.messageId);
  }

  return {
    from: config.from,
    to: getSenderEmail(mail),
    subject: buildReplySubject(mail.subject),
    text,
    headers: { "X-HelpDesk-Reply": "1" },
    ...(mail.messageId ? { inReplyTo: mail.messageId } : {}),
    ...(references.length > 0 ? { references } : {}),
  };
}

let cachedTransport: { key: string; transport: Transporter } | undefined;

function getTransport(config: ReplyConfig): Transporter {
  const key = [
    config.host,
    String(config.port),
    String(config.secure),
    config.user,
    config.password,
  ].join("\u0000");

  if (cachedTransport?.key !== key) {
    cachedTransport = {
      key,
      transport: nodemailer.createTransport({
        host: config.host,
        port: config.port,
        secure: config.secure,
        auth: { user: config.user, pass: config.password },
      }),
    };
  }

  return cachedTransport.transport;
}

export async function sendReply(
  mail: ParsedMail,
  text: string,
  options: { config?: ReplyConfig; transport?: MailTransport } = {},
): Promise<{ messageId: string | null; subject: string }> {
  const config = options.config ?? getReplyConfig();
  const transport = options.transport ?? getTransport(config);
  const message = buildReply(mail, text, config);
  const info = await transport.sendMail(message);

  return {
    messageId:
      typeof info.messageId === "string" && info.messageId.length > 0
        ? info.messageId
        : null,
    subject: message.subject,
  };
}
