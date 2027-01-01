"""Own the paired test's host resources. Node runs only in Docker."""
from contextlib import contextmanager, ExitStack
import os
from pathlib import Path
import re
import signal
import subprocess
import sys
from tempfile import TemporaryDirectory
import time

import bridge
import phone


def docker(*args):
    try:
        return subprocess.check_output(["docker", *args], text=True, timeout=30,
                                       stderr=subprocess.DEVNULL).strip()
    except (OSError, subprocess.SubprocessError):
        raise RuntimeError(f"Fixture Docker {args[0]} failed") from None


def address(database, port):
    published = docker("port", database, f"{port}/tcp")
    if not re.fullmatch(r"127\.0\.0\.1:[0-9]+", published):
        raise RuntimeError("Expected a published loopback port")
    return "http://" + published


def delivery(database, action, account):
    # The driver may select an account, never an arbitrary query or database.
    if not isinstance(account, str) or not re.fullmatch(r"[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}", account):
        raise RuntimeError("Expected a test account")
    query = {
        "expire": "UPDATE mood.sessions SET expires_at = clock_timestamp() "
                  f"WHERE account_id = '{account}' AND expires_at > clock_timestamp() RETURNING 1",
        "committed": f"SELECT count(*) FROM mood.revisions WHERE account_id = '{account}'",
    }[action]
    result = docker("exec", database, "psql", "-XqAt", "-h", "/tmp", "-U", "mood_migration",
                    "-d", "first", "-c", query)
    if action == "committed":
        return int(result)
    if not result:
        raise RuntimeError("Expected a live session before expiry")


