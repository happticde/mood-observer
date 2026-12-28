"use strict";

// Two independently paged groups. Editing stars never calls the recording action.
function makePicker(root, record, toggleFavorite) {
  const edit = root.querySelector("#edit-favorites");
  const hint = root.querySelector(".hint");
  const pages = { repeat: 0, daily: 0 };
  const capacity = { repeat: 6, daily: 4 };
  let editing = false, press, state, order;

  function instructions() {
    hint.textContent = editing ? "Star your favorites" :
      state.hold ? "Hold, then release" : "Tap to record";
  }

  function cancel() {
    if (!press) return;
    clearTimeout(press.timer);
    press.button?.classList.remove("holding", "ready");
    press = null;
    instructions();
  }

  function draw() {
    cancel();
    instructions();
    edit.textContent = editing ? "Done" : "Edit favorites";
    edit.setAttribute("aria-pressed", String(editing));
    const focus = document.activeElement?.dataset.key;
    const { indicators, favorites, entries } = state;
    for (const mode of Object.keys(pages)) {
      const group = root.querySelector("#" + mode);
      const keys = order.filter(key => indicators.find(item => item.key === key).mode === mode);
      const size = capacity[mode];
      const last = Math.ceil(keys.length / size) - 1;
      const page = pages[mode] = Math.max(0, Math.min(last, pages[mode]));
      for (const control of group.querySelectorAll(".prev, .next, .position")) control.hidden = last === 0;
      group.querySelector(".prev").disabled = page === 0;
      group.querySelector(".next").disabled = page === last;
      const position = group.querySelector(".position");
      const number = (page + 1) + " / " + (last + 1);
      if (position.textContent !== number) position.textContent = number;
      const strip = group.querySelector(".strip");
      strip.replaceChildren();
      for (const key of keys.slice(page * size, (page + 1) * size)) {
        const { label } = indicators.find(item => item.key === key);
        const count = entries.filter(e => e.key === key && e.mode === mode).length;
        const star = favorites.includes(key);
        const daily = mode === "daily";
        const button = document.createElement("button");
        button.type = "button";
        button.className = "indicator";
        button.dataset.key = key;
        if (editing || daily) button.setAttribute("aria-pressed", String(editing ? star : !!count));
        const mark = editing ? (star ? "★" : "☆") : daily ? (count ? "✓" : "□") : "+";
        const symbol = document.createElement("span");
        symbol.setAttribute("aria-hidden", "true");
        symbol.textContent = mark;
        button.append(symbol, label);
        if (!editing && star) {
          const pin = document.createElement("span");
          pin.className = "star";
          pin.textContent = "★";
          pin.setAttribute("aria-hidden", "true");
          button.append(pin);
        }
        if (!editing && !daily && count) button.append(" · " + count + "×");
        strip.append(button);
        if (key === focus) button.focus({ preventScroll: true });
      }
    }
  }

  function rank() {
    const keys = state.indicators.map(i => i.key);
    order = [...state.favorites, ...keys.filter(key => !state.favorites.includes(key))];
    pages.repeat = pages.daily = 0;
  }

  function activate(button) {
    const key = button.dataset.key;
    if (editing) toggleFavorite(key);
    else record(key);
  }

  edit.onclick = () => {
    editing = !editing;
    if (!editing) rank();
    draw();
  };
  for (const mode of Object.keys(pages)) {
    const group = root.querySelector("#" + mode);
    group.querySelector(".prev").onclick = () => { pages[mode]--; draw(); };
    group.querySelector(".next").onclick = () => { pages[mode]++; draw(); };
  }

  // Pointer users commit only on release. Keyboard and assistive activation
  // use the native button click without requiring a timed gesture.
  root.addEventListener("keydown", event => {
    if (event.key === "Enter" && event.repeat) event.preventDefault();
  });
  root.addEventListener("click", event => {
    const button = event.target.closest(".indicator");
    if (button && event.detail === 0 && !event.pointerType) activate(button);
  });
  root.addEventListener("contextmenu", event => {
    if (event.target.closest(".strip")) event.preventDefault();
  });
  root.addEventListener("pointerdown", event => {
    cancel();
    const strip = event.target.closest(".strip");
    if (!strip || !event.isPrimary || event.button !== 0) return;
    const button = event.target.closest(".indicator");
    strip.setPointerCapture(event.pointerId);
    press = { id: event.pointerId, button, mode: strip.parentElement.id,
      x: event.clientX, y: event.clientY, ready: editing || !state.hold };
    if (!press.ready && button) {
      button.classList.add("holding");
      press.timer = setTimeout(() => {
        press.ready = true;
        button.classList.add("ready");
        hint.textContent = "Release to record";
      }, 500);
    }
  });
  root.addEventListener("pointermove", event => {
    if (press?.id !== event.pointerId) return;
    if (Math.hypot(event.clientX - press.x, event.clientY - press.y) > 10) {
      press.moved = true;
      clearTimeout(press.timer);
      press.button?.classList.remove("holding", "ready");
      instructions();
    }
  });
  root.addEventListener("pointerup", event => {
    if (press?.id !== event.pointerId) return;
    const { button, mode, ready, moved, x, y } = press;
    cancel();
    const dx = event.clientX - x, dy = event.clientY - y;
    if (Math.abs(dx) >= 38 && Math.abs(dx) > Math.abs(dy) * 1.5) {
      pages[mode] -= Math.sign(dx);
      draw();
    } else if (button && !moved && Math.hypot(dx, dy) <= 10 &&
        button.contains(document.elementFromPoint(event.clientX, event.clientY))) {
      if (ready) activate(button);
      else hint.textContent = "Too short · Hold for ½ s";
    }
  });
  for (const name of ["pointercancel", "lostpointercapture"]) root.addEventListener(name, cancel);
  window.addEventListener("blur", cancel);
  document.addEventListener("visibilitychange", cancel);
  document.addEventListener("scroll", cancel, true);

  return {
    cancel,
    update(next, reset) {
      cancel();
      const changed = !state || state.favorites.length !== next.favorites.length ||
        next.favorites.some((key, index) => key !== state.favorites[index]);
      state = next;
      if (reset) editing = false;
      // Apply incoming favorites immediately, but never move buttons mid-edit.
      if (!editing && (reset || changed)) rank();
      draw();
    },
  };
}
