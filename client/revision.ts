import { digest, hex, privateJwk, sign, unhex, verifyActiveIdentity, verifyEnrollment } from "./identity.js";
import type { ActiveIdentity, Identity } from "./identity.js";

type Bytes = Uint8Array<ArrayBuffer>;
type Purpose = "device-copy" | "recovery-copy";
type RecoveryDocument = { root: string[]; fingerprint: string; contentKey: string };
export type Revision = { record: string[]; device: string[]; recovery: string[] };

// Experimental single-shot HPKE base mode. The trusted publisher supplies
// one implementation of P-256 / HKDF-SHA256 / AES-128-GCM for both recipients.
export type Hpke = {
  seal(point: Bytes, raw: Bytes, aad: Bytes, info: Bytes): Promise<{ enc: Bytes; wrapped: Bytes }>;
  receiver(jwk: JsonWebKey): Promise<{
    point: Bytes;
    open(enc: Bytes, wrapped: Bytes, aad: Bytes, info: Bytes): Promise<ArrayBuffer>;
  }>;
};

const { subtle } = crypto;
const utf8 = new TextEncoder();
const encode = (fields: string[] | string[][]) => utf8.encode(JSON.stringify(fields));
const random = (length: number) => crypto.getRandomValues(new Uint8Array(length));
const validId = (id: string) => typeof id === "string" && /^[0-9a-f]{32}$/.test(id);
const cipher = (record: string[]) => ({
  name: "AES-GCM", iv: unhex(record[12]), additionalData: encode(record.slice(0, 12)),
});
const info = (copy: string[]) => encode(copy.slice(0, 3));

function check(valid: boolean) {
  if (!valid) throw Error("Invalid encrypted revision");
}

async function checkEphemeral(root: string[], point: string) {
  check(typeof point === "string" && /^04[0-9a-f]{128}$/.test(point) && !root.includes(point));
  await subtle.importKey("raw", unhex(point), { name: "ECDH", namedCurve: "P-256" }, false, []);
}

// In the first full grant the signed root is the only membership tip.
async function headers(root: string[]) {
  const scope = [...root.slice(3, 8), await digest(encode(root))];
  const prefix = (purpose: string) => ["mood-observer", "1", purpose, ...scope];
  return {
    record: (operation: string, attempt: string) => [...prefix("revision"), operation, attempt, ""],
    copy: (purpose: Purpose, receipt: string) =>
      [...prefix(purpose), receipt, root[purpose === "device-copy" ? 11 : 13]],
    commit: (challenge: string, request: string) => [...prefix("commit"), challenge, request],
  };
}

export async function prepareRevision(hpke: Hpke, identity: ActiveIdentity, operation: string,
    intent: string): Promise<Revision> {
  check(validId(operation) && typeof intent === "string" && intent.length > 0 && intent.length <= 65536 &&
    !/[\ud800-\udfff]/u.test(intent));
  const { recordKey } = await verifyActiveIdentity(identity);
  const header = await headers(identity.enrollment.root);
  const record = [...header.record(operation, hex(random(16))), hex(random(12))];
  const raw = random(32), clear = utf8.encode(intent);
  try {
    check(clear.length <= 65536);
    const key = await subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt"]);
    record.push(hex(new Uint8Array(await subtle.encrypt(cipher(record), key, clear))));
    const body = encode(record);
    const receipt = await digest(body);
    record.push(await sign(recordKey, body));

    async function copy(purpose: Purpose) {
      const fields = header.copy(purpose, receipt);
      const { enc, wrapped } = await hpke.seal(unhex(fields[10]), raw, encode(fields), info(fields));
      check(enc.length === 65 && wrapped.length === 48);
      fields.push(hex(enc), hex(wrapped));
      await checkEphemeral(identity.enrollment.root, fields[11]);
      return [...fields, await sign(recordKey, encode(fields))];
    }
    const device = await copy("device-copy"), recovery = await copy("recovery-copy");
    check(device[11] !== recovery[11]);
    return { record, device, recovery };
  } finally {
    clear.fill(0);
    raw.fill(0);
  }
}

// A retry signs a fresh challenge over the exact three already prepared arrays.
export async function proveRevision(identity: ActiveIdentity, revision: Revision, challenge: string) {
  check(typeof challenge === "string" && /^[0-9a-f]{64}$/.test(challenge));
  const { serviceKey } = await verifyActiveIdentity(identity);
  const header = await headers(identity.enrollment.root);
  const request = await digest(encode([revision.record, revision.device, revision.recovery]));
  return sign(serviceKey, encode(header.commit(challenge, request)));
}

