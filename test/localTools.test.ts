import "mocha";
import { expect } from "chai";
import { LocalTools_create, ILocalToolResult } from "../scripts/localmcp/localTools";
import { ILocalPendingChange } from "../scripts/localmcp/localStore";
import { Storage_getDefault, Storage_mergeStorage } from "../src/models/storage";
import { IStorage } from "../src/types";
import { fxDay, fxEntry, fxRecord, fxSet, fxStats } from "./liftographFixtures";

function storageWith(overrides: Partial<IStorage>): IStorage {
  return { ...Storage_getDefault(), ...overrides };
}

interface IMemoryStore {
  storage?: IStorage;
  pending: ILocalPendingChange[];
}

function toolsOver(memory: IMemoryStore): (name: string, args: Record<string, unknown>) => Promise<ILocalToolResult> {
  return LocalTools_create({
    load: () =>
      memory.storage != null
        ? {
            success: true,
            data: { storage: memory.storage, receivedAt: 0, path: "/tmp/storage.json", pending: memory.pending },
          }
        : { success: false, error: "No data yet" },
    commit: (storage, description) => {
      memory.storage = storage;
      memory.pending.push({ seq: memory.pending.length + 1, description, at: 0 });
    },
    deviceId: "laptop",
    log: () => undefined,
  });
}

function run(name: string, args: Record<string, unknown>, storage?: IStorage): Promise<ILocalToolResult> {
  return toolsOver({ storage, pending: [] })(name, args);
}

function data<T>(outcome: ILocalToolResult): T {
  if (!outcome.success) {
    throw new Error(`Expected success, got ${outcome.error.code}: ${outcome.error.message}`);
  }
  return outcome.data as T;
}

describe("LocalTools reads", () => {
  const squat = (): ReturnType<typeof fxEntry> => fxEntry("squat", [fxSet(225, 5)]);
  const jan1 = fxRecord(fxDay(2026, 1, 1), [squat()]);
  const jan8 = fxRecord(fxDay(2026, 1, 8), [squat()]);
  const jan15 = fxRecord(fxDay(2026, 1, 15), [squat()]);
  const storage = storageWith({
    history: [jan8, jan1, jan15],
    stats: fxStats([
      [fxDay(2026, 1, 1), 180],
      [fxDay(2026, 1, 10), 178],
    ]),
  });

  it("pages history newest id first, with a cursor for the next page", async () => {
    const first = data<{ records: { id: number }[]; hasMore: boolean; nextCursor?: number }>(
      await run("get_history", { limit: "2" }, storage)
    );
    const ids = [jan1.id, jan8.id, jan15.id].sort((a, b) => b - a);
    expect(first.records.map((r) => r.id)).to.deep.equal(ids.slice(0, 2));
    expect(first.hasMore).to.equal(true);
    const second = data<{ records: { id: number }[]; hasMore: boolean }>(
      await run("get_history", { limit: "2", cursor: String(first.nextCursor) }, storage)
    );
    expect(second.records.map((r) => r.id)).to.deep.equal(ids.slice(2));
    expect(second.hasMore).to.equal(false);
  });

  it("filters history by an inclusive date range", async () => {
    const result = data<{ records: { id: number }[] }>(
      await run(
        "get_history",
        { startDate: fxDay(2026, 1, 8).toISOString(), endDate: fxDay(2026, 1, 15).toISOString() },
        storage
      )
    );
    expect(result.records.map((r) => r.id).sort()).to.deep.equal([jan8.id, jan15.id].sort());
  });

  it("rejects a date it cannot parse instead of throwing", async () => {
    const result = await run("get_history", { startDate: "not a date" }, storage);
    expect(result.success).to.equal(false);
  });

  it("serializes one history record as Liftohistory text", async () => {
    const result = data<{ id: number; text: string }>(
      await run("get_history_record", { id: String(jan8.id) }, storage)
    );
    expect(result.id).to.equal(jan8.id);
    expect(result.text).to.contain("Squat");
  });

  it("lists measurements with the newest value first, and pages one key", async () => {
    const list = data<{ measurements: { key: string; count: number; latest?: { value: string } }[] }>(
      await run("list_measurements", {}, storage)
    );
    expect(list.measurements).to.deep.include({
      key: "weight",
      category: "weight",
      count: 2,
      latest: { timestamp: fxDay(2026, 1, 10).getTime(), date: fxDay(2026, 1, 10).toISOString(), value: "178lb" },
    });
    const page = data<{ values: { value: string }[]; hasMore: boolean; nextCursor?: number }>(
      await run("get_measurement", { key: "weight", limit: 1 }, storage)
    );
    expect(page.values.map((v) => v.value)).to.deep.equal(["178lb"]);
    expect(page.nextCursor).to.equal(fxDay(2026, 1, 10).getTime());
  });

  it("reports a missing current program as not found", async () => {
    const result = await run("get_program", { id: "current" }, storage);
    expect(result.success).to.equal(false);
    expect(!result.success && result.error.status).to.equal(404);
  });

  it("runs the playground through the server executor without touching a database", async () => {
    const result = await run("run_playground", { programText: "# Week 1\n## Day 1\nSquat / 3x5 / 100lb" }, storage);
    expect(result.success).to.equal(true);
  });

  it("answers reference tools before any data has arrived", async () => {
    const result = await run("list_builtin_programs", {});
    expect(data<string>(result)).to.contain(":");
  });

  it("explains how to send data when there is no snapshot", async () => {
    const result = await run("get_history", {});
    expect(!result.success && result.error.code).to.equal("no_local_data");
  });

  it("refuses deletes and friends", async () => {
    for (const name of ["delete_program", "delete_history_record", "list_friends"]) {
      const result = await run(name, { id: "x" }, storage);
      expect(!result.success && result.error.code).to.equal("unknown_tool");
    }
  });
});

