import { createHash } from 'node:crypto'
import { execFileSync, spawn } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import http from 'node:http'
import { extname, join, resolve } from 'node:path'

const WEB_ROOT = resolve(import.meta.dirname, '..')
const DIST_DIR = join(WEB_ROOT, 'dist')
const SCREENSHOT_DIR = join(WEB_ROOT, '.e2e-screenshots')
const DOWNLOAD_DIR = join(WEB_ROOT, '.e2e-downloads')
const USER_DATA_DIR = join(WEB_ROOT, `.e2e-chrome-profile-${Date.now()}`)
const EXPECTED_SHA256 = '6d66f3c4d87df633623244621c8ef38547f45e992372060fb19d7a1f612841b9'

const CHROME_CANDIDATES = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
]

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
}

function assert(cond, msg) {
  if (!cond) {
    throw new Error(`E2E ASSERTION FAILED: ${msg}`)
  }
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms))
}

function startStaticServer() {
  return new Promise((resolveServer, rejectServer) => {
    const server = http.createServer((req, res) => {
      const reqPath = (req.url || '/').split('?')[0]
      const cleanPath = reqPath === '/' ? 'index.html' : reqPath.replace(/^\/+/, '')
      const fullPath = resolve(DIST_DIR, cleanPath)
      if (!fullPath.startsWith(DIST_DIR) || !existsSync(fullPath) || statSync(fullPath).isDirectory()) {
        res.writeHead(404)
        res.end('Not found')
        return
      }
      const ext = extname(fullPath).toLowerCase()
      res.writeHead(200, {
        'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
      })
      res.end(readFileSync(fullPath))
    })
    server.on('error', rejectServer)
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      resolveServer({ server, port: addr.port, url: `http://127.0.0.1:${addr.port}/` })
    })
  })
}

