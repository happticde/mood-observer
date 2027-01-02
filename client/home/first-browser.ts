import { createEnrollment } from "../enrollment.js";
import { createSession } from "../session.js";
import { transaction } from "../storage.js";
import { hasVault, type Argon2id } from "../vault.js";
import type { Hpke } from "../revision.js";
import type { Instance } from "./probe.js";
import { invitation, phonePairing, settings } from "./phone.js";
import { desktopInvite, readScan, scannedApplicant } from "./qr.js";
import { preferences, catalog, preset, pendingPrompt } from "../indicators.js";
import type { Choice, Indicator, PromptChoice, RecordingMode } from "../indicators.js";
import { assignedDay } from "../offline.js";
import { nonce } from "../exchange.js";

type Preparation = Awaited<ReturnType<ReturnType<typeof createEnrollment>["prepare"]>>;

// Use the existing vault keys as hints only. Never persist usernames or
// open a database on a browser that has only checked the connection.
export async function localAccounts(origin: string) {
  if (!(await indexedDB.databases()).some(db => db.name === "mood-observer")) return [];
  const keys = await transaction(false, tx => tx.objectStore("vaults").getAllKeys(
    IDBKeyRange.bound([origin], [origin, []])));
  return keys.flatMap(key => Array.isArray(key) && key.length === 2 && key[0] === origin &&
    typeof key[1] === "string" && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(key[1]) ? [key[1]] : []);
}

// Keep the machine-readable document intact. Number the groups for people
// reading the downloaded copy alongside the browser.
export function recoveryFile(document: Preparation["document"]) {
  const groups = (value: string) => Object.fromEntries(
    value.match(/.{8}/g)!.map((part, index) => [index + 1, part]));
  return new Blob([JSON.stringify({
    warning: "Keep both parts private. During setup enter only the two numbered groups requested.",
    accountPurpose: "Reset your account password. This cannot unlock encrypted content.",
    accountGroups: groups(document.accountCode),
    contentPurpose: "Restore encrypted content. This cannot reset your account password.",
    contentGroups: groups(document.contentKey),
    ...document,
  }, null, 2)], { type: "application/json" });
}

