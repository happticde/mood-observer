<script lang="ts">
  import { onMount, tick } from "svelte";
  import qrcode from "qrcode-generator";
  import type { firstBrowser } from "../../first-browser";

  type Browser = ReturnType<typeof firstBrowser>;
  type Desktop = Awaited<ReturnType<Browser["invitePhone"]>>;
  type Scan = Awaited<ReturnType<Browser["scan"]>>;
  let { browser, fragment, checkIdle, remember, finish }: {
    browser: Browser;
    fragment?: string;
    checkIdle: () => void;
    remember: (account: string) => void;
    finish: (message: string) => Promise<void>;
  } = $props();

  let desktop = $state.raw<Desktop>();
  const qr = $derived(desktop && matrix(desktop.link));
  let scanned = $state(false);
  let scan = $state.raw<Scan>();
  let phone = $state.raw<Awaited<ReturnType<Scan["join"]>>>();
  const join = $derived(!phone && scan?.join);
  let review = $state<Exclude<Awaited<ReturnType<Desktop["poll"]>>, string>>();
  let fingerprint = $state("");
  let secret = $state("");
  let matches = $state(false);
  let busy = $state(false);
  let error = $state("");
  let heading: HTMLHeadingElement;
  let timer: number;
  let stopped = $state(false);
  let polling: Promise<void> | undefined;

  function matrix(link: string) {
    const qr = qrcode(0, "M");
    qr.addData(link, "Byte");
    qr.make();
    const size = qr.getModuleCount();
    let path = "";
    for (let y = 0; y < size; ++y)
      for (let x = 0; x < size; ++x)
        if (qr.isDark(y, x)) path += "M" + x + " " + y + "h1v1h-1z";
    return { path, view: "-4 -4 " + (size + 8) + " " + (size + 8) };
  }

  async function focus() {
    await tick();
    if (!stopped) heading?.focus();
  }

  function poll() {
    if (stopped) return;
    polling = update().catch(() => {
      if (!stopped) error = "Pairing interrupted. Check the desktop and retry. A closed or expired invitation needs a new code.";
    });
  }

  async function update() {
    checkIdle();
    if (desktop) {
      const state = await desktop.poll();
      if (stopped) return;
      if (state === "declined") {
        stopped = true;
        review = undefined;
        desktop = undefined;
        fingerprint = secret = "";
        error = "Pairing stopped on the phone. No access was granted.";
        return focus();
      }
      if (state === "scanned") scanned = true;
      else if (state && !review) {
        review = state;
        fingerprint = review.fingerprint;
        await focus();
      }
    } else if (phone) {
      const result = await phone.poll();
      if (stopped) return;
      if (result?.ready) return finish("Phone paired. Settings verified. You can save a short break now.");
      if (result?.fingerprint) {
        fingerprint = result.fingerprint;
        await focus();
      }
    }
    if (!stopped) timer = window.setTimeout(poll, 750);
  }

  async function start() {
    busy = true;
    try {
      if (fragment) scan = await browser.scan(fragment);
      else {
        desktop = await browser.invitePhone();
        poll();
      }
      await focus();
    } catch {
      error = "This invitation is unavailable. Check your home connection and use a fresh QR code from your desktop.";
    } finally { busy = false; }
  }

  onMount(() => {
    void start();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      secret = "";
    };
  });

  async function submit() {
    checkIdle();
    if (busy || stopped) return;
    if (join && (secret.length < 15 || secret.length > 1024)) {
      error = "Choose a local password of 15 to 1024 characters.";
      return;
    }
    busy = true;
    error = "";
    const password = secret;
    secret = "";
    try {
      if (join) {
        phone = await join(password);
        remember(phone.account);
        await focus();
        poll();
      } else if (desktop && review && matches) {
        window.clearTimeout(timer);
        await polling;
        window.clearTimeout(timer);
        if (stopped) return;
        await desktop.approve(fingerprint, password);
        if (!stopped) await finish("Phone approved. Wait for the phone to verify its settings before closing.");
      }
    } catch {
      error = desktop ? "Approval unconfirmed. Check the local password for Mood Observer on this desktop. Check your connection and try again."
        : "Could not pair. Check your connection. For an existing request, use the same local password or resume pairing at home.";
      if (desktop && review && !stopped) timer = window.setTimeout(poll, 750);
    } finally { busy = false; }
  }

  async function stop() {
    if (busy) return;
    busy = true;
    stopped = true;
    secret = "";
    window.clearTimeout(timer);
    try {
      await polling;
      await desktop?.cancel();
      await scan?.cancel();
      browser.lock();
    } catch {
      error = "Cancellation unconfirmed. Resume pairing at home to check the result.";
      busy = false;
    }
  }
</script>

