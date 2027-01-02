<script lang="ts">
  import { onMount, tick } from "svelte";
  import FirstSetup from "./FirstSetup.svelte";
  import { firstBrowser, localAccounts } from "../../first-browser";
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
  import SyncSignIn from "./SyncSignIn.svelte";
  import type { Instance } from "../../probe";
  import { argon, hpke } from "../../providers";

  let { home, checkHome, scan = $bindable() }: {
    home: Instance; checkHome: () => Promise<boolean>; scan: string;
  } = $props();
  type Browser = ReturnType<typeof firstBrowser>;
  type Step = "opening" | "welcome" | "first" | "resume" | "phone" | "active" | "locked" | "pair" | "sync";
  let browser = $state.raw<Browser>()!;
  let step = $state<Step>("opening");
  let busy = $state(false);
  let failure = $state("");
  let result = $state("");
  let accounts = $state<string[]>([]);
  let account = $state("");
  let selected = $state("");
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

  const zones = [...new Set(["UTC", Intl.DateTimeFormat().resolvedOptions().timeZone, ...Intl.supportedValuesOf("timeZone")])];
  let newZone = $derived(history?.configuration.zone ?? "");
  let generation = 0;
  let passphrase = $state("");
  let title: HTMLHeadingElement;
  let timer: number;
  let deadline = 0;

  function locked() {
    if (settingsOpen) header.close();
    generation++;
    window.clearTimeout(timer);
    deadline = 0;
    passphrase = fragment = result = failure = "";
    manualDay = "";
    history = undefined;
    account = accounts.length === 1 ? accounts[0] : "";
    step = accounts.length ? "locked" : "welcome";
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
    if (step === "opening" || step === "welcome" || (step === "locked" && !passphrase)) return;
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
      locked();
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
    if (busy || isLocked()) return;
    busy = true;
    failure = result = "";
    try { await action(); }
    catch {
      if (!isLocked()) failure = problem;
    } finally { busy = false; }
  }

  // An asynchronous step can be interrupted by another tab or page lock.
  function isLocked() {
    return step === "locked" || step === "welcome";
  }

  function choices(message = "") {
    const id = account;
    // Drop the invitation, unverified answers and any previous session.
    // The enrollment controller retains only an already protected draft.
    restart();
    account = id || account;
    void go("welcome");
    result = message;
  }

  function start(step: "first" | "resume" | "phone") {
    restart();
    startDeadline();
    void go(step);
  }

  function currentSetup() {
    checkIdle();
    return step === "first" || step === "resume";
  }

  async function activated(id: string) {
    if (!accounts.includes(id)) accounts.push(id);
    try {
      const view = await browser.history();
      if (!currentSetup()) return;
      history = view;
      await go("active");
    } catch {
      if (!currentSetup()) return;
      browser.lock();
      failure = "Activated, but Today could not load. Unlock locally to try again.";
    }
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
        failure = "Unlock failed. Check the account and local password. For an unfinished setup, choose Setup & devices at home.";
    } finally { busy = false; }
  }

  async function write(action: () => Promise<boolean | void>, message: string, kind: "entry" | "setting" | "zone" = "entry") {
    checkIdle();
    if (busy || step !== "active" || !history) return false;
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

  function signIn() {
    checkIdle();
    if (busy || step !== "active" || !history?.paired) return;
    syncDialog?.close();
    selected = history.account;
    // Hide the journal but retain the local unlock for this account.
    history = undefined;
    void go("sync");
  }

  function pair(id = "") {
    checkIdle();
    if (busy) return;
    syncDialog?.close();
    restart();
    if (settingsOpen) header.close();
    selected = id;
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
    if ((step === "pair" || step === "first") && !accounts.includes(id)) accounts.push(id);
  }

  async function paired(message = "") {
    const start = generation;
    try {
      // Re-read the current session and verified grant even on cancellation.
      const view = await browser.history();
      checkIdle();
      if (generation !== start || (step !== "pair" && step !== "sync")) return;
      history = view;
      await go("active");
      if (generation === start) result = message;
    } catch {
      if (generation !== start) return;
      browser.lock();
      failure = "Today could not load. Unlock locally to try again.";
    }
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
      {:else if step === "welcome"}Welcome
      {:else if step === "phone" || step === "pair"}Connect
      {:else if step === "locked"}Unlock
      {:else if step === "sync"}Home sync
      {:else}Setup{/if}
    </h1>
    {#if day}
      <time datetime={day}>{new Date(day).toLocaleDateString(undefined,
        { weekday: "long", month: "long", day: "numeric", timeZone: "UTC" })}</time>
    {/if}
  </div>
  <div class={{ step: step !== "active", guided: step !== "active" }}>
    {#if step === "opening"}
      <h2>Opening local storage…</h2>
    {:else if step === "welcome"}
      <p class="tag">Mood Observer</p>
      <h2>How would you like to start?</h2>
      {#each [
        ["first-device", "Set up first device", "Use an invitation at home", "M3 4h18v12H3zM12 16v4M7 20h10"],
        ["join-phone", "Connect this phone", "Use an existing account", "M7 2h10v20H7zM11 19h2"]
      ] as [id, label, hint, path]}
        <button {id} class="choice" disabled={busy} onclick={() => start(id === "first-device" ? "first" : "phone")}>
          <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round">
            <path d={path} />
          </svg>
          <span>{label}<small>{hint}</small></span>
          <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
            <path d="m9 5 7 7-7 7" />
          </svg>
        </button>
      {/each}
      <button id="continue" class="link" disabled={busy} onclick={() => start("resume")}>Resume first device setup</button>
      {#if accounts.length}
        {#if account}
          <button id="pair-local" class="link" disabled={busy} onclick={() => pair(account)}>
            Resume pairing · {accountLabel(account)}
          </button>
        {:else}
          <small>Select a local account on the unlock screen to resume pairing.</small>
        {/if}
        <button id="back-unlock" class="link" disabled={busy} onclick={() => go("locked")}>Back to local unlock</button>
      {/if}
    {:else if step === "phone"}
      <p class="tag">Existing account</p>
      <h2>Connect this phone</h2>
      <p>At home, open Sync on your desktop and choose Pair a phone. Sign in, then choose Show QR code.</p>
      <p>Scan it with this phone’s camera. You’ll choose one local password here and approve the phone on your desktop.</p>
      <button id="manual-join" disabled={busy} onclick={() => pair()}>Pair without a camera</button>
      <button id="cancel-setup" class="link" disabled={busy} onclick={() => choices()}>Cancel</button>
    {:else if step === "first" || step === "resume"}
      <FirstSetup {browser} {zones} resume={step === "resume"} {busy} bind:failure {run} {remember}
        current={currentSetup} activate={activated} cancel={choices} />
    {:else if step === "sync"}
      <SyncSignIn {browser} account={selected} finish={paired} />
    {:else if step === "pair" && fragment}
      {#key browser}
        <QrPairing {browser} {fragment} {checkIdle} {remember} finish={paired} />
      {/key}
    {:else if step === "pair"}
      <PhonePairing {browser} {selected} {checkIdle} {remember} finish={paired} />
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
              onclick={signIn}>Sign in again</button>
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
            onclick={() => history?.paired ? signIn() : pair(history?.account)}>
            {history.paired ? "Sign in to sync" : "Pair a phone"}
          </button>
        {/if}
      </dialog>
    {:else if step === "locked"}
      <p class="tag">This browser</p>
      <h2>Unlock Mood Observer</h2>
      <p>Your local password works offline. You only need your account password to sign in at home.</p>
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
      <button id="setup" class="link" disabled={busy} onclick={() => choices()}>Setup &amp; devices</button>
    {/if}
    {#if step === "active" && history}
      <footer>
        <div>
          <strong id="access">{history.access === "limited" ? "Limited from " + history.firstDay : "Full history"}</strong>
          <div id="count">{history.pending} pending sync</div>
        </div>
      </footer>
    {:else}
      <small id="access">{step === "sync" ? "History hidden" : "History locked"}</small>
    {/if}
    {#if step !== "active"}{@render feedback()}{/if}
  </div>
</article>

<style>
  .setup { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1.18fr); max-width: 780px;
    margin: clamp(12px, 7vh, 65px) auto 18px; border-radius: 23px; border: 1px solid var(--line); background: var(--surface); }
  .step { padding: 36px 32px; align-self: center; min-width: 0; min-height: 346px; }
  .choice { width: 100%; margin-top: 10px; padding: 17px 14px; display: flex; align-items: center; gap: 14px;
    background: var(--surface); color: var(--text); border: 1px solid var(--line); border-radius: 14px;
    min-height: 84px; text-align: left; font-size: 16px; letter-spacing: -.25px; }
  .choice:hover { background: var(--wash); border-color: var(--accent); }
  .choice small { padding-top: 5px; font-size: 14px; letter-spacing: 0; }
  .choice svg { width: 25px; flex: none; color: var(--accent); }
  .choice svg:last-child { margin-left: auto; width: 17px; }
  small#access { text-align: center; display: block; color: var(--soft); margin-top: 8px; }
  .journal { display: grid; grid-template-columns: minmax(0, 1.34fr) minmax(0, 1fr); grid-template-rows: auto 1fr;
    column-gap: clamp(36px, 5vw, 70px); row-gap: 28px; margin-top: 36px; align-items: start; }
  .capture { grid-area: 1 / 1 / 3 / 2; }
  .history { grid-area: 2 / 2; }
  label { display: block; font-weight: 600; margin-top: .75rem; }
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
    .journal { display: flex; flex-direction: column; align-items: stretch; gap: 20px; margin-top: 16px; }
  }
  @media (max-width: 32rem) { button { width: 100%; } }
  @media (max-width: 365px) { .choice { padding: 12px 10px; gap: 8px; } }
</style>
