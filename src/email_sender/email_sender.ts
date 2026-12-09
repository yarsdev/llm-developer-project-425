import nodemailer from "nodemailer";

type Input = {
  to?: unknown;
  subject?: unknown;
  text?: unknown;
};

type HttpEvent = {
  httpMethod?: unknown;
  body?: unknown;
  isBase64Encoded?: unknown;
};

function readBody(event: unknown): Record<string, unknown> {
  if (!event || typeof event !== "object") return {};
  const e = event as HttpEvent;

  if (typeof e.body === "string") {
    const raw = e.isBase64Encoded === true ? Buffer.from(e.body, "base64").toString("utf8") : e.body;
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  }

  return event as Record<string, unknown>;
}

function requireEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is required`);
  return value;
}

function asNonEmptyString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`Field "${field}" is required`);
  }
  return value.trim();
}

function json(statusCode: number, body: unknown) {
  return {
    statusCode,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  };
}

async function sendMail(input: Input) {
  const to = asNonEmptyString(input.to, "to");
  const subject = asNonEmptyString(input.subject, "subject");
  const text = asNonEmptyString(input.text, "text");

  const host = requireEnv("SMTP_HOST");
  const port = Number(process.env.SMTP_PORT ?? "465");
  const user = requireEnv("SMTP_USER");
  const pass = requireEnv("SMTP_PASSWORD");
  const from = process.env.SMTP_FROM?.trim() || user;
  const secure = process.env.SMTP_SECURE?.trim() === "true" || port === 465;

  const transporter = nodemailer.createTransport({
    host,
    port,
    secure,
    auth: { user, pass },
  });

  const info = await transporter.sendMail({ from, to, subject, text });
  return { ok: true, messageId: info.messageId, to };
}

const handle = async (event: unknown) => {
  try {
    const body = readBody(event);
    const result = await sendMail({
      to: body.to,
      subject: body.subject,
      text: body.text,
    });
    console.log("email-sender: sent", { to: result.to, messageId: result.messageId });
    return json(200, result);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error("email-sender error:", message);
    const isValidation =
      message.includes("is required") || message.includes("Field ");
    return json(isValidation ? 400 : 502, { ok: false, error: message });
  }
};

module.exports.handle = handle;
