// Interaction model only. No account, enrollment, session or application data.
import { randomInt, randomUUID } from "node:crypto";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const render = promisify(execFile);

const stopped = { stage: "stopped" };
const day = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Berlin", dateStyle: "long" });

export function pairingExample(now) {
  const examples = new Map();
  return (action, tab, id) => {
    const time = now();
    for (const [key, example] of examples) {
      const newDay = !example.approved && example.day !== day.format(time);
      if (newDay || time >= example.until || (action === "invite" && example.desktop === tab))
        examples.delete(key);
    }
    if (action === "invite") {
      id = randomUUID();
      const until = time + 600_000;
      examples.set(id, { desktop: tab, until, stage: "invited", day: day.format(time) });
      return { id, stage: "invited", until };
    }
    const item = examples.get(id);
    if (!item) return stopped;
    const desktop = tab === item.desktop;
    if (action === "scan" && !desktop && !item.phone) {
      item.phone = tab;
      item.stage = "scanned";
    }
    if (!desktop && tab !== item.phone) return stopped;
    // Let the same tab repeat a step if its reply was lost.
    if (item.approved) {
      if (!desktop) item.stage = "paired";
    } else if (action === "cancel" || (action === "decline" && desktop)) {
      examples.delete(id);
      return stopped;
    } else if (action === "request" && !desktop) {
      item.stage = "review";
      // A shared display sample, never a proof of device identity.
      item.match ??= "Lake " + randomInt(1000, 10000);
    } else if (action === "approve" && desktop && item.stage === "review") {
      item.approved = true;
      item.stage = "sending";
      item.until = time + 600_000;
    } else if (action !== "poll" && !(action === "scan" && !desktop)) return stopped;
    const stage = desktop ? item.stage : ({ scanned: "password", review: "waiting" }[item.stage] ?? item.stage);
    return { stage, match: item.match, day: item.day };
  };
}

const files = new Map([
  ["/", ["pair.html", "text/html"]], ["/phone", ["pair.html", "text/html"]],
  ["/pair.js", ["pair.js", "text/javascript"]], ["/pair.css", ["pair.css", "text/css"]],
  ["/lake.svg", ["lake.svg", "image/svg+xml"]],
]);
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

export async function startPairing({ qr = false } = {}) {
  const step = pairingExample(Date.now);
  const server = createServer(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Content-Security-Policy", "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'; form-action 'none'; base-uri 'none'");
    const reject = () => res.writeHead(400).end();
    if (req.headers.host !== new URL(origin).host) return reject();
    const asset = files.get(req.url);
    if (asset && req.method === "GET") {
      const [name, type] = asset;
      return res.writeHead(200, { "Content-Type": type + "; charset=utf-8" })
        .end(readFileSync(new URL("../../prototype/" + name, import.meta.url)));
    }
    if (req.method !== "POST" || req.url !== "/example" || req.headers.origin !== origin ||
        req.headers["content-type"] !== "application/json") return reject();
    try {
      let body = "";
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 200) return reject();
      }
      const { action, tab, id } = JSON.parse(body);
      if (!uuid.test(tab) || (action !== "invite" && !uuid.test(id))) return reject();
      const view = step(action, tab, id);
      if (qr && action === "invite") {
        // A cold Swift module cache can take longer than a browser action.
        const job = render("swift", ["tests/prototype/qr.swift"], { encoding: "buffer", timeout: 90000 });
        job.child.stdin.end(origin + "/phone#" + view.id + "\n");
        view.png = (await job).stdout.toString("base64");
      }
      res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(view));
    } catch { reject(); }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = "http://127.0.0.1:" + server.address().port;
  return { origin, close: () => server[Symbol.asyncDispose]() };
}

if (import.meta.main) {
  const { origin } = await startPairing({ qr: process.argv.includes("--qr") });
  console.log(origin);
}
