"""Host-side Android Debug Bridge operations for the two-browser rehearsal."""
from contextlib import contextmanager, ExitStack
from hashlib import sha256
import os
import re
import subprocess
import sys


CHROME = "com.android.chrome"


def _adb(*args):
    try:
        result = subprocess.run(
            [os.environ.get("ADB") or "adb", *args], check=True, timeout=15,
            stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
            start_new_session=True,
            encoding="utf-8", errors="replace",
        )
    except FileNotFoundError:
        raise RuntimeError("Set ADB to the Android Debug Bridge executable") from None
    except (OSError, subprocess.SubprocessError):
        # Never pass device identifiers, command arguments or raw output to the runner.
        operation = args[2] if args[0] == "-t" else args[0]
        raise RuntimeError(f"Android {operation} command failed or timed out") from None
    return result.stdout.strip()


def _target(mode):
    if mode not in ("android", "emulator"):
        raise RuntimeError("Expected android or emulator")
    rows = [line.split() for line in _adb("devices", "-l").splitlines()[1:] if line.strip()]
    if not rows:
        raise RuntimeError("No Android target connected")
    if len(rows) != 1:
        raise RuntimeError("Multiple Android targets. Connect only the test device")
    row = rows[0]
    if row[1:2] == ["unauthorized"]:
        raise RuntimeError("Android unauthorized. Authorize the test computer first")
    if row[1:2] != ["device"]:
        raise RuntimeError("Android offline or unavailable")
    if mode == "emulator" and not re.fullmatch(r"emulator-[0-9]+", row[0]):
        raise RuntimeError("Expected the test emulator")
    if mode == "android" and not any(field.startswith("usb:") for field in row[2:]):
        raise RuntimeError("Expected one USB test phone")
    for field in row[2:]:
        if re.fullmatch(r"transport_id:[0-9]+", field):
            return row[0], field.split(":")[1]
    raise RuntimeError("Update Android platform tools for transport selection")


class _Device:
    def __init__(self, mode, expected=None):
        self.serial, self.transport = _target(mode)
        self.user = self.command("shell", "am", "get-current-user")
        if not re.fullmatch("[0-9]+", self.user):
            raise RuntimeError("Expected an active Android test profile")
        binding = f"{mode}:{self.serial}:{self.transport}:{self.user}"
        self.key = sha256(binding.encode()).hexdigest()
        if expected is not None and self.key != expected:
            raise RuntimeError("Android target or profile changed during setup")
        virtual = (self.command("shell", "getprop", "ro.boot.qemu") or
                   self.command("shell", "getprop", "ro.kernel.qemu"))
        if (virtual == "1") != (mode == "emulator"):
            raise RuntimeError("Wrong Android target type")
        if mode == "android" and (
            "mWakefulness=Awake" not in self.command("shell", "dumpsys", "power")
            or not re.search(r"\bshowing=false\b", self.command("shell", "dumpsys", "window", "policy"))
        ):
            raise RuntimeError("Unlock the Android test phone and keep it awake")
        if not self.command("shell", "pm", "path", "--user", self.user, CHROME).startswith("package:"):
            raise RuntimeError("Chrome missing on Android")

    def command(self, *args):
        return _adb("-t", self.transport, *args)

    def _check_transport(self):
        if self.command("get-serialno") != self.serial:
            raise RuntimeError("Android target changed")

    def _chrome(self, action, *args):
        self._check_transport()
        if self.command("shell", "am", "get-current-user") != self.user:
            raise RuntimeError("Android profile changed")
        self.command("shell", "am", action, "--user", self.user, *args, CHROME)

    def launch(self):
        self._chrome("start", "-a", "android.intent.action.MAIN",
                     "-c", "android.intent.category.LAUNCHER", "-p")

    def open(self, url):
        root = self.origin + "/"
        fixture = r"[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}"
        if not isinstance(url, str) or not re.fullmatch(re.escape(root) + f"({fixture})?", url):
            raise RuntimeError("Expected the Android test root or setup page")
        self._chrome("start", "-a", "android.intent.action.VIEW", "-d", url, "-p")

    def quit(self):
        self._chrome("force-stop")
        if self.command("shell", "pidof com.android.chrome || true"):
            raise RuntimeError("Android Chrome still running")

    def remove(self, direction, source, destination):
        def lookup():
            for line in self.command(direction, "--list").splitlines():
                fields = line.split()
                if len(fields) == 3 and fields[1] == source:
                    # The forward list is global. Reverse rules belong to one transport.
                    if direction == "forward" and fields[0] != self.serial:
                        raise RuntimeError("Android forwarding owner changed during the test")
                    return fields[2]
            return None

        self._check_transport()
        if lookup() != destination:
            raise RuntimeError("Android forwarding changed during the test")
        self.command(direction, "--remove", source)
        if lookup() is not None:
            raise RuntimeError("Android test forwarding still present")


def preflight(mode):
    return _Device(mode).key


@contextmanager
def connect(mode, key, origin, api):
    device = _Device(mode, key)
    device.origin = origin
    with ExitStack() as cleanup:
        debug = "localabstract:chrome_devtools_remote"
        port = device.command("forward", "--no-rebind", "tcp:0", debug)
        if not re.fullmatch("[1-9][0-9]{0,4}", port) or int(port) > 65535:
            raise RuntimeError("Could not verify the new Android debugging port")
        device.port = int(port)
        cleanup.callback(device.remove, "forward", "tcp:" + port, debug)
        for address in (origin, api):
            match = re.fullmatch(r"http://127\.0\.0\.1:([1-9][0-9]{0,4})", address)
            if not match or int(match[1]) > 65535:
                raise RuntimeError("Expected an Android loopback test address")
            rule = "tcp:" + match[1]
            device.command("reverse", "--no-rebind", rule, rule)
            cleanup.callback(device.remove, "reverse", rule, rule)
        yield device


if __name__ == "__main__":
    try:
        print(preflight(sys.argv[1] if len(sys.argv) == 2 else ""))
    except RuntimeError as error:
        sys.exit(str(error))
