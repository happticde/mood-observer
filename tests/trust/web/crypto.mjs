// Synthetic browser checks only. The caller wraps private JWKs before persistence.
import { fromHex, join, receiver, seal } from "../../interop/web/hpke.mjs";

const { subtle } = crypto;
const text = new TextEncoder();
const read = new TextDecoder("utf-8", { fatal: true });
const ecdsa = { name: "ECDSA", namedCurve: "P-256" };
const es256 = { name: "ECDSA", hash: "SHA-256" };
const ecdh = { name: "ECDH", namedCurve: "P-256" };
const protectedMap = fromHex("a20128044101"); // {1: ESP256 (-9), 4: h'01'}
const bytes = n => crypto.getRandomValues(new Uint8Array(n));
const serialize = value => text.encode(JSON.stringify(value));
const parse = data => JSON.parse(read.decode(data));

function base64(data) {
  const raw = new Uint8Array(data);
  let binary = "";
  for (let i = 0; i < raw.length; i += 8192) {
    binary += String.fromCharCode(...raw.subarray(i, i + 8192));
  }
  return btoa(binary);
}

function decode(value, length) {
  const raw = atob(value);
  if (btoa(raw) !== value || (length !== undefined && raw.length !== length)) {
    throw Error("Unexpected binary field");
  }
  return Uint8Array.from(raw, c => c.charCodeAt(0));
}

export const random = (n = 32) => base64(bytes(n));
export const digest = async value => base64(await subtle.digest("SHA-256", text.encode(value)));

export async function newDevice() {
  const device = { id: random(16), private: {} };
  for (const role of ["publicKey", "approval", "writer", "recipient"]) {
    const hpke = role === "recipient";
    const pair = await subtle.generateKey(hpke ? ecdh : ecdsa, true, hpke ? ["deriveBits"] : ["sign", "verify"]);
    device[role] = base64(await subtle.exportKey(hpke ? "raw" : "spki", pair.publicKey));
    device.private[role] = await subtle.exportKey("jwk", pair.privateKey);
  }
  return device;
}

// Deterministic CBOR subset for the fixed test transcripts and COSE Sig_structure.
function prefix(major, n) {
  if (n < 24) return [major + n];
  if (n < 256) return [major + 24, n];
  if (n < 65536) return [major + 25, n >> 8, n & 255];
  throw Error("Oversized test item");
}

function transcript(fields) {
  if (!Array.isArray(fields)) throw Error("Expected test fields");
  return join(prefix(128, fields.length), ...fields.map(field => {
    if (typeof field !== "string") throw Error("Expected text field");
    const raw = text.encode(field);
    return join(prefix(96, raw.length), raw);
  }));
}

function signatureInput(fields) {
  const body = transcript(fields);
  return join([0x84, 0x6a], "Signature1", [0x46], protectedMap, [0x40], prefix(64, body.length), body);
}

export async function transcriptDigest(fields) {
  return base64(await subtle.digest("SHA-256", transcript(fields)));
}

export async function sign(privateJwk, fields) {
  const key = await subtle.importKey("jwk", privateJwk, ecdsa, false, ["sign"]);
  return base64(await subtle.sign(es256, key, signatureInput(fields)));
}

export async function verify(publicSpki, fields, signature) {
  const key = await subtle.importKey("spki", decode(publicSpki), ecdsa, false, ["verify"]);
  if (!await subtle.verify(es256, key, decode(signature, 64), signatureInput(fields))) {
    throw Error("Invalid signature");
  }
}

function unpack(pair, length) {
  if (!Array.isArray(pair) || pair.length !== 2) throw Error("Invalid envelope");
  return [decode(pair[0], length), decode(pair[1])];
}

export async function box(publicPoint, info, fields, value) {
  if (!info || typeof info !== "string") throw Error("Missing HPKE purpose");
  const { enc, wrapped } = await seal(decode(publicPoint, 65), serialize(value), transcript(fields), info);
  return [base64(enc), base64(wrapped)];
}

export async function unbox(privateJwk, info, fields, envelope) {
  if (!privateJwk || !info || typeof info !== "string") throw Error("Missing HPKE recipient or purpose");
  const [enc, wrapped] = unpack(envelope, 65);
  const destination = await receiver(privateJwk);
  return parse(await destination.open(enc, wrapped, transcript(fields), info));
}

export async function encrypt(base64Key, fields, value) {
  const key = await subtle.importKey("raw", decode(base64Key, 32), "AES-GCM", false, ["encrypt"]);
  const iv = bytes(12);
  const cipher = await subtle.encrypt({ name: "AES-GCM", iv, additionalData: transcript(fields) }, key, serialize(value));
  return [base64(iv), base64(cipher)];
}

export async function decrypt(base64Key, fields, envelope) {
  const key = await subtle.importKey("raw", decode(base64Key, 32), "AES-GCM", false, ["decrypt"]);
  const [iv, cipher] = unpack(envelope, 12);
  return parse(await subtle.decrypt({ name: "AES-GCM", iv, additionalData: transcript(fields) }, key, cipher));
}
