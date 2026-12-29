// Control only the child process launched with this experiment's temporary profile.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";

const chrome = process.env.CHROME_BIN || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

export function browserClosed(child) {
  // Chrome helpers can inherit stderr. Drain final diagnostics after Chrome
  // exits, then release only our reader if a helper still holds the pipe.
  child.once("exit", () => {
    const drain = setTimeout(() => child.stderr.destroy(), 500);
    child.once("close", () => clearTimeout(drain));
  });
  return once(child, "close");
}

export class BrowserStartupTimeout extends Error {
  constructor(method) {
    super(`${method}: timeout`);
    this.name = "BrowserStartupTimeout";
    this.method = method;
  }
}

export async function inBrowser(profile, origin, offline, test, { requireWorker = true, pin, observe, readySelector, blocked } = {}) {
  const child = spawn(chrome, [
    "--headless=new", "--remote-debugging-pipe", `--user-data-dir=${profile}`,
    "--no-first-run", "--no-default-browser-check", "--disable-background-networking",
    "--disable-sync", "--disable-extensions", "--disable-component-update",
    ...(pin ? [`--ignore-certificate-errors-spki-list=${pin}`] : []), "about:blank",
  ], { stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"] });
  const closed = browserClosed(child);
  let diagnostics = "";
  child.stderr.on("data", observe ?? (data => { diagnostics = (diagnostics + data).slice(-600); }));
  let sequence = 0, buffer = "";
  const pending = new Map();
  child.stdio[4].setEncoding("utf8").on("data", chunk => {
    buffer += chunk;
    const messages = buffer.split("\0");
    buffer = messages.pop();
    for (const raw of messages) {
      const { id, result, error, method } = JSON.parse(raw);
      if (observe && ["Runtime.consoleAPICalled", "Runtime.exceptionThrown", "Log.entryAdded"].includes(method))
        observe(raw);
      if (pending.has(id)) pending.get(id)(error, result);
    }
  });
  child.on("close", () => {
    for (const done of pending.values()) done({ message: "Chrome exited" });
  });
  function call(method, params = {}, sessionId) {
    return new Promise((resolve, reject) => {
      const id = ++sequence;
      const timer = setTimeout(() => {
        pending.delete(id);
        // Only the driver's own deadline for the initial blank target qualifies.
        const startup = sessionId === undefined &&
          (method === "Target.createTarget" || method === "Target.attachToTarget");
        reject(startup ? new BrowserStartupTimeout(method) : Error(`${method}: timeout`));
      }, 15000);
      function done(error, result) {
        clearTimeout(timer);
        pending.delete(id);
        if (error) reject(Error(`${method}: ${error.message}`));
        else resolve(result);
      }
      pending.set(id, done);
      child.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + "\0");
    });
  }
  try {
    const { targetId } = await call("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await call("Target.attachToTarget", { targetId, flatten: true });
    const page = (method, params) => call(method, params, sessionId);
    const setOffline = value => page("Network.emulateNetworkConditions", {
      offline: value, latency: 0, downloadThroughput: -1, uploadThroughput: -1,
    });
    const evaluate = async expression => {
      const { result, exceptionDetails } = await page("Runtime.evaluate", {
        expression, awaitPromise: true, returnByValue: true,
      });
      if (exceptionDetails)
        throw Error(observe ? "Browser evaluation failed" : exceptionDetails.exception?.description ?? exceptionDetails.text);
      return result.value;
    };
    await page("Network.enable");
    if (observe) {
      await page("Runtime.enable");
      await page("Log.enable");
    }
    await page("Network.setCookieControls", { enableThirdPartyCookieRestriction: true });
    await setOffline(offline);
    if (blocked?.length) await page("Network.setBlockedURLs", { urls: blocked });
    const navigation = await page("Page.navigate", { url: origin + "/" });
    if (navigation.errorText) throw Error(navigation.errorText);
    const ready = readySelector ? `document.querySelector(${JSON.stringify(readySelector)})` : "window.fixture";
    for (let i = 0; i < 100; ++i) {
      if (await evaluate(`!!${ready} && (!${requireWorker} || !!navigator.serviceWorker.controller)`)) {
        return await test(evaluate, setOffline, page);
      }
      await delay(100);
    }
    throw Error("Browser fixture did not become ready");
  } catch (error) {
    if (child.exitCode !== null) console.error(diagnostics);
    throw error;
  } finally {
    if (child.exitCode === null && !child.signalCode) {
      const stop = setTimeout(() => child.kill("SIGKILL"), 7000);
      child.once("exit", () => clearTimeout(stop));
      await call("Browser.close").catch(() => {});
    }
    await closed;
    if (child.signalCode || child.exitCode !== 0) throw Error("Chrome did not shut down cleanly");
  }
}
