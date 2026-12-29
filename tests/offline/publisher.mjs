import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { stripTypeScriptTypes } from "node:module";
import { checkedArgon } from "../devices/argon.mjs";

const read = path => readFileSync(path, "utf8");
const hash = source => createHash("sha256").update(source);

export function createPublisher(bundle, api) {
  const service = new URL(api);
  if (service.protocol !== "https:" || service.origin !== api) throw Error("Expected an HTTPS origin");
  const assets = new Map([
    ["/", read("client/index.html")],
    ["/capture.css", read("client/capture.css")],
    ["/argon.js", checkedArgon(bundle)],
    ["/hpke.js", read("tests/interop/web/hpke.mjs")],
    ["/config.js", `export const api = ${JSON.stringify(api)};`],
    ["/start.js", `
      import { api } from "./config.js";
      import { start } from "./capture.js";
      import * as hpke from "./hpke.js";
      start(api, input => hashwasm.argon2id({ ...input, outputType: "binary" }), hpke,
        { zone: "Europe/Berlin", calendar: "zone-1" });
      window.fixture = true;`],
  ]);
  for (const name of ["session", "identity", "vault", "enrollment", "revision", "writer", "delivery",
    "exchange", "pairing", "device-access", "revocation", "recovery", "conflicts", "storage", "capture", "offline", "sync",
    "transfer", "envelope", "archive", "archive-history", "archive-store", "indicators", "daily-signal"])
    assets.set("/" + name + ".js", stripTypeScriptTypes(read("client/" + name + ".ts")));

  const policy = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; " +
    "worker-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; connect-src 'self' " + api;
  const worker = read("client/shell.js");
  const files = [...assets].map(([path, body]) => [path, "sha256-" + hash(body).digest("base64")]);
  const prefix = "mood-observer:shell:";
  const version = prefix + hash(JSON.stringify([files, worker, policy])).digest("hex");
  const script = `const shell = ${JSON.stringify({ prefix, version, files })};\n${worker}`;

  // Setup and worker probes are available only from the live test publisher.
  const server = createServer((req, res) => {
    const path = req.url;
    const body = path === "/shell.js" ? script :
      path === "/prepare/" ? read("tests/offline/prepare.html") :
      path === "/prepare.js" ? read("tests/offline/prepare.js") :
      path === "/probe.js" ? read("tests/offline/probe.js") : assets.get(path);
    if (req.method !== "GET" || body === undefined) return res.writeHead(404).end();
    const type = path.endsWith(".js") ? "text/javascript" : path.endsWith(".css") ? "text/css" : "text/html";
    res.writeHead(200, {
      "Content-Type": type + "; charset=utf-8",
      "Cache-Control": "no-store",
      "Content-Security-Policy": path === "/shell.js" ? "default-src 'none'; connect-src 'self'" : policy,
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
    }).end(body);
  });
  return { server, assets, version };
}
