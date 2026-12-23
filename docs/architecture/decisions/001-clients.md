# ADR-001 · Web and mobile clients

Accepted during engineering discovery. Implements
[D-026 through D-028](../../product/product-decisions.md#clarification-after-product-validation).

Use SvelteKit with TypeScript for a statically delivered Progressive Web App
(PWA). Desktop access requires no installation. Start daily use in a browser
and on Android. Plan a separate Capacitor app with native integration for
widgets, shortcuts and notification actions.

The [client comparison](../technology-options.md#client-comparison) gave the
two web-first approaches equal scores. SvelteKit's conventions for static
builds, service workers and accessibility checks make it the preferred choice.

Keep the recording rules independent of the dashboard. Verify the
[offline restart and privacy requirements](../overview.md#evidence-required-before-daily-use)
before personal use. Test native capture with the dashboard closed before
committing to the exact mobile integration. This decision covers the client
direction only. It adds no packages or release commitments.