<h2 tabindex="-1" bind:this={heading}>
  {#if review}Is this your phone?
  {:else if desktop && scanned}Code scanned
  {:else if desktop}Scan with your phone
  {:else if phone}Waiting for approval
  {:else if join}Create a local password
  {:else if error}Pairing unavailable
  {:else}Checking invitation…{/if}
</h2>

{#if join}
  <p>Use your local password to unlock Mood Observer on this phone, even offline.</p>
  <label for="qr-secret">Local password</label>
  <input id="qr-secret" type="password" autocomplete="off" disabled={busy} aria-describedby="hint"
    bind:value={secret} onkeydown={event => { if (event.key === "Enter") void submit(); }} />
  <small id="hint">Use 15 to 1024 characters. Choose a local password different from your account password.</small>
  <button id="qr-join" disabled={busy} onclick={submit}>Set local password</button>
{:else if desktop && scanned && !review}
  <p role="status" id="qr-scanned">Waiting for the phone to set its local password. It has no access yet.</p>
{:else if desktop && qr && !review}
  <p>Open the link with your phone’s camera. Keep this window open.</p>
  <svg id="pair-qr" role="img" aria-label="One-time pairing QR code" viewBox={qr.view} shape-rendering="crispEdges">
    <rect x="-4" y="-4" width="100%" height="100%" fill="white" />
    <path d={qr.path} fill="black" />
  </svg>
  <p>Valid for ten minutes. This browser locks after five minutes of inactivity.</p>
  <a id="pair-link" href={desktop.link} rel="noreferrer" target="_blank">Pairing link for this phone</a>
{:else if phone}
  <p role="status">Keep this screen open. Your desktop should show the same label. The phone will finish automatically.</p>
{/if}
<div role="status" aria-atomic="true">
  {#if fingerprint}
    <strong id="qr-label">Lake {fingerprint.slice(0, 4)} {fingerprint.slice(4, 8)}</strong>
  {/if}
</div>
{#if fingerprint}
  <details>
    <summary>Full comparison</summary>
    <code>{fingerprint.match(/.{8}/g)?.join(" ")}</code>
  </details>
{/if}
{#if review}
  <p id="exposure">Phone {review.target.slice(0, 8)} · {review.exposure}
    History begins at midnight on {review.firstDay} (Europe/Berlin). Earlier days stay private.</p>
  <label class="match"><input id="qr-match" type="checkbox" bind:checked={matches} disabled={busy}
    aria-describedby="qr-label exposure" />
    This label matches my phone</label>
  <label for="approve-secret">Local password for Mood Observer on this desktop</label>
  <input id="approve-secret" type="password" autocomplete="off" bind:value={secret} disabled={busy}
    onkeydown={event => { if (event.key === "Enter" && matches) void submit(); }} />
  <button id="approve" disabled={!matches || !secret || busy || stopped} onclick={submit}>Approve limited access</button>
{/if}
{#if error}
  <p id="pair-error" role="alert">{error}</p>
  {#if !stopped && !review && (desktop || phone)}
    <button id="retry-qr" onclick={() => { error = ""; poll(); }}>Try again</button>
  {/if}
{/if}
{#if stopped || (!desktop && !scan)}
  <button id="stop-qr" class="secondary" onclick={() => browser.lock()}>Stop and lock</button>
{:else}
  <button class="secondary" id="cancel-qr" disabled={busy} onclick={stop}>
    {review ? "Decline" : scan ? "Cancel pairing" : "Cancel invitation"}
  </button>
{/if}

<style>
  h2 { font-size: 1.25rem; line-height: 1.25; }
  svg { display: block; width: min(100%, 19rem); margin: 1rem auto; background: white; forced-color-adjust: none; }
  a, summary { color: var(--accent); }
  summary { cursor: pointer; }
  strong { display: block; margin: .75rem 0; padding: 1rem; text-align: center; border-radius: .75rem;
    background: light-dark(#e8f1ed, #223637); font-size: 1.35rem; letter-spacing: .04em; }
  code { overflow-wrap: anywhere; }
  label { display: block; font-weight: 600; margin-top: .75rem; }
  .match { display: flex; align-items: center; gap: .55rem; min-height: 44px; }
  input[type="checkbox"] { width: 1.4rem; height: 1.4rem; accent-color: var(--accent); }
  input[type="password"] { width: 100%; box-sizing: border-box; padding: .65rem; margin: .25rem 0;
    font: inherit; border: 1px solid var(--accent); border-radius: .5rem; }
  button { display: block; width: 100%; min-height: 44px; margin-top: .8rem; }
  .secondary { color: var(--accent); border: 1px solid currentColor; background: transparent; }
  [role="alert"] { color: light-dark(#962d20, #ffb6a3); }
</style>
