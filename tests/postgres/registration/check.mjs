import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { registerInBrowser } from "./browser.mjs";

const [database, service, origin] = process.argv.slice(2);
assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
for (let attempt = 0; attempt < 60; ++attempt) {
  if ((await fetch(origin, { redirect: "error", signal: AbortSignal.timeout(1000) }).catch(() => null))?.ok) break;
  if (attempt === 59) throw Error("Registration host unavailable");
  await delay(250);
}
const makePassword = () => "Aa1!" + randomBytes(24).toString("base64");
const password = makePassword(), browserPassword = makePassword();
const secrets = [password, browserPassword];
const psql = (user, name = "first") => ["exec", "-i", database, "psql", "-XqAt",
  "-h", "/tmp", "-v", "ON_ERROR_STOP=1", "-U", user, "-d", name];
function sql(query, user = "mood_migration", name) {
  const result = spawnSync("docker", psql(user, name), { input: query, encoding: "utf8", timeout: 10000 });
  assert.equal(result.status, 0, "Database check failed");
  return result.stdout.trim();
}
const admin = query => sql(query, "mood_admin");
const accounts = () => sql("SELECT username FROM mood.local_accounts ORDER BY username").split("\n").filter(Boolean);
function issue(name = "first") {
  const [id, code] = sql("SELECT * FROM mood.issue_invitation()", "mood_admin", name).split("|");
  assert.ok(/^[a-f0-9-]{36}$/.test(id) && /^[a-f0-9]{64}$/.test(code), "Missing invitation");
  secrets.push(code);
  const digest = createHash("sha256").update(code).digest("hex");
  assert.ok(sql(`SELECT encode(digest, 'hex') FROM mood.invitations WHERE id = '${id}'`,
    "mood_migration", name) === digest, "Incorrect invitation digest");
  return { id, code };
}
async function scope(code, expected = 200) {
  const response = await fetch(origin + "/registration-scope", {
    method: "POST", redirect: "error", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code }), signal: AbortSignal.timeout(20000),
  });
  assert.equal(response.status, expected);
  if (expected !== 200) return assert.ok(await response.text() === "");
  const data = await response.json();
  assert.ok(Object.keys(data).length === 2 &&
    [data.instanceId, data.accountId].every(id => /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id)));
  return data;
}
async function post(username, code, extra = {}, path = "/register") {
  // Only the enrollment checks use a real signed setup.
  const commitment = randomBytes(32).toString("hex"), verifier = randomBytes(32).toString("hex");
  const response = await fetch(origin + path, {
    method: "POST", redirect: "error", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username, password, code, commitment, verifier, ...extra }), signal: AbortSignal.timeout(20000),
  });
  assert.ok(!response.headers.has("set-cookie") && await response.text() === "", "Unexpected response data");
  return response.status;
}

// Hold the policy row and confirm the blocking chain before releasing the requests.
async function race(first, second, beforeCommit = "") {
  const blocker = spawn("docker", psql("mood_migration"), { timeout: 30000 });
  const closed = once(blocker, "close");
  async function waiter(behind) {
    for (let attempt = 0; attempt < 50; ++attempt) {
      const waiting = sql(`SELECT pid FROM pg_stat_activity WHERE ${behind} = ANY(pg_blocking_pids(pid))`, "postgres");
      if (waiting) return Number(waiting);
      await delay(50);
    }
    throw Error("Operation failed to queue on the policy row");
  }
  try {
    blocker.stdin.write("BEGIN; SELECT pg_backend_pid() FROM mood.registration_policy FOR UPDATE;\n");
    const [line] = await once(blocker.stdout, "data", { signal: AbortSignal.timeout(5000) });
    const pid = Number(line);
    assert.ok(Number.isInteger(pid) && pid > 0);
    const a = first();
    const ahead = await waiter(pid);
    const b = second?.();
    if (second) await waiter(ahead);
    blocker.stdin.end(beforeCommit + "COMMIT;\n");
    assert.equal((await closed)[0], 0);
    return await Promise.all([a, b]);
  } finally {
    blocker.stdin.end();
  }
}
async function consoleCommand(query, expectedError) {
  const child = spawn("docker", [...psql("mood_admin"), "-v", "VERBOSITY=sqlstate"], { timeout: 20000 });
  const done = once(child, "close");
  let errors = "";
  child.stderr.on("data", data => { errors += data; });
  child.stdin.end(query);
  const [status] = await done;
  assert.equal(status, expectedError ? 3 : 0, "Unexpected console result");
  if (expectedError) assert.ok(errors.includes(expectedError), "Expected a serialization failure");
}
const close = () => consoleCommand("SELECT mood.set_registration(false)");

