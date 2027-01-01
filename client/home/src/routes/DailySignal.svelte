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
  const causes = ({ names, more }: Signal) => names.join(", ") + (more ? ` and ${more} more` : "");
</script>

{#snippet badge(color: Signal["color"])}
  <span class={color}><span aria-hidden="true">{labels[color][0]}</span> {labels[color][1]}</span>
{/snippet}

{#snippet explanation(signal: Signal)}
  <p class="reason">
    {#if signal.color === "red"}
      Red from {causes(signal)}. One red entry is enough to make the day red.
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
        <p class="reason">Check in or skip to see today’s result.</p>
      {/if}
      <div class="choices">
        {#if !asking}<button id="check-in" disabled={busy} onclick={ask}>Check in</button>{/if}
        <button id="skip-today" disabled={busy}
          onclick={() => decided ? dismiss() : checkIn(day)}>{decided ? "Close" : "Skip for today"}</button>
      </div>
    {/if}
    <div id="signal" role="status" aria-atomic="true">
      {#if result}
        <div class="caption">
          <strong>Today’s signal</strong>
          <time id="signal-day" datetime={day}>{day}</time>
        </div>
        <div class="current">
          <h2>{@render badge(result.color)}</h2>
          {#if result.provisional}<strong>Provisional</strong>{/if}
        </div>
        {@render explanation(result)}
        {#if result.provisional}<p class="reason">More entries may arrive when you sync at home.</p>{/if}
      {/if}
    </div>
    {#if result}
      {#if answers.length}
        <ol id="comparisons" aria-label="My check-ins">
          {#each answers as answer (answer.operation)}
            <li>
              <div class="caption">
                <span>{answer.device} · <time datetime={answer.at}>{new Date(answer.at).toLocaleTimeString(undefined,
                  { timeZone: answer.zone })}</time></span>
                <span>{answer.pending ? "Pending sync" : "On home server"}</span>
              </div>
              <p><span>My impression</span> {@render badge(answer.impression)}</p>
              <p><span>Result at check-in</span>
                <span>{@render badge(answer.result.color)}{answer.result.provisional ? " · Provisional" : ""}</span>
              </p>
              <details>
                <summary>Reason at check-in</summary>
                {@render explanation(answer.result)}
              </details>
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
  .caption, li > p, .current { display: flex; align-items: baseline; flex-wrap: wrap; gap: .15rem .5rem; }
  .caption, li > p { justify-content: space-between; }
  .caption { font-size: 13px; color: var(--soft); }
  time { font-variant-numeric: tabular-nums; }
  .caption strong { color: var(--text); font-size: 21px; line-height: 1.24; letter-spacing: -.03em; }
  h2 { font-size: 21px; margin: 0; }
  #question { scroll-margin-top: 6rem; }
  /* Leave room for the sticky save confirmation and the pending switch. */
  #question.handover { scroll-margin-top: 10.5rem; }
  .current { margin: 6px 0; font-size: 14px; }
  .current h2 { font-size: 21px; }
  .reason { color: light-dark(#304e68, #c1d4e6); font-size: 15px; line-height: 1.5; }
  ol { margin: 0; padding: 0; list-style: none; font-size: 14px; }
  li { border-top: 1px solid light-dark(#ccdcea, #37516b); margin-top: 16px; padding-top: 14px; }
  li .caption { margin-bottom: 7px; }
  li > p > span:last-child { margin-left: auto; text-align: right; }
  summary { font-size: 13px; padding-block: 8px; }
  details p { margin: 0; font-size: inherit; }
  .choices { display: flex; justify-content: center; flex-wrap: wrap; gap: 0 .45rem; }
  p { margin: .25rem 0 0; overflow-wrap: anywhere; }
  button { margin-top: .75rem; padding: .55rem .65rem; font-size: 14px; }
  #check-in, #skip-today { background: transparent; color: var(--accent); }
  #skip-today { color: var(--soft); font-weight: 500; }
  .choices:not(.answers) button { margin: 8px 0 -10px; }
  #signal + button, ol + button { padding-inline: 0; margin-top: 4px; }
  .answers { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; }
  .answers button { display: flex; flex-direction: column; align-items: center; justify-content: center;
    padding: 4px; background: light-dark(white, #122335); border: 1px solid light-dark(transparent, #344d64);
    gap: 5px; min-height: 79px; border-radius: 13px; margin-top: 18px; }
  svg { width: 28px; }
  .green, .yellow, .red, .unknown { font-weight: 650; white-space: nowrap; }
  .green { color: light-dark(#227357, #7cdeba); }
  .yellow { color: light-dark(#895912, #f4cd83); }
  .red { color: light-dark(#a24546, #ffa7a9); }
  .unknown { color: light-dark(#496782, #c1d4e6); }
  @media (hover: hover) {
    .answers button:hover { background: light-dark(#edf5fc, #28425c); border-color: light-dark(#a1bbd3, #587b9e); }
    #check-in:hover, #skip-today:hover, summary:hover { text-decoration: underline; }
  }
  @media (max-width: 720px) {
    .daily { padding: 14px 15px; border-radius: 16px; }
    h2, .caption strong { font-size: 17px; }
    .answers { gap: 7px; }
    .answers button { min-height: 48px; margin-top: 10px; flex-direction: row; gap: 6px; border-radius: 10px; }
    svg { width: 22px; }
    .choices:not(.answers) button { margin-top: 0; font-size: 13px; }
  }
  @media (max-width: 365px) {
    .daily { padding-inline: 10px; }
    .answers button { font-size: 13px; gap: 4px; }
    svg { width: 18px; }
  }
</style>
