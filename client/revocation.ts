import { digest, matchKey, sign, unhex } from "./identity.js";
import type { ActiveIdentity } from "./identity.js";
import { encode, hash, same, verifies, verifyGrant } from "./exchange.js";
import type { Applicant, Enrollment } from "./exchange.js";
import { recoveryAuthorization } from "./revision.js";
import type { RecoveryDocument } from "./revision.js";
import type { createSession } from "./session.js";

type Session = ReturnType<typeof createSession>;
type Member = {
  id: string; full: boolean; service: string; approval: string; status: "confirmed" | "pending" | "revoked";
};
type State = { grants: string[][][]; changes: string[][]; confirmations: string[][] };
type Verified = Awaited<ReturnType<typeof verifyChanges>>;
export type Recovery = { document: RecoveryDocument; enrollment: Enrollment };

function requireProof(ok: boolean): asserts ok {
  if (!ok) throw Error("Cannot verify device changes. Sync paused. Local edits are preserved.");
}

function last(members: Member[], target: Member) {
  return !members.some(m => m.id !== target.id && m.status !== "revoked" && (!target.full || m.full));
}

function checkHeader(row: string[], scope: string[], tip: string, length: number) {
  requireProof(Array.isArray(row) && row.length === length && row.every(f => typeof f === "string") &&
    row[0] === "mood-observer" && row[1] === "1" && same(row.slice(3, 8), scope) && row[10] === tip &&
    /^\d{13}$/.test(row[11]) && /^[0-9a-f]{64}$/.test(row[12]));
}

// Verify the linear history against the locally authenticated root. A server device
// list, timestamp or newer sibling cannot replace a previously verified change.
export async function verifyChanges(root: string[], value: unknown, pinned?: string,
    advance?: (tip: string) => Promise<void>) {
  const { grants, changes, confirmations } = value as State;
  requireProof(Array.isArray(grants) && Array.isArray(changes));
  const scope = [...root.slice(3, 7), await hash(root)];
  const members: Member[] = [];
  function add(id: string, full: boolean, service: string, approval: string) {
    requireProof(!members.some(m => m.id === id));
    members.push({ id, full, service, approval, status: changes.length ? "pending" : "confirmed" });
  }
  add(root[7], true, root[8], root[10]);
  const points = new Set<string>();
  for (const grant of grants) {
    const { fullGrant } = await verifyGrant(root, grant);
    const [request] = grant;
    for (const key of request.slice(10, 14)) {
      requireProof(!points.has(key));
      points.add(key);
    }
    add(request[8], !!fullGrant, request[10], request[12]);
  }

  let tip = scope[4], extending = !pinned || pinned === tip;
  const tips = [tip];
  for (const row of changes) {
    checkHeader(row, scope, tip, 15);
    const fields = row.slice(0, 13);
    const target = members.find(m => m.id === row[8]);
    const actor = members.find(m => m.id === row[9]);
    requireProof(!!target && target.status !== "revoked");
    if (row[2] === "retire") {
      requireProof(actor === target && await verifies(target.approval, fields, row[13]));
      if (row[14] || last(members, target)) requireProof(await verifies(root[12], fields, row[14]));
    } else {
      requireProof(row[2] === "revoke" && row[14] === "" && actor !== target);
      if (row[9] === "recovery") requireProof(await verifies(root[12], fields, row[13]));
      else requireProof(!!actor && actor.status !== "revoked" && (!target.full || actor.full) &&
        await verifies(actor.approval, fields, row[13]));
    }
    target.status = "revoked";
    tip = await hash(row);
    tips.push(tip);
    // Keep an authentic prefix even if the relay appends a malformed successor.
    if (extending) await advance?.(tip);
    else extending = tip === pinned;
  }
  requireProof(extending);
  return { scope, tip, tips, members, grants, changes, confirmations };
}

// Pin removals before processing optional acknowledgments. A bad confirmation
// cannot make an already verified revocation disappear on the next restart.
export async function verifyConfirmations(state: Verified) {
  requireProof(Array.isArray(state.confirmations));
  for (const row of state.confirmations) {
    checkHeader(row, state.scope, state.tip, 14);
    const member = state.members.find(m => m.id === row[8]);
    requireProof(row[2] === "confirm" && row[8] === row[9] && member?.status === "pending" &&
      await verifies(member.service, row.slice(0, 13), row[13]));
    member.status = "confirmed";
  }
  return state;
}

function display({ tip, members, changes }: Verified) {
  return { tip, started: changes.at(-1)?.[11], entries: members.map(({ id, full, status }) => ({ id, full, status })) };
}

async function prepare(session: Session, state: Verified, action: "revoke" | "retire" | "confirm",
    target: string, actor: string, key: CryptoKey, recovery?: CryptoKey) {
  const challenge = await session.challenge(state.scope[1]);
  const fields = ["mood-observer", "1", action, ...state.scope, target, actor, state.tip,
    String(Date.now()), await digest(unhex(challenge))];
  const proof = await sign(key, encode(fields));
  const recoveryProof = recovery && await sign(recovery, encode(fields));
  return { fields, challenge, proof, recoveryProof };
}

type Request = Awaited<ReturnType<typeof prepare>>;
const evidence = (request: Request) => [...request.fields, request.proof, request.recoveryProof ?? ""];