describe("LocalTools writes", () => {
  const squat = (): ReturnType<typeof fxEntry> => fxEntry("squat", [fxSet(225, 5)]);
  const programText = "# Week 1\n## Day 1\nSquat / 3x5 / 100lb";

  it("creates a program in the laptop copy and records one pending change", async () => {
    const memory: IMemoryStore = { storage: storageWith({}), pending: [] };
    const created = data<{ id: string }>(
      await toolsOver(memory)("create_program", { name: "Local", text: programText })
    );
    expect(memory.storage!.programs.map((p) => p.id)).to.deep.equal([created.id]);
    expect(memory.pending.map((c) => c.description)).to.deep.equal(["create_program (name=Local)"]);
    expect(JSON.stringify(memory.storage!._versions)).to.contain("laptop");
  });

  it("adds a measurement through the stats rows", async () => {
    const memory: IMemoryStore = { storage: storageWith({}), pending: [] };
    data(await toolsOver(memory)("add_measurement", { key: "weight", value: "180lb" }));
    expect(memory.storage!.stats.weight.weight?.map((s) => s.value.value)).to.deep.equal([180]);
    expect(memory.pending).to.have.length(1);
  });

  it("commits nothing for reads and failed writes", async () => {
    const memory: IMemoryStore = { storage: storageWith({}), pending: [] };
    const tools = toolsOver(memory);
    data(await tools("list_programs", {}));
    const bad = await tools("create_program", { name: "Broken", text: "# Week 1\n## Day 1\nSquat / 3x" });
    expect(bad.success).to.equal(false);
    expect(memory.pending).to.deep.equal([]);
  });

  it("keeps a workout the phone logged while a laptop program waited", async () => {
    const phoneStart = storageWith({ history: [fxRecord(fxDay(2026, 1, 1), [squat()])] });
    const memory: IMemoryStore = { storage: structuredClone(phoneStart), pending: [] };
    const created = data<{ id: string }>(
      await toolsOver(memory)("create_program", { name: "Local", text: programText })
    );
    const loggedOnPhone = fxRecord(fxDay(2026, 1, 3), [squat()]);
    const phoneNow: IStorage = { ...phoneStart, history: [loggedOnPhone, ...phoneStart.history] };

    const merged = Storage_mergeStorage(phoneNow, memory.storage!, "phone");

    expect(merged.programs.map((p) => p.id)).to.include(created.id);
    expect(merged.history.map((r) => r.id).sort()).to.deep.equal([loggedOnPhone.id, phoneStart.history[0].id].sort());
  });
});
