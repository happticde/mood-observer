<script lang="ts">
  import { onMount } from "svelte";
  import type { firstBrowser } from "../../first-browser";

  type History = Awaited<ReturnType<ReturnType<typeof firstBrowser>["history"]>>;
  let { history, today, busy, undo, move }: {
    history: History;
    today: string;
    busy: boolean;
    undo: (operation: string) => Promise<boolean>;
    move: (operation: string, day: string) => Promise<boolean>;
  } = $props();
  let persistence = $state("Checking storage…");
  let persistent = $state(false);
  let checking = $state(true);
  let expanded = $state(false);
  const entries = $derived.by(() => {
    const visible = expanded ? history.entries : history.entries.filter(entry => entry.day === today);
    // Number ties within the displayed minute in the model's stable order.
    // Keep the number separate from user names, which can include digits.
    const counts = new Map<string, number>();
    const rows = visible.map(entry => {
      const time = entry.at ? new Date(entry.at).toLocaleTimeString("en-GB", {
        timeZone: entry.zone, hour: "2-digit", minute: "2-digit",
      }) : "—";
      const key = entry.day + time;
      const number = (counts.get(key) ?? 0) + 1;
      counts.set(key, number);
      const description = `entry ${number} on ${entry.day}${entry.at ? " at " + time : ""}, ${entry.indicator.name}`;
      return { ...entry, time, key, number, description };
    });
    return rows.map(row => ({ ...row, tied: counts.get(row.key)! > 1 }));
  });

  const paths = {
    clock: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM12 7v5l3 2",
    cloud: "M6 18a4.5 4.5 0 0 1-1-8.9A7 7 0 0 1 18.5 10 4 4 0 0 1 18 18H6M9 13l2 2 4-4",
    undo: "M8 5 3 10l5 5M3 10h11a6 6 0 0 1 6 6v3",
    lock: "M5 10h14v11H5zM8 10V7a4 4 0 1 1 8 0v3M12 14v3",
  };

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

{#snippet icon(name: keyof typeof paths)}
  <svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d={paths[name]} /></svg>
{/snippet}

<div class="heading">
  <h2>{expanded ? "All entries" : "Today’s entries"}</h2>
  <span id="entry-count">{entries.length}</span>
  {#if history.entries.length || expanded}
    <button id="all-days" aria-expanded={expanded} onclick={() => expanded = !expanded}>
      {expanded ? "Show today only" : "All days & details"}
    </button>
  {/if}
</div>
{#if entries.length}
  <ul id="entries" class={{ expanded }} aria-label={expanded ? "All accessible observations" : "Today’s observations"}>
    {#each entries as { operation, recovered, indicator: item, number, tied, description, otherMeanings,
      day, at, time, zone, recorded, pending, correction, restricted } (operation)}
      <li data-operation={operation} data-name={item.name} data-mode={item.mode} data-color={item.color}>
        <div class="entry">
          <time datetime={at ?? day}>
            {#if expanded}<small>{day}</small>{/if}
            {at ? time : expanded ? "Time unavailable" : "—"}
            {#if expanded && at && (recorded !== day || zone !== history.configuration.zone)}
              <small>Recorded {recorded} · {time} ({zone})</small>
            {/if}
          </time>
          <b>{#if tied}<span class="number">{number}</span> {/if}{item.name}</b>
          <span class="state">
            {#if pending}{@render icon("clock")} Pending sync
            {:else if recovered}{@render icon("lock")} Read-only
            {:else}{@render icon("cloud")} On home server{/if}
          </span>
          {#if !recovered && item.mode === "event"}
            <button class="undo" disabled={busy} aria-label={"Undo " + description}
              title="Undo this entry" onclick={() => undo(operation)}>{@render icon("undo")}</button>
          {/if}
        </div>
        {#if recovered}<small>Recovered (read-only)</small>{/if}
        {#if expanded}
          <div class="meaning">{item.name} · {item.color} · {item.mode === "event" ? "event" : "daily attribute"}</div>
          {#each otherMeanings ?? [] as other}
            <small>Also selected as {other.name} · {other.color}</small>
          {/each}
          {#if !recovered && item.mode === "event"}
            {#if correction}
              <div class="correction">
                <span>In {history.configuration.zone} this event falls on {correction}.</span>
                <button class="move" disabled={busy} aria-label={`Move to ${correction}, ${description}`}
                  onclick={() => move(operation, correction)}>Move to {correction}</button>
              </div>
            {:else if restricted}
              <small>Moving this event requires access to both days. Request earlier history or use a browser with full history.</small>
            {/if}
          {/if}
        {/if}
      </li>
    {/each}
  </ul>
{:else}
  <p>{expanded ? "No entries yet." : "No entries yet today."}</p>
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
  .heading, .entry, .state, .undo { display: flex; align-items: center; }
  .heading { gap: .5rem; flex-wrap: wrap; }
  #all-days { margin-left: auto; }
  h2 { margin: 0; }
  #entry-count, time, .state, small, p, .meaning { color: var(--soft); }
  #entry-count, time { font-variant-numeric: tabular-nums; }
  ul { margin: 6px 0 0; padding: 0; list-style: none; }
  li { border-bottom: 1px solid var(--line); padding-block: 6px; }
  .entry { min-height: 46px; gap: 12px; font-size: 15px; }
  b { font-weight: 500; flex: 1; min-width: 0; }
  .number { display: inline-block; font-size: 12px; font-weight: 600; color: var(--accent);
    background: var(--wash); text-align: center; min-width: 1.5em; border-radius: 6px; }
  time { font-size: 13px; }
  .expanded .entry { flex-wrap: wrap; row-gap: 0; }
  .expanded time { flex-basis: 100%; display: flex; flex-wrap: wrap; gap: 0 .5rem; align-items: baseline; }
  .state { font-size: 12px; gap: 4px; }
  svg { flex: none; }
  button { background: transparent; color: var(--accent); min-height: 44px; font-size: 14px; padding: 0; }
  button:hover { background: var(--wash); }
  .undo { flex: none; justify-content: center; width: 44px; border-radius: 50%; }
  small, .meaning, p, details, .correction { display: block; font-size: 14px; }
  .correction { margin-top: .5rem; }
  .move, #persist { padding-inline: .75rem; background: var(--wash); }
  #persistence { margin: 1rem 0 .4rem; }
  @media (max-width: 900px) {
    .entry { gap: 6px; font-size: 14px; }
    .state { font-size: 11px; gap: 2px; }
    .state svg { width: 15px; }
  }
</style>
