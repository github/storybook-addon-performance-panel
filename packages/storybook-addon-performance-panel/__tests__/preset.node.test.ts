import {EventEmitter} from 'events'
import {dirname, join} from 'path'
import {fileURLToPath} from 'url'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import {evaluatePerformanceReport} from '../core/performance-report'
import {DEFAULT_METRICS, PERF_EVENTS} from '../core/performance-types'
import {
  createReportMiddleware,
  experimental_devServer,
  experimental_serverChannel,
  managerEntries,
  PERFORMANCE_REPORT_ENDPOINT,
  type ServerAppLike,
  type ServerChannelLike,
  type ServerRequestLike,
  type ServerResponseLike,
  type ServerRouteHandler,
} from '../preset.ts'

class FakeServerChannel extends EventEmitter implements ServerChannelLike {
  readonly emitted: {eventName: string; args: unknown[]}[] = []

  override emit(eventName: string, ...args: unknown[]): boolean {
    this.emitted.push({eventName, args})
    return super.emit(eventName, ...args)
  }
}

class FakeRequest extends EventEmitter implements ServerRequestLike {
  url: string | undefined
  headers: Record<string, string | string[] | undefined> | undefined

  constructor(url?: string, headers?: Record<string, string | string[] | undefined>) {
    super()
    this.url = url
    this.headers = headers
  }
}

interface FakeResponse extends ServerResponseLike {
  headers: Record<string, string>
  body: string | undefined
  endCalls: number
  json: () => unknown
}

function createFakeResponse(): FakeResponse {
  const headers: Record<string, string> = {}
  const response: FakeResponse = {
    statusCode: 200,
    writableEnded: false,
    headers,
    body: undefined,
    endCalls: 0,
    setHeader(name: string, value: string) {
      headers[name.toLowerCase()] = value
    },
    end(chunk?: string) {
      response.endCalls += 1
      response.writableEnded = true
      response.body = chunk
    },
    json() {
      if (response.body === undefined) {
        throw new Error('Response has not ended with a body')
      }
      return JSON.parse(response.body) as unknown
    },
  }
  return response
}

function getLastReportRequest(channel: FakeServerChannel): {
  requestId: string
  collectMs: number
  reset: boolean
  storyId?: string
} {
  const call = channel.emitted.filter(entry => entry.eventName === PERF_EVENTS.REQUEST_REPORT).at(-1)
  if (!call) {
    throw new Error('Expected REQUEST_REPORT to have been emitted')
  }
  return call.args[0] as {requestId: string; collectMs: number; reset: boolean; storyId?: string}
}

