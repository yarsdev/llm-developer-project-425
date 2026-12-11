import { AUTO_TX, Types, TypedData, TypedValues } from "ydb-sdk";
import type { SafetyLabel } from "../security/classifier";
import { getYdbDriver, toOptionalUtf8 } from "../shared/ydb";

export type MessageRole = "user" | "agent";

export type StoredMessage = {
  id: string;
  role: MessageRole;
  text: string;
  safetyLabel: SafetyLabel | null;
};

export type NewMessage = {
  id: string;
  userId: string;
  role: MessageRole;
  text: string;
  safetyLabel: SafetyLabel | null;
  model: string | null;
  tokensIn: number;
  tokensOut: number;
  latencyMs: number;
  createdAt: Date;
};

type MessageDbRow = {
  id?: unknown;
  role?: unknown;
  text?: unknown;
  safety_label?: unknown;
};

function toSafetyLabel(value: unknown): SafetyLabel | null {
  return value === "safe" || value === "injection" || value === "off-topic"
    ? value
    : null;
}

const DEFAULT_HISTORY_LIMIT = 20;
const MAX_HISTORY_LIMIT = 100;

function normalizeLimit(limit: number): number {
  if (!Number.isFinite(limit)) return DEFAULT_HISTORY_LIMIT;
  return Math.max(1, Math.min(MAX_HISTORY_LIMIT, Math.trunc(limit)));
}

/**
 * Returns the latest messages for a user in chronological order (oldest first).
 * The table is keyed by (user_id, id); ordering by created_at is cheap for a
 * single user's conversation.
 */
export async function loadRecentMessages(
  userId: string,
  limit = DEFAULT_HISTORY_LIMIT,
): Promise<StoredMessage[]> {
  const safeLimit = normalizeLimit(limit);
  const driver = await getYdbDriver();

  return driver.tableClient.withSession(async (session) => {
    const query = `
      DECLARE $user_id AS Utf8;

      SELECT id, role, text, safety_label
      FROM messages
      WHERE user_id = $user_id
        AND (safety_label IS NULL OR safety_label IN ('safe', 'off-topic'))
      ORDER BY created_at DESC
      LIMIT ${safeLimit};
    `;

    const result = await session.executeQuery(
      query,
      { $user_id: TypedValues.utf8(userId) },
      AUTO_TX,
    );
    const resultSet = result.resultSets?.[0];
    if (!resultSet) return [];

    const rows = TypedData.createNativeObjects(
      resultSet,
    ) as unknown as MessageDbRow[];

    return rows
      .map(
        (row): StoredMessage => ({
          id: String(row.id ?? ""),
          role: row.role === "agent" ? "agent" : "user",
          text: String(row.text ?? ""),
          safetyLabel: toSafetyLabel(row.safety_label),
        }),
      )
      .reverse();
  });
}

export async function insertMessage(message: NewMessage): Promise<void> {
  const driver = await getYdbDriver();

  await driver.tableClient.withSession(async (session) => {
    const query = `
      DECLARE $id AS Utf8;
      DECLARE $user_id AS Utf8;
      DECLARE $ticket_id AS Utf8?;
      DECLARE $role AS Utf8;
      DECLARE $text AS Utf8;
      DECLARE $safety_label AS Utf8?;
      DECLARE $model AS Utf8?;
      DECLARE $tokens_in AS Uint64;
      DECLARE $tokens_out AS Uint64;
      DECLARE $latency_ms AS Uint32;
      DECLARE $created_at AS Timestamp;

      UPSERT INTO messages (
        id, user_id, ticket_id, role, text, safety_label, model,
        tokens_in, tokens_out, latency_ms, created_at
      )
      VALUES (
        $id, $user_id, $ticket_id, $role, $text, $safety_label, $model,
        $tokens_in, $tokens_out, $latency_ms, $created_at
      );
    `;

    await session.executeQuery(
      query,
      {
        $id: TypedValues.utf8(message.id),
        $user_id: TypedValues.utf8(message.userId),
        $ticket_id: TypedValues.optionalNull(Types.UTF8),
        $role: TypedValues.utf8(message.role),
        $text: TypedValues.utf8(message.text),
        $safety_label: toOptionalUtf8(message.safetyLabel),
        $model: toOptionalUtf8(message.model),
        $tokens_in: TypedValues.uint64(message.tokensIn),
        $tokens_out: TypedValues.uint64(message.tokensOut),
        $latency_ms: TypedValues.uint32(message.latencyMs),
        $created_at: TypedValues.timestamp(message.createdAt),
      },
      AUTO_TX,
    );
  });
}

export async function attachTicketToMessages(
  userId: string,
  messageIds: readonly string[],
  ticketId: string,
): Promise<void> {
  if (messageIds.length === 0) return;

  const driver = await getYdbDriver();

  await driver.tableClient.withSession(async (session) => {
    for (const id of messageIds) {
      const query = `
        DECLARE $user_id AS Utf8;
        DECLARE $id AS Utf8;
        DECLARE $ticket_id AS Utf8?;

        UPDATE messages
        SET ticket_id = $ticket_id
        WHERE user_id = $user_id AND id = $id;
      `;

      await session.executeQuery(
        query,
        {
          $user_id: TypedValues.utf8(userId),
          $id: TypedValues.utf8(id),
          $ticket_id: TypedValues.optional(TypedValues.utf8(ticketId)),
        },
        AUTO_TX,
      );
    }
  });
}
