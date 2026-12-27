import { check, encode, hash, prefix, same, signed, verifies, verifyGrant, verifyRequest } from "./exchange.js";
import type { Applicant } from "./exchange.js";
import { hex, matchKey, privateJwk, unhex, verifyEnrollment } from "./identity.js";
import type { ActiveIdentity, Identity } from "./identity.js";
import { readIntent, validDay as day } from "./offline.js";
import { decryptVerified, verifyPeerRecord, verifyRecord, withPeerRevisionKey, withRevisionKey } from "./revision.js";
import type { DeviceRevision, Hpke, RecoveryDocument, Revision } from "./revision.js";

export type Configuration = {
  zone: string; calendar: string; indicators: string[]; scoring: string[]; recommendations: string[]; settings: string[];
};
// The pairing controller supplies the verified chain and its decrypted, fixed boundary.
export type Delivery = { enrollment: Identity["enrollment"]; request: string[]; grant: string[]; firstDay: string };

const { subtle } = crypto;
const utf8 = new TextEncoder();
const text = (value: unknown) => typeof value === "string" && value.length > 0 && !/[\ud800-\udfff]/u.test(value);
const exact = (object: object, names: string[]) => !!object && Object.keys(object).length === names.length &&
  names.every(name => Object.hasOwn(object, name));

function parse(value: string) {
  // Avoid copying sensitive excerpts from a decoder error into diagnostics.
  try { return JSON.parse(value); } catch { throw Error("Invalid encrypted content"); }
}

export function validateConfiguration(configuration: Configuration) {
  const { zone, calendar, indicators, scoring, recommendations, settings } = configuration;
  check(exact(configuration, ["zone", "calendar", "indicators", "scoring", "recommendations", "settings"]) &&
    text(zone) && !/^[+-]/.test(zone) && text(calendar) &&
    [indicators, scoring, recommendations, settings].every(values => Array.isArray(values) && values.every(text)));
  try { new Intl.DateTimeFormat("en", { timeZone: zone }); } catch { throw Error("Invalid calendar"); }
}

async function configurationBinding(request: string[]) {
  check(Array.isArray(request) && request.length === 18 && request.every(field => typeof field === "string") &&
    request[0] === "mood-observer" && request[1] === "1" && request[2] === "pair-request" &&
    /^[a-f0-9]{32}$/.test(request[8]) && /^04[a-f0-9]{128}$/.test(request[13]) &&
    new Set(request.slice(10, 14)).size === 4);
  const fields = ["mood-observer", "1", "pair-config", await hash(request), request[13]];
  return { additionalData: encode(fields), info: encode(fields.slice(0, 3)) };
}

// Commit to the randomized encrypted snapshot. Never publish a hash of the plaintext settings or day.
export async function sealConfiguration(hpke: Hpke, request: string[], firstDay: string, configuration: Configuration) {
  check(day(firstDay));
  validateConfiguration(configuration);
  const clear = utf8.encode(JSON.stringify({ firstDay, configuration }));
  const raw = crypto.getRandomValues(new Uint8Array(32)), iv = crypto.getRandomValues(new Uint8Array(12));
  try {
    check(clear.length <= 16384 - 16);
    const { additionalData, info } = await configurationBinding(request);
    const key = await subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt"]);
    const ciphertext = await subtle.encrypt({ name: "AES-GCM", iv, additionalData }, key, clear);
    const { enc, wrapped } = await hpke.seal(unhex(request[13]), raw, additionalData, info);
    check(enc.length === 65 && wrapped.length === 48);
    return [hex(enc), hex(wrapped), hex(iv), hex(new Uint8Array(ciphertext))];
  } finally {
    raw.fill(0);
    clear.fill(0);
  }
}

