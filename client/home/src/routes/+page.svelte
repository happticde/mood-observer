<script lang="ts">
  import { onMount } from "svelte";
  import { applyAppearance, readAppearance, type Appearance } from "../../appearance";
  import { probe, type Instance } from "../../probe";
  import FirstBrowser from "./FirstBrowser.svelte";
  import AppHeader from "./AppHeader.svelte";
  import "../../home.css";

  let setup = $state<Instance>();
  let scan = $state("");
  let status = $state("Checking…");
  let latest = 0;
  let ready = $state(false);
  let styled = $state(false);
  let delayed = $state(false);
  let preparation = $state("Preparing for offline use…");

  function start(mode: Appearance) {
    // A late read must never overwrite a choice made while it was pending.
    if (styled) return;
    applyAppearance(mode);
    styled = true;
  }

  async function check() {
    if (!setup) return false;
    const attempt = ++latest;
    status = "Checking…";
    const result = await probe(setup);
    if (attempt !== latest) return false;
    status = result;
    return result === "Instance reachable";
  }

  async function prepare() {
    const worker = navigator.serviceWorker;
    if (!worker.controller) {
      await worker.register("/shell.js");
      if (!worker.controller)
        await new Promise(resolve => worker.addEventListener("controllerchange", resolve, { once: true }));
    }
    if (!await caches.match("/")) throw Error("Missing offline page");
    ready = true;
    preparation = "Ready to reopen offline";
  }

  onMount(() => {
    function readLink() {
      if (!location.hash.startsWith("#pair=")) return;
      scan = location.hash;
      window.history.replaceState(window.history.state, "", "/");
    }
    readLink();
    const loading = setTimeout(() => { delayed = true; }, 1500);
    void readAppearance().then(start).finally(() => clearTimeout(loading));
    const { instance, service } = document.documentElement.dataset;
    if (!instance || !service) return;
    setup = { instance, origin: service };
    void check();
    const incomplete = () => { preparation = "Offline setup incomplete. Reopen with the publisher running."; };
    const timer = setTimeout(incomplete, 15000);
    prepare().catch(incomplete).finally(() => clearTimeout(timer));
    window.addEventListener("hashchange", readLink);
    return () => {
      clearTimeout(loading);
      clearTimeout(timer);
      window.removeEventListener("hashchange", readLink);
    };
  });
</script>

<svelte:head>
  <title>Mood Observer</title>
</svelte:head>

<main>
  {#if styled && setup?.origin.startsWith("https://") && ready}
    <FirstBrowser home={setup} checkHome={check} bind:scan />
  {:else if styled}
    <AppHeader />
    <h1>Home connection</h1>
  {:else if delayed}
    <p role="status">Still loading your appearance…</p>
    <button id="continue-system" onclick={() => start("system")}>Continue with system appearance</button>
  {/if}
  <aside>
    <small>Test instance · Use synthetic data only.</small>
    {#if status === "Unexpected instance"}
      <p role="alert">Unexpected instance. Check your home connection before retrying.</p>
    {/if}
    {#if !ready}<p role="status">{preparation}</p>{/if}
    <details id="connection">
      <summary id="connection-toggle">Home connection</summary>
      <p role="status" id="status">{status}</p>
      <button id="retry" disabled={status === "Checking…"} onclick={check}>Retry</button>
      <dl>
        <dt>Expected instance</dt>
        <dd id="instance">{setup?.instance}</dd>
        <dt>Service address</dt>
        <dd id="service">{setup?.origin}</dd>
      </dl>
      <p role="status" id="preparation" data-ready={ready && styled || undefined}>{preparation}</p>
    </details>
  </aside>
  <noscript>Enable JavaScript to check the connection.</noscript>
</main>
