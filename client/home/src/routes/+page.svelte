<script lang="ts">
  import { onMount } from "svelte";
  import { probe, type Instance } from "../../probe";
  import FirstBrowser from "./FirstBrowser.svelte";
  import AppHeader from "./AppHeader.svelte";
  import "../../home.css";

  let setup = $state<Instance>();
  let scan = $state("");
  let status = $state("Checking…");
  let latest = 0;
  let ready = $state(false);
  let preparation = $state("Preparing for offline use…");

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
    const { instance, service } = document.documentElement.dataset;
    if (!instance || !service) return;
    setup = { instance, origin: service };
    void check();
    const incomplete = () => { preparation = "Offline setup incomplete. Reopen with the publisher running."; };
    const timer = setTimeout(incomplete, 15000);
    prepare().catch(incomplete).finally(() => clearTimeout(timer));
    window.addEventListener("hashchange", readLink);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("hashchange", readLink);
    };
  });
</script>

<svelte:head>
  <title>Mood Observer</title>
</svelte:head>

<main>
  {#if setup?.origin.startsWith("https://") && ready}
    <FirstBrowser home={setup} checkHome={check} bind:scan />
  {:else}
    <AppHeader />
    <h1>Home connection</h1>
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
      <p role="status" id="preparation" data-ready={ready || undefined}>{preparation}</p>
    </details>
  </aside>
  <noscript>Enable JavaScript to check the connection.</noscript>
</main>
