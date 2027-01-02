import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { controls, until } from "./controls.mjs";

const random = () => randomBytes(24).toString("hex");
const berlin = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Berlin" });

export function screen({ evaluate, page }) {
  const ui = controls(evaluate, page);
  async function text(id) {
    await ui.wait(id);
    return evaluate('document.getElementById("' + id + '").innerText');
  }
  async function configuration() {
    await ui.wait("configuration");
    const toggle = 'document.querySelector("#configuration summary").click()';
    await evaluate(toggle);
    const settings = await text("configuration");
    await evaluate(toggle);
    return settings;
  }
  async function syncMenu() {
    await ui.enter("sync-options");
    await ui.wait("sync-actions");
    assert.ok(await evaluate('document.querySelector("#sync-actions:modal")?.contains(document.activeElement)'),
      "Sync options must open with focus inside the dialog");
  }
  async function checkSync(id = "sync") {
    await syncMenu();
    await ui.wait(id);
    await ui.enter("close-sync");
    assert.ok(!await ui.visible(id), "Sync actions left on Today");
  }
  async function syncAction(id = "sync") {
    await syncMenu();
    await ui.enter(id);
    assert.ok(!await ui.visible("sync-actions"), "Sync dialog covers transfer feedback or lock");
  }
  async function allDays() {
    if (await evaluate('document.getElementById("all-days")?.ariaExpanded === "false"'))
      await ui.enter("all-days");
  }
  async function login(user, action, code) {
    if (await ui.visible("setup")) await ui.enter("setup");
    if (action === "pair-local" && await ui.visible("sync-options")) await syncAction(action);
    else await ui.enter(action);
    if (action === "join-phone") {
      await ui.blocked();
      await ui.enter("manual-join");
    }
    if (code) await ui.fill("pair-code", code);
    await ui.fill("pair-name", user.username);
    await ui.accessible("textbox", "Account password");
    await ui.accessible("textbox", "Local password");
    await ui.fill("pair-password", user.password);
    await ui.fill("pair-secret", user.passphrase);
    await ui.enter("pair-login");
  }
  async function denied() {
    await ui.expect("access", "History locked");
    for (const id of ["save", "count", "entries", "configuration"])
      assert.ok(!await ui.visible(id), "Unexpected access before verification");
  }
  return { ...ui, text, configuration, syncMenu, checkSync, syncAction, allDays, login, denied, evaluate, page };
}

// B1 verifies a real download separately. Read this disposable desktop's
// download in memory so the same journey also runs in the USB driver.
export async function enroll(ui, user, audit) {
  await ui.firstDevice();
  await ui.fill("invitation", user.code);
  await ui.enter("begin");
  await ui.wait("download");
  await ui.evaluate(`window.createURL = URL.createObjectURL;
    URL.createObjectURL = blob => {
      window.copy = blob.text().then(JSON.parse);
      return createURL(blob);
    };
    HTMLAnchorElement.prototype.click = () => {}; void 0`);
  await ui.enter("download");
  await ui.enter("kept");
  await ui.wait("account-part");
  await ui.evaluate(`{
    const zone = document.getElementById("setup-zone");
    zone.value = ${JSON.stringify(user.zone ?? "Europe/Berlin")};
    zone.dispatchEvent(new Event("change", { bubbles: true }));
  }`);
  for (const kind of ["account", "content"]) {
    const id = kind + "-part";
    const value = await ui.evaluate(`copy.then(doc => doc.${kind}Groups[document.getElementById("${id}").dataset.group])`);
    audit?.local(value);
    await ui.fill(id, value);
  }
  if (audit) {
    audit.local(...await ui.evaluate("copy.then(doc => [doc.accountCode, doc.contentKey])"));
    audit.remember(user.password, user.code);
    audit.local(user.passphrase, "Europe/Berlin", "Short break");
  }
  user.account = await ui.evaluate("copy.then(doc => doc.root[4])");
  await ui.evaluate("URL.createObjectURL = createURL; delete window.createURL; delete window.copy; delete HTMLAnchorElement.prototype.click");
  await ui.fill("passphrase", user.passphrase);
  await ui.enter("verify");
  await ui.credentials(user, "finish");
  await ui.expect("access", "Full history");
  await ui.today();
}

