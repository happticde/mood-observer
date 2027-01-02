import { dispatch, serialize } from "./conflicts.js";
import { copyAuthored, openAuthored } from "./delivery.js";
import { inbox, openEnvelope, proveEnvelope, sealEnvelope } from "./envelope.js";
import { check, hash, nonce, same } from "./exchange.js";
import type { Applicant } from "./exchange.js";
import type { ActiveIdentity } from "./identity.js";
import { captureBreak, checkTarget, mergeEdits, readEdit, validDay, visibleEdits } from "./offline.js";
import type { Calendar, Edit } from "./offline.js";
import type { pairing, PairState } from "./pairing.js";
import { beforeRemoval } from "./revision.js";
import type { Hpke } from "./revision.js";
import type { Verified } from "./revocation.js";
import type { createSession } from "./session.js";
import type { createWriter } from "./writer.js";

type Version = Calendar & { version: number };
type Reference = [string, string];
type Sequence = { operations: string[]; prefixes: number[] };
type Request = { missing: string[]; parts: Record<string, number[]> };
type Progress = Request & {
  grant: string; after: string; summarized: boolean; waiting: Edit[];
  pages?: Record<string, { count: number; keys: Record<number, string>; prefixes: number[] }>;
  blocks?: Record<string, Reference[]>;
};
export type TransferState = {
  calendar?: Version;
  confirmedCalendar?: string;
  delivery?: Progress;
  boundaries?: Record<string, string>;
  requests?: Record<string, Request>;
  sent?: Record<string, string>;
  sending?: Record<string, Sequence>;
  received?: Record<string, string[]>;
};
type Context = Pick<ReturnType<typeof pairing>, "receipt" | "authored"> & {
  identity: ActiveIdentity | Applicant; hpke: Hpke; session: ReturnType<typeof createSession>;
  device: TransferState & { pairing?: PairState }; writer(): ReturnType<typeof createWriter>; current(): void;
  sync(): Promise<Verified>; guard(tips?: string[]): Promise<void>;
  checkpoint(change: TransferState, edits: Edit[], signal?: AbortSignal): Promise<void>;
};

type Summary = {
  kind: "summary"; configuration: string; references: Reference[]; prefixes?: number[];
  calendar?: Version; boundaries?: Record<string, string>;
};
type Page = Summary & { position: string; part: number; count: number };
type Authored = { kind: "authored"; copies: Awaited<ReturnType<typeof copyAuthored>>[] };
type Message = Page | Authored | { kind: "batch"; edits: Edit[] } | (Request & { kind: "request" });
const validId = (id: string) => typeof id === "string" && /^[0-9a-f]{32}$/.test(id);
const batchSize = 16;
const pageSize = 64;
const partial = (edit: Edit) => ["arrival", "withdraw"].includes(readEdit(edit).kind);

// Only a matching complete move can replace a limited view after upgrade.
function expands(view: Edit, replacement: Edit, firstDay: string) {
  const prior = readEdit(view), next = readEdit(replacement);
  return next.kind === "move" && prior.calendar === next.calendar &&
    (prior.kind === "arrival" && next.from! < firstDay && next.day === prior.day ||
     prior.kind === "withdraw" && next.day < firstDay && next.from === prior.day && prior.target === next.target);
}

// Each unresolved chain must start at an absent parent and have at most
// one committed successor per edit. Reject forks and cycles before saving.
function checkWaiting(waiting: Map<string, Edit>) {
  const successor = new Map<string, string>();
  for (const edit of waiting.values()) {
    const child = readEdit(edit);
    check(!!child.target && !successor.has(child.target));
    const parent = waiting.get(child.target);
    if (parent) checkTarget(child, readEdit(parent));
    successor.set(child.target, child.operation);
  }
  let reachable = 0;
  for (const target of successor.keys()) {
    if (waiting.has(target)) continue;
    for (let id = successor.get(target); id; id = successor.get(id)) ++reachable;
  }
  check(reachable === waiting.size);
}

