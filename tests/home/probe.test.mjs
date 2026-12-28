import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { probe } from "../../client/home/probe.ts";

const setup = { origin: "https://127.0.0.1:8123", instance: randomUUID() };

test("require a live, credential-free response from the configured instance on every visit", async () => {
  const expected = setup.instance;
  for (const [body, state] of [[randomUUID(), "Unexpected instance"], [expected, "Instance reachable"],
    [randomUUID(), "Unexpected instance"], [expected, "Instance reachable"]]) {
    let requests = 0;
    assert.equal(await probe(setup, async (url, options) => {
      ++requests;
      assert.equal(url, setup.origin + "/instance");
      assert.equal(options.cache, "no-store");
      assert.equal(options.credentials, "omit");
      assert.equal(options.redirect, "error");
      assert.ok(options.signal instanceof AbortSignal);
      return new Response(body);
    }), state);
    assert.equal(requests, 1);
    assert.equal(setup.instance, expected);
  }
});

test("a failed, malformed or interrupted check never confirms availability", async () => {
  for (const reply of [
    () => new Response(setup.instance, { status: 503 }),
    () => new Response(setup.instance, { status: 302 }),
    () => new Response(setup.instance, { headers: { "content-type": "text/html" } }),
    () => new Response(setup.instance + " extra"),
    () => new Response(""),
    () => { throw new TypeError("disconnected"); },
    () => new Response(new ReadableStream({ start(controller) { controller.error(Error("interrupted")); } })),
  ]) assert.equal(await probe(setup, reply), "Service unavailable");
});
