# Technology recommendation for first daily use

The [client direction](decisions/001-clients.md) is accepted. Server options
remain under review. The scores below express engineering judgment.
No prototype, performance measurements or security review exist yet.

## Recommended starting point

Build a Progressive Web App (PWA) with SvelteKit and TypeScript. Run the daily
rules and self-check locally. Serve the static files independently of the sync
operator. Evaluate one ASP.NET Core service with
[PostgreSQL](decisions/002-server-database.md) for the self-hosted instance.
Plan a Capacitor mobile client with native Android
capture. Defer that client until after the first web release.

This assumes an initial deployment on one host with local persistent storage,
few simultaneous writes and no existing identity service. Revisit the server
choice if those assumptions change. Developer familiarity has no weight.

## Client comparison

Require full browser access, offline restart, end-to-end encryption, user-held
recovery and account isolation from every candidate. A high score cannot
compensate for failure of any of these requirements.

| Candidate | Browser 30% | Mobile capture 25% | First release 25% | Reuse 20% | Total / 100 |
| --- | ---: | ---: | ---: | ---: | ---: |
| SvelteKit + Capacitor | 5 | 4 | 5 | 5 | 95 |
| Vue or React with Vite + Capacitor | 5 | 4 | 5 | 5 | 95 |
| TypeScript web client + Kotlin Multiplatform mobile client | 5 | 5 | 3 | 3 | 82 |
| Expo with React Native for Web | 4 | 4 | 4 | 4 | 80 |
| Flutter across web and mobile | 3 | 4 | 4 | 5 | 78 |

Multiply each rating by its percentage weight, sum and divide by five.
Five means a direct fit, three means substantial integration work and one
means a major redesign. Browser fit measures access to semantic web controls
and browser storage. Mobile capture measures the work needed for a widget to
record with the dashboard closed. First release measures how much platform
work precedes daily use. Reuse measures how much of the first interface and
domain logic carries over to the mobile app. The ratings assume equal
competence with each option. Runtime speed requires measurement.

The mobile capture rating favors a direct Android implementation. Capacitor,
Expo and Flutter still need coordination between native actions and the app.
If the native code grows to own most of the application, the reuse advantage
shrinks. For example, weighting mobile capture at 55%, browser at 25%, first
release at 10% and reuse at 10% puts Kotlin Multiplatform at 92 and the two
Capacitor options at 89. The original weights reflect the agreed web release
before the separate phone app.

### Why the top two tie

