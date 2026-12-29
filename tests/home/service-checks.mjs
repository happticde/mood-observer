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
  const post = { Origin: origin, "Content-Type": "application/json" };
  const enrollment = origin.startsWith("https:");
  const protectedPosts = ["/comparison", "/pairing-root", "/pairing", "/revision-challenge",
    "/revocations", "/relay", "/sync", "/revisions", "/devices"];
  for (const [status, headers, path = "/instance", method = "GET"] of [
    [403, {}], [403, { Origin: "https://other.invalid" }],
    [400, { Origin: origin, "X-Account-Id": "synthetic" }], [400, { Origin: origin }, "/instance?test"],
    [404, { Origin: origin }, "/login"], [405, { Origin: origin }, "/instance", "POST"],
    [enrollment ? 401 : 404, { Origin: origin }, "/session"],
    [enrollment ? 400 : 404, post, "/registration-scope", "POST"],
    [403, { ...post, Origin: "https://other.invalid" }, "/register", "POST"],
    [400, { ...post, Cookie: "synthetic=1" }, "/enrollment", "POST"],
    [404, post, "/logout", "POST"], [404, post, "/device-access", "POST"], [404, post, "/reset-code", "POST"],
    ...protectedPosts.map(path => [enrollment ? 401 : 404, post, path, "POST"]),
    [enrollment ? 400 : 404, post, "/qr", "POST"],
    ...["/comparison", "/qr"].flatMap(path => [
      [404, { Origin: origin }, path],
      [403, { ...post, Origin: "https://other.invalid" }, path, "POST"],
      [400, post, path + "?code=00000000", "POST"],
      [400, { ...post, "X-Account-Id": "synthetic" }, path, "POST"],
    ]),
  ]) {
    const body = method === "POST" ? "{}" : undefined;
    const reply = await fetch(service + path, { method, headers, body, redirect: "error" });
    assert.equal(reply.status, status);
    assert.ok(await reply.text() === "", "Expected an empty rejection response");
    if (status === 403) assert.ok(!reply.headers.has("access-control-allow-origin"));
  }
  console.log("Instance origin, route and response checks passed.");
}
