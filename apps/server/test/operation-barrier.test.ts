import { expect, test } from 'bun:test'
import { OperationBarrier } from '../src/test/barrier'

test('times out a stuck drain and accepts operations after the reset settles', async () => {
  const barrier = new OperationBarrier({ drainTimeoutMs: 10 })
  let release!: () => void
  const active = barrier.run(
    () =>
      new Promise<void>((resolve) => {
        release = resolve
      }),
    '/graphql',
  )
  const resetting = barrier.runReset(() => {})
  await expect(resetting).rejects.toMatchObject({
    code: 'TEST_RESET_DRAIN_TIMEOUT',
    message: 'Test operations did not drain: /graphql',
  })
  release()
  await active
  await expect(barrier.run(() => 'ready')).resolves.toBe('ready')
})
