<script lang="ts">
  import { tick } from "svelte";
  import type { firstBrowser } from "../../first-browser";
  import type { Comparison } from "../../phone";
  import QrPairing from "./QrPairing.svelte";

  type Browser = ReturnType<typeof firstBrowser>;
  let { browser, selected, forSync, checkIdle, remember, finish }: {
    browser: Browser;
    selected: string;
    forSync: boolean;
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
  let heading = $state<HTMLHeadingElement>();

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
    if (forSync) {
      await browser.signInForSync(selected, name.trim(), password);
      return { step: "ready" as const };
    }
    const result = await browser.connectPhone(name.trim(), password, secret, selected, code.trim().toLowerCase());
    if (result) remember(result.account);
    return result?.view;
  }

  async function approve() {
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
<div class="pairing">
  <h2 tabindex="-1" bind:this={heading}>
    {#if !view}Sign in at home
    {:else if view.step === "invite"}Invite your phone
    {:else if view.step === "request"}Check your desktop
    {:else if view.step === "compare"}Compare both screens
    {:else if view.step === "approve"}Approve this phone
    {:else}Check for approval{/if}
  </h2>
  {#if !view}
    {#if forSync}
      <p>This browser is unlocked. Sign in with the account for {selected.slice(0, 8)} to sync.</p>
    {:else if !selected}
      <p>On your enrolled desktop, choose Pair a phone. Enter the invitation shown there. It expires in ten minutes.</p>
      <label for="pair-code">Desktop invitation</label>
      <input id="pair-code" autocomplete="off" autocapitalize="none" spellcheck="false" disabled={busy} bind:value={code} />
    {:else}
      <p>Continue with local account {selected.slice(0, 8)}. Your local password stays on this device.</p>
    {/if}
    <label for="pair-name">Account username</label>
    <input id="pair-name" autocomplete="off" autocapitalize="none" spellcheck="false" disabled={busy} bind:value={name} />
    <label for="pair-password">Account password</label>
    <input id="pair-password" type="password" autocomplete="off" disabled={busy} bind:value={password} />
    {#if !forSync}
      <label for="pair-secret">Local password</label>
      <input id="pair-secret" type="password" autocomplete="off" disabled={busy} bind:value={secret} />
    {/if}
    {#if !selected}
      <p>Choose a local password for this phone. Use 15 to 1024 characters and make it different from your account password.
        For a retry, use the same local password.
        A new invitation replaces an expired, unapproved request.</p>
    {/if}
    <button id="pair-login" disabled={busy} onclick={() => run(login, forSync
      ? "Could not sign in. Check your home connection, account username and account password. Pending edits stay on this device."
      : "Could not connect. Check the account, local password and invitation. Use local pairing to resume a request.")}>
      {forSync ? "Sign in to sync" : "Sign in to pair"}
    </button>
  {:else if view.step === "invite"}
    <p>Scan on your phone and choose one local password. Keep this window open to approve it.</p>
    <button id="show-qr" disabled={busy} onclick={() => qr = true}>Show QR code</button>
    <button class="cancel" id="manual-pair" aria-expanded={manual} disabled={busy}
      onclick={() => manual = !manual}>Pair without a camera</button>
    {#if manual}
      <p>Choose Join on this phone on the other screen. Enter this invitation within ten minutes.</p>
      <p class="code" id="invite-code">{view.code}</p>
      <button id="offer" disabled={busy} onclick={() => run(() => browser.pairing().offer(view!.code!),
        "Could not find a matching phone. Check the request and retry.")}>Find phone request</button>
    {/if}
  {:else if view.step === "request"}
    <p>Choose Find phone request on your desktop, then check for the comparison here.
      If the desktop cannot find this request, stop and join again with its invitation.</p>
    <button id="get-offer" disabled={busy} onclick={() => run(() => browser.pairing().compare(),
      "Comparison unavailable. Check your desktop. If the invitation expired, join again with a new one.")}>Show comparison</button>
  {:else if view.step === "compare" || view.step === "approve"}
    <p>Phone <strong>{view.target?.slice(0, 8)}</strong></p>
    {#if !view.applicant}
      <p id="exposure">{view.exposure} History starts at midnight on {view.firstDay} in the account time zone.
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
      <button id="approve" disabled={busy} onclick={() => run(approve,
        "Approval unconfirmed. Check the local password for Mood Observer on this desktop. Retry at home with the same phone.")}>Approve limited access</button>
    {/if}
  {:else}
    <p>Use the last group below to confirm on your desktop. Recording starts after this phone verifies its settings.</p>
    <p id="fingerprint" class="code">{view.fingerprint?.match(/.{8}/g)?.join(" ")}</p>
    <button id="configure" disabled={busy} onclick={() => run(configure,
      "Settings not verified. Finish approval on the desktop and retry.")}>Check for settings</button>
  {/if}
  {#if view?.expired}<p>Request expired. Check for an existing approval first. Otherwise start again with a new invitation.</p>{/if}
  <button class="cancel" id="cancel-pair" onclick={() => browser.lock()}>Stop and lock</button>
  {#if busy}<p role="status">Working…</p>{/if}
  {#if error}<p role="alert" id="pair-error">{error}</p>{/if}
</div>
{/if}

<style>
  h2 { font-size: 1.15rem; }
  .code { font: 1.1rem/1.6 ui-monospace, monospace; background: light-dark(#e8f1ed, #223637); border-radius: .75rem; padding: .8rem; }
  label { display: block; font-weight: 600; margin-top: .75rem; }
  input { box-sizing: border-box; width: 100%; padding: .65rem; margin: .25rem 0; font: inherit; border: 1px solid var(--accent); border-radius: .5rem; }
  button { display: block; margin-top: .75rem; font-size: .95rem; min-height: 44px; }
  .cancel { background: transparent; color: var(--accent); border: 1px solid currentColor; }
  [role="alert"] { color: light-dark(#962d20, #ffb6a3); }
</style>
