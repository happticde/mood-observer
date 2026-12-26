export type Edit = { operation: string; intent: string };
export type RecoveredEdit = Edit & { generation: string; limited: boolean };
type LocalRecords = { records: Edit[]; pending: number; pendingIds?: string[] };
export type Calendar = { zone: string; calendar: string };
type Action = Edit & {
  day: string; calendar: string; kind: "break" | "arrival" | "move" | "undo" | "withdraw";
  at?: string; zone?: string; target?: string; from?: string; recovered?: boolean;
};

const id = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{32}$/.test(value);
export const validDay = (day: unknown): day is string => typeof day === "string" &&
  /^\d{4}-\d{2}-\d{2}$/.test(day) && Number.isFinite(Date.parse(day)) && new Date(day).toISOString().slice(0, 10) === day;

export function captureBreak(time: Date, { zone, calendar }: Calendar) {
  if (!zone || !calendar || /^[+-]/.test(zone)) throw Error("Missing calendar");
  const day = new Intl.DateTimeFormat("sv-SE", { timeZone: zone }).format(time);
  return { day, calendar, observation: JSON.stringify({ kind: "break", at: time.toISOString(), zone }) };
}

export function readIntent(intent: string): Omit<Action, "operation"> {
  try {
    const { day, calendar, observation }: ReturnType<typeof captureBreak> = JSON.parse(intent);
    if (validDay(day) && typeof calendar === "string" && calendar &&
        JSON.stringify({ day, calendar, observation }) === intent) {
      const { kind, at, zone, target, from }: Record<string, unknown> = JSON.parse(observation);
      const base = { intent, day, calendar };
      if (kind === "break" && typeof at === "string" && typeof zone === "string" &&
          JSON.stringify(captureBreak(new Date(at), { zone, calendar })) === intent)
        return { ...base, kind, at, zone };
      if (kind === "arrival" && JSON.stringify({ kind }) === observation) return { ...base, kind };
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
  if (!parent || parent.kind === "undo" || parent.kind === "withdraw" ||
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
  const active = ordered.filter(edit => !replaced.has(edit.operation) && edit.kind !== "undo" && edit.kind !== "withdraw");
  active.sort(newestFirst);
  return { active, added, ordered, conflicts: [...conflicts] };
}

// Only a peer with both sides can produce the limited view. An arrival
// discloses no former timestamp, zone or ancestry. A withdrawal names
// only the visible parent and its original calendar.
export function visibleEdits(records: Edit[], firstDay?: string): Edit[] {
  const { ordered } = mergeEdits([], records);
  const result = [];
  for (const { operation, intent, kind, target, day, calendar, from } of ordered) {
    const visible = !firstDay || day >= firstDay;
    if (kind === "move" && firstDay && (from! >= firstDay) !== visible) {
      const observation = JSON.stringify(visible ? { kind: "arrival" } : { kind: "withdraw", target });
      result.push({ operation, intent: JSON.stringify({ day: visible ? day : from, calendar, observation }) });
    } else if (visible) result.push({ operation, intent });
  }
  return result;
}

const newestFirst = (a: Action, b: Action) => (b.at ?? b.day).localeCompare(a.at ?? a.day);

// The archive cursor orders random IDs, not parent chains. Validate each
// chain separately so an orphan or a fork cannot hide unrelated breaks.
function recoveredBreaks(records: RecoveredEdit[], live: Set<string>) {
  const roots: RecoveredEdit[] = [], active: Action[] = [];
  const children = new Map<string, RecoveredEdit[]>();
  let provisional = false;
  for (const edit of records) {
    if (live.has(edit.operation)) continue;
    let action;
    try { action = readEdit(edit); } catch { continue; } // Earlier experiments saved opaque observations too.
    if (action.kind === "break") roots.push(edit);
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
  return { active, provisional: provisional || children.size > 0 };
}

export function activeBreaks({ records, pending, pendingIds }: LocalRecords,
    archive?: { records: RecoveredEdit[]; provisional: boolean }) {
  const { active, conflicts } = mergeEdits([], records, pendingIds);
  const history = archive && recoveredBreaks(archive.records, new Set(records.map(edit => edit.operation)));
  if (history) {
    for (const entry of history.active) active.push(entry);
    active.sort(newestFirst);
  }
  return { active, pending, conflicts, provisional: !!archive?.provisional || !!history?.provisional };
}

function selected(state: LocalRecords, target: string) {
  const entry = activeBreaks(state).active.find(entry => entry.operation === target);
  if (!entry) throw Error("Break no longer available");
  return entry;
}

export function undoBreak(state: LocalRecords, target: string) {
  const { day, calendar } = selected(state, target);
  return { day, calendar, observation: JSON.stringify({ kind: "undo", target }) };
}

export function moveBreak(state: LocalRecords, target: string, day: string) {
  const { day: from, calendar } = selected(state, target);
  if (!validDay(day) || from === day) throw Error("Choose a different date");
  return { day, calendar, observation: JSON.stringify({ kind: "move", target, from }) };
}
