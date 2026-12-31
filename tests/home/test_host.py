"""Exercise setup and shutdown without Docker or real devices."""
from contextlib import contextmanager, nullcontext, redirect_stderr, redirect_stdout
from io import StringIO
from pathlib import Path
import re
import signal
import subprocess
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import Mock, patch

import check_desktop
import host


class DesktopTests(unittest.TestCase):
    def test_interrupted_probe_reaps_driver_and_browser_before_profile_removal(self):
        for event in (signal.SIGTERM, signal.SIGHUP):
            callbacks = {}
            driver = Mock(returncode=0)
            browser = Mock(**{"poll.return_value": None})

            def launch(desktop):
                desktop.profile.mkdir()
                desktop.child = browser
                browser.wait.side_effect = lambda **kwargs: self.assertTrue(desktop.profile.exists())

            def serve(process, action, port):
                action("desktop-launch", None)
                if event in callbacks:
                    callbacks[event](event, None)
                raise RuntimeError("Browser runner disconnected")

            with self.subTest(event=event), patch.object(signal, "signal", callbacks.__setitem__), \
                    patch.object(subprocess, "Popen", return_value=nullcontext(driver)), \
                    patch.object(host.Desktop, "launch", autospec=True, side_effect=launch) as start, \
                    patch.object(host.bridge, "serve", serve), redirect_stderr(StringIO()):
                with self.assertRaisesRegex(RuntimeError, "interrupted"):
                    check_desktop.check()
                driver.terminate.assert_called_once()
                driver.wait.assert_called_once()
                browser.terminate.assert_called_once()
                browser.wait.assert_called_once()
                self.assertFalse(start.call_args.args[0].profile.parent.exists())

    def test_launch_returns_only_the_fresh_browser_path(self):
        path = "/devtools/browser/00000000-0000-4000-8000-000000000001"
        for endpoint in (path, "ws://localhost" + path, path + "?other", "/devtools/page/123"):
            with self.subTest(valid=endpoint == path), TemporaryDirectory() as work, \
                    patch.object(host.subprocess, "Popen") as start, patch.object(host.time, "sleep"):
                active = Path(work) / "DevToolsActivePort"
                active.write_text("1234\n" + path)

                def launch(*args, **kwargs):
                    self.assertFalse(active.exists())
                    active.write_text("4321\n" + endpoint)
                    return Mock(**{"poll.return_value": None})

                start.side_effect = launch
                desktop = host.Desktop(Path(work))
                if endpoint == path:
                    self.assertEqual(desktop.launch(), path)
                    self.assertEqual(desktop.port, 4321)
                else:
                    with self.assertRaisesRegex(RuntimeError, "^Desktop Chrome did not start$"):
                        desktop.launch()

    def test_exit_must_be_clean_before_relaunch(self):
        desktop = host.Desktop(Path("unused"))
        desktop.child = Mock()
        desktop.child.wait.side_effect = [subprocess.TimeoutExpired("synthetic", 10), 17, 0]
        for message in ("timed out", "status 17"):
            with self.assertRaisesRegex(RuntimeError, message):
                desktop.exited()
            with self.assertRaisesRegex(RuntimeError, "still running"):
                desktop.launch()
        desktop.exited()
        self.assertIsNone(desktop.child)

    def test_forced_cleanup_is_a_failure(self):
        desktop = host.Desktop(Path("unused"))
        child = desktop.child = Mock(**{"poll.return_value": None})
        child.wait.side_effect = [subprocess.TimeoutExpired("synthetic", 10), -9]
        with self.assertRaisesRegex(RuntimeError, "forced shutdown"):
            desktop.cleanup()
        child.terminate.assert_called_once()
        child.kill.assert_called_once()
        self.assertEqual(child.wait.call_count, 2)


