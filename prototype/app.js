"use strict";

const byId = id => document.getElementById(id);
const title = word => word[0].toUpperCase() + word.slice(1);
const colors = { green: "●", yellow: "▲", red: "◆", unknown: "?" };
const routes = { home: "At home", away: "Home server out of reach", offline: "Offline" };
const form = document.querySelector("form");
let app;
const collection = byId("collection");
const advanced = document.querySelector(".picker");
const picker = makePicker(advanced, capture);
const favorites = { phone: ["break", "lunch"], desktop: ["break", "lunch"] };
advanced.addEventListener("pointerdown", () => { byId("status").textContent = ""; });

function showPicker(reset = false) {
  const basic = collection.value === "basic";
  advanced.hidden = basic;
  byId("break").hidden = !basic;
  document.querySelector(".others").hidden = !basic;
  picker.cancel();
  if (!basic) picker.update({
    indicators: app.indicators, entries: app.entries,
    favorites: favorites[app.device], hold: collection.value === "hold",
  }, reset);
}

collection.onchange = () => {
  if (!byId("today").hidden) showPicker(true);
};

function date() {
  // Synthetic calendar days shared by both devices, independent of the host clock.
  return new Date(Date.UTC(2026, 5, 15 + app.day)).toLocaleDateString("en-GB",
    { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });
}

function view(id) {
  picker.cancel();
  for (const screen of ["today", "lock", "setup-view"]) byId(screen).hidden = screen !== id;
  byId("settings").hidden = id !== "today";
  byId("simulator").hidden = id === "setup-view";
  document.querySelector("main").classList.toggle("phone", app.device === "phone");
  for (const name of ["phone", "desktop"])
    byId(name).setAttribute("aria-pressed", String(app.device === name));
  byId("connection").value = app.local.connection;
}

function lock(device) {
  app.device = device;
  view("lock");
  byId("status").textContent = "";
  byId("locked-day").textContent = date();
  byId("locked-title").textContent = title(device) + " locked";
  byId("unlock").focus();
}

form.onsubmit = event => {
  event.preventDefault();
  const settings = { color: byId("color").value, mode: byId("mode").value, prompt: byId("prompt").value };
  let message;
  if (!app) {
    app = new DailyExample(settings);
    message = "Settings synced to both devices.";
  } else {
    message = app.configure(settings) ? "Settings saved here. Pending sync." : "Settings unchanged.";
  }
  view("today");
  render(message, "break");
};

byId("settings").onclick = () => {
  view("setup-view");
  byId("location").textContent = title(app.device) + " · " + routes[app.local.connection];
  byId("heading").textContent = "Settings";
  byId("intro").textContent = "Changes apply to new entries. Sync each device at home to update it.";
  for (const key of ["color", "mode", "prompt"]) byId(key).value = app.settings[key];
  byId("setup").textContent = "Save settings";
  byId("cancel").hidden = false;
  byId("color").focus();
};
byId("cancel").onclick = () => {
  view("today");
  byId("settings").focus();
};
byId("desktop").onclick = () => lock("desktop");
byId("phone").onclick = () => lock("phone");
byId("reopen").onclick = () => lock(app.device);
byId("next").onclick = () => {
  app.nextDay();
  lock(app.device);
};
byId("reset").onclick = () => {
  if (confirm("Clear both sample devices and start again?")) location.reload();
};
byId("unlock").onclick = () => {
  app.open(app.device);
  view("today");
  render("", "break");
};
byId("connection").onchange = event => {
  app.connect(event.target.value);
  if (!byId("today").hidden) render();
};
byId("sync").onclick = () => {
  render(app.sync() ? "Synced with home." : "Sync unavailable. Changes stay on this device.");
};

function delivery(edit) {
  return app.home.has(edit.id) ? "Confirmed" : "Pending";
}

function badge(color) {
  return `<span class="${color}"><span aria-hidden="true">${colors[color]}</span> ${title(color)}</span>`;
}

