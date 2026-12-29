"use strict";
const element = id => document.getElementById(id);
const phone = location.pathname === "/phone";
const tab = crypto.randomUUID();
const view = element("view");
let id = location.hash.slice(1);
let stage, timer;
if (phone) history.replaceState(null, "", "/phone");
element("device").textContent = phone ? "Phone · Test account" : "Desktop · Signed in to test account";

function button(name, text) {
  const control = document.createElement("button");
  control.id = name;
  control.textContent = text;
  control.className = "secondary";
  view.append(control);
}

function show(state) {
  if (state.stage === stage) return;
  stage = state.stage;
  view.replaceChildren(document.querySelector('template[data-stage="' + stage + '"]').content.cloneNode(true));
  if (stage === "invited") {
    id = state.id;
    element("preview").href = "/phone#" + id;
    if (state.png) {
      element("qr").src = "data:image/png;base64," + state.png;
      element("qr").hidden = false;
      element("preview").hidden = true;
    } else {
      view.querySelector("h1").textContent = "Preview the phone";
      view.querySelector("p").textContent = "Open the phone view to simulate scanning the QR code.";
    }
    view.querySelector("time").textContent =
      new Date(state.until).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  } else if (view.querySelector("time")) view.querySelector("time").textContent = state.day;
  if (element("match")) element("match").textContent = state.match;
  if (["invited", "scanned", "password", "waiting"].includes(stage)) button("cancel", "Cancel pairing");
  if (!phone && ["paired", "stopped"].includes(stage)) button("again", "Show a new code");
  const title = view.querySelector("h1");
  title.tabIndex = -1;
  title.focus();
}

// Serialize polling and user actions. Never send the input, even in this simulation.
let pending = Promise.resolve();
function send(action) {
  clearTimeout(timer);
  pending = pending.then(async () => {
    clearTimeout(timer);
    try {
      const response = await fetch("/example", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, tab, id }), signal: AbortSignal.timeout(action === "invite" ? 95000 : 10000),
      });
      if (!response.ok) throw Error();
      const state = await response.json();
      element("notice").textContent = "";
      element("retry").hidden = true;
      show(state);
      if (!["paired", "stopped"].includes(stage)) timer = setTimeout(() => send("poll"), 700);
    } catch {
      element("notice").textContent = action === "invite" ? "Could not prepare the code." :
        "Could not check the pairing status. Check the connection to the preview.";
      element("retry").hidden = false;
      element("retry").onclick = () => send(action);
    }
  });
}

view.addEventListener("click", event => {
  const control = event.target;
  if (!control.matches("button") || control.id === "request") return;
  control.disabled = true;
  if (["invite", "again"].includes(control.id)) control.textContent = "Preparing code…";
  send(control.id === "again" ? "invite" : control.id);
});
view.addEventListener("submit", event => {
  event.preventDefault();
  const pass = element("pass");
  if (!pass.checkValidity() || pass.value.length < 15) {
    element("error").textContent = "Choose a local password of at least 15 characters.";
    pass.setAttribute("aria-invalid", "true");
    pass.focus();
    return;
  }
  pass.value = "";
  element("request").disabled = true;
  send("request");
});
if (phone && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id)) send("scan");
else show({ stage: phone ? "stopped" : "start" });
