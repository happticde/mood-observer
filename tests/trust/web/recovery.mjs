import { newDevice, random } from "./crypto.mjs";
import { check, deliver, hash, identity, openPackage, view } from "./history.mjs";
import { account, changeTip, post, proof, proveCurrent, verifyProof } from "./service.mjs";

async function read(evidence, document) {
  const { root: pin, package: bundle, generation, tip } = evidence;
  check(pin === document.pin, "Document mismatch");
  const { root, recovery } = await openPackage(account, bundle, document);
  // The initial enrollment may be the only one the user has ever had.
  const { latest } = evidence;
  if (latest === null) {
    check(tip === pin && generation === root.generation, "Missing signed change");
  } else {
    if (generation === root.generation) {
      check(latest.purpose === "pair" && latest.generation === generation &&
        latest.tip === pin && latest.device === root.first.id, "Wrong parent");
      await verifyProof(pin, root.first.approval, latest);
    } else {
      check(latest.purpose === "recover" && latest.next === generation, "Wrong generation");
      await verifyProof(pin, root.recovery.approval, latest);
    }
    check(await changeTip(pin, latest) === tip, "Wrong membership digest");
  }
  const challenge = await proof({ pin, generation, tip }, "read", recovery.private.approval, pin);
  const result = await post("prove", challenge);
  check(result.generation === generation && result.tip === tip, "Stale recovery read");
  const items = JSON.parse(result.archive);
  check(await hash(items) === root.archive, "Archive mismatch");
  await view(root, recovery, items, root.first, root.generation);
  return { root, recovery, items };
}

const binding = state => hash(["only-member", state.operation, identity(state.device)]);

export function recoveryEvidence({ transition, operation, device }) {
  return { transition, operation, device: identity(device) };
}

export async function prepareRecovery(evidence, document, confirmed, pending) {
  const { root, recovery } = await read(evidence, document);
  check(confirmed === true, "Explicit confirmation required");
  const { root: pin, generation, tip } = evidence;
  const state = pending ?? {
    phase: "recovering", device: await newDevice(), root, pin, generation, tip,
    operation: random(16), next: random(16),
  };
  check(state.phase === "recovering" && state.pin === pin && state.generation === generation &&
    state.tip === tip, "Recovery parent changed");
  // A retry before commit preserves the device and operation but needs a new session challenge.
  const transition = await proof(state, "recover", recovery.private.approval,
    await binding(state), state.device, state.next);
  return { ...state, transition };
}

export async function verifyTransition({ pin, root, tip, generation }, evidence) {
  const { transition, device } = evidence;
  await verifyProof(pin, root.recovery.approval, transition);
  check(transition.purpose === "recover" && transition.device === device.id &&
    transition.publicKey === device.publicKey && transition.approval === device.approval &&
    transition.binding === await binding(evidence) && transition.next && transition.next !== generation &&
    transition.tip === tip && transition.generation === generation, "Transition mismatch");
  return changeTip(pin, transition);
}

export async function restore(state, evidence, document) {
  const { pin, root, device, transition } = state;
  const tip = await verifyTransition(state, state);
  check(transition.next === state.next && evidence.root === pin && evidence.tip === tip &&
    evidence.generation === state.next, "Unconfirmed transition");
  const next = {
    phase: "restored", pin, root, device, generation: state.next, tip,
    copyTip: tip, signer: identity(device), receipt: transition, operation: state.operation,
  };
  await proveCurrent(next);
  const { recovery, items } = await read(evidence, document);
  next.items = await deliver(root, recovery, device, device, next.tip, items, "");
  await view(root, device, next.items, next.signer, next.tip);
  return next;
}

export async function checkRecoveryCopy(state, item, document) {
  await proveCurrent(state);
  const { recovery } = await read(await post("evidence"), document);
  return view(state.root, recovery, [item], state.device, state.tip, state.device, state.tip);
}