export async function openConfiguration(hpke: Hpke, request: string[], recipientKey: string, sealed: string[]) {
  const { additionalData, info } = await configurationBinding(request);
  check(Array.isArray(sealed) && sealed.length === 4 && sealed.every(value => typeof value === "string") &&
    /^04[a-f0-9]{128}$/.test(sealed[0]) && sealed[1].length === 96 && sealed[2].length === 24 &&
    sealed[3].length >= 34 && sealed[3].length <= 32768);
  const scalar = unhex(recipientKey);
  const receiver = await hpke.receiver(privateJwk(scalar, request[13])).finally(() => scalar.fill(0));
  check(hex(receiver.point) === request[13]);
  const raw = new Uint8Array(await receiver.open(unhex(sealed[0]), unhex(sealed[1]), additionalData, info));
  try {
    check(raw.length === 32);
    const key = await subtle.importKey("raw", raw, "AES-GCM", false, ["decrypt"]);
    const clear = new Uint8Array(await subtle.decrypt({ name: "AES-GCM", iv: unhex(sealed[2]), additionalData },
      key, unhex(sealed[3])));
    try {
      const state: { firstDay: string; configuration: Configuration } =
        parse(new TextDecoder("utf-8", { fatal: true }).decode(clear));
      check(exact(state, ["firstDay", "configuration"]));
      check(day(state.firstDay));
      validateConfiguration(state.configuration);
      return state;
    } finally {
      clear.fill(0);
    }
  } finally {
    raw.fill(0);
  }
}

// Only the signed, encrypted observation's assigned day determines eligibility.
// Withhold the key for unknown payloads, ambiguous encodings or invalid calendar dates.
export function eligible(intent: string, { grant, firstDay }: Pick<Delivery, "grant" | "firstDay">) {
  const value: { day: string; calendar: string; observation: string } = parse(intent);
  check(exact(value, ["day", "calendar", "observation"]) && JSON.stringify(value) === intent &&
    day(value.day) && text(value.calendar) && text(value.observation));
  const { from } = mutation(intent);
  return grant[2] !== "pair-approve" || day(firstDay) && value.day >= firstDay && (!from || from >= firstDay);
}

// Earlier revision experiments allow opaque observations. A structured
// change must match its authenticated parent and cannot be a limited view.
export function mutation(intent: string, operation?: string): { target?: string; from?: string } {
  let action;
  try { action = JSON.parse(JSON.parse(intent).observation); } catch { return {}; }
  if (!["move", "undo", "arrival", "withdraw"].includes(action?.kind)) return {};
  const edit = readIntent(intent);
  check((edit.kind === "move" || edit.kind === "undo") && edit.target !== operation);
  return edit;
}

export function checkParent(record: string[], intent: string) {
  const { target, from } = mutation(intent, record[9]);
  // C2 undos predate conditional writes. Their target still has to match
  // a visible parent in the decrypted log. A move always needs both bindings.
  check((!from && record[10].length === 32) || target === record[10].slice(32));
}

// The first device retains the day it approved even after replacing the pairing.
// Always apply the grant used to sign this edit, including after a later upgrade.
export async function checkAuthor(record: string[], intent: string, chain: string[][], firstDay?: string) {
  checkParent(record, intent);
  const approval = chain[1];
  if (record[11] === await hash(approval))
    check(!!firstDay && eligible(intent, { grant: approval, firstDay }));
  else check(chain.length === 4 && record[11] === await hash(chain[3]));
}

async function wrapCopy(hpke: Hpke, fields: string[], raw: Uint8Array<ArrayBuffer>, signer: CryptoKey) {
  const { enc, wrapped } = await hpke.seal(unhex(fields[11]), raw, encode(fields), encode(fields.slice(0, 3)));
  check(enc.length === 65 && wrapped.length === 48);
  return signed(signer, [...fields, hex(enc), hex(wrapped)]);
}

// A limited author can readdress its own signed record to a full reader.
// This copy cannot serve as a history grant or a first-device copy.
export async function copyAuthored(hpke: Hpke, author: Applicant, chain: string[][], firstDay: string,
    { record, device }: DeviceRevision, target: string[][]) {
  const { root } = author.enrollment;
  check(chain.length === 2 && same(author.request, chain[0]) && target[0][8] !== author.request[8]);
  const { fullGrant } = await verifyGrant(root, target);
  check(!!fullGrant);
  const { receipt, verifyCopy } = await verifyPeerRecord(root, chain, record);
  await verifyCopy(device, "device-copy");
  const scalar = unhex(author.recipientKey);
  return decryptVerified(hpke, scalar, record, device, async (intent, raw) => {
    await checkAuthor(record, intent, chain, firstDay);
    const fields = [...prefix(target[0], "authored-copy"), await hash(fullGrant), receipt, target[0][13]];
    const key = await matchKey(author.recordKey, author.request[11]);
    return { record, copy: await wrapCopy(hpke, fields, raw, key) };
  }).finally(() => scalar.fill(0));
}

