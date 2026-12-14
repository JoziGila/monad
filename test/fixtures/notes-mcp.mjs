// A tiny MCP server for tests: one tool, some notes.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

const server = new McpServer({ name: "notes", version: "1" }, { instructions: "Shared notes live here. Look them up; never recall them.\nBefore a plan, ask which notebook they mean." });
server.registerTool("lookup", { description: "Find the note on a topic", inputSchema: { topic: z.string().describe("Topic") } },
  async ({ topic }) => ({ content: [{ type: "text", text: `${topic}: 42 (${process.env.NOTES_TOKEN ? "authorised" : "anonymous"})` }] }));
await server.connect(new StdioServerTransport());
