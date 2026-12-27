const firstSave = "Configuration refresh through first offline save with 129 committed breaks: ";
const measurement = firstSave + "<ms> ms, <bytes> payload bytes.";

export function matchesResult(expected, line) {
  if (expected !== measurement) return expected === line;
  return line.startsWith(firstSave) &&
    /^(?:0|[1-9]\d*) ms, [1-9]\d* payload bytes\.$/.test(line.slice(firstSave.length));
}

// Keep this independent of the worker so skipping a scenario leaves a visible gap.
export function expectedResults(group, recovery) {
  if (group === "supplemental") return [
    "Two provisional gaps survived two visits and both original edits arrived after approval evidence.",
    "Blocked delivery sent no copies and recovered after approval, a lost reply and restart with the first device closed.",
  ];
  if (group === "android-limited" || group === "android-full") {
    const calendar = [...expectedResults("peers"), ...expectedResults("history")];
    const [siblings, removals, undo, imported, competing, ...alternating] = expectedResults("sync");
    return group === "android-limited"
      ? [...calendar, imported, competing, undo, ...alternating, siblings, removals]
      : [...calendar, ...alternating];
  }
  if (group === "core") return [
    "Offline break, lost reply, restart, exact retry, retained record and conflict passed.",
    "Blocked sync, retained offline edits, restart and authenticated return passed.",
    "Independent comparison, expiry, lost replies, exact configuration, limited day and " +
      (recovery ? "recovery" : "peer") + " upgrade passed.",
    "Lost replacement, fresh device approval, stale peer sessions and offline retries passed.",
    "Withheld removal exposed one edit. Durable confirmation, rollback rejection and fresh retry passed.",
    "Remote queue retention, last-device proof, explicit loss and scoped retirement across restarts passed.",
    "Completed archive, missing and substituted rows, interrupted repair and offline retry passed.",
    "Total loss, stale evidence, lost reply, resumed batches and one new reader passed.",
    "Separate loss confirmation, new document and isolation of old drafts and unrelated history passed.",
    "Document gate, protected vault, lost replies, exact activation, offline unlock and clearing passed.",
    "Registration binding, two-account activation, substitution, retries and scoped storage passed.",
    "Foreign parent, concurrent changes, stale retry and replay after a successor passed.",
    "Pairing expiry, substitution, role and scope checks, recovery reauthentication and replay passed.",
    "Both block orders with and without a limited peer, reset proofs, all blocked and recovery passed.",
    "Single-use code race, replacement, device reset, stale sessions, worker retries and isolation passed.",
    "Revocation race, worker rotation, confirmations, last-device proof, reset denial and scope passed.",
    "Revision proofs, cross-account collisions, concurrent retries, restored bytes, recovery and isolation passed.",
    "Recovery proofs, stale grants, interrupted worker, retained history and isolated archive restore passed.",
    "Signed resolution, excluded grants, worker rotation, recovery coverage and isolated restore passed.",
    "Authenticated account isolation, rollback and worker retries passed after database restore.",
    "Closed registration, credential checks, rejected origins, forged IDs and separate instances passed.",
    "Authenticated account isolation, rollback and worker retries passed after rejected requests.",
    "Authenticated account isolation, rollback and worker retries passed after logout.",
    "Authenticated account isolation, rollback and worker retries passed after expiry.",
    "Authenticated account isolation, rollback and worker retries passed after generation change and service restart.",
    "Separate HTTPS origins, rejected redirects, two-account session traffic and empty storage passed.",
    "Session rotation, expiry, logout, generation, restart and diagnostic checks passed.",
  ];
  if (group === "sync") return [
    "Sibling grants, offline review, tab and worker pauses, isolated sync and verified peer resolution passed.",
    "Mutual revocations and competing recoveries in both orders, fresh reader and retained queue passed.",
    "Undo before history, empty inbox, restart, reversed duplicates and independent offline tap passed.",
    "Confirmed import without a competing undo, lost reply and restart passed.",
    "Confirmed import with a competing undo, lost reply and restart passed.",
    "Alternating foreground uploads, two lost replies, identical taps and replay after targeted undo passed.",
    "Revoked queue, fresh limited enrollment, declined and repeated import of only the missing edit passed.",
    "Recovered owner and paired breaks, targeted undo, offline read-only access and sync without uploads passed.",
  ];
  if (group === "history") return [
    "Earlier uploads and targeted undo passed with prior forwarding.",
    "Earlier uploads and targeted undo passed without prior forwarding.",
    "Interrupted delivery of 65 breaks converged to 66 after restart, reversed pages and retry.",
    measurement,
    "The assigned day survived rotation and a dropped reply. Another peer filled all 112 gaps after restart.",
    "Full and limited peers each retried once after first-device removal. Both delivery directions passed.",
    "Moves in both directions, a stale undo and removal without disclosing the hidden day passed.",
  ];
  if (group === "peers") return [
    "Both recipient orders, unchanged blocked checkpoints and approved return after lost replies passed.",
    "Both paired writers converged twice with the first device offline and after its return.",
  ];
  throw RangeError("Unknown enrollment group");
}
