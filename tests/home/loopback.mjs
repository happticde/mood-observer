import { createHash } from "node:crypto";
import { request } from "node:http";

// Only the automated USB fixture substitutes transport. Keep the app's
// service identity, the original script hashes and the offline integrity check.
export function transport(html) {
  const adapter = `(() => {
    const api = document.documentElement.dataset.service;
    const send = window.fetch;
    window.fetch = (url, options) => send(
      typeof url === "string" && url.startsWith(api + "/") ? "/api" + url.slice(api.length) : url, options);
  })();`;
  const hash = createHash("sha256").update(adapter).digest("base64");
  return html.replace("script-src ", `script-src 'sha256-${hash}' `)
    .replace("</head>", `<script>${adapter}</script></head>`);
}

// The session service and database stay inside the disposable Docker network.
export function proxy(origin, api, service) {
  const host = new URL(origin).host;
  return (req, res) => {
    const { method, headers, url } = req;
    if (headers.host !== host || headers["sec-fetch-site"] !== "same-origin" ||
        (headers.origin && headers.origin !== origin) || headers.cookie || headers["x-account-id"] ||
        !["GET", "POST"].includes(method) || !/^\/api\/[a-z-]+$/.test(url))
      return res.writeHead(403).end();
    const forwarded = { origin: api };
    for (const key of ["authorization", "content-type", "content-length"])
      if (headers[key]) forwarded[key] = headers[key];
    const upstream = request(service + url.slice(4), { method, headers: forwarded }, response => {
      res.writeHead(response.statusCode, response.headers);
      response.pipe(res);
    });
    upstream.on("error", () => res.destroy());
    req.pipe(upstream);
  };
}
