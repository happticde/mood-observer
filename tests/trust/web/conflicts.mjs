// Replay signed siblings of the one committed pairing. The driver models
// a relay showing different subsets, without changing the linear service.
import { random, sign, transcriptDigest, verify } from "./crypto.mjs";
import { check, hash, identity, openPackage, write } from "./history.mjs";
import { recoveryEvidence, verifyTransition } from "./recovery.mjs";

function members(state) {
  check(["paired", "limited"].includes(state.phase), "Expected paired parent");
  const phone = state.peer ?? identity(state.device);
  check(phone.id === state.receipt.next && phone.approval === state.receipt.approval &&
    phone.publicKey === state.receipt.publicKey, "Wrong peer");
  return [state.root.first, phone];
}

async function fields(state, { action, actor, target }) {
  return ["mood", "1", "fork", "test", state.root.account, state.pin, state.generation,
    state.tip, action, actor, await hash(target)];
}

export async function change(state, action, target, recovery) {
  permit(state);
  check(!state.branches?.length, "Parent superseded");
  const signer = recovery ?? state.device;
  const body = { action, actor: signer.id, target };
  return { ...body, signature: await sign(signer.private.approval, await fields(state, body)) };
}

export async function revokeWithDocument(state, bundle, document) {
  check(state.pin === document.pin, "Document mismatch");
  const { recovery } = await openPackage(state.root.account, bundle, document);
  return change(state, "revoke", state.root.first, recovery);
}

// Only the fixed synthetic day and roles of this experiment are in scope.
async function verified(state, evidence) {
  const { recovery } = state.root;
  if (evidence.transition) {
    const parent = state.phase === "restored" ? state.receipt : state;
    await verifyTransition({ ...state, tip: parent.tip, generation: parent.generation }, evidence);
    // A replacement session challenge for an identical recovery is not a fork.
    const { generation, tip: source, next, binding } = evidence.transition;
    const tip = await transcriptDigest(["recovery-intent", state.pin, generation, source, next, binding]);
    return { tip, action: "recover", target: identity(evidence.device) };
  }
  const [first, phone] = members(state);
  const { action, actor, target, signature } = evidence;
  const signer = [first, phone, recovery].find(member => member.id === actor);
  check(signer, "Unknown signer");
  const body = await fields(state, evidence);
  await verify(signer.approval, body, signature);
  if (action === "revoke") {
    const victim = [first, phone].find(member => member.id === target.id);
    check(victim && await hash(victim) === await hash(target) && actor !== victim.id &&
      (victim === phone || signer === recovery), "Unauthorized revocation");
  } else {
    check(action === "grant-limited" && signer !== recovery, "Unsupported action");
  }
  return { tip: await transcriptDigest(body), action, actor, target: identity(target) };
}

async function append(state, evidence) {
  const entry = await verified(state, evidence);
  const branches = state.branches ?? [];
  if (branches.some(b => b.tip === entry.tip)) return state;
  if (entry.action !== "revoke") {
    const known = state.phase === "restored" ? [state.root.first, state.root.recovery] :
      [...members(state), state.root.recovery];
    for (const key of ["id", "publicKey", "approval", "writer", "recipient"]) {
      check(entry.target[key] && known.every(member => member[key] !== entry.target[key]), "Reused identity");
    }
  }
  return { ...state, branches: [...branches, { ...entry, evidence }] };
}

export async function receive(state, evidence) {
  if (state.phase !== "restored" || state.branches) return append(state, evidence);
  const current = await append(state, recoveryEvidence({
    device: state.device, transition: state.receipt, operation: state.operation,
  }));
  const next = await append(current, evidence);
  return next === current ? state : next;
}

export function review(state) {
  const branches = state.branches ?? [];
  const tips = branches.map(b => b.tip).sort();
  const revoked = [...new Set(branches.filter(b => b.action === "revoke").map(b => b.target.id))].sort();
  const suspended = branches.filter(b => b.action === "grant-limited" && revoked.includes(b.actor))
    .map(b => b.target.id).sort();
  // This fixture never resolves siblings. A single recovery replaces both
  // parent members. No conflicting set can supply a distribution list.
  let readers = [];
  if (branches.length <= 1) {
    const [branch] = branches;
    if (branch?.action === "recover") readers = [branch.target];
    else if (state.phase === "restored") readers = [identity(state.device)];
    else readers = members(state);
    if (branch?.action === "grant-limited") readers.push(branch.target);
    readers = readers.filter(reader => !revoked.includes(reader.id));
  }
  return { tips, revoked, suspended, readers, restricted: tips.length > 1 };
}

function permit(state) {
  const result = review(state);
  check(!result.restricted, "Restricted sync");
  check(result.readers.some(reader => reader.id === state.device.id), "Enrollment excluded");
  return result;
}

export function queue(state) {
  const edit = { operation: random(16), kind: "break", day: "2026-04-02" };
  return { ...state, queue: [...(state.queue ?? []), edit] };
}

export async function dispatch(state) {
  const { tips, readers } = permit(state);
  const edit = state.queue[0];
  return write(state.root, state.device, [...readers, state.root.recovery], tips[0] ?? state.tip, edit);
}
