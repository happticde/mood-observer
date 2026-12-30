import assert from "node:assert/strict";
import { existsSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import test from "node:test";
import { rehearse } from "./rehearsal.mjs";
import { backup, checkRestored, migrate } from "./restore.mjs";

function fixture() {
  const created = [], inspected = [], copies = [];
  function docker(args) {
    if (args.includes("pg_dump")) {
      assert.equal(args.at(-1), "first");
      for (const table of ["sessions", "revision_challenges", "reset_challenges"])
        assert.ok(args.includes("--exclude-table-data=mood." + table));
      return "synthetic dump";
    }
    assert.ok(args.includes("createdb"));
    created.push(args.at(-1));
  }
  const state = { durable: "synthetic rows", transient: "f|f|f" };
  function sql(query, role, name) {
    assert.equal(role, "mood_migration");
    if (query.startsWith("SELECT EXISTS")) return name === "first" ? "t|f|f" : state.transient;
    if (query.includes("pg_tables")) return name === "first" ? "synthetic rows" : state.durable;
    copies.push([name, query]);
  }
  const restore = backup({ database: "fixture", sql, inspect: dump => inspected.push(dump) }, docker);
  return { restore, state, created, inspected, copies };
}

test("the three fresh databases receive one checked snapshot without session or challenge rows", () => {
  const { restore, inspected, created, copies } = fixture();
  assert.throws(() => restore("first"));
  const names = ["updated", "interrupted", "restored"];
  for (const name of names) restore(name);
  assert.deepEqual(inspected, ["synthetic dump"]);
  assert.deepEqual(created, names);
  assert.deepEqual(copies, names.map(name => [name, "synthetic dump\n"]));
});

test("restore rejects revived proofs and changed durable data without disclosing rows", () => {
  for (const transient of ["t|f|f", "f|t|f", "f|f|t"]) {
    const { restore, state } = fixture();
    state.transient = transient;
    assert.throws(() => restore("restored"), /session or challenge/);
  }
  const { restore, state } = fixture();
  state.durable = "changed row";
  assert.throws(() => restore("updated"), { message: "Restored durable data changed" });
});

test("an interrupted migration must reach the index and lose it on disconnect", () => {
  const migration = (inside, after) => (query, role, name) => {
    assert.equal(role, "mood_migration");
    assert.ok(["interrupted", "updated"].includes(name));
    if (!query.includes("BEGIN")) return after;
    assert.match(query, /CREATE INDEX rehearsal_delivery ON mood\.delivery_messages/);
    assert.equal(query.includes("COMMIT"), name === "updated");
    return inside;
  };
  migrate(migration("t", "t"), "updated");
  migrate(migration("t", "f"), "interrupted");
  assert.throws(() => migrate(migration("f", "f"), "interrupted"), /create/);
  assert.throws(() => migrate(migration("t", "t"), "interrupted"), /persist/);
  assert.throws(() => migrate(migration("t", "f"), "updated"), /persist/);
  assert.throws(() => migrate(() => assert.fail("Touched the source"), "first"), /copy/);
});

test("a revived session stops the probe service before any new sign-in", async t => {
  const calls = [];
  function docker(args) {
    calls.push(args);
    if (args[0] === "port") return "127.0.0.1:8083";
    if (args[0] === "run") return "probe";
  }
  t.mock.method(globalThis, "fetch", async (url, { headers }) => {
    assert.equal(url, "http://127.0.0.1:8083/session");
    return new Response(null, { status: headers.Authorization ? 200 : 401, headers: { "Cache-Control": "no-store" } });
  });
  const before = process.listenerCount("exit");
  await assert.rejects(checkRestored({ invalid: "a".repeat(64) }, docker), /old session/);
  assert.deepEqual(calls.map(args => args[0]), ["port", "run", "stop"]);
  assert.equal(calls.at(-1).at(-1), "probe");
  assert.equal(process.listenerCount("exit"), before);
});

test("an interrupted rehearsal closes both browsers before removing their profiles", async () => {
  const controller = new AbortController();
  const closed = [];
  async function browser(path, origin, offline, visit) {
    mkdirSync(path);
    if (path.endsWith("phone")) controller.abort();
    try {
      await visit(() => assert.fail("Used an interrupted browser"), () => {}, () => assert.fail("Late page call"));
    } finally {
      assert.ok(existsSync(path));
      closed.push(path);
    }
  }
  await assert.rejects(rehearse({ local() {}, sql: () => "synthetic" }, controller.signal, browser),
    { name: "AbortError" });
  assert.equal(closed.length, 2);
  assert.ok(closed.every(path => !existsSync(dirname(path))));
});
