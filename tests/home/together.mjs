import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { inBrowser } from "../interop/chrome.mjs";
import { withPhone } from "./android.mjs";

// Each visit owns its tab until both browsers finish. Leaving the first
// desktop visit waits for Chrome's actual exit before either can reopen.
export async function rehearse({ stop, replace, restore, signal }, desktop, phone, quit) {
  let completed = 0;
  async function both(cold, steps) {
    signal.throwIfAborted();
    await desktop(cold, left => phone(cold, async right => {
      await steps(async (status, retry = false) => {
        for (const check of [left, right]) {
          signal.throwIfAborted();
          await check(status, retry);
        }
        ++completed;
        signal.throwIfAborted();
      });
    }));
  }
  await both(false, async check => {
    await check("Instance reachable");
    await stop();
  });
  assert.equal(completed, 1, "Missing preparation");
  await quit();
  await both(true, async check => {
    await check("Service unavailable");
    await replace();
    await check("Unexpected instance", true);
    await restore();
    await check("Instance reachable", true);
    await check("Instance reachable", true);
  });
  assert.equal(completed, 5, "Incomplete two-device check");
}

export function observer({ origin, api, instance, signal }, name, evaluate) {
  let count = 0;
  return async (status, retry) => {
    // The marker and resource timing count belong to this document only.
    // A previous success or a second tab's request cannot satisfy a retry.
    if (name === "Android emulator" && count === 3) await evaluate('document.querySelector("#retry").disabled = true');
    const started = retry ? await evaluate(`(() => {
      if (!window.homeCheck ||
          performance.getEntriesByName("${api}/instance", "resource").length !== ${count}) return;
      const start = performance.now();
      document.querySelector("#retry").click();
      return start;
    })()`) : 0;
    assert.ok(Number.isFinite(started), name + " changed document or probe count before retry");
    ++count;
    for (let i = 0; i < 150; ++i) {
      signal.throwIfAborted();
      const state = await evaluate(`(() => {
        const element = id => document.getElementById(id);
        if (!element("preparation")?.hasAttribute("data-ready") ||
            element("status").innerText === "Checking…") return;
        const probes = performance.getEntriesByName("${api}/instance", "resource");
        return {
          requests: probes.length,
          fresh: probes.at(-1)?.initiatorType === "fetch" && probes.at(-1).startTime >= ${started},
          same: ${retry ? "window.homeCheck === true" : "(window.homeCheck = true)"},
          ready: location.href === "${origin}/" && !document.hidden && !!navigator.serviceWorker.controller &&
            ["instance", "service", "preparation", "status", "retry"].every(id => element(id).checkVisibility()) &&
            element("preparation").innerText === "Ready to reopen offline" &&
            element("instance").innerText === "${instance}" && element("service").innerText === "${api}" &&
            !element("retry").disabled,
          matches: element("status").innerText === "${status}"
        };
      })()`);
      if (state && state.requests >= count) {
        assert.ok(state.same && state.fresh && state.requests === count, name + " changed tabs or lost a fresh probe");
        assert.ok(state.ready, name + " lost the visible original reference or offline readiness");
        assert.ok(state.matches, name + " expected " + status);
        console.log(name + " passed: " + status + (retry ? " (retry " + (count - 1) + ")" : ""));
        return;
      }
      await delay(100, null, { signal });
    }
    throw Error(name + " timed out waiting for a fresh probe and offline readiness");
  };
}

export async function together(fixture, mode, transport) {
  const profile = mkdtempSync(join(tmpdir(), "mood-home-"));
  const desktop = (_, run) => inBrowser(profile, fixture.origin, false,
    evaluate => run(observer(fixture, "Desktop", evaluate)),
    { readySelector: "#preparation[data-ready]", observe: () => {} });
  try {
    await withPhone(fixture, mode, transport, (visit, quit) => {
      const label = mode === "emulator" ? "Android emulator" : "Physical Android";
      const phone = (cold, run) => visit(cold, evaluate => run(observer(fixture, label, evaluate)));
      return rehearse(fixture, desktop, phone, quit);
    });
  } finally {
    rmSync(profile, { recursive: true, force: true });
  }
}
