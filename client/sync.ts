import { dispatch, serialize } from "./conflicts.js";
import { checkAuthor, eligible } from "./delivery.js";
import { encode, same } from "./exchange.js";
import type { Applicant } from "./exchange.js";
import { matchKey, sign } from "./identity.js";
import type { ActiveIdentity } from "./identity.js";
import { promptReceipt } from "./indicators.js";
import { mergeEdits } from "./offline.js";
import type { Edit } from "./offline.js";
import type { pairing, PairState } from "./pairing.js";
import { beforeRemoval, historicalGrant, withPeerRevisionKey } from "./revision.js";
import type { Hpke } from "./revision.js";
import type { Verified } from "./revocation.js";
import type { createSession } from "./session.js";
import { readAttempt, writeAccess } from "./writer.js";
import type { createWriter } from "./writer.js";
import type { transfers } from "./transfer.js";

type Session = ReturnType<typeof createSession>;
type Pair = Pick<ReturnType<typeof pairing>, "receiveAll" | "receipt" | "refresh">;
type Archive = {
  identity: Applicant; pairing: PairState; attempts: { operation: string; data: string }[];
};
type Context = {
  session: Session; hpke: Hpke; identity: ActiveIdentity | Applicant; pair: Pair;
  transfer: ReturnType<typeof transfers>;
  pairingState(): PairState | undefined;
  writer(): ReturnType<typeof createWriter>;
  sync(): Promise<Verified>;
  guard(tips: string[]): Promise<void>;
  current(): void;
  boundary(approval: string[]): Promise<string | undefined>;
  archive(secret: string): Promise<Archive>;
};

// Re-verify signed authorship and the original grant even on a replay.
// The first device keeps the original approval day for each limited author.
async function download(session: Session, hpke: Hpke, identity: ActiveIdentity, state: Verified,
    guard: (tips: string[]) => Promise<void>, boundary: (approval: string[]) => Promise<string | undefined>) {
  const { root } = identity.enrollment, account = root[4];
  const service = await matchKey(identity.serviceKey, root[8]);
  const challenge = await session.challenge(account);
  const proof = await sign(service, encode(["mood-observer", "1", "sync", ...root.slice(3, 8), state.tip, challenge]));
  const rows = await dispatch(session.origin, account, async () => {
    await guard(state.tips);
    return session.sync(account, challenge, proof);
  });
  const edits = [];
  for (const row of rows) {
    const { record } = row;
    const grant = historicalGrant(root, state, record);
    if (!grant) throw Error("Unexpected writer");
    const edit = await withPeerRevisionKey(hpke, identity, row, grant, async intent => {
      await checkAuthor(record, intent, grant, await boundary(grant[1]));
      return { operation: record[9], intent };
    });
    edits.push(edit);
  }
  return edits;
}

// Keep the old queue read-only. Check scope, previous authority and current
// eligibility before even asking the relay about a retained operation.
async function planImport(hpke: Hpke, identity: Applicant, access: ReturnType<typeof writeAccess>,
    state: Verified, archive: Archive, pair: Pair, local: { records: Edit[]; pendingIds: string[] }) {
  const { root } = identity.enrollment;
  const previous = archive.identity.request[8];
  if (!same(root, archive.identity.enrollment.root) || identity.request[8] === previous ||
      !state.members.some(member => member.id === previous && member.status === "revoked"))
    throw Error("Expected a revoked device in this history");
  const old = writeAccess(archive.pairing);
  const chain = state.grants.find(([request]) => same(request, archive.identity.request));
  if (!chain || !old.chain.every((row, i) => same(row, chain[i]))) throw Error("Unknown archived grant");
  const candidates = [], digests = new Map<string, string>();
  for (const { operation, data } of archive.attempts) {
    const { revision, digest, intent } = await readAttempt(hpke, archive.identity, operation, data, old);
    if (!beforeRemoval(root, state, revision.record) || !eligible(intent, access)) continue;
    candidates.push({ operation, intent });
    digests.set(operation, digest);
  }
  // Validate the whole queue as pending first. Even a competing edit
  // may have a receipt if the old device lost its upload reply.
  const { added } = mergeEdits(local.records, candidates, local.pendingIds, new Set(digests.keys()));
  const missing = new Set<string>();
  for (const { operation } of added) {
    const receipt = await pair.receipt(operation);
    if (!receipt) missing.add(operation);
    else if (receipt !== digests.get(operation)) throw Error("Review the conflicting receipt before importing");
  }
  return { added, missing };
}

