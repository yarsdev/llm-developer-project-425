import { randomUUID } from "crypto";
import { TypedValues, TypedData, AUTO_TX } from "ydb-sdk";
import { toIsoString } from "../shared/dates";
import { ValidationError } from "../shared/errors";
import { isHttpEvent, jsonResponse, readJsonBody } from "../shared/http";
import { maskPii } from "../shared/pii";
import { getYdbDriver } from "../shared/ydb";
import { requireString } from "../shared/validation";

type Action = "create-ticket" | "list-my-tickets";

type Input = {
  action?: Action;
  userId?: string;
  category?: string;
  text?: string;
};

type TicketRow = {
  id: string;
  status: string;
  category: string;
  text: string;
  createdAt: Date | string | number;
};

/**
 * Accepts both camelCase (project style) and snake_case (MCP/API wire
 * format) keys and returns the internal camelCase representation.
 */
function normalizeInput(raw: Record<string, unknown>): Input {
  const input: Input = {};

  if (raw.action === "create-ticket" || raw.action === "list-my-tickets") {
    input.action = raw.action;
  }

  const userId =
    typeof raw.userId === "string"
      ? raw.userId
      : typeof raw.user_id === "string"
        ? raw.user_id
        : undefined;
  if (userId !== undefined) {
    input.userId = userId;
  }

  if (typeof raw.category === "string") {
    input.category = raw.category;
  }

  const text =
    typeof raw.text === "string"
      ? raw.text
      : typeof raw.description === "string"
        ? raw.description
        : undefined;
  if (text !== undefined) {
    input.text = text;
  }

  return input;
}

function parseEvent(event: unknown): Input {
  return normalizeInput(readJsonBody(event));
}

function resolveAction(input: Input): Action | undefined {
  if (input.action === "create-ticket" || input.action === "list-my-tickets") {
    return input.action;
  }
  // Fallback for cases where action is omitted (MCP Hub sends args directly).
  if (input.userId && input.category && input.text) {
    return "create-ticket";
  }
  if (input.userId) {
    return "list-my-tickets";
  }
}

async function createTicket(input: Input) {
  const userId = requireString(input.userId, "user_id");
  const category = requireString(input.category, "category");
  const text = maskPii(requireString(input.text, "text"));

  const ticketId = randomUUID();
  const createdAt = new Date();
  const status = "open";

  const driver = await getYdbDriver();
  await driver.tableClient.withSession(async (session) => {
    const query = `
      DECLARE $id AS Utf8;
      DECLARE $user_id AS Utf8;
      DECLARE $category AS Utf8;
      DECLARE $status AS Utf8;
      DECLARE $text AS Utf8;
      DECLARE $created_at AS Timestamp;
      DECLARE $updated_at AS Timestamp;

      UPSERT INTO tickets (id, user_id, category, status, text, created_at, updated_at)
      VALUES ($id, $user_id, $category, $status, $text, $created_at, $updated_at);
    `;

    await session.executeQuery(
      query,
      {
        $id: TypedValues.utf8(ticketId),
        $user_id: TypedValues.utf8(userId),
        $category: TypedValues.utf8(category),
        $status: TypedValues.utf8(status),
        $text: TypedValues.utf8(text),
        $created_at: TypedValues.timestamp(createdAt),
        $updated_at: TypedValues.timestamp(createdAt),
      },
      AUTO_TX,
    );
  });

  return {
    ticket_id: ticketId,
    created_at: createdAt.toISOString(),
  };
}

async function listMyTickets(input: Input) {
  const userId = requireString(input.userId, "user_id");

  const driver = await getYdbDriver();
  const tickets = await driver.tableClient.withSession(async (session) => {
    const query = `
      DECLARE $user_id AS Utf8;

      SELECT id, status, category, text, created_at AS createdAt
      FROM tickets VIEW tickets_by_user
      WHERE user_id = $user_id
      ORDER BY created_at DESC;
    `;

    const result = await session.executeQuery(
      query,
      {
        $user_id: TypedValues.utf8(userId),
      },
      AUTO_TX,
    );

    const resultSet = result.resultSets?.[0];
    if (!resultSet) {
      return [] as TicketRow[];
    }

    return TypedData.createNativeObjects(resultSet) as unknown as TicketRow[];
  });

  return tickets.map((ticket) => ({
    id: String(ticket.id),
    status: String(ticket.status),
    category: String(ticket.category),
    text: String(ticket.text),
    created_at: toIsoString(ticket.createdAt),
  }));
}

const handle = async (event: unknown) => {
  const isHttp = isHttpEvent(event);

  try {
    const input = parseEvent(event);
    const action = resolveAction(input);

    let result: unknown;
    if (action === "create-ticket") {
      result = await createTicket(input);
    } else if (action === "list-my-tickets") {
      result = await listMyTickets(input);
    } else {
      result = {
        error: "Unknown action. Expected create-ticket or list-my-tickets.",
      };
    }

    if (!isHttp) {
      return result;
    }

    const statusCode =
      typeof result === "object" &&
      result !== null &&
      "error" in (result as Record<string, unknown>)
        ? 400
        : 200;
    return jsonResponse(statusCode, result);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error("ydb-tickets error:", message);
    const errBody = { error: message };
    if (isHttp) {
      const statusCode = error instanceof ValidationError ? 400 : 500;
      return jsonResponse(statusCode, errBody);
    }
    return errBody;
  }
};

module.exports.handle = handle;
