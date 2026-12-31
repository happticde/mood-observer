import type { Change, Indicator } from "./indicators.js";
import type { Signal } from "./daily-signal.js";
import type { Grant } from "./vault.js";

export type Edit = { operation: string; intent: string };
export type RecoveredEdit = Edit & { generation: string; limited: boolean };
type LocalRecords = { records: Edit[]; pending: number; pendingIds?: string[] };
export type Calendar = { zone: string; calendar: string };
type Answer = {
  at: string; zone: string; enrollment: string; device: "Phone" | "Desktop";
  impression: Indicator["color"]; result: Signal;
};
type Comparison = Answer & { day: string; operation: string };
type Action = Edit & {
  day: string; calendar: string;
  kind: "break" | "arrival" | "move" | "undo" | "withdraw" | "setting" | "deselect" | "skip" | "answer";
  indicator?: Indicator; change?: Change; answer?: Answer;
  key?: string; selections?: string[]; otherMeanings?: Indicator[];
  at?: string; zone?: string; target?: string; from?: string; recovered?: boolean;
};

const id = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{32}$/.test(value);
export const validDay = (day: unknown): day is string => typeof day === "string" &&
  /^\d{4}-\d{2}-\d{2}$/.test(day) && Number.isFinite(Date.parse(day)) && new Date(day).toISOString().slice(0, 10) === day;

const validName = (name: string) => typeof name === "string" && name.length > 0 && name.length <= 64 &&
  name === name.trim().normalize() && !/[\u0000-\u001f\u007f-\u009f\ud800-\udfff]/u.test(name);
const validColor = (color: string) => ["green", "yellow", "red"].includes(color);

export function checkedIndicator({ id: key, name, color, mode }: Indicator): Indicator {
  if (!id(key) || !validName(name) || !validColor(color) || !["event", "daily"].includes(mode))
    throw Error("Invalid indicator");
  return { id: key, name, color, mode };
}

export function checkedChange(change: Change): Change {
  if (change.type === "define") {
    const { indicator, versions, order } = change;
    if (Number.isSafeInteger(order) && order > 0 && Array.isArray(versions) &&
        versions.every(id) && new Set(versions).size === versions.length)
      return { type: "define", indicator: checkedIndicator(indicator), versions, order };
  } else if (change.type === "favorite") {
    const { key, favorite, rank } = change;
    if (id(key) && typeof favorite === "boolean" && Number.isSafeInteger(rank) && rank > 0)
      return { type: "favorite", key, favorite, rank };
  } else if (change.type === "activation") {
    const { mode, rank } = change;
    if ((mode === "hold" || mode === "tap") && Number.isSafeInteger(rank) && rank > 0)
      return { type: "activation", mode, rank };
  } else if (change.type === "prompt") {
    const { target, rank, notify } = change;
    if ((target === "off" || id(target)) && Number.isSafeInteger(rank) && rank > 0 &&
        (notify === undefined || id(notify)))
      return { type: "prompt", target, rank, notify };
  } else if (change.type === "prompt-received") {
    const { prompt, enrollment } = change;
    if (id(prompt) && id(enrollment)) return { type: "prompt-received", prompt, enrollment };
  }
  throw Error("Invalid indicator change");
}

export function assignedDay(time: Date, { zone, calendar }: Calendar) {
  if (typeof zone !== "string" || !zone || !calendar || /^[+-]/.test(zone)) throw Error("Missing calendar");
  return new Intl.DateTimeFormat("sv-SE", { timeZone: zone }).format(time);
}

export function captureBreak(time: Date, { zone, calendar }: Calendar, indicator?: Indicator) {
  const day = assignedDay(time, { zone, calendar });
  return { day, calendar, observation: JSON.stringify({ kind: "break", at: time.toISOString(), zone,
    indicator: indicator === undefined ? undefined : checkedIndicator(indicator) }) };
}

function checkedAnswer({ at, zone, enrollment, device, impression, result }: Answer): Answer {
  const { color, names, more, provisional } = result;
  if (typeof at !== "string" || new Date(at).toISOString() !== at || !id(enrollment) ||
      !["Phone", "Desktop"].includes(device) || !validColor(impression) ||
      typeof provisional !== "boolean" || !Array.isArray(names) ||
      !names.every((name, i) => validName(name) && (!i || names[i - 1] < name)) ||
      (names.length ? !validColor(color) : color !== "unknown" || more !== undefined) ||
      (more !== undefined && (!Number.isSafeInteger(more) || more < 1)))
    throw Error("Invalid check-in");
  return { at, zone, enrollment, device, impression, result: { color, names, more, provisional } };
}

