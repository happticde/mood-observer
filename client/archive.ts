import { ArchiveError, checkArchive as check, compareLocal, historyView, inspectHistory } from "./archive-history.js";
import type { ArchiveEdit, Boundaries, Reference } from "./archive-history.js";
import { validateConfiguration } from "./delivery.js";
import type { Configuration } from "./delivery.js";
import { encode, hash, nonce, same, verifies } from "./exchange.js";
import { hex, sign, unhex } from "./identity.js";
import { validDay } from "./offline.js";
import type { Edit } from "./offline.js";
import { readRecoveryPage, verifyMaterial } from "./recovery.js";
import type { Material, PublicVerified, SignedRoot, Verified } from "./recovery.js";
import { recoveryAuthorization } from "./revision.js";
import type { Hpke, RecoveryDocument, Revision } from "./revision.js";
import type { createSession } from "./session.js";

export { archiveStore } from "./archive-store.js";

type Session = ReturnType<typeof createSession>;
type Ticket = { fingerprint: string; target: string; approval: string; firstDay: string; secret: string };
export type ArchiveKey = RecoveryDocument | Ticket;
type Source = {
  root: string[]; actor: string; configuration: Configuration; boundaries: Boundaries;
  records: Edit[]; receipts: Reference[]; pending: Revision[]; excludedKeys?: string[];
  current(): void; guard(tips: string[]): Promise<void>;
};
type Inventory = {
  access: "full" | "restricted"; scope: string[]; actor: string; target: string; approval: string; boundaries: Boundaries;
  configuration: Configuration; evidence: Material<SignedRoot>; drafts: string[];
  entries: Reference[]; incomplete: boolean;
};
type Payload = { inventory: Inventory; signature: string; rows: (Revision | ArchiveEdit)[] };
export type ArchiveCheckpoint = {
  scope: string[]; tips: string[]; grants: string[]; target: string; boundaries: Boundaries; entries: Reference[];
};

const profile = ["mood-observer", "1", "user-archive"];
const json = JSON.stringify;
const message = (inventory: Inventory) => [...profile, "inventory", json(inventory)];
const invalid = "Cannot verify the archive. Check the file and unlock material.";
const { subtle } = crypto;
const noPins = { async checkPins() {}, async conflict() { return undefined; } };

// Derive a separate file key. The only clear fields are the format, random
// salt, nonce and ciphertext. The recovery package stays inside the file.
async function cipher(key: ArchiveKey, salt: string, iv: string) {
  const full = "contentKey" in key, secret = full ? key.contentKey : key.secret;
  check(full !== ("secret" in key) && typeof secret === "string" && /^[a-f0-9]{64}$/.test(secret) &&
    typeof salt === "string" && typeof iv === "string" && /^[a-f0-9]{64}$/.test(salt) && /^[a-f0-9]{24}$/.test(iv));
  const raw = unhex(secret);
  const input = await subtle.importKey("raw", raw, "HKDF", false, ["deriveKey"]).finally(() => raw.fill(0));
  const info = encode([...profile, full ? "full" : "restricted", key.fingerprint]);
  const aes = await subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: unhex(salt), info },
    input, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  return { aes, params: { name: "AES-GCM", iv: unhex(iv), additionalData: encode([...profile, salt, iv]) } };
}

async function seal(payload: Payload, key: ArchiveKey) {
  const salt = nonce(), iv = nonce(12);
  const { aes, params } = await cipher(key, salt, iv);
  const clear = new TextEncoder().encode(json(payload));
  const sealed = await subtle.encrypt(params, aes, clear).finally(() => clear.fill(0));
  return json([...profile, salt, iv, hex(new Uint8Array(sealed))]);
}

async function decrypt(file: string, key: ArchiveKey): Promise<Payload> {
  const fields: string[] = JSON.parse(file);
  check(fields.length === 6 && same(fields.slice(0, 3), profile) && json(fields) === file);
  const [, , , salt, iv, sealed] = fields;
  const { aes, params } = await cipher(key, salt, iv);
  const clear = new Uint8Array(await subtle.decrypt(params, aes, unhex(sealed)));
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(clear);
    const payload = JSON.parse(text);
    check(json(payload) === text && Object.keys(payload).length === 3);
    return payload;
  } finally {
    clear.fill(0);
  }
}

