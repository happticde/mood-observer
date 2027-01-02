import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { storage, toggleConnection, until } from "./controls.mjs";
import { enroll, screen } from "./phone-pairing.mjs";
import { entryViews, pairingViews } from "./appearance.mjs";

const random = () => randomBytes(24).toString("hex");
const berlin = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Berlin" });

export async function checkNetwork(ui, online) {
  await ui.connection("Service unavailable");
  await checkPublisher(ui, online);
}

export async function checkPublisher(ui, online) {
  // The emulator can still report navigator.onLine during a network
  // outage. The publisher serves this file outside the worker's cache
  // and outside the blocked service route in both browser adapters.
  const reachable = await ui.evaluate(`fetch("/shell.js", {
    cache: "no-store", credentials: "omit", redirect: "error", signal: AbortSignal.timeout(5000)
  }).then(response => {
    if (!response.ok) throw Error("Unexpected publisher response");
    return true;
  }, error => {
    if (error.name !== "TypeError") throw error;
    return false;
  })`);
  assert.equal(reachable, online, "Unexpected publisher reachability");
}

async function selectAccount(ui, user) {
  await ui.wait("unlock");
  await ui.denied();
  await ui.evaluate(`{ const selector = document.getElementById("account");
    selector.value = ${JSON.stringify(user.account)};
    selector.dispatchEvent(new Event("change", { bubbles: true })); void 0 }`);
}

export async function unlock(ui, user) {
  await selectAccount(ui, user);
  await ui.fill("passphrase", user.passphrase);
  await ui.enter("unlock");
  await ui.wait("count");
}

// A paired, unlocked browser should need only the account credentials.
export async function signIn(ui, user, action = "pair-local") {
  if (action) await ui.syncAction(action);
  await ui.wait("pair-name");
  assert.ok(await ui.evaluate(`document.querySelectorAll("input").length === 2 &&
    document.querySelectorAll('input[type="password"]').length === 1 &&
    document.querySelector('#pair-password[type="password"]')?.checkVisibility() &&
    !document.querySelector("#pair-secret, #passphrase, #qr-secret, #entries, #sync")`),
    "Sync sign-in must not prompt for the local password again");
  await ui.accessible("textbox", "Account username");
  await ui.accessible("textbox", "Account password");
  await ui.fill("pair-name", user.username);
  await ui.fill("pair-password", user.password);
  await ui.enter("pair-login");
}

export async function rows(ui, account) {
  const data = await ui.evaluate(`(${storage})(true)`);
  const own = entry => entry.key[2] === account;
  return { records: data.records.filter(own), attempts: data.attempts.filter(own),
    vaults: data.vaults.filter(entry => entry.key[1] === account) };
}

// Only retain status codes and counts in the test document. Withhold a
// successful response after the real service has committed the revision.
export async function observe(ui, loseReply = false, stall = false) {
  await ui.evaluate(`window.results = { logins: [], uploads: 0, downloads: 0 };
    window.fetch = (send => async (url, options) => {
      const response = await send(url, options);
      if (url.endsWith("/login")) results.logins.push(response.status);
      if (response.ok && url.endsWith("/revisions") && ++results.uploads === 1 && ${loseReply}) {
        if (${stall}) await new Promise(resolve => options.signal?.addEventListener("abort", resolve, { once: true }));
        throw Error("Lost confirmation");
      }
      if (response.ok && (url.endsWith("/sync") || url.endsWith("/relay"))) results.downloads++;
      return response;
    })(fetch); void 0`);
}

// Keep Today on the assigned Berlin day without advancing the session or idle clocks.
async function clock(ui, instant) {
  await ui.evaluate(`window.RealDate ??= Date; window.Date = class extends RealDate {
    constructor(...args) { super(...(args.length ? args : [${instant}])); }
  }; document.dispatchEvent(new Event("visibilitychange"))`);
}

