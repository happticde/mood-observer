import assert from "node:assert/strict";
import test from "node:test";
import { publisher } from "./publisher.mjs";

test("the container serves only the host's published loopback address", () => {
  const api = "http://127.0.0.1:31000";
  const serve = publisher(api, "1".repeat(36), {
    port: "31001", html: "__HOME_ORIGIN__ __HOME_ID__",
  });
  function get(host) {
    const req = { headers: { host }, method: "GET", url: "/", socket: { localPort: 8081 } };
    return serve(req, { writeHead: status => ({ end: body => ({ status, body }) }) });
  }
  assert.equal(get("127.0.0.1:8081").status, 404);
  assert.equal(get("other.invalid:31001").status, 404);
  assert.deepEqual(get("127.0.0.1:31001"), { status: 200, body: api + " " + "1".repeat(36) });
});
