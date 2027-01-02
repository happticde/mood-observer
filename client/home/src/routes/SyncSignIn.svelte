<script lang="ts">
  import type { firstBrowser } from "../../first-browser";

  let { browser, account, finish }: {
    browser: ReturnType<typeof firstBrowser>;
    account: string;
    finish: () => Promise<void>;
  } = $props();

  let username = $state("");
  let password = $state("");
  let busy = $state<"login" | "back" | undefined>();
  let failed = $state(false);

  function back() {
    if (busy) return;
    username = password = "";
    busy = "back";
    void finish();
  }

  async function signIn() {
    if (busy || !username.trim() || !password) return;
    busy = "login";
    failed = false;
    try {
      const login = browser.signInForSync(account, username.trim(), password);
      password = "";
      await login;
      await finish();
    } catch {
      failed = true;
    } finally { busy = undefined; }
  }
</script>

<p class="tag">Unlocked on this device</p>
<h2>Sign in to sync</h2>
<p>Use the same account. Then choose Sync now to send pending changes.</p>
<label for="pair-name">Account username</label>
<input id="pair-name" autocomplete="off" autocapitalize="none" spellcheck="false" disabled={!!busy} bind:value={username} />
<label for="pair-password">Account password</label>
<input id="pair-password" type="password" autocomplete="off" disabled={!!busy} bind:value={password}
  onkeydown={event => { if (event.key === "Enter") void signIn(); }} />
{#if failed}
  <p role="alert" id="pair-error">Could not sign in. Check your home connection and use the same account and history.
    Pending edits stay on this device.</p>
{/if}
<button id="pair-login" disabled={!!busy || !username.trim() || !password} onclick={signIn}>
  {busy === "login" ? "Signing in…" : "Sign in to sync"}
</button>
<button class="link" id="back-today" disabled={!!busy} onclick={back}>Back to Today</button>
<button class="link" id="cancel-pair" onclick={() => browser.lock()}>Stop and lock</button>
