// One synthetic enrollment per isolated profile. The driver serializes calls.
import { decrypt, encrypt, random } from "./crypto.mjs";

const fields = ["mood", "1", "test", "enrollment-vault"];
const database = new Promise((resolve, reject) => {
  const request = indexedDB.open("synthetic-trust", 1);
  request.onupgradeneeded = () => request.result.createObjectStore("vault");
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});
let session;

async function transaction(mode, action) {
  const db = await database;
  return new Promise((resolve, reject) => {
    const tx = db.transaction("vault", mode, { durability: "strict" });
    const request = action(tx.objectStore("vault"));
    tx.oncomplete = () => resolve(request.result);
    tx.onabort = () => reject(tx.error ?? Error("Vault transaction aborted"));
  });
}

// Browser-native derivation for restart tests with synthetic passphrases.
async function derive(passphrase, salt) {
  const bytes = new TextEncoder();
  const input = await crypto.subtle.importKey("raw", bytes.encode(passphrase), "PBKDF2", false, ["deriveBits"]);
  const key = await crypto.subtle.deriveBits({
    name: "PBKDF2", hash: "SHA-256", salt: bytes.encode(salt), iterations: 600_000,
  }, input, 256);
  return btoa(String.fromCharCode(...new Uint8Array(key)));
}

export async function initialize(passphrase, value) {
  const salt = random(16);
  const key = await derive(passphrase, salt);
  const sealed = await encrypt(key, fields, value);
  await transaction("readwrite", store => store.add({ salt, sealed }, 1));
  session = { salt, key };
}

export async function unlock(passphrase) {
  session = null;
  const row = await transaction("readonly", store => store.get(1));
  if (!row) throw Error("Missing vault");
  const key = await derive(passphrase, row.salt);
  const value = await decrypt(key, fields, row.sealed);
  session = { salt: row.salt, key };
  return value;
}

export async function save(value) {
  if (!session) throw Error("Vault locked");
  const { salt, key } = session;
  const sealed = await encrypt(key, fields, value);
  await transaction("readwrite", store => store.put({ salt, sealed }, 1));
}
