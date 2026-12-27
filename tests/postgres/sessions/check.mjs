import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { matchKey } from "../../../client/identity.ts";
import { BrowserStartupTimeout } from "../../interop/chrome.mjs";
import { startBrowserFixture } from "./browser.mjs";
import { prepareEnrollment, checkEnrollment, checkMalformedSetups } from "./enrollment.mjs";
import { checkIsolation } from "./isolation.mjs";
import { deviceReset, rejectReset } from "./resets.mjs";
import { checkRevisions } from "./revisions.mjs";

const [database, builder, sdk, unlockBundle, group = "all"] = process.argv.slice(2);
const groups = ["core", "sync", "peers", "history", "supplemental", "android-limited", "android-full"];
assert.ok(group === "all" || (unlockBundle && groups.includes(group)));
const fixture = await startBrowserFixture(unlockBundle);
const services = [], secrets = new Set();
const remember = value => secrets.add(value);
const digest = value => createHash("sha256").update(value).digest("hex");

// Keep both streams private even if an inspection or command fails.
function docker(args, input, logs = false) {
  // The repeated foreground exchanges can exceed Node's default 1 MiB
  // child output limit. Scan complete logs without echoing either stream.
  const result = spawnSync("docker", args, { input, encoding: "utf8", timeout: 20000, maxBuffer: 8 * 1024 * 1024 });
  assert.equal(result.status, 0, "Docker " + args[0] + " failed " + (result.error?.code ?? ""));
  return logs ? result.stdout + result.stderr : result.stdout.trim();
}
const sql = (query, user = "mood_migration", name = "first") => docker([
  "exec", "-i", database, "psql", "-XqAt", "-h", "/tmp", "-v", "ON_ERROR_STOP=1",
  "-U", user, "-d", name,
], query);

async function ready(service) {
  for (let attempt = 0; attempt < 60; ++attempt) {
    const response = await fetch(service + "/session", {
      headers: { Origin: fixture.origin }, redirect: "error", signal: AbortSignal.timeout(1000),
    }).catch(() => null);
    if (response?.status === 401) return;
    await delay(200);
  }
  throw Error("Session service unavailable");
}

async function start(name, port) {
  const id = docker(["run", "--rm", "-d", "--init", "--ulimit", "core=0", "--pull=never",
    "--network=container:" + database, "--volumes-from", builder + ":ro", "-w", "/out", sdk,
    "dotnet", "Sessions.dll", name, fixture.origin]);
  services.push(id);
  const service = "http://" + docker(["port", database, port + "/tcp"]);
  assert.match(service, /^http:\/\/127\.0\.0\.1:\d+$/);
  await ready(service);
  async function restart() {
    docker(["restart", "-t", "3", id]);
    await ready(service);
  }
  async function request(path, handle, body, extra = {}) {
    const headers = { Origin: fixture.origin, ...extra };
    if (handle) headers.Authorization = "Bearer " + handle;
    if (body) headers["Content-Type"] = "application/json";
    const response = await fetch(service + path, {
      method: body ? "POST" : "GET", headers, body: JSON.stringify(body),
      redirect: "error", signal: AbortSignal.timeout(20000),
    });
    assert.ok(!response.headers.has("set-cookie") && !response.headers.has("access-control-allow-credentials"));
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(response.headers.get("access-control-allow-origin"),
      headers.Origin === fixture.origin ? fixture.origin : null);
    for (const value of response.headers.values())
      assert.ok(!Array.from(secrets).some(secret => value.includes(secret)), "Secret in response headers");
    return response;
  }
  async function register(username, enroll = false) {
    const code = sql("SELECT code FROM mood.issue_invitation()", "mood_admin", name);
    const password = "Aa1!" + randomBytes(24).toString("hex");
    remember(code);
    remember(password);
    const pending = enroll ? await prepareEnrollment(request, code, remember) : undefined;
    if (pending) pending.invitation = code;
    const { commitment, verifier } = pending?.registration ?? {
      commitment: randomBytes(32).toString("hex"), verifier: randomBytes(32).toString("hex"),
    };
    assert.equal((await request("/register", "", { username, password, code, commitment, verifier })).status, 201);
    const accountId = sql("SELECT account_id FROM mood.local_accounts WHERE username = '" + username + "'",
      "mood_migration", name);
    assert.ok(/^[a-f0-9-]{36}$/.test(accountId));
    return { username, password, accountId, pending };
  }
  async function login({ username, password }, previous) {
    const response = await request("/login", previous, { username: username.toLowerCase(), password });
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.ok(Object.keys(data).length === 1 && /^[a-f0-9]{64}$/.test(data.handle), "Unexpected login grant");
    remember(data.handle);
    assert.equal(sql("SELECT count(*) FROM mood.sessions WHERE verifier = decode('" + digest(data.handle) +
      "', 'hex') AND expires_at BETWEEN clock_timestamp() + interval '14 minutes' AND clock_timestamp() + interval '15 minutes'",
      "mood_migration", name), "1");
    return data.handle;
  }
  return { service, restart, request, register, login };
}

