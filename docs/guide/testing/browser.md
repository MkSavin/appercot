# Browser testing

The Playwright suite drives the built SPA through visible controls and the same fixture API used by SDK tests. Scenarios that do not test authentication establish the session through GraphQL and browser-context cookies; the form itself remains covered by `spa`, localization, onboarding, and sign-in return scenarios. Five named projects cover `desktop-chromium`, `desktop-firefox`, `desktop-webkit`, `mobile-chromium`, and `mobile-webkit`. Tests within a project remain serial because each scenario resets server state.

```bash
export BOT_APPERCOT_TEST_ENDPOINT='http://127.0.0.1:12345'
export BOT_APPERCOT_TEST_TOKEN='test-control-token'
export ADMIN_PASSWORD='password123'
bun packages/test/node_modules/@playwright/test/cli.js install chromium firefox webkit
bun run --filter '@appercot/test' test:browser -- --project=desktop-chromium
bun run --filter '@appercot/test' test:browser
bun run --filter '@appercot/test' test:browser -- --headed --project=desktop-webkit
```

Use one project for quick iteration and the full matrix before release. Keep `workers: 1` while tests share an endpoint. The `run-compatibility.ts --browser-only` and `--with-browser` commands instead start an isolated CLI and SQLite database for every selected project, then run projects in parallel. They use up to three concurrent runners locally and two in CI; set `APPERCOT_TEST_CONCURRENCY` to override the limit. Each project writes results under `test-results/<project>` so failure screenshots and axe reports do not overwrite one another.

GitHub Actions builds the SPA once. Each Playwright project downloads that build, installs its browser and runs on a separate Ubuntu runner with a 15-minute job limit. A failing project uploads its own screenshots and reports. Axe scans run in desktop and mobile Chromium; functional, keyboard, layout, and storage scenarios still run in every browser project. Full traces are disabled because Playwright network traces can contain login passwords and bot tokens; do not attach unsanitized traces.

Network-interception scenarios block service workers because mobile WebKit can bypass page routes for controlled pages. The dedicated PWA scenario enables the service worker explicitly. Touch-only WebKit checks do not require programmatic button/list focus, which iOS may reject outside a keyboard interaction; desktop projects still assert focus restoration and search-target focus.

## Automated coverage

- Login → chat → send → settings runs in every project.
- RU/EN selection works before and after authentication, survives reload, updates `html lang`, shows a globe and language codes in full/compact selectors, and is scanned at login, validation error, chat, notification menu, settings, dark theme, reduced motion, and catalog states. Geometry assertions cover auth logo/select alignment, password-control sizing, fixed rail width and pointer cursors.
- Axe checks `wcag2a`, `wcag2aa`, `wcag21a`, and `wcag21aa` without global rule suppressions. Full violation details attach only on failure.
- Keyboard and layout scenarios cover Shift+Enter, IME-safe Enter, dialog/menu focus, narrow 320 px layouts, coarse-pointer targets, long URLs, history position, and incoming messages near and away from the tail.
- Onboarding runs one real SDK fixture in each project's matching viewport: concealed token reveal/copy, clipboard fallback, manual connection retry and live presence, equal create-form CTA sizes, focus restoration, checklist collapse and aggregate 3/3 progress, opening the chat, and a real `/start` reply.
- Bot-settings scenarios cover endpoint display, manual connection failure, token reset, stop/resume confirmation, username-gated permanent deletion and return to an updated bot list.
- Account-settings scenarios use two independent browser sessions: the current session has no individual end action, End all revokes only the other session, and logout remains separate from the account danger zone.
- Outbox scenarios exercise real IndexedDB and server history: draft reload, offline send followed by reconnect, a response lost after the server commit, two sending tabs, and denied-storage fallback. Final server counts prevent optimistic rows from hiding duplicates.
- Media scenarios upload real fixture files through XHR: mobile multi-file selection with one caption, previews, bounded progress, navigation during upload, keyboard cancel/retry, paste, drag-and-drop, object URL cleanup, and idempotent reload after a lost response.
- Notification scenarios cover profile-only mute reload and expiry, unread navigation through `/?filter=unread`, cross-tab resume, mobile profile synchronization, and keyboard focus return.
- Catalog scenarios cover query and tag filters, deep-linked details, unavailable bots, add failure and retry, single-chat creation under repeated CTA clicks, and existing-chat navigation.
- Message-search scenarios use more than 120 real messages: RU/EN content, result pagination, bounded context jumps, earlier/later/latest navigation, unread preservation, refresh, failure retry, mobile layout and keyboard focus. Ctrl/Cmd+Shift+F uses physical `KeyF` in RU/EN layouts and replaces the bot header with search. Repeating the chord or pressing Escape closes search, whose close control retains the trigger position. An empty query renders no results or placeholder panel. Search uses prefix token matching, not stemming or arbitrary substring matching.
- A Chromium-only service-worker scenario verifies that the production app shell reloads while the browser is offline.

Emulation does not prove physical-device safe areas, virtual keyboard behavior, installed PWA lifecycle, screen-reader output, push delivery, or codec support. Complete the [manual release checklist](manual-release.md) for those behaviors.

## Localization resources

Every namespace in `apps/web/src/shared/config/locales/ru` has an English mirror in `locales/en`. Add both resources with the same nested keys and interpolation variables. Use locale-specific i18next plural categories, numeric `count`, and `Trans` with React components for rich text rather than HTML in JSON. The localization test checks namespace/key parity, variables, empty values, RU/EN plurals, shared and React translations, and locale-aware dates.

The browser preference key is `appercot:locale:v1`; valid values are `ru` and `en`, with RU as default and fallback. It is independent of the account and survives logout. Push subscriptions carry the same allowlisted locale for server-generated fallback text; bot names and user content are not translated.

## Reset before each scenario

```ts
const client = new AppercotTestClient({ endpoint, token })

test.beforeEach(async () => {
  await client.ready()
  await client.flushState()
})
```

Reset revokes old sessions and refreshes SPA synchronization. Create page state only after the reset completes. Keep browser tests serial when they share one endpoint.

## Use stable selectors

Use the typed registry in `apps/web/src/shared/lib/test-ids.ts` and the `testId(...)` helper for application changes. Do not select translated text, CSS layout classes, or element positions. Small helpers in `packages/test/test/browser/helpers.ts` provide fixture login, selectors, language switching, and axe assertions without hiding the user scenario.

```ts
import { testIds } from './path/to/test-ids'

const selector = (id: string) => `[data-test-id="${id}"]`

await page.locator(selector(testIds.auth.login.username)).fill(user.username)
await page.locator(selector(testIds.navigation.settings)).click()
```

Static IDs cover navigation, authentication, localization, history, search, composer, settings, and dialogs. Dynamic IDs use server IDs and zero-based keyboard button coordinates. Put the attribute on the actual interactive control and scope repeated dialog controls by their active container.

Before adding a selector or fixture, search the existing registry and test environment. Extend the shared contract instead of introducing a parallel naming scheme.
