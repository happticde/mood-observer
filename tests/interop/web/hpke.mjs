// Test adapter only. RFC 9180 base mode, P-256 / HKDF-SHA256 / AES-128-GCM,
// sequence zero only. The independent receiver uses OpenSSL's HPKE API.
const { subtle } = crypto;
const ecdh = { name: "ECDH", namedCurve: "P-256" };
const kem = "KEM\x00\x10";
const suite = "HPKE\x00\x10\x00\x01\x00\x01";
const text = new TextEncoder();
const empty = new Uint8Array();
export const hex = bytes => Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
export const fromHex = str => Uint8Array.from(str.match(/../g), b => parseInt(b, 16));

export function join(...parts) {
  const arrays = parts.map(p => typeof p === "string" ? text.encode(p) : p);
  const result = new Uint8Array(arrays.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of arrays) {
    result.set(p, at);
    at += p.length;
  }
  return result;
}

async function hmac(raw, data) {
  const key = await subtle.importKey("raw", raw, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await subtle.sign("HMAC", key, data));
}

const extract = (id, label, input, salt = new Uint8Array(32)) =>
  hmac(salt, join("HPKE-v1", id, label, input));

// Each output in this fixed suite fits in one SHA-256 block.
async function expand(id, key, label, context, length) {
  if (length > 32) throw Error("Unexpected output size");
  return (await hmac(key, join([0, length], "HPKE-v1", id, label, context, [1]))).slice(0, length);
}

async function schedule(shared, info = "mood/1/copy") {
  const context = join([0], await extract(suite, "psk_id_hash", empty),
    await extract(suite, "info_hash", info));
  const secret = await extract(suite, "secret", empty, shared);
  const raw = await expand(suite, secret, "key", context, 16);
  const iv = await expand(suite, secret, "base_nonce", context, 12);
  const key = await subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
  return { key, iv };
}

async function context(privateKey, other, enc, recipient, info) {
  const peer = await subtle.importKey("raw", other, ecdh, false, []);
  const dh = await subtle.deriveBits({ name: "ECDH", public: peer }, privateKey, 256);
  const prk = await extract(kem, "eae_prk", new Uint8Array(dh));
  return schedule(await expand(kem, prk, "shared_secret", join(enc, recipient), 32), info);
}

async function importPair(jwk) {
  const { kty, crv, x, y } = jwk;
  const publicKey = await subtle.importKey("jwk", { kty, crv, x, y }, ecdh, true, []);
  const privateKey = await subtle.importKey("jwk", jwk, ecdh, false, ["deriveBits"]);
  return { publicKey, privateKey };
}

export async function receiver(jwk) {
  const pair = jwk === undefined ? await subtle.generateKey(ecdh, false, ["deriveBits"]) : await importPair(jwk);
  const point = new Uint8Array(await subtle.exportKey("raw", pair.publicKey));
  return {
    point,
    async open(enc, wrapped, additionalData, info) {
      const { key, iv } = await context(pair.privateKey, enc, enc, point, info);
      return subtle.decrypt({ name: "AES-GCM", iv, additionalData }, key, wrapped);
    },
  };
}

export async function seal(recipient, data, additionalData, info) {
  const pair = await subtle.generateKey(ecdh, false, ["deriveBits"]);
  const enc = new Uint8Array(await subtle.exportKey("raw", pair.publicKey));
  const { key, iv } = await context(pair.privateKey, recipient, enc, recipient, info);
  const wrapped = await subtle.encrypt({ name: "AES-GCM", iv, additionalData }, key, data);
  return { enc, wrapped: new Uint8Array(wrapped) };
}

export async function checkSchedule() {
  // Public vector, RFC 9180 A.3.1 and A.3.1.1. No private test keys required.
  const { key, iv } = await schedule(
    fromHex("c0d26aeab536609a572b07695d933b589dcf363ff9d93c93adea537aeabb8cb8"),
    "Ode on a Grecian Urn",
  );
  const ciphertext = await subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: text.encode("Count-0") }, key,
    text.encode("Beauty is truth, truth beauty"),
  );
  const expected = "5ad590bb8baa577f8619db35a36311226a896e7342a6d836d8b7bcd2f20b6c7f9076ac232e3ab2523f39513434";
  if (hex(new Uint8Array(ciphertext)) !== expected) throw Error("RFC 9180 vector mismatch");
}