async function revoke(session: Session, state: Verified, target: string, actor: string, key: CryptoKey,
    guard: () => Promise<void>, apply: (data: unknown) => Promise<Verified>) {
  const device = state.members.find(m => m.id === target);
  const signer = state.members.find(m => m.id === actor);
  requireProof(!!device && device.status !== "revoked" && target !== actor &&
    (actor === "recovery" || (!!signer && signer.status !== "revoked" && (!device.full || signer.full))));
  const request = await prepare(session, state, "revoke", target, actor, key);
  await guard();
  const result = await apply(await session.revocations(state.scope[1], request));
  requireProof(result.changes.some(row => same(row, evidence(request))));
  return result;
}

// Recovery also works from a signed-in browser with no local device keys.
export async function revokeWithRecovery(session: Session, account: string, target: string,
    { document, enrollment }: Recovery, current: () => void, remember: (root: string[], tips: string[]) => Promise<void>) {
  const { root } = enrollment;
  requireProof(root[4] === account);
  const key = await recoveryAuthorization(document, enrollment);
  const apply = async (data: unknown) => {
    const state = await verifyChanges(root, data);
    await remember(root, state.tips);
    current();
    return verifyConfirmations(state);
  };
  current();
  const state = await apply(await session.revocations(account, undefined, await hash(root)));
  return display(await revoke(session, state, target, "recovery", key, async () => current(), apply));
}

export function revocations(identity: ActiveIdentity | Applicant, session: Session,
    approval: (secret: string) => Promise<CryptoKey>, guard: () => Promise<void>,
    pinned: () => string | undefined, pin: (tip: string) => Promise<void>, recoveryTip?: string) {
  const { enrollment } = identity;
  const { root } = enrollment;
  const account = root[4], local = "request" in identity ? identity.request[8] : root[7];

  async function apply(data: unknown) {
    let previous = pinned();
    const state = await verifyChanges(root, data, previous, async tip => {
      await guard();
      requireProof(pinned() === previous);
      await pin(tip);
      previous = tip;
    });
    await guard();
    requireProof(pinned() === previous && (!recoveryTip || state.tips.includes(recoveryTip)));
    return verifyConfirmations(state);
  }

  async function read() {
    const fingerprint = await hash(root);
    await guard();
    return apply(await session.revocations(account, undefined, fingerprint));
  }

  async function confirm(state: Verified) {
    const own = state.members.find(m => m.id === local);
    if (own?.status !== "pending") return state;
    const key = await matchKey(identity.serviceKey, own.service);
    const request = await prepare(session, state, "confirm", local, local, key);
    await guard();
    const next = await apply(await session.revocations(account, request));
    requireProof(next.tip === state.tip && next.members.some(m => m.id === local && m.status === "confirmed"));
    return next;
  }

  return {
    review: async () => display(await confirm(await read())),
    async remove(target: string, proof: string | Recovery) {
      if (target === local) throw Error("Use device removal on this browser");
      const state = await read();
      const recovery = typeof proof !== "string";
      if (recovery) requireProof(same(proof.enrollment.root, root));
      const key = recovery ? await recoveryAuthorization(proof.document, enrollment) : await approval(proof);
      const next = await revoke(session, state, target, recovery ? "recovery" : local, key, guard, apply);
      return display(await confirm(next));
    },
    async sync(fields?: string[], request?: string[]) {
      const state = await confirm(await read());
      const target = fields?.[8];
      if (state.members.some(m => (m.id === local || m.id === target) && m.status === "revoked"))
        throw Error("Device revoked. Sync stopped. Unsent edits stay on this device.");
      if (fields?.[2] === "pair-copy") {
        const grant = state.grants.find(([candidate]) => candidate[8] === target);
        requireProof(!!grant && !!request && same(grant[0], request) && fields[9] === await hash(grant.at(-1)!));
      }
      if (fields?.[2] === "pair-approve" || fields?.[2] === "pair-config") {
        // A new identifier must not recycle a removed enrollment's key in any role.
        requireProof(!!request && !state.grants.some(([candidate]) =>
          candidate[8] !== target && candidate.slice(10, 14).some(point => request.slice(10, 14).includes(point))));
      }
      return state.tips;
    },
    async retirement() {
      const { members } = await read();
      const own = members.find(m => m.id === local);
      requireProof(!!own && own.status !== "revoked");
      return last(members, own);
    },
    async retire(secret: string, document: RecoveryDocument | undefined, intent: string[] | undefined,
        remember: (row?: string[]) => Promise<void>) {
      const state = await read();
      const own = state.members.find(m => m.id === local);
      requireProof(!!own);
      const key = await approval(secret);
      if (own.status === "revoked") {
        // Only this browser's persisted retirement can authorize deletion after a lost reply.
        const change = state.changes.find(row => row[8] === local);
        if (intent && change?.[2] === "revoke") {
          await remember();
          throw Error("Another device revoked this enrollment. Unlock locally to review the retained edits.");
        }
        requireProof(!!intent && !!change && same(change, intent));
        await guard();
        return session.finishRetirement(account, false);
      }
      if (last(state.members, own) && !document) throw Error("Verify the saved content recovery key");
      const recovery = document && await recoveryAuthorization(document, enrollment);
      const request = await prepare(session, state, "retire", local, local, key, recovery);
      const row = evidence(request);
      await remember(row);
      await guard();
      const result = await verifyChanges(root, await session.revocations(account, request), state.tip);
      requireProof(result.changes.some(change => same(change, row)));
      await guard();
      await session.finishRetirement(account, true);
    },
  };
}
