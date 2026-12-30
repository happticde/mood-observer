import { spawnSync } from "node:child_process";

export function run(args, input, logs = false, execute = spawnSync) {
  // The combined synthetic rows now exceed the default 1 MiB. Match
  // the bounded output size of the PostgreSQL session fixture.
  const result = execute("docker", args, { input, encoding: "utf8", timeout: 30000, maxBuffer: 8 * 1024 * 1024 });
  // Keep the query, returned rows and logs private, including on failure.
  if (result.error || result.status !== 0) {
    const reason = result.error?.code ?? result.signal ?? result.status;
    throw Error(`Home fixture Docker command failed: ${args[0]} (${reason})`);
  }
  return logs ? result.stdout + result.stderr : result.stdout.trim();
}
