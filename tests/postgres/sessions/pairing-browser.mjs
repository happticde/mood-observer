import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { privateJwk, unhex } from "../../../client/identity.ts";
import * as hpke from "../../interop/web/hpke.mjs";
import { retained } from "./revision-browser.mjs";

const json = JSON.stringify;
const secret = () => randomBytes(24).toString("hex");

// Exercise the actual recipient key without the service filter or client grant checks.
export async function recipient({ request, enrollment, recipientKey }) {
  const receiver = await hpke.receiver(privateJwk(unhex(recipientKey), request ? request[13] : enrollment.root[11]));
  return fields => receiver.open(unhex(fields.at(-3)), unhex(fields.at(-2)),
    Buffer.from(json(fields.slice(0, -3))), Buffer.from(json(fields.slice(0, 3))));
}

// Exchange only the public invitation, request, offer and signed answer. Simulate
// the user reading the fingerprint from each screen independently of the relay.
export async function checkBrowserPairing({ browser, applicant, account, passphrase, signIn, foreign,
    attempts, sql, local, rows, readRow, abortWrite, lose, recovery, inspectApplicant }) {
  const localKey = secret();
  const zone = new Date().getUTCHours() < 6 || new Date().getUTCHours() >= 18 ? "Pacific/Auckland" : "UTC";
  const configuration = { zone, calendar: secret(), indicators: [secret()], scoring: [secret()],
    recommendations: [secret()], settings: [secret()] };
  const id = json(account);
  const unlock = key => `setup.unlock(${id},${json(key)})`;
  const access = `setup.save(${id}, grant => grant)`;
  const call = (action, ...args) => `pair.${action}(...${json(args)})`;
  const count = () => sql("SELECT count(*) FROM mood.pairing_copies");
  const messages = purpose => attempts("/pairing").map(row => JSON.parse(row.sent).fields)
    .filter(fields => fields[2] === purpose);
  const additional = [];
  local.push(localKey, configuration.calendar, ...configuration.indicators, ...configuration.scoring,
    ...configuration.recommendations, ...configuration.settings);
  async function connect(evaluate, key) {
    await evaluate(signIn);
    assert.ok(await evaluate("session.account()") === account);
    await load(evaluate, key);
  }
  async function load(evaluate, key) {
    await evaluate(unlock(key));
    await evaluate(`window.pair = setup.pairing(${id}); void 0`);
  }
  async function stage(evaluate, day, time) {
    const observation = time + secret();
    local.push(observation);
    const intent = json({ day, calendar: configuration.calendar, observation });
    const operation = await evaluate(`setup.stageRevision(${id}, ${json(intent)})`);
    await evaluate(`setup.commitRevision(${id}, ${json(operation)})`);
    const { record, device, recovery } = JSON.parse(attempts("/revisions").at(-1).sent);
    additional.push({ revision: { record, device, recovery }, intent });
    return operation;
  }
  let target, morning, yesterday, receipt, earlier, invitation;
  await browser(async peer => {
    await connect(peer, passphrase);
    invitation = await peer(call("invitation"));
    const date = new Intl.DateTimeFormat("sv-SE", { timeZone: zone });
    morning = await stage(peer, date.format(Date.now()), "08:00 ");
    yesterday = await stage(peer, date.format(Date.now() - 86400000), "16:00 ");
    await applicant(async second => {
      // Simulate an interrupted comparison without sleeping through the ten-minute lifetime.
      for (const screen of [peer, second])
        await screen("window.now = Date.now; Date.now = () => now() - 480000; void 0");
      const join = `setup.join(${json(invitation)}, ${json(localKey)})`;
      await second(foreign);
      await assert.rejects(second(join));
      await second(signIn);
      // Valid signatures with the same account UUID but a different instance or history.
      for (const instance of ["crypto.randomUUID()", json(invitation.root[3])]) {
        await assert.rejects(second(`(async () => {
          const { createIdentity } = await import("./identity.js");
          const { identity } = await createIdentity(${instance}, ${id});
          await setup.join(identity.enrollment, ${json(localKey)});
        })()`));
      }
      await second(join);
      await load(second, localKey);
      await assert.rejects(second(access));
      const wrong = "0".repeat(64);
      async function compare() {
        const request = await second(call("submit"));
        await assert.rejects(peer(call("offer", request.with(13, invitation.root[11]), configuration)));
        const proposed = await peer(call("offer", request, configuration));
        assert.ok(proposed.target === request[8] && proposed.firstDay === date.format(Date.now()));
        const { offer, fingerprint } = proposed;
        await assert.rejects(second(call("compare", offer.with(10, wrong))));
        const displayed = await second(call("compare", offer));
        assert.ok(displayed === fingerprint);
        await assert.rejects(second(call("answer", wrong)));
        const answer = await second(call("answer", fingerprint));
        assert.ok(answer[11] !== displayed);
        await assert.rejects(peer(call("confirm", answer.with(11, displayed), displayed)));
        await assert.rejects(peer(call("confirm", answer, wrong)));
        await peer(call("confirm", answer, displayed));
        return request[8];
      }
      const expired = await compare();
      for (const screen of [peer, second])
        await screen("Date.now = () => now() + 180000; void 0");
      sql("UPDATE mood.pairings SET expires_at = clock_timestamp()");
      await assert.rejects(peer(call("approve", passphrase)));
      await second(`setup.renewPairing(${id},${json(localKey)})`);
      await load(second, localKey);
      await assert.rejects(second(call("review")));
      target = await compare();
      assert.ok(expired !== target);
      await assert.rejects(second(access));
      rows.push(json(await second(`(${readRow})()`)));
    });
    rows.push(json(await peer(`(${readRow})()`)));
  });
  await browser(async peer => {
    await connect(peer, passphrase);
    assert.ok((await peer(call("review"))).target === target);
    await assert.rejects(peer(call("approve", localKey)));
    lose("pair-approve");
    await assert.rejects(peer(call("approve", passphrase)));
    assert.equal(messages("pair-approve").length, 1);
    assert.equal(sql("SELECT count(*) FROM mood.pairings WHERE approval IS NOT NULL"), "1");
  });
  await applicant(async second => {
    await connect(second, localKey);
    await assert.rejects(second(call("refresh")));
    await assert.rejects(second(access));
    await assert.rejects(second(call("upgrade", target, localKey)));
  });
  await browser(async peer => {
    await connect(peer, passphrase);
    await peer(call("approve", passphrase));
    assert.equal(messages("pair-approve").length, 1);
    lose("pair-config");
    await assert.rejects(peer(call("configure")));
  });
  await applicant(async second => {
    await connect(second, localKey);
    await second(`window.send = session.pair; session.pair = async (...args) => {
      const result = await send(...args);
      result[2][13] = "00".repeat(32);
      return result;
    }; void 0`);
    await assert.rejects(second(call("refresh")));
    await assert.rejects(second(access));
    await second("session.pair = send; void 0");
    assert.ok(await second(`(${abortWrite})("put", () => pair.refresh())`));
    await assert.rejects(second(access));
    const verified = await second(call("refresh"));
    assert.ok(json(verified.configuration) === json(configuration) && verified.receipts.length === 0);
    const grant = await second(access);
    assert.ok(grant.firstDay === verified.firstDay && grant.access === "limited" && grant.provisional);
    rows.push(json(await second(`(${readRow})()`)));
  });
  await browser(async peer => {
    await connect(peer, passphrase);
    await peer(call("configure"));
    assert.equal(messages("pair-config").length, 1);
    assert.equal(await peer(call("deliver", yesterday)), null);
    assert.equal(count(), "0");
    // Fail before dispatch. The next process has neither the source operation nor the copy in memory.
    await peer(`window.send = session.pair; session.pair = async (id, fields, ...args) => {
      if (fields[2] === "pair-copy") throw Error("Offline");
      return send(id, fields, ...args);
    }; void 0`);
    await assert.rejects(peer(call("deliver", morning)));
    assert.equal(count(), "0");
    assert.equal(messages("pair-copy").length, 0);
    await assert.rejects(peer(call("deliver", yesterday)));
  });
  await browser(async peer => {
    await connect(peer, passphrase);
    lose("pair-copy");
    await assert.rejects(peer(call("deliver")));
    assert.equal(count(), "1");
  });
  await browser(async peer => {
    await connect(peer, passphrase);
    receipt = await peer(call("deliver"));
    assert.equal(messages("pair-copy").length, 1);
    await assert.rejects(peer(call("upgrade", target, passphrase)));
  });
  await applicant(async (second, offline) => {
    await offline(true);
    await load(second, localKey);
    assert.equal((await second(access)).access, "limited");
    await offline(false);
    await connect(second, localKey);
    assert.ok(await second(call("open", receipt)) === additional[0].intent);
    const unwrap = await recipient(inspectApplicant(await second(`(${readRow})()`), localKey));
    assert.equal((await unwrap(messages("pair-copy")[0])).byteLength, 32);
    for (const { sent } of attempts("/revisions")) {
      const { device, recovery } = JSON.parse(sent);
      for (const copy of [device, recovery]) await assert.rejects(unwrap(copy), { name: "OperationError" });
    }
    await second(call("requestFull", localKey));
    assert.equal((await second(access)).access, "limited");
    await assert.rejects(second(call("upgrade", target, localKey)));
    await second("setup.lock()");
    await assert.rejects(second(call("open", receipt)));
    await assert.rejects(second(access));
  });
  if (recovery) {
    const { contentKey, root, fingerprint } = recovery;
    const document = { root, fingerprint, contentKey };
    await applicant(async second => {
      await connect(second, localKey);
      await assert.rejects(second(call("recover", target, { ...document, contentKey: recovery.accountCode })));
      lose("pair-recover-full");
      await assert.rejects(second(call("recover", target, document)));
    });
    await applicant(async second => {
      await connect(second, localKey);
      await second(call("recover", target, document));
      assert.equal(messages("pair-recover-full").length, 1);
      earlier = await second(call("recoverCopy", additional[1].revision, document));
    });
  } else await browser(async peer => {
    await connect(peer, passphrase);
    await assert.rejects(peer(call("upgrade", secret(), passphrase)));
    await assert.rejects(peer(call("upgrade", target, localKey)));
    lose("pair-peer-full");
    await assert.rejects(peer(call("upgrade", target, passphrase)));
    await peer(call("upgrade", target, passphrase));
    assert.equal(messages("pair-peer-full").length, 1);
    earlier = await peer(call("deliver", yesterday));
  });
  assert.equal(count(), "2");
  await applicant(async second => {
    await connect(second, localKey);
    assert.equal((await second(access)).access, recovery ? "full" : "limited");
    assert.ok(await second(call("open", earlier)) === additional[1].intent);
    assert.equal((await second(access)).access, "full");
    assert.ok(await second(call("open", receipt)) === additional[0].intent);
    const row = await second(`(${readRow})()`);
    inspectApplicant(row, localKey);
    rows.push(json(row));
    await checkBlocks(second);
  });
  console.log("Independent comparison, expiry, lost replies, exact configuration, limited day and " +
    (recovery ? "recovery" : "peer") + " upgrade passed.");
  return additional;

  async function checkBlocks(second) {
    // Account control remains available with the vault locked. Reconcile a lost reply by reading status.
    const writer = invitation.root[7];
    const change = (...args) => `setup.changeDeviceAccess(...${json([account, ...args])})`;
    await second("setup.lock()");
    lose("/device-access");
    await assert.rejects(second(change("block", writer)));
    const { entries } = await second(`session.devices(${id})`);
    assert.ok(entries.length === 2 && entries.every(entry => entry.full) &&
      entries.some(entry => entry.id === writer && entry.blocked) &&
      entries.some(entry => entry.id === target && !entry.blocked));
    await assert.rejects(second(change("block", target)));
    await load(second, localKey);
    const sent = attempts("/device-access").length;
    await assert.rejects(second(change("unblock", writer, passphrase)));
    assert.equal(attempts("/device-access").length, sent);
    if (recovery) {
      const { contentKey, root, fingerprint } = recovery;
      const document = { root, fingerprint, contentKey };
      const blocked = await second(change("block", target, localKey));
      assert.ok(blocked.entries.every(entry => entry.blocked));
      await assert.rejects(second(call("refresh")));
      await assert.rejects(second(change("unblock", target, localKey)));
      await second("setup.lock()");
      await assert.rejects(second(change("unblock", target, {
        enrollment: invitation, document: { ...document, contentKey: recovery.accountCode },
      })));
      await second(change("unblock", target, { enrollment: invitation, document }));
      await load(second, localKey);
    }

    const intent = secret();
    local.push(intent);
    const pending = `setup.pendingRevisions(${id})`;
    const before = sql("SELECT count(*) FROM mood.revisions");
    let operation, commit, queued;
    await browser(async (peer, offline) => {
      await offline(true);
      await load(peer, passphrase);
      operation = await peer(`setup.stageRevision(${id}, ${json(intent)})`);
      commit = `setup.commitRevision(${id}, ${json(operation)})`;
      queued = json(await peer(`(${retained})()`));
      rows.push(queued);
      await offline(false);
      await connect(peer, passphrase);
      await assert.rejects(peer(call("refresh")));
      await assert.rejects(peer(commit));
      assert.equal(attempts("/revisions").at(-1).status, 400);
    });
    await browser(async (peer, offline) => {
      await offline(true);
      await load(peer, passphrase);
      assert.ok((await peer(pending)).includes(operation));
      assert.ok(json(await peer(`(${retained})()`)) === queued);
      await offline(false);
      await connect(peer, passphrase);
      await assert.rejects(peer(commit));
      assert.equal(sql("SELECT count(*) FROM mood.revisions"), before);
      await second(change("unblock", writer, localKey));
      await peer(commit);
      assert.ok(!(await peer(pending)).includes(operation));
      const uploads = attempts("/revisions").slice(-3);
      assert.deepEqual(uploads.map(item => item.status), [400, 400, 200]);
      const bodies = uploads.map(({ sent }) => {
        const { record, device, recovery } = JSON.parse(sent);
        return { record, device, recovery };
      });
      assert.ok(bodies.every(body => json(body) === json(bodies[0])));
      additional.push({ revision: bodies[0], intent });
    });
    console.log("Blocked sync, retained offline edits, restart and authenticated return passed.");
  }
}
