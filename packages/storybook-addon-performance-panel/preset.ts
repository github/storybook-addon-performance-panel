/**
 * @fileoverview Storybook Addon Preset for Performance Monitor
 *
 * This preset file enables automatic addon registration when the addon
 * is added to the `addons` array in `.storybook/main.ts`.
 *
 * The preset registers the addon panel in Storybook's manager UI (managerEntries).
 * The decorator stack is auto-discovered via the `./preview` export.
 *
 * @see https://storybook.js.org/docs/addons/writing-presets
 * @module preset
 */

import {randomUUID} from 'crypto'
import {dirname, join} from 'path'
import {fileURLToPath} from 'url'

import {
  type PerformanceReport,
  type PerformanceReportDetail,
  summarizePerformanceReport,
} from './core/performance-report'
import {PERF_EVENTS} from './core/performance-types'

/** Dev-server HTTP endpoint that returns the live story's evaluated `PerformanceReport`. */
export const PERFORMANCE_REPORT_ENDPOINT = '/__performance-panel/report'

const DEFAULT_TIMEOUT_MS = 2_000
const MIN_TIMEOUT_MS = 100
const MAX_TIMEOUT_MS = 10_000

const DEFAULT_COLLECT_MS = 0
const MIN_COLLECT_MS = 0
const MAX_COLLECT_MS = 5_000
const NULL_GRACE_MS = 150

/** Minimal structural channel interface compatible with Storybook's server `Channel`. */
export interface ServerChannelLike {
  emit(eventName: string, ...args: unknown[]): void
  on(eventName: string, listener: (...args: unknown[]) => void): void
  off?: (eventName: string, listener: (...args: unknown[]) => void) => void
  removeListener?: (eventName: string, listener: (...args: unknown[]) => void) => void
}

/** Minimal structural HTTP request interface compatible with Node `IncomingMessage`. */
export interface ServerRequestLike {
  url?: string
  headers?: Record<string, string | string[] | undefined>
  on?: (event: string, listener: () => void) => void
  off?: (event: string, listener: () => void) => void
  removeListener?: (event: string, listener: () => void) => void
}

/** Minimal structural HTTP response interface compatible with Node `ServerResponse`. */
export interface ServerResponseLike {
  statusCode: number
  writableEnded?: boolean
  setHeader(name: string, value: string): void
  end(chunk?: string): void
}

export type ServerRouteHandler<
  TReq extends ServerRequestLike = ServerRequestLike,
  TRes extends ServerResponseLike = ServerResponseLike,
> = (req: TReq, res: TRes) => void

/** Minimal structural dev-server app interface compatible with Storybook's `ServerApp`. */
export interface ServerAppLike {
  get(pattern: string, handler: ServerRouteHandler): unknown
}

function parseClampedInt(raw: string | null, fallback: number, min: number, max: number): number {
  if (raw === null || raw.trim() === '') return fallback
  const parsed = Number(raw)
  if (!Number.isFinite(parsed)) return fallback
  return Math.max(min, Math.min(max, Math.round(parsed)))
}

function isCrossSiteRequest(headers: ServerRequestLike['headers']): boolean {
  if (!headers) return false
  for (const [name, value] of Object.entries(headers)) {
    if (name.toLowerCase() !== 'sec-fetch-site') continue
    if (Array.isArray(value)) {
      if (value.some(entry => entry.trim().toLowerCase() === 'cross-site')) return true
    } else if (typeof value === 'string' && value.trim().toLowerCase() === 'cross-site') {
      return true
    }
  }
  return false
}

function isPerformanceReport(value: unknown): value is PerformanceReport {
  if (typeof value !== 'object' || value === null) return false
  const candidate = value as Record<string, unknown>
  return (
    candidate.version === 2 &&
    typeof candidate.storyId === 'string' &&
    typeof candidate.metrics === 'object' &&
    candidate.metrics !== null &&
    typeof candidate.profilers === 'object' &&
    candidate.profilers !== null &&
    typeof candidate.measurement === 'object' &&
    candidate.measurement !== null &&
    Array.isArray(candidate.findings)
  )
}

function isMatchingReportResponse(
  payload: unknown,
  requestId: string,
): payload is {requestId: string; report?: unknown; reason?: unknown; storyId?: unknown} {
  return typeof payload === 'object' && payload !== null && 'requestId' in payload && payload.requestId === requestId
}

/**
 * Create an HTTP middleware handler for `PERFORMANCE_REPORT_ENDPOINT`.
 * Requests a live performance report from the preview iframe over the
 * Storybook server channel and responds with JSON.
 */
