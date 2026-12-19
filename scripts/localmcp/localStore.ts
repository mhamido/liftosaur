import * as crypto from "crypto";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { Storage_get } from "../../src/models/storage";
import { IStorage } from "../../src/types";
import { IEither } from "../../src/utils/types";

export const LocalStore_dir = process.env.LIFTOSAUR_LOCAL_DIR ?? path.join(os.homedir(), ".liftosaur-local");
const configPath = path.join(LocalStore_dir, "config.json");
const storagePath = path.join(LocalStore_dir, "storage.json");
const DEFAULT_PORT = 8765;
const OWNER_ONLY = 0o600;

export interface ILocalConfig {
  token: string;
  port: number;
}

export interface ILocalSnapshot {
  storage: IStorage;
  receivedAt: number;
  path: string;
}

function ensureDir(): void {
  fs.mkdirSync(LocalStore_dir, { recursive: true, mode: 0o700 });
}

function writeAtomic(filePath: string, contents: string): void {
  ensureDir();
  const tmpPath = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(tmpPath, contents, { mode: OWNER_ONLY });
  fs.renameSync(tmpPath, filePath);
}

export function LocalStore_config(): ILocalConfig {
  if (fs.existsSync(configPath)) {
    return JSON.parse(fs.readFileSync(configPath, "utf8")) as ILocalConfig;
  }
  const config: ILocalConfig = { token: crypto.randomBytes(16).toString("hex"), port: DEFAULT_PORT };
  writeAtomic(configPath, JSON.stringify(config, null, 2));
  return config;
}

export function LocalStore_save(raw: unknown): IEither<ILocalSnapshot, string[]> {
  if (raw == null || typeof raw !== "object" || Array.isArray(raw)) {
    return { success: false, error: ["Expected a JSON object with the app's storage"] };
  }
  const result = Storage_get(raw as Record<string, unknown>, false);
  if (!result.success) {
    return result;
  }
  writeAtomic(storagePath, JSON.stringify(result.data));
  cached = undefined;
  return { success: true, data: { storage: result.data, receivedAt: Date.now(), path: storagePath } };
}

let cached: { mtimeMs: number; snapshot: ILocalSnapshot } | undefined;

export function LocalStore_load(): IEither<ILocalSnapshot, string> {
  if (!fs.existsSync(storagePath)) {
    return {
      success: false,
      error: `No data yet. In the Android app, open Settings and tap "Send data to laptop". Or save a JSON export as ${storagePath}.`,
    };
  }
  const { mtimeMs } = fs.statSync(storagePath);
  if (cached != null && cached.mtimeMs === mtimeMs) {
    return { success: true, data: cached.snapshot };
  }
  const result = Storage_get(JSON.parse(fs.readFileSync(storagePath, "utf8")), false);
  if (!result.success) {
    return { success: false, error: `${storagePath} is not valid Liftosaur data: ${result.error.join("; ")}` };
  }
  const snapshot = { storage: result.data, receivedAt: mtimeMs, path: storagePath };
  cached = { mtimeMs, snapshot };
  return { success: true, data: snapshot };
}
