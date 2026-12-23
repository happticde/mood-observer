export type Edit = { operation: string; intent: string };
type LocalRecords = { records: Edit[]; pending: number; pendingIds?: string[] };
export type Calendar = { zone: string; calendar: string };
type Action = Edit & {
  day: string; calendar: string; kind: "break" | "arrival" | "move" | "undo" | "withdraw";
  at?: string; zone?: string; target?: string; from?: string;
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

// Each version has at most one committed successor. Never let a queued
// sibling of that successor win by replay order. Keep it for local review.
export function mergeEdits(local: Edit[], incoming: Edit[], pending: string[] = []) {
  const known = new Map<string, Action>(), added: Edit[] = [];
  const all = [...local, ...incoming];
  for (const [index, edit] of all.entries()) {
    const previous = known.get(edit.operation);
    if (previous) {
      if (previous.intent !== edit.intent) throw Error("Revision conflict");
      continue;
    }
    known.set(edit.operation, readEdit(edit));
    if (index >= local.length) added.push(edit);
  }
  const queued = new Set(pending), replaced = new Set<string>(), conflicts = new Set<string>();
  const ordered: Action[] = [], visiting = new Set<string>(), applied = new Set<string>();
  function visit(edit: Action) {
    if (applied.has(edit.operation)) return;
    if (visiting.has(edit.operation)) throw Error("Cyclic correction");
    visiting.add(edit.operation);
    if (edit.target) {
      const parent = known.get(edit.target);
      if (!parent || parent.kind === "undo" || parent.kind === "withdraw" ||
          parent.day !== (edit.from ?? edit.day) || parent.calendar !== edit.calendar)
        throw Error("Missing or invalid target");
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
  active.sort((a, b) => (b.at ?? b.day).localeCompare(a.at ?? a.day));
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

export function activeBreaks({ records, pending, pendingIds }: LocalRecords) {
  const { active, conflicts } = mergeEdits([], records, pendingIds);
  return { active, pending, conflicts };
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
