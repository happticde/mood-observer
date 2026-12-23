import assert from "node:assert/strict";

const restricted = /Restricted sync/;

export async function checkConflicts(browser, { owner, applicant, other }, bundle, document, left, right) {
  // The old profiles have never applied the service's recovery. Replay siblings
  // from their common paired state, including one prepared but uncommitted recovery.
  const tablet = await browser("other", async t => {
    await t("unlock", other);
    return t("identity");
  });
  const first = await browser("first", async a => {
    await a("unlock", owner);
    return a("identity");
  });
  const { phone, grant, invalid } = await browser("limited", async b => {
    await b("unlock", applicant);
    return {
      phone: await b("identity"),
      grant: await b("signChange", "grant-limited", tablet, applicant),
      invalid: await b("signChange", "revoke", first, applicant),
    };
  });
  const { revoke, independent } = await browser("first", async a => {
    await a("unlock", owner);
    return {
      revoke: await a("signChange", "revoke", phone, owner),
      independent: await a("revokeWithDocument", bundle, document),
    };
  });

  let expected, recoveryConflict, disclosed;
  for (const [name, pass, earlier, later, one, two] of [
    ["limited", applicant, grant, revoke, left, right],
    ["first", owner, revoke, grant, right, left],
  ]) {
    const edits = await browser(name, async client => {
      await client("unlock", pass);
      const parent = await client("review");
      assert.deepEqual(parent.readers, [first, phone]);
      await assert.rejects(client("receive", invalid), /Unauthorized revocation/);
      await assert.rejects(client("receive", { ...grant, target: first }), /Invalid signature/);
      await assert.rejects(client("receive", { ...revoke, target: first }), /Invalid signature/);
      await assert.rejects(client("receive", { ...one, device: two.device }), /Transition mismatch/);
      await assert.rejects(client("receive", { ...one, transition: { ...one.transition, tip: document.pin } }),
        /Invalid signature/);
      assert.deepEqual(await client("review"), parent);

      // Check the two recoveries alone so a prior restriction cannot mask a bad union.
      const single = await client("preview", [one, one]);
      assert.deepEqual(single.readers, [one.device]);
      assert.equal(single.restricted, false);
      const both = await client("preview", [one, two, one]);
      assert.deepEqual(both.readers, []);
      assert.equal(both.restricted, true);
      assert.equal(both.tips.length, 2);
      recoveryConflict ??= both;
      assert.deepEqual(both, recoveryConflict);

      const queued = await client("queue");
      const partial = await client("receive", earlier);
      const item = await client("dispatch"); // Withhold the acknowledgment.
      if (earlier === grant) {
        assert.deepEqual(partial.readers, [first, phone, tablet]);
        disclosed = { item, tip: partial.tips[0], queued };
      } else {
        assert.deepEqual(partial.readers, [first]);
        assert.deepEqual(await client("openDispatch", item, first, partial.tips[0]), queued);
        await browser("limited", async b => {
          await b("unlock", applicant);
          assert.equal(await b("verifyExclusion", [item]), 2);
        });
        await browser("other", async t => {
          await t("unlock", other);
          assert.equal(await t("verifyExclusion", [item]), 2);
        });
      }
      const conflict = await client("receive", later);
      assert.deepEqual(conflict.revoked, [phone.id]);
      assert.deepEqual(conflict.suspended, [tablet.id]);
      assert.deepEqual(conflict.readers, []);
      assert.equal(conflict.restricted, true);
      assert.equal(conflict.tips.length, 2);
      expected ??= conflict;
      assert.deepEqual(conflict, expected);
      await assert.rejects(client("dispatch"), restricted);
      const local = await client("queue");
      assert.equal(local.length, 2);
      assert.deepEqual(local[0], queued[0]);
      return local;
    });
    await browser(name, async client => {
      await client("unlock", pass);
      assert.deepEqual(await client("review"), expected);
      assert.deepEqual(await client("receive", grant), expected);
      assert.deepEqual(await client("queued"), edits);
      assert.equal((await client("history")).length, name === "first" ? 3 : 2);
      await assert.rejects(client("dispatch"), restricted);
      await assert.rejects(client("signChange", "grant-limited", tablet, pass), restricted);
      if (name === "first") await assert.rejects(client("redeliver"), /Parent superseded/);
      const multi = await client("receive", independent);
      assert.deepEqual(multi.revoked, [first.id, phone.id].sort());
      await client("receive", one);
      const all = await client("receive", two);
      assert.deepEqual(all.revoked, multi.revoked);
      assert.deepEqual(all.readers, []);
      assert.equal(all.tips.length, 5);
      assert.deepEqual(await client("receive", one), all);
      await assert.rejects(client("dispatch"), restricted);
    });
  }
  await browser("other", async t => {
    await t("unlock", other);
    assert.deepEqual(await t("openDispatch", disclosed.item, phone, disclosed.tip), disclosed.queued);
  });
  console.log("Both grant orders retained revocations and blocked retries after restart. Earlier copies stayed readable.");
  console.log("Both recovery orders excluded all branch readers. Replays preserved both revocations.");
}
