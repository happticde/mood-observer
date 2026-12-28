import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { inBrowser } from "../interop/chrome.mjs";

const profile = mkdtempSync(join(tmpdir(), "mood-prototype-"));
try {
  const file = pathToFileURL("prototype/index.html");
  await inBrowser(profile, file.href + "?test", true, async (evaluate, _, page) => {
    const element = selector => `document.querySelector(${JSON.stringify(selector)})`;
    const text = selector => evaluate(`${element(selector)}.innerText`);
    const visible = selector => evaluate(`!!${element(selector)}?.checkVisibility()`);
    async function click(...selectors) {
      for (const selector of selectors) {
        assert.ok(await visible(selector), `Expected visible control ${selector}`);
        await evaluate(`${element(selector)}.click()`);
      }
    }
    async function viewport(width) {
      await page("Emulation.setDeviceMetricsOverride", {
        width, height: 800, deviceScaleFactor: 1, mobile: width <= 360,
      });
    }
    async function checkWidth(width) {
      assert.equal(await evaluate("innerWidth"), width);
      assert.ok(await evaluate("document.documentElement.scrollWidth <= innerWidth"), "Horizontal overflow");
      assert.ok(await evaluate(`[...document.querySelectorAll(".panel")]
        .every(panel => !panel.checkVisibility() || panel.scrollWidth <= panel.clientWidth)`), "Clipped panel");
    }
    async function choose(selector, value) {
      assert.ok(await visible(selector), selector);
      await evaluate(`{
        const select = ${element(selector)};
        select.value = ${JSON.stringify(value)};
        select.dispatchEvent(new Event("change", { bubbles: true }));
      }`);
    }
    async function pressEnter(selector, held = false) {
      await evaluate(`${element(selector)}.focus()`);
      assert.ok(await evaluate(`document.activeElement === ${element(selector)}`));
      const events = held ? ["keyDown", "keyDown", "keyUp"] : ["keyDown", "keyUp"];
      for (const [index, type] of events.entries()) {
        await page("Input.dispatchKeyEvent", {
          type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: type === "keyDown" ? "\r" : "",
          autoRepeat: held && index === 1,
        });
      }
    }
    const rows = selector => evaluate(`Array.from(document.querySelectorAll("${selector} li"), li => li.innerText)`);
    async function entries(count, state) {
      const list = await rows("#entries");
      assert.equal(list.length, count);
      for (const row of list) {
        assert.match(row, /Short break/i);
        assert.match(row, state);
      }
      return list.map(row => row.match(/\d{1,2}:\d{2}/)[0]);
    }
    async function beforeDecision() {
      assert.ok(!await visible("#signal"));
      assert.ok(!await visible("#comparisons"));
      assert.ok(!await visible("#show"));
      assert.ok(await visible("#skip"));
      const { nodes } = await page("Accessibility.getFullAXTree");
      const buttons = nodes.filter(node => !node.ignored && node.role.value === "button");
      assert.ok(buttons.some(node => /\bskip\b/i.test(node.name.value)));
      assert.ok(!buttons.some(node => /^show .*\b(result|signal)\b/i.test(node.name.value)));
      // A live region's accessible name can differ from its visible text.
      const byId = new Map(nodes.map(node => [node.nodeId, node]));
      function checkAnnouncement(node) {
        if (!node.ignored) assert.doesNotMatch(node.name?.value ?? "", /\b(green|yellow|red|unknown)\b/i);
        for (const id of node.childIds ?? []) checkAnnouncement(byId.get(id));
      }
      for (const node of nodes) {
        if (node.properties?.some(p => p.name === "live" && p.value.value !== "off"))
          checkAnnouncement(node);
      }
      return nodes;
    }
    async function checkSaveConfirmation() {
      const nodes = await beforeDecision();
      const confirmation = await text("#status");
      assert.match(confirmation, /saved|pending/i);
      assert.doesNotMatch(confirmation, /\b(green|yellow|red|unknown)\b/i);
      const statuses = nodes.filter(node => node.role.value === "status" && !node.ignored);
      assert.ok(nodes.some(node => node.role.value === "StaticText" && node.name.value === confirmation
        && statuses.some(status => status.childIds?.includes(node.nodeId))));
    }

    const shortBreak = ".indicator[data-key=break]";
    const activation = () => evaluate(`${element("#activation")}.value`);
    await viewport(320);
    await checkWidth(320);
    await viewport(1280);
    await checkWidth(1280);
    assert.equal(await activation(), "hold");
    await choose("#prompt", "phone");
    await click("#setup", "#next", "#phone");
    await viewport(360);
    await choose("#connection", "away");
    await click("#unlock");
    await checkWidth(360);
    assert.ok(await visible("#answer-green"));
    await beforeDecision();
    await pressEnter(shortBreak);
    await entries(1, /Pending/);
    assert.ok(await visible("#answer-green"));
    await checkSaveConfirmation();

    await click("#reopen");
    await choose("#connection", "offline");
    await click("#unlock");
    assert.ok(await visible("#check"));
    await beforeDecision();
    await entries(1, /Pending/);
    await click(shortBreak, shortBreak);
    await choose("#connection", "home");
    const original = await entries(3, /Pending/);
    await click("#sync", "#sync");
    assert.deepEqual(await entries(3, /Confirmed/), original);
    await choose("#connection", "offline");

    await viewport(1280);
    await click("#desktop", "#unlock", "#sync");
    assert.deepEqual(await entries(3, /Confirmed/), original);
    await click("#entries li:nth-child(2) button", "#sync");
    assert.deepEqual(await entries(2, /Confirmed/), [original[0], original[2]]);
    await click(".indicator[data-key=red]");
    await checkSaveConfirmation();
    await click("#check", "#answer-green", "#sync");
    assert.match(await text("#signal"), /Red/);
    assert.match(await text("#signal"), /Overload/);
    const desktopTime = await text("#comparisons li time");
    await checkWidth(1280);

    await viewport(360);
    await click("#phone", "#unlock");
    await entries(3, /Confirmed/);
    await click("#check", "#answer-yellow");
    assert.match(await text("#signal"), /Green/);
    const phoneTime = await text("#comparisons li time");
    for (const time of [phoneTime, desktopTime]) assert.match(time, /\d{1,2}:\d{2}/);
    assert.notEqual(phoneTime, desktopTime);

    // The later phone answer keeps its provisional green even after the live signal turns red.
    async function checkComparisons(width) {
      await checkWidth(width);
      assert.match(await text("#signal"), /Red/);
      const list = await rows("#comparisons");
      assert.equal(list.length, 2);
      const [phone, desktop] = list;
      assert.match(phone, /\bPhone\b/i);
      assert.match(phone, /My impression\W*Yellow/i);
      assert.match(phone, /Result at check-in\W*Green/i);
      assert.match(phone, /Provisional/i);
      assert.match(desktop, /\bDesktop\b/i);
      assert.match(desktop, /My impression\W*Green/i);
      assert.match(desktop, /Result at check-in\W*Red/i);
      assert.doesNotMatch(desktop, /Provisional/i);
      const times = await evaluate(`Array.from(document.querySelectorAll("#comparisons li"), item => {
        const time = item.querySelector("time");
        return time.checkVisibility() && time.innerText;
      })`);
      assert.deepEqual(times, [phoneTime, desktopTime]);
      assert.ok(await evaluate(`(() => {
        const [latest, earlier] = Array.from(document.querySelectorAll("#comparisons li"),
          item => item.getBoundingClientRect());
        return latest.height > 0 && earlier.height > 0 && latest.bottom <= earlier.top
          && latest.left < earlier.right && earlier.left < latest.right;
      })()`), "Expected both comparisons in a single column, newest first");
    }
    await choose("#connection", "home");
    await click("#sync");
    await checkComparisons(360);
    await click("#sync", "#reopen", "#unlock");
    await checkComparisons(360);
    await viewport(1280);
    await click("#desktop", "#unlock", "#sync");
    await checkComparisons(1280);
    await click("#sync", "#reopen", "#unlock");
    await checkComparisons(1280);

    await viewport(360);
    await click("#phone", "#next", "#unlock");
    await beforeDecision();
    await choose("#connection", "offline");
    await click("#skip", "#reopen", "#unlock");
    assert.ok(!await visible("#answer-green"));
    assert.deepEqual(await rows("#comparisons"), []);
    assert.match(await text("#signal"), /Unknown/);

    // The phone's local skip is still unknown to the newly chosen desktop.
    async function pendingHandover() {
      const nodes = await beforeDecision();
      assert.ok(await visible("#answer-green"));
      assert.ok(await visible("#handover"));
      const warning = await text("#handover");
      assert.match(warning, /Phone may still ask/);
      assert.match(warning, /sync/i);
      assert.doesNotMatch(warning + " " + await text("#status"), /\b(green|yellow|red|unknown)\b/i);
      assert.ok(nodes.some(node => !node.ignored && node.role.value === "StaticText"
        && node.name?.value.includes("Phone may still ask")));
    }
    async function switchToDesktop() {
      await click("#desktop", "#unlock");
      assert.ok(!await visible("#answer-green"));
      await click("#settings");
      await choose("#prompt", "desktop");
      await click("#setup");
      await pendingHandover();
      assert.ok(await evaluate('document.activeElement.id === "question"'));
      for (const selector of ["#handover", "#question", "#answer-green", "#answer-yellow", "#answer-red"]) {
        assert.ok(await evaluate(`(() => {
          const box = ${element(selector)}.getBoundingClientRect();
          return box.top >= 0 && box.bottom <= innerHeight;
        })()`), `Expected ${selector} on screen immediately after the switch`);
      }
    }
    await switchToDesktop();
    await click("#sync");
    await pendingHandover();
    await click("#phone", "#unlock");
    assert.ok(await evaluate('document.querySelector("#sync").disabled'));
    assert.match(await text("#signal"), /Unknown/);
    await click("#settings");
    assert.equal(await evaluate('document.querySelector("#prompt").value'), "phone");
    await click("#cancel");
    await choose("#connection", "home");
    await click("#sync", "#settings");
    assert.equal(await evaluate('document.querySelector("#prompt").value'), "desktop");
    await click("#cancel", "#next", "#unlock");
    assert.ok(!await visible("#answer-green"));
    await choose("#connection", "offline");
    await click("#check", shortBreak);
    assert.ok(await visible("#answer-green"));
    assert.ok(!await visible("#signal"));
    await click("#desktop", "#unlock");
    await pendingHandover();
    await click("#sync");
    await beforeDecision();
    assert.ok(await visible("#answer-green"));
    assert.equal(await text("#handover"), "");
    await click("#settings");
    await choose("#prompt", "off");
    await click("#setup", "#sync", "#next", "#unlock", shortBreak);
    assert.ok(!await visible("#answer-green"));
    await checkSaveConfirmation();
    await click("#reopen", "#unlock");
    await beforeDecision();
    await click("#skip", "#sync");
    assert.match(await text("#signal"), /Green/);

    // The phone learns today's skip only when it receives it at home.
    await click("#phone", "#unlock");
    await beforeDecision();
    await choose("#connection", "home");
    await click("#sync");
    assert.match(await text("#signal"), /Green/);
    assert.deepEqual(await rows("#comparisons"), []);

    // An incoming answer must not interrupt an open manual check.
    await click("#next", "#unlock", shortBreak);
    await checkSaveConfirmation();
    await click("#check", "#answer-green", "#sync", "#desktop", "#unlock");
    await beforeDecision();
    await click("#check", "#sync");
    await beforeDecision();
    assert.ok(await visible("#answer-yellow"));
    await click("#skip");
    assert.match(await text("#signal"), /Green/);
    assert.equal((await rows("#comparisons")).length, 1);

    // Without an open check, receiving today's answer reveals the result immediately.
    await click("#next", "#unlock", "#check", "#answer-yellow", "#sync", "#phone", "#unlock");
    await beforeDecision();
    await click("#sync");
    assert.match(await text("#signal"), /Unknown/);
    await viewport(320);
    await checkWidth(320);
    assert.match(await text("#comparisons"), /My impression\W*Yellow/i);
    assert.match(await text("#comparisons"), /Result at check-in\W*Unknown/i);
    await click(shortBreak);
    assert.match(await text("#signal"), /Green/);
    assert.match(await text("#comparisons"), /Result at check-in\W*Unknown/i);
    await viewport(360);

    // Both groups fit on their first page without paging controls.
    await click("#settings");
    await choose("#prompt", "phone");
    await click("#setup", "#sync", "#next");
    await choose("#connection", "away");
    await click("#unlock");
    await checkWidth(360);
    assert.equal(await text("#repeat h2"), "Events");
    assert.equal(await text("#daily h2"), "Daily attributes");
    async function indicators(group, count, position) {
      for (const control of [".prev", ".position", ".next"])
        assert.equal(await visible(group + " " + control), !!position, group + " " + control);
      if (position) assert.equal(await text(group + " .position"), position);
      const keys = await evaluate(`[...document.querySelectorAll("${group} .indicator")]
        .filter(button => button.checkVisibility()).map(button => button.dataset.key)`);
      assert.equal(keys.length, count);
      return keys;
    }
    async function center(key) {
      return evaluate(`(async () => {
        const button = document.querySelector(".indicator[data-key='${key}']");
        button.scrollIntoView({ block: "center", behavior: "instant" });
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const box = button.getBoundingClientRect();
        return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      })()`);
    }
    async function gesture(key, action) {
      const { x, y } = await center(key);
      const pointer = (type, offset = 0) => page("Input.dispatchMouseEvent", {
        type, x: x + offset, y, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1,
      });
      await pointer("mousePressed");
      if (action === "hold") {
        await delay(650);
        assert.deepEqual(await rows("#entries"), [], "Wait for release before saving");
      }
      if (action === "swipe") await pointer("mouseMoved", -100);
      await pointer("mouseReleased", action === "swipe" ? -100 : 0);
    }
    const first = await indicators("#repeat", 6);
    const daily = await indicators("#daily", 4);
    await viewport(320);
    await checkWidth(320);
    await viewport(360);
    assert.equal(new Set([...first, ...daily]).size, 10);
    assert.ok(first.includes("break"));
    await gesture("break", "short");
    assert.deepEqual(await rows("#entries"), []);
    await gesture("break", "hold");
    await entries(1, /Pending/);
    assert.ok(await visible("#answer-green"));
    assert.ok(!await visible("#signal"));
    const saved = await rows("#entries");

    await gesture(first[1], "swipe");
    assert.deepEqual(await indicators("#repeat", 6), first);
    assert.deepEqual(await indicators("#daily", 4), daily);
    assert.deepEqual(await rows("#entries"), saved);
    assert.match(await text("#queue"), /^1 pending\b/);
    await click("#edit-favorites");
    const favorite = "#repeat .indicator[aria-pressed=false]";
    const key = await evaluate(`${element(favorite)}.dataset.key`);
    const eventButton = `#repeat [data-key="${key}"]`;
    await click(favorite);
    assert.ok(await visible(eventButton + "[aria-pressed=true]"));
    assert.deepEqual(await indicators("#repeat", 6), first);
    await click("#edit-favorites");
    const starred = await indicators("#repeat", 6);
    assert.equal(starred[0], key);
    assert.match(await text("#queue"), /^2 pending\b/);
    assert.deepEqual(await rows("#entries"), saved);
    assert.ok(!await visible("#signal"));

    await click("#settings");
    assert.equal(await activation(), "hold");
    await choose("#activation", "tap");
    await click("#setup");
    assert.ok(await visible("#answer-green"));
    await gesture("break", "short");
    await entries(2, /Pending/);
    assert.ok(await visible("#answer-green"));
    assert.ok(!await visible("#signal"));
    await click("#entries li:last-child button");
    await click("#reopen", "#unlock");
    await gesture(daily[0], "short");
    assert.equal((await rows("#entries")).length, 2);
    await gesture(daily[0], "short");
    assert.deepEqual(await rows("#entries"), saved);
    assert.ok(!await visible("#signal"));

    // Moving Short break into daily attributes overflows only that group.
    await click("#settings");
    assert.equal(await activation(), "tap");
    await choose("#activation", "hold");
    await choose("#mode", "daily");
    await click("#setup");
    const events = await indicators("#repeat", 5);
    assert.deepEqual(new Set(events), new Set(first.filter(item => item !== "break")));
    const pageOne = await indicators("#daily", 4, "1 / 2");
    await page("Emulation.setTouchEmulationEnabled", { enabled: true });
    const touch = (type, ...touchPoints) => page("Input.dispatchTouchEvent", { type, touchPoints });
    const right = await center(pageOne[1]);
    await touch("touchStart", right);
    await touch("touchMove", { x: right.x - 100, y: right.y });
    await touch("touchEnd");
    const pageTwo = await indicators("#daily", 1, "2 / 2");
    assert.deepEqual(new Set([...pageOne, ...pageTwo]), new Set([...daily, "break"]));
    assert.deepEqual(await indicators("#repeat", 5), events);
    await click("#daily .prev");
    assert.deepEqual(await indicators("#daily", 4, "1 / 2"), pageOne);
    assert.deepEqual(await rows("#entries"), saved);

    // Exercise native touch cancellation separately from the mouse driver.
    await click("#settings");
    await choose("#mode", "repeat");
    await click("#setup", "#reopen", "#unlock");
    assert.equal((await indicators("#repeat", 6))[0], key);
    assert.deepEqual(await indicators("#daily", 4), daily);
    await touch("touchStart", await center(key));
    await delay(650);
    await touch("touchCancel");
    assert.deepEqual(await rows("#entries"), saved);
    await touch("touchStart", await center("break"));
    await delay(650);
    await touch("touchEnd");
    await entries(2, /Pending/);
    await touch("touchStart", await center("break"));
    await touch("touchEnd");
    await entries(2, /Pending/);
    await click("#entries li:last-child button");
    const start = await center(key);
    await touch("touchStart", start);
    await touch("touchMove", { x: start.x, y: start.y - 80 });
    await touch("touchEnd");
    assert.deepEqual(await rows("#entries"), saved);
    await indicators("#repeat", 6);
    await viewport(1280);
    await click("#desktop", "#unlock");
    await checkWidth(1280);
    assert.deepEqual(await indicators("#repeat", 6), first);
    assert.ok(!await visible(eventButton + " .star"));
    await pressEnter(shortBreak, true);
    await entries(1, /Pending/);
    await gesture("break", "short");
    assert.doesNotMatch(await text("#status"), /saved/i);
    await entries(1, /Pending/);

    // Both preferences reach the desktop only after each device syncs.
    await click("#phone", "#unlock", "#settings");
    await choose("#activation", "tap");
    await click("#setup");
    await choose("#connection", "home");
    await click("#sync", "#sync", "#desktop", "#unlock");
    assert.deepEqual(await indicators("#repeat", 6), first);
    assert.ok(!await visible(eventButton + " .star"));
    await click("#settings");
    assert.equal(await activation(), "hold");
    await click("#cancel", "#sync");
    assert.deepEqual(await indicators("#repeat", 6), starred);
    assert.ok(await visible(eventButton + " .star"));
    assert.ok(!await visible("#signal"));
    await click("#settings");
    assert.equal(await activation(), "tap");
    await click("#cancel");
    await entries(2, /Confirmed/);
    const synced = await rows("#entries");

    // Remove the event star and promote a daily attribute on desktop.
    await click("#edit-favorites", eventButton);
    const attribute = "#daily .indicator[aria-pressed=false]";
    const promoted = await evaluate(`${element(attribute)}.dataset.key`);
    await click(attribute);
    assert.deepEqual(await indicators("#repeat", 6), starred);
    assert.deepEqual(await indicators("#daily", 4), daily);
    await click("#edit-favorites");
    const reordered = await indicators("#daily", 4);
    assert.equal(reordered[0], promoted);
    assert.deepEqual(await indicators("#repeat", 6), first);
    assert.deepEqual(await rows("#entries"), synced);
    assert.ok(!await visible("#signal"));
    await click("#sync", "#sync", "#phone", "#unlock");
    assert.deepEqual(await indicators("#repeat", 6), starred);
    assert.deepEqual(await indicators("#daily", 4), daily);
    await click("#sync");
    assert.deepEqual(await indicators("#repeat", 6), first);
    assert.deepEqual(await indicators("#daily", 4), reordered);
    await click("#sync", "#reopen", "#unlock");
    assert.ok(!await visible(eventButton + " .star"));
    assert.ok(await visible(`#daily [data-key="${promoted}"] .star`));
    assert.deepEqual(await indicators("#daily", 4), reordered);
    assert.deepEqual(await rows("#entries"), synced);
    assert.ok(!await visible("#signal"));
    await click("#desktop", "#unlock");
    await gesture("break", "short");
    assert.equal((await rows("#entries")).length, synced.length + 1);

    // Test both overflowing groups without adding more choices to the owner example.
    await evaluate(`picker.update({
      indicators: [...app.indicators,
        { key: "tea", label: "Tea", mode: "repeat" },
        { key: "sun", label: "Sunshine", mode: "daily" }],
      favorites: [], entries: [], hold: false
    }, true)`);
    const before = await rows("#entries");
    const eventsPage = await indicators("#repeat", 6, "1 / 2");
    const attributesPage = await indicators("#daily", 4, "1 / 2");
    await gesture(eventsPage[1], "swipe");
    assert.deepEqual(await indicators("#repeat", 1, "2 / 2"), ["tea"]);
    assert.deepEqual(await indicators("#daily", 4, "1 / 2"), attributesPage);
    await click("#daily .next");
    assert.deepEqual(await indicators("#daily", 1, "2 / 2"), ["sun"]);
    assert.deepEqual(await indicators("#repeat", 1, "2 / 2"), ["tea"]);
    assert.deepEqual(await rows("#entries"), before);

    await click("#phone", "#unlock");
    await choose("#connection", "offline");
    await switchToDesktop();
    await checkWidth(1280);
  }, { requireWorker: false });
} finally {
  rmSync(profile, { recursive: true, force: true });
}
console.log("Prototype browser checks passed at 1280, 360 and 320 CSS pixels.");
