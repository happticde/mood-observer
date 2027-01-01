<script lang="ts">
  import { onMount, tick } from "svelte";
  import { preset, type Choice, type Indicator, type RecordingMode } from "../../../indicators";

  let { items, busy, activation, repeats, clearResult, favorite, record }: {
    items: Choice[];
    busy: boolean;
    activation: RecordingMode;
    repeats: Map<string, number>;
    clearResult: () => void;
    favorite: (id: string, value: boolean) => Promise<boolean>;
    record: (item?: Choice) => Promise<boolean>;
  } = $props();

  const groups = [
    { mode: "event", title: "Events", id: "events", size: 6 },
    { mode: "daily", title: "Daily attributes", id: "daily", size: 4 },
  ] as const;
  const initial: Choice = { ...preset, order: 0, versions: [], favorite: false, alternatives: [], duplicate: false };
  const pages = $state({ event: 0, daily: 0 });
  let order = $state.raw<Map<string, number>>();
  // Freeze each position on first sight, including choices added in
  // Settings or received during sync while favorites are being edited.
  $effect.pre(() => {
    if (!order) return;
    for (const { id } of items) if (!order.has(id)) order.set(id, order.size);
  });

  const visible = $derived(groups.map(group => {
    const choices = (items.length ? items : [initial]).filter(item => item.mode === group.mode);
    const fixed = order;
    if (fixed) choices.sort((a, b) => (fixed.get(a.id) ?? fixed.size) - (fixed.get(b.id) ?? fixed.size));
    const last = Math.max(0, Math.ceil(choices.length / group.size) - 1);
    const page = Math.min(pages[group.mode], last);
    const tiles = choices.slice(page * group.size, (page + 1) * group.size).map(choice => ({
      choice, daily: choice.mode === "daily", count: repeats.get(choice.id),
      problem: choice.duplicate ? "Rename" : choice.alternatives.length ? "Resolve" : "",
    }));
    return { group, page, last, tiles };
  }));

  async function focusFirst() {
    await tick();
    const first = document.querySelector<HTMLButtonElement>(".indicator button:enabled");
    first?.focus({ preventScroll: true });
    first?.scrollIntoView({ block: "nearest" });
  }

  export function editFavorites() {
    cancel();
    order ??= new Map();
    void focusFirst();
  }

  function done() {
    cancel();
    order = undefined;
    pages.event = pages.daily = 0;
    void focusFirst();
  }

  // Match familiar activities to the lake artwork. Unrecognized names keep a neutral event symbol.
  function eventIcon(name: string) {
    if (/\b(break|pause|tea|coffee)\b/i.test(name))
      return "M4 8h13v6a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5Z M17 9h2a3 3 0 0 1 0 6h-2M3 22h17M8 5V2m5 3V2";
    if (/\b(walk|outside|outdoors|spaziergang)\b/i.test(name))
      return "M12 22v-8M12 17l-3-3M12 14l3-3M12 19C-1 19 5 5 12 2c8 5 13 17 0 17Z";
    if (/\b(stretch|dehnen)\b/i.test(name))
      return "M3 6l9 4 9-4M12 10l-1 5-6 6M11 15l7 6M14 4a2 2 0 1 1-4 0 2 2 0 0 1 4 0Z";
    if (/\b(restless|unruhe)\b/i.test(name)) return "M2 12h4l3-8 5 16 3-8h5";
    if (/\b(time|rush|zeitdruck)\b/i.test(name)) return "M21 13a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM12 9v4l3 2M9 2h6";
    if (/\boverload\b|überlastung/i.test(name)) return "M13 2 4 14h7l-1 8 10-13h-8Z";
    return "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM7 12h10M12 7v10";
  }

  const star = "m12 2 3.1 6.4 7 1-5.1 5 1.2 7-6.2-3.3-6.2 3.3 1.2-7-5.1-5 7-1Z";
  const box = "M7 3h10q4 0 4 4v10q0 4-4 4H7q-4 0-4-4V7q0-4 4-4Z";

  // Keep swipes separate from a hold. Keyboard and assistive activation
  // use the native button click without requiring a timed gesture.
  let press: {
    pointer: number; x: number; y: number; scroll: number; button: HTMLButtonElement | null; moved: boolean;
  } | undefined;
  let holding = $state("");
  let ready = $state(false);
  const hint = $derived(order ? "Star your favorites" : activation === "tap" ? "Tap or click to record"
    : ready ? "Release to record" : "Hold for ½ s, then release");
  let timer: number;
  function cancel() {
    window.clearTimeout(timer);
    // Clear the previous confirmation when the gesture ends. Changing the
    // layout on pointerdown could move the button out from under the finger.
    if (press?.button?.dataset.record) clearResult();
    press = undefined;
    holding = "";
    ready = false;
  }
  onMount(() => cancel);

  function start(event: PointerEvent & { currentTarget: HTMLElement }) {
    cancel();
    if (busy || !event.isPrimary || event.button !== 0 || !(event.target instanceof Element)) return;
    const button = event.target.closest("button");
    event.currentTarget.setPointerCapture(event.pointerId);
    press = { pointer: event.pointerId, x: event.clientX, y: event.clientY, scroll: window.scrollY, button, moved: false };
    if (activation === "hold" && button?.dataset.record && !button.disabled) {
      holding = button.dataset.record;
      timer = window.setTimeout(() => { ready = true; }, 500);
    }
  }

  function move(event: PointerEvent) {
    if (press?.pointer !== event.pointerId || Math.hypot(event.clientX - press.x, event.clientY - press.y) <= 10) return;
    press.moved = true;
    window.clearTimeout(timer);
    holding = "";
    ready = false;
  }

  function release(event: PointerEvent, mode: Indicator["mode"], page: number, last: number) {
    if (press?.pointer !== event.pointerId) return;
    const { button, moved, x, y, scroll } = press;
    const activate = button && (!button.dataset.record || activation === "tap" || ready);
    cancel();
    if (busy || scroll !== window.scrollY) return;
    const dx = event.clientX - x, dy = event.clientY - y;
    if (Math.abs(dx) >= 38 && Math.abs(dx) > Math.abs(dy) * 1.5)
      pages[mode] = Math.max(0, Math.min(last, page - Math.sign(dx)));
    else if (activate && !moved && Math.hypot(dx, dy) <= 10 &&
        button.contains(document.elementFromPoint(event.clientX, event.clientY))) button.click();
  }
