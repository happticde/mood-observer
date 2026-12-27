// Preload only in a test child. Exercise check.mjs through process exit
// without launching Docker, a browser or an Android device.
import { registerHooks } from "node:module";
import { BrowserStartupTimeout } from "../../interop/chrome.mjs";

const worker = new URL("./check.mjs", import.meta.url).href;
const fault = process.argv[2];
registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL === worker && ["node:child_process", "./browser.mjs"].includes(specifier))
      return { shortCircuit: true, url: import.meta.url };
    return next(specifier, context);
  },
});

export function spawn() { throw Error("Unexpected command"); }
export function spawnSync(command, [action], { input }) {
  if (command !== "docker") throw Error("Unexpected command");
  if (action === "stop") {
    console.log("Stopping service");
    if (fault === "stop") return { status: 1 };
  }
  let stdout = "";
  if (action === "run") stdout = "test-service";
  if (action === "port") stdout = "127.0.0.1:8080";
  if (input?.startsWith("SELECT code")) stdout = "synthetic invitation";
  if (input?.startsWith("SELECT account_id")) stdout = "0".repeat(36);
  return { status: 0, stdout, stderr: "" };
}

const origin = "https://localhost";
globalThis.fetch = async url => new Response(null, {
  status: url.endsWith("/session") ? 401 : 201,
  headers: { "cache-control": "no-store", "access-control-allow-origin": origin },
});

export function startBrowserFixture() {
  return {
    origin,
    async enroll({ group }) {
      console.log("Scenario", group);
      if (fault === "scenario") throw Error("Scenario failed");
      if (fault === "deadline") throw Error("Target.createTarget: timeout");
      if (fault === "startup" || fault === "startup-cleanup")
        throw new BrowserStartupTimeout("Target.attachToTarget");
    },
    async close() {
      await Promise.resolve();
      console.log("Fixture closed");
      if (fault === "cleanup" || fault === "startup-cleanup") throw Error("Cleanup failed");
    },
  };
}
