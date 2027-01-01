<script lang="ts">
  import { onMount, tick } from "svelte";
  import type { Choice, Indicator, PromptChoice, RecordingMode } from "../../../indicators";

  let { items, busy, activation, changeMode, prompt, paired, changePrompt, clearResult, configure, favorite, record }: {
    items: Choice[];
    busy: boolean;
    activation: RecordingMode;
    changeMode: (mode: RecordingMode) => Promise<boolean>;
    prompt: PromptChoice;
    paired: boolean;
    changePrompt: (choice: PromptChoice) => Promise<boolean>;
    clearResult: () => void;
    configure: (item: Indicator, versions: string[]) => Promise<boolean>;
    favorite: (id: string, value: boolean) => Promise<boolean>;
    record: (item: Choice) => Promise<boolean>;
  } = $props();

  const groups = [
    { mode: "event", title: "Events", id: "events", size: 6 },
    { mode: "daily", title: "Daily attributes", id: "daily", size: 4 },
  ] as const;
  const pages = $state({ event: 0, daily: 0 });
  const visible = $derived(groups.map(group => {
    const choices = items.filter(item => item.mode === group.mode);
    const last = Math.ceil(choices.length / group.size) - 1;
    const page = Math.min(pages[group.mode], last);
    return { group, page, last, choices: choices.slice(page * group.size, (page + 1) * group.size) };
  }));
  let editor = $state<{ item: Indicator; versions: string[]; alternatives: Indicator[] }>();
  let nameInput = $state<HTMLInputElement>();
  let add = $state<HTMLButtonElement>();
  const normalized = (name: string) => name.trim().normalize().toLowerCase();
  const duplicate = $derived.by(() => {
    const draft = editor?.item;
    return draft && items.some(item => item.id !== draft.id && normalized(item.name) === normalized(draft.name));
  });

  async function edit(choice?: Choice) {
    const fresh: Indicator = { id: "", name: "", color: "green", mode: "event" };
    const { id, name, color, mode } = choice ?? fresh;
    editor = { item: { id, name, color, mode }, versions: choice?.versions ?? [], alternatives: choice?.alternatives ?? [] };
    await tick();
    nameInput?.focus();
  }

  async function close() {
    editor = undefined;
    await tick();
    add?.focus();
  }

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    if (!editor || busy || duplicate || !editor.item.name.trim()) return;
    const { item, versions } = editor;
    if (await configure({ ...item, name: item.name.trim() }, [...versions])) await close();
  }

  async function star(choice: Choice) {
    if (await favorite(choice.id, !choice.favorite)) pages[choice.mode] = 0;
  }

  // Keep swipes separate from a hold. Keyboard and assistive activation
  // use the native button click without requiring a timed gesture.
  let press: { pointer: number; x: number; y: number; button: HTMLButtonElement | null; moved: boolean } | undefined;
  let holding = $state("");
  let ready = $state(false);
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
    press = { pointer: event.pointerId, x: event.clientX, y: event.clientY, button, moved: false };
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
    const { button, moved, x, y } = press;
    const activate = button && (!button.dataset.record || activation === "tap" || ready);
    cancel();
    if (busy) return;
    const dx = event.clientX - x, dy = event.clientY - y;
    if (Math.abs(dx) >= 38 && Math.abs(dx) > Math.abs(dy) * 1.5)
      pages[mode] = Math.max(0, Math.min(last, page - Math.sign(dx)));
    else if (activate && !moved && Math.hypot(dx, dy) <= 10 &&
        button.contains(document.elementFromPoint(event.clientX, event.clientY))) button.click();
  }
</script>

<svelte:window onblur={cancel} />
<svelte:document onvisibilitychange={cancel} />

