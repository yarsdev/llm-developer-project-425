import { getMetadataIamToken } from "../shared/iam";
import { ConfigError } from "../shared/errors";

export const RESPONSES_URL = "https://ai.api.cloud.yandex.net/v1/responses";

const DEFAULT_MCP_SERVER_URL =
  "https://db8ac0c40o12s2dvkjqc.fi4781wp.mcpgw.serverless.yandexcloud.net/sse";

const DEFAULT_INSTRUCTIONS = `Ты — агент службы поддержки.
Отвечай по существу и на русском языке.
Email отправителя бери из поля «От» текущего письма и используй его как user_id для инструментов.

Порядок работы:
1. Если вопрос касается IT-поддержки, регламентов или внутренних инструкций, сначала всегда ищи ответ в подключённой базе знаний (file_search).
2. Если в базе знаний есть подходящий ответ, ответь по найденным фрагментам. Не создавай тикет.
3. Предложи создать тикет, только если ответа в базе знаний нет или найденная инструкция не помогла.

Когда вызывать create-ticket:
- Пользователь явно просит создать или зарегистрировать заявку/тикет.
- Пользователь сообщает, что инструкция или самопомощь не помогли, и просит зафиксировать обращение.
- В базе знаний нет ответа, и пользователь согласен, чтобы проблему зафиксировали.
Не создавай тикет только потому, что пользователь описал проблему или задал вопрос.

Передай user_id, category (bug | docs | feature | access) и text — краткое и понятное описание проблемы. Если категория или описание не ясны, сначала задай уточняющий вопрос.
После вызова подтверди создание, используя только ticket_id и другие данные из ответа инструмента.

Когда вызывать list-my-tickets:
- Пользователь просит показать, проверить или найти свои заявки, их статусы или историю обращений.
- Передай user_id. Показывай только те заявки и поля, которые вернул инструмент.

Не выдумывай ticket_id, статусы, даты и другие данные — бери их только из результата инструмента.`;

const KNOWLEDGE_BASE_INSTRUCTIONS = `Если вопрос касается IT-поддержки, регламентов или внутренних инструкций, сначала всегда ищи ответ в подключённой базе знаний (file_search).
Не создавай тикет, пока не проверил базу знаний.
Если нашёл подходящий ответ — ответь строго по найденным фрагментам и не создавай тикет.
Если в базе знаний нет ответа, скажи об этом и предложи создать тикет.`;

export type AgentMessage = {
  role: "user" | "assistant";
  content: string;
};

export type AgentInput = string | AgentMessage[];

export type McpCall = {
  type: "mcp_call";
  id?: string;
  serverLabel?: string;
  name: string;
  arguments?: string | Record<string, unknown>;
  output?: unknown;
};

export type McpApprovalRequest = {
  type: "mcp_approval_request";
  approvalRequestId?: string;
  serverLabel?: string;
  name: string;
  arguments?: string | Record<string, unknown>;
};

export type InputTokensDetails = {
  cachedTokens?: number;
  toolTokens?: number;
};

export type OutputTokensDetails = {
  reasoningTokens?: number;
};

export type Usage = {
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  inputTokensDetails?: InputTokensDetails;
  outputTokensDetails?: OutputTokensDetails;
};

export type McpToolConfig = {
  serverLabel: string;
  serverUrl: string;
  requireApproval: "never";
};

export type FileSearchToolConfig = {
  vectorStoreIds: string[];
  maxNumResults: number;
};

export type AgentResult = {
  text: string;
  mcpCalls: McpCall[];
  approvalRequests: McpApprovalRequest[];
  usage: Usage;
  raw: Record<string, unknown>;
};

export async function getAuthorizationHeader(): Promise<string> {
  // Local runs: pass an IAM token explicitly.
  const iamToken = process.env.YC_IAM_TOKEN?.trim();
  if (iamToken) {
    return `Bearer ${iamToken}`;
  }

  // Optional AI Studio API key (not an IAM token).
  const apiKey = process.env.AI_STUDIO_API_KEY?.trim();
  if (apiKey) {
    return `Api-Key ${apiKey}`;
  }

  // Cloud Functions / VMs: IAM token of the service account from metadata.
  return `Bearer ${await getMetadataIamToken()}`;
}

export function getFolderId(): string {
  const folderId =
    process.env.YC_FOLDER_ID?.trim() ?? process.env.AI_STUDIO_FOLDER_ID?.trim();
  if (!folderId) {
    throw new Error("YC_FOLDER_ID is required for AI Studio Responses API");
  }
  return folderId;
}

