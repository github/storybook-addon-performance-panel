import {useState} from 'react'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'
import {render} from 'vitest-browser-react'

import {formatPerformanceFindings} from '../core/performance-report'
import {PERF_EVENTS} from '../core/performance-types'

// ── Mock storybook channel (same pattern as performance-decorator-universal.browser.test.ts) ──

const mockChannel = {
  emit: vi.fn(),
  on: vi.fn(),
  off: vi.fn(),
}

vi.mock('storybook/preview-api', () => ({
  addons: {
    getChannel: () => mockChannel,
  },
}))

// ── Import modules after mocks are registered ───────────────────────────────

const previewCore = await import('../core/preview-core')
const {default: preview} = await import('../preview')
const {withPerformanceMonitor, afterEachPerformanceReport} = await import('../decorators/universal')
const {withReactProfiler} = await import('../decorators/react')
const {disableHeadlessCollection, enableHeadlessCollection, getStoryMetrics, getStoryPerformanceReport} =
  await import('../test')

// ── Helpers ─────────────────────────────────────────────────────────────────

const SUPPORTED_ENTRY_TYPES = new Set(
  typeof PerformanceObserver !== 'undefined' && Array.isArray(PerformanceObserver.supportedEntryTypes)
    ? PerformanceObserver.supportedEntryTypes
    : [],
)

const NEUTRAL_FRAME_BUDGETS = {
  fps: 0,
  maxFrameTime: 10_000,
  inferredDroppedFrames: 10_000,
  ...(SUPPORTED_ENTRY_TYPES.has('longtask') ? {longTasks: 10_000, totalBlockingTime: 10_000} : {}),
  ...(SUPPORTED_ENTRY_TYPES.has('long-animation-frame') ? {loafCount: 10_000, totalLoafBlockingDuration: 10_000} : {}),
}

type DecoratorContext = Parameters<typeof withPerformanceMonitor>[1]
type AfterEachContext = Parameters<typeof afterEachPerformanceReport>[0]

function makeCtx(overrides: Partial<DecoratorContext> = {}): DecoratorContext {
  return {
    id: 'test-story--default',
    parameters: {},
    argTypes: {},
    ...overrides,
  } as DecoratorContext
}

function getLatestChannelHandler(eventName: string): (...args: unknown[]) => void {
  const match = mockChannel.on.mock.calls.filter((call: unknown[]) => call[0] === eventName).at(-1)
  if (!match) {
    throw new Error(`No listener registered for channel event ${eventName}`)
  }
  return match[1] as (...args: unknown[]) => void
}

function getReportResponses(): {requestId: string; storyId?: string; report: unknown; reason?: string}[] {
  return mockChannel.emit.mock.calls
    .filter((call: unknown[]) => call[0] === PERF_EVENTS.REPORT_RESPONSE)
    .map((call: unknown[]) => call[1] as {requestId: string; storyId?: string; report: unknown; reason?: string})
}

/** Pin `performance.now()` to a controllable value without faking any other timer. */
function mockPerformanceNow(initial: number): {set: (value: number) => void; restore: () => void} {
  let now = initial
  const spy = vi.spyOn(performance, 'now').mockImplementation(() => now)
  return {
    set: value => {
      now = value
    },
    restore: () => {
      spy.mockRestore()
    },
  }
}

function waitForFrames(count = 3): Promise<void> {
  return new Promise(resolve => {
    let remaining = count
    const step = () => {
      remaining -= 1
      if (remaining <= 0) {
        resolve()
      } else {
        requestAnimationFrame(step)
      }
    }
    requestAnimationFrame(step)
  })
}

// ── Tests ───────────────────────────────────────────────────────────────────

