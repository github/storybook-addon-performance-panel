import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import {type LoAFObserverWindow, LongAnimationFrameCollector} from '../../collectors/long-animation-frame-collector'

describe('LongAnimationFrameCollector', () => {
  let collector: LongAnimationFrameCollector
  let observerCallback: PerformanceObserverCallback | null = null
  let observeCalls: PerformanceObserverInit[] = []

  beforeEach(() => {
    observeCalls = []
    vi.stubGlobal(
      'PerformanceObserver',
      class MockPerformanceObserver {
        static supportedEntryTypes = ['long-animation-frame']
        constructor(callback: PerformanceObserverCallback) {
          observerCallback = callback
        }
        observe(options: PerformanceObserverInit) {
          observeCalls.push(options)
        }
        disconnect() {
          /* empty */
        }
      },
    )
    collector = new LongAnimationFrameCollector(undefined, {observerWindow: window, previewWindow: window})
  })

  afterEach(() => {
    collector.stop()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    observerCallback = null
  })

  describe('getMetrics', () => {
    it('returns initial metrics', () => {
      const metrics = collector.getMetrics()
      expect(metrics.loafCount).toBe(0)
      expect(metrics.totalLoafBlockingDuration).toBe(0)
      expect(metrics.longestLoafDuration).toBe(0)
      expect(metrics.longestLoafBlockingDuration).toBe(0)
      expect(metrics.avgLoafDuration).toBe(0)
      expect(metrics.p95LoafDuration).toBe(0)
      expect(metrics.loafsWithScripts).toBe(0)
      expect(metrics.loafsWithForcedStyleAndLayout).toBe(0)
      expect(metrics.lastLoaf).toBeNull()
      expect(metrics.worstLoaf).toBeNull()
    })

    it('reports whether LoAF API is supported', () => {
      const metrics = collector.getMetrics()
      // loafSupported will be true or false depending on browser
      expect(typeof metrics.loafSupported).toBe('boolean')
    })
  })

  describe('reset', () => {
    it('clears all metrics', () => {
      collector.reset()

      const metrics = collector.getMetrics()
      expect(metrics.loafCount).toBe(0)
      expect(metrics.totalLoafBlockingDuration).toBe(0)
      expect(metrics.longestLoafDuration).toBe(0)
      expect(metrics.longestLoafBlockingDuration).toBe(0)
      expect(metrics.avgLoafDuration).toBe(0)
      expect(metrics.p95LoafDuration).toBe(0)
      expect(metrics.loafsWithScripts).toBe(0)
      expect(metrics.lastLoaf).toBeNull()
      expect(metrics.worstLoaf).toBeNull()
    })
  })

  it('ignores buffered frames from before collector construction and captures mount-time frames on first start', () => {
    let now = 1_000
    vi.spyOn(performance, 'now').mockImplementation(() => now)

    const scopedCollector = new LongAnimationFrameCollector(undefined, {observerWindow: window, previewWindow: window})

    // Simulate panel visibility arriving asynchronously after mount-time LoAF
    now = 1_200
    scopedCollector.start()

    expect(observeCalls).toEqual([{type: 'long-animation-frame', buffered: true}])

    observerCallback?.(
      {
        getEntries: () => [
          // Finished before collector construction (850 + 100 = 950 <= 1_000): ignored
          {startTime: 850, duration: 100, blockingDuration: 50},
          // In-progress mount frame spanning collector construction (995 + 180 = 1_175 > 1_000): captured
          {startTime: 995, duration: 180, blockingDuration: 130},
          // Post-construction frame (1_020 + 80 = 1_100 > 1_000): captured
          {startTime: 1_020, duration: 80, blockingDuration: 30},
        ],
      } as unknown as PerformanceObserverEntryList,
      {} as PerformanceObserver,
    )

    expect(scopedCollector.getMetrics()).toMatchObject({
      loafCount: 2,
      longestLoafDuration: 180,
      totalLoafBlockingDuration: 160,
    })
    scopedCollector.stop()
  })

  it('excludes frames that began before an explicit reset but finished after it', () => {
    let now = 1_000
    vi.spyOn(performance, 'now').mockImplementation(() => now)

    const scopedCollector = new LongAnimationFrameCollector(undefined, {observerWindow: window, previewWindow: window})
    now = 1_050
    scopedCollector.start()

    now = 2_000
    scopedCollector.reset()

    observerCallback?.(
      {
        getEntries: () => [
          // Began before the reset and ended after it (1_950 + 100 = 2_050 > 2_000): excluded
          {startTime: 1_950, duration: 100, blockingDuration: 50},
          // Began at the reset epoch: captured
          {startTime: 2_000, duration: 60, blockingDuration: 10},
          // Began after the reset: captured
          {startTime: 2_100, duration: 70, blockingDuration: 20},
        ],
      } as unknown as PerformanceObserverEntryList,
      {} as PerformanceObserver,
    )

    expect(scopedCollector.getMetrics()).toMatchObject({
      loafCount: 2,
      longestLoafDuration: 70,
      totalLoafBlockingDuration: 30,
    })
    scopedCollector.stop()
  })

  it('disables buffering and advances epoch when restarted after stop', () => {
    let now = 1_000
    vi.spyOn(performance, 'now').mockImplementation(() => now)

    const scopedCollector = new LongAnimationFrameCollector(undefined, {observerWindow: window, previewWindow: window})
    now = 1_050
    scopedCollector.start()

    observerCallback?.(
      {
        getEntries: () => [{startTime: 1_020, duration: 80, blockingDuration: 30}],
      } as unknown as PerformanceObserverEntryList,
      {} as PerformanceObserver,
    )
    expect(scopedCollector.getMetrics().loafCount).toBe(1)

    scopedCollector.stop()
    now = 2_000
    scopedCollector.start()

    expect(observeCalls).toEqual([
      {type: 'long-animation-frame', buffered: true},
      {type: 'long-animation-frame', buffered: false},
    ])

    // Replayed entries from before reopen are ignored; new entries are counted
    observerCallback?.(
      {
        getEntries: () => [
          {startTime: 1_020, duration: 80, blockingDuration: 30},
          {startTime: 2_010, duration: 70, blockingDuration: 20},
        ],
      } as unknown as PerformanceObserverEntryList,
      {} as PerformanceObserver,
    )

    expect(scopedCollector.getMetrics()).toMatchObject({loafCount: 2, longestLoafDuration: 80})
    scopedCollector.stop()
  })

  describe('iframe observation', () => {
    it('observes same-origin top window, filters manager scripts, and anchors epoch on top performance clock', () => {
      let topNow = 5_000
      const topObserverCallbacks: PerformanceObserverCallback[] = []
      const topObserveCalls: PerformanceObserverInit[] = []

      class TopPerformanceObserver {
        static supportedEntryTypes = ['long-animation-frame']
        constructor(callback: PerformanceObserverCallback) {
          topObserverCallbacks.push(callback)
        }
        observe(options: PerformanceObserverInit) {
          topObserveCalls.push(options)
        }
        disconnect() {
          /* empty */
        }
      }

      const fakeTopWindow = {
        PerformanceObserver: TopPerformanceObserver as unknown as typeof PerformanceObserver,
        performance: {now: () => topNow},
      } satisfies LoAFObserverWindow
      const previewWindow = new EventTarget() as unknown as Window
      const managerWindow = {} as Window

      const iframeCollector = new LongAnimationFrameCollector(undefined, {
        observerWindow: fakeTopWindow,
        previewWindow,
      })
      expect(iframeCollector.getMetrics().loafSupported).toBe(true)

      topNow = 5_100
      iframeCollector.start()

      // Observed on top window, not preview window
      expect(observeCalls).toEqual([])
      expect(topObserveCalls).toEqual([{type: 'long-animation-frame', buffered: true}])

      topObserverCallbacks[0]?.(
        {
          getEntries: () => [
            // Stale entry finished before collector construction on top clock (4_800 + 120 = 4_920 <= 5_000)
            {
              startTime: 4_800,
              duration: 120,
              blockingDuration: 70,
              scripts: [{window: previewWindow, sourceURL: '/stale.js', duration: 90}],
            },
            // Manager-only LoAF: should be skipped completely
            {
              startTime: 5_010,
              duration: 200,
              blockingDuration: 150,
              scripts: [
                {
                  window: managerWindow,
                  sourceURL: '/sb-manager/runtime.js',
                  sourceFunctionName: 'updatePanel',
                  duration: 140,
                  forcedStyleAndLayoutDuration: 25,
                },
              ],
            },
            // Mixed frame: preview + manager scripts -> keep frame, attribute only preview scripts
            {
              startTime: 5_050,
              duration: 110,
              blockingDuration: 60,
              renderStart: 5_090,
              styleAndLayoutStart: 5_100,
              scripts: [
                {
                  window: managerWindow,
                  sourceURL: '/sb-manager/runtime.js',
                  sourceFunctionName: 'managerWork',
                  sourceCharPosition: 1,
                  invokerType: 'user-callback',
                  invoker: 'setTimeout',
                  executionStart: 5_051,
                  duration: 70,
                  forcedStyleAndLayoutDuration: 30,
                },
                {
                  window: previewWindow,
                  sourceURL: '/story.js',
                  sourceFunctionName: 'renderStory',
                  sourceCharPosition: 42,
                  invokerType: 'user-callback',
                  invoker: 'requestAnimationFrame',
                  executionStart: 5_055,
                  duration: 35,
                  forcedStyleAndLayoutDuration: 10,
                },
              ],
            },
            // Pure rendering LoAF with no scripts -> keep frame
            {
              startTime: 5_120,
              duration: 75,
              blockingDuration: 25,
              renderStart: 5_125,
              styleAndLayoutStart: 5_130,
              scripts: [],
            },
          ],
        } as unknown as PerformanceObserverEntryList,
        {} as PerformanceObserver,
      )

      const metrics = iframeCollector.getMetrics()
      expect(metrics).toMatchObject({
        loafCount: 2,
        totalLoafBlockingDuration: 85,
        longestLoafDuration: 110,
        loafsWithScripts: 1,
        loafsWithForcedStyleAndLayout: 1,
        worstLoaf: {
          duration: 110,
          scriptCount: 1,
          forcedStyleAndLayoutDuration: 10,
          topScript: {
            sourceURL: '/story.js',
            sourceFunctionName: 'renderStory',
            duration: 35,
            forcedStyleAndLayoutDuration: 10,
          },
        },
        lastLoaf: {
          duration: 75,
          scriptCount: 0,
          forcedStyleAndLayoutDuration: 0,
          topScript: null,
        },
      })

      iframeCollector.stop()
    })

    it('disconnects the top-window observer when the preview page is hidden', () => {
      let disconnectCount = 0

      class TopPerformanceObserver {
        static supportedEntryTypes = ['long-animation-frame']
        observe() {
          /* empty */
        }
        disconnect() {
          disconnectCount++
        }
      }

      const fakeTopWindow = {
        PerformanceObserver: TopPerformanceObserver as unknown as typeof PerformanceObserver,
        performance: {now: () => 0},
      } satisfies LoAFObserverWindow
      const previewWindow = new EventTarget() as unknown as Window

      const iframeCollector = new LongAnimationFrameCollector(undefined, {
        observerWindow: fakeTopWindow,
        previewWindow,
      })
      iframeCollector.start()

      previewWindow.dispatchEvent(new Event('pagehide'))
      expect(disconnectCount).toBe(1)

      // stop() after pagehide must stay idempotent and not double-disconnect
      iframeCollector.stop()
      expect(disconnectCount).toBe(1)
    })

    it('marks loafSupported false and no-ops start in cross-origin iframes', () => {
      const crossOriginCollector = new LongAnimationFrameCollector(undefined, {
        observerWindow: null,
        previewWindow: window,
      })

      expect(crossOriginCollector.getMetrics().loafSupported).toBe(false)
      expect(() => {
        crossOriginCollector.start()
        crossOriginCollector.reset()
        crossOriginCollector.stop()
      }).not.toThrow()
      expect(observeCalls).toEqual([])
      expect(crossOriginCollector.getMetrics().loafCount).toBe(0)
    })
  })

  it('captures forced style and layout attribution', () => {
    collector.start()
    const startTime = performance.now()

    observerCallback?.(
      {
        getEntries: () => [
          {
            startTime,
            duration: 80,
            blockingDuration: 30,
            renderStart: startTime + 20,
            styleAndLayoutStart: startTime + 30,
            scripts: [
              {
                sourceURL: '/story.js',
                sourceFunctionName: 'renderStory',
                sourceCharPosition: 42,
                invokerType: 'user-callback',
                invoker: 'requestAnimationFrame',
                executionStart: startTime + 5,
                duration: 40,
                forcedStyleAndLayoutDuration: 12,
              },
              {duration: 10, forcedStyleAndLayoutDuration: 3},
            ],
          },
        ],
      } as unknown as PerformanceObserverEntryList,
      {} as PerformanceObserver,
    )

    expect(collector.getMetrics().lastLoaf).toMatchObject({
      forcedStyleAndLayoutDuration: 15,
      topScript: {sourceURL: '/story.js', forcedStyleAndLayoutDuration: 12},
    })
    expect(collector.getMetrics().loafsWithForcedStyleAndLayout).toBe(1)
  })

  describe('start/stop', () => {
    it('can be started and stopped without error', () => {
      expect(() => {
        collector.start()
        collector.stop()
      }).not.toThrow()
    })

    it('can be started multiple times safely', () => {
      expect(() => {
        collector.start()
        collector.start()
        collector.stop()
      }).not.toThrow()
    })

    it('can be stopped without starting', () => {
      expect(() => {
        collector.stop()
      }).not.toThrow()
    })
  })

  // Note: Testing actual LoAF events requires triggering real long animation frames
  // which is difficult in a unit test environment. Integration tests with Playwright
  // would be more appropriate for testing actual LoAF metrics collection.
})
