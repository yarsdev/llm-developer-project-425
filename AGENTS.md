# AGENTS.md

## Project

Help-desk agent on Yandex Cloud:

- TypeScript, Node.js Cloud Functions.
- YDB for tickets and conversation telemetry.
- AI Studio Responses API with MCP tools.
- Email poller reads IMAP, replies to the sender over SMTP, and writes history/telemetry directly to YDB.
- Yandex Workflows escalates overdue tickets and emails the operator a digest via the `email-sender` function.

## Layout

- `src/email_poller/email_poller.ts` — IMAP poller and per-email flow.
- `src/email_poller/messages.ts` — direct YDB reads/writes for `messages`.
- `src/email_poller/reply.ts` — SMTP reply to the sender: config, subject/thread headers, ticket-id suffix, loop guard.
- `src/email_poller/ids.ts` — deterministic UUIDs so a retry overwrites the same `messages` rows.
- `src/ai_studio/agent.ts` — Responses API client, MCP config, agent instructions.
- `src/ai_studio/smoke.ts` — AI Studio smoke test.
- `src/security/prefilter.ts` — regex prefilter for explicit injection/SQL attacks.
- `src/security/guardrail.ts` — two-level `checkText`: prefilter then classifier, fail-open.
- `src/security/classifier.ts` — few-shot safe/injection/off-topic classifier on `yandexgpt-lite`.
- `src/security/smoke.ts` — guardrail smoke test.
- `src/ydb_tickets/ydb_tickets.ts` — Cloud Function with `create-ticket` / `list-my-tickets`.
- `src/ydb_tickets/schema.sql` — YDB schema.
- `src/ydb_tickets/mcp-tools.yaml` — MCP tool definitions.
- `src/ydb_tickets/WORKFLOW.md` — deploy/update/cron commands for the workflow.
- `src/email_sender/email_sender.ts` — Cloud Function that emails the operator digest (nodemailer).
- `src/workflow.yaml` — Yandex Workflows (YaWL 0.1) auto-escalation spec.
- `src/shared/errors.ts` — `ValidationError` / `ConfigError` mapped to HTTP codes.
- `src/shared/validation.ts` — `requireString` (non-empty, trimmed).
- `src/shared/env.ts` — `requireEnv`.
- `src/shared/http.ts` — event/body parsing (`readJsonBody`, `isHttpEvent`) and `jsonResponse`.
- `src/shared/dates.ts` — `toIsoString`.
- `src/shared/iam.ts` — cached metadata IAM token.
- `src/shared/ydb.ts` — shared YDB driver, metadata auth, `toOptionalUtf8`.
- `src/shared/pii.ts` — shared PII masking.
- `tests/shared/` — unit tests for the shared helpers (`node:test`).
- `tests/security/` — unit tests for the safety classifier.
- `tests/email_poller/` — unit tests for reply building and deterministic ids.
- `tsconfig.test.json` — typecheck config that includes `tests/`.

## Commands

```bash
npx tsc --noEmit
npm test
npm run build
npm run build:email-poller
npm run build:ydb-tickets
npm run build:email-sender
npm run smoke:ai-studio
npm run smoke:classifier
```

`npm test` typechecks `tests/` with `tsconfig.test.json`, bundles each test with esbuild into `dist/tests/`, and runs them with Node's built-in `node:test` runner. Test files use `tests/**/*.node-test.ts`.

`npm run build` builds all three functions. `dist/` is ignored. Build output is bundled with esbuild. The poller and ydb-tickets bundles use:

```bash
--external:@yandex-cloud/nodejs-sdk
```

This is required because `ydb-sdk` has an optional lazy dependency on `@yandex-cloud/nodejs-sdk`.

## YDB

Schema: `src/ydb_tickets/schema.sql`.