async function list(ui, expected, pending, count = pending ? expected.length : 0) {
  await ui.expect("count", count + " pending");
  assert.equal(await ui.text("entry-count"), String(expected.length));
  assert.ok(await ui.evaluate(`(() => {
    const entries = [...document.querySelectorAll("#entries li")];
    const expected = ${JSON.stringify(expected)};
    return document.querySelector(".hero time")?.dateTime === expected[0].day &&
      document.documentElement.scrollWidth <= innerWidth && entries.length === expected.length &&
      entries.every((entry, index) => {
        const { id, at, time } = expected[index];
        const stamp = entry.querySelector("time"), state = entry.querySelector(".state");
        return entry.dataset.operation === id && entry.innerText.includes("Short break") &&
          stamp?.checkVisibility() && stamp.dateTime === at && stamp.innerText.includes(time) &&
          state?.checkVisibility() && state.innerText.includes("${pending ? "Pending sync" : "On home server"}") &&
          state.querySelector("svg")?.checkVisibility() && entry.querySelector(".undo:enabled")?.checkVisibility();
      });
  })()`), "Expected each original break on its assigned day, newest first, with its own status and undo");
}

async function syncTwice(ui, user, expected, operations) {
  for (let i = 0; i < 2; ++i) {
    const before = await ui.evaluate("results.downloads");
    await ui.syncMenu();
    await ui.accessible("button", "Sync now");
    await ui.enter("sync");
    await until(async () => await ui.evaluate(`results.downloads > ${before} &&
      document.getElementById("sync")?.disabled === false`), "Missing fresh sync");
    await ui.expect("save-result", "Home server confirmed");
    await list(ui, expected, false);
    const { records, attempts } = await rows(ui, user.account);
    const ids = records.map(row => row.key.at(-1));
    assert.ok(ids.length === operations.length && operations.every(id => ids.includes(id)) && !attempts.length,
      "Expected exactly the original operations and no pending write");
  }
}

// A rejected request must return no enrollment or account data. Check
// the response inside the disposable phone and return only status and size.
async function rejectQr(ui, kind, code, status, digest) {
  const body = { kind, code };
  if (kind === "scan") Object.assign(body, { phone: randomBytes(32).toString("hex"), fields: [digest] });
  if (kind === "open") {
    // Meet the message shape so this checks the sign-in requirement.
    body.fields = ["mood-observer", "1", "first-full", ...Array(15).fill("synthetic")];
    body.proof = "0".repeat(128);
  }
  const outcome = await ui.evaluate(`fetch(document.documentElement.dataset.service + "/qr", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(${JSON.stringify(body)}), credentials: "omit", cache: "no-store",
    redirect: "error", referrerPolicy: "no-referrer", signal: AbortSignal.timeout(5000)
  }).then(async reply => [reply.status, (await reply.text()).length])`);
  assert.deepEqual(outcome, [status, 0], "Expected rejection of QR " + kind);
}

async function invitePhone(left, user, root, audit, inspect = false) {
  await left.login(user, "pair-local");
  await left.wait("show-qr");
  assert.ok(!await left.visible("invite-code"), "Manual invitation should be optional");
  if (inspect) await pairingViews(left, "invite");
  await left.enter("show-qr");
  await left.wait("pair-qr");
  await qrStep(left, "Desktop · 1 of 4");
  if (inspect) await pairingViews(left, "scan");
  await left.wait("pair-link");
  const link = await left.evaluate('document.querySelector("a#pair-link")?.href');
  assert.ok(link?.startsWith(root) && /^#pair=[a-f0-9]{64}\.[a-f0-9]{64}$/.test(link.slice(root.length)),
    "Missing local scan link");
  const code = link.slice(root.length + "#pair=".length).split(".")[0];
  audit?.local(link);
  audit?.remember(code);
  return { link, code, digest: link.split(".").at(-1) };
}

