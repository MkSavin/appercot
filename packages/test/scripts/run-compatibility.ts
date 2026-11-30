import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import browserConfig from '../playwright.config'

const workspace = resolve(import.meta.dir, '../../..')
const args = process.argv.slice(2)
const forwarded = args.includes('--') ? args.slice(args.indexOf('--') + 1) : []
const browserOnly = args.includes('--browser-only')
const withBrowser = args.includes('--with-browser')
const bunOnly = args.includes('--bun-only')
const browserPublicDir = resolve(workspace, 'apps/web/dist')
const runnerTimeoutMs = 300_000

type Command = string[]
type Task = () => Promise<void>

const readEndpoint = async (stream: ReadableStream<Uint8Array>) => {
  let timeout: ReturnType<typeof setTimeout> | undefined
  const read = async () => {
    const reader = stream.getReader()
    let text = ''
    while (!text.includes('\n')) {
      const next = await reader.read()
      if (next.done) break
      text += new TextDecoder().decode(next.value)
    }
    reader.releaseLock()
    // The CLI keeps stdout open after the handshake. Drain subsequent server output.
    void stream.pipeTo(new WritableStream()).catch(() => {})
    if (!text) throw new Error('Test server exited before reporting its endpoint')
    return (JSON.parse(text.split('\n', 1)[0] ?? '') as { endpoint: string }).endpoint
  }
  try {
    return await Promise.race([
      read(),
      new Promise<never>((_, reject) => {
        timeout = setTimeout(() => reject(new Error('Test server startup timed out')), 15_000)
      }),
    ])
  } finally {
    if (timeout) clearTimeout(timeout)
  }
}

const startTestServer = async (publicDir?: string) => {
  const temporary = await mkdtemp(join(tmpdir(), 'appercot-runner-'))
  let cli: ReturnType<typeof Bun.spawn> | undefined
  const stop = async () => {
    if (!cli) {
      await rm(temporary, { recursive: true, force: true })
      return
    }
    if (cli.exitCode === null) (cli.stdin as Bun.FileSink).end()
    let timeout: ReturnType<typeof setTimeout> | undefined
    const exited = await Promise.race([
      cli.exited.then(() => true),
      new Promise<false>((resolve) => {
        timeout = setTimeout(() => resolve(false), 5_000)
      }),
    ])
    if (timeout) clearTimeout(timeout)
    if (!exited && cli.exitCode === null) cli.kill('SIGKILL')
    await cli.exited
    await rm(temporary, { recursive: true, force: true })
  }
  try {
    await Bun.write(join(temporary, 'public/index.html'), '<html><body>Test SPA</body></html>')
    await writeFile(join(temporary, 'empty.env'), '')
    const config = join(temporary, 'config.json')
    await writeFile(
      config,
      JSON.stringify({
        server: {
          hostname: '127.0.0.1',
          port: 0,
          dataDir: join(temporary, 'data'),
          publicDir: publicDir ?? join(temporary, 'public'),
        },
        admin: { username: 'admin', password: 'test-admin-password' },
        users: [
          { id: 'user-alice', username: 'alice', displayName: 'Alice', password: 'alice-password' },
        ],
        bots: [
          {
            id: 'bot-echo',
            username: 'echo_bot',
            name: 'Echo',
            owner: 'alice',
            token: 'bot-echo:secret',
            commands: [{ name: 'start', description: 'Start', shortcut: 'Alt+S' }],
          },
        ],
        chats: [
          {
            id: 'chat-echo',
            user: 'alice',
            bot: 'echo_bot',
            messages: [{ id: 'message-ready', sender: 'bot', content: { text: 'Ready' } }],
          },
        ],
        test: { token: 'control-secret' },
      }),
    )
    const cliEnvironment: Record<string, string | undefined> = { ...process.env }
    for (const key of [
      'PORT',
      'DATA_DIR',
      'PUBLIC_URL',
      'ADMIN_USERNAME',
      'ADMIN_PASSWORD',
      'BOOTSTRAP_INVITE',
      'APPERCOT_CONFIG',
    ])
      delete cliEnvironment[key]
    cli = Bun.spawn(
      [
        process.execPath,
        '--env-file',
        join(temporary, 'empty.env'),
        'packages/test/src/cli.ts',
        '--config',
        config,
      ],
      { cwd: workspace, stdin: 'pipe', stdout: 'pipe', stderr: 'inherit', env: cliEnvironment },
    )
    return {
      endpoint: await readEndpoint(cli.stdout as ReadableStream),
      stop,
    }
  } catch (error) {
    await stop()
    throw error
  }
}

