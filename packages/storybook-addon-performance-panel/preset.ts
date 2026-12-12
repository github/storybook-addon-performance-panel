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
import {realpathSync} from 'fs'
import {dirname, join, resolve} from 'path'
import {fileURLToPath} from 'url'

import {
  type PerformanceReport,
  type PerformanceReportDetail,
  summarizePerformanceReport,
} from './core/performance-report'
import {PERF_EVENTS} from './core/performance-types'

/**
 * Dev-server HTTP endpoint that returns the live story's evaluated `PerformanceReport`.
 *
 * @experimental
 */
export const PERFORMANCE_REPORT_ENDPOINT = '/__performance-panel/report'

/**
 * Header that must be sent as `X-Performance-Panel-Reset: 1` alongside `?reset=1`.
 * It is not CORS-safelisted, so browsers must preflight (which the dev server never approves),
 * blocking cross-origin pages from resetting metrics even when `Sec-Fetch-Site` is absent.
 *
 * @experimental
 */
export const PERFORMANCE_REPORT_RESET_HEADER = 'X-Performance-Panel-Reset'

const DEFAULT_TIMEOUT_MS = 2_000
const MIN_TIMEOUT_MS = 100
const MAX_TIMEOUT_MS = 10_000

const DEFAULT_COLLECT_MS = 0
const MIN_COLLECT_MS = 0
const MAX_COLLECT_MS = 5_000
const NULL_GRACE_MS = 150
const MAX_IN_FLIGHT_REPORTS = 8

const FAILURE_PRIORITY = {
  NO_ACTIVE_STORY: 1,
  STORY_MISMATCH: 2,
  STORY_CHANGED: 3,
} as const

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
  on?: (event: string, listener: () => void) => void
  off?: (event: string, listener: () => void) => void
  removeListener?: (event: string, listener: () => void) => void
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

function isDisallowedFetchSite(headers: ServerRequestLike['headers']): boolean {
  if (!headers) return false
  for (const [name, value] of Object.entries(headers)) {
    if (name.toLowerCase() !== 'sec-fetch-site') continue
    const entries = Array.isArray(value) ? value : typeof value === 'string' ? [value] : []
    if (
      entries.some(entry => {
        const normalized = entry.trim().toLowerCase()
        return normalized === 'cross-site' || normalized === 'same-site'
      })
    ) {
      return true
    }
  }
  return false
}

