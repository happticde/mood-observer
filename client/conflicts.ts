import { digest, verifyEnrollment } from "./identity.js";
import { hash, same, verifies, verifyRequest } from "./exchange.js";
import type { Enrollment } from "./exchange.js";
import { verifyChanges } from "./revocation.js";
import { transaction } from "./storage.js";

type Proposal = { fields: string[]; request: string[] } | { transition: string[]; enrollment: Enrollment };
export type Evidence = { grants: string[][][]; changes: string[][]; branch?: Proposal[] };
export type Coverage = { tips: string[]; revoked: string[]; suspended: string[] };
export type Ledger = Coverage & {
  root: string; seen: string[]; covered: string[]; excludedKeys: string[]; recovery: boolean;
};

const sorted = (values: string[]) => [...new Set(values)].sort();
const profile = ["mood-observer", "1"];
const paused = "Device changes conflict. Uploads, key delivery and approvals are paused. Local edits stay here.";
export const grantDigest = (grants: string[][][]) => digest(new TextEncoder().encode(JSON.stringify(grants)));

function requireEvidence(ok: boolean): asserts ok {
  if (!ok) throw Error("Incomplete or invalid device evidence. Sync paused.");
}

export function review(ledger?: Ledger) {
  const { tips = [], revoked = [], suspended = [], recovery } = ledger ?? {};
  const restricted = tips.length > 1;
  const next = recovery ? "Sign in again and confirm recovery with the saved content key on a fresh device."
    : "Review the removals with a surviving device or use the saved content key to recover.";
  return { tips: [...tips], revoked: [...revoked], suspended: [...suspended], restricted,
    notice: restricted ? paused + " " + next : "" };
}

export function coverage(value: Coverage) {
  return [value.tips.join(","), value.revoked.join(","), value.suspended.join(",")];
}

export function parseCoverage(lists: string[]) {
  function parse(list: string, pattern: RegExp) {
    const values = list === "" ? [] : list.split(",");
    requireEvidence(values.every(id => pattern.test(id)) && same(values, sorted(values)));
    return values;
  }
  const tips = parse(lists[0], /^[a-f0-9]{64}$/);
  const revoked = parse(lists[1], /^[a-f0-9]{32}$/);
  const suspended = parse(lists[2], /^[a-f0-9]{32}$/);
  requireEvidence(tips.length >= 2 && !suspended.some(id => revoked.includes(id)));
  return { tips, revoked, suspended };
}

export function covers(next: Coverage, prior: Coverage) {
  return prior.tips.every(tip => next.tips.includes(tip)) && prior.revoked.every(id => next.revoked.includes(id)) &&
    prior.suspended.every(id => next.suspended.includes(id) || next.revoked.includes(id));
}

// Each input supplies its complete signed path back to the authenticated
// root. Retain the digests of superseded changes for replay and late forks.
// The service commits only one linear path. Proposals never confer access.
export async function observe(root: string[], previous: Ledger | undefined, evidence: Evidence) {
  const state = await verifyChanges(root, evidence);
  return merge(previous, state, root, evidence.branch);
}

