"""Model key delivery policy with synthetic labels, without cryptographic operations."""

from dataclasses import dataclass, field
from datetime import date, datetime, timezone
from zoneinfo import ZoneInfo


@dataclass(frozen=True)
class Device:
    scope: tuple[str, str, str]
    name: str
    first_day: date = date.min


@dataclass(frozen=True)
class Revision:
    scope: tuple[str, str, str]
    name: str
    day: date


def eligible(device, revision):
    return device.scope == revision.scope and device.first_day <= revision.day


def distribute(copies, active, source, target, revision, *, recovery_scope=None, conflict=False):
    """Assume verified grants and an optional scope from a verified local recovery proof."""
    if conflict or target not in active or not eligible(target, revision):
        return False
    if recovery_scope is not None:
        if recovery_scope != revision.scope or (revision, "recovery") not in copies:
            return False
    elif (
        source not in active
        or not eligible(source, revision)
        or (revision, source) not in copies
    ):
        return False
    copies.add((revision, target))
    return True


def check_noon():
    scope = ("home", "A", "first")
    today = date(2026, 4, 1)
    laptop = Device(scope, "laptop")
    tablet = Device(scope, "tablet")
    phone = Device(scope, "phone", today)
    active = {laptop, tablet, phone}
    old = Revision(scope, "yesterday", date(2026, 3, 31))
    red = Revision(scope, "morning", today)
    late = Revision(scope, "late arrival", today)
    local = Revision(scope, "never uploaded", today)
    # The tablet uploaded before the phone joined. Only the laptop syncs now.
    copies = {(r, owner) for r in (old, red) for owner in (tablet, laptop, "recovery")}
    assert not distribute(copies, active, laptop, phone, old)
    assert not distribute(copies, active, laptop, phone, red, conflict=True)
    assert (red, phone) not in copies
    for _ in range(2):
        assert distribute(copies, active, laptop, phone, red)
    assert len(copies) == 7
    # The phone later receives the authorized morning entry without the laptop online.
    assert {r for r, owner in copies if owner == phone} == {red}
    copies.update({(late, tablet), (late, "recovery")})
    for foreign in (("other", "A", "first"), ("home", "B", "first"), ("home", "A", "new")):
        stranger = Device(foreign, "phone")
        assert not distribute(copies, active | {stranger}, laptop, stranger, red)
        assert not distribute(copies, active, None, phone, late, recovery_scope=foreign)

    # A different revision has no laptop copy. The tablet is now revoked.
    active.remove(tablet)
    assert not distribute(copies, active, laptop, phone, late)
    assert not distribute(copies, active, tablet, phone, late)
    assert not distribute(copies, active, None, phone, local, recovery_scope=scope)
    assert not distribute(copies, active, None, phone, old, recovery_scope=scope)
    assert distribute(copies, active, None, phone, late, recovery_scope=scope)
    assert {r for r, owner in copies if owner == phone} == {red, late}

    # A repeated delivery after revocation cannot add a new recipient copy.
    active.remove(phone)
    correction = Revision(scope, "corrected morning", today)
    copies.add((correction, laptop))
    assert not distribute(copies, active, laptop, phone, correction)
    assert (red, phone) in copies and (correction, phone) not in copies
    print("Offline writer, retries, scope, recovery and revoked recipients passed.")


@dataclass
class DayView:
    """One day on a new device. Assume authenticated inputs and an active grant."""

    grant: str
    expected_config: str
    configured: bool = False
    covered: bool = False
    expected: set[str] = field(default_factory=set)
    applied: dict[str, str] = field(default_factory=dict)

    def configure(self, grant, config):
        if grant == self.grant and config == self.expected_config:
            self.configured = True

    def summary(self, grant, references):
        if grant == self.grant:
            self.covered = True
            self.expected.update(references)

    def record(self, operation, color):
        if not self.configured:
            return False
        self.applied[operation] = color
        return True

    def result(self):
        if not self.configured:
            return None
        priority = ("red", "yellow", "green")
        color = next((c for c in priority if c in self.applied.values()), "unknown")
        provisional = not self.covered or not self.expected.issubset(self.applied)
        return color, provisional


def check_delivery():
    for summary_first in (True, False):
        view = DayView("phone", "current")
        view.configure("other", "current")
        view.configure("phone", "stale")
        assert not view.record("break", "green") and view.result() is None
        view.configure("phone", "current")
        view.summary("other", set())
        assert view.result() == ("unknown", True)
        assert view.record("break", "green")
        comparison = view.result()
        if summary_first:
            view.summary("phone", {"morning"})
            view.summary("phone", set())  # Earlier summary cannot clear a gap.
            assert view.result() == ("green", True)
        view.applied["morning"] = "red"
        if not summary_first:
            assert view.result() == ("red", True)
        view.summary("phone", {"morning"})
        assert view.result() == ("red", False) and comparison == ("green", True)
        view.summary("phone", {"morning", "late"})
        assert view.result() == ("red", True)
        view.applied["late"] = "green"
        assert view.result() == ("red", False)
    print("Configuration, late keys, provisional results and saved comparisons passed.")


def check_calendar():
    scope = ("home", "A", "first")
    capture = datetime(2026, 3, 31, 22, 30, tzinfo=timezone.utc)
    berlin = ZoneInfo("Europe/Berlin")
    new_york = ZoneInfo("America/New_York")
    zone = berlin
    queue = [Revision(scope, "offline", capture.astimezone(zone).date())]
    zone = new_york
    received = {}
    for _ in range(2):
        for edit in queue:
            received.setdefault((edit.scope, edit.name), edit)
    assert len(received) == 1
    recorded = received[scope, "offline"]
    following = Revision(scope, "after sync", capture.astimezone(zone).date())
    corrected = Revision(scope, "explicit move", capture.astimezone(new_york).date())
    phone = Device(scope, "phone", date(2026, 4, 1))
    laptop = Device(scope, "laptop")
    assert recorded.day == phone.first_day and corrected.day == date(2026, 3, 31)
    assert following.day == corrected.day and not eligible(phone, following)
    assert eligible(phone, recorded) and not eligible(phone, corrected)
    for before, after in ((recorded, corrected), (corrected, recorded)):
        writers = {d for d in (phone, laptop) if eligible(d, before) and eligible(d, after)}
        assert writers == {laptop}
    # Both occurrences of 02:30 during the autumn clock change belong to one day.
    occurrences = [datetime(2026, 10, 25, h, 30, tzinfo=timezone.utc) for h in (0, 1)]
    local = [instant.astimezone(berlin) for instant in occurrences]
    assert {t.hour for t in local} == {2} and {t.fold for t in local} == {0, 1}
    assert {t.date() for t in local} == {date(2026, 10, 25)}
    print("Offline day, explicit date moves and repeated local hour passed.")


if __name__ == "__main__":
    check_noon()
    check_delivery()
    check_calendar()
