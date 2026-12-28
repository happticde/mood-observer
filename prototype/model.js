// One synthetic account. All devices and the home service live only in this tab.
class DailyExample {
  day = 0;
  minutes = 480;
  sequence = 0;
  home = new Map();
  devices = {};

  constructor(settings) {
    // Setup represents a successful first sync with both devices at home.
    const id = ++this.sequence;
    this.home.set(id, { id, day: 0, device: "desktop", kind: "settings", settings });
    for (const name of ["desktop", "phone"]) {
      this.devices[name] = {
        connection: "home", signedIn: true, log: new Map(this.home),
        opened: null, acknowledged: settings.prompt, peerPrompt: settings.prompt,
      };
    }
    this.open("desktop");
  }

  get local() { return this.devices[this.device]; }
  get other() { return this.device === "phone" ? "desktop" : "phone"; }
  get edits() { return [...this.local.log.values()].sort((a, b) => a.id - b.id); }
  get settings() {
    const settings = { activation: "hold" };
    for (const edit of this.edits) {
      if (edit.kind === "settings") Object.assign(settings, edit.settings);
    }
    return settings;
  }
  get favorites() {
    // Replay explicit choices per indicator in the simulation's action order.
    // Syncing an older device must not replace the other device's whole list.
    let keys = ["break", "lunch"];
    for (const edit of this.edits) {
      if (edit.kind !== "favorite") continue;
      keys = keys.filter(key => key !== edit.key);
      if (edit.starred) keys.unshift(edit.key);
    }
    return keys;
  }
  get pending() { return this.edits.filter(edit => !this.home.has(edit.id)); }
  get today() { return this.edits.filter(edit => edit.day === this.day); }
  get active() {
    const removed = new Set(this.today.filter(e => e.kind === "undo").flatMap(e => e.targets));
    return this.today.filter(e => e.kind === "entry" && !removed.has(e.id));
  }
  get entries() {
    // Merge concurrent daily selections only for the same indicator.
    const active = this.active;
    const daily = new Map(active.filter(e => e.mode === "daily").map(e => [e.key, e]));
    return active.filter(e => e.mode !== "daily" || e === daily.get(e.key));
  }
  get comparisons() {
    // The shared simulation assigns IDs in capture order, even within one minute.
    return this.today.filter(e => e.kind === "answer").reverse();
  }
  get answeredHere() { return this.comparisons.some(c => c.device === this.device); }
  get decidedToday() { return this.today.some(e => e.kind === "answer" || e.kind === "skip"); }

  get handover() {
    const peer = this.other === "phone" ? "Phone" : "Desktop";
    const here = this.device === "phone" ? "Phone" : "Desktop";
    const { prompt } = this.settings;
    const pending = this.pending.some(edit => edit.settings?.prompt);
    // The peer may have received our last synced choice since we last checked.
    const peerMayAsk = this.local.peerPrompt === this.other || this.local.acknowledged === this.other;
    if (peerMayAsk && prompt !== this.other) {
      const state = prompt === "off" ? "Automatic check-ins are off here." : `Daily check-in is active on ${here}.`;
      const first = pending ? ` Sync ${here} first.` : "";
      return `${state} ${peer} may still ask until it syncs at home.${first}`;
    }
    if (prompt === this.other && this.local.peerPrompt !== prompt)
      return `${peer} may not ask yet. Sync both devices at home.`;
    return pending ? "Daily check-in change pending. Sync at home." : "";
  }

