#!/bin/sh
# Only prepare the disposable emulator on a fresh GitHub-hosted Linux runner.
set -eu
fail() { echo "$1" >&2; exit 1; }
[ "${RUNNER_ENVIRONMENT:-}" = github-hosted ] || fail "Use a GitHub-hosted runner for emulator setup."
export PATH="$ANDROID_HOME/platform-tools:$ANDROID_HOME/cmdline-tools/latest/bin:$PATH"
image='system-images;android-36;google_apis;x86_64'
sdkmanager --install emulator "$image"

# Give avdmanager and the emulator the same private directory even with XDG_CONFIG_HOME.
ANDROID_USER_HOME=$(mktemp -d "$RUNNER_TEMP/mood-android.XXXXXX")
export ANDROID_USER_HOME ANDROID_AVD_HOME="$ANDROID_USER_HOME/avd"
emulator=
check=
cleanup() {
    status=$?
    trap '' HUP INT TERM
    if [ -n "$check" ]; then
        kill -TERM "$check" 2>/dev/null || true
        wait "$check" || true
    fi
    if [ -n "$emulator" ]; then
        if ! kill -TERM "$emulator" 2>/dev/null || ! timeout 15 tail --pid="$emulator" -f /dev/null; then
            echo "Android emulator did not shut down normally." >&2
            kill -KILL "$emulator" 2>/dev/null || true
            status=1
        fi
        wait "$emulator" || true
    fi
    rm -rf "$ANDROID_USER_HOME" || status=1
    exit "$status"
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM

mkdir "$ANDROID_AVD_HOME"
echo no | avdmanager create avd --name mood --device 'Nexus 5X' --package "$image"
adb start-server >/dev/null 2>&1 || fail "Could not start Android Debug Bridge."
targets=$(adb devices)
[ -z "$(echo "$targets" | tail -n +2)" ] || fail "Expected an empty Android runner."
"$ANDROID_HOME/emulator/emulator" -avd mood -port 5554 -accel on -gpu swiftshader \
    -no-window -no-snapshot -no-boot-anim -no-audio >/dev/null 2>&1 &
emulator=$!

device() { timeout 15 adb -s emulator-5554 shell "$@" 2>/dev/null; }
timeout 240 adb -s emulator-5554 wait-for-device shell \
    'until [ "$(getprop sys.boot_completed)" = 1 ]; do sleep 1; done' >/dev/null 2>&1 ||
    fail "Android emulator did not boot in time."
[ "$(device getprop ro.boot.qemu)" = 1 ] && [ "$(device getprop ro.build.type)" = userdebug ] ||
    fail "Expected the Google APIs debug emulator."
device pm path com.android.chrome | grep -q '^package:' || fail "Chrome is missing from the Android image."
# Keep the emulator awake during the client and service builds.
device svc power stayon true >/dev/null
device input keyevent 82 >/dev/null
# Only this new debug image reads startup flags. Keep the physical test profile untouched.
device 'echo "_ --disable-fre --no-default-browser-check --no-first-run" > /data/local/tmp/chrome-command-line'
echo "Android 36 emulator ready. Checking Chrome in both browsers."

# Even if the runner has Node installed, the paired check must use Docker.
mkdir "$ANDROID_USER_HOME/bin"
for tool in node npm npx; do
    printf '%s\n' '#!/bin/sh' 'touch "$ANDROID_USER_HOME/host-node"' 'exit 43' > "$ANDROID_USER_HOME/bin/$tool"
    chmod +x "$ANDROID_USER_HOME/bin/$tool"
done
export PATH="$ANDROID_USER_HOME/bin:$PATH"
sh tests/postgres/check-isolation.sh 18 --home --emulator "$@" &
check=$!
result=0
wait "$check" || result=$?
check=
[ ! -e "$ANDROID_USER_HOME/host-node" ] || fail "The paired check attempted to run Node on the host."
exit "$result"
