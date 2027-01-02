<script lang="ts">
  import { tick } from "svelte";
  import { type firstBrowser, recoveryFile } from "../../first-browser";

  type Browser = ReturnType<typeof firstBrowser>;
  type Stage = "invite" | "document" | "check" | "register" | "sign-in";
  let { browser, zones, resume, busy, failure = $bindable(), run, current, remember, activate, cancel }: {
    browser: Browser;
    zones: string[];
    resume: boolean;
    busy: boolean;
    failure: string;
    run: (action: () => Promise<void>, problem: string) => Promise<void>;
    current: () => boolean;
    remember: (account: string) => void;
    activate: (account: string) => Promise<void>;
    cancel: (message: string) => void;
  } = $props();

  // Only the protected draft survives leaving this component. A returning
  // browser must still prove its account and unlock that draft at home.
  let stage: Stage = $derived(resume ? "sign-in" : "invite");
  const number = $derived(({ invite: 1, document: 2, check: 3, register: 4, "sign-in": 4 })[stage]);
  let heading: HTMLHeadingElement;
  let invitation = $state("");
  let username = $state("");
  let password = $state("");
  let passphrase = $state("");
  let code = $state("");
  let key = $state("");
  let groups = $state([0, 0]);
  let draftAccount: string;
  let zone = $state(Intl.DateTimeFormat().resolvedOptions().timeZone);
  let requested = $state(false);
  let copy: Blob | undefined;
  let checkedHere = $state(false);

  async function show(next: Stage) {
    if (!current()) return;
    stage = next;
    failure = "";
    await tick();
    heading?.focus();
  }

  function begin() {
    return run(async () => {
      const draft = await browser.prepare(invitation.trim());
      draftAccount = draft.document.root[4];
      copy = recoveryFile(draft.document);
      groups = [draft.accountGroup + 1, draft.contentGroup + 1];
      await show("document");
    }, "Invitation unavailable. Check your home connection and unused invitation, or resume setup.");
  }

  function download() {
    if (!current() || !copy) return;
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
      await browser.confirm(code.toLowerCase(), key.toLowerCase(), passphrase, zone);
      if (!current()) return;
      // Mirror the vault hint a reload would find, even if the browser locks
      // during activation. The hint itself never grants access.
      remember(draftAccount);
      code = key = "";
      checkedHere = true;
      await show("register");
    }, "Could not verify and protect this setup. Check both groups and local storage, then retry.");
  }

  function finish() {
    const register = stage === "register";
    if (!username.trim() || !password || !passphrase || (register && !invitation.trim())) {
      failure = register && !checkedHere ? "Enter the invitation, a username, an account password and your local password."
        : "Enter your username, account password and local password.";
      return;
    }
    if (password === passphrase) {
      failure = "Choose an account password different from your local password. Your local password stays on this device.";
      return;
    }
    return run(async () => {
      const reply = browser.finish(username.trim(), password, passphrase, register ? invitation.trim() : undefined);
      invitation = password = passphrase = "";
      let account: string;
      try {
        account = await reply;
      } catch (error) {
        // The server may have registered the account before the reply was lost.
        checkedHere = false;
        await show("sign-in");
        throw error;
      }
      if (current()) await activate(account);
    }, "Setup not confirmed. Check your home connection and both passwords. If registration did not finish, use the same invitation.");
  }
</script>