function inspect() {
  // Capture both streams. Even a failing check must not forward raw diagnostics.
  function logs(...args) {
    const result = spawnSync("docker", args, { encoding: "utf8", timeout: 10000 });
    assert.equal(result.status, 0, "Unable to read diagnostics");
    return result.stdout + result.stderr;
  }
  const samples = [
    sql("COPY mood.invitations TO STDOUT; COPY mood.local_accounts TO STDOUT;"),
    logs("logs", service),
    logs("exec", database, "cat", "/tmp/server.log"),
  ];
  assert.ok(samples.every(sample => secrets.every(secret => !sample.includes(secret))), "Plaintext secret retained");
}

assert.equal(sql(`SELECT bool_and(NOT has_table_privilege('mood_runtime', oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'))
  FROM pg_class WHERE relnamespace = 'mood'::regnamespace
    AND relname IN ('registration_policy', 'invitations', 'local_accounts')`), "t");
assert.equal(sql(`SELECT has_column_privilege('mood_admin', 'mood.invitations', 'digest', 'SELECT'),
  has_table_privilege('mood_admin', 'mood.local_accounts', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')`), "f|f");
for (const fn of ["issue_invitation()", "revoke_invitation(uuid)", "set_registration(boolean)"]) {
  assert.equal(sql(`SELECT has_function_privilege('mood_runtime', 'mood.${fn}', 'EXECUTE')`), "f");
}
const invalid = randomBytes(32).toString("hex");
for (const code of [undefined, null, "", invalid, issue("second").code]) {
  await scope(code, 400);
  assert.equal(await post("NoCode", code), 400);
}
assert.equal(await post("Bypass", undefined, {}, "/identity/register"), 404);
assert.equal(await post("Bypass", undefined, {}, "/admin"), 404);
assert.deepEqual(accounts(), []);

const first = issue();
const reserved = await scope(first.code);
assert.deepEqual(await scope(first.code), reserved);
assert.notEqual(reserved.accountId, first.id);
assert.equal(admin("SELECT is_open FROM mood.registration_policy"), "t");
assert.equal(admin("SELECT id FROM mood.invitations WHERE mood.invitation_current(issued_at, clock_timestamp())"), first.id);
assert.equal(await post(first.code, first.code), 400);
assert.equal(await post("QueryOnly", undefined, {}, "/register?code=" + first.code), 400);
inspect();
assert.deepEqual(await race(() => post("First", first.code), () => post("Other", first.code)), [201, 400]);
assert.equal(sql("SELECT account_id FROM mood.local_accounts"), reserved.accountId);
await scope(first.code, 400);
assert.equal(await post("Replay", first.code), 400);
assert.deepEqual(accounts(), ["First"]);
assert.equal(sql("SELECT count(*) FROM mood.invitations"), "0");
console.log("First account, competing redemptions, replay and instance boundaries passed.");

const next = issue();
const second = await scope(next.code);
assert.equal(second.instanceId, reserved.instanceId);
assert.notEqual(second.accountId, reserved.accountId);
for (const extra of [{ commitment: undefined }, { verifier: undefined }, { commitment: "A".repeat(64) },
  { verifier: invalid.slice(1) }, { accountId: reserved.accountId }, { Verifier: invalid }, { username: "Bad\0Name" }])
  assert.equal(await post("Invalid", next.code, extra), 400);
assert.equal(await post("FIRST", next.code), 400);
assert.equal(await post("Invalid", next.code, { password: "x" }), 400);
assert.equal(await post("Invalid", next.code, { isAdmin: true }), 400);
assert.deepEqual(accounts(), ["First"]);
assert.deepEqual(await scope(next.code), second);
await registerInBrowser(origin, next.code, browserPassword);
assert.deepEqual(accounts(), ["Browser", "First"]);

