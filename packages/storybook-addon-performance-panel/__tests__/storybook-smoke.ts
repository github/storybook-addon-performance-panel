import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {dirname, join, resolve} from 'node:path'
import {fileURLToPath} from 'node:url'

import {chromium, type Page} from 'playwright'

const REACT_PORT = 6241
const HTML_PORT = 6242
const STARTUP_TIMEOUT_MS = 45_000
const STOP_TIMEOUT_MS = 5_000
const POLL_INTERVAL_MS = 250
const MAX_LOG_LINES = 60

interface ServerHandle {
  stop: () => Promise<void>
}

interface MetricsSnapshot {
  storyId: string
  metrics: {
    loafSupported: boolean
    loafCount: number
    longestLoafDuration: number
    inpMs: number
  }
  profilers: Record<string, {reactMountCount: number} | undefined>
}

interface ReportResponseBody {
  version: number
  detail?: string
  storyId: string
  status: string
  measurement: {
    collecting: boolean
    observedFrames: number
    windowMs: number
    frameBudget: number
  }
  metrics: Record<string, unknown>
  profilers: Record<string, Record<string, unknown>>
}

interface WindowWithPerformanceBridge {
  __STORYBOOK_PERFORMANCE__?: {
    getMetrics: () => MetricsSnapshot | null
  }
}

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const storybookBin = join(repoRoot, 'node_modules', '.bin', 'storybook')

function delay(ms: number): Promise<void> {
  return new Promise(resolveDelay => {
    setTimeout(resolveDelay, ms)
  })
}

