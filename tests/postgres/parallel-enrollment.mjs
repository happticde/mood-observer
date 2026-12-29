import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { accessSync, constants, existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { delimiter, resolve } from "node:path";
import { createInterface } from "node:readline";
import { setImmediate } from "node:timers/promises";
import { checkedArgon } from "../devices/argon.mjs";
import { expectedResults, matchesResult } from "./enrollment-results.mjs";

const groups = ["core", "sync", "history", "peers"];
const focusedGroups = ["core", "sync", "history", "supplemental", "android-limited", "android-full"];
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
      if (file.isFile()) return `${file.dev}:${file.ino}:${file.size}:${file.mtimeNs}`;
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
    { name: "chrome-17", major: "17", env: { CHROME_BIN: chrome, PAIRING_RECOVERY: "0" } },
    { name: "chrome-18", major: "18", env: { CHROME_BIN: chrome, PAIRING_RECOVERY: "0" } },
    { name: "recovery-18", major: "18", env: { CHROME_BIN: chrome, PAIRING_RECOVERY: "1" } },
  ];
  return variants.flatMap(({ name, major, env }) => groups.map(group =>
    ({ major, group, env, label: name + "/" + group })));
}

// A clean checkout and a disposable git archive are both supported. Never import
// evidence from another invocation. Check the actual worker inputs between waves.
function inputs(tasks) {
  const hash = createHash("sha256");
  if (existsSync(resolve(root, ".git")))
    hash.update(execFileSync("git", ["rev-parse", "HEAD"], { cwd: root }));
  for (const dir of ["client", "server", "tests"]) {
    const base = resolve(root, dir);
    for (const name of readdirSync(base, { recursive: true }).sort()) {
      if (name.split("/").some(part => part.startsWith(".")) ||
          !/\.(?:cs|csproj|css|html|js|mjs|sh|sql|ts)$/.test(name)) continue;
      hash.update(dir + "/" + name + "\0").update(readFileSync(resolve(base, name)));
    }
  }
  for (const name of new Set(tasks.map(task => task.env.CHROME_BIN))) hash.update(executable(name));
  hash.update(execFileSync("docker", ["image", "inspect", "--format", "{{.Id}}",
    "postgres:17-alpine", "postgres:18-alpine", "mcr.microsoft.com/dotnet/sdk:10.0-noble"]));
  return hash.digest("hex");
}

// Ignore build output before the worker starts. After that, require the exact
// scenario sequence and one terminal record. A failed prefix never earns credit.
function evidence(group, recovery) {
  const expected = expectedResults(group, recovery);
  let started = false, invalid = false, count = 0, terminal;
  function record(line) {
    if (!started && line === "Enrollment group started: " + group) started = true;
    else if (!started) {
      if (line.startsWith("Enrollment ")) invalid = true;
    } else if (terminal) invalid = true;
    else if (line === "Enrollment group passed: " + group) terminal = "passed";
    else if (line === "Enrollment browser startup timeout: " + group + " Target.createTarget" ||
             line === "Enrollment browser startup timeout: " + group + " Target.attachToTarget")
      terminal = line.split(" ").at(-1);
    else if (matchesResult(expected[count], line)) count++;
    else invalid = true;
  }
  function finish(code) {
    if (!invalid && terminal === "passed" && code === 0 && count === expected.length)
      return { passed: true, count };
    // Delivery groups reopen the other account after the last scenario result.
    if (!invalid && terminal?.startsWith("Target.") && code === 75 && (group !== "core" || count < expected.length))
      return { passed: false, timeout: terminal };
    return { passed: false };
  }
  return { record, finish };
}

