import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import {
  assertKnowledgeBaseConfigured,
  callAgent,
  getAgentTools,
  getFileSearchIndexIds,
  getFileSearchToolConfig,
} from "../../src/ai_studio/agent";
import { ConfigError } from "../../src/shared/errors";

const INDEX_ENV = "AI_STUDIO_SEARCH_INDEX_ID";
const MAX_RESULTS_ENV = "AI_STUDIO_FILE_SEARCH_MAX_RESULTS";
const TOKEN_ENV = "YC_IAM_TOKEN";
const FOLDER_ENV = "YC_FOLDER_ID";

let savedIndex: string | undefined;
let savedMaxResults: string | undefined;
let savedToken: string | undefined;
let savedFolder: string | undefined;

beforeEach(() => {
  savedIndex = process.env[INDEX_ENV];
  savedMaxResults = process.env[MAX_RESULTS_ENV];
  savedToken = process.env[TOKEN_ENV];
  savedFolder = process.env[FOLDER_ENV];
  delete process.env[INDEX_ENV];
  delete process.env[MAX_RESULTS_ENV];
  delete process.env[TOKEN_ENV];
  delete process.env[FOLDER_ENV];
});

afterEach(() => {
  const restore = (name: string, value: string | undefined) => {
    if (value === undefined) {
      delete process.env[name];
    } else {
      process.env[name] = value;
    }
  };
  restore(INDEX_ENV, savedIndex);
  restore(MAX_RESULTS_ENV, savedMaxResults);
  restore(TOKEN_ENV, savedToken);
  restore(FOLDER_ENV, savedFolder);
});

describe("getFileSearchIndexIds", () => {
  it("returns an empty list when the index is not configured", () => {
    assert.deepEqual(getFileSearchIndexIds(), []);
  });

  it("splits comma-separated ids and trims them", () => {
    process.env[INDEX_ENV] = " index-a, index-b ,, ";
    assert.deepEqual(getFileSearchIndexIds(), ["index-a", "index-b"]);
  });
});

describe("getFileSearchToolConfig", () => {
  it("is undefined without an index", () => {
    assert.equal(getFileSearchToolConfig(), undefined);
  });

  it("uses three results by default and accepts an override", () => {
    process.env[INDEX_ENV] = "index-a";

    assert.deepEqual(getFileSearchToolConfig(), {
      vectorStoreIds: ["index-a"],
      maxNumResults: 3,
    });

    process.env[MAX_RESULTS_ENV] = "5";
    assert.equal(getFileSearchToolConfig()?.maxNumResults, 5);
  });

  it("falls back to three results for invalid values", () => {
    process.env[INDEX_ENV] = "index-a";
    process.env[MAX_RESULTS_ENV] = "not-a-number";

    assert.equal(getFileSearchToolConfig()?.maxNumResults, 3);
  });
});

describe("assertKnowledgeBaseConfigured", () => {
  it("throws ConfigError when the index is missing", () => {
    assert.throws(
      () => assertKnowledgeBaseConfigured(),
      (error: unknown) => {
        assert.ok(error instanceof ConfigError);
        assert.match(error.message, /AI_STUDIO_SEARCH_INDEX_ID is required/);
        return true;
      },
    );
  });

  it("returns the configured ids", () => {
    process.env[INDEX_ENV] = "index-a,index-b";
    assert.deepEqual(assertKnowledgeBaseConfigured(), ["index-a", "index-b"]);
  });
});

describe("getAgentTools", () => {
  it("adds file_search to the MCP tool when the index is set", () => {
    process.env[INDEX_ENV] = "index-a,index-b";

    const tools = getAgentTools();
    assert.equal(tools.length, 2);
    assert.equal(tools[0]?.type, "mcp");
    assert.deepEqual(tools[1], {
      type: "file_search",
      vector_store_ids: ["index-a", "index-b"],
      max_num_results: 3,
    });
  });

  it("keeps file_search disabled when the index is unset", () => {
    assert.equal(
      getAgentTools().some((tool) => tool.type === "file_search"),
      false,
    );
  });
});

describe("callAgent", () => {
  it("sends file_search and knowledge-base instructions to the Responses API", async () => {
    process.env[INDEX_ENV] = "index-a";
    process.env[TOKEN_ENV] = "test-token";
    process.env[FOLDER_ENV] = "test-folder";

    const originalFetch = globalThis.fetch;
    type ResponsesRequestBody = {
      tools?: Array<Record<string, unknown>>;
      instructions?: string;
    };
    let requestBody: ResponsesRequestBody | undefined;

    globalThis.fetch = (async (_url: string, init?: RequestInit) => {
      requestBody = JSON.parse(String(init?.body ?? "{}")) as ResponsesRequestBody;
      return new Response(JSON.stringify({ output: [] }), { status: 200 });
    }) as typeof fetch;

    try {
      await callAgent("Что делать, если принтер не печатает?");
    } finally {
      globalThis.fetch = originalFetch;
    }

    assert.ok(requestBody);
    const tools = requestBody.tools ?? [];
    assert.equal(
      tools.some((tool) => tool.type === "file_search"),
      true,
    );
    assert.match(String(requestBody.instructions), /file_search/);
    assert.match(
      String(requestBody.instructions),
      /Не создавай тикет только потому/,
    );
  });
});
