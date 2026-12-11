import nodemailer from "nodemailer";
import { requireEnv } from "../shared/env";
import { ConfigError, ValidationError } from "../shared/errors";
import { jsonResponse, readJsonBody } from "../shared/http";
import { requireString } from "../shared/validation";

type Input = {
  subject?: unknown;
  text?: unknown;
};

/**
 * The operator address comes from the function environment, not from the
 * request body: the workflow must not be able to pick an arbitrary recipient.
 */
async function sendMail(input: Input) {
  const subject = requireString(input.subject, "subject");
  const text = requireString(input.text, "text");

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
    const body = readJsonBody(event);
    // `to` is intentionally ignored even if the caller sends it.
    const result = await sendMail({
      subject: body.subject,
      text: body.text,
    });
    console.log("email-sender: sent", { messageId: result.messageId });
    return jsonResponse(200, result);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error("email-sender error:", message);

    if (error instanceof ValidationError) {
      return jsonResponse(400, { ok: false, error: message });
    }
    if (error instanceof ConfigError) {
      return jsonResponse(500, { ok: false, error: message });
    }
    // SMTP/network failures are transient from the workflow's point of view.
    return jsonResponse(502, { ok: false, error: message });
  }
};

module.exports.handle = handle;
