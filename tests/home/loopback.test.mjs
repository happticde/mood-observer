import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { transport, proxy } from "./loopback.mjs";

const origin = "http://127.0.0.1:31001";
const api = "https://127.0.0.1:31001";

test("the offline test page pins the loopback adapter alongside the app", () => {
  const page = transport(`<head><meta content="script-src 'self' 'sha256-app'"></head>`);
  const source = page.match(/<script>(.*)<\/script>/s)[1];
  const hash = createHash("sha256").update(source).digest("base64");
  assert.ok(page.includes(`script-src 'sha256-${hash}' 'self' 'sha256-app'`));
  const calls = [];
  const window = { fetch: (...args) => calls.push(args) };
  runInNewContext(source, { window, document: { documentElement: { dataset: { service: api } } } });
  window.fetch(api + "/instance");
  window.fetch(api + "/comparison", { method: "POST" });
  window.fetch("blob:" + origin + "/test");
  assert.deepEqual(calls, [["/api/instance", undefined], ["/api/comparison", { method: "POST" }],
    ["blob:" + origin + "/test", undefined]]);
});

test("only the fixture's own browser requests can reach the same-origin test proxy", () => {
  const forward = proxy(origin, api, "http://127.0.0.1:8080");
  const req = { method: "POST", url: "/api/comparison",
    headers: { host: new URL(origin).host, "sec-fetch-site": "same-origin", origin } };
  const res = { writeHead: status => ({ end: () => status }) };
  for (const headers of [{ host: "other.invalid" }, { origin: api }, { "sec-fetch-site": "cross-site" },
    { cookie: "test" }, { "x-account-id": "test" }])
    assert.equal(forward({ ...req, headers: { ...req.headers, ...headers } }, res), 403);
  for (const url of ["/api/comparison?test", "/api/../login", "/api//other.invalid"])
    assert.equal(forward({ ...req, url }, res), 403);
});
