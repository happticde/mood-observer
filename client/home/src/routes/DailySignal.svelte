<script lang="ts">
  import { dailySignal, type Signal } from "../../../daily-signal";
  import type { Indicator } from "../../../indicators";
  import type { firstBrowser } from "../../first-browser";

  type History = Awaited<ReturnType<ReturnType<typeof firstBrowser>["history"]>>;
  let { history, day, busy, asking, ask, dismiss, checkIn }: {
    history: History;
    day: string;
    busy: boolean;
    asking: boolean;
    ask: () => void;
    dismiss: () => void;
    checkIn: (day: string, impression?: Indicator["color"]) => Promise<void>;
  } = $props();
  const impressions = ["green", "yellow", "red"] as const;
  const labels = {
    green: ["●", "Green"], yellow: ["▲", "Yellow"], red: ["◆", "Red"], unknown: ["?", "Unknown"],
  };
  const allowed = $derived(history.access === "full" || (history.firstDay && day >= history.firstDay));
  const answers = $derived(history.answers.filter(answer => answer.day === day));
  const decided = $derived(history.skipped.includes(day) || answers.length > 0);
  const result = $derived(!asking && decided ? dailySignal(day, history) : undefined);
  const automatic = $derived(history.automaticDay === day);
  function showQuestion(title: HTMLElement) {
    if (!automatic) return;
    title.focus({ preventScroll: true });
    // Keep the lake and controls in view when the question and first row already fit.
    const first = document.querySelector(".record-indicator")?.getBoundingClientRect();
    if (title.getBoundingClientRect().top < 0 || !first || first.bottom > innerHeight)
      title.scrollIntoView({ block: "start" });
  }
  const causes = ({ names, more }: Signal) => names.join(" and ") + (more ? ` and ${more} more` : "");
</script>

{#snippet badge(color: Signal["color"])}
  <span class={color}><span aria-hidden="true">{labels[color][0]}</span> {labels[color][1]}</span>
{/snippet}

{#snippet explanation(signal: Signal)}
  <p>
    {#if signal.color === "red"}
      Red from {causes(signal)}. A single red entry outweighs all other entries.
    {:else if signal.color === "yellow"}
      Yellow from {causes(signal)}. There are no red entries.
    {:else if signal.color === "green"}
      Only green entries so far ({causes(signal)}).
    {:else}
      No entries here for today.
    {/if}
  </p>
{/snippet}

{#if allowed}
  <div class="daily">
    {#if !result}
      {#if asking}
        <small>Optional check-in</small>
        <h2 id="question" class={{ handover: !!history.handover }} tabindex="-1" {@attach showQuestion}>How does today feel?</h2>
        <div class="choices answers">
          {#each impressions as color}
            <button id={"answer-" + color} class={color} disabled={busy} onclick={() => checkIn(day, color)}>
              <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                stroke-width="1.65" stroke-linecap="round">
                <circle cx="12" cy="12" r="10" />
                <path d="M8 10h.3M16 10h.3" />
                <path d={color === "green" ? "M8 14q4 5 8 0" : color === "yellow" ? "M9 15h6" : "M8 16q4-5 8 0"} />
              </svg>
              {labels[color][1]}
            </button>
          {/each}
        </div>
      {:else}
        <h2>Daily check-in</h2>
        <p>Your result stays hidden until you check in or skip for today.</p>
      {/if}
      <div class="choices">
        {#if !asking}<button id="check-in" disabled={busy} onclick={ask}>Check in</button>{/if}
        <button id="skip-today" disabled={busy}
          onclick={() => decided ? dismiss() : checkIn(day)}>Skip for today</button>
      </div>
    {/if}
    <div id="signal" role="status" aria-atomic="true">
      {#if result}
        <div class="caption">
          <strong>Today’s signal{result.provisional ? " · Provisional" : ""}</strong>
          <time id="signal-day" datetime={day}>{day}</time>
        </div>
        <h2>{@render badge(result.color)}</h2>
        {@render explanation(result)}
        {#if result.provisional}<p>Other entries may arrive when you sync at home.</p>{/if}
      {/if}
    </div>
    {#if result}
      {#if answers.length}
        <h3 id="check-ins">My check-ins</h3>
        <ol id="comparisons" aria-labelledby="check-ins">
          {#each answers as answer (answer.operation)}
            <li>
              <div class="caption">
                <strong><time datetime={answer.at}>{new Date(answer.at).toLocaleTimeString(undefined,
                  { timeZone: answer.zone })}</time> · {answer.device}</strong>
                <span>{answer.pending ? "Pending sync" : "On home server"}</span>
              </div>
              <p>My impression {@render badge(answer.impression)}</p>
              <p>Result at check-in {@render badge(answer.result.color)}
                {#if answer.result.provisional} · Provisional{/if}</p>
              {@render explanation(answer.result)}
            </li>
          {/each}
        </ol>
      {/if}
      {#if !answers.some(answer => answer.here)}
        <button id="check-in" disabled={busy} onclick={ask}>Check in</button>
      {/if}
    {/if}
  </div>
{/if}

<style>
  .daily { padding: clamp(16px, 2vw, 25px); border-radius: 20px; background: var(--wash); }
  small { display: block; color: var(--soft); margin-bottom: 6px; }
  .caption { display: flex; flex-wrap: wrap; justify-content: space-between; gap: .15rem 1rem; font-size: .9rem; }
  h2 { font-size: 21px; margin: 0; }
  #question { scroll-margin-top: 6rem; }
  /* Leave room for the sticky save confirmation and the pending switch. */
  #question.handover { scroll-margin-top: 10.5rem; }
  #signal h2 { font-size: 1.4rem; margin-top: .25rem; }
  h3 { font-size: 1rem; margin: 1rem 0 .4rem; }
  ol { margin: 0; padding: 0; list-style: none; }
  li { border-top: 1px solid var(--line); padding: .6rem 0; }
  .choices { display: flex; justify-content: center; flex-wrap: wrap; gap: 0 .45rem; }
  p { margin: .25rem 0 0; overflow-wrap: anywhere; }
  button { margin-top: .75rem; padding: .55rem .65rem; font-size: 14px; }
  #skip-today { background: transparent; color: var(--accent); margin-bottom: -10px; }
  .answers { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; }
  .answers button { display: flex; flex-direction: column; align-items: center; justify-content: center;
    padding: 4px; background: light-dark(white, #122335); border: 1px solid var(--line); gap: 5px; min-height: 79px; }
  svg { width: 28px; }
  .green, .yellow, .red, .unknown { font-weight: 650; }
  .green { color: light-dark(#227357, #7cdeba); }
  .yellow { color: light-dark(#895912, #f4cd83); }
  .red { color: light-dark(#a24546, #ffa7a9); }
  @media (max-width: 720px) {
    .daily { padding: 12px; border-radius: 16px; }
    h2 { font-size: 17px; }
    .answers button { min-height: 48px; margin-top: 10px; flex-direction: row; font-size: 13px; gap: 4px; }
    svg { width: 18px; }
    #skip-today { margin-top: 0; }
  }
</style>