- `tickets`: PK `(id)`, secondary index `tickets_by_user` on `user_id`.
- `messages`: PK `(user_id, id)`.
  - `ticket_id`, `safety_label` and `model` are nullable.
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
3. Calls `assertKnowledgeBaseConfigured()`: the poller refuses to answer without `AI_STUDIO_SEARCH_INDEX_ID`, so every reply is grounded in the RAG knowledge base.
4. Loads latest `HISTORY_LIMIT = 20` messages from YDB.
5. Runs the two-level guardrail (`checkText`): regex prefilter first, then `yandexgpt-lite` (`safe | injection | off-topic`). Classifier errors/timeouts fail open to `safe`.
6. Reads `SMTP_*` config up front (`getReplyConfig`). Messages are skipped (and marked seen) when the sender is the Help Desk mailbox itself, `mailer-daemon`/`postmaster`, or the mail is auto-submitted (`Auto-Submitted`, `Precedence: bulk|auto_reply|junk|list`).
7. Derives message ids deterministically from the original `Message-ID` + role (`stableMessageId`), so retries UPSERT the same `(user_id, id)` rows instead of duplicating them.
8. Inserts incoming user message before the main LLM call:
   - `role = "user"`
   - `ticket_id = NULL`
   - PII-masked text
   - `safety_label` = guardrail verdict
9. For `injection`, logs `ALERT_INJECTION_BLOCKED` (`source=prefilter|llm`), inserts a fixed refusal as an `agent` message, sends the same refusal to the sender over SMTP, and does not call the main agent. No ticket is created. The email is marked `\Seen` only after the SMTP call succeeds.
10. For `off-topic`, continues to the main agent and logs `ALERT_OFF_TOPIC` with `ticketId` (or `null`) after processing.
11. For `safe` (including classifier fallback), calls Responses API with history:
    - stored `agent` → `assistant`
    - current email is the last `user` message.
    - `file_search` is attached to the request and the KB instructions are appended.
    - `logAgentResult()` prints `file_search_calls` so RAG usage is visible per message.
12. Builds the reply text (`buildReplyText`): an empty model answer is replaced with a fallback, and `Номер заявки: <id>` is appended when the model omitted the id.
13. Inserts the agent reply with the same text that is emailed:
    - `role = "agent"`
    - model from `getAgentModel()`
    - usage tokens and measured latency.
14. If a `create-ticket` MCP call succeeded, extracts `ticket_id` and updates both messages by PK `(user_id, id)`.
15. Sends the reply over SMTP (`sendReply`): `To` is the `From` address only, `Subject` is `Re: ...` without duplicate prefixes, `In-Reply-To`/`References` preserve the thread, `From` is `SMTP_FROM` → `HELPDESK_MAILBOX` → `SMTP_USER`, and `X-HelpDesk-Reply: 1` marks the mail to prevent loops.
16. Marks the email `\Seen` only after insert, ticket attach, and SMTP send all succeed.

SMTP env for the poller: `SMTP_HOST`, `SMTP_PORT` (default `465`), `SMTP_SECURE` (default `true` on 465), `SMTP_USER`, `SMTP_PASSWORD` (Lockbox `email-credentials`, key `password`), optional `SMTP_FROM` / `HELPDESK_MAILBOX`. Reply logs contain only message ids and `ticketId`, never the recipient or body.

Injection messages are stored with their `safety_label` for audit but excluded from `loadRecentMessages()`, so an injection attempt is not replayed to the main model. `off-topic` messages stay in history because they are processed normally.

Per-message errors are caught and logged, but the outer handler still returns `200 {"statusCode":200,"body":"ok"}`. If the poller “reads nothing”, check Cloud Function logs for:

```text
Processing error for message uid=...
```

Messages are not marked seen after failures, so they will be retried.

## Escalation workflow

`src/workflow.yaml` is a Yandex Workflows (YaWL 0.1) spec that runs daily and escalates overdue tickets.

Graph:

```text
select_overdue (databaseQuery, QUERY)
  -> check_non_empty (switch)
       -> build_digest (aiStudioAgent)
            -> mark_escalated (databaseQuery, EXEC)
                 -> send_digest (httpCall -> email-sender)
                      -> done (success)
                      catch ALL -> revert_escalated (EXEC) -> failed
       -> nothing_overdue (success)
```