describe('v2 test API, headless collection, React profiler composition, and report RPC', () => {
  beforeEach(() => {
    vi.stubGlobal('__STORYBOOK_PREVIEW__', {})
    vi.clearAllMocks()
    disableHeadlessCollection()
    previewCore.setActiveCore(null)
  })

  afterEach(() => {
    vi.useRealTimers()
    disableHeadlessCollection()
    const core = previewCore.getActiveCore()
    if (core) {
      core.stop()
      previewCore.setActiveCore(null)
    }
    vi.unstubAllGlobals()
  })

  describe('default zero-overhead behavior', () => {
    it('returns null from getStoryMetrics and getStoryPerformanceReport when no story is monitored', () => {
      expect(previewCore.getActiveCore()).toBeNull()
      expect(getStoryMetrics()).toBeNull()
      expect(getStoryPerformanceReport()).toBeNull()
    })

    it('keeps collectors stopped by default when neither panel nor headless mode is enabled', () => {
      withPerformanceMonitor(() => '<div />', makeCtx({id: 'zero-overhead--story'}))

      expect(previewCore.getActiveCore()?.manager.isRunning).toBe(false)
      expect(getStoryMetrics()?.storyId).toBe('zero-overhead--story')
    })
  })

  describe('enableHeadlessCollection', () => {
    it('starts collectors immediately without panel visibility, stays running after PANEL_VISIBILITY(false), and does not emit periodic METRICS_UPDATE', async () => {
      withPerformanceMonitor(() => '<div />', makeCtx({id: 'headless--story'}))
      expect(previewCore.getActiveCore()?.manager.isRunning).toBe(false)

      enableHeadlessCollection()
      expect(previewCore.getActiveCore()?.manager.isRunning).toBe(true)

      const handleVisibility = getLatestChannelHandler(PERF_EVENTS.PANEL_VISIBILITY)
      handleVisibility(true)
      handleVisibility(false)

      // Headless lease keeps collectors running even after the panel closes
      expect(previewCore.getActiveCore()?.manager.isRunning).toBe(true)

      mockChannel.emit.mockClear()
      await new Promise(resolve => setTimeout(resolve, 300))

      expect(mockChannel.emit).not.toHaveBeenCalledWith(PERF_EVENTS.METRICS_UPDATE, expect.any(Object))

      disableHeadlessCollection()
      expect(previewCore.getActiveCore()?.manager.isRunning).toBe(false)
    })
  })

  describe('withReactProfiler + withPerformanceMonitor', () => {
    it('captures React renders in getStoryMetrics().profilers and getStoryPerformanceReport().profilers', async () => {
      const storyId = 'react-counter--interactive'
      const ctx = makeCtx({id: storyId})

      function CounterStory() {
        const [count, setCount] = useState(0)
        return (
          <button
            type="button"
            onClick={() => {
              setCount(c => c + 1)
            }}
          >
            Count: {count}
          </button>
        )
      }

      const storyElement = withPerformanceMonitor(
        () => withReactProfiler(() => <CounterStory />, ctx),
        ctx,
      ) as React.ReactElement

      const screen = await render(storyElement)
      await screen.getByRole('button', {name: 'Count: 0'}).click()
      await expect.element(screen.getByRole('button', {name: 'Count: 1'})).toBeVisible()

      const profilerId = `Story(${storyId})`
      const snapshot = getStoryMetrics()
      const report = getStoryPerformanceReport()

      expect(snapshot?.storyId).toBe(storyId)
      expect(snapshot?.profilers[profilerId]).toBeDefined()
      expect(snapshot?.profilers[profilerId]?.reactMountCount).toBeGreaterThanOrEqual(1)
      expect(snapshot?.profilers[profilerId]?.reactPostMountUpdateCount).toBeGreaterThanOrEqual(1)
      expect(snapshot?.profilers[profilerId]?.reactRenderCount).toBeGreaterThanOrEqual(2)

      expect(report?.version).toBe(2)
      expect(report?.storyId).toBe(storyId)
      expect(report?.profilers[profilerId]).toEqual(snapshot?.profilers[profilerId])
    })

    it('returns immutable ReactMetrics snapshots that do not mutate on subsequent renders', async () => {
      const storyId = 'react-counter--immutable-snapshot'
      const ctx = makeCtx({id: storyId})

      function CounterStory() {
        const [count, setCount] = useState(0)
        return (
          <button
            type="button"
            onClick={() => {
              setCount(c => c + 1)
            }}
          >
            Count: {count}
          </button>
        )
      }

      const storyElement = withPerformanceMonitor(
        () => withReactProfiler(() => <CounterStory />, ctx),
        ctx,
      ) as React.ReactElement

      const screen = await render(storyElement)
      await screen.getByRole('button', {name: 'Count: 0'}).click()
      await expect.element(screen.getByRole('button', {name: 'Count: 1'})).toBeVisible()

      const profilerId = `Story(${storyId})`
      const snap1 = getStoryMetrics()
      const snap1Profiler = snap1?.profilers[profilerId]
      expect(snap1Profiler).toBeDefined()

      const initialRenderCount = snap1Profiler?.reactRenderCount ?? 0
      const initialUpdateDurations = [...(snap1Profiler?.reactUpdateDurations ?? [])]
      const initialCommitLagHistory = [...(snap1Profiler?.commitLagHistory ?? [])]
      expect(initialRenderCount).toBeGreaterThanOrEqual(2)
      expect(initialUpdateDurations.length).toBeGreaterThanOrEqual(1)
      expect(initialCommitLagHistory.length).toBeGreaterThanOrEqual(2)

      // Trigger a second post-mount render/commit
      await screen.getByRole('button', {name: 'Count: 1'}).click()
      await expect.element(screen.getByRole('button', {name: 'Count: 2'})).toBeVisible()

      const snap2 = getStoryMetrics()
      const snap2Profiler = snap2?.profilers[profilerId]
      expect(snap2Profiler?.reactRenderCount).toBeGreaterThan(initialRenderCount)
      expect(snap2Profiler?.reactUpdateDurations.length).toBeGreaterThan(initialUpdateDurations.length)
      expect(snap2Profiler?.commitLagHistory.length).toBeGreaterThan(initialCommitLagHistory.length)

      // Earlier snapshot must remain untouched
      expect(snap1Profiler?.reactRenderCount).toBe(initialRenderCount)
      expect(snap1Profiler?.reactUpdateDurations).toEqual(initialUpdateDurations)
      expect(snap1Profiler?.commitLagHistory).toEqual(initialCommitLagHistory)
    })
  })

  describe('cross-bundle module copy', () => {
    it('shares active core and headless flag with a separate module instance', async () => {
      // @ts-expect-error -- query string creates a distinct Vite module instance to verify Symbol.for state sharing
      const previewCoreCopy = (await import('../core/preview-core?copy')) as typeof previewCore

      // Verify this really is a distinct module copy
      expect(previewCoreCopy.getActiveCore).not.toBe(previewCore.getActiveCore)

      withPerformanceMonitor(() => '<div />', makeCtx({id: 'cross-bundle--story'}))

      expect(previewCoreCopy.getActiveCore()).toBe(previewCore.getActiveCore())

      previewCoreCopy.setHeadlessCollection(true)
      expect(previewCore.isHeadlessCollectionEnabled()).toBe(true)
      expect(previewCore.getActiveCore()?.manager.isRunning).toBe(true)

      disableHeadlessCollection()
      expect(previewCoreCopy.isHeadlessCollectionEnabled()).toBe(false)
      expect(previewCore.getActiveCore()?.manager.isRunning).toBe(false)
    })
  })

  describe('globalThis.__STORYBOOK_PERFORMANCE__', () => {
    it('exposes getMetrics, getReport, getSummaryReport, enableHeadlessCollection, and disableHeadlessCollection', () => {
      const bridge = globalThis.__STORYBOOK_PERFORMANCE__
      expect(bridge).toBeDefined()
      expect(Object.isFrozen(bridge)).toBe(true)
      expect(typeof bridge?.getMetrics).toBe('function')
      expect(typeof bridge?.getReport).toBe('function')
      expect(typeof bridge?.getSummaryReport).toBe('function')
      expect(typeof bridge?.enableHeadlessCollection).toBe('function')
      expect(typeof bridge?.disableHeadlessCollection).toBe('function')

      withPerformanceMonitor(() => '<div />', makeCtx({id: 'bridge--story'}))
      expect(previewCore.getActiveCore()?.manager.isRunning).toBe(false)

      bridge?.enableHeadlessCollection()
      expect(previewCore.getActiveCore()?.manager.isRunning).toBe(true)
      expect(bridge?.getMetrics()?.storyId).toBe('bridge--story')
      expect(bridge?.getReport()).toMatchObject({version: 2, storyId: 'bridge--story'})

      previewCore.getActiveCore()?.manager.reportRender({
        profilerId: 'Story(bridge--story)',
        storyId: 'bridge--story',
        phase: 'update',
        actualDuration: 8,
        baseDuration: 8,
        startTime: 10,
        commitTime: 18,
      })

      const summary = bridge?.getSummaryReport()
      expect(summary).toMatchObject({version: 2, detail: 'summary', storyId: 'bridge--story'})
      expect(summary ? 'lastInteraction' in summary.metrics : true).toBe(false)
      expect(summary ? 'commitLagHistory' in (summary.profilers['Story(bridge--story)'] ?? {}) : true).toBe(false)

      // Programmatic budgets override works on both getReport() and getSummaryReport()
      const strictSummary = bridge?.getSummaryReport({budgets: {reactPostMountMaxDuration: 5}})
      expect(strictSummary?.status).toBe('failed')
      expect(strictSummary?.findings).toEqual([
        expect.objectContaining({metric: 'reactPostMountMaxDuration', status: 'error', threshold: 5}),
      ])

      bridge?.disableHeadlessCollection()
      expect(previewCore.getActiveCore()?.manager.isRunning).toBe(false)
    })
  })

  describe('afterEachPerformanceReport', () => {
    it('does nothing when neither headless nor parameters.performancePanel.report is enabled', async () => {
      const addReport = vi.fn()
      const ctx = makeCtx({id: 'after-each--inactive'})
      withPerformanceMonitor(() => '<div />', ctx)

      await afterEachPerformanceReport({
        ...ctx,
        reporting: {addReport},
      } as unknown as AfterEachContext)

      expect(addReport).not.toHaveBeenCalled()
    })

    it('attaches a version 2 performance report with measurement metadata after settling frames when headless collection is enabled', async () => {
      enableHeadlessCollection()
      const addReport = vi.fn()
      const ctx = makeCtx({
        id: 'after-each--headless',
        parameters: {performancePanel: {budgets: NEUTRAL_FRAME_BUDGETS}},
      })
      withPerformanceMonitor(() => '<div />', ctx)

      await afterEachPerformanceReport({
        ...ctx,
        reporting: {addReport},
      } as unknown as AfterEachContext)

      expect(addReport).toHaveBeenCalledOnce()
      expect(addReport).toHaveBeenCalledWith({
        type: 'performance',
        version: 2,
        result: expect.objectContaining({
          version: 2,
          storyId: 'after-each--headless',
          status: 'passed',
          measurement: expect.objectContaining({
            collecting: true,
            observedFrames: expect.any(Number) as unknown,
            windowMs: expect.any(Number) as unknown,
            frameBudget: expect.any(Number) as unknown,
          }) as unknown,
        }) as unknown,
        status: 'passed',
      })

      const call = addReport.mock.calls[0]?.[0] as {result: {measurement: {observedFrames: number; windowMs: number}}}
      expect(call.result.measurement.observedFrames).toBeGreaterThanOrEqual(1)
      expect(call.result.measurement.windowMs).toBeGreaterThanOrEqual(0)
    })

    it('uses an independent report lease for parameters.performancePanel.report that survives disableHeadlessCollection()', async () => {
      const addReport = vi.fn()
      const ctx = makeCtx({
        id: 'after-each--param-report',
        parameters: {performancePanel: {report: true, settleMs: 25, budgets: NEUTRAL_FRAME_BUDGETS}},
      })
      withPerformanceMonitor(() => '<div />', ctx)

      expect(previewCore.getActiveCore()?.manager.isRunning).toBe(true)

      // Disabling headless must NOT stop a story that holds an independent 'report' lease
      enableHeadlessCollection()
      disableHeadlessCollection()
      expect(previewCore.getActiveCore()?.manager.isRunning).toBe(true)

      await afterEachPerformanceReport({
        ...ctx,
        reporting: {addReport},
      } as unknown as AfterEachContext)

      expect(addReport).toHaveBeenCalledOnce()
      expect(addReport).toHaveBeenCalledWith({
        type: 'performance',
        version: 2,
        result: expect.objectContaining({
          version: 2,
          storyId: 'after-each--param-report',
          measurement: expect.objectContaining({
            collecting: true,
            windowMs: expect.any(Number) as unknown,
          }) as unknown,
        }) as unknown,
        status: 'passed',
      })
      const call = addReport.mock.calls[0]?.[0] as {result: {measurement: {windowMs: number}}}
      expect(call.result.measurement.windowMs).toBeGreaterThanOrEqual(20)
    })

    it('skips reporting when parameters.performancePanel.disable is true even with headless enabled', async () => {
      enableHeadlessCollection()
      const addReport = vi.fn()
      const ctx = makeCtx({
        id: 'after-each--disabled',
        parameters: {performancePanel: {disable: true, report: true}},
      })
      withPerformanceMonitor(() => '<div />', ctx)

      await afterEachPerformanceReport({
        ...ctx,
        reporting: {addReport},
      } as unknown as AfterEachContext)

      expect(addReport).not.toHaveBeenCalled()
    })

    it('does not throw for failOnError in interactive Storybook Preview when headless collection is off', async () => {
      const addReport = vi.fn()
      const storyId = 'after-each--fail-on-error-interactive'
      const ctx = makeCtx({
        id: storyId,
        parameters: {performancePanel: {report: true, failOnError: true, budgets: NEUTRAL_FRAME_BUDGETS}},
      })
      withPerformanceMonitor(() => '<div />', ctx)

      previewCore.getActiveCore()?.manager.reportRender({
        profilerId: `Story(${storyId})`,
        storyId,
        phase: 'update',
        actualDuration: 28,
        baseDuration: 28,
        startTime: 10,
        commitTime: 38,
      })

      await expect(
        afterEachPerformanceReport({
          ...ctx,
          reporting: {addReport},
        } as unknown as AfterEachContext),
      ).resolves.toBeUndefined()

      expect(addReport).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'performance',
          version: 2,
          status: 'failed',
        }),
      )
    })

    it('throws a formatted error when failOnError is true outside Storybook Preview and the evaluated status is failed', async () => {
      vi.unstubAllGlobals()
      const addReport = vi.fn()
      const storyId = 'after-each--fail-on-error'
      const ctx = makeCtx({
        id: storyId,
        parameters: {performancePanel: {report: true, failOnError: true, budgets: NEUTRAL_FRAME_BUDGETS}},
      })
      withPerformanceMonitor(() => '<div />', ctx)

      // Record a slow React update (> 16ms warning threshold) so the report evaluates to 'failed'
      previewCore.getActiveCore()?.manager.reportRender({
        profilerId: `Story(${storyId})`,
        storyId,
        phase: 'update',
        actualDuration: 28,
        baseDuration: 28,
        startTime: 10,
        commitTime: 38,
      })

      expect(getStoryPerformanceReport()?.status).toBe('failed')

      let thrown: unknown
      try {
        await afterEachPerformanceReport({
          ...ctx,
          reporting: {addReport},
        } as unknown as AfterEachContext)
      } catch (error) {
        thrown = error
      }

      expect(addReport).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'performance',
          version: 2,
          status: 'failed',
        }),
      )
      const reported = (addReport.mock.calls[0]?.[0] as {result: Parameters<typeof formatPerformanceFindings>[0]})
        .result
      expect(thrown).toBeInstanceOf(Error)
      expect((thrown as Error).message).toBe(formatPerformanceFindings(reported))
    })

    it('honors parameters.performancePanel.budgets in afterEachPerformanceReport and getStoryPerformanceReport()', async () => {
      vi.unstubAllGlobals()
      // Tighter custom budget triggers failOnError on a value that passes default thresholds
      const strictAddReport = vi.fn()
      const strictStoryId = 'after-each--budget-strict'
      const strictCtx = makeCtx({
        id: strictStoryId,
        parameters: {
          performancePanel: {
            report: true,
            failOnError: true,
            budgets: {...NEUTRAL_FRAME_BUDGETS, reactPostMountMaxDuration: 5},
          },
        },
      })
      withPerformanceMonitor(() => '<div />', strictCtx)
      await waitForFrames()

      previewCore.getActiveCore()?.manager.reportRender({
        profilerId: `Story(${strictStoryId})`,
        storyId: strictStoryId,
        phase: 'update',
        actualDuration: 7,
        baseDuration: 7,
        startTime: 10,
        commitTime: 17,
      })

      const strictReport = getStoryPerformanceReport()
      expect(strictReport?.status).toBe('failed')
      expect(strictReport?.findings).toEqual([
        expect.objectContaining({metric: 'reactPostMountMaxDuration', status: 'error', threshold: 5}),
      ])

      // Programmatic override on getStoryPerformanceReport() can relax the story budget
      expect(getStoryPerformanceReport({budgets: {reactPostMountMaxDuration: 10}})?.status).toBe('passed')

      // Programmatic override merges with story budgets instead of discarding unrelated story budgets
      const mergedReport = getStoryPerformanceReport({budgets: {fps: 50}})
      expect(mergedReport?.status).toBe('failed')
      expect(mergedReport?.findings).toEqual(
        expect.arrayContaining([
          expect.objectContaining({metric: 'reactPostMountMaxDuration', status: 'error', threshold: 5}),
        ]),
      )

      let strictThrown: unknown
      try {
        await afterEachPerformanceReport({
          ...strictCtx,
          reporting: {addReport: strictAddReport},
        } as unknown as AfterEachContext)
      } catch (error) {
        strictThrown = error
      }

      expect(strictAddReport).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'performance',
          version: 2,
          status: 'failed',
        }),
      )
      const reportedStrict = (
        strictAddReport.mock.calls[0]?.[0] as {result: Parameters<typeof formatPerformanceFindings>[0]}
      ).result
      expect(strictThrown).toBeInstanceOf(Error)
      expect((strictThrown as Error).message).toBe(formatPerformanceFindings(reportedStrict))

      // Relaxed custom budget lets a value above the default error threshold pass without throwing
      const relaxedAddReport = vi.fn()
      const relaxedStoryId = 'after-each--budget-relaxed'
      const relaxedCtx = makeCtx({
        id: relaxedStoryId,
        parameters: {
          performancePanel: {
            report: true,
            failOnError: true,
            budgets: {...NEUTRAL_FRAME_BUDGETS, reactPostMountMaxDuration: 50, slowReactUpdates: 10},
          },
        },
      })
      withPerformanceMonitor(() => '<div />', relaxedCtx)
      await waitForFrames()

      previewCore.getActiveCore()?.manager.reportRender({
        profilerId: `Story(${relaxedStoryId})`,
        storyId: relaxedStoryId,
        phase: 'update',
        actualDuration: 28,
        baseDuration: 28,
        startTime: 10,
        commitTime: 38,
      })

      expect(getStoryPerformanceReport()?.status).toBe('passed')

      await expect(
        afterEachPerformanceReport({
          ...relaxedCtx,
          reporting: {addReport: relaxedAddReport},
        } as unknown as AfterEachContext),
      ).resolves.toBeUndefined()

      expect(relaxedAddReport).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'performance',
          version: 2,
          status: 'passed',
        }),
      )
    })

    it('reports real elapsed collection duration in measurement.windowMs instead of settleMs', async () => {
      enableHeadlessCollection()
      const addReport = vi.fn()
      const ctx = makeCtx({
        id: 'after-each--real-window-ms',
        parameters: {performancePanel: {budgets: NEUTRAL_FRAME_BUDGETS}},
      })
      withPerformanceMonitor(() => '<div />', ctx)

      await new Promise(resolve => setTimeout(resolve, 120))

      await afterEachPerformanceReport({
        ...ctx,
        reporting: {addReport},
      } as unknown as AfterEachContext)

      expect(addReport).toHaveBeenCalledOnce()
      const call = addReport.mock.calls[0]?.[0] as {result: {measurement: {windowMs: number}}}
      expect(call.result.measurement.windowMs).toBeGreaterThanOrEqual(80)
    })

    it('clears stale metrics between reruns of the same story via preview.beforeEach', async () => {
      enableHeadlessCollection()
      const storyId = 'rerun--same-story'
      const profilerId = `Story(${storyId})`
      const ctx = makeCtx({id: storyId})

      // Run 1 records React mount and update renders
      withPerformanceMonitor(() => '<div />', ctx)
      previewCore.getActiveCore()?.manager.reportRender({
        profilerId,
        storyId,
        phase: 'mount',
        actualDuration: 5,
        baseDuration: 5,
        startTime: 10,
        commitTime: 15,
      })
      previewCore.getActiveCore()?.manager.reportRender({
        profilerId,
        storyId,
        phase: 'update',
        actualDuration: 12,
        baseDuration: 12,
        startTime: 20,
        commitTime: 32,
      })
      expect(getStoryMetrics()?.metrics.reactRenderCount).toBe(2)
      expect(getStoryMetrics()?.profilers[profilerId]?.reactMountCount).toBe(1)

      // Storybook invokes preview.beforeEach before Run 2 of the same story
      const beforeEachHooks = Array.isArray(preview.beforeEach)
        ? preview.beforeEach
        : preview.beforeEach
          ? [preview.beforeEach]
          : []
      expect(beforeEachHooks.length).toBeGreaterThan(0)
      for (const hook of beforeEachHooks) {
        await hook(ctx)
      }

      // Run 2 mounts the same story ID and must start with clean metrics
      withPerformanceMonitor(() => '<div />', ctx)
      const run2Metrics = getStoryMetrics()
      expect(run2Metrics?.storyId).toBe(storyId)
      expect(run2Metrics?.metrics.reactRenderCount).toBe(0)
      expect(run2Metrics?.metrics.reactMountCount).toBe(0)
      expect(run2Metrics?.metrics.reactPostMountUpdateCount).toBe(0)
      expect(run2Metrics?.profilers).toEqual({})
    })
  })

  describe('report snapshot freshness', () => {
    it('refreshes the throttled DOM element count before evaluating getStoryPerformanceReport()', () => {
      enableHeadlessCollection()
      const canvas = document.createElement('div')
      withPerformanceMonitor(() => '<div />', makeCtx({id: 'report--fresh-dom-count', canvasElement: canvas}))

      // The observer's 500 ms throttle has not fired yet, so only a forced refresh sees these nodes
      canvas.append(document.createElement('span'), document.createElement('span'))

      expect(getStoryPerformanceReport()?.metrics.domElements).toBe(2)
    })

    it('keeps earlier collection time in measurement.windowMs after collection stops and resumes', () => {
      const clock = mockPerformanceNow(1_000)
      try {
        withPerformanceMonitor(() => '<div />', makeCtx({id: 'report--resumed-window'}))

        enableHeadlessCollection()
        clock.set(1_500)
        disableHeadlessCollection()

        // Time while stopped must not count toward the window
        clock.set(5_000)
        enableHeadlessCollection()
        clock.set(5_200)

        expect(getStoryPerformanceReport()?.measurement.windowMs).toBe(700)

        previewCore.getActiveCore()?.reset()
        clock.set(5_300)
        expect(getStoryPerformanceReport()?.measurement.windowMs).toBe(100)
      } finally {
        clock.restore()
      }
    })
  })

  describe('PERF_EVENTS.REQUEST_REPORT channel RPC', () => {
    it('responds immediately when collectMs is 0 without starting collectors and marks insufficient-data', () => {
      const storyId = 'rpc--immediate'
      withPerformanceMonitor(() => '<div />', makeCtx({id: storyId}))
      const handleRequestReport = getLatestChannelHandler(PERF_EVENTS.REQUEST_REPORT)

      mockChannel.emit.mockClear()
      handleRequestReport({requestId: 'req-0', collectMs: 0})

      expect(previewCore.getActiveCore()?.manager.isRunning).toBe(false)
      expect(getReportResponses()).toEqual([
        {
          requestId: 'req-0',
          storyId,
          report: expect.objectContaining({
            version: 2,
            storyId,
            status: 'insufficient-data',
            measurement: expect.objectContaining({
              collecting: false,
              windowMs: 0,
            }) as unknown,
          }) as unknown,
        },
      ])
    })

    it('filters REQUEST_REPORT by storyId and emits reason: story-mismatch for non-matching storyIds', () => {
      const storyId = 'rpc--story-target'
      withPerformanceMonitor(() => '<div />', makeCtx({id: storyId}))
      const handleRequestReport = getLatestChannelHandler(PERF_EVENTS.REQUEST_REPORT)

      mockChannel.emit.mockClear()
      handleRequestReport({requestId: 'req-other', collectMs: 0, storyId: 'rpc--different-story'})
      expect(getReportResponses()).toEqual([
        {
          requestId: 'req-other',
          storyId,
          report: null,
          reason: 'story-mismatch',
        },
      ])

      mockChannel.emit.mockClear()
      handleRequestReport({requestId: 'req-match', collectMs: 0, storyId})
      expect(getReportResponses()).toEqual([
        {
          requestId: 'req-match',
          storyId,
          report: expect.objectContaining({version: 2, storyId}) as unknown,
        },
      ])
    })

    it('acquires a temporary channel lease for collectMs, handles two concurrent requests cleanly, and stops collection afterward', () => {
      vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'performance']})

      const storyId = 'rpc--concurrent-collect'
      withPerformanceMonitor(() => '<div />', makeCtx({id: storyId}))
      const handleRequestReport = getLatestChannelHandler(PERF_EVENTS.REQUEST_REPORT)

      expect(previewCore.getActiveCore()?.manager.isRunning).toBe(false)
      mockChannel.emit.mockClear()

      handleRequestReport({requestId: 'req-short', collectMs: 50})
      expect(previewCore.getActiveCore()?.manager.isRunning).toBe(true)
      expect(getReportResponses()).toHaveLength(0)

      handleRequestReport({requestId: 'req-long', collectMs: 150})
      expect(previewCore.getActiveCore()?.manager.isRunning).toBe(true)

      vi.advanceTimersByTime(49)
      expect(getReportResponses()).toHaveLength(0)
      expect(previewCore.getActiveCore()?.manager.isRunning).toBe(true)

      // First request completes, second is still pending so collection stays active
      vi.advanceTimersByTime(1)
      expect(getReportResponses()).toEqual([
        {
          requestId: 'req-short',
          storyId,
          report: expect.objectContaining({
            version: 2,
            storyId,
            measurement: expect.objectContaining({collecting: true, windowMs: 50}) as unknown,
          }) as unknown,
        },
      ])
      expect(previewCore.getActiveCore()?.manager.isRunning).toBe(true)

      vi.advanceTimersByTime(99)
      expect(getReportResponses()).toHaveLength(1)
      expect(previewCore.getActiveCore()?.manager.isRunning).toBe(true)

      // Second request completes and releases the temporary channel lease
      vi.advanceTimersByTime(1)
      expect(getReportResponses()).toEqual([
        {
          requestId: 'req-short',
          storyId,
          report: expect.objectContaining({version: 2, storyId}) as unknown,
        },
        {
          requestId: 'req-long',
          storyId,
          report: expect.objectContaining({
            version: 2,
            storyId,
            measurement: expect.objectContaining({collecting: true, windowMs: 150}) as unknown,
          }) as unknown,
        },
      ])
      expect(previewCore.getActiveCore()?.manager.isRunning).toBe(false)
    })

    it('honors collectMs window even when headless collection is already active and supports reset: true', () => {
      vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'performance']})

      const storyId = 'rpc--already-active'
      enableHeadlessCollection()
      withPerformanceMonitor(() => '<div />', makeCtx({id: storyId}))
      const core = previewCore.getActiveCore()
      if (!core) {
        throw new Error('Expected active core to exist')
      }
      expect(core.manager.isRunning).toBe(true)

      const resetSpy = vi.spyOn(core, 'reset')
      const handleRequestReport = getLatestChannelHandler(PERF_EVENTS.REQUEST_REPORT)

      mockChannel.emit.mockClear()
      handleRequestReport({requestId: 'req-window', collectMs: 100, reset: true})

      expect(resetSpy).toHaveBeenCalledOnce()
      expect(getReportResponses()).toHaveLength(0)

      vi.advanceTimersByTime(99)
      expect(getReportResponses()).toHaveLength(0)

      vi.advanceTimersByTime(1)
      expect(getReportResponses()).toEqual([
        {
          requestId: 'req-window',
          storyId,
          report: expect.objectContaining({
            version: 2,
            storyId,
            measurement: expect.objectContaining({collecting: true, windowMs: 100}) as unknown,
          }) as unknown,
        },
      ])
      expect(core.manager.isRunning).toBe(true)
    })

    it('reports elapsed collection windowMs when already running without reset', () => {
      vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'performance']})

      const storyId = 'rpc--elapsed-window'
      enableHeadlessCollection()
      withPerformanceMonitor(() => '<div />', makeCtx({id: storyId}))
      const handleRequestReport = getLatestChannelHandler(PERF_EVENTS.REQUEST_REPORT)

      vi.advanceTimersByTime(2_000)

      mockChannel.emit.mockClear()
      handleRequestReport({requestId: 'req-immediate-running', collectMs: 0})
      expect(getReportResponses()).toEqual([
        {
          requestId: 'req-immediate-running',
          storyId,
          report: expect.objectContaining({
            version: 2,
            storyId,
            measurement: expect.objectContaining({collecting: true, windowMs: 2_000}) as unknown,
          }) as unknown,
        },
      ])

      mockChannel.emit.mockClear()
      handleRequestReport({requestId: 'req-no-reset-collect', collectMs: 500})
      vi.advanceTimersByTime(500)
      expect(getReportResponses()).toEqual([
        {
          requestId: 'req-no-reset-collect',
          storyId,
          report: expect.objectContaining({
            version: 2,
            storyId,
            measurement: expect.objectContaining({collecting: true, windowMs: 2_500}) as unknown,
          }) as unknown,
        },
      ])
    })

    it('does not reset retained metrics for a non-reset windowed request on a stopped core', () => {
      vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'performance']})

      const storyId = 'rpc--stopped-no-reset'
      enableHeadlessCollection()
      withPerformanceMonitor(() => '<div />', makeCtx({id: storyId}))
      const core = previewCore.getActiveCore()
      if (!core) {
        throw new Error('Expected active core to exist')
      }
      const handleRequestReport = getLatestChannelHandler(PERF_EVENTS.REQUEST_REPORT)

      vi.advanceTimersByTime(1_000)
      disableHeadlessCollection()
      expect(core.manager.isRunning).toBe(false)

      const resetSpy = vi.spyOn(core, 'reset')
      const managerResetSpy = vi.spyOn(core.manager, 'reset')

      mockChannel.emit.mockClear()
      handleRequestReport({requestId: 'req-stopped-no-reset', collectMs: 100})
      expect(resetSpy).not.toHaveBeenCalled()
      expect(managerResetSpy).not.toHaveBeenCalled()
      expect(core.manager.isRunning).toBe(true)

      vi.advanceTimersByTime(100)
      expect(resetSpy).not.toHaveBeenCalled()
      expect(getReportResponses()).toEqual([
        {
          requestId: 'req-stopped-no-reset',
          storyId,
          report: expect.objectContaining({
            measurement: expect.objectContaining({collecting: true, windowMs: 1_100}) as unknown,
          }) as unknown,
        },
      ])
    })

    it('reports actual elapsed windowMs for a fresh windowed request whose timer fires late', () => {
      vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']})
      const clock = mockPerformanceNow(1_000)
      try {
        const storyId = 'rpc--delayed-window'
        withPerformanceMonitor(() => '<div />', makeCtx({id: storyId}))
        const handleRequestReport = getLatestChannelHandler(PERF_EVENTS.REQUEST_REPORT)

        mockChannel.emit.mockClear()
        handleRequestReport({requestId: 'req-delayed', collectMs: 100})

        // The 100 ms timer is delivered 650 ms after it was requested (e.g. a blocked main thread)
        clock.set(1_650)
        vi.advanceTimersByTime(100)

        expect(getReportResponses()).toEqual([
          {
            requestId: 'req-delayed',
            storyId,
            report: expect.objectContaining({
              measurement: expect.objectContaining({collecting: true, windowMs: 650}) as unknown,
            }) as unknown,
          },
        ])
      } finally {
        clock.restore()
      }
    })

    it('emits reason: story-changed immediately for pending report requests when stop() is called', () => {
      vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']})

      const storyId = 'rpc--story-changes-mid-window'
      withPerformanceMonitor(() => '<div />', makeCtx({id: storyId}))
      const handleRequestReport = getLatestChannelHandler(PERF_EVENTS.REQUEST_REPORT)

      mockChannel.emit.mockClear()
      handleRequestReport({requestId: 'req-pending', collectMs: 300})
      expect(getReportResponses()).toHaveLength(0)

      // Switching to another story stops the previous core
      withPerformanceMonitor(() => '<div />', makeCtx({id: 'rpc--next-story'}))

      expect(getReportResponses()).toEqual([
        {
          requestId: 'req-pending',
          storyId,
          report: null,
          reason: 'story-changed',
        },
      ])

      // Advancing past the original timer must not emit a duplicate response
      vi.advanceTimersByTime(500)
      expect(getReportResponses()).toHaveLength(1)
    })

    it('responds immediately with report: null and reason: no-active-story when the current story has parameters.performancePanel.disable: true', () => {
      withPerformanceMonitor(() => '<div />', makeCtx({id: 'rpc--active-first'}))
      withPerformanceMonitor(
        () => '<div />',
        makeCtx({
          id: 'rpc--disabled',
          parameters: {performancePanel: {disable: true}},
        }),
      )

      const handleRequestReport = getLatestChannelHandler(PERF_EVENTS.REQUEST_REPORT)

      mockChannel.emit.mockClear()
      handleRequestReport({requestId: 'req-disabled', collectMs: 200})

      expect(getReportResponses()).toEqual([{requestId: 'req-disabled', report: null, reason: 'no-active-story'}])
    })

    it('clears activeCore on docs mode transitions (docsPrepared, setCurrentStory viewMode: docs) without listening to docsRendered', () => {
      for (const [eventName, payload] of [
        ['docsPrepared', undefined],
        ['setCurrentStory', {storyId: 'docs--page', viewMode: 'docs'}],
      ] as const) {
        withPerformanceMonitor(() => '<div />', makeCtx({id: `rpc--before-${eventName}`}))
        expect(getStoryMetrics()?.storyId).toBe(`rpc--before-${eventName}`)

        expect(mockChannel.on).not.toHaveBeenCalledWith('docsRendered', expect.any(Function))

        const handleSetCurrentStory = getLatestChannelHandler('setCurrentStory')
        // Staying in story viewMode or omitting viewMode must NOT clear activeCore
        handleSetCurrentStory({storyId: `rpc--before-${eventName}`, viewMode: 'story'})
        handleSetCurrentStory({storyId: `rpc--before-${eventName}`})
        expect(getStoryMetrics()?.storyId).toBe(`rpc--before-${eventName}`)

        const handleTransition = getLatestChannelHandler(eventName)
        handleTransition(payload)

        expect(previewCore.getActiveCore()).toBeNull()
        expect(getStoryMetrics()).toBeNull()

        const handleRequestReport = getLatestChannelHandler(PERF_EVENTS.REQUEST_REPORT)
        mockChannel.emit.mockClear()
        handleRequestReport({requestId: `req-${eventName}`, collectMs: 0})

        expect(getReportResponses()).toEqual([{requestId: `req-${eventName}`, report: null, reason: 'no-active-story'}])
      }
    })

    it('skips monitoring when withPerformanceMonitor runs with ctx.viewMode === docs', () => {
      withPerformanceMonitor(() => '<div />', makeCtx({id: 'rpc--story-before-docs', viewMode: 'story'}))
      expect(getStoryMetrics()?.storyId).toBe('rpc--story-before-docs')

      const result: unknown = withPerformanceMonitor(
        () => '<docs />',
        makeCtx({id: 'rpc--docs-story', viewMode: 'docs'}),
      )
      expect(result).toBe('<docs />')
      expect(previewCore.getActiveCore()).toBeNull()
      expect(getStoryMetrics()).toBeNull()

      const handleRequestReport = getLatestChannelHandler(PERF_EVENTS.REQUEST_REPORT)
      mockChannel.emit.mockClear()
      handleRequestReport({requestId: 'req-docs-decorator', collectMs: 0})

      expect(getReportResponses()).toEqual([{requestId: 'req-docs-decorator', report: null, reason: 'no-active-story'}])
    })

    it('preview.beforeAll registers REQUEST_REPORT before any story decorator runs in Storybook Preview', () => {
      expect(previewCore.getActiveCore()).toBeNull()
      expect(preview.beforeAll).toBe(previewCore.installPreviewReportListener)
      previewCore.installPreviewReportListener()

      const handleRequestReport = getLatestChannelHandler(PERF_EVENTS.REQUEST_REPORT)
      mockChannel.emit.mockClear()
      handleRequestReport({requestId: 'req-direct-docs', collectMs: 0})

      expect(getReportResponses()).toEqual([{requestId: 'req-direct-docs', report: null, reason: 'no-active-story'}])
    })

    it('invalidates pending windowed reports with reason: collection-reset when a concurrent reset: true request arrives', () => {
      vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'performance']})

      const storyId = 'rpc--concurrent-reset'
      withPerformanceMonitor(() => '<div />', makeCtx({id: storyId}))
      const handleRequestReport = getLatestChannelHandler(PERF_EVENTS.REQUEST_REPORT)

      mockChannel.emit.mockClear()
      handleRequestReport({requestId: 'req-1', collectMs: 500})
      expect(getReportResponses()).toHaveLength(0)

      vi.advanceTimersByTime(200)
      handleRequestReport({requestId: 'req-2', collectMs: 200, reset: true})

      // req-1 must immediately be invalidated with collection-reset
      expect(getReportResponses()).toEqual([
        {
          requestId: 'req-1',
          storyId,
          report: null,
          reason: 'collection-reset',
        },
      ])

      // req-2 completes after its 200ms window and req-1 never emits a duplicate response
      vi.advanceTimersByTime(200)
      expect(getReportResponses()).toEqual([
        {
          requestId: 'req-1',
          storyId,
          report: null,
          reason: 'collection-reset',
        },
        {
          requestId: 'req-2',
          storyId,
          report: expect.objectContaining({
            version: 2,
            storyId,
            measurement: expect.objectContaining({collecting: true, windowMs: 200}) as unknown,
          }) as unknown,
        },
      ])

      vi.advanceTimersByTime(500)
      expect(getReportResponses()).toHaveLength(2)
      expect(previewCore.getActiveCore()?.manager.isRunning).toBe(false)
    })

    it('cancels a pending windowed report and releases the channel lease on CANCEL_REPORT', () => {
      vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'performance']})

      const storyId = 'rpc--cancel-report'
      withPerformanceMonitor(() => '<div />', makeCtx({id: storyId}))
      const handleRequestReport = getLatestChannelHandler(PERF_EVENTS.REQUEST_REPORT)

      mockChannel.emit.mockClear()
      handleRequestReport({requestId: 'req-cancel', collectMs: 500})
      expect(previewCore.getActiveCore()?.manager.isRunning).toBe(true)

      const handleCancelReport = getLatestChannelHandler('storybook-addon-performance-panel/cancel-report')
      handleCancelReport({requestId: 'req-cancel'})

      // Channel lease must be released immediately and no response emitted later
      expect(previewCore.getActiveCore()?.manager.isRunning).toBe(false)

      vi.advanceTimersByTime(500)
      expect(getReportResponses()).toEqual([])
    })
  })
})

