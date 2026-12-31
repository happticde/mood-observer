import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { bridge } from "./bridge.mjs";
import { visitDesktop } from "./together.mjs";

// Only the desktop runs here. Leave the initial blank tab open so losing
// the test tab cannot end the browser process by itself.
const host = bridge();
await using cleanup = new AsyncDisposableStack();
cleanup.defer(() => host.close());
await using site = createServer((_, res) => res.end("<title>Desktop restart</title>"));
await once(site.listen(0, "127.0.0.1"), "listening");
const origin = "http://127.0.0.1:" + site.address().port;
let tabGone = false, reopened = false;
await visitDesktop({ origin }, host, async ({ evaluate, page }) => {
  await evaluate('localStorage.setItem("visit", "first")');
  await page("Page.close");
  await host.tunnel("desktop", async debug => {
    const signal = AbortSignal.timeout(5000);
    for (;;) {
      const reply = await fetch(debug + "/json/list", { signal });
      assert.ok(reply.ok, "Cannot verify the closed tab");
      const pages = (await reply.json()).filter(item => item.type === "page");
      if (pages.length === 1 && pages[0].url === "about:blank") break;
      await delay(50, null, { signal });
    }
    tabGone = true;
  });
});
assert.ok(tabGone, "Missing first visit");
await visitDesktop({ origin }, host, async ({ evaluate }) => {
  reopened = await evaluate('localStorage.getItem("visit") === "first"');
});
assert.ok(reopened, "Missing cold visit or saved marker");
