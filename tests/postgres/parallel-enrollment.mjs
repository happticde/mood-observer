import { spawn } from "node:child_process";
import { once } from "node:events";
import { accessSync, constants, statSync } from "node:fs";
import { delimiter, resolve } from "node:path";
import { createInterface } from "node:readline";
import { checkedArgon } from "../devices/argon.mjs";

const groups = ["core", "sync", "history", "peers"];
const root = resolve(import.meta.dirname, "../..");
const elapsed = start => ((performance.now() - start) / 1000).toFixed(1) + "s";

// Match the worker's working directory and PATH search, including aliases and symlinks.
function executable(name) {
  const dirs = name.includes("/") ? [""] : (process.env.PATH ?? "/usr/bin:/bin").split(delimiter);
  for (const dir of dirs) {
    const path = resolve(root, dir, name);
    try {
      accessSync(path, constants.X_OK);
      const file = statSync(path, { bigint: true });
      if (file.isFile()) return `${file.dev}:${file.ino}`;
    } catch (error) {
      if (!["EACCES", "ENOENT", "ENOTDIR"].includes(error.code)) throw error;
    }
  }
  throw Error("Browser executable unavailable for --matrix. Check CHROME_BIN and BRAVE_BIN");
}

function plan(target) {
  if (target !== "--matrix") return groups.map(group => ({ major: target, group, label: group }));
  const brave = process.env.BRAVE_BIN || "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser";
  const chrome = process.env.CHROME_BIN || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  if (brave === chrome || executable(brave) === executable(chrome))
    throw Error("Set distinct Chrome and Brave executables for --matrix");
  const variants = [
    { name: "brave-18", major: "18", env: { CHROME_BIN: brave, PAIRING_RECOVERY: "0" } },
    { name: "chrome-17", major: "17", env: { PAIRING_RECOVERY: "0" } },
    { name: "chrome-18", major: "18", env: { PAIRING_RECOVERY: "0" } },
    { name: "recovery-18", major: "18", env: { PAIRING_RECOVERY: "1" } },
  ];
  return variants.flatMap(({ name, major, env }) => groups.map(group =>
    ({ major, group, env, label: name + "/" + group })));
}

export async function run([target, bundle, jobs = "4", ...extra], launch = spawn, verify = checkedArgon) {
  if (!["17", "18", "--matrix"].includes(target) || !bundle || !/^[1-4]$/.test(jobs) || extra.length) {
    console.error("Usage: node tests/postgres/parallel-enrollment.mjs 17|18|--matrix DIR [1-4]");
    return 2;
  }
  // Reject a missing or outdated bundle before building any of the test hosts.
  verify(bundle);
  const start = performance.now(), pending = plan(target), total = pending.length;
  const remaining = new Set(pending.map(task => task.label));
  const signals = ["SIGINT", "SIGTERM", "SIGHUP"];
  let interrupted = false;
  function stop() {
    if (!interrupted) console.error("Interrupted. Waiting for running groups to finish and clean up.");
    interrupted = true;
  }

  async function worker() {
    while (!interrupted && pending.length) {
      const { group, label, major, env } = pending.shift(), began = performance.now();
      console.log(`[${label}] Starting PostgreSQL ${major} at ${new Date().toISOString()}`);
      // Isolate each process group from terminal interrupts so Node and shell cleanup both run.
      const child = launch("sh", ["tests/postgres/check-isolation.sh", major, "--enrollment-group", bundle, group],
        { cwd: root, detached: true, env: { ...process.env, ...env },
          stdio: ["ignore", "pipe", "pipe"] });
      let completed = false;
      createInterface({ input: child.stdout }).on("line", line => {
        if (line === "Enrollment group passed: " + group) completed = true;
        console.log(`[${label}] ${line}`);
      });
      createInterface({ input: child.stderr }).on("line", line => console.error(`[${label}] ${line}`));
      const [code] = await once(child, "close").catch(error => {
        console.error(`[${label}] Unable to launch worker (${error.code})`);
        return [];
      });
      const success = code === 0 && completed;
      if (success) remaining.delete(label);
      console.log(`[${label}] ${success ? "Passed" : "Failed"} in ${elapsed(began)} at ${new Date().toISOString()}`);
    }
  }

  for (const signal of signals) process.on(signal, stop);
  try {
    await Promise.all(Array.from({ length: Number(jobs) }, worker));
  } finally {
    for (const signal of signals) process.off(signal, stop);
  }
  const success = !interrupted && remaining.size === 0;
  if (remaining.size) console.error("Failed or skipped groups:", [...remaining].join(", "));
  console.log(`Enrollment ${success ? "passed" : "failed"} in ${elapsed(start)} (${total - remaining.size}/${total} groups)`);
  return success ? 0 : 1;
}

if (import.meta.main === undefined) throw Error("Use Node.js 24.24.0 or later");
if (import.meta.main) process.exitCode = await run(process.argv.slice(2));
