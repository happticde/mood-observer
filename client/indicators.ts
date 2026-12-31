import { captureBreak, checkedChange, checkedIndicator } from "./offline.js";
import type { activeBreaks, Calendar } from "./offline.js";

export type Indicator = {
  id: string; name: string; color: "green" | "yellow" | "red"; mode: "event" | "daily";
};
type Definition = { type: "define"; indicator: Indicator; versions: string[]; order: number };
type Star = { type: "favorite"; key: string; favorite: boolean; rank: number };
export type RecordingMode = "hold" | "tap";
type Activation = { type: "activation"; mode: RecordingMode; rank: number };
type Prompt = { type: "prompt"; target: string; rank: number; notify?: string };
type PromptReceived = { type: "prompt-received"; prompt: string; enrollment: string };
export type PromptChoice = "off" | "desktop" | "phone";
export type Change = Definition | Star | Activation | Prompt | PromptReceived;
type Mark = { operation: string; favorite: boolean; rank: number };
type Current = { indicator: Indicator; versions: string[]; order: number; mark?: Mark };
type Snapshot = Current & { superseded?: string[] };
export type Choice = Indicator & Omit<Current, "indicator"> & {
  favorite: boolean; alternatives: Indicator[]; duplicate: boolean;
  selection?: { day: string; versions: string[]; recovered: boolean };
};
type History = ReturnType<typeof activeBreaks>;

export const preset: Indicator = { id: "0".repeat(32), name: "Short break", color: "green", mode: "event" };

// Retain the winning rank in the pairing snapshot. An offline change on
// a phone with an earlier clock must still supersede the setting it saw.
type Preference<T> = T & { rank: number; operation: string };
type Recording = Preference<{ mode: RecordingMode }>;
type DailyPrompt = Preference<{ target: string }>;

export function preferences(settings: History["settings"], seed: string[] = []) {
  let recording: Recording = { mode: "hold", rank: 0, operation: "" };
  let prompt: DailyPrompt = { target: "off", rank: 0, operation: "" };
  // Existing pairing snapshots contain just the recording mode. Each
  // preference has its own winner, even if both devices edited offline.
  for (const encoded of seed) {
    try {
      const data = JSON.parse(encoded);
      const { mode, target, rank, operation } = data;
      if (Object.keys(data).length !== 3 || typeof operation !== "string" || !/^[a-f0-9]{32}$/.test(operation))
        throw Error();
      if (mode !== undefined && !recording.operation) {
        checkedChange({ type: "activation", mode, rank });
        recording = { mode, rank, operation };
      } else if (target !== undefined && !prompt.operation) {
        checkedChange({ type: "prompt", target, rank });
        prompt = { target, rank, operation };
      } else throw Error();
    } catch { throw Error("Invalid personal preference"); }
  }
  const newer = (current: Preference<unknown>, rank: number, operation: string) =>
    rank > current.rank || (rank === current.rank && operation > current.operation);
  for (const { operation, change } of settings) {
    if (change?.type === "activation" && newer(recording, change.rank, operation))
      recording = { mode: change.mode, rank: change.rank, operation };
    if (change?.type === "prompt" && newer(prompt, change.rank, operation))
      prompt = { target: change.target, rank: change.rank, operation };
  }
  return { recording, prompt };
}

export function activation(settings: History["settings"], seed?: string[]) {
  return preferences(settings, seed).recording;
}

export function setActivation(current: Recording, mode: RecordingMode, now: number): Change {
  if (mode === current.mode) throw Error("Recording preference already set");
  return checkedChange({ type: "activation", mode, rank: Math.max(now, current.rank + 1) });
}

// A server commit says nothing about which selection the other browser saw.
// Match both IDs so a late reply cannot confirm a later switch to the same device.
export function pendingPrompt<T extends History["settings"][number]>(settings: T[], current: DailyPrompt, peer: string) {
  const request = settings.find(({ operation, change }) => operation === current.operation &&
    change?.type === "prompt" && change.notify === peer);
  if (request && !settings.some(({ change }) => change?.type === "prompt-received" &&
      change.prompt === current.operation && change.enrollment === peer)) return request;
}

