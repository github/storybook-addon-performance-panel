import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import {ATTRIBUTION_SOURCE_LIMIT} from '../attribution'
import {LayoutShiftCollector} from '../layout-shift-collector'

const rect = {x: 1, y: 2, width: 3, height: 4} as DOMRectReadOnly
const movedRect = {x: 5, y: 2, width: 3, height: 4} as DOMRectReadOnly

describe('LayoutShiftCollector', () => {
  let collector: LayoutShiftCollector
  let observerCallback: PerformanceObserverCallback | null = null
  let observeCalls: PerformanceObserverInit[] = []

  beforeEach(() => {
    observeCalls = []
    vi.stubGlobal(
      'PerformanceObserver',
      class MockPerformanceObserver {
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
    collector = new LayoutShiftCollector()
  })

  afterEach(() => {
    collector.stop()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    observerCallback = null
  })

  it('reports layoutShiftSupported from the supported entry types', () => {
    expect(collector.getMetrics().layoutShiftSupported).toBe(false)

    vi.stubGlobal(
      'PerformanceObserver',
      class MockPerformanceObserver {
        static supportedEntryTypes = ['layout-shift']
        observe() {
          /* empty */
        }
        disconnect() {
          /* empty */
        }
      },
    )
    expect(new LayoutShiftCollector().getMetrics().layoutShiftSupported).toBe(true)
  })

  it('ignores buffered shifts from before construction and captures mount-time shifts on first start', () => {
    let now = 1_000
    vi.spyOn(performance, 'now').mockImplementation(() => now)

    const staleStartTime = now - 1
    const scopedCollector = new LayoutShiftCollector()

    const mountShiftStartTime = 1_020
    now = 1_100
    scopedCollector.start()

    expect(observeCalls).toEqual([{type: 'layout-shift', buffered: true}])

    observerCallback?.(
      {
        getEntries: () => [
          {startTime: staleStartTime, value: 0.2, hadRecentInput: false},
          {startTime: mountShiftStartTime, value: 0.05, hadRecentInput: false},
        ],
      } as unknown as PerformanceObserverEntryList,
      {} as PerformanceObserver,
    )

    expect(scopedCollector.getMetrics()).toMatchObject({layoutShiftCount: 1, layoutShiftScore: 0.05})
    scopedCollector.stop()
  })

  it('disables buffering and advances epoch when restarted after stop', () => {
    let now = 1_000
    vi.spyOn(performance, 'now').mockImplementation(() => now)

    const scopedCollector = new LayoutShiftCollector()
    now = 1_050
    scopedCollector.start()

    observerCallback?.(
      {
        getEntries: () => [{startTime: 1_020, value: 0.05, hadRecentInput: false}],
      } as unknown as PerformanceObserverEntryList,
      {} as PerformanceObserver,
    )
    expect(scopedCollector.getMetrics()).toMatchObject({layoutShiftCount: 1, layoutShiftScore: 0.05})

    scopedCollector.stop()
    now = 2_000
    scopedCollector.start()

    expect(observeCalls).toEqual([
      {type: 'layout-shift', buffered: true},
      {type: 'layout-shift', buffered: false},
    ])

    observerCallback?.(
      {
        getEntries: () => [
          {startTime: 1_020, value: 0.05, hadRecentInput: false},
          {startTime: 2_010, value: 0.08, hadRecentInput: false},
        ],
      } as unknown as PerformanceObserverEntryList,
      {} as PerformanceObserver,
    )

    expect(scopedCollector.getMetrics()).toMatchObject({layoutShiftCount: 2, layoutShiftScore: 0.13})
    scopedCollector.stop()
  })

  it('moves the epoch forward when metrics are reset', () => {
    collector.start()
    const oldStartTime = performance.now() - 1
    collector.reset()

    observerCallback?.(
      {
        getEntries: () => [{startTime: oldStartTime, value: 0.2, hadRecentInput: false}],
      } as unknown as PerformanceObserverEntryList,
      {} as PerformanceObserver,
    )

    expect(collector.getMetrics()).toMatchObject({
      layoutShiftCount: 0,
      layoutShiftScore: 0,
    })
  })

  it('captures bounded source selectors and geometry', () => {
    vi.spyOn(performance, 'now').mockReturnValue(1_000)
    const scopedCollector = new LayoutShiftCollector()
    scopedCollector.start()
    const element = document.createElement('div')
    element.id = 'shifted-card'

    observerCallback?.(
      {
        getEntries: () => [
          {
            startTime: performance.now(),
            value: 0.05,
            hadRecentInput: false,
            sources: [{node: element, previousRect: rect, currentRect: movedRect}],
          },
        ],
      } as unknown as PerformanceObserverEntryList,
      {} as PerformanceObserver,
    )

    expect(scopedCollector.getMetrics().layoutShiftAttribution).toEqual([
      {
        startTime: 0,
        score: 0.05,
        sources: [
          {
            selector: '#shifted-card',
            previousRect: {x: 1, y: 2, width: 3, height: 4},
            currentRect: {x: 5, y: 2, width: 3, height: 4},
          },
        ],
      },
    ])
    scopedCollector.stop()
  })

  it('limits the number of sources retained for one shift', () => {
    vi.spyOn(performance, 'now').mockReturnValue(1_000)
    const scopedCollector = new LayoutShiftCollector()
    scopedCollector.start()
    const sources = Array.from({length: ATTRIBUTION_SOURCE_LIMIT + 2}, (_, index) => {
      const element = document.createElement('div')
      element.id = `source-${String(index)}`
      return {node: element, previousRect: rect, currentRect: rect}
    })

    observerCallback?.(
      {
        getEntries: () => [{startTime: 1_000, value: 0.05, hadRecentInput: false, sources}],
      } as unknown as PerformanceObserverEntryList,
      {} as PerformanceObserver,
    )

    expect(scopedCollector.getMetrics().layoutShiftAttribution[0]?.sources).toHaveLength(ATTRIBUTION_SOURCE_LIMIT)
    scopedCollector.stop()
  })
})
