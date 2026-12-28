import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { setTimeout as delay } from "node:timers/promises";

function adb(...args) {
  const result = spawnSync(process.env.ADB || "adb", args, { encoding: "utf8", timeout: 15000 });
  assert.equal(result.status, 0, "Android test command failed: " + args[0]);
  return result.stdout.trim();
}

export async function withForwarding(command, port, run) {
  // Release both rules even on partial setup. Retain the original failure
  // if the device disconnects and cleanup itself fails.
  using cleanup = new DisposableStack();
  function add(direction, destination) {
    const assigned = command(direction, "--no-rebind", "tcp:0", destination);
    assert.ok(/^[1-9]\d*$/.test(assigned), "Expected a new loopback port");
    cleanup.defer(() => remove(direction, assigned));
    return assigned;
  }
  function remove(direction, assigned) {
    const local = "tcp:" + assigned;
    command(direction, "--remove", local);
    assert.ok(!command(direction, "--list").split("\n").some(line => line.split(/\s+/)[1] === local),
      "Test forwarding still present");
  }
  const debug = add("forward", "localabstract:chrome_devtools_remote");
  const site = add("reverse", "tcp:" + port);
  return await run("http://127.0.0.1:" + debug, "http://127.0.0.1:" + site);
}

// Android Chrome cannot create a blank target through the desktop driver.
// Open a fresh URL and attach only to that page on the authorized test profile.
export async function withTab(debug, url, run, command = adb) {
  const request = async path => {
    const response = await fetch(debug + "/json/" + path, { signal: AbortSignal.timeout(15000) });
    assert.ok(response.ok, "Android Chrome debugging unavailable");
    return response;
  };
  const targets = async () => (await request("list")).json();
  await request("version");
  const original = new Set((await targets()).map(item => item.id));
  const find = async () => (await targets()).find(item =>
    item.type === "page" && item.url === url && !original.has(item.id));
  await using cleanup = new AsyncDisposableStack();
  let tab;
  cleanup.defer(async () => {
    tab ??= await find();
    if (!tab) return;
    await request("close/" + tab.id);
    for (let i = 0; i < 100; ++i) {
      if (!(await targets()).some(item => item.id === tab.id)) return;
      await delay(100);
    }
    throw Error("Android test tab still open");
  });
  await command("shell", "am", "start", "-a", "android.intent.action.VIEW", "-d", url, "-p", "com.android.chrome");
  for (let i = 0; i < 100 && !tab; ++i) {
    await delay(100);
    tab = await find();
  }
  assert.ok(tab, "Open Chrome on the unlocked Android test profile");
  return await withPageSocket(debug, tab.id, run);
}

export async function withPageSocket(debug, id, run) {
  using cleanup = new DisposableStack();
  const socket = new WebSocket(debug.replace("http:", "ws:") + "/devtools/page/" + id);
  cleanup.defer(() => socket.close());
  await once(socket, "open", { signal: AbortSignal.timeout(15000) });
  return await run(socket);
}

export function pageClient(socket, observe = () => {}) {
  let sequence = 0;
  const pending = new Map();
  socket.addEventListener("message", ({ data }) => {
    const { id, result, error, method } = JSON.parse(data);
    if (["Runtime.consoleAPICalled", "Runtime.exceptionThrown", "Log.entryAdded"].includes(method)) observe(data);
    pending.get(id)?.(error, result);
  });
  function page(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = ++sequence;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(Error(method + ": timeout"));
      }, 15000);
      pending.set(id, (error, result) => {
        clearTimeout(timer);
        pending.delete(id);
        if (error) reject(Error("Chrome command failed: " + method));
        else resolve(result);
      });
      socket.send(JSON.stringify({ id, method, params }));
    });
  }
  async function evaluate(expression) {
    const { result, exceptionDetails } = await page("Runtime.evaluate", {
      expression, returnByValue: true, awaitPromise: true,
    });
    if (exceptionDetails) throw Error("Chrome evaluation failed");
    return result.value;
  }
  return { page, evaluate };
}

async function visits(socket, origin, blank, observe, expected, run) {
  let count = 0;
  const { page, evaluate } = pageClient(socket, observe);
  const offline = value => page("Network.emulateNetworkConditions", {
    offline: value, latency: 0, downloadThroughput: -1, uploadThroughput: -1,
  });
  // A page-scoped wake lock expires on every navigation. Never change device settings.
  const awake = () => evaluate('navigator.wakeLock.request("screen").then(lock => { window.awake = lock; })');
  async function navigate(url, ready) {
    const navigation = await page("Page.navigate", { url });
    assert.ok(!navigation.errorText, "Failed Android fixture navigation");
    for (let i = 0; i < 100; ++i) {
      await delay(100);
      if (await evaluate(`location.href === ${JSON.stringify(url)} && (${ready})`)) return awake();
    }
    throw Error("Android fixture did not become ready");
  }
  async function visit(test) {
    await navigate(origin + "/", "!!window.fixture && !document.hidden");
    try {
      return await test(evaluate, offline, page, { android: true });
    } finally {
      await offline(false);
      await navigate(blank, "!window.fixture");
      ++count;
    }
  }
  for (const domain of ["Network", "Runtime", "Log"]) await page(domain + ".enable");
  const empty = `(async () => location.origin === ${JSON.stringify(origin)} && !localStorage.length &&
    !sessionStorage.length && !(await indexedDB.databases()).length && !(await caches.keys()).length &&
    !(await navigator.serviceWorker.getRegistrations()).length)()`;
  assert.ok(await evaluate(empty), "Expected an unused Android test origin");
  assert.ok(await evaluate("!document.hidden"), "Unlock and keep Chrome in the foreground");
  await awake();
  try {
    await run(visit);
    assert.equal(count, expected, "Unexpected Android visit count");
  } finally {
    await page("Storage.clearDataForOrigin", { origin, storageTypes: "indexeddb" });
    assert.ok(await evaluate(empty), "Android test storage still present");
  }
}

// Keep the fixture's HTTPS service identity. Only the test page's transport
// uses the USB loopback route. Never change certificate or permission settings.
export async function withAndroid({ publish, proxy, origin, group, observe }, run) {
  assert.equal(adb("get-state"), "device", "Expected an authorized Android test device");
  const path = "/" + randomUUID();
  let site;
  const server = createServer((req, res) => {
    res.setHeader("Cache-Control", "no-store");
    if (site !== "http://" + req.headers.host) return res.writeHead(400).end();
    if (req.url === path) return res.writeHead(200, { "Content-Type": "text/html" }).end("<title>Fixture</title>");
    if (!req.url.startsWith("/api/")) return publish(req, res, true);
    if (req.headers["sec-fetch-site"] !== "same-origin" || (req.headers.origin && req.headers.origin !== site))
      return res.writeHead(403).end();
    req.url = req.url.slice(4);
    req.headers.origin = origin;
    proxy.emit("request", req, res);
  });
  await once(server.listen(0, "127.0.0.1"), "listening");
  try {
    await withForwarding(adb, server.address().port, (debug, address) => {
      site = address;
      return withTab(debug, site + path, socket =>
        visits(socket, site, site + path, observe, group === "android-limited" ? 64 : 46, run));
    });
  } finally {
    server.close();
    server.closeAllConnections();
  }
}
