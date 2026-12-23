// Browser-side steps of the synthetic experiment. Only public messages and the
// simulated user's document leave this page through the driver.
import { digest, newDevice, random } from "./crypto.mjs";
import { allowed, cannotOpen, check, createHistory, hash, identity, inspectRoot, view, write } from "./history.mjs";
import { account, changeTip, connect, deviceProof, login, post, proof, proveCurrent } from "./service.mjs";
import { initialize, save, unlock } from "./storage.mjs";
import { accept, authorize, candidate, distribute, inspectOffer, offer, respond, signGrant } from "./pairing.mjs";
import { checkRecoveryCopy, prepareRecovery, recoveryEvidence, restore } from "./recovery.mjs";
import { change, dispatch, queue, receive, review, revokeWithDocument } from "./conflicts.mjs";

let state, draft, exchange;
function requirePhase(...phases) {
  check(phases.includes(state?.phase), "Wrong phase");
}

async function persist(next, passphrase) {
  if (passphrase === undefined) await save(next);
  else await initialize(passphrase, next);
  state = next;
}

async function prepare() {
  draft = await createHistory(account);
  return draft.document;
}

async function checkDocument(codePart, secretPart, passphrase) {
  const { first, archive, bundle, document } = draft;
  check(codePart === document.accountCode.slice(5, 13) && secretPart === document.secret.slice(11, 19),
    "Document check failed");
  const pin = document.pin;
  const root = await inspectRoot(account, bundle, pin);
  await persist({
    phase: "setup", device: first, items: archive, bundle, root, generation: root.generation,
    tip: pin, pin, copyTip: root.generation, signer: root.first,
  }, passphrase);
  draft = undefined;
}

async function register(password) {
  requirePhase("setup");
  const { device, pin, root, bundle, generation, items } = state;
  const binding = await hash([account, pin, device.id, device.publicKey, device.approval,
    root.recovery.approval, generation, await digest(bundle), await hash(items)]);
  const { ticket } = await post("register", { account, password, root: pin, binding });
  const result = await proof(state, "setup", device.private.publicKey,
    await digest(bundle), device, root.recovery.approval, ticket);
  await persist({ ...state, setup: {
    ticket, root: pin, package: bundle, archive: JSON.stringify(items), device: device.id,
    publicKey: device.publicKey, approval: device.approval, recovery: root.recovery.approval,
    generation, signature: result.signature,
  } });
}

async function activate() {
  requirePhase("setup");
  const evidence = await post("evidence");
  check(state.bundle === evidence.package && state.pin === evidence.root, "Setup mismatch");
  await proveCurrent(state);
  const { setup, bundle, ...active } = state;
  await persist({ ...active, phase: "owner" });
}

async function compareAndSign(observed, response, passphrase) {
  requirePhase("owner");
  const fresh = await unlock(passphrase);
  check(fresh.phase === state.phase && fresh.tip === state.tip, "Changed approver");
  const grant = await authorize(fresh, exchange, observed, response);
  await persist({ ...fresh, phase: "granting", exchange, response, grant });
  return grant;
}

async function retryGrant(passphrase) {
  requirePhase("granting");
  const fresh = await unlock(passphrase);
  check(fresh.phase === "granting" && fresh.grant.nonce === state.grant.nonce, "Changed approver");
  // The comparison and answer have already been checked and stored in the encrypted vault.
  const grant = await signGrant(fresh, fresh.exchange, fresh.response);
  await persist({ ...fresh, grant });
  return grant;
}

async function finishGrant() {
  requirePhase("granting");
  const { grant, exchange: approved, response, ...current } = state;
  const next = { ...current, phase: "paired", tip: await changeTip(state.pin, grant), receipt: grant };
  const items = await distribute(next, approved, grant);
  await persist({ ...next, delivery: { grant, items }, peer: approved.envelope.request.target });
  return state.delivery;
}

async function recover(password, document, confirmed, passphrase, evidence) {
  if (state) requirePhase("recovering");
  await login(password);
  const next = await prepareRecovery(evidence ?? await post("evidence"), document, confirmed, state);
  await persist(next, state ? undefined : passphrase);
}

async function future() {
  requirePhase("restored");
  await proveCurrent(state);
  const { device, root, tip } = state;
  const value = { kind: "break", day: "2026-04-02" };
  const item = await write(root, device, [device, root.recovery], tip, value);
  const opened = await view(root, device, [item], device, tip, device, tip);
  check(await hash(opened) === await hash([value]), "Future record failed");
  return item;
}

