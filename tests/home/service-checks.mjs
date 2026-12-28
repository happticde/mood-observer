import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";

export async function ready(service, origin, id) {
  for (let i = 0; i < 60; ++i) {
    const response = await fetch(service + "/instance", {
      headers: { Origin: origin }, redirect: "error", signal: AbortSignal.timeout(1000),
    }).catch(() => null);
    if (response?.ok) {
      assert.ok(await response.text() === id, "Service started with a different identity");
      assert.equal(response.headers.get("cache-control"), "no-store");
      assert.equal(response.headers.get("access-control-allow-origin"), origin);
      assert.ok(!response.headers.has("set-cookie") && !response.headers.has("access-control-allow-credentials"));
      return;
    }
    await delay(150);
  }
  throw Error("Home service did not start");
}

export async function boundaries(service, origin) {
  for (const [status, headers, path = "/instance", method = "GET"] of [
    [403, {}], [403, { Origin: "https://other.invalid" }],
    [400, { Origin: origin, "X-Account-Id": "synthetic" }], [400, { Origin: origin }, "/instance?test"],
    [404, { Origin: origin }, "/login"], [405, { Origin: origin }, "/instance", "POST"],
  ]) {
    const reply = await fetch(service + path, { method, headers, redirect: "error" });
    assert.equal(reply.status, status);
    assert.ok(await reply.text() === "", "Expected an empty rejection response");
    if (status === 403) assert.ok(!reply.headers.has("access-control-allow-origin"));
  }
  console.log("Instance origin, read-only route and response checks passed.");
}
