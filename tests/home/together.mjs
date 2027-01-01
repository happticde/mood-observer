import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { pageClient, withPageSocket } from "../postgres/sessions/android.mjs";
import { navigateHome, waitForPage, withPhone } from "./android.mjs";
import { toggleConnection } from "./controls.mjs";
import { indicators } from "./indicators.mjs";
import { quickCapture } from "./quick-capture.mjs";
import { dayCorrection } from "./day-correction.mjs";
import { dailySignal, desktopFirst, phoneFirst } from "./daily-signal.mjs";
import { phonePrompt, desktopPrompt } from "./daily-prompt.mjs";
import { phoneHandover, desktopHandover } from "./prompt-handover.mjs";

// Each visit owns its tab until both browsers finish. Leaving the first
// desktop visit waits for Chrome's actual exit before either can reopen.
export async function rehearse({ pair, stop, replace, restore, signal }, desktop, phone, quit) {
  let completed = 0, verify;
  async function both(cold, steps) {
    signal.throwIfAborted();
    await desktop(cold, (left, desktopTab) => phone(cold, async (right, phoneTab) => {
      await steps(async (status, retry = false) => {
        for (const check of [left, right]) {
          signal.throwIfAborted();
          await check(status, retry);
        }
        ++completed;
        signal.throwIfAborted();
      }, desktopTab, phoneTab);
    }));
  }
  await both(false, async (check, desktopTab, phoneTab) => {
    await check("Instance reachable");
    verify = await pair(desktopTab, phoneTab);
    assert.equal(typeof verify, "function", "Missing phone restart check");
    signal.throwIfAborted();
    await stop();
  });
  assert.equal(completed, 1, "Missing preparation");
  await quit();
  await both(true, async (check, _, phoneTab) => {
    await check("Service unavailable");
    await verify(phoneTab);
    signal.throwIfAborted();
    await replace();
    await check("Unexpected instance", true);
    await restore();
    await check("Instance reachable", true);
    await check("Instance reachable", true);
  });
  assert.equal(completed, 5, "Incomplete two-device check");
}

// Verify the order at the browser boundary. A skipped callback or a tab
// closing without a confirmed process exit cannot count as a cold restart.
export async function deliveries({ signal, sync }, desktop, visit, quit) {
  for (const offline of [true, false]) {
    const expected = ["desktop", "first", "exit", "quit", "capture", "quit",
      "upload", "quit", "desktop", "exit", "restart", "quit", "unapproved", "quit"];
    function step(name) {
      signal.throwIfAborted();
      assert.equal(name, expected.shift(), "Unexpected home sync visit");
    }
    await sync({
      async desktop(run) {
        await desktop(tab => {
          step("desktop");
          return run(tab);
        });
        step("exit");
      },
      phone: (phase, run) => visit(phase, tab => {
        step(phase);
        return run(tab);
      }, offline),
      async quit() {
        await quit();
        step("quit");
      },
    }, offline);
    assert.equal(expected.length, 0, "Incomplete home sync");
  }
}

