import { coverage, covers, grantDigest, parseCoverage } from "./conflicts.js";
import { checkParent } from "./delivery.js";
import { createIdentity, digest, hex, sign, unhex, verifyEnrollment, verifySignedRoot } from "./identity.js";
import type { Identity } from "./identity.js";
import { encode, hash, nonce, same, signed, verifies } from "./exchange.js";
import type { Enrollment } from "./exchange.js";
import { historicalGrant, recoverWriter, recoveryAuthorization, withRevisionKey } from "./revision.js";
import type { Hpke, RecoveryDocument, Revision } from "./revision.js";
import { verifyChanges, verifyConfirmations } from "./revocation.js";
import type { createSession } from "./session.js";
import type { RecoveryStore } from "./vault.js";

type Session = ReturnType<typeof createSession>;
export type Transition = string[];
export type SignedRoot = Pick<Enrollment, "root" | "signature">;
type Evidence<E> = { enrollment: E; state: unknown };
export type Material<E extends SignedRoot = Enrollment> = Evidence<E> & {
  archives: (Evidence<E> & { transition: Transition })[];
  transition: Transition | null;
};
type Checkpoints = Pick<RecoveryStore, "checkPins" | "conflict">;
type Setup = { identity: Identity; approvalKey: string };
type Draft = Setup & { parent: string[]; authority: CryptoKey; code: string; content: string };

const profile = ["mood-observer", "1"];
const gaps = "Some records or device changes may be missing. Only available, verified records can be restored.";
const impact = "All previous devices will lose access to new writes. Enroll each returning device again.";
const loss = "Without a trusted device or the saved content key, earlier records cannot be recovered. " +
  "Starting over creates a separate history and replaces the account code. No old edits will be imported.";
const again = "Sign in again to verify the change and resume on this browser.";

function check(ok: boolean): asserts ok {
  if (!ok) throw Error("Cannot verify recovery. Check the document and sign in again. Existing records are preserved.");
}

// Every archive describes the generation closed by its transition. The signed
// parent includes configured grants even when there have been no revocations.
async function verifyEvidence<E extends SignedRoot>(value: unknown, account: string, store: Checkpoints,
    verify: (enrollment: E) => Promise<unknown>) {
  const { enrollment, state, archives, transition } = value as Material<E>;
  check(Array.isArray(archives));
  const sources = [...archives, { enrollment, state }];
  const generations = new Map<string, { enrollment: E; state: Awaited<ReturnType<typeof verifyChanges>> }>();
  const tips: string[] = [];
  const excluded = new Set<string>(), revoked: string[] = [];
  const known = await store.conflict();
  let unresolved = false;
  let parent: string[] = [];
  for (const [i, source] of sources.entries()) {
    await verify(source.enrollment);
    const { root } = source.enrollment;
    check(root[4] === account && !generations.has(root[6]));
    if (known?.generation === root[6]) {
      unresolved = true;
      tips.push(...known.tips);
    }
    const verified = await verifyConfirmations(await verifyChanges(root, source.state));
    tips.push(...verified.tips);
    generations.set(root[6], { enrollment: source.enrollment, state: verified });
    for (const member of verified.members) {
      check(!excluded.has(member.id));
      excluded.add(member.id);
      if (member.status === "revoked") revoked.push(member.id);
    }
    for (const point of [...root.slice(8, 12), ...verified.grants.flatMap(([request]) => request.slice(10, 14))]) {
      check(!excluded.has(point));
      excluded.add(point);
    }
    for (const id of [...verified.exclusions.revoked, ...verified.exclusions.suspended]) excluded.add(id);
    const grants = await grantDigest(verified.grants);
    parent = [...verified.scope, verified.tip, grants];
    if (i === archives.length) break;
    const change = archives[i].transition, next = sources[i + 1].enrollment.root;
    check(same(root.slice(3, 6), next.slice(3, 6)) && same(root.slice(12, 14), next.slice(12, 14)) &&
      same(change.slice(0, 10), [...profile, "recover", ...parent]) && [14, 17].includes(change.length) &&
      /^[0-9a-f]{32}$/.test(change[10]) && change[11] === await hash(next) &&
      change[12] === await digest(new Uint8Array(32)) && await verifies(root[12], change.slice(0, -1), change.at(-1)!));
    if (change.length === 17) {
      const resolved = parseCoverage(change.slice(13, 16));
      check(covers(resolved, verified.exclusions));
      for (const id of [...resolved.revoked, ...resolved.suspended]) excluded.add(id);
      if (known && unresolved) {
        check(covers(resolved, known));
        for (const key of known.excludedKeys) excluded.add(key);
        unresolved = false;
      }
    } else if (known && unresolved) {
      // The service may already have committed one of the competing
      // recoveries. It remains evidence, never authority to resume.
      check(known.tips.includes(await hash(change)) && known.suspended.includes(next[7]));
    }
  }
  if (archives.length) check(!!transition && same(archives.at(-1)!.transition, transition));
  else if (transition !== null) {
    // A fresh start never brings the former history's archive into this one.
    const { root } = enrollment;
    check(Array.isArray(transition) && transition.length === 14 && transition.every(field => typeof field === "string") &&
      same(transition.slice(0, 5), [...profile, "fresh-start", root[3], account]) &&
      [5, 6, 10].every(i => /^[0-9a-f]{32}$/.test(transition[i])) &&
      [7, 8, 9, 12].every(i => /^[0-9a-f]{64}$/.test(transition[i])) &&
      transition[12] !== await digest(new Uint8Array(32)) &&
      transition[5] !== root[5] && transition[11] === parent[4] &&
      await verifies(root[12], transition.slice(0, -1), transition[13]));
  }
  const pins = (remember: boolean) => store.checkPins(enrollment.root, tips, remember);
  await pins(false);
  const conflict = unresolved ? known : undefined;
  if (known && transition?.[2] !== "fresh-start") check(generations.has(known.generation));
  return { enrollment, first: sources[0].enrollment.root, generations, parent, transition, revoked, pins, conflict };
}