export function promptReceipt(settings: History["settings"], enrollment: string) {
  const { prompt } = preferences(settings);
  const request = pendingPrompt(settings, prompt, enrollment);
  if (!request) return;
  const change: PromptReceived = { type: "prompt-received", prompt: prompt.operation, enrollment };
  return { day: request.day, calendar: request.calendar, observation: JSON.stringify({ kind: "setting", change }) };
}

export function setPrompt(current: DailyPrompt, choice: PromptChoice,
    pair: { desktop: string; active?: object; target?: string; applicant?: boolean }, now: number,
    settings: History["settings"] = []): Change {
  const target = choice === "off" ? "off" : choice === "desktop" ? pair.desktop
    : choice === "phone" && pair.active ? pair.target : undefined;
  if (!target || target === current.target) throw Error("Check the daily prompt device");
  const peer = pair.active && (pair.applicant ? pair.desktop : pair.target);
  // Keep the warning through an unconfirmed switch back or disable.
  const notify = peer && (current.target === peer || target === peer || pendingPrompt(settings, current, peer))
    ? peer : undefined;
  return checkedChange({ type: "prompt", target, rank: Math.max(now, current.rank + 1), notify });
}

// A zone change can put the replacement before the first day while its
// predecessor is still eligible. Any subset of the eligible edits may
// arrive first. Only their IDs can be needed to suppress stale versions.
export function snapshot(settings: History["settings"], firstDay: string): string[] {
  const eligible = new Map<string, Set<string>>();
  for (const { day, operation, change } of settings) {
    if (day < firstDay || change?.type !== "define") continue;
    const { id } = change.indicator;
    const ids = eligible.get(id) ?? new Set<string>();
    ids.add(operation);
    eligible.set(id, ids);
  }
  return catalog(settings).map(item => {
    if (item.duplicate || item.alternatives.length) throw Error("Resolve indicator edits before pairing");
    const { versions, order, mark } = item;
    const superseded = [...(eligible.get(item.id) ?? [])].filter(id => !versions.includes(id)).sort();
    const current: Snapshot = { indicator: checkedIndicator(item), versions, order, mark };
    if (superseded.length) current.superseded = superseded;
    return JSON.stringify(current);
  });
}

function openSnapshot(text: string): Snapshot {
  try {
    const { indicator, versions, order, mark, superseded }: Snapshot = JSON.parse(text);
    checkedChange({ type: "define", indicator, versions, order });
    if (!versions.length) throw Error();
    if (superseded !== undefined) {
      if (!Array.isArray(superseded)) throw Error();
      checkedChange({ type: "define", indicator, versions: [...versions, ...superseded], order });
    }
    if (mark) {
      checkedChange({ type: "favorite", key: indicator.id, favorite: mark.favorite, rank: mark.rank });
      if (typeof mark.operation !== "string" || !/^[a-f0-9]{32}$/.test(mark.operation)) throw Error();
    }
    return { indicator: checkedIndicator(indicator), versions, order, mark, superseded };
  } catch { throw Error("Invalid indicator settings"); }
}

// Definitions only replace the versions the editor actually saw. A phone
// can receive a new version without any right to read its predecessors.
export function catalog(settings: History["settings"], seed: string[] = [],
    active: History["active"] = [], day?: string): Choice[] {
  const definitions = new Map<string, Map<string, Definition>>();
  const superseded = new Map<string, string[]>();
  const marks = new Map<string, Mark>();
  function apply(operation: string, change: Change) {
    if (change.type === "activation" || change.type === "prompt" || change.type === "prompt-received") return;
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
      const { indicator, versions, order, mark, superseded: prior } = openSnapshot(encoded);
      if (prior) superseded.set(indicator.id, prior);
      for (const version of versions) apply(version, { type: "define", indicator, versions: [], order });
      if (mark) apply(mark.operation, { type: "favorite", key: indicator.id, ...mark });
    }
  }
  for (const { operation, change } of settings) if (change) apply(operation, change);
  const selected = new Map(active.filter(entry => entry.day === day && entry.indicator?.mode === "daily")
    .map(entry => [entry.indicator!.id, entry]));
  const items: Choice[] = [], names = new Map<string, Choice>();
  for (const [id, edits] of definitions) {
    // A replay of the current definition can overwrite its snapshot row.
    // Keep the approved replacements independent of the delivery order.
    const replaced = new Set(superseded.get(id));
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