const rows = ["local_accounts", "sessions", "first_enrollments", "revisions", "revision_challenges",
  "pairings", "pairing_copies", "delivery_messages", "device_access", "reset_challenges", "history_transitions"]
  .map(table => "COPY mood." + table + " TO STDOUT;").join("\n");

function inspect(...additional) {
  const samples = [sql(rows), sql(rows, "mood_migration", "second"), ...additional,
    docker(["exec", database, "cat", "/tmp/server.log"], null, true),
    ...services.map(id => docker(["logs", id], null, true))];
  for (const secret of secrets) {
    // PostgreSQL renders bytea values as hex, including any accidentally stored plaintext.
    const encoded = Buffer.from(secret).toString("hex");
    assert.ok(secret && samples.every(sample => !sample.includes(secret) && !sample.includes(encoded)),
      "Plaintext secret retained");
  }
}

// Compare all durable tables, including empty ones, without printing rows on failure.
function durableData(name) {
  return digest(sql(`SELECT format('SELECT %L, jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)) FROM mood.%I t',
      tablename, tablename)
    FROM pg_tables WHERE schemaname = 'mood'
      AND tablename NOT IN ('sessions', 'revision_challenges', 'reset_challenges')
    ORDER BY tablename \\gexec`, "mood_migration", name));
}

function restore(target = "restored") {
  // Restore durable data only. Neither sessions nor their unspent proofs may be revived.
  const live = `SELECT EXISTS (SELECT FROM mood.sessions), EXISTS (SELECT FROM mood.revision_challenges),
    EXISTS (SELECT FROM mood.reset_challenges)`;
  assert.equal(sql(live), "t|t|t");
  const dump = docker(["exec", database, "pg_dump", "-h", "/tmp", "-U", "mood_migration",
    "--exclude-table-data=mood.sessions", "--exclude-table-data=mood.revision_challenges",
    "--exclude-table-data=mood.reset_challenges", "first"]);
  docker(["exec", database, "createdb", "-h", "/tmp", "--owner=mood_migration", target]);
  sql(dump + "\n", "mood_migration", target);
  assert.equal(sql(live, "mood_migration", target), "f|f|f");
  assert.ok(durableData("first") === durableData(target), "Restored durable data changed");
  inspect(dump, sql(rows, "mood_migration", target));
}

async function checkRestoredService({ request, alice, bob, activated, pending }) {
  // The first snapshot includes the retired writer, before recovery replaced its generation.
  const copy = await start("restored", 8083);
  const restoredSql = (query, user) => sql(query, user, "restored");
  assert.equal((await request("/session", activated.handle)).status, 200);
  assert.equal((await copy.request("/session", activated.handle)).status, 401);
  const a = { ...alice, handle: await copy.login(alice) };
  const b = { ...bob, handle: await copy.login(bob) };
  assert.equal((await request("/session", b.handle)).status, 401);
  const { root } = pending.enrollment;
  const retired = { id: root[7], key: await matchKey(pending.approvalKey, root[10]) };
  await rejectReset(copy.request, await deviceReset(copy.request, remember, root, retired));
  await checkIsolation({ request: copy.request, sql: restoredSql, alice: a, bob: b,
    invalid: activated.handle, retrySession: await copy.login(alice), phase: "after database restore" });
  inspect(restoredSql(rows));
}

// Wait for the first service to queue before dispatching to the second.
// Verify both are still blocked in PostgreSQL before releasing either.
async function orderedRace(first, second, lock, waiting) {
  const blocker = spawn("docker", ["exec", "-i", database, "psql", "-XqAt", "-h", "/tmp",
    "-v", "ON_ERROR_STOP=1", "-U", "mood_migration", "-d", "first"], { timeout: 25000 });
  const closed = once(blocker, "close");
  try {
    blocker.stdin.write("BEGIN; " + lock + "; SELECT 1;\n");
    await once(blocker.stdout, "data", { signal: AbortSignal.timeout(5000) });
    const requests = [];
    for (const run of [first, second]) {
      requests.push(Promise.allSettled([run()]));
      for (let attempt = 0; sql(waiting) !== String(requests.length); ++attempt) {
        if (attempt === 50) throw Error("Service did not queue at the expected database lock");
        await delay(50);
      }
    }
    blocker.stdin.end("COMMIT;\n");
    assert.equal((await closed)[0], 0);
    for (const [result] of await Promise.all(requests)) if (result.status === "rejected") throw result.reason;
  } finally {
    blocker.stdin.end();
  }
}

