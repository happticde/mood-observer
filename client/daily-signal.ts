import type { Indicator } from "./indicators.js";
import type { Grant } from "./vault.js";

type Evidence = Pick<Grant, "access" | "firstDay"> & {
  provisional: boolean;
  entries: { day: string; indicator: Indicator; otherMeanings?: Indicator[] }[];
};

// Read the active, authorized view on demand. A move changes both days
// without keeping a second index or storing a stale result.
export function dailySignal(day: string, { entries, provisional, access, firstDay }: Evidence) {
  if (access === "limited" && (!firstDay || day < firstDay)) return;
  const names = { red: new Set<string>(), yellow: new Set<string>(), green: new Set<string>() };
  for (const entry of entries) {
    if (entry.day !== day) continue;
    // Concurrent selections of one daily attribute can have different meanings.
    for (const item of [entry.indicator, ...(entry.otherMeanings ?? [])]) names[item.color].add(item.name);
  }
  for (const color of ["red", "yellow", "green"] as const) {
    if (names[color].size) return { color, names: [...names[color]].sort(), provisional };
  }
  return { color: "unknown" as const, names: [], provisional };
}
