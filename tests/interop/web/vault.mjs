// Single-tab fixture for one already enrolled synthetic device. Calls are serialized.
const { subtle } = crypto;
const encoder = new TextEncoder();
const random = (length) => crypto.getRandomValues(new Uint8Array(length));
const signing = { name: "ECDSA", namedCurve: "P-256" };
const aes = { name: "AES-GCM", length: 256 };
const store = "vault";
let session = null;

const database = new Promise((resolve, reject) => {
  const request = indexedDB.open("synthetic-offline", 1);
  request.onupgradeneeded = () => request.result.createObjectStore(store);
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

async function transaction(mode, action, abort = false) {
  const db = await database;
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, mode, { durability: "strict" });
    const request = action(tx.objectStore(store));
    if (abort) request.onsuccess = () => tx.abort();
    tx.oncomplete = () => resolve(request.result);
    tx.onabort = () => reject(tx.error ?? new DOMException("Test abort", "AbortError"));
  });
}

const load = () => transaction("readonly", (items) => items.get("A"));
const params = (purpose, iv, account = "A") => ({
  name: "AES-GCM", iv,
  additionalData: encoder.encode(JSON.stringify(["test", account, "history", "g1", purpose])),
});

// Use the browser's built-in derivation only to exercise restart without extra packages.
async function localKey(passphrase, salt) {
  const input = await subtle.importKey("raw", encoder.encode(passphrase), "PBKDF2", false, ["deriveKey"]);
  return subtle.deriveKey(
    { name: "PBKDF2", salt, hash: "SHA-256", iterations: 600_000 },
    input, aes, false, ["wrapKey", "unwrapKey"],
  );
}

// Commit history and queue together. No in-memory change until the transaction completes.
async function save(key, keys, data, { create, abort } = {}) {
  const iv = random(12);
  const ciphertext = await subtle.encrypt(params("snapshot", iv), key, encoder.encode(JSON.stringify(data)));
  const row = { ...keys, iv, ciphertext };
  await transaction("readwrite", (items) => create ? items.add(row, "A") : items.put(row, "A"), abort);
}

export async function setup(passphrase) {
  const salt = random(16);
  const vaultIV = random(12);
  const signerIV = random(12);
  const wrapping = await localKey(passphrase, salt);
  const key = await subtle.generateKey(aes, true, ["encrypt", "decrypt", "wrapKey", "unwrapKey"]);
  const pair = await subtle.generateKey(signing, true, ["sign", "verify"]);
  const vault = await subtle.wrapKey("raw", key, wrapping, params("vault", vaultIV));
  const signer = await subtle.wrapKey("pkcs8", pair.privateKey, key, params("signer", signerIV));
  const spki = btoa(String.fromCharCode(...new Uint8Array(await subtle.exportKey("spki", pair.publicKey))));
  const keys = { salt, vaultIV, vault, signerIV, signer };
  await save(key, keys, { spki, history: [], pending: [], attempts: {} }, { create: true });
  await unlock(passphrase);
}

export async function unlock(passphrase) {
  session = null;
  const { iv, ciphertext, ...keys } = await load();
  const wrapping = await localKey(passphrase, keys.salt);
  const key = await subtle.unwrapKey("raw", keys.vault, wrapping, params("vault", keys.vaultIV),
    aes, false, ["encrypt", "decrypt", "unwrapKey"]);
  const signer = await subtle.unwrapKey("pkcs8", keys.signer, key, params("signer", keys.signerIV),
    signing, false, ["sign"]);
  const clear = await subtle.decrypt(params("snapshot", iv), key, ciphertext);
  session = { keys, key, signer, data: JSON.parse(new TextDecoder().decode(clear)) };
}

function active(history) {
  const undone = new Set(history.filter((op) => op.kind === "undo").map((op) => op.target));
  return history.filter((op) => op.kind === "break" && !undone.has(op.id));
}

export async function state() {
  if (!session) return null;
  const { signer, data: { history, pending, spki } } = session;
  return {
    active: active(history).length, spki, signer,
    pending: structuredClone(history.filter((op) => pending.includes(op.id))),
  };
}

export async function edit(kind, abort = false) {
  if (!session) throw new Error("Vault locked");
  if (kind !== "break" && kind !== "undo") throw new Error("Invalid operation");
  const { data, keys, key } = session;
  const target = kind === "break" ? null : active(data.history).at(-1)?.id;
  if (target === undefined) throw new Error("No active break");
  const id = Array.from(random(16), (byte) => byte.toString(16).padStart(2, "0")).join("");
  const operation = { id, kind, target };
  const next = { ...data, history: [...data.history, operation], pending: [...data.pending, id] };
  await save(key, keys, next, { abort });
  session.data = next;
  return { ...operation };
}

// Keep only public routing data and encrypted bytes for receipt matching across restart.
export async function stage(id, attempt) {
  const { data, keys, key } = session;
  if (!data.pending.includes(id) || data.attempts[id]) throw Error("Unexpected attempt");
  const next = { ...data, attempts: { ...data.attempts, [id]: attempt } };
  await save(key, keys, next);
  session.data = next;
}

export function attemptFor(id) {
  return session.data.attempts[id];
}

export async function acknowledge(id) {
  if (!session) throw new Error("Vault locked");
  const { data, keys, key } = session;
  const attempts = { ...data.attempts };
  delete attempts[id];
  const next = { ...data, attempts, pending: data.pending.filter((item) => item !== id) };
  await save(key, keys, next);
  session.data = next;
}

export async function inspect() {
  const rows = await transaction("readonly", (items) => items.getAll());
  const row = rows[0];
  const fields = ["salt", "vaultIV", "vault", "signerIV", "signer", "iv", "ciphertext"];
  if (rows.length !== 1 || Object.keys(row).length !== fields.length ||
      !(row.salt instanceof Uint8Array && row.salt.length === 16) ||
      ![row.vaultIV, row.signerIV, row.iv].every((v) => v instanceof Uint8Array && v.length === 12) ||
      ![row.vault, row.signer, row.ciphertext].every((v) => v instanceof ArrayBuffer && v.byteLength > 16) ||
      row.vault.byteLength !== 48) throw new Error("Unexpected vault storage shape");
  if (!session) return true;
  try {
    await subtle.decrypt(params("snapshot", row.iv, "B"), session.key, row.ciphertext);
  } catch (error) {
    if (error.name === "OperationError") return true;
    throw error;
  }
  throw new Error("Snapshot opened under another account");
}
