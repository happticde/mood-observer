import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { inBrowser } from "../interop/chrome.mjs";
import { toggleConnection } from "./controls.mjs";

export async function desktop({ origin, instance, api, pin, stop, replace, restore, requests }) {
  const profile = mkdtempSync(join(tmpdir(), "mood-home-"));
  const visit = run => inBrowser(profile, origin, false, async (evaluate, _, page) => {
    let checks = 0;
    async function expect(status) {
      for (let i = 0; i < 80; ++i) {
        if (await evaluate('document.querySelector("#status").innerText !== "Checking…"')) break;
        await delay(100);
      }
      const read = id => evaluate(`document.getElementById("${id}").innerText`);
      assert.equal(await read("status"), status);
      assert.equal(await read("instance"), instance);
      assert.equal(await read("service"), api);
      assert.equal(await read("preparation"), "Ready to reopen offline");
      assert.ok(await evaluate('document.querySelector("#status").checkVisibility()'));
      assert.ok(await evaluate('document.querySelector("#retry").checkVisibility()'));
      assert.ok(await evaluate("document.documentElement.scrollWidth <= innerWidth"));
      // Other tabs may also reopen. Count this page's requests independently of the gateway.
      assert.equal(await evaluate(`performance.getEntriesByName("${api}/instance").length`), ++checks);
      const { nodes } = await page("Accessibility.getFullAXTree");
      assert.ok(nodes.some(node => node.role.value === "button" && node.name.value === "Retry"));
      assert.ok(nodes.some(node => node.role.value === "status" && nodes.some(child =>
        node.childIds?.includes(child.nodeId) && child.name.value === status)));
      assert.ok(await evaluate(`(async () => {
        const files = await Promise.all((await caches.keys()).map(async key => (await caches.open(key)).keys()));
        return files.flat().every(file => new URL(file.url).origin === location.origin) &&
          !localStorage.length && !sessionStorage.length && !(await indexedDB.databases()).length;
      })()`));
    }
    async function retry(status) {
      const before = requests();
      await evaluate('document.querySelector("#retry").focus()');
      for (const type of ["keyDown", "keyUp"])
        await page("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" });
      await expect(status);
      assert.ok(requests() > before, "Each retry needs a fresh probe");
    }
    await toggleConnection(evaluate, true);
    await run(expect, retry, page);
    await toggleConnection(evaluate, false);
  }, { pin, readySelector: "#preparation[data-ready]" });
  try {
    await visit(async expect => {
      await expect("Instance reachable");
      assert.equal(requests(), 1);
    });
    await stop();
    const before = requests();
    // A real process exit and no publisher. The browser still has network access.
    await visit(async (expect, retry, page) => {
      await page("Emulation.setDeviceMetricsOverride", { width: 320, height: 640, deviceScaleFactor: 1, mobile: true });
      await expect("Service unavailable");
      assert.ok(requests() > before, "A cold start needs a fresh probe even when the service is down");
      await replace();
      await retry("Unexpected instance");
      await restore();
      await retry("Instance reachable");
      await retry("Instance reachable");
    });
    const restored = requests();
    await visit(expect => expect("Instance reachable"));
    assert.ok(requests() > restored, "The restored instance must be checked on reopen");
    console.log("Desktop passed. Prepared, reopened cold, rejected a replacement and reached the original twice.");
  } finally {
    rmSync(profile, { recursive: true, force: true });
  }
}
