<script lang="ts">
  import { onMount, tick } from "svelte";
  import { firstBrowser, localAccounts, recoveryFile } from "../../first-browser";
  import type { Choice, Indicator } from "../../../indicators";
  import { assignedDay } from "../../../offline";
  import AppHeader from "./AppHeader.svelte";
  import Lake from "./Lake.svelte";
  import Indicators from "./Indicators.svelte";
  import IndicatorSettings from "./IndicatorSettings.svelte";
  import LocalHistory from "./LocalHistory.svelte";
  import DailySignal from "./DailySignal.svelte";
  import PhonePairing from "./PhonePairing.svelte";
  import QrPairing from "./QrPairing.svelte";
  import type { Instance } from "../../probe";
  import { argon, hpke } from "../../providers";

  let { home, checkHome, scan = $bindable() }: {
    home: Instance; checkHome: () => Promise<boolean>; scan: string;
  } = $props();
  type Browser = ReturnType<typeof firstBrowser>;
  type Step = "opening" | "invite" | "document" | "check" | "finish" | "active" | "locked" | "pair";
  const steps = ["invite", "document", "check", "finish"];
  let browser = $state.raw<Browser>()!;
  let step = $state<Step>("opening");
  let busy = $state(false);
  let failure = $state("");
  let result = $state("");
  let accounts = $state<string[]>([]);
  let account = $state("");
  let selected = $state("");
  let forSync = $state(false);
  let fragment = $state("");
  type History = Awaited<ReturnType<Browser["history"]>>;
  let history = $state.raw<History>();
  const accountDay = () => history ? assignedDay(new Date(), history.configuration) : "";
  let day = $derived(accountDay());
  // Signing in temporarily hides the recording page. Keep a manual question
  // open through that transition and a same-day decision from the other device.
  let manualDay = $state("");
  const automatic = $derived(!!day && history?.automaticDay === day && manualDay !== day);
  $effect(() => {
    if (history && manualDay && day !== manualDay) manualDay = "";
  });
  const indicators = $derived(history?.indicatorsFor(day) ?? []);
  let header: ReturnType<typeof AppHeader>;
  let syncDialog = $state<HTMLDialogElement>();
  let picker = $state<ReturnType<typeof Indicators>>();
  let settingsOpen = $state(false);
  let managing = $state(false);
  const repeats = $derived.by(() => {
    const counts = new Map<string, number>();
    for (const entry of history?.entries ?? []) {
      if (entry.day !== day || entry.indicator.mode !== "event") continue;
      const id = entry.indicator.id;
      counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    return counts;
  });

  function settings(open: boolean) {
    settingsOpen = open;
    managing = false;
    if (open) result = "";
  }

  const localZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const zones = [...new Set(["UTC", localZone, ...Intl.supportedValuesOf("timeZone")])];
  let setupZone = $state(localZone);
  let newZone = $derived(history?.configuration.zone ?? "");
  let generation = 0;
  let invitation = $state("");
  let username = $state("");
  let password = $state("");
  let passphrase = $state("");
  let code = $state("");
  let key = $state("");
  let groups = $state([0, 0]);
  let requested = $state(false);
  let resuming = $state(false);
  let copy: Blob | undefined;
  let title: HTMLHeadingElement;
  let timer: number;
  let deadline = 0;

  function clearSecrets() {
    invitation = password = passphrase = code = key = "";
    copy = undefined;
    requested = false;
  }

  function locked() {
    if (settingsOpen) header.close();
    generation++;
    window.clearTimeout(timer);
    deadline = 0;
    clearSecrets();
    fragment = "";
    username = result = failure = "";
    manualDay = "";
    history = undefined;
    account = accounts.length === 1 ? accounts[0] : "";
    resuming = false;
    step = "locked";
  }

  function accountLabel(id: string) {
    const short = id.slice(0, 8);
    return accounts.some(other => other !== id && other.startsWith(short)) ? id : short;
  }

  // Start without any online session, even after a failed sign-in or an
  // account switch. close() also clears the form and the previous view.
  function restart() {
    browser.close();
    browser = firstBrowser(home, argon, hpke, locked, checkIdle, checkHome);
  }

  function checkIdle() {
    if (deadline && Date.now() >= deadline) browser.lock();
  }

  function startDeadline() {
    window.clearTimeout(timer);
    deadline = Date.now() + 300000;
    timer = window.setTimeout(() => browser.lock(), 300000);
  }

  function activity() {
    checkIdle();
    if (step === "opening" || (step === "locked" && !passphrase) || (step === "invite" && !invitation)) return;
    startDeadline();
  }

  // Keep selections and the signal on the same account day across midnight and sleep.
  function refresh() {
    checkIdle();
    const current = accountDay();
    if (current !== day) day = current;
  }

  onMount(() => {
    browser = firstBrowser(home, argon, hpke, locked, checkIdle, checkHome);
    const clock = window.setInterval(() => { if (history) refresh(); }, 1000);
    void localAccounts(home.origin).then(ids => {
      accounts = ids;
      if (step !== "opening") return;
      if (ids.length) locked();
      else step = "invite";
    }).catch(() => {
      locked();
      failure = "Could not read local accounts. Check browser storage and reopen.";
    });
    const hide = () => browser.close();
    window.addEventListener("pagehide", hide);
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("keydown", activity);
    window.addEventListener("input", activity);
    window.addEventListener("pointerdown", activity);
    return () => {
      window.removeEventListener("pagehide", hide);
      document.removeEventListener("visibilitychange", refresh);
      window.clearInterval(clock);
      window.removeEventListener("keydown", activity);
      window.removeEventListener("input", activity);
      window.removeEventListener("pointerdown", activity);
      browser.close();
    };
  });

  async function go(to: Step) {
    step = to;
    result = failure = "";
    await tick();
    if (!automatic) title?.focus();
  }

  async function run(action: () => Promise<void>, problem: string) {
    checkIdle();
    if (busy || step === "locked") return;
    busy = true;
    failure = result = "";
    try { await action(); }
    catch {
      if (!isLocked()) failure = problem;
    } finally { busy = false; }
  }

  // An asynchronous step can be interrupted by another tab or page lock.
  function isLocked() {
    return step === "locked";
  }

  function begin() {
    return run(async () => {
      const draft = await browser.prepare(invitation.trim());
      setupZone = localZone;
      copy = recoveryFile(draft.document);
      groups = [draft.accountGroup + 1, draft.contentGroup + 1];
      await go("document");
    }, "Invitation unavailable. Check your home connection and unused invitation, or continue an existing setup.");
  }

  function download() {
    checkIdle();
    if (!copy) return;
    const link = document.createElement("a");
    link.download = "mood-observer-recovery.json";
    link.href = URL.createObjectURL(copy);
    try {
      link.click();
      requested = true;
    } finally {
      window.setTimeout(() => URL.revokeObjectURL(link.href), 0);
    }
  }

  function verify() {
    if (!/^[a-f0-9]{8}$/i.test(code) || !/^[a-f0-9]{8}$/i.test(key)) {
      failure = "Enter eight characters from each group.";
      return;
    }
    if (passphrase.length < 15 || passphrase.length > 1024) {
      failure = "Choose a local password of 15 to 1024 characters.";
      return;
    }
    return run(async () => {
      await browser.confirm(code.toLowerCase(), key.toLowerCase(), passphrase, setupZone);
      if (isLocked()) return;
      code = key = "";
      await go("finish");
    }, "Could not verify and protect this setup. Check both groups and local storage, then retry.");
  }

  function finish(register: boolean) {
    if (!username.trim() || !password || !passphrase || (register && !invitation.trim())) {
      failure = register ? "Enter the same invitation, a username, an account password and your local password."
        : "Enter your username, account password and local password.";
      return;
    }
    if (password && password === passphrase) {
      failure = "Choose an account password different from your local password. Your local password stays on this device.";
      return;
    }
    return run(async () => {
      const promise = browser.finish(username.trim(), password, passphrase, register ? invitation.trim() : undefined);
      clearSecrets();
      const view = await promise;
      checkIdle();
      if (isLocked()) return;
      if (!accounts.includes(view.account)) accounts.push(view.account);
      history = view;
      username = "";
      await go("active");
    }, "Setup not confirmed. At home, try signing in to finish. If the account was not created, retry with the same invitation.");
  }

  async function unlock() {
    checkIdle();
    if (busy || !account || !passphrase) return;
    const id = account, secret = passphrase;
    restart();
    startDeadline();
    account = id;
    const start = generation;
    busy = true;
    try {
      const view = await browser.unlock(id, secret);
      checkIdle();
      if (start !== generation) return;
      history = view;
      await go("active");
    } catch {
      checkIdle();
      if (start === generation)
        failure = "Unlock failed. Check the account and local password. Unfinished setup needs the home server.";
    } finally { busy = false; }
  }

  async function write(action: () => Promise<boolean | void>, message: string, kind: "entry" | "setting" | "zone" = "entry") {
    checkIdle();
    if (busy || isLocked()) return false;
    if (step !== "active" || !history) {
      result = "Nothing saved or queued. Finish setup and unlock this browser first.";
      return false;
    }
    result = failure = "";
    busy = true;
    let committed = false;
    try {
      const removed = await action();
      committed = true;
      const view = await browser.history();
      checkIdle();
      if (isLocked()) return false;
      history = view;
      result = kind === "zone" ? message : (removed ? "Daily selection removed locally." : message) + " Pending sync.";
      return true;
    } catch (error) {
      checkIdle();
      if (isLocked()) return false;
      if (committed) {
        browser.lock();
        failure = "Saved locally, but the list could not be refreshed. Unlock to check before recording again.";
      } else if (error instanceof Error && error.message === "Outside the verified history grant") {
        failure = "This day is outside your access. Request earlier history or use a browser with full history.";
      } else if (error instanceof Error && error.message === "Check-in day changed") {
        failure = "The day or check-in has changed. Reopen to check before trying again.";
      } else {
        failure = error instanceof DOMException && error.name === "QuotaExceededError"
          ? "Storage full. Free space without clearing this site's data."
          : kind === "setting" ? "Change not saved. Check the indicator and local storage. Sync to review newer edits."
          : kind === "zone" ? "Time zone not saved. Check local storage and reopen this browser."
          : "Save failed. Check browser storage and try again.";
      }
      return false;
    } finally { busy = false; }
  }

  function save(choice?: Choice) {
    return write(() => browser.save(choice), (choice?.name ?? "Short break") + " saved locally.");
  }

  async function checkIn(date: string, impression?: Indicator["color"]) {
    const message = impression ? "Check-in saved for " : "Check-in skipped for ";
    const fromPrompt = automatic;
    if (await write(() => browser.checkIn(date, impression), message + date + ".")) {
      manualDay = "";
      if (fromPrompt) {
        await tick();
        document.getElementById("signal")?.scrollIntoView({ block: "center" });
      }
    }
  }

  function pair(id = "", sync = false) {
    checkIdle();
    if (busy) return;
    syncDialog?.close();
    if (sync) {
      if (step !== "active" || !history?.paired || history.account !== id) return;
      // Hide the list during sign-in without closing the unlocked browser.
      history = undefined;
      fragment = "";
    } else restart();
    if (settingsOpen) header.close();
    selected = id;
    forSync = sync;
    startDeadline();
    void go("pair");
  }

  // A camera may navigate a new tab or change the hash of an open one.
  // Never reuse a previous tab's sign-in for the applicant.
  $effect(() => {
    if (!scan || step === "opening" || busy) return;
    const link = scan;
    scan = "";
    pair();
    fragment = link;
  });

  function remember(id: string) {
    if (step === "pair" && !accounts.includes(id)) accounts.push(id);
  }

  async function paired(message = "") {
    const view = await browser.history();
    checkIdle();
    if (step !== "pair") return;
    history = view;
    await go("active");
    if (!isLocked()) result = message;
  }

  function transfer(action: "sync" | "history") {
    syncDialog?.close();
    return run(async () => {
      try {
        if (action === "sync") await browser.sync();
        else await browser.transfer();
      } finally {
        // A later delivery failure cannot undo an earlier commit.
        if (!isLocked()) {
          try {
            const view = await browser.history();
            checkIdle();
            if (!isLocked()) history = view;
          } catch {
            if (!isLocked()) {
              browser.lock();
              failure = "Delivery interrupted. Unlock locally to check your list.";
            }
          }
        }
      }
      if (isLocked()) return;
      if (action === "sync") {
        result = history?.conflict ? "An entry changed elsewhere. A pending edit needs review."
          : history?.pending ? "Some edits are still pending. Try syncing again."
          : "Home server confirmed. Other devices can sync when they connect.";
      } else {
        result = history?.access === "limited"
          ? "History checked. Local edits stay pending." : "History sent within the phone's access.";
      }
    }, action === "sync" ? "Sync unconfirmed. Check your home connection and retry. If your session expired, sign in again."
      : "Delivery unconfirmed. Reconnect at home and retry.");
  }
</script>

{#snippet feedback()}
  {#if busy}<p role="status">Working…</p>{/if}
  {#if failure}<p id="setup-error" role="alert">{failure}</p>{/if}
  <p id="save-result" role="status">{result}</p>
  {#if step === "active" && history?.handover}
    <p id="prompt-handover" role="status">
      {#if history.handover.toPeer}
        {history.handover.peer} may not ask yet. Sync both devices at home.
      {:else}
        {history.prompt === "off" ? "Prompts are off here." : "Prompts are on here."}
        {history.handover.peer} may still ask until it syncs at home.
        {history.handover.local ? "Sync here first." : ""}
      {/if}
    </p>
  {/if}
{/snippet}
<AppHeader bind:this={header} pending={history?.pending} lock={history ? () => browser.lock() : undefined}
  openSync={() => syncDialog?.showModal()} onSettings={settings} {managing}>
  {#if history}
    {#if settingsOpen}<div class="settings-feedback">{@render feedback()}</div>{/if}
    <IndicatorSettings items={indicators} activation={history.activation} prompt={history.prompt} paired={history.paired}
      {busy} bind:managing favorites={() => { header.close(); picker?.editFavorites(); }}
      clearFeedback={() => { result = failure = ""; }}
      changeMode={mode => write(() => browser.setActivation(mode), "Recording preference saved locally.", "setting")}
      changePrompt={choice => write(() => browser.setPrompt(choice), "Daily check-in preference saved locally.", "setting")}
      configure={(item, versions) => write(() => browser.configure(item, versions), "Indicator saved locally.", "setting")}>
      {#if history.canChangeZone}
        <details>
          <summary>Account time zone · <span id="current-zone">{history.configuration.zone}</span></summary>
          <p>New entries use this zone. Existing dates and the phone’s history access stay the same.</p>
          <label for="zone">New time zone</label>
          <select id="zone" disabled={busy} bind:value={newZone}>
            {#each zones as zone}<option>{zone}</option>{/each}
          </select>
          <button id="apply-zone" class="secondary" disabled={busy || !newZone || newZone === history.configuration.zone}
            onclick={() => write(() => browser.changeZone(newZone),
              "Time zone saved locally. Sync both devices to share it.", "zone")}>Change time zone</button>
        </details>
      {/if}
    </IndicatorSettings>
  {/if}
</AppHeader>

<article class={{ setup: step !== "active" }} aria-labelledby="setup-title">
  <div class="hero">
    <Lake />
    <h1 id="setup-title" bind:this={title} tabindex="-1">
      {#if step === "active"}Today
      {:else if step === "locked"}Unlock
      {:else if step === "pair"}{forSync ? "Home sync" : "Connect"}
      {:else}Setup{/if}
    </h1>
    {#if day}
      <time datetime={day}>{new Date(day).toLocaleDateString(undefined,
        { weekday: "long", month: "long", day: "numeric", timeZone: "UTC" })}</time>
    {/if}
  </div>
  <div class={{ step: step !== "active" }}>
    {#if steps.includes(step) && !resuming}
      <ol aria-label="First browser setup">
        {#each ["Invitation", "Save", "Check", "Access"] as label, i}
          <li aria-current={steps[i] === step ? "step" : undefined}>
            {steps.indexOf(step) > i ? "✓" : i + 1} {label}
          </li>
        {/each}
      </ol>
    {/if}
    {#if step !== "active"}
      <h2>
        {#if step === "opening"}Opening local storage…
        {:else if step === "invite"}Set up your first browser
        {:else if step === "document"}Save your recovery document
        {:else if step === "check"}Check your saved copy
        {:else if step === "finish"}{resuming ? "Continue setup at home" : "Both parts checked locally"}
        {:else if step === "locked"}Browser locked
        {:else if step === "pair"}{fragment ? "Pair this phone" : forSync ? "Sync at home" : "Pair a phone"}
        {/if}
      </h2>
    {/if}
    {#if step === "invite"}
      <p>Use a test invitation and synthetic data only. To start over after an interrupted check, discard the unverified copy and save a new one.</p>
      <label for="invitation">Single-use invitation</label>
      <input id="invitation" type="password" autocomplete="off" disabled={busy} bind:value={invitation} />
      <div class="actions">
        <button id="begin" disabled={busy} onclick={begin}>Check invitation</button>
        <button id="join-phone" class="secondary" disabled={busy} onclick={() => pair()}>Join on this phone</button>
        <button id="continue" class="secondary" disabled={busy}
          onclick={() => { resuming = true; void go("finish"); }}>Continue verified setup</button>
        {#if accounts.length}
          <button class="secondary" disabled={busy} onclick={() => browser.lock()}>Back to local unlock</button>
        {/if}
      </div>
    {:else if step === "pair" && fragment}
      {#key browser}
        <QrPairing {browser} {fragment} {checkIdle} {remember} finish={paired} />
      {/key}
    {:else if step === "pair"}
      <PhonePairing {browser} {selected} {forSync} {checkIdle} {remember} finish={paired} />
    {:else if step === "document"}
      <p>Keep this file somewhere safe outside this browser. Anyone with the file has both secrets.</p>
      <dl>
        <dt>Account code</dt><dd>Reset your account password. This does not open your history.</dd>
        <dt>Content key</dt><dd>Restore your encrypted content. This cannot reset your account password.</dd>
      </dl>
      <div class="actions">
        <button id="download" disabled={busy} onclick={download}>Download document</button>
        <button id="kept" class="secondary" disabled={!requested || busy}
          onclick={() => { copy = undefined; void go("check"); }}>Check saved copy</button>
      </div>
    {:else if step === "check"}
      <p>Find each numbered group in your downloaded file. Both answers are checked here, even offline.</p>
      <label for="account-part">Account code · group {groups[0]} in accountGroups</label>
      <input id="account-part" type="password" data-group={groups[0]} autocomplete="off" disabled={busy} bind:value={code} />
      <label for="content-part">Content key · group {groups[1]} in contentGroups</label>
      <input id="content-part" type="password" data-group={groups[1]} autocomplete="off" disabled={busy} bind:value={key} />
      <label for="setup-zone">Account time zone</label>
      <select id="setup-zone" disabled={busy} bind:value={setupZone}>
        {#each zones as zone}<option>{zone}</option>{/each}
      </select>
      <small>All devices use this zone to assign entries to days. You can change it later on this browser.</small>
    {:else if step === "finish"}
      <p>Finish at home to give this browser full history. Registration uses the invitation once. If a reply was lost, try signing in first.</p>
      {#if resuming}
        <p>You need a copy already checked on this browser. If you stopped before that check, start again with your invitation.</p>
        <button id="back" class="secondary" disabled={busy}
          onclick={() => { clearSecrets(); username = ""; resuming = false; void go("invite"); }}>Back to invitation</button>
      {/if}
      <label for="username">Account username</label>
      <input id="username" autocomplete="off" autocapitalize="none" spellcheck="false" disabled={busy} bind:value={username} />
      <label for="password">Account password</label>
      <input id="password" type="password" autocomplete="off" disabled={busy} bind:value={password} />
      <small>For registration, use at least six characters with upper and lower case, a number and a symbol.</small>
      <label for="invitation">Same invitation · only for registration</label>
      <input id="invitation" type="password" autocomplete="off" disabled={busy} bind:value={invitation} />
    {:else if step === "active" && history}
      <div class="feedback">
        {#if !settingsOpen}{@render feedback()}{/if}
      </div>
      {#if history.promptWarning}
        <p id="prompt-warning" role="status">Could not save today’s prompt status. Check browser storage. You can still check in manually.</p>
      {/if}
      <div class="journal">
        <DailySignal {history} {day} {busy} {checkIn} asking={manualDay === day || automatic}
          ask={() => { refresh(); manualDay = day; result = failure = ""; }}
          dismiss={() => { refresh(); manualDay = ""; }} />
        <div class="capture">
          <Indicators bind:this={picker} items={indicators} activation={history.activation} {repeats}
            {busy} record={save} clearResult={() => { result = ""; }}
            favorite={(id, value) => write(() => browser.favorite(id, value), "Favorite saved locally.", "setting")} />
        </div>
        <div class="history">
          <LocalHistory {history} today={day} {busy} undo={id => write(() => browser.undo(id), "Event undone locally.")}
            move={(id, day) => write(() => browser.correct(id, day), "Event moved to " + day + " locally.")} />
        </div>
      </div>
      <dialog id="sync-actions" bind:this={syncDialog} aria-labelledby="sync-title">
        <div class="sync-heading">
          <h2 id="sync-title">Home sync</h2>
          <button id="close-sync" class="secondary" onclick={() => syncDialog?.close()}>Close</button>
        </div>
        <strong>{history.pending ? history.pending + (history.pending === 1 ? " change pending" : " changes pending")
          : "No pending changes"}</strong>
        <p>Changes saved here stay pending until the home server confirms them.
          Your other devices can sync entries within their access.</p>
        <p>Local account {accountLabel(history.account)} · {history.access === "limited"
          ? "Limited from " + history.firstDay : "Full history"}</p>
        {#if history.connected}
          <div class="actions">
            <button id="sync" disabled={busy} onclick={() => transfer("sync")}>Sync now</button>
            <button id="reconnect" class="secondary" disabled={busy}
              onclick={() => pair(history?.account, true)}>Sign in again</button>
          </div>
          {#if history.access === "limited"}
            <button id="receive-history" class="secondary" disabled={busy}
              onclick={() => transfer("history")}>Check for history</button>
          {:else}
            <p>Upload pending desktop changes and send only eligible history to the approved phone.</p>
            <button id="send-history" class="secondary" disabled={busy}
              onclick={() => transfer("history")}>Send eligible history</button>
          {/if}
        {:else}
          <button id="pair-local" class={{ secondary: !history.paired }} disabled={busy}
            onclick={() => pair(history?.account, history?.paired)}>
            {history.paired ? "Sign in to sync" : "Pair a phone or resume delivery"}
          </button>
        {/if}
      </dialog>
    {:else if step === "locked"}
      {#if accounts.length}
        <p>Use your local password, even when the home server is offline.</p>
        <label for="account">Local account</label>
        <select id="account" bind:value={account} disabled={busy} onchange={() => { passphrase = failure = ""; }}>
          {#if accounts.length > 1}<option value="">Choose an account</option>{/if}
          {#each accounts as id}
            <option value={id}>{accountLabel(id)}</option>
          {/each}
        </select>
        <label for="passphrase">Local password</label>
        <input id="passphrase" type="password" autocomplete="off" disabled={busy} bind:value={passphrase}
          onkeydown={event => { if (event.key === "Enter") void unlock(); }} />
        <button id="unlock" disabled={busy || !account || !passphrase} onclick={unlock}>Unlock locally</button>
        <button id="pair-local" class="secondary" disabled={busy || !account} onclick={() => pair(account)}>Resume pairing at home</button>
      {/if}
      <div class="actions">
        <button id="join-phone" class="secondary" disabled={busy} onclick={() => pair()}>Join on this phone</button>
        <button id="setup" class="secondary" disabled={busy} onclick={() => { restart(); void go("invite"); }}>
          Start or continue setup
        </button>
      </div>
    {/if}
    {#if step === "check" || step === "finish"}
      <label for="passphrase">Local password</label>
      <input id="passphrase" type="password" autocomplete="off" disabled={busy} bind:value={passphrase}
        aria-describedby="local-password-hint" />
      <small id="local-password-hint">{step === "check"
        ? "Choose 15 to 1024 characters to unlock Mood Observer in this browser. Use a different password for your account."
        : "Enter the local password you chose when checking the saved copy in this browser."}</small>
      <div class="actions">
        {#if step === "check"}
          <button id="verify" disabled={busy} onclick={verify}>Check both parts</button>
        {:else}
          <button id="finish" disabled={busy} onclick={() => finish(true)}>Register and finish</button>
          <button id="resume" class="secondary" disabled={busy} onclick={() => finish(false)}>Sign in and finish</button>
        {/if}
      </div>
    {/if}
    <footer>
      <div>
        <strong id="access">{step === "pair" && forSync ? "History hidden" : !history ? "History locked" : history.access === "limited"
          ? "Limited from " + history.firstDay : "Full history"}</strong>
        {#if history}
          <div id="count">{history.pending} pending sync</div>
        {:else if steps.includes(step)}
          <div id="count">0 pending for this setup</div>
        {/if}
      </div>
      {#if step !== "locked" && step !== "opening" && step !== "pair" && step !== "active"}
        <button id="save" class="secondary" disabled={busy} onclick={() => save()}>Save short break</button>
      {/if}
    </footer>
    {#if step !== "active"}{@render feedback()}{/if}
  </div>
</article>

<style>
  .setup { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1.18fr); max-width: 780px;
    margin: clamp(12px, 7vh, 65px) auto 18px; border-radius: 23px; border: 1px solid var(--line); background: var(--surface); }
  .step { padding: 36px 32px; align-self: center; min-width: 0; }
  .step h2 { font-size: 23px; line-height: 1.24; margin: 0 0 .75rem; }
  .journal { display: grid; grid-template-columns: minmax(0, 1.34fr) minmax(0, 1fr); grid-template-rows: auto 1fr;
    column-gap: clamp(36px, 5vw, 70px); row-gap: 28px; margin-top: 36px; align-items: start; }
  .capture { grid-area: 1 / 1 / 3 / 2; }
  .history { grid-area: 2 / 2; }
  ol { padding: 0; display: flex; gap: .4rem; list-style: none; font-size: .85rem; margin-top: 0; }
  li { flex: 1 1 auto; border-bottom: 3px solid var(--line); padding-bottom: .5rem; }
  [aria-current] { border-color: var(--accent); color: var(--accent); font-weight: bold; }
  dl { background: var(--wash); border-radius: .75rem; padding: 1rem; }
  dt:first-child { margin: 0; }
  label { display: block; font-weight: 600; margin-top: .75rem; }
  #unlock { margin-top: .75rem; }
  details p { margin: .25rem 0; }
  .actions, footer { display: flex; flex-wrap: wrap; gap: .6rem; margin-top: 1.25rem; align-items: center; }
  footer { justify-content: space-between; padding-top: 1rem; border-top: 1px solid var(--line); }
  #sync-actions { width: min(430px, 94vw); max-width: 94vw; padding: clamp(14px, 4vw, 26px); }
  #sync-actions p { font-size: 15px; }
  #sync-actions > button { margin-top: .75rem; }
  .sync-heading { display: flex; align-items: center; justify-content: space-between; margin-bottom: 1rem; }
  .sync-heading h2 { margin: 0; }
  #close-sync { width: auto; }
  #save-result { margin-bottom: 0; }
  .feedback { position: sticky; top: 0; z-index: 1; background: var(--page); }
  .settings-feedback { position: sticky; top: 0; background: var(--surface); z-index: 1; }
  .feedback p, .settings-feedback p { margin: 0; }
  .feedback p:not(:empty) { padding-block: .4rem; }
  #prompt-handover { font-size: .9rem; font-weight: 600; color: var(--accent); }
  @media (max-width: 720px) {
    .setup { grid-template-columns: minmax(0, 1fr); margin: 12px auto; }
    .step { padding: 24px 20px; }
    .step h2 { font-size: 21px; }
    .journal { display: flex; flex-direction: column; align-items: stretch; gap: 20px; margin-top: 16px; }
  }
  @media (max-width: 32rem) { button { width: 100%; } }
  @media (max-width: 365px) { ol { font-size: .75rem; } }
</style>
