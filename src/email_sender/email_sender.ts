import nodemailer from "nodemailer";

type Input = {
  subject?: unknown;
  text?: unknown;
};

type HttpEvent = {
  httpMethod?: unknown;
  body?: unknown;
  isBase64Encoded?: unknown;
};

class ValidationError extends Error {}

class ConfigError extends Error {}

function readBody(event: unknown): Record<string, unknown> {
  if (!event || typeof event !== "object") return {};
  const e = event as HttpEvent;

  if (typeof e.body === "string") {
    const raw =
      e.isBase64Encoded === true
        ? Buffer.from(e.body, "base64").toString("utf8")
        : e.body;
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object"
        ? (parsed as Record<string, unknown>)
        : {};
    } catch {
      return {};
    }
  }

  return event as Record<string, unknown>;
}

function requireEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new ConfigError(`${name} is required`);
  return value;
}

function asNonEmptyString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new ValidationError(`Field "${field}" is required`);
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

/**
 * The operator address comes from the function environment, not from the
 * request body: the workflow must not be able to pick an arbitrary recipient.
 */
async function sendMail(input: Input) {
  const subject = asNonEmptyString(input.subject, "subject");
  const text = asNonEmptyString(input.text, "text");

  const to = requireEnv("OPERATOR_EMAIL");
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
  return { ok: true, messageId: info.messageId ?? null };
}

const handle = async (event: unknown) => {
  try {
    const body = readBody(event);
    // `to` is intentionally ignored even if the caller sends it.
    const result = await sendMail({
      subject: body.subject,
      text: body.text,
    });
    console.log("email-sender: sent", { messageId: result.messageId });
    return json(200, result);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error("email-sender error:", message);

    if (error instanceof ValidationError) {
      return json(400, { ok: false, error: message });
    }
    if (error instanceof ConfigError) {
      return json(500, { ok: false, error: message });
    }
    // SMTP/network failures are transient from the workflow's point of view.
    return json(502, { ok: false, error: message });
  }
};

module.exports.handle = handle;
