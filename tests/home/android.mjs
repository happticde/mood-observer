import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { pageClient, withTab } from "../postgres/sessions/android.mjs";

const chrome = "com.android.chrome";
async function openChrome(host, debug) {
  await host.call("android-launch");
  for (let i = 0; i < 80; ++i) {
    const reply = await fetch(debug + "/json/version", { signal: AbortSignal.timeout(1000) }).catch(() => null);
    if (reply?.ok) {
      const info = await reply.json();
      if (info["Android-Package"] !== chrome || !/^Chrome\/\d+\.[\d.]+$/.test(info.Browser))
        throw Error("Expected Chrome on Android");
      console.log("Android " + info.Browser);
      return;
    }
    await delay(150);
  }
  throw Error("Android Chrome unavailable. Unlock the test phone and complete Chrome setup");
}

// Chrome can advertise the target URL before the new document commits.
export async function waitForPage(evaluate, url) {
  for (let i = 0; i < 150; ++i) {
    if (await evaluate(`location.href === "${url}" && document.readyState === "complete"`)) return;
    await delay(100);
  }
  throw Error("Chrome did not load the expected test document");
}

// Set conditions on the new test tab before its first app request. The
// USB adapter puts only service traffic under /api/ on the same origin.
export async function navigateHome(page, url, phase, offline) {
  if (phase === "capture" || phase === "upload" || phase === "restart") {
    await page("Network.enable");
    if (offline || phase !== "capture") {
      await page("Network.emulateNetworkConditions", {
        offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1,
      });
    } else await page("Network.setBlockedURLs", { urls: [url + "api/*"] });
  }
  const result = await page("Page.navigate", { url });
  if (result.errorText) throw Error("Android navigation failed");
}

export async function withPhone({ origin, signal }, host, run) {
  const blank = origin + "/" + randomUUID();
  const root = origin + "/";
  const empty = `(async () => location.origin === "${origin}" && !localStorage.length &&
    !sessionStorage.length && !(await indexedDB.databases()).length && !(await caches.keys()).length &&
    !(await navigator.serviceWorker.getRegistrations()).length)()`;
  await host.tunnel("android", async debug => {
    const visitTab = (url, run) => withTab(debug, url, run, () => host.call("android-open", url));
    let ownsData = false;
    async function clear({ page, evaluate }) {
      await page("Storage.clearDataForOrigin", {
        origin, storageTypes: "service_workers,cache_storage,local_storage,indexeddb",
      });
      assert.ok(await evaluate(empty), "Android test storage still present");
      ownsData = false;
      console.log("Verified removal of Android test site data.");
    }
    function quit() {
      signal.throwIfAborted();
      return host.call("android-quit");
    }
    async function visit(phase, check, offline) {
      const fresh = phase === "first" || phase === "unapproved";
      // Only the pairing rehearsal shuts down the entire publisher.
      const direct = phase === "reopen";
      assert.equal(ownsData, !fresh, "Unexpected Android test storage lifecycle");
      await openChrome(host, debug);
      await visitTab(direct ? root : blank, async socket => {
        const client = pageClient(socket);
        const { evaluate, page } = client;
        let keepForRestart = false;
        try {
          if (!direct) {
            await waitForPage(evaluate, blank);
            assert.ok(await evaluate('document.title === "Fixture"'), "Missing Android setup page");
            if (fresh) {
              assert.ok(await evaluate(empty), "Expected an unused Android test origin");
              ownsData = true;
            }
            await navigateHome(page, root, phase, offline);
          }
          await waitForPage(evaluate, root);
          await check(client);
          keepForRestart = phase === "first" || phase === "capture" || phase === "upload";
        } finally {
          if (ownsData && !keepForRestart) await clear(client);
        }
      });
    }
    // Keep a desktop shutdown failure even if reconnecting for cleanup
    // between visits also fails.
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(async () => {
      if (ownsData) {
        await openChrome(host, debug);
        await visitTab(root, async socket => {
          const client = pageClient(socket);
          try {
            await waitForPage(client.evaluate, root);
          } finally {
            await clear(client);
          }
        });
      }
    });
    await run(visit, quit);
  });
}
