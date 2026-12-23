// The first enrollment is the sole approver in this one-step experiment.
import { box, newDevice, random, sign, unbox, verify } from "./crypto.mjs";
import { allowed, check, deliver, hash, identity, inspectRoot, view } from "./history.mjs";
import { account, changeTip, proof, proveCurrent, verifyProof } from "./service.mjs";

const day = "2026-04-01"; // Synthetic authorization day in the user's calendar.
const roles = ["publicKey", "approval", "writer"];
const context = "mood/1/pair";
const prefix = (state, purpose) => ["mood", "1", purpose, "test", account,
  state.pin, state.generation, state.tip];

function fresh(request) {
  check(Number.isSafeInteger(request.expires) && request.expires > Date.now(), "Expired request");
}

export async function candidate(evidence, lifetime = 120000) {
  const { root: pin, generation, tip } = evidence;
  // The service supplies a tentative root only. No trust until the two displays match.
  const root = await inspectRoot(account, evidence.package, pin);
  check(root.generation === generation && tip === pin, "Expected initial membership");
  const device = await newDevice();
  const state = { phase: "applicant", root, device, pin, generation, tip };
  const request = {
    scope: prefix(state, "request"), target: identity(device),
    expires: Date.now() + lifetime, id: random(16),
  };
  const signatures = {};
  for (const role of roles) {
    signatures[role] = await sign(device.private[role], ["request", role, await hash(request)]);
  }
  state.request = { request, signatures };
  return state;
}

export async function offer(state, envelope) {
  const { request, signatures } = envelope;
  fresh(request);
  check(await hash(request.scope) === await hash(prefix(state, "request")), "Wrong request scope");
  const target = request.target;
  check(new Set(roles.map(role => target[role])).size === roles.length, "Duplicate role");
  for (const role of roles) {
    await verify(target[role], ["request", role, await hash(request)], signatures[role]);
  }
  await proveCurrent(state);
  const fields = [...prefix(state, "offer"), await hash(envelope), await hash(identity(state.device))];
  const challenge = { nonce: random(), day, configuration: state.root.config, access: "limited" };
  const sealed = await box(target.recipient, context, fields, challenge);
  const signature = await sign(state.device.private.approval, [...fields, await hash(sealed)]);
  return exchange(envelope, { fields, sealed, signature }, challenge);
}

async function exchange(envelope, offer, challenge) {
  const transcript = await hash([envelope, offer]);
  const comparison = await hash(["display", transcript, challenge]);
  const answer = await hash(["response", transcript, challenge]);
  return { envelope, offer, transcript, comparison, answer, firstDay: challenge.day };
}

export async function inspectOffer(state, message) {
  fresh(state.request.request);
  const { first } = state.root;
  const fields = [...prefix(state, "offer"), await hash(state.request), await hash(first)];
  check(await hash(fields) === await hash(message.fields), "Wrong exchange");
  await verify(first.approval, [...fields, await hash(message.sealed)], message.signature);
  const value = await unbox(state.device.private.recipient, context, fields, message.sealed);
  check(value.access === "limited" && value.day === day && value.configuration === state.root.config,
    "Wrong access");
  return exchange(state.request, message, value);
}

function compare(exchange, observed) {
  fresh(exchange.envelope.request);
  check(observed === exchange.comparison, "Comparison failed");
}

export async function respond(state, exchange, observed) {
  compare(exchange, observed);
  const fields = [...prefix(state, "response"), exchange.transcript, exchange.answer];
  const signature = await sign(state.device.private.approval, fields);
  const response = { answer: exchange.answer, signature };
  const join = await joinFields(state, exchange, response);
  return { ...response, possession: await sign(state.device.private.publicKey, join) };
}

async function joinFields(state, exchange, response) {
  const { target, expires } = exchange.envelope.request;
  return [...prefix(state, "join"), target.id, target.publicKey, target.approval, String(expires),
    await hash([exchange.transcript, response.answer, response.signature])];
}

async function grantBinding(state, exchange, response) {
  const join = await joinFields(state, exchange, response);
  await verify(exchange.envelope.request.target.publicKey, join, response.possession);
  return JSON.stringify([join.at(-2), join.at(-1), response.possession]);
}

export async function authorize(state, exchange, observed, response) {
  compare(exchange, observed);
  const { target } = exchange.envelope.request;
  check(response.answer === exchange.answer, "Wrong challenge answer");
  await verify(target.approval, [...prefix(state, "response"), exchange.transcript, response.answer],
    response.signature);
  return signGrant(state, exchange, response);
}

export async function signGrant(state, exchange, response) {
  fresh(exchange.envelope.request);
  const { target } = exchange.envelope.request;
  const binding = await grantBinding(state, exchange, response);
  if (state.grant) check(state.grant.binding === binding, "Changed approval");
  await proveCurrent(state);
  return proof(state, "pair", state.device.private.approval, binding, target, target.id);
}

export async function distribute(state, exchange, grant) {
  const { target } = exchange.envelope.request;
  check(await changeTip(state.pin, grant) === state.tip && grant.next === target.id, "Wrong delivery");
  await proveCurrent(state);
  return deliver(state.root, state.device, state.device, target, state.tip, state.items, exchange.firstDay);
}

export async function accept(state, grant, items) {
  const { root, device, exchange, response } = state;
  await verifyProof(state.pin, root.first.approval, grant);
  check(grant.purpose === "pair" && grant.generation === state.generation && grant.tip === state.tip &&
    grant.device === root.first.id && grant.next === device.id && grant.publicKey === device.publicKey &&
    grant.approval === device.approval && grant.binding === await grantBinding(state, exchange, response),
    "Wrong grant");
  const tip = await changeTip(state.pin, grant);
  const next = { phase: "limited", device, root, pin: state.pin, tip,
    generation: state.generation, firstDay: exchange.firstDay, items, signer: root.first,
    copyTip: tip, receipt: grant };
  await proveCurrent(next);
  const values = await view(root, device, items, root.first, tip);
  for (const [i, value] of values.entries()) {
    check(await allowed(root, items[i].record, value, next.firstDay), "Exceeded grant");
  }
  const configuration = items.find((_, i) => values[i].kind === "current-config");
  check(configuration && await hash(configuration.record) === root.config, "Missing current configuration");
  return next;
}