export function captureAnswer(calendar: string, value: Answer) {
  const answer = checkedAnswer(value);
  const day = assignedDay(new Date(answer.at), { zone: answer.zone, calendar });
  return { day, calendar, observation: JSON.stringify({ kind: "answer", ...answer }) };
}

export function readIntent(intent: string): Omit<Action, "operation"> {
  try {
    const { day, calendar, observation }: ReturnType<typeof captureBreak> = JSON.parse(intent);
    if (validDay(day) && typeof calendar === "string" && calendar &&
        JSON.stringify({ day, calendar, observation }) === intent) {
      const value = JSON.parse(observation);
      const { kind, at, zone, target, from, indicator, change, key, selections } = value;
      const base = { intent, day, calendar };
      if (kind === "skip" && JSON.stringify({ kind }) === observation) return { ...base, kind };
      if (kind === "answer" && JSON.stringify(captureAnswer(calendar, value)) === intent)
        return { ...base, kind, answer: value };
      if (kind === "break" && typeof at === "string" && typeof zone === "string" &&
          JSON.stringify(captureBreak(new Date(at), { zone, calendar }, indicator)) === intent)
        return { ...base, kind, at, zone, indicator };
      if (kind === "setting" && JSON.stringify({ kind, change: checkedChange(change) }) === observation)
        return { ...base, kind, change };
      if (kind === "deselect" && id(key) && Array.isArray(selections) && selections.length &&
          selections.every(id) && new Set(selections).size === selections.length &&
          JSON.stringify({ kind, key, selections }) === observation) return { ...base, kind, key, selections };
      if (kind === "arrival" && JSON.stringify({ kind,
          indicator: indicator === undefined ? undefined : checkedIndicator(indicator) }) === observation)
        return { ...base, kind, indicator };
      if (id(target)) {
        if ((kind === "undo" || kind === "withdraw") && JSON.stringify({ kind, target }) === observation)
          return { ...base, kind, target };
        if (kind === "move" && validDay(from) && from !== day &&
            JSON.stringify({ kind, target, from }) === observation) return { ...base, kind, target, from };
      }
    }
  } catch { /* Do not include plaintext in a decoder error. */ }
  throw Error("Invalid break or change");
}

export function readEdit({ operation, intent }: Edit): Action {
  const action = readIntent(intent);
  if (!id(operation) || action.target === operation) throw Error("Invalid operation");
  return { operation, ...action };
}

export function checkTarget(edit: Action, parent: Action | undefined): asserts parent is Action {
  if (!parent || !["break", "move", "arrival"].includes(parent.kind) ||
      parent.day !== (edit.from ?? edit.day) || parent.calendar !== edit.calendar)
    throw Error("Missing or invalid target");
}

// Each version has at most one committed successor. Never let a queued
// sibling of that successor win by replay order. Keep it for local review.
export function mergeEdits(local: Edit[], incoming: Edit[], pending: string[] = [],
    unconfirmed?: ReadonlySet<string>) {
  const known = new Map<string, Action>(), added: Edit[] = [];
  const queued = new Set(pending);
  const all = [...local, ...incoming];
  for (const [index, edit] of all.entries()) {
    const previous = known.get(edit.operation);
    if (previous) {
      if (previous.intent !== edit.intent) throw Error("Revision conflict");
      continue;
    }
    known.set(edit.operation, readEdit(edit));
    if (index >= local.length) {
      added.push(edit);
      // An archived replay must never demote a committed local record.
      if (unconfirmed?.has(edit.operation)) queued.add(edit.operation);
    }
  }
  const replaced = new Set<string>(), conflicts = new Set<string>();
  const ordered: Action[] = [], visiting = new Set<string>(), applied = new Set<string>();
  function visit(edit: Action) {
    if (applied.has(edit.operation)) return;
    if (visiting.has(edit.operation)) throw Error("Cyclic correction");
    visiting.add(edit.operation);
    if (edit.target) {
      const parent = known.get(edit.target);
      checkTarget(edit, parent);
      visit(parent);
      if (edit.kind === "move") {
        // Derive these only from visible ancestry. A redacted arrival
        // cannot supply its former timestamp or zone to a later move.
        edit.indicator = parent.indicator;
        edit.at = parent.at;
        edit.zone = parent.zone;
      }
      if (replaced.has(parent.operation) || conflicts.has(parent.operation)) {
        if (!queued.has(edit.operation)) throw Error("Revision conflict");
        conflicts.add(edit.operation);
      } else replaced.add(parent.operation);
    }
    visiting.delete(edit.operation);
    applied.add(edit.operation);
    if (!conflicts.has(edit.operation)) ordered.push(edit);
  }
  for (const edit of known.values()) if (!queued.has(edit.operation)) visit(edit);
  for (const edit of known.values()) visit(edit);
  const active = ordered.filter(edit => !replaced.has(edit.operation) &&
    ["break", "move", "arrival"].includes(edit.kind));
  active.sort(newestFirst);
  return { active, added, ordered, conflicts: [...conflicts] };
}

