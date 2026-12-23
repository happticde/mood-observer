# Browser restart and protocol interoperability

**Result.** A static test client and ASP.NET Core exchanged signed binary
messages in both directions. An independent OpenSSL peer opened the
browser's encrypted key copies and returned usable copies. The browser
resumed a locked, encrypted queue after four offline restarts. Both
browsers declined persistent storage. The [protocol](security-protocol.md)
remains a proposal.

The [experiment](../../tests/interop/run.mjs) uses synthetic data. See the
[run instructions](../agents/dev-env.md#browser-and-service-experiment).

| Tested locally on macOS, Apple silicon | Observation |
| --- | --- |
| Google Chrome 159.0.8154.113 and Brave 159.1.101.67 | Each completed the four restarts in a new headless profile. Both use Chromium. |
| .NET SDK 10.0.404, ASP.NET Core 10.0.15 | The relay accepted three operations, rejected eight invalid requests and returned the original bytes for three newly encrypted retries per run. |
| OpenSSL 4.1.0 and browser Web Crypto | Each key survived independent decryption and re-encryption. A changed binding failed. |

## What crossed the boundary?

The runner starts a static publisher on the IPv4 loopback address. It
starts a separate [ASP.NET Core service](../../tests/interop/relay/Program.cs)
on a different loopback port using the hostname `localhost`. The client
uses cross-origin requests with cookies omitted, third-party cookie
restrictions enabled and redirects disabled. The relay allows the test
origin and marks responses non-cacheable. These are local HTTP origins.
Production requires authenticated transport and independent publishing.

1. **Browser to service.** The [client](../../tests/interop/web/transfer.mjs)
   signs a record and a separate recipient copy. It sends both as base64
   in one JSON request. The service independently reads the binary bodies,
   reconstructs the signature inputs and verifies the P-256 signatures
   with the preconfigured writer public key. It checks the fixed scope,
   generation, role, field types, sizes and link to the record digest.
2. **Service to browser.** The service signs a diagnostic receipt using a
   separate ephemeral key. The browser reconstructs the expected bytes,
   verifies the signature and checks that altered input fails. The receipt
   binds the original two envelopes. On retry the browser also compares
   the complete envelopes with the encrypted local attempt. A service
   signature cannot establish freshness, confer a grant or prove retention.
3. **Browser to independent peer and back.** The browser reconstructs
   both signed objects from the fields it will actually use. It verifies
   the writer signatures and exact byte equality with the relay response.
   The runner passes the matching encrypted key copy and public binding to
   the [OpenSSL peer](../../tests/interop/peer.c) over local pipes. It
   rejects modified associated data, opens the correct copy and protects
   the same key for a new browser recipient key and binding. The browser
   opens that copy and decrypts the original revision, comparing it with
   the queued edit before removing that item. The relay never receives
   the plaintext, passphrase, private keys or usable revision key.

### Wire profile exercised

The test uses tagged [COSE_Sign1](https://www.rfc-editor.org/rfc/rfc9052.html#section-4.2)
objects with an embedded payload, empty external associated data and empty
unprotected map. The protected map contains [ESP256](https://www.rfc-editor.org/rfc/rfc9864.html)
and a one-byte key identifier. Both implementations use a 64-byte signature
consisting of two fixed-width integers. The record header is authenticated
as associated data. The copy binds the SHA-256 digest of the encoded record
body, independently of the signature bytes.

The browser emits only the fixed arrays and map used here. The .NET
[canonical reader](https://learn.microsoft.com/en-us/dotnet/api/system.formats.cbor.cborconformancemode)
uses RFC 7049 rules. Our one map has integer keys 1 and 4 in the same
order under [RFC 8949](https://www.rfc-editor.org/rfc/rfc8949.html#section-4.2.3).
Wider map shapes need explicit ordering tests before extending the format.

This run uses the [browser adapter](../../tests/interop/web/hpke.mjs) for single-shot
Hybrid Public Key Encryption (HPKE), base mode, suite `0010/0001/0001`,
sequence zero and context `mood/1/copy`. It also reproduces the first
[published ciphertext](https://www.rfc-editor.org/rfc/rfc9180.html#appendix-A.3.1.1)
starting at the published shared secret. The OpenSSL round trip separately
exercises key encapsulation with fresh keys. The [B1 check](protection-review.md#what-the-implementations-verified)
also starts the OpenSSL receiver with the published seed and encapsulation.
Keep the fixture encoders and
key schedule out of production. Evaluate maintained implementations before
choosing a library.

The eight negative requests cover separate changes to each signature, an untrusted
signer, another account signed by the pinned writer, a mismatched copy,
a different algorithm identifier, a non-minimal array length and trailing
payload bytes. All returned HTTP 400 before the first successful commit.

## Offline restart sequence

The initial process installs the [service worker](../../tests/interop/web/sw.js),
creates a synthetic enrollment and records a break offline. A second
write is deliberately aborted after the database request succeeds but
before transaction commit. It never appears in memory or after restart.
The runner closes the browser and stops the publisher for the rest of the
test. Each restart launches a new browser process with the same profile,
sets the page offline before navigation and checks an uncached request fails.

| Cold start | Verified outcome |
| --- | --- |
| 1, before the relay exists | The shell loads locked. Exactly one break survives. Undo targets that operation. Another offline break leaves one active break and three pending operations. |
| 2 | All three identifiers and the public signing key survive. On reconnect the relay accepts the operations. The test deliberately withholds local acknowledgment after the responses. |
| 3 | All three operations remain pending. A fresh encryption attempt per operation returns the original committed pair. Successful key recovery and plaintext comparison clear the queue. |
| 4 | One active break remains. The queue stays empty. |

On each restart a wrong passphrase leaves the client locked. The correct
one unlocks locally. The [vault](../../tests/interop/web/vault.mjs) stores
a random wrapped vault key, wrapped signing key, salt, nonces and an
encrypted snapshot of history and pending work in IndexedDB. A different
account binding fails to decrypt the snapshot. The test checks the stored
field types, empty local and session storage and the five cached shell paths.
It does not inspect every browser file or crash dump.

**Storage consequence.** Both calls to
[request persistence](https://developer.mozilla.org/en-US/docs/Web/API/StorageManager/persist)
returned false. Successful restarts do not guarantee retention under
storage pressure. Show pending edits separately from confirmed sync and
explain possible loss when persistence is unavailable. Confirm a local
save only after transaction commit. Never claim a server backup for an
unacknowledged edit.

## Trust and remaining evidence

The runner supplies the writer and recipient public keys out of band
and reads the ephemeral service public key from the local health endpoint.
The writer signs content,
the OpenSSL recipient opens a key copy, and a separate service key signs
test receipts only. The runner itself is trusted in this experiment. A
real client must authenticate [both ends of pairing](security-protocol.md#enrollment-and-access-checks)
and bind the key roles to the verified grant before distributing keys.
Fetching a public key from the relay alone cannot do this.
The separate [device trust experiment](device-trust-experiment.md) exercises
those checks with fresh keys, an independent comparison and a saved document.

The fixture starts after enrollment and uses one account, one tab, a fixed
grant and an in-memory relay. It uses browser-native PBKDF2 with SHA-256
and 600,000 iterations to test unlocking. See the separate
[local unlock comparison](protection-review.md#local-unlock).
The next checks need the actual SvelteKit build, Android,
session expiry and reset, concurrent tabs, [conflict resolution](security-protocol.md#concurrent-device-changes), storage
eviction and the [migrated PostgreSQL service](decisions/002-server-database.md#acceptance-evidence-for-v010).
These results do not authorize personal data use.
