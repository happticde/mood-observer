import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { storage, until } from "./controls.mjs";
import { approvePhone, enroll, screen } from "./phone-pairing.mjs";

const random = () => randomBytes(24).toString("hex");
const berlin = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Berlin" });

export async function checkNetwork(ui, online) {
  await ui.expect("status", "Service unavailable");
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
  assert.equal(reachable, online, "Unexpected publisher reachability while the home service is unavailable");
}

async function unlock(ui, user) {
  await ui.wait("unlock");
  await ui.denied();
  await ui.evaluate(`{ const selector = document.getElementById("account");
    selector.value = ${JSON.stringify(user.account)};
    selector.dispatchEvent(new Event("change", { bubbles: true })); void 0 }`);
  await ui.fill("passphrase", user.passphrase);
  await ui.enter("unlock");
  await ui.wait("count");
}

async function rows(ui, account) {
  const data = await ui.evaluate(`(${storage})()`);
  const own = entry => entry.key[2] === account;
  return { records: data.records.filter(own), attempts: data.attempts.filter(own),
    vaults: data.vaults.filter(entry => entry.key[1] === account) };
}

// Only retain status codes and counts in the test document. Withhold a
// successful response after the real service has committed the revision.
async function observe(ui, loseReply = false, stall = false) {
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

async function list(ui, saved, pending) {
  await ui.expect("count", (pending ? 1 : 0) + " pending");
  assert.ok(await ui.evaluate(`(() => {
    const entries = document.querySelectorAll("#entries li");
    const time = entries[0]?.querySelector("time");
    return entries.length === 1 && time?.checkVisibility() && time.dateTime === "${saved.at}" &&
      time.innerText.includes("${saved.day}") &&
      entries[0].innerText.includes("${pending ? "Pending sync" : "On home server"}") &&
      document.documentElement.scrollWidth <= innerWidth;
  })()`), "Expected one visible break on the original day with its current sync state");
}

async function syncTwice(ui, user, saved) {
  await ui.accessible("button", "Sync now");
  for (let i = 0; i < 2; ++i) {
    const before = await ui.evaluate("results.downloads");
    await ui.enter("sync");
    await until(async () => await ui.evaluate(`results.downloads > ${before} &&
      document.getElementById("sync")?.disabled === false`), "Missing fresh sync");
    await ui.expect("save-result", "Home server confirmed");
    await list(ui, saved, false);
    const { records, attempts } = await rows(ui, user.account);
    assert.ok(records.length === 1 && records[0].key.at(-1) === saved.id && !attempts.length,
      "Expected the original operation and no pending write");
  }
}

export async function homeSync({ desktop, phone, quit, invitation, expire, committed, audit }, offline) {
  async function account(name) {
    return { username: name + (offline ? "Away" : "Online"), code: await invitation(),
      password: "Aa1!" + random(), passphrase: random() };
  }
  const user = await account("Writer"), other = await account("Draft");
  const applicant = { ...user, passphrase: random() };
  audit?.local(applicant.passphrase);
  let draft, pending, saved;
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
    await approvePhone(left, right, user, applicant, berlin.format(Date.now()));
    await left.expect("count", "0 pending");
    assert.ok(!await left.visible("entries"));
    await isolated(right);
  }));
  await quit();
  await expire(user.account);

  await phone("capture", async tab => {
    const ui = screen(tab);
    await checkNetwork(ui, !offline);
    await unlock(ui, applicant);
    await ui.expect("count", "0 pending");
    // Pick the next Berlin midnight. UTC is still on the previous day.
    const day = berlin.format(Date.now() + 86400000);
    let at = Date.parse(day);
    while (berlin.format(at - 1) === day) at -= 3600000;
    await ui.evaluate(`window.RealDate = Date; window.Date = class extends RealDate {
      constructor(...args) { super(...(args.length ? args : [${at}])); }
    }; void 0`);
    await ui.enter("save");
    await ui.expect("save-result", "Short break saved locally.");
    await ui.evaluate("window.Date = RealDate; delete window.RealDate");
    pending = await rows(ui, user.account);
    assert.ok(pending.records.length === 1 && pending.attempts.length === 1);
    saved = { day, at: new Date(at).toISOString(), id: pending.records[0].key.at(-1) };
    audit?.local(saved.at);
    assert.ok(!JSON.stringify(pending).includes(saved.at), "Clear capture time in storage");
    await list(ui, saved, true);
    await isolated(ui);
  });
  await quit();

  await phone("restart", async tab => {
    const ui = screen(tab);
    await checkNetwork(ui, false);
    await unlock(ui, applicant);
    await list(ui, saved, true);
    await ui.page("Network.emulateNetworkConditions", {
      offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1,
    });
    await observe(ui, true, offline);
    await ui.accessible("button", "Sign in to sync");
    for (const [invalid, status] of [[{ ...applicant, password: random() }, 401], [other, 200]]) {
      await ui.login(invalid, "pair-local");
      await ui.wait("pair-error");
      await ui.accessible("alert");
      await ui.denied();
      assert.equal(await ui.evaluate("results.logins.at(-1)"), status);
      assert.equal(await committed(user.account), 0);
      assert.ok(JSON.stringify(await rows(ui, user.account)) === JSON.stringify(pending), "Rejected login changed draft");
      await isolated(ui);
      await ui.enter("cancel-pair");
      await unlock(ui, applicant);
      await list(ui, saved, true);
    }
    await ui.login(applicant, "pair-local");
    await ui.enter("sync");
    if (offline) {
      await until(() => ui.evaluate("results.uploads === 1"), "Upload did not commit");
      await ui.enter("lock");
      await ui.wait("unlock");
      await ui.denied();
      assert.deepEqual(await ui.evaluate(`[document.getElementById("status").innerText,
        !document.getElementById("account").disabled]`), ["Instance reachable", true],
        "Check current reachability and release local unlock after interruption");
      await unlock(ui, applicant);
      await list(ui, saved, true);
      await ui.login(applicant, "pair-local");
      await ui.wait("sync");
    } else {
      await ui.expect("setup-error", "Sync unconfirmed");
      await ui.accessible("alert");
    }
    await ui.expect("status", "Instance reachable");
    assert.equal(await ui.evaluate("results.uploads"), 1);
    assert.equal(await committed(user.account), 1);
    await list(ui, saved, true);
    await isolated(ui);
    await syncTwice(ui, user, saved);
    assert.equal(await ui.evaluate("results.uploads"), 2);
    assert.equal(await committed(user.account), 1);
    await isolated(ui);
  });
  await quit();

  await desktop(async tab => {
    const ui = screen(tab);
    await unlock(ui, user);
    await ui.expect("count", "0 pending");
    assert.ok(!await ui.visible("entries"));
    await observe(ui);
    await ui.login(user, "pair-local");
    await ui.wait("sync");
    await syncTwice(ui, user, saved);
    assert.equal(await ui.evaluate("results.uploads"), 0);
    assert.equal(await committed(user.account), 1);
  });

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
    assert.equal(await committed(user.account), 1);
  });
  await quit();
  console.log("Home sync passed (" + (offline ? "offline" : "online without home access") +
    "). Cold restart, rejected sign-in, lost reply, two retries, one desktop break and isolated drafts.");
}
