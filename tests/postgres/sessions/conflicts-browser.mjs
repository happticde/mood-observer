import assert from "node:assert/strict";
import { matchKey, digest, unhex } from "../../../client/identity.ts";
import { exchange, recoveryAuthorization, recoverWriter } from "../../devices/revision-client.mjs";
import { recipient } from "./pairing-browser.mjs";

const { hash, newApplicant, nonce, signed } = exchange;
const json = JSON.stringify;
const call = (action, ...args) => `setup.${action}(...${json(args)})`;
const pair = (action, ...args) => `pair.${action}(...${json(args)})`;
const observe = (account, evidence) => call("observeConflict", account, evidence);
const scope = async root => [...root.slice(3, 7), await hash(root)];
const submit = (account, operation) => call("commitRevision", account, operation);

// Model a relay that has another validly signed branch. The service itself
// stores one linear history. Neither branch is a source of new recipients.
async function dependentGrants({ enrollment }, parent, actor, key) {
  const { root } = enrollment, branch = [];
  let tip = await hash(root);
  for (let i = 0; i < 2; i++) {
    const { identity: { request }, approvalKey } = await newApplicant(enrollment);
    const fields = await signed(key, ["mood-observer", "1", "grant-limited", ...await scope(root),
      request[8], actor, tip, await hash(request), nonce(16)]);
    branch.push({ fields, request });
    key = await matchKey(approvalKey, request[12]);
    actor = request[8];
    tip = await hash(fields);
  }
  return { ...parent, branch };
}

async function proposal({ enrollment, document }, parent) {
  const authority = await recoveryAuthorization(document, enrollment), { root } = enrollment;
  const { identity } = await recoverWriter(document, enrollment);
  const transition = await signed(authority, ["mood-observer", "1", "recover", ...await scope(root),
    await hash(root), await hash(parent.grants), nonce(16), await hash(identity.enrollment.root),
    await digest(unhex(identity.verifier))]);
  return { evidence: { ...parent, branch: [{ transition, enrollment: identity.enrollment }] },
    id: identity.enrollment.root[7], unwrap: await recipient(identity) };
}

async function worker(account) {
  const retry = new Worker("/retry.js", { type: "module" });
  try {
    return await new Promise((resolve, reject) => {
      retry.onmessage = event => resolve(event.data);
      retry.onerror = () => reject(Error("Retry worker failed"));
      retry.postMessage([session.origin, account]);
    });
  } finally {
    retry.terminate();
  }
}