export function firstBrowser(home: Instance, argon: Argon2id, hpke: Hpke, onLock: () => void, checkIdle: () => void,
    checkHome: () => Promise<boolean>) {
  let target: string | undefined;
  let interrupted = false;
  let switching = false;
  let pairing: ReturnType<typeof phonePairing> | undefined;
  let selectedHere: boolean | undefined;
  let automaticDay = "";
  let promptWarning = false;

  function check() {
    if (!interrupted) checkIdle();
    if (interrupted) throw Error("Setup interrupted");
  }

  // The controller locks tabs synchronously when starting a session change.
  // Other locks invalidate even an operation waiting on the service.
  function change<T>(start: () => T) {
    check();
    switching = true;
    try { return start(); }
    finally { switching = false; }
  }

  function match(account: string) {
    check();
    if (target && account !== target) throw Error("Different account");
  }

  function connect() {
    // A missing reply must leave a retryable edit. Locking also ends
    // the wait so the account can be unlocked locally straight away.
    const requests = new AbortController();
    const session = createSession(home.origin, check,
      () => AbortSignal.any([requests.signal, AbortSignal.timeout(30000)]));
    let reserved: string | undefined;
    const device = createEnrollment({
      ...session,
      async scope(code) {
        const scope = await session.scope(code);
        match(scope.accountId);
        if (scope.instanceId !== home.instance) throw Error("Unexpected instance");
        reserved = scope.accountId;
        return scope;
      },
      async register(...args) {
        check();
        await session.register(...args);
        check();
        target = reserved;
      },
      async account() {
        const id = await session.account();
        if (id) match(id);
        return id;
      },
      async activate(account, enrollment, commitment) {
        match(account);
        if (enrollment.root[3] !== home.instance) throw Error("Unexpected instance");
        await session.activate(account, enrollment, commitment);
        check();
        target = account;
      },
    }, argon, hpke, () => {
      if (switching) return;
      interrupted = true;
      requests.abort();
      target = undefined;
      pairing = undefined;
      selectedHere = undefined;
      automaticDay = "";
      promptWarning = false;
      onLock();
    });
    return { session, device };
  }
  let connection = connect();

  async function atHome() {
    if (!await checkHome()) throw Error("Check home connection");
    check();
  }

  async function history() {
    check();
    if (!target) throw Error("History locked");
    const account = target;
    const { device } = connection;
    const grant = device.save(account, grant => {
      if (grant.instanceId !== home.instance || grant.accountId !== account)
        throw Error("Unexpected account");
      return grant;
    });
    const progress = device.pairing(account).progress();
    const configuration = progress.applicant ? progress.active?.configuration : settings;
    if (!configuration || (grant.access === "limited" && (!grant.firstDay || grant.firstDay !== progress.active?.firstDay)))
      throw Error("Missing verified configuration");
    const { active, pending, provisional, conflicts, settings: changes, calendar, skipped, answers } = await device.localBreaks(account);
    check();
    const day = assignedDay(new Date(), calendar ?? configuration);
    const choices = (date: string) => catalog(changes, configuration.indicators, active, date);
    const indicators = choices(day);
    const names = indicators.length ? indicators.map(item => item.name) : [preset.name];
    const { recording, prompt } = preferences(changes, configuration.settings);
    const choice: PromptChoice = prompt.target === progress.desktop ? "desktop"
      : progress.active && prompt.target === progress.target ? "phone" : "off";
    const here = choice !== "off" && prompt.target === grant.enrollment;
    const peer = progress.applicant ? progress.desktop : progress.target;
    const request = progress.active && peer && pendingPrompt(changes, prompt, peer);
    const handover = request ? { peer: progress.applicant ? "Desktop" : "Phone",
      toPeer: prompt.target === peer, local: request.pending } : undefined;
    const decided = skipped.includes(day) || answers.some(answer => answer.day === day);
    // Opening the browser and selecting this device are the only triggers.
    // Saving, signing in and refreshing the day do not reopen the question.
    if (!here || decided || (grant.access === "limited" && (!grant.firstDay || day < grant.firstDay))) {
      automaticDay = "";
      promptWarning = false;
    } else if (!selectedHere) {
      try {
        const first = await device.rememberPrompt(account, day);
        automaticDay = first || selectedHere === false ? day : "";
        promptWarning = false;
      } catch {
        // A failed local marker must not lock the user out of quick capture.
        check();
        automaticDay = "";
        promptWarning = true;
      }
      check();
    } else if (automaticDay !== day) automaticDay = "";
    selectedHere = here;
    return { account, pending, provisional, skipped, answers, access: grant.access, firstDay: grant.firstDay,
      indicatorsFor: (date: string) => date === day ? indicators : choices(date),
      activation: recording.mode, prompt: choice, automaticDay, promptWarning, handover, conflict: conflicts.length > 0,
      configuration: { ...configuration, zone: calendar?.zone ?? configuration.zone,
        calendar: calendar?.calendar ?? configuration.calendar, indicators: names },
      canChangeZone: !progress.applicant && (!progress.offered || !!progress.active),
      paired: !!progress.active,
      connected: !!pairing && !!progress.active,
      entries: active.map(entry => {
        const { operation, recovered, at, day, zone, pending, indicator, otherMeanings, correction, restricted } = entry;
        const recorded = entry.kind === "move" && at && zone
          ? assignedDay(new Date(at), { zone, calendar: entry.calendar }) : day;
        return { operation, recovered, at, day, zone, recorded, pending, indicator: indicator ?? preset,
          otherMeanings, correction, restricted };
      }) };
  }

  return {
    close: () => connection.device.close(),
    lock: () => connection.device.lock(),
    async invitePhone() {
      await atHome();
      if (!target || !pairing) throw Error("Sign in first");
      return desktopInvite(connection.session, connection.device, target);
    },
    async scan(fragment: string) {
      await atHome();
      const { session, device } = connection;
      const scan = await readScan(session, home.instance, fragment);
      const account = scan.invitation.root[4];
      match(account);
      async function join(passphrase: string) {
        await atHome();
        const existing = await hasVault(home.origin, account);
        if (!existing) await change(() => device.joinScanned(scan.invitation, scan.fingerprint, passphrase));
        await change(() => device.unlock(account, passphrase, existing ? scan.invitation : undefined, scan.code));
        const progress = device.pairing(account).progress();
        if (!progress.applicant || progress.rootDigest !== scan.fingerprint || progress.active)
          throw Error("Already enrolled or different history");
        check();
        target = account;
        return scannedApplicant(session, device.pairing(account), scan.code, account);
      }
      return { join, cancel: scan.cancel };
    },
    async signInForSync(account: string, username: string, password: string) {
      check();
      if (!target || account !== target || !username || !password) throw Error("Check the unlocked account");
      const { session, device } = connection;
      const progress = device.pairing(account).progress();
      if (!progress.active || progress.instance !== home.instance || !progress.rootDigest)
        throw Error("Expected an active pairing");
      pairing = undefined;
      await atHome();
      await session.signInForSync(account, progress.rootDigest, username, password);
      check();
      pairing = phonePairing(session, device, account);
    },
    async connectPhone(username: string, password: string, passphrase: string, selected: string, code: string) {
      if (!username || !password || !passphrase || password === passphrase || (!selected && !code))
        throw Error("Separate credentials required");
      await atHome();
      const { session, device } = connection;
      try {
        await change(() => session.login(username, password));
        const account = await session.account();
        if (!account || (selected && account !== selected)) throw Error("Different account");
        match(account);
        const invite = code ? await invitation(session, account, home.instance, code) : undefined;
        const existing = invite && await hasVault(home.origin, account);
        if (invite && !existing) await change(() => device.join(invite, passphrase));
        await change(() => device.unlock(account, passphrase, existing ? invite : undefined));
        const progress = device.pairing(account).progress();
        if (progress.instance !== home.instance || (code && !progress.applicant)) throw Error("Unexpected device");
        // A local grant can still be read offline after the account starts
        // a new history. Never present it as connected to that history.
        if (!invite && progress.rootDigest) await session.checkInvitation(account, progress.rootDigest);
        check();
        target = account;
        pairing = phonePairing(session, device, account);
        const view = await pairing.resume(code);
        check();
        return { account, view };
      } catch (error) {
        if (!interrupted) {
          change(device.close);
          target = pairing = undefined;
          connection = connect();
        }
        throw error;
      }
    },
    pairing() {
      check();
      if (!pairing) throw Error("Sign in first");
      return pairing;
    },
    async transfer() {
      await atHome();
      if (!pairing) throw Error("Sign in first");
      await pairing.transfer();
    },
    async sync() {
      await atHome();
      const { device } = connection;
      if (!target || !pairing || !device.pairing(target).progress().active) throw Error("Sign in first");
      await device.syncBreaks(target);
      check();
    },
    async prepare(code: string) {
      await atHome();
      const draft = await change(() => connection.device.prepare(code));
      check();
      target = draft.document.root[4];
      return draft;
    },
    confirm: (code: string, key: string, passphrase: string, zone: string) =>
      connection.device.confirm(code, key, passphrase, zone),
    async finish(username: string, password: string, passphrase: string, invitation?: string) {
      if (!username || !password || !passphrase || password === passphrase || invitation === "")
        throw Error("Separate credentials required");
      await atHome();
      const { session, device } = connection;
      try {
        if (invitation !== undefined)
          await change(() => device.register(username, password, invitation, passphrase));
        await change(() => session.login(username, password));
        await change(() => device.activate(passphrase));
        // Activation has committed. A failed first read now needs local unlock,
        // even on a fresh page that had no account hints when it opened.
        check();
        if (!target) throw Error("Missing activated account");
        return target;
      } catch (error) {
        // A valid sign-in can still be for the wrong account. Discard its
        // session before retrying. Keep the checked account and pending vault.
        if (!interrupted) {
          change(device.close);
          connection = connect();
        }
        throw error;
      }
    },
    async unlock(account: string, passphrase: string) {
      const { device } = connection;
      try {
        await change(() => device.unlock(account, passphrase));
        check();
        target = account;
        return await history();
      } catch (error) {
        // A valid vault can still have a foreign or unreadable record.
        if (!interrupted) change(device.lockPage);
        target = undefined;
        throw error;
      }
    },
    history,
    async checkIn(day: string, impression?: Indicator["color"]) {
      check();
      if (!target) throw Error("History locked");
      await connection.device.checkIn(target, day, settings, impression);
      check();
    },
    async configure(indicator: Indicator, versions: string[]) {
      check();
      if (!target || (!indicator.id && versions.length) || (indicator.id && !versions.length))
        throw Error("Invalid indicator edit");
      await connection.device.changeIndicator(target, settings, { type: "define",
        indicator: { ...indicator, id: indicator.id || nonce(16) }, versions: [...versions] });
      check();
    },
    async favorite(key: string, favorite: boolean) {
      check();
      if (!target) throw Error("History locked");
      await connection.device.changeIndicator(target, settings, { type: "favorite", key, favorite });
      check();
    },
    async setActivation(mode: RecordingMode) {
      check();
      if (!target) throw Error("History locked");
      await connection.device.changeIndicator(target, settings, { type: "activation", mode });
      check();
    },
    async setPrompt(choice: PromptChoice) {
      check();
      if (!target) throw Error("History locked");
      await connection.device.changeIndicator(target, settings, { type: "prompt", choice });
      check();
    },
    async changeZone(zone: string) {
      check();
      if (!target) throw Error("History locked");
      await connection.device.changeZone(target, zone);
      check();
    },
    async correct(operation: string, day: string) {
      check();
      if (!target) throw Error("History locked");
      await connection.device.correctBreak(target, operation, day);
      check();
    },
    async undo(operation: string) {
      check();
      if (!target) throw Error("History locked");
      await connection.device.undoBreak(target, operation);
      check();
    },
    async save(choice?: Choice) {
      check();
      if (!target) throw Error("History locked");
      const { device } = connection;
      let removed = false;
      if (choice) ({ removed } = await device.changeIndicator(target, settings, { type: "capture", choice }));
      else await device.recordBreak(target, settings);
      check();
      return removed;
    },
  };
}
