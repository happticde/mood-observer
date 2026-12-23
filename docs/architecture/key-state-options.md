# Key state and asynchronous synchronization

[ADR-007](decisions/007-device-revocation.md#reconnecting-after-a-key-change)
adopts equal devices with independent sync schedules. Each enforces its
latest verified state. This accepts the [risk of a hidden revocation](decisions/007-device-revocation.md#accepted-risk-of-a-withheld-revocation).
The two live checks below were evaluated and set aside.

## What the client must learn

Consider two histories. In one, version 1 is current. In the other, a
laptop has revoked a phone and moved to version 2. A tablet sees version 1
in local storage, from the sync service and from a second device that also
missed the update. These observations are identical. A signature can
authenticate the old state in either history. The
[operator can withhold updates](https://www.rfc-editor.org/rfc/rfc9420.html#section-16.9).

Both live checks assume one authoritative order of accepted changes
per account. Every change must reach the authority before it can be reported
as committed there. A client must independently recognize the authority,
verify a fresh response for this account and request, and obtain the matching
authorized key material. If either step fails, keep edits local. A device
separately confirms when it has applied a change. The authority must never
grant itself access to personal content.

## Alternatives considered

| Question | A. Independent service | B. Designated user device |
| --- | --- | --- |
| Who confirms the latest accepted change? | A separately administered service keeps the ordered version and a reference to the authorized state. | One enrolled device per account records and orders changes. Other devices can initiate them. |
| What must be available for a live check? | The service and sync endpoint. Other personal devices can be asleep. | The designated device and sync endpoint. A relay can carry requests, but cannot answer for the device. |
| What does the user operate or trust? | Another deployment with independent control and recovery. It can observe request timing and account activity even without content keys. | No extra service. The designated device must retain its state and be able to respond. |
| What can break continuity? | An outdated restore, compromised authority or common administrator with the sync service. | Loss, cleared browser data, an old backup, or two devices claiming the role after replacement. |
| What happens during an outage? | Pending changes wait for independent confirmation. | Other devices queue edits. Key changes also wait if the designated device cannot confirm them. |

For A, an asynchronous audit alone may lag behind updates, as discussed
in the [IETF Key Transparency architecture draft](https://datatracker.ietf.org/doc/html/draft-ietf-keytrans-architecture).
For B, a web app cannot promise continuous availability.
[Chrome can freeze or discard pages](https://developer.chrome.com/docs/web-platform/page-lifecycle-api)
and [browsers may stop idle service workers](https://www.w3.org/TR/service-workers/#service-worker-lifetime).
The experiment assumes an available device is already able to answer.
It does not assume that background code can unlock keys.

## Local experiment

Run the [schedule model](../../tests/devices/check_key_state.py) with
`python3 tests/devices/check_key_state.py`. Each step is an opportunity to
upload one queued change. The two alternatives require a live check in
that step and assume a correct authority. The accepted model assumes a
valid enrollment and a consistent view of the device's known key state.

| Synthetic schedule | A. Service | B. Primary device | Accepted peers |
| --- | --- | --- | --- |
| Both devices active | Step 1 | Step 1 | Step 1 |
| Sender, other device, sender, with no overlap | Step 1 | Pending | Step 1 |
| Same first two steps, then both active | Step 1 | Step 3 | Step 1 |
| Independent service unavailable, both devices active | Pending | Step 1 | Step 1 |
| Other device lost, independent service available | Step 1 | Pending | Step 1 |
| Sync service down | Pending | Pending | Pending |

The model also enumerates the three orders of check, rotation and send
where checking precedes sending. A rotation between the two leaves a
previously current answer stale. The accepted model checks alternating
devices in both directions, a hidden rotation, subsequent delivery and a
replay after restart. Version numbers stand for a single verified sequence.
A separate [conflict policy](decisions/007-device-revocation.md#conflicting-device-changes)
check uses concurrent changes from one verified starting state. It checks
revocation precedence, replay, account isolation and mutual revocation.
It does not reconcile competing keys or test a browser, network, durable
storage or cryptographic protocol.
