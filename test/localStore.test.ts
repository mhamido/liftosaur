import "mocha";
import { expect } from "chai";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import type * as LocalStoreModule from "../scripts/localmcp/localStore";
import { Storage_getDefault, Storage_updateVersions } from "../src/models/storage";
import { IStorage } from "../src/types";
import { fxDay, fxEntry, fxRecord, fxSet } from "./liftographFixtures";

type IStoreModule = typeof LocalStoreModule;

function workout(day: number): IStorage["history"][number] {
  return fxRecord(fxDay(2026, 1, day), [fxEntry("squat", [fxSet(225, 5)])]);
}

describe("LocalStore", () => {
  let dir: string;
  let store: IStoreModule;

  // LocalStore_dir is read once at import, so the folder is set before a fresh import.
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "liftosaur-local-test-"));
    process.env.LIFTOSAUR_LOCAL_DIR = dir;
    delete require.cache[require.resolve("../scripts/localmcp/localStore")];
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    store = require("../scripts/localmcp/localStore") as IStoreModule;
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    delete process.env.LIFTOSAUR_LOCAL_DIR;
  });

  function working(): IStorage {
    const loaded = store.LocalStore_load();
    if (!loaded.success) {
      throw new Error(loaded.error);
    }
    return loaded.data.storage;
  }

  it("replaces the laptop copy with the upload when nothing waits for the phone", () => {
    const upload = { ...Storage_getDefault(), history: [workout(1)] };
    const received = store.LocalStore_receiveUpload(upload);
    expect(received.success && received.data.offer).to.equal(undefined);
    expect(working().history.map((r) => r.id)).to.deep.equal([upload.history[0].id]);
    expect(fs.statSync(path.join(dir, "storage.json")).mode.toString(8).slice(-3)).to.equal("600");
  });

  it("offers pending laptop changes and keeps them through a newer upload", () => {
    const first = { ...Storage_getDefault(), history: [workout(1)] };
    store.LocalStore_receiveUpload(first);
    const before = working();
    const edited: IStorage = {
      ...before,
      settings: { ...before.settings, timers: { ...before.settings.timers, workout: 123 } },
    };
    edited._versions = Storage_updateVersions(before, edited, "laptop");
    store.LocalStore_commitChange(edited, "update_settings (timer=123)");

    const second: IStorage = { ...first, history: [workout(3), ...first.history] };
    second._versions = Storage_updateVersions(first, second, "phone");
    const received = store.LocalStore_receiveUpload(second);

    expect(received.success).to.equal(true);
    const offer = received.success ? received.data.offer : undefined;
    expect(offer?.throughSeq).to.equal(1);
    expect(offer?.descriptions).to.deep.equal(["update_settings (timer=123)"]);
    expect(working().history).to.have.length(2);
    expect(working().settings.timers.workout).to.equal(123);
  });

  it("clears applied changes and keeps ones made after the offer", () => {
    store.LocalStore_receiveUpload(Storage_getDefault());
    store.LocalStore_commitChange(working(), "first");
    store.LocalStore_commitChange(working(), "second");
    const applied = store.LocalStore_markApplied(1, working());
    expect(applied.success && applied.data.remaining).to.equal(1);
    const loaded = store.LocalStore_load();
    expect(loaded.success && loaded.data.pending.map((c) => c.description)).to.deep.equal(["second"]);
  });

  it("restores the phone's copy when the phone discards the changes", () => {
    const upload = { ...Storage_getDefault(), history: [workout(1)] };
    store.LocalStore_receiveUpload(upload);
    store.LocalStore_commitChange({ ...working(), history: [] }, "update_history_record (id=1)");
    expect(store.LocalStore_rejectPending().discarded).to.equal(1);
    expect(working().history).to.have.length(1);
  });

  it("refuses an upload that is not app storage", () => {
    const received = store.LocalStore_receiveUpload([1, 2, 3]);
    expect(received.success).to.equal(false);
    expect(fs.existsSync(path.join(dir, "phone.json"))).to.equal(false);
  });
});
