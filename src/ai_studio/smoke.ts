import { callAgent } from "./agent";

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
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
