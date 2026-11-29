import { TestFixtureError } from './errors'

interface BarrierOptions {
  beforeDrain?: () => void | Promise<void>
  afterReset?: () => void | Promise<void>
  drainTimeoutMs?: number
}

export class OperationBarrier {
  private readonly active = new Map<AbortController, string>()
  private readonly waiters = new Set<() => void>()
  private tail: Promise<void> = Promise.resolve()
  private pendingResets = 0
  private paused = false
  private readonly beforeDrainHandlers = new Set<() => void | Promise<void>>()
  private readonly afterResetHandlers = new Set<() => void | Promise<void>>()

  constructor(private readonly options: BarrierOptions = {}) {}

  onBeforeDrain(handler: () => void | Promise<void>) {
    this.beforeDrainHandlers.add(handler)
  }

  onAfterReset(handler: () => void | Promise<void>) {
    this.afterResetHandlers.add(handler)
  }

  get isResetting() {
    return this.paused
  }

  async run<Result>(
    operation: (signal: AbortSignal) => Result | Promise<Result>,
    label = 'operation',
  ): Promise<Result> {
    if (this.paused) throw this.resetError()
    const controller = new AbortController()
    this.active.set(controller, label)
    try {
      return await operation(controller.signal)
    } finally {
      this.active.delete(controller)
      if (!this.active.size) {
        for (const resolve of this.waiters) resolve()
        this.waiters.clear()
      }
    }
  }

  runReset<Result>(operation: () => Result | Promise<Result>): Promise<Result> {
    this.paused = true
    this.pendingResets += 1
    for (const controller of this.active.keys()) controller.abort()
    const result = this.tail.then(async () => {
      try {
        try {
          await this.options.beforeDrain?.()
          for (const handler of this.beforeDrainHandlers) await handler()
          while (this.active.size) {
            let timeout: ReturnType<typeof setTimeout> | undefined
            try {
              await Promise.race([
                new Promise<void>((resolve) => this.waiters.add(resolve)),
                new Promise<never>((_, reject) => {
                  timeout = setTimeout(() => {
                    reject(
                      new TestFixtureError(
                        503,
                        'TEST_RESET_DRAIN_TIMEOUT',
                        `Test operations did not drain: ${[...this.active.values()].join(', ')}`,
                      ),
                    )
                  }, this.options.drainTimeoutMs ?? 10_000)
                }),
              ])
            } finally {
              if (timeout) clearTimeout(timeout)
            }
          }
          return await operation()
        } finally {
          await this.options.afterReset?.()
          for (const handler of this.afterResetHandlers) await handler()
        }
      } finally {
        this.pendingResets -= 1
        if (!this.pendingResets) this.paused = false
      }
    })
    this.tail = result.then(
      () => {},
      () => {},
    )
    return result
  }

  private resetError() {
    return new TestFixtureError(503, 'TEST_RESET_IN_PROGRESS', 'Test state reset is in progress')
  }
}