export function createReportMiddleware(getChannel: () => ServerChannelLike | null): ServerRouteHandler {
  return (req, res) => {
    res.setHeader('Content-Type', 'application/json; charset=utf-8')
    res.setHeader('Cache-Control', 'no-store')

    if (isCrossSiteRequest(req.headers)) {
      res.statusCode = 403
      res.end(JSON.stringify({error: 'Cross-site requests to the performance report endpoint are not allowed'}))
      return
    }

    const channel = getChannel()
    if (!channel) {
      res.statusCode = 503
      res.end(JSON.stringify({error: 'Storybook server channel is not available'}))
      return
    }

    const parsedUrl = new URL(req.url ?? PERFORMANCE_REPORT_ENDPOINT, 'http://localhost')
    const timeoutMs = parseClampedInt(
      parsedUrl.searchParams.get('timeout'),
      DEFAULT_TIMEOUT_MS,
      MIN_TIMEOUT_MS,
      MAX_TIMEOUT_MS,
    )
    const collectMs = parseClampedInt(
      parsedUrl.searchParams.get('collectMs'),
      DEFAULT_COLLECT_MS,
      MIN_COLLECT_MS,
      MAX_COLLECT_MS,
    )
    const resetParam = parsedUrl.searchParams.get('reset')
    const reset = resetParam === '1' || resetParam === 'true'
    const rawStoryId = parsedUrl.searchParams.get('storyId')?.trim()
    const storyId = rawStoryId !== undefined && rawStoryId.length > 0 ? rawStoryId : undefined
    const detail: PerformanceReportDetail = parsedUrl.searchParams.get('detail') === 'summary' ? 'summary' : 'full'

    const requestId = randomUUID()
    let settled = false
    let nullGraceTimerId: ReturnType<typeof setTimeout> | null = null

    const unsubscribeChannel = () => {
      if (channel.off) {
        channel.off(PERF_EVENTS.REPORT_RESPONSE, handleResponse)
      } else {
        channel.removeListener?.(PERF_EVENTS.REPORT_RESPONSE, handleResponse)
      }
    }

    const unsubscribeRequest = () => {
      if (req.off) {
        req.off('close', handleClose)
      } else {
        req.removeListener?.('close', handleClose)
      }
    }

    const cleanup = () => {
      clearTimeout(timeoutId)
      if (nullGraceTimerId !== null) {
        clearTimeout(nullGraceTimerId)
        nullGraceTimerId = null
      }
      unsubscribeChannel()
      unsubscribeRequest()
    }

    const finish = (statusCode: number, body: unknown) => {
      if (settled) return
      settled = true
      cleanup()
      if (res.writableEnded) return
      res.statusCode = statusCode
      res.end(JSON.stringify(body))
    }

    const handleResponse = (payload?: unknown) => {
      if (!isMatchingReportResponse(payload, requestId)) return
      if (storyId && typeof payload.storyId === 'string' && payload.storyId !== storyId) return

      if (payload.report !== null && payload.report !== undefined) {
        const body =
          detail === 'summary' && isPerformanceReport(payload.report)
            ? summarizePerformanceReport(payload.report)
            : payload.report
        finish(200, body)
        return
      }

      if (payload.reason === 'story-changed') {
        finish(409, {error: 'Story changed while collecting performance report', reason: 'story-changed'})
        return
      }

      if (nullGraceTimerId === null) {
        const graceDelay = Math.min(collectMs + NULL_GRACE_MS, Math.max(10, timeoutMs + collectMs - 10))
        nullGraceTimerId = setTimeout(() => {
          finish(404, {error: 'No active story is currently monitored in preview'})
        }, graceDelay)
      }
    }

    const handleClose = () => {
      if (settled) return
      settled = true
      cleanup()
    }

    channel.on(PERF_EVENTS.REPORT_RESPONSE, handleResponse)
    req.on?.('close', handleClose)

    const timeoutId = setTimeout(() => {
      finish(503, {
        error: 'Timed out waiting for preview performance report. Ensure a Storybook story is open in a browser.',
      })
    }, timeoutMs + collectMs)

    channel.emit(PERF_EVENTS.REQUEST_REPORT, {requestId, collectMs, reset, storyId})
  }
}

let activeServerChannel: ServerChannelLike | null = null

/**
 * Get the directory of this file at runtime.
 * Works in ESM context.
 */
function getAddonDir(): string {
  return dirname(fileURLToPath(import.meta.url))
}

/**
 * Manager entries for the addon.
 * These are loaded in Storybook's manager (the UI frame).
 *
 * @param entry - Existing manager entries from other addons/presets
 * @returns Array of manager entry paths including this addon's manager
 */
export function managerEntries(entry: string[] = []): string[] {
  return [...entry, join(getAddonDir(), 'manager.js')]
}

/**
 * Storybook 11 preset hook that captures the server channel so the dev-server
 * HTTP report endpoint can request live snapshots from the preview iframe.
 */
export function experimental_serverChannel<T extends ServerChannelLike>(channel: T): T {
  activeServerChannel = channel
  return channel
}

/**
 * Storybook 11 preset hook that registers the zero-dependency JSON snapshot
 * endpoint at `/__performance-panel/report` on the dev server.
 */
export function experimental_devServer<T extends ServerAppLike>(app: T): T {
  app.get(
    PERFORMANCE_REPORT_ENDPOINT,
    createReportMiddleware(() => activeServerChannel),
  )
  return app
}
