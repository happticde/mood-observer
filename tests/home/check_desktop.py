"""Use the paired bridge with a disposable desktop profile and no phone."""
from contextlib import ExitStack
from pathlib import Path
import signal
import subprocess
from tempfile import TemporaryDirectory

import bridge
from host import Desktop


def check():
    driver = None
    interrupted = False

    def interrupt(*_):
        nonlocal interrupted
        if not interrupted and driver is not None:
            driver.terminate()  # Unblock the bridge without interrupting Chrome startup or cleanup.
        interrupted = True

    with ExitStack() as cleanup:
        for event in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
            previous = signal.signal(event, interrupt)
            cleanup.callback(signal.signal, event, previous)
        work = cleanup.enter_context(TemporaryDirectory(prefix="mood-desktop-"))
        desktop = Desktop(Path(work) / "profile")
        cleanup.callback(desktop.cleanup)
        exits = 0

        def action(name, arg):
            nonlocal exits
            if name == "desktop-launch" and not interrupted:
                return desktop.launch()
            if name == "desktop-exit":
                desktop.exited()
                exits += 1
                return
            raise RuntimeError("Unexpected desktop operation")

        def port(name):
            if name != "desktop":
                raise RuntimeError("Expected the desktop tunnel")
            return desktop.port

        with subprocess.Popen(["node", "tests/home/check-desktop.mjs"],
                              stdin=subprocess.PIPE, stdout=subprocess.PIPE) as driver:
            try:
                if interrupted:
                    driver.terminate()
                else:
                    bridge.serve(driver, action, port)
            except RuntimeError:
                if not interrupted:
                    raise
            finally:
                driver.stdin.close()
                driver.stdout.close()
                try:
                    driver.wait(timeout=15)
                except subprocess.TimeoutExpired:
                    driver.kill()
                    driver.wait()
                    raise
            if not interrupted and (driver.returncode or exits != 2):
                raise RuntimeError("Missing successful desktop visits or confirmed process exits")
    if interrupted:
        raise RuntimeError("Desktop shutdown check interrupted")
    if Path(work).exists():
        raise RuntimeError("Desktop test profile remains")
    print("Desktop shutdown passed. Lost tab, two clean exits, cold reopen and profile removal.")


if __name__ == "__main__":
    check()
