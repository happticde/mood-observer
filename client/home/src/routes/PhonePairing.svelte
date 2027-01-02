<script lang="ts">
  import { tick } from "svelte";
  import type { firstBrowser } from "../../first-browser";
  import type { Comparison } from "../../phone";
  import QrPairing from "./QrPairing.svelte";

  type Browser = ReturnType<typeof firstBrowser>;
  let { browser, selected, checkIdle, remember, finish }: {
    browser: Browser;
    selected: string;
    checkIdle: () => void;
    remember: (account: string) => void;
    finish: (message?: string) => Promise<void>;
  } = $props();

  let name = $state("");
  let code = $state("");
  let password = $state("");
  let secret = $state("");
  let group = $state("");
  let busy = $state(false);
  let error = $state("");
  let view = $state<Comparison>();
  let qr = $state(false);
  let manual = $state(false);
  let checkingApproval = $state(false);
  let heading = $state<HTMLHeadingElement>();

  async function showManual(value: boolean) {
    manual = value;
    error = "";
    await tick();
    heading?.focus();
  }

  async function run(action: () => Promise<Comparison | undefined>, message: string) {
    checkIdle();
    if (busy) return;
    busy = true;
    error = "";
    try {
      const result = action();
      password = secret = group = "";
      const next = await result;
      checkIdle();
      if (next?.step === "ready") await finish();
      else {
        view = next;
        await tick();
        heading?.focus();
      }
    } catch {
      error = message;
    } finally { busy = false; }
  }

  async function login() {
    const result = await browser.connectPhone(name.trim(), password, secret, selected, code.trim().toLowerCase());
    if (result) remember(result.account);
    // Resuming can follow a lost reply after the server committed the grant.
    checkingApproval = result?.view.step === "approve";
    return result?.view;
  }

  async function approve() {
    checkingApproval = true;
    await browser.pairing().approve(secret);
    return { step: "ready" as const };
  }

  async function configure() {
    await browser.pairing().configure();
    return { step: "ready" as const };
  }
</script>