{#if editor}
  <form onsubmit={submit} autocomplete="off">
    {#if editor.alternatives.length}
      <h2>Resolve different edits</h2>
      <p>These versions were edited separately. Choose or edit the version to keep, then save it.</p>
      {#each editor.alternatives as option}
        <button type="button" class="variant" disabled={busy} onclick={() => { if (editor) editor.item = { ...option }; }}>
          {option.name} · {option.color} · {option.mode === "event" ? "event" : "daily attribute"}
        </button>
      {/each}
    {:else}
      <h2>{editor.item.id ? "Edit indicator" : "Add an indicator"}</h2>
    {/if}
    <label for="indicator-name">Name</label>
    <input id="indicator-name" maxlength="64" required spellcheck="false" disabled={busy}
      bind:this={nameInput} bind:value={editor.item.name} aria-invalid={duplicate || undefined} />
    {#if duplicate}<p role="alert">Choose a name you haven’t used yet.</p>{/if}
    <label for="indicator-color">Color</label>
    <select id="indicator-color" disabled={busy} bind:value={editor.item.color}>
      <option value="green">Green</option>
      <option value="yellow">Yellow</option>
      <option value="red">Red</option>
    </select>
    <label for="indicator-mode">Recording mode</label>
    <select id="indicator-mode" disabled={busy} bind:value={editor.item.mode}>
      <option value="event">Event · repeatable</option>
      <option value="daily">Daily attribute · once a day</option>
    </select>
    <p>Past entries keep their original name, color and mode.</p>
    <div class="tools">
      <button id="save-indicator" type="submit" disabled={busy || duplicate || !editor.item.name.trim()}>Save indicator</button>
      <button id="cancel-indicator" type="button" disabled={busy} onclick={close}>Cancel</button>
    </div>
  </form>
{:else}
  <div class="tools">
    {#if items.length}
      <span>{activation === "tap" ? "Tap or click to record" : ready ? "Release to record" : "Hold for ½ s, then release"}</span>
    {/if}
    <button id="add-indicator" bind:this={add} disabled={busy} onclick={() => edit()}>Add indicator</button>
  </div>
  {#each visible as { group, choices, page, last }}
    {#if choices.length}
      <div id={group.id}>
        <div class="tools">
          <h2 id={group.id + "-title"}>{group.title}</h2>
          {#if last > 0}
            <button class="previous-page" disabled={busy || page === 0} aria-label={"Previous " + group.title}
              onclick={() => pages[group.mode] = page - 1}>‹</button>
            <span aria-live="polite">{page + 1} / {last + 1}</span>
            <button class="next-page" disabled={busy || page === last} aria-label={"Next " + group.title}
              onclick={() => pages[group.mode] = page + 1}>›</button>
          {/if}
        </div>
        <!-- Pointer release already activates the intended button. Suppress
             the extra touch click after feedback or paging moves the controls. -->
        <div class="strip" role="group" aria-labelledby={group.id + "-title"}
          onpointerdown={start} onpointermove={move} onpointerup={event => release(event, group.mode, page, last)}
          ontouchend={event => { if (event.cancelable) event.preventDefault(); }}
          onpointercancel={cancel} onlostpointercapture={cancel} oncontextmenu={event => event.preventDefault()}>
          {#each choices as choice (choice.id)}
            <div class="indicator" data-name={choice.name} data-mode={choice.mode} data-color={choice.color}>
              <button class={["record-indicator", { holding: holding === choice.id, ready: holding === choice.id && ready }]}
                data-record={choice.id} disabled={busy || choice.duplicate || !!choice.alternatives.length}
                aria-pressed={choice.mode === "daily" ? !!choice.selection : undefined}
                onkeydown={e => { if (e.key === "Enter" && e.repeat) e.preventDefault(); }}
                onclick={event => { if (event.detail === 0) void record(choice); }}>
                <span aria-hidden="true">{choice.mode === "event" ? "+" : choice.selection ? "✓" : "□"}</span>
                {choice.name}
                <small>{choice.color}{choice.duplicate ? " · Same name" : ""}</small>
              </button>
              <button class="edit-indicator" disabled={busy} onclick={() => edit(choice)}>
                {choice.alternatives.length ? "Resolve" : choice.duplicate ? "Rename" : "Edit"}
              </button>
              <button class="favorite-indicator" aria-label={"Favorite " + choice.name} aria-pressed={choice.favorite}
                disabled={busy} onclick={() => star(choice)}>{choice.favorite ? "★" : "☆"}</button>
            </div>
          {/each}
        </div>
      </div>
    {/if}
  {/each}
  <details>
    <summary>Personal preferences</summary>
    {#if items.length}
      <label for="activation">How to record</label>
      <select id="activation" value={activation} disabled={busy} onchange={event => {
        const mode = event.currentTarget.value;
        // Keep the saved choice visible if the local transaction fails.
        event.currentTarget.value = activation;
        if (mode === "hold" || mode === "tap") void changeMode(mode);
      }}>
        <option value="hold">Hold for ½ s and release</option>
        <option value="tap">Tap or click once</option>
      </select>
      <small>Applies to your indicators. Sync at home to share this choice with your other devices.</small>
    {/if}
    <label for="daily-prompt">Daily check-in on</label>
    <select id="daily-prompt" value={prompt} disabled={busy} onchange={event => {
      const choice = event.currentTarget.value;
      event.currentTarget.value = prompt;
      if (choice === "off" || choice === "desktop" || choice === "phone") void changePrompt(choice);
    }}>
      <option value="off">Off</option>
      <option value="desktop">Desktop</option>
      {#if paired}<option value="phone">Phone</option>{/if}
    </select>
    <small>Ask once a day after unlock. You can always check in manually.
      {paired ? "Sync both devices at home to share this choice." : "Pair a phone to choose it here."}</small>
  </details>
{/if}

<style>
  .tools { display: flex; align-items: center; flex-wrap: wrap; gap: .45rem; margin-block: .9rem .5rem; font-size: .9rem; }
  .tools span:first-child, h2 { margin-right: auto; }
  h2 { margin-block: 0; font-size: 1.05rem; }
  form { margin-top: 1rem; }
  details { margin-top: 1rem; }
  label { display: block; font-weight: 600; margin-top: .75rem; }
  p { font-size: .9rem; }
  button {
    background: transparent; color: var(--accent); padding: .5rem .75rem;
    min-height: 44px; min-width: 44px; overflow-wrap: anywhere;
  }
  .variant, .tools button { border: 1px solid currentColor; }
  .variant { width: 100%; margin-bottom: .35rem; }
  #save-indicator { background: var(--accent); color: var(--on-accent); }
  button:disabled { cursor: default; }
  button:focus-visible { outline-offset: -4px; }
  .previous-page, .next-page { font-size: 1.4rem; line-height: 1; }
  #events, #daily { container-type: inline-size; }
  #events + #daily { margin-top: 1.5rem; }
  .strip {
    display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: .6rem;
    touch-action: pan-y pinch-zoom; user-select: none; -webkit-user-select: none; -webkit-touch-callout: none;
  }
  @container (min-width: 18rem) { #events .strip { grid-template-columns: repeat(3, minmax(0, 1fr)); } }
  @container (max-width: 14rem) { .strip { grid-template-columns: 1fr; } }
  .indicator {
    display: grid; grid-template-columns: minmax(0, 1fr) auto; grid-template-rows: 1fr auto; border: 1px solid var(--line);
    border-radius: .7rem; font-size: .9rem; background: var(--surface);
  }
  .record-indicator {
    grid-column: 1 / -1; color: inherit; padding: .6rem .4rem; position: relative; border-bottom: 1px solid var(--line);
    border-radius: .7rem .7rem 0 0;
  }
  small { display: block; font-weight: 500; }
  .record-indicator small::before { content: ""; display: inline-block; width: .55rem; height: .55rem; border-radius: 50%; margin-right: .25rem; }
  [data-color="green"] small::before { background: #368457; }
  [data-color="yellow"] small::before { background: #dda80d; }
  [data-color="red"] small::before { background: #cb5249; }
  .edit-indicator { padding-inline: .1rem; font-size: .8rem; }
  .favorite-indicator { font-size: 1.15rem; padding: .2rem; }
  .tools:first-child { margin-top: 0; }
  .tools button { border-color: var(--line); background: var(--surface); }
  @media (max-width: 720px) {
    .strip { gap: 7px; }
    .record-indicator { font-size: .85rem; padding-inline: .2rem; }
    .indicator button { min-width: 0; }
    .favorite-indicator { width: 39px; }
  }
  [aria-pressed=true], .ready { background: var(--wash); }
  .holding::after {
    content: ""; position: absolute; inset: auto 5% 0; height: 3px; background: var(--accent);
    transform-origin: left; animation: hold .5s linear;
  }
  @keyframes hold { from { transform: scaleX(0); } }
  @media (prefers-reduced-motion: reduce) { .holding::after { animation: none; } }
</style>
