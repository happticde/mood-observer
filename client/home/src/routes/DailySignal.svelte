<script lang="ts">
  import { dailySignal } from "../../../daily-signal";
  import type { firstBrowser } from "../../first-browser";

  type History = Awaited<ReturnType<ReturnType<typeof firstBrowser>["history"]>>;
  let { history, day, busy, skip }: {
    history: History;
    day: string;
    busy: boolean;
    skip: (day: string) => Promise<boolean>;
  } = $props();
  const labels = {
    green: ["●", "Green"], yellow: ["▲", "Yellow"], red: ["◆", "Red"], unknown: ["?", "Unknown"],
  };
  const allowed = $derived(history.access === "full" || (history.firstDay && day >= history.firstDay));
  const result = $derived(history.skipped.includes(day) ? dailySignal(day, history) : undefined);
</script>

{#if allowed}
  <div class="daily">
    {#if !result}
      <div>
        <h2>Daily check-in</h2>
        <p>Your result stays hidden until you skip today’s check-in.</p>
      </div>
      <button id="skip-today" disabled={busy} onclick={() => skip(day)}>Skip for today</button>
    {/if}
    <div id="signal" role="status" aria-atomic="true">
      {#if result}
        <div class="caption">
          <strong>Today’s signal{result.provisional ? " · Provisional" : ""}</strong>
          <time id="signal-day" datetime={day}>{day}</time>
        </div>
        <h2><span class={result.color} aria-hidden="true">{labels[result.color][0]}</span> {labels[result.color][1]}</h2>
        <p>
          {#if result.color === "red"}
            Red from {result.names.join(" and ")}. A single red entry outweighs all other entries.
          {:else if result.color === "yellow"}
            Yellow from {result.names.join(" and ")}. There are no red entries.
          {:else if result.color === "green"}
            Only green entries so far ({result.names.join(" and ")}).
          {:else}
            No entries here for today.
          {/if}
        </p>
        {#if result.provisional}<p>Other entries may arrive when you sync at home.</p>{/if}
      {/if}
    </div>
  </div>
{/if}

<style>
  .daily { margin: 1rem 0; padding: 1rem; border-radius: .75rem; background: light-dark(#e8f1ed, #223637); }
  .caption { display: flex; flex-wrap: wrap; justify-content: space-between; gap: .15rem 1rem; font-size: .9rem; }
  h2 { font-size: 1.05rem; margin: 0; }
  #signal h2 { font-size: 1.4rem; margin-top: .25rem; }
  p { margin: .25rem 0 0; overflow-wrap: anywhere; }
  button { margin-top: .75rem; padding: .6rem 1rem; font-size: .95rem; min-height: 44px;
    background: transparent; color: var(--accent); border: 1px solid currentColor; }
  .green { color: light-dark(#166544, #82ddb2); }
  .yellow { color: light-dark(#835700, #ffd764); }
  .red { color: light-dark(#a22934, #ffa1a6); }
</style>
