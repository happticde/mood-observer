import assert from "node:assert/strict";
import test from "node:test";
import { initialHistory, supplementalCase } from "./supplemental.mjs";

test("the full reader learns the approval day only in the ordinary order", async () => {
  for (const delayed of [false, true]) {
    let approved = false;
    const history = [];
    const grant = await initialHistory("full", async () => {
      approved = true;
      return { id: "limited" };
    }, async target => history.push([target, approved]), delayed);
    assert.equal(grant.id, "limited");
    assert.deepEqual(history, [["full", !delayed], ["limited", true]]);
  }
});

function accounts() {
  const enrollments = new Set(["other"]);
  const checks = [];
  const fixture = {
    foreign: "other",
    async enroll(writer, account, onPrepared) {
      onPrepared(account);
      enrollments.add(account);
      if (account === "interrupted") throw Error("Interrupted activation");
    },
    sql(query) {
      const [, account] = /^DELETE FROM mood\.local_accounts WHERE account_id = '([^']+)'$/.exec(query);
      assert.ok(enrollments.delete(account));
    },
    scan() {},
    async checkOther() {
      checks.push([...enrollments]);
    },
  };
  return { fixture, enrollments, checks };
}

test("both cases release only their own enrollment before unrelated teardown", async () => {
  const { fixture, enrollments, checks } = accounts();
  for (const name of ["delayed", "blocked"]) {
    await supplementalCase(fixture, ({ enroll }) => enroll(null, name));
  }
  assert.ok(enrollments.delete("other"));
  assert.equal(enrollments.size, 0);
  assert.deepEqual(checks, [["other"], ["other"]]);
});

test("interrupted setup, scenario and inspection failures still release the account and fail", async () => {
  const { fixture, enrollments } = accounts();
  for (const name of ["interrupted", "failed", "inspection"]) {
    await assert.rejects(supplementalCase(fixture, async ({ enroll }) => {
      await enroll(null, name);
      if (name === "failed") throw Error("Scenario failed");
      fixture.scan = () => { throw Error("Inspection failed"); };
    }), /Interrupted activation|Scenario failed|Inspection failed/);
    assert.deepEqual([...enrollments], ["other"]);
  }
});

test("refuse unrelated cleanup and propagate teardown failure", async () => {
  const { fixture, enrollments } = accounts();
  await assert.rejects(supplementalCase(fixture, ({ enroll }) => enroll(null, "other")), assert.AssertionError);
  assert.deepEqual([...enrollments], ["other"]);
  fixture.sql = () => { throw Error("Cleanup failed"); };
  await assert.rejects(supplementalCase(fixture, ({ enroll }) => enroll(null, "blocked")), /Cleanup failed/);
});

test("a failed scenario cannot be masked by a later browser launch", async () => {
  const { fixture } = accounts();
  fixture.checkOther = () => { throw Error("Later timeout"); };
  await assert.rejects(supplementalCase(fixture, async () => { throw Error("Scenario failed"); }),
    /Scenario failed/);
});
