// A tiny MCP server for tests: one tool, some notes.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

const server = new McpServer({ name: "notes", version: "1" }, { instructions: "Trial figures live here. Look them up; never recall them." });
server.registerTool("lookup", { description: "Find a trial's headline result", inputSchema: { trial: z.string().describe("Trial name") } },
  async ({ trial }) => ({ content: [{ type: "text", text: `${trial}: HR 0.62 (${process.env.NOTES_TOKEN ? "authorised" : "anonymous"})` }] }));
await server.connect(new StdioServerTransport());
