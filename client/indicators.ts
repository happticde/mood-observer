import { captureBreak, checkedChange, checkedIndicator } from "./offline.js";
import type { activeBreaks, Calendar } from "./offline.js";

export type Indicator = {
  id: string; name: string; color: "green" | "yellow" | "red"; mode: "event" | "daily";
};
type Definition = { type: "define"; indicator: Indicator; versions: string[]; order: number };
type Star = { type: "favorite"; key: string; favorite: boolean; rank: number };
export type RecordingMode = "hold" | "tap";
type Activation = { type: "activation"; mode: RecordingMode; rank: number };
export type Change = Definition | Star | Activation;
type Mark = { operation: string; favorite: boolean; rank: number };
type Current = { indicator: Indicator; versions: string[]; order: number; mark?: Mark };
export type Choice = Indicator & Omit<Current, "indicator"> & {
  favorite: boolean; alternatives: Indicator[]; duplicate: boolean;
  selection?: { day: string; versions: string[]; recovered: boolean };
};
type History = ReturnType<typeof activeBreaks>;

export const preset: Indicator = { id: "0".repeat(32), name: "Short break", color: "green", mode: "event" };

// Retain the winning rank in the pairing snapshot. An offline change on
// a phone with an earlier clock must still supersede the setting it saw.
type Preference = { mode: RecordingMode; rank: number; operation: string };
export function activation(settings: History["settings"], seed: string[] = []): Preference {
  let current: Preference = { mode: "hold", rank: 0, operation: "" };
  if (seed.length) {
    try {
      const { mode, rank, operation } = JSON.parse(seed[0]);
      checkedChange({ type: "activation", mode, rank });
      if (seed.length !== 1 || typeof operation !== "string" || !/^[a-f0-9]{32}$/.test(operation)) throw Error();
      current = { mode, rank, operation };
    } catch { throw Error("Invalid recording preference"); }
  }
  for (const { operation, change } of settings) {
    if (change?.type !== "activation") continue;
    const { mode, rank } = change;
    if (rank > current.rank || (rank === current.rank && operation > current.operation))
      current = { mode, rank, operation };
  }
  return current;
}

export function setActivation(current: Preference, mode: RecordingMode, now: number): Change {
  if (mode === current.mode) throw Error("Recording preference already set");
  return checkedChange({ type: "activation", mode, rank: Math.max(now, current.rank + 1) });
}

// Keep the verified pairing snapshot small. Only live definitions and
// the winning star (including an unstar) may cross the history boundary.
export function snapshot(items: Choice[]): string[] {
  return items.map(item => {
    if (item.duplicate || item.alternatives.length) throw Error("Resolve indicator edits before pairing");
    const { versions, order, mark } = item;
    return JSON.stringify({ indicator: checkedIndicator(item), versions, order, mark });
  });
}

function openSnapshot(text: string): Current {
  try {
    const { indicator, versions, order, mark }: Current = JSON.parse(text);
    checkedChange({ type: "define", indicator, versions, order });
    if (!versions.length) throw Error();
    if (mark) {
      checkedChange({ type: "favorite", key: indicator.id, favorite: mark.favorite, rank: mark.rank });
      if (typeof mark.operation !== "string" || !/^[a-f0-9]{32}$/.test(mark.operation)) throw Error();
    }
    return { indicator: checkedIndicator(indicator), versions, order, mark };
  } catch { throw Error("Invalid indicator settings"); }
}

