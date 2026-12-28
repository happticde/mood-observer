#!/bin/sh
# Send only build inputs to a disposable workspace. Return the static page on stdout.
set -eu
cd client/home
COPYFILE_DISABLE=1 tar -cf - package.json package-lock.json tsconfig.json vite.config.js \
    home.css probe.ts src/app.html src/routes/+page.ts src/routes/+page.svelte |
    docker run --rm -i --pull=never -w /build node:24-alpine sh -ec '
        tar -xf -
        # Replace the default build timestamp with a digest of the declared inputs.
        export HOME_BUILD_ID=$(find . -type f | sort | xargs sha256sum | sha256sum | cut -d " " -f 1)
        npm ci --ignore-scripts --no-audit --no-fund >&2
        npm audit >&2
        npm run check >&2
        npm run build >&2
        cat build/index.html
    '
