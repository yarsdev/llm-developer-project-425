import { randomUUID } from "crypto";
import {
  Driver,
  TokenAuthService,
  TypedValues,
  TypedData,
  AUTO_TX,
} from "ydb-sdk";
import type { IAuthService } from "ydb-sdk";

type Action = "create-ticket" | "list-my-tickets";

type Input = {
  action?: Action;
  user_id?: string;
  category?: string;
  text?: string;
};

type TicketRow = {
  id: string;
  status: string;
  category: string;
  text: string;
  created_at: Date | string | number;
};

let driverPromise: Promise<Driver> | undefined;

function getAuthService(): IAuthService {
  const token = process.env.YDB_TOKEN;
  if (token) {
    return new TokenAuthService(token);
  }

  throw new Error("There is no YDB_TOKEN");
}

async function getDriver(): Promise<Driver> {
  if (!driverPromise) {
    driverPromise = (async () => {
      const endpoint = process.env.YDB_ENDPOINT;
      const database = process.env.YDB_DATABASE;
      if (!endpoint || !database) {
        throw new Error("YDB_ENDPOINT and YDB_DATABASE must be set");
      }

      const driver = new Driver({
        endpoint,
        database,
        authService: getAuthService(),
      });

      const ready = await driver.ready(10000);
      if (!ready) {
        throw new Error("YDB driver is not ready within timeout");
      }
      return driver;
    })().catch((err) => {
      // Allow retry on next invocation if initialization failed.
      driverPromise = undefined;
      throw err;
    });
  }

  return driverPromise;
}

function parseEvent(event: unknown): Input {
  if (!event || typeof event !== "object") {
    return {};
  }

  const e = event as Record<string, unknown>;

  // HTTP / API Gateway style: body is a JSON string.
  if (typeof e.body === "string") {
    try {
      const parsed = JSON.parse(e.body);
      if (parsed && typeof parsed === "object") {
        return parsed as Input;
      }
    } catch {
      // fall through to top-level fields
    }
  }

  return e as Input;
}

function resolveAction(input: Input): Action | undefined {
  if (input.action === "create-ticket" || input.action === "list-my-tickets") {
    return input.action;
  }
  // Fallback for cases where action is omitted.
  if (input.user_id && input.category && input.text) {
    return "create-ticket";
  }
  if (input.user_id) {
    return "list-my-tickets";
  }
}

function toIsoString(value: Date | string | number): string {
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (typeof value === "number") {
    return new Date(value).toISOString();
  }
  const d = new Date(value);
  if (!Number.isNaN(d.getTime())) {
    return d.toISOString();
  }
  return String(value);
}

class ValidationError extends Error {}

function requireString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new ValidationError(`Field "${field}" is required`);
  }
  return value;
}

async function createTicket(input: Input) {
  const userId = requireString(input.user_id, "user_id");
  const category = requireString(input.category, "category");
  const text = requireString(input.text, "text");

  const ticketId = randomUUID();
  const createdAt = new Date();
  const status = "open";

  const driver = await getDriver();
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
  const userId = requireString(input.user_id, "user_id");

  const driver = await getDriver();
  const tickets = await driver.tableClient.withSession(async (session) => {
    const query = `
      DECLARE $user_id AS Utf8;

      SELECT id, status, category, text, created_at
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
    created_at: toIsoString(ticket.created_at),
  }));
}

const handle = async (event: unknown) => {
  const isHttp =
    !!event &&
    typeof event === "object" &&
    "httpMethod" in (event as Record<string, unknown>);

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
    return {
      statusCode,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(result),
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error("ydb-tickets error:", message);
    const errBody = { error: message };
    if (isHttp) {
      const statusCode = error instanceof ValidationError ? 400 : 500;
      return {
        statusCode,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(errBody),
      };
    }
    return errBody;
  }
};

module.exports.handle = handle;
