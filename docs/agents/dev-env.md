# Development and verification

Reviewing the specifications requires no running services.

Run from the repository root.

| Scope | Command or check |
| --- | --- |
| Branch and changed paths | `git status --short --branch --untracked-files=all` |
| Local changes | `git diff --check` and `git diff --cached --check` must exit successfully. Check new files after staging. |
| Task form | `ruby -ryaml -e 'YAML.safe_load(File.read(ARGV.fetch(0)))' .github/ISSUE_TEMPLATE/task.yml` checks syntax when Ruby is available. |
| Documentation | Verify relative links, heading anchors, unique decision and feature IDs, and feature dependencies. |

## Device availability experiment

Run `python3 tests/devices/check_key_state.py` with Python 3.9+ and the standard
library. Compare the output with the [six schedules](../architecture/key-state-options.md#local-experiment).
The model also checks alternating sync, withheld updates and rejection
of a previously superseded state. A separate membership check tests
concurrent revocations and approvals with synthetic accounts.
History checks use system time zone data for Berlin, Tokyo and New York.
They cover date corrections, queued edits and both serial orders of two
block requests. They do not test key distribution or database locking.

## Security protocol experiments

Use Python 3.9+ with the same time zone data as above. The Node.js check
uses only built-in modules and was run on v24.24.0.

| Command | Scope |
| --- | --- |
| `python3 tests/devices/check_content_access.py` | Synthetic permissions, delivery in either order, provisional results, preserved comparisons, calendar changes and repeated local times. |
| `python3 tests/devices/check_recovery_transition.py` | Total loss with a stale snapshot, proof scope, competing recoveries, replay after pairing and explicit import. |
| `node tests/devices/check_webcrypto.mjs` | Real encryption and signatures on synthetic bytes. Check wrong keys, changed header fields and [signature format](https://nodejs.org/docs/latest-v24.x/api/crypto.html#cryptoverifyalgorithm-data-key-signature-callback) across two interfaces in Node.js. |

The Python checks assume verified proofs and atomic updates. The Node.js
check uses simple test bytes instead of the [proposed encoding](../architecture/security-protocol.md#encoding-and-key-roles).
It does not exercise key distribution, browser storage, the server or
interoperability with another runtime.

## Browser and service experiment

Run `node tests/interop/run.mjs` from the repository root. Expect four
successful cold starts and the final line reporting one active break and
no pending operations. The persistence result is reported separately.
See the [observations and limits](../architecture/security-experiment.md).

Use the local tools tested on macOS with Apple silicon.

- Node.js 24, a C17 compiler named `cc` and OpenSSL with HPKE support.
  The default `OPENSSL_PREFIX` is `/opt/homebrew/opt/openssl`.
- Google Chrome at its standard macOS location. For Brave, run
  `CHROME_BIN="/Applications/Brave Browser.app/Contents/MacOS/Brave Browser" node tests/interop/run.mjs`.
- Docker running with a local `mcr.microsoft.com/dotnet/sdk:10.0-noble`
  image. The test disables pulls, mounts only the relay source directory
  read-only, builds inside a disposable container and publishes a random
  loopback port. No external package source is required.

The runner compiles a temporary OpenSSL peer, starts a loopback publisher
and launches headless browser processes with an isolated temporary profile.
It stops the publisher before the first restart. On completion it stops
the relay and removes its temporary files. Use synthetic data only.

## Device trust experiment

Run `node tests/trust/run.mjs` with the same Node.js, browser and Docker
setup as the [interop test](#browser-and-service-experiment). No compiler
or separate OpenSSL peer is needed. To repeat in Brave, run
`CHROME_BIN="/Applications/Brave Browser.app/Contents/MacOS/Brave Browser" node tests/trust/run.mjs`.

The runner starts an empty ASP.NET Core service on loopback. It creates
six temporary browser profiles and simulates comparing fingerprints and
consulting a saved document. Use synthetic data only. Expect five success
lines covering registration, limited pairing, recovery, a withheld
revocation and competing recoveries. The driver reorders signed changes
in the browsers. The service commits only one history. The runner
stops the service and removes the profiles on exit. These restarts require
the local publisher. See [coverage and limitations](../architecture/device-trust-experiment.md).

## Pooled account isolation

Run the [A1 integration test](../../tests/postgres/check-isolation.sh) from
the repository root with Docker running. Have the .NET 10 SDK image
`mcr.microsoft.com/dotnet/sdk:10.0-noble` and the matching
`postgres:17-alpine` or `postgres:18-alpine` image locally. The Release
build restores [Npgsql 11.0.0](https://www.nuget.org/packages/Npgsql/11.0.0)
from NuGet for the test host only.

```sh
sh tests/postgres/check-isolation.sh 17
sh tests/postgres/check-isolation.sh 18
```

Each run creates a disposable cluster on isolated loopback. Trust authentication
is confined to that cluster. No host port or existing database is used.
`mood_migration` applies the [first migration](../../server/migrations/001_account_operations.sql)
and independently reads all stored rows. The host connects as `mood_runtime`
with schema usage and table privileges for select, insert, update and delete.
It checks ownership, active row-level security, lack of role memberships and
the absence of administrative, bypass and truncate privileges.

Expect three “Account isolation passed” lines, after migration, rollback
and worker retry. The [in-process host](../../tests/postgres/isolation/Program.cs)
compares unfiltered responses for A, B, no account and A with synthetic
expectations. Both accounts use the same operation identifier. Check that
foreign updates and deletes affect zero rows and that inserts for another
account and ownership transfers fail. The worker interrupts a write, lets
other requests reuse the connection and retries the entire
[transaction](../../server/AccountTransaction.cs). A changed PostgreSQL
backend process or leaked account setting fails the run.

This covers synthetic principals and one table. Repeat with authenticated
browser sessions in [A3](../architecture/implementation-plan.md#a3).
Device revocation, lost responses and restoration of the complete schema
remain part of [release verification](../architecture/implementation-plan.md#final-acceptance).

## PostgreSQL isolation experiment

With Docker running and a local `postgres:18-alpine` or `postgres:17-alpine`
image, run `sh tests/postgres/check-rls.sh 18` or substitute `17`. The script
starts a disposable cluster without network access, host mounts or downloads.
Expect “Account isolation passed” for both the original and restored databases.
See [ADR-002](../architecture/decisions/002-server-database.md#initial-evidence)
for coverage and limits.

Use the [architecture checks](../architecture/overview.md#evidence-required-before-daily-use)
to plan further tests. Add verified build and test commands here as each
component becomes runnable.