describe('preset', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  describe('managerEntries', () => {
    it('appends manager.js to existing entries without mutating the input array', () => {
      const existing = ['other-addon/manager.js']
      const result = managerEntries(existing)
      const expectedManagerPath = join(dirname(fileURLToPath(import.meta.url)), '..', 'manager.js')

      expect(result).toEqual(['other-addon/manager.js', expectedManagerPath])
      expect(existing).toEqual(['other-addon/manager.js'])
    })

    it('returns manager.js when called with no arguments', () => {
      const result = managerEntries()
      const expectedManagerPath = join(dirname(fileURLToPath(import.meta.url)), '..', 'manager.js')

      expect(result).toEqual([expectedManagerPath])
    })
  })

  describe('experimental_devServer and experimental_serverChannel', () => {
    it('returns 503 JSON with Cache-Control: no-store before any server channel is registered', () => {
      let registeredPattern: string | undefined
      let registeredHandler: ServerRouteHandler | undefined

      const app: ServerAppLike = {
        get(pattern, handler) {
          registeredPattern = pattern
          registeredHandler = handler
          return app
        },
      }

      const returnedApp = experimental_devServer(app)
      expect(returnedApp).toBe(app)
      expect(registeredPattern).toBe(PERFORMANCE_REPORT_ENDPOINT)
      expect(registeredHandler).toBeDefined()

      const req = new FakeRequest(PERFORMANCE_REPORT_ENDPOINT)
      const res = createFakeResponse()
      registeredHandler?.(req, res)

      expect(res.statusCode).toBe(503)
      expect(res.headers['cache-control']).toBe('no-store')
      expect(res.headers['content-type']).toContain('application/json')
      expect(res.json()).toEqual({error: expect.any(String) as unknown})
    })

    it('wires experimental_serverChannel into the registered dev-server route', () => {
      let registeredHandler: ServerRouteHandler | undefined
      const app: ServerAppLike = {
        get(_pattern, handler) {
          registeredHandler = handler
          return app
        },
      }

      experimental_devServer(app)
      const channel = new FakeServerChannel()
      expect(experimental_serverChannel(channel)).toBe(channel)

      const req = new FakeRequest(`${PERFORMANCE_REPORT_ENDPOINT}?collectMs=250`)
      const res = createFakeResponse()
      registeredHandler?.(req, res)

      const {requestId, collectMs} = getLastReportRequest(channel)
      expect(collectMs).toBe(250)

      const report = {version: 2, storyId: 'button--primary', status: 'passed', findings: []}
      channel.emit(PERF_EVENTS.REPORT_RESPONSE, {requestId, report})

      expect(res.statusCode).toBe(200)
      expect(res.headers['cache-control']).toBe('no-store')
      expect(res.json()).toEqual(report)
    })
  })

  describe('createReportMiddleware', () => {
    it('returns 503 JSON with Cache-Control: no-store when no server channel is available', () => {
      const handler = createReportMiddleware(() => null)
      const req = new FakeRequest(PERFORMANCE_REPORT_ENDPOINT)
      const res = createFakeResponse()

      handler(req, res)

      expect(res.statusCode).toBe(503)
      expect(res.headers['cache-control']).toBe('no-store')
      expect(res.headers['content-type']).toContain('application/json')
      expect(res.json()).toEqual({error: expect.any(String) as unknown})
    })

    it('emits REQUEST_REPORT and returns 200 JSON for matching REPORT_RESPONSE while ignoring non-matching requestIds', () => {
      const channel = new FakeServerChannel()
      const handler = createReportMiddleware(() => channel)
      const req = new FakeRequest(`${PERFORMANCE_REPORT_ENDPOINT}?collectMs=150`)
      const res = createFakeResponse()

      handler(req, res)

      const {requestId, collectMs} = getLastReportRequest(channel)
      expect(requestId).toMatch(/\S+/)
      expect(collectMs).toBe(150)
      expect(channel.listenerCount(PERF_EVENTS.REPORT_RESPONSE)).toBe(1)

      // Unrelated and malformed responses must be ignored
      channel.emit(PERF_EVENTS.REPORT_RESPONSE, {requestId: 'other-request', report: {storyId: 'wrong'}})
      channel.emit(PERF_EVENTS.REPORT_RESPONSE, null)
      expect(res.writableEnded).toBe(false)
      expect(channel.listenerCount(PERF_EVENTS.REPORT_RESPONSE)).toBe(1)

      const report = {version: 2, storyId: 'components-card--default', status: 'passed', findings: []}
      channel.emit(PERF_EVENTS.REPORT_RESPONSE, {requestId, report})

      expect(res.statusCode).toBe(200)
      expect(res.headers['cache-control']).toBe('no-store')
      expect(res.json()).toEqual(report)
      expect(channel.listenerCount(PERF_EVENTS.REPORT_RESPONSE)).toBe(0)
    })

    it('returns 404 JSON after grace window when a single disabled preview responds with report: null', () => {
      const channel = new FakeServerChannel()
      const handler = createReportMiddleware(() => channel)
      const req = new FakeRequest(PERFORMANCE_REPORT_ENDPOINT)
      const res = createFakeResponse()

      handler(req, res)

      const {requestId} = getLastReportRequest(channel)
      channel.emit(PERF_EVENTS.REPORT_RESPONSE, {requestId, report: null, reason: 'no-active-story'})

      expect(res.writableEnded).toBe(false)
      vi.advanceTimersByTime(149)
      expect(res.writableEnded).toBe(false)
      vi.advanceTimersByTime(1)

      expect(res.statusCode).toBe(404)
      expect(res.headers['cache-control']).toBe('no-store')
      expect(res.json()).toEqual({error: expect.any(String) as unknown})
      expect(channel.listenerCount(PERF_EVENTS.REPORT_RESPONSE)).toBe(0)
    })

    it('lets an active tab beat a disabled tab null response within the grace window', () => {
      const channel = new FakeServerChannel()
      const handler = createReportMiddleware(() => channel)
      const req = new FakeRequest(PERFORMANCE_REPORT_ENDPOINT)
      const res = createFakeResponse()

      handler(req, res)

      const {requestId} = getLastReportRequest(channel)
      // Disabled tab responds first with null
      channel.emit(PERF_EVENTS.REPORT_RESPONSE, {requestId, report: null, reason: 'no-active-story'})
      expect(res.writableEnded).toBe(false)

      vi.advanceTimersByTime(50)
      const report = {version: 2, storyId: 'button--primary', status: 'passed', findings: []}
      // Active tab responds within grace window
      channel.emit(PERF_EVENTS.REPORT_RESPONSE, {requestId, storyId: 'button--primary', report})

      expect(res.statusCode).toBe(200)
      expect(res.json()).toEqual(report)
      expect(channel.listenerCount(PERF_EVENTS.REPORT_RESPONSE)).toBe(0)

      // Advancing past grace window does not overwrite response
      vi.advanceTimersByTime(500)
      expect(res.endCalls).toBe(1)
    })

    it('defers null 404 grace window by collectMs so a disabled tab does not abort an active tab collecting window', () => {
      const channel = new FakeServerChannel()
      const handler = createReportMiddleware(() => channel)
      const req = new FakeRequest(`${PERFORMANCE_REPORT_ENDPOINT}?collectMs=500`)
      const res = createFakeResponse()

      handler(req, res)

      const {requestId} = getLastReportRequest(channel)
      channel.emit(PERF_EVENTS.REPORT_RESPONSE, {requestId, report: null, reason: 'no-active-story'})

      vi.advanceTimersByTime(499)
      expect(res.writableEnded).toBe(false)

      const report = {version: 2, storyId: 'button--primary', status: 'passed', findings: []}
      vi.advanceTimersByTime(1)
      channel.emit(PERF_EVENTS.REPORT_RESPONSE, {requestId, storyId: 'button--primary', report})

      expect(res.statusCode).toBe(200)
      expect(res.json()).toEqual(report)
    })

    it('forwards storyId and reset query params on REQUEST_REPORT', () => {
      const channel = new FakeServerChannel()
      const handler = createReportMiddleware(() => channel)

      const res1 = createFakeResponse()
      handler(new FakeRequest(`${PERFORMANCE_REPORT_ENDPOINT}?storyId=%20button--primary%20&reset=1`), res1)
      expect(getLastReportRequest(channel)).toMatchObject({
        collectMs: 0,
        reset: true,
        storyId: 'button--primary',
      })
      channel.emit(PERF_EVENTS.REPORT_RESPONSE, {
        requestId: getLastReportRequest(channel).requestId,
        storyId: 'button--primary',
        report: {version: 2, storyId: 'button--primary'},
      })
      expect(res1.statusCode).toBe(200)

      const res2 = createFakeResponse()
      handler(new FakeRequest(`${PERFORMANCE_REPORT_ENDPOINT}?reset=true&storyId=   `), res2)
      expect(getLastReportRequest(channel)).toMatchObject({
        collectMs: 0,
        reset: true,
        storyId: undefined,
      })
      channel.emit(PERF_EVENTS.REPORT_RESPONSE, {
        requestId: getLastReportRequest(channel).requestId,
        report: {version: 2},
      })
      expect(res2.statusCode).toBe(200)
    })

    it('returns 409 immediately when preview reports reason: story-changed', () => {
      const channel = new FakeServerChannel()
      const handler = createReportMiddleware(() => channel)
      const req = new FakeRequest(`${PERFORMANCE_REPORT_ENDPOINT}?collectMs=500`)
      const res = createFakeResponse()

      handler(req, res)

      const {requestId} = getLastReportRequest(channel)
      channel.emit(PERF_EVENTS.REPORT_RESPONSE, {requestId, report: null, reason: 'story-changed'})

      expect(res.statusCode).toBe(409)
      expect(res.headers['cache-control']).toBe('no-store')
      expect(res.json()).toEqual({
        error: expect.any(String) as unknown,
        reason: 'story-changed',
      })
      expect(channel.listenerCount(PERF_EVENTS.REPORT_RESPONSE)).toBe(0)
    })

    it('returns 503 JSON on timeout and unsubscribes its channel listener', () => {
      const channel = new FakeServerChannel()
      const handler = createReportMiddleware(() => channel)
      const req = new FakeRequest(`${PERFORMANCE_REPORT_ENDPOINT}?timeout=500`)
      const res = createFakeResponse()

      handler(req, res)

      const {requestId} = getLastReportRequest(channel)
      expect(channel.listenerCount(PERF_EVENTS.REPORT_RESPONSE)).toBe(1)

      vi.advanceTimersByTime(499)
      expect(res.writableEnded).toBe(false)

      vi.advanceTimersByTime(1)
      expect(res.statusCode).toBe(503)
      expect(res.headers['cache-control']).toBe('no-store')
      expect(res.json()).toEqual({error: expect.any(String) as unknown})
      expect(channel.listenerCount(PERF_EVENTS.REPORT_RESPONSE)).toBe(0)

      // Late responses after timeout must not write again
      channel.emit(PERF_EVENTS.REPORT_RESPONSE, {requestId, report: {version: 2}})
      expect(res.endCalls).toBe(1)
    })

    it('clamps timeout to 100..10000 and collectMs to 0..5000', () => {
      const channel = new FakeServerChannel()
      const handler = createReportMiddleware(() => channel)

      // Below minimums: timeout=10 -> 100, collectMs=-50 -> 0
      const lowRes = createFakeResponse()
      handler(new FakeRequest(`${PERFORMANCE_REPORT_ENDPOINT}?timeout=10&collectMs=-50`), lowRes)
      expect(getLastReportRequest(channel).collectMs).toBe(0)

      vi.advanceTimersByTime(99)
      expect(lowRes.writableEnded).toBe(false)
      vi.advanceTimersByTime(1)
      expect(lowRes.statusCode).toBe(503)

      // Above maximums: timeout=50000 -> 10000, collectMs=20000 -> 5000 (total wait = 15000)
      const highRes = createFakeResponse()
      handler(new FakeRequest(`${PERFORMANCE_REPORT_ENDPOINT}?timeout=50000&collectMs=20000`), highRes)
      expect(getLastReportRequest(channel).collectMs).toBe(5_000)

      vi.advanceTimersByTime(14_999)
      expect(highRes.writableEnded).toBe(false)
      vi.advanceTimersByTime(1)
      expect(highRes.statusCode).toBe(503)
    })

    it('uses defaults (timeout 2000ms, collectMs 0ms) for non-numeric or empty query params', () => {
      const channel = new FakeServerChannel()
      const handler = createReportMiddleware(() => channel)

      for (const query of ['?timeout=abc&collectMs=xyz', '?timeout=&collectMs=NaN', '?timeout=Infinity&collectMs=']) {
        const res = createFakeResponse()
        handler(new FakeRequest(`${PERFORMANCE_REPORT_ENDPOINT}${query}`), res)

        expect(getLastReportRequest(channel).collectMs).toBe(0)

        vi.advanceTimersByTime(1_999)
        expect(res.writableEnded).toBe(false)
        vi.advanceTimersByTime(1)
        expect(res.statusCode).toBe(503)
      }
    })

    it('cleans up channel listener when client request emits close early without throwing or writing', () => {
      const channel = new FakeServerChannel()
      const handler = createReportMiddleware(() => channel)
      const req = new FakeRequest(PERFORMANCE_REPORT_ENDPOINT)
      const res = createFakeResponse()

      handler(req, res)

      const {requestId} = getLastReportRequest(channel)
      expect(channel.listenerCount(PERF_EVENTS.REPORT_RESPONSE)).toBe(1)
      expect(req.listenerCount('close')).toBe(1)

      req.emit('close')

      expect(channel.listenerCount(PERF_EVENTS.REPORT_RESPONSE)).toBe(0)
      expect(req.listenerCount('close')).toBe(0)
      expect(res.endCalls).toBe(0)

      // Subsequent responses or elapsed timers must not write or throw
      expect(() => {
        channel.emit(PERF_EVENTS.REPORT_RESPONSE, {requestId, report: {version: 2}})
        vi.advanceTimersByTime(10_000)
      }).not.toThrow()
      expect(res.endCalls).toBe(0)
    })

    it('rejects Sec-Fetch-Site: cross-site requests with 403 without emitting REQUEST_REPORT', () => {
      const channel = new FakeServerChannel()
      const handler = createReportMiddleware(() => channel)

      for (const headers of [
        {'sec-fetch-site': 'cross-site'},
        {'Sec-Fetch-Site': 'Cross-Site'},
        {'sec-fetch-site': ['same-origin', 'cross-site']},
      ]) {
        const req = new FakeRequest(PERFORMANCE_REPORT_ENDPOINT, headers)
        const res = createFakeResponse()

        handler(req, res)

        expect(res.statusCode).toBe(403)
        expect(res.headers['cache-control']).toBe('no-store')
        expect(res.headers['content-type']).toContain('application/json')
        expect(res.json()).toEqual({error: 'Cross-site requests to the performance report endpoint are not allowed'})
      }

      expect(channel.emitted).toEqual([])
      expect(channel.listenerCount(PERF_EVENTS.REPORT_RESPONSE)).toBe(0)
    })

    it('allows same-origin, none, and omitted Sec-Fetch-Site headers to proceed normally', () => {
      const channel = new FakeServerChannel()
      const handler = createReportMiddleware(() => channel)

      for (const headers of [{'sec-fetch-site': 'same-origin'}, {'Sec-Fetch-Site': 'none'}, undefined]) {
        const req = new FakeRequest(PERFORMANCE_REPORT_ENDPOINT, headers)
        const res = createFakeResponse()

        handler(req, res)

        const {requestId} = getLastReportRequest(channel)
        const report = {version: 2, storyId: 'button--primary', status: 'passed', findings: []}
        channel.emit(PERF_EVENTS.REPORT_RESPONSE, {requestId, report})

        expect(res.statusCode).toBe(200)
        expect(res.json()).toEqual(report)
      }
    })

    it('returns a summarized report for ?detail=summary and full report for default / ?detail=full', () => {
      const channel = new FakeServerChannel()
      const handler = createReportMiddleware(() => channel)

      const fullReport = evaluatePerformanceReport(
        'components-button--primary',
        {
          ...DEFAULT_METRICS,
          fps: 60,
          observedFrameIntervals: 30,
          interactionsByType: {click: 2},
          layoutShiftAttribution: [{startTime: 500, score: 0.01, sources: []}],
          scriptResources: [{url: 'https://example.test/main.js', initiatorType: 'script', startTime: 0, duration: 10}],
        },
        {
          'Story(components-button--primary)': {
            reactRenderCount: 2,
            reactMountCount: 1,
            reactMountDuration: 5,
            reactPostMountUpdateCount: 1,
            reactPostMountMaxDuration: 3,
            nestedUpdateCount: 0,
            slowReactUpdates: 0,
            reactUpdateDurations: [3],
            totalBaseDuration: 8,
            maxCommitLag: 4,
            commitLagHistory: [2, 4],
            memoizationEfficiency: 1,
            totalActualDuration: 8,
          },
        },
      )

      // ?detail=summary strips attribution fields and commitLagHistory and sets detail: 'summary'
      const summaryRes = createFakeResponse()
      handler(new FakeRequest(`${PERFORMANCE_REPORT_ENDPOINT}?detail=summary`), summaryRes)
      channel.emit(PERF_EVENTS.REPORT_RESPONSE, {
        requestId: getLastReportRequest(channel).requestId,
        report: fullReport,
      })

      expect(summaryRes.statusCode).toBe(200)
      const summaryBody = summaryRes.json() as Record<string, unknown>
      expect(summaryBody.detail).toBe('summary')
      expect(summaryBody.version).toBe(2)
      const summaryMetrics = summaryBody.metrics as Record<string, unknown>
      expect('interactionsByType' in summaryMetrics).toBe(false)
      expect('layoutShiftAttribution' in summaryMetrics).toBe(false)
      expect('scriptResources' in summaryMetrics).toBe(false)
      expect('lastInteraction' in summaryMetrics).toBe(false)
      expect('slowestInteraction' in summaryMetrics).toBe(false)
      expect('lastLoaf' in summaryMetrics).toBe(false)
      expect('worstLoaf' in summaryMetrics).toBe(false)
      expect('elementTimings' in summaryMetrics).toBe(false)
      const summaryProfilers = summaryBody.profilers as Record<string, Record<string, unknown>>
      expect('commitLagHistory' in (summaryProfilers['Story(components-button--primary)'] ?? {})).toBe(false)
      expect(summaryProfilers['Story(components-button--primary)']?.reactRenderCount).toBe(2)

      // Default and ?detail=full return the full report intact
      for (const url of [PERFORMANCE_REPORT_ENDPOINT, `${PERFORMANCE_REPORT_ENDPOINT}?detail=full`]) {
        const fullRes = createFakeResponse()
        handler(new FakeRequest(url), fullRes)
        channel.emit(PERF_EVENTS.REPORT_RESPONSE, {
          requestId: getLastReportRequest(channel).requestId,
          report: fullReport,
        })

        expect(fullRes.statusCode).toBe(200)
        expect(fullRes.json()).toEqual(fullReport)
      }
    })
  })
})
