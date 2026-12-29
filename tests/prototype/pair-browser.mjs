import assert from "node:assert/strict";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { inBrowser } from "../interop/chrome.mjs";
import { startPairing } from "./pair-server.mjs";
import { runPrototype } from "./startup.mjs";

const options = { requireWorker: false, readySelector: "#invite" };

function screen(evaluate) {
  const element = selector => `document.querySelector(${JSON.stringify(selector)})`;
  const visible = selector => evaluate(`!!${element(selector)}?.checkVisibility()`);
  async function wait(selector) {
    for (let i = 0; i < 100; ++i) {
      if (await visible(selector)) return;
      await delay(100);
    }
    assert.fail(`Expected visible ${selector}`);
  }
  async function click(selector) {
    await wait(selector);
    await evaluate(`${element(selector)}.click()`);
  }
  async function text(selector) {
    await wait(selector);
    return evaluate(`${element(selector)}.innerText.trim()`);
  }
  return { visible, wait, click, text };
}

await runPrototype(async profile => {
  const { origin, close } = await startPairing();
  try {
    await inBrowser(join(profile, "desktop"), origin, false, async evaluate => {
      const desktop = screen(evaluate);
      const invitations = new Set();
      async function invite() {
        await desktop.click(invitations.size ? "#again" : "#invite");
        await desktop.wait("a#preview");
        await desktop.wait("#cancel");
        const url = await evaluate('document.querySelector("#preview").href');
        assert.ok(url.startsWith(origin + "/phone#") && /^#[a-f0-9-]{36}$/.test(new URL(url).hash));
        assert.ok(!invitations.has(url), "Expected a new invitation");
        invitations.add(url);
        assert.ok(!await desktop.visible("#paired"));
        return url;
      }

      // Follow the scan preview in a fresh browser. The driver appends a
      // slash to its startup URL, so navigate to the exact fragment here.
      let visits = 0;
      async function scan(url, decision) {
        await inBrowser(join(profile, "phone-" + ++visits), origin, false, async (evaluate, _, page) => {
          const phone = screen(evaluate);
          await page("Emulation.setDeviceMetricsOverride", {
            width: 320, height: 800, deviceScaleFactor: 1, mobile: true,
          });
          const navigation = await page("Page.navigate", { url });
          assert.ok(!navigation.errorText);
          async function checkWidth() {
            assert.ok(await evaluate("innerWidth === 320 && document.documentElement.scrollWidth <= innerWidth"),
              "Phone layout overflows at 320 CSS pixels");
          }
          if (decision === "replay") {
            await phone.wait("#stopped");
            assert.ok(!await phone.visible("#pass") && !await phone.visible("#paired"));
            await checkWidth();
            return;
          }

          await phone.wait('input#pass[type="password"]');
          assert.equal(await evaluate('document.querySelectorAll("input, textarea, select").length'), 1);
          await checkWidth();
          async function submit(length) {
            await evaluate('document.querySelector("#pass").select()');
            await page("Input.insertText", { text: "x".repeat(length) });
            await phone.click("#request");
          }
          await submit(14);
          assert.ok(await phone.text("#error"));
          assert.ok(!await phone.visible("#waiting") && !await phone.visible("#paired"));
          if (decision === "approve") {
            await evaluate(`{
              const original = window.fetch;
              window.fetch = (url, options) => {
                if (JSON.parse(options.body).action === "request") {
                  window.fetch = original;
                  return Promise.reject(Error("Interrupted before sending"));
                }
                return original(url, options);
              };
              void 0;
            }`);
          }
          await submit(15);
          if (decision === "approve") {
            await phone.wait("#retry");
            assert.ok(!await phone.visible("#paired"));
            await phone.click("#retry");
          }
          await phone.wait("#waiting");
          assert.ok(!await evaluate('!!document.querySelector("input, textarea, select")'));
          await phone.wait("#cancel");
          const match = await phone.text("#match");
          assert.ok(match && match === await desktop.text("#match"), "Different comparisons");
          assert.match(await desktop.text("#scope"), /Europe\/Berlin/);
          await desktop.wait("#approve");
          await desktop.wait("#decline");
          assert.ok(!await desktop.visible("#paired") && !await phone.visible("#paired"));
          await checkWidth();

          if (decision === "cancel") await phone.click("#cancel");
          else await desktop.click("#" + decision);
          if (decision === "approve") {
            await desktop.wait("#paired");
            const result = await phone.text("#paired");
            assert.match(result, /Short break/);
            assert.match(result, /History/i);
          } else {
            await desktop.wait("#stopped");
            await phone.wait("#stopped");
            assert.ok(!await desktop.visible("#paired") && !await phone.visible("#paired"));
          }
          await checkWidth();
        }, options);
      }

      const first = await invite();
      await scan(first, "approve");
      await scan(first, "replay");
      await scan(await invite(), "decline");
      await scan(await invite(), "cancel");
    }, options);
  } finally {
    await close();
  }
});
console.log("Pairing prototype passed approval, reuse rejection, decline and cancellation at 320 CSS pixels.");
