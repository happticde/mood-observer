import * as vault from "./vault.mjs";
import * as transfer from "./transfer.mjs";

await navigator.serviceWorker.register("/sw.js");
await navigator.serviceWorker.ready;
window.fixture = { vault, transfer };
