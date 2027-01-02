import assert from "node:assert/strict";
import { argon2Sync, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { until, controls, storage } from "./controls.mjs";
import { homeSync } from "./home-sync.mjs";
import { indicators } from "./indicators.mjs";
import { interruptedHistory, interruptedSelection, interruptedUpload } from "./interrupted-indicators.mjs";
import { quickCapture } from "./quick-capture.mjs";
import { dayCorrection } from "./day-correction.mjs";
import { dailySignal, desktopFirst, phoneFirst } from "./daily-signal.mjs";
import { phonePrompt, desktopPrompt } from "./daily-prompt.mjs";
import { phoneHandover, desktopHandover } from "./prompt-handover.mjs";
import { pairDevices } from "./phone-pairing.mjs";
import { inBrowser } from "../interop/chrome.mjs";
import { createIdentity } from "../../client/identity.ts";
import { checkReopening } from "./reopen.mjs";
import { setupAppearance } from "./setup-appearance.mjs";

const json = JSON.stringify;
const same = (left, right) => json(left) === json(right);
const random = () => randomBytes(24).toString("hex");
const bytes = value => Buffer.from(value, "hex");

// JSON syntax errors can include a fragment of the decrypted input.
function decode(data) {
  try { return JSON.parse(data); }
  catch { throw Error("Unreadable test data"); }
}

// Open the test vault independently with Node to check the stored grant, break and queue.
function inspect(rows, { passphrase, root }, api, status, saved, secrets) {
  const scope = [api, ...root.slice(3, 8)];
  const row = rows.vaults.find(entry => same(entry.key, [api, root[4]]))?.value;
  assert.ok(row && same(row.scope, scope), "Vault must belong to this enrollment");
  function open(key, purpose, value, binding = scope) {
    const data = bytes(value);
    const cipher = createDecipheriv("aes-256-gcm", key, data.subarray(0, 12));
    cipher.setAAD(Buffer.from(json(["mood-observer", 1, purpose, ...binding])));
    cipher.setAuthTag(data.subarray(-16));
    return Buffer.concat([cipher.update(data.subarray(12, -16)), cipher.final()]);
  }
  const wrapper = argon2Sync("argon2id", { message: Buffer.from(passphrase), nonce: bytes(row.salt),
    memory: 65536, passes: 3, parallelism: 4, tagLength: 32 });
  const key = open(wrapper, "vault", row.wrapped);
  const clear = open(key, "snapshot", row.snapshot).toString();
  assert.ok(secrets.every(value => !clear.includes(value)), "Setup secret in decrypted vault");
  const { identity, status: actual, calendar } = decode(clear);
  assert.equal(calendar?.zone, "Asia/Tokyo", "Setup lost the chosen account zone");
  assert.ok(actual === status && same(identity.enrollment.root, root), "Unexpected vault state");
  assert.equal("verifier" in identity, status === "pending");
  if (!saved) return;
  const match = entry => same(entry.key.slice(0, -1), scope);
  const record = rows.records.find(match), attempt = rows.attempts.find(match);
  assert.ok(record && attempt && same(record.key, attempt.key), "Missing corresponding pending break");
  const edit = decode(open(key, "record", record.value, record.key));
  const { revision } = decode(open(key, "attempt", attempt.value, attempt.key));
  assert.ok(decode(edit.observation).kind === "break" && decode(edit.observation).zone === calendar.zone &&
    edit.calendar === calendar.calendar && revision.record[9] === record.key.at(-1) &&
    same(revision.record.slice(3, 8), root.slice(3, 8)), "Expected a break from the first browser");
  return { day: edit.day, at: decode(edit.observation).at };
}

export async function enrollment({ origin, api, instance, pin, sql, drop, attempts, remember, local,
    stop, restore }) {
  const temp = mkdtempSync(join(tmpdir(), "mood-home-first-"));
  const profile = join(temp, "profile");
  const secrets = [];
  let diagnostics = "", otherRows;
  function account(username) {
    const code = sql("SELECT code FROM mood.issue_invitation()", "mood_admin");
    const password = "Aa1!" + random(), passphrase = random();
    secrets.push(code, password, passphrase);
    remember(code, password);
    local(passphrase);
    return { username, code, password, passphrase };
  }
  function counts(accounts, grants) {
    assert.equal(sql("SELECT count(*) FROM mood.local_accounts"), String(accounts));
    assert.equal(sql("SELECT count(*) FROM mood.first_enrollments"), String(grants));
  }
  function committed({ username, root }) {
    const result = sql(`SELECT convert_from(e.root, 'UTF8') FROM mood.first_enrollments e
      JOIN mood.local_accounts a USING (account_id) WHERE a.username = '${username}'`);
    assert.ok(result === json(root), "Unexpected first browser in the service");
  }
  const visit = (offline, run, { directory = profile, reopen = false } = {}) => inBrowser(directory, origin, offline,
    async (evaluate, network, page) => {
      const ui = controls(evaluate, page);
      if (otherRows) await page("Emulation.setDeviceMetricsOverride",
        { width: 320, height: 640, deviceScaleFactor: 1, mobile: true });
      if (reopen) {
        await ui.wait("unlock");
        await ui.expect("access", "History locked");
        assert.ok(!await ui.visible("count") && !await ui.visible("entries"));
      } else {
        if (otherRows && directory === profile) await ui.enter("setup");
        await ui.wait("first-device");
        await ui.accessible("button", "Set up first device");
        await ui.accessible("button", "Connect this phone");
        await ui.blocked();
      }
      async function rows(vaults, edits, navigated = false) {
        const data = await evaluate(`(${storage})(${navigated})`);
        const serialized = json(data);
        assert.ok(secrets.every(value => !serialized.includes(value)), "Setup secret in IndexedDB");
        assert.equal(data.vaults.length, vaults);
        assert.equal(data.attempts.length, edits);
        assert.equal(data.records.length, edits);
        if (otherRows && directory === profile) {
          for (const name of ["vaults", "records", "attempts"])
            assert.ok(data[name].some(entry => same(entry, otherRows[name][0])), "Other account changed");
        }
        return data;
      }
      async function challenge(user) {
        await ui.firstDevice();
        await ui.fill("invitation", user.code);
        await ui.enter("begin");
        await ui.wait("download");
        assert.ok(await evaluate('document.getElementById("kept").disabled'), "Check offered before download");
        await ui.blocked(2);
        const downloadPath = mkdtempSync(join(temp, "copy-"));
        await page("Page.setDownloadBehavior", { behavior: "allow", downloadPath });
        await ui.enter("download");
        const files = () => readdirSync(downloadPath).filter(file => file.endsWith(".json"));
        await until(() => files().length === 1, "Missing saved recovery document");
        let copy;
        try { copy = JSON.parse(readFileSync(join(downloadPath, files()[0]), "utf8")); }
        catch { throw Error("Unreadable recovery document"); }
        const { root, fingerprint, accountCode, contentKey, accountGroups, contentGroups } = copy;
        assert.ok(copy.accountPurpose.includes("account password") && copy.contentPurpose.includes("account password"),
          "The recovery document must identify which password the account code resets");
        assert.ok(root[3] === instance && fingerprint === createHash("sha256").update(json(root)).digest("hex"),
          "Document must identify this instance and enrollment");
        for (const [secret, groups] of [[accountCode, accountGroups], [contentKey, contentGroups]])
          assert.ok(/^[a-f0-9]{64}$/.test(secret) && Object.keys(groups).join() === "1,2,3,4,5,6,7,8" &&
            same(Object.values(groups), secret.match(/.{8}/g)), "Invalid group numbering");
        await ui.enter("kept");
        await ui.wait("account-part");
        await ui.accessible("textbox", "Local password");
        const group = async (id, label) => {
          const index = await evaluate(`Number(document.getElementById("${id}-part").dataset.group)`);
          assert.ok(Number.isInteger(index) && index >= 1 && index <= 8);
          await evaluate(`document.getElementById("${id}-part").focus()`);
          const { nodes } = await page("Accessibility.getFullAXTree");
          assert.ok(nodes.some(node => !node.ignored && node.name?.value.includes(label + " · group " + index) &&
            node.properties?.some(p => p.name === "focused" && p.value.value)), "Missing accessible group label");
          return index;
        };
        const first = accountGroups[await group("account", "Account code")];
        const second = contentGroups[await group("content", "Content key")];
        assert.ok(await evaluate('document.querySelector("#setup-zone")?.value === Intl.DateTimeFormat().resolvedOptions().timeZone'),
          "First setup did not suggest the local time zone");
        await evaluate(`{
          const field = document.getElementById("setup-zone");
          field.value = "Asia/Tokyo";
          field.dispatchEvent(new Event("change", { bubbles: true }));
        }`);
        local(accountCode, contentKey, first, second);
        secrets.push(accountCode, contentKey, first, second);
        await ui.accessible("button", "Check both parts");
        await ui.blocked(3);
        user.root = root;
        return [first, second];
      }
      async function verify(user, [first, second], valid) {
        const calls = () => ["/registration-scope", "/register", "/login", "/session", "/enrollment"]
          .map(path => attempts(path).length);
        const before = calls();
        await ui.fill("account-part", first);
        await ui.fill("content-part", second);
        await ui.fill("passphrase", user.passphrase);
        await ui.enter("verify");
        if (valid) await ui.wait("finish");
        else {
          await ui.wait("setup-error");
          await ui.accessible("alert");
        }
        await ui.blocked(valid ? 4 : 3);
        assert.deepEqual(calls(), before, "Checking the document must stay local");
      }
      async function save(user, count) {
        await ui.expect("access", "Full history");
        await ui.today();
        await ui.expect("count", "0 pending");
        assert.ok(await evaluate(`document.querySelector("#events #save.record-indicator")?.checkVisibility() &&
          !document.querySelector("footer #save") && !document.querySelector("#add-indicator")?.checkVisibility()`),
          "The preset break belongs in Events with editing in Settings");
        committed(user);
        await network(true);
        await ui.enter("save");
        await ui.expect("save-result", "Short break saved locally.");
        await ui.expect("count", "1 pending");
        const data = await rows(count, count);
        inspect(data, user, api, "active", true, secrets);
        return data;
      }
      await run({ ...ui, network, challenge, verify, save, rows, evaluate, page, until });
      assert.ok(secrets.every(value => !diagnostics.includes(value)), "Setup secret in browser diagnostics");
      assert.equal((await page("Network.getCookies", { urls: [origin, api] })).cookies.length, 0);
    }, { pin, readySelector: "#preparation[data-ready]", observe: data => { diagnostics += data; } });

  try {
    const other = account("Control"), user = account("Pilot");
    await visit(false, setupAppearance);
    await visit(false, async ui => {
      await ui.enter("join-phone");
      await ui.wait("manual-join");
      await ui.blocked();
      assert.ok(await ui.evaluate('!document.querySelector("article input")'));
      await ui.enter("cancel-setup");
      const abandoned = await ui.challenge(other);
      await ui.fill("account-part", abandoned[0]);
      await ui.fill("passphrase", other.passphrase);
      await ui.enter("cancel-setup");
      await ui.wait("first-device");
      await ui.blocked();
      await ui.rows(0, 0);
      const fresh = await ui.challenge(other);
      assert.ok(await ui.evaluate(`[...document.querySelectorAll("article input")].every(field => !field.value)`));
      await ui.verify(other, abandoned, false);
      assert.ok(!same(fresh, abandoned));
      await ui.rows(0, 0);
    });
    // A real, pending break for another account in the same profile must survive every step.
    await visit(false, async ui => {
      const parts = await ui.challenge(other);
      await ui.verify({ ...other, passphrase: other.passphrase.slice(0, 14) }, parts, false);
      await ui.expect("setup-error", "Choose a local password of 15 to 1024 characters.");
      await ui.verify(other, parts, true);
      await ui.accessible("textbox", "Account password");
      await ui.accessible("textbox", "Local password");
      await ui.credentials({ ...other, password: other.passphrase }, "finish");
      await ui.expect("setup-error", "Choose an account password different from your local password.");
      await ui.blocked();
      assert.equal(attempts("/register").length, 0);
      // Activation can succeed even when the first read of Today fails.
      // Recovery must not require reloading or registering the account again.
      await ui.evaluate(`const get = IDBObjectStore.prototype.getAll;
        IDBObjectStore.prototype.getAll = function (...args) {
          if (this.name === "records") {
            IDBObjectStore.prototype.getAll = get;
            throw Error("Interrupted first read");
          }
          return get.apply(this, args);
        }; void 0`);
      await ui.credentials(other, "finish");
      await ui.wait("setup-error");
      await ui.blocked();
      inspect(await ui.rows(1, 0), other, api, "active", false, secrets);
      assert.ok(await ui.visible("unlock"), "Activated browser must return to local unlock after an interrupted read");
      await ui.expect("setup-error", "Activated");
      await ui.network(true);
      await ui.fill("passphrase", other.passphrase);
      await ui.enter("unlock");
      otherRows = await ui.save(other, 1);
      await ui.enter("lock");
      await ui.expect("access", "History locked");
      assert.ok(!await ui.visible("count"), "A locked browser must hide the pending count");
      await ui.rows(1, 1);
    });
    counts(1, 1);

    let abandoned;
    await visit(false, async ui => {
      const [a, b] = abandoned = await ui.challenge(user);
      const wrong = part => (part[0] === "f" ? "0" : "f") + part.slice(1);
      for (const pair of [["", ""], [a, ""], ["", b], [a.slice(1), b], [wrong(a), b], [a, wrong(b)]]) {
        await ui.verify(user, pair, false);
        await ui.rows(1, 1);
      }
      await ui.network(true);
      await ui.verify(user, [a, b.slice(1)], false);
      await ui.rows(1, 1);
    });
    await stop();
    await visit(true, async ui => {
      assert.ok(!await ui.visible("account-part") && !await ui.visible("download"));
      // The visible continuation path must not bypass either local check.
      await ui.enter("continue");
      await ui.wait("resume");
      assert.ok(await ui.evaluate('!document.querySelector("#finish, #invitation")'));
      assert.ok(await ui.evaluate('!document.querySelector("[aria-current=step]")'), "Resume claimed progress before verification");
      await ui.enter("register-instead");
      await ui.wait("finish");
      assert.ok(await ui.evaluate('!document.querySelector("[aria-current=step]")'), "Retry claimed progress before verification");
      await ui.enter("cancel-setup");
      await ui.enter("continue");
      await ui.blocked();
      await restore();
      await ui.network(false);
      await ui.credentials(user, "finish");
      await ui.wait("setup-error");
      await ui.blocked();
      await ui.rows(1, 1);
    });
    counts(1, 1);
    committed(other);
    let pending;
    await visit(false, async ui => {
      const parts = await ui.challenge(user);
      await ui.verify(user, abandoned, false);
      await ui.network(true);
      await ui.verify(user, parts, true);
      pending = await ui.rows(2, 1);
      inspect(pending, user, api, "pending", false, secrets);
      await ui.enter("cancel-setup");
      await ui.enter("continue");
      await ui.wait("resume");
      assert.ok(await ui.evaluate(`[...document.querySelectorAll("article input")].every(field => !field.value)`));
      await ui.blocked();
      assert.ok(same(pending, await ui.rows(2, 1)), "Cancellation changed the verified draft");
    });
    assert.equal(attempts("/register").length, 1);

    // Losing a reply is different from losing the request. Check the service after each loss.
    await visit(true, async ui => {
      await ui.evaluate(`{ const select = document.getElementById("account");
        select.value = ${json(user.root[4])};
        select.dispatchEvent(new Event("change", { bubbles: true })); }`);
      await ui.fill("passphrase", user.passphrase);
      await ui.enter("unlock");
      await ui.expect("setup-error", "Unlock failed");
      await ui.blocked();
      assert.ok(same(pending, await ui.rows(2, 1)), "Local unlock changed the pending setup");
      await ui.enter("setup");
      await ui.network(false);
      await ui.connection("Instance reachable", true);
      await ui.enter("continue");
      await ui.blocked();
      drop("/register");
      await ui.credentials(user, "finish");
      await ui.wait("setup-error");
      await ui.wait("resume");
      assert.ok(!await ui.visible("invitation"), "After a lost registration reply offer sign-in first");
      await ui.blocked();
      await ui.rows(2, 1);
    }, { reopen: true });
    counts(2, 1);
    assert.deepEqual(attempts("/register").map(call => call.status), [201, 201]);
    assert.equal(attempts("/enrollment").length, 1);
    await visit(false, async ui => {
      await ui.enter("continue");
      await ui.credentials(other, "resume");
      await ui.wait("setup-error");
      await ui.blocked();
      await ui.rows(2, 1);
      drop("/enrollment");
      await ui.credentials(user, "resume");
      await ui.wait("setup-error");
      assert.equal(attempts("/enrollment").length, 2, "Wrong login blocked same-page retry");
      await ui.blocked();
      inspect(await ui.rows(2, 1), user, api, "pending", false, secrets);
    });
    counts(2, 2);
    committed(user);
    let before;
    await visit(true, async ui => {
      await ui.network(false);
      await ui.connection("Instance reachable", true);
      await ui.enter("continue");
      await ui.credentials(user, "resume");
      await ui.expect("access", "Full history");
      const expired = sql(`UPDATE mood.sessions SET expires_at = clock_timestamp()
        WHERE account_id = '${user.root[4]}' AND expires_at > clock_timestamp() RETURNING 1`);
      assert.match(expired, /^1(?:\n1)*$/, "Expected a live session before expiry");
      before = await ui.save(user, 2);
      await ui.enter("lock");
      await ui.expect("access", "History locked");
      assert.ok(!await ui.visible("count") && !await ui.visible("entries"));
      assert.ok(same(before, await ui.rows(2, 2)), "Lock changed local data");
    });
    await checkReopening({
      visit: (offline, run) => visit(offline, run, { reopen: true }),
      stop, restore, user, other, before, attempts,
      saved: inspect(before, user, api, "active", true, secrets),
      control: inspect(before, other, api, "active", true, secrets),
    });
    assert.equal(sql("SELECT count(*) FROM mood.revisions"), "0");
    await visit(false, async ui => {
      await ui.firstDevice();
      await ui.fill("invitation", user.code);
      await ui.enter("begin");
      await ui.wait("setup-error");
      assert.equal(attempts("/registration-scope").at(-1)?.status, 400);
      assert.ok(!await ui.visible("download"));
      await ui.blocked();
      await ui.rows(0, 0);
    }, { directory: join(temp, "replay") });
    assert.deepEqual(attempts("/enrollment").map(call => call.status), [200, 200, 200]);
    assert.equal(attempts("/register").length, 2);
    counts(2, 2);
    committed(user);
    committed(other);
    // Suspend a fresh browser after its activation write succeeds but before
    // the transaction reports completion. Keep the account reachable offline.
    await visit(false, async ui => {
      const paused = account("Paused");
      await ui.verify(paused, await ui.challenge(paused), true);
      await ui.evaluate(`const put = IDBObjectStore.prototype.put;
        IDBObjectStore.prototype.put = function (...args) {
          const request = put.apply(this, args);
          if (this.name === "vaults") {
            IDBObjectStore.prototype.put = put;
            request.addEventListener("success", () => {
              const now = Date.now;
              Date.now = () => now() + 301000;
              document.dispatchEvent(new Event("visibilitychange"));
              Date.now = now;
            });
          }
          return request;
        }; void 0`);
      await ui.credentials(paused, "finish");
      await ui.until(() => ui.evaluate('!!document.querySelector("#setup:enabled, #first-device:enabled, #lock")'),
        "Missing activation interruption");
      await ui.blocked();
      inspect(await ui.rows(1, 0), paused, api, "active", false, secrets);
      assert.ok(await ui.visible("unlock"), "A lock during activation lost the local account");
      await ui.network(true);
      await ui.fill("passphrase", paused.passphrase);
      await ui.enter("unlock");
      await ui.today();
      await ui.expect("count", "0 pending");
      committed(paused);
    }, { directory: join(temp, "paused") });
    counts(3, 3);
    const client = (directory, offline, run, blocked) => inBrowser(directory, origin, offline,
      (evaluate, network, page) => run({ evaluate, page }),
      { pin, blocked, readySelector: "#preparation[data-ready]", observe: data => { diagnostics += data; } });
    const phone = join(temp, "phone");
    const audit = {
      remember(...values) { remember(...values); secrets.push(...values); },
      local(...values) { local(...values); secrets.push(...values); },
    };
    const reopen = await client(profile, false, desktop => client(phone, false, applicant =>
      pairDevices(desktop, applicant, sql("SELECT code FROM mood.issue_invitation()", "mood_admin"),
        { other, drop, sql, storage, ...audit,
          async replacement(account) {
            const { identity: { enrollment }, document } = await createIdentity(instance, account);
            return { fields: [...enrollment.root, enrollment.signature, enrollment.package, enrollment.proof],
              fingerprint: document.fingerprint };
          } })));
    await client(phone, true, reopen);
    // Inspect the original desktop queue after a process restart as well.
    await client(profile, true, async ({ evaluate }) => {
      const rows = await evaluate(`(${storage})()`);
      for (const name of ["vaults", "records", "attempts"])
        assert.ok(rows[name].some(row => same(row, otherRows[name][0])), "Other account changed during pairing");
    });
    for (const offline of [true, false]) {
      // Start each independent journey with its own sign-in rate window.
      await restore();
      const mobile = join(temp, "mobile-" + offline);
      await homeSync({
        desktop: run => client(profile, false, run),
        phone: (phase, run) => client(phase === "unapproved" ? mobile + "-fresh" : mobile,
          phase === "upload" || phase === "restart" || (phase === "capture" && offline), run,
          phase === "capture" && !offline ? [api + "/*"] : []),
        // inBrowser already waited for the child process to exit.
        quit() {},
        invitation: () => sql("SELECT code FROM mood.issue_invitation()", "mood_admin"),
        expire(id) {
          assert.match(sql(`UPDATE mood.sessions SET expires_at = clock_timestamp()
            WHERE account_id = '${id}' AND expires_at > clock_timestamp() RETURNING 1`), /^1(?:\n1)*$/);
        },
        committed: id => Number(sql(`SELECT count(*) FROM mood.revisions WHERE account_id = '${id}'`)),
        audit: {
          ...audit,
          logins: () => attempts("/login").length,
          expireApprovedPairing: offline ? undefined : id => {
            assert.equal(sql(`UPDATE mood.pairings SET expires_at = clock_timestamp()
              WHERE account_id = '${id}' AND approval IS NOT NULL AND configuration IS NOT NULL
                AND expires_at > clock_timestamp() RETURNING 1`), "1");
          },
          approvals: id => Number(sql(`SELECT count(*) FROM mood.pairings
            WHERE account_id = '${id}' AND approval IS NOT NULL`)),
        },
      }, offline);
    }
    for (const scenario of [indicators, interruptedHistory, interruptedUpload, interruptedSelection, quickCapture, dayCorrection,
      dailySignal, desktopFirst, phoneFirst, phonePrompt, desktopPrompt, phoneHandover, desktopHandover]) {
      await restore();
      await scenario({
        desktop: (run, offline = false) => client(profile, offline, run),
        phone: (phase, run) => client(join(temp, scenario.name), phase !== "first", run),
        quit() {}, // inBrowser waits for the child process to exit.
        invitation: () => sql("SELECT code FROM mood.issue_invitation()", "mood_admin"),
        committed: id => Number(sql(`SELECT count(*) FROM mood.revisions WHERE account_id = '${id}'`)),
        audit,
      });
    }
    assert.ok(secrets.every(value => !diagnostics.includes(value)), "Setup secret in diagnostics");
    console.log("First setup passed. Saved copies, local checks, offline restarts, lost replies, replay and two isolated queues.");
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}
