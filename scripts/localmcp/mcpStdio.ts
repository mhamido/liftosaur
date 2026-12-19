import * as readline from "readline";
import { mcpTools, IMcpToolDef } from "../../lambda/mcp/tools";
import { ILocalToolResult, LocalReadTools_names, LocalReadTools_statusTool } from "./localReadTools";

const SERVER_NAME = "liftosaur-local";
const SERVER_VERSION = "1.0.0";
const PROTOCOL_VERSION = "2025-03-26";
const PARSE_ERROR = -32700;
const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;
const INTERNAL_ERROR = -32603;

const SERVER_INSTRUCTIONS =
  "Read-only Liftosaur data from a snapshot the Android app sent to this laptop. Nothing here can change the phone's data. Call get_local_data_status to see when the snapshot was taken.";

interface IJsonRpcRequest {
  jsonrpc: "2.0";
  id?: number | string;
  method: string;
  params?: Record<string, unknown>;
}

export type IToolExecutor = (name: string, args: Record<string, unknown>) => Promise<ILocalToolResult>;

const localNames = new Set(LocalReadTools_names);
const toolDefs: IMcpToolDef[] = [LocalReadTools_statusTool, ...mcpTools.filter((t) => localNames.has(t.name))];
const exposedNames = new Set(toolDefs.map((t) => t.name));

function result(id: IJsonRpcRequest["id"], body: unknown): object {
  return { jsonrpc: "2.0", id, result: body };
}

function error(id: IJsonRpcRequest["id"], code: number, message: string): object {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

function hintFor(toolName: string): string {
  if (toolName === "run_playground") {
    return "\n\nHint: If you haven't read the Liftoscript reference yet, call get_liftoscript_reference first.";
  }
  if (toolName === "run_dashboard") {
    return "\n\nHint: If you haven't read the Liftograph reference yet, call get_liftograph_reference first.";
  }
  return "";
}

function toolCallBody(toolName: string, outcome: ILocalToolResult): object {
  if (!outcome.success) {
    const details = (outcome.error.details ?? []).map((d) => `Line ${d.line}, col ${d.offset}: ${d.message}`);
    const text = `${outcome.error.message}${details.length > 0 ? `\n\nErrors:\n${details.join("\n")}` : ""}${hintFor(toolName)}`;
    return { content: [{ type: "text", text }], structuredContent: { error: true, message: text }, isError: true };
  }
  const text = typeof outcome.data === "string" ? outcome.data : JSON.stringify(outcome.data);
  const structuredContent =
    typeof outcome.data === "object" && outcome.data != null && !Array.isArray(outcome.data) ? outcome.data : { text };
  return { content: [{ type: "text", text }], structuredContent };
}

export async function McpStdio_respond(req: IJsonRpcRequest, execute: IToolExecutor): Promise<object | undefined> {
  if (req.id == null) {
    return undefined;
  }
  switch (req.method) {
    case "initialize":
      return result(req.id, {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
        instructions: SERVER_INSTRUCTIONS,
      });
    case "ping":
      return result(req.id, {});
    case "tools/list":
      return result(req.id, { tools: toolDefs });
    case "tools/call": {
      const name = req.params?.name;
      if (typeof name !== "string" || !exposedNames.has(name)) {
        return error(req.id, INVALID_PARAMS, `Unknown tool: ${String(name)}`);
      }
      const args = (req.params?.arguments ?? {}) as Record<string, unknown>;
      return result(req.id, toolCallBody(name, await execute(name, args)));
    }
    default:
      return error(req.id, METHOD_NOT_FOUND, `Method not supported: ${req.method}`);
  }
}

export function McpStdio_run(execute: IToolExecutor): void {
  const send = (message: object): void => {
    process.stdout.write(`${JSON.stringify(message)}\n`);
  };
  const lines = readline.createInterface({ input: process.stdin });
  lines.on("line", async (line) => {
    if (line.trim() === "") {
      return;
    }
    let req: IJsonRpcRequest;
    try {
      req = JSON.parse(line) as IJsonRpcRequest;
    } catch {
      send(error(undefined, PARSE_ERROR, "Invalid JSON"));
      return;
    }
    try {
      const response = await McpStdio_respond(req, execute);
      if (response != null) {
        send(response);
      }
    } catch (e) {
      console.error(`[liftosaur-local] ${req.method} failed`, e);
      send(error(req.id, INTERNAL_ERROR, e instanceof Error ? e.message : String(e)));
    }
  });
  lines.on("close", () => process.exit(0));
}
