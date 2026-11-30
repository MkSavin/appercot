# Runner compatibility

The same integration scenario can run under Bun, Vitest, and Jest because `AppercotTestClient` uses standard `fetch`, timers, and typed HTTP calls.

## Run the included compatibility suite

From the repository root:

```bash
bun run --filter '@appercot/test' test:compatibility
```

The runner starts an independent CLI process, temporary configuration, and SQLite database for Bun, Vitest, and Jest, then runs all three concurrently. Each receives its own printed endpoint and control token, and every temporary directory is removed during teardown. It does not reuse `BOT_APPERCOT_TEST_ENDPOINT` from your shell. Vitest and Jest execute from the installed workspace packages without resolving or downloading another runner version. `APPERCOT_TEST_CONCURRENCY` overrides the runner limit; the default is three locally and two in CI. Server startup, runner execution, and shutdown have bounded timeouts so a failed reset cannot leave the compatibility command running indefinitely.

Automatic CI runs the SDK scenario with `bun packages/test/scripts/run-compatibility.ts --bun-only` and runs Playwright separately with `--browser-only`. To check all three SDK runners on GitHub, open **Actions → Full SDK compatibility → Run workflow** and select the branch to test.

The scenario covers a command, callback, chat reset, and SDK reconnect against real server state. The external CLI compatibility case is intentionally separate from ordinary `bun test` discovery.

## Adapt it to another runner

Use runner hooks only in the test file, not in shared scenario code:

```ts
export async function scenario(client: AppercotTestClient) {
  await client.ready()
  const before = await client.fixtures()
  await client.flushState()
  const after = await client.fixtures()
  // Assert with the runner or node:assert/strict.
}
```

Inject a custom standard `fetch` implementation through `AppercotTestClientOptions.fetch` only when the runtime requires it. The default is `globalThis.fetch`.

Stop every SDK instance in teardown. Otherwise a live socket can keep a runner process open or reconnect during a later reset.

For UI coverage, continue with [browser testing](browser.md).
