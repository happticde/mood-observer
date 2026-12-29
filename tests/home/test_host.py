"""Exercise setup and shutdown without Docker or real devices."""
from contextlib import contextmanager, nullcontext, redirect_stderr
from io import StringIO
from pathlib import Path
import re
import signal
import unittest
from unittest.mock import Mock, patch

import host


class HostTests(unittest.TestCase):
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
        device, driver = Mock(), Mock()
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
            driver.wait.assert_called_once()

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
                patch.object(host.bridge, "serve") as serve:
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