window.fixture = {
  connect, login, prepare, checkDocument, register, activate, compareAndSign, retryGrant, finishGrant, recover, future,
  async redeliver() {
    requirePhase("paired");
    await proveCurrent(state);
    return state.delivery;
  },
  async recoverCopy(password, document, item) {
    requirePhase("restored");
    await login(password);
    return checkRecoveryCopy(state, item, document);
  },
  async unlock(passphrase) {
    state = exchange = undefined;
    state = await unlock(passphrase);
    return state.phase;
  },
  async history() {
    requirePhase("owner", "paired", "limited", "restored");
    return view(state.root, state.device, state.items, state.signer, state.copyTip);
  },
  async setup(alter = false) {
    requirePhase("setup");
    const payload = { ...state.setup };
    if (alter) payload.archive = "[]";
    return post("setup", payload);
  },
  evidence: () => post("evidence"),
  submit: message => post("prove", message),
  current: () => proveCurrent(state),
  verifyExclusion: items => cannotOpen(state.device, items),
  excluded: () => state.items[1],
  async request(passphrase) {
    const next = await candidate(await post("evidence"));
    await persist(next, passphrase);
    return next.request;
  },
  async offer(envelope) {
    requirePhase("owner");
    exchange = undefined;
    exchange = await offer(state, envelope);
    return { offer: exchange.offer, display: exchange.comparison };
  },
  async inspect(message) {
    requirePhase("applicant");
    exchange = undefined;
    exchange = await inspectOffer(state, message);
    return exchange.comparison;
  },
  async answer(observed) {
    requirePhase("applicant");
    const response = await respond(state, exchange, observed);
    await persist({ ...state, phase: "waiting", exchange, response });
    return response;
  },
  async accept(grant, items) {
    requirePhase("waiting");
    await persist(await accept(state, grant, items));
  },
  async commit() {
    requirePhase("recovering");
    return post("prove", state.transition);
  },
  recoveryEvidence() {
    requirePhase("recovering");
    return recoveryEvidence(state);
  },
  async resume(document) {
    requirePhase("recovering");
    await persist(await restore(state, await post("evidence"), document));
  },

  // The driver can reorder signed evidence, but cannot supply membership lists.
  async signChange(action, target, passphrase) {
    const fresh = await unlock(passphrase);
    check(fresh.tip === state.tip, "Changed parent");
    return change(fresh, action, target);
  },
  revokeWithDocument: (bundle, document) => revokeWithDocument(state, bundle, document),
  async receive(evidence) {
    await persist(await receive(state, evidence));
    return review(state);
  },
  async preview(sequence) {
    let next = state;
    for (const evidence of sequence) next = await receive(next, evidence);
    return review(next);
  },
  review: () => review(state),
  async queue() {
    await persist(queue(state));
    return state.queue;
  },
  queued: () => state.queue,
  dispatch: () => dispatch(state),
  async openDispatch(item, author, tip) {
    return view(state.root, state.device, [item], author, tip, author, tip);
  },

  // Negative controls use the real endpoints and keys. No private key export.
  async checkBoundary() {
    const record = state.items[1].record;
    for (const value of [{ kind: "break" }, { kind: "break", day: "2026-04-31" },
      { kind: "current-config" }, { kind: "unknown", day: "2026-04-01" }]) {
      check(!await allowed(state.root, record, value, "2026-04-01"), "Unclassified release");
    }
  },
  async expired() {
    return (await candidate(await post("evidence"), -1)).request;
  },
  async alteredRegistration(password) {
    return post("register", { account, password, root: state.pin, binding: random() });
  },
  async replacementRoot() {
    const { bundle, document } = await createHistory(account);
    return { package: bundle, root: document.pin };
  },
  async accountOnly() {
    const { root: pin, generation, tip } = await post("evidence");
    const device = await newDevice();
    return post("prove", await proof({ pin, generation, tip }, "read", device.private.approval, pin));
  },
  async invalidApplicant() {
    requirePhase("granting");
    const target = state.exchange.envelope.request.target;
    const parts = JSON.parse(state.grant.binding);
    parts[2] = random(64);
    const invalid = await proof(state, "pair", state.device.private.approval,
      JSON.stringify(parts), target, target.id);
    return post("prove", invalid);
  },
  async checkOldIdentity() {
    const { root: pin, generation, tip } = await post("evidence");
    return post("prove", await deviceProof({ device: state.device, pin, generation, tip }));
  },
  async pendingProof() {
    return deviceProof(state);
  },
  identity: () => identity(state.device),
};
