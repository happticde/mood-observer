import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { observer, rehearse } from "./together.mjs";
import { selectTarget, waitForPage, withPorts } from "./android.mjs";

function rehearsal(fault) {
  const steps = [];
  const device = name => async (cold, run) => {
    steps.push(name + (cold ? " reopen" : " open"));
    try {
      if (fault === "skip" && cold && name === "phone") return;
      await run(async (status, retry) => {
        steps.push(name + (retry ? " retry " : " ") + status);
        if (fault === "timeout" && name === "phone" && retry) throw Error("timeout");
      });
    } finally {
      steps.push(name + " close");
    }
  };
  const controller = new AbortController();
  const run = () => rehearse({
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
    "stop", "phone close", "desktop close", "quit", "desktop reopen", "phone reopen",
    "desktop Service unavailable", "phone Service unavailable", "replace",
    "desktop retry Unexpected instance", "phone retry Unexpected instance", "restore",
    "desktop retry Instance reachable", "phone retry Instance reachable",
    "desktop retry Instance reachable", "phone retry Instance reachable", "phone close", "desktop close",
  ]);
});

test("a skipped visit, failed phase or interrupted restart never passes", async () => {
  for (const fault of ["skip", "timeout", "interrupt"]) {
    const { run, steps } = rehearsal(fault);
    await assert.rejects(run);
    assert.ok(!steps.includes("restore"));
    assert.ok(steps.includes("phone close") && steps.includes("desktop close"));
    if (fault === "interrupt") assert.ok(!steps.includes("desktop reopen"));
  }
});

test("a background request cannot stand in for the final retry", async () => {
  const fixture = { origin: "http://127.0.0.1:81", api: "http://127.0.0.1:82", instance: "test",
    signal: new AbortController().signal };
  const text = { status: "Instance reachable", preparation: "Ready to reopen offline",
    service: fixture.api, instance: fixture.instance };
  const requests = [{ startTime: 0, initiatorType: "fetch" }];
  const browser = {
    window: {}, location: { href: fixture.origin + "/" }, navigator: { serviceWorker: { controller: {} } },
    document: { querySelector: () => ({ click() {} }), getElementById: id => ({
      innerText: text[id], hasAttribute: () => true, checkVisibility: () => true,
    }) },
    performance: { now: () => 10, getEntriesByName: () => requests },
  };
  const check = observer(fixture, "Synthetic", expression => runInNewContext(expression, browser));
  await check("Instance reachable");
  requests.push({ startTime: 5, initiatorType: "fetch" });
  await assert.rejects(check("Instance reachable", true), /before retry/);
});

const usb = "synthetic device usb:1 transport_id:5";
const emulated = "emulator-5554 device transport_id:8";
const devices = rows => "List of devices attached\n" + rows + "\n";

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

test("the documented command rejects missing or invalid targets before starting Docker", t => {
  const dir = mkdtempSync(join(tmpdir(), "mood-home-adb-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const ADB = join(dir, "test adb");
  writeFileSync(ADB, '#!/bin/sh\n[ "$*" = "devices -l" ] || exit 1\nprintf "%s" "$LIST"\n', { mode: 0o700 });
  writeFileSync(join(dir, "docker"), "#!/bin/sh\nexit 42\n", { mode: 0o700 });
  for (const [rows, message] of [
    ["", /No Android/], [usb + "\n" + emulated, /Multiple/], [usb.replace("device", "unauthorized"), /unauthorized/],
  ]) {
    const result = spawnSync("sh", ["tests/postgres/check-isolation.sh", "18", "--home", "--android"], {
      env: { PATH: dir + ":" + process.env.PATH, ADB, LIST: devices(rows) }, encoding: "utf8", timeout: 5000,
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, message);
    assert.doesNotMatch(result.stderr, /synthetic|emulator-5554/);
    assert.equal(result.stdout, "");
  }
});

test("accept only one authorized transport of the requested kind", () => {
  assert.equal(selectTarget(devices(usb), "android"), "5");
  assert.equal(selectTarget(devices(emulated), "emulator"), "8");
  for (const [rows, pattern] of [
    [usb.replace("device", "offline"), /offline/],
    [usb.replace("usb:1", ""), /USB/], [emulated, /USB/],
  ]) assert.throws(() => selectTarget(devices(rows), "android"), pattern);
  assert.throws(() => selectTarget(devices(usb), "emulator"), /emulator/);
});

test("release only owned ports on partial setup, failure, interruption and success", async () => {
  for (const fault of ["collision", "interrupt", "removal", "success"]) {
    const rules = { forward: new Map(), reverse: new Map([["tcp:99", "tcp:88"]]) };
    if (fault === "collision") rules.reverse.set("tcp:82", "tcp:88");
    const original = structuredClone(rules);
    function adb(direction, action, local, remote) {
      const active = rules[direction];
      if (action === "--list") return [...active].map(pair => "test " + pair.join(" ")).join("\n");
      if (action === "--remove") {
        if (fault === "removal" && local === "tcp:82") throw Error("Removal failed");
        assert.ok(active.delete(local));
        return "";
      }
      assert.equal(action, "--no-rebind");
      if (active.has(local)) throw Error("Busy");
      active.set(local === "tcp:0" ? "tcp:1234" : local, remote);
      return local === "tcp:0" ? "1234" : "";
    }
    const run = withPorts(adb, "http://127.0.0.1:81", "http://127.0.0.1:82", async debug => {
      assert.equal(debug, "http://127.0.0.1:1234");
      assert.equal(rules.reverse.get("tcp:81"), "tcp:81");
      assert.equal(rules.reverse.get("tcp:82"), "tcp:82");
      if (fault === "interrupt") throw Error("Interrupted");
    });
    if (fault === "success") await run;
    else await assert.rejects(run);
    if (fault === "removal") original.reverse.set("tcp:82", "tcp:82");
    assert.deepEqual(rules, original);
  }
});
