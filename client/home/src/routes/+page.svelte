<script lang="ts">
  import { onMount } from "svelte";
  import { probe, type Instance } from "../../probe";
  import FirstBrowser from "./FirstBrowser.svelte";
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
  <title>Home connection · Mood Observer</title>
</svelte:head>

<main>
  <header>Mood Observer <span>Test instance</span></header>
  {#if setup?.origin.startsWith("https://") && ready}
    <FirstBrowser home={setup} checkHome={check} bind:scan />
    <h2>Home connection</h2>
  {:else}
    <h1>Home connection</h1>
  {/if}
  <section aria-label="Connection check">
    <p role="status" id="status">{status}</p>
    <button id="retry" disabled={status === "Checking…"} onclick={check}>Retry</button>
  </section>
  <dl>
    <dt>Expected instance</dt>
    <dd id="instance">{setup?.instance}</dd>
    <dt>Service address</dt>
    <dd id="service">{setup?.origin}</dd>
  </dl>
  <p role="status" id="preparation" data-ready={ready || undefined}>{preparation}</p>
  <noscript>Enable JavaScript to check the connection.</noscript>
</main>
