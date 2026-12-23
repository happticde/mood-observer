import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inBrowser } from "../../interop/chrome.mjs";

// Run in the disposable browser. Return only a failed check, never the request or response.
async function checkRegistration(code, password) {
  const invalid = (code[0] === "0" ? "1" : "0") + code.slice(1);
  const commitment = crypto.getRandomValues(new Uint8Array(32)).toHex();
  const verifier = crypto.getRandomValues(new Uint8Array(32)).toHex();
  for (const [step, username, invitation, expected] of [
    ["invalid invitation", "Browser", invalid, 400],
    ["registration", "Browser", code, 201],
    ["replay", "Replay", code, 400],
  ]) {
    const response = await fetch("/register", {
      method: "POST", redirect: "error", mode: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, password, code: invitation, commitment, verifier }),
    });
    if (response.status !== expected || await response.text() !== "") return step;
    for (const value of response.headers.values()) {
      if (value.includes(password) || value.includes(invitation)) return "response headers";
    }
    if (document.cookie || localStorage.length || sessionStorage.length ||
        (await indexedDB.databases()).length || (await caches.keys()).length) return "browser storage";
  }
  return null;
}

export async function registerInBrowser(origin, code, password) {
  const profile = mkdtempSync(join(tmpdir(), "mood-registration-"));
  try {
    const failure = await inBrowser(profile, origin, false,
      evaluate => evaluate(`(${checkRegistration})(...${JSON.stringify([code, password])})`),
      { requireWorker: false }).catch(() => "browser request");
    if (failure !== null) throw Error(`Registration check failed during ${failure}`);
    console.log("Browser registration, replay rejection and empty storage passed.");
  } finally {
    rmSync(profile, { recursive: true, force: true });
  }
}
