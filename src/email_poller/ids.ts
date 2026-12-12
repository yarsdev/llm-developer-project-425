import { createHash } from "node:crypto";

/**
 * Deterministic UUID-shaped id. Re-processing the same incoming email
 * (e.g. after an SMTP failure) writes to the same `messages` row because the
 * table is UPSERTed by `(user_id, id)`.
 */
export function stableUuid(seed: string): string {
  const hex = createHash("sha256").update(seed).digest("hex");
  const variant = ((parseInt(hex.charAt(16), 16) & 0x3) | 0x8).toString(16);
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `5${hex.slice(13, 16)}`,
    `${variant}${hex.slice(17, 20)}`,
    hex.slice(20, 32),
  ].join("-");
}

/**
 * Message ids are derived from the original `Message-ID` so a retry of the
 * same email overwrites its previous `user`/`agent` rows instead of
 * duplicating them. Emails without `Message-ID` fall back to the seed suffix.
 */
export function stableMessageId(
  messageId: string | undefined,
  userId: string,
  role: "user" | "agent",
  fallbackSeed: string,
): string {
  const source = messageId?.trim() || fallbackSeed;
  return stableUuid(`${userId}\u0000${source}\u0000${role}`);
}
