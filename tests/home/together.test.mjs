import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { deliveries, observer, rehearse, runSuite } from "./together.mjs";
import { navigateHome, waitForPage } from "./android.mjs";
import { checkNetwork } from "./home-sync.mjs";

// Independent inventory of the original serial driver. The existing delivery
// test below checks both network variants inside the deliveries step.
const original = ["rehearse", "deliveries", "indicators", "quickCapture", "dayCorrection", "dailySignal",
  "desktopFirst", "phoneFirst", "phonePrompt", "desktopPrompt", "phoneHandover", "desktopHandover"];

async function inventory(mode, suite) {
  const seen = [];
  const completed = await runSuite(mode, suite, new AbortController().signal, async scenario => {
    await Promise.resolve();
    seen.push(scenario.name);
  });
  assert.deepEqual(completed, seen);
  return seen;
}

test("the two hosted jobs together run every original paired scenario exactly once", async () => {
  const workflow = JSON.parse(execFileSync("ruby", ["-ryaml", "-rjson", "-e",
    "puts JSON.generate(YAML.safe_load(File.read(ARGV.fetch(0)), aliases: true))", ".github/workflows/fast-checks.yml"]));
  const job = workflow.jobs["desktop-and-android"];
  assert.equal(job.strategy["fail-fast"], false);
  assert.ok(!job["continue-on-error"] && !job.needs && job.strategy["max-parallel"] !== 1);
  assert.deepEqual(job.strategy.matrix, { suite: ["capture", "check-ins"] });
  const step = job.steps.find(item => item.run?.includes("tests/home/emulator.sh"));
  assert.ok(!step["continue-on-error"]);
  assert.equal(step.env.PAIRED_SUITE, "${{ matrix.suite }}");
  assert.match(step.run, /exec sh tests\/home\/emulator\.sh "\$PAIRED_SUITE"/);
  const groups = await Promise.all(job.strategy.matrix.suite.map(name => inventory("emulator", name)));
  assert.deepEqual(groups, [original.slice(0, 7), original.slice(7)]);
  for (const mode of ["android", "emulator"]) assert.deepEqual(await inventory(mode, "all"), original);
});

test("a bad selection, interruption or failed scenario cannot pass the paired suite", async () => {
  for (const [mode, suite] of [["android", "capture"], ["android", "check-ins"], ["emulator", ""],
    ["emulator", "missing"], ["emulator", "constructor"], ["emulator", undefined]]) {
    await assert.rejects(inventory(mode, suite), /suite/);
  }
  for (const suite of ["capture", "check-ins"]) {
    const stop = new AbortController();
    let runs = 0;
    await assert.rejects(runSuite("emulator", suite, stop.signal, async () => {
      ++runs;
      stop.abort();
    }), { name: "AbortError" });
    assert.equal(runs, 1);
    await assert.rejects(runSuite("emulator", suite, new AbortController().signal, async () => {
      throw Error("synthetic failure");
    }), /synthetic failure/);
  }
});

test("the network check distinguishes a blocked home route from offline despite a stale online flag", async () => {
  for (const online of [true, false]) {
    const ui = {
      connection: status => assert.equal(status, "Service unavailable"),
      evaluate: expression => runInNewContext(expression, {
        navigator: { onLine: !online }, AbortSignal,
        async fetch(path, options) {
          assert.equal(path, "/shell.js");
          assert.equal(options.cache, "no-store");
          if (!online) throw new TypeError("Offline");
          return new Response("worker");
        },
      }),
    };
    await checkNetwork(ui, online);
    await assert.rejects(checkNetwork(ui, !online));
  }
});

function rehearsal(fault) {
  const steps = [];
  const device = name => async (cold, run) => {
    steps.push(name + (cold ? " reopen" : " open"));
    try {
      if (fault === "skip" && cold && name === "phone") return;
      await run(async (status, retry) => {
        steps.push(name + (retry ? " retry " : " ") + status);
        if (fault === "timeout" && name === "phone" && retry) throw Error("timeout");
      }, name + (cold ? " cold" : " warm"));
    } finally {
      steps.push(name + " close");
    }
  };
  const controller = new AbortController();
  const run = () => rehearse({
    async pair(desktop, phone) {
      steps.push("pair " + desktop + " and " + phone);
      if (fault === "pair") throw Error("No matching comparison");
      if (fault !== "missing") return async reopened => {
        steps.push("verify " + reopened);
        if (fault === "lost") throw Error("Missing authorized break");
      };
    },
    stop: () => steps.push("stop"),
    replace: () => steps.push("replace"),
    restore: () => steps.push("restore"),
    signal: controller.signal,
  }, device("desktop"), device("phone"), () => {
    steps.push("quit");
    if (fault === "interrupt") controller.abort();
  });
  return { steps, run };
}