export function observer({ origin, api, instance, signal }, name, evaluate) {
  let count = 0;
  return async (status, retry) => {
    await toggleConnection(evaluate, true);
    // The marker and resource timing count belong to this document only.
    // A previous success or a second tab's request cannot satisfy a retry.
    const started = retry ? await evaluate(`(() => {
      if (!window.homeCheck ||
          performance.getEntriesByName("${origin}/api/instance", "resource").length !== ${count}) return;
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
        const probes = performance.getEntriesByName("${origin}/api/instance", "resource");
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
        await toggleConnection(evaluate, false);
        console.log(name + " passed: " + status + (retry ? " (retry " + (count - 1) + ")" : ""));
        return;
      }
      await delay(100, null, { signal });
    }
    throw Error(name + " timed out waiting for a fresh probe and offline readiness");
  };
}

// Pairing stops the publisher, so keep it with the deliveries that resume
// it. Each independent answer order enrolls a fresh pair and can run alone.
const suites = new Map([
  ["capture", [rehearse, deliveries, indicators, quickCapture, dayCorrection, dailySignal, desktopFirst]],
  ["check-ins", [phoneFirst, phonePrompt, desktopPrompt, phoneHandover, desktopHandover]],
]);

export async function runSuite(mode, suite, signal, run) {
  const scenarios = suite === "all" ? [...suites.values()].flat() : suites.get(suite);
  assert.ok(scenarios?.length && (suite === "all" || mode === "emulator"), "Invalid paired suite");
  const completed = [];
  for (const scenario of scenarios) {
    signal.throwIfAborted();
    await run(scenario);
    signal.throwIfAborted();
    completed.push(scenario.name);
  }
  return completed;
}

// A page can disappear while the rest of the paired check is running.
// Send just one command on the browser endpoint of this launch.
async function closeBrowser(debug, path) {
  if (!/^\/devtools\/browser\/[a-f0-9-]+$/.test(path)) throw Error("Browser.close: invalid browser path");
  const socket = new WebSocket(debug.replace("http:", "ws:") + path);
  const { promise, resolve, reject } = Promise.withResolvers();
  const fail = reason => reject(Error("Browser.close: " + reason));
  const timer = setTimeout(() => fail("timeout"), 15000);
  try {
    socket.addEventListener("error", () => fail("connection failed"));
    socket.addEventListener("close", () => fail("connection closed before reply"));
    socket.addEventListener("open", () => {
      try {
        socket.send(JSON.stringify({ id: 1, method: "Browser.close" }));
      } catch {
        fail("send failed");
      }
    }, { once: true });
    socket.addEventListener("message", ({ data }) => {
      try {
        const reply = JSON.parse(data);
        if (reply.method && !("id" in reply)) return;
        if (reply.id !== 1 || "error" in reply || !reply.result ||
            typeof reply.result !== "object" || Array.isArray(reply.result)) return fail("invalid reply");
        resolve();
      } catch {
        fail("invalid reply");
      }
    });
    await promise;
  } finally {
    clearTimeout(timer);
    socket.close();
  }
}

export async function visitDesktop(fixture, host, run, offline = false) {
  const path = await host.call("desktop-launch");
  const failures = [];
  const record = error => failures.push(error);
  await host.tunnel("desktop", async debug => {
    const response = await fetch(debug + "/json/new?about:blank", {
      method: "PUT", signal: AbortSignal.timeout(15000),
    });
    assert.ok(response.ok, "Cannot open the desktop test tab");
    const { id } = await response.json();
    await withPageSocket(debug, id, async socket => {
      const { evaluate, page } = pageClient(socket);
      const url = fixture.origin + "/";
      if (offline) await navigateHome(page, url, "restart", true);
      else {
        const navigation = await page("Page.navigate", { url });
        assert.ok(!navigation.errorText, "Desktop navigation failed");
      }
      await waitForPage(evaluate, url);
      await run({ evaluate, page });
    });
  }).catch(record);

  // Still verify the process if setup, the scenario or the close command
  // failed. A clean exit cannot stand in for a missing reply, or vice versa.
  await host.tunnel("desktop", debug => closeBrowser(debug, path)).catch(record);
  try {
    await host.call("desktop-exit");
    if (failures.length) console.error("Desktop Chrome exited cleanly after a failed visit or close.");
  } catch (error) {
    record(error);
  }
  if (failures.length === 1) throw failures[0];
  if (failures.length) throw new AggregateError(failures, "Multiple desktop failures");
}

export async function together(fixture, mode, host, suite) {
  const desktop = (run, offline) => visitDesktop(fixture, host, run, offline);
  let completed;
  await withPhone(fixture, host, async (visit, quit) => {
    const label = mode === "emulator" ? "Android emulator" : "Physical Android";
    const watch = (name, run) => client => run(observer(fixture, name, client.evaluate), client);
    completed = await runSuite(mode, suite, fixture.signal, async scenario => {
      if (scenario === rehearse) return rehearse(fixture, (_, run) => desktop(watch("Desktop", run)),
        (cold, run) => visit(cold ? "reopen" : "first", watch(label, run)), quit);
      if (scenario === deliveries) return deliveries(fixture, desktop, visit, quit);
      await fixture.restore();
      await scenario({
        desktop, phone: (phase, run) => visit(phase, run, true), quit,
        invitation: () => host.call("invitation"),
        committed: account => host.call("committed", account),
      });
    });
  });
  assert.ok(completed?.length, "Missing paired suite");
  console.log(`Paired suite ${suite} passed: ${completed.join(", ")}.`);
  return suite;
}
