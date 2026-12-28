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
        width, height: 800, deviceScaleFactor: 1, mobile: width === 360,
      });
    }
    async function checkWidth(width) {
      assert.equal(await evaluate("innerWidth"), width);
      assert.ok(await evaluate("document.documentElement.scrollWidth <= innerWidth"), "Horizontal overflow");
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

    await viewport(1280);
    await checkWidth(1280);
    await choose("#prompt", "phone");
    await click("#setup", "#next", "#phone");
    await viewport(360);
    await choose("#connection", "away");
    await click("#unlock");
    await checkWidth(360);
    assert.ok(await visible("#answer-green"));
    await pressEnter("#break");
    await entries(1, /Pending/);
    assert.ok(await visible("#answer-green"));
    assert.ok(!await visible("#signal"));
    assert.match(await text("#status"), /saved|pending/i);
    assert.doesNotMatch(await text("#status"), /\b(green|yellow|red|unknown)\b/i);
    const { nodes } = await page("Accessibility.getFullAXTree");
    const status = nodes.find(node => node.role.value === "status" && !node.ignored);
    const confirmation = await text("#status");
    assert.ok(status && nodes.some(node => status.childIds.includes(node.nodeId)
      && node.role.value === "StaticText" && node.name.value === confirmation));

    await click("#reopen");
    await choose("#connection", "offline");
    await click("#unlock");
    assert.ok(await visible("#check"));
    assert.ok(!await visible("#signal"));
    await entries(1, /Pending/);
    await click("#break", "#break");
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
    await click("#red");
    assert.ok(!await visible("#signal"));
    assert.doesNotMatch(await text("#status"), /\bred\b/i);
    await click("#check", "#answer-green", "#sync");
    assert.match(await text("#signal"), /Red/);
    assert.match(await text("#signal"), /Overload/);
    await checkWidth(1280);

    await viewport(360);
    await click("#phone", "#unlock");
    await entries(3, /Confirmed/);
    await click("#check", "#answer-yellow");
    assert.match(await text("#signal"), /Green/);
    await choose("#connection", "home");
    await click("#sync", "#sync");
    assert.match(await text("#signal"), /Red/);
    const comparisons = await rows("#comparisons");
    assert.equal(comparisons.length, 2);
    assert.ok(comparisons.some(row => /Phone/i.test(row) && /Yellow/.test(row)
      && /Green/.test(row) && /Provisional/.test(row)));
    assert.ok(comparisons.some(row => /Desktop/i.test(row) && /Green/.test(row) && /Red/.test(row)));
    await checkWidth(360);

    await click("#next", "#unlock");
    assert.ok(!await visible("#signal"));
    await click("#skip", "#reopen", "#unlock");
    assert.ok(!await visible("#answer-green"));
    assert.deepEqual(await rows("#comparisons"), []);
    assert.match(await text("#signal"), /Unknown/);

    await choose("#connection", "offline");
    await click("#desktop", "#unlock", "#settings");
    await choose("#prompt", "desktop");
    await click("#setup", "#sync");
    assert.match(await text("#handover"), /Phone may still ask/);
    await click("#phone", "#unlock", "#settings");
    assert.equal(await evaluate('document.querySelector("#prompt").value'), "phone");
    await click("#cancel");
    await choose("#connection", "home");
    await click("#sync", "#next", "#unlock");
    assert.ok(!await visible("#answer-green"));
    await choose("#connection", "offline");
    await click("#check", "#break");
    assert.ok(await visible("#answer-green"));
    assert.ok(!await visible("#signal"));
    await click("#desktop", "#unlock", "#sync");
    assert.ok(await visible("#answer-green"));
    assert.equal(await text("#handover"), "");
    await click("#settings");
    await choose("#prompt", "off");
    await click("#setup", "#sync", "#next", "#unlock", "#break");
    assert.ok(!await visible("#answer-green"));
    await click("#show");
    assert.match(await text("#signal"), /Green/);

    // Compare ten indicators while the phone's automatic check is still unanswered.
    await click("#phone", "#unlock");
    await choose("#connection", "home");
    await click("#sync", "#settings");
    await choose("#prompt", "phone");
    await click("#setup", "#sync", "#next");
    await choose("#connection", "away");
    await click("#unlock");
    await choose("#collection", "hold");
    await checkWidth(360);
    async function indicators(group, position) {
      assert.equal(await text(group + " .position"), position);
      const keys = await evaluate(`[...document.querySelectorAll("${group} .indicator")]
        .filter(button => button.checkVisibility()).map(button => button.dataset.key)`);
      assert.equal(keys.length, 2);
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
    const first = await indicators("#repeat", "1 / 3");
    const daily = await indicators("#daily", "1 / 2");
    assert.ok(first.includes("break"));
    await gesture("break", "short");
    assert.deepEqual(await rows("#entries"), []);
    await gesture("break", "hold");
    await entries(1, /Pending/);
    assert.ok(await visible("#answer-green"));
    assert.ok(!await visible("#signal"));
    const saved = await rows("#entries");

    await gesture(first[1], "swipe");
    const second = await indicators("#repeat", "2 / 3");
    assert.deepEqual(await indicators("#daily", "1 / 2"), daily);
    assert.deepEqual(await rows("#entries"), saved);
    await click("#repeat .next", "#daily .next");
    const third = await indicators("#repeat", "3 / 3");
    const rest = await indicators("#daily", "2 / 2");
    assert.equal(new Set([...first, ...second, ...third, ...daily, ...rest]).size, 10);
    await click("#repeat .prev", "#daily .prev");
    assert.deepEqual(await indicators("#repeat", "2 / 3"), second);
    await click("#edit-favorites");
    const favorite = "#repeat .indicator[aria-pressed=false]";
    const key = await evaluate(`${element(favorite)}.dataset.key`);
    await click(favorite);
    assert.ok(await visible(`#repeat [data-key="${key}"][aria-pressed=true]`));
    await click("#edit-favorites");
    assert.equal((await indicators("#repeat", "1 / 3"))[0], key);
    assert.deepEqual(await rows("#entries"), saved);

    await choose("#collection", "tap");
    const selection = `#daily [data-key="${daily[0]}"]`;
    await click(selection);
    assert.equal((await rows("#entries")).length, 2);
    await click(selection);
    assert.deepEqual(await rows("#entries"), saved);
    assert.ok(!await visible("#signal"));

    // Exercise native touch cancellation separately from the mouse driver.
    await page("Emulation.setTouchEmulationEnabled", { enabled: true });
    await choose("#collection", "hold");
    await click("#reopen", "#unlock");
    assert.equal((await indicators("#repeat", "1 / 3"))[0], key);
    const touch = (type, ...touchPoints) => page("Input.dispatchTouchEvent", { type, touchPoints });
    await touch("touchStart", await center(key));
    await delay(650);
    await touch("touchCancel");
    assert.deepEqual(await rows("#entries"), saved);
    const right = await center(daily[1]);
    await touch("touchStart", right);
    await touch("touchMove", { x: right.x - 100, y: right.y });
    await touch("touchEnd");
    await indicators("#daily", "2 / 2");
    await indicators("#repeat", "1 / 3");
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
    await indicators("#repeat", "1 / 3");
    await viewport(1280);
    await click("#desktop", "#unlock");
    await checkWidth(1280);
    assert.deepEqual(await indicators("#repeat", "1 / 3"), first);
    await pressEnter("#repeat [data-key=break]", true);
    await entries(1, /Pending/);
    await gesture("break", "short");
    assert.doesNotMatch(await text("#status"), /saved/i);
    await entries(1, /Pending/);
  }, { requireWorker: false });
} finally {
  rmSync(profile, { recursive: true, force: true });
}
console.log("Prototype browser checks passed at 1280 and 360 CSS pixels.");
