import { ILimitedUserDao } from "../../lambda/dao/userDao";
import { IDI } from "../../lambda/utils/di";
import { ApiV1_dateFromEpoch, IApiError } from "../../lambda/utils/apiv1";
import { err, ok } from "../../lambda/utils/apiv1Common";
import {
  MEASUREMENT_KEYS,
  categoryForKey,
  formatValue,
  sortedValues,
  unknownKeyError,
} from "../../lambda/utils/apiv1Measurements";
import { McpToolExecutor_execute } from "../../lambda/mcp/executor";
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
import { IMcpToolDef } from "../../lambda/mcp/tools";
import { LiftohistorySerializer_serialize } from "../../src/liftohistory/liftohistorySerializer";
import { PlannerProgram_generateFullText } from "../../src/pages/planner/models/plannerProgram";
import { DashboardApi_get, DashboardApi_list, DashboardApi_parsePreview } from "../../src/models/dashboardApi";
import { Dashboard_isTextTooLarge, Dashboard_maxTextBytes } from "../../src/models/dashboard";
import { DashboardPreview_summarize } from "../../src/models/dashboardPreview";
import { LiftographEngine_evaluate } from "../../src/liftograph/liftographEngine";
import { IStorage } from "../../src/types";
import { IEither } from "../../src/utils/types";
import { MathUtils_clamp } from "../../src/utils/math";
import { ILocalSnapshot } from "./localStore";

export type ILocalToolResult = IEither<unknown, IApiError>;

const LOCAL_USER_ID = "local";
const LOCAL_DEVICE_ID = "local";
const DEFAULT_PAGE_SIZE = 50;
const MAX_PAGE_SIZE = 200;
export const LocalReadTools_statusToolName = "get_local_data_status";

const noDatabase = new Proxy(
  {},
  {
    get: (_target, prop) => {
      throw new Error(`Local mode has no server database (a tool reached di.${String(prop)})`);
    },
  }
) as IDI;

const userOnlyTools = new Set([
  "run_playground",
  "get_program_stats",
  "list_custom_exercises",
  "get_custom_exercise",
  "list_gyms",
  "list_equipment",
  "get_equipment",
  "list_exercise_data",
  "get_exercise_data",
]);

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

const snapshotTools: Record<string, (storage: IStorage, args: Record<string, unknown>) => ILocalToolResult> = {
  get_history: getHistory,
  get_history_record: getHistoryRecord,
  list_programs: (storage) =>
    ok({
      programs: storage.programs.map((p) => ({ id: p.id, name: p.name, isCurrent: p.id === storage.currentProgramId })),
    }),
  get_program: getProgram,
  list_dashboards: (storage) => ok({ dashboards: DashboardApi_list(storage) }),
  get_dashboard: (storage, args) => {
    const result = DashboardApi_get(storage, typeof args.id === "string" ? args.id : "");
    return result.success ? ok(result.data) : err(404, "not_found", result.error.message);
  },
  run_dashboard: runDashboard,
  list_measurements: listMeasurements,
  get_measurement: getMeasurement,
};

export const LocalReadTools_names: string[] = [
  ...Object.keys(referenceTools),
  ...userOnlyTools,
  ...Object.keys(snapshotTools),
];

export const LocalReadTools_statusTool: IMcpToolDef = {
  name: LocalReadTools_statusToolName,
  description:
    "When the phone last sent its data to this laptop, and how much it holds. All other tools read that snapshot, so call this first when freshness matters.",
  annotations: { title: "Local data status", readOnlyHint: true, openWorldHint: false },
  inputSchema: { type: "object", properties: {} },
};

export async function LocalReadTools_execute(
  name: string,
  args: Record<string, unknown>,
  loadSnapshot: () => IEither<ILocalSnapshot, string>
): Promise<ILocalToolResult> {
  const reference = referenceTools[name];
  if (reference != null) {
    return reference(args);
  }
  const loaded = loadSnapshot();
  if (!loaded.success) {
    return err(404, "no_local_data", loaded.error);
  }
  const { storage } = loaded.data;
  if (name === LocalReadTools_statusToolName) {
    return ok(status(loaded.data));
  }
  const snapshotTool = snapshotTools[name];
  if (snapshotTool != null) {
    return snapshotTool(storage, args);
  }
  if (userOnlyTools.has(name)) {
    return McpToolExecutor_execute(name, args, LOCAL_USER_ID, localUser(storage), LOCAL_DEVICE_ID, noDatabase);
  }
  return err(400, "unknown_tool", `Unknown tool: ${name}. The local server is read-only.`);
}

function localUser(storage: IStorage): ILimitedUserDao {
  return { id: LOCAL_USER_ID, email: storage.email ?? "", createdAt: 0, storage };
}

function status(snapshot: ILocalSnapshot): Record<string, unknown> {
  const { storage } = snapshot;
  const lastWorkout = storage.history.reduce<string | undefined>(
    (latest, r) => (latest == null || r.date > latest ? r.date : latest),
    undefined
  );
  return {
    receivedAt: new Date(snapshot.receivedAt).toISOString(),
    path: snapshot.path,
    historyRecords: storage.history.length,
    lastWorkout,
    programs: storage.programs.length,
    currentProgram: storage.programs.find((p) => p.id === storage.currentProgramId)?.name,
    dashboards: storage.dashboards?.length ?? 0,
  };
}

