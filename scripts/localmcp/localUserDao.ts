import { ILimitedUserDao } from "../../lambda/dao/userDao";
import { Storage_updateVersions } from "../../src/models/storage";
import { IDashboard, IHistoryRecord, IPartialStorage, IProgram, IStats, IStorage } from "../../src/types";

export const LocalUserDao_userId = "local";

type IStatType = "weight" | "length" | "percentage" | "health";
type IStatValue = { timestamp: number };
type IStatBuckets = Partial<Record<string, IStatValue[]>>;
const STAT_TYPES: IStatType[] = ["weight", "length", "percentage", "health"];

// The hosted user row holds everything except these four, which live in their own tables and are
// written row by row through save*/delete*. Mirroring that split keeps the hosted write code correct here.
export function LocalUserDao_rowStorage(storage: IPartialStorage): IPartialStorage {
  const { history: _history, programs: _programs, stats: _stats, dashboards: _dashboards, ...row } = storage;
  return row;
}

export function LocalUserDao_user(storage: IStorage): ILimitedUserDao {
  return {
    id: LocalUserDao_userId,
    email: storage.email ?? "",
    createdAt: 0,
    storage: LocalUserDao_rowStorage(storage),
  };
}

function upsert<T, K>(items: T[], item: T, keyOf: (t: T) => K): T[] {
  const key = keyOf(item);
  const index = items.findIndex((t) => keyOf(t) === key);
  return index === -1 ? [...items, item] : items.map((t, i) => (i === index ? item : t));
}

function newestFirst<T extends IStatValue>(values: T[]): T[] {
  return [...values].sort((a, b) => b.timestamp - a.timestamp);
}

// Stands in for lambda/dao/userDao's UserDao (through IDI.userDao), on a whole IStorage in memory.
// Only the methods the MCP executor's tools reach are here; any other call fails with "is not a function".
export class LocalUserDao {
  public changed = false;

  constructor(
    public storage: IStorage,
    private readonly now: () => number = Date.now
  ) {}

  private statBuckets(type: IStatType): IStatBuckets {
    return (this.storage.stats[type] ?? {}) as IStatBuckets;
  }

  private statValues(key: string): IStatValue[] {
    for (const type of STAT_TYPES) {
      const values = this.statBuckets(type)[key];
      if (values != null) {
        return values;
      }
    }
    return [];
  }

  private setStats(stats: IStats): void {
    this.storage = { ...this.storage, stats };
    this.changed = true;
  }

  public async getHistoryByUserId(
    _userId: string,
    args: { limit?: number; after?: number; ids?: number[] } = {}
  ): Promise<IHistoryRecord[]> {
    if (args.ids != null) {
      const ids = new Set(args.ids);
      return this.storage.history.filter((r) => ids.has(r.id));
    }
    const records = [...this.storage.history]
      .sort((a, b) => b.id - a.id)
      .filter((r) => args.after == null || r.id < args.after);
    return args.limit != null ? records.slice(0, args.limit) : records;
  }

  public async getUserAndHistory(
    _userId: string,
    startDate: string,
    endDate?: string
  ): Promise<ILimitedUserDao & { storage: { history: IHistoryRecord[] } }> {
    const history = this.storage.history
      .filter((r) => (endDate != null ? r.date >= startDate && r.date <= endDate : r.date > startDate))
      .sort((a, b) => b.date.localeCompare(a.date));
    const user = LocalUserDao_user(this.storage);
    return { ...user, storage: { ...user.storage, history } };
  }

  public async getProgramsByUserId(_userId: string, args: { ids?: string[] } = {}): Promise<IProgram[]> {
    const ids = args.ids != null ? new Set(args.ids) : undefined;
    return this.storage.programs.filter((p) => ids == null || ids.has(p.id));
  }

  public async getProgram(_userId: string, id: string): Promise<IProgram | undefined> {
    return this.storage.programs.find((p) => p.id === id);
  }

  public async getDashboardsByUserId(_userId: string, args: { ids?: string[] } = {}): Promise<IDashboard[]> {
    const ids = args.ids != null ? new Set(args.ids) : undefined;
    return (this.storage.dashboards ?? []).filter((d) => ids == null || ids.has(d.id));
  }