{#if qr}
  <QrPairing {browser} {checkIdle} {remember} {finish} />
{:else}
  <p class="tag">
    {#if !view}{selected ? "Setup & devices" : "Phone · Without a camera"}
    {:else if view.step === "invite" && !manual}Desktop · Connect a phone
    {:else if view.step === "configure" && !view.fingerprint}Phone · Resume pairing
    {:else if checkingApproval}Desktop · Resume pairing
    {:else}{view.applicant || view.step === "request" ? "Phone" : "Desktop"} · Without a camera{/if}
  </p>
  <h2 tabindex="-1" bind:this={heading}>
    {#if !view}{selected ? "Sign in to pair" : "Use the desktop invitation"}
    {:else if view.step === "invite"}{manual ? "Enter this on your phone" : "Invite your phone"}
    {:else if view.step === "request"}Check your desktop
    {:else if view.step === "compare"}Compare both screens
    {:else if view.step === "approve"}{checkingApproval ? "Resume approval" : "Approve this phone?"}
    {:else if view.fingerprint}Check for approval
    {:else}Verify your settings{/if}
  </h2>
  {#if !view}
    {#if !selected}
      <p>On your desktop, choose Pair without a camera. Enter its eight characters here within ten minutes.</p>
      <label for="pair-code">Desktop invitation</label>
      <input id="pair-code" autocomplete="off" autocapitalize="none" spellcheck="false" disabled={busy} bind:value={code} />
    {:else}
      <p>Sign in at home to connect a phone or resume a request for local account {selected.slice(0, 8)}.</p>
    {/if}
    <label for="pair-name">Account username</label>
    <input id="pair-name" autocomplete="off" autocapitalize="none" spellcheck="false" disabled={busy} bind:value={name} />
    <label for="pair-password">Account password</label>
    <input id="pair-password" type="password" autocomplete="off" disabled={busy} bind:value={password} />
    <label for="pair-secret">Local password</label>
    <input id="pair-secret" type="password" autocomplete="off" disabled={busy} bind:value={secret} aria-describedby="pair-hint" />
    <small id="pair-hint">{selected ? "Use the password that unlocks Mood Observer in this browser."
      : "Choose 15 to 1024 characters for this phone, different from your account password. Reuse your local password on retry."}</small>
    <button id="pair-login" disabled={busy || !name.trim() || !password || !secret || (!selected && !code.trim())}
      onclick={() => run(login, "Could not connect. Check your account and local password. To resume, select your account on the unlock screen, then choose Setup & devices → Resume pairing.")}>
      {selected ? "Sign in to pair" : "Request pairing"}
    </button>
  {:else if view.step === "invite"}
    {#if manual}
      <p>On your phone, choose Connect this phone, then Pair without a camera. Enter this invitation within ten minutes.</p>
      <p class="code" id="invite-code">{view.code}</p>
      <button id="offer" disabled={busy} onclick={() => run(() => browser.pairing().offer(view!.code!),
        "Could not find a matching phone. Check the request and retry.")}>Find phone request</button>
      {#if !busy && !error}
        <button class="link" onclick={() => showManual(false)}>Back to pairing options</button>
      {/if}
    {:else}
      <p>Scan a one-time code with your phone and choose a local password there. You’ll approve the phone here.</p>
      <button id="show-qr" disabled={busy} onclick={() => qr = true}>Show QR code</button>
      <button class="secondary" id="manual-pair" disabled={busy} onclick={() => showManual(true)}>Pair without a camera</button>
    {/if}
  {:else if view.step === "request"}
    <p>Choose Find phone request on your desktop, then check for the comparison here.
      If the desktop cannot find this request, stop and join again with its invitation.</p>
    <button id="get-offer" disabled={busy} onclick={() => run(() => browser.pairing().compare(),
      "Comparison unavailable. Check your desktop. If the invitation expired, join again with a new one.")}>Show comparison</button>
  {:else if view.step === "compare" || view.step === "approve"}
    <p>Phone <strong>{view.target?.slice(0, 8)}</strong></p>
    {#if !view.applicant}
      <p id="exposure">{view.exposure} History starts at midnight on {view.firstDay} ({view.zone}).
        Earlier days stay private. Choosing a prompt device does not change access.</p>
    {/if}
    <p id="fingerprint" class="code">{view.fingerprint?.match(/.{8}/g)?.join(" ")}</p>
    {#if view.step === "compare"}
      <p>Check all eight groups on both screens. If any differ, stop. Confirm on the phone first.</p>
      <label for="comparison">{view.applicant ? "First group on desktop" : "Last group on phone"}</label>
      <input id="comparison" autocomplete="off" autocapitalize="none" spellcheck="false" disabled={busy} bind:value={group} />
      <button id={view.applicant ? "answer" : "confirm"} disabled={busy}
        onclick={() => run(() => browser.pairing().confirm(group.trim().toLowerCase()),
          "Comparison not confirmed. Check both screens and the phone response.")}>All groups match</button>
    {:else}
      <label for="approve-secret">Local password for Mood Observer on this desktop</label>
      <input id="approve-secret" type="password" autocomplete="off" disabled={busy} bind:value={secret} />
      <button id="approve" disabled={busy || !secret} onclick={() => run(approve,
        "Approval unconfirmed. Check the local password for Mood Observer on this desktop. Retry at home with the same phone.")}>
        {checkingApproval ? "Check and retry approval" : "Approve limited access"}
      </button>
    {/if}
  {:else}
    {#if view.fingerprint}
      <p>Use the last group below to confirm on your desktop.</p>
      <p id="fingerprint" class="code">{view.fingerprint.match(/.{8}/g)?.join(" ")}</p>
    {/if}
    <p>Recording starts after this phone verifies its settings. Earlier days stay private.</p>
    <button id="configure" disabled={busy} onclick={() => run(configure,
      "Settings not verified. Finish approval on the desktop and retry.")}>Check for settings</button>
  {/if}
  {#if view?.expired}<p>Request expired. Check for an existing approval first. Otherwise start again with a new invitation.</p>{/if}
  {#if view && !view.applicant && (view.step === "compare" || view.step === "approve") && !checkingApproval}
    <button class="link" id="cancel-pair" onclick={() => browser.lock()}>Decline and lock</button>
    <small>This stops here without approval. The request can be resumed until it expires.</small>
  {:else}
    <button class="link" id="cancel-pair" onclick={() => browser.lock()}>Stop and lock</button>
  {/if}
  {#if busy}<p role="status">Working…</p>{/if}
  {#if error}<p role="alert" id="pair-error">{error}</p>{/if}
{/if}

<style>
  p.code { margin: 14px 0; padding: 14px; border-radius: 12px; text-align: center;
    font: 1.05rem/1.6 ui-monospace, monospace; background: var(--wash); color: var(--text); }
  #invite-code { font-size: 1.35rem; letter-spacing: .1em; }
</style>
