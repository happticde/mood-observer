import { sign, transcriptDigest, verify } from "./crypto.mjs";
import { check, hash } from "./history.mjs";

export const account = "synthetic";
let endpoint, session;

export function connect(url) {
  endpoint = url;
}

export async function post(path, value = {}) {
  const headers = { "Content-Type": "application/json" };
  if (session) headers.Authorization = "Bearer " + session;
  const response = await fetch(endpoint + "/" + path, {
    method: "POST", cache: "no-store", credentials: "omit", redirect: "error",
    headers, body: JSON.stringify(value),
  });
  check(response.ok, "Service rejected " + path + " (" + response.status + ")");
  return response.json();
}

export async function login(password) {
  session = undefined;
  session = (await post("login", { account, password })).session;
}

const fields = (pin, p) => ["mood", "1", p.purpose, "test", account, pin, p.generation, p.tip,
  p.nonce, p.device, p.publicKey, p.approval, p.next, p.binding];

export const changeTip = (pin, message) => transcriptDigest(fields(pin, message));

export async function proof(state, purpose, key, binding, target = {}, next = "", ticket) {
  const nonce = ticket ?? (await post("challenge", { purpose })).nonce;
  const message = {
    purpose, nonce, generation: state.generation, tip: state.tip,
    device: purpose === "pair" ? state.device.id : target.id ?? "",
    publicKey: target.publicKey ?? "", approval: target.approval ?? "", next, binding,
  };
  return { ...message, signature: await sign(key, fields(state.pin, message)) };
}

export async function verifyProof(pin, signer, message) {
  await verify(signer, fields(pin, message), message.signature);
}

export async function deviceProof(state) {
  const { device } = state;
  return proof(state, "device", device.private.publicKey, state.pin, device);
}

export async function proveCurrent(state) {
  check(!state.branches?.length, "Parent superseded");
  const response = await post("prove", await deviceProof(state));
  check(response.generation === state.generation && response.tip === state.tip, "Stale membership");
  if (state.receipt) {
    const evidence = await post("evidence");
    check(evidence.root === state.pin && evidence.generation === state.generation &&
      evidence.tip === state.tip && await hash(evidence.latest) === await hash(state.receipt),
      "Missing signed change");
  }
}