function pageSize(raw: unknown): number {
  const parsed = parseInt(String(raw ?? ""), 10);
  return isNaN(parsed) ? DEFAULT_PAGE_SIZE : MathUtils_clamp(parsed, 1, MAX_PAGE_SIZE);
}

function optionalNumber(raw: unknown): IEither<number | undefined, IApiError> {
  if (raw == null || raw === "") {
    return { success: true, data: undefined };
  }
  const parsed = Number(raw);
  return Number.isFinite(parsed)
    ? { success: true, data: parsed }
    : { success: false, error: { status: 400, code: "invalid_input", message: `Not a number: ${String(raw)}` } };
}

function parseDate(raw: unknown): string | undefined {
  const asNum = Number(raw);
  const date = !isNaN(asNum) && asNum > 1000000000 ? ApiV1_dateFromEpoch(asNum) : new Date(String(raw));
  return isNaN(date.getTime()) ? undefined : date.toISOString();
}

function getHistory(storage: IStorage, args: Record<string, unknown>): ILocalToolResult {
  const limit = pageSize(args.limit);
  const newestFirst = [...storage.history].sort((a, b) => b.id - a.id);
  let candidates;
  if (args.startDate != null && args.startDate !== "") {
    const startDate = parseDate(args.startDate);
    const endDate = args.endDate != null && args.endDate !== "" ? parseDate(args.endDate) : undefined;
    if (startDate == null || (args.endDate != null && args.endDate !== "" && endDate == null)) {
      return err(400, "invalid_input", "startDate and endDate must be ISO dates or epoch timestamps");
    }
    candidates = newestFirst.filter((r) =>
      endDate != null ? r.date >= startDate && r.date <= endDate : r.date > startDate
    );
  } else {
    const cursor = optionalNumber(args.cursor);
    if (!cursor.success) {
      return cursor;
    }
    candidates = cursor.data != null ? newestFirst.filter((r) => r.id < cursor.data!) : newestFirst;
  }
  const records = candidates.slice(0, limit);
  const hasMore = candidates.length > limit;
  return ok({
    records: records.map((r) => ({ id: r.id, text: LiftohistorySerializer_serialize(r, storage.settings) })),
    hasMore,
    nextCursor: hasMore && records.length > 0 ? records[records.length - 1].id : undefined,
  });
}

function getHistoryRecord(storage: IStorage, args: Record<string, unknown>): ILocalToolResult {
  const id = parseInt(String(args.id ?? ""), 10);
  if (!Number.isFinite(id)) {
    return err(400, "invalid_input", "Invalid history record id");
  }
  const record = storage.history.find((r) => r.id === id);
  return record != null
    ? ok({ id: record.id, text: LiftohistorySerializer_serialize(record, storage.settings) })
    : err(404, "not_found", "History record not found");
}

function getProgram(storage: IStorage, args: Record<string, unknown>): ILocalToolResult {
  const id = args.id === "current" ? storage.currentProgramId : (args.id as string | undefined);
  if (!id) {
    return err(404, "not_found", "No current program set");
  }
  const program = storage.programs.find((p) => p.id === id);
  if (program == null) {
    return err(404, "not_found", "Program not found");
  }
  if (!program.planner) {
    return err(400, "invalid_input", "Program uses legacy format and cannot be represented as text");
  }
  return ok({
    id: program.id,
    name: program.name,
    text: PlannerProgram_generateFullText(program.planner.weeks),
    isCurrent: program.id === storage.currentProgramId,
  });
}

function runDashboard(storage: IStorage, args: Record<string, unknown>): ILocalToolResult {
  const input = DashboardApi_parsePreview(args);
  if (!input.success) {
    return err(400, "invalid_input", input.error);
  }
  if (Dashboard_isTextTooLarge(input.data.text)) {
    return err(400, "invalid_input", `Dashboard text is larger than ${Dashboard_maxTextBytes / 1024} KB`);
  }
  const now = Date.now();
  const result = LiftographEngine_evaluate(input.data.text, {
    history: storage.history,
    stats: storage.stats,
    settings: storage.settings,
    today: now,
  });
  return ok(DashboardPreview_summarize(input.data.text, result, storage.settings, now));
}

function listMeasurements(storage: IStorage): ILocalToolResult {
  const measurements = MEASUREMENT_KEYS.map((key) => {
    const category = categoryForKey(key)!;
    const values = sortedValues(storage.stats, key, category);
    return {
      key,
      category,
      count: values.length,
      latest: values.length > 0 ? formatValue(key, values[0]) : undefined,
    };
  }).filter((m) => m.count > 0);
  return ok({ measurements });
}

function getMeasurement(storage: IStorage, args: Record<string, unknown>): ILocalToolResult {
  const key = String(args.key ?? "");
  const category = categoryForKey(key);
  if (category == null) {
    return unknownKeyError(key);
  }
  const cursor = optionalNumber(args.cursor);
  if (!cursor.success) {
    return cursor;
  }
  const limit = pageSize(args.limit);
  const values = sortedValues(storage.stats, key, category).filter(
    (v) => cursor.data == null || v.timestamp < cursor.data
  );
  const page = values.slice(0, limit);
  const hasMore = values.length > limit;
  return ok({
    key,
    category,
    values: page.map((v) => formatValue(key, v)),
    hasMore,
    nextCursor: hasMore && page.length > 0 ? page[page.length - 1].timestamp : undefined,
  });
}