const [one, two] = [issue(), issue()];
assert.deepEqual(await race(() => post("Twin", one.code), () => post("twin", two.code)), [201, 400]);
assert.equal(await post("Retry", two.code), 201);
assert.deepEqual(accounts(), ["Browser", "First", "Retry", "Twin"]);
assert.equal(sql("SELECT count(DISTINCT account_id) FROM mood.local_accounts"), "4");
console.log("Duplicate names, validation and retry with an unspent invitation passed.");

const revoked = issue();
// Force an inconsistent fixture to prove policy enforcement independently of deletion.
sql("UPDATE mood.registration_policy SET is_open = false");
assert.equal(await post("Closed", revoked.code), 400);
admin("SELECT mood.set_registration(true)");
assert.equal(admin(`SELECT mood.revoke_invitation('${revoked.id}')`), "t");
await scope(revoked.code, 400);
assert.equal(await post("Revoked", revoked.code), 400);
const expired = issue();
sql(`UPDATE mood.invitations SET issued_at = clock_timestamp() - interval '48 hours' WHERE id = '${expired.id}'`);
await scope(expired.code, 400);
assert.equal(await post("Expired", expired.code), 400);
assert.equal(sql(`SELECT mood.invitation_current(now() - interval '48 hours', now()),
  mood.invitation_current(now() - interval '48 hours' + interval '1 microsecond', now())`), "f|t");
// Age a valid invitation after the initial check, while its request waits for the lock.
const queued = issue();
const [status] = await race(() => post("Queued", queued.code), null,
  `UPDATE mood.invitations SET issued_at = clock_timestamp() - interval '48 hours' WHERE id = '${queued.id}';`);
assert.equal(status, 400);
assert.deepEqual(accounts(), ["Browser", "First", "Retry", "Twin"]);
console.log("Revocation, the exact 48-hour boundary and expiry while queued passed.");

// A stale snapshot must never report a successful closure that missed a new code.
await race(() => consoleCommand("SELECT count(*) FROM mood.issue_invitation()"),
  () => consoleCommand("BEGIN ISOLATION LEVEL REPEATABLE READ; SELECT mood.set_registration(false); COMMIT;", "40001"));
assert.equal(sql("SELECT is_open FROM mood.registration_policy"), "t");
console.log("Stale console snapshot rejected. Retrying closure with a fresh transaction.");

const winner = issue(), pending = issue();
assert.deepEqual(await race(() => post("Winner", winner.code), close), [201, undefined]);
assert.equal(sql("SELECT count(*) FROM mood.invitations"), "0");
assert.equal(admin("SELECT count(*) FROM mood.issue_invitation()"), "0");
admin("SELECT mood.set_registration(true)");
assert.equal(await post("Old", pending.code), 400);
const loser = issue(), spare = issue();
assert.deepEqual(await race(close, () => post("Loser", loser.code)), [undefined, 400]);
assert.equal(sql("SELECT count(*) FROM mood.invitations"), "0");
assert.deepEqual(accounts(), ["Browser", "First", "Retry", "Twin", "Winner"]);
execFileSync("docker", ["exec", "-i", service, "dotnet", "Registration.dll", "verify"], { input: password + "\n" });
inspect();
sql("DELETE FROM mood.local_accounts");
assert.equal(sql("SELECT is_open FROM mood.registration_policy"), "f");
assert.equal(admin("SELECT count(*) FROM mood.issue_invitation()"), "0");
assert.equal(await post("Bootstrap", undefined), 400);
admin("SELECT mood.set_registration(true)");
for (const old of [first, next, revoked, winner, pending, loser, spare]) {
  assert.equal(await post("Old", old.code), 400);
}
assert.deepEqual(accounts(), []);
assert.equal(await post("Fresh", issue().code), 201);
assert.deepEqual(accounts(), ["Fresh"]);
inspect();
console.log("Both closure orders, last-account deletion, reopening and secret checks passed.");