// Keep out-of-order children encrypted until the visible ancestry is available.
// A shorter summary, duplicate or empty page never clears an outstanding ID.
export function reconcile(local: Edit[], pending: string[], progress: Progress, incoming: Edit[],
    firstDay: string, full: boolean) {
  const known = new Map(local.map(edit => [edit.operation, edit]));
  const waiting = new Map<string, Edit>(), missing = new Set(progress.missing);
  if (full) for (const edit of local) if (partial(edit)) missing.add(edit.operation);
  for (const edit of [...progress.waiting, ...incoming]) {
    const { operation, intent } = edit;
    const { kind, day, from } = readEdit(edit);
    check(full ? kind !== "arrival" && kind !== "withdraw" : day >= firstDay && (!from || from >= firstDay));
    const prior = waiting.get(operation) ?? known.get(operation);
    if (prior?.intent === intent) continue;
    if (prior) check(full && expands(prior, edit, firstDay));
    waiting.set(operation, { operation, intent });
  }
  const applied: Edit[] = [];
  let previous;
  do {
    previous = waiting.size;
    for (const [operation, edit] of waiting) {
      const { target } = readEdit(edit);
      if (target && (!known.has(target) || full && partial(known.get(target)!))) {
        missing.add(target);
        continue;
      }
      known.set(operation, edit);
      waiting.delete(operation);
      applied.push(edit);
    }
  } while (waiting.size < previous);
  checkWaiting(waiting);
  mergeEdits([], [...known.values()], pending);
  progress.waiting = [...waiting.values()];
  progress.missing = [...missing].filter(id => !known.has(id) || waiting.has(id) || full && partial(known.get(id)!));
  return applied;
}

const positionOf = (configuration: string, references: Reference[]) =>
  hash([configuration, JSON.stringify(references)]);

// IndexedDB orders random IDs, so a new edit can sort before any old one.
// Retain the interrupted order, but only use freshly authorized views.
export function sequence(edits: Edit[], prior?: Sequence): Sequence {
  const ids = new Set(edits.map(edit => edit.operation));
  if (!prior || !prior.operations.every(id => ids.has(id)))
    return { operations: [...ids], prefixes: [] };
  for (const id of prior.operations) ids.delete(id);
  if (!ids.size) return prior;
  return { operations: [...prior.operations, ...ids], prefixes: [...prior.prefixes, prior.operations.length] };
}

const incomplete = (progress: Progress) => Object.entries(progress.parts).filter(([, parts]) => parts.length);

// On upgrade, retain unresolved requirements but never combine pages, edits
// or relay cursors from two grants. A new summary must stand on its own.
export function resume(grant: string, previous?: Progress): Progress {
  if (previous?.grant === grant) return structuredClone(previous);
  return {
    grant, after: "", summarized: false, waiting: [],
    parts: previous ? Object.fromEntries(incomplete(previous)) : {},
    missing: previous ? [...previous.missing, ...previous.waiting.map(edit => edit.operation)] : [],
  };
}

// A length is only a hint. Recompute the position from ordered, authenticated
// references, including the configuration and the day of every operation.
export async function cover(progress: Progress, page: Page, firstDay?: string) {
  const { position, count, part, configuration, references, prefixes = [] } = page;
  check(typeof position === "string" && /^[0-9a-f]{64}$/.test(position) &&
    Number.isSafeInteger(count) && count > 0 && count <= 65536 &&
    Number.isSafeInteger(part) && part >= 0 && part < count);
  check(Array.isArray(references) && references.length <= pageSize &&
    (part === count - 1 ? count === 1 || references.length > 0 : references.length === pageSize));
  check(Array.isArray(prefixes) && prefixes.every((size, i) =>
    Number.isSafeInteger(size) && size > (prefixes[i - 1] ?? pageSize) && size < count * pageSize));
  for (const reference of references) {
    check(Array.isArray(reference) && reference.length === 2);
    const [operation, day] = reference;
    check(validId(operation) && validDay(day) && (firstDay === undefined || day >= firstDay));
    progress.missing.push(operation);
  }
  if (count === 1) {
    check(!prefixes.length && position === await positionOf(configuration, references));
    progress.summarized = true;
    return;
  }
  // A second supplier can send the same position with different hints.
  // Recheck its evidence without reopening an already complete position.
  const complete = progress.parts[position]?.length === 0;
  if (complete && !prefixes.length && !progress.pages?.[position] && !incomplete(progress).length) return;
  const pages = progress.pages ??= {};
  const saved = pages[position] ??= { count, keys: {}, prefixes: [] };
  // Repeated interruptions commonly leave many copies of the same first page.
  const blocks = progress.blocks ??= {};
  const key = await positionOf(configuration, references);
  check(saved.count === count && (!saved.keys[part] || saved.keys[part] === key));
  blocks[key] = references;
  saved.keys[part] = key;
  saved.prefixes = [...new Set([...saved.prefixes, ...prefixes])];
  const received = Object.keys(saved.keys).map(Number);
  if (!complete) progress.parts[position] = received;
  if (received.length !== count) return;
  const all = Object.values(saved.keys).flatMap(key => blocks[key]);
  check(position === await positionOf(configuration, all));
  for (const size of saved.prefixes) {
    check(size < all.length);
    const covered = await positionOf(configuration, all.slice(0, size));
    progress.parts[covered] = [];
    delete pages[covered];
  }
  progress.summarized = true;
  progress.parts[position] = [];
  delete pages[position];
  if (!Object.keys(pages).length) {
    delete progress.pages;
    delete progress.blocks;
    return;
  }
  const used = new Set(Object.values(pages).flatMap(page => Object.values(page.keys)));
  for (const key of Object.keys(blocks)) if (!used.has(key)) delete blocks[key];
}

