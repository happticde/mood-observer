import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { privateJwk, unhex } from "../../../client/identity.ts";
import * as hpke from "../../interop/web/hpke.mjs";

const json = JSON.stringify;
const secret = () => randomBytes(24).toString("hex");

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
  let target, morning, yesterday, receipt, earlier;
  await browser(async peer => {
    await connect(peer, passphrase);
    const invitation = await peer(call("invitation"));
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
    // Bypass the service filter and client grant checks using the actual limited recipient key.
    const { request, recipientKey } = inspectApplicant(await second(`(${readRow})()`), localKey);
    const receiver = await hpke.receiver(privateJwk(unhex(recipientKey), request[13]));
    const unwrap = fields => receiver.open(unhex(fields.at(-3)), unhex(fields.at(-2)),
      Buffer.from(json(fields.slice(0, -3))), Buffer.from(json(fields.slice(0, 3))));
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
  });
  console.log("Independent comparison, expiry, lost replies, exact configuration, limited day and " +
    (recovery ? "recovery" : "peer") + " upgrade passed.");
  return additional;
}
