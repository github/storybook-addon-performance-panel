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
  PERFORMANCE_REPORT_RESET_HEADER,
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

class FakeResponse extends EventEmitter implements ServerResponseLike {
  statusCode = 200
  writableEnded = false
  headers: Record<string, string> = {}
  body: string | undefined
  endCalls = 0

  setHeader(name: string, value: string): void {
    this.headers[name.toLowerCase()] = value
  }

  end(chunk?: string): void {
    this.endCalls += 1
    this.writableEnded = true
    this.body = chunk
  }

  json(): unknown {
    if (this.body === undefined) {
      throw new Error('Response has not ended with a body')
    }
    return JSON.parse(this.body) as unknown
  }
}

function createFakeResponse(): FakeResponse {
  return new FakeResponse()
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

    it('skips appending manager.js when it is already present in entry', () => {
      const expectedManagerPath = join(dirname(fileURLToPath(import.meta.url)), '..', 'manager.js')
      const nonNormalizedPath = `${dirname(expectedManagerPath)}/./manager.js`
      const existing = ['other-addon/manager.js', nonNormalizedPath]

      const result = managerEntries(existing)

      expect(result).toEqual(existing)
      expect(result).not.toBe(existing)
      expect(result).toHaveLength(2)
      expect(result).not.toContain(expectedManagerPath)
    })

    it('skips appending manager.js when Storybook auto-discovery already scheduled it in options.presetsList', () => {
      const expectedManagerPath = join(dirname(fileURLToPath(import.meta.url)), '..', 'manager.js')
      const existing = ['other-addon/manager.js']

      const result = managerEntries(existing, {
        presetsList: [{preset: {managerEntries: () => []}}, {preset: {managerEntries: [expectedManagerPath]}}],
      })

      expect(result).toEqual(['other-addon/manager.js'])
    })

    it('still appends manager.js when options.presetsList only contains other addons', () => {
      const expectedManagerPath = join(dirname(fileURLToPath(import.meta.url)), '..', 'manager.js')
      const existing = ['other-addon/manager.js']

      const result = managerEntries(existing, {
        presetsList: [{preset: {managerEntries: ['/some/other/addon/manager.js']}}],
      })

      expect(result).toEqual(['other-addon/manager.js', expectedManagerPath])
    })

    it('still appends manager.js when an earlier preset had it but a later filter removed it', () => {
      const expectedManagerPath = join(dirname(fileURLToPath(import.meta.url)), '..', 'manager.js')

      const result = managerEntries([], {
        presetsList: [
          {preset: {managerEntries: [expectedManagerPath]}},
          {preset: {managerEntries: () => []}},
          {preset: {managerEntries}},
        ],
      })

      expect(result).toEqual([expectedManagerPath])
    })

    it('uses bound preset identity when the preset is loaded twice with an intervening filter', () => {
      const expectedManagerPath = join(dirname(fileURLToPath(import.meta.url)), '..', 'manager.js')
      const firstPreset = {managerEntries}
      const secondPreset = {managerEntries}

      const result = managerEntries.call(secondPreset, [], {
        presetsList: [
          {preset: firstPreset},
          {preset: {managerEntries: [expectedManagerPath]}},
          {preset: {managerEntries: () => []}},
          {preset: secondPreset},
        ],
      })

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

    it('returns 404 JSON at the overall deadline when a single disabled preview responds with report: null', () => {
      const channel = new FakeServerChannel()
      const handler = createReportMiddleware(() => channel)
      const req = new FakeRequest(PERFORMANCE_REPORT_ENDPOINT)
      const res = createFakeResponse()

      handler(req, res)

      const {requestId} = getLastReportRequest(channel)
      channel.emit(PERF_EVENTS.REPORT_RESPONSE, {requestId, report: null, reason: 'no-active-story'})

      expect(res.writableEnded).toBe(false)
      vi.advanceTimersByTime(1_999)
      expect(res.writableEnded).toBe(false)
      vi.advanceTimersByTime(1)

      expect(res.statusCode).toBe(404)
      expect(res.headers['cache-control']).toBe('no-store')
      expect(res.json()).toEqual({error: expect.any(String) as unknown})
      expect(channel.listenerCount(PERF_EVENTS.REPORT_RESPONSE)).toBe(0)
    })

    it('lets an active tab beat a disabled tab null response within the timeout', () => {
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
      // Active tab responds shortly after
      channel.emit(PERF_EVENTS.REPORT_RESPONSE, {requestId, storyId: 'button--primary', report})

      expect(res.statusCode).toBe(200)
      expect(res.json()).toEqual(report)
      expect(channel.listenerCount(PERF_EVENTS.REPORT_RESPONSE)).toBe(0)

      // Advancing past the deadline does not overwrite response
      vi.advanceTimersByTime(5_000)
      expect(res.endCalls).toBe(1)
    })

    it('keeps a null 404 pending so a slow active tab can still win 200 well after the null response', () => {
      const channel = new FakeServerChannel()
      const handler = createReportMiddleware(() => channel)
      const req = new FakeRequest(`${PERFORMANCE_REPORT_ENDPOINT}?collectMs=500`)
      const res = createFakeResponse()

      handler(req, res)

      const {requestId} = getLastReportRequest(channel)
      channel.emit(PERF_EVENTS.REPORT_RESPONSE, {requestId, report: null, reason: 'no-active-story'})

      // Well past collectMs + 150ms; the request must stay open and must not cancel other tabs
      vi.advanceTimersByTime(2_000)
      expect(res.writableEnded).toBe(false)
      expect(channel.emitted.some(entry => entry.eventName === PERF_EVENTS.CANCEL_REPORT)).toBe(false)

      const report = {version: 2, storyId: 'button--primary', status: 'passed', findings: []}
      channel.emit(PERF_EVENTS.REPORT_RESPONSE, {requestId, storyId: 'button--primary', report})

      expect(res.statusCode).toBe(200)
      expect(res.json()).toEqual(report)
    })

    it('returns 200 when a 404 from one tab is followed by a 200 from another tab within the timeout', () => {
      const channel = new FakeServerChannel()
      const handler = createReportMiddleware(() => channel)
      const res = createFakeResponse()

      handler(new FakeRequest(`${PERFORMANCE_REPORT_ENDPOINT}?storyId=button--primary`), res)
      const {requestId} = getLastReportRequest(channel)

      // Non-matching tab answers immediately with a negative response
      channel.emit(PERF_EVENTS.REPORT_RESPONSE, {
        requestId,
        storyId: 'card--default',
        report: null,
        reason: 'story-mismatch',
      })

      // Matching preview was blocked for a while, but is still inside the 2s default timeout
      vi.advanceTimersByTime(1_900)
      expect(res.writableEnded).toBe(false)

      const report = {version: 2, storyId: 'button--primary', status: 'passed', findings: []}
      channel.emit(PERF_EVENTS.REPORT_RESPONSE, {requestId, storyId: 'button--primary', report})

      expect(res.statusCode).toBe(200)
      expect(res.json()).toEqual(report)
      expect(res.endCalls).toBe(1)
    })

    it('returns a lone 404 at the overall deadline (timeout + collectMs), not earlier', () => {
      const channel = new FakeServerChannel()
      const handler = createReportMiddleware(() => channel)
      const res = createFakeResponse()

      handler(new FakeRequest(`${PERFORMANCE_REPORT_ENDPOINT}?timeout=1000&collectMs=200`), res)
      const {requestId} = getLastReportRequest(channel)

      channel.emit(PERF_EVENTS.REPORT_RESPONSE, {requestId, report: null, reason: 'no-active-story'})

      vi.advanceTimersByTime(1_199)
      expect(res.writableEnded).toBe(false)
      vi.advanceTimersByTime(1)

      expect(res.statusCode).toBe(404)
      expect(res.json()).toEqual({error: expect.any(String) as unknown})
      expect(channel.listenerCount(PERF_EVENTS.REPORT_RESPONSE)).toBe(0)
    })

    it('forwards storyId and reset query params on REQUEST_REPORT when the reset header is present', () => {
      const channel = new FakeServerChannel()
      const handler = createReportMiddleware(() => channel)

      const res1 = createFakeResponse()
      handler(
        new FakeRequest(`${PERFORMANCE_REPORT_ENDPOINT}?storyId=%20button--primary%20&reset=1`, {
          [PERFORMANCE_REPORT_RESET_HEADER]: '1',
        }),
        res1,
      )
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
      handler(
        new FakeRequest(`${PERFORMANCE_REPORT_ENDPOINT}?reset=true&storyId=   `, {'x-performance-panel-reset': '1'}),
        res2,
      )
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

    it('rejects reset requests without the reset header with 403 and does not emit REQUEST_REPORT', () => {
      const channel = new FakeServerChannel()
      const handler = createReportMiddleware(() => channel)

      for (const [url, headers] of [
        [`${PERFORMANCE_REPORT_ENDPOINT}?reset=1`, undefined],
        [`${PERFORMANCE_REPORT_ENDPOINT}?reset=true`, {'sec-fetch-site': 'none'}],
        [`${PERFORMANCE_REPORT_ENDPOINT}?reset=1`, {'x-performance-panel-reset': '0'}],
        [`${PERFORMANCE_REPORT_ENDPOINT}?reset=1`, {'x-performance-panel-reset': undefined}],
      ] as const) {
        const res = createFakeResponse()

        handler(new FakeRequest(url, headers), res)

        expect(res.statusCode).toBe(403)
        expect(res.headers['cache-control']).toBe('no-store')
        expect(res.headers['content-type']).toContain('application/json')
        expect(res.json()).toEqual({error: expect.any(String) as unknown, reason: 'reset-header-required'})
      }

      expect(channel.emitted).toEqual([])
      expect(channel.listenerCount(PERF_EVENTS.REPORT_RESPONSE)).toBe(0)
    })

    it('accepts the reset header in any case and does not require it for non-reset requests', () => {
      const channel = new FakeServerChannel()
      const handler = createReportMiddleware(() => channel)

      for (const headers of [
        {'X-Performance-Panel-Reset': '1'},
        {'x-performance-panel-reset': '1'},
        {'X-PERFORMANCE-PANEL-RESET': ['1']},
      ]) {
        const res = createFakeResponse()
        handler(new FakeRequest(`${PERFORMANCE_REPORT_ENDPOINT}?reset=1`, headers), res)
        expect(getLastReportRequest(channel).reset).toBe(true)
        channel.emit(PERF_EVENTS.REPORT_RESPONSE, {
          requestId: getLastReportRequest(channel).requestId,
          report: {version: 2},
        })
        expect(res.statusCode).toBe(200)
      }

      const res = createFakeResponse()
      handler(new FakeRequest(`${PERFORMANCE_REPORT_ENDPOINT}?reset=0`), res)
      expect(getLastReportRequest(channel).reset).toBe(false)
      channel.emit(PERF_EVENTS.REPORT_RESPONSE, {
        requestId: getLastReportRequest(channel).requestId,
        report: {version: 2},
      })
      expect(res.statusCode).toBe(200)
    })

    it('defers untargeted story-changed so a second active tab can still win 200, and falls back to 409 after grace window', () => {
      const channel = new FakeServerChannel()
      const handler = createReportMiddleware(() => channel)

      // Multi-tab: tab 1 navigates mid-window, tab 2 finishes with a valid report -> 200
      const winRes = createFakeResponse()
      handler(new FakeRequest(`${PERFORMANCE_REPORT_ENDPOINT}?collectMs=500`), winRes)
      const winRequestId = getLastReportRequest(channel).requestId

      channel.emit(PERF_EVENTS.REPORT_RESPONSE, {
        requestId: winRequestId,
        storyId: 'story-a--default',
        report: null,
        reason: 'story-changed',
      })
      expect(winRes.writableEnded).toBe(false)

      vi.advanceTimersByTime(500)
      expect(winRes.writableEnded).toBe(false)

      const winningReport = {version: 2, storyId: 'story-b--default', status: 'passed', findings: []}
      channel.emit(PERF_EVENTS.REPORT_RESPONSE, {
        requestId: winRequestId,
        storyId: 'story-b--default',
        report: winningReport,
      })

      expect(winRes.statusCode).toBe(200)
      expect(winRes.json()).toEqual(winningReport)
      expect(channel.listenerCount(PERF_EVENTS.REPORT_RESPONSE)).toBe(0)

      // Single-tab: no second tab responds -> 409 after collectMs + 150ms grace window
      const singleRes = createFakeResponse()
      handler(new FakeRequest(`${PERFORMANCE_REPORT_ENDPOINT}?collectMs=500`), singleRes)
      const singleRequestId = getLastReportRequest(channel).requestId

      channel.emit(PERF_EVENTS.REPORT_RESPONSE, {
        requestId: singleRequestId,
        storyId: 'story-a--default',
        report: null,
        reason: 'story-changed',
      })
      expect(singleRes.writableEnded).toBe(false)

      vi.advanceTimersByTime(649)
      expect(singleRes.writableEnded).toBe(false)
      vi.advanceTimersByTime(1)

      expect(singleRes.statusCode).toBe(409)
      expect(singleRes.headers['cache-control']).toBe('no-store')
      expect(singleRes.json()).toEqual({
        error: expect.any(String) as unknown,
        reason: 'story-changed',
      })
      expect(channel.listenerCount(PERF_EVENTS.REPORT_RESPONSE)).toBe(0)
    })

    it('defers targeted story-changed so a second tab on that story can win 200, ignores non-matching story-changed, and resolves 409 when no other tab responds', () => {
      const channel = new FakeServerChannel()
      const handler = createReportMiddleware(() => channel)

      // Multi-tab on same targeted storyId: Tab A navigates away mid-window, Tab B finishes -> 200
      const winRes = createFakeResponse()
      handler(new FakeRequest(`${PERFORMANCE_REPORT_ENDPOINT}?collectMs=500&storyId=button--primary`), winRes)
      const winRequestId = getLastReportRequest(channel).requestId

      // Unrelated tab changing story must be ignored completely (no 409, no grace timer)
      channel.emit(PERF_EVENTS.REPORT_RESPONSE, {
        requestId: winRequestId,
        storyId: 'card--default',
        report: null,
        reason: 'story-changed',
      })
      vi.advanceTimersByTime(700)
      expect(winRes.writableEnded).toBe(false)

      // Tab A on button--primary navigates away -> deferred for grace window
      channel.emit(PERF_EVENTS.REPORT_RESPONSE, {
        requestId: winRequestId,
        storyId: 'button--primary',
        report: null,
        reason: 'story-changed',
      })
      expect(winRes.writableEnded).toBe(false)

      vi.advanceTimersByTime(300)
      const winningReport = {version: 2, storyId: 'button--primary', status: 'passed', findings: []}
      channel.emit(PERF_EVENTS.REPORT_RESPONSE, {
        requestId: winRequestId,
        storyId: 'button--primary',
        report: winningReport,
      })

      expect(winRes.statusCode).toBe(200)
      expect(winRes.json()).toEqual(winningReport)
      expect(channel.listenerCount(PERF_EVENTS.REPORT_RESPONSE)).toBe(0)

      // Single tab on targeted storyId: navigates away and no other tab responds -> 409 after grace window
      const singleRes = createFakeResponse()
      handler(new FakeRequest(`${PERFORMANCE_REPORT_ENDPOINT}?collectMs=500&storyId=button--primary`), singleRes)
      const singleRequestId = getLastReportRequest(channel).requestId

      channel.emit(PERF_EVENTS.REPORT_RESPONSE, {
        requestId: singleRequestId,
        storyId: 'button--primary',
        report: null,
        reason: 'story-changed',
      })
      expect(singleRes.writableEnded).toBe(false)

      vi.advanceTimersByTime(649)
      expect(singleRes.writableEnded).toBe(false)
      vi.advanceTimersByTime(1)

      expect(singleRes.statusCode).toBe(409)
      expect(singleRes.headers['cache-control']).toBe('no-store')
      expect(singleRes.json()).toEqual({
        error: expect.any(String) as unknown,
        reason: 'story-changed',
      })
      expect(channel.listenerCount(PERF_EVENTS.REPORT_RESPONSE)).toBe(0)
    })

    it('prefers story-mismatch over an earlier no-active-story response for targeted storyId requests', () => {
      const channel = new FakeServerChannel()
      const handler = createReportMiddleware(() => channel)
      const res = createFakeResponse()

      handler(new FakeRequest(`${PERFORMANCE_REPORT_ENDPOINT}?storyId=button--primary`), res)
      const {requestId} = getLastReportRequest(channel)

      // Docs tab replies first with no-active-story
      channel.emit(PERF_EVENTS.REPORT_RESPONSE, {
        requestId,
        report: null,
        reason: 'no-active-story',
      })
      expect(res.writableEnded).toBe(false)

      // Story tab replies second with story-mismatch -> higher priority overwrites pending failure
      channel.emit(PERF_EVENTS.REPORT_RESPONSE, {
        requestId,
        storyId: 'card--default',
        report: null,
        reason: 'story-mismatch',
      })

      vi.advanceTimersByTime(1_999)
      expect(res.writableEnded).toBe(false)
      vi.advanceTimersByTime(1)

      expect(res.statusCode).toBe(404)
      expect(res.json()).toEqual({
        error: 'Story "button--primary" is not currently active in preview',
        reason: 'story-mismatch',
      })
      expect(channel.listenerCount(PERF_EVENTS.REPORT_RESPONSE)).toBe(0)
    })

    it('returns 404 on story-mismatch when no tab matches, and 200 when another tab matches', () => {
      const channel = new FakeServerChannel()
      const handler = createReportMiddleware(() => channel)

      // No tab matches -> 404 with reason: 'story-mismatch' at the overall deadline
      const notFoundRes = createFakeResponse()
      handler(new FakeRequest(`${PERFORMANCE_REPORT_ENDPOINT}?storyId=button--primary`), notFoundRes)
      const notFoundRequestId = getLastReportRequest(channel).requestId

      channel.emit(PERF_EVENTS.REPORT_RESPONSE, {
        requestId: notFoundRequestId,
        storyId: 'card--default',
        report: null,
        reason: 'story-mismatch',
      })
      expect(notFoundRes.writableEnded).toBe(false)

      vi.advanceTimersByTime(1_999)
      expect(notFoundRes.writableEnded).toBe(false)
      vi.advanceTimersByTime(1)

      expect(notFoundRes.statusCode).toBe(404)
      expect(notFoundRes.headers['cache-control']).toBe('no-store')
      expect(notFoundRes.json()).toEqual({
        error: 'Story "button--primary" is not currently active in preview',
        reason: 'story-mismatch',
      })
      expect(channel.listenerCount(PERF_EVENTS.REPORT_RESPONSE)).toBe(0)

      // Another tab matches before the deadline -> 200
      const matchRes = createFakeResponse()
      handler(new FakeRequest(`${PERFORMANCE_REPORT_ENDPOINT}?storyId=button--primary`), matchRes)
      const matchRequestId = getLastReportRequest(channel).requestId

      channel.emit(PERF_EVENTS.REPORT_RESPONSE, {
        requestId: matchRequestId,
        storyId: 'card--default',
        report: null,
        reason: 'story-mismatch',
      })
      expect(matchRes.writableEnded).toBe(false)

      vi.advanceTimersByTime(50)
      const report = {version: 2, storyId: 'button--primary', status: 'passed', findings: []}
      channel.emit(PERF_EVENTS.REPORT_RESPONSE, {
        requestId: matchRequestId,
        storyId: 'button--primary',
        report,
      })

      expect(matchRes.statusCode).toBe(200)
      expect(matchRes.json()).toEqual(report)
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

    it('ignores req close and cleans up channel listener only when res emits close before writableEnded', () => {
      const channel = new FakeServerChannel()
      const handler = createReportMiddleware(() => channel)

      // Closing req (e.g. GET body stream finished in Node 18+) must NOT abort the response
      const req1 = new FakeRequest(PERFORMANCE_REPORT_ENDPOINT)
      const res1 = createFakeResponse()
      handler(req1, res1)

      const req1Id = getLastReportRequest(channel).requestId
      expect(channel.listenerCount(PERF_EVENTS.REPORT_RESPONSE)).toBe(1)
      expect(req1.listenerCount('close')).toBe(0)
      expect(res1.listenerCount('close')).toBe(1)

      req1.emit('close')
      expect(channel.listenerCount(PERF_EVENTS.REPORT_RESPONSE)).toBe(1)

      const report = {version: 2, storyId: 'button--primary', status: 'passed', findings: []}
      channel.emit(PERF_EVENTS.REPORT_RESPONSE, {requestId: req1Id, report})
      expect(res1.statusCode).toBe(200)
      expect(res1.json()).toEqual(report)
      expect(res1.listenerCount('close')).toBe(0)

      // Closing res early (client disconnect before writableEnded) cleans up without writing or throwing
      const req2 = new FakeRequest(PERFORMANCE_REPORT_ENDPOINT)
      const res2 = createFakeResponse()
      handler(req2, res2)

      const req2Id = getLastReportRequest(channel).requestId
      expect(channel.listenerCount(PERF_EVENTS.REPORT_RESPONSE)).toBe(1)
      expect(res2.listenerCount('close')).toBe(1)

      res2.emit('close')

      expect(channel.listenerCount(PERF_EVENTS.REPORT_RESPONSE)).toBe(0)
      expect(res2.listenerCount('close')).toBe(0)
      expect(res2.endCalls).toBe(0)

      // Subsequent responses or elapsed timers must not write or throw
      expect(() => {
        channel.emit(PERF_EVENTS.REPORT_RESPONSE, {requestId: req2Id, report: {version: 2}})
        vi.advanceTimersByTime(10_000)
      }).not.toThrow()
      expect(res2.endCalls).toBe(0)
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

    it('bounds in-flight requests to 8, returning 429 for the 9th until an earlier request finishes or closes', () => {
      const channel = new FakeServerChannel()
      const handler = createReportMiddleware(() => channel)

      const responses: FakeResponse[] = []
      const requestIds: string[] = []
      for (let i = 0; i < 8; i++) {
        const res = createFakeResponse()
        handler(new FakeRequest(`${PERFORMANCE_REPORT_ENDPOINT}?collectMs=500`), res)
        responses.push(res)
        requestIds.push(getLastReportRequest(channel).requestId)
      }

      expect(channel.emitted.filter(e => e.eventName === PERF_EVENTS.REQUEST_REPORT)).toHaveLength(8)

      // 9th concurrent request is immediately rejected with 429
      const res9 = createFakeResponse()
      handler(new FakeRequest(`${PERFORMANCE_REPORT_ENDPOINT}?collectMs=500`), res9)
      expect(res9.writableEnded).toBe(true)
      expect(res9.statusCode).toBe(429)
      expect(res9.headers['cache-control']).toBe('no-store')
      expect(res9.json()).toEqual({error: expect.any(String) as unknown})
      expect(channel.emitted.filter(e => e.eventName === PERF_EVENTS.REQUEST_REPORT)).toHaveLength(8)

      // Completing one earlier request frees a slot for a new request
      const report = {version: 2, storyId: 'button--primary', status: 'passed', findings: []}
      channel.emit(PERF_EVENTS.REPORT_RESPONSE, {requestId: requestIds[0], report})
      expect(responses[0]?.statusCode).toBe(200)

      const res10 = createFakeResponse()
      handler(new FakeRequest(`${PERFORMANCE_REPORT_ENDPOINT}?collectMs=500`), res10)
      expect(res10.writableEnded).toBe(false)
      expect(channel.emitted.filter(e => e.eventName === PERF_EVENTS.REQUEST_REPORT)).toHaveLength(9)

      // Closing a client connection also frees a slot
      const res11 = createFakeResponse()
      handler(new FakeRequest(`${PERFORMANCE_REPORT_ENDPOINT}?collectMs=500`), res11)
      expect(res11.statusCode).toBe(429)

      res10.emit('close')
      const res12 = createFakeResponse()
      handler(new FakeRequest(`${PERFORMANCE_REPORT_ENDPOINT}?collectMs=500`), res12)
      expect(res12.writableEnded).toBe(false)
      expect(channel.emitted.filter(e => e.eventName === PERF_EVENTS.REQUEST_REPORT)).toHaveLength(10)

      // Clean up remaining open responses
      for (const res of [...responses.slice(1), res12]) {
        res.emit('close')
      }
    })

    it('emits CANCEL_REPORT when a client disconnects before receiving a response', () => {
      const channel = new FakeServerChannel()
      const handler = createReportMiddleware(() => channel)
      const res = createFakeResponse()

      handler(new FakeRequest(`${PERFORMANCE_REPORT_ENDPOINT}?collectMs=500`), res)
      const {requestId} = getLastReportRequest(channel)

      res.emit('close')

      expect(channel.emitted).toContainEqual({
        eventName: 'storybook-addon-performance-panel/cancel-report',
        args: [{requestId}],
      })
    })

    it('emits CANCEL_REPORT when the request times out so previews release pending collections', () => {
      const channel = new FakeServerChannel()
      const handler = createReportMiddleware(() => channel)
      const res = createFakeResponse()

      handler(new FakeRequest(`${PERFORMANCE_REPORT_ENDPOINT}?collectMs=500&timeout=500`), res)
      const {requestId} = getLastReportRequest(channel)
      expect(channel.emitted.filter(e => e.eventName === PERF_EVENTS.CANCEL_REPORT)).toHaveLength(0)

      vi.advanceTimersByTime(1_000)

      expect(res.statusCode).toBe(503)
      expect(channel.emitted.filter(e => e.eventName === PERF_EVENTS.CANCEL_REPORT)).toEqual([
        {eventName: PERF_EVENTS.CANCEL_REPORT, args: [{requestId}]},
      ])

      // A later client close must not cancel a second time
      res.emit('close')
      expect(channel.emitted.filter(e => e.eventName === PERF_EVENTS.CANCEL_REPORT)).toHaveLength(1)
    })

    it('emits CANCEL_REPORT once when the first successful response finishes the request', () => {
      const channel = new FakeServerChannel()
      const handler = createReportMiddleware(() => channel)
      const res = createFakeResponse()

      handler(new FakeRequest(`${PERFORMANCE_REPORT_ENDPOINT}?collectMs=500`), res)
      const {requestId} = getLastReportRequest(channel)

      const report = {version: 2, storyId: 'button--primary', status: 'passed', findings: []}
      channel.emit(PERF_EVENTS.REPORT_RESPONSE, {requestId, report})
      channel.emit(PERF_EVENTS.REPORT_RESPONSE, {requestId, report})
      vi.advanceTimersByTime(10_000)

      expect(res.statusCode).toBe(200)
      expect(channel.emitted.filter(e => e.eventName === PERF_EVENTS.CANCEL_REPORT)).toEqual([
        {eventName: PERF_EVENTS.CANCEL_REPORT, args: [{requestId}]},
      ])
    })

    it('rejects Sec-Fetch-Site: same-site requests with 403 without emitting REQUEST_REPORT', () => {
      const channel = new FakeServerChannel()
      const handler = createReportMiddleware(() => channel)

      for (const headers of [
        {'Sec-Fetch-Site': 'same-site'},
        {'sec-fetch-site': 'Same-Site'},
        {'sec-fetch-site': ['same-origin', 'same-site']},
      ]) {
        const req = new FakeRequest(PERFORMANCE_REPORT_ENDPOINT, headers)
        const res = createFakeResponse()

        handler(req, res)

        expect(res.statusCode).toBe(403)
        expect(res.headers['cache-control']).toBe('no-store')
        expect(res.headers['content-type']).toContain('application/json')
        expect(res.json()).toEqual({error: expect.any(String) as unknown})
      }

      expect(channel.emitted).toEqual([])
      expect(channel.listenerCount(PERF_EVENTS.REPORT_RESPONSE)).toBe(0)
    })

    it('returns a recorded pendingFailure instead of 503 when the overall timeout fires before the grace timer', () => {
      const channel = new FakeServerChannel()
      const handler = createReportMiddleware(() => channel)
      const res = createFakeResponse()

      handler(new FakeRequest(`${PERFORMANCE_REPORT_ENDPOINT}?collectMs=5000&timeout=2000`), res)
      const {requestId} = getLastReportRequest(channel)

      vi.advanceTimersByTime(4_500)
      channel.emit(PERF_EVENTS.REPORT_RESPONSE, {
        requestId,
        storyId: 'story-a--default',
        report: null,
        reason: 'story-changed',
      })
      expect(res.writableEnded).toBe(false)

      // Overall timeout fires at t = 7000ms before the grace delay elapses
      vi.advanceTimersByTime(2_500)

      expect(res.writableEnded).toBe(true)
      expect(res.statusCode).toBe(409)
      expect(res.headers['cache-control']).toBe('no-store')
      expect(res.json()).toEqual({
        error: expect.any(String) as unknown,
        reason: 'story-changed',
      })
      expect(channel.listenerCount(PERF_EVENTS.REPORT_RESPONSE)).toBe(0)
    })

    it('maps reason: collection-reset to 409 JSON', () => {
      const channel = new FakeServerChannel()
      const handler = createReportMiddleware(() => channel)
      const res = createFakeResponse()

      handler(new FakeRequest(`${PERFORMANCE_REPORT_ENDPOINT}?collectMs=200`), res)
      const {requestId} = getLastReportRequest(channel)

      channel.emit(PERF_EVENTS.REPORT_RESPONSE, {
        requestId,
        storyId: 'a',
        report: null,
        reason: 'collection-reset',
      })

      vi.advanceTimersByTime(350)

      expect(res.writableEnded).toBe(true)
      expect(res.statusCode).toBe(409)
      expect(res.headers['cache-control']).toBe('no-store')
      expect(res.json()).toEqual({
        error: expect.any(String) as unknown,
        reason: 'collection-reset',
      })
      expect(channel.listenerCount(PERF_EVENTS.REPORT_RESPONSE)).toBe(0)
    })
  })
})
