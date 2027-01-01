<script lang="ts">
  import { tick, type Snippet } from "svelte";
  import type { Choice, Indicator, PromptChoice, RecordingMode } from "../../../indicators";

  let { items, busy, activation, changeMode, prompt, paired, changePrompt, configure, favorites,
    managing = $bindable(false), clearFeedback, children }: {
    items: Choice[];
    busy: boolean;
    activation: RecordingMode;
    changeMode: (mode: RecordingMode) => Promise<boolean>;
    prompt: PromptChoice;
    paired: boolean;
    changePrompt: (choice: PromptChoice) => Promise<boolean>;
    configure: (item: Indicator, versions: string[]) => Promise<boolean>;
    favorites: () => void;
    clearFeedback: () => void;
    managing: boolean;
    children?: Snippet;
  } = $props();

  let editor = $state<{ item: Indicator; versions: string[]; alternatives: Indicator[] }>();
  let nameInput = $state<HTMLInputElement>();
  let add = $state<HTMLButtonElement>();
  const normalized = (name: string) => name.trim().normalize().toLowerCase();
  const duplicate = $derived.by(() => {
    const draft = editor?.item;
    return draft && items.some(item => item.id !== draft.id && normalized(item.name) === normalized(draft.name));
  });

  async function edit(choice?: Choice) {
    clearFeedback();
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

  $effect(() => {
    if (!managing) editor = undefined;
  });

  async function manage() {
    managing = true;
    await tick();
    add?.focus();
  }
</script>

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
{:else if managing}
  <div class="tools">
    <button id="add-indicator" bind:this={add} disabled={busy} onclick={() => edit()}>Add indicator</button>
    <button class="secondary" disabled={busy} onclick={() => managing = false}>Back to settings</button>
  </div>
  {#each items as item (item.id)}
    <div class="configured-indicator" data-name={item.name}>
      <div>{item.name}<small>{item.color} · {item.mode === "event" ? "Event" : "Daily attribute"}</small></div>
      <button class="edit-indicator secondary" disabled={busy} onclick={() => edit(item)}>
        {item.alternatives.length ? "Resolve" : item.duplicate ? "Rename" : "Edit"}
      </button>
    </div>
  {:else}
    <p>Adding your first indicator replaces the default Short break button. Earlier entries stay in your history.</p>
  {/each}
{:else}
  <div class="tools">
    <button id="manage-indicators" class="secondary" disabled={busy} onclick={manage}>Manage indicators</button>
    {#if items.length}
      <button id="favorites" class="secondary" disabled={busy} onclick={favorites}>Edit favorites</button>
    {/if}
  </div>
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
  <small>Sync at home to share this choice with your other devices.</small>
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

  {@render children?.()}
{/if}

<style>
  .tools { display: flex; flex-wrap: wrap; gap: .5rem; margin-block: 1rem; }
  .tools button { flex: 1 1 8rem; }
  .configured-indicator { display: flex; align-items: center; justify-content: space-between;
    padding-block: .6rem; gap: .7rem; border-top: 1px solid var(--line); }
  .configured-indicator div { min-width: 0; font-weight: 600; }
  .edit-indicator { flex-shrink: 0; }
  small { display: block; color: var(--soft); font-weight: 400; }
  label { display: block; font-weight: 600; margin-top: .9rem; }
  p { font-size: .9rem; }
  button { font-size: 14px; padding: .5rem .75rem; }
  .variant { width: 100%; margin-bottom: .35rem; }
</style>