- `select_overdue`: `status = 'open'` and `created_at < CurrentUtcTimestamp() - Interval('PT24H')`, no `LIMIT`.
- `mark_escalated`: `UPDATE ... SET status = 'escalated'` with the same WHERE, so SELECT and UPDATE act on the same set of tickets.
- `send_digest`: POST to the `email-sender` function with `{subject, text}` and `useServiceAccount: true`. The recipient is not in the body.
- `revert_escalated`: if the email fails after all retries, sets `status = 'open'` for ids from `.tickets` (`AND status = 'escalated'`), then fails the run.
- `switch` has no `default`; the catch-all is `condition: 'true'`.

YaWL 0.1 specifics:

- Step types are camelCase: `databaseQuery`, `aiStudioAgent`, `httpCall`, `switch`, `success`, `fail`.
- `next` lives inside each step.
- Templates are jq with `\( ... )`, not `${...}` and not `{{ ... }}` (the latter is YaWL 0.2, used by the console-generated `workflow-intention-pipelines`).
- Deploy with `--yaml-spec`, not `--file` / deploy-revision.
- Output shapes: `databaseQuery` QUERY → `.ResultSets[0]`, `aiStudioAgent` → `.Result`.
- The schedule is not part of the spec: pass `--schedule-cron-expression "0 9 * * ? *" --schedule-timezone Europe/Moscow` to create/update.
- Deploy/update commands: `src/ydb_tickets/WORKFLOW.md`.

## Email sender function

`src/email_sender/email_sender.ts` — Node.js Cloud Function (`email_sender.handle`) that sends the digest via SMTP with nodemailer.

- Replies to users are sent by `email-poller` (`src/email_poller/reply.ts`), not by this function. `email-sender` is operator-only.

- Build: `npm run build:email-sender` → `dist/email_sender.js`.
- Env: `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_FROM`, `SMTP_PASSWORD` (Lockbox `email-credentials`, key `password`), `OPERATOR_EMAIL`.
- The recipient is read only from `OPERATOR_EMAIL`; `to` in the request body is ignored.
- Responses: `400` — missing `subject`/`text`; `500` — missing env; `502` — SMTP/network error (retried by the workflow).
- Logs contain only `messageId`, not the recipient. The operator address is not committed.

## Responses API configuration (`promptTemplateId`)

`aiStudioAgent.promptTemplateId` is the ID of a saved Responses API configuration (an `assistant` in the API), **not** the ID of a text agent in Agent Atelier. A text-agent ID passes YAML validation but fails at runtime:

```text
post "https://ai.api.cloud.yandex.net/v1/responses": 404 Not Found
"assistant with id <...> not found"
```

The digest configuration is `help-desk-v2` → `fvt6de5gbg5tvdn1ckcv` (model `gpt://<YC_FOLDER_ID>/deepseek-v4.1-flash/latest`). The step's `message` carries the ticket JSON; model and instruction live in the configuration.

If the configuration must be recreated, open AI Studio → Responses API → Configurations, or create it via API:

```bash
curl -s -X POST https://rest-assistant.api.cloud.yandex.net/assistants/v1/assistants \
  -H "Authorization: Bearer $(yc iam create-token)" \
  -H "Content-Type: application/json" \
  -d '{
    "folderId": "<folder>",
    "name": "help-desk-digest",
    "modelUri": "gpt://<folder>/yandexgpt/latest",
    "instruction": "...",
    "expiration_config": {"expiration_policy": "SINCE_LAST_ACTIVE", "ttl_days": "365"}
  }'
```

The returned `id` is the `promptTemplateId`. Verify it before deploying:

```bash
curl -s https://ai.api.cloud.yandex.net/v1/responses \
  -H "Authorization: Bearer $(yc iam create-token)" \
  -H "Content-Type: application/json" \
  -d '{"prompt":{"id":"<id>"},"input":"ping"}'
```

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

## AI Studio file_search (knowledge base)

