# Home test instance · draft runbook

Use synthetic data on an authorized isolated test system only.
[A3 #70](https://github.com/happticde/mood-observer/issues/70) checks that
the client can reopen and recognize the same service under
[D-042](../product/product-decisions.md#private-use-and-development-practice)
and [D-045](../product/product-decisions.md#first-use-at-home-and-away).
[A4 #91](https://github.com/happticde/mood-observer/issues/91) automates
this check under [D-043](../product/product-decisions.md#private-use-and-development-practice).
Keep both listeners on `127.0.0.1`. Do not expose the home network.

## Set up and start

Run the [automated check](dev-env.md#desktop-and-android-together) with
an authorized physical phone. Docker runs Node.js for the build and the
test driver. Python controls the local browsers. The command handles
setup, the [shared steps](#check-both-devices-together) and cleanup.

Each run creates fresh PostgreSQL databases. Setup reads the
public identifier from `mood.registration_policy.instance_id`
and supplies it to the stateless ASP.NET Core service at startup.
The separate static publisher provides the client, expected identifier
and service address. The browser caches the client and checks the live
service response against that expectation.

### Manual rehearsal

For a guided check, use the [desktop prerequisites](dev-env.md#home-test-instance)
including host Node.js, a disposable desktop profile and the
[same phone setup](dev-env.md#desktop-and-android-together). Start the
runner from the repository root and keep it open.

```sh
sh tests/postgres/check-isolation.sh 18 --home --manual
```

In another terminal, use Android Debug Bridge (`adb`) to forward **both**
printed ports to the same numbers on the phone. Replace `PORT` with the
client port, then repeat with the service port.

```sh
adb reverse --no-rebind tcp:PORT tcp:PORT
```

If a port is occupied, leave the existing rule alone. Remove only rules
created for this run and restart with fresh ports.

## Check both devices together

Wait for both devices at each step. Use regular tabs without installation.
Only the manual rehearsal requires pressing Enter and removing rules by hand.
The automated run also [pairs the phone](dev-env.md#home-phone-pairing)
before shutdown in step 2. It checks the ordinary list after local unlock
while both hosts are down, before switching instances in step 3.

1. Open the same client root address on both devices. Check that the
   service address and expected identifier agree. Wait for **Instance
   reachable** and **Ready to reopen offline**.
2. Press Enter in the runner to stop both hosts. Fully quit the desktop
   test browser and force stop Chrome in the dedicated Android test profile.
   Reopen the same root address in each original profile. Expect
   **Service unavailable**. The expected identifier, service address and
   **Ready to reopen offline** must stay unchanged through every retry.
3. Press Enter to start a different instance at the same service address.
   Retry in both tabs. Each browser must make a fresh request and show
   **Unexpected instance**.
4. Press Enter to restore the original service. Retry twice in the same
   tabs. Each retry must make a fresh request and show **Instance
   reachable** for the original identifier on both devices.
5. Press Enter to finish. On exit or interruption, remove each forwarding
   rule created above with `adb reverse --remove tcp:PORT`. Verify removal
   with `adb reverse --list`. Clear only this test site's data.

Record the revision, browser, outcome at each step and cleanup separately
for desktop, emulator and physical Android in the current issue.
If cleanup fails, inspect `adb reverse --list` and `adb forward --list`
locally. Remove only rules known to belong to this run. Leave any
unverified step open. Keep identifiers, traffic and device details out
of reports.

USB and unencrypted loopback traffic simulate the home route. The public identifier can
detect a mix-up. It provides no proof of server authenticity. This run
cannot establish [deployment trust](../architecture/security-architecture.md#trust-and-deployment),
encrypted transport or continuous database availability. Manual HTTP
rehearsals expose only the probe. The automated test proxies account
requests through the temporary publisher. It checks desktop enrollment,
limited history and offline unlock. After the connection checks, the
automated run repeats [home sync with the desktop closed](dev-env.md#home-sync-with-the-desktop-closed)
with new accounts for both network conditions. Check the original day
and one entry on desktop after the phone quits. The manual connection
rehearsal cannot establish delivery or replace the owner's integrated trial.

## Backup, update, rollback and restore for D1

Rehearse [D1 #83](https://github.com/happticde/mood-observer/issues/83)
on disposable copies once the integrated service exists. The A3 runner
discards its databases on exit.

1. **Baseline.** Confirm one break. Leave a pending edit on its original
   device and a separate draft on another account. Check the limited
   reader's view. Pause sync and stop writers. Keep the profiles intact.
2. **Back up.** Retain the previous builds and configuration. Store the
   server's data protection keys separately. Follow the [restore fixture](../../tests/postgres/sessions/check.mjs)
   when running `pg_dump` with backup privileges. Exclude rows from
   `mood.sessions`, `mood.revision_challenges` and `mood.reset_challenges`.
   Protect the dump and verify it in a fresh database before updating.
3. **Update.** Apply pending migrations in order with the migration role on
   a copy. Start the new service with the runtime role. Check the instance,
   both clients and sync errors. Repeat on another copy and interrupt the
   update there. Keep failed copies isolated.
4. **Roll back and restore.** Stop the failed build. Restore the backup
   into an empty database with the original roles. Start the previous
   builds. Verify the same instance and durable data. Reject old sessions.
   Recheck [account isolation](../architecture/decisions/002-server-database.md#acceptance-evidence-for-v010)
   through the restored service, including background retries.
5. **Resume.** Compare both clients before syncing. The ordinary list must
   show the confirmed break once. Excluded content stays hidden and the
   other draft stays unchanged. A server backup cannot recover unsent edits
   or device keys. Keep the original device, sign in again and
   [recheck access](../architecture/security-architecture.md#recovery-and-continuity)
   before retrying sync twice. Verify each delivered edit appears once.

Record operator time, steps and sanitized failures. Correct and repeat
failed steps. [P1 #85](https://github.com/happticde/mood-observer/issues/85)
requires independent security assessment and separate owner decisions on
home operation and personal data. Publication remains with the owner.