export function transfers({ identity, hpke, session, device, writer, current, sync, guard, checkpoint,
    receipt, authored }: Context) {
  const { root } = identity.enrollment, account = root[4];
  const applicant = "request" in identity ? identity : undefined;
  const local = applicant?.request[8] ?? root[7];
  const exclusively = <T>(run: () => Promise<T>) => serialize(session.origin, account, run);

  // Pairing already shared the initial calendar. Only the first device
  // publishes later versions, independently of its queue of entry edits.
  function calendarPending() {
    const paired = device.pairing?.active;
    return !applicant && !!paired && !!device.calendar &&
      device.calendar.calendar !== paired.configuration.calendar &&
      device.calendar.calendar !== device.confirmedCalendar;
  }

  async function confirmCalendar(sent?: Version) {
    if (!sent || !calendarPending()) return;
    await exclusively(async () => {
      await guard();
      if (device.calendar?.calendar === sent.calendar)
        await checkpoint({ confirmedCalendar: sent.calendar }, []);
    });
  }

  function status() {
    const { delivery, pairing } = device;
    const gaps = delivery?.missing.length ?? 0;
    return { provisional: !!applicant && (!delivery?.summarized || !!gaps ||
      !!delivery.waiting.length || !!incomplete(delivery).length ||
      delivery.grant !== (pairing?.fullGrant ?? pairing?.approval)?.at(-1)), gaps };
  }

  async function exchange(state: Verified, fields: string[]) {
    const challenge = await session.challenge(account);
    const proof = await proveEnvelope(identity, fields, challenge);
    return dispatch(session.origin, account, async () => {
      await guard(state.tips);
      return session.relay(account, fields, challenge, proof);
    });
  }

  // Never reuse a prepared envelope after a rotation or a change of grant.
  async function send(chain: string[][], message: Message) {
    const state = await sync();
    const [request] = chain, grant = chain.at(-1)!;
    const live = state.grants.find(([row]) => same(row, request));
    check(!!live && same(live.at(-1)!, grant) &&
      state.members.some(member => member.id === request[8] && member.status !== "revoked"));
    const author = applicant && state.grants.find(([row]) => same(row, applicant.request));
    if (message.kind === "authored")
      check(author?.length === 2 && chain.length === 4);
    else if (applicant && message.kind !== "request") check(author?.length === 4);
    const fields = await sealEnvelope(hpke, identity, state.tip, request, grant,
      { ...message, authority: author ? await hash(author.at(-1)!) : "" });
    await exchange(state, fields);
    current();
  }

  // The device list can defer delivery to a verified recipient, never grant
  // access. Skip blocked readers before touching their delivery checkpoints.
  async function recipients(state: Verified) {
    const candidates = state.grants.filter(([request]) => request[8] !== local &&
      state.members.some(member => member.id === request[8] && member.status !== "revoked"));
    if (!candidates.length) return [];
    const { scope, entries } = await session.devices(account);
    current();
    check(same(scope, state.scope));
    const blocked = new Set(entries.filter(entry => entry.blocked).map(entry => entry.id));
    return candidates.filter(([request]) => !blocked.has(request[8]));
  }

  // Random operation IDs can sort before an earlier page. Rescan on each
  // visit and skip unchanged pages only after the relay acknowledged them.
  async function sendAuthored() {
    const state = await sync();
    const chain = state.grants.find(([request]) => request[8] === local);
    const firstDay = device.pairing?.active?.firstDay;
    check(!!applicant && chain?.length === 2 && validDay(firstDay));
    const readers = (await recipients(state)).filter(target => target.length === 4);
    if (!readers.length) return;
    let after = "";
    for (let page = 0; ; ++page) {
      const revisions = await authored(after);
      if (!revisions.length) return;
      const digest = await hash(revisions.map(({ record }) => record[14]));
      for (const target of readers) {
        const key = await hash(["authored", await hash(target[3]), String(page)]);
        if (device.sent?.[key] === digest) continue;
        const copies = [];
        for (const revision of revisions) {
          check(beforeRemoval(root, state, revision.record));
          copies.push(await copyAuthored(hpke, applicant, chain, firstDay, revision, target));
        }
        await send(target, { kind: "authored", copies });
        await exclusively(async () => {
          await guard(state.tips);
          await checkpoint({ sent: { ...device.sent, [key]: digest } }, []);
        });
      }
      if (revisions.length < batchSize) return;
      after = revisions.at(-1)!.record[9];
    }
  }

  async function sendHistory(target: string) {
    const state = await sync();
    const chain = state.grants.find(([request]) => request[8] === target);
    check(!!chain && target !== local && state.members.some(member => member.id === local && member.full));
    const full = chain.length === 4, approval = await hash(chain[1]);
    const firstDay = device.boundaries?.[approval];
    // Only the approving device, or a full reader it informed directly,
    // knows the fixed day. The relay cannot supply or widen that boundary.
    check(validDay(firstDay));
    const { records, pendingIds } = await writer().records(current);
    check(!records.some(partial));
    const pending = new Set(pendingIds);
    const visible = visibleEdits(records.filter(edit => !pending.has(edit.operation)), full ? undefined : firstDay);
    const reference = await hash(chain.at(-1)!);
    const configuration = chain[1][13];
    const references = (edits: Edit[]): Reference[] => edits.map(edit => [edit.operation, readEdit(edit).day]);
    const summary: Summary = { kind: "summary", configuration, references: references(visible) };
    if (!applicant) {
      summary.calendar = device.calendar;
      if (full) summary.boundaries = device.boundaries;
    }
    // Cache the local order separately so a completed retry does not
    // immediately trigger another send of the same records.
    const canonical = await positionOf(configuration, summary.references);
    const snapshot = await hash([canonical, JSON.stringify([summary.calendar, summary.boundaries])]);
    const requested = device.requests?.[reference];
    const saved = device.sending?.[reference];
    const received = device.received?.[reference];
    // Older vaults can prove confirmation from a completed, identical send.
    if (!saved && !received && !requested && device.sent?.[reference] === snapshot)
      return confirmCalendar(summary.calendar);
    // The writer may still need pages from before it sent us its edits.
    // Reconstruct that order from the currently eligible view only.
    let prior = saved;
    if (!prior && received) {
      const added = new Set(received);
      const earlier = visible.filter(edit => !added.has(edit.operation));
      if (earlier.length > pageSize) prior = sequence(earlier);
    }
    let order = sequence(visible, prior);
    let edits = visible, position = canonical;
    if (prior) {
      const byId = new Map(visible.map(edit => [edit.operation, edit]));
      edits = order.operations.map(id => byId.get(id)!);
      // Answer an explicit request for the earlier pages in their exact
      // order. A later ordinary sync still covers the entire current view.
      if (received && requested && order.prefixes.includes(prior.operations.length)) {
        const earlier = edits.slice(0, prior.operations.length);
        if (requested.parts[await positionOf(configuration, references(earlier))]) {
          order = prior;
          edits = earlier;
        }
      }
      summary.prefixes = order.prefixes;
      summary.references = references(edits);
      position = await positionOf(configuration, summary.references);
    }
    const needed = requested && new Set(requested.missing);
    const count = Math.max(1, Math.ceil(edits.length / pageSize));
    // Save before dispatch. A lost reply can still leave page zero in the inbox.
    if (count > 1 && saved !== order) await exclusively(async () => {
      await guard(state.tips);
      check(device.sending?.[reference] === saved);
      await checkpoint({ sending: { ...device.sending, [reference]: order } }, []);
    });
    for (let part = 0; part < count; ++part) {
      const start = part * pageSize;
      await send(chain, { ...summary, position, part, count, references: summary.references.slice(start, start + pageSize) });
      // The relay confirmed the calendar even if a later entry batch fails.
      if (part === 0) await confirmCalendar(summary.calendar);
      const unseen = requested && Object.keys(requested.parts).length && !requested.parts[position]?.includes(part);
      const page = edits.slice(start, start + pageSize).filter(edit => !needed || unseen || needed.has(edit.operation));
      for (let offset = 0; offset < page.length; offset += batchSize) {
        await send(chain, { kind: "batch", edits: page.slice(offset, offset + batchSize) });
      }
    }
    await exclusively(async () => {
      await guard();
      const requests = { ...device.requests };
      if (requests[reference] === requested) delete requests[reference];
      const sent = { ...device.sent };
      if (!requested) sent[reference] = snapshot;
      const sending = { ...device.sending };
      if (sending[reference] === order) delete sending[reference];
      const arrivals = { ...device.received };
      if (arrivals[reference] === received) delete arrivals[reference];
      await checkpoint({ requests, sent, sending, received: arrivals }, []);
    });
  }

  async function requestHistory(target: string) {
    const state = await sync();
    const chain = state.grants.find(([request]) => request[8] === target);
    const progress = device.delivery;
    check(!!applicant && !!chain && chain.length === 4 && !!progress);
    const parts = Object.fromEntries(incomplete(progress));
    check(!!progress.missing.length || !!Object.keys(parts).length);
    await send(chain, { kind: "request", missing: progress.missing, parts });
  }

  // Persist verified copies before reading the relay. A failed or empty
  // inbox must leave unresolved children provisional across restarts.
  function delivery(tips: string[], signal: AbortSignal) {
    const saved = device.pairing, grant = saved?.fullGrant ?? saved?.approval;
    check(!!applicant && !!saved?.active && !!grant && !!saved.approval);
    const full = !!saved.fullGrant, firstDay = saved.active.firstDay;
    check(validDay(firstDay));
    const previous = device.delivery;
    const progress = resume(grant.at(-1)!, previous);
    const change: TransferState = { delivery: progress };
    const apply = (incoming: Edit[], authors?: Map<string, string>) => exclusively(async () => {
      await guard(tips);
      check(device.delivery === previous);
      const { records, pendingIds } = await writer().records(current);
      const applied = reconcile(records, pendingIds, progress, incoming, firstDay, full);
      // Remember only new author copies, not a full log per writer.
      if (authors?.size && records.length > pageSize) {
        const received = { ...device.received };
        for (const { operation } of applied) {
          const authority = authors.get(operation);
          if (authority && !device.sending?.[authority])
            received[authority] = [...(received[authority] ?? []), operation];
        }
        change.received = received;
      }
      await checkpoint(change, applied, signal);
    });
    return { grant, full, firstDay, configuration: saved.approval[13], progress, change, apply };
  }

  async function receiveHistory(signal: AbortSignal) {
    check(!!applicant);
    for (;;) {
      const state = await sync();
      const { grant, full, firstDay, configuration, progress, change, apply } = delivery(state.tips, signal);
      const rows = await exchange(state, await inbox(applicant, state.tip, grant, progress.after));
      current();
      if (!rows.length) return;
      const incoming: Edit[] = [];
      const deferred: { peer: string[][]; authority: string; copies: Authored["copies"] }[] = [];
      const positions = new Map<string, string>();
      for (const row of rows) {
        const fields = row.slice(0, -1), cursor = row[16], sender = fields[7];
        check(/^[1-9][0-9]{0,18}$/.test(cursor) && beforeRemoval(root, state, fields));
        if (positions.has(cursor)) {
          check(positions.get(cursor) === fields[15]);
          continue;
        }
        positions.set(cursor, fields[15]);
        const peer = state.grants.find(([request]) => request[8] === sender);
        const point = sender === root[7] ? root[9] : peer?.[0][11];
        check(!!point);
        const message = await openEnvelope(hpke, applicant, grant, point, fields) as Message & { authority: string };
        if (message.kind === "request") {
          check(!!peer && full && Array.isArray(message.missing) && message.missing.every(validId));
          if (message.authority !== await hash(peer.at(-1)!)) continue;
          const { missing, parts } = message;
          check(!!parts && Object.entries(parts).every(([key, indices]) =>
            /^[0-9a-f]{64}$/.test(key) && Array.isArray(indices) && indices.every(Number.isSafeInteger)));
          change.requests = { ...device.requests, ...change.requests, [message.authority]: { missing, parts } };
          continue;
        }
        if (message.kind === "authored") {
          check(full && !!peer && message.authority === await hash(peer[1]) && Array.isArray(message.copies) &&
            message.copies.length > 0 && message.copies.length <= batchSize);
          deferred.push({ peer, authority: message.authority, copies: message.copies });
          continue;
        }
        // Only a full reader can attest to both sides of a hidden move.
        check(sender === root[7] || peer?.length === 4 && message.authority === await hash(peer[3]));
        if (message.kind === "batch") {
          check(Array.isArray(message.edits) && message.edits.length <= batchSize);
          incoming.push(...message.edits);
          continue;
        }
        check(message.kind === "summary" && message.configuration === configuration);
        await cover(progress, message, full ? undefined : firstDay);
        if (message.calendar) {
          const next = message.calendar, prior = change.calendar ?? device.calendar;
          check(sender === root[7] && Number.isSafeInteger(next.version) && next.version > 0 &&
            typeof next.zone === "string" && typeof next.calendar === "string");
          captureBreak(new Date(), next);
          if (!prior || next.version > prior.version) change.calendar = next;
          else if (next.version === prior.version) check(next.calendar === prior.calendar && next.zone === prior.zone);
        }
        if (message.boundaries) {
          check(full && sender === root[7]);
          const boundaries = { ...device.boundaries, ...change.boundaries };
          for (const [approval, day] of Object.entries(message.boundaries)) {
            check(/^[a-f0-9]{64}$/.test(approval) && validDay(day) && (!boundaries[approval] || boundaries[approval] === day));
            boundaries[approval] = day;
          }
          change.boundaries = boundaries;
        }
      }
      let position = BigInt(progress.after || "0");
      for (let i = 0; i < positions.size; ++i) check(positions.has(String(++position)));
      // A reordered page can contain the first device's binding after the
      // authored copy. Only that binding can supply the original day.
      const authors = new Map<string, string>();
      for (const { peer, authority, copies } of deferred) {
        const day = (change.boundaries ?? device.boundaries)?.[authority];
        for (const item of copies) {
          const { record } = item;
          check(record[7] === peer[0][8] && validId(record[9]) && beforeRemoval(root, state, record));
          if (!day) progress.missing.push(record[9]);
          else {
            incoming.push(await openAuthored(hpke, applicant, grant, peer, day, item, await receipt(record[9])));
            authors.set(record[9], authority);
          }
        }
      }
      progress.after = String(position);
      await apply(incoming, authors);
      if (rows.length < 16) return;
    }
  }

  return {
    recipients, sendHistory, sendAuthored, requestHistory, receiveHistory, status, calendarPending,
    receiveCopies(edits: Edit[], tips: string[], signal: AbortSignal) {
      return delivery(tips, signal).apply(edits);
    },
    calendar: () => device.calendar ?? device.pairing?.active?.configuration,
    changeZone(zone: string, signal: AbortSignal) {
      return exclusively(async () => {
        await guard();
        check(!applicant && typeof zone === "string" && (!device.pairing || !!device.pairing.active));
        const calendar = { zone, version: (device.calendar?.version ?? 0) + 1, calendar: nonce(16) };
        captureBreak(new Date(), calendar);
        await checkpoint({ calendar }, [], signal);
      });
    },
  };
}
