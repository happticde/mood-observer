"""Model one recovery from a potentially stale snapshot using synthetic labels."""

from dataclasses import dataclass, replace
from itertools import permutations


Scope = tuple[str, str, str]  # Instance, internal account, encrypted history.


@dataclass(frozen=True)
class State:
    scope: Scope
    records: frozenset[str]
    revoked: frozenset[str]
    members: frozenset[str]
    full: frozenset[str]
    session: int = 0
    recovering: bool = False
    transitions: frozenset[str] = frozenset()
    previous: frozenset[str] = frozenset()

    def recipients(self):
        if self.recovering or len(self.transitions) > 1:
            return frozenset()
        return self.members - self.revoked


def recover(state, identity, account_proof, content_proof, *, committed=True):
    """Assume proofs bound to this action. Each fresh identity labels one transition."""
    if account_proof != state.scope or content_proof != state.scope:
        return state
    if not committed or identity in state.transitions | state.revoked | state.previous:
        return state
    if state.recovering and identity not in state.members:
        only = frozenset({identity})
        return replace(
            state, recovering=False, transitions=only, members=only, full=only,
            previous=state.members,
        )
    if state.transitions and identity not in state.members:
        # A second valid transition from the same parent suspends both branches.
        return replace(
            state, transitions=state.transitions | {identity}, members=frozenset(),
            full=frozenset(),
        )
    return state


def approve(state, signer, target, membership):
    """A verified approval binds a fresh enrollment to a membership transition."""
    if signer not in state.recipients() or membership != state.transitions:
        return state
    if target in state.revoked | state.previous:
        return state
    return replace(state, members=state.members | {target})


def import_edit(state, device, scope, operation, *, confirmed, dates_allowed):
    if not confirmed or not dates_allowed or device not in state.recipients():
        return state
    if scope != state.scope:
        return state
    return replace(state, records=state.records | {operation})


def check_recovery():
    scope = ("home", "A", "first")
    stable = State(
        scope, frozenset({"synced"}), frozenset({"revoked"}),
        frozenset({"laptop", "phone"}), frozenset({"laptop"}),
    )
    # With trusted state, a password reset expires sessions and an approved
    # upgrade changes history access. Neither replaces the membership.
    reset = replace(stable, session=stable.session + 1)
    upgrade = replace(reset, full=reset.full | {"phone"})
    assert stable.recipients() == reset.recipients() == upgrade.recipients()
    assert reset.full == {"laptop"} and upgrade.full == {"laptop", "phone"}

    # Only the document and an incomplete server snapshot remain.
    pending = replace(stable, recovering=True)
    assert not pending.recipients()
    assert recover(pending, "new", scope, scope, committed=False) == pending
    assert recover(pending, "new", scope, None) == pending
    assert recover(pending, "new", None, scope) == pending
    for known in stable.members | stable.revoked:
        assert recover(pending, known, scope, scope) == pending
    foreign = (("other", "A", "first"), ("home", "B", "first"), ("home", "A", "second"))
    for wrong in foreign:
        assert recover(pending, "new", wrong, scope) == pending
        assert recover(pending, "new", scope, wrong) == pending

    restored = recover(pending, "new", scope, scope)
    assert restored.records == stable.records and restored.revoked == stable.revoked
    assert restored.recipients() == restored.full == {"new"}
    # Even a previously unknown device with a genuine old approval stays out.
    assert approve(restored, "phone", "unknown", stable.transitions) == restored
    assert approve(restored, "new", "unknown", stable.transitions) == restored
    assert approve(restored, "phone", "unknown", restored.transitions) == restored
    assert approve(restored, "new", "phone", restored.transitions) == restored
    assert approve(restored, "new", "revoked", restored.transitions) == restored
    paired = approve(restored, "new", "phone-2", restored.transitions)
    assert paired.recipients() == {"new", "phone-2"} and paired.full == {"new"}
    assert recover(paired, "new", scope, scope) == paired  # Lost acknowledgment.

    def send(state, device="phone-2", source=scope, operation="queued", **checks):
        options = {"confirmed": True, "dates_allowed": True, **checks}
        return import_edit(state, device, source, operation, **options)

    assert send(restored) == restored and send(paired, "phone") == paired
    assert send(paired, confirmed=False) == paired and send(paired, dates_allowed=False) == paired
    assert all(send(paired, source=wrong) == paired for wrong in foreign)
    assert send(paired, operation="synced") == paired
    imported = send(paired)
    assert imported.records == {"synced", "queued"} and send(imported) == imported
    print("Recovery proofs, fresh enrollment, scoped imports and retries passed.")

    conflicts = []
    for first, second in permutations(("new", "other-new")):
        branch = recover(pending, first, scope, scope)
        conflict = recover(branch, second, scope, scope)
        assert conflict.transitions == {"new", "other-new"}
        assert not conflict.recipients() and conflict.records == stable.records
        assert approve(conflict, first, "tablet", conflict.transitions) == conflict
        assert send(conflict, first) == conflict
        assert recover(conflict, first, scope, scope) == conflict
        conflicts.append(conflict)
    assert conflicts[0] == conflicts[1]
    print("Both orders of competing recoveries preserve local records and pause sync.")


if __name__ == "__main__":
    check_recovery()
