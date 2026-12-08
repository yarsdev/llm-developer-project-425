# AGENTS.md

## Project

Help-desk agent on Yandex Cloud:

- TypeScript, Node.js Cloud Functions.
- YDB for tickets and conversation telemetry.
- AI Studio Responses API with MCP tools.
- Email poller reads IMAP and writes history/telemetry directly to YDB.

## Layout

- `src/email_poller/email_poller.ts` — IMAP poller and per-email flow.
- `src/email_poller/messages.ts` — direct YDB reads/writes for `messages`.
- `src/ai_studio/agent.ts` — Responses API client, MCP config, agent instructions.
- `src/ai_studio/smoke.ts` — AI Studio smoke test.
- `src/ydb_tickets/ydb_tickets.ts` — Cloud Function with `create-ticket` / `list-my-tickets`.
- `src/ydb_tickets/schema.sql` — YDB schema.
- `src/ydb_tickets/mcp-tools.yaml` — MCP tool definitions.
- `src/shared/ydb.ts` — shared YDB driver and metadata auth.
- `src/shared/pii.ts` — shared PII masking.

## Commands

```bash
npx tsc --noEmit
npm run build
npm run build:email-poller
npm run build:ydb-tickets
npm run smoke:ai-studio
```

`dist/` is ignored. Build output is bundled with esbuild. Both Cloud Function bundles use:

```bash
--external:@yandex-cloud/nodejs-sdk
```

This is required because `ydb-sdk` has an optional lazy dependency on `@yandex-cloud/nodejs-sdk`.

## YDB

Schema: `src/ydb_tickets/schema.sql`.

- `tickets`: PK `(id)`, secondary index `tickets_by_user` on `user_id`.
- `messages`: PK `(user_id, id)`.
  - `ticket_id` and `model` are nullable.
  - `tokens_in` / `tokens_out` are `Uint64`.
  - `latency_ms` is `Uint32`.

Important: `messages` is for history/telemetry, not agent memory storage. The poller reads it back to build conversation context for the next email.

YDB parameter style used in this project:

```ts
session.executeQuery(
  `
    DECLARE $user_id AS Utf8;
    SELECT ... WHERE user_id = $user_id;
  `,
  { $user_id: TypedValues.utf8(userId) },
  AUTO_TX,
);
```

Parameters must have `$` prefix. Use `TypedValues.optional(...)` / `TypedValues.optionalNull(Types.UTF8)` for nullable columns.

For local scripts outside Yandex Cloud, set `YDB_TOKEN` (`yc iam create-token`) plus `YDB_ENDPOINT` / `YDB_DATABASE`. In Cloud Functions auth comes from the metadata service.

## Email poller flow

`src/email_poller/email_poller.ts`:

1. Reads unseen IMAP messages.
2. Extracts sender email from `From`.
3. Loads latest `HISTORY_LIMIT = 20` messages from YDB.
4. Inserts incoming user message before the LLM call:
   - `role = "user"`
   - `ticket_id = NULL`
   - PII-masked text
5. Calls Responses API with history:
   - stored `agent` → `assistant`
   - current email is the last `user` message.
6. Inserts agent reply:
   - `role = "agent"`
   - model from `getAgentModel()`
   - usage tokens and measured latency.
7. If a `create-ticket` MCP call succeeded, extracts `ticket_id` and updates both messages by PK `(user_id, id)`.
8. Marks the email `\Seen` only after the full flow succeeds.

Per-message errors are caught and logged, but the outer handler still returns `200 {"statusCode":200,"body":"ok"}`. If the poller “reads nothing”, check Cloud Function logs for:

```text
Processing error for message uid=...
```

Messages are not marked seen after failures, so they will be retried.

## AI Studio model URI

Responses API requires a model URI, not a bare name. `getAgentModel()` normalizes:

- unset → `gpt://<YC_FOLDER_ID>/yandexgpt/latest`
- `yandexgpt` → `gpt://<YC_FOLDER_ID>/yandexgpt/latest`
- `yandexgpt/latest` → `gpt://<YC_FOLDER_ID>/yandexgpt/latest`
- full `gpt://...` URI is left unchanged.

Error seen when this is wrong:

```text
Invalid model URI: yandexgpt
```

## MCP and ydb-tickets contract

MCP Hub passes tool arguments directly as the event, without `{"tool": ...}`. Therefore `ydb_tickets.ts` infers the action by keys:

- `user_id` + `category` + `text` → `create-ticket`
- `user_id` only → `list-my-tickets`

`create-ticket` returns exactly:

```json
{"ticket_id":"...","created_at":"..."}
```

`list-my-tickets` returns:

```json
[
  {
    "id":"...",
    "status":"...",
    "category":"...",
    "text":"...",
    "created_at":"..."
  }
]
```

Both tools are defined in `src/ydb_tickets/mcp-tools.yaml` and point to the same function/tag.

## Agent instructions

Agent instructions live in `src/ai_studio/agent.ts` (`DEFAULT_INSTRUCTIONS`).

They describe:

- use sender email from `От:` as `user_id`;
- when to call `create-ticket`;
- when to call `list-my-tickets`;
- never invent ticket IDs/statuses/data.

Do not add history-saving instructions to the agent: the poller owns persistence.

## PII masking

`src/shared/pii.ts` masks emails, phone numbers, and card-like numbers before writing to YDB.

Used by:

- poller before writing `messages`;
- `ydb-tickets` before writing `tickets.text`.

The raw current email is still passed to the LLM; masking applies to stored data.

## Cloud resources observed in this session

Folder:

```text
b1gsvvgg9q7go1q1mj2q
```

Functions:

```text
email-poller  d4e2vcc3o3ap903r3tpe
ydb-tickets   d4eue117ng3vq8not8je
```

`email-poller` service account:

```text
ajembh986q7uon6i3hj9
```

Lockbox secrets:

```text
ydb-endpoint  (key: value)
ydb-database  (key: value)
```

Both functions need the YDB secrets mapped to `YDB_ENDPOINT` and `YDB_DATABASE`. The poller also needs `YC_FOLDER_ID` and IMAP credentials. Secret IDs and values must not be committed.

## Useful cloud checks

```bash
yc serverless function list
yc serverless function version list --function-name email-poller --format json
yc serverless function invoke --name email-poller --format json
```

Direct invocation of `ydb-tickets`:

```bash
yc serverless function invoke --name ydb-tickets \
  --data '{"action":"list-my-tickets","user_id":"user@example.com"}' \
  --format json
```

If logging CLI fails with `failed to find LogGroup with name "default"` or `Unavailable`, use the Cloud Console logs UI.

## Verification done

- `npx tsc --noEmit` passes.
- `npm run build` passes.
- `ydb-tickets` was verified live:
  - `create-ticket` returned the expected `ticket_id` / `created_at`;
  - `list-my-tickets` returned the created ticket with the exact contract fields;
  - the test ticket was deleted afterward.