// Copy only verified public evidence for a restricted view. In particular,
// do not serialize service responses, vault snapshots or pairing settings.
function evidence(material: PublicVerified, input: Material<SignedRoot>, restricted: boolean) {
  function source({ enrollment }: { enrollment: SignedRoot }) {
    const { root, signature } = enrollment;
    const { grants, changes, confirmations } = material.generations.get(root[6])!.state;
    return { enrollment: restricted ? { root, signature } : enrollment, state: { grants, changes, confirmations } };
  }
  const archives = input.archives.map(item => ({ ...source(item), transition: item.transition }));
  return { ...source(input), archives, transition: input.transition };
}

function membership(material: PublicVerified, actor: string, target: string) {
  const { root } = material.enrollment;
  const state = material.generations.get(root[6])!.state;
  check(!material.conflict && state.members.some(m => m.id === actor && m.full && m.status === "confirmed"));
  if (target !== "") {
    check(state.members.some(m => m.id === target && !m.full && m.status === "confirmed"));
    return state.grants.find(([request]) => request[8] === target)![1];
  }
}

async function approvals(material: PublicVerified) {
  const grants = [], tips = [], limited = [];
  for (const { state } of material.generations.values()) {
    tips.push(...state.tips);
    for (const chain of state.grants) {
      limited.push(await hash(chain[1]));
      for (const row of chain.slice(1)) grants.push(await hash(row));
    }
  }
  return { tips, grants, limited };
}

async function references(rows: Payload["rows"]) {
  const entries = [];
  for (const row of rows) {
    const operation = "record" in row ? row.record[9] : row.operation;
    entries.push({ operation, receipt: await hash([...profile, "entry", json(row)]) });
  }
  return entries;
}

async function checkDevices(session: Session, material: Verified, actor: string, target: string) {
  const { scope, entries } = await session.devices(material.parent[1]);
  check(same(scope, material.parent.slice(0, 5)));
  const { members } = material.generations.get(scope[3])!.state;
  check(entries.length === members.length && members.every(member => entries.some(entry =>
    entry.id === member.id && entry.full === member.full && !!entry.revoked === (member.status === "revoked"))));
  for (const id of target ? [actor, target] : [actor])
    check(entries.some(entry => entry.id === id && !entry.blocked && !entry.revoked && entry.full === (id === actor)));
}