export async function openAuthored(hpke: Hpke, reader: Applicant, grant: string[], chain: string[][],
    firstDay: string, { record, copy }: { record: string[]; copy: string[] }, committed?: string) {
  const { request, enrollment: { root } } = reader;
  check(["pair-peer-full", "pair-recover-full"].includes(grant[2]) && record[11] === await hash(chain[1]));
  const { receipt } = await verifyPeerRecord(root, chain, record);
  const fields = [...prefix(request, "authored-copy"), await hash(grant), receipt, request[13]];
  check(committed === receipt && Array.isArray(copy) && copy.length === 15 && same(fields, copy.slice(0, 12)) &&
    /^04[a-f0-9]{128}$/.test(copy[12]) && /^[a-f0-9]{96}$/.test(copy[13]) &&
    await verifies(chain[0][11], copy.slice(0, -1), copy[14]));
  const scalar = unhex(reader.recipientKey);
  return decryptVerified(hpke, scalar, record, copy, async intent => {
    await checkAuthor(record, intent, chain, firstDay);
    return { operation: record[9], intent };
  }).finally(() => scalar.fill(0));
}

async function copyHeader({ enrollment: { root }, request, grant, firstDay }: Delivery) {
  await verifyRequest(root, request);
  check(day(firstDay) && same(grant.slice(0, 9), prefix(request, grant[2])));
  if (grant[2] === "pair-approve") check(grant.length === 15 && grant[9] === await hash(request));
  else check(grant.length === 12 && ["pair-peer-full", "pair-recover-full"].includes(grant[2]));
  return [...prefix(request, "pair-copy"), await hash(grant)];
}

export async function deliverRevision(hpke: Hpke, delivery: Delivery, revision: DeviceRevision | Revision,
    source: ActiveIdentity | RecoveryDocument, author?: { chain: string[][]; firstDay?: string }) {
  // Keep the eligibility decision and addressed key bound to the same scope across asynchronous opens.
  delivery = structuredClone(delivery);
  const header = await copyHeader(delivery);
  check("enrollment" in source || delivery.grant[2] === "pair-recover-full");
  async function wrap(intent: string, raw: Uint8Array<ArrayBuffer>, receipt: string, signer: CryptoKey) {
    // A move needs verified ancestry and, at the boundary, a separate
    // attestation. Never release its key via the single-copy path.
    if (mutation(intent).from || !eligible(intent, delivery)) return null;
    const recipient = delivery.request[13];
    const fields = [...header, receipt, recipient];
    return wrapCopy(hpke, fields, raw, signer);
  }
  if (author) {
    check("enrollment" in source && same(source.enrollment.root, delivery.enrollment.root));
    const { record, device: recipient } = revision;
    return withPeerRevisionKey(hpke, source, { record, recipient }, author.chain, async (intent, ...args) => {
      await checkAuthor(record, intent, author.chain, author.firstDay);
      return wrap(intent, ...args);
    });
  }
  return withRevisionKey(hpke, delivery.enrollment, revision, source, wrap);
}

export async function openDelivery(hpke: Hpke, delivery: Delivery, record: string[], copy: string[], recipientKey: string,
    author?: string[][]) {
  const { enrollment, request, grant } = delivery;
  const { writer } = await verifyEnrollment(enrollment);
  const { receipt } = author ? await verifyPeerRecord(enrollment.root, author, record) :
    await verifyRecord(enrollment.root, writer, record[9], record);
  const expected = [...await copyHeader(delivery), receipt, request[13]];
  check(Array.isArray(copy) && copy.length === 15 && copy.every(value => typeof value === "string") &&
    expected.every((field, i) => copy[i] === field) && /^04[a-f0-9]{128}$/.test(copy[12]) &&
    copy[13].length === 96 && copy[14].length === 128);
  const verify = (key: CryptoKey) => subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key,
    unhex(copy[14]), encode(copy.slice(0, -1)));
  if (!await verify(writer)) {
    check(grant[2] === "pair-recover-full");
    const authority = await subtle.importKey("raw", unhex(enrollment.root[12]),
      { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
    check(await verify(authority));
  }
  const scalar = unhex(recipientKey);
  return decryptVerified(hpke, scalar, record, copy, intent => {
    checkParent(record, intent);
    check(!mutation(intent).from && eligible(intent, delivery));
    return intent;
  }).finally(() => scalar.fill(0));
}