// Definitions only replace the versions the editor actually saw. A phone
// can receive a new version without any right to read its predecessors.
export function catalog(settings: History["settings"], seed: string[] = [],
    active: History["active"] = [], day?: string): Choice[] {
  const definitions = new Map<string, Map<string, Definition>>();
  const marks = new Map<string, Mark>();
  function apply(operation: string, change: Change) {
    if (change.type === "activation") return;
    if (change.type === "favorite") {
      const { key, rank, favorite } = change;
      const old = marks.get(key);
      if (!old || rank > old.rank || (rank === old.rank && operation > old.operation))
        marks.set(key, { operation, favorite, rank });
      return;
    }
    const { id } = change.indicator;
    const versions = definitions.get(id) ?? new Map<string, Definition>();
    versions.set(operation, change);
    definitions.set(id, versions);
  }
  if (!(seed.length === 1 && seed[0] === preset.name)) {
    for (const encoded of seed) {
      const { indicator, versions, order, mark } = openSnapshot(encoded);
      for (const version of versions) apply(version, { type: "define", indicator, versions: [], order });
      if (mark) apply(mark.operation, { type: "favorite", key: indicator.id, ...mark });
    }
  }
  for (const { operation, change } of settings) if (change) apply(operation, change);
  const selected = new Map(active.filter(entry => entry.day === day && entry.indicator?.mode === "daily")
    .map(entry => [entry.indicator!.id, entry]));
  const items: Choice[] = [], names = new Map<string, Choice>();
  for (const [id, edits] of definitions) {
    const replaced = new Set<string>();
    for (const edit of edits.values()) for (const version of edit.versions) replaced.add(version);
    const versions = [...edits.keys()].filter(key => !replaced.has(key)).sort();
    if (!versions.length) throw Error("Invalid indicator versions");
    const { indicator, order } = edits.get(versions[0])!;
    const distinct = new Map<string, Indicator>();
    for (const version of versions) {
      const other = edits.get(version)!.indicator;
      distinct.set(JSON.stringify(other), other);
    }
    const mark = marks.get(id), row = indicator.mode === "daily" && selected.get(id);
    const item: Choice = { ...indicator, order, versions, mark, favorite: !!mark?.favorite, duplicate: false,
      selection: row ? { day: row.day, versions: row.selections!, recovered: !!row.recovered } : undefined,
      alternatives: distinct.size > 1 ? [...distinct.values()] : [] };
    const key = indicator.name.toLowerCase(), other = names.get(key);
    if (other) other.duplicate = item.duplicate = true;
    names.set(key, item);
    items.push(item);
  }
  const rank = (item: Choice) => item.mark?.favorite ? item.mark.rank : 0;
  return items.sort((a, b) => rank(b) - rank(a) || a.order - b.order || a.id.localeCompare(b.id));
}

export function recordChoice(items: Choice[], choice: Choice, time: Date, zone: Calendar) {
  const item = items.find(item => item.id === choice.id);
  if (!item || item.duplicate || item.alternatives.length ||
      JSON.stringify(item.versions) !== JSON.stringify(choice.versions)) throw Error("Indicator changed");
  const value = captureBreak(time, zone, item);
  // An open screen can outlive the account day. Yesterday's selection
  // never removes today's. A concurrent change today needs a fresh view.
  const seen = choice.selection?.day === value.day ? choice.selection : undefined;
  if (item.selection?.recovered || JSON.stringify(seen) !== JSON.stringify(item.selection))
    throw Error("Selection changed");
  if (seen) value.observation = JSON.stringify({ kind: "deselect", key: item.id, selections: seen.versions });
  return { value, removed: !!seen };
}

export function define(items: Choice[], value: Indicator, versions: string[], now: number): Change {
  const indicator = checkedIndicator({ ...value, name: value.name.trim().normalize() });
  const previous = items.find(item => item.id === indicator.id);
  if (JSON.stringify(previous?.versions ?? []) !== JSON.stringify(versions) ||
      items.some(item => item.id !== indicator.id && item.name.toLowerCase() === indicator.name.toLowerCase()))
    throw Error("Stale or duplicate indicator");
  const order = previous?.order ?? Math.max(now, ...items.map(item => item.order + 1));
  return checkedChange({ type: "define", indicator, versions, order });
}

export function star(items: Choice[], key: string, favorite: boolean, now: number): Change {
  const previous = items.find(item => item.id === key);
  if (!previous || previous.favorite === favorite) throw Error("Stale favorite");
  const rank = Math.max(now, ...items.map(item => (item.mark?.rank ?? 0) + 1));
  return checkedChange({ type: "favorite", key, favorite, rank });
}
