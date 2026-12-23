import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

export async function checkIsolation({ request, sql, alice, bob, invalid, retrySession, phase }) {
  const shared = randomUUID();
  const a = { accountId: alice.accountId, operationId: shared };
  const b = { accountId: bob.accountId, operationId: shared };
  const job = { accountId: bob.accountId, operationId: randomUUID() };
  const key = row => row.accountId + "|" + row.operationId;
  const sorted = rows => rows.map(key).sort();
  function stored(rows) {
    const data = sql("SELECT account_id, operation_id FROM mood.account_operations ORDER BY 1, 2");
    assert.ok(data === sorted(rows).join("\n"), "Unexpected committed operations");
  }
  async function probe(path, handle, body, status = 200) {
    const response = await request("/probe/" + path, handle, body);
    assert.equal(response.status, status, "Unexpected response for " + path);
    if (status === 200) return response.json();
    assert.ok(await response.text() === "", "Unexpected response body");
  }
  async function read(handle, rows) {
    const result = await probe("rows", handle);
    assert.ok(isDeepStrictEqual(sorted(result), sorted(rows)), "Unexpected unfiltered rows");
  }
  async function verify(rows) {
    stored(rows);
    await read(alice.handle, [a]);
    await read(bob.handle, rows.filter(row => row.accountId === bob.accountId));
    await probe("rows", "", undefined, 401);
    await read(alice.handle, [a]);
    for (const handle of new Set(["", invalid])) {
      if (handle) await probe("rows", handle, undefined, 401);
      await probe("insert", handle, { ...a, operationId: randomUUID() }, 401);
      await probe("edit", handle, a, 401);
    }
    for (const [owner, foreign] of [[alice, b], [bob, a]]) {
      await probe("insert", owner.handle, { ...foreign, operationId: randomUUID() }, 403);
      await probe("transfer", owner.handle, foreign, 403);
      assert.deepEqual(await probe("edit", owner.handle, foreign), { updated: 0, deleted: 0 });
    }
    stored(rows);
  }

  async function retry(handle, row, betweenAttempts, status) {
    await Promise.all([
      probe("worker", handle, row, status),
      (async () => {
        await probe("paused", alice.handle, undefined, 204);
        try { await betweenAttempts(); }
        finally { await probe("resume", alice.handle, {}, 204); }
      })(),
    ]);
  }

  stored([]);
  assert.equal(await probe("insert", alice.handle, a), 1);
  assert.equal(await probe("insert", bob.handle, b), 1);
  await verify([a, b]);
  // Sign out the paused job while a different session for the same account stays valid.
  await retry(retrySession, { ...a, operationId: randomUUID() }, async () => {
    stored([a, b]);
    assert.equal((await request("/logout", retrySession, {})).status, 204);
  }, 401);
  await verify([a, b]);
  await retry(bob.handle, job, () => verify([a, b]), 204);
  await verify([a, b, job]);
  assert.deepEqual(await probe("edit", alice.handle, a), { updated: 1, deleted: 1 });
  assert.deepEqual(await probe("edit", bob.handle, b), { updated: 1, deleted: 2 });
  stored([]);
  console.log("Authenticated account isolation, rollback and worker retries passed " + phase + ".");
}
