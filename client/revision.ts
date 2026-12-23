import { digest, enrollWriter, hex, privateJwk, sign, unhex, verifyActiveIdentity, verifyEnrollment } from "./identity.js";
import type { ActiveIdentity, Identity } from "./identity.js";

type Bytes = Uint8Array<ArrayBuffer>;
type Purpose = "device-copy" | "recovery-copy";
export type RecoveryDocument = { root: string[]; fingerprint: string; contentKey: string };
export type Revision = { record: string[]; device: string[]; recovery: string[] };
export type DeviceRevision = Pick<Revision, "record" | "device">;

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

// Historical receipts keep their signed tip. Dispatch separately requires the latest verified one.
async function headers(root: string[], tip?: string) {
  check(tip === undefined || (typeof tip === "string" && /^[0-9a-f]{64}$/.test(tip)));
  const scope = [...root.slice(3, 8), tip ?? await digest(encode(root))];
  const prefix = (purpose: string) => ["mood-observer", "1", purpose, ...scope];
  return {
    record: (operation: string, attempt: string) => [...prefix("revision"), operation, attempt, ""],
    copy: (purpose: Purpose, receipt: string) =>
      [...prefix(purpose), receipt, root[purpose === "device-copy" ? 11 : 13]],
    commit: (challenge: string, request: string) => [...prefix("commit"), challenge, request],
  };
}

