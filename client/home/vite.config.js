import adapter from "@sveltejs/adapter-static";
import { sveltekit } from "@sveltejs/kit/vite";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [sveltekit({
    adapter: adapter(),
    version: { name: process.env.HOME_BUILD_ID },
    output: { bundleStrategy: "inline" },
    csp: {
      mode: "hash",
      directives: {
        "default-src": ["none"],
        "script-src": ["self", "wasm-unsafe-eval"],
        "style-src": ["self"],
        "worker-src": ["self"],
        "connect-src": ["self", "https://127.0.0.1:*", "http://127.0.0.1:*"],
      },
    },
  })],
});
