"""Model availability and state visibility. No keys, networking or real accounts."""

from datetime import date, datetime, timezone
from itertools import permutations
from zoneinfo import ZoneInfo


def first_upload(schedule, authority=None):
    """Assume a consistent key state and one queued edit on an authorized sender."""
    required = {"client", "sync"}
    if authority:
        required.add(authority)
    for step, available in enumerate(schedule, start=1):
        if required <= available:
            return step
    return None


def check_availability():
    # Each step represents one opportunity to run the client or answer a request.
    client_only = {"client", "sync", "service"}
    primary_only = {"primary", "sync", "service"}
    together = client_only | primary_only
    cases = [
        ("Both active", [together], (1, 1, 1)),
        ("Alternating", [client_only, primary_only, client_only], (1, None, 1)),
        ("Later overlap", [client_only, primary_only, together], (1, 3, 1)),
        ("Independent service down", [together - {"service"}], (None, 1, 1)),
        ("Other device lost", [client_only, client_only], (1, None, 1)),
        ("Sync down", [together - {"sync"}], (None, None, None)),
    ]
    for name, schedule, expected in cases:
        result = tuple(first_upload(schedule, source) for source in ("service", "primary", None))
        assert result == expected, (name, result)
        print(f"{name}: A={result[0]}, B={result[1]}, peers={result[2]}")


def check_peers():
    # Versions stand for verified states on one branch. Storage survives restart by assumption.
    saved = {"phone": 1, "desktop": 1, "tablet": 1}
    relay = {}

    def sync(device, presented, edits):
        if presented < saved[device]:
            return None
        saved[device] = presented
        relay.update(dict.fromkeys(edits, presented))
        # A withholding relay hides both the rotation and edits that would reveal it.
        return {edit: version for edit, version in relay.items() if version <= presented}

    # Each call represents a separate session. The previous device is offline.
    sync("phone", 1, ["break"])
    assert sync("desktop", 1, ["undo"]) == {"break": 1, "undo": 1}
    assert sync("phone", 1, []) == {"break": 1, "undo": 1}

    # Desktop revokes phone. The relay hides that update from the tablet.
    sync("desktop", 2, ["after-rotation"])
    visible = sync("tablet", 1, ["during-suppression"])
    assert "after-rotation" not in visible
    assert relay["during-suppression"] == saved["phone"] == 1
    assert relay["after-rotation"] == 2

    # After delivery, even a new session must reject an older state on retry.
    assert "after-rotation" in sync("tablet", 2, [])
    assert sync("tablet", 1, ["queued"]) is None
    assert "queued" not in relay and saved["tablet"] == 2
    sync("tablet", 2, ["queued"])
    assert relay["queued"] == 2
    print("Alternating sync, hidden rotation and rollback checks passed.")


def check_conflicts():
    # All changes are independently verified against the same starting state.
    # Model membership decisions only. Resolving competing keys is a separate step.
    def review(account, initial, changes):
        relevant = {(action, actor, target) for owner, action, actor, target in changes
                    if owner == account}
        revoked = {target for action, _, target in relevant if action == "revoke"}
        remaining = initial - revoked
        suspended = {target for action, actor, target in relevant
                     if action == "approve" and actor in revoked}
        return remaining, suspended

    start = {"phone", "laptop", "desktop"}
    approval = ("A", "approve", "phone", "tablet")
    revoke_phone = ("A", "revoke", "laptop", "phone")
    revoke_desktop = ("A", "revoke", "laptop", "desktop")
    for order in permutations((approval, revoke_phone, revoke_desktop)):
        delivered = order + (approval,)
        assert review("A", start, delivered) == ({"laptop"}, {"tablet"})
        assert review("B", start, delivered) == (start, set())

    mutual = (revoke_phone, ("A", "revoke", "phone", "laptop"))
    for order in permutations(mutual):
        remaining, _ = review("A", {"phone", "laptop"}, order)
        assert not remaining
    print("Revocation precedence, replay, account scope and mutual revocation passed.")


