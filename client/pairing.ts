import { dispatch } from "./conflicts.js";
import { matchKey, sign } from "./identity.js";
import type { ActiveIdentity } from "./identity.js";
import { answerBody, approvalBody, check, comparison, createOffer, encode, hash, inspectOffer,
  nonce, prefix, same, signed, unexpired, verifyChain, verifyRequest } from "./exchange.js";
import type { Applicant, Exchange } from "./exchange.js";
import { deliverRevision, openConfiguration, openDelivery, sealConfiguration } from "./delivery.js";
import type { Configuration } from "./delivery.js";
import { historicalGrant, recoveryAuthorization } from "./revision.js";
import type { Verified } from "./revocation.js";
import type { Hpke, RecoveryDocument, Revision } from "./revision.js";
import type { createSession } from "./session.js";
import type { Grant } from "./vault.js";

type Session = ReturnType<typeof createSession>;
type Access = { firstDay: string; configuration: Configuration };
type OfferSettings = Omit<Configuration, "indicators"> & { indicators: string[] | ((firstDay: string) => string[]) };
export type PairState = Exchange & {
  snapshot?: Access & { sealed: string[] };
  active?: Access;
  pendingCopy?: { operation: string; fields: string[] };
  pendingUpgrade?: string[];
};

function today(zone: string) {
  const format = new Intl.DateTimeFormat("sv-SE", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" });
  return format.format(Date.now());
}

// State is authenticated inside the vault. Keep exact signed attempts across lost replies.
export function pairing(identity: ActiveIdentity | Applicant, session: Session, hpke: Hpke,
    current: () => void, approveKey: (passphrase: string) => Promise<CryptoKey>,
    initial: PairState | undefined, persist: (state: PairState | undefined) => Promise<void>,
    sync: (fields: string[], request?: string[]) => Promise<Verified>, guard: (tips?: string[]) => Promise<void>,
    boundary: (approval: string[]) => Promise<string | undefined>,
    calendar: () => Pick<Configuration, "zone" | "calendar"> | undefined,
    acceptPairing: (data: unknown, request: string[], approval: string[]) => Promise<string[]>) {
  const { enrollment } = identity;
  const { root } = enrollment;
  const applicant = "request" in identity ? identity : undefined;
  const peer = "commitment" in identity ? identity : undefined;
  const account = root[4];
  let state = initial;
  let actionEpoch: number | undefined;
  let epoch = 0;

  async function save(next: PairState | undefined) {
    current();
    check(actionEpoch === epoch);
    await persist(next);
    current();
    check(actionEpoch === epoch);
    state = next;
  }

  function known() {
    current();
    check(!!state);
    return state;
  }

  async function review() {
    const { request, offer, snapshot } = known();
    return { target: request[8], firstDay: snapshot?.firstDay, zone: snapshot?.configuration.zone,
      offer, fingerprint: await comparison(offer),
      exposure: "Shares current indicators, scoring, recommendations and settings." };
  }

  function action<A extends unknown[], T>(run: (...args: A) => Promise<T>) {
    return async (...args: A) => {
      current();
      check(actionEpoch === undefined);
      actionEpoch = epoch;
      try {
        const value = await run(...args);
        current();
        return structuredClone(value);
      } finally {
        actionEpoch = undefined;
      }
    };
  }

  async function serviceProof(fields: string[], challenge: string, authority?: CryptoKey) {
    check(/^[0-9a-f]{64}$/.test(challenge));
    const key = authority ?? await matchKey(identity.serviceKey, applicant ? applicant.request[10] : root[8]);
    current();
    return sign(key, encode([...prefix(fields, "pair-service"), challenge, await hash(fields)]));
  }

  async function scanned(code: string, kind: "submit" | "replace" | "finish", fields: string[]) {
    check(/^[0-9a-f]{64}$/.test(code));
    const challenge = await session.scannedPhone(code, "challenge");
    check(typeof challenge === "string");
    const proof = await serviceProof(fields, challenge);
    return dispatch(session.origin, account, async () => {
      await guard();
      current();
      check(actionEpoch === epoch);
      return session.scannedPhone(code, kind, fields, challenge, proof);
    });
  }

  async function send(fields: string[], authority?: CryptoKey) {
    check(actionEpoch === epoch);
    const membership = await sync(fields, state?.request);
    current();
    const challenge = await session.challenge(account);
    const proof = await serviceProof(fields, challenge, authority);
    const rows = await dispatch(session.origin, account, async () => {
      await guard(membership.tips);
      current();
      check(actionEpoch === epoch);
      return session.pair(account, fields, challenge, proof);
    });
    current();
    return { rows, membership };
  }

  async function read(fields?: string[], authority?: CryptoKey) {
    const saved = known();
    const { rows: result } = await send(fields ?? prefix(saved.request, peer ? "pair-inspect" : "pair-read"), authority);
    const chain = await verifyChain(root, saved, result);
    if (saved.active) check(!!chain.configuration);
    if (saved.fullGrant) check(!!chain.fullGrant);
    if (applicant && chain.fullRequest) check(!!saved.fullRequest);
    return chain;
  }

  async function refresh() {
    return activate(known(), await read());
  }

  async function activate(saved: PairState, chain: Awaited<ReturnType<typeof verifyChain>>) {
    const { approval, configuration, fullRequest, fullGrant } = chain;
    check(!!approval && !!configuration);
    const active = applicant
      ? await openConfiguration(hpke, saved.request, applicant.recipientKey, configuration.slice(10, 14))
      : saved.snapshot;
    check(!!active);
    const { firstDay, configuration: settings } = active;
    const updated = { ...saved, approval, configuration, fullRequest: fullRequest ?? saved.fullRequest,
      fullGrant, active: { firstDay, configuration: settings } };
    await save(updated);
    return { ...updated, copies: chain.copies, grant: fullGrant ?? approval, requested: !!fullRequest };
  }

  function grant(): Grant {
    const saved = known();
    check(!!applicant && !!saved.active && !!saved.approval && !!saved.configuration);
    return Object.freeze({ instanceId: root[3], accountId: account, history: root[5], generation: root[6],
      enrollment: applicant.request[8], access: saved.fullGrant ? "full" : "limited",
      firstDay: saved.active.firstDay, provisional: true });
  }

  async function upgrade(target: string, proof: string | RecoveryDocument) {
    const { request, approval, fullRequest, fullGrant, requested } = await refresh();
    check(target === request[8] && requested && !!fullRequest);
    const purpose = typeof proof === "string" ? "pair-peer-full" : "pair-recover-full";
    const pending = known().pendingUpgrade;
    if (fullGrant) {
      check(fullGrant[2] === purpose && !!pending && same(fullGrant, pending));
      await save({ ...known(), pendingUpgrade: undefined });
      return;
    }
    const key = typeof proof === "string" ? await approveKey(proof) : await recoveryAuthorization(proof, enrollment);
    const body = [...prefix(request, purpose), await hash(approval), await hash(fullRequest)];
    const attempt = pending && same(pending.slice(0, -1), body) ? pending : await signed(key, body);
    await save({ ...known(), pendingUpgrade: attempt });
    const result = await read(attempt, typeof proof === "string" ? undefined : key);
    check(!!result.fullGrant && same(result.fullGrant, attempt));
    await save({ ...known(), fullGrant: attempt, pendingUpgrade: undefined });
  }

  async function sourceRevision(request: string[], operation: string) {
    const { rows: [record, device], membership } = await send([...prefix(request, "pair-source"), operation]);
    check(record[9] === operation);
    const chain = historicalGrant(root, membership, record);
    return { revision: { record, device }, author: chain && { chain, firstDay: await boundary(chain[1]) } };
  }

  async function deliver(source: string | Revision, document?: RecoveryDocument) {
    const operation = typeof source === "string" ? source : source.record[9];
    const pending = known().pendingCopy;
    if (pending && pending.operation !== operation) throw Error("Resume pending delivery first");
    const { request, grant, active, copies } = await refresh();
    const delivery = { enrollment, request, grant, firstDay: active.firstDay };
    const authority = document && await recoveryAuthorization(document, enrollment);
    const { revision, author } = typeof source === "string" ? await sourceRevision(request, operation)
      : { revision: source, author: undefined };
    const distributor = document ?? peer;
    check(!!distributor);
    const copy = await deliverRevision(hpke, delivery, revision, distributor, author);
    if (!copy) return null;
    const previous = copies.find(item => item[9] === copy[9] && item[10] === copy[10]);
    const retry = pending && same(pending.fields.slice(0, 12), copy.slice(0, 12)) ? pending.fields : undefined;
    if (previous) {
      if (retry) check(same(previous, retry));
      if (pending) await save({ ...known(), pendingCopy: undefined });
      return previous[10];
    }
    const attempt = retry ?? copy;
    await save({ ...known(), pendingCopy: { operation, fields: attempt } });
    const result = await read(attempt, authority);
    check(result.copies.some(item => same(item, attempt)));
    await save({ ...known(), pendingCopy: undefined });
    return attempt[10];
  }

  async function receive(saved: Awaited<ReturnType<typeof refresh>>, copy: string[]) {
    const { request, approval, fullGrant, active } = saved;
    const grant = copy[9] === await hash(approval) ? approval : fullGrant;
    check(!!applicant && !!grant);
    const { rows: [record], membership } = await send([...prefix(request, "pair-record"), copy[10]]);
    const author = historicalGrant(root, membership, record);
    const intent = await openDelivery(hpke, { enrollment, request, grant, firstDay: active.firstDay },
      record, copy, applicant.recipientKey, author);
    return { operation: record[9], intent };
  }

  return {
    grant,
    // Only the authenticated local snapshot determines which step can resume.
    progress() {
      current();
      const request = applicant?.request ?? state?.request;
      return {
        instance: root[3], rootDigest: request?.[7], applicant: !!applicant, desktop: root[7],
        target: request?.[8], expires: Number(request?.[9]),
        offered: !!state, confirmed: !!state?.answer,
        response: applicant && state?.answer?.slice(),
        active: state?.active && structuredClone(state.active),
      };
    },
    receiveAll: action(async () => {
      check(!!applicant);
      const saved = await refresh(), edits = [];
      for (const copy of saved.copies) edits.push(await receive(saved, copy));
      return edits;
    }),
    // Include commits whose upload succeeded before a restart or an upgrade
    // of the client. A local edit alone is no proof of authorship or commit.
    authored: action(async (after: string) => {
      const saved = known();
      check(!!applicant && !!saved.active && !saved.fullGrant);
      const { rows } = await send([...prefix(saved.request, "pair-authored"), after]);
      check(rows.length <= 32 && rows.length % 2 === 0);
      const revisions = [];
      for (let i = 0; i < rows.length; i += 2) {
        const record = rows[i];
        check(record[7] === applicant.request[8] && /^[a-f0-9]{32}$/.test(record[9]) && record[9] > after);
        revisions.push({ record, device: rows[i + 1] });
        after = record[9];
      }
      return revisions;
    }),
    receipt: action(async (operation: string) => {
      check(!!applicant && !!known().active);
      const { rows } = await send([...prefix(known().request, "pair-receipt"), operation]);
      if (!rows.length) return;
      check(rows.length === 1 && rows[0].length === 1 && /^[0-9a-f]{64}$/.test(rows[0][0]));
      return rows[0][0];
    }),
    invalidate(excluded: string[]): PairState | undefined {
      ++epoch;
      // Preserve the local grant for an offline reader. An unfinished
      // comparison or a prepared key copy needs a fresh review.
      if (!state?.active || (peer && excluded.includes(state.request[8]))) state = undefined;
      else state = { ...state, pendingCopy: undefined, pendingUpgrade: undefined };
      return state;
    },
    canReplace: action(async (scan?: string) => {
      check(!!applicant && !state?.active);
      if (scan) {
        check(await scanned(scan, "replace", applicant.request) === true);
        return;
      }
      check(Number(applicant.request[9]) <= Date.now());
      // Check for a committed approval if the other screen received our answer.
      if (state?.answer) check(!(await read()).approval);
    }),
    invitation() {
      current();
      check(!!peer);
      return structuredClone(enrollment);
    },
    signInvitation: action(async (code: string) => {
      check(!!peer && !state && /^[0-9a-f]{64}$/.test(code));
      const key = await matchKey(peer.serviceKey, root[8]);
      return sign(key, encode(["mood-observer", "1", "qr-invite", await hash(root), code]));
    }),
    // A scanned phone has no account session or membership list. It can
    // prove possession only for its own request and the final grant read.
    scannedRequest: action(async (code: string, kind: "submit" | "finish") => {
      check(!!applicant && !state?.active);
      const { request } = applicant;
      check(kind === "submit" ? !state : !!state?.answer);
      if (kind === "submit") unexpired(request);
      const fields = kind === "submit" ? request : prefix(request, "pair-read");
      const result = await scanned(code, kind, fields);
      current();
      if (kind === "submit") {
        check(result === true);
        return;
      }
      const { rows, state: evidence } = result as { rows: string[][]; state: unknown };
      const saved = known();
      check(Array.isArray(rows) && rows.length === 3);
      const chain = await verifyChain(root, saved, rows);
      check(!!chain.approval && !!chain.configuration);
      const tips = await acceptPairing(evidence, request, chain.approval);
      await guard(tips);
      await activate(saved, chain);
    }),
    submit: action(async () => {
      check(!!applicant);
      const { request } = applicant;
      unexpired(request);
      const { rows } = await send(request);
      check(rows.length === 1 && same(rows[0], request));
      return request;
    }),
    offer: action(async (candidate: string[], settings: OfferSettings) => {
      check(!!peer && (!state || (state.active && !state.pendingCopy && !state.pendingUpgrade) ||
        (!state.active && !state.configuration && Number(state.request[9]) <= Date.now())));
      const request = [...candidate];
      // Reassign in place in the copy to preserve the serialized field order.
      const { indicators } = settings;
      const configuration = structuredClone({ ...settings, indicators: typeof indicators === "function" ? [] : indicators });
      const current = calendar();
      if (current) Object.assign(configuration, { zone: current.zone, calendar: current.calendar });
      await verifyRequest(root, request);
      unexpired(request);
      const { rows } = await send(prefix(request, "pair-inspect"));
      check(rows.length === 1 && same(rows[0], request));
      const firstDay = today(configuration.zone);
      // Use the same day for the limited history and the approved indicators.
      if (typeof indicators === "function") configuration.indicators = indicators(firstDay);
      const sealed = await sealConfiguration(hpke, request, firstDay, configuration);
      const writer = await matchKey(peer.recordKey, root[9]);
      const exchange = await createOffer(hpke, request, await hash(sealed), writer);
      await save({ request, ...exchange, snapshot: { firstDay, configuration, sealed } });
      return review();
    }),
    compare: action(async (candidate: string[]) => {
      check(!!applicant && !state?.answer);
      const { request } = applicant;
      unexpired(request);
      const offer = [...candidate];
      const expected = await inspectOffer(hpke, applicant, offer);
      await save({ request, offer, expected });
      return comparison(offer);
    }),
    answer: action(async (peerFingerprint: string) => {
      const { request, offer, expected, answer } = known();
      check(!!applicant && peerFingerprint === await comparison(offer));
      unexpired(request);
      if (answer) return answer;
      const key = await matchKey(applicant.serviceKey, request[10]);
      const response = await signed(key, await answerBody(request, offer, expected));
      await save({ ...known(), answer: response });
      return response;
    }),
    confirm: action(async (candidate: string[], applicantFingerprint: string) => {
      const { request, offer, expected } = known();
      check(!!peer && !known().answer && applicantFingerprint === await comparison(offer));
      unexpired(request);
      const answer = [...candidate];
      await approvalBody(request, offer, expected, answer);
      await save({ ...known(), answer });
    }),

    review: action(review),
    hasApproval: action(async () => {
      check(!!applicant && !!known().answer);
      return !!(await read()).approval;
    }),
    discardDeclined: action(async (target: string) => {
      const saved = known();
      check(!!peer && !saved.configuration && !saved.active && saved.request[8] === target);
      // Approval may have been signed locally before a failed dispatch.
      // Never discard a committed attempt or an unconfirmed read.
      if (saved.approval) check(!(await read()).approval);
      await save(undefined);
    }),
    retireExpiredOffer: action(async () => {
      const saved = known();
      check(!!peer && !saved.active);
      if (Number(saved.request[9]) > Date.now() && !await session.retiredOffer(account, saved.request))
        return false;
      // Resolve an uncertain commit before the service can replace this
      // request. A later restart cannot rely on its row still existing.
      if (saved.approval && (await read()).approval) return false;
      check(!saved.configuration);
      await save(undefined);
      return true;
    }),
    approve: action(async (passphrase: string) => {
      const { request, snapshot, offer, expected, answer, approval } = known();
      check(!!peer && !!snapshot && !!answer);
      const current = calendar();
      check(!current || current.calendar === snapshot.configuration.calendar && current.zone === snapshot.configuration.zone);
      const committed = await read();
      if (committed.approval) {
        check(!!approval);
        return;
      }
      unexpired(request);
      const key = await approveKey(passphrase);
      const attempt = approval ?? await signed(key, await approvalBody(request, offer, expected, answer));
      await save({ ...known(), approval: attempt });
      unexpired(request);
      check(snapshot.firstDay === today(snapshot.configuration.zone));
      check(!!(await read(attempt)).approval);
    }),
    configure: action(async () => {
      const { request, snapshot, approval, configuration } = known();
      check(!!peer && !!snapshot && !!approval);
      const committed = await read();
      check(!!committed.approval);
      if (committed.configuration) return;
      const writer = await matchKey(peer.recordKey, root[9]);
      const attempt = configuration ?? await signed(writer,
        [...prefix(request, "pair-config"), await hash(approval), ...snapshot.sealed]);
      await save({ ...known(), configuration: attempt });
      check(!!(await read(attempt)).configuration);
    }),
    refresh: action(async () => {
      const { request, active, requested, fullGrant, copies } = await refresh();
      return { ...active, target: request[8], requested, access: fullGrant ? "full" : "limited",
        receipts: copies.map(copy => copy[10]) };
    }),
    requestFull: action(async (passphrase: string) => {
      check(!!applicant);
      const { request, approval, fullRequest, fullGrant } = await refresh();
      check(!fullGrant);
      const key = await approveKey(passphrase);
      const attempt = fullRequest ?? await signed(key,
        [...prefix(request, "pair-full-request"), await hash(approval), nonce()]);
      await save({ ...known(), fullRequest: attempt });
      check(!!(await read(attempt)).fullRequest);
    }),

    upgrade: action(async (target: string, passphrase: string) => {
      check(!!peer);
      await upgrade(target, passphrase);
    }),
    recover: action(async (target: string, document: RecoveryDocument) => {
      check(!!applicant);
      await upgrade(target, structuredClone(document));
    }),
    deliver: action(async (operation: string | undefined = known().pendingCopy?.operation) => {
      check(!!peer && !!operation && /^[0-9a-f]{32}$/.test(operation));
      return deliver(operation);
    }),
    recoverCopy: action(async (revision: Revision, document: RecoveryDocument) => {
      check(!!applicant && known().fullGrant?.[2] === "pair-recover-full");
      return deliver(structuredClone(revision), structuredClone(document));
    }),
    open: action(async (receipt: string) => {
      check(!!applicant);
      const saved = await refresh();
      const copy = saved.copies.find(item => item[10] === receipt);
      check(!!copy);
      return (await receive(saved, copy)).intent;
    }),
  };
}
