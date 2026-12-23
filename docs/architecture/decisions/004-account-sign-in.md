# ADR-004 · Account sign-in

Accepted. Use ASP.NET Core Identity for local accounts by default.
Operators may enable OpenID Connect (OIDC) for external sign-in. A fresh
installation must support local accounts without an external provider.
See [ADR-005](005-instance-registration.md) for registration and
[ADR-006](006-local-account-recovery.md) for local credentials and recovery.

## Trust boundaries

Mood Observer is the [OIDC client](https://learn.microsoft.com/en-us/aspnet/core/security/authentication/configure-oidc-web-authentication?view=aspnetcore-10.0).
Both sign-in paths resolve to an internal account identifier. Use this
identifier for [PostgreSQL account isolation](002-server-database.md).
The external identity is the validated issuer and subject pair (`iss`, `sub`).
Email addresses can change or be reassigned, as described in
[OpenID Connect Core, section 5.7](https://openid.net/specs/openid-connect-core-1_0.html#ClaimStability).
Never merge accounts based on a matching email address.

Authentication alone grants no permission to decrypt existing observations.
Keep device approval, content recovery and [offline unlocking](../overview.md#what-must-work-when-the-server-is-unavailable)
independent of how the user signed in. A provider outage must not block
local accounts or prevent an enrolled device from unlocking its offline data.

## Planned verification

| Scenario | Expected result |
| --- | --- |
| No provider configured | Local sign-in works without contacting an identity provider. |
| Same email on two identities or same subject at different issuers | No automatic link, ownership change or access to the other account. |
| Changed email, unchanged issuer and subject | An existing association still resolves to the same account. |
| Local password reset or successful external sign-in on a new device | Existing content remains locked until device approval or user-controlled recovery. |
| Failed external sign-in | No fallback to a local account with a matching email. Local sign-in remains available separately. |

## Open decisions

Determine how an existing user authorizes linking or unlinking and how
the registration policy applies on first external sign-in. Provider choice,
browser session handling and the OIDC delivery milestone remain open.
