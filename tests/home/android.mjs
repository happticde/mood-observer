import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { androidPage, withTab } from "../postgres/sessions/android.mjs";

function adb(...args) {
  const result = spawnSync(process.env.ADB || "adb", args, { encoding: "utf8", timeout: 15000 });
  if (result.error?.code === "ENOENT") throw Error("Set ADB to the Android Debug Bridge executable");
  if (result.status !== 0) throw Error("Android command failed or timed out: " + (args[2] ?? args[0]));
  return result.stdout.trim();
}

export function selectTarget(list, mode) {
  const rows = list.trim().split(/\r?\n/).slice(1).filter(Boolean);
  if (!rows.length) throw Error("No Android target connected");
  if (rows.length !== 1) throw Error("Multiple Android targets. Connect only the test device");
  const [serial, state, ...properties] = rows[0].split(/\s+/);
  if (state === "unauthorized") throw Error("Android unauthorized. Authorize the test computer first");
  if (state !== "device") throw Error("Android offline or unavailable");
  if (mode === "emulator") assert.ok(/^emulator-\d+$/.test(serial), "Expected the test emulator");
  else assert.ok(properties.some(field => field.startsWith("usb:")), "Expected one USB test phone");
  const id = rows[0].match(/\btransport_id:(\d+)\b/);
  if (!id) throw Error("Update Android platform tools for transport selection");
  return id[1];
}

function target(mode, original) {
  const id = selectTarget(adb("devices", "-l"), mode);
  const command = (...args) => adb("-t", id, ...args);
  const virtual = command("shell", "getprop", "ro.boot.qemu") || command("shell", "getprop", "ro.kernel.qemu");
  if ((virtual === "1") !== (mode === "emulator")) throw Error("Wrong Android target type");
  if (mode === "android" && (!command("shell", "dumpsys", "power").includes("mWakefulness=Awake") ||
      !/\bshowing=false\b/.test(command("shell", "dumpsys", "window", "policy"))))
    throw Error("Unlock the Android test phone and keep it awake");
  if (!command("shell", "pm", "path", "com.android.chrome").startsWith("package:"))
    throw Error("Chrome missing on Android");
  const user = command("shell", "am", "get-current-user");
  if (!/^\d+$/.test(user)) throw Error("Expected an active Android test profile");
  const key = id + "-" + user;
  if (original && key !== original) throw Error("Android target or profile changed during setup");
  return { key, command, user };
}

if (import.meta.main) {
  try {
    process.stdout.write(target(process.argv[2]).key);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

export async function withPorts(command, origin, api, run) {
  using cleanup = new DisposableStack();
  function add(direction, source, destination) {
    const assigned = command(direction, "--no-rebind", source, destination);
    if (source === "tcp:0") {
      if (!/^[1-9]\d*$/.test(assigned)) throw Error("Expected a new debugging port");
      source = "tcp:" + assigned;
    }
    const lookup = () => command(direction, "--list").split("\n")
      .map(row => row.trim().split(/\s+/)).find(row => row[1] === source);
    cleanup.defer(() => {
      if (lookup()?.[2] !== destination) throw Error("Android forwarding changed during the test");
      command(direction, "--remove", source);
      if (lookup()) throw Error("Android test forwarding still present");
    });
    return assigned;
  }
  const debug = add("forward", "tcp:0", "localabstract:chrome_devtools_remote");
  for (const address of [origin, api]) {
    const port = "tcp:" + new URL(address).port;
    add("reverse", port, port);
  }
  return await run("http://127.0.0.1:" + debug);
}

const chrome = "com.android.chrome";
async function openChrome(command, debug) {
  command("shell", "am", "start", "-a", "android.intent.action.MAIN", "-c", "android.intent.category.LAUNCHER",
    "-p", chrome);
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
  throw Error("Android did not load the expected test document");
}

export async function withPhone({ origin, api, signal }, mode, transport, run) {
  const { command, user } = target(mode, transport);
  function checkUser() {
    if (command("shell", "am", "get-current-user") !== user) throw Error("Android profile changed");
  }
  const blank = origin + "/" + randomUUID();
  const root = origin + "/";
  const empty = `(async () => location.origin === "${origin}" && !localStorage.length &&
    !sessionStorage.length && !(await indexedDB.databases()).length && !(await caches.keys()).length &&
    !(await navigator.serviceWorker.getRegistrations()).length)()`;
  await withPorts(command, origin, api, async debug => {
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
      checkUser();
      command("shell", "am", "force-stop", "--user", user, chrome);
      if (command("shell", "pidof com.android.chrome || true")) throw Error("Android Chrome still running");
    }
    async function visit(cold, check) {
      checkUser();
      await openChrome(command, debug);
      await withTab(debug, cold ? root : blank, async socket => {
        const client = androidPage(socket);
        const { evaluate, page } = client;
        let keepForRestart = false;
        try {
          if (!cold) {
            await waitForPage(evaluate, blank);
            assert.ok(await evaluate('document.title === "Fixture"'), "Missing Android setup page");
            assert.ok(await evaluate(empty), "Expected an unused Android test origin");
            ownsData = true;
            const result = await page("Page.navigate", { url: root });
            if (result.errorText) throw Error("Android navigation failed");
          }
          await waitForPage(evaluate, root);
          await check(evaluate);
          keepForRestart = !cold;
        } finally {
          if (ownsData && !keepForRestart) await clear(client);
        }
      }, command);
    }
    try {
      await run(visit, quit);
    } finally {
      // Includes interruption between process exit and the cold visit.
      if (ownsData) {
        checkUser();
        await openChrome(command, debug);
        await withTab(debug, root, async socket => {
          const client = androidPage(socket);
          try {
            await waitForPage(client.evaluate, root);
          } finally {
            await clear(client);
          }
        }, command);
      }
    }
  });
  console.log("Android test tabs, worker, cache and port mappings removed.");
}