function race(first, second) {
  return orderedRace(first, second, "LOCK TABLE mood.revisions IN SHARE MODE",
    `SELECT count(*) FROM pg_locks WHERE relation = 'mood.revisions'::regclass
      AND mode = 'RowExclusiveLock' AND NOT granted`);
}

const raceRow = table => (first, second, account) => {
  assert.ok(/^[a-f0-9-]{36}$/.test(account));
  return orderedRace(first, second,
    `SELECT FROM mood.${table} WHERE account_id = '${account}' FOR UPDATE`,
    `SELECT count(*) FROM pg_locks WHERE relation = 'mood.${table}'::regclass
      AND mode = 'RowShareLock' AND cardinality(pg_blocking_pids(pid)) > 0`);
};

async function checkSessions() {
  const { service, restart, request, register, login } = await start("first", 8080);
  if (group !== "all" && group !== "core") {
    await fixture.enroll({ service, sql, remember, restart, inspect, group, bob: await register("Bob") });
    inspect();
    return;
  }
  const other = await start("second", 8081);
  const alice = await register("Alice");
  const { pending, ...bob } = await register("Bob", Boolean(unlockBundle));
  const foreign = await other.register("Alice");
  if (unlockBundle) await checkMalformedSetups({ sql, request, login, remember });
  const activated = unlockBundle && await fixture.enroll({ service, sql, remember, login, bob, restart, inspect, group,
    separate: await register("BeforeActivation", true) });
  sql("SELECT mood.set_registration(false)", "mood_admin");
  assert.equal(sql("SELECT is_open FROM mood.registration_policy", "mood_admin"), "f");
  if (unlockBundle) {
    // Keep browser sign-ins separate from the direct service probes' login budget.
    await restart();
    await checkEnrollment({ request, sql, pending, activated, handle: await login(bob), other });
    const concurrent = await start("concurrent", 8082);
    await checkRevisions({ request, other, concurrent, race, sql, pending, activated, remember, restore, bob, restart,
      login: () => login(bob), raceBlocks: raceRow("device_access"), raceCode: raceRow("local_accounts") });
    await checkRestoredService({ request, alice, bob, activated, pending });
    // Browser restarts leave issued handles behind. Isolate the subsequent session and rate limit checks.
    sql("DELETE FROM mood.sessions");
    await restart();
  }
  for (const role of ["mood_runtime", "mood_admin"]) {
    assert.equal(sql("SELECT has_table_privilege('" + role +
      "', 'mood.sessions', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')"), "f");
    assert.equal(sql(`SELECT has_any_column_privilege('${role}', 'mood.reset_challenges', 'SELECT,INSERT,UPDATE'),
      has_table_privilege('${role}', 'mood.reset_challenges', 'DELETE,TRUNCATE'),
      has_column_privilege('${role}', 'mood.local_accounts', 'replacement_verifier', 'SELECT,INSERT,UPDATE')`),
      "f|f|f");
  }
  for (const fn of ["local_credential(text)", "start_session(uuid,bigint,bytea,bytea)",
    "session_account(bytea)", "end_session(bytea)", "issue_reset(uuid,text,bytea)",
    "lock_device_reset(uuid,text,bytea)", "reset_password(uuid,text,bytea,text,bytea)",
    "replacement_credential(bytea)", "replace_code(uuid,bytea,bytea)", "retirement_account(bytea)"])
    assert.equal(sql("SELECT has_function_privilege('mood_admin', 'mood." + fn + "', 'EXECUTE')"), "f");

  const credentials = { username: alice.username, password: alice.password };
  const account = async (handle, expected) => {
    const response = await request("/session", handle);
    assert.equal(response.status, expected ? 200 : 401);
    if (expected) {
      const data = await response.json();
      assert.ok(Object.keys(data).length === 1 && data.accountId === expected, "Unexpected account grant");
    } else assert.ok(await response.text() === "");
  };
  for (const Origin of ["", "null", "https://untrusted.invalid", fixture.origin + ".invalid"]) {
    assert.equal((await request("/login", "", credentials, { Origin })).status, 403);
  }
  assert.equal((await request("/login", "", { ...credentials, accountId: bob.accountId })).status, 400);
  assert.equal((await request("/login", "", { ...credentials, username: "A\0lice" })).status, 400);
  for (const body of [{ ...credentials, username: "Absent" }, { ...credentials, password: bob.password }]) {
    const failure = await request("/login", "", body);
    assert.equal(failure.status, 401);
    assert.ok(await failure.text() === "");
  }
  assert.equal(sql("SELECT count(*) FROM mood.sessions"), "0");
  alice.handle = await login(alice);
  bob.handle = await login(bob);
  const wrongInstance = await other.login(foreign);
  await account(wrongInstance);
  assert.equal((await other.request("/session", alice.handle)).status, 401);
  // All recovery routes share a budget independent of password sign-in.
  const recovery = ["/reset-code", "/reset-device", "/reset-challenge", "/recovery-code"];
  for (let attempt = 0; attempt < 30; attempt++) {
    const path = recovery[attempt % recovery.length];
    assert.equal((await other.request(path, "", {})).status, path === "/recovery-code" ? 401 : 400);
  }
  for (const path of recovery) assert.equal((await other.request(path, "", {})).status, 429);
  // The second service has used one of its 30 attempts. Limit before password verification.
  for (let attempt = 2; attempt <= 31; ++attempt)
    assert.equal((await other.request("/login", "", {})).status, attempt <= 30 ? 400 : 429);
  assert.equal((await request("/session", alice.handle, undefined, { "X-Account-Id": bob.accountId })).status, 400);
  assert.equal((await request("/session?accountId=" + bob.accountId, alice.handle)).status, 400);
  const queryCanary = randomBytes(32).toString("hex");
  remember(queryCanary);
  assert.equal((await request("/session?token=" + queryCanary)).status, 400);
  assert.equal((await request("/logout", alice.handle, {}, { Origin: "null" })).status, 403);
  await account(alice.handle, alice.accountId);
  await account("G" + alice.handle.slice(1));
  await account(alice.handle + "x");
  for (const path of ["/content", "/devices/approve", "/admin"])
    assert.equal((await request(path, alice.handle, {})).status, 404);
  inspect();
  console.log("Closed registration, credential checks, rejected origins, forged IDs and separate instances passed.");

  async function isolation(phase, invalid) {
    await checkIsolation({ request, sql, alice, bob, invalid, retrySession: await login(alice), phase });
  }
  await isolation("after rejected requests", wrongInstance);
  const rotated = alice.handle;
  alice.handle = await login(alice, rotated);
  await account(rotated);
  const loggedOut = alice.handle;
  assert.equal((await request("/logout", loggedOut, {})).status, 204);
  assert.equal((await request("/logout", loggedOut, {})).status, 401);
  alice.handle = await login(alice);
  await isolation("after logout", loggedOut);

  const expire = () => sql("UPDATE mood.sessions SET expires_at = clock_timestamp() WHERE account_id = '" +
    alice.accountId + "'");
  const expired = alice.handle;
  expire();
  await account(expired);
  await account(bob.handle, bob.accountId);
  alice.handle = await login(alice);
  await isolation("after expiry", expired);
  const stale = alice.handle;
  sql("UPDATE mood.local_accounts SET session_generation = session_generation + 1 WHERE username = 'Alice'");
  await account(stale);
  assert.equal(sql("SELECT mood.start_session('" + alice.accountId +
    "', 0, sha256('stale'), ''::bytea)", "mood_runtime"), "f");
  await restart();
  for (const handle of [rotated, loggedOut, expired, stale]) await account(handle);
  await account(bob.handle, bob.accountId);
  alice.handle = await login(alice);
  await isolation("after generation change and service restart", stale);
  await fixture.check({ service, alice, bob, expire, restart, remember });
  inspect();
  console.log("Session rotation, expiry, logout, generation, restart and diagnostic checks passed.");
}

let startupTimeout;
if (group !== "all") console.log("Enrollment group started:", group);
try {
  await checkSessions();
} catch (error) {
  if (group === "all" || !(error instanceof BrowserStartupTimeout)) throw error;
  startupTimeout = error;
} finally {
  // All workers, including the two device roles, report a result only after cleanup.
  try {
    await fixture.close();
  } finally {
    for (const id of services) docker(["stop", "-t", "3", id]);
  }
}
if (startupTimeout) {
  console.log("Enrollment browser startup timeout:", group, startupTimeout.method);
  process.exitCode = 75;
} else if (group !== "all") console.log("Enrollment group passed:", group);
