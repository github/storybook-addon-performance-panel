import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import {CollectorManager} from '../../collectors/collector-manager'
import {OverheadTelemetry} from '../../core/overhead-telemetry'
import type {RenderInfo} from '../../core/performance-types'

/**
 * Helper to create a RenderInfo object with sensible defaults.
 */
function createRenderInfo(overrides: Partial<RenderInfo> = {}): RenderInfo {
  const startTime = overrides.startTime ?? 0
  const actualDuration = overrides.actualDuration ?? 10
  const commitTime = overrides.commitTime ?? startTime + actualDuration
  return {
    profilerId: 'test-profiler',
    storyId: 'test-story',
    phase: 'mount',
    actualDuration,
    baseDuration: actualDuration * 1.2,
    startTime,
    commitTime,
    ...overrides,
  }
}

describe('CollectorManager', () => {
  let manager: CollectorManager
  let rafCallback: FrameRequestCallback | null = null
  let rafId = 0

  beforeEach(() => {
    // Mock requestAnimationFrame for frame timing collector
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(callback => {
      rafCallback = callback
      return ++rafId
    })
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {
      rafCallback = null
    })
    vi.spyOn(performance, 'now').mockReturnValue(0)

    manager = new CollectorManager({})
  })

  afterEach(() => {
    manager.stop()
    vi.restoreAllMocks()
  })

  describe('constructor', () => {
    it('creates all collectors', () => {
      expect(manager.collectors.frame).toBeDefined()
      expect(manager.collectors.input).toBeDefined()
      expect(manager.collectors.mainThread).toBeDefined()
      expect(manager.collectors.loaf).toBeDefined()
      expect(manager.collectors.layoutShift).toBeDefined()
      expect(manager.collectors.memory).toBeDefined()
      expect(manager.collectors.style).toBeDefined()
      expect(manager.collectors.react).toBeDefined()
      expect(manager.collectors.paint).toBeDefined()
      expect(manager.collectors.elementTiming).toBeDefined()
    })

    it('initializes with isRunning=false', () => {
      expect(manager.isRunning).toBe(false)
    })

    it('does not patch global DOM prototypes when started', () => {
      const offsetWidthDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth')
      const setPropertyDescriptor = Object.getOwnPropertyDescriptor(CSSStyleDeclaration.prototype, 'setProperty')

      manager.start()

      expect(Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth')).toEqual(offsetWidthDescriptor)
      expect(Object.getOwnPropertyDescriptor(CSSStyleDeclaration.prototype, 'setProperty')).toEqual(
        setPropertyDescriptor,
      )
    })
  })

  describe('start', () => {
    it('sets isRunning to true', () => {
      manager.start()
      expect(manager.isRunning).toBe(true)
    })

    it('starts all collectors (RAF loop begins)', () => {
      manager.start()
      // Frame timing collector uses requestAnimationFrame
      expect(window.requestAnimationFrame).toHaveBeenCalled()
    })

    it('is idempotent - calling twice does not restart', () => {
      manager.start()
      const callCount = (window.requestAnimationFrame as ReturnType<typeof vi.fn>).mock.calls.length

      manager.start() // second call
      expect((window.requestAnimationFrame as ReturnType<typeof vi.fn>).mock.calls.length).toBe(callCount)
    })
  })

  describe('stop', () => {
    it('sets isRunning to false', () => {
      manager.start()
      manager.stop()
      expect(manager.isRunning).toBe(false)
    })

    it('stops all collectors (RAF loop cancelled)', () => {
      manager.start()
      manager.stop()
      expect(window.cancelAnimationFrame).toHaveBeenCalled()
    })

    it('is idempotent - calling twice does not error', () => {
      manager.start()
      manager.stop()
      manager.stop() // second call - should not throw
      expect(manager.isRunning).toBe(false)
    })

    it('no-ops if not running', () => {
      manager.stop() // never started
      expect(window.cancelAnimationFrame).not.toHaveBeenCalled()
    })
  })

  describe('reset', () => {
    it('resets all collectors to initial state', () => {
      manager.start()

      // Report some React renders to generate metrics
      manager.reportRender(createRenderInfo({phase: 'mount', actualDuration: 10}))
      manager.reportRender(createRenderInfo({phase: 'update', actualDuration: 5}))

      // Verify we have metrics
      let reactMetrics = manager.collectors.react.getMetrics()
      expect(reactMetrics.reactRenderCount).toBe(2)

      manager.reset()

      // Verify metrics are cleared
      reactMetrics = manager.collectors.react.getMetrics()
      expect(reactMetrics.reactRenderCount).toBe(0)
    })

    it('can be called whether running or not', () => {
      // Reset when not running
      manager.reset()
      expect(manager.isRunning).toBe(false)

      // Start and reset
      manager.start()
      manager.reset()
      expect(manager.isRunning).toBe(true) // reset doesn't change running state
    })
  })

  describe('reportRender', () => {
    it('delegates to react collector', () => {
      manager.start()

      manager.reportRender(createRenderInfo({phase: 'mount', actualDuration: 10}))
      manager.reportRender(createRenderInfo({phase: 'update', actualDuration: 5}))

      const metrics = manager.collectors.react.getMetrics()
      expect(metrics.reactRenderCount).toBe(2)
      expect(metrics.reactMountCount).toBe(1)
      expect(metrics.reactPostMountUpdateCount).toBe(1)
    })

    it('is the same function reference on each access', () => {
      const ref1 = manager.reportRender
      const ref2 = manager.reportRender
      expect(ref1).toBe(ref2)
    })
  })

  describe('observeContainer', () => {
    it('scopes style and paint collectors to the observed container', () => {
      const container = document.createElement('div')
      document.body.appendChild(container)
      const styleSpy = vi.spyOn(manager.collectors.style, 'setContainer')
      const paintSpy = vi.spyOn(manager.collectors.paint, 'setContainer')

      const cleanup = manager.observeContainer(container)

      expect(styleSpy).toHaveBeenCalledWith(container)
      expect(paintSpy).toHaveBeenCalledWith(container)

      cleanup()
      expect(styleSpy).toHaveBeenLastCalledWith(null)
      expect(paintSpy).toHaveBeenLastCalledWith(null)
      container.remove()
    })

    it('counts elements in container on initial call', () => {
      const container = document.createElement('div')
      container.innerHTML = '<span></span><span></span><span></span>'
      document.body.appendChild(container)

      const cleanup = manager.observeContainer(container)

      // Initial count should happen synchronously
      const metrics = manager.computeMetrics()
      expect(metrics.domElements).toBe(3)

      cleanup()
      document.body.removeChild(container)
    })

    it('returns cleanup function that disconnects observer', () => {
      const container = document.createElement('div')
      document.body.appendChild(container)

      const cleanup = manager.observeContainer(container)
      expect(typeof cleanup).toBe('function')

      // Should not throw
      cleanup()
      document.body.removeChild(container)
    })

    it('updates count when DOM changes (after throttle)', async () => {
      vi.useFakeTimers()
      const container = document.createElement('div')
      document.body.appendChild(container)

      const cleanup = manager.observeContainer(container)

      // Initial count is 0
      expect(manager.computeMetrics().domElements).toBe(0)

      // Add elements
      container.innerHTML = '<div><span></span></div>'

      // Count is throttled - advance timers
      await vi.advanceTimersByTimeAsync(600)

      expect(manager.computeMetrics().domElements).toBe(2)

      cleanup()
      document.body.removeChild(container)
      vi.useRealTimers()
    })
  })

  describe('updateSparklineData', () => {
    it('updates memory collector', () => {
      const updateSpy = vi.spyOn(manager.collectors.memory, 'update')
      manager.updateSparklineData()
      expect(updateSpy).toHaveBeenCalled()
    })

    it('layer-promotion candidates are tracked automatically via MutationObserver', () => {
      // Candidate tracking is handled internally by PaintCollector.
      // via MutationObserver — no manual updateCompositorLayers() call needed
      manager.updateSparklineData()
      // Just verify no error is thrown
    })
  })

  describe('getFrameMetrics', () => {
    it('returns frame timing metrics', () => {
      const metrics = manager.getFrameMetrics()
      expect(metrics).toEqual({
        frameTimes: [],
        maxFrameTime: 0,
        peakFrameTime: 0,
        estimatedRefreshRate: null,
        frameBudget: null,
        observedFrameIntervals: 0,
        inferredDroppedFrames: 0,
        excludedFrameIntervals: 0,
        frameJitter: 0,
        frameStability: 100,
      })
    })

    it('returns updated metrics after collecting', () => {
      manager.start()

      // Seed the frame baseline, then simulate a measured frame.
      vi.spyOn(performance, 'now').mockReturnValue(10)
      rafCallback?.(10)
      vi.spyOn(performance, 'now').mockReturnValue(26.67)
      rafCallback?.(26.67)

      const metrics = manager.getFrameMetrics()
      expect(metrics.frameTimes.length).toBeGreaterThan(0)
    })
  })

  describe('computeMetrics', () => {
    it('returns PerformanceMetrics object with all expected fields', () => {
      const metrics = manager.computeMetrics()

      // Core timing metrics
      expect(metrics).toHaveProperty('fps')
      expect(metrics).toHaveProperty('frameTime')
      expect(metrics).toHaveProperty('maxFrameTime')
      expect(metrics).toHaveProperty('inputLatency')
      expect(metrics).toHaveProperty('pointerFrameInterval')
      expect(metrics).toHaveProperty('avgInputDelay')
      expect(metrics).toHaveProperty('avgProcessingTime')
      expect(metrics).toHaveProperty('avgPresentationDelay')

      // Memory metrics
      expect(metrics).toHaveProperty('memoryUsedMB')
      expect(metrics).toHaveProperty('memoryDeltaMB')
      expect(metrics).toHaveProperty('peakMemoryMB')
      expect(metrics).toHaveProperty('memoryHistory')

      // History arrays (internal state)
      expect(metrics).toHaveProperty('fpsHistory')
      expect(metrics).toHaveProperty('frameTimeHistory')

      // Long task metrics
      expect(metrics).toHaveProperty('longTaskSupported')
      expect(metrics).toHaveProperty('longTasks')
      expect(metrics).toHaveProperty('longestTask')
      expect(metrics).toHaveProperty('totalBlockingTime')

      // LoAF metrics
      expect(metrics).toHaveProperty('loafSupported')
      expect(metrics).toHaveProperty('loafCount')
      expect(metrics).toHaveProperty('totalLoafBlockingDuration')
      expect(metrics).toHaveProperty('loafsWithForcedStyleAndLayout')

      // Layout shift metrics
      expect(metrics).toHaveProperty('layoutShiftSupported')
      expect(metrics).toHaveProperty('layoutShiftScore')
      expect(metrics).toHaveProperty('layoutShiftCount')
      expect(metrics).toHaveProperty('currentSessionCLS')
      expect(metrics).toHaveProperty('layoutShiftAttribution')

      // React metrics
      expect(metrics).toHaveProperty('reactMountCount')
      expect(metrics).toHaveProperty('reactRenderCount')
      expect(metrics).toHaveProperty('slowReactUpdates')
      expect(metrics).toHaveProperty('reactP95Duration')

      // DOM metrics
      expect(metrics).toHaveProperty('domElements')
      expect(metrics).toHaveProperty('layerPromotionCandidates')

      // Element timing metrics
      expect(metrics).toHaveProperty('elementTimingSupported')
      expect(metrics).toHaveProperty('elementTimingCount')
      expect(metrics).toHaveProperty('elementTimings')
      expect(metrics).toHaveProperty('scriptResources')
    })

    it('uses setDomElementCount to update domElements', () => {
      manager.setDomElementCount(150)
      const metrics = manager.computeMetrics()
      expect(metrics.domElements).toBe(150)
    })

    it('preserves raw Element Timing timestamps', () => {
      vi.spyOn(manager.collectors.elementTiming, 'getMetrics').mockReturnValue({
        elementTimingSupported: true,
        elementCount: 1,
        largestRenderTime: 125.678,
        elements: [
          {
            identifier: 'hero',
            renderTime: 125.678,
            rawRenderTime: 1_125.6789,
            loadTime: 100.123,
            rawLoadTime: 1_100.1234,
            selector: '#hero',
            tagName: 'img',
          },
        ],
      })

      expect(manager.computeMetrics().elementTimings[0]).toMatchObject({
        renderTime: 125.7,
        rawRenderTime: 1_125.6789,
        loadTime: 100.1,
        rawLoadTime: 1_100.1234,
      })
    })

    it('copies sparkline arrays to avoid external mutation', () => {
      manager.start()

      // Simulate frames to build sparkline data
      vi.spyOn(performance, 'now').mockReturnValue(16.67)
      rafCallback?.(16.67)

      manager.updateSparklineData()

      const metrics1 = manager.computeMetrics()
      const metrics2 = manager.computeMetrics()

      // Should be separate array instances
      expect(metrics1.fpsHistory).not.toBe(metrics2.fpsHistory)
    })

    it('computes fps from frame times', () => {
      manager.start()

      // Simulate frames at ~60fps (16.67ms each)
      vi.spyOn(performance, 'now').mockReturnValue(16.67)
      rafCallback?.(16.67)
      vi.spyOn(performance, 'now').mockReturnValue(33.34)
      rafCallback?.(33.34)

      const metrics = manager.computeMetrics()
      expect(metrics.fps).toBeGreaterThan(0)
      expect(metrics.frameTime).toBeGreaterThan(0)
    })

    it('computes memory delta when baseline available', () => {
      // Start to establish baseline
      manager.start()
      manager.collectors.memory.update()

      const metrics = manager.computeMetrics()
      // memoryDeltaMB should be calculated if memory API is available
      // In test environment it may be null
      expect(metrics).toHaveProperty('memoryDeltaMB')
    })

    it('samples current heap memory while running without calling updateSparklineData()', () => {
      const perf = performance as Performance & {
        memory?: {usedJSHeapSize: number; totalJSHeapSize: number; jsHeapSizeLimit: number}
      }
      const originalDescriptor = Object.getOwnPropertyDescriptor(perf, 'memory')
      const setHeapMB = (mb: number) => {
        Object.defineProperty(perf, 'memory', {
          value: {
            usedJSHeapSize: mb * 1024 * 1024,
            totalJSHeapSize: 200 * 1024 * 1024,
            jsHeapSizeLimit: 400 * 1024 * 1024,
          },
          configurable: true,
        })
      }

      try {
        setHeapMB(50)
        vi.spyOn(performance, 'now').mockReturnValue(0)
        manager.start()

        setHeapMB(65)
        vi.spyOn(performance, 'now').mockReturnValue(1_000)

        const metrics = manager.computeMetrics()
        expect(metrics.memoryUsedMB).toBe(65)
        expect(metrics.peakMemoryMB).toBe(65)
        expect(metrics.memoryDeltaMB).toBe(15)
        expect(metrics.gcPressure).toBe(15)
        expect(metrics.memoryHistory).toEqual([])

        // Does not sample when stopped
        manager.stop()
        setHeapMB(80)
        const stoppedMetrics = manager.computeMetrics()
        expect(stoppedMetrics.memoryUsedMB).toBe(65)
        expect(stoppedMetrics.peakMemoryMB).toBe(65)
      } finally {
        if (originalDescriptor) {
          Object.defineProperty(perf, 'memory', originalDescriptor)
        } else {
          delete perf.memory
        }
      }
    })

    it('includes React render metrics', () => {
      manager.start()
      manager.reportRender(createRenderInfo({phase: 'mount', actualDuration: 10}))
      manager.reportRender(createRenderInfo({phase: 'update', actualDuration: 20}))
      manager.reportRender(createRenderInfo({phase: 'update', actualDuration: 5}))

      const metrics = manager.computeMetrics()

      expect(metrics.reactMountCount).toBe(1)
      expect(metrics.reactMountDuration).toBe(10)
      expect(metrics.reactRenderCount).toBe(3)
      expect(metrics.reactPostMountUpdateCount).toBe(2)
      expect(metrics.slowReactUpdates).toBe(1) // 20ms > 16ms
    })

    it('maps renamed collector fields and interaction timing averages', () => {
      const inputMetrics = manager.collectors.input.getMetrics()
      vi.spyOn(manager.collectors.input, 'getMetrics').mockReturnValue({
        ...inputMetrics,
        pointerFrameIntervals: [8, 12],
        maxPointerFrameInterval: 14,
        pointerFrameJitter: 2,
        avgInputDelay: 4.56,
        avgProcessingTime: 12.34,
        avgPresentationDelay: 3.21,
      })
      const paintMetrics = manager.collectors.paint.getMetrics()
      vi.spyOn(manager.collectors.paint, 'getMetrics').mockReturnValue({
        ...paintMetrics,
        initialPaintMilestones: 2,
        scriptResourceLoadTime: 33.3,
        layerPromotionCandidates: 4,
      })
      const styleMetrics = manager.collectors.style.getMetrics()
      vi.spyOn(manager.collectors.style, 'getMetrics').mockReturnValue({
        ...styleMetrics,
        domMutationFrames: [2, 4],
        domMutationSampleDurationsMs: [200, 400],
      })

      const metrics = manager.computeMetrics()

      expect(metrics.pointerFrameInterval).toBe(10)
      expect(metrics.maxPointerFrameInterval).toBe(14)
      expect(metrics.pointerFrameJitter).toBe(2)
      expect(metrics.avgInputDelay).toBe(4.6)
      expect(metrics.avgProcessingTime).toBe(12.3)
      expect(metrics.avgPresentationDelay).toBe(3.2)
      expect(metrics.initialPaintMilestones).toBe(2)
      expect(metrics.scriptResourceLoadTime).toBe(33.3)
      expect(metrics.layerPromotionCandidates).toBe(4)
      expect(metrics.domMutationsPerSecond).toBe(10)
    })

    it('reports native LoAF forced style and layout evidence directly', () => {
      const loafMetrics = manager.collectors.loaf.getMetrics()
      vi.spyOn(manager.collectors.loaf, 'getMetrics').mockReturnValue({
        ...loafMetrics,
        loafsWithForcedStyleAndLayout: 2,
      })

      const metrics = manager.computeMetrics()
      expect(metrics.loafsWithForcedStyleAndLayout).toBe(2)
    })

    it('rounds numeric values appropriately', () => {
      const metrics = manager.computeMetrics()

      // These should be rounded to 1 decimal place
      expect(metrics.frameTime).toBe(Math.round(metrics.frameTime * 10) / 10)
      expect(metrics.maxFrameTime).toBe(Math.round(metrics.maxFrameTime * 10) / 10)
      expect(metrics.inputLatency).toBe(Math.round(metrics.inputLatency * 10) / 10)
      expect(metrics.pointerFrameInterval).toBe(Math.round(metrics.pointerFrameInterval * 10) / 10)
    })

    it('records compute duration only when internal telemetry is supplied', () => {
      const telemetry = new OverheadTelemetry()
      const instrumentedManager = new CollectorManager({overheadTelemetry: telemetry})

      instrumentedManager.computeMetrics()
      instrumentedManager.start()
      rafCallback?.(16.67)
      instrumentedManager.reportRender(createRenderInfo())

      const snapshot = telemetry.snapshot()
      expect(snapshot.computeMetrics.count).toBe(1)
      expect(snapshot.callbacks['frame.raf']?.count).toBe(1)
      expect(snapshot.callbacks['react.profiler']?.count).toBe(1)
      expect(snapshot.pendingWork['frame.raf']).toEqual({current: 1, peak: 1})
      instrumentedManager.stop()
    })
  })

  describe('integration', () => {
    it('full lifecycle: start → collect → compute → stop → reset', () => {
      // Start collecting
      manager.start()
      expect(manager.isRunning).toBe(true)

      // Generate some metrics
      manager.reportRender(createRenderInfo({phase: 'mount'}))
      manager.reportRender(createRenderInfo({phase: 'update', actualDuration: 5}))
      manager.updateSparklineData()

      // Compute metrics
      const metrics = manager.computeMetrics()
      expect(metrics.reactMountCount).toBe(1)
      expect(metrics.reactPostMountUpdateCount).toBe(1)

      // Stop collecting
      manager.stop()
      expect(manager.isRunning).toBe(false)

      // Reset for next interaction (note: mounts are preserved by design)
      manager.reset()
      const resetMetrics = manager.computeMetrics()
      // Mount count is preserved across resets (by design - mounts happen once)
      expect(resetMetrics.reactMountCount).toBe(1)
      // Update count is reset
      expect(resetMetrics.reactPostMountUpdateCount).toBe(0)
    })
  })
})