export type Verified = Awaited<ReturnType<typeof verifyEvidence<Enrollment>>>;
export type PublicVerified = Awaited<ReturnType<typeof verifyEvidence<SignedRoot>>>;

export function verifyMaterial(value: unknown, account: string, store: Checkpoints, publicOnly?: false): Promise<Verified>;
export function verifyMaterial(value: unknown, account: string, store: Checkpoints, publicOnly: boolean): Promise<PublicVerified>;
export function verifyMaterial(value: unknown, account: string, store: Checkpoints, publicOnly = false) {
  return publicOnly ? verifyEvidence(value, account, store, verifySignedRoot)
    : verifyEvidence(value, account, store, verifyEnrollment);
}

export async function readRecoveryPage(session: Session, account: string, material: Verified, authority: CryptoKey,
    after: string, current: () => void, target?: string) {
  current();
  const challenge = await session.challenge(account);
  const fields = [...profile, "recovery-read", ...material.parent.slice(0, 5), after];
  if (target) fields.push(target);
  const proof = await sign(authority, encode([...fields, challenge]));
  current();
  const { revisions, more } = await session.recoveryRead(account, { after, target, challenge, proof }) as
    { revisions: Revision[]; more: boolean };
  current();
  check(Array.isArray(revisions) && revisions.length <= 2 && typeof more === "boolean" &&
    (!more || revisions.length === 2));
  let cursor = after;
  for (const { record } of revisions) {
    check(Array.isArray(record) && typeof record[9] === "string" && /^[0-9a-f]{32}$/.test(record[9]) &&
      record[9] > cursor);
    cursor = record[9];
  }
  return { revisions, more };
}

async function unlock(material: Verified, document: RecoveryDocument) {
  check(same(document.root, material.first));
  const key = await recoveryAuthorization(document, material.enrollment);
  await material.pins(true);
  return key;
}

