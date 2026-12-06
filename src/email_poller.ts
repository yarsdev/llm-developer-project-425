import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";

const getAuthConfig = () => {
  const user = process.env.MAIL_USER;
  const pass = process.env.MAIL_PASS;

  if (!user || !pass) {
    throw new Error("Provide auth config");
  }

  return {
    user,
    pass,
  };
};

module.exports.handler = async function () {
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
      console.log(mail.from?.text, mail.subject, mail.text);
      await client.messageFlagsAdd({ uid }, ["\\Seen"], { uid: true });
    }
  } finally {
    lock.release();
  }
  await client.logout();
};