function hasResetHeader(headers: ServerRequestLike['headers']): boolean {
  if (!headers) return false
  const expectedName = PERFORMANCE_REPORT_RESET_HEADER.toLowerCase()
  for (const [name, value] of Object.entries(headers)) {
    if (name.toLowerCase() !== expectedName) continue
    const entries = Array.isArray(value) ? value : typeof value === 'string' ? [value] : []
    if (entries.some(entry => entry.trim() === '1')) return true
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
): payload is {requestId: string; report?: unknown; reason?: string; storyId?: string} {
  if (typeof payload !== 'object' || payload === null || !('requestId' in payload) || payload.requestId !== requestId) {
    return false
  }
  const candidate = payload as Record<string, unknown>
  if (candidate.reason !== undefined && typeof candidate.reason !== 'string') return false
  if (candidate.storyId !== undefined && typeof candidate.storyId !== 'string') return false
  return true
}

/**
 * Create an HTTP middleware handler for `PERFORMANCE_REPORT_ENDPOINT`.
 * Requests a live performance report from the preview iframe over the
 * Storybook server channel and responds with JSON.
 *
 * @experimental
 */
export function createReportMiddleware(getChannel: () => ServerChannelLike | null): ServerRouteHandler {
  let inFlightCount = 0

  return (req, res) => {
    res.setHeader('Content-Type', 'application/json; charset=utf-8')
    res.setHeader('Cache-Control', 'no-store')

    if (isDisallowedFetchSite(req.headers)) {
      res.statusCode = 403
      res.end(JSON.stringify({error: 'Cross-site requests to the performance report endpoint are not allowed'}))
      return
    }

    const parsedUrl = new URL(req.url ?? PERFORMANCE_REPORT_ENDPOINT, 'http://localhost')
    const resetParam = parsedUrl.searchParams.get('reset')
    const reset = resetParam === '1' || resetParam === 'true'

    if (reset && !hasResetHeader(req.headers)) {
      res.statusCode = 403
      res.end(
        JSON.stringify({
          error: `Resetting collection requires the "${PERFORMANCE_REPORT_RESET_HEADER}: 1" request header`,
          reason: 'reset-header-required',
        }),
      )
      return
    }

    const channel = getChannel()
    if (!channel) {
      res.statusCode = 503
      res.end(JSON.stringify({error: 'Storybook server channel is not available'}))
      return
    }

    if (inFlightCount >= MAX_IN_FLIGHT_REPORTS) {
      res.statusCode = 429
      res.end(JSON.stringify({error: 'Too many concurrent performance report requests'}))
      return
    }

    inFlightCount += 1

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
    const rawStoryId = parsedUrl.searchParams.get('storyId')?.trim()
    const storyId = rawStoryId !== undefined && rawStoryId.length > 0 ? rawStoryId : undefined
    const detail: PerformanceReportDetail = parsedUrl.searchParams.get('detail') === 'summary' ? 'summary' : 'full'

    const requestId = randomUUID()
    let settled = false
    let cleanedUp = false
    let failureGraceTimerId: ReturnType<typeof setTimeout> | null = null
    let pendingFailure: {priority: number; statusCode: number; body: Record<string, unknown>} | null = null

    const unsubscribeChannel = () => {
      if (channel.off) {
        channel.off(PERF_EVENTS.REPORT_RESPONSE, handleResponse)
      } else {
        channel.removeListener?.(PERF_EVENTS.REPORT_RESPONSE, handleResponse)
      }
    }

    const unsubscribeResponse = () => {
      if (res.off) {
        res.off('close', handleClose)
      } else {
        res.removeListener?.('close', handleClose)
      }
    }

    const cleanup = () => {
      if (cleanedUp) return
      cleanedUp = true
      inFlightCount = Math.max(0, inFlightCount - 1)
      clearTimeout(timeoutId)
      if (failureGraceTimerId !== null) {
        clearTimeout(failureGraceTimerId)
        failureGraceTimerId = null
      }
      unsubscribeChannel()
      unsubscribeResponse()
      // Previews may still hold collection timers and leases (timeout, or another tab answered first).
      // A no-op in previews when the request already completed.
      channel.emit(PERF_EVENTS.CANCEL_REPORT, {requestId})
    }

    const finish = (statusCode: number, body: unknown) => {
      if (settled) return
      settled = true
      cleanup()
      if (res.writableEnded) return
      res.statusCode = statusCode
      res.end(JSON.stringify(body))
    }

    const scheduleFailureGrace = (delayMs: number) => {
      if (failureGraceTimerId !== null) return
      const graceDelay = Math.min(delayMs, Math.max(10, timeoutMs + collectMs - 10))
      failureGraceTimerId = setTimeout(() => {
        failureGraceTimerId = null
        if (pendingFailure) {
          finish(pendingFailure.statusCode, pendingFailure.body)
        }
      }, graceDelay)
    }

    const recordPendingFailure = (priority: number, statusCode: number, body: Record<string, unknown>) => {
      if (!pendingFailure || priority > pendingFailure.priority) {
        pendingFailure = {priority, statusCode, body}
      }
      // Only 409s come from the tab that was actually collecting, so they may settle early. 404s come from
      // docs or non-matching tabs that answer immediately; finishing on them would cancel another tab's
      // still-pending valid report, so they wait for the overall deadline.
      if (priority === FAILURE_PRIORITY.STORY_CHANGED) {
        scheduleFailureGrace(collectMs + NULL_GRACE_MS)
      }
    }

    const handleResponse = (payload?: unknown) => {
      if (!isMatchingReportResponse(payload, requestId)) return

      if (payload.report !== null && payload.report !== undefined) {
        if (storyId && payload.storyId !== undefined && payload.storyId !== storyId) return
        const body =
          detail === 'summary' && isPerformanceReport(payload.report)
            ? summarizePerformanceReport(payload.report)
            : payload.report
        finish(200, body)
        return
      }

      if (payload.reason === 'story-changed') {
        if (storyId && payload.storyId && payload.storyId !== storyId) return
        recordPendingFailure(FAILURE_PRIORITY.STORY_CHANGED, 409, {
          error: 'Story changed while collecting performance report',
          reason: 'story-changed',
        })
        return
      }

      if (payload.reason === 'collection-reset') {
        if (storyId && payload.storyId && payload.storyId !== storyId) return
        recordPendingFailure(FAILURE_PRIORITY.STORY_CHANGED, 409, {
          error: 'Collection was reset while capturing performance report',
          reason: 'collection-reset',
        })
        return
      }

      if (payload.reason === 'story-mismatch') {
        recordPendingFailure(FAILURE_PRIORITY.STORY_MISMATCH, 404, {
          error: `Story "${storyId ?? ''}" is not currently active in preview`,
          reason: 'story-mismatch',
        })
        return
      }

      recordPendingFailure(FAILURE_PRIORITY.NO_ACTIVE_STORY, 404, {
        error: 'No active story is currently monitored in preview',
      })
    }

    const handleClose = () => {
      if (settled) return
      settled = true
      cleanup()
    }

    channel.on(PERF_EVENTS.REPORT_RESPONSE, handleResponse)
    res.on?.('close', handleClose)

    const timeoutId = setTimeout(() => {
      if (pendingFailure) {
        finish(pendingFailure.statusCode, pendingFailure.body)
      } else {
        finish(503, {
          error: 'Timed out waiting for preview performance report. Ensure a Storybook story is open in a browser.',
        })
      }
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

/** Minimal shape of a loaded Storybook preset entry in `options.presetsList`. */
interface LoadedPresetLike {
  preset?: {
    managerEntries?: unknown
  }
}

/** Minimal subset of Storybook preset options passed to `managerEntries`. */
export interface ManagerEntriesOptions {
  presetsList?: LoadedPresetLike[]
}

function normalizeEntryPath(filePath: string): string {
  const resolved = resolve(filePath)
  try {
    return realpathSync(resolved)
  } catch {
    return resolved
  }
}

function hasManagerEntry(entries: readonly unknown[], normalizedTarget: string): boolean {
  return entries.some(item => typeof item === 'string' && normalizeEntryPath(item) === normalizedTarget)
}

/**
 * Manager entries for the addon.
 * These are loaded in Storybook's manager (the UI frame).
 *
 * @param entry - Existing manager entries from other addons/presets
 * @param options - Storybook preset options (including `presetsList` for auto-discovery deduplication)
 * @returns Array of manager entry paths including this addon's manager
 */
export function managerEntries(this: unknown, entry: string[] = [], options?: ManagerEntriesOptions): string[] {
  const managerPath = join(getAddonDir(), 'manager.js')
  const normalizedTarget = normalizeEntryPath(managerPath)

  if (hasManagerEntry(entry, normalizedTarget)) {
    return [...entry]
  }

  // Storybook 11 auto-discovers `./manager` from package.json exports and appends it
  // in a virtual preset AFTER sub-presets (including this file) run. Skip adding it
  // here only when a preset scheduled *after* this hook will append the same entry;
  // earlier presets have already run and their net result is reflected in `entry`.
  const presetsList = options?.presetsList
  let selfIndex = -1
  if (presetsList) {
    if (this !== undefined) {
      selfIndex = presetsList.findIndex(loaded => loaded.preset === this)
    }
    if (selfIndex < 0) {
      selfIndex = presetsList.findIndex(loaded => loaded.preset?.managerEntries === managerEntries)
    }
  }
  const remainingPresets = selfIndex >= 0 ? presetsList?.slice(selfIndex + 1) : presetsList

  const alreadyScheduled = remainingPresets?.some(loaded => {
    const presetEntries = loaded.preset?.managerEntries
    return Array.isArray(presetEntries) && hasManagerEntry(presetEntries, normalizedTarget)
  })

  if (alreadyScheduled) {
    return [...entry]
  }

  return [...entry, managerPath]
}

/**
 * Storybook 11 preset hook that captures the server channel so the dev-server
 * HTTP report endpoint can request live snapshots from the preview iframe.
 *
 * @experimental
 */
export function experimental_serverChannel<T extends ServerChannelLike>(channel: T): T {
  activeServerChannel = channel
  return channel
}

/**
 * Storybook 11 preset hook that registers the zero-dependency JSON snapshot
 * endpoint at `/__performance-panel/report` on the dev server.
 *
 * @experimental
 */
export function experimental_devServer<T extends ServerAppLike>(app: T): T {
  app.get(
    PERFORMANCE_REPORT_ENDPOINT,
    createReportMiddleware(() => activeServerChannel),
  )
  return app
}