def check_history_access():
    berlin, tokyo = ZoneInfo("Europe/Berlin"), ZoneInfo("Asia/Tokyo")
    # Two local dates, one account calendar. Store assigned dates, not a moving cutoff.
    approval = datetime(2026, 3, 31, 22, tzinfo=timezone.utc)
    phone = approval.astimezone(tokyo)
    desktop = approval.astimezone(ZoneInfo("America/New_York"))
    assert phone.date() != desktop.date()
    approval_day = phone.astimezone(berlin).date()
    assert approval_day == desktop.astimezone(berlin).date() == date(2026, 4, 1)
    late = datetime(2026, 3, 31, 21, 59, tzinfo=timezone.utc)
    prior = late.astimezone(berlin).date()
    assert prior < approval_day == late.astimezone(tokyo).date()
    # Changing to Tokyo does not reassign the existing late entry.
    next_day = date(2026, 4, 2)
    on_device = {}
    for day, observation in [(approval_day, "green break"), (prior, "late entry"),
                             (approval_day, "morning red"), (next_day, "next day")]:
        if day >= approval_day:
            on_device.setdefault(day, []).append(observation)
    assert on_device == {approval_day: ["green break", "morning red"], next_day: ["next day"]}

    def can_write(boundary, before, after):
        # A missing date denotes creation or deletion. Use the latest state on retry.
        return all(day is None or day >= boundary for day in (before, after))

    assert can_write(approval_day, None, approval_day)
    assert can_write(approval_day, next_day, None)
    assert can_write(approval_day, approval_day, next_day)
    assert not can_write(approval_day, None, prior)
    assert not can_write(approval_day, prior, None)
    assert not can_write(approval_day, prior, approval_day)
    assert not can_write(approval_day, approval_day, prior)
    assert can_write(date.min, prior, approval_day)
    assert can_write(date.min, approval_day, prior)
    # A phone edit queued for the first day becomes stale after a laptop correction.
    versions = [prior, approval_day, prior]
    assert [day >= approval_day for day in versions] == [False, True, False]
    assert not can_write(approval_day, versions[-1], next_day)

    # One account. Each block sees the result of the preceding operation.
    full = {"laptop", "desktop"}
    for order in permutations(full):
        unblocked = full | {"phone"}
        for target in order:
            others = unblocked - {target}
            needs_proof = not others or (target in full and not others & full)
            if not needs_proof:
                unblocked.remove(target)
        assert unblocked == {"phone", order[-1]}

    def can_revoke(actor, target, recovery=False):
        # Assume account access and fresh authentication on another authorized device.
        return recovery or target not in full or actor in full

    assert can_revoke("phone", "tablet")
    assert not can_revoke("phone", "laptop")
    assert can_revoke("desktop", "laptop")
    assert can_revoke("phone", "laptop", recovery=True)
    print("Fixed history boundary and last full-history device checks passed.")


def check_visibility():
    # A relay can omit state 2. Compare what the client sees in two histories.
    def view(current, source):
        local = relay = stale_peer = 1
        evidence = {"peer": stale_peer, "authority": current, "unavailable": None}
        return local, relay, evidence[source]

    assert view(1, "peer") == view(2, "peer")
    assert view(1, "unavailable") == view(2, "unavailable")
    assert view(1, "authority") != view(2, "authority")
    print("A stale peer cannot distinguish the two histories.")


def check_ordering():
    # Even an ideal current answer can age between confirmation and sending.
    stale = []
    for order in permutations(("check", "send", "rotate")):
        if order.index("check") > order.index("send"):
            continue
        current = 1
        for event in order:
            if event == "rotate":
                current += 1
            elif event == "check":
                confirmed = current
            elif confirmed != current:
                stale.append(order)
    assert stale == [("check", "rotate", "send")]
    print("A confirmation can become stale:", " -> ".join(stale[0]))


if __name__ == "__main__":
    check_availability()
    check_peers()
    check_conflicts()
    check_history_access()
    check_visibility()
    check_ordering()