  #updatePrompt(previous) {
    if (this.manual) return;
    if (this.settings.prompt !== this.device || this.decidedToday) this.asking = false;
    else if (previous !== this.device) this.asking = true;
  }

  open(device) {
    this.device = device;
    this.manual = false;
    this.asking = this.local.opened !== this.day && this.settings.prompt === device && !this.decidedToday;
    this.local.opened = this.day;
  }

  nextDay() {
    this.day++;
    this.minutes = 480;
    this.asking = false;
  }

  connect(connection) {
    this.local.connection = connection;
    if (connection !== "home") this.local.signedIn = false;
  }

  sync() {
    if (this.local.connection !== "home") return false;
    const previous = this.settings.prompt;
    this.local.signedIn = true;
    for (const edit of this.pending) this.home.set(edit.id, edit);
    this.local.log = new Map(this.home);
    // Learn the other device's last acknowledged choice only through a home sync.
    this.local.peerPrompt = this.devices[this.other].acknowledged;
    this.local.acknowledged = this.settings.prompt;
    this.#updatePrompt(previous);
    return true;
  }

  add(kind, fields) {
    const id = ++this.sequence;
    const minutes = this.minutes;
    this.minutes = Math.min(minutes + 15, 1439);
    const time = String(Math.floor(minutes / 60)).padStart(2, "0") + ":" + String(minutes % 60).padStart(2, "0");
    const edit = { id, day: this.day, time, device: this.device, kind, ...fields };
    this.local.log.set(id, edit);
    return edit;
  }

  configure(settings) {
    // An offline color change says nothing about the choice of prompt device.
    const before = this.settings;
    const changes = Object.entries(settings).filter(([key, value]) => before[key] !== value);
    if (!changes.length) return false;
    this.add("settings", { settings: Object.fromEntries(changes) });
    this.#updatePrompt(before.prompt);
    return true;
  }

  get indicators() {
    const { color, mode } = this.settings;
    return [
      { key: "break", label: "Short break", color, mode },
      { key: "walk", label: "Walk", color: "green", mode: "repeat" },
      { key: "stretch", label: "Stretch", color: "green", mode: "repeat" },
      { key: "yellow", label: "Restlessness", color: "yellow", mode: "repeat" },
      { key: "rush", label: "Time pressure", color: "yellow", mode: "repeat" },
      { key: "red", label: "Overload", color: "red", mode: "repeat" },
      { key: "sleep", label: "Slept well", color: "green", mode: "daily" },
      { key: "lunch", label: "Lunch break", color: "green", mode: "daily" },
      { key: "extra", label: "Overtime", color: "yellow", mode: "daily" },
      { key: "head", label: "Headache", color: "red", mode: "daily" },
    ];
  }

  toggleFavorite(key) {
    this.add("favorite", { key, starred: !this.favorites.includes(key) });
  }

  record(key) {
    const indicator = this.indicators.find(item => item.key === key);
    const selected = this.entries.find(e => e.key === key && e.mode === "daily");
    if (indicator.mode === "daily" && selected) return this.undo(selected.id);
    return this.add("entry", indicator);
  }

  undo(target) {
    const selection = this.entries.find(e => e.id === target && e.mode === "daily");
    const targets = selection
      ? this.active.filter(e => e.mode === "daily" && e.key === selection.key).map(e => e.id)
      : [target];
    return this.add("undo", { targets });
  }

  startCheck() {
    if (this.answeredHere) return;
    this.manual = true;
    this.asking = true;
  }

  skip() {
    if (!this.decidedToday) this.add("skip", {});
    this.asking = false;
    this.manual = false;
  }

  answer(impression) {
    if (!this.asking || this.answeredHere || !["green", "yellow", "red"].includes(impression)) return;
    this.add("answer", { impression, result: this.#calculateSignal() });
    this.asking = false;
    this.manual = false;
  }

  get result() {
    return this.asking || !this.decidedToday ? null : this.#calculateSignal();
  }

  #calculateSignal() {
    const entries = this.entries;
    const color = ["red", "yellow", "green"].find(c => entries.some(e => e.color === c)) ?? "unknown";
    const names = [...new Set(entries.filter(e => e.color === color).map(e => e.label))].join(" and ");
    const reason = {
      red: `Red from ${names}. A single red entry outweighs all other entries.`,
      yellow: `Yellow from ${names}. There are no red entries.`,
      green: `Only green entries so far (${names}).`,
      unknown: "No entries here for today.",
    }[color];
    return { color, reason, provisional: !this.local.signedIn };
  }
}

// Also run the same example under Node without a build or a web server.
if (typeof module !== "undefined") module.exports = DailyExample;