async function qrStep(ui, label) {
  assert.ok(await ui.evaluate(`document.querySelector('.guided [aria-current="step"]')?.innerText.trim() ===
    ${JSON.stringify(label)} && !document.querySelector(".journal, #count, #sync-options")`),
    "Expected a separate pairing step for " + label);
}

// Follow the same-origin scan link in the phone browser. No camera or
// external scanner is involved. Keep the invitation out of diagnostics.
export async function pairByScan(left, right, user, passphrase, audit, newDocument,
    expectedIndicator, cancel = newDocument ? "desktop" : "interrupted") {
  const zone = user.zone ?? "Europe/Berlin";
  const day = new Intl.DateTimeFormat("sv-SE", { timeZone: zone }).format(Date.now());
  const root = await right.evaluate("location.origin + '/'");
  const snapshot = () => right.evaluate(`(${storage})(true).then(JSON.stringify)`);
  const before = await snapshot();
  let cancelled;
  if (audit && newDocument) {
    cancelled = await invitePhone(left, user, root, audit, true);
    await left.enter("cancel-qr");
    await selectAccount(left, user);
    await rejectQr(right, "scan", cancelled.code, 400, cancelled.digest);
  }
  const { link, code, digest } = await invitePhone(left, user, root, audit);
  assert.ok(cancelled?.code !== code, "Cancelled QR invitation reused");
  const logins = audit?.logins();
  if (audit) {
    await right.page("Emulation.setDeviceMetricsOverride",
      { width: 320, height: 640, deviceScaleFactor: 1, mobile: true });
    await rejectQr(right, "poll", code, 401);
    await rejectQr(right, "open", code, 401);
    await rejectQr(right, "unknown", code, 400);
  }
  async function navigate(url) {
    const navigation = await right.page("Page.navigate", { url });
    assert.ok(!navigation.errorText, "Scan navigation failed");
  }
  if (!newDocument || audit) {
    // A valid invitation paired with a different root must not create a vault.
    const wrongRoot = link.slice(0, -1) + (link.endsWith("0") ? "1" : "0");
    await navigate(newDocument ? wrongRoot : root + "#pair=invalid");
    await right.wait("pair-error");
    await right.accessible("alert");
    await right.denied();
    assert.ok(!await right.visible("qr-secret") && await right.evaluate("!location.hash"));
    assert.ok(before === await snapshot(), "Invalid scan changed existing accounts or pending edits");
    if (audit) assert.equal(audit.approvals(user.account), 0);
  }
  // Exercise both an initial page load and a scan in an already open app.
  if (newDocument) {
    await navigate("about:blank");
    await until(() => right.evaluate('location.href === "about:blank"'), "Could not leave the app");
  }
  await navigate(link);
  await right.wait("qr-secret");
  await qrStep(right, "Phone · 2 of 4");
  await right.accessible("textbox", "Local password");
  if (audit && newDocument) await pairingViews(right, "phone");
  await left.wait("qr-scanned");
  if (audit) await rejectQr(right, "scan", code, 400, digest);
  assert.ok(await right.evaluate(`location.href === location.origin + "/" &&
    document.querySelectorAll("input, textarea, select").length === 1 &&
    document.querySelector('input#qr-secret[type="password"]')?.checkVisibility() &&
    document.documentElement.scrollWidth <= innerWidth`), "Expected one local password and a clean address");
  await right.denied();
  await observe(right);
  if (audit && cancel === "interrupted") {
    // The phone can cancel while the desktop is unsure whether its offer arrived.
    await left.evaluate(`window.fetch = (send => async (url, options) => {
      const reply = await send(url, options);
      if (reply.ok && url.endsWith("/qr") && JSON.parse(options.body).kind === "offer") {
        window.fetch = send;
        throw Error("Lost offer reply");
      }
      return reply;
    })(fetch); void 0`);
  }
  await right.fill("qr-secret", passphrase);
  await right.enter("qr-join");
  const label = await right.text("qr-label");
  await qrStep(right, "Phone · 3 of 4");
  if (audit && cancel === "interrupted") {
    await left.wait("retry-qr");
    await right.enter("cancel-qr");
    await right.wait("unlock");
    await left.enter("retry-qr");
    await left.expect("pair-error", "Pairing stopped on the phone");
    await left.enter("stop-qr");
    await selectAccount(left, user);
    await right.denied();
    assert.equal(audit.approvals(user.account), 0);
    return pairByScan(left, right, user, passphrase, audit, false, expectedIndicator, "phone");
  }
  assert.ok(label.trim() && label === await left.text("qr-label"), "Expected matching phone and desktop labels");
  await qrStep(left, "Desktop · 4 of 4");
  const exposure = await left.text("exposure");
  assert.ok([day, zone, "midnight", "settings", "Earlier days stay private"]
    .every(part => exposure.includes(part)), "Missing scope of phone access");
  await left.accessible("textbox", "Local password for Mood Observer on this desktop");
  await left.accessible("button", "Decline");
  if (audit && newDocument) await pairingViews(left, "approval");
  if (audit) {
    const pending = await snapshot();
    await rejectQr(right, "scan", code, 400, digest);
    assert.ok(pending === await snapshot(), "A second scan changed the phone awaiting approval");
    if (cancel) {
      if (cancel === "desktop") {
        // A prepared approval that never reached the service must not
        // block a confirmed decline or the next scan on these profiles.
        await left.evaluate(`window.fetch = (send => (url, options) => {
          if (url.endsWith("/pairing") && JSON.parse(options.body).fields[2] === "pair-approve") {
            window.fetch = send;
            return Promise.reject(Error("Interrupted before approval"));
          }
          return send(url, options);
        })(fetch); document.getElementById("qr-match").click()`);
        await left.fill("approve-secret", user.passphrase);
        await left.enter("approve");
        await left.wait("pair-error");
        await right.denied();
        await left.enter("cancel-qr");
        await right.wait("pair-error");
        assert.ok(await right.evaluate(`!document.body.innerText.includes("Waiting for approval") &&
          document.body.innerText.includes("fresh QR code") && document.body.innerText.includes("Resume pairing")`),
          "Interrupted exchange must explain both fresh pairing and safe resume");
        await right.enter("stop-qr");
        await right.wait("unlock");
      } else if (cancel === "phone") {
        await right.enter("cancel-qr");
        await left.expect("pair-error", "Pairing stopped on the phone");
        await left.enter("stop-qr");
      } else {
        // The issuing tab lost its session before learning that this
        // request was retired. Its original local deadline is still ahead.
        await left.page("Page.reload");
        await left.wait("unlock");
        await right.enter("cancel-qr");
        await right.wait("unlock");
      }
      await selectAccount(left, user);
      await right.denied();
      assert.equal(audit.approvals(user.account), 0);
      return pairByScan(left, right, user, passphrase, audit, false, expectedIndicator, cancel === "phone" ? "closed" : null);
    }
  }
  await right.denied();
  assert.ok(!await right.visible("qr-secret") && await right.evaluate("document.documentElement.scrollWidth <= innerWidth"));
  await left.fill("approve-secret", passphrase);
  await left.wait("qr-match");
  await left.wait("approve");
  assert.ok(await left.evaluate(`document.querySelector('#qr-match[type="checkbox"]')?.checked === false &&
    document.getElementById("approve").disabled`), "Approval requires an explicit comparison");
  await left.evaluate('document.getElementById("qr-match").focus()');
  for (const type of ["keyDown", "keyUp"])
    await left.page("Input.dispatchKeyEvent", { type, key: " ", code: "Space", windowsVirtualKeyCode: 32, text: " " });
  await left.enter("approve");
  await left.expect("pair-error", "Approval unconfirmed. Check the local password for Mood Observer on this desktop.");
  await left.accessible("alert");
  await right.denied();
  if (audit) assert.equal(audit.approvals(user.account), 0, "Incorrect password approved a phone");
  assert.ok(await left.evaluate('document.getElementById("qr-match").checked'));
  await left.fill("approve-secret", user.passphrase);
  if (audit) await right.evaluate(`window.fetch = (send => async (url, options) => {
    const reply = await send(url, options);
    if (reply.ok && url.endsWith("/qr") && JSON.parse(options.body).kind === "finish") {
      window.fetch = send;
      throw Error("Lost activation reply");
    }
    return reply;
  })(fetch); void 0`);
  await left.enter("approve");
  const resume = !!audit?.expireApprovedPairing;
  if (audit) {
    await right.wait("retry-qr");
    await right.denied();
    assert.equal(audit.approvals(user.account), 1);
    if (resume) {
      // The QR deadline can precede the signed phone request's expiry.
      // Lose the in-memory scan after approval and resume from the vault.
      assert.equal(audit.logins(), logins, "Phone logged in during QR pairing");
      audit.expireApprovedPairing(user.account);
      await right.page("Page.reload");
      await selectAccount(right, user);
      await observe(right);
      await right.login({ ...user, passphrase }, "pair-local");
      await until(async () => await right.visible("configure") || await right.visible("pair-error"),
        "Missing authenticated resumption");
      assert.ok(await right.visible("configure"), "Expired QR blocked an already approved phone");
      assert.ok(await right.evaluate(`!document.querySelector("#fingerprint, #comparison") &&
        !document.body.innerText.includes("Without a camera") &&
        document.querySelector(".step h2").innerText === "Verify your settings"`),
        "An approved scan must resume at settings without another comparison");
      await right.denied();
      await right.enter("configure");
    } else {
      // The response must include this approval in the membership evidence.
      // Keep the signed approval and configuration themselves intact.
      await right.evaluate(`window.fetch = (send => async (url, options) => {
        const reply = await send(url, options);
        if (reply.ok && url.endsWith("/qr") && JSON.parse(options.body).kind === "finish") {
          window.fetch = send;
          const body = await reply.json();
          window.removedGrant = body.value.state.grants.length === 1;
          body.value.state.grants = [];
          return Response.json(body);
        }
        return reply;
      })(fetch); void 0`);
      await right.enter("retry-qr");
      await until(() => right.evaluate('window.removedGrant && !!document.querySelector("#retry-qr")'),
        "Missing membership evidence did not block activation");
      await right.denied();
      await right.enter("retry-qr");
    }
  }
  await right.expect("access", "Limited from " + day);
  if (!resume) await right.expect("save-result", "Phone paired");
  await left.expect("save-result", "Phone approved");
  await right.expect("count", "0 pending");
  await right.wait("history-gap");
  const configuration = await right.configuration();
  assert.ok(configuration.includes(expectedIndicator ?? "Short break") && configuration.includes(zone));
  if (!expectedIndicator) await right.wait("save");
  else {
    assert.ok(!await right.visible("save"), "Preset replaced personal settings");
    if (expectedIndicator !== "Short break") assert.ok(!configuration.includes("Short break"));
  }
  assert.ok(!await right.visible("entries"));
  if (resume) await right.checkSync();
  else {
    await right.syncMenu();
    await right.expect("pair-local", "Sign in to sync");
    assert.ok(!await right.visible("sync"));
    await right.enter("close-sync");
  }
  assert.deepEqual(await right.evaluate("results.logins"), resume ? [200] : [], "Unexpected phone sign-in");
  if (audit) {
    assert.equal(audit.approvals(user.account), 1, "Expected exactly one approval");
    assert.equal(audit.logins(), logins + Number(resume), "Unexpected account login after issuing the scan link");
  }
  console.log(resume ? "QR approval resumed after expiry with one explicit phone sign-in." :
    "QR link pairing passed. One local password, desktop approval and limited access without phone login.");
}