async function create(session: Session, hpke: Hpke, local: Source, document: RecoveryDocument, target: string,
    previous?: string) {
  const { current, guard, actor, root, configuration } = local, account = root[4];
  validateConfiguration(configuration);
  current();
  const input = structuredClone(await session.recoveryState(account)) as Material;
  const material = await verifyMaterial(input, account, noPins);
  check(same(material.first, document.root) && same(material.enrollment.root, root));
  const authority = await recoveryAuthorization(document, material.enrollment);
  const grant = membership(material, actor, target);
  const { state } = material.generations.get(root[6])!;
  for (const [request] of state.grants) {
    if (request[8] === actor || request[8] === target)
      check(!request.slice(10, 14).some(point => local.excludedKeys?.includes(point)));
  }
  const approval = grant ? await hash(grant) : "";
  const { tips, grants, limited } = await approvals(material);
  // Only another independently verified full archive can supplement a
  // lost vault. Do not accept a date supplied by the recipient or service.
  const prior = previous === undefined ? undefined : (await openArchive(hpke, previous, document)).checkpoint;
  for (const [id, day] of Object.entries(prior?.boundaries ?? {})) {
    check(limited.includes(id) && (!local.boundaries[id] || local.boundaries[id] === day));
    local.boundaries[id] = day;
  }
  const boundaries: Boundaries = {};
  for (const id of limited) {
    const day = local.boundaries[id];
    if (validDay(day) && (!target || id === approval)) boundaries[id] = day;
  }
  const firstDay = boundaries[approval];
  check(!target || validDay(firstDay), "The original approval day is unavailable. Use the approving device.");
  await guard(tips);
  await checkDevices(session, material, actor, target);
  const revisions: Revision[] = [];
  for (;;) {
    const after = revisions.at(-1)?.record[9] ?? "";
    const page = await readRecoveryPage(session, account, material, authority, after, current);
    revisions.push(...page.revisions);
    if (!page.more) break;
  }
  // An unacknowledged edit may already be committed. Keep its one verified
  // service copy. Other drafts stay separate and never reach another reader.
  const committed = new Set(revisions.map(row => row.record[9])), drafts = [], retries = [];
  for (const { record, device, recovery } of local.pending) {
    check(record[7] === actor && record[6] === root[6]);
    if (committed.has(record[9])) {
      retries.push({ record, device, recovery });
      continue;
    }
    drafts.push(record[9]);
    revisions.push({ record, device, recovery });
  }
  const history = await inspectHistory(hpke, material, document, revisions, local.boundaries);
  compareLocal(history, root[6], local);
  if (retries.length) {
    const attempts = await inspectHistory(hpke, material, document, retries, local.boundaries);
    const saved = new Map(history.edits.map(edit => [edit.operation, edit]));
    for (const draft of attempts.edits) {
      const row = saved.get(draft.operation);
      check(row?.generation === draft.generation && row.intent === draft.intent,
        "A draft conflicts with a committed edit. Review the pending work before exporting.");
    }
  }
  if (prior) {
    const entries = await references(revisions.filter(row => committed.has(row.record[9])));
    check(!compareCheckpoint({ scope: root.slice(3, 7), tips, grants, target: "", entries,
      boundaries: local.boundaries }, prior).length, "The service omitted records from the previous archive.");
  }
  const view = historyView(material, history.edits, drafts, history.unverified, firstDay);
  const rows = target ? view.records : revisions;
  const inventory: Inventory = { access: target ? "restricted" : "full",
    scope: root.slice(3, 7), actor, target, approval, boundaries, configuration,
    evidence: evidence(material, input, !!target), drafts: target ? [] : drafts, entries: await references(rows),
    incomplete: history.unverified.size > 0 };
  const signature = await sign(authority, encode(message(inventory)));
  const ticket = target ? { fingerprint: document.fingerprint, target, approval, firstDay, secret: nonce() } : undefined;
  const file = await seal({ inventory, signature, rows }, ticket ?? document);

  // Discard the result if a removal, upgrade, block, lock or local conflict
  // arrived during pagination. The exporter never advances the live pins.
  current();
  check(json(await session.recoveryState(account)) === json(input));
  await checkDevices(session, material, actor, target);
  await guard(tips);
  current();
  return { file, ticket };
}

export async function exportArchive(session: Session, hpke: Hpke, source: Source, document: RecoveryDocument,
    target?: string, previous?: string) {
  try {
    check(target === undefined || typeof target === "string" && /^[a-f0-9]{32}$/.test(target));
    const { current, guard, ...data } = source;
    return await create(session, hpke, { ...structuredClone(data), current, guard }, structuredClone(document),
      target ?? "", previous);
  } catch (error) {
    if (error instanceof ArchiveError) throw error;
    throw Error("Archive export interrupted. Verify access, sign in again and retry.");
  }
}

export function compareCheckpoint(current: ArchiveCheckpoint, known?: ArchiveCheckpoint) {
  if (!known) return [];
  check(same(known.scope.slice(0, 3), current.scope.slice(0, 3)) &&
    known.tips.every(tip => current.tips.includes(tip)) && known.grants.every(id => current.grants.includes(id)),
    "Device history has changed or is incomplete. Use a newer archive.");
  for (const [approval, day] of Object.entries(known.boundaries)) {
    if (current.boundaries[approval]) check(current.boundaries[approval] === day);
  }
  // Membership pins apply across scopes. Never compare or reveal a full
  // archive's operation IDs in a restricted view.
  if (known.target !== current.target) return [];
  const found = new Map(current.entries.map(entry => [entry.operation, entry.receipt]));
  const missing = [];
  for (const { operation, receipt } of known.entries) {
    if (!found.has(operation)) missing.push(operation);
    else check(found.get(operation) === receipt);
  }
  return missing;
}