async function verifySigned(writer: CryptoKey, fields: string[], expected: string[]) {
  check(Array.isArray(fields) && fields.length === expected.length + 3 &&
    fields.every(field => typeof field === "string") && expected.every((field, i) => fields[i] === field));
  const signature = fields[fields.length - 1];
  check(/^[0-9a-f]{128}$/.test(signature));
  const body = encode(fields.slice(0, -1));
  check(await subtle.verify({ name: "ECDSA", hash: "SHA-256" }, writer, unhex(signature), body));
  return body;
}

async function verifyRecord(root: string[], writer: CryptoKey, operation: string, record: string[]) {
  check(validId(operation) && Array.isArray(record) && record.length === 15 && validId(record[10]) &&
    typeof record[12] === "string" && /^[0-9a-f]{24}$/.test(record[12]) && typeof record[13] === "string" &&
    record[13].length >= 34 && record[13].length <= 2 * (65536 + 16) &&
    record[13].length % 2 === 0 && !/[^0-9a-f]/.test(record[13]));
  const header = await headers(root);
  const receipt = await digest(await verifySigned(writer, record, header.record(operation, record[10])));

  async function verifyCopy(fields: string[], purpose: Purpose) {
    check(Array.isArray(fields) && fields.length === 14 &&
      typeof fields[12] === "string" && /^[0-9a-f]{96}$/.test(fields[12]));
    await checkEphemeral(root, fields[11]);
    await verifySigned(writer, fields, header.copy(purpose, receipt));
  }
  return { receipt, verifyCopy };
}

async function verifyBoth(root: string[], writer: CryptoKey, operation: string, revision: Revision) {
  check(Object.keys(revision).length === 3 &&
    ["record", "device", "recovery"].every(field => Object.hasOwn(revision, field)));
  const { receipt, verifyCopy } = await verifyRecord(root, writer, operation, revision.record);
  await verifyCopy(revision.device, "device-copy");
  await verifyCopy(revision.recovery, "recovery-copy");
  check(revision.device[11] !== revision.recovery[11]);
  return receipt;
}

export async function verifyAttempt(identity: ActiveIdentity, operation: string, revision: Revision) {
  const { writer } = await verifyActiveIdentity(identity);
  return verifyBoth(identity.enrollment.root, writer, operation, revision);
}

async function decrypt(hpke: Hpke, scalar: Bytes, record: string[], copy: string[]) {
  const recipient = await hpke.receiver(privateJwk(scalar, copy[10]));
  check(hex(recipient.point) === copy[10]);
  const raw = new Uint8Array(await recipient.open(unhex(copy[11]), unhex(copy[12]),
    encode(copy.slice(0, 11)), info(copy)));
  try {
    check(raw.length === 32);
    const key = await subtle.importKey("raw", raw, "AES-GCM", false, ["decrypt"]);
    const clear = new Uint8Array(await subtle.decrypt(cipher(record), key, unhex(record[13])));
    try {
      // Preserve a leading byte order mark when comparing exact intents.
      return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(clear);
    } finally {
      clear.fill(0);
    }
  } finally {
    raw.fill(0);
  }
}

export async function openDevice(hpke: Hpke, identity: ActiveIdentity, operation: string, receipt: unknown) {
  check(Array.isArray(receipt) && receipt.length === 3);
  const [reference, record, device] = receipt as [string, string[], string[]];
  const { writer } = await verifyActiveIdentity(identity);
  const verified = await verifyRecord(identity.enrollment.root, writer, operation, record);
  check(reference === verified.receipt);
  await verified.verifyCopy(device, "device-copy");
  const scalar = unhex(identity.recipientKey);
  return decrypt(hpke, scalar, record, device).finally(() => scalar.fill(0));
}

// Local recovery uses the document and encrypted package, never device private keys.
export async function openRecovery(hpke: Hpke, document: RecoveryDocument, enrollment: Identity["enrollment"],
    operation: string, revision: Revision) {
  const { body, writer } = await verifyEnrollment(enrollment);
  const { root } = enrollment;
  check(Array.isArray(document.root) && document.root.length === root.length &&
    root.every((field, i) => document.root[i] === field) && document.fingerprint === await digest(body) &&
    typeof document.contentKey === "string" && /^[0-9a-f]{64}$/.test(document.contentKey));
  await verifyBoth(root, writer, operation, revision);
  const sealed = unhex(enrollment.package), secret = unhex(document.contentKey);
  const key = await subtle.importKey("raw", secret, "AES-GCM", false, ["decrypt"]).finally(() => secret.fill(0));
  const additionalData = encode(["mood-observer", "1", "recovery", ...root.slice(3, 14)]);
  const pair = new Uint8Array(await subtle.decrypt({ name: "AES-GCM", iv: sealed.subarray(0, 12), additionalData },
    key, sealed.subarray(12)));
  pair.fill(0, 0, 32);
  return decrypt(hpke, pair.subarray(32), revision.record, revision.recovery).finally(() => pair.fill(0));
}