// Only a peer with both sides can produce the limited view. An arrival
// discloses no former timestamp, zone or ancestry. A withdrawal names
// only the visible parent and its original calendar.
export function visibleEdits(records: Edit[], firstDay?: string): Edit[] {
  const { ordered } = mergeEdits([], records);
  const result = [];
  for (const { operation, intent, kind, target, day, calendar, from, indicator } of ordered) {
    const visible = !firstDay || day >= firstDay;
    if (kind === "move" && firstDay && (from! >= firstDay) !== visible) {
      const observation = JSON.stringify(visible ? { kind: "arrival", indicator } : { kind: "withdraw", target });
      result.push({ operation, intent: JSON.stringify({ day: visible ? day : from, calendar, observation }) });
    } else if (visible) result.push({ operation, intent });
  }
  return result;
}

const newestFirst = (a: Action, b: Action) =>
  (b.at ?? b.day).localeCompare(a.at ?? a.day) || a.operation.localeCompare(b.operation);

// The archive cursor orders random IDs, not parent chains. Validate each
// chain separately so an orphan or a fork cannot hide unrelated breaks.
function recoveredBreaks(records: RecoveredEdit[], live: Set<string>) {
  const roots: RecoveredEdit[] = [], active: Action[] = [];
  const settings: Action[] = [], deselections: Action[] = [];
  const skipped: string[] = [];
  const answers: Comparison[] = [];
  const children = new Map<string, RecoveredEdit[]>();
  let provisional = false;
  for (const edit of records) {
    if (live.has(edit.operation)) continue;
    let action;
    try { action = readEdit(edit); } catch { continue; } // Earlier experiments saved opaque observations too.
    if (action.kind === "setting" || action.kind === "deselect" || action.kind === "skip" || action.answer) {
      // The surviving archive cannot establish a limited author's grant day.
      if (edit.limited) provisional = true;
      else if (action.kind === "setting") settings.push({ ...action, recovered: true });
      else if (action.kind === "skip") skipped.push(action.day);
      else if (action.answer) answers.push(comparison(action));
      else deselections.push(action);
    } else if (action.kind === "break") roots.push(edit);
    else if (action.kind === "move" || action.kind === "undo") {
      const target = action.target!;
      children.set(target, [...children.get(target) ?? [], edit]);
    }
  }
  for (const root of roots) {
    const chain = [root];
    let parent = root, next = children.get(parent.operation);
    // A limited author's original approval day is unavailable after total
    // loss. Flag their captures and withhold chains they tried to change.
    if (root.limited) provisional = true;
    while (next?.length === 1 && !next[0].limited && next[0].generation === root.generation) {
      children.delete(parent.operation);
      parent = next[0];
      chain.push(parent);
      next = children.get(parent.operation);
    }
    if (next) continue;
    try {
      for (const entry of mergeEdits([], chain).active) active.push({ ...entry, recovered: true });
    } catch { provisional = true; }
  }
  return { active, settings, skipped, answers, deselections, provisional: provisional || children.size > 0 };
}

function comparison({ day, operation, answer }: Action): Comparison {
  return { day, operation, ...answer! };
}

