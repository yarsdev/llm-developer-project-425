import { callAgent, getFileSearchIndexIds } from "./agent";

async function main() {
  const result = await callAgent(
    'Вызови инструмент list-my-tickets с user_id "smoke-test@example.com" и покажи результат.',
  );

  console.log(
    JSON.stringify(
      {
        text: result.text,
        mcpCalls: result.mcpCalls,
        approvalRequests: result.approvalRequests,
        usage: result.usage,
      },
      null,
      2,
    ),
  );

  if (result.approvalRequests.length > 0) {
    console.error(
      "Unexpected mcp_approval_request: require_approval=never should prevent it",
    );
    process.exitCode = 1;
  }

  if (getFileSearchIndexIds().length > 0) {
    const kbResult = await callAgent("Что делать, если принтер не печатает?");
    const output = Array.isArray(kbResult.raw.output) ? kbResult.raw.output : [];
    const fileSearchCalls = output.filter(
      (item) =>
        item &&
        typeof item === "object" &&
        (item as Record<string, unknown>).type === "file_search_call",
    );

    console.log(
      JSON.stringify(
        {
          knowledgeBase: {
            text: kbResult.text,
            fileSearchCalls: fileSearchCalls.length,
          },
        },
        null,
        2,
      ),
    );

    if (fileSearchCalls.length === 0) {
      console.error(
        "Expected a file_search_call: check AI_STUDIO_SEARCH_INDEX_ID and access to the index",
      );
      process.exitCode = 1;
    }
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