class Desktop:
    def __init__(self, profile):
        self.profile = profile
        self.child = None

    def launch(self):
        if self.child is not None:
            raise RuntimeError("Desktop Chrome still running")
        self.port = None
        active = self.profile / "DevToolsActivePort"
        active.unlink(missing_ok=True)
        chrome = os.environ.get("CHROME_BIN") or "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
        self.child = subprocess.Popen([
            chrome, "--headless=new", "--remote-debugging-port=0", f"--user-data-dir={self.profile}",
            "--no-first-run", "--no-default-browser-check", "--disable-background-networking",
            "--disable-sync", "--disable-extensions", "--disable-component-update", "about:blank",
        ], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
        for _ in range(150):
            if self.child.poll() is not None:
                break
            if active.exists():
                lines = active.read_text().splitlines()
                # Only the path crosses the bridge. The host owns the loopback port.
                if (len(lines) == 2 and re.fullmatch(r"[1-9][0-9]{0,4}", lines[0]) and int(lines[0]) <= 65535
                        and re.fullmatch(r"/devtools/browser/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}", lines[1])):
                    self.port = int(lines[0])
                    return lines[1]
            time.sleep(0.1)
        raise RuntimeError("Desktop Chrome did not start")

    def exited(self):
        if self.child is None:
            raise RuntimeError("No desktop Chrome process to verify")
        try:
            status = self.child.wait(timeout=10)
        except subprocess.TimeoutExpired:
            raise RuntimeError("Desktop Chrome exit timed out") from None
        if status != 0:
            raise RuntimeError(f"Desktop Chrome exited with status {status}")
        self.child = None

    def cleanup(self):
        if self.child and self.child.poll() is None:
            self.child.terminate()
            try:
                self.child.wait(timeout=10)
                print("Desktop Chrome terminated during cleanup.", file=sys.stderr)
            except subprocess.TimeoutExpired:
                self.child.kill()
                self.child.wait()
                raise RuntimeError("Desktop Chrome needed a forced shutdown") from None


def start_driver(network, html):
    # No Docker socket, browser profile or USB device is mounted.
    mounts = ["-v", f"{html}:/repo/index.html:ro"]
    sources = ["tests/postgres/sessions/android.mjs", "tests/offline/interrupt.mjs", "client/shell.js"]
    sources.extend("tests/home/" + name + ".mjs" for name in
                   ("paired", "together", "android", "bridge", "service-checks", "publisher",
                    "phone-pairing", "home-sync", "indicators", "quick-capture", "day-correction",
                    "daily-signal", "daily-prompt", "appearance", "prompt-handover", "controls", "loopback"))
    for path in sources:
        mounts.extend(["-v", f"{Path.cwd() / path}:/repo/{path}:ro"])
    return subprocess.Popen([
        "docker", "run", "--rm", "--init", "-i", "--pull=never", "--read-only",
        network, *mounts, "-w", "/repo", "node:24-alpine", "node", "tests/home/paired.mjs",
    ], stdin=subprocess.PIPE, stdout=subprocess.PIPE, start_new_session=True)


@contextmanager
def fixture_resources():
    with ExitStack() as cleanup:
        try:
            yield cleanup
        except (RuntimeError, OSError, subprocess.SubprocessError):
            # Run every callback and report cleanup separately from the original failure.
            try:
                cleanup.close()
            except RuntimeError as error:
                print(f"Fixture cleanup failed: {error}", file=sys.stderr)
            except (OSError, subprocess.SubprocessError):
                print("Fixture cleanup failed.", file=sys.stderr)
            else:
                print("Desktop profile and home service removed after failure.", file=sys.stderr)
            raise


def run(database, builder, sdk, mode, binding, suite="all"):
    # Check the job's original selection independently of the shell arguments.
    if os.environ.get("PAIRED_SUITE", suite) != suite:
        raise RuntimeError("Unexpected paired suite for this job")
    origin = address(database, 8081)
    api = origin.replace("http://", "https://")
    network = "--network=container:" + database
    service = driver = None
    interrupted = complete = opened = False

    def interrupt(*_):
        nonlocal interrupted
        if not interrupted and driver:
            driver.terminate()  # docker run forwards SIGTERM to the driver for tab cleanup
        interrupted = True

    def stop():
        nonlocal service
        if service:
            docker("stop", "-t", "2", service)
            service = None

    def identity(name):
        return docker("exec", database, "psql", "-XqAt", "-h", "/tmp", "-U", "mood_migration",
                      "-d", name, "-c", "SELECT instance_id FROM mood.registration_policy")

    for event in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
        signal.signal(event, interrupt)
    ids = {name: identity(name) for name in ("first", "second")}
    with fixture_resources() as cleanup:
        work = Path(cleanup.enter_context(TemporaryDirectory(prefix="mood-home-")))
        html = work / "index.html"
        with html.open("wb") as target:
            subprocess.run(["sh", "tests/home/build.sh"], check=True, stdout=target, timeout=240)
        if interrupted:
            raise RuntimeError("Two-device check interrupted during setup")
        device = cleanup.enter_context(phone.connect(mode, binding, origin))
        desktop = Desktop(work / "profile")
        cleanup.callback(desktop.cleanup)
        cleanup.callback(stop)

        def action(name, arg):
            nonlocal service, complete, opened
            if name == "setup":
                return dict(origin=origin, api=api, mode=mode, suite=suite, **ids)
            if name == "start" and arg in ids and not service:
                service = docker("run", "--rm", "-d", "--init", "--pull=never", network,
                                 "--volumes-from", builder + ":ro", "-w", "/out", sdk,
                                 "dotnet", "Home.dll", api, ids[arg], arg)
            elif name == "invitation" and service:
                return docker("exec", database, "psql", "-XqAt", "-h", "/tmp", "-U", "mood_admin",
                              "-d", "first", "-c", "SELECT code FROM mood.issue_invitation()")
            elif name in ("expire", "committed") and service:
                return delivery(database, name, arg)
            elif name == "stop" and service:
                stop()
            elif name == "desktop-launch":
                return desktop.launch()
            elif name == "desktop-exit":
                try:
                    desktop.exited()
                except RuntimeError as error:
                    # The bridge sends only a generic failure to the driver.
                    print(error, file=sys.stderr)
                    raise
            elif name == "android-launch":
                device.launch()
            elif name == "android-open":
                opened = True
                device.open(arg)
            elif name == "android-quit":
                device.quit()
            elif name == "complete" and arg == suite and identity("first") == ids["first"]:
                complete = True
            else:
                raise RuntimeError("Unexpected fixture operation")

        if interrupted:
            raise RuntimeError("Two-device check interrupted during device setup")
        driver = start_driver(network, html)

        def close_driver():
            driver.stdin.close()
            driver.stdout.close()
            try:
                driver.wait(timeout=15)
            except subprocess.TimeoutExpired:
                driver.terminate()
                driver.wait(timeout=15)
                raise RuntimeError("Browser container did not exit cleanly") from None

        try:
            if interrupted:
                driver.terminate()
                raise RuntimeError("Two-device check interrupted during driver startup")
            bridge.serve(driver, action, lambda name: desktop.port if name == "desktop" else device.port)
        except BaseException:
            # Preserve a bridge failure even if the driver also stalls during shutdown.
            cleanup.callback(close_driver)
            if opened:
                print("Driver lost. Verify Android test tab and site data cleanup.", file=sys.stderr)
            raise
        close_driver()
        if interrupted or driver.returncode or not complete or desktop.child is not None:
            raise RuntimeError("Two-device check interrupted or incomplete")
    print("Desktop profile, Android test mappings and home service removed.")


if __name__ == "__main__":
    try:
        run(*sys.argv[1:])
    except RuntimeError as error:
        sys.exit(str(error))
    except (OSError, subprocess.SubprocessError):
        sys.exit("Home fixture process failed. Check Docker, Python and Chrome.")
