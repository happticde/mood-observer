import adapter from "@sveltejs/adapter-static";
import { sveltekit } from "@sveltejs/kit/vite";
import { defineConfig } from "vite";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

// SvelteKit hashes its bundle. Also allow the exact pre-paint script in the page template.
const template = readFileSync(new URL("./src/app.html", import.meta.url), "utf8");
const appearance = template.match(/<script>([\s\S]*?)<\/script>/)[1];
const hash = createHash("sha256").update(appearance).digest("base64");

export default defineConfig({
  plugins: [sveltekit({
    adapter: adapter(),
    version: { name: process.env.HOME_BUILD_ID },
    output: { bundleStrategy: "inline" },
    csp: {
      mode: "hash",
      directives: {
        "default-src": ["none"],
        "script-src": ["self", "wasm-unsafe-eval", "sha256-" + hash],
        "style-src": ["self"],
        "worker-src": ["self"],
        "connect-src": ["self", "https://127.0.0.1:*", "http://127.0.0.1:*"],
      },
    },
  })],
});
