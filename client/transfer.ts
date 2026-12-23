import { dispatch, serialize } from "./conflicts.js";
import { inbox, openEnvelope, proveEnvelope, sealEnvelope } from "./envelope.js";
import { check, hash, nonce, same } from "./exchange.js";
import type { Applicant } from "./exchange.js";
import type { ActiveIdentity } from "./identity.js";
import { captureBreak, mergeEdits, readEdit, validDay, visibleEdits } from "./offline.js";
import type { Calendar, Edit } from "./offline.js";
import type { PairState } from "./pairing.js";
import { beforeRemoval } from "./revision.js";
import type { Hpke } from "./revision.js";
import type { Verified } from "./revocation.js";
import type { createSession } from "./session.js";
import type { createWriter } from "./writer.js";

type Version = Calendar & { version: number };
type Request = { missing: string[]; parts: Record<string, number[]> };
type Progress = Request & { grant: string; after: string; summarized: boolean; waiting: Edit[] };
export type TransferState = {
  calendar?: Version;
  delivery?: Progress;
  boundaries?: Record<string, string>;
  requests?: Record<string, Request>;
  sent?: Record<string, string>;
};
type Context = {
  identity: ActiveIdentity | Applicant; hpke: Hpke; session: ReturnType<typeof createSession>;
  device: TransferState & { pairing?: PairState }; writer(): ReturnType<typeof createWriter>; current(): void;
  sync(): Promise<Verified>; guard(tips?: string[]): Promise<void>;
  checkpoint(change: TransferState, edits: Edit[], signal?: AbortSignal): Promise<void>;
};

type Summary = {
  kind: "summary"; configuration: string; references: [string, string][];
  calendar?: Version; boundaries?: Record<string, string>;
};
type Page = Summary & { position: string; part: number; count: number };
type Message = Page | { kind: "batch"; edits: Edit[] } | (Request & { kind: "request" });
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
  mergeEdits([], [...known.values()], pending);
  progress.waiting = [...waiting.values()];
  progress.missing = [...missing].filter(id => !known.has(id) || waiting.has(id) || full && partial(known.get(id)!));
  return applied;
}

// Keep a completed position as an empty list. A replay of just one of
// its pages must not turn a complete transfer back into a partial one.
export function cover(progress: Progress, { position, count, part }: Pick<Page, "position" | "count" | "part">) {
  check(/^[0-9a-f]{64}$/.test(position) && Number.isSafeInteger(count) && count > 0 && count <= 65536 &&
    Number.isSafeInteger(part) && part >= 0 && part < count);
  if (count === 1) {
    progress.summarized = true;
    return;
  }
  const parts = progress.parts[position];
  if (parts?.length === 0 || parts?.includes(part)) return;
  const received = [...parts ?? [], part];
  if (received.length === count) progress.summarized = true;
  progress.parts[position] = received.length === count ? [] : received;
}

const incomplete = (progress: Progress) => Object.entries(progress.parts).filter(([, parts]) => parts.length);

export function transfers({ identity, hpke, session, device, writer, current, sync, guard, checkpoint }: Context) {
  const { root } = identity.enrollment, account = root[4];
  const applicant = "request" in identity ? identity : undefined;
  const local = applicant?.request[8] ?? root[7];
  const exclusively = <T>(run: () => Promise<T>) => serialize(session.origin, account, run);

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
    if (applicant && message.kind !== "request") check(author?.length === 4);
    const fields = await sealEnvelope(hpke, identity, state.tip, request, grant,
      { ...message, authority: author ? await hash(author.at(-1)!) : "" });
    await exchange(state, fields);
    current();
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
    const edits = visibleEdits(records.filter(edit => !pending.has(edit.operation)), full ? undefined : firstDay);
    const reference = await hash(chain.at(-1)!);
    const summary: Summary = { kind: "summary", configuration: chain[1][13],
      references: edits.map(edit => [edit.operation, readEdit(edit).day]) };
    if (!applicant) {
      summary.calendar = device.calendar;
      if (full) summary.boundaries = device.boundaries;
    }
    // Two suppliers with the same eligible history can finish each
    // other's pages. Only the original device includes calendar updates.
    const position = await hash([summary.configuration, JSON.stringify(summary.references)]);
    const snapshot = await hash([position, JSON.stringify([summary.calendar, summary.boundaries])]);
    const requested = device.requests?.[reference];
    if (!requested && device.sent?.[reference] === snapshot) return;
    const needed = requested && new Set(requested.missing);
    const count = Math.max(1, Math.ceil(edits.length / pageSize));
    for (let part = 0; part < count; ++part) {
      const start = part * pageSize;
      await send(chain, { ...summary, position, part, count, references: summary.references.slice(start, start + pageSize) });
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
      await checkpoint({ requests, sent }, []);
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

  async function receiveHistory(signal: AbortSignal) {
    check(!!applicant);
    for (;;) {
      const state = await sync(), saved = device.pairing;
      const grant = saved?.fullGrant ?? saved?.approval;
      check(!!saved?.active && !!grant && !!saved.approval);
      const full = !!saved.fullGrant, firstDay = saved.active.firstDay;
      const previous = device.delivery;
      const progress: Progress = previous && previous.grant === grant.at(-1) ? structuredClone(previous) :
        { grant: grant.at(-1)!, after: "", summarized: false, parts: {}, waiting: [],
          missing: previous ? [...previous.missing, ...previous.waiting.map(edit => edit.operation)] : [] };
      const rows = await exchange(state, await inbox(applicant, state.tip, grant, progress.after));
      current();
      if (!rows.length) return;
      const change: TransferState = { delivery: progress }, incoming: Edit[] = [];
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
        // Only a full reader can attest to both sides of a hidden move.
        check(sender === root[7] || peer?.length === 4 && message.authority === await hash(peer[3]));
        if (message.kind === "batch") {
          check(Array.isArray(message.edits) && message.edits.length <= batchSize);
          incoming.push(...message.edits);
          continue;
        }
        check(message.kind === "summary" && message.configuration === saved.approval[13] &&
          Array.isArray(message.references) && message.references.length <= pageSize);
        cover(progress, message);
        for (const [operation, day] of message.references) {
          check(validId(operation) && validDay(day) && (full || day >= firstDay));
          progress.missing.push(operation);
        }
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
      progress.after = String(position);
      await exclusively(async () => {
        await guard(state.tips);
        check(device.delivery === previous);
        const { records, pendingIds } = await writer().records(current);
        const applied = reconcile(records, pendingIds, progress, incoming, firstDay, full);
        await checkpoint(change, applied, signal);
      });
      if (rows.length < 16) return;
    }
  }

  return {
    sendHistory, requestHistory, receiveHistory, status,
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