// Vary only capture time. Session challenges, comparison expiry and the
// approval clock use real time. Find midnight independently of UTC offset.
async function prepareBreaks(ui, day) {
  let midnight = Date.parse(day);
  while (berlin.format(midnight - 1) === day) midnight -= 3600000;
  assert.equal(berlin.format(midnight), day);
  for (const [index, at] of [midnight - 1, midnight].entries()) {
    await ui.evaluate(`window.RealDate = Date; window.Date = class extends RealDate {
      constructor(...args) { super(...(args.length ? args : [${at}])); }
    }; void 0`);
    await ui.enter("save");
    await ui.expect("count", (index + 1) + " pending");
    await ui.evaluate("window.Date = RealDate; delete window.RealDate");
  }
  return new Date(midnight).toISOString();
}

export async function approvePhone(left, right, user, applicant, day, audit) {
  await left.login(user, "pair-local");
  await left.enter("manual-pair");
  let invitation = await left.text("invite-code");
  assert.ok(!await left.visible("show-qr"), "Keep the camera-free exchange on its own step");
  if (audit) {
    audit.local(applicant.passphrase);
    await right.page("Emulation.setTimezoneOverride", { timezoneId: "Pacific/Honolulu" });
    await right.page("Emulation.setDeviceMetricsOverride",
      { width: 320, height: 640, deviceScaleFactor: 1, mobile: true });
    await right.login(audit.other, "join-phone", invitation);
    await right.wait("pair-error");
    assert.ok((await right.text("pair-error")).includes("unlock screen, then choose Setup & devices"),
      "Select a local account before opening Setup & devices");
    await right.denied();
    assert.equal((await right.evaluate(`(${audit.storage})()`)).vaults.length, 0);
    await right.enter("cancel-pair");
  }
  async function interrupt(ui, kind) {
    await ui.evaluate(`window.send = fetch;
      window.fetch = (url, options) => {
        if (options?.body?.includes('"${kind}"')) {
          window.fetch = send;
          return Promise.reject(Error("Interrupted before dispatch"));
        }
        return send(url, options);
      }; void 0`);
  }
  async function selectDesktop() {
    await left.wait("account");
    await left.evaluate(`document.getElementById("account").value = ${JSON.stringify(user.account)};
      document.getElementById("account").dispatchEvent(new Event("change", { bubbles: true }))`);
    await left.login(user, "pair-local");
  }
  const approve = async secret => {
    await left.fill("approve-secret", secret);
    await left.enter("approve");
  };
  const approvals = () => audit.sql("SELECT count(*) FROM mood.pairings WHERE approval IS NOT NULL");
  const wrong = group => (group[0] === "f" ? "0" : "f") + group.slice(1);
  async function compare(ui, group, id) {
    await ui.fill("comparison", group);
    await ui.enter(id);
  }

  async function exchange(interruptions) {
    await right.login(applicant, "join-phone", invitation);
    await right.wait("get-offer");
    await right.denied();
    if (interruptions) {
      await interrupt(left, "pair-offer");
      await left.enter("offer");
      await left.wait("pair-error");
      assert.ok(await left.evaluate(`!document.body.innerText.includes("Back to pairing options") &&
        !document.querySelector("#show-qr")`), "Do not switch to QR while a comparison is pending");
    } else if (audit) {
      // The service has replaced the expired request. A desktop restart
      // here must not look for a receipt under the retired phone identity.
      await left.enter("cancel-pair");
      await selectDesktop();
      await until(async () => await left.visible("manual-pair") || await left.visible("pair-error"), "Missing new invitation");
      assert.ok(!await left.visible("pair-error"), "Expired attempt still blocking the replacement phone");
      await left.enter("manual-pair");
      invitation = await left.text("invite-code");
      await right.enter("cancel-pair");
      await right.login(applicant, "join-phone", invitation);
      await right.wait("get-offer");
      await left.evaluate("Date.now = clock; void 0");
    }
    await left.enter("offer");
    const fingerprint = await left.text("fingerprint");
    await right.enter("get-offer");
    assert.ok(fingerprint === await right.text("fingerprint") && fingerprint.replace(/\s/g, "").length === 64);
    const exposure = await left.text("exposure");
    assert.ok([day, "midnight", "Europe/Berlin", "Earlier days stay private", "settings"]
      .every(part => exposure.includes(part)), "Missing camera-free history boundary");
    assert.ok(await right.evaluate("document.documentElement.scrollWidth <= innerWidth"), "Pairing overflows");
    await right.denied();
    const fromDesktop = fingerprint.slice(0, 8);
    await compare(right, wrong(fromDesktop), "answer");
    await right.wait("pair-error");
    if (audit) {
      await right.accessible("alert");
      await right.accessible("textbox", "First group on desktop");
      await left.accessible("button", "All groups match");
    }
    await right.denied();
    if (interruptions) await interrupt(right, "pair-answer");
    await compare(right, fromDesktop, "answer");
    if (interruptions) {
      await right.wait("pair-error");
      await right.enter("cancel-pair");
      await right.login(applicant, "pair-local");
    }
    await right.wait("configure");
    const fromPhone = (await right.text("fingerprint")).slice(-8);
    await right.enter("configure");
    await right.wait("pair-error");
    await right.denied();
    await compare(left, wrong(fromPhone), "confirm");
    await left.wait("pair-error");
    assert.ok(!await left.visible("approve"));
    await compare(left, fromPhone, "confirm");
    await left.wait("approve");
    await left.accessible("textbox", "Local password for Mood Observer on this desktop");
    await left.accessible("button", "Decline");
    assert.equal(await left.text("exposure"), exposure, "Access changed after comparison");
    return fingerprint;
  }

  if (audit) {
    // Let a locally signed, unsent approval expire. Only a fresh request
    // and a second comparison can now succeed.
    await right.evaluate("window.clock = Date.now; Date.now = () => clock() - 480000; void 0");
    const first = await exchange(true);
    await interrupt(left, "pair-approve");
    await approve(user.passphrase);
    await left.wait("pair-error");
    assert.equal(approvals(), "0");
    await left.enter("cancel-pair");
    await right.enter("cancel-pair");
    audit.sql("UPDATE mood.pairings SET expires_at = clock_timestamp()");
    await left.evaluate("window.clock = Date.now; Date.now = () => clock() + 180000; void 0");
    await right.evaluate("Date.now = () => clock() + 180000; void 0");
    await selectDesktop();
    await left.enter("manual-pair");
    invitation = await left.text("invite-code");
    assert.ok(first !== await exchange(false), "Renewal must replace the comparison");
    await right.evaluate("Date.now = clock; void 0");
    assert.equal(approvals(), "0");
    await approve(applicant.passphrase);
    await left.expect("pair-error", "Approval unconfirmed. Check the local password for Mood Observer on this desktop.");
    assert.equal(approvals(), "0");
    // A suspended page can miss the lock timer. Inspecting the grant
    // must not lead to another dispatch after the local deadline.
    await left.evaluate(`window.send = fetch;
      window.fetch = async (url, options) => {
        const reply = await send(url, options);
        if (options?.body?.includes('"pair-inspect"')) {
          window.fetch = send;
          Date.now = () => clock() + 301000;
        }
        return reply;
      }; void 0`);
    await approve(user.passphrase);
    await left.wait("unlock");
    assert.equal(approvals(), "0", "Approval outlived local unlock");
    await left.evaluate("Date.now = clock; void 0");
    await selectDesktop();
    await left.wait("approve");
    audit.drop("pair-approve");
    await approve(user.passphrase);
    await left.wait("pair-error");
    assert.equal(approvals(), "1");
    await right.enter("configure");
    await right.wait("pair-error");
    await right.denied();
    await left.page("Page.reload");
    await left.wait("account");
    await left.evaluate("window.clock = Date.now; Date.now = () => clock() + 960000; void 0");
    await selectDesktop();
    await left.wait("approve");
  } else await exchange(false);
  await approve(user.passphrase);
  await left.checkSync("send-history");
  await right.enter("configure");
  await right.expect("access", "Limited from " + day);
  await right.expect("count", "0 pending");
  await right.wait("history-gap");
  assert.ok((await right.configuration()).includes("Europe/Berlin"));
  assert.ok(!await right.visible("entries") && !await right.evaluate('document.body.innerText.includes("full access")'));
  return { invitation, interrupt, selectDesktop, approvals };
}

