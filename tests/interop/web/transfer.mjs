// Fixed synthetic messages. Do not use this minimal encoder as a general CBOR codec.
import { checkSchedule, fromHex, hex, join, receiver, seal } from "./hpke.mjs";
import { acknowledge, attemptFor, stage, state } from "./vault.mjs";

const { subtle } = crypto;
const random = length => crypto.getRandomValues(new Uint8Array(length));
const text = new TextEncoder();
const base64 = bytes => btoa(String.fromCharCode(...bytes));
const decode64 = value => Uint8Array.from(atob(value), c => c.charCodeAt(0));

function prefix(major, n) {
  if (n < 24) return [major + n];
  if (n < 256) return [major + 24, n];
  if (n < 65536) return [major + 25, n >> 8, n & 255];
  throw Error("Oversized test item");
}

function encode(item) {
  if (Array.isArray(item)) return join(prefix(128, item.length), ...item.map(encode));
  if (item instanceof Uint8Array) return join(prefix(64, item.length), item);
  if (typeof item === "string") {
    const bytes = text.encode(item);
    return join(prefix(96, bytes.length), bytes);
  }
  if (item === 1) return Uint8Array.of(1);
  if (item === null) return Uint8Array.of(246);
  throw Error("Unexpected test item");
}

const protectedMap = fromHex("a20128044101"); // {1: ESP256 (-9), 4: h'01'}
const algorithm = { name: "ECDSA", hash: "SHA-256" };
async function sign(key, body, headers = protectedMap) {
  const input = encode(["Signature1", headers, new Uint8Array(), body]);
  const signature = new Uint8Array(await subtle.sign(algorithm, key, input));
  return base64(join([0xd2, 0x84], encode(headers), [0xa0], encode(body), encode(signature)));
}

function header(purpose, account = "A") {
  return ["mood", 1, purpose, ["test", account, "history"], "g1", Uint8Array.of(1), "tip"];
}

async function revision(op, recipient, account) {
  const attempt = random(16);
  const fields = [...header("record", account), fromHex(op.id), attempt, null];
  const aes = { name: "AES-GCM", iv: random(12), additionalData: encode(fields) };
  const raw = random(32);
  const key = await subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt"]);
  const ciphertext = new Uint8Array(await subtle.encrypt(aes, key, text.encode(JSON.stringify(op))));
  const body = encode([...fields, aes.iv, ciphertext]);
  const digest = new Uint8Array(await subtle.digest("SHA-256", body));
  const binding = [...header("copy", account), digest, "recipient", "grant"];
  const aad = encode(binding);
  const { enc, wrapped } = await seal(recipient, raw, aad);
  raw.fill(0);
  const copy = encode([...binding, enc, wrapped]);
  return { body, copy, attempt, iv: aes.iv, ciphertext, enc, wrapped };
}

async function signed(signer, revision) {
  return { record: await sign(signer, revision.body), copy: await sign(signer, revision.copy) };
}