[Vue](https://vuejs.org/guide/typescript/overview) and
[React](https://react.dev/learn/build-a-react-app-from-scratch) both support a
TypeScript application built with [Vite](https://vite.dev/guide/static-deploy).
They can use the same local store and mobile integration as Svelte. The
decision comes down to conventions. I would pick SvelteKit for its
[static output](https://svelte.dev/docs/kit/adapter-static),
[service worker integration](https://svelte.dev/docs/kit/service-workers)
and [accessibility warnings](https://svelte.dev/docs/svelte/compiler-warnings).
These reduce the number of separate setup decisions. Keyboard and screen
reader tests and an explicit cache policy are still required.

### When another option wins

- [Kotlin Multiplatform](https://kotlinlang.org/docs/multiplatform/supported-platforms.html)
  is the strongest alternative if recording and synchronization move mainly
  into native mobile code. A separate web interface preserves browser quality
  but adds a second interface and earlier decisions about shared models.
- [Expo](https://docs.expo.dev/workflow/web/) becomes more attractive if native
  screens ship alongside the web client. Its [PWA guide](https://docs.expo.dev/guides/progressive-web-apps/)
  requires an explicit web caching setup. Budget for platform-specific widget work.
- [Flutter](https://docs.flutter.dev/platform-integration/web/faq) offers one
  interface across platforms. We would own the offline service worker and
  validate web accessibility and startup on our target browsers. Android
  features still need [platform integration](https://docs.flutter.dev/platform-integration/platform-channels).

## From one tap to a synchronized record

1. **Browser.** Cache versioned public application files with a service worker.
   Keep personal data out of that cache. Save an encrypted record and its
   pending sync operation in one [IndexedDB transaction](https://developer.mozilla.org/en-US/docs/Web/API/IndexedDB_API/Using_IndexedDB).
   Confirm the local save before waiting for a network response. Retry on
   reopen or reconnect. The [offline and trust boundaries](overview.md)
   also apply when the PWA is installed on a phone.
2. **Sync.** Describe a small versioned interface in
   [OpenAPI](https://learn.microsoft.com/en-us/aspnet/core/fundamentals/openapi/overview?view=aspnetcore-10.0).
   Derive the owner from the authenticated session. Check device access for
   every read and write. Enforce a unique operation identifier per owner.
   Retry the same operation without duplicating it. A new tap gets a new
   identifier. Return encrypted changes after an account-specific cursor.
   Preserve corrections when offline devices reconnect.
3. **Mobile later.** [Capacitor](https://capacitorjs.com/docs/basics/workflow)
   bundles the web build. On Android, both the [native plugin](https://capacitorjs.com/docs/plugins/android)
   and a [Glance widget callback](https://developer.android.com/develop/ui/compose/glance/user-interaction)
   call one Kotlin recording module. Evaluate [Room](https://developer.android.com/training/data-storage/room)
   to store records after encryption. Keep one queue in the packaged app.
   Treat a browser client on the same phone as a separate enrollment. Before
   switching, check for pending changes that still exist only in the browser.
   Reuse TypeScript for the dashboard and scoring. Run identical capture
   fixtures against the TypeScript and Kotlin paths.

## Server choices

| Option | Main benefit | Cost or reason to revisit |
| --- | --- | --- |
| ASP.NET Core on [.NET 10 with long-term support](https://dotnet.microsoft.com/en-us/platform/support/policy/dotnet-core) | [Identity](https://learn.microsoft.com/en-us/aspnet/core/security/authentication/identity-api-authorization?view=aspnetcore-10.0) and [resource authorization](https://learn.microsoft.com/en-us/aspnet/core/security/authorization/resource-based?view=aspnetcore-10.0) address account management and owner checks. | Adds C# tooling. Account login and content decryption remain separate. |
| [Fastify with TypeScript](https://fastify.dev/docs/latest/Reference/TypeScript/) | One language for the initial clients and server. | Choose and integrate an identity solution. The server has little use for the client-only scoring rules. |
| [Go](https://go.dev/doc/tutorial/compile-install) | A compiled service with a simple deployment path. | Reconsider if an external identity provider handles account management and the service mainly relays encrypted changes. |

The [server database comparison](decisions/002-server-database.md) revisits
the original SQLite preference and defines the account isolation tests.

## Evidence needed before commitment

Use synthetic accounts and a single repeatable break. The first experiment
should exercise storage, unlocking and sync before building the full dashboard.

| Check | Evidence needed | Consequence of failure |
| --- | --- | --- |
| Web client trust and login | A trusted web publisher can connect to a separately hosted sync instance with [third-party cookies blocked](https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/CORS#third-party_cookies). The sync operator cannot change the client or enroll a device unilaterally. | Revisit delivery and authentication before using personal data. |
| Protected offline restart | Save offline, close the browser, reopen offline, unlock and correct. No plaintext, credentials or usable decryption keys in browser storage. Handle failed saves visibly. | Revisit the unlock and persistence design. Changing the interface framework alone will not solve it. |
| Isolation and retries | Reconnect twice. A second device sees one event. A different account cannot read, overwrite or receive it. A revoked device gets no new changes. | Block daily use until fixed. |
| Android integration before mobile commitment | With the app process absent, record offline via a widget, revoke a shortcut and retry a stale notification. Apply [D-028](overview.md#mobile-quick-actions-and-device-lock) and respect operating system restrictions. | Reconsider the native boundary if ordinary unlocked recording requires opening the dashboard. A background handler may start the process. |

Use [Vitest](https://vitest.dev/guide/) for domain examples,
[Playwright](https://playwright.dev/docs/api/class-browsercontext#browser-context-set-offline)
for browser workflows and [ASP.NET Core integration tests](https://learn.microsoft.com/en-us/aspnet/core/test/integration-tests?view=aspnetcore-10.0)
against a disposable database. Confirm restart and widget behavior on real
devices. Keep the encryption protocol and library choice pending a separate
review of device enrollment, recovery, revocation and future trusted sharing.
