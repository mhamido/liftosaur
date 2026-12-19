import { IStorage } from "../types";

interface INamed {
  id: string | number;
  label: string;
  value: unknown;
}

const MAX_LINES = 12;
const STAT_TYPES = ["weight", "length", "percentage", "health"] as const;

function compare(kind: string, before: INamed[], after: INamed[]): string[] {
  const beforeById = new Map(before.map((item) => [item.id, item]));
  const afterById = new Map(after.map((item) => [item.id, item]));
  const lines: string[] = [];
  for (const item of after) {
    const old = beforeById.get(item.id);
    if (old == null) {
      lines.push(`New ${kind}: ${item.label}`);
    } else if (JSON.stringify(old.value) !== JSON.stringify(item.value)) {
      lines.push(`Changed ${kind}: ${item.label}`);
    }
  }
  for (const item of before) {
    if (!afterById.has(item.id)) {
      lines.push(`Removed ${kind}: ${item.label}`);
    }
  }
  return lines;
}

function workoutLabel(date: string): string {
  return date.slice(0, 10);
}

function statValues(storage: IStorage, key: string): unknown[] {
  for (const type of STAT_TYPES) {
    const values = (storage.stats[type] as Record<string, unknown[] | undefined> | undefined)?.[key];
    if (values != null) {
      return values;
    }
  }
  return [];
}

function measurementLines(before: IStorage, after: IStorage): string[] {
  const keys = new Set(
    STAT_TYPES.flatMap((type) => [...Object.keys(before.stats[type] ?? {}), ...Object.keys(after.stats[type] ?? {})])
  );
  const lines: string[] = [];
  for (const key of keys) {
    const beforeValues = statValues(before, key);
    const afterValues = statValues(after, key);
    if (JSON.stringify(beforeValues) !== JSON.stringify(afterValues)) {
      lines.push(afterValues.length > beforeValues.length ? `New ${key} measurement` : `Changed ${key} measurements`);
    }
  }
  return lines;
}

function settingsLines(before: IStorage, after: IStorage): string[] {
  const { gyms: beforeGyms, exercises: beforeExercises, exerciseData: beforeData, ...beforeRest } = before.settings;
  const { gyms: afterGyms, exercises: afterExercises, exerciseData: afterData, ...afterRest } = after.settings;
  const lines = [
    ...compare(
      "gym",
      beforeGyms.map((g) => ({ id: g.id, label: g.name, value: g })),
      afterGyms.map((g) => ({ id: g.id, label: g.name, value: g }))
    ),
    ...compare(
      "custom exercise",
      Object.values(beforeExercises).flatMap((e) => (e != null ? [{ id: e.id, label: e.name, value: e }] : [])),
      Object.values(afterExercises).flatMap((e) => (e != null ? [{ id: e.id, label: e.name, value: e }] : []))
    ),
  ];
  if (JSON.stringify(beforeData) !== JSON.stringify(afterData)) {
    lines.push("Changed exercise settings (rounding, 1RM)");
  }
  if (JSON.stringify(beforeRest) !== JSON.stringify(afterRest)) {
    lines.push("Changed app settings");
  }
  return lines;
}

export function LaptopChangeSummary_describe(before: IStorage, after: IStorage): string[] {
  const lines = [
    ...compare(
      "program",
      before.programs.map((p) => ({ id: p.id, label: p.name, value: p })),
      after.programs.map((p) => ({ id: p.id, label: p.name, value: p }))
    ),
    ...(before.currentProgramId !== after.currentProgramId
      ? [`Current program: ${after.programs.find((p) => p.id === after.currentProgramId)?.name ?? "none"}`]
      : []),
    ...compare(
      "workout",
      before.history.map((r) => ({ id: r.id, label: workoutLabel(r.date), value: r })),
      after.history.map((r) => ({ id: r.id, label: workoutLabel(r.date), value: r }))
    ),
    ...compare(
      "dashboard",
      (before.dashboards ?? []).map((d) => ({ id: d.id, label: d.name, value: d })),
      (after.dashboards ?? []).map((d) => ({ id: d.id, label: d.name, value: d }))
    ),
    ...measurementLines(before, after),
    ...settingsLines(before, after),
  ];
  return lines.length > MAX_LINES
    ? [...lines.slice(0, MAX_LINES - 1), `…and ${lines.length - (MAX_LINES - 1)} more`]
    : lines;
}