export function recovery(session: Session, hpke: Hpke, account: string, unlocked: () => void, store: RecoveryStore) {
  let reviewed: { parent: string[]; receipts: string[]; branches: string[] } | undefined, draft: Draft | undefined;
  let cancelled = false;
  function current() {
    unlocked();
    if (cancelled) throw Error("Recovery cancelled");
  }
  function clear() {
    reviewed = draft = undefined;
  }

  async function inspect() {
    current();
    const material = await verifyMaterial(await session.recoveryState(account), account, store);
    current();
    return material;
  }

  async function read(material: Verified, document: RecoveryDocument, authority: CryptoKey,
      after: string, target?: string) {
    const { revisions, more } = await readRecoveryPage(session, account, material, authority, after, current, target);
    const records = [];
    let cursor = after;
    for (const revision of revisions) {
      const { record } = revision;
      const source = material.generations.get(record[6]), operation = record[9];
      check(!!source);
      const grant = historicalGrant(source.enrollment.root, source.state, record);
      const restored = await withRevisionKey(hpke, source.enrollment, revision, document, async (intent, raw, receipt) => {
        checkParent(record, intent);
        // The archive authenticates the grant but does not include its local first day.
        const limited = !!grant && record[11] === await hash(grant[1]);
        return { operation, intent, key: hex(raw), receipt, generation: record[6], limited };
      }, grant);
      current();
      records.push(restored);
      cursor = operation;
    }
    current();
    return { cursor, records, completed: !more };
  }

  async function submit(identity: Identity, transition: Transition, authority: CryptoKey, stage?: () => Promise<void>) {
    const { enrollment, verifier } = identity;
    current();
    const challenge = await session.challenge(account);
    const proof = await sign(authority, encode([...profile, "recovery-commit", await hash(transition),
      enrollment.root[7], challenge]));
    current();
    await stage?.();
    current();
    const saved = await store.submit(transition, () =>
      session.recoveryCommit(account, { enrollment, verifier, transition, challenge, proof }));
    check(Array.isArray(saved) && same(transition, saved));
    return { transition, notice: again };
  }

  async function commit(action: "recover" | "fresh-start", parent: string[], { identity, approvalKey }: Setup,
      authority: CryptoKey, passphrase: string, receipts: string[] = [], branches: string[] = []) {
    const transition = await signed(authority, [...profile, action, ...parent, nonce(16),
      await hash(identity.enrollment.root), await digest(unhex(identity.verifier)), ...branches]);
    return submit(identity, transition, authority,
      () => store.stage(passphrase, identity, approvalKey, transition, current, receipts));
  }

  return {
    cancel() {
      cancelled = true;
      clear();
    },
    async review(document: RecoveryDocument) {
      clear();
      const saved = structuredClone(document);
      const material = await inspect();
      const preview = await read(material, saved, await unlock(material, saved), "");
      const { conflict } = material;
      reviewed = { parent: material.parent, receipts: preview.records.map(record => record.receipt),
        branches: conflict ? coverage(conflict) : [] };
      return { notice: gaps + " " + impact, available: preview.records.length, more: !preview.completed,
        revoked: material.revoked, conflict: conflict && {
          tips: [...conflict.tips], revoked: [...conflict.revoked], suspended: [...conflict.suspended],
        } };
    },
    async recover(document: RecoveryDocument, passphrase: string, confirmLoss: boolean) {
      if (!reviewed || confirmLoss !== true) throw Error("Review and confirm the loss of all trusted devices.");
      const saved = structuredClone(document), material = await inspect();
      check(!!reviewed && same(reviewed.parent, material.parent));
      const { receipts, branches } = reviewed;
      check(same(branches, material.conflict ? coverage(material.conflict) : []));
      clear();
      const authority = await unlock(material, saved);
      const setup = await recoverWriter(saved, material.enrollment);
      const { root } = setup.identity.enrollment;
      if (material.conflict) check(!root.slice(8, 12).some(point => material.conflict!.excludedKeys.includes(point)) &&
        ![...material.conflict.revoked, ...material.conflict.suspended].includes(root[7]));
      return commit("recover", material.parent, setup, authority, passphrase, receipts, branches);
    },
    async prepareFreshStart(confirmLoss: boolean) {
      clear();
      if (confirmLoss !== true) throw Error(loss);
      const { parent } = await inspect();
      const { identity, approvalKey, document } = await createIdentity(parent[0], account);
      const authority = await recoveryAuthorization(document, identity.enrollment);
      const [a, b] = crypto.getRandomValues(new Uint8Array(2));
      const accountGroup = a % 8, contentGroup = b % 8;
      current();
      draft = { identity, approvalKey, parent, authority,
        code: document.accountCode.slice(8 * accountGroup, 8 * accountGroup + 8),
        content: document.contentKey.slice(8 * contentGroup, 8 * contentGroup + 8) };
      return { document, accountGroup, contentGroup, notice: loss + " " + impact };
    },
    async freshStart(code: string, content: string, passphrase: string, confirmed: boolean) {
      if (!draft || confirmed !== true || code !== draft.code || content !== draft.content)
        throw Error("Save and verify both parts of the new document and confirm the separate history.");
      const setup = draft;
      check(same((await inspect()).parent, setup.parent) && draft === setup);
      clear();
      return commit("fresh-start", setup.parent, setup, setup.authority, passphrase);
    },
    async resume(passphrase: string, document: RecoveryDocument, confirmRetry = false) {
      clear();
      current();
      const saved = structuredClone(document), local = await store.resume(passphrase);
      const material = await inspect();
      const { transition, identity } = local, { root } = identity.enrollment;
      if (!local.active && same(transition.slice(3, 10), material.parent)) {
        // Retry only this exact confirmed change on its original parent.
        if (confirmRetry !== true) throw Error("Change not yet verified. Confirm before sending it again.");
        check("verifier" in identity);
        const authority = await recoveryAuthorization(saved, identity.enrollment);
        await submit(identity, transition, authority);
        return { completed: false, restored: 0, notice: again };
      }
      check(!!material.transition && same(transition, material.transition) && same(root, material.enrollment.root));
      const authority = await unlock(material, saved);
      current();
      check(!material.conflict && !material.revoked.includes(root[7]));
      if (!local.active) await local.activate(material.parent[5]);
      if (transition[2] === "fresh-start")
        return { completed: true, restored: 0, notice: "New history ready. Keep the new document." };
      const page = (after: string) => read(material, saved, authority, after, root[7]);
      if (local.completed) {
        const { restored, missing } = await local.repair(page);
        current();
        return { completed: !missing, restored, missing, notice: missing
          ? "Local archive incomplete (" + missing + "). Keep this browser's data and retry with the same document. " +
            "If the gap persists, compare with a known good copy."
          : gaps };
      }
      const batch = await page(local.cursor);
      await local.checkpoint(batch.cursor, batch.completed, batch.records);
      const missing = local.completed ? local.remaining.length : 0;
      return { completed: local.completed, restored: batch.records.length, missing,
        notice: missing ? "Records missing since preview (" + missing + "). " + gaps : gaps };
    },
  };
}