{#if number === 4 && !checkedHere}
  <p class="tag">Resume first device setup</p>
{:else}
  <p class="tag" aria-current="step">First device · {number} of 4</p>
{/if}
<h2 tabindex="-1" bind:this={heading}>
  {#if stage === "invite"}Check your invitation
  {:else if stage === "document"}Save your recovery document
  {:else if stage === "check"}Check your saved copy
  {:else if stage === "register"}Activate your account
  {:else}Sign in to finish setup{/if}
</h2>
{#if stage === "invite"}
  <p>Use your single-use invitation at home. If you stopped before checking both parts, discard the unfinished copy and start again.</p>
  <label for="invitation">Single-use invitation</label>
  <input id="invitation" type="password" autocomplete="off" disabled={busy} bind:value={invitation} />
  <button id="begin" disabled={busy || !invitation.trim()} onclick={begin}>Check invitation</button>
{:else if stage === "document"}
  <p>Keep this file somewhere safe outside this browser. Anyone with the file has both secrets.</p>
  <div class="paper">
    <strong>Recovery document</strong>
    <p>The account code resets your account password. The content key restores your encrypted entries.</p>
  </div>
  <button id="download" class={{ secondary: requested }} disabled={busy} onclick={download}>
    {requested ? "Download again" : "Download document"}
  </button>
  <button id="kept" disabled={!requested || busy} onclick={() => { copy = undefined; void show("check"); }}>
    Check saved copy
  </button>
{:else}
  {#if stage === "check"}
    <p>Find the numbered groups in <b>accountGroups</b> and <b>contentGroups</b> in your file.
      Enter eight characters from each. Both are checked here, even offline.</p>
    <div class="groups">
      <label>Account code · group {groups[0]}
        <input id="account-part" type="password" data-group={groups[0]} autocomplete="off" disabled={busy} bind:value={code} />
      </label>
      <label>Content key · group {groups[1]}
        <input id="content-part" type="password" data-group={groups[1]} autocomplete="off" disabled={busy} bind:value={key} />
      </label>
    </div>
    <label for="setup-zone">Account time zone</label>
    <select id="setup-zone" disabled={busy} bind:value={zone}>
      {#each zones as value}<option>{value}</option>{/each}
    </select>
    <small>All devices use this zone to assign entries to days.</small>
  {:else}
    {#if stage === "register"}
      <p>Finish at home to give this browser full history. Choose a different password for your account.</p>
      {#if !checkedHere}
        <label for="invitation">Same single-use invitation</label>
        <input id="invitation" type="password" autocomplete="off" disabled={busy} bind:value={invitation} />
      {/if}
    {:else}
      <p>If you checked both parts here and lost the registration reply, try signing in at home first.
        If you stopped before checking your copy, cancel and start again.</p>
    {/if}
    <label for="username">Account username</label>
    <input id="username" autocomplete="off" autocapitalize="none" spellcheck="false" disabled={busy} bind:value={username} />
    <label for="password">Account password</label>
    <input id="password" type="password" autocomplete="off" disabled={busy} bind:value={password} />
    {#if stage === "register"}
      <small>At least six characters with upper and lower case, a number and a symbol.</small>
    {/if}
  {/if}
  <label for="passphrase">Local password</label>
  <input id="passphrase" type="password" autocomplete="off" disabled={busy} bind:value={passphrase}
    aria-describedby="local-password-hint" />
  <small id="local-password-hint">{stage === "check"
    ? "Choose 15 to 1024 characters to unlock Mood Observer in this browser, even offline."
    : "Use the password you chose for this browser when checking your copy."}</small>
  {#if stage === "check"}
    <button id="verify" disabled={busy} onclick={verify}>Check both parts</button>
  {:else if stage === "register"}
    <button id="finish" disabled={busy} onclick={finish}>Register and finish</button>
    {#if !checkedHere}
      <button class="link" disabled={busy} onclick={() => { invitation = password = ""; void show("sign-in"); }}>
        Already registered? Sign in
      </button>
    {/if}
  {:else}
    <button id="resume" disabled={busy} onclick={finish}>Sign in and finish</button>
    <button class="link" id="register-instead" disabled={busy}
      onclick={() => { password = ""; void show("register"); }}>Still need to register? Use your invitation</button>
  {/if}
{/if}
<button id="cancel-setup" class="link" disabled={busy} onclick={() => cancel(
  number === 2 || number === 3 ? "Discard the unchecked copy. Use your invitation to start again."
    : number === 4 ? "You can resume a checked setup in this browser at home." : "")}>Cancel</button>

<style>
  .paper { background: var(--wash); border: 1px solid var(--line); padding: 16px; border-radius: 14px; margin-top: 16px; }
  .paper p { margin: 6px 0 0; font-size: 14px; }
  .groups { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
  .groups label { display: flex; flex-direction: column; justify-content: space-between; }
</style>
