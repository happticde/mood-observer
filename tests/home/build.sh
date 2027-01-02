#!/bin/sh
# Send only build inputs to a disposable workspace. Return the static page on stdout.
set -eu
COPYFILE_DISABLE=1 tar -cf - \
    client/archive-history.ts client/archive-store.ts client/archive.ts client/conflicts.ts \
    client/daily-signal.ts client/delivery.ts client/device-access.ts client/enrollment.ts client/envelope.ts \
    client/exchange.ts client/identity.ts client/indicators.ts client/offline.ts client/pairing.ts client/recovery.ts \
    client/revision.ts client/revocation.ts client/session.ts client/storage.ts client/sync.ts \
    client/transfer.ts client/vault.ts client/writer.ts \
    client/home/argon.d.cts client/home/hpke.d.mts client/home/providers.ts \
    client/home/appearance.ts client/home/first-browser.ts client/home/phone.ts client/home/qr.ts client/home/probe.ts client/home/home.css \
    client/home/package.json client/home/package-lock.json client/home/tsconfig.json \
    client/home/vite.config.js client/home/src/app.html client/home/src/routes/+page.ts \
    client/home/src/routes/+page.svelte client/home/src/routes/FirstBrowser.svelte client/home/src/routes/FirstSetup.svelte \
    client/home/src/routes/AppHeader.svelte client/home/src/routes/Lake.svelte client/home/src/routes/IndicatorSettings.svelte \
    client/home/src/routes/DailySignal.svelte client/home/src/routes/LocalHistory.svelte client/home/src/routes/PhonePairing.svelte \
    client/home/src/routes/QrPairing.svelte client/home/src/routes/SyncSignIn.svelte \
    client/home/src/routes/Indicators.svelte client/home/qr-license.txt \
    tests/devices/argon.mjs tests/interop/web/hpke.mjs |
    docker run --rm -i --pull=never -w /build node:24-alpine sh -ec '
        tar -xf -
        # Replace the default build timestamp with a digest of the declared inputs.
        export HOME_BUILD_ID=$(find . -type f | sort | xargs sha256sum | sha256sum | cut -d " " -f 1)
        # Reuse the enrollment fixture and its pinned test provider.
        npm pack --ignore-scripts --silent hash-wasm@4.13.0 >&2
        tar -xzf hash-wasm-4.13.0.tgz package/LICENSE package/dist/argon2.umd.min.js
        node --input-type=module -e "import { checkedArgon } from \"./tests/devices/argon.mjs\";
            process.stdout.write(checkedArgon(\"package\"))" > client/home/argon.cjs
        cp tests/interop/web/hpke.mjs client/home/
        cd client/home
        npm ci --ignore-scripts --no-audit --no-fund >&2
        npm audit >&2
        npm run check >&2
        npm run build >&2
        cat build/index.html
        # Minification can strip comments. Keep the checked license with the offline copy.
        echo "<!-- hash-wasm 4.13.0"
        cat ../../package/LICENSE
        cat qr-license.txt
        echo "-->"
    '
