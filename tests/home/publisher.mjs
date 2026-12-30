import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const read = file => readFileSync(file, "utf8");
const hash = body => createHash("sha256").update(body);

export function buildPage() {
  return execFileSync("sh", ["tests/home/build.sh"], {
    encoding: "utf8", stdio: ["ignore", "pipe", "inherit"],
  });
}

export function publisher(origin, instance, build = {}) {
  if (!/^https?:\/\/127\.0\.0\.1:\d+$/.test(origin) || !/^[0-9a-f-]{36}$/.test(instance))
    throw Error("Expected a loopback service and a public instance ID");
  const html = (build.html ?? buildPage()).replace("__HOME_ORIGIN__", origin).replace("__HOME_ID__", instance);
  // SvelteKit hashes its inline bundle. The response additionally limits connections to this run.
  const policy = "frame-ancestors 'none'; base-uri 'none'; form-action 'none'; connect-src 'self' " + origin;
  const worker = read("client/shell.js");
  const manifest = [["/", "sha256-" + hash(html).digest("base64")]];
  const prefix = "mood-observer:home:";
  const version = prefix + hash(JSON.stringify([manifest, worker, policy])).digest("hex");
  const shell = JSON.stringify({ prefix, version, files: manifest });
  const files = new Map([["/", html], ["/shell.js", "const shell = " + shell + ";\n" + worker]]);

  return (req, res) => {
    if (req.headers.host !== "127.0.0.1:" + (build.port ?? req.socket.localPort) ||
        req.method !== "GET" || !files.has(req.url))
      return res.writeHead(404).end();
    const type = req.url === "/" ? "text/html" : "text/javascript";
    return res.writeHead(200, {
      "Content-Type": type + "; charset=utf-8",
      "Cache-Control": "no-store",
      "Content-Security-Policy": req.url === "/shell.js" ? "default-src 'none'; connect-src 'self'" : policy,
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
    }).end(files.get(req.url));
  };
}
