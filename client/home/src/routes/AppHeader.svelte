<script lang="ts">
  import { onMount, type Snippet } from "svelte";
  import { applyAppearance, saveAppearance, type Appearance } from "../../appearance";

  let { pending, lock, children, onSettings, openSync, managing = false }: {
    pending?: number;
    openSync?: () => void;
    lock?: () => void;
    children?: Snippet;
    onSettings?: (open: boolean) => void;
    managing?: boolean;
  } = $props();
  const options = [["system", "System"], ["light", "Light"], ["dark", "Dark"]] as const;
  let dialog: HTMLDialogElement;
  let mode = $state<Appearance>("system");
  let systemDark = $state(false);
  let dark = $derived(mode === "system" ? systemDark : mode === "dark");
  let temporary = $state(false);
  let saving = $state(false);
  let revision = 0;

  export function close() {
    dialog.close();
    onSettings?.(false);
  }

  onMount(() => {
    const saved = document.documentElement.dataset.appearance;
    if (saved === "dark" || saved === "light") mode = saved;
    const media = matchMedia("(prefers-color-scheme: dark)");
    const follow = () => { systemDark = media.matches; };
    follow();
    media.addEventListener("change", follow);
    return () => media.removeEventListener("change", follow);
  });

  async function choose(next: Appearance) {
    const current = ++revision;
    mode = next;
    applyAppearance(mode);
    saving = true;
    try {
      await saveAppearance(mode);
      if (current === revision) temporary = false;
    } catch {
      if (current === revision) temporary = true;
    } finally {
      if (current === revision) saving = false;
    }
  }

  const paths = {
    light: "M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0ZM12 1.5v2m0 17v2M1.5 12h2m17 0h2M4.6 4.6 6 6m12 12 1.4 1.4M4.6 19.4 6 18M18 6l1.4-1.4",
    dark: "M20.9 14.3A9.3 9.3 0 0 1 9.7 3.1a9.3 9.3 0 1 0 11.2 11.2Z",
    system: "M3 4h18v13H3zM12 17v4M8 21h8",
    sync: "M3 10a9 9 0 0 1 15-5l3 3M21 3v5h-5M21 14a9 9 0 0 1-15 5l-3-3M3 21v-5h5",
    settings: "M10 3V2h4l.7 2.7 2 .9 2.6-1.1 2.1 3.6-2 2.1v3.6l2 2.1-2.1 3.6-2.6-1.1-2 .9L14 22h-4l-.7-2.7-2-.9-2.6 1.1-2.1-3.6 2-2.1v-3.6L2.6 8.1l2.1-3.6 2.6 1.1 2-.9Z M15.5 12a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0Z",
    lock: "M5 10h14v11H5zM8 10V7a4 4 0 1 1 8 0v3M12 14v3",
    close: "M6 6l12 12M6 18 18 6",
  };
</script>

{#snippet icon(name: keyof typeof paths)}
  <svg aria-hidden="true" width="21" height="21" viewBox="0 0 24 24" fill="none"
    stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
    <path d={paths[name]} />
  </svg>
{/snippet}

<header>
  <div class="brand">
    <svg viewBox="0 0 34 32" width="32" height="32" fill="none" aria-hidden="true">
      <circle cx="18" cy="12" r="8" fill="light-dark(#f3be66, #fff0c8)" />
      <path stroke="light-dark(#255a82, #92bee2)" stroke-width="2.1" stroke-linecap="round"
        d="M2 17c7-6 14 6 29-3M5 22c8-4 12 5 23-1M11 27c4-1 6 2 11 0" />
    </svg>
    Mood Observer
  </div>
  <div class="tools">
    {#if pending !== undefined}
      <button id="sync-options" aria-label={"Sync options · " + pending + " pending"} title="Sync options"
        aria-haspopup="dialog" onclick={openSync}>
        {@render icon("sync")}
        {#if pending}<span class="pending">{pending}<span>{" pending"}</span></span>{:else}Sync{/if}
      </button>
    {/if}
    <button id="theme" aria-busy={saving} title={dark ? "Switch to light" : "Switch to dark"}
      aria-label={dark ? "Switch to light" : "Switch to dark"}
      onmousedown={event => event.preventDefault()} onclick={() => choose(dark ? "light" : "dark")}>
      {@render icon(dark ? "light" : "dark")}
    </button>
    <button id="settings" title="Settings" aria-label="Settings" aria-haspopup="dialog"
      onclick={() => { onSettings?.(true); dialog.showModal(); }}>{@render icon("settings")}</button>
    {#if lock}
      <button id="lock" title="Lock browser" aria-label="Lock browser" onclick={lock}>{@render icon("lock")}</button>
    {/if}
  </div>
</header>
{#if temporary}<p role="status">Appearance changed for this visit only. Check browser storage.</p>{/if}

<dialog id="appearance" bind:this={dialog} aria-labelledby="settings-title" oncancel={close}>
  <div class="heading">
    <h2 id="settings-title">{managing ? "Indicators" : "Settings"}</h2>
    <button id="close-settings" aria-label="Close settings" onclick={close}>{@render icon("close")}</button>
  </div>
  {#if !managing}
    <p id="look">Appearance on this device</p>
    <div class="looks" role="group" aria-labelledby="look">
      {#each options as [value, label]}
        <button id={"appearance-" + value} aria-pressed={mode === value} onclick={() => choose(value)}>
          {@render icon(value)}{label}
        </button>
      {/each}
    </div>
    {#if temporary}<p role="status">This choice could only be applied for this visit.</p>{/if}
  {/if}
  {@render children?.()}
</dialog>

<style>
  header, .brand, .tools, .heading, button, .looks { display: flex; align-items: center; }
  header, .heading { justify-content: space-between; }
  header { min-height: 82px; flex-wrap: wrap; }
  .brand { gap: 9px; font-size: 19px; font-weight: 650; letter-spacing: -.7px; }
  .tools { gap: 8px; }
  button { background: transparent; color: var(--soft); min-width: 44px; padding: 0; justify-content: center;
    font-size: 14px; gap: 6px; border-radius: 12px; }
  button:hover { background: var(--wash); }
  #sync-options { padding-inline: 10px; }
  .pending { font-variant-numeric: tabular-nums; color: var(--accent); }
  dialog { width: min(430px, 94vw); max-width: 94vw; padding: clamp(14px, 4vw, 26px); }
  h2 { font-size: 23px; margin: 0; }
  p { font-size: 14px; margin: 1rem 0 .45rem; }
  .looks { padding: 4px; background: var(--page); border-radius: 14px; gap: 3px; }
  .looks button { flex: 1; }
  .looks svg { width: 17px; }
  [aria-pressed=true] { color: var(--text); background: light-dark(white, #304d69); box-shadow: 0 1px 5px #1f40661f; }
  @media (max-width: 720px) {
    header { min-height: 62px; }
    .tools { gap: 0; }
    .brand { gap: 5px; font-size: 16px; }
    .brand svg { width: 26px; }
    #sync-options { font-size: 13px; padding-inline: 4px; gap: 4px; }
  }
  @media (max-width: 415px) {
    .pending span { display: none; }
    .pending { min-width: 1.5em; border-radius: 6px; background: var(--wash); }
  }
  @media (max-width: 380px) {
    .brand { font-size: 15px; }
    .brand svg { width: 23px; }
    #sync-options { gap: 2px; font-size: 12px; padding: 0; }
    #sync-options svg { width: 17px; }
    .tools button { min-width: 37px; padding: 0; }
    .looks button { flex-direction: column; font-size: 13px; min-height: 54px; }
  }
</style>