class HostTests(unittest.TestCase):
    def test_matrix_selection_cannot_be_lost_or_swapped_in_transit(self):
        with patch.dict(host.os.environ, PAIRED_SUITE="check-ins"), \
                patch.object(host, "address", side_effect=AssertionError("Reached setup")):
            for suite in ("capture", "all"):
                with self.assertRaisesRegex(RuntimeError, "suite"):
                    host.run("db", "builder", "sdk", "emulator", "test", suite)

    def test_bad_selectors_stop_before_device_or_docker_access(self):
        for args in [("--android", "capture"), ("--emulator", ""), ("--emulator", "other"),
                     ("--emulator", "capture", "check-ins")]:
            with self.subTest(args=args):
                result = subprocess.run(["/bin/sh", "tests/postgres/check-isolation.sh", "18", "--home", *args],
                                        env={"PATH": ""}, capture_output=True)
                self.assertEqual(result.returncode, 2)
                self.assertIn(b"suite", result.stderr)

    def test_host_requires_completion_of_the_requested_emulator_suite(self):
        for suite, reported in [("capture", "capture"), ("check-ins", "check-ins"),
                                ("capture", "check-ins"), ("check-ins", None)]:
            def serve(driver, action, port):
                self.assertEqual(action("setup", None)["suite"], suite)
                action("complete", reported)

            driver = Mock(returncode=0)
            with self.subTest(suite=suite, reported=reported), patch.dict(host.os.environ, PAIRED_SUITE=suite), \
                    redirect_stdout(StringIO()), redirect_stderr(StringIO()), patch.object(host, "address"), \
                    patch.object(host, "docker", return_value="fixture"), patch.object(host.signal, "signal"), \
                    patch.object(host.subprocess, "run"), patch.object(host.phone, "connect", return_value=nullcontext()), \
                    patch.object(host, "start_driver", return_value=driver), patch.object(host.bridge, "serve", serve):
                with nullcontext() if suite == reported else self.assertRaises(RuntimeError):
                    host.run("db", "builder", "sdk", "emulator", "test", suite)

    def test_driver_includes_the_paired_scenarios_read_only(self):
        with patch.object(host.subprocess, "Popen") as start:
            host.start_driver("--network=none", "sample.html")
        command = start.call_args.args[0]
        driver = Path("tests/home/together.mjs")
        for module in re.findall(r'from "(\./[^"]+\.mjs)"', driver.read_text()):
            source = driver.parent / module
            self.assertIn(f"{Path.cwd() / source}:/repo/{source}:ro", command)

    def test_delivery_checks_target_only_the_paired_fixture_account(self):
        account = "00000000-0000-4000-8000-000000000001"
        with patch.object(host, "docker", return_value="1") as docker:
            for name in ("expire", "committed"):
                with self.assertRaises(RuntimeError):
                    host.delivery("db", name, "wrong account")
            docker.assert_not_called()
            host.delivery("db", "expire", account)
            self.assertEqual(host.delivery("db", "committed", account), 1)
            for call in docker.call_args_list:
                self.assertEqual(call.args[-4:-1], ("-d", "first", "-c"))
                self.assertIn(f"WHERE account_id = '{account}'", call.args[-1])
            docker.return_value = ""
            with self.assertRaisesRegex(RuntimeError, "live session"):
                host.delivery("db", "expire", account)

    def test_driver_loss_reports_unverified_android_cleanup_and_stops_service(self):
        for stalled in (False, True):
            with self.subTest(stalled=stalled):
                self.check_driver_loss(stalled)

    def check_driver_loss(self, stalled):
        device, driver = Mock(), Mock()
        if stalled:
            driver.wait.side_effect = [subprocess.TimeoutExpired("synthetic", 15), -15]
        errors = StringIO()

        def disconnected(process, action, port):
            action("start", "first")
            action("android-open", "synthetic")
            raise RuntimeError("Browser runner disconnected")

        with patch.object(host, "address"), patch.object(host, "docker", return_value="fixture") as docker, \
                patch.object(host.signal, "signal"), patch.object(host.subprocess, "run"), \
                patch.object(host.phone, "connect", return_value=nullcontext(device)), \
                patch.object(host, "start_driver", return_value=driver), \
                patch.object(host.bridge, "serve", disconnected), redirect_stderr(errors):
            with self.assertRaisesRegex(RuntimeError, "disconnected"):
                host.run("db", "builder", "sdk", "android", "test")
            self.assertIn("Android test tab and site data", errors.getvalue())
            docker.assert_called_with("stop", "-t", "2", "fixture")
            if stalled:
                self.assertIn("Browser container did not exit cleanly", errors.getvalue())
                self.assertNotIn("removed", errors.getvalue())
                driver.terminate.assert_called_once()
            else:
                self.assertIn("Desktop profile and home service removed", errors.getvalue())
                driver.wait.assert_called_once()

    def test_missing_exit_cannot_complete_even_if_the_driver_reports_success(self):
        errors = StringIO()
        desktop = Mock()
        desktop.launch.return_value = "browser-path"
        desktop.exited.side_effect = RuntimeError("Desktop Chrome exit timed out")
        desktop.cleanup.side_effect = RuntimeError("Desktop Chrome needed a forced shutdown")

        def serve(driver, action, port):
            self.assertEqual(action("desktop-launch", None), "browser-path")
            with self.assertRaisesRegex(RuntimeError, "timed out"):
                action("desktop-exit", None)
            action("complete", "all")

        with patch.object(host, "address"), patch.object(host, "docker", return_value="fixture"), \
                patch.object(host.signal, "signal"), patch.object(host.subprocess, "run"), \
                patch.object(host.phone, "connect", return_value=nullcontext()), \
                patch.object(host, "Desktop", return_value=desktop), \
                patch.object(host, "start_driver", return_value=Mock(returncode=0)), \
                patch.object(host.bridge, "serve", serve), redirect_stderr(errors):
            with self.assertRaisesRegex(RuntimeError, "incomplete"):
                host.run("db", "builder", "sdk", "android", "test")
        self.assertIn("timed out", errors.getvalue())
        self.assertIn("forced shutdown", errors.getvalue())
        self.assertNotIn("removed", errors.getvalue())
        desktop.cleanup.assert_called_once()

    def test_interruption_during_setup_never_starts_either_browser(self):
        for phase in ("connect", "driver"):
            with self.subTest(phase=phase):
                self.check_interrupt(phase)

    def check_interrupt(self, phase):
        device, driver = Mock(), Mock()
        callbacks = {}

        @contextmanager
        def connect(*_):
            if phase == "connect":
                callbacks[signal.SIGTERM]()
            try:
                yield device
            finally:
                device.cleanup()

        def start(*_):
            if phase == "driver":
                callbacks[signal.SIGTERM]()
            return driver

        with patch.object(host, "address"), patch.object(host, "docker"), \
                patch.object(host.signal, "signal", callbacks.__setitem__), \
                patch.object(host.subprocess, "run"), patch.object(host.phone, "connect", connect), \
                patch.object(host, "start_driver", side_effect=start) as launch, \
                patch.object(host.bridge, "serve") as serve, redirect_stderr(StringIO()):
            with self.assertRaisesRegex(RuntimeError, "interrupted"):
                host.run("db", "builder", "sdk", "android", "test")
            serve.assert_not_called()
            device.cleanup.assert_called_once()
            if phase == "connect":
                launch.assert_not_called()
            else:
                driver.terminate.assert_called_once()
                driver.wait.assert_called_once()


if __name__ == "__main__":
    unittest.main()