export async function merge(previous: Ledger | undefined, state: Awaited<ReturnType<typeof verifyChanges>>,
    root: string[], branch: Proposal[] = []) {
  const { scope, grants, members, changes, tips } = state;
  const initial = scope[4];
  requireEvidence(!previous || previous.root === initial);
  const ledger: Ledger = previous ? structuredClone(previous) :
    { root: initial, tips: [initial], seen: [initial], covered: [], revoked: [], suspended: [], excludedKeys: [], recovery: false };
  function append(tip: string, parents: string[]) {
    ledger.tips = sorted([...ledger.tips.filter(id => !parents.includes(id)), tip]);
    ledger.seen.push(tip);
  }
  let complete = true;
  for (const [i, row] of changes.entries()) {
    const tip = tips[i + 1];
    if (ledger.seen.includes(tip)) continue;
    if (row[2] === "resolve") {
      const next = parseCoverage(row.slice(11, 14));
      // The service parent is bound separately, even if it is the common
      // ancestor. A signed subset cannot supersede a locally known fork.
      requireEvidence(!ledger.recovery);
      complete = covers(next, ledger.tips.length > 1 ? ledger :
        { ...ledger, tips: ledger.tips.filter(t => t !== row[10]) });
      // Keep local siblings through an earlier partial successor. A
      // later signed change in the same response may cover them all.
      ledger.covered = sorted([...ledger.covered, ...next.tips]);
      ledger.revoked = sorted([...ledger.revoked, ...next.revoked]);
      ledger.suspended = sorted([...ledger.suspended, ...next.suspended]).filter(id => !ledger.revoked.includes(id));
      append(tip, [row[10], ...next.tips]);
    } else {
      ledger.revoked = sorted([...ledger.revoked, row[8]]);
      ledger.suspended = ledger.suspended.filter(id => id !== row[8]);
      append(tip, [row[10]]);
    }
  }

  requireEvidence(complete);

  // Check a dependent approval against its own parent, not a sibling
  // which may already have removed the signer. No proposed reader is live.
  const authorities = new Map(members.filter(m => m.status !== "revoked").map(m => [m.id, m.approval]));
  const known = new Set([...root.slice(7, 14), ...grants.flatMap(([r]) => [r[8], ...r.slice(10, 14)])]);
  let parent = state.tip;
  for (const [i, proposal] of branch.entries()) {
    let tip: string, id: string, points: string[];
    if ("transition" in proposal) {
      const { transition, enrollment } = proposal;
      await verifyEnrollment(enrollment);
      const next = enrollment.root;
      requireEvidence(i === 0 && branch.length === 1 && transition.length === 14 &&
        same(transition.slice(0, 10), [...profile, "recover", ...scope, parent, await grantDigest(grants)]) &&
        same(next.slice(3, 6), root.slice(3, 6)) && next[6] !== root[6] &&
        same(next.slice(12, 14), root.slice(12, 14)) && /^[a-f0-9]{32}$/.test(transition[10]) &&
        transition[11] === await hash(next) && transition[12] === await digest(new Uint8Array(32)) &&
        await verifies(root[12], transition.slice(0, 13), transition[13]));
      tip = await hash(transition);
      id = next[7];
      points = next.slice(8, 12);
      ledger.recovery = true;
    } else {
      const { fields, request } = proposal;
      await verifyRequest(root, request);
      id = request[8];
      points = request.slice(10, 14);
      const signer = authorities.get(fields[9]);
      requireEvidence(!!signer && fields.length === 14 && /^[a-f0-9]{32}$/.test(fields[12]) &&
        same(fields.slice(0, 12), [...profile, "grant-limited", ...scope, id, fields[9], parent, await hash(request)]) &&
        await verifies(signer, fields.slice(0, 13), fields[13]));
      authorities.set(id, request[12]);
      tip = await hash(fields);
    }
    for (const value of [id, ...points]) {
      requireEvidence(!known.has(value));
      known.add(value);
    }
    if (!ledger.seen.includes(tip)) {
      if (!ledger.revoked.includes(id)) ledger.suspended = sorted([...ledger.suspended, id]);
      ledger.excludedKeys = sorted([...ledger.excludedKeys, ...points]);
      append(tip, [parent]);
    }
    parent = tip;
  }
  // Another device may learn the successor before receiving the branches
  // it names. Only suppress a replay if its exclusions were already covered.
  if (previous && covers(previous, { ...ledger, tips: [] }))
    ledger.tips = ledger.tips.filter(id => !previous.covered.includes(id));
  return ledger;
}

// Use the same origin-wide lock in windows and workers. A cached unlock
// or a missed BroadcastChannel message cannot authorize a dispatch.
export function serialize<T>(origin: string, account: string, work: () => Promise<T>) {
  return navigator.locks.request("mood-observer:membership:" + origin + ":" + account, work);
}

export const pendingKey = (origin: string, account: string) => [origin, account, "membership"];

export function dispatch<T>(origin: string, account: string, send: () => Promise<T>, requireDevice = true) {
  return serialize(origin, account, async () => {
    const row = await transaction(false, tx => tx.objectStore("vaults").get([origin, account]));
    const pending = await transaction(false, tx => tx.objectStore("recovery").count(pendingKey(origin, account)));
    if ((requireDevice && !row) || row?.conflict || row?.rotating || pending) throw Error(paused);
    return send();
  });
}
