import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { snapshot } from "../postgres/sessions/backup.mjs";
import { checkIsolation } from "../postgres/sessions/isolation.mjs";
import { run } from "./docker.mjs";

export function backup({ database, sql, inspect }, docker = run) {
  const copy = snapshot({ database, docker, sql });
  inspect(copy.dump);
  return target => {
    assert.ok(["updated", "interrupted", "restored"].includes(target), "Expected a new rehearsal database");
    copy.restore(target);
  };
}

// No production migration is pending. Exercise transactional DDL on copies only.
export function migrate(sql, target) {
  assert.ok(target === "updated" || target === "interrupted", "Expected an update copy");
  const committed = target === "updated";
  const exists = "SELECT to_regclass('mood.rehearsal_delivery') IS NOT NULL;";
  // The interrupted psql connection ends after the in-transaction read, before COMMIT.
  const inside = sql(`BEGIN;
    CREATE INDEX rehearsal_delivery ON mood.delivery_messages (account_id, position);
    ${exists}
    ${committed ? "COMMIT;" : ""}`, "mood_migration", target);
  assert.equal(inside, "t", "Migration did not create its index");
  assert.equal(sql(exists, "mood_migration", target), committed ? "t" : "f", "Unexpected index persistence");
}

// Keep the worker probes on a separate loopback port, outside the home gateway.
export async function checkRestored({ database, builder, sdk, origin, sql, remember, inspect, user, other, invalid },
    docker = run) {
  assert.ok(/^[a-f0-9]{64}$/.test(invalid), "Missing pre-backup session");
  const service = "http://" + docker(["port", database, "8083/tcp"]);
  assert.match(service, /^http:\/\/127\.0\.0\.1:\d+$/);
  const container = docker(["run", "--rm", "-d", "--init", "--ulimit", "core=0", "--pull=never",
    "--network=container:" + database, "--volumes-from", builder + ":ro", "--workdir", "/out/probes",
    sdk, "dotnet", "Sessions.dll", "restored", origin]);
  const stop = () => docker(["stop", "-t", "2", container]);
  process.once("exit", stop); // run.mjs exits on interruption.
  async function request(path, handle, body) {
    const headers = { Origin: origin };
    if (handle) headers.Authorization = "Bearer " + handle;
    if (body) headers["Content-Type"] = "application/json";
    const response = await fetch(service + path, {
      method: body ? "POST" : "GET", headers, body: JSON.stringify(body),
      redirect: "error", signal: AbortSignal.timeout(20000),
    });
    assert.ok(response.headers.get("cache-control") === "no-store" && !response.headers.has("set-cookie"));
    return response;
  }
  async function login({ username, password }) {
    const response = await request("/login", "", { username, password });
    assert.equal(response.status, 200);
    const { handle } = await response.json();
    assert.ok(/^[a-f0-9]{64}$/.test(handle), "Invalid restored login");
    remember(handle);
    return handle;
  }
  try {
    for (let attempt = 0; ; ++attempt) {
      const response = await fetch(service + "/session", {
        headers: { Origin: origin }, redirect: "error", signal: AbortSignal.timeout(1000),
      }).catch(() => null);
      if (response?.status === 401) break;
      if (attempt === 59) throw Error("Restored session service unavailable");
      await delay(150);
    }
    assert.equal((await request("/session", invalid)).status, 401, "Expected rejection of the old session");
    await checkIsolation({
      request, sql: query => sql(query, "mood_migration", "restored"), invalid,
      alice: { accountId: user.account, handle: await login(user) },
      bob: { accountId: other.account, handle: await login(other) },
      retrySession: await login(user), phase: "on the restored home instance",
    });
    inspect(docker(["logs", container], null, true));
  } finally {
    stop();
    process.off("exit", stop);
  }
}
