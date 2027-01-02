import type { Coverage, Evidence } from "./conflicts.js";
import { serialize } from "./conflicts.js";
import { activeBreaks, assignedDay, captureAnswer, captureBreak, correctBreak, dayCorrection,
  moveBreak, pendingBreak, undoBreak } from "./offline.js";
import { dailySignal } from "./daily-signal.js";
import { activation, catalog, define, hasIndicatorGap, preferences, preset, recordChoice,
  setActivation, setPrompt, star } from "./indicators.js";
import type { Choice, Indicator, PromptChoice, RecordingMode } from "./indicators.js";
import { createIdentity } from "./identity.js";
import { recoveryAuthorization } from "./revision.js";
import type { Hpke, RecoveryDocument } from "./revision.js";
import { changeAccess } from "./device-access.js";
import type { AccessChange } from "./device-access.js";
import type { createSession } from "./session.js";
import { hasVault, recoveryVault, rememberRecovery, storeApplicant, storePending, unlockVault } from "./vault.js";
import { recovery } from "./recovery.js";
import type { Argon2id, Grant } from "./vault.js";
import type { Enrollment } from "./exchange.js";
import { hash, nonce } from "./exchange.js";
import { revokeWithRecovery } from "./revocation.js";
import type { Recovery } from "./revocation.js";
import type { Configuration } from "./delivery.js";

type Unlocked = Extract<Awaited<ReturnType<typeof unlockVault>>, { status: "active" }>;
type LocalRecords = Parameters<typeof activeBreaks>[0];
type IndicatorAction = { type: "define"; indicator: Indicator; versions: string[] } |
  { type: "activation"; mode: RecordingMode } |
  { type: "prompt"; choice: PromptChoice } |
  { type: "favorite"; key: string; favorite: boolean } | { type: "capture"; choice: Choice };

type Draft = Pick<Awaited<ReturnType<typeof createIdentity>>, "identity" | "approvalKey"> &
  { accountPart: string; contentPart: string };

