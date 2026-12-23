import { check, encode, hash, same, signed, verifies, verifyRequest } from "./exchange.js";
import type { Applicant } from "./exchange.js";
import { hex, matchKey, privateJwk, sign, unhex } from "./identity.js";
import type { ActiveIdentity } from "./identity.js";
import { grantDigest } from "./revision.js";
import type { Hpke } from "./revision.js";

type Device = ActiveIdentity | Applicant;
const { subtle } = crypto;
const maxBytes = 131072;
const member = (identity: Device) => "request" in identity ? identity.request[8] : identity.enrollment.root[7];

function header(root: string[], purpose: "relay" | "inbox", sender: string, tip: string) {
  check(/^[0-9a-f]{32}$/.test(sender) && /^[0-9a-f]{64}$/.test(tip));
  return ["mood-observer", "1", purpose, ...root.slice(3, 7), sender, tip];
}

// The controller verifies the current membership and complete grant chain.
// Bind both layers to this particular recipient key, grant and membership tip.
function binding(fields: string[], recipient: string) {
  return { additionalData: encode([...fields.slice(0, 11), recipient]), info: encode(fields.slice(0, 3)) };
}

export async function sealEnvelope(hpke: Hpke, identity: Device, tip: string, request: string[], grant: string[],
    payload: unknown) {
  const { root } = identity.enrollment;
  request = [...request];
  grant = [...grant];
  check(member(identity) !== request[8]);
  // grantDigest checks the request with a limited approval. An upgrade
  // references that approval indirectly, so check the request here too.
  if (grant[2] !== "pair-approve") await verifyRequest(root, request);
  const fields = [...header(root, "relay", member(identity), tip), request[8], await grantDigest(root, request, grant)];
  const signer = await matchKey(identity.recordKey, "request" in identity ? identity.request[11] : root[9]);
  const { additionalData, info } = binding(fields, request[13]);
  const raw = crypto.getRandomValues(new Uint8Array(32)), iv = crypto.getRandomValues(new Uint8Array(12));
  const clear = new TextEncoder().encode(JSON.stringify(payload));
  try {
    check(clear.length > 0 && clear.length <= maxBytes - 16);
    const key = await subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt"]);
    const ciphertext = await subtle.encrypt({ name: "AES-GCM", iv, additionalData }, key, clear);
    const { enc, wrapped } = await hpke.seal(unhex(request[13]), raw, additionalData, info);
    check(enc.length === 65 && wrapped.length === 48);
    return signed(signer, [...fields, hex(enc), hex(wrapped), hex(iv), hex(new Uint8Array(ciphertext))]);
  } finally {
    raw.fill(0);
    clear.fill(0);
  }
}

// The caller resolves the sender's record key from verified membership.
export async function openEnvelope(hpke: Hpke, identity: Applicant, grant: string[], signer: string,
    fields: string[]): Promise<unknown> {
  const { request, enrollment: { root } } = identity;
  check(Array.isArray(fields) && fields.length === 16 && fields.every(field => typeof field === "string"));
  fields = [...fields];
  const [sender, tip, target, reference, enc, wrapped, iv, ciphertext, signature] = fields.slice(7);
  check(same(fields.slice(0, 9), header(root, "relay", sender, tip)) && sender !== target && target === request[8] &&
    (sender === root[7]) === (signer === root[9]) && /^04[0-9a-f]{128}$/.test(enc) && !root.includes(enc) &&
    !request.includes(enc) && /^[0-9a-f]{96}$/.test(wrapped) && /^[0-9a-f]{24}$/.test(iv) &&
    ciphertext.length >= 34 && ciphertext.length <= 2 * maxBytes && ciphertext.length % 2 === 0 &&
    !/[^0-9a-f]/.test(ciphertext) && reference === await grantDigest(root, request, [...grant]) &&
    await verifies(signer, fields.slice(0, -1), signature));
  const { additionalData, info } = binding(fields, request[13]);
  const scalar = unhex(identity.recipientKey);
  const receiver = await hpke.receiver(privateJwk(scalar, request[13])).finally(() => scalar.fill(0));
  check(hex(receiver.point) === request[13]);
  const raw = new Uint8Array(await receiver.open(unhex(enc), unhex(wrapped), additionalData, info));
  try {
    check(raw.length === 32);
    const key = await subtle.importKey("raw", raw, "AES-GCM", false, ["decrypt"]);
    const clear = new Uint8Array(await subtle.decrypt({ name: "AES-GCM", iv: unhex(iv), additionalData },
      key, unhex(ciphertext)));
    try {
      return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(clear));
    } catch {
      throw Error("Invalid encrypted delivery");
    } finally {
      clear.fill(0);
    }
  } finally {
    raw.fill(0);
  }
}

export async function inbox(identity: Applicant, tip: string, grant: string[], after: string) {
  const { request, enrollment: { root } } = identity;
  check(typeof after === "string" && /^(?:0|[1-9][0-9]{0,18})?$/.test(after) &&
    (after.length < 19 || after <= "9223372036854775807"));
  return [...header(root, "inbox", member(identity), tip), await grantDigest(root, request, [...grant]), after];
}

export async function proveEnvelope(identity: Device, fields: string[], challenge: string) {
  const { root } = identity.enrollment;
  fields = [...fields];
  const purpose = fields[2];
  check((purpose === "relay" && fields.length === 16 ||
    purpose === "inbox" && fields.length === 11 && "request" in identity) &&
    same(fields.slice(0, 9), header(root, purpose, member(identity), fields[8])) && /^[0-9a-f]{64}$/.test(challenge));
  const service = await matchKey(identity.serviceKey, "request" in identity ? identity.request[10] : root[8]);
  return sign(service, encode([...fields.slice(0, 9), challenge, await hash(fields)]));
}