export async function prepareRevision(hpke: Hpke, identity: ActiveIdentity, operation: string,
    intent: string, tip?: string): Promise<Revision> {
  check(validId(operation) && typeof intent === "string" && intent.length > 0 && intent.length <= 65536 &&
    !/[\ud800-\udfff]/u.test(intent));
  const { recordKey } = await verifyActiveIdentity(identity);
  const header = await headers(identity.enrollment.root, tip);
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
  const header = await headers(identity.enrollment.root, revision.record[8]);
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

export async function verifyRecord(root: string[], writer: CryptoKey, operation: string, record: string[]) {
  check(validId(operation) && Array.isArray(record) && record.length === 15 && validId(record[10]) &&
    typeof record[12] === "string" && /^[0-9a-f]{24}$/.test(record[12]) && typeof record[13] === "string" &&
    record[13].length >= 34 && record[13].length <= 2 * (65536 + 16) &&
    record[13].length % 2 === 0 && !/[^0-9a-f]/.test(record[13]));
  const header = await headers(root, record[8]);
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

// Both original and subsequent copies end with the recipient, encapsulation,
// wrapped key and signature. Verify the signed fields before calling this.
export async function decryptVerified<T>(hpke: Hpke, scalar: Bytes, record: string[], copy: string[],
    consume: (intent: string, raw: Bytes) => T | Promise<T>): Promise<T> {
  const [point, enc, wrapped] = copy.slice(-4);
  const recipient = await hpke.receiver(privateJwk(scalar, point));
  check(hex(recipient.point) === point);
  const raw = new Uint8Array(await recipient.open(unhex(enc), unhex(wrapped), encode(copy.slice(0, -3)), info(copy)));
  try {
    check(raw.length === 32);
    const key = await subtle.importKey("raw", raw, "AES-GCM", false, ["decrypt"]);
    const clear = new Uint8Array(await subtle.decrypt(cipher(record), key, unhex(record[13])));
    try {
      // Preserve a leading byte order mark when comparing exact intents.
      return await consume(new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(clear), raw);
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
  return decryptVerified(hpke, scalar, record, device, intent => intent).finally(() => scalar.fill(0));
}

// Local recovery uses the document and encrypted package, never device private keys.
async function recoveryKeys(document: RecoveryDocument, enrollment: Identity["enrollment"], body: Bytes) {
  const { root } = enrollment;
  check(Array.isArray(document.root) && document.root.length === root.length &&
    document.fingerprint === await digest(encode(document.root)) &&
    (document.fingerprint === await digest(body) || (document.root[6] !== root[6] &&
      [0, 1, 2, 3, 4, 5, 12, 13].every(i => root[i] === document.root[i]))) &&
    typeof document.contentKey === "string" && /^[0-9a-f]{64}$/.test(document.contentKey));
  const sealed = unhex(enrollment.package), secret = unhex(document.contentKey);
  const key = await subtle.importKey("raw", secret, "AES-GCM", false, ["decrypt"]).finally(() => secret.fill(0));
  const additionalData = encode(["mood-observer", "1", "recovery", ...root.slice(3, 14)]);
  return new Uint8Array(await subtle.decrypt({ name: "AES-GCM", iv: sealed.subarray(0, 12), additionalData },
    key, sealed.subarray(12)));
}

function authorizationKey(pair: Bytes, root: string[]) {
  return subtle.importKey("jwk", privateJwk(pair.subarray(0, 32), root[12]),
    { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
}

export async function recoveryAuthorization(document: RecoveryDocument, enrollment: Identity["enrollment"]) {
  const { body } = await verifyEnrollment(enrollment);
  const pair = await recoveryKeys(document, enrollment, body);
  try {
    return await authorizationKey(pair, enrollment.root);
  } finally {
    pair.fill(0);
  }
}

export async function recoverWriter(document: RecoveryDocument, enrollment: Identity["enrollment"]) {
  const { body } = await verifyEnrollment(enrollment);
  const { root } = enrollment;
  const pair = await recoveryKeys(document, enrollment, body);
  const secret = unhex(document.contentKey);
  try {
    const authority = await authorizationKey(pair, root);
    // Keep the document's recovery keys. No password-reset code is issued.
    return await enrollWriter(root.slice(3, 6), authority, root.slice(12, 14), pair, secret, "0".repeat(64));
  } finally {
    pair.fill(0);
    secret.fill(0);
  }
}

export async function openRecovery(hpke: Hpke, document: RecoveryDocument, enrollment: Identity["enrollment"],
    operation: string, revision: Revision) {
  const { writer, body } = await verifyEnrollment(enrollment);
  await verifyBoth(enrollment.root, writer, operation, revision);
  const pair = await recoveryKeys(document, enrollment, body);
  pair.fill(0, 0, 32);
  return decryptVerified(hpke, pair.subarray(32), revision.record, revision.recovery, intent => intent)
    .finally(() => pair.fill(0));
}

// Inspect the authenticated plaintext before deciding whether to wrap this key for a new grant.
export async function withRevisionKey<T>(hpke: Hpke, enrollment: Identity["enrollment"],
    revision: DeviceRevision | Revision, source: ActiveIdentity | RecoveryDocument,
    consume: (intent: string, raw: Bytes, receipt: string, signer: CryptoKey) => Promise<T>) {
  const { root } = enrollment, { record, device } = revision;
  const { writer, body } = await verifyEnrollment(enrollment);
  const operation = record[9];
  let receipt: string;
  if ("recovery" in revision) receipt = await verifyBoth(root, writer, operation, revision);
  else {
    check(Object.keys(revision).length === 2);
    const verified = await verifyRecord(root, writer, operation, record);
    await verified.verifyCopy(device, "device-copy");
    receipt = verified.receipt;
  }
  if ("enrollment" in source) {
    const { recordKey } = await verifyActiveIdentity(source);
    check(root.every((field, i) => source.enrollment.root[i] === field));
    const scalar = unhex(source.recipientKey);
    return decryptVerified(hpke, scalar, record, device,
      (intent, raw) => consume(intent, raw, receipt, recordKey)).finally(() => scalar.fill(0));
  }
  if (!("recovery" in revision)) throw Error("Missing recovery copy");
  const pair = await recoveryKeys(source, enrollment, body);
  try {
    const signer = await authorizationKey(pair, root);
    pair.fill(0, 0, 32);
    return await decryptVerified(hpke, pair.subarray(32), record, revision.recovery,
      (intent, raw) => consume(intent, raw, receipt, signer));
  } finally {
    pair.fill(0);
  }
}
