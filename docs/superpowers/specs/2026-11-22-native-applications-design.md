# Native Applications Design

## Goal

Deliver convenient universal Appercot clients for iOS, Android, macOS, Windows and Linux while preserving the existing React PWA and avoiding parallel implementations of chat, administration and synchronization.

Users select any compatible self-hosted Appercot server in one official application per operating system. White-label builds are not part of this design.

## Decisions

- Use Capacitor for iOS and Android.
- Use Tauri 2 for macOS, Windows and Linux.
- Reuse the existing React UI, Feature-Sliced modules, GraphQL operations, Zustand store, synchronization logic and responsive layouts.
- Keep the web application fully supported, including cookie authentication, PWA installation and Web Push.
- Provide basic offline support: recent chats and messages, drafts and durable outgoing messages survive restart; the full server archive and global offline search do not.
- Support one active server/account pair at a time. Switching accounts is explicit; simultaneous multi-account operation is not included.
- Require HTTPS for production native connections. HTTP is accepted only for loopback development.
- Use an optional push relay for official mobile applications. Without it, native remote push is unavailable; WebSocket behavior and Web Push remain functional.

## Alternatives considered

### Capacitor and Tauri — selected

This keeps the DOM/React interface and uses mature Capacitor mobile plugins together with small system-WebView desktop bundles. Platform differences are concentrated in adapters.

### Tauri for every platform

This would use one toolkit, but mobile push, storage and release integration would require more custom work and carry more implementation risk.

### React Native/Expo and Tauri

This could provide a more native mobile interface, but the DOM, Radix, wouter and Tailwind UI would need a separate implementation. It conflicts with the requirement to avoid a large rewrite.

## Repository architecture

The existing `apps/web` remains the owner of shared screens and client behavior. It gains an exported asynchronous application bootstrap rather than being copied or moved wholesale.

New components:

- `packages/client-runtime`: platform contracts, normalized server configuration, versioned local snapshot schemas and shared deep-link parsing. It contains no DOM or native plugin implementation.
- `apps/mobile`: Capacitor configuration, native iOS/Android projects and runtime adapters.
- `apps/desktop`: Tauri configuration, Rust commands/capabilities and desktop runtime adapters.
- `apps/push-relay`: optional stateless relay from self-hosted servers to APNs and FCM.
- `apps/web`: existing PWA plus the web runtime adapter and IndexedDB persistence.

The mobile and desktop Vite entries import the web bootstrap and supply a runtime implementation. Native-only packages are dependencies of their shell, not of the web bundle. The existing `@appercot/protocol` remains the source of wire schemas.

Runtime contracts cover:

- runtime identity and production/development mode;
- selected server origin and client compatibility information;
- session token retrieval, storage and deletion;
- authenticated fetch and WebSocket construction;
- local account/chat/outbox persistence;
- application foreground/background events;
- notification permission, registration and clicks;
- deep links, external URLs and native file save/share operations.

## Server discovery and connection

A public `GET /api/client-info` endpoint returns the server version, client protocol version, minimum supported client version, canonical public origin and native push availability. It returns no account or deployment secrets.

The server setup screen normalizes the entered URL, removes paths and credentials, enforces the HTTPS rule and queries client-info before saving the origin. Incompatible servers produce a blocking explanation; unreachable servers preserve the entered value for correction.

Only normalized `http(s)` origins are accepted. A notification or deep link cannot add a new server silently. A link can switch only to an already configured origin after explicit user confirmation when another account is active.

## Authentication and transport

### Web

The current `sid` HttpOnly, SameSite=Lax cookie remains unchanged. The web client never receives a bearer token.

### Native applications

Login and registration can return a nullable native session token only for requests whose validated Origin and client marker identify an official native shell. Other responses never expose it. The server continues storing only the token hash.

The token is kept in iOS Keychain, Android Keystore-backed storage and the desktop operating system keyring. It may be held in JavaScript memory while the client runs, but is never written to localStorage, IndexedDB, snapshots, logs or URLs. Production native pages load only bundled local code.