describe('headless / portable-story zero-cost opt-out', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    disableHeadlessCollection()
    previewCore.setActiveCore(null)
  })

  afterEach(() => {
    disableHeadlessCollection()
    previewCore.getActiveCore()?.stop()
    previewCore.setActiveCore(null)
  })

  it('skips core creation, channel listeners, and React profiler outside Storybook Preview when neither report nor headless collection is enabled', async () => {
    expect(previewCore.isStorybookPreview()).toBe(false)

    previewCore.installPreviewReportListener()
    expect(mockChannel.on).not.toHaveBeenCalled()

    function PlainStory() {
      return <div data-testid="plain-story">Plain</div>
    }

    const ctx = makeCtx({id: 'headless-noop--default'})
    const storyFn = () => <PlainStory />
    const profilerResult = withReactProfiler(storyFn, ctx) as React.ReactElement
    // Must invoke storyFn() directly without wrapping in <ReactProfilerBridge> or a <Story /> fiber
    expect(profilerResult.type).toBe(PlainStory)

    const screen = await render(
      withPerformanceMonitor(() => withReactProfiler(storyFn, ctx), ctx) as React.ReactElement,
    )

    expect(screen.getByTestId('plain-story').element().textContent).toBe('Plain')
    expect(previewCore.getActiveCore()).toBeNull()
    expect(getStoryMetrics()).toBeNull()
    expect(mockChannel.on).not.toHaveBeenCalled()
    expect(mockChannel.emit).not.toHaveBeenCalled()
  })

  it('warns in afterEachPerformanceReport when enableHeadlessCollection() is called after render', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      const ctx = makeCtx({id: 'headless-late-opt-in'})
      withPerformanceMonitor(() => '<div />', ctx)
      expect(previewCore.getActiveCore()).toBeNull()

      enableHeadlessCollection()
      await afterEachPerformanceReport({
        ...ctx,
        reporting: {addReport: vi.fn()},
      } as unknown as AfterEachContext)

      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('was not initialized before story'))
    } finally {
      warnSpy.mockRestore()
    }
  })

  it('keeps disable: true and non-story viewMode zero-cost with no channel listeners outside Storybook Preview', () => {
    withPerformanceMonitor(
      () => '<div />',
      makeCtx({id: 'headless-disabled', parameters: {performancePanel: {disable: true}}}),
    )
    expect(previewCore.getActiveCore()).toBeNull()
    expect(mockChannel.on).not.toHaveBeenCalled()
    expect(mockChannel.emit).not.toHaveBeenCalled()

    withPerformanceMonitor(() => '<div />', makeCtx({id: 'headless-docs', viewMode: 'docs'}))
    expect(previewCore.getActiveCore()).toBeNull()
    expect(mockChannel.on).not.toHaveBeenCalled()
    expect(mockChannel.emit).not.toHaveBeenCalled()
  })

  it('clears a stale active core when transitioning from an opted-in story to a non-opted-in story', () => {
    withPerformanceMonitor(
      () => '<div />',
      makeCtx({id: 'headless-opted-in', parameters: {performancePanel: {report: true}}}),
    )
    expect(previewCore.getActiveCore()?.storyId).toBe('headless-opted-in')

    mockChannel.on.mockClear()
    mockChannel.emit.mockClear()

    withPerformanceMonitor(() => '<div />', makeCtx({id: 'headless-opted-out'}))

    expect(previewCore.getActiveCore()).toBeNull()
    expect(mockChannel.on).not.toHaveBeenCalled()
    expect(mockChannel.emit).not.toHaveBeenCalled()
  })

  it('monitors and profiles opted-in stories outside Storybook Preview without attaching preview channel listeners or emitting channel events', async () => {
    function OptedInStory() {
      return <div data-testid="opted-in-story">Opted in</div>
    }

    const ctx = makeCtx({
      id: 'headless-report--story',
      parameters: {performancePanel: {report: true}},
    })
    await render(
      withPerformanceMonitor(() => withReactProfiler(() => <OptedInStory />, ctx), ctx) as React.ReactElement,
    )

    const metrics = getStoryMetrics()
    expect(metrics?.storyId).toBe('headless-report--story')
    expect(metrics?.profilers['Story(headless-report--story)']?.reactMountCount).toBe(1)
    expect(mockChannel.on).not.toHaveBeenCalled()
    expect(mockChannel.emit).not.toHaveBeenCalled()
  })
})