export async function pairDevices(desktop, phone, code, audit) {
  const left = screen(desktop), right = screen(phone);
  const user = { username: "Breaks", password: "Aa1!" + random(), passphrase: random(), code };
  const applicant = { ...user, passphrase: random() };
  const day = berlin.format(Date.now());
  await enroll(left, user, audit);
  const morning = await prepareBreaks(left, day);
  const { invitation, interrupt, selectDesktop, approvals } = await approvePhone(left, right, user, applicant, day, audit);
  await right.enter("save");
  await right.expect("count", "1 pending");
  await right.wait("history-gap");
  const saved = await right.evaluate('document.querySelector("#entries time").dateTime');
  async function list(ui) {
    await ui.expect("access", "Limited from " + day);
    await ui.expect("count", "1 pending");
    // Today's filter would also hide the unauthorized break just before midnight.
    await ui.allDays();
    assert.equal(await ui.evaluate('document.getElementById("all-days").ariaExpanded'), "true");
    await until(async () => {
      const entries = await ui.evaluate(`Array.from(document.querySelectorAll("#entries li"), li =>
        [li.querySelector("time").dateTime, li.querySelector(".state")?.innerText.trim()])`);
      return entries.length === 2 && entries.some(([at, state]) => at === morning && state === "On home server") &&
        entries.some(([at, state]) => at === saved && state === "Pending sync");
    }, "Expected only the earlier break today and the pending phone break");
    assert.ok(!await ui.visible("history-gap"));
  }
  if (audit) {
    await interrupt(left, "relay");
    await left.syncAction("send-history");
    await left.wait("setup-error");
    assert.equal(audit.sql("SELECT count(*) FROM mood.revisions"), "2");
    assert.ok((await left.text("count")).startsWith("0 pending"), "Stale queue after interrupted delivery");
    await right.expect("count", "1 pending");
    await right.wait("history-gap");
  }
  for (let i = 0; i < 2; ++i) {
    await left.syncAction("send-history");
    await left.expect("count", "0 pending");
    await left.expect("save-result", "History sent");
    await right.syncAction("receive-history");
    await right.expect("save-result", "History checked");
    await list(right);
  }
  if (audit) {
    assert.equal(audit.sql("SELECT count(*) FROM mood.pairings WHERE approval IS NOT NULL AND full_grant IS NULL"), "1");
    assert.equal(audit.sql("SELECT count(*) FROM mood.revisions"), "2");
    // Simulate a fresh history for the same account. Its real, independently
    // signed invitation must never reopen the old local grant as connected.
    const { fields, fingerprint } = await audit.replacement(user.account);
    for (const ui of [right, left]) {
      await ui.enter("lock");
      await ui.evaluate(`window.fetch = (original => (url, options) => {
          if (url.endsWith("/comparison")) return Promise.resolve(Response.json({ fields: ${JSON.stringify(fields)} }));
          if (url.endsWith("/pairing-root")) return Promise.resolve(Response.json({ fingerprint: ${JSON.stringify(fingerprint)} }));
          return original(url, options);
        })(fetch); void 0`);
    }
    async function rejected(ui, message) {
      await until(async () => await ui.visible("pair-error") || await ui.visible("entries"), "Missing history check");
      assert.ok(await ui.visible("pair-error"), message);
      await ui.denied();
    }
    await right.login(applicant, "join-phone", invitation);
    await rejected(right, "New invitation reused a different history");
    await right.enter("cancel-pair");
    await right.login(applicant, "pair-local");
    await rejected(right, "Phone resumed a different history");
    await selectDesktop();
    await rejected(left, "Desktop resumed a different history");
  }
  return async reopened => {
    const ui = screen(reopened);
    await ui.wait("unlock");
    await ui.denied();
    await ui.fill("passphrase", applicant.passphrase);
    await ui.enter("unlock");
    await list(ui);
    console.log("Limited phone pairing passed. Comparison, capture before history, midnight boundary, retries and restart.");
  };
}
