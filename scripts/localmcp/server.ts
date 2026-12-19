import { LocalStore_commitChange, LocalStore_config, LocalStore_deviceId, LocalStore_load } from "./localStore";
import { LocalTools_create } from "./localTools";
import { McpStdio_run } from "./mcpStdio";
import { Receiver_start } from "./receiver";

// stdout carries the MCP protocol, so every log line goes to stderr.
const log = (...args: unknown[]): void => console.error("[liftosaur-local]", ...args);

Receiver_start(LocalStore_config(), { log }).catch((e) => log(`Receiver failed: ${String(e)}`));
McpStdio_run(
  LocalTools_create({ load: LocalStore_load, commit: LocalStore_commitChange, deviceId: LocalStore_deviceId, log })
);