const runWithServer = async (name: string, command: Command, publicDir?: string) => {
  const started = performance.now()
  const server = await startTestServer(publicDir)
  try {
    const child = Bun.spawn(command, {
      cwd: workspace,
      env: {
        ...process.env,
        BOT_APPERCOT_TEST_ENDPOINT: server.endpoint,
        BOT_APPERCOT_TEST_TOKEN: 'control-secret',
        ADMIN_PASSWORD: 'test-admin-password',
      },
      stdout: 'inherit',
      stderr: 'inherit',
    })
    let timeout: ReturnType<typeof setTimeout> | undefined
    const exitCode = await Promise.race([
      child.exited,
      new Promise<null>((resolve) => {
        timeout = setTimeout(() => resolve(null), runnerTimeoutMs)
      }),
    ])
    if (timeout) clearTimeout(timeout)
    if (exitCode === null) {
      child.kill('SIGKILL')
      await child.exited
      throw new Error(`${name} timed out after ${runnerTimeoutMs / 1000}s`)
    }
    if (exitCode !== 0) throw new Error(`${name} exited with ${exitCode}`)
  } finally {
    await server.stop()
    console.info(`[${name}] ${((performance.now() - started) / 1000).toFixed(1)}s`)
  }
}

const browserOptions = () => {
  const available = (browserConfig.projects ?? []).map((project) => project.name)
  const selected: string[] = []
  const remaining: string[] = []
  for (let index = 0; index < forwarded.length; index += 1) {
    const argument = forwarded[index]
    if (!argument) continue
    if (argument === '--project') {
      const name = forwarded[++index]
      if (!name) throw new Error('--project requires a name')
      if (!available.includes(name)) throw new Error(`Unknown Playwright project: ${name}`)
      if (!selected.includes(name)) selected.push(name)
    } else if (argument.startsWith('--project=')) {
      const name = argument.slice('--project='.length)
      if (!available.includes(name)) throw new Error(`Unknown Playwright project: ${name}`)
      if (!selected.includes(name)) selected.push(name)
    } else remaining.push(argument)
  }
  return { projects: selected.length ? selected : available, remaining }
}

const browserTasks = (): Task[] => {
  const { projects, remaining } = browserOptions()
  return projects.map(
    (project) => () =>
      runWithServer(
        project,
        [
          'node',
          'packages/test/node_modules/@playwright/test/cli.js',
          'test',
          '--config',
          'packages/test/playwright.config.ts',
          ...remaining,
          `--project=${project}`,
          '--workers=1',
          `--output=${join(workspace, 'packages/test/test-results', project)}`,
          '--reporter=line',
        ],
        browserPublicDir,
      ),
  )
}

const tasks: Task[] = []
if (!browserOnly) {
  tasks.push(() =>
    runWithServer('bun', [
      process.execPath,
      'test',
      'packages/test/test/compatibility/bun.test.ts',
    ]),
  )
  if (!bunOnly) {
    tasks.push(
      () =>
        runWithServer('vitest', [
          'node',
          'packages/test/node_modules/vitest/vitest.mjs',
          'run',
          '--root',
          'packages/test',
          '--config',
          'vitest.config.ts',
        ]),
      () =>
        runWithServer('jest', [
          'node',
          '--experimental-vm-modules',
          'packages/test/node_modules/jest/bin/jest.js',
          '--config',
          'packages/test/jest.config.cjs',
          '--runInBand',
        ]),
    )
  }
}
if (browserOnly || withBrowser) tasks.push(...browserTasks())

const configuredConcurrency = Number(process.env.APPERCOT_TEST_CONCURRENCY)
const concurrency = process.env.APPERCOT_TEST_CONCURRENCY
  ? configuredConcurrency
  : process.env.CI
    ? 2
    : 3
if (!Number.isInteger(concurrency) || concurrency < 1)
  throw new Error('APPERCOT_TEST_CONCURRENCY must be a positive integer')

const failures: unknown[] = []
let nextTask = 0
const started = performance.now()
await Promise.all(
  Array.from({ length: Math.min(concurrency, tasks.length) }, async () => {
    while (nextTask < tasks.length) {
      const task = tasks[nextTask++]
      if (!task) return
      try {
        await task()
      } catch (error) {
        failures.push(error)
        console.error(error)
      }
    }
  }),
)
if (failures.length) throw new Error(`${failures.length} compatibility runners failed`)
console.info(
  `Compatibility runners completed in ${((performance.now() - started) / 1000).toFixed(1)}s`,
)