// Hold the account lock until both the check and the worker retry are
// queued in that order. The worker must read the newly committed pause.
async function race(account, evidence, retry) {
  const { serialize } = await import("./conflicts.js");
  let observed, attempt;
  await serialize(session.origin, account, async () => {
    const wait = async count => {
      for (let i = 0; i < 100; ++i) {
        const { pending } = await navigator.locks.query();
        if (pending.length === count && pending.every(lock => lock.name === pending[0].name)) return;
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      throw Error("Dispatch did not queue behind evidence");
    };
    observed = setup.observeConflict(account, evidence);
    await wait(1);
    attempt = retry(account);
    await wait(2);
  });
  return Promise.all([observed, attempt]);
}

export async function checkBrowserConflicts({ browser, applicant, sql, attempts, rows, local, inspect,
    abortWrite, lose, enroll, connect, vault, queue, scan }) {
  const uploads = () => attempts("/revisions");
  const latest = () => JSON.parse(uploads().at(-1).sent);
  const resolutions = () => attempts("/revocations").filter(item => JSON.parse(item.sent).fields?.[2] === "resolve");
  const counts = () => [uploads().length, attempts("/pairing").length, resolutions().length];
  const value = () => {
    const label = nonce();
    local.push(label);
    return label;
  };

  async function paired(writer, second, name) {
    const owner = await enroll(writer, name);
    const { account, root, passphrase, recovery } = owner, secret = value();
    const calendar = value();
    await writer(`window.pair = setup.pairing(${json(account)}); void 0`);
    await connect(second, owner, false);
    await second(call("join", recovery.enrollment, secret));
    await second(call("unlock", account, secret));
    await second(`window.pair = setup.pairing(${json(account)}); void 0`);
    const request = await second(pair("submit"));
    const { offer, fingerprint, firstDay } = await writer(pair("offer", request,
      { zone: "UTC", calendar, indicators: [], scoring: [], recommendations: [], settings: [] }));
    const displayed = await second(pair("compare", offer));
    await writer(pair("confirm", await second(pair("answer", fingerprint)), displayed));
    await writer(pair("approve", passphrase));
    await writer(pair("configure"));
    await second(pair("refresh"));
    await second(pair("requestFull", secret));
    await writer(pair("upgrade", request[8], passphrase));
    assert.equal((await second(pair("refresh"))).access, "full");
    const row = await second(vault(account));
    rows.push(json(row));
    let approval;
    const clear = inspect(row, secret, root, "applicant", v => local.push(v),
      (key, point) => { approval = matchKey(key, point); });
    const parent = await writer(`session.revocations(${json(account)})`);
    return { ...owner, parent, target: request[8], secret, key: await approval,
      peer: await recipient(JSON.parse(clear).identity), intent: json({ day: firstDay, calendar, observation: value() }) };
  }

  const a = await browser(writer => applicant(async second => {
    const owner = await paired(writer, second, "SiblingGrant");
    const { account, recovery, target, key, parent, passphrase, intent } = owner;
    const grants = await dependentGrants(recovery, parent, target, key);
    const committed = await writer(call("stageRevision", account, intent));
    await writer(submit(account, committed));
    // Interrupt a prepared key copy and a signed upload before either reaches the wire.
    await writer(`window.sendPair = session.pair;
      session.pair = async (id, fields, ...args) => {
        if (fields[2] === "pair-copy") { window.cached = true; throw Error("Offline"); }
        return sendPair(id, fields, ...args);
      }; void 0`);
    await assert.rejects(writer(pair("deliver", committed)));
    assert.ok(await writer("window.cached"));
    const operation = await writer(call("stageRevision", account, intent));
    await writer(`session.pair = sendPair; window.sendRevision = session.commit;
      session.commit = async (id, revision) => { window.stale = revision; throw Error("Offline"); }; void 0`);
    await assert.rejects(writer(submit(account, operation)));
    const stale = await writer("session.commit = sendRevision; window.stale");
    assert.ok(stale.record[9] === operation);
    const queued = json(await writer(queue(account)));
    await second(observe(account, grants));
    await writer(call("revoke", account, target, passphrase));
    const current = await writer(`session.revocations(${json(account)})`);
    const [reversed, retry] = await second(`(${race})(${json(account)}, ${json(current)}, ${worker})`);
    assert.equal(retry, "restricted");
    assert.ok(await writer(`(${abortWrite})("put", () => ${observe(account, grants)})`));
    assert.equal(await writer(`(${worker})(${json(account)})`), "restricted");
    const before = counts();
    await assert.rejects(writer(submit(account, operation)));
    const review = await writer(observe(account, grants));
    assert.ok(review.restricted && review.notice && review.tips.length === 2);
    assert.deepEqual(review.revoked, [target]);
    assert.deepEqual(review.suspended, grants.branch.map(item => item.request[8]).sort());
    for (const field of ["tips", "revoked", "suspended"]) assert.deepEqual(review[field], reversed[field]);
    await assert.rejects(writer(pair("deliver")));
    await assert.rejects(writer(pair("approve", passphrase)));
    await assert.rejects(second(pair("refresh")));
    assert.deepEqual(counts(), before);
    assert.ok(json(await writer(queue(account))) === queued);
    return { ...owner, operation, committed, stale, queued, review, grants };
  }));

  const { account, operation, queued, review, passphrase } = a;
  const before = counts();
  const kept = await browser(async (writer, offline, page) => {
    await offline(true);
    await writer(call("unlock", account, passphrase));
    assert.deepEqual(await writer(call("conflict", account)), review);
    assert.ok(json(await writer(queue(account))) === queued);
    const edit = await writer(call("stageRevision", account, value()));
    assert.deepEqual((await writer(call("pendingRevisions", account))).sort(), [operation, edit].sort());
    const updated = json(await writer(queue(account)));
    rows.push(queued, updated, json(await writer(vault(account))));
    await offline(false);
    await page("Runtime.evaluate", { expression: "window.tab = window.open('/'); void 0", userGesture: true });
    await writer(`(async () => { while (!tab?.setup) await new Promise(resolve => setTimeout(resolve, 50)); })()`);
    await connect(expression => writer("tab." + expression), a, false);
    await writer("tab." + call("unlock", account, passphrase));
    assert.deepEqual(await writer("tab." + call("conflict", account)), review);
    await assert.rejects(writer("tab." + submit(account, operation)));
    await writer("tab.close()");
    assert.equal(await writer(`(${worker})(${json(account)})`), "restricted");
    assert.deepEqual(counts(), before);
    return updated;
  });

  const b = await browser(writer => applicant(async second => {
    const owner = await paired(writer, second, "SiblingRecovery");
    assert.equal(await writer(`(${worker})(${json(owner.account)})`), "entered");
    assert.equal((await writer(call("conflict", owner.account))).restricted, false);
    await assert.rejects(writer(call("conflict", account)));
    const committed = await writer(call("stageRevision", owner.account, owner.intent));
    await writer(submit(owner.account, committed));
    assert.ok(latest().record[4] === owner.account && latest().record[9] === committed);
    assert.ok(json(await writer(queue(account))) === kept);
    return { ...owner, committed };
  }));

  await browser(async writer => {
    await connect(writer, a);
    const resolve = data => call("resolveConflict", account, data, passphrase);
    const blocked = counts();
    for (const field of ["tips", "revoked", "suspended"])
      await assert.rejects(writer(resolve({ ...review, [field]: review[field].slice(1) })));
    await assert.rejects(writer(submit(account, operation)));
    assert.deepEqual(counts(), blocked);
    assert.deepEqual(await writer(call("conflict", account)), review);
    assert.ok(json(await writer(queue(account))) === kept);
    lose("resolve");
    await assert.rejects(writer(resolve(review)));
    assert.equal(resolutions().at(-1).status, 200);
    assert.ok((await writer(call("conflict", account))).restricted);
  });

  await browser(async writer => {
    await connect(writer, a);
    const view = await writer(call("revocations", account));
    const fields = JSON.parse(resolutions().at(-1).sent).fields;
    assert.ok(view.tip === await hash(fields) && fields[11] === review.tips.join() &&
      fields[12] === review.revoked.join() && fields[13] === review.suspended.join());
    assert.equal((await writer(observe(account, a.grants))).restricted, false);
    assert.ok(json(await writer(queue(account))) === kept);
    const prior = counts();
    await assert.rejects(writer(pair("deliver", a.committed)));
    assert.equal(await writer(`(${worker})(${json(account)})`), "restricted");
    assert.ok(await writer(`(${abortWrite})("put", () => ${submit(account, operation)})`));
    assert.ok(json(await writer(queue(account))) === kept);
    assert.deepEqual(counts(), prior);
    // At the first resumed send both operations must already have fresh
    // encryption, including the offline edit which is not being sent.
    await writer(`window.send = session.commit;
      session.commit = async (...args) => {
        window.rotated = await ${queue(account)};
        return send(...args);
      }; void 0`);
    await writer(submit(account, operation));
    const rotated = await writer("window.rotated");
    assert.ok(rotated.length === 2 && JSON.parse(kept).every(([key, data], i) =>
      json(rotated[i][0]) === json(key) && rotated[i][1] !== data));
    assert.equal(await writer(`(${worker})(${json(account)})`), "entered");
    const { record, device, recovery } = latest();
    assert.ok(record[8] === view.tip && record[9] === operation && record[10] !== a.stale.record[10] &&
      record[13] !== a.stale.record[13] && uploads().length === prior[0] + 1);
    for (const copy of [device, recovery]) await assert.rejects(a.peer(copy), { name: "OperationError" });
    assert.equal((await writer(call("pendingRevisions", account))).length, 1);
    assert.equal(sql(`SELECT count(*) FROM mood.pairing_copies WHERE account_id = '${account}'`), "0");
  });
  console.log("Sibling grants, offline review, tab and worker pauses, isolated sync and verified peer resolution passed.");
  await competingRecovery(b);
  scan();
  sql(`DELETE FROM mood.local_accounts WHERE account_id IN ('${a.account}', '${b.account}')`);

  async function competingRecovery({ account, root, parent, recovery, passphrase, target, secret,
      committed, intent, peer, unwrap }) {
    const next = value(), first = await proposal(recovery, parent), second = await proposal(recovery, parent);
    const conflict = await browser(writer => applicant(async phone => {
      await connect(writer, b);
      await connect(phone, { ...b, passphrase: secret });
      // Capture the other direction before commit. Both actors hold full grants at this parent.
      await phone(`window.send = session.revocations;
        session.revocations = async (id, change, ...rest) => {
          if (change?.fields[2] === "revoke") {
            window.sibling = [...change.fields, change.proof, ""];
            throw Error("Offline");
          }
          return send(id, change, ...rest);
        }; void 0`);
      await assert.rejects(phone(call("revoke", account, root[7], secret)));
      const sibling = { ...parent, changes: [await phone("window.sibling")] };
      await writer(call("revoke", account, target, passphrase));
      const committedState = await writer(`session.revocations(${json(account)})`);
      await phone(observe(account, sibling));
      const reverse = await phone(observe(account, committedState));
      const mutual = await writer(observe(account, sibling));
      assert.ok(mutual.restricted && mutual.tips.length === 2);
      assert.deepEqual(mutual.revoked, [root[7], target].sort());
      assert.deepEqual(mutual.tips, reverse.tips);
      await assert.rejects(writer(call("resolveConflict", account, mutual, passphrase)));
      // Interrupt an additional tip after the initial conflict is durable.
      // Reopening the vault must retain all three branches before the fourth.
      assert.ok(await writer(`(${abortWrite})("put", () => ${observe(account, first.evidence)})`));
      await writer(call("unlock", account, passphrase));
      assert.equal((await writer(call("conflict", account))).tips.length, 3);
      await phone(observe(account, second.evidence));
      const review = await writer(observe(account, second.evidence));
      const reversed = await phone(observe(account, first.evidence));
      assert.ok(review.restricted && review.tips.length === 4);
      assert.deepEqual(review.tips, reversed.tips);
      assert.deepEqual(review.revoked, mutual.revoked);
      assert.deepEqual(review.suspended, [first.id, second.id].sort());
      await assert.rejects(writer(call("resolveConflict", account, review, passphrase)));
      const edit = await writer(call("stageRevision", account, value()));
      const prior = counts();
      await assert.rejects(writer(submit(account, edit)));
      assert.deepEqual(counts(), prior);
      return { review, queue: json(await writer(queue(account))) };
    }));

    const start = `window.recover = setup.recovery(${json(account)}); void 0`;
    const fresh = await browser(async writer => {
      await connect(writer, b, false);
      await writer(start);
      const preview = await writer(`recover.review(${json(recovery.document)})`);
      assert.deepEqual(preview.conflict.tips, conflict.review.tips);
      const confirm = flag => `recover.recover(...${json([recovery.document, next, flag])})`;
      await assert.rejects(writer(confirm(false)));
      await writer(confirm(true));
      const { transition, enrollment } = JSON.parse(attempts("/recovery-commit").at(-1).sent);
      assert.ok(transition[13] === conflict.review.tips.join() && transition[14] === conflict.review.revoked.join() &&
        transition[15] === conflict.review.suspended.join());
      assert.ok(![first.id, second.id, root[7], target].includes(enrollment.root[7]));
      return enrollment.root;
    });
    await browser(async writer => {
      await connect(writer, b, false);
      await writer(start);
      const result = await writer(`recover.resume(...${json([next, recovery.document])})`);
      assert.ok(result.completed && result.restored === 1);
      await writer(call("unlock", account, next));
      assert.ok(await writer(call("restoredRevision", account, committed)) === intent);
      assert.deepEqual(await writer(call("pendingRevisions", account)), []);
      assert.ok(json(await writer(queue(account))) === conflict.queue);
      await writer(submit(account, await writer(call("stageRevision", account, value()))));
      const { record, device, recovery: copy } = latest();
      assert.ok(record[6] === fresh[6] && record[7] === fresh[7]);
      for (const open of [unwrap, peer, first.unwrap, second.unwrap])
        for (const wrapped of [device, copy]) await assert.rejects(open(wrapped), { name: "OperationError" });
    });
    console.log("Mutual revocations and competing recoveries in both orders, fresh reader and retained queue passed.");
  }
}
