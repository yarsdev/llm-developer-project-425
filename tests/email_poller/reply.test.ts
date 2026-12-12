import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { HeaderValue, ParsedMail } from "mailparser";
import { stableMessageId, stableUuid } from "../../src/email_poller/ids";
import {
  buildReply,
  buildReplySubject,
  buildReplyText,
  getReplyConfig,
  getSenderEmail,
  sendReply,
  shouldSendReply,
  type ReplyConfig,
  type ReplyMessage,
} from "../../src/email_poller/reply";
import { ConfigError } from "../../src/shared/errors";

const config: ReplyConfig = {
  host: "smtp.example.com",
  port: 465,
  secure: true,
  user: "helpdesk@example.com",
  password: "secret",
  from: "Help Desk <helpdesk@example.com>",
};

function makeMail(overrides: Partial<ParsedMail> = {}): ParsedMail {
  return {
    attachments: [],
    headers: new Map<string, HeaderValue>(),
    headerLines: [],
    from: {
      value: [{ name: "", address: "User@Example.COM" }],
      text: "User@Example.COM",
      html: "",
    },
    ...overrides,
  };
}

describe("getReplyConfig", () => {
  it("uses SMTP defaults and falls back to SMTP_USER for the sender", () => {
    const result = getReplyConfig({
      SMTP_HOST: "smtp.yandex.ru",
      SMTP_USER: "helpdesk@yandex.ru",
      SMTP_PASSWORD: "secret",
    } as NodeJS.ProcessEnv);

    assert.deepEqual(result, {
      host: "smtp.yandex.ru",
      port: 465,
      secure: true,
      user: "helpdesk@yandex.ru",
      password: "secret",
      from: "helpdesk@yandex.ru",
    });
  });

  it("prefers SMTP_FROM, then HELPDESK_MAILBOX", () => {
    const base = {
      SMTP_HOST: "smtp.yandex.ru",
      SMTP_USER: "helpdesk@yandex.ru",
      SMTP_PASSWORD: "secret",
    };

    assert.equal(
      getReplyConfig({
        ...base,
        SMTP_FROM: "support@yandex.ru",
        HELPDESK_MAILBOX: "box@yandex.ru",
      } as NodeJS.ProcessEnv).from,
      "support@yandex.ru",
    );
    assert.equal(
      getReplyConfig({
        ...base,
        HELPDESK_MAILBOX: "box@yandex.ru",
      } as NodeJS.ProcessEnv).from,
      "box@yandex.ru",
    );
  });

  it("honours SMTP_SECURE on non-standard ports", () => {
    const result = getReplyConfig({
      SMTP_HOST: "smtp.example.com",
      SMTP_PORT: "587",
      SMTP_SECURE: "false",
      SMTP_USER: "helpdesk@example.com",
      SMTP_PASSWORD: "secret",
    } as NodeJS.ProcessEnv);

    assert.equal(result.port, 587);
    assert.equal(result.secure, false);
  });

  it("rejects a missing configuration and invalid ports", () => {
    assert.throws(
      () => getReplyConfig({} as NodeJS.ProcessEnv),
      ConfigError,
    );
    assert.throws(
      () =>
        getReplyConfig({
          SMTP_HOST: "smtp.example.com",
          SMTP_PORT: "abc",
          SMTP_USER: "helpdesk@example.com",
          SMTP_PASSWORD: "secret",
        } as NodeJS.ProcessEnv),
      ConfigError,
    );
  });
});

describe("getSenderEmail", () => {
  it("returns the lowercased address from the From header", () => {
    assert.equal(getSenderEmail(makeMail()), "user@example.com");
  });

  it("fails when the sender is missing", () => {
    assert.throws(
      () =>
        getSenderEmail(
          makeMail({
            from: { value: [], text: "", html: "" },
          }),
        ),
      /Cannot determine sender email/,
    );
  });
});