function checkIn() {
  if (app.asking) {
    return `<p class="eyebrow">Optional check-in</p>
      <h2 id="question" tabindex="-1">How does today feel?</h2>
      <div class="answers">${["green", "yellow", "red"].map(c =>
        `<button id="answer-${c}">${badge(c)}</button>`).join("")}</div>
      <button class="plain" id="skip">Skip today</button>`;
  }
  const check = '<button id="check">Check in</button>';
  const result = app.result;
  if (!result) {
    const chosen = app.settings.prompt === app.device && !app.comparisons.length;
    return `<h2>Daily check-in</h2>
      <p>${app.comparisons.length ? "A saved comparison is available." : "Your first impression is optional."}</p>
      <div class="actions">${check}${chosen ? '<button id="skip">Skip today</button>'
        : '<button id="show">Show today’s result</button>'}</div>`;
  }
  return `<div id="signal" tabindex="-1">
    <p class="eyebrow">Today’s signal${result.provisional ? " · Provisional" : ""}</p>
    <h2>${badge(result.color)}</h2>
    <p>${result.reason}</p>
    ${result.provisional ? "<p>Other entries may arrive when you sync at home.</p>" : ""}
    </div>
    <ul id="comparisons">${app.comparisons.map(c => `<li>
      <small>${title(c.device)} · ${c.time} · ${delivery(c)}</small>
      <div>My impression ${badge(c.impression)}</div>
      <div>Signal then ${badge(c.result.color)}${c.result.provisional ? " · Provisional" : ""}</div>
      <small>${c.result.reason}</small>
    </li>`).join("")}</ul>
    ${app.answeredHere ? "" : check}`;
}

function render(message = "", focus) {
  const { connection, signedIn } = app.local;
  const count = app.pending.length;
  byId("route").textContent = routes[connection];
  byId("queue").textContent = count ? `${count} pending · All days` : "Nothing pending here";
  byId("sync").disabled = connection !== "home";
  byId("sync").textContent = connection !== "home" ? "Sync at home" : signedIn ? "Sync" : "Sign in & sync";
  byId("handover").textContent = app.handover;
  byId("date").textContent = date();
  byId("break").textContent = app.settings.mode === "daily" && app.dailyBreak
    ? "✓ Short break" : "+ Short break";
  if (app.settings.mode === "daily") byId("break").setAttribute("aria-pressed", String(!!app.dailyBreak));
  else byId("break").removeAttribute("aria-pressed");
  showPicker(focus === "break");

  // All markup uses only fixed sample labels, simulated times and predefined choices.
  byId("reflection").innerHTML = checkIn();
  byId("empty").hidden = app.entries.length > 0;
  byId("entries").innerHTML = app.entries.map(e => `<li>
    <time>${e.time}</time>
    <div><strong>${e.label}</strong><small>${title(e.device)} · ${delivery(e)}</small></div>
    <button class="plain" data-undo="${e.id}" aria-label="Undo ${e.label} at ${e.time} on ${title(e.device)}">Undo</button>
    </li>`).join("");
  byId("status").textContent = message;
  if (focus === "break" && !advanced.hidden) advanced.querySelector(".indicator").focus();
  else if (focus) byId(focus).focus();
}

function capture(key) {
  const edit = app.record(key);
  const action = edit.kind === "undo" ? "Selection removed" : "Saved here";
  render(`${action} at ${edit.time} · Pending sync`);
}
for (const key of ["break", "yellow", "red"]) byId(key).onclick = () => capture(key);
byId("entries").onclick = event => {
  const button = event.target.closest("button");
  if (!button) return;
  app.undo(Number(button.dataset.undo));
  render("Entry removed here · Pending sync", "log-title");
};
byId("reflection").onclick = event => {
  const id = event.target.closest("button")?.id;
  if (id === "check") {
    app.startCheck();
    render("", "question");
  } else if (id === "skip" || id === "show") {
    app.reveal();
    render(id === "skip" ? "Skipped for today." : "", "signal");
  } else if (id?.startsWith("answer-")) {
    app.answer(id.slice(7));
    render("Check-in saved here · Pending sync", "signal");
  }
};

if (location.search === "?test/") window.fixture = true;