export async function run([target, bundle, jobs = "4", ...extra], launch = spawn, verify = checkedArgon,
    snapshot = inputs) {
  const focused = target === "--focused";
  const valid = focused ? focusedGroups.includes(jobs) :
    ["17", "18", "--matrix"].includes(target) && /^[1-4]$/.test(jobs);
  if (!valid || !bundle || extra.length) {
    console.error("Usage: node tests/postgres/parallel-enrollment.mjs 17|18|--matrix DIR [1-4]");
    console.error("   or: node tests/postgres/parallel-enrollment.mjs --focused DIR " + focusedGroups.join("|"));
    return 2;
  }
  // Reject a missing or outdated bundle before building any of the test hosts.
  verify(bundle);
  const start = performance.now(), matrix = target === "--matrix";
  const tasks = focused ? [{ major: "18", group: jobs, label: jobs }] : plan(target);
  const limit = focused ? 1 : Number(jobs);
  const environment = { ...process.env };
  const baseline = matrix && snapshot(tasks);
  const attempts = new Map(tasks.map(task => [task.label, []]));
  const latest = task => attempts.get(task.label).at(-1);
  const signals = ["SIGINT", "SIGTERM", "SIGHUP"];
  let interrupted = false, invalidated = false;
  function stop() {
    if (!interrupted) console.error("Interrupted. Waiting for running groups to finish and clean up.");
    interrupted = true;
  }

  async function worker(pending) {
    while (!interrupted && pending.length) {
      const { group, label, major, env } = pending.shift(), began = performance.now();
      const history = attempts.get(label);
      const tag = history.length ? `[${label} retry]` : `[${label}]`;
      const settings = { ...environment, ...env };
      const results = evidence(group, settings.PAIRING_RECOVERY === "1");
      console.log(`${tag} Starting PostgreSQL ${major} at ${new Date().toISOString()}`);
      // Isolate each process group from terminal interrupts so Node and shell cleanup both run.
      let code;
      try {
        const child = launch("sh", ["tests/postgres/check-isolation.sh", major, "--enrollment-group", bundle, group],
          { cwd: root, detached: true, env: settings, stdio: ["ignore", "pipe", "pipe"] });
        if (child.stdout) createInterface({ input: child.stdout }).on("line", line => {
          results.record(line);
          console.log(`${tag} ${line}`);
        });
        if (child.stderr) createInterface({ input: child.stderr }).on("line", line => console.error(`${tag} ${line}`));
        [code] = await once(child, "close");
      } catch (error) {
        console.error(`${tag} Unable to launch worker (${error.code ?? "unknown error"})`);
      }
      const result = results.finish(code);
      history.push(result);
      console.log(`${tag} ${result.passed ? "Passed" : "Failed"} in ${elapsed(began)} at ${new Date().toISOString()}`);
    }
  }

  async function wave(pending) {
    await Promise.all(Array.from({ length: limit }, () => worker(pending)));
    if (matrix && !interrupted) {
      try {
        verify(bundle);
        invalidated = snapshot(tasks) !== baseline;
      } catch {
        invalidated = true;
      }
      // Allow a full poll cycle for signals queued during synchronous Git/Docker checks.
      await setImmediate();
      await setImmediate();
      if (invalidated) console.error("Enrollment inputs changed or unavailable. Repeat the full matrix.");
    }
  }

  for (const signal of signals) process.on(signal, stop);
  try {
    await wave([...tasks]);
    const failed = tasks.filter(task => !latest(task)?.passed);
    if (matrix && !interrupted && !invalidated && failed.length && failed.every(task => latest(task).timeout)) {
      // Multiple failures on the same browser may share a cause. Investigate first.
      if (new Set(failed.map(task => task.env.CHROME_BIN)).size === failed.length) {
        console.log("Retrying once after browser startup timeout:", failed.map(task => task.label).join(", "));
        await wave(failed);
      } else console.error("Repeated browser startup timeouts. Investigate before repeating the matrix.");
    }
  } finally {
    for (const signal of signals) process.off(signal, stop);
  }
  const remaining = tasks.filter(task => invalidated || !latest(task)?.passed);
  const count = invalidated ? 0 : tasks.reduce((sum, task) => sum + (latest(task)?.count ?? 0), 0);
  const expected = focused ? expectedResults(jobs).length : matrix ? 176 : 44;
  const success = !interrupted && !remaining.length && count === expected;
  const retried = tasks.filter(task => attempts.get(task.label).length > 1);
  if (remaining.length) console.error("Unverified groups:", remaining.map(task => task.label).join(", "));
  if (retried.length) console.log("Original startup failures:", retried.map(task =>
    task.label + " " + attempts.get(task.label)[0].timeout).join(", "));
  const status = !success ? "failed" : retried.length ? "passed after retry" : "passed on first attempt";
  console.log(`Enrollment ${status} in ${elapsed(start)} (${tasks.length - remaining.length}/${tasks.length} groups, ` +
    `${count}/${expected} results)`);
  return success ? 0 : 1;
}

if (import.meta.main === undefined) throw Error("Use Node.js 24.24.0 or later");
if (import.meta.main) process.exitCode = await run(process.argv.slice(2));
