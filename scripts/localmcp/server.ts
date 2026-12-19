import { LocalStore_config, LocalStore_load } from "./localStore";
import { LocalReadTools_execute } from "./localReadTools";
import { McpStdio_run } from "./mcpStdio";
import { Receiver_start } from "./receiver";

// stdout carries the MCP protocol, so every log line goes to stderr.
const log = (message: string): void => console.error(`[liftosaur-local] ${message}`);

Receiver_start(LocalStore_config(), { log }).catch((e) => log(`Receiver failed: ${String(e)}`));
McpStdio_run((name, args) => LocalReadTools_execute(name, args, LocalStore_load));
