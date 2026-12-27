// Only the enrollment is submitted for activation. The account verifier goes to registration.
export type Identity = {
  enrollment: { root: string[]; signature: string; package: string; proof: string };
  commitment: string;
  verifier: string;
  serviceKey: string;
  recordKey: string;
  recipientKey: string;
};
export type ActiveIdentity = Omit<Identity, "verifier">;

const utf8 = new TextEncoder();
const { subtle } = crypto;
const signing = { name: "ECDSA", namedCurve: "P-256" };
const receiving = { name: "ECDH", namedCurve: "P-256" };
const signatureAlgorithm = { name: "ECDSA", hash: "SHA-256" };
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const random = (length: number) => crypto.getRandomValues(new Uint8Array(length));
type Bytes = Uint8Array<ArrayBuffer>;

function check(valid: boolean) {
  if (!valid) throw Error("Invalid enrollment");
}

export function hex(bytes: Uint8Array) {
  return Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
}

export function unhex(value: string): Bytes {
  check(typeof value === "string" && value.length % 2 === 0 && !/[^0-9a-f]/.test(value));
  const bytes = new Uint8Array(value.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(value.slice(2 * i, 2 * i + 2), 16);
  return bytes;
}

export async function digest(bytes: Bytes) {
  return hex(new Uint8Array(await subtle.digest("SHA-256", bytes)));
}

async function keyPair(algorithm = signing) {
  const usages: KeyUsage[] = algorithm === signing ? ["sign", "verify"] : ["deriveBits"];
  const pair = await subtle.generateKey(algorithm, true, usages);
  const point = hex(new Uint8Array(await subtle.exportKey("raw", pair.publicKey)));
  const { d } = await subtle.exportKey("jwk", pair.privateKey);
  if (!d) throw Error("Missing private key");
  const scalar = Uint8Array.from(atob(d.replaceAll("-", "+").replaceAll("_", "/")), c => c.charCodeAt(0));
  check(scalar.length === 32);
  return { point, scalar, privateKey: pair.privateKey };
}

export function deviceKeys() {
  return Promise.all([keyPair(), keyPair(), keyPair(), keyPair(receiving)]);
}

export async function sign(key: CryptoKey, message: Bytes) {
  return hex(new Uint8Array(await subtle.sign(signatureAlgorithm, key, message)));
}

// Only the fixed, validated ASCII array is signed. Its digest identifies the root
// across signatures. Registration additionally commits to this exact signature and verifier.
function bind(body: Bytes, signature: string, verifier: string) {
  return digest(new Uint8Array([...body, ...unhex(signature), ...unhex(verifier)]));
}

const activation = (commitment: string) => utf8.encode("mood-observer:activate:1:" + commitment);

export async function createIdentity(instanceId: string, accountId: string) {
  check(typeof instanceId === "string" && uuid.test(instanceId) && typeof accountId === "string" && uuid.test(accountId));
  const [authority, recovery] = await Promise.all([keyPair(), keyPair(receiving)]);
  const contentKey = random(32), accountCode = random(32);
  const privateKeys = new Uint8Array([...authority.scalar, ...recovery.scalar]);
  authority.scalar.fill(0);
  recovery.scalar.fill(0);
  const setup = await enrollWriter([instanceId, accountId, hex(random(16))], authority.privateKey,
    [authority.point, recovery.point], privateKeys, contentKey, await digest(accountCode));
  const root = setup.identity.enrollment.root;
  return {
    ...setup,
    document: {
      accountCode: hex(accountCode), contentKey: hex(contentKey),
      fingerprint: await digest(utf8.encode(JSON.stringify(root))), root: [...root],
    },
  };
}

// Keep the document's two recovery roles across a generation change. Never copy a device key.
export async function enrollWriter(history: string[], authority: CryptoKey, recoveryPoints: string[],
    privateKeys: Bytes, contentKey: Bytes, verifier: string) {
  const [service, record, approval, recipient] = await deviceKeys();
  const scope = [...history, hex(random(16)), hex(random(16))];
  const points = [service, record, approval, recipient].map(pair => pair.point).concat(recoveryPoints);
  const iv = random(12);
  const key = await subtle.importKey("raw", contentKey, "AES-GCM", false, ["encrypt"]);
  const additionalData = utf8.encode(JSON.stringify(["mood-observer", "1", "recovery", ...scope, ...points]));
  const ciphertext = await subtle.encrypt({ name: "AES-GCM", iv, additionalData }, key, privateKeys)
    .finally(() => privateKeys.fill(0));
  const sealed = new Uint8Array([...iv, ...new Uint8Array(ciphertext)]);
  const root = ["mood-observer", "1", "first-full", ...scope, ...points, await digest(sealed)];
  const body = utf8.encode(JSON.stringify(root));
  const signature = await sign(authority, body);
  const commitment = await bind(body, signature, verifier);
  const proof = await sign(service.privateKey, activation(commitment));
  const identity: Identity = {
    enrollment: { root, signature, package: hex(sealed), proof }, commitment, verifier,
    serviceKey: hex(service.scalar), recordKey: hex(record.scalar), recipientKey: hex(recipient.scalar),
  };
  return { identity, approvalKey: hex(approval.scalar) };
}

// Import each private scalar with the public coordinates pinned for that role.
export function privateJwk(scalar: Bytes, point: string): JsonWebKey {
  check(scalar.length === 32 && /^04[0-9a-f]{128}$/.test(point));
  const encode = (value: Bytes) => btoa(String.fromCharCode(...value))
    .replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
  return { kty: "EC", crv: "P-256", d: encode(scalar),
    x: encode(unhex(point.slice(2, 66))), y: encode(unhex(point.slice(66))) };
}

export async function matchKey(scalar: string, point: string, algorithm = signing) {
  check(typeof scalar === "string" && scalar.length === 64);
  const bytes = unhex(scalar);
  const jwk = privateJwk(bytes, point);
  bytes.fill(0);
  return subtle.importKey("jwk", jwk, algorithm, false, algorithm === signing ? ["sign"] : ["deriveBits"]);
}

function exactFields(value: object, names: string[]) {
  check(Object.keys(value).length === names.length && names.every(name => Object.hasOwn(value, name)));
}

export async function verifyIdentity(identity: Identity): Promise<void> {
  check(typeof identity.verifier === "string" && identity.verifier.length === 64);
  await verifySetup(identity, identity.verifier);
}

// After activation discard the account verifier. The authenticated vault
// pins the commitment confirmed by the service together with this root.
export function verifyActiveIdentity(identity: ActiveIdentity) {
  return verifySetup(identity);
}

async function verifySetup(identity: ActiveIdentity, verifier?: string) {
  const names = ["enrollment", "commitment", "serviceKey", "recordKey", "recipientKey"];
  if (verifier !== undefined) names.push("verifier");
  exactFields(identity, names);
  const { root, signature, proof } = identity.enrollment;
  const { body, service, writer } = await verifyEnrollment(identity.enrollment);
  check(typeof identity.commitment === "string" && /^[0-9a-f]{64}$/.test(identity.commitment));
  if (verifier !== undefined) check(identity.commitment === await bind(body, signature, verifier));
  check(await subtle.verify(signatureAlgorithm, service, unhex(proof), activation(identity.commitment)));
  const serviceKey = await matchKey(identity.serviceKey, root[8]);
  const recordKey = await matchKey(identity.recordKey, root[9]);
  await matchKey(identity.recipientKey, root[11], receiving);
  return { writer, serviceKey, recordKey };
}

// Recovery authenticates the signed root against the document without any device secret.
export async function verifyEnrollment(enrollment: Identity["enrollment"]) {
  exactFields(enrollment, ["root", "signature", "package", "proof"]);
  const { root, signature, package: sealed, proof } = enrollment;
  check(typeof proof === "string" && /^[0-9a-f]{128}$/.test(proof));
  const verified = await verifySignedRoot({ root, signature });
  check(typeof sealed === "string" && sealed.length === 2 * (12 + 64 + 16) && root[14] === await digest(unhex(sealed)));
  return verified;
}

// Restricted archives carry only the signed root. Callers must still anchor
// the recovery authority to independently trusted evidence.
export async function verifySignedRoot(enrollment: Pick<Identity["enrollment"], "root" | "signature">) {
  exactFields(enrollment, ["root", "signature"]);
  const { root, signature } = enrollment;
  check(Array.isArray(root) && root.length === 15 && root.every(value => typeof value === "string"));
  check(root[0] === "mood-observer" && root[1] === "1" && root[2] === "first-full");
  check(uuid.test(root[3]) && uuid.test(root[4]));
  check(root.slice(5, 8).every(id => /^[0-9a-f]{32}$/.test(id)));
  const points = root.slice(8, 14);
  check(new Set(points).size === 6 && points.every(point => /^04[0-9a-f]{128}$/.test(point)));
  check(/^[0-9a-f]{64}$/.test(root[14]) && typeof signature === "string" && /^[0-9a-f]{128}$/.test(signature));
  const body = utf8.encode(JSON.stringify(root));
  const [service, writer, , , authority] = await Promise.all(points.map((point, index) =>
    index === 3 || index === 5
      ? subtle.importKey("raw", unhex(point), receiving, false, [])
      : subtle.importKey("raw", unhex(point), signing, false, ["verify"])));
  check(await subtle.verify(signatureAlgorithm, authority, unhex(signature), body));
  return { body, service, writer };
}