async function restore(hpke: Hpke, file: string, key: ArchiveKey, known?: ArchiveCheckpoint) {
  const { inventory, rows, signature } = await decrypt(file, key);
  const { scope, actor, target, approval, boundaries, configuration, drafts, entries } = inventory;
  const limited = "secret" in key;
  check(Object.keys(inventory).length === 11 && inventory.access === (limited ? "restricted" : "full") &&
    typeof inventory.incomplete === "boolean" &&
    typeof target === "string" && limited === !!target &&
    Array.isArray(entries) && Array.isArray(drafts) && Array.isArray(rows));
  const input = inventory.evidence, first = (input.archives[0] ?? input).enrollment.root;
  check(key.fingerprint === await hash(first) && await verifies(first[12], message(inventory), signature));
  validateConfiguration(configuration);
  const material = limited ? await verifyMaterial(input, scope[1], noPins, true)
    : await verifyMaterial(input, scope[1], noPins);
  check(same(scope, material.enrollment.root.slice(3, 7)) &&
    json(evidence(material, input, limited)) === json(input));
  const grant = membership(material, actor, target);
  const authority = await approvals(material);
  for (const [id, day] of Object.entries(boundaries)) check(authority.limited.includes(id) && validDay(day));
  const firstDay = boundaries[approval];
  if (limited) {
    check(!!grant && key.target === target && key.approval === approval && approval === await hash(grant) &&
      validDay(firstDay) && key.firstDay === firstDay && Object.keys(boundaries).length === 1 && !drafts.length);
  } else {
    check(!grant && approval === "" && same(key.root, first));
    // Check the document and every encrypted package, even empty generations.
    for (const source of [...input.archives, input])
      await recoveryAuthorization(key, source.enrollment as Material["enrollment"]);
  }
  check(rows.length >= entries.length, "Missing archive records. Retry with an intact copy.");
  if (!limited) for (const row of rows)
    check("recovery" in row, "Missing recovery copy. Retry with an intact archive.");
  check(json(await references(rows)) === json(entries));
  const checkpoint = { scope, tips: authority.tips, grants: authority.grants, boundaries, target,
    entries: entries.filter(entry => !drafts.includes(entry.operation)) };
  const missing = compareCheckpoint(checkpoint, known);
  const history = limited ? { edits: rows as ArchiveEdit[], unverified: new Set<string>() }
    : await inspectHistory(hpke, material as Verified, key, rows as Revision[], boundaries);
  const view = historyView(material, history.edits, drafts, history.unverified, firstDay, limited);
  const notices = ["Offline copy. Newer records or device changes may be missing."];
  if (limited) notices.push("Earlier history is outside this grant.");
  if (history.unverified.size || inventory.incomplete)
    notices.push("An original approval day is missing. Affected edits and their chains are hidden.");
  if (view.other.length) notices.push("Earlier observation formats are kept separately from breaks.");
  if (missing.length) notices.push("Known records are missing. Compare with a newer archive before viewing breaks.");
  if (drafts.length) notices.push("Unconfirmed drafts are separate from the committed history.");
  return { ...view, active: missing.length ? [] : view.active, checkpoint, configuration, firstDay, missing,
    provisional: true, notice: notices.join(" ") };
}

// The reader has no session, writer or enrollment. Never surface decoder
// errors containing excerpts from a document, observation or configuration.
export async function openArchive(hpke: Hpke, file: string, key: ArchiveKey, known?: ArchiveCheckpoint) {
  try {
    return await restore(hpke, file, structuredClone(key), structuredClone(known));
  } catch (error) {
    if (error instanceof ArchiveError) throw error;
    throw Error(invalid);
  }
}
