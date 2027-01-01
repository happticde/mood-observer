<script lang="ts">
  import { onMount } from "svelte";
  import type { firstBrowser } from "../../first-browser";

  type History = Awaited<ReturnType<ReturnType<typeof firstBrowser>["history"]>>;
  let { history, busy, undo, move }: {
    history: History;
    busy: boolean;
    undo: (operation: string) => Promise<boolean>;
    move: (operation: string, day: string) => Promise<boolean>;
  } = $props();
  let persistence = $state("Checking storage…");
  let persistent = $state(false);
  let checking = $state(true);
  const entries = $derived(history.entries.map(entry => ({
    ...entry, time: entry.at ? new Date(entry.at).toLocaleTimeString(undefined, { timeZone: entry.zone }) : "",
  })));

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

{#if history.entries.length}
  <h2>History</h2>
  <ul id="entries" aria-label="Local observations">
    {#each entries as { operation, recovered, indicator: item, otherMeanings,
      day, at, time, zone, recorded, pending, correction, restricted }, i (operation)}
      <li data-operation={operation} data-name={item.name} data-mode={item.mode} data-color={item.color}>
        <b>{i + 1}. {item.name} · {item.color} · {item.mode === "event" ? "event" : "daily attribute"}</b>
        {#each otherMeanings ?? [] as other}
          <b>Also selected as {other.name} · {other.color}</b>
        {/each}
        <div>
          <time datetime={at ?? day}>{day}{#if time}
            {#if recorded === day && zone === history.configuration.zone} · {time}
            {:else}<small>Recorded {recorded} · {time} ({zone})</small>{/if}
          {/if}</time>
          {#if recovered}<span>Recovered (read-only)</span>{/if}
          {#if pending}<strong>Pending sync</strong>{:else if !recovered}<span>On home server</span>{/if}
        </div>
        {#if !recovered && item.mode === "event"}
          <button class="undo" disabled={busy} aria-label={`Undo ${item.name}, entry ${i + 1}, assigned to ${day}`}
            onclick={() => undo(operation)}>Undo</button>
          {#if correction}
            <div class="correction">
              <span>In {history.configuration.zone} this event falls on {correction}.</span>
              <button class="move" disabled={busy} aria-label={`Move to ${correction}, ${item.name}, entry ${i + 1}, from ${day}`}
                onclick={() => move(operation, correction)}>Move to {correction}</button>
            </div>
          {:else if restricted}
            <small>Moving this event requires access to both days. Request earlier history or use a browser with full history.</small>
          {/if}
        {/if}
      </li>
    {/each}
  </ul>
{:else if history.access === "full"}
  <p>This browser has full access to your history. This does not give you administrator rights.</p>
{/if}
{#if history.access === "limited"}
  <details id="configuration">
    <summary>Verified settings · <span id="current-zone">{history.configuration.zone}</span></summary>
    <p>{history.configuration.indicators.join(", ")}</p>
  </details>
{/if}
{#if history.provisional}<p id="history-gap" role="status">Some history may still be missing. You can record within your access.</p>{/if}
{#if history.conflict}<p role="status">An entry changed elsewhere. A pending edit needs review.</p>{/if}
<p id="persistence" role="status">{persistence} Clearing site data can erase pending edits.</p>
{#if !persistent}
  <button id="persist" disabled={checking} onclick={() => check(true)}>Request persistent storage</button>
{/if}
<small>Test encryption only. Use synthetic data.</small>

<style>
  h2 { margin: 0; }
  ul { margin-top: .25rem; padding: 0; list-style: none; }
  li { border-bottom: 1px solid var(--line); padding: .65rem 0; display: flex; flex-wrap: wrap; gap: .25rem .75rem; justify-content: space-between; }
  b { flex-basis: 100%; font-weight: 600; overflow-wrap: anywhere; }
  time, time small { display: block; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
  time small { margin-top: 0; }
  .correction { display: flex; flex-wrap: wrap; align-items: center; gap: .5rem; font-size: .93rem; overflow-wrap: anywhere; }
  li > div { min-width: 0; }
  .undo { align-self: center; padding-inline: .85rem; }
  strong { color: var(--accent); }
  p { font-size: .95rem; overflow-wrap: anywhere; }
  small { display: block; margin-top: .75rem; }
  button { background: transparent; color: var(--accent); border: 1px solid currentColor; font-size: .93rem; min-height: 44px; }
</style>