GraphQL, upload and media requests use absolute URLs derived from the selected origin and add `Authorization: Bearer …`. The existing server session lookup accepts either the web cookie or a valid bearer token. Media preview and original components use the authenticated runtime transport rather than unauthenticated relative URLs.

The user WebSocket supports an initial `{ t: 'auth', token }` frame for native clients. An unauthenticated socket has a short authentication deadline and cannot send focus or heartbeat frames. Successful authentication produces `{ t: 'ready' }`; only then does the client start synchronization and heartbeats. Cookie-authenticated web sockets receive the same ready frame without an auth frame. Expired or invalid sessions close with the existing unauthorized behavior.

### CORS and CSP

Native API requests use an explicit allowlist of official Capacitor and Tauri origins, with OPTIONS handling and only required methods/headers. Credentialed wildcard CORS is forbidden. Native bearer requests do not depend on cross-site cookies.

The existing same-origin web CSP remains in force. Native HTML receives a separate restrictive CSP that permits connections to user-selected HTTPS/WSS servers but loads scripts only from the bundled application. External links open in the system browser.

## Offline state and message flow

### Storage layout

Every record is scoped by a non-reversible filesystem-safe hash of normalized server origin and user id. Tokens are not part of the local database.

The storage contract supports:

- account snapshot: session presentation data, sorted chats, checkpoint, drafts, pins and schema version;
- per-chat bounded message cache;
- durable outbox entries and their attachment state;
- deletion of one account and all of its cached binaries.

Native adapters use private application files with atomic temporary-file-plus-rename writes. Separate files prevent every incoming message from rewriting the entire account cache. The web adapter uses IndexedDB with the same contract. The mobile cache is excluded from cloud backup; server history remains authoritative.

Cache restoration validates the versioned schema. An invalid or evicted cache is discarded and rebuilt from the server. Invalid outbox data is not silently deleted: it is isolated for diagnostics and the user receives a recovery error.

### Startup and synchronization

Startup restores the selected origin and native token, then renders the local snapshot before network synchronization. The existing session bootstrap and `synchronizeChatState` remain authoritative and reconcile the snapshot with the server. A stale response from a previous origin, account or session cannot modify current state.

Foreground/resume triggers synchronization and reconnect. Mobile backgrounding stops active reconnect/heartbeat work and persists pending state; resume performs catch-up. The server checkpoint and per-account isolation invariants remain unchanged.

### Outbox

Text and attachment sends receive the existing random `clientId` before persistence. The outbox is written before the network attempt. A reconnect retries with the same id, preserving server idempotency.

For attachments, the selected Blob is stored locally before upload. After a successful upload, the returned file id is persisted immediately so restart does not upload it again. The message is sent only after its attachment has a file id. Logout or explicit message cancellation removes the associated local binary.

Drafts and outbox writes are immediate; visual snapshot writes are debounced. Existing limits on cached inactive chats and messages remain, while pending/failed local messages are retained. Storage failure leaves the composer content intact and reports that durability is unavailable.

## Mobile application

### Base experience

The Capacitor application reuses current narrow-screen layouts and adds:

- server selection and account restoration;
- safe-area, virtual keyboard and touch-target verification;
- Android hardware back integration with router/dialog state;
- foreground/resume synchronization and background suspension;
- native file selection, download and share behavior;
- localized error states for offline, incompatible server, denied permission and expired session.

The existing lazy routes, measured message window, preview concurrency limit and bounded cache remain in use. Native modules are excluded from web builds.

### Native push

APNs/FCM device tokens are registered against the active server and session through validated GraphQL input. Native registrations are stored separately from Web Push subscriptions and contain provider, installation id, device token, user/session ownership and timestamps. Token refresh replaces the registration. Logout removes it.

For each eligible bot message, the server honors chat notification settings and sends the relay only:

- destination device token and provider;
- normalized server id;
- chat id used as the notification group/tag;
- a generic localized notification key such as `new_message`;
- silent/sound preference where the provider supports it.