test("both tabs confirm each phase before either advances", async () => {
  const { run, steps } = rehearsal();
  await run();
  assert.deepEqual(steps, [
    "desktop open", "phone open", "desktop Instance reachable", "phone Instance reachable",
    "pair desktop warm and phone warm", "stop", "phone close", "desktop close", "quit", "desktop reopen", "phone reopen",
    "desktop Service unavailable", "phone Service unavailable", "verify phone cold", "replace",
    "desktop retry Unexpected instance", "phone retry Unexpected instance", "restore",
    "desktop retry Instance reachable", "phone retry Instance reachable",
    "desktop retry Instance reachable", "phone retry Instance reachable", "phone close", "desktop close",
  ]);
});

test("a skipped visit, failed phase or interrupted restart never passes", async () => {
  for (const fault of ["skip", "timeout", "interrupt", "pair", "missing", "lost"]) {
    const { run, steps } = rehearsal(fault);
    await assert.rejects(run);
    assert.ok(!steps.includes("restore"));
    assert.ok(steps.includes("phone close") && steps.includes("desktop close"));
    if (["interrupt", "pair", "missing"].includes(fault)) assert.ok(!steps.includes("desktop reopen"));
    if (fault === "lost") assert.ok(!steps.includes("replace"));
  }
});

test("delivery requires closed browsers and both network variants", async () => {
  const variants = [];
  const noop = () => {};
  const run = fault => deliveries({
    signal: new AbortController().signal,
    async sync({ desktop, phone, quit }, offline) {
      variants.push(offline);
      await desktop(async () => {
        await phone("first", noop);
        if (fault === "overlap") await quit();
      });
      await quit();
      await phone("capture", noop);
      if (fault !== "warm") await quit();
      await phone("upload", noop);
      await quit();
      await desktop(noop);
      if (fault !== "missing correction") {
        await phone("restart", noop);
        await quit();
      }
      await phone("unapproved", noop);
      if (fault !== "incomplete") await quit();
    },
  }, check => check(), (phase, check) => {
    if (fault !== "skip" || phase !== "capture") return check();
  }, noop);
  await run();
  assert.deepEqual(variants, [true, false]);
  for (const fault of ["overlap", "warm", "skip", "missing correction", "incomplete"]) await assert.rejects(run(fault));
});

test("Android loses connectivity before loading the app and always restarts offline", async () => {
  const url = "http://127.0.0.1:81/";
  for (const offline of [true, false]) {
    for (const phase of ["capture", "upload", "restart"]) {
      const commands = [];
      await navigateHome((method, params) => {
        commands.push([method, params]);
        return {};
      }, url, phase, offline);
      assert.equal(commands[0][0], "Network.enable");
      if (offline || phase !== "capture") {
        assert.equal(commands[1][0], "Network.emulateNetworkConditions");
        assert.equal(commands[1][1].offline, true);
      } else assert.deepEqual(commands[1], ["Network.setBlockedURLs", { urls: [url + "api/*"] }]);
      assert.deepEqual(commands[2], ["Page.navigate", { url }]);
    }
  }
});

test("the observer reveals hidden diagnostics and rejects a background request before retry", async () => {
  const fixture = { origin: "http://127.0.0.1:81", api: "http://127.0.0.1:82", instance: "test",
    signal: new AbortController().signal };
  const text = { status: "Instance reachable", preparation: "Ready to reopen offline",
    service: fixture.api, instance: fixture.instance };
  const requests = [{ startTime: 0, initiatorType: "fetch" }];
  const details = { open: false };
  const toggle = { click() { details.open = !details.open; }, checkVisibility: () => true };
  const browser = {
    window: {}, location: { href: fixture.origin + "/" }, navigator: { serviceWorker: { controller: {} } },
    document: {
      querySelector(selector) {
        assert.equal(selector, "#retry");
        assert.equal(details.open, true);
        return { click() { requests.push({ startTime: 10, initiatorType: "fetch" }); } };
      },
      getElementById(id) {
        if (id === "connection") return details;
        if (id === "connection-toggle") return toggle;
        return { innerText: text[id], hasAttribute: () => true, checkVisibility: () => details.open };
      },
    },
    performance: { now: () => 10, getEntriesByName: () => requests },
  };
  const check = observer(fixture, "Synthetic", expression => runInNewContext(expression, browser));
  await check("Instance reachable");
  text.status = "Unexpected instance";
  await check("Unexpected instance", true);
  assert.equal(details.open, false);
  details.open = true;
  await assert.rejects(check("Instance reachable", true), /diagnostics/);
  details.open = false;
  requests.push({ startTime: 5, initiatorType: "fetch" });
  await assert.rejects(check("Instance reachable", true), /before retry/);
});

test("a visible Android target can still have an earlier document", async () => {
  const url = "http://127.0.0.1:81/fixture";
  const pages = ["about:blank", url];
  await waitForPage(expression => runInNewContext(expression, {
    location: { href: pages.shift() }, document: { readyState: "complete", title: "Fixture" },
  }), url);
  assert.equal(pages.length, 0);
  // Cleanup must work even when the home page failed to render its controls.
  const fixtureRoot = new URL("/", url).href;
  await waitForPage(expression => runInNewContext(expression, {
    location: { href: fixtureRoot }, document: { readyState: "complete", getElementById: () => null },
  }), fixtureRoot);
});
