/**
 * Tests for the universal (framework-agnostic) performance decorator.
 *
 * Simulates web-component / HTML storybook usage where React is not
 * involved. The decorator receives a plain storyFn that returns a
 * DOM string or element — no JSX, no React rendering.
 */
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import {OverheadTelemetry} from '../core/overhead-telemetry'
import {PERF_EVENTS} from '../core/performance-types'
import {getActiveCore, PerformanceMonitorCore, setActiveCore} from '../core/preview-core'

// ── Mock storybook channel ──────────────────────────────────────────────────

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

// ── Import after mocks are registered ───────────────────────────────────────

const {withPerformanceMonitor} = await import('../decorators/universal')

// ── Helpers ─────────────────────────────────────────────────────────────────

type DecoratorContext = Parameters<typeof withPerformanceMonitor>[1]

function makeCtx(overrides: Partial<DecoratorContext> = {}): DecoratorContext {
  return {
    id: 'components-button--primary',
    parameters: {},
    argTypes: {},
    ...overrides,
  } as DecoratorContext
}

// ── Tests ───────────────────────────────────────────────────────────────────

describe('withPerformanceMonitor (universal / web-component usage)', () => {
  beforeEach(() => {
    vi.stubGlobal('__STORYBOOK_PREVIEW__', {})
    vi.clearAllMocks()
    setActiveCore(null)
  })

  afterEach(() => {
    // Stop any running core to avoid leaking intervals across tests
    const core = getActiveCore()
    if (core) {
      core.stop()
      setActiveCore(null)
    }
    vi.unstubAllGlobals()
  })

  it('passes through the storyFn return value unchanged', () => {
    const html = '<my-button>Click me</my-button>'
    const storyFn = vi.fn(() => html)
    const ctx = makeCtx()

    const result = withPerformanceMonitor(storyFn, ctx) as string

    expect(result).toBe(html)
    expect(storyFn).toHaveBeenCalledOnce()
  })

  it('creates an active core on first call', () => {
    expect(getActiveCore()).toBeNull()

    const storyFn = vi.fn(() => '<div />')
    withPerformanceMonitor(storyFn, makeCtx())

    const core = getActiveCore()
    expect(core).not.toBeNull()
    expect(core?.storyId).toBe('components-button--primary')
  })

  it('subscribes to channel events after start', () => {
    withPerformanceMonitor(
      vi.fn(() => ''),
      makeCtx(),
    )

    expect(mockChannel.on).toHaveBeenCalledWith(PERF_EVENTS.REQUEST_METRICS, expect.any(Function))
    expect(mockChannel.on).toHaveBeenCalledWith(PERF_EVENTS.RESET, expect.any(Function))
    expect(mockChannel.on).toHaveBeenCalledWith(PERF_EVENTS.PANEL_VISIBILITY, expect.any(Function))
    expect(mockChannel.on).toHaveBeenCalledWith(PERF_EVENTS.INSPECT_ELEMENT, expect.any(Function))
    expect(mockChannel.emit).toHaveBeenCalledWith(PERF_EVENTS.REQUEST_PANEL_VISIBILITY)
  })

  it('does not emit metrics periodically while the panel is hidden', async () => {
    withPerformanceMonitor(
      vi.fn(() => ''),
      makeCtx(),
    )
    mockChannel.emit.mockClear()

    await new Promise(resolve => setTimeout(resolve, 300))

    expect(mockChannel.emit).not.toHaveBeenCalledWith(PERF_EVENTS.METRICS_UPDATE, expect.any(Object))
    expect(getActiveCore()?.manager.isRunning).toBe(false)
  })

  it('emits live metrics only while the panel is visible', async () => {
    withPerformanceMonitor(
      vi.fn(() => ''),
      makeCtx(),
    )

    const visibilityCall = mockChannel.on.mock.calls.find((call: unknown[]) => call[0] === PERF_EVENTS.PANEL_VISIBILITY)
    expect(visibilityCall).toBeDefined()
    const handleVisibility = visibilityCall?.[1] as (visible: boolean) => void

    mockChannel.emit.mockClear()
    handleVisibility(true)
    expect(getActiveCore()?.manager.isRunning).toBe(true)
    expect(mockChannel.emit).toHaveBeenCalledWith(PERF_EVENTS.METRICS_UPDATE, expect.any(Object))

    mockChannel.emit.mockClear()
    await new Promise(resolve => setTimeout(resolve, 300))
    expect(mockChannel.emit).toHaveBeenCalledWith(PERF_EVENTS.METRICS_UPDATE, expect.any(Object))

    handleVisibility(false)
    expect(getActiveCore()?.manager.isRunning).toBe(false)
    mockChannel.emit.mockClear()
    await new Promise(resolve => setTimeout(resolve, 300))
    expect(mockChannel.emit).not.toHaveBeenCalledWith(PERF_EVENTS.METRICS_UPDATE, expect.any(Object))
  })

  it('records channel payload serialization only with internal telemetry', () => {
    const telemetry = new OverheadTelemetry()
    const core = new PerformanceMonitorCore('telemetry-story', {overheadTelemetry: telemetry})
    core.start()
    const visibilityCall = mockChannel.on.mock.calls.find((call: unknown[]) => call[0] === PERF_EVENTS.PANEL_VISIBILITY)
    const handleVisibility = visibilityCall?.[1] as (visible: boolean) => void

    handleVisibility(true)

    const snapshot = telemetry.snapshot()
    expect(snapshot.serialization.count).toBe(1)
    expect(snapshot.serialization.bytes).toBeGreaterThan(0)

    core.manager.reportRender({
      profilerId: 'telemetry-profiler',
      storyId: 'telemetry-story',
      phase: 'mount',
      actualDuration: 5,
      baseDuration: 6,
      startTime: 10,
      commitTime: 15,
    })
    expect(telemetry.snapshot().serialization.count).toBe(2)
    core.stop()
  })

  it('reuses the same core for repeated renders of the same story', () => {
    const ctx = makeCtx()

    withPerformanceMonitor(
      vi.fn(() => ''),
      ctx,
    )
    const first = getActiveCore()

    // Simulate a re-render (same story ID)
    withPerformanceMonitor(
      vi.fn(() => ''),
      ctx,
    )
    const second = getActiveCore()

    expect(second).toBe(first)
  })

  it('creates a new core when story ID changes', () => {
    withPerformanceMonitor(
      vi.fn(() => ''),
      makeCtx({id: 'story-a'}),
    )
    const first = getActiveCore()

    withPerformanceMonitor(
      vi.fn(() => ''),
      makeCtx({id: 'story-b'}),
    )
    const second = getActiveCore()

    expect(second).not.toBe(first)
    expect(second?.storyId).toBe('story-b')
  })

  it('requests visibility again so an open panel resumes after a story change', () => {
    withPerformanceMonitor(
      vi.fn(() => ''),
      makeCtx({id: 'story-a'}),
    )
    const firstVisibilityCall = mockChannel.on.mock.calls.find(
      (call: unknown[]) => call[0] === PERF_EVENTS.PANEL_VISIBILITY,
    )
    const handleFirstVisibility = firstVisibilityCall?.[1] as (visible: boolean) => void
    handleFirstVisibility(true)

    mockChannel.emit.mockClear()
    withPerformanceMonitor(
      vi.fn(() => ''),
      makeCtx({id: 'story-b'}),
    )

    expect(mockChannel.emit).toHaveBeenCalledWith(PERF_EVENTS.REQUEST_PANEL_VISIBILITY)
    const visibilityCalls = mockChannel.on.mock.calls.filter(
      (call: unknown[]) => call[0] === PERF_EVENTS.PANEL_VISIBILITY,
    )
    const handleCurrentVisibility = visibilityCalls.at(-1)?.[1] as (visible: boolean) => void
    handleCurrentVisibility(true)
    expect(mockChannel.emit).toHaveBeenCalledWith(PERF_EVENTS.METRICS_UPDATE, expect.any(Object))
  })

  it('clears active core when disabled via parameters', () => {
    // First enable it
    withPerformanceMonitor(
      vi.fn(() => ''),
      makeCtx(),
    )
    expect(getActiveCore()).not.toBeNull()

    // Now disable via parameters
    const ctx = makeCtx({parameters: {performancePanel: {disable: true}}})
    withPerformanceMonitor(
      vi.fn(() => ''),
      ctx,
    )

    expect(getActiveCore()).toBeNull()
  })

  it('still returns storyFn output when disabled', () => {
    const html = '<my-counter value="5"></my-counter>'
    const storyFn = vi.fn(() => html)
    const ctx = makeCtx({parameters: {performancePanel: {disable: true}}})

    const result = withPerformanceMonitor(storyFn, ctx) as string

    expect(result).toBe(html)
    expect(storyFn).toHaveBeenCalledOnce()
  })

  it('responds to REQUEST_METRICS with current metrics', () => {
    withPerformanceMonitor(
      vi.fn(() => ''),
      makeCtx(),
    )

    const requestCall = mockChannel.on.mock.calls.find((call: unknown[]) => call[0] === PERF_EVENTS.REQUEST_METRICS)
    expect(requestCall).toBeDefined()

    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    const handler = requestCall![1] as () => void
    handler()

    expect(mockChannel.emit).toHaveBeenCalledWith(
      PERF_EVENTS.METRICS_UPDATE,
      /* eslint-disable @typescript-eslint/no-unsafe-assignment */
      expect.objectContaining({
        fps: expect.any(Number),
        frameTime: expect.any(Number),
        layoutShiftScore: expect.any(Number),
      }),
      /* eslint-enable @typescript-eslint/no-unsafe-assignment */
    )
  })

  it('requested metrics include expected browser-level fields (no React fields populated)', () => {
    withPerformanceMonitor(
      vi.fn(() => ''),
      makeCtx(),
    )

    const requestCall = mockChannel.on.mock.calls.find((call: unknown[]) => call[0] === PERF_EVENTS.REQUEST_METRICS)
    const handleRequest = requestCall?.[1] as () => void
    handleRequest()

    const metricsCall = mockChannel.emit.mock.calls.find((call: unknown[]) => call[0] === PERF_EVENTS.METRICS_UPDATE)
    expect(metricsCall).toBeDefined()

    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    const metrics = metricsCall![1] as Record<string, unknown>

    // Browser-level metrics are present
    /* eslint-disable @typescript-eslint/no-unsafe-assignment */
    expect(metrics).toMatchObject({
      fps: expect.any(Number),
      frameTime: expect.any(Number),
      maxFrameTime: expect.any(Number),
      inputLatency: expect.any(Number),
      longTasks: expect.any(Number),
      totalBlockingTime: expect.any(Number),
      layoutShiftScore: expect.any(Number),
      fpsHistory: expect.any(Array),
      frameTimeHistory: expect.any(Array),
    })
    /* eslint-enable @typescript-eslint/no-unsafe-assignment */

    // React profiler metrics stay at zero (no React.Profiler wrapper)
    expect(metrics.reactRenderCount).toBe(0)
    expect(metrics.reactMountCount).toBe(0)
  })

  it('cleans up channel listeners when core is replaced', () => {
    withPerformanceMonitor(
      vi.fn(() => ''),
      makeCtx({id: 'story-a'}),
    )

    // Switching story stops the old core, which should call channel.off
    withPerformanceMonitor(
      vi.fn(() => ''),
      makeCtx({id: 'story-b'}),
    )

    expect(mockChannel.off).toHaveBeenCalledWith(PERF_EVENTS.REQUEST_METRICS, expect.any(Function))
    expect(mockChannel.off).toHaveBeenCalledWith(PERF_EVENTS.RESET, expect.any(Function))
    expect(mockChannel.off).toHaveBeenCalledWith(PERF_EVENTS.PANEL_VISIBILITY, expect.any(Function))
    expect(mockChannel.off).toHaveBeenCalledWith(PERF_EVENTS.INSPECT_ELEMENT, expect.any(Function))
  })

  it('does not emit PROFILER_UPDATE while the panel is hidden, and replays stored profilers when opened', () => {
    withPerformanceMonitor(
      vi.fn(() => ''),
      makeCtx({id: 'story-profiler-replay'}),
    )

    const core = getActiveCore()
    expect(core).not.toBeNull()

    mockChannel.emit.mockClear()
    core?.manager.reportRender({
      profilerId: 'Story(story-profiler-replay)',
      storyId: 'story-profiler-replay',
      phase: 'mount',
      actualDuration: 4.5,
      baseDuration: 6.0,
      startTime: 10,
      commitTime: 15,
    })

    // Stored in memory, but not serialized/emitted over the channel while panel is closed
    expect(core?.manager.getProfilerMetrics('Story(story-profiler-replay)')?.reactMountCount).toBe(1)
    expect(mockChannel.emit).not.toHaveBeenCalledWith(PERF_EVENTS.PROFILER_UPDATE, expect.anything())

    const visibilityCall = mockChannel.on.mock.calls.find((call: unknown[]) => call[0] === PERF_EVENTS.PANEL_VISIBILITY)
    const handleVisibility = visibilityCall?.[1] as (visible: boolean) => void
    handleVisibility(true)

    expect(mockChannel.emit).toHaveBeenCalledWith(
      PERF_EVENTS.PROFILER_UPDATE,
      expect.objectContaining({
        id: 'Story(story-profiler-replay)',
        storyId: 'story-profiler-replay',
        metrics: expect.objectContaining({reactMountCount: 1}) as unknown,
      }),
    )

    // Subsequent commits while the panel is visible emit live updates
    mockChannel.emit.mockClear()
    core?.manager.reportRender({
      profilerId: 'Story(story-profiler-replay)',
      storyId: 'story-profiler-replay',
      phase: 'update',
      actualDuration: 2.0,
      baseDuration: 2.5,
      startTime: 20,
      commitTime: 23,
    })
    expect(mockChannel.emit).toHaveBeenCalledWith(
      PERF_EVENTS.PROFILER_UPDATE,
      expect.objectContaining({
        id: 'Story(story-profiler-replay)',
        storyId: 'story-profiler-replay',
        metrics: expect.objectContaining({reactRenderCount: 2}) as unknown,
      }),
    )
  })

  it('defers #storybook-root MutationObserver until collection starts and disconnects it on stop', async () => {
    const existingRoot = document.getElementById('storybook-root')
    existingRoot?.remove()

    const observeSpy = vi.spyOn(MutationObserver.prototype, 'observe')
    const disconnectSpy = vi.spyOn(MutationObserver.prototype, 'disconnect')

    try {
      withPerformanceMonitor(
        vi.fn(() => ''),
        makeCtx({id: 'story-lazy-root'}),
      )

      // No #storybook-root and no active collection lease => no MutationObserver on document.body
      expect(observeSpy).not.toHaveBeenCalled()

      // Acquiring a collection lease starts fallback root discovery
      const core = getActiveCore()
      if (!core) {
        throw new Error('Expected active core')
      }
      core.acquireCollection('panel')
      expect(observeSpy).toHaveBeenCalledWith(document.body, {childList: true, subtree: true})

      // Stopping the core disconnects the discovery observer immediately
      const observeContainerSpy = vi.spyOn(core, 'observeContainer')
      core.stop()
      expect(disconnectSpy).toHaveBeenCalled()

      // Appending #storybook-root after stop() must NOT trigger root discovery
      const lateRoot = document.createElement('div')
      lateRoot.id = 'storybook-root'
      document.body.appendChild(lateRoot)
      try {
        await Promise.resolve()
        expect(observeContainerSpy).not.toHaveBeenCalled()
      } finally {
        lateRoot.remove()
      }
    } finally {
      observeSpy.mockRestore()
      disconnectSpy.mockRestore()
    }
  })
})
