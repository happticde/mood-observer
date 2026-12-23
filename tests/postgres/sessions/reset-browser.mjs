import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { retained } from "./revision-browser.mjs";

const json = JSON.stringify;
const secret = () => randomBytes(24).toString("hex");

export async function checkBrowserResets({ browser, applicant, account, passphrase, password, unlock, login,
    accountCode, lose, attempts, sql, readRow, checkRow, rows, local, secrets, additional }) {
  const id = json(account);
  const pending = `setup.pendingRevisions(${id})`;
  const snapshot = `Promise.all([(${readRow})(), (${retained})()])`;
  const count = () => Number(sql("SELECT count(*) FROM mood.revisions"));
  async function connect(evaluate, credential) {
    await evaluate(login(credential));
    assert.ok(await evaluate("session.account()") === account);
  }

  for (const route of ["code", "device"]) {
    const next = "Aa1!" + secret(), intent = secret();
    secrets.push(next);
    local.push(intent);
    const before = count(), uploads = attempts("/revisions").length;
    let operation, commit, queued, lost;
    await browser(async (writer, offline, page) => {
      if (route === "code") await connect(writer, password);
      await offline(true);
      await writer(unlock);
      operation = await writer(`setup.stageRevision(${id}, ${json(intent)})`);
      commit = `setup.commitRevision(${id}, ${json(operation)})`;
      queued = json(await writer(snapshot));
      rows.push(queued);
      await offline(false);

      await applicant(async second => {
        await connect(second, password);
        if (route === "code") {
          // Drop the reply after commitment. Even this page's old session must stay locked.
          lose("/reset-code");
          await assert.rejects(writer(`session.resetWithCode(...${json([account, accountCode, next])})`));
          const replies = attempts("/reset-code");
          assert.ok(replies.length === 1 && replies[0].status === 200);
          lost = JSON.parse(replies[0].received).accountCode;
          assert.ok(/^[a-f0-9]{64}$/.test(lost) && lost !== accountCode);
          secrets.push(lost);
        } else {
          // An unlocked writer cannot authorize a reset without the separate approval step.
          const reset = (key, value = next) => `setup.resetWithDevice(...${json([account, key, value])})`;
          await assert.rejects(writer(reset(passphrase, passphrase)));
          await assert.rejects(writer(reset(password)));
          assert.equal(attempts("/reset-challenge").length, 0);
          assert.equal(attempts("/reset-device").length, 0);
          // A lock while waiting for the challenge must cancel approval, too.
          assert.ok(await writer(`(async () => {
            const issue = session.resetChallenge;
            session.resetChallenge = async (...args) => {
              const nonce = await issue(...args);
              setup.lock();
              return nonce;
            };
            try { return await ${reset(passphrase)}.then(() => false, () => true); }
            finally { session.resetChallenge = issue; }
          })()`));
          assert.equal(attempts("/reset-challenge").length, 1);
          assert.equal(attempts("/reset-device").length, 0);
          assert.ok(await writer(`${reset(passphrase)}.then(result => result.accountId === ${id})`));
          assert.equal(attempts("/reset-device").length, 1);
          for (const { received } of attempts("/reset-challenge")) secrets.push(JSON.parse(received).challenge);
        }
        assert.ok(await writer("session.account()") === null);
        await assert.rejects(writer(commit));
        await assert.rejects(second(`session.devices(${id})`));
        assert.equal(attempts("/devices").at(-1).status, 401);
        assert.ok(await second("session.account()") === null);
      });
      await offline(true);
      await writer(unlock);
      assert.ok((await writer(pending)).includes(operation));
      await offline(false);
      const challenges = attempts("/revision-challenge").length;
      await assert.rejects(writer(commit));
      assert.equal(attempts("/revision-challenge").length, challenges);
      assert.ok(json(await writer(snapshot)) === queued, "Reset changed local data");
      await checkRow(writer, page, "active");
    });

    await browser(async (writer, offline, page) => {
      await offline(true);
      await writer(unlock);
      assert.ok((await writer(pending)).includes(operation));
      assert.ok(json(await writer(snapshot)) === queued, "Queued bytes changed across restart");
      await offline(false);
      await assert.rejects(writer(commit));
      await assert.rejects(writer(login(password)));
      assert.equal(attempts("/login").at(-1).status, 401);
      await connect(writer, next);
      if (route === "code") {
        const replacement = await writer(`session.replaceRecoveryCode(${id}, ${json(next)})
          .then(async result => ({ code: result.accountCode, notice: result.notice,
            devices: await result.reviewDevices() }))`);
        assert.ok(/^[a-f0-9]{64}$/.test(replacement.code) && ![lost, accountCode].includes(replacement.code));
        assert.ok(replacement.notice.includes("content key") && replacement.devices.entries.length === 2);
        secrets.push(replacement.code);
      }
      await checkRow(writer, page, "active");
      await assert.rejects(writer(commit)); // Sign-in alone cannot resume a locked writer.
      assert.equal(count(), before);
      assert.equal(attempts("/revisions").length, uploads);
      await writer(unlock);
      const challenges = attempts("/revision-challenge").length;
      await writer(commit);
      assert.equal(attempts("/revision-challenge").length, challenges + 1);
      assert.ok(!(await writer(pending)).includes(operation));
      assert.equal(count(), before + 1);
      const { record, device, recovery, challenge } = JSON.parse(attempts("/revisions").at(-1).sent);
      assert.ok(record[9] === operation &&
        challenge === JSON.parse(attempts("/revision-challenge").at(-1).received).challenge);
      additional.push({ revision: { record, device, recovery }, intent });
    });
    password = next;
  }
  console.log("Lost replacement, fresh device approval, stale peer sessions and offline retries passed.");
  return password;
}