// Compare the entire returned envelope to a reconstruction from the expected fields.
async function verify(spki, message, body, headers = protectedMap) {
  const key = await subtle.importKey("spki", decode64(spki),
    { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
  const signature = decode64(message).slice(-64);
  const envelope = join([0xd2, 0x84], encode(headers), [0xa0], encode(body), encode(signature));
  const input = encode(["Signature1", headers, new Uint8Array(), body]);
  if (base64(envelope) !== message || !await subtle.verify(algorithm, key, signature, input))
    throw Error("Unexpected signed envelope");
  input[input.length - 1] ^= 1;
  if (await subtle.verify(algorithm, key, signature, input)) throw Error("Changed input accepted");
}

async function send(relay, pair, expected, original = pair) {
  const response = await fetch(relay.url, {
    method: "POST", cache: "no-store", credentials: "omit", redirect: "error",
    headers: { "Content-Type": "application/json" }, body: JSON.stringify(pair),
  });
  if (response.status !== expected || response.headers.get("Cache-Control") !== "no-store")
    throw Error(`Relay returned ${response.status}, expected ${expected} without caching`);
  if (!response.ok) return;
  const saved = await response.json();
  if (saved.record !== original.record || saved.copy !== original.copy)
    throw Error("Receipt does not match the retained signed attempt");
  const hash = async input => new Uint8Array(await subtle.digest("SHA-256", decode64(input)));
  const body = encode(["mood", 1, "test-receipt", ["test", "A", "history"], "g1", Uint8Array.of(2),
    await hash(saved.record), await hash(saved.copy)]);
  await verify(relay.spki, saved.proof, body, fromHex("a20128044102"));
  return saved;
}

async function rejectionChecks(relay, signer, op, recipient, first, pair, retry) {
  const other = await subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  function changedSignature(message) {
    const changed = decode64(message);
    changed[changed.length - 1] ^= 1;
    return base64(changed);
  }
  // Sign malformed structures too, so signature validation alone cannot pass these tests.
  const invalid = [
    { ...pair, record: changedSignature(pair.record) },
    { ...pair, copy: changedSignature(pair.copy) },
    await signed(other.privateKey, first),
    await signed(signer, await revision(op, recipient, "B")),
    { ...pair, copy: retry.copy },
    { ...pair, record: await sign(signer, first.body, fromHex("a20126044101")) },
    { ...pair, copy: await sign(signer, join([0x98, 12], first.copy.slice(1))) },
    { ...pair, copy: await sign(signer, join(first.copy, [0])) },
  ];
  for (const bad of invalid) await send(relay, bad, 400);
}

export async function submit(relay, publicPoint) {
  const { signer, pending } = await state();
  const recipient = fromHex(publicPoint);
  await checkSchedule();
  for (const op of pending) {
    const first = await revision(op, recipient);
    const pair = await signed(signer, first);
    if (op === pending[0]) {
      const other = await signed(signer, await revision(op, recipient));
      await rejectionChecks(relay, signer, op, recipient, first, pair, other);
    }
    await stage(op.id, {
      pair, attempt: hex(first.attempt), iv: hex(first.iv), ciphertext: hex(first.ciphertext),
      enc: hex(first.enc), wrapped: hex(first.wrapped),
    });
    // Simulate a lost acknowledgment by exiting without marking the operation delivered.
    await send(relay, pair, 201);
  }
}

let received;
export async function retry(relay, publicPoint) {
  const { signer, spki, pending: [op] } = await state();
  const first = attemptFor(op.id);
  const next = await signed(signer, await revision(op, fromHex(publicPoint)));
  const saved = await send(relay, next, 200, first.pair);
  const fields = [...header("record"), fromHex(op.id), fromHex(first.attempt), null];
  const body = encode([...fields, fromHex(first.iv), fromHex(first.ciphertext)]);
  await verify(spki, saved.record, body);
  const digest = new Uint8Array(await subtle.digest("SHA-256", body));
  const binding = [...header("copy"), digest, "recipient", "grant"];
  await verify(spki, saved.copy, encode([...binding, fromHex(first.enc), fromHex(first.wrapped)]));
  const returnAAD = encode([...header("copy"), digest, "browser", "return-grant"]);
  const browser = await receiver();
  received = { first, browser, op, returnAAD, additionalData: encode(fields) };
  return [hex(encode(binding)), first.enc, first.wrapped, hex(browser.point), hex(returnAAD)];
}

export async function confirm(enc, wrapped) {
  const { first, browser, op, returnAAD, additionalData } = received;
  const raw = await browser.open(fromHex(enc), fromHex(wrapped), returnAAD);
  const key = await subtle.importKey("raw", raw, "AES-GCM", false, ["decrypt"]);
  const aes = { name: "AES-GCM", iv: fromHex(first.iv), additionalData };
  const clear = await subtle.decrypt(aes, key, fromHex(first.ciphertext));
  if (new TextDecoder().decode(clear) !== JSON.stringify(op)) throw Error("Wrong recovered edit");
  await acknowledge(op.id);
  received = null;
}