export async function homeSync({ desktop, phone, quit, invitation, expire, committed, audit }, offline) {
  async function account(name) {
    return { username: name + (offline ? "Away" : "Online"), code: await invitation(),
      password: "Aa1!" + random(), passphrase: random() };
  }
  const user = await account("Writer"), other = await account("Draft");
  const applicant = { ...user, passphrase: random() };
  audit?.local(applicant.passphrase);
  const saved = [];
  let draft, pending;
  async function isolated(ui) {
    assert.ok(JSON.stringify(await rows(ui, other.account)) === JSON.stringify(draft), "Other account changed");
    assert.equal(await committed(other.account), 0);
  }
  await desktop(async tab => phone("first", async mobile => {
    const left = screen(tab), right = screen(mobile);
    await enroll(right, other, audit);
    await right.enter("save");
    await right.expect("count", "1 pending");
    draft = await rows(right, other.account);
    assert.ok(draft.attempts.length === 1 && draft.records.length === 1 && draft.vaults.length === 1);
    await right.enter("lock");
    await enroll(left, user, audit);
    applicant.account = user.account;
    if (audit && offline) {
      const root = await right.evaluate("location.origin + '/'");
      const invitation = await invitePhone(left, user, root, audit);
      await expire(user.account);
      await rejectQr(right, "scan", invitation.code, 401, invitation.digest);
      await left.page("Page.reload");
      await selectAccount(left, user);
      await isolated(right);
    }
    await pairByScan(left, right, user, applicant.passphrase, audit, offline);
    // Cover a first sign-in directly after the scan as well as deferring it
    // until after a cold offline restart in the other network variant.
    if (offline) {
      await signIn(right, applicant);
      await right.checkSync();
      await right.expect("count", "0 pending");
    }
    await left.expect("count", "0 pending");
    assert.ok(!await left.visible("entries"));
    await isolated(right);
  }));
  await quit();
  await expire(user.account);

  // Pick the next Berlin midnight. UTC is still on the previous day.
  const day = berlin.format(Date.now() + 86400000);
  let midnight = Date.parse(day);
  while (berlin.format(midnight - 1) === day) midnight -= 3600000;
  await phone("capture", async tab => {
    const ui = screen(tab);
    await checkNetwork(ui, !offline);
    await clock(ui, midnight);
    await unlock(ui, applicant);
    await ui.expect("count", "0 pending");
    for (const minutes of [0, 15, 45]) {
      const instant = midnight + minutes * 60000;
      await clock(ui, instant);
      await ui.enter("save");
      await ui.expect("count", (saved.length + 1) + " pending");
      await ui.expect("save-result", "Short break saved locally.");
      pending = await rows(ui, user.account);
      const added = pending.records.map(row => row.key.at(-1)).filter(id => !saved.some(item => item.id === id));
      assert.ok(added.length === 1 && pending.attempts.length === saved.length + 1);
      const at = new Date(instant).toISOString();
      saved.unshift({ day, at, id: added[0], time: "00:" + String(minutes).padStart(2, "0") });
      audit?.local(at);
      assert.ok(!JSON.stringify(pending).includes(at), "Clear capture time in storage");
      await list(ui, saved, true);
    }
    await isolated(ui);
  });
  await quit();

  const operations = saved.map(item => item.id);
  const survivors = [saved[0], saved[2]];
  const noon = Date.parse(day + "T12:00:00Z");
  async function reopen(ui) {
    await checkNetwork(ui, false);
    await clock(ui, noon);
    await unlock(ui, applicant);
  }
  async function reconnect(ui) {
    await ui.page("Network.emulateNetworkConditions", {
      offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1,
    });
  }
  await phone("upload", async tab => {
    const ui = screen(tab);
    await reopen(ui);
    await list(ui, saved, true);
    if (audit && offline) await entryViews(ui, "pending");
    await reconnect(ui);
    await observe(ui, true, offline);
    await ui.syncMenu();
    await ui.accessible("button", "Sign in to sync");
    await ui.enter("pair-local");
    if (audit && offline) {
      await ui.wait("pair-name");
      await pairingViews(ui, "sign-in");
      await ui.fill("pair-name", applicant.username);
      await ui.fill("pair-password", applicant.password);
      await ui.enter("back-today");
      await list(ui, saved, true);
      assert.equal(await ui.evaluate("results.logins.length"), 0, "Cancellation submitted credentials");
      await ui.syncAction("pair-local");
      assert.ok(await ui.evaluate(`!document.querySelector("#pair-name").value &&
        !document.querySelector("#pair-password").value`), "Cancelled credentials retained");
      // Deliver a valid response only after the user manually locks the browser.
      await ui.evaluate(`window.fetch = (send => async (url, options) => {
        const reply = await send(url, options);
        if (url.endsWith("/pairing-root") && reply.ok) {
          window.fetch = send;
          await new Promise(resolve => window.releaseLogin = resolve);
        }
        return reply;
      })(fetch); void 0`);
      await signIn(ui, applicant, null);
      await until(() => ui.evaluate("!!window.releaseLogin"), "Missing sign-in reply");
      await ui.enter("cancel-pair");
      await ui.wait("unlock");
      await ui.evaluate("releaseLogin(); delete window.releaseLogin; void 0");
      await ui.denied();
      await unlock(ui, applicant);
      await list(ui, saved, true);
      assert.ok(JSON.stringify(await rows(ui, user.account)) === JSON.stringify(pending), "Lock changed the queue");
      await isolated(ui);
      await ui.syncAction("pair-local");
    }
    for (const [invalid, status] of [[{ ...applicant, password: random() }, 401], [other, 200]]) {
      await signIn(ui, invalid, null);
      await ui.wait("pair-error");
      await ui.accessible("alert");
      await ui.expect("access", "History hidden");
      assert.ok(await ui.evaluate('!document.querySelector("#save, #count, #entries, #configuration, #sync")'));
      assert.ok(await ui.evaluate(`!document.getElementById("pair-password").value &&
        !/local password/i.test(document.getElementById("pair-error").innerText)`));
      assert.equal(await ui.evaluate("results.logins.at(-1)"), status);
      assert.equal(await committed(user.account), 0);
      assert.ok(JSON.stringify(await rows(ui, user.account)) === JSON.stringify(pending), "Rejected login changed draft");
      await isolated(ui);
    }
    await signIn(ui, applicant, null);
    await ui.checkSync();
    await list(ui, saved, true);
    await ui.syncAction();
    if (offline) {
      await until(() => ui.evaluate("results.uploads === 1"), "Upload did not commit");
      await ui.enter("lock");
      await ui.wait("unlock");
      await ui.denied();
      await toggleConnection(ui.evaluate, true);
      assert.deepEqual(await ui.evaluate(`[document.getElementById("status").innerText,
        !document.getElementById("account").disabled]`), ["Instance reachable", true],
        "Check current reachability and release local unlock after interruption");
      await toggleConnection(ui.evaluate, false);
      await unlock(ui, applicant);
      await list(ui, saved, true);
      await signIn(ui, applicant);
      await ui.checkSync();
    } else {
      await ui.expect("setup-error", "Sync unconfirmed");
      await ui.accessible("alert");
    }
    await ui.connection("Instance reachable");
    assert.equal(await ui.evaluate("results.uploads"), 1);
    assert.equal(await committed(user.account), 1);
    await list(ui, saved, true);
    await isolated(ui);
    await syncTwice(ui, user, saved, operations);
    assert.equal(await ui.evaluate("results.uploads"), 4);
    assert.equal(await committed(user.account), 3);
    if (audit && offline) await entryViews(ui, "confirmed");
    await isolated(ui);
  });
  await quit();

  await desktop(async tab => {
    const ui = screen(tab);
    await clock(ui, noon);
    await unlock(ui, user);
    await ui.expect("count", "0 pending");
    assert.ok(!await ui.visible("entries"));
    await observe(ui);
    await signIn(ui, user);
    await ui.checkSync();
    await expire(user.account);
    if (audit) {
      // Even a valid login must match the history in this unlocked browser.
      await ui.evaluate(`window.fetch = (send => (url, options) => {
        if (url.endsWith("/pairing-root")) {
          window.fetch = send;
          return Promise.resolve(Response.json({ fingerprint: "0".repeat(64) }));
        }
        return send(url, options);
      })(fetch); void 0`);
      await signIn(ui, user, "reconnect");
      await ui.wait("pair-error");
      assert.ok(!await ui.visible("sync") && !await ui.visible("entries"));
      await ui.enter("cancel-pair");
      await ui.wait("unlock");
      await ui.denied();

      // The final sign-in response must not restore access after an idle lock.
      await unlock(ui, user);
      await ui.evaluate(`window.fetch = (send => async (url, options) => {
        const response = await send(url, options);
        if (url.endsWith("/pairing-root") && response.ok) {
          window.fetch = send;
          window.beforeIdle = Date.now;
          Date.now = () => beforeIdle() + 301000;
        }
        return response;
      })(fetch); void 0`);
      await signIn(ui, user);
      await ui.wait("unlock");
      await ui.denied();
      assert.ok(await ui.evaluate('!!window.beforeIdle && !document.querySelector("#sync, #pair-password")'));
      await ui.evaluate("Date.now = beforeIdle; delete window.beforeIdle; void 0");
      await unlock(ui, user);
      await signIn(ui, user);
      await ui.checkSync();
      await expire(user.account);
    }
    await signIn(ui, user, "reconnect");
    await ui.checkSync();
    await syncTwice(ui, user, saved, operations);
    assert.equal(await ui.evaluate("results.uploads"), 0);
    assert.equal(await committed(user.account), 3);

    // Choose the visible middle row. Its undo is pending, the two surviving events are confirmed.
    await ui.evaluate('document.querySelectorAll("#entries li")[1].querySelector(".undo").click()');
    await ui.expect("save-result", "Event undone locally.");
    await list(ui, survivors, false, 1);
    const { records, attempts } = await rows(ui, user.account);
    const undo = records.map(row => row.key.at(-1)).filter(id => !operations.includes(id));
    assert.ok(undo.length === 1 && attempts.length === 1);
    operations.push(undo[0]);
    await syncTwice(ui, user, survivors, operations);
    assert.equal(await committed(user.account), 4);
  });

  await phone("restart", async tab => {
    const ui = screen(tab);
    await reopen(ui);
    await list(ui, saved, false);
    await isolated(ui);
    await reconnect(ui);
    await observe(ui);
    await signIn(ui, applicant);
    await ui.checkSync();
    await syncTwice(ui, user, survivors, operations);
    assert.equal(await ui.evaluate("results.uploads"), 0);
    assert.equal(await committed(user.account), 4);
    await isolated(ui);
  });
  await quit();

  // Account sign-in succeeds on an empty profile but grants no access.
  await phone("unapproved", async tab => {
    const ui = screen(tab);
    await observe(ui);
    await ui.enter("continue");
    await ui.credentials({ ...user, passphrase: random() }, "resume");
    await ui.wait("setup-error");
    assert.deepEqual(await ui.evaluate("results.logins"), [200]);
    await ui.blocked();
    assert.ok(!await ui.visible("entries") && !await ui.visible("sync"));
    assert.equal((await rows(ui, user.account)).records.length, 0);
    assert.equal(await committed(user.account), 4);
  });
  await quit();
  console.log("Home sync passed (" + (offline ? "offline" : "online without home access") +
    "). Three breaks, cold restart, rejected sign-in, lost reply, middle undo, two syncs per device and isolated draft.");
}
