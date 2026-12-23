export type Edit = { operation: string; intent: string };
type LocalRecords = { records: Edit[]; pending: number };
type Calendar = { zone: string; calendar: string };

// Keep both edits in the observation format checked by delivery.ts. The
// assigned day and calendar survive a change of device zone or a later undo.
export function captureBreak(time: Date, { zone, calendar }: Calendar) {
  if (!zone || !calendar) throw Error("Missing calendar");
  const day = new Intl.DateTimeFormat("sv-SE", { timeZone: zone }).format(time);
  return { day, calendar, observation: JSON.stringify({ kind: "break", at: time.toISOString(), zone }) };
}

export function readEdit({ operation, intent }: Edit) {
  try {
    const { day, calendar, observation }: ReturnType<typeof captureBreak> = JSON.parse(intent);
    if (/^[0-9a-f]{32}$/.test(operation) && typeof calendar === "string" && calendar &&
        JSON.stringify({ day, calendar, observation }) === intent) {
      const { kind, at, zone, target }: Record<string, unknown> = JSON.parse(observation);
      if (kind === "break" && typeof at === "string" && typeof zone === "string" &&
          JSON.stringify(captureBreak(new Date(at), { zone, calendar })) === intent)
        return { operation, intent, day, calendar, at, zone };
      if (kind === "undo" && typeof target === "string" && /^[0-9a-f]{32}$/.test(target) &&
          JSON.stringify({ kind, target }) === observation && typeof day === "string" &&
          new Date(day).toISOString().slice(0, 10) === day)
        return { operation, intent, day, calendar, target };
    }
  } catch { /* Do not include plaintext in a decoder error. */ }
  throw Error("Invalid break or undo");
}

// Keep undo markers across replays. A new encryption can only repeat the exact same edit.
export function mergeEdits(local: Edit[], incoming: Edit[]) {
  const known = new Map<string, string>(), added: Edit[] = [];
  for (const { operation, intent } of local) known.set(operation, intent);
  for (const edit of incoming) {
    if (known.has(edit.operation)) {
      if (known.get(edit.operation) !== edit.intent) throw Error("Revision conflict");
      continue;
    }
    known.set(edit.operation, edit.intent);
    added.push(edit);
  }
  const edits = [...local, ...added].map(readEdit);
  const breaks = new Map(edits.filter(edit => edit.at !== undefined).map(edit => [edit.operation, edit]));
  const undone = new Set<string>();
  for (const edit of edits) {
    if (!edit.target) continue;
    const entry = breaks.get(edit.target);
    if (!entry || entry.day !== edit.day || entry.calendar !== edit.calendar) throw Error("Missing or invalid target");
    undone.add(edit.target);
  }
  const active = [...breaks.values()].filter(entry => !undone.has(entry.operation));
  active.sort((a, b) => b.at.localeCompare(a.at));
  return { active, added };
}

export function activeBreaks({ records, pending }: LocalRecords) {
  return { active: mergeEdits([], records).active, pending };
}

export function undoBreak(state: LocalRecords, target: string) {
  const entry = activeBreaks(state).active.find(entry => entry.operation === target);
  if (!entry) throw Error("Break no longer available");
  return { day: entry.day, calendar: entry.calendar, observation: JSON.stringify({ kind: "undo", target }) };
}