// One controller per session. Reopening and staging can also work offline.
export function createEnrollment(session: ReturnType<typeof createSession>, argon: Argon2id, hpke: Hpke,
    onLock?: () => void) {
  const { origin } = session;
  const tabs = new BroadcastChannel("mood-observer:lock:" + origin);
  let draft: Draft | undefined;
  let active: ReturnType<Unlocked["connect"]> | undefined;
  let recovering: { accountId: string; cancel: () => void } | undefined;
  let epoch = 0;
  let writes = new AbortController();
  function lock(resetAccount?: string) {
    // Resetting one account does not switch accounts in another tab.
    const local = active?.accountId ?? draft?.identity.enrollment.root[4] ?? recovering?.accountId;
    if (resetAccount && local && local !== resetAccount) return;
    ++epoch;
    writes.abort();
    writes = new AbortController();
    draft = undefined;
    active = undefined;
    recovering?.cancel();
    recovering = undefined;
    onLock?.();
  }
  tabs.onmessage = ({ data }) => lock(data?.resetAccount);
  function lockTabs(resetAccount?: string) {
    lock(resetAccount);
    tabs.postMessage(resetAccount ? { resetAccount } : "lock");
  }
  const unsubscribe = session.onLock(lockTabs);

  function current(start: number, accountId: string) {
    if (start !== epoch || !session.allowsLocal(accountId)) throw Error("Enrollment locked");
  }

  // All personal writes enter here. Recheck the same unlock before each dispatch and local write.
  function authorized(accountId: string) {
    if (!active || active.accountId !== accountId || !session.allowsLocal(accountId))
      throw Error("Recording locked");
    active.available();
    const start = epoch;
    return { ...active, check: () => current(start, accountId) };
  }

  async function breakList({ restoredEdits, check, transfer, controller }: ReturnType<typeof authorized>, state: LocalRecords) {
    const archive = await restoredEdits();
    check();
    const view = activeBreaks(state, archive), status = transfer.status();
    // Direct copies can reveal a missing definition without a history summary.
    const progress = controller.progress();
    const seed = progress.applicant ? progress.active?.configuration.indicators : undefined;
    return { ...view, pending: view.pending + Number(transfer.calendarPending()), gaps: status.gaps,
      provisional: view.provisional || status.provisional || hasIndicatorGap(view.settings, seed) };
  }

  type Capture = ReturnType<typeof captureBreak>;
  type Revision = (state: LocalRecords, device: ReturnType<typeof authorized>) => Capture | Promise<Capture>;

  function record(accountId: string, edit: ReturnType<typeof captureBreak> | Revision) {
    const device = authorized(accountId);
    const { writer, check } = device;
    const { signal } = writes;
    return serialize(origin, accountId, async () => {
      check();
      const local = writer();
      // Capture uses the calendar seen at the tap. A correction must still
      // match the current event, calendar and grant under this write lock.
      const action = typeof edit === "function" ? await edit(await local.records(check), device) : edit;
      check();
      const operation = await local.stage(hpke, JSON.stringify(action), check, undefined, signal);
      check();
      return operation;
    });
  }

  return {
    lock: () => lockTabs(),
    lockPage: () => lock(),
    close() {
      lock();
      unsubscribe();
      tabs.close();
    },
    async prepare(code: string) {
      lockTabs();
      const start = epoch;
      const { instanceId, accountId } = await session.scope(code);
      if (await hasVault(origin, accountId)) throw Error("Resume the existing setup");
      const { identity, approvalKey, document } = await createIdentity(instanceId, accountId);
      current(start, accountId);
      // Ask for one of eight groups of eight hex digits in each saved secret.
      const [a, b] = crypto.getRandomValues(new Uint8Array(2));
      const accountGroup = a % 8, contentGroup = b % 8;
      draft = { identity, approvalKey,
        accountPart: document.accountCode.slice(8 * accountGroup, 8 * accountGroup + 8),
        contentPart: document.contentKey.slice(8 * contentGroup, 8 * contentGroup + 8) };
      return { document, accountGroup, contentGroup };
    },
    async confirm(accountPart: string, contentPart: string, passphrase: string, zone?: string) {
      if (!draft || accountPart !== draft.accountPart || contentPart !== draft.contentPart)
        throw Error("Check both answers in the saved document");
      const start = epoch;
      const { identity, approvalKey } = draft;
      const calendar = zone === undefined ? undefined : { zone, version: 1, calendar: nonce(16) };
      if (calendar) assignedDay(new Date(), calendar);
      await storePending(origin, identity, approvalKey, passphrase, argon,
        () => current(start, identity.enrollment.root[4]), calendar);
      if (draft?.identity === identity) draft = undefined;
    },
    async register(username: string, password: string, code: string, passphrase: string) {
      lockTabs();
      const start = epoch;
      if (password === passphrase) throw Error("Choose an account password different from your local password.");
      const { instanceId, accountId } = await session.scope(code);
      const vault = await unlockVault(origin, accountId, passphrase, argon);
      current(start, accountId);
      if (vault.status !== "pending" || vault.instanceId !== instanceId) throw Error("Wrong setup");
      await session.register(username, password, code, vault.commitment, vault.verifier);
    },
    async activate(passphrase: string) {
      lockTabs();
      const start = epoch;
      const accountId = await session.account();
      if (!accountId) throw Error("Sign in first");
      const vault = await unlockVault(origin, accountId, passphrase, argon);
      current(start, accountId);
      if (vault.status !== "pending") throw Error("Already activated");
      const activated = await vault.activate(session);
      current(start, accountId);
      active = activated.connect(session, hpke, () => current(start, accountId));
    },
    // A scan authenticates the desktop's root independently of the relay.
    // It can only create an unapproved applicant, never replace a local vault.
    async joinScanned(invitation: Enrollment, fingerprint: string, passphrase: string) {
      lockTabs();
      const start = epoch;
      const enrollment = structuredClone(invitation);
      const accountId = enrollment.root[4];
      const check = () => current(start, accountId);
      if (await hash(enrollment.root) !== fingerprint || await hasVault(origin, accountId))
        throw Error("Check the scanned invitation and local account");
      check();
      await storeApplicant(origin, enrollment, passphrase, argon, check);
    },
    async join(invitation: Enrollment, passphrase: string, options?: {
      archivePrevious: boolean; previousPassphrase?: string;
    }) {
      lockTabs();
      const start = epoch;
      const enrollment = structuredClone(invitation);
      const accountId = await session.account();
      if (!accountId || accountId !== enrollment.root[4]) throw Error("Wrong account");
      await session.checkInvitation(accountId, await hash(enrollment.root));
      const check = () => current(start, accountId);
      check();
      if (options?.archivePrevious === true)
        return recoveryVault(origin, accountId, argon, check).rejoin(enrollment, passphrase, session,
          options.previousPassphrase);
      await storeApplicant(origin, enrollment, passphrase, argon, check);
    },
    async unlock(accountId: string, passphrase: string, invitation?: Enrollment, scan?: string) {
      lockTabs();
      const start = epoch;
      const check = () => current(start, accountId);
      async function open() {
        check();
        const vault = await unlockVault(origin, accountId, passphrase, argon);
        check();
        if (vault.status !== "active") throw Error("Finish activation online");
        if (vault.retiring) throw Error("Resume device removal");
        return vault.connect(session, hpke, check);
      }
      let candidate = await open();
      // Only a new online invitation can replace an expired applicant.
      // Keep the entire renewal inside this unlock's cancellation boundary.
      if (invitation) {
        const progress = candidate.controller.progress();
        const digest = await hash(invitation.root);
        if (!progress.applicant || progress.instance !== invitation.root[3] ||
            accountId !== invitation.root[4] || progress.rootDigest !== digest)
          throw Error("Wrong invitation");
        if (!scan) await session.checkInvitation(accountId, digest);
        else if (progress.active) throw Error("Already enrolled");
        check();
        if (!progress.active && (scan || Date.now() >= progress.expires)) {
          await candidate.renew(passphrase, scan);
          candidate = await open();
        }
      }
      check();
      active = candidate;
    },
    async resetWithDevice(accountId: string, passphrase: string, password: string) {
      if (typeof passphrase !== "string" || typeof password !== "string" || !password ||
          password === passphrase || /[\ud800-\udfff]/u.test(password))
        throw Error("Choose a separate new password");
      // Start from a fresh local unlock. Do not retain it or require a working login.
      session.checkResetAccount(accountId);
      lock(accountId);
      const start = epoch;
      const check = () => {
        if (start !== epoch) throw Error("Reset interrupted");
      };
      const vault = await unlockVault(origin, accountId, passphrase, argon);
      check();
      if (vault.status !== "active") throw Error("Authorized device required");
      return vault.connect(session, hpke, check).resetPassword(passphrase, password);
    },
    pairing(accountId: string) {
      return authorized(accountId).controller;
    },
    recovery(accountId: string) {
      if (!session.allowsLocal(accountId)) throw Error("Wrong account");
      lockTabs(accountId);
      const start = epoch, check = () => current(start, accountId);
      const controller = recovery(session, hpke, accountId, check, recoveryVault(origin, accountId, argon, check));
      recovering = { accountId, cancel: controller.cancel };
      return controller;
    },
    restoredRevision(accountId: string, operation: string) {
      return authorized(accountId).restoredRevision(operation);
    },
    exportArchive(accountId: string, document: RecoveryDocument, configuration: Configuration,
        target?: string, previous?: string) {
      return authorized(accountId).exportArchive(structuredClone(document), structuredClone(configuration), target, previous);
    },
    observeConflict(accountId: string, evidence: Evidence) {
      return authorized(accountId).changes.observe(evidence);
    },
    conflict(accountId: string) {
      return authorized(accountId).changes.conflict();
    },
    resolveConflict(accountId: string, reviewed: Coverage, passphrase: string) {
      return authorized(accountId).changes.resolve(structuredClone(reviewed), passphrase);
    },
    revocations(accountId: string) {
      return authorized(accountId).changes.review();
    },
    async revoke(accountId: string, target: string, proof: string | Recovery) {
      if (typeof proof === "string" || active?.accountId === accountId)
        return authorized(accountId).changes.remove(target, structuredClone(proof));
      const start = epoch;
      return revokeWithRecovery(session, accountId, target, structuredClone(proof),
        () => current(start, accountId), (root, tips) => rememberRecovery(origin, root, tips));
    },
    retirement(accountId: string) {
      return authorized(accountId).retirement();
    },
    retire(accountId: string, secret: string, options: { discard: boolean; document?: RecoveryDocument }) {
      return authorized(accountId).retire(secret, structuredClone(options.document), options.discard);
    },
    async resumeRetirement(accountId: string, secret: string, document?: RecoveryDocument) {
      lockTabs(accountId);
      const start = epoch;
      const vault = await unlockVault(origin, accountId, secret, argon);
      current(start, accountId);
      if (vault.status !== "active" || !vault.retiring) throw Error("No device removal to resume");
      const device = vault.connect(session, hpke, () => current(start, accountId));
      await device.retire(secret, structuredClone(document), false);
    },
    async changeDeviceAccess(accountId: string, action: AccessChange, target: string,
        proof?: string | { enrollment: Enrollment; document: RecoveryDocument }) {
      if (typeof proof === "string") return authorized(accountId).approveAccess(action, target, proof);
      const start = epoch, check = () => current(start, accountId);
      if (proof === undefined) return changeAccess(session, accountId, action, target, check);
      const { enrollment, document } = structuredClone(proof);
      return changeAccess(session, accountId, action, target, check, {
        actor: "recovery", root: enrollment.root, unlock: () => recoveryAuthorization(document, enrollment),
      });
    },
    async renewPairing(accountId: string, passphrase: string) {
      const { renew, check } = authorized(accountId);
      await renew(passphrase);
      check();
      lockTabs();
    },
    save<T>(accountId: string, write: (grant: Grant) => T): T {
      return write(authorized(accountId).grant());
    },
    recordBreak(accountId: string, calendar: Parameters<typeof captureBreak>[1]) {
      const verified = authorized(accountId).transfer.calendar();
      return record(accountId, captureBreak(new Date(), verified ?? calendar));
    },
    rememberPrompt(accountId: string, day: string) {
      return authorized(accountId).rememberPrompt(day);
    },
    checkIn(accountId: string, expectedDay: string, fallback: Parameters<typeof captureBreak>[1],
        impression?: Indicator["color"]) {
      return record(accountId, async (state, device) => {
        // Freeze the same authorized view used by the live signal, including
        // recovered entries and delivery gaps, under the account write lock.
        const view = await breakList(device, state);
        const grant = device.grant(), progress = device.controller.progress();
        const calendar = device.transfer.calendar() ?? progress.active?.configuration ?? fallback;
        const time = new Date(), day = assignedDay(time, calendar);
        const today = view.answers.filter(answer => answer.day === day);
        if (day !== expectedDay || today.some(answer => answer.enrollment === grant.enrollment))
          throw Error("Check-in day changed");
        if (impression === undefined) {
          if (today.length || view.skipped.includes(day)) throw Error("Check-in day changed");
          return { day, calendar: calendar.calendar, observation: JSON.stringify({ kind: "skip" }) };
        }
        const result = dailySignal(day, { ...grant, provisional: view.provisional,
          entries: view.active.map(row => ({ ...row, indicator: row.indicator ?? preset })) });
        if (!result) throw Error("Outside the verified history grant");
        return captureAnswer(calendar.calendar, { at: time.toISOString(), zone: calendar.zone,
          enrollment: grant.enrollment, device: progress.applicant ? "Phone" : "Desktop", impression, result });
      });
    },
    changeIndicator(accountId: string, calendar: Parameters<typeof captureBreak>[1], action: IndicatorAction) {
      const device = authorized(accountId);
      const { signal } = writes;
      const time = new Date(), zone = device.transfer.calendar() ?? calendar;
      const { day, calendar: reference } = captureBreak(time, zone);
      // Re-read the same account under the write lock. An editor or a
      // capture from an old screen cannot silently replace a synced edit.
      return serialize(origin, accountId, async () => {
        device.check();
        const writer = device.writer(), state = await writer.records(device.check);
        const view = await breakList(device, state);
        const progress = device.controller.progress();
        const seed = progress.applicant ? progress.active?.configuration : undefined;
        const items = catalog(view.settings, seed?.indicators, view.active, day);
        let value: ReturnType<typeof captureBreak>, removed = false;
        if (action.type === "capture") {
          ({ value, removed } = recordChoice(items, action.choice, time, zone));
        } else {
          const change = action.type === "define" ? define(items, action.indicator, action.versions, time.getTime())
            : action.type === "activation" ? setActivation(activation(view.settings, seed?.settings), action.mode, time.getTime())
            : action.type === "prompt" ? setPrompt(preferences(view.settings, seed?.settings).prompt,
              action.choice, progress, time.getTime(), view.settings)
            : star(items, action.key, action.favorite, time.getTime());
          // A westward zone change can put today before the phone's fixed
          // boundary. Share new settings from its first eligible day.
          // Observations and earlier versions keep their original dates.
          const first = progress.active?.firstDay;
          const effective = first && first > day ? first : day;
          value = { day: effective, calendar: reference, observation: JSON.stringify({ kind: "setting", change }) };
        }
        const operation = await writer.stage(hpke, JSON.stringify(value), device.check, undefined, signal);
        device.check();
        return { operation, removed };
      });
    },
    changeZone(accountId: string, zone: string) {
      return authorized(accountId).transfer.changeZone(zone, writes.signal);
    },
    moveBreak(accountId: string, target: string, to: string) {
      return record(accountId, state => moveBreak(state, target, to));
    },
    correctBreak(accountId: string, target: string, to: string) {
      return record(accountId, (state, device) =>
        correctBreak(state, target, to, device.transfer.calendar(), device.grant()));
    },
    sendHistory(accountId: string, target: string) {
      return authorized(accountId).transfer.sendHistory(target);
    },
    requestHistory(accountId: string, target: string) {
      return authorized(accountId).transfer.requestHistory(target);
    },
    receiveHistory(accountId: string) {
      return authorized(accountId).transfer.receiveHistory(writes.signal);
    },
    undoBreak(accountId: string, target: string) {
      return record(accountId, state => undoBreak(state, target));
    },
    async localBreaks(accountId: string) {
      const device = authorized(accountId);
      const state = await device.writer().records(device.check);
      const pending = new Set(state.pendingIds);
      const view = await breakList(device, state);
      const calendar = device.transfer.calendar(), rights = device.grant();
      const active = view.active.map(row => ({
        ...row, ...dayCorrection(row, calendar, rights),
        pending: pendingBreak(row, pending),
      }));
      const answers = view.answers.map(answer => ({ ...answer, pending: pending.has(answer.operation),
        here: answer.enrollment === rights.enrollment }));
      const settings = view.settings.map(row => ({ ...row, pending: pending.has(row.operation) }));
      return { ...view, active, answers, settings, calendar };
    },
    async syncBreaks(accountId: string, distribute = true) {
      const device = authorized(accountId);
      device.grant();
      const state = await device.syncBreaks(writes.signal, distribute);
      return { ...await breakList(device, state), operations: state.records.map(edit => edit.operation) };
    },
    importBreaks(accountId: string, previousPassphrase: string, confirmed: boolean) {
      const { importBreaks, grant } = authorized(accountId);
      grant();
      return importBreaks(previousPassphrase, confirmed, writes.signal);
    },
    async stageRevision(accountId: string, intent: string, operation?: string) {
      const { writer, check, grant } = authorized(accountId);
      if (grant().firstDay) throw Error("Use recording for a paired writer");
      return writer().stage(hpke, intent, check, operation);
    },
    async pendingRevisions(accountId: string) {
      const { writer, check } = authorized(accountId);
      const operations = await writer().pending();
      check();
      return operations;
    },
    async commitRevision(accountId: string, operation: string) {
      const { writer, changes, check } = authorized(accountId);
      const { tips } = await changes.sync();
      check();
      return writer().commit(hpke, session, operation, check, tips);
    },
  };
}