// No background worker or live connection to the other device is required.
export function foreground({ session, hpke, identity, pair, transfer, pairingState, writer, sync, guard,
    current, boundary, archive }: Context) {
  const account = identity.enrollment.root[4];
  async function receive() {
    if ("request" in identity) {
      // Fetch an upgrade approved while offline before checking the writer's current grant.
      const edits = await pair.receiveAll();
      return { edits, state: await sync() };
    }
    const state = await sync();
    return { edits: await download(session, hpke, identity, state, guard, boundary), state };
  }
  async function apply(edits: Edit[], missing: Set<string>, signal: AbortSignal, tips: string[]) {
    return serialize(session.origin, account, async () => {
      await guard(tips);
      const local = writer();
      const { records, pendingIds } = await local.records(current);
      // Recheck against current work after receipt lookups. Leave stale
      // attempts and their descendants in the original encrypted queue.
      const { added, conflicts } = mergeEdits(records, edits, pendingIds, missing);
      const held = new Set(conflicts);
      const accepted = added.filter(edit => !held.has(edit.operation));
      await local.merge(hpke, accepted, missing, current, signal);
      current();
      return accepted.filter(edit => missing.has(edit.operation)).length;
    });
  }

  return {
    async importBreaks(secret: string, confirmed: boolean, signal: AbortSignal) {
      if (confirmed !== true) return 0;
      if (!("request" in identity)) throw Error("Fresh enrollment required");
      const source = await archive(secret);
      await pair.refresh();
      const state = await sync();
      const local = await writer().records(current);
      const plan = await planImport(hpke, identity, writeAccess(pairingState()), state, source, pair, local);
      return apply(plan.added, plan.missing, signal, state.tips);
    },
    async syncBreaks(signal: AbortSignal, distribute = true) {
      const { edits, state } = await receive();
      if ("request" in identity) {
        // A standalone undo can precede its parent in the authorized inbox.
        if (edits.length) await transfer.receiveCopies(edits, state.tips, signal);
        await transfer.receiveHistory(signal);
      } else await apply(edits, new Set(), signal, state.tips);
      const uploads = await serialize(session.origin, account, async () => {
        await guard(state.tips);
        const local = writer();
        const { records, pendingIds } = await local.records(current);
        // Commit parents first. Keep stale offline siblings encrypted for review.
        const { ordered } = mergeEdits([], records, pendingIds);
        const pending = new Set(pendingIds);
        const queue = ordered.map(edit => edit.operation).filter(id => pending.has(id));
        // Confirm only a durably received choice. Re-read under the same lock
        // so an interrupted upload reuses its encrypted attempt on retry.
        if (distribute && pairingState()?.active) {
          const enrollment = "request" in identity ? identity.request[8] : identity.enrollment.root[7];
          const receipt = promptReceipt(ordered.filter(edit => edit.kind === "setting"), enrollment);
          if (receipt) queue.push(await local.stage(hpke, JSON.stringify(receipt), current, undefined, signal));
        }
        return queue;
      });
      for (const operation of uploads) {
        const { tips } = await sync();
        await writer().commit(hpke, session, operation, current, tips);
      }
      // A full peer can supply history once it knows the original approval
      // day. A limited peer can only forward its own committed edits.
      const peerId = "request" in identity ? identity.request[8] : undefined;
      const canSupply = !peerId || state.members.some(member => member.id === peerId && member.full);
      if (distribute && canSupply) {
        for (const [request, approval] of await transfer.recipients(state)) {
          if (await boundary(approval)) await transfer.sendHistory(request[8]);
        }
      } else if (distribute && state.grants.some(chain => chain.length === 4)) {
        await transfer.sendAuthored();
      }
      const local = await writer().records(current);
      current();
      return local;
    },
  };
}
