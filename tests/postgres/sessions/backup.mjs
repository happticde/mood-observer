import assert from "node:assert/strict";
import { createHash } from "node:crypto";

// Keep the snapshot in memory. All copies reuse the roles of the isolated cluster.
export function snapshot({ database, docker, sql, requireChallenges = false }) {
  const live = `SELECT EXISTS (SELECT FROM mood.sessions), EXISTS (SELECT FROM mood.revision_challenges),
    EXISTS (SELECT FROM mood.reset_challenges)`;
  const before = sql(live, "mood_migration", "first");
  assert.ok(requireChallenges ? before === "t|t|t" : before.startsWith("t|"), "Expected live state before backup");

  // Compare all durable tables, including empty ones, without printing rows on failure.
  function durableData(name) {
    const data = sql(`SELECT format('SELECT %L, jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)) FROM mood.%I t',
        tablename, tablename)
      FROM pg_tables WHERE schemaname = 'mood'
        AND tablename NOT IN ('sessions', 'revision_challenges', 'reset_challenges')
      ORDER BY tablename \\gexec`, "mood_migration", name);
    return createHash("sha256").update(data).digest("hex");
  }
  const expected = durableData("first");
  const dump = docker(["exec", database, "pg_dump", "-h", "/tmp", "-U", "mood_migration",
    "--exclude-table-data=mood.sessions", "--exclude-table-data=mood.revision_challenges",
    "--exclude-table-data=mood.reset_challenges", "first"]);
  function restore(target) {
    docker(["exec", database, "createdb", "-h", "/tmp", "--owner=mood_migration", target]);
    sql(dump + "\n", "mood_migration", target);
    assert.ok(sql(live, "mood_migration", target) === "f|f|f", "Restored a session or challenge");
    assert.ok(durableData(target) === expected, "Restored durable data changed");
  }
  return { dump, restore };
}