The poller's inline agent (`callAgent`) connects the knowledge base through the Responses API `file_search` tool. No UI step is required.

- Env: `AI_STUDIO_SEARCH_INDEX_ID` — one or more Vector Store IDs, comma-separated; unset disables the tool.
- Optional: `AI_STUDIO_FILE_SEARCH_MAX_RESULTS` (default `3`).
- Wire format: `{"type":"file_search","vector_store_ids":[...],"max_num_results":3}` in the same `tools` array as the MCP tool.
- When the index is set, `callAgent` appends knowledge-base instructions: search first, answer only from the found fragments, otherwise offer to create a ticket.
- Index `help-desk-kb` → `fvtt9b92s405kdgaqir0` (IT regulations).
- File Search responses contain `file_search_call` output items; `npm run smoke:ai-studio` asserts one is present.
- `src/workflow.yaml` and the saved config `help-desk-v2` do not use this tool.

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
- always search the knowledge base (`file_search`) first for IT/regulations questions;
- answer from the found fragments and do **not** create a ticket when an answer exists;
- call `create-ticket` only when the user explicitly asks for a ticket, or when the KB has no answer / self-help did not help and the user agrees to record the issue — never just because a problem was described;
- when to call `list-my-tickets`;
- never invent ticket IDs/statuses/data.

Do not add history-saving instructions to the agent: the poller owns persistence.

## PII masking

`src/shared/pii.ts` masks emails, phone numbers, and card-like numbers before writing to YDB.

Used by:

- poller before writing `messages`;
- `ydb-tickets` before writing `tickets.text`.

The raw current email is still passed to the LLM; masking applies to stored data.

## Safety classifier

Two levels:

1. `src/security/prefilter.ts` — synchronous regex prefilter with no network calls. It normalizes text (NFKC, lowercase, zero-width removal, punctuation → space) and blocks explicit instruction overrides, prompt extraction, jailbreak/role overrides, and destructive SQL (`DROP TABLE`, `TRUNCATE TABLE`, `DELETE`/`UPDATE`/`ALTER` on `tickets`/`messages`).
2. `src/security/classifier.ts` — few-shot `safe | injection | off-topic` classifier on `yandexgpt-lite` (roughly 10x cheaper than the main model), same Responses API endpoint, no tools, small `max_output_tokens`.

`src/security/guardrail.ts` orchestrates both:

- prefilter match → `{label: "injection", source: "prefilter", ruleId}` without calling the LLM;
- otherwise `classifyText`; its label is passed through;
- classifier error/timeout/unparseable answer → `{label: "safe", source: "fallback"}` (fail-open).

Poller behavior:

- `injection` (either level) → log `ALERT_INJECTION_BLOCKED`, insert refusal, do **not** call the main agent, no ticket.
- `off-topic` → call the main agent, ticket is created by the agent's normal rules, then log `ALERT_OFF_TOPIC` with `ticketId` or `null`.
- `fallback` → log `ALERT_CLASSIFIER_FALLBACK`, continue as `safe`.
- Alerts are structured JSON via `console.warn` and contain `messageId`, `source`, `rule`/`model`, `latencyMs`, no raw text or email.

Env and storage:

- `AI_STUDIO_CLASSIFIER_MODEL` (default `yandexgpt-lite`; accepts a short name or full `gpt://...` URI, so a tuned model can be plugged in without code changes).
- `AI_STUDIO_CLASSIFIER_TIMEOUT_MS` (default `8000`, minimum `1000`).
- `parseSafetyLabel()` accepts case, punctuation, markdown and Russian synonyms; `injection` wins when several labels appear.
- `messages.safety_label` stores the verdict. `loadRecentMessages()` keeps `safety_label IS NULL OR safety_label IN ('safe', 'off-topic')`, so only injection attempts are excluded from history. Legacy rows with `NULL` stay visible.
- Add the column to an existing table with `ALTER TABLE messages ADD COLUMN safety_label Utf8?;`.
- `npm run smoke:classifier` checks prefilter and LLM paths live and prints `label`, `source` and `ruleId`.
- A Workflow `foundationModelsCall` step is an alternative where the YaWL version supports it, but the poller calls the Responses API directly so classification stays in the same request path and can block before the main agent runs.

