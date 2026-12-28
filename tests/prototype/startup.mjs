import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BrowserStartupTimeout } from "../interop/chrome.mjs";

async function attempt(check) {
  const profile = mkdtempSync(join(tmpdir(), "mood-prototype-"));
  try {
    await check(profile);
  } finally {
    rmSync(profile, { recursive: true, force: true });
  }
}

export async function runPrototype(check) {
  try {
    await attempt(check);
  } catch (error) {
    // The driver identifies its own blank-target deadline before navigation.
    // Both browser shutdown and profile removal must have succeeded first.
    if (!(error instanceof BrowserStartupTimeout)) throw error;
    console.warn(`Prototype browser startup timed out at ${error.method}. Retrying once with a fresh profile.`);
    await attempt(check);
  }
}
