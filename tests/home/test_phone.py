"""Use only synthetic Android targets, profiles and port mappings."""
from pathlib import Path
import signal
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

import phone


SITE = "http://127.0.0.1:7101"
API = "http://127.0.0.1:7102"
USB = "synthetic device usb:1 transport_id:5"
EMULATOR = "emulator-5554 device transport_id:8"
OTHER = {"tcp:99": "tcp:88"}


class PhoneTests(unittest.TestCase):
    def setUp(self):
        self.row = USB
        self.user = "11"
        self.rules = {"forward": {}, "reverse": OTHER.copy()}
        self.actions = []
        self.blocked = None
        self.running = ""
        self.locked = False
        self.forward_owner = None
        mock = patch.object(phone, "_adb", self.adb)
        mock.start()
        self.addCleanup(mock.stop)

    def adb(self, *args):
        if args == ("devices", "-l"):
            return "List of devices attached\n" + self.row
        self.assertEqual(args[:2], ("-t", self.row.split("transport_id:")[-1]))
        op, *params = args[2:]
        if op == "get-serialno":
            return self.row.split()[0]
        if op == "shell":
            if params[:2] in (["am", "start"], ["am", "force-stop"]):
                self.actions.append(params)
                return ""
            return {
                "getprop ro.boot.qemu": "1" if self.row == EMULATOR else "0",
                "dumpsys power": "mWakefulness=Awake",
                "dumpsys window policy": "showing=true" if self.locked else "showing=false",
                "am get-current-user": self.user,
                "pm path --user 11 com.android.chrome": "package:test",
                "pidof com.android.chrome || true": self.running,
            }[" ".join(params)]
        rules = self.rules[op]
        if params == ["--list"]:
            name = (self.forward_owner or self.row.split()[0]) if op == "forward" else "UsbFfs"
            return "\n".join(f"{name} {src} {dest}" for src, dest in rules.items())
        action, port, *dest = params
        if action == "--remove":
            if port == self.blocked:
                raise RuntimeError("Removal failed")
            del rules[port]
            return ""
        self.assertEqual(action, "--no-rebind")
        if port in rules:
            raise RuntimeError("Busy")
        if op == "forward":
            self.assertEqual((port, dest), ("tcp:0", ["localabstract:chrome_devtools_remote"]))
            rules["tcp:6100"] = dest[0]
            return "6100"
        rules[port] = dest[0]
        return ""

    def test_command_rejects_bad_targets_without_node_docker_or_device_details(self):
        with tempfile.TemporaryDirectory() as temp:
            # Only Python and the synthetic adb are reachable via this environment.
            python = Path(temp, "python3")
            python.write_text('#!/bin/sh\nexec "$PYTHON" "$@"\n')
            python.chmod(0o700)
            adb = Path(temp, "synthetic adb")
            adb.write_text('#!/bin/sh\n[ "$*" = "devices -l" ] || exit 1\n'
                           'echo "List of devices attached"\nprintf "%s\\n" "$TARGETS"\n')
            adb.chmod(0o700)
            for rows, reason in [
                ("", "No Android"), (USB + "\n" + EMULATOR, "Multiple"),
                (USB.replace("device", "unauthorized"), "unauthorized"),
                (USB.replace("device", "offline"), "offline"), (EMULATOR, "USB"),
            ]:
                run = subprocess.run(
                    ["/bin/sh", "tests/postgres/check-isolation.sh", "18", "--home", "--android"],
                    env={"PATH": temp, "PYTHON": sys.executable, "ADB": str(adb), "TARGETS": rows},
                    capture_output=True, text=True, timeout=5,
                )
                self.assertEqual(run.returncode, 1)
                self.assertEqual(run.stdout, "")
                self.assertIn(reason, run.stderr)
                self.assertNotRegex(run.stderr, "synthetic|5554|Traceback")

    def test_locked_phone_rejected_before_forwarding(self):
        self.locked = True
        with self.assertRaisesRegex(RuntimeError, "Unlock"):
            phone.preflight("android")
        self.assertEqual(self.rules, {"forward": {}, "reverse": OTHER})

    def test_shared_sequence_uses_only_bound_profile_and_urls(self):
        for mode, self.row in [("android", USB), ("emulator", EMULATOR)]:
            self.actions.clear()
            with phone.connect(mode, phone.preflight(mode), SITE) as device:
                self.assertEqual(device.port, 6100)
                self.assertEqual(self.rules["reverse"], {
                    **OTHER, "tcp:7101": "tcp:7101",
                })
                device.launch()
                device.open(SITE + "/12345678-9abc-4def-8123-456789abcdef")
                device.quit()
                device.open(SITE + "/")
                for url in (API + "/", SITE + "/other", SITE + "/?q", SITE + "/;echo"):
                    with self.assertRaises(RuntimeError):
                        device.open(url)
                self.assertEqual(len(self.actions), 4)
                for command in self.actions:
                    self.assertEqual(command[2:4], ["--user", "11"])
                    self.assertEqual(command[-1], "com.android.chrome")
                self.assertIn("android.intent.action.MAIN", self.actions[0])
                self.assertIn("android.intent.action.VIEW", self.actions[1])
                self.assertEqual(self.actions[2][1], "force-stop")
            self.assertEqual(self.rules, {"forward": {}, "reverse": OTHER})

    def test_device_or_profile_changes_block_setup_and_chrome_actions(self):
        key = phone.preflight("android")
        for self.row, self.user in [(USB.replace(":5", ":7"), "11"), ("other" + USB, "11"), (USB, "12")]:
            with self.assertRaisesRegex(RuntimeError, "changed"):
                with phone.connect("android", key, SITE):
                    self.fail()
        self.user = "11"
        with phone.connect("android", key, SITE) as device:
            self.user = "12"
            for action in (device.launch, device.quit, lambda: device.open(SITE + "/")):
                with self.assertRaisesRegex(RuntimeError, "changed"):
                    action()
        self.assertFalse(self.actions)

    def test_partial_setup_signal_and_failed_quit_release_only_owned_rules(self):
        key = phone.preflight("android")
        self.rules["reverse"]["tcp:7101"] = "tcp:81"
        with self.assertRaisesRegex(RuntimeError, "Busy"):
            with phone.connect("android", key, SITE):
                self.fail()
        self.assertEqual(self.rules["reverse"].pop("tcp:7101"), "tcp:81")
        previous = signal.signal(signal.SIGINT, signal.default_int_handler)
        self.addCleanup(signal.signal, signal.SIGINT, previous)
        with self.assertRaises(KeyboardInterrupt):
            with phone.connect("android", key, SITE):
                signal.raise_signal(signal.SIGINT)
        with self.assertRaisesRegex(RuntimeError, "still running"):
            with phone.connect("android", key, SITE) as device:
                self.running = "1234"
                device.quit()
        self.assertEqual(self.rules, {"forward": {}, "reverse": OTHER})

    def test_cleanup_detects_replacement_and_continues_after_failure(self):
        with self.assertRaisesRegex(RuntimeError, "changed"):
            with phone.connect("android", phone.preflight("android"), SITE):
                self.rules["reverse"]["tcp:7101"] = "tcp:90"
        self.assertEqual(self.rules["reverse"], {**OTHER, "tcp:7101": "tcp:90"})
        self.assertEqual(self.rules["forward"], {})

    def test_reverse_removal_failure_still_releases_forward(self):
        self.blocked = "tcp:7101"
        with self.assertRaisesRegex(RuntimeError, "Removal failed"):
            with phone.connect("android", phone.preflight("android"), SITE):
                pass
        self.assertEqual(self.rules["reverse"], {**OTHER, "tcp:7101": "tcp:7101"})
        self.assertEqual(self.rules["forward"], {})

    def test_global_forward_list_cannot_authorize_removal_from_another_device(self):
        with self.assertRaisesRegex(RuntimeError, "changed"):
            with phone.connect("android", phone.preflight("android"), SITE):
                self.forward_owner = "other"
        self.assertIn("tcp:6100", self.rules["forward"])
        self.assertEqual(self.rules["reverse"], OTHER)


if __name__ == "__main__":
    unittest.main()
