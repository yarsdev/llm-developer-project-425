import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";
import { callAgent } from "../ai_studio/agent";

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

const pullUnread = async () => {
  const client = new ImapFlow({
    host: "imap.yandex.ru",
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
      messages.push({ uid: msg.uid, source: msg.source! });
    }

    // 2. Process and mark as read
    for (const { uid, source } of messages) {
      const mail = await simpleParser(source);
      const userText = [
        `От: ${mail.from?.text ?? "неизвестно"}`,
        `Тема: ${mail.subject ?? ""}`,
        "",
        mail.text ?? "",
      ].join("\n");

      if (process.env.AI_STUDIO_MODEL) {
        try {
          const result = await callAgent(userText);
          console.log("AI Studio text:", result.text);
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
        } catch (error) {
          console.error(
            "AI Studio error:",
            error instanceof Error ? error.message : String(error),
          );
        }
      } else {
        console.log(mail.from?.text, mail.subject, mail.text);
      }

      await client.messageFlagsAdd({ uid }, ["\\Seen"], { uid: true });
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
  } catch (err: any) {
    const info = {
      message: err.message,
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
