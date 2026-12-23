type LocalRecords = { records: { operation: string; intent: string }[]; pending: number };
type Calendar = { zone: string; calendar: string };

// Keep both edits in the observation format checked by delivery.ts. The
// assigned day and calendar survive a change of device zone or a later undo.
export function captureBreak(time: Date, { zone, calendar }: Calendar) {
  if (!zone || !calendar) throw Error("Missing calendar");
  const day = new Intl.DateTimeFormat("sv-SE", { timeZone: zone }).format(time);
  return { day, calendar, observation: JSON.stringify({ kind: "break", at: time.toISOString(), zone }) };
}

// The vault returns rows in operation ID order. Match undo by identity,
// independently of timestamps and delivery order.
export function activeBreaks({ records, pending }: LocalRecords) {
  const breaks = [], undone = new Set<string>();
  for (const { operation, intent } of records) {
    const { day, calendar, observation }: ReturnType<typeof captureBreak> = JSON.parse(intent);
    const edit = JSON.parse(observation);
    if (edit.kind === "break" && typeof edit.at === "string" && typeof edit.zone === "string") {
      const { at, zone }: { at: string; zone: string } = edit;
      breaks.push({ operation, intent, at, day, calendar, zone });
    } else if (edit.kind === "undo" && typeof edit.target === "string") undone.add(edit.target);
    else throw Error("Unknown local edit");
  }
  const active = breaks.filter(entry => !undone.delete(entry.operation));
  if (undone.size) throw Error("Missing local records");
  active.sort((a, b) => b.at.localeCompare(a.at));
  return { active, pending };
}

export function undoBreak(state: LocalRecords, target: string) {
  const entry = activeBreaks(state).active.find(entry => entry.operation === target);
  if (!entry) throw Error("Break no longer available");
  return { day: entry.day, calendar: entry.calendar, observation: JSON.stringify({ kind: "undo", target }) };
}