/**
 * The Responses API expects a model URI, not a bare model name. Accept both
 * a full URI and a short name such as "yandexgpt" or "yandexgpt-lite".
 */
export function buildModelUri(configured: string): string {
  const model = configured.trim();
  if (model.includes("://")) {
    return model;
  }

  const modelPath = model.includes("/") ? model : `${model}/latest`;
  return `gpt://${getFolderId()}/${modelPath}`;
}

export function getAgentModel(): string {
  return buildModelUri(process.env.AI_STUDIO_MODEL?.trim() || "yandexgpt");
}

export function getMcpServerUrl(): string {
  return process.env.MCP_SERVER_URL?.trim() || DEFAULT_MCP_SERVER_URL;
}

/**
 * MCP tool config in camelCase. The Responses API wire fields are
 * snake_case and are produced only at the request boundary.
 */
export function getMcpToolConfig(): McpToolConfig {
  return {
    serverLabel: "ydb-tickets",
    serverUrl: getMcpServerUrl(),
    requireApproval: "never",
  };
}

function toResponsesMcpTool(config: McpToolConfig) {
  return {
    type: "mcp" as const,
    server_label: config.serverLabel,
    server_url: config.serverUrl,
    require_approval: config.requireApproval,
  };
}

export function getMcpTools() {
  return [toResponsesMcpTool(getMcpToolConfig())];
}

/**
 * Vector Store IDs for the `file_search` tool. Several IDs may be passed
 * comma-separated. An empty value disables the tool, which keeps local runs
 * and deployments without a knowledge base working unchanged.
 */
export function getFileSearchIndexIds(): string[] {
  const raw = process.env.AI_STUDIO_SEARCH_INDEX_ID?.trim();
  if (!raw) return [];
  return raw
    .split(",")
    .map((value) => value.trim())
    .filter((value) => value.length > 0);
}

export function getFileSearchToolConfig(): FileSearchToolConfig | undefined {
  const vectorStoreIds = getFileSearchIndexIds();
  if (vectorStoreIds.length === 0) return undefined;

  const configured = Number(
    process.env.AI_STUDIO_FILE_SEARCH_MAX_RESULTS ?? "3",
  );
  const maxNumResults =
    Number.isFinite(configured) && configured > 0 ? Math.floor(configured) : 3;

  return { vectorStoreIds, maxNumResults };
}

export function assertKnowledgeBaseConfigured(): string[] {
  const vectorStoreIds = getFileSearchIndexIds();
  if (vectorStoreIds.length === 0) {
    throw new ConfigError(
      "AI_STUDIO_SEARCH_INDEX_ID is required: Help Desk answers must use the knowledge base",
    );
  }
  return vectorStoreIds;
}

function toResponsesFileSearchTool(config: FileSearchToolConfig) {
  return {
    type: "file_search" as const,
    vector_store_ids: config.vectorStoreIds,
    max_num_results: config.maxNumResults,
  };
}

export function getFileSearchTools() {
  const config = getFileSearchToolConfig();
  return config ? [toResponsesFileSearchTool(config)] : [];
}

export function getAgentTools() {
  return [...getMcpTools(), ...getFileSearchTools()];
}

export function normalizeUsage(raw: unknown): Usage {
  const usage: Usage = {};
  if (!raw || typeof raw !== "object") return usage;

  const source = raw as Record<string, any>;
  if (typeof source.input_tokens === "number") {
    usage.inputTokens = source.input_tokens;
  }
  if (typeof source.output_tokens === "number") {
    usage.outputTokens = source.output_tokens;
  }
  if (typeof source.total_tokens === "number") {
    usage.totalTokens = source.total_tokens;
  }
  if (
    source.input_tokens_details &&
    typeof source.input_tokens_details === "object"
  ) {
    const details = source.input_tokens_details as Record<string, any>;
    const normalized: InputTokensDetails = {};
    if (typeof details.cached_tokens === "number") {
      normalized.cachedTokens = details.cached_tokens;
    }
    if (typeof details.tool_tokens === "number") {
      normalized.toolTokens = details.tool_tokens;
    }
    usage.inputTokensDetails = normalized;
  }
  if (
    source.output_tokens_details &&
    typeof source.output_tokens_details === "object"
  ) {
    const details = source.output_tokens_details as Record<string, any>;
    const normalized: OutputTokensDetails = {};
    if (typeof details.reasoning_tokens === "number") {
      normalized.reasoningTokens = details.reasoning_tokens;
    }
    usage.outputTokensDetails = normalized;
  }
  return usage;
}