</script>

<svelte:window onblur={cancel} onscroll={() => { if (press && press.scroll !== window.scrollY) cancel(); }} />
<svelte:document onvisibilitychange={cancel} />

{#each visible as { group, tiles, page, last }}
  {#if tiles.length}
    <section id={group.id}>
      <div class="tools">
        <h2 id={group.id + "-title"}>{group.title}</h2>
        {#if group.mode === "event" || !visible[0].tiles.length}
          <span class="hint">{hint}</span>
        {/if}
        {#if last > 0}
          <div class="pager">
            <button class="previous-page" disabled={busy || page === 0} aria-label={"Previous " + group.title}
              onclick={() => pages[group.mode] = page - 1}>‹</button>
            <span aria-live="polite">{page + 1} / {last + 1}</span>
            <button class="next-page" disabled={busy || page === last} aria-label={"Next " + group.title}
              onclick={() => pages[group.mode] = page + 1}>›</button>
          </div>
        {/if}
      </div>
      <!-- Pointer release already activates the intended button. Suppress
           the extra touch click after feedback or paging moves the controls. -->
      <div class="strip" role="group" aria-labelledby={group.id + "-title"}
        onpointerdown={start} onpointermove={move} onpointerup={event => release(event, group.mode, page, last)}
        ontouchend={event => { if (event.cancelable) event.preventDefault(); }}
        onpointercancel={cancel} onlostpointercapture={cancel} oncontextmenu={event => event.preventDefault()}>
        {#each tiles as { choice, daily, count, problem } (choice.id)}
          <div class="indicator" data-name={choice.name} data-mode={choice.mode} data-color={choice.color}
            data-favorite={String(choice.favorite)}>
            <button id={choice === initial ? "save" : undefined}
              class={[order ? "favorite-indicator" : "record-indicator", { holding: holding === choice.id, ready: holding === choice.id && ready }]}
              data-record={order ? undefined : choice.id} disabled={busy || (!order && !!problem)}
              aria-label={order ? "Favorite " + choice.name : undefined}
              aria-pressed={order ? choice.favorite : daily ? !!choice.selection : undefined}
              onkeydown={e => { if (e.key === "Enter" && e.repeat) e.preventDefault(); }}
              onclick={event => {
                if (event.detail !== 0 || busy) return;
                if (order) void favorite(choice.id, !choice.favorite);
                else void record(choice === initial ? undefined : choice);
              }}>
              <svg aria-hidden="true" viewBox="0 0 24 24" fill={order && choice.favorite ? "currentColor" : "none"}
                stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round">
                <path d={order ? star : daily ? choice.selection ? "M4 12l5 5L20 6" : box : eventIcon(choice.name)} />
              </svg>
              <span class="label">{choice.name}</span>
              {#if !order}
                <span class="color">{choice.color}</span>
                {#if !daily && count}<span class="repeat">{count}</span>{/if}
                {#if problem}<small>{problem} in Settings</small>{/if}
              {/if}
            </button>
          </div>
        {/each}
      </div>
    </section>
  {/if}
{/each}
{#if order}
  <button id="edit-favorites" disabled={busy} onclick={done}>Done</button>
{/if}

<style>
  .tools, .pager { display: flex; align-items: center; }
  .tools { min-height: 32px; flex-wrap: wrap; gap: 0 8px; margin-bottom: 12px; }
  .hint, .pager { font-size: 14px; color: var(--soft); }
  h2 { margin: 0 auto 0 0; font-weight: 620; }
  .pager { margin-left: auto; }
  .pager button { min-width: 44px; padding: 0; font-size: 1.5rem; background: transparent; color: var(--accent); }
  .strip {
    display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 10px;
    touch-action: pan-y pinch-zoom; user-select: none; -webkit-user-select: none; -webkit-touch-callout: none;
  }
  .indicator { background: var(--surface); border-radius: 16px; display: flex; }
  .indicator button {
    display: flex; position: relative; flex-direction: column; justify-content: center; align-items: center;
    width: 100%; min-width: 0; min-height: 100px; padding: 10px 4px; gap: 7px; color: var(--text);
    background: transparent; border: 1px solid var(--line); border-radius: inherit; overflow: hidden;
    font-size: 15px; font-weight: 530; letter-spacing: -.2px; line-height: 1.25;
  }
  .indicator button:focus-visible { outline-offset: -4px; }
  .label { min-width: 0; max-width: 100%; overflow-wrap: anywhere; }
  svg { width: 26px; flex-shrink: 0; color: light-dark(#39698e, #a5d6ff); }
  .repeat { position: absolute; top: 7px; right: 10px; color: var(--soft); font-size: 12px; font-variant-numeric: tabular-nums; }
  .repeat::after { content: "×"; }
  .color { position: absolute; top: 10px; left: 10px; width: 7px; height: 7px; border-radius: 50%; font-size: 0; }
  [data-color="green"] .color { background: light-dark(#368457, #7cdeba); }
  [data-color="yellow"] .color { background: light-dark(#dda80d, #f4cd83); }
  [data-color="red"] .color { background: light-dark(#cb5249, #ffa7a9); }
  #events + #daily { margin-top: 28px; }
  #daily .strip { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  #daily .indicator { border-radius: 13px; }
  #daily .indicator button {
    flex-direction: row; justify-content: flex-start; min-height: 52px; text-align: left;
    padding: 8px 14px; gap: 10px; font-weight: 470;
  }
  #daily .color { position: static; flex-shrink: 0; margin-left: auto; }
  #daily svg { width: 19px; }
  #edit-favorites { margin-top: 16px; width: 100%; }
  @media (hover: hover) {
    .indicator button:hover { background: var(--wash); border-color: var(--focus); }
  }
  .indicator :is([aria-pressed=true], .holding, .ready) { background: var(--wash); border-color: var(--focus); color: var(--accent); }
  .holding::after {
    content: ""; position: absolute; inset: auto 0 0; height: 4px; background: var(--accent);
    transform-origin: left; animation: hold .5s linear;
  }
  @keyframes hold { from { transform: scaleX(0); } }
  @media (prefers-reduced-motion: reduce) { .holding::after { animation: none; } }
  @media (max-width: 720px) {
    .tools { min-height: 26px; margin-bottom: 7px; }
    .hint { font-size: 12px; }
    .indicator { border-radius: 12px; }
    .strip { gap: 7px; }
    .indicator button { min-height: 76px; gap: 6px; font-size: 14px; padding-block: 8px; }
    svg { width: 23px; }
    .repeat { top: 5px; right: 7px; font-size: 11px; }
    .color { top: 8px; left: 7px; }
    #events + #daily { margin-top: 19px; }
    #daily .indicator button { min-height: 46px; gap: 7px; padding-inline: 10px; }
  }
  @media (max-width: 365px) {
    .hint { font-size: 11px; }
    .indicator button { font-size: 13px; }
    #daily .indicator button { padding-inline: 7px; }
  }
</style>
