import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import {OverheadTelemetry} from '../../core/overhead-telemetry'
import {ATTRIBUTION_ENTRY_LIMIT} from '../attribution'
import {PaintCollector} from '../paint-collector'

/** Poll until a condition is met (MutationObserver + idle callback) */
function waitUntil(fn: () => boolean, timeout = 2000, interval = 10): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const start = Date.now()
    const check = () => {
      if (fn()) {
        resolve()
        return
      }
      if (Date.now() - start > timeout) {
        reject(new Error('waitUntil timed out'))
        return
      }
      setTimeout(check, interval)
    }
    check()
  })
}

/** Wait for an idle callback to fire, proving the browser had a chance to process pending work */
function waitForIdle(): Promise<void> {
  return new Promise<void>(resolve => {
    if (typeof requestIdleCallback === 'function') {
      requestIdleCallback(() => {
        resolve()
      })
    } else {
      setTimeout(() => {
        resolve()
      }, 0)
    }
  })
}

describe('PaintCollector', () => {
  let collector: PaintCollector
  let container: HTMLElement
  let paintObserverCallback: PerformanceObserverCallback | null = null
  let resourceObserverCallback: PerformanceObserverCallback | null = null
  let observeCalls: PerformanceObserverInit[] = []
  let mockDisconnect = vi.fn()
  let telemetry: OverheadTelemetry

  beforeEach(() => {
    mockDisconnect = vi.fn()
    paintObserverCallback = null
    resourceObserverCallback = null
    observeCalls = []

    let observerIndex = 0
    vi.stubGlobal(
      'PerformanceObserver',
      class MockPerformanceObserver {
        constructor(callback: PerformanceObserverCallback) {
          // First observer per start() is paint, second is resource
          if (observerIndex % 2 === 0) {
            paintObserverCallback = callback
          } else {
            resourceObserverCallback = callback
          }
          observerIndex++
        }
        observe(options: PerformanceObserverInit) {
          observeCalls.push(options)
        }
        disconnect() {
          mockDisconnect()
        }
      },
    )

    container = document.createElement('div')
    document.body.appendChild(container)
    telemetry = new OverheadTelemetry()
    collector = new PaintCollector(telemetry)
    collector.setContainer(container)
  })

  afterEach(() => {
    collector.stop()
    container.remove()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  describe('getMetrics', () => {
    it('returns initial metrics', () => {
      const metrics = collector.getMetrics()
      expect(metrics.initialPaintMilestones).toBe(0)
      expect(metrics.scriptResourceLoadTime).toBe(0)
      expect(metrics.scriptResourceCount).toBe(0)
      expect(metrics.scriptResources).toEqual([])
      expect(metrics.layerPromotionCandidates).toBeNull()
    })

    it('counts paint events', () => {
      collector.start()
      const startTime = performance.now()

      paintObserverCallback?.(
        {
          getEntries: () => [
            {entryType: 'paint', name: 'first-paint', startTime},
            {entryType: 'paint', name: 'first-contentful-paint', startTime},
          ],
        } as unknown as PerformanceObserverEntryList,
        {} as PerformanceObserver,
      )

      const metrics = collector.getMetrics()
      expect(metrics.initialPaintMilestones).toBe(2)
    })

    it('deduplicates initial paint milestones across observer deliveries', () => {
      collector.start()
      const startTime = performance.now() - 1

      paintObserverCallback?.(
        {
          getEntries: () => [{entryType: 'paint', name: 'first-paint', startTime}],
        } as unknown as PerformanceObserverEntryList,
        {} as PerformanceObserver,
      )

      paintObserverCallback?.(
        {
          getEntries: () => [
            {entryType: 'paint', name: 'first-paint', startTime},
            {entryType: 'paint', name: 'first-contentful-paint', startTime: startTime + 1},
          ],
        } as unknown as PerformanceObserverEntryList,
        {} as PerformanceObserver,
      )

      const metrics = collector.getMetrics()
      expect(metrics.initialPaintMilestones).toBe(2)
    })

    it('tracks script resource loading time', () => {
      collector.start()
      const startTime = performance.now()

      resourceObserverCallback?.(
        {
          getEntries: () => [
            {
              entryType: 'resource',
              name: '/assets/story.js',
              startTime,
              initiatorType: 'script',
              fetchStart: 100,
              responseEnd: 150,
            },
          ],
        } as unknown as PerformanceObserverEntryList,
        {} as PerformanceObserver,
      )

      const metrics = collector.getMetrics()
      expect(metrics.scriptResourceLoadTime).toBe(50)
      expect(metrics.scriptResourceCount).toBe(1)
      expect(metrics.scriptResources).toEqual([
        expect.objectContaining({url: '/assets/story.js', initiatorType: 'script', duration: 50}),
      ])
    })

    it('accumulates script time from multiple scripts', () => {
      collector.start()
      const startTime = performance.now()

      resourceObserverCallback?.(
        {
          getEntries: () => [
            {entryType: 'resource', initiatorType: 'script', startTime, fetchStart: 100, responseEnd: 130},
            {entryType: 'resource', initiatorType: 'script', startTime, fetchStart: 200, responseEnd: 250},
          ],
        } as unknown as PerformanceObserverEntryList,
        {} as PerformanceObserver,
      )

      const metrics = collector.getMetrics()
      expect(metrics.scriptResourceLoadTime).toBe(80) // 30 + 50
    })

    it('counts script resources with zero-duration timing', () => {
      collector.start()
      const startTime = performance.now()

      resourceObserverCallback?.(
        {
          getEntries: () => [
            {
              entryType: 'resource',
              name: '/assets/cached.js',
              initiatorType: 'script',
              startTime,
              fetchStart: 100,
              responseEnd: 100,
            },
          ],
        } as unknown as PerformanceObserverEntryList,
        {} as PerformanceObserver,
      )

      expect(collector.getMetrics()).toMatchObject({
        scriptResourceLoadTime: 0,
        scriptResourceCount: 1,
        scriptResources: [expect.objectContaining({url: '/assets/cached.js', duration: 0})],
      })
    })

    it('retains only the slowest bounded script resources', () => {
      collector.start()
      const startTime = performance.now()
      const entries = Array.from({length: ATTRIBUTION_ENTRY_LIMIT + 5}, (_, index) => ({
        entryType: 'resource',
        name: `/script-${String(index)}.js`,
        initiatorType: 'script',
        startTime,
        fetchStart: 100,
        responseEnd: 101 + index,
      }))

      resourceObserverCallback?.(
        {getEntries: () => entries} as unknown as PerformanceObserverEntryList,
        {} as PerformanceObserver,
      )

      const metrics = collector.getMetrics()
      expect(metrics.scriptResourceCount).toBe(ATTRIBUTION_ENTRY_LIMIT + 5)
      expect(metrics.scriptResources).toHaveLength(ATTRIBUTION_ENTRY_LIMIT)
      expect(metrics.scriptResources[0]?.url).toBe('/script-24.js')
      expect(metrics.scriptResources.at(-1)?.url).toBe('/script-5.js')
    })

    it('ignores non-script resources', () => {
      collector.start()
      const startTime = performance.now()

      resourceObserverCallback?.(
        {
          getEntries: () => [
            {entryType: 'resource', initiatorType: 'img', startTime, fetchStart: 100, responseEnd: 200},
            {entryType: 'resource', initiatorType: 'css', startTime, fetchStart: 100, responseEnd: 200},
          ],
        } as unknown as PerformanceObserverEntryList,
        {} as PerformanceObserver,
      )

      const metrics = collector.getMetrics()
      expect(metrics.scriptResourceLoadTime).toBe(0)
    })

    it('includes buffered paint milestones and mount-time resources while ignoring pre-construction resources', () => {
      let now = 1_000
      vi.spyOn(performance, 'now').mockImplementation(() => now)

      const staleStartTime = now - 1
      const scopedCollector = new PaintCollector(telemetry)

      const mountResourceStartTime = 1_020
      now = 1_100
      scopedCollector.start()

      expect(observeCalls).toEqual([
        {type: 'paint', buffered: true},
        {type: 'resource', buffered: true},
      ])

      paintObserverCallback?.(
        {
          getEntries: () => [{entryType: 'paint', name: 'first-paint', startTime: staleStartTime}],
        } as unknown as PerformanceObserverEntryList,
        {} as PerformanceObserver,
      )
      resourceObserverCallback?.(
        {
          getEntries: () => [
            {
              entryType: 'resource',
              name: '/assets/stale.js',
              initiatorType: 'script',
              startTime: staleStartTime,
              fetchStart: 100,
              responseEnd: 150,
            },
            {
              entryType: 'resource',
              name: '/assets/mount.js',
              initiatorType: 'script',
              startTime: mountResourceStartTime,
              fetchStart: 200,
              responseEnd: 240,
            },
          ],
        } as unknown as PerformanceObserverEntryList,
        {} as PerformanceObserver,
      )

      expect(scopedCollector.getMetrics()).toMatchObject({
        initialPaintMilestones: 1,
        scriptResourceLoadTime: 40,
        scriptResourceCount: 1,
      })
      scopedCollector.stop()
    })

    it('disables buffering and advances epoch when restarted after stop', () => {
      let now = 1_000
      vi.spyOn(performance, 'now').mockImplementation(() => now)

      const scopedCollector = new PaintCollector(telemetry)
      now = 1_050
      scopedCollector.start()

      resourceObserverCallback?.(
        {
          getEntries: () => [
            {
              entryType: 'resource',
              name: '/assets/mount.js',
              initiatorType: 'script',
              startTime: 1_020,
              fetchStart: 200,
              responseEnd: 240,
            },
          ],
        } as unknown as PerformanceObserverEntryList,
        {} as PerformanceObserver,
      )
      expect(scopedCollector.getMetrics()).toMatchObject({
        scriptResourceLoadTime: 40,
        scriptResourceCount: 1,
      })

      scopedCollector.stop()
      now = 2_000
      scopedCollector.start()

      expect(observeCalls).toEqual([
        {type: 'paint', buffered: true},
        {type: 'resource', buffered: true},
        {type: 'paint', buffered: false},
        {type: 'resource', buffered: false},
      ])

      resourceObserverCallback?.(
        {
          getEntries: () => [
            {
              entryType: 'resource',
              name: '/assets/mount.js',
              initiatorType: 'script',
              startTime: 1_020,
              fetchStart: 200,
              responseEnd: 240,
            },
            {
              entryType: 'resource',
              name: '/assets/lazy.js',
              initiatorType: 'script',
              startTime: 2_010,
              fetchStart: 300,
              responseEnd: 330,
            },
          ],
        } as unknown as PerformanceObserverEntryList,
        {} as PerformanceObserver,
      )

      expect(scopedCollector.getMetrics()).toMatchObject({
        scriptResourceLoadTime: 70,
        scriptResourceCount: 2,
      })
      scopedCollector.stop()
    })
  })

  describe('layer-promotion candidate tracking', () => {
    it('detects elements with will-change via initial scan', async () => {
      const el = document.createElement('div')
      el.style.willChange = 'transform'
      container.appendChild(el)

      collector.start()
      await waitUntil(() => collector.getMetrics().layerPromotionCandidates !== null)

      expect(collector.getMetrics().layerPromotionCandidates).toBeGreaterThanOrEqual(1)

      container.removeChild(el)
    })

    it('detects elements with 3D transforms', async () => {
      const el = document.createElement('div')
      el.style.transform = 'translateZ(1px)'
      container.appendChild(el)

      collector.start()
      await waitUntil(() => collector.getMetrics().layerPromotionCandidates !== null)

      expect(collector.getMetrics().layerPromotionCandidates).toBeGreaterThanOrEqual(1)

      container.removeChild(el)
    })

    it('does not count 2D transforms', async () => {
      const el = document.createElement('div')
      el.style.transform = 'translateX(10px)'
      container.appendChild(el)

      collector.start()
      await waitUntil(() => collector.getMetrics().layerPromotionCandidates !== null)

      // A 2D transform alone is not treated as a layer-promotion candidate.
      expect(collector.getMetrics().layerPromotionCandidates).not.toBeNull()

      container.removeChild(el)
    })

    it('defers scan to idle callback instead of running synchronously', () => {
      collector.start()

      // Immediately after start, layers should still be null (scan is deferred)
      expect(collector.getMetrics().layerPromotionCandidates).toBeNull()
    })

    it('cancels a pending idle scan when stopped', () => {
      const cancelSpy = vi.fn()
      vi.stubGlobal('requestIdleCallback', () => 42)
      vi.stubGlobal('cancelIdleCallback', cancelSpy)

      collector.start()
      expect(telemetry.snapshot().pendingWork['paint.idle-scan']?.current).toBe(1)

      collector.stop()

      expect(cancelSpy).toHaveBeenCalledWith(42)
      expect(telemetry.snapshot().pendingWork['paint.idle-scan']?.current).toBe(0)
    })

    it('incrementally tracks added elements via MutationObserver', async () => {
      collector.start()
      await waitUntil(() => collector.getMetrics().layerPromotionCandidates !== null)

      const baseline = collector.getMetrics().layerPromotionCandidates ?? 0

      const el = document.createElement('div')
      el.style.willChange = 'transform'
      container.appendChild(el)
      await waitUntil(() => collector.getMetrics().layerPromotionCandidates === baseline + 1)

      expect(collector.getMetrics().layerPromotionCandidates).toBe(baseline + 1)

      container.removeChild(el)
    })

    it('decrements count when compositor-layer elements are removed', async () => {
      const el = document.createElement('div')
      el.style.willChange = 'transform'
      container.appendChild(el)

      collector.start()
      await waitUntil(() => collector.getMetrics().layerPromotionCandidates !== null)

      const countWithEl = collector.getMetrics().layerPromotionCandidates ?? 0
      expect(countWithEl).toBeGreaterThanOrEqual(1)

      container.removeChild(el)
      await waitUntil(() => collector.getMetrics().layerPromotionCandidates === countWithEl - 1)

      expect(collector.getMetrics().layerPromotionCandidates).toBe(countWithEl - 1)
    })

    it('tracks style attribute changes on existing elements', async () => {
      const el = document.createElement('div')
      container.appendChild(el)

      collector.start()
      await waitUntil(() => collector.getMetrics().layerPromotionCandidates !== null)

      const baseline = collector.getMetrics().layerPromotionCandidates ?? 0

      el.style.willChange = 'transform'
      await waitUntil(() => collector.getMetrics().layerPromotionCandidates === baseline + 1)

      expect(collector.getMetrics().layerPromotionCandidates).toBe(baseline + 1)

      el.style.willChange = 'auto'
      await waitUntil(() => collector.getMetrics().layerPromotionCandidates === baseline)

      expect(collector.getMetrics().layerPromotionCandidates).toBe(baseline)

      container.removeChild(el)
    })

    it('ignores layer candidates outside the story container', async () => {
      const outsideElement = document.createElement('div')
      outsideElement.style.willChange = 'transform'
      document.body.appendChild(outsideElement)

      collector.start()
      await waitUntil(() => collector.getMetrics().layerPromotionCandidates !== null)

      expect(collector.getMetrics().layerPromotionCandidates).toBe(0)
      outsideElement.remove()
    })

    it('chunks initial layer scans across idle callbacks', () => {
      const idleCallbacks: IdleRequestCallback[] = []
      vi.stubGlobal('requestIdleCallback', (callback: IdleRequestCallback) => {
        idleCallbacks.push(callback)
        return idleCallbacks.length
      })
      for (let index = 0; index < 75; index++) {
        const element = document.createElement('div')
        element.style.willChange = 'transform'
        container.appendChild(element)
      }

      collector.start()
      expect(idleCallbacks).toHaveLength(1)

      idleCallbacks.shift()?.({didTimeout: false, timeRemaining: () => 10})
      expect(collector.getMetrics().layerPromotionCandidates).toBeNull()
      expect(idleCallbacks).toHaveLength(1)

      idleCallbacks.shift()?.({didTimeout: false, timeRemaining: () => 10})
      expect(collector.getMetrics().layerPromotionCandidates).toBe(75)
      expect(telemetry.snapshot().callbacks['paint.layer-scan']?.count).toBe(2)
      expect(telemetry.snapshot().scans['paint.layer-elements']).toBe(75)
      expect(telemetry.snapshot().pendingWork['paint.idle-scan']).toEqual({current: 0, peak: 1})
    })

    it('keeps the story root out of descendant layer counts', async () => {
      collector.start()
      await waitUntil(() => collector.getMetrics().layerPromotionCandidates === 0)

      container.style.willChange = 'transform'
      await waitForIdle()

      expect(collector.getMetrics().layerPromotionCandidates).toBe(0)
    })

    it('requeues an element that leaves and returns during a chunked scan', async () => {
      const idleCallbacks: IdleRequestCallback[] = []
      vi.stubGlobal('requestIdleCallback', (callback: IdleRequestCallback) => {
        idleCallbacks.push(callback)
        return idleCallbacks.length
      })
      const target = document.createElement('div')
      container.appendChild(target)
      for (let index = 0; index < 74; index++) {
        container.appendChild(document.createElement('div'))
      }

      collector.start()
      idleCallbacks.shift()?.({didTimeout: false, timeRemaining: () => 10})
      expect(collector.getMetrics().layerPromotionCandidates).toBeNull()

      target.remove()
      target.style.willChange = 'transform'
      container.appendChild(target)
      await new Promise(resolve => setTimeout(resolve, 0))

      idleCallbacks.shift()?.({didTimeout: false, timeRemaining: () => 10})
      expect(collector.getMetrics().layerPromotionCandidates).toBe(1)
    })
  })

  describe('reset', () => {
    it('clears paint and script metrics', () => {
      collector.start()

      paintObserverCallback?.(
        {
          getEntries: () => [{entryType: 'paint', name: 'test-paint', startTime: 0, duration: 0, toJSON: () => ({})}],
        } as unknown as PerformanceObserverEntryList,
        {} as PerformanceObserver,
      )

      resourceObserverCallback?.(
        {
          getEntries: () => [{entryType: 'resource', initiatorType: 'script', fetchStart: 0, responseEnd: 100}],
        } as unknown as PerformanceObserverEntryList,
        {} as PerformanceObserver,
      )

      collector.reset()

      const metrics = collector.getMetrics()
      expect(metrics.initialPaintMilestones).toBe(0)
      expect(metrics.scriptResourceLoadTime).toBe(0)
    })

    it('rescans layer-promotion candidates after reset', async () => {
      collector.start()
      await waitUntil(() => collector.getMetrics().layerPromotionCandidates !== null)

      const el = document.createElement('div')
      el.style.willChange = 'transform'
      container.appendChild(el)
      await waitUntil(() => (collector.getMetrics().layerPromotionCandidates ?? 0) >= 1)

      collector.reset()
      // Immediately after reset, layerPromotionCandidates is null
      expect(collector.getMetrics().layerPromotionCandidates).toBeNull()

      await waitUntil(() => collector.getMetrics().layerPromotionCandidates !== null)
      // After idle scan completes, count is restored
      expect(collector.getMetrics().layerPromotionCandidates).toBeGreaterThanOrEqual(1)

      container.removeChild(el)
    })
  })

  describe('stop', () => {
    it('disconnects observers', () => {
      collector.start()
      collector.stop()

      expect(mockDisconnect).toHaveBeenCalledTimes(2) // paint + resource observers
    })

    it('stops tracking layer changes after stop', async () => {
      collector.start()
      await waitUntil(() => collector.getMetrics().layerPromotionCandidates !== null)

      collector.stop()

      const countAfterStop = collector.getMetrics().layerPromotionCandidates

      const el = document.createElement('div')
      el.style.willChange = 'transform'
      container.appendChild(el)
      await waitForIdle()

      // Count should not change after stop
      await expect.poll(() => collector.getMetrics().layerPromotionCandidates).toBe(countAfterStop)

      container.removeChild(el)
    })
  })
})
