import { once } from "node:events";
import { createServer } from "node:net";
import { createInterface } from "node:readline";

// stdout belongs exclusively to this protocol. Logs must go to stderr.
export function bridge() {
  const input = createInterface({ input: process.stdin });
  const calls = new Map(), peers = new Map();
  let sequence = 0, closed = false;

  function send(...frame) {
    if (!closed) process.stdout.write(JSON.stringify(frame) + "\n");
  }
  function disconnect() {
    if (closed) return;
    closed = true;
    for (const finish of calls.values()) finish("error");
    for (const peer of peers.values()) peer.destroy();
    input.close();
  }
  input.on("error", disconnect);
  process.stdout.on("error", disconnect);
  input.on("close", disconnect);
  input.on("line", line => {
    try {
      const [kind, id, value] = JSON.parse(line);
      if (kind === "data") peers.get(id)?.write(Buffer.from(value, "base64"));
      else if (kind === "end") peers.get(id)?.end();
      else if (kind === "result" || kind === "error") calls.get(id)?.(kind, value);
      else disconnect();
    } catch {
      disconnect();
    }
  });

  async function request(kind, ...args) {
    if (closed) throw Error("Host disconnected");
    const id = ++sequence;
    const { promise, resolve, reject } = Promise.withResolvers();
    const operation = kind === "done" ? "shutdown" : args[0];
    const timer = setTimeout(() => reject(Error("Host timed out: " + operation)), kind === "done" ? 5000 : 120000);
    calls.set(id, (status, value) => {
      if (status === "result") resolve(value);
      else reject(Error("Host operation failed: " + operation));
    });
    try {
      send(kind, id, ...args);
      return await promise;
    } finally {
      clearTimeout(timer);
      calls.delete(id);
    }
  }

  async function tunnel(name, run) {
    if (closed || !["desktop", "android"].includes(name)) throw Error("Unknown or closed browser tunnel");
    const active = new Set();
    await using server = createServer(peer => {
      const id = ++sequence;
      active.add(peer);
      peers.set(id, peer);
      send("open", id, name);
      peer.on("data", data => send("data", id, data.toString("base64")));
      peer.on("error", () => peer.destroy());
      peer.on("close", () => {
        active.delete(peer);
        peers.delete(id);
        send("end", id);
      });
    });
    await once(server.listen(0, "127.0.0.1"), "listening");
    try {
      return await run("http://127.0.0.1:" + server.address().port);
    } finally {
      for (const peer of active) peer.destroy();
    }
  }

  return {
    call: (name, arg = null) => request("call", name, arg),
    tunnel,
    async close() {
      try {
        await request("done");
      } finally {
        disconnect();
      }
    },
  };
}