  public async getStatsByUserId(_userId: string): Promise<IStats> {
    return structuredClone(this.storage.stats);
  }

  public async getStatsPage(
    _userId: string,
    args: { statKey: string; beforeTimestamp?: number; limit: number }
  ): Promise<IStatValue[]> {
    return newestFirst(this.statValues(args.statKey))
      .filter((v) => args.beforeTimestamp == null || v.timestamp < args.beforeTimestamp)
      .slice(0, args.limit);
  }

  public async getLastBodyweightStats(_userId: string): Promise<IStats> {
    const weight = newestFirst(this.storage.stats.weight.weight ?? []).slice(0, 10);
    return { weight: { weight }, length: {}, percentage: {} };
  }

  public async migrateStoredStorage(
    user: ILimitedUserDao
  ): Promise<{ success: true; data: { user: ILimitedUserDao; migrated: false } }> {
    return { success: true, data: { user, migrated: false } };
  }

  public async applyStorageUpdate(
    user: ILimitedUserDao,
    buildNewStorage: (oldStorage: IPartialStorage) => IPartialStorage,
    deviceId: string,
    sideEffects?: Promise<unknown>[]
  ): Promise<void> {
    const next = buildNewStorage(user.storage);
    next.originalId = this.now();
    next._versions = Storage_updateVersions(user.storage, next, deviceId);
    user.storage = next;
    await Promise.all([this.store(user), ...(sideEffects ?? [])]);
  }

  public async store(user: ILimitedUserDao): Promise<void> {
    this.storage = { ...this.storage, ...LocalUserDao_rowStorage(user.storage) };
    this.changed = true;
  }

  public async saveHistoryRecord(_userId: string, record: IHistoryRecord): Promise<void> {
    this.storage = { ...this.storage, history: upsert(this.storage.history, record, (r) => r.id) };
    this.changed = true;
  }

  public async deleteHistoryRecord(_userId: string, id: number): Promise<void> {
    this.storage = { ...this.storage, history: this.storage.history.filter((r) => r.id !== id) };
    this.changed = true;
  }

  public async saveProgram(_userId: string, program: IProgram): Promise<void> {
    this.storage = { ...this.storage, programs: upsert(this.storage.programs, program, (p) => p.id) };
    this.changed = true;
  }

  public async saveProgramRevision(): Promise<string | undefined> {
    return undefined;
  }

  public async deleteProgram(_userId: string, id: string): Promise<void> {
    this.storage = { ...this.storage, programs: this.storage.programs.filter((p) => p.id !== id) };
    this.changed = true;
  }

  public async saveDashboard(_userId: string, dashboard: IDashboard): Promise<void> {
    this.storage = { ...this.storage, dashboards: upsert(this.storage.dashboards ?? [], dashboard, (d) => d.id) };
    this.changed = true;
  }

  public async deleteDashboard(_userId: string, id: string): Promise<void> {
    this.storage = { ...this.storage, dashboards: (this.storage.dashboards ?? []).filter((d) => d.id !== id) };
    this.changed = true;
  }

  public async saveStat(_userId: string, statKey: string, type: IStatType, stat: IStatValue): Promise<void> {
    const stats = structuredClone(this.storage.stats);
    const buckets = (stats[type] ?? {}) as IStatBuckets;
    buckets[statKey] = upsert(buckets[statKey] ?? [], stat, (v) => v.timestamp);
    (stats as unknown as Record<IStatType, IStatBuckets>)[type] = buckets;
    this.setStats(stats);
  }

  public async deleteStat(_userId: string, statKey: string, timestamp: number): Promise<void> {
    const stats = structuredClone(this.storage.stats);
    for (const type of STAT_TYPES) {
      const buckets = stats[type] as IStatBuckets | undefined;
      const values = buckets?.[statKey];
      if (buckets != null && values != null) {
        buckets[statKey] = values.filter((v) => v.timestamp !== timestamp);
      }
    }
    this.setStats(stats);
  }
}
