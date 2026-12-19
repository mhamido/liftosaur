import { IDI } from "../../lambda/utils/di";
import { IApiError } from "../../lambda/utils/apiv1";
import { McpToolExecutor_execute } from "../../lambda/mcp/executor";
import { IMcpToolDef, mcpTools } from "../../lambda/mcp/tools";
import {
  McpReference_getBuiltinProgram,
  McpReference_getLiftographReference,
  McpReference_getLiftohistoryReference,
  McpReference_getLiftoscriptExamples,
  McpReference_getLiftoscriptReference,
  McpReference_getProgramDesignGuide,
  McpReference_listBuiltinPrograms,
  McpReference_listExercises,
} from "../../lambda/mcp/reference";
import { UserDao } from "../../lambda/dao/userDao";
import { IStorage } from "../../src/types";
import { IEither } from "../../src/utils/types";
import { ILocalPendingChange, ILocalSnapshot } from "./localStore";
import { LocalUserDao, LocalUserDao_user, LocalUserDao_userId } from "./localUserDao";

export type ILocalToolResult = IEither<unknown, IApiError>;

export interface ILocalToolsStore {
  load: () => IEither<ILocalSnapshot, string>;
  commit: (storage: IStorage, description: string) => void;
  deviceId: string;
  log: (...args: unknown[]) => void;
}

export const LocalTools_statusToolName = "get_local_data_status";
const MAX_DESCRIBED_ARG_LENGTH = 60;

// The hosted handler answers these before the executor, so the executor does not know them.
const referenceTools: Record<string, (args: Record<string, unknown>) => ILocalToolResult> = {
  get_liftoscript_reference: () => ok(McpReference_getLiftoscriptReference()),
  get_liftoscript_examples: () => ok(McpReference_getLiftoscriptExamples()),
  get_program_design_guide: () => ok(McpReference_getProgramDesignGuide()),
  get_liftograph_reference: () => ok(McpReference_getLiftographReference()),
  get_liftohistory_reference: () => ok(McpReference_getLiftohistoryReference()),
  list_builtin_programs: () =>
    ok(
      McpReference_listBuiltinPrograms()
        .map((p) => `${p.id}: ${p.name}`)
        .join("\n")
    ),
  get_builtin_program: (args) => {
    const id = typeof args.id === "string" ? args.id : "";
    const content = McpReference_getBuiltinProgram(id);
    return content != null ? ok(content) : err(404, "not_found", `Built-in program not found: ${id}`);
  },
  list_exercises: () => ok(McpReference_listExercises().join("\n")),
};

// Friends need other users' data, which only liftosaur.com has. Deletes are left out until the
// review screen on the phone can show what a delete removes.
function isLocalTool(tool: IMcpToolDef): boolean {
  return !tool.name.includes("friend") && !tool.name.startsWith("delete_");
}

export const LocalTools_statusTool: IMcpToolDef = {
  name: LocalTools_statusToolName,
  description:
    "When the phone last synced with this laptop, what the data holds, and the laptop changes waiting for the phone to apply them. Call this first when freshness matters.",
  annotations: { title: "Local data status", readOnlyHint: true, openWorldHint: false },
  inputSchema: { type: "object", properties: {} },
};

export const LocalTools_defs: IMcpToolDef[] = [LocalTools_statusTool, ...mcpTools.filter(isLocalTool)];
const localToolNames = new Set(LocalTools_defs.map((t) => t.name));
const writeToolNames = new Set(LocalTools_defs.filter((t) => t.annotations?.readOnlyHint !== true).map((t) => t.name));

function ok(data: unknown): ILocalToolResult {
  return { success: true, data };
}

function err(status: number, code: string, message: string): ILocalToolResult {
  return { success: false, error: { status, code, message } };
}

function localDi(userDao: LocalUserDao, log: ILocalToolsStore["log"]): IDI {
  const provided: Partial<IDI> = {
    userDao: userDao as unknown as UserDao,
    log: { id: "local", log, setUser: () => undefined },
  };
  return new Proxy(provided, {
    get: (target, prop) => {
      if (prop in target) {
        return target[prop as keyof IDI];
      }
      throw new Error(`Local mode has no server service di.${String(prop)}`);
    },
  }) as IDI;
}

export function LocalTools_describe(name: string, args: Record<string, unknown>): string {
  const parts = Object.entries(args)
    .filter(
      ([, v]) =>
        typeof v === "number" || (typeof v === "string" && v.length <= MAX_DESCRIBED_ARG_LENGTH && !v.includes("\n"))
    )
    .map(([k, v]) => `${k}=${String(v)}`);
  return parts.length > 0 ? `${name} (${parts.join(", ")})` : name;
}

function statusReport(snapshot: ILocalSnapshot): Record<string, unknown> {
  const { storage } = snapshot;
  const lastWorkout = storage.history.reduce<string | undefined>(
    (latest, r) => (latest == null || r.date > latest ? r.date : latest),
    undefined
  );
  return {
    phoneSyncedAt: new Date(snapshot.receivedAt).toISOString(),
    path: snapshot.path,
    historyRecords: storage.history.length,
    lastWorkout,
    programs: storage.programs.length,
    currentProgram: storage.programs.find((p) => p.id === storage.currentProgramId)?.name,
    dashboards: storage.dashboards?.length ?? 0,
    pendingForPhone: snapshot.pending.map((c: ILocalPendingChange) => ({
      change: c.description,
      at: new Date(c.at).toISOString(),
    })),
  };
}

export function LocalTools_create(
  store: ILocalToolsStore
): (name: string, args: Record<string, unknown>) => Promise<ILocalToolResult> {
  let queue: Promise<unknown> = Promise.resolve();

  async function run(name: string, args: Record<string, unknown>): Promise<ILocalToolResult> {
    if (!localToolNames.has(name)) {
      return err(400, "unknown_tool", `The local server has no tool ${name}. Deletes and friends need the phone.`);
    }
    const reference = referenceTools[name];
    if (reference != null) {
      return reference(args);
    }
    const loaded = store.load();
    if (!loaded.success) {
      return err(404, "no_local_data", loaded.error);
    }
    if (name === LocalTools_statusToolName) {
      return ok(statusReport(loaded.data));
    }
    const dao = new LocalUserDao(structuredClone(loaded.data.storage));
    let result: ILocalToolResult;
    try {
      result = await McpToolExecutor_execute(
        name,
        args,
        LocalUserDao_userId,
        LocalUserDao_user(dao.storage),
        store.deviceId,
        localDi(dao, store.log)
      );
    } catch (e) {
      store.log(`${name} threw`, e);
      return err(500, "internal_error", `${name} failed: ${e instanceof Error ? e.message : String(e)}`);
    }
    if (result.success && dao.changed && writeToolNames.has(name)) {
      store.commit(dao.storage, LocalTools_describe(name, args));
    }
    return result;
  }

  return (name, args) => {
    const next = queue.then(() => run(name, args));
    queue = next.catch(() => undefined);
    return next;
  };
}
