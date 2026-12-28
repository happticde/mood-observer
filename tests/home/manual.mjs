import { createInterface } from "node:readline/promises";

export async function operate({ origin, api, instance, stop, replace, restore },
  input = process.stdin, output = process.stdout) {
  const terminal = createInterface({ input, terminal: false });
  const lines = terminal[Symbol.asyncIterator]();
  async function wait(message) {
    output.write(message + "\n");
    if ((await lines.next()).done) throw Error("Manual check interrupted");
  }
  try {
    output.write(`Client ${origin}/ Service ${api} Expected instance ${instance}\n`);
    await wait("After both clients are ready, press Enter to stop both hosts.");
    await stop();
    await wait("Reopen both browsers cold. After checking unavailability, press Enter to start a different instance.");
    await replace();
    await wait("Retry on both. After checking the mismatch, press Enter to restore the original.");
    await restore();
    await wait("Retry twice on both. Press Enter to discard the test services.");
  } finally {
    terminal.close();
  }
}