async function startStorybook(cwd: string, port: number): Promise<ServerHandle> {
  const logLines: string[] = []
  const pushLogs = (chunk: Buffer) => {
    const lines = chunk.toString('utf8').split(/\r?\n/).filter(Boolean)
    logLines.push(...lines)
    if (logLines.length > MAX_LOG_LINES) {
      logLines.splice(0, logLines.length - MAX_LOG_LINES)
    }
  }

  const child = spawn(storybookBin, ['dev', '-p', String(port), '--ci', '--no-open'], {
    cwd,
    env: {
      ...process.env,
      STORYBOOK_DISABLE_TELEMETRY: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })

  child.stdout.on('data', pushLogs)
  child.stderr.on('data', pushLogs)

  const exitState: {exited: boolean; code: number | null; signal: NodeJS.Signals | null} = {
    exited: false,
    code: null,
    signal: null,
  }
  const exitPromise = new Promise<void>(resolveExit => {
    child.once('exit', (code, signal) => {
      exitState.exited = true
      exitState.code = code
      exitState.signal = signal
      resolveExit()
    })
  })

  const stop = async (): Promise<void> => {
    if (exitState.exited) return
    child.kill('SIGTERM')
    const exited = await Promise.race([exitPromise.then(() => true), delay(STOP_TIMEOUT_MS).then(() => false)])
    if (!exited) {
      child.kill('SIGKILL')
      await exitPromise
    }
  }

  const indexUrl = `http://127.0.0.1:${String(port)}/index.json`
  const deadline = Date.now() + STARTUP_TIMEOUT_MS

  while (Date.now() < deadline) {
    if (exitState.exited) {
      throw new Error(
        `Storybook in ${cwd} exited early (code=${String(exitState.code)}, signal=${String(exitState.signal)}):\n${logLines.join('\n')}`,
      )
    }
    try {
      const response = await fetch(indexUrl)
      if (response.ok) {
        return {stop}
      }
    } catch {
      // Server not listening yet
    }
    await delay(POLL_INTERVAL_MS)
  }

  await stop()
  throw new Error(`Timed out waiting for Storybook at ${indexUrl}:\n${logLines.join('\n')}`)
}

function attachErrorCollectors(page: Page): {pageErrors: string[]; consoleErrors: string[]} {
  const pageErrors: string[] = []
  const consoleErrors: string[] = []

  page.on('pageerror', error => {
    pageErrors.push(error.message)
  })
  page.on('console', msg => {
    if (msg.type() === 'error') {
      consoleErrors.push(msg.text())
    }
  })

  return {pageErrors, consoleErrors}
}

async function runReactSmoke(browser: Awaited<ReturnType<typeof chromium.launch>>): Promise<void> {
  const baseUrl = `http://127.0.0.1:${String(REACT_PORT)}`
  const storyId = 'examples-slow-handler--very-slow-handler'
  const page = await browser.newPage()
  const {pageErrors, consoleErrors} = attachErrorCollectors(page)

  try {
    await page.goto(`${baseUrl}/?path=/story/${storyId}`, {waitUntil: 'networkidle'})
    assert.deepEqual(pageErrors, [], `Unexpected pageerror in React Storybook: ${pageErrors.join('; ')}`)
    assert.deepEqual(consoleErrors, [], `Unexpected console.error in React Storybook: ${consoleErrors.join('; ')}`)

    const perfTab = page.getByRole('tab', {name: /Performance/i})
    await perfTab.waitFor({state: 'visible', timeout: 15_000})
    if ((await perfTab.getAttribute('aria-selected')) !== 'true') {
      await perfTab.click()
    }

    const panelRoot = page.locator('#storybook-panel-root')
    await panelRoot.waitFor({state: 'visible', timeout: 15_000})
    await page.waitForFunction(
      () => {
        const text = document.querySelector('#storybook-panel-root')?.textContent ?? ''
        return /frame timing/i.test(text) && /react/i.test(text)
      },
      undefined,
      {timeout: 15_000},
    )

    const previewFrame = page.frame({url: /iframe\.html/})
    assert.ok(previewFrame, 'Expected preview iframe to be attached in React Storybook')

    const button = previewFrame.locator('#storybook-root button').first()
    await button.waitFor({state: 'visible', timeout: 15_000})
    await button.click()
    await delay(500)

    await previewFrame.waitForFunction(
      () => {
        const bridge = (window as unknown as WindowWithPerformanceBridge).__STORYBOOK_PERFORMANCE__
        const snapshot = bridge?.getMetrics()
        return Boolean(snapshot && snapshot.metrics.loafCount >= 1 && snapshot.metrics.inpMs > 0)
      },
      undefined,
      {timeout: 10_000},
    )

    const snapshot = await previewFrame.evaluate(() => {
      const bridge = (window as unknown as WindowWithPerformanceBridge).__STORYBOOK_PERFORMANCE__
      return bridge?.getMetrics() ?? null
    })

    assert.ok(snapshot, 'Expected window.__STORYBOOK_PERFORMANCE__.getMetrics() to return a snapshot')
    assert.equal(snapshot.metrics.loafSupported, true, 'Expected loafSupported === true in Chromium')
    assert.ok(snapshot.metrics.loafCount >= 1, `Expected loafCount >= 1, got ${String(snapshot.metrics.loafCount)}`)
    assert.ok(
      snapshot.metrics.longestLoafDuration >= 50,
      `Expected longestLoafDuration >= 50, got ${String(snapshot.metrics.longestLoafDuration)}`,
    )
    assert.ok(snapshot.metrics.inpMs > 0, `Expected inpMs > 0, got ${String(snapshot.metrics.inpMs)}`)

    const profilerKey = `Story(${storyId})`
    const profiler = snapshot.profilers[profilerKey]
    assert.ok(
      profiler && profiler.reactMountCount >= 1,
      `Expected ${profilerKey}.reactMountCount >= 1, got ${JSON.stringify(profiler)}`,
    )

    const summaryRes = await fetch(`${baseUrl}/__performance-panel/report?collectMs=300&detail=summary&timeout=3000`)
    assert.equal(summaryRes.status, 200, `Expected HTTP 200 for summary report, got ${String(summaryRes.status)}`)
    const summaryBody = (await summaryRes.json()) as ReportResponseBody
    assert.equal(summaryBody.detail, 'summary')
    assert.equal(summaryBody.storyId, storyId)
    assert.equal('scriptResources' in summaryBody.metrics, false, 'Summary report should omit scriptResources')
    const summaryProfiler = summaryBody.profilers[profilerKey]
    assert.ok(summaryProfiler, `Expected profiler ${profilerKey} in summary report`)
    assert.equal('commitLagHistory' in summaryProfiler, false, 'Summary profiler should omit commitLagHistory')

    const sameSiteRes = await fetch(`${baseUrl}/__performance-panel/report`, {
      headers: {'Sec-Fetch-Site': 'same-site'},
    })
    assert.equal(sameSiteRes.status, 403, `Expected HTTP 403 for Sec-Fetch-Site: same-site`)

    const crossSiteRes = await fetch(`${baseUrl}/__performance-panel/report`, {
      headers: {'Sec-Fetch-Site': 'cross-site'},
    })
    assert.equal(crossSiteRes.status, 403, `Expected HTTP 403 for Sec-Fetch-Site: cross-site`)

    assert.deepEqual(pageErrors, [], `Unexpected pageerror after React smoke: ${pageErrors.join('; ')}`)
    assert.deepEqual(consoleErrors, [], `Unexpected console.error after React smoke: ${consoleErrors.join('; ')}`)
  } finally {
    await page.close()
  }

  const docsPage = await browser.newPage()
  try {
    await docsPage.goto(`${baseUrl}/iframe.html?id=introduction--docs&viewMode=docs`, {waitUntil: 'networkidle'})
    await delay(300)
    const docsReportRes = await fetch(`${baseUrl}/__performance-panel/report?timeout=2000`)
    assert.equal(
      docsReportRes.status,
      404,
      `Expected HTTP 404 for report on direct docs page load, got ${String(docsReportRes.status)}`,
    )
  } finally {
    await docsPage.close()
  }
}

async function runHtmlSmoke(browser: Awaited<ReturnType<typeof chromium.launch>>): Promise<void> {
  const baseUrl = `http://127.0.0.1:${String(HTML_PORT)}`
  const storyId = 'demo-counter--default'
  const page = await browser.newPage()
  const {pageErrors, consoleErrors} = attachErrorCollectors(page)

  try {
    await page.goto(`${baseUrl}/?path=/story/${storyId}`, {waitUntil: 'networkidle'})
    assert.deepEqual(pageErrors, [], `Unexpected pageerror in HTML Storybook: ${pageErrors.join('; ')}`)
    assert.deepEqual(consoleErrors, [], `Unexpected console.error in HTML Storybook: ${consoleErrors.join('; ')}`)

    const perfTab = page.getByRole('tab', {name: /Performance/i})
    await perfTab.waitFor({state: 'visible', timeout: 15_000})

    const reportRes = await fetch(`${baseUrl}/__performance-panel/report?collectMs=300&timeout=3000`)
    assert.equal(reportRes.status, 200, `Expected HTTP 200 for HTML report, got ${String(reportRes.status)}`)
    const reportBody = (await reportRes.json()) as ReportResponseBody
    assert.equal(reportBody.storyId, storyId)
    assert.ok(
      reportBody.measurement.observedFrames > 0,
      `Expected observedFrames > 0, got ${String(reportBody.measurement.observedFrames)}`,
    )
    assert.equal(
      Object.keys(reportBody.profilers).length,
      0,
      `Expected 0 React profilers in HTML Storybook, got ${JSON.stringify(Object.keys(reportBody.profilers))}`,
    )

    assert.deepEqual(pageErrors, [], `Unexpected pageerror after HTML smoke: ${pageErrors.join('; ')}`)
    assert.deepEqual(consoleErrors, [], `Unexpected console.error after HTML smoke: ${consoleErrors.join('; ')}`)
  } finally {
    await page.close()
  }
}

async function main(): Promise<void> {
  const startedAt = performance.now()
  const reactDir = join(repoRoot, 'packages', 'examples-react')
  const htmlDir = join(repoRoot, 'packages', 'examples-html')

  const [reactResult, htmlResult] = await Promise.allSettled([
    startStorybook(reactDir, REACT_PORT),
    startStorybook(htmlDir, HTML_PORT),
  ])

  const serversToStop: ServerHandle[] = []
  if (reactResult.status === 'fulfilled') serversToStop.push(reactResult.value)
  if (htmlResult.status === 'fulfilled') serversToStop.push(htmlResult.value)

  try {
    if (reactResult.status === 'rejected') {
      throw reactResult.reason
    }
    if (htmlResult.status === 'rejected') {
      throw htmlResult.reason
    }

    const startupMs = Math.round(performance.now() - startedAt)
    const browser = await chromium.launch({
      headless: true,
      args: ['--enable-precise-memory-info'],
    })

    try {
      const reactStart = performance.now()
      await runReactSmoke(browser)
      const reactMs = Math.round(performance.now() - reactStart)

      const htmlStart = performance.now()
      await runHtmlSmoke(browser)
      const htmlMs = Math.round(performance.now() - htmlStart)

      const totalMs = Math.round(performance.now() - startedAt)
      console.log(
        `Storybook 11 E2E smoke passed (startup: ${String(startupMs)}ms, react: ${String(reactMs)}ms, html: ${String(htmlMs)}ms, total: ${String(totalMs)}ms)`,
      )
    } finally {
      await browser.close()
    }
  } finally {
    await Promise.all(serversToStop.map(server => server.stop()))
  }
}

await main()
