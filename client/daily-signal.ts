import type { Indicator } from "./indicators.js";
import type { Grant } from "./vault.js";

type Evidence = Pick<Grant, "access" | "firstDay"> & {
  provisional: boolean;
  entries: { day: string; indicator: Indicator; otherMeanings?: Indicator[] }[];
};
export type Signal = {
  color: Indicator["color"] | "unknown"; names: string[]; more?: number; provisional: boolean;
};

// Keep the explanation identical on screen and in the sealed check-in.
// Leave space in the 2,020-byte intent for the calendar, device and result.
function reasons(names: Set<string>) {
  const sorted = [...names].sort();
  const encoder = new TextEncoder();
  let bytes = 0;
  for (const [i, name] of sorted.entries()) {
    // The observation is itself a JSON string inside the edit.
    bytes += encoder.encode(JSON.stringify(JSON.stringify(name))).length + 1;
    if (bytes > 1280) return { names: sorted.slice(0, i), more: sorted.length - i };
  }
  return { names: sorted };
}

// Read the active, authorized view on demand. A move changes both days
// without keeping a second index or storing a stale result.
export function dailySignal(day: string, { entries, provisional, access, firstDay }: Evidence): Signal | undefined {
  if (access === "limited" && (!firstDay || day < firstDay)) return;
  const names = { red: new Set<string>(), yellow: new Set<string>(), green: new Set<string>() };
  for (const entry of entries) {
    if (entry.day !== day) continue;
    // Concurrent selections of one daily attribute can have different meanings.
    for (const item of [entry.indicator, ...(entry.otherMeanings ?? [])]) names[item.color].add(item.name);
  }
  for (const color of ["red", "yellow", "green"] as const) {
    if (names[color].size) return { color, ...reasons(names[color]), provisional };
  }
  return { color: "unknown" as const, names: [], provisional };
}