describe("shouldSendReply", () => {
  it("replies to a regular user", () => {
    assert.equal(
      shouldSendReply(makeMail(), "user@example.com", ["helpdesk@example.com"]),
      true,
    );
  });

  it("does not reply to the help desk mailbox itself", () => {
    assert.equal(
      shouldSendReply(makeMail(), "helpdesk@example.com", [
        "HELPDESK@example.com",
      ]),
      false,
    );
  });

  it("does not reply to auto-submitted messages or delivery reports", () => {
    const autoSubmitted = makeMail({
      headers: new Map<string, HeaderValue>([
        ["auto-submitted", "auto-generated"],
      ]),
    });
    assert.equal(
      shouldSendReply(autoSubmitted, "user@example.com", []),
      false,
    );
    assert.equal(
      shouldSendReply(makeMail(), "mailer-daemon@example.com", []),
      false,
    );
  });

  it("does not reply to its own messages", () => {
    const ownReply = makeMail({
      headers: new Map<string, HeaderValue>([
        ["x-helpdesk-reply", "1"],
      ]),
    });
    assert.equal(shouldSendReply(ownReply, "user@example.com", []), false);
  });
});

describe("buildReplySubject", () => {
  it("adds Re: exactly once", () => {
    assert.equal(buildReplySubject("Принтер не печатает"), "Re: Принтер не печатает");
    assert.equal(buildReplySubject("Re: Принтер"), "Re: Принтер");
    assert.equal(buildReplySubject("RE: re: Принтер"), "Re: Принтер");
  });

  it("removes CR/LF to prevent header injection", () => {
    assert.equal(
      buildReplySubject("Тема\r\nBcc: attacker@example.com"),
      "Re: Тема Bcc: attacker@example.com",
    );
  });

  it("uses a fallback for an empty subject", () => {
    assert.equal(buildReplySubject(""), "Re: обращение в Help Desk");
    assert.equal(buildReplySubject(undefined), "Re: обращение в Help Desk");
  });
});

describe("buildReply", () => {
  it("keeps the thread and addresses the original sender", () => {
    const mail = makeMail({
      subject: "Re: Принтер",
      messageId: "<current@example.com>",
      references: "<root@example.com>",
    });

    assert.deepEqual(buildReply(mail, "Ответ", config), {
      from: config.from,
      to: "user@example.com",
      subject: "Re: Принтер",
      text: "Ответ",
      headers: { "X-HelpDesk-Reply": "1" },
      inReplyTo: "<current@example.com>",
      references: ["<root@example.com>", "<current@example.com>"],
    });
  });

  it("deduplicates references", () => {
    const mail = makeMail({
      messageId: "<current@example.com>",
      references: ["<current@example.com>"],
    });

    assert.deepEqual(buildReply(mail, "Ответ", config).references, [
      "<current@example.com>",
    ]);
  });
});

describe("buildReplyText", () => {
  it("appends the ticket id when the model omitted it", () => {
    assert.equal(
      buildReplyText("Заявка создана.", "ticket-1"),
      "Заявка создана.\n\nНомер заявки: ticket-1",
    );
  });

  it("does not duplicate a ticket id that is already present", () => {
    assert.equal(
      buildReplyText("Тикет ticket-1 создан.", "ticket-1"),
      "Тикет ticket-1 создан.",
    );
  });

  it("replaces an empty model answer with a fallback", () => {
    assert.equal(buildReplyText("   "), "Не удалось подготовить ответ. Пожалуйста, повторите вопрос или уточните детали.");
    assert.equal(buildReplyText("", "ticket-1"), "Заявка создана.\n\nНомер заявки: ticket-1");
  });
});

describe("sendReply", () => {
  it("passes the built message to the transport", async () => {
    const sent: ReplyMessage[] = [];
    const result = await sendReply(makeMail(), "Ответ", {
      config,
      transport: {
        sendMail: async (message) => {
          sent.push(message);
          return { messageId: "<reply@example.com>" } as never;
        },
      },
    });

    assert.equal(result.messageId, "<reply@example.com>");
    assert.equal(result.subject, "Re: обращение в Help Desk");
    assert.equal(sent.length, 1);
    assert.equal(sent[0]?.to, "user@example.com");
  });
});

describe("stable ids", () => {
  it("returns deterministic UUID-shaped ids", () => {
    const first = stableUuid("seed");
    const second = stableUuid("seed");
    assert.equal(first, second);
    assert.match(
      first,
      /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  });

  it("differs by role and message", () => {
    const user = stableMessageId("<mail@example.com>", "user@example.com", "user", "fallback");
    const agent = stableMessageId("<mail@example.com>", "user@example.com", "agent", "fallback");

    assert.notEqual(user, agent);
    assert.equal(
      user,
      stableMessageId("<mail@example.com>", "user@example.com", "user", "other"),
    );
  });
});