It does not send bot name, message text, media, username or message content. The relay authenticates the self-hosted server, applies rate limits and forwards to APNs/FCM. It is stateless apart from operational rate-limit state and does not retain message or account data. Invalid provider tokens are reported so the server can remove stale registrations.

A notification tap selects the chat only when its server id matches the configured server. Opening the application synchronizes actual message content from that server. A remote push is not treated as a trusted message update.

The official application requires an Apple Developer account, APNs key, Firebase project and release signing. The relay requires its own deployment and secret management. These are release prerequisites, not credentials embedded in the web client.

### Deep links

The application supports `appercot://` links and verified HTTPS Universal Links/App Links. Self-hosted servers may serve the official app association documents at:

- `/.well-known/apple-app-site-association`;
- `/.well-known/assetlinks.json`.

Only existing safe application routes are accepted. External return URLs, token-bearing URLs and unconfigured server origins are rejected.

## Desktop application

The Tauri application provides:

- one main window and single-instance behavior;
- native menus and existing layout-independent keyboard shortcuts;
- optional close-to-tray behavior with an explicit Quit action;
- WebSocket-driven system notifications that are suppressed for the visible active chat;
- notification click navigation and synchronization;
- native download destination selection;
- custom-scheme deep links delivered to the running instance;
- signed update checks, user-visible update status and controlled relaunch.

Remote mobile push is not required for a closed desktop application. Notification behavior while running uses the real user WebSocket and local system notifications.

Release artifacts:

- macOS: signed/notarized application and DMG, with signed updater archive;
- Windows: signed NSIS and MSI installers, with signed updater artifacts;
- Linux: AppImage, DEB and RPM; AppImage carries updater metadata.

Tauri capabilities allow only used commands and application windows. No self-hosted server process or server database is embedded.

## Error handling and privacy

- Offline mode displays cached data and connection state without presenting it as freshly synchronized.
- Unauthorized responses revoke local runtime state, stop sockets and require login; cached private data is cleared on explicit logout.
- Switching servers cannot leak snapshots, checkpoints, outbox entries or notification routes between accounts.
- Push, deep links and native command payloads are schema-validated.
- Logs do not contain bearer tokens, device tokens, message content or full authenticated URLs.
- Native token stores and private files use operating-system sandbox protections; this design does not claim end-to-end encryption or a separate encrypted local vault.
- The optional relay is documented as a third-party metadata path and can be omitted by a deployment.

## Verification

### Common and web regression

Run the existing documentation, lint, FSD, GraphQL, type and test checks, production build and real browser scenarios after each common milestone. Explicit scenarios cover cookie login, 2FA, Web Push, PWA loading, media upload/read, reconnect, offline restart/outbox, account cleanup and mobile/desktop browser layouts.

Add contract tests that run unchanged against IndexedDB and native-file storage test adapters. Add server tests for bearer authorization, native-only token issuance, CORS, unauthenticated WebSocket deadlines, ready/auth sequencing and cross-account isolation.

### Mobile

Compile Android and iOS in CI and exercise server setup, login, navigation, background/resume, restart/outbox and deep links on emulators where supported. Test APNs/FCM delivery and notification taps on physical devices, including denied permission, token refresh, killed application, logged-out account and disabled relay.

Profile cold start to cached content, active-chat scrolling, memory, storage growth and background network activity on representative physical devices.

### Desktop

Build each operating system from its native CI runner. Exercise single instance, tray, notifications, downloads, deep links and restart recovery in installed smoke builds. Verify signatures/notarization and test updates from a previous signed release, including Windows relaunch behavior and Linux AppImage updates.

Profile startup, memory and reconnect after sleep/wake on all three operating systems. A web performance regression check ensures native runtime code and dependencies are not included in the PWA bundle.

## Delivery sequence

1. Implement the common runtime, transport, persistence and offline foundation while keeping the web application releasable.
2. Build the Capacitor application through a usable offline-capable client, then add mobile platform integration and optional push relay.
3. Build the Tauri application through system integration, signed packages and updates.

After the common foundation, mobile and desktop work can proceed independently. Each plan must produce installable, testable increments rather than a single final integration step.
