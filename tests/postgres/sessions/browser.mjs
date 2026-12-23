import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, generateKeyPairSync } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { request } from "node:http";
import { createServer } from "node:https";
import { stripTypeScriptTypes } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inBrowser } from "../../interop/chrome.mjs";

// Pin only this run's public key in the disposable browser profile.
function certificate() {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const key = privateKey.export({ type: "pkcs8", format: "pem" });
  const pin = createHash("sha256").update(publicKey.export({ type: "spki", format: "der" })).digest("base64");
  const cert = execFileSync("openssl", ["req", "-new", "-x509", "-key", "/dev/stdin", "-days", "1",
    "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost,IP:127.0.0.1"], { input: key });
  return { key, cert, pin };
}

export async function startBrowserFixture() {
  const client = stripTypeScriptTypes(readFileSync("client/session.ts", "utf8"));
  const { key, cert, pin } = certificate();
  const publisher = createServer({ key, cert }, (req, res) => {
    res.setHeader("Content-Security-Policy",
      "default-src 'none'; script-src 'self'; connect-src " + api + "; frame-ancestors 'none'; base-uri 'none'");
    if (req.url === "/") {
      res.writeHead(200, { "Content-Type": "text/html" }).end('<script type="module" src="/client.js"></script>');
    } else if (req.url === "/client.js") {
      res.writeHead(200, { "Content-Type": "text/javascript" })
        .end(client + "\nwindow.fixture = createSession; window.session = createSession(" + JSON.stringify(api) + ");");
    } else res.writeHead(404).end();
  });
  const proxy = createServer({ key, cert });
  const close = () => {
    for (const server of [proxy, publisher]) {
      server.close();
      server.closeAllConnections();
    }
  };
  await Promise.all([proxy, publisher].map(server => once(server.listen(0, "127.0.0.1"), "listening")))
    .catch(error => { close(); throw error; });
  const api = "https://127.0.0.1:" + proxy.address().port;
  const origin = "https://localhost:" + publisher.address().port;

  async function check({ service, alice, bob, expire, restart, remember }) {
    assert.match(service, /^http:\/\/127\.0\.0\.1:\d+$/);
    const secrets = [alice.password, bob.password];
    let diagnostics = "", redirect = false, redirects = 0, forwarded = false, rejected = false, unsafe = false;
    let previous, status;
    // Terminate HTTPS on loopback and forward only to the fixture's fixed instance.
    proxy.on("request", (req, res) => {
      const { method, url, headers } = req;
      if (url === "/trap") {
        forwarded = true;
        return res.writeHead(400).end();
      }
      if (!["/login", "/session", "/logout"].includes(url) || headers.cookie || headers.referer) {
        unsafe = true;
        return res.writeHead(400).end();
      }
      if (redirect && method !== "OPTIONS") {
        ++redirects;
        return res.writeHead(307, { "Access-Control-Allow-Origin": origin, Location: api + "/trap" }).end();
      }
      if (headers.authorization && url === "/session") {
        previous = headers.authorization.slice("Bearer ".length);
        secrets.push(previous);
        remember(previous);
      }
      const upstream = request(service + url, { method, headers }, response => {
        status = response.statusCode;
        if (headers.origin !== origin && method === "OPTIONS" && !response.headers["access-control-allow-origin"])
          rejected = true;
        if (response.headers["set-cookie"]) unsafe = true;
        diagnostics += JSON.stringify(response.headers);
        response.pipe(res.writeHead(status, response.headers));
      });
      upstream.on("error", () => res.writeHead(502).end());
      req.pipe(upstream);
    });

    const options = { pin, requireWorker: false, observe: data => { diagnostics += data; } };
    const signIn = user => `session.login(${JSON.stringify(user.username)}, ${JSON.stringify(user.password)})`;
    const profile = mkdtempSync(join(tmpdir(), "mood-sessions-"));
    async function clean(evaluate, page) {
      assert.ok(await evaluate(`(async () => !document.cookie && !localStorage.length && !sessionStorage.length &&
        !(await indexedDB.databases()).length && !(await caches.keys()).length)()`), "Browser storage changed");
      assert.equal((await page("Network.getCookies", { urls: [origin, api] })).cookies.length, 0);
    }
    try {
      const other = origin.replace("localhost", "127.0.0.1");
      await inBrowser(profile, other, false, async evaluate => {
        await assert.rejects(evaluate(signIn(alice)));
        assert.ok(rejected, "Expected a denied cross-origin preflight");
      }, options);
      await inBrowser(profile, origin, false, async (evaluate, setOffline, page) => {
        for (const invalid of [api.replace("https:", "http:"), api + "/path", api.replace("//", "//user@")])
          await assert.rejects(evaluate(`fixture(${JSON.stringify(invalid)}); true`));
        redirect = true;
        await assert.rejects(evaluate(signIn(alice)));
        redirect = false;
        await evaluate(signIn(alice));
        const account = async expected => {
          assert.ok(await evaluate("session.account()") === expected, "Unexpected browser account");
          await clean(evaluate, page);
        };
        await account(alice.accountId);
        redirect = true;
        await assert.rejects(evaluate("session.account()"));
        redirect = false;
        assert.ok(redirects === 2 && !forwarded, "Redirect followed or missing");
        await restart();
        await account(alice.accountId);
        await expire();
        await account(null);
        assert.equal(status, 401);
        await evaluate(signIn(alice));
        await account(alice.accountId);
        const old = previous;
        // A failed switch must hide Alice immediately and still rotate her session on retry.
        await assert.rejects(evaluate(signIn({ ...bob, password: alice.password })));
        assert.equal(status, 401);
        await account(null);
        await evaluate(signIn(bob));
        await account(bob.accountId);
        assert.ok(old && old !== previous, "Missing session rotation");
        const replay = handle => fetch(service + "/session", {
          headers: { Origin: origin, Authorization: "Bearer " + handle }, redirect: "error",
        }).then(response => response.status);
        assert.equal(await replay(old), 401);
        // The first logout never reaches the service. Only a retry can revoke this handle.
        await setOffline(true);
        await assert.rejects(evaluate("session.logout()"));
        await setOffline(false);
        await account(null);
        assert.equal(await replay(previous), 200);
        await evaluate("session.logout()");
        await account(null);
        assert.equal(await replay(previous), 401);
        await evaluate(signIn(alice));
        await account(alice.accountId);
      }, options);
      await inBrowser(profile, origin, false, async (evaluate, _, page) => {
        assert.ok(await evaluate("session.account()") === null, "Session survived browser restart");
        await clean(evaluate, page);
      }, options);
      assert.ok(!unsafe && secrets.every(value => !diagnostics.includes(value)), "Unexpected browser diagnostics");
    } finally {
      rmSync(profile, { recursive: true, force: true });
    }
    console.log("Separate HTTPS origins, rejected redirects, browser sessions and empty storage passed.");
  }
  return { origin, check, close };
}
