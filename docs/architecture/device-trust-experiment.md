# Pairing, recovery and signed device conflicts

**Result.** Chrome and Brave each completed registration, limited pairing
and recovery after loss of trusted device state against ASP.NET Core 10.
Both detected [conflicting signed changes](#signed-conflicts) in either
order and retained restrictions after restarting.
The [runner](../../tests/trust/run.mjs) provisioned no device, recovery or
service signing key. An account login alone could obtain the encrypted
recovery package. It could neither retrieve the encrypted archive through
the recovery endpoint nor authorize a new reader.

The [protocol](security-protocol.md) remains an engineering proposal.
See the [local instructions](../agents/dev-env.md#device-trust-experiment).
Use synthetic observations only.

## Where trust starts

Each run uses one disposable service and six isolated browser profiles.
Three cover initial setup, an ordinary request and an independent
substitute request. One starts recovery before pairing. Two others
start from the same paired state without contacting earlier profiles.
Each enrollment creates separate service,
approval, record signing and recipient keys in its own browser.

| Path | Independent evidence | What it establishes |
| --- | --- | --- |
| First setup | The creating client generates both secrets, checks selected parts locally and retains the signed root fingerprint. | A retry must match the registration commitment to that root, the initial keys, package, generation and archive. |
| Ordinary pairing | The runner plays a user comparing the full fingerprint calculated on both screens outside the relay. | The devices agree on the root, current state, target keys, challenge and exact offer. A self-signed root supplied by the relay alone remains tentative. |
| Total loss | The user supplies the saved fingerprint and content secret from setup after account reauthentication. | The client can authenticate the original history and unlock its recovery authority. The document cannot certify that the server returned the latest state. |

The runner also transports public messages and encrypted deliveries. It
keeps the simulated document and random passphrases in memory. The test
trusts the published code, the browser, the driver and the independent
comparison. It does not evaluate whether people will notice a mismatch.
[Independent verification in RFC 9750](https://www.rfc-editor.org/rfc/rfc9750.html#section-8.4.3.1)
addresses a related identity problem. This experiment implements no
Messaging Layer Security group protocol.

## What was verified

1. **Register and resume.** The [client](../../tests/trust/web/client.mjs)
   rejected each missing document answer. The browser restarted after
   registration and again after server commit, before local activation.
   An altered commitment, a changed archive and a second registration
   after activation failed. An exact setup retry succeeded. A live device
   proof was still required. The account password failed as a vault key.
2. **Compare and approve.** The [approver](../../tests/trust/web/pairing.mjs)
   checked possession of three signing keys and encrypted a random
   challenge, access level, day and configuration reference for the
   recipient key. Separate hashes bind the display and the signed answer
   to the exchange. An expired request, a substituted recipient, a valid
   request from the other browser, wrong comparisons, an altered response
   and a wrong local passphrase failed. The [service](../../tests/trust/service/Program.cs)
   checked both the applicant's service proof and the approver's signature.
   Even a correctly authorized submission with a bad applicant proof failed.
3. **Resume delivery.** The approver restarted before submission, renewed
   the session challenge for the same verified exchange and restarted
   after commit. A proof from another session, a stale proof and a repeated
   grant failed. A dropped delivery was reproduced byte for byte after
   another restart and a current membership check. The recipient reopened
   its pending request and rejected a changed grant, a changed key copy
   and a delivery without the current configuration.
4. **Enforce the day boundary.** The [distributor](../../tests/trust/web/history.mjs)
   released the current configuration and the April 1 break in the
   synthetic Berlin calendar. The limited recipient could open neither
   the March 31 device copy nor its recovery copy, even with both encrypted
   copies, original ciphertext and authentic associated data. This check
   called the decryption primitive directly. Missing and impossible dates,
   unknown record types and an unrelated configuration failed classification.
5. **Handle a changed parent.** Before pairing, a separate browser
   reauthenticated and used the saved document to verify the initial
   root and archive. It prepared a recovery without a peer grant and
   stopped before commit. Once pairing
   succeeded, the service rejected a read against the earlier state. The
   browser also refused to carry its confirmation over to the new parent.
6. **Recover.** With earlier browsers closed, the [new client](../../tests/trust/web/recovery.mjs)
   rejected a wrong password, the account code in place of the content
   secret, a different valid root, a swapped package, an altered signed
   grant, a wrong membership digest and missing confirmation. Before commit
   it resumed the same pending device and operation with renewed proof.
   After a lost commit reply it verified the saved transition, authenticated
   again and recovered all three objects in one batch. The next restart
   opened the history with just the local passphrase.
7. **Check exclusion after recovery.** The original root stayed fixed and
   the membership generation changed. A stale signed state failed against
   the current service. The old session, both old identities even on fresh
   logins, the former grant and a pending redelivery were refused. The new
   enrollment and the recovery path each opened a new April 2 record. Both
   former devices failed to open either key copy directly. Their previously
   disclosed local history remained readable.

## Signed conflicts

The [driver](../../tests/trust/conflicts.mjs) delivered different
subsets of changes to the first and limited profiles. They share a
verified parent from pairing. The [browser](../../tests/trust/web/conflicts.mjs)
verified signatures and authority at that parent. It rejected target
substitution, changed recovery evidence and a genuine signature from a
limited device attempting to revoke the full-history device.

| What arrived | Observed result in Chrome and Brave |
| --- | --- |
| A phone grants access to a tablet while its own revocation is hidden | The phone produced a key copy for the tablet. The tablet still decrypted that synthetic edit after the conflict became known elsewhere. |
| The laptop sees the revocation first | The laptop opened its new edit. Neither phone nor tablet could open either the laptop or recovery copy. |
| Both changes, in either order | The phone remained revoked and the tablet grant was suspended. Neither client produced another upload. A second local edit, both pending operations and the conflict survived restart. Replaying the grant, retrying dispatch and signing another grant could not resume sync. The laptop also refused a cached delivery. |
| Two signed recoveries of the paired parent | Each alone named one fresh reader. Both orders and duplicates yielded the same two tips and no recipients. The restored profile refused a new write even after restart and login. Renewing a challenge for the same recovery caused no conflict. |
| A separate revocation signed by recovery authority, then both recoveries | Both original revocations survived replay. No branch supplied readers. |

The service accepted one recovery and rejected the rival submission.
The driver used the other signed intent to simulate a competing branch.
Only the browser processed these simulated branches. The synthetic grant
binds a test identity and fixed limited role. It skips a second pairing
ceremony. Dispatch returns encrypted bytes to the driver. This tests
which copies can leave a client, without a network upload or worker.
The fixture restricts all unresolved siblings. It does not construct
or validate a [common successor](security-protocol.md#concurrent-device-changes).

## Implementation boundary

The browser and service independently reconstruct fixed text arrays in
Concise Binary Object Representation (CBOR), verify signatures over the
[COSE signature input](https://www.rfc-editor.org/rfc/rfc9052.html#section-4.4)
and compute the new state identifier from the signed body. The client
compares the returned change to its saved proof. The service consumes
session-bound challenges and checks the parent under one process lock.
[Hybrid Public Key Encryption](https://www.rfc-editor.org/rfc/rfc9180.html#section-9.7.3)
uses distinct pairing and key-copy contexts. Replay protection comes
from the state checks. The fixed JavaScript Object Notation (JSON)
containers and nested digests are fixture-specific. The
[interoperability experiment](security-experiment.md) separately covers
binary envelopes, OpenSSL and an offline shell.

- The fixture uses one account, one initial approver, one limited grant,
  one committed recovery and a fixed archive at setup. The two desktop
  browsers share Chromium. The [encrypted local snapshot](../../tests/trust/web/storage.mjs)
  uses a browser-native test passphrase derivation. Restarts here reload
  the test page online. No production key storage, camera, Android client,
  invitation, password reset or database migration was exercised.
- An honest service rejects stale evidence. A dishonest one may hide a
  branch or an entire transition. The client cannot infer completeness
  from signatures. Under [D-041](decisions/008-device-identity-and-recovery.md#loss-of-all-trusted-device-state)
  the recovered client starts future distribution with only its fresh
  enrollment and the recovery path. [Withholding](decisions/007-device-revocation.md#accepted-risk-of-a-withheld-revocation)
  remains possible on an isolated branch.
- The [model](../../tests/devices/check_recovery_transition.py) also covers
  omitted membership and confirmed import. Still test dependent grants,
  expired interrupted approval, safe resumption after resolution and
  resumable delivery against a growing archive. A successful test does
  not authorize personal data use.