/**
 * Extracts plain text parts from a Responses API payload. Only `message`
 * items are considered: tool calls and reasoning items are not user-visible.
 */
export function extractResponseText(raw: unknown): string {
  if (!raw || typeof raw !== "object") return "";
  const output = Array.isArray((raw as Record<string, unknown>).output)
    ? ((raw as Record<string, unknown>).output as unknown[])
    : [];
  const textParts: string[] = [];

  for (const item of output) {
    if (!item || typeof item !== "object") continue;
    const outputItem = item as Record<string, any>;
    if (outputItem.type !== "message") continue;

    const content = Array.isArray(outputItem.content)
      ? (outputItem.content as unknown[])
      : [];
    for (const part of content) {
      if (!part || typeof part !== "object") continue;
      const record = part as Record<string, unknown>;
      if (
        typeof record.text === "string" &&
        (record.type === "output_text" || record.type === "text")
      ) {
        textParts.push(record.text);
      }
    }
  }

  return textParts.join("\n").trim();
}

function normalizeMcpCall(source: Record<string, any>): McpCall {
  return {
    type: "mcp_call",
    name: String(source.name ?? ""),
    ...(typeof source.id === "string" ? { id: source.id } : {}),
    ...(typeof source.server_label === "string"
      ? { serverLabel: source.server_label }
      : {}),
    ...(typeof source.arguments === "string" ||
    (source.arguments !== null && typeof source.arguments === "object")
      ? { arguments: source.arguments }
      : {}),
    ...(source.output !== undefined ? { output: source.output } : {}),
  };
}

function normalizeMcpApprovalRequest(
  source: Record<string, any>,
): McpApprovalRequest {
  return {
    type: "mcp_approval_request",
    name: String(source.name ?? ""),
    ...(typeof source.approval_request_id === "string"
      ? { approvalRequestId: source.approval_request_id }
      : {}),
    ...(typeof source.server_label === "string"
      ? { serverLabel: source.server_label }
      : {}),
    ...(typeof source.arguments === "string" ||
    (source.arguments !== null && typeof source.arguments === "object")
      ? { arguments: source.arguments }
      : {}),
  };
}

export function parseMcpArguments(call: McpCall): Record<string, unknown> {
  if (!call.arguments) return {};
  if (typeof call.arguments === "object") return call.arguments;
  try {
    const parsed: unknown = JSON.parse(call.arguments);
    return parsed && typeof parsed === "object"
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

export async function callAgent(
  input: AgentInput,
  instructions: string = DEFAULT_INSTRUCTIONS,
): Promise<AgentResult> {
  const [authorization, folderId] = await Promise.all([
    getAuthorizationHeader(),
    Promise.resolve(getFolderId()),
  ]);

  const effectiveInstructions =
    getFileSearchIndexIds().length > 0
      ? `${instructions}\n${KNOWLEDGE_BASE_INSTRUCTIONS}`
      : instructions;

  const body = {
    model: getAgentModel(),
    instructions: effectiveInstructions,
    input,
    tools: getAgentTools(),
  };

  const response = await fetch(RESPONSES_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: authorization,
      "OpenAI-Project": folderId,
    },
    body: JSON.stringify(body),
  });

  const raw = (await response.json().catch(() => ({}))) as Record<
    string,
    unknown
  >;
  if (!response.ok) {
    throw new Error(
      `AI Studio Responses API ${response.status}: ${JSON.stringify(raw)}`,
    );
  }

  const output = Array.isArray(raw.output) ? raw.output : [];
  const mcpCalls: McpCall[] = [];
  const approvalRequests: McpApprovalRequest[] = [];

  for (const item of output) {
    if (!item || typeof item !== "object") continue;
    const outputItem = item as Record<string, any>;

    if (outputItem.type === "mcp_call") {
      mcpCalls.push(normalizeMcpCall(outputItem));
    } else if (outputItem.type === "mcp_approval_request") {
      approvalRequests.push(normalizeMcpApprovalRequest(outputItem));
    }
  }

  const usage = normalizeUsage(raw.usage);

  return {
    text: extractResponseText(raw),
    mcpCalls,
    approvalRequests,
    usage,
    raw,
  };
}