// Two offline selections of the same attribute express the same state.
// Clear only the selections the user saw, even when a replay arrives later.
function dailyView(active: Action[], deselections: Action[]) {
  const unmatched = new Set<string>(), daily = new Map<string, Action>();
  for (const edit of deselections)
    for (const operation of edit.selections!) unmatched.add(edit.day + edit.key + operation);
  const result: Action[] = [];
  for (const row of active) {
    if (row.indicator?.mode !== "daily") { result.push(row); continue; }
    const key = row.day + row.indicator.id;
    // A deselection can arrive first. Only the exact selection closes that gap.
    if (unmatched.delete(key + row.operation)) continue;
    const previous = daily.get(key);
    if (previous) {
      previous.selections!.push(row.operation);
      // A toggle targets every version in the group. A peer can never
      // receive a selection from a recovered generation.
      if (row.recovered) previous.recovered = true;
      // The attribute can change while another device is offline. Keep
      // each captured meaning visible without counting the day twice.
      const { name, color } = row.indicator;
      if (![previous.indicator!, ...previous.otherMeanings!].some(item => item.name === name && item.color === color))
        previous.otherMeanings!.push(row.indicator);
    } else {
      const entry = { ...row, selections: [row.operation], otherMeanings: [] };
      daily.set(key, entry);
      result.push(entry);
    }
  }
  for (const row of daily.values()) row.selections!.sort();
  return { active: result, provisional: unmatched.size > 0 };
}

export function activeBreaks({ records, pending, pendingIds }: LocalRecords,
    archive?: { records: RecoveredEdit[]; provisional: boolean }) {
  const { active, conflicts, ordered } = mergeEdits([], records, pendingIds);
  const settings = ordered.filter(row => row.kind === "setting");
  const skipped = new Set(ordered.filter(row => row.kind === "skip").map(row => row.day));
  const answers = ordered.filter(row => row.answer).map(comparison);
  const deselections = ordered.filter(row => row.kind === "deselect");
  const history = archive && recoveredBreaks(archive.records, new Set(records.map(edit => edit.operation)));
  if (history) {
    for (const day of history.skipped) skipped.add(day);
    answers.push(...history.answers);
    settings.push(...history.settings);
    deselections.push(...history.deselections);
    for (const entry of history.active) active.push(entry);
    active.sort(newestFirst);
  }
  answers.sort((a, b) => b.at.localeCompare(a.at) || a.operation.localeCompare(b.operation));
  const daily = dailyView(active, deselections);
  return { active: daily.active, settings, skipped: [...skipped], answers, pending, conflicts,
    provisional: daily.provisional || !!archive?.provisional || !!history?.provisional };
}

// A read-only daily group can also contain a pending live selection.
export function pendingBreak(row: Action, pending: ReadonlySet<string>) {
  return (row.selections ?? [row.operation]).some(operation => pending.has(operation));
}

function selected(state: LocalRecords, target: string) {
  const entry = activeBreaks(state).active.find(entry => entry.operation === target);
  if (!entry) throw Error("Break no longer available");
  if (entry.indicator?.mode === "daily") throw Error("Use the daily selection toggle");
  return entry;
}

export function undoBreak(state: LocalRecords, target: string) {
  const { day, calendar } = selected(state, target);
  return { day, calendar, observation: JSON.stringify({ kind: "undo", target }) };
}

function moveTo({ operation: target, day: from, calendar }: Action, day: string) {
  if (!validDay(day) || from === day) throw Error("Choose a different date");
  return { day, calendar, observation: JSON.stringify({ kind: "move", target, from }) };
}

export function moveBreak(state: LocalRecords, target: string, day: string) {
  return moveTo(selected(state, target), day);
}

type Access = Pick<Grant, "access" | "firstDay">;

export function dayCorrection(entry: Action, calendar: Calendar | undefined, grant: Access) {
  const none = { correction: undefined, restricted: false };
  if (entry.recovered || entry.indicator?.mode === "daily" || !calendar || !entry.at) return none;
  // Moves keep the original calendar reference even when the effective day changes.
  if (entry.kind === "break" && entry.calendar === calendar.calendar) return none;
  const day = assignedDay(new Date(entry.at), calendar);
  if (day === entry.day) return none;
  const allowed = grant.access === "full" ||
    (validDay(grant.firstDay) && entry.day >= grant.firstDay && day >= grant.firstDay);
  return { correction: allowed ? day : undefined, restricted: !allowed };
}

export function correctBreak(state: LocalRecords, target: string, day: string, calendar: Calendar | undefined,
    grant: Access) {
  const entry = selected(state, target);
  const { correction, restricted } = dayCorrection(entry, calendar, grant);
  if (restricted) throw Error("Outside the verified history grant");
  if (!correction || correction !== day) throw Error("Day correction no longer available");
  return moveTo(entry, day);
}
