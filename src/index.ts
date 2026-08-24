#!/usr/bin/env node
/**
 * @loot/agent-mcp: stdio MCP server for the LOOT agent lane.
 *
 * Any agent runtime launches this over stdio. The operator funds a dedicated
 * agent wallet; its key never leaves the local env (LOOT_AGENT_PRIVATE_KEY).
 * Without the key the server runs read-only. Chain defaults to mainnet 4663,
 * the live product (real money; owner ruling R-29 addendum 2026-08-17);
 * testnet 46630 must be set explicitly via LOOT_CHAIN_ID.
 *
 * IMPORTANT: stdout is the MCP wire. Every diagnostic goes to stderr.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { loadConfig } from "./config";
import { createToolContext } from "./context";
import { toJson } from "./format";
import { buildTools } from "./tools/registry";

const VERSION = "0.1.0";

export async function main(): Promise<void> {
  let ctx;
  try {
    const config = loadConfig(process.env);
    ctx = createToolContext(config);
  } catch (e) {
    console.error(`[loot-agent-mcp] refusing to start: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  }

  const server = new McpServer({ name: "loot-agent-mcp", version: VERSION });
  const tools = buildTools(ctx);
  for (const tool of tools) {
    server.registerTool(
      tool.name,
      { description: tool.description, inputSchema: tool.inputSchema },
      (async (args: Record<string, unknown>) => {
        try {
          const result = await tool.handler(args ?? {});
          return { content: [{ type: "text" as const, text: toJson(result) }] };
        } catch (e) {
          return {
            content: [{ type: "text" as const, text: e instanceof Error ? e.message : String(e) }],
            isError: true,
          };
        }
      }) as never,
    );
  }

  // Startup chain probe: log-only here (reads may proceed on a flaky RPC);
  // the guard re-verifies fail-closed before every send.
  void ctx.guard.check(ctx.publicClient).then((r) => {
    if (!r.ok) {
      console.error(
        `[loot-agent-mcp] chain check FAILED: configured ${r.expected}, ${r.observed !== null ? `RPC reports ${r.observed}` : `RPC unreachable (${r.error})`}. Write tools will refuse until this verifies.`,
      );
    } else {
      console.error(`[loot-agent-mcp] chain ${r.expected} verified`);
    }
  });

  console.error(
    `[loot-agent-mcp] v${VERSION} chain ${ctx.config.chainId} mode ${ctx.config.readOnly ? "read-only" : "armed"} tools ${tools.length}`,
  );
  await server.connect(new StdioServerTransport());
}

if (require.main === module) {
  main().catch((e) => {
    console.error(`[loot-agent-mcp] fatal: ${e instanceof Error ? e.stack ?? e.message : String(e)}`);
    process.exit(1);
  });
}
