import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
    async function pressEnter(selector) {
      await evaluate(`${element(selector)}.focus()`);
      assert.ok(await evaluate(`document.activeElement === ${element(selector)}`));
      for (const type of ["keyDown", "keyUp"]) {
        await page("Input.dispatchKeyEvent", {
          type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: type === "keyDown" ? "\r" : "",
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
  }, { requireWorker: false });
} finally {
  rmSync(profile, { recursive: true, force: true });
}
console.log("Prototype browser checks passed at 1280 and 360 CSS pixels.");
