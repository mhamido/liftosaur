import * as crypto from "crypto";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { Storage_get, Storage_mergeStorage } from "../../src/models/storage";
import { IStorage } from "../../src/types";
import { IEither } from "../../src/utils/types";

export const LocalStore_dir = process.env.LIFTOSAUR_LOCAL_DIR ?? path.join(os.homedir(), ".liftosaur-local");
export const LocalStore_deviceId = "laptop";
const configPath = path.join(LocalStore_dir, "config.json");
const phonePath = path.join(LocalStore_dir, "phone.json");
const workingPath = path.join(LocalStore_dir, "storage.json");
const pendingPath = path.join(LocalStore_dir, "pending.json");
const backupsDir = path.join(LocalStore_dir, "backups");
const DEFAULT_PORT = 8765;
const BACKUPS_KEPT = 20;
const OWNER_ONLY = 0o600;

export interface ILocalConfig {
  token: string;
  port: number;
}

export interface ILocalPendingChange {
  seq: number;
  description: string;
  at: number;
}

interface IPendingFile {
  nextSeq: number;
  changes: ILocalPendingChange[];
}

export interface ILocalSnapshot {
  storage: IStorage;
  receivedAt: number;
  path: string;
  pending: ILocalPendingChange[];
}

export interface ILocalOffer {
  throughSeq: number;
  descriptions: string[];
  storage: IStorage;
}

function ensureDir(dir: string): void {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
}

function writeAtomic(filePath: string, contents: string): void {
  ensureDir(path.dirname(filePath));
  const tmpPath = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(tmpPath, contents, { mode: OWNER_ONLY });
  fs.renameSync(tmpPath, filePath);
}

function readJson<T>(filePath: string): T | undefined {
  return fs.existsSync(filePath) ? (JSON.parse(fs.readFileSync(filePath, "utf8")) as T) : undefined;
}

function validate(raw: unknown): IEither<IStorage, string[]> {
  if (raw == null || typeof raw !== "object" || Array.isArray(raw)) {
    return { success: false, error: ["Expected a JSON object with the app's storage"] };
  }
  return Storage_get(raw as Record<string, unknown>, false);
}

function readPending(): IPendingFile {
  return readJson<IPendingFile>(pendingPath) ?? { nextSeq: 1, changes: [] };
}

function writePending(pending: IPendingFile): void {
  writeAtomic(pendingPath, JSON.stringify(pending, null, 2));
}

function readWorking(): IStorage | undefined {
  return readJson<IStorage>(workingPath);
}

function writeWorking(storage: IStorage): void {
  writeAtomic(workingPath, JSON.stringify(storage));
  cached = undefined;
}

function backup(storage: IStorage): void {
  ensureDir(backupsDir);
  writeAtomic(path.join(backupsDir, `${Date.now()}.json`), JSON.stringify(storage));
  const files = fs.readdirSync(backupsDir).filter((f) => f.endsWith(".json"));
  files
    .sort()
    .slice(0, Math.max(0, files.length - BACKUPS_KEPT))
    .forEach((f) => fs.unlinkSync(path.join(backupsDir, f)));
}

function offerFor(pending: IPendingFile, storage: IStorage): ILocalOffer | undefined {
  if (pending.changes.length === 0) {
    return undefined;
  }
  return {
    throughSeq: pending.changes[pending.changes.length - 1].seq,
    descriptions: pending.changes.map((c) => c.description),
    storage,
  };
}

export function LocalStore_config(): ILocalConfig {
  const existing = readJson<ILocalConfig>(configPath);
  if (existing != null) {
    return existing;
  }
  const config: ILocalConfig = { token: crypto.randomBytes(16).toString("hex"), port: DEFAULT_PORT };
  writeAtomic(configPath, JSON.stringify(config, null, 2));
  return config;
}

// The phone's upload always lands in phone.json. Laptop edits that the phone has not taken yet stay in
// storage.json, so the upload is merged into them; without pending edits the upload replaces it.
export function LocalStore_receiveUpload(raw: unknown): IEither<{ storage: IStorage; offer?: ILocalOffer }, string[]> {
  const upload = validate(raw);
  if (!upload.success) {
    return upload;
  }
  backup(upload.data);
  writeAtomic(phonePath, JSON.stringify(upload.data));
  const pending = readPending();
  const working = readWorking();
  const next =
    pending.changes.length > 0 && working != null
      ? Storage_mergeStorage(working, upload.data, LocalStore_deviceId)
      : upload.data;
  writeWorking(next);
  return { success: true, data: { storage: next, offer: offerFor(pending, next) } };
}

export function LocalStore_commitChange(storage: IStorage, description: string): void {
  writeWorking(storage);
  const pending = readPending();
  writePending({
    nextSeq: pending.nextSeq + 1,
    changes: [...pending.changes, { seq: pending.nextSeq, description, at: Date.now() }],
  });
}

export function LocalStore_markApplied(throughSeq: number, raw: unknown): IEither<{ remaining: number }, string[]> {
  const merged = validate(raw);
  if (!merged.success) {
    return merged;
  }
  writeAtomic(phonePath, JSON.stringify(merged.data));
  const pending = readPending();
  const remaining = pending.changes.filter((c) => c.seq > throughSeq);
  const working = readWorking();
  writeWorking(
    remaining.length > 0 && working != null
      ? Storage_mergeStorage(working, merged.data, LocalStore_deviceId)
      : merged.data
  );
  writePending({ nextSeq: pending.nextSeq, changes: remaining });
  return { success: true, data: { remaining: remaining.length } };
}

export function LocalStore_rejectPending(): { discarded: number } {
  const pending = readPending();
  const phone = readJson<IStorage>(phonePath);
  if (phone != null) {
    writeWorking(phone);
  }
  writePending({ nextSeq: pending.nextSeq, changes: [] });
  return { discarded: pending.changes.length };
}

let cached: { mtimeMs: number; storage: IStorage } | undefined;

export function LocalStore_load(): IEither<ILocalSnapshot, string> {
  if (!fs.existsSync(workingPath)) {
    return {
      success: false,
      error: `No data yet. In the Android app, open Settings and tap "Sync with laptop". Or save a JSON export as ${workingPath}.`,
    };
  }
  const { mtimeMs } = fs.statSync(workingPath);
  let storage = cached != null && cached.mtimeMs === mtimeMs ? cached.storage : undefined;
  if (storage == null) {
    const result = validate(JSON.parse(fs.readFileSync(workingPath, "utf8")));
    if (!result.success) {
      return { success: false, error: `${workingPath} is not valid Liftosaur data: ${result.error.join("; ")}` };
    }
    storage = result.data;
    cached = { mtimeMs, storage };
  }
  const phoneMtime = fs.existsSync(phonePath) ? fs.statSync(phonePath).mtimeMs : mtimeMs;
  return {
    success: true,
    data: { storage, receivedAt: phoneMtime, path: workingPath, pending: readPending().changes },
  };
}