async function launchChrome(debugPort) {
  const chromePath = CHROME_CANDIDATES.find((p) => existsSync(p))
  assert(chromePath, 'No Chrome or Edge binary found')

  rmSync(USER_DATA_DIR, { recursive: true, force: true })
  mkdirSync(USER_DATA_DIR, { recursive: true })

  const proc = spawn(
    chromePath,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-sandbox',
      '--disable-dev-shm-usage',
      '--disable-extensions',
      '--no-first-run',
      '--no-default-browser-check',
      `--remote-debugging-port=${debugPort}`,
      `--user-data-dir=${USER_DATA_DIR}`,
      '--window-size=1440,900',
      'about:blank',
    ],
    { stdio: 'ignore' }
  )

  let wsUrl = null
  for (let i = 0; i < 60; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${debugPort}/json/list`)
      if (res.ok) {
        const list = await res.json()
        const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl)
        if (page) {
          wsUrl = page.webSocketDebuggerUrl
          break
        }
      }
    } catch {
      // Wait for Chrome DevTools endpoint
    }
    await sleep(200)
  }
  assert(wsUrl, 'Failed to connect to Chrome DevTools WebSocket')
  return { proc, wsUrl, chromePath }
}

class CDPClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl)
    this.id = 0
    this.pending = new Map()
    this.listeners = new Map()
    this.ready = new Promise((res, rej) => {
      this.ws.addEventListener('open', res, { once: true })
      this.ws.addEventListener('error', rej, { once: true })
    })
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data))
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve: r, reject: j } = this.pending.get(msg.id)
        this.pending.delete(msg.id)
        if (msg.error) j(new Error(`CDP ${msg.error.code}: ${msg.error.message}`))
        else r(msg.result)
      } else if (msg.method && this.listeners.has(msg.method)) {
        for (const fn of this.listeners.get(msg.method)) fn(msg.params)
      }
    })
  }

  on(method, fn) {
    if (!this.listeners.has(method)) this.listeners.set(method, [])
    this.listeners.get(method).push(fn)
  }

  send(method, params = {}) {
    const id = ++this.id
    return new Promise((res, rej) => {
      this.pending.set(id, { resolve: res, reject: rej })
      this.ws.send(JSON.stringify({ id, method, params }))
    })
  }

  async eval(expression) {
    const out = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    })
    if (out.exceptionDetails) {
      throw new Error(`Runtime eval error: ${JSON.stringify(out.exceptionDetails)}`)
    }
    return out.result?.value
  }

  async setViewport(width, height) {
    await this.send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: 2,
      mobile: width <= 480,
    })
    await sleep(180)
  }

  async screenshot(filename) {
    const { data } = await this.send('Page.captureScreenshot', {
      format: 'png',
      fromSurface: true,
    })
    const outPath = join(SCREENSHOT_DIR, filename)
    writeFileSync(outPath, Buffer.from(data, 'base64'))
    return outPath
  }

  close() {
    this.ws.close()
  }
}

async function waitForCondition(cdp, jsExpr, timeoutMs = 8000, label = jsExpr) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    const ok = await cdp.eval(jsExpr)
    if (ok) return ok
    await sleep(100)
  }
  throw new Error(`Timeout waiting for: ${label}`)
}

async function waitForFile(dir, matchFn, timeoutMs = 8000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    const files = readdirSync(dir).filter((f) => !f.endsWith('.crdownload') && !f.endsWith('.tmp'))
    const hit = files.find(matchFn)
    if (hit) {
      const full = join(dir, hit)
      if (statSync(full).size > 0) return full
    }
    await sleep(120)
  }
  throw new Error(`Timeout waiting for download in ${dir}`)
}

async function checkViewportBounds(cdp, label) {
  const metrics = await cdp.eval(`(() => {
    const vw = window.innerWidth;
    const sw = document.documentElement.scrollWidth;
    const bodySw = document.body.scrollWidth;
    const clipped = [];
    const els = document.querySelectorAll('button, input, a, [role="tab"], summary');
    for (const el of els) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      if (r.left < -1 || r.right > vw + 1) {
        clipped.push({
          tag: el.tagName,
          text: (el.textContent || '').trim().slice(0, 32),
          left: Math.round(r.left),
          right: Math.round(r.right),
          vw
        });
      }
    }
    return { vw, sw, bodySw, clipped };
  })()`)
  assert(
    metrics.sw <= metrics.vw && metrics.bodySw <= metrics.vw,
    `[${label}] Horizontal overflow detected: scrollWidth=${metrics.sw}, body=${metrics.bodySw}, innerWidth=${metrics.vw}`
  )
  assert(
    metrics.clipped.length === 0,
    `[${label}] Interactive elements clipped outside viewport: ${JSON.stringify(metrics.clipped)}`
  )
  return metrics
}

async function main() {
  assert(existsSync(join(DIST_DIR, 'index.html')), 'dist/index.html missing — run npm run build first')
  rmSync(SCREENSHOT_DIR, { recursive: true, force: true })
  rmSync(DOWNLOAD_DIR, { recursive: true, force: true })
  mkdirSync(SCREENSHOT_DIR, { recursive: true })
  mkdirSync(DOWNLOAD_DIR, { recursive: true })

  const { server, url } = await startStaticServer()
  const debugPort = 9333 + Math.floor(Math.random() * 400)
  const { proc, wsUrl } = await launchChrome(debugPort)
  const cdp = new CDPClient(wsUrl)
  const consoleErrors = []
  const pageErrors = []
  const failedRequests = []
  const summary = { tier1: {}, tier2: {}, tier3: {}, downloads: {}, screenshots: [] }

  let runError = null
  try {
    await cdp.ready
    await cdp.send('Page.enable')
    await cdp.send('Runtime.enable')
    await cdp.send('Network.enable')
    await cdp.send('Browser.setDownloadBehavior', {
      behavior: 'allow',
      downloadPath: DOWNLOAD_DIR,
      eventsEnabled: true,
    })

    cdp.on('Runtime.consoleAPICalled', (ev) => {
      if (ev.type === 'error') {
        consoleErrors.push(ev.args.map((a) => a.value ?? a.description ?? '').join(' '))
      }
    })
    cdp.on('Runtime.exceptionThrown', (ev) => {
      pageErrors.push(ev.exceptionDetails?.text || 'Uncaught exception')
    })
    cdp.on('Network.responseReceived', (ev) => {
      if (ev.response.status >= 400 && ev.response.url.startsWith(url)) {
        failedRequests.push(`${ev.response.status} ${ev.response.url}`)
      }
    })

    // =========================================================================
    // TIER 1 (MACRO): Real-user end-to-end journey (1440x900 + real CDP downloads)
    // =========================================================================
    await cdp.setViewport(1440, 900)
    await cdp.send('Page.navigate', { url })
    await waitForCondition(
      cdp,
      `document.querySelector('[data-testid="clearing-status-chip"]')?.textContent?.includes('Verified Replay')`,
      10000,
      'Verified Replay chip'
    )
    await waitForCondition(
      cdp,
      `document.querySelector('[data-testid="footer-sha-status"]')?.textContent?.includes('6d66f3c4d87df633')`,
      10000,
      'Verified SHA-256 footer'
    )

    // Verify fold visibility at 1440x900 (Hero H1 + Replay CTA + Stepped Curve SVG + Promoted ZK+EVM Verifier)
    const foldCheck = await cdp.eval(`(() => {
      const h1 = document.querySelector('h1')?.getBoundingClientRect();
      const cta = document.querySelector('[data-testid="simulate-attack-btn"]')?.getBoundingClientRect();
      const svg = document.querySelector('svg[role="img"]')?.getBoundingClientRect();
      const prove = document.querySelector('[data-testid="v3-prove-btn"]')?.getBoundingClientRect();
      const tamper = document.querySelector('[data-testid="v3-tamper-btn"]')?.getBoundingClientRect();
      return {
        h1Visible: !!h1 && h1.bottom <= 900,
        ctaVisible: !!cta && cta.bottom <= 900,
        svgVisible: !!svg && svg.top < 900 && svg.height > 180,
        proveVisible: !!prove && prove.bottom <= 900,
        tamperVisible: !!tamper && tamper.bottom <= 900
      };
    })()`)
    assert(
      foldCheck.h1Visible &&
        foldCheck.ctaVisible &&
        foldCheck.svgVisible &&
        foldCheck.proveVisible &&
        foldCheck.tamperVisible,
      `Above-the-fold check failed at 1440x900: ${JSON.stringify(foldCheck)}`
    )

    summary.screenshots.push(await cdp.screenshot('01-desktop-1440-4stock.png'))

    // Simulate Sniper Attack + Shuffle Order + Submit Sealed Bid
    await cdp.eval(`document.querySelector('[data-testid="simulate-attack-btn"]').click()`)
    await sleep(220)
    await cdp.eval(`document.querySelector('[data-testid="shuffle-order-btn"]').click()`)
    const shuffleText = await waitForCondition(
      cdp,
      `document.querySelector('[data-testid="shuffle-result-strip"]')?.textContent`,
      5000,
      'shuffle invariance strip'
    )
    assert(shuffleText.includes('0 wei delta, 0 atom delta'), `Unexpected shuffle text: ${shuffleText}`)

    await cdp.eval(`document.querySelector('[data-testid="seal-commit-btn"]').click()`)
    const commitText = await waitForCondition(
      cdp,
      `document.querySelector('[data-testid="sealed-bid-result"]')?.textContent`,
      5000,
      'sealed bid result'
    )
    assert(commitText.includes('Commitment Sealed') && /0x[0-9a-f]{64}/.test(commitText),
      `Commitment hash missing: ${commitText}`)

    // A2 Live Browser Web Worker v3 BN254 ZK + EthereumJS Cancun EVM + 1-Bit Tamper Test
    await cdp.eval(`document.querySelector('[data-testid="v3-prove-btn"]').click()`)
    const v3Verdict = await waitForCondition(
      cdp,
      `document.querySelector('[data-testid="v3-verdict-chip"]')?.textContent`,
      20000,
      'v3 live worker proof verdict'
    )
    assert(
      v3Verdict.includes('TS + Browser EVM Verified') || v3Verdict.includes('TS Verified'),
      `Unexpected v3 verdict: ${v3Verdict}`
    )
    const v3EvmMetric = await cdp.eval(`document.querySelector('[data-testid="v3-evm-metric"]')?.textContent`)
    const v3BidId1 = await cdp.eval(`document.querySelector('[data-testid="v3-bid-id"]')?.getAttribute('title')`)
    assert(v3BidId1 && /^0x[0-9a-f]{64}$/.test(v3BidId1), `Invalid v3 bidId: ${v3BidId1}`)

    // Export public-only v3 proof JSON via real CDP download and verify ZERO private fields
    await cdp.eval(`document.querySelector('[data-testid="v3-export-btn"]').click()`)
    const v3PubFile = await waitForFile(DOWNLOAD_DIR, (f) => f.startsWith('blindcurve-public-bid-v3-') && f.endsWith('.json'))
    const v3PubDoc = JSON.parse(readFileSync(v3PubFile, 'utf8'))
    assert(v3PubDoc.version === 'BlindCurve/PublicBidV3/1', `Unexpected v3 public export version: ${v3PubDoc.version}`)
    for (const forbidden of ['salt', 'blind', 'amountWei', 'maxPriceWei', 'opening', 'fills']) {
      assert(!Object.prototype.hasOwnProperty.call(v3PubDoc, forbidden), `Private field leaked in v3 export: ${forbidden}`)
    }

    // Flip 1 bit on proof[0].z0 and verify BOTH TS and Browser EVM reject cleanly (not EVM error/revert)
    await cdp.eval(`document.querySelector('[data-testid="v3-tamper-btn"]').click()`)
    const tamperChip = await waitForCondition(
      cdp,
      `document.querySelector('[data-testid="v3-tamper-chip"]')?.textContent`,
      20000,
      'v3 1-bit tamper rejection'
    )
    const tamperStatus = await cdp.eval(
      `document.querySelector('[data-testid="v3-tamper-chip"]')?.getAttribute('data-tamper-status')`
    )
    if (v3Verdict.includes('TS + Browser EVM Verified')) {
      assert(
        tamperStatus === 'dual-rejected' &&
          tamperChip.includes('TS: false · EVM: false'),
        `Expected clean dual rejection (not error/revert), got status=${tamperStatus}, text=${tamperChip}`
      )
    } else {
      assert(
        tamperStatus === 'unexecuted' && tamperChip.includes('TS-Only Tamper Rejected'),
        `Expected unexecuted TS-only rejection, got status=${tamperStatus}, text=${tamperChip}`
      )
    }
    await cdp.eval(`document.querySelector('[data-testid="v3-bid-verifier"]').scrollIntoView({ block: 'center' })`)
    await sleep(160)
    summary.screenshots.push(await cdp.screenshot('01b-desktop-1440-v3-verifier.png'))
    await cdp.eval(`window.scrollTo(0, 0)`)

    // Open Audit Proof native <dialog>, verify 4 verified pills, unlock Selective View-Key, download MD & JSON
    await cdp.eval(`document.querySelector('[data-testid="open-audit-btn"]').click()`)
    await waitForCondition(
      cdp,
      `document.querySelector('[data-testid="audit-proof-dialog"]')?.open === true`,
      5000,
      'audit dialog open'
    )
    const pillsText = await cdp.eval(`document.querySelector('[data-testid="audit-status-pills"]')?.textContent`)
    assert(
      pillsText.includes('0.00 BNB Sniper MEV') &&
      pillsText.includes('51/51 Commitments Valid') &&
      pillsText.includes('OpenFour 6-Module Hook'),
      `Missing expected audit pills: ${pillsText}`
    )

    summary.screenshots.push(await cdp.screenshot('02a-desktop-1440-audit-dialog.png'))

    await cdp.eval(`document.querySelector('[data-testid="viewkey-toggle-btn"]').click()`)
    await waitForCondition(
      cdp,
      `!!document.querySelector('[data-testid="viewkey-decrypted-panel"]')`,
      5000,
      'view-key table'
    )
    summary.screenshots.push(await cdp.screenshot('02b-desktop-1440-audit-viewkey.png'))

    // Real CDP downloads
    await cdp.eval(`document.querySelector('[data-testid="export-md-btn"]').click()`)
    const mdFile = await waitForFile(DOWNLOAD_DIR, (f) => f.endsWith('.md'))
    const mdContent = readFileSync(mdFile, 'utf8')
    assert(mdContent.includes(EXPECTED_SHA256) && mdContent.includes('0.356023 BNB'),
      'Downloaded Audit MD missing verified SHA or MEV data')

    const exportFeedback = await cdp.eval(`document.querySelector('[data-testid="export-feedback"]')?.textContent`)
    assert(exportFeedback.includes('Prepared download:'), `Expected Prepared download wording, got: ${exportFeedback}`)

    const viewKeyBtnText = await cdp.eval(`document.querySelector('[data-testid="viewkey-toggle-btn"]')?.textContent`)
    assert(viewKeyBtnText.includes('Synthetic Sample Preview'), `Unexpected View-Key label: ${viewKeyBtnText}`)

    await cdp.eval(`document.querySelector('[data-testid="export-json-btn"]').click()`)
    const jsonFile = await waitForFile(DOWNLOAD_DIR, (f) => f === 'clearing_proof.json')
    const jsonBytes = readFileSync(jsonFile)
    const downloadedSha = createHash('sha256').update(jsonBytes).digest('hex')
    assert(downloadedSha === EXPECTED_SHA256,
      `Downloaded clearing_proof.json SHA mismatch: got ${downloadedSha}`)

    summary.downloads = {
      mdFile,
      mdBytes: Buffer.byteLength(mdContent, 'utf8'),
      jsonFile,
      jsonBytes: jsonBytes.length,
      jsonSha256: downloadedSha,
    }

    // Close dialog via close button
    await cdp.eval(`document.querySelector('[data-testid="close-audit-btn"]').click()`)
    await waitForCondition(
      cdp,
      `document.querySelector('[data-testid="audit-proof-dialog"]')?.open === false`,
      5000,
      'audit dialog closed'
    )

    summary.tier1 = {
      foldCheck,
      shuffleText,
      verifiedSha: downloadedSha,
      v3Verdict,
      v3EvmMetric,
      tamperChip,
      passed: true,
    }

    // =========================================================================
    // TIER 2 (MESO): Rapid mode transitions, OpenFour 6-module ABI, Cap-Breach + Reset
    // =========================================================================
    await cdp.eval(`(() => {
      document.getElementById('tab-meme').click();
      document.getElementById('tab-openfour').click();
      document.getElementById('tab-4stock').click();
      document.getElementById('tab-meme').click();
    })()`)
    await sleep(160)
    const memeMetrics = await cdp.eval(`({
      price: document.querySelector('[data-testid="inspector-clearing-price"]')?.textContent,
      mev: document.querySelector('[data-testid="inspector-sniper-mev"]')?.textContent
    })`)
    assert(
      memeMetrics.price.includes('0.04716') && memeMetrics.mev.includes('1.420'),
      `Rapid tab switching stale state: ${JSON.stringify(memeMetrics)}`
    )

    // Cycle all 6 OpenFour module pills and open Tab 3
    await cdp.eval(`document.getElementById('tab-openfour').click()`)
    for (const key of ['token', 'vault', 'curve', 'trade', 'migration', 'customData']) {
      await cdp.eval(`document.querySelector('[data-testid="module-pill-${key}"]').click()`)
    }
    const hookText = await cdp.eval(`document.querySelector('[data-testid="openfour-hook-panel"]')?.textContent`)
    assert(
      hookText.includes('BlindCurveHook.sol Reference ABI') && hookText.includes('CustomData'),
      `OpenFour ABI panel failed: ${hookText}`
    )
    assert(!hookText.toLowerCase().includes('uncompiled'), `Contradictory uncompiled copy in OpenFour panel: ${hookText}`)

    // A3 OpenFour Public Aggregate Total Receipt live browser Schnorr verification
    await waitForCondition(
      cdp,
      `!!document.querySelector('[data-testid="v3-verify-total-btn"]')`,
      8000,
      'v3 total receipt button'
    )
    await cdp.eval(`document.querySelector('[data-testid="v3-verify-total-btn"]').click()`)
    const totalBadge = await waitForCondition(
      cdp,
      `document.querySelector('[data-testid="v3-total-badge"]')?.textContent`,
      8000,
      'v3 total verified badge'
    )
    const recheckCountText = await cdp.eval(
      `document.querySelector('[data-testid="v3-admission-recheck-count"]')?.textContent`
    )
    assert(
      totalBadge.includes('Schnorr Total Verified in Browser (0/51 admissions'),
      `Unexpected A3 badge: ${totalBadge}`
    )
    assert(
      recheckCountText && recheckCountText.includes('0/51'),
      `Missing exact admission re-check count: ${recheckCountText}`
    )

    // Cap-breach test on Meme mode (0.80 BNB > 0.50 BNB cap -> clipped)
    await cdp.eval(`document.querySelector('[data-testid="cap-breach-btn"]').click()`)
    const breachResult = await waitForCondition(
      cdp,
      `document.querySelector('[data-testid="sealed-bid-result"]')?.textContent`,
      5000,
      'cap breach result'
    )
    assert(breachResult.includes('Cap Clipped to Limit') && breachResult.includes('0.500 / 0.300 BNB'),
      `Cap breach clipping unexpected: ${breachResult}`)

    // Expand Threat Model disclosure & scroll v3 Total Receipt into view
    await cdp.eval(`document.querySelector('[data-testid="scope-disclosure"] summary').click()`)
    await cdp.eval(`document.querySelector('[data-testid="openfour-hook-panel"]').scrollIntoView({ block: 'center' })`)
    await sleep(140)
    summary.screenshots.push(await cdp.screenshot('03-desktop-1440-meme-openfour.png'))
    await cdp.eval(`window.scrollTo(0, 0)`)

    // Reset bid and collapse disclosure
    await cdp.eval(`document.querySelector('[data-testid="reset-bid-btn"]').click()`)
    await cdp.eval(`document.querySelector('[data-testid="scope-disclosure"] summary').click()`)
    const afterReset = await cdp.eval(`!document.querySelector('[data-testid="sealed-bid-result"]')`)
    assert(afterReset, 'Reset button did not clear sealed bid result')

    summary.tier2 = { memeMetrics, capBreachVerified: true, sixModulesVerified: true, passed: true }

    // =========================================================================
    // TIER 3 (MICRO / ADVERSARIAL): Bad inputs, XSS defense, Esc key, 1440/390/360 bounds
    // =========================================================================
    await cdp.eval(`document.getElementById('tab-4stock').click()`)
    await sleep(120)

    const adversarialInputs = ['', '0', '-4.2', '999999999999999', '<img src=x onerror=window.__xss=1>']
    for (const bad of adversarialInputs) {
      await cdp.eval(`(() => {
        const input = document.querySelector('[data-testid="sealed-bid-input"]');
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        setter.call(input, ${JSON.stringify(bad)});
        input.dispatchEvent(new Event('input', { bubbles: true }));
        document.querySelector('[data-testid="seal-commit-btn"]').click();
      })()`)
      await sleep(80)
      const helper = await cdp.eval(`({
        err: document.querySelector('[data-testid="bid-helper-slot"]')?.className.includes('error'),
        text: document.querySelector('[data-testid="bid-helper-slot"]')?.textContent,
        xss: !!window.__xss
      })`)
      assert(helper.err && !helper.xss, `Adversarial input "${bad}" failed guard: ${JSON.stringify(helper)}`)
    }

    // Keyboard Esc dismiss on native <dialog>
    await cdp.eval(`document.querySelector('[data-testid="open-audit-btn"]').click()`)
    await waitForCondition(cdp, `document.querySelector('[data-testid="audit-proof-dialog"]')?.open === true`, 4000)
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
    await waitForCondition(cdp, `document.querySelector('[data-testid="audit-proof-dialog"]')?.open === false`, 4000, 'Escape dismiss')

    // Viewport bounds & zero horizontal overflow at 1440x900, 390x844, 360x800
    const bounds1440 = await checkViewportBounds(cdp, '1440x900')

    await cdp.setViewport(390, 844)
    const bounds390 = await checkViewportBounds(cdp, '390x844')
    summary.screenshots.push(await cdp.screenshot('04-mobile-390-hero.png'))

    await cdp.setViewport(360, 800)
    const bounds360 = await checkViewportBounds(cdp, '360x800')
    await cdp.eval(`document.querySelector('[data-testid="open-audit-btn"]').click()`)
    await waitForCondition(cdp, `document.querySelector('[data-testid="audit-proof-dialog"]')?.open === true`, 4000)
    await sleep(160)
    const bounds360Dialog = await checkViewportBounds(cdp, '360x800-dialog')
    summary.screenshots.push(await cdp.screenshot('05-mobile-360-audit.png'))

    assert(consoleErrors.length === 0, `Console errors detected: ${JSON.stringify(consoleErrors)}`)
    assert(pageErrors.length === 0, `Page errors detected: ${JSON.stringify(pageErrors)}`)
    assert(failedRequests.length === 0, `4xx/5xx local requests detected: ${JSON.stringify(failedRequests)}`)

    summary.tier3 = {
      adversarialInputsBlocked: adversarialInputs.length,
      escDismissVerified: true,
      bounds: { bounds1440, bounds390, bounds360, bounds360Dialog },
      consoleErrors: 0,
      pageErrors: 0,
      failedRequests: 0,
      passed: true,
    }

    console.log(JSON.stringify(summary, null, 2))
    console.log('ALL_3_TIERS_PASS')
  } catch (err) {
    runError = err
    throw err
  } finally {
    try {
      await Promise.race([cdp.send('Browser.close'), sleep(400)])
    } catch {
      // Ignore if socket closes before reply
    }
    try {
      cdp.close()
    } catch {
      // Ignore
    }
    server.closeAllConnections?.()
    server.close()

    const exited = new Promise((res) => {
      if (proc.exitCode !== null || proc.killed) return res(true)
      proc.once('exit', () => res(true))
      setTimeout(() => res(false), 1200)
    })
    if (process.platform === 'win32' && proc.pid) {
      try {
        execFileSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { stdio: 'ignore' })
      } catch {
        // Parent process may have already exited
      }
      await sleep(500)
    } else if (!(await exited)) {
      proc.kill('SIGKILL')
      await sleep(300)
    }

    for (let attempt = 0; attempt < 15; attempt++) {
      try {
        rmSync(USER_DATA_DIR, { recursive: true, force: true, maxRetries: 3, retryDelay: 150 })
      } catch {
        if (process.platform === 'win32') {
          try {
            execFileSync('cmd', ['/c', 'rd', '/s', '/q', USER_DATA_DIR], { stdio: 'ignore' })
          } catch {
            // Wait for Windows file handles to release
          }
        }
      }
      if (!existsSync(USER_DATA_DIR)) break
      await sleep(300)
    }
    if (existsSync(USER_DATA_DIR) && !runError) {
      throw new Error(`Failed to clean up temp Chrome profile directory: ${USER_DATA_DIR}`)
    }
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
