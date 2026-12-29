<script lang="ts">
  import { onMount } from "svelte";
  import type { firstBrowser } from "../../first-browser";

  type History = Awaited<ReturnType<ReturnType<typeof firstBrowser>["history"]>>;
  let { history }: { history: History } = $props();
  let persistence = $state("Checking storage…");
  let persistent = $state(false);
  let checking = $state(true);

  async function check(request: boolean) {
    checking = true;
    try {
      persistent = await (request ? navigator.storage.persist() : navigator.storage.persisted());
      persistence = persistent ? "Persistent storage granted."
        : request ? "Persistent storage declined. Storage is temporary."
        : "Storage is temporary. The browser may free space automatically.";
    } catch {
      persistence = "Could not check persistent storage. The browser may free space automatically.";
    } finally { checking = false; }
  }

  onMount(() => { void check(false); });
</script>

{#if history.access === "limited"}
  <p id="configuration">Verified settings · {history.configuration.indicators.join(", ")} · {history.configuration.zone}</p>
{/if}
{#if history.entries.length}
  <h2>History</h2>
  <ul id="entries" aria-label="Local observations">
    {#each history.entries as { indicator: item, otherMeanings, day, at, zone, pending }}
      <li data-name={item.name} data-mode={item.mode} data-color={item.color}>
        <b>{item.name} · {item.color} · {item.mode === "event" ? "event" : "daily attribute"}</b>
        {#each otherMeanings ?? [] as other}
          <b>Also selected as {other.name} · {other.color}</b>
        {/each}
        <time datetime={at ?? day}>
          {day}{at ? " · " + new Date(at).toLocaleTimeString(undefined, { timeZone: zone }) : ""}
        </time>
        {#if pending}<strong>Pending sync</strong>{:else}<span>On home server</span>{/if}
      </li>
    {/each}
  </ul>
{:else if history.access === "full"}
  <p>This browser has full access to your history. This does not give you administrator rights.</p>
{/if}
{#if history.provisional}<p id="history-gap" role="status">Some history may still be missing. You can record now.</p>{/if}
<p id="persistence" role="status">{persistence} Clearing site data can erase pending edits.</p>
{#if !persistent}
  <button id="persist" disabled={checking} onclick={() => check(true)}>Request persistent storage</button>
{/if}
<small>Test encryption only. Use synthetic data.</small>

<style>
  h2 { margin: 1.5rem 0 0; font-size: 1.05rem; }
  ul { margin-top: .25rem; padding: 0; list-style: none; }
  li { border-bottom: 1px solid var(--line); padding: .65rem 0; display: flex; flex-wrap: wrap; gap: .25rem .75rem; justify-content: space-between; }
  b { flex-basis: 100%; font-weight: 600; overflow-wrap: anywhere; }
  time { font-variant-numeric: tabular-nums; }
  strong { color: var(--accent); }
  p { font-size: .95rem; overflow-wrap: anywhere; }
  small { display: block; margin-top: .75rem; }
  button { background: transparent; color: var(--accent); border: 1px solid currentColor; font-size: .93rem; min-height: 44px; }
</style>