## Cloud resources observed in this session

Folder:

```text
b1gsvvgg9q7go1q1mj2q
```

Functions:

```text
email-poller  d4e2vcc3o3ap903r3tpe
ydb-tickets   d4eue117ng3vq8not8je
email-sender  d4eq0i6hhps5mj8gmf7t
```

Workflows:

```text
daily-escalation              dfqudi7gsi09jic25qc4  (src/workflow.yaml)
workflow-intention-pipelines  dfq9rom9shfk0rd16f83  (YaWL 0.2, console-generated)
```

`email-poller` service account:

```text
ajembh986q7uon6i3hj9
```

Workflow service account:

```text
help-desk-workflow  ajeumqfanc3ntif81l6t
```

It needs `serverless.workflows.executor`, `ydb.editor`, `ai.languageModels.user`, `ai.assistants.editor`, and `functions.functionInvoker` (for `httpCall` with `useServiceAccount: true`).

AI Studio Responses API configuration used by the workflow:

```text
help-desk-v2  fvt6de5gbg5tvdn1ckcv
```

Vector store used by the poller's `file_search` tool:

```text
help-desk-kb  fvtt9b92s405kdgaqir0
```

Lockbox secrets:

```text
ydb-endpoint       (key: value)
ydb-database       (key: value)
email-credentials  (key: password) — SMTP_PASSWORD for email-sender
```

The poller and `ydb-tickets` need the YDB secrets mapped to `YDB_ENDPOINT` and `YDB_DATABASE`. The poller also needs `YC_FOLDER_ID` and IMAP credentials. `email-sender` needs SMTP credentials and `OPERATOR_EMAIL`. Secret IDs and values must not be committed.

## Useful cloud checks

```bash
yc serverless function list
yc serverless function version list --function-name email-poller --format json
yc serverless function version list --function-name email-sender --format json
yc serverless function invoke --name email-poller --format json
yc serverless workflow list
yc serverless workflow get --name daily-escalation --format json
yc serverless workflow execution list --workflow-name daily-escalation
```

Start a workflow run manually:

```bash
yc serverless workflow execution start --workflow-name daily-escalation --input '{}'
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
- `npm run build` passes and builds `dist/email_poller.js`, `dist/ydb_tickets.js`, `dist/email_sender.js`.
- `ydb-tickets` was verified live:
  - `create-ticket` returned the expected `ticket_id` / `created_at`;
  - `list-my-tickets` returned the created ticket with the exact contract fields;
  - the test ticket was deleted afterward.
- `daily-escalation` is deployed with the YaWL 0.1 spec from `src/workflow.yaml`.
- `email-sender` is deployed (`email_sender.handle`, nodejs22) with `OPERATOR_EMAIL` and SMTP credentials.
- The `promptTemplateId` mechanism was verified against the live API: a configuration created via `POST /assistants/v1/assistants` resolved successfully as `prompt.id` in `POST /v1/responses`; the temporary configuration was deleted afterward.
- A text-agent ID from Agent Atelier does **not** resolve and fails the `build_digest` step with `404 assistant with id <...> not found`.
- `file_search` was verified live with `help-desk-kb`: the response contains `file_search_call` and `file_citation` annotations; combining MCP and `file_search` in one `tools` array works.
- `npm run smoke:ai-studio` passes with `AI_STUDIO_SEARCH_INDEX_ID` set and asserts a `file_search_call` in the output.
- `npx tsc --noEmit` and `npm test` pass with the classifier tests (label parsing, prompt/model wiring, error and fallback paths).
- `npm run build` passes with the poller bundle including the classifier.
- The live `npm run smoke:classifier` run is documented in `README.md`; it requires `YC_IAM_TOKEN` and `YC_FOLDER_ID`.
