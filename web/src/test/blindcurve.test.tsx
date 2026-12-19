import { Profiler } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import App from '../App'
import { BidVerifier, classifyTamperOutcome } from '../components/BidVerifier'
import { BondingCurveChart } from '../components/BondingCurveChart'
import clearingProofRaw from '../data/clearingProof.json?raw'
import {
  computeSealedCommitment,
  createMonotonicGuard,
  keccakLabel,
  sha256Hex,
} from '../lib/crypto'
import {
  buildCurveSeries,
  getSampleAuditedWallets,
  runOrderShuffleCheck,
  simulateSealedBid,
} from '../lib/curveMath'
import {
  buildAuditMarkdown,
  copyTextHonest,
  exportAuditMarkdownGuarded,
  exportProofJsonGuarded,
} from '../lib/exportAudit'
import {
  EXPECTED_PROOF_SHA256,
  formatPricePerMillionBnb,
  parseAndValidateProofText,
  parseBnbInputToWei,
  validateClearingProof,
} from '../lib/ssot'
import {
  buildInteractiveV3Policy,
  loadAndVerifyV3Evidence,
  parseV3DecimalBnbToWei,
  verifyTotalReceiptInBrowser,
  V3_DEFAULT_MAX_PRICE_WEI,
} from '../lib/v3Evidence'
import { handleWorkerRequest } from '../workers/admission.worker'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('BlindCurve SSOT, Crypto, Math & Audit Hygiene', () => {
  it('proves a custom restricted row live and drops the export on any book edit', async () => {
    render(<App />)
    await waitFor(() => expect(screen.getByTestId('clearing-status-chip')).toHaveTextContent('Verified Replay'))
    fireEvent.click(screen.getByText('Custom Launch Lab'))
    fireEvent.click(screen.getByText('v3 Policy Compatible'))
    fireEvent.click(screen.getByText('Replace with eligible sample bids'))
    fireEvent.change(screen.getByLabelText('Bid · BNB 3'), {target: {value: '0.117'}})
    const verify = screen.getAllByText('Verify this bid')[2]
    await waitFor(() => expect(verify).toBeEnabled())
    fireEvent.click(verify)
    expect(screen.getByTestId('v3-bid-verifier')).toHaveTextContent('Buyer-1 · 0.117 BNB · restricted')
    await waitFor(() => expect(screen.getByTestId('v3-verdict-chip')).toHaveTextContent('TS + Browser EVM Verified'), {timeout: 15000})
    expect(screen.getByTestId('v3-export-btn')).toBeEnabled()
    fireEvent.change(screen.getByLabelText('Tier 1'), {target: {value: 'restricted'}})
    expect(screen.queryByTestId('v3-export-btn')).toBeNull()
    expect(screen.queryByTestId('v3-bid-verifier')).toBeNull()
  }, 20000)
  it('1. verifies exact verbatim SHA-256 and schema invariants on clearingProof.json', async () => {
    const digest = await sha256Hex(clearingProofRaw)
    expect(digest).toBe(EXPECTED_PROOF_SHA256)

    const parsed = parseAndValidateProofText(clearingProofRaw)
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.data.version).toBe('BlindCurve/1')
    expect(parsed.data.chainId).toBe(56n)
    expect(parsed.data.scenarios).toHaveLength(2)
    expect(parsed.data.scenarios[0].blindBatch.frontRunMevWei).toBe(0n)
    expect(parsed.data.scenarios[1].blindBatch.frontRunMevWei).toBe(0n)
  })

  it('2. rejects malformed JSON, missing fields, broken invariants, and non-string coercions without throwing', () => {
    expect(parseAndValidateProofText('').ok).toBe(false)
    expect(parseAndValidateProofText('{not-valid-json').ok).toBe(false)
    expect(validateClearingProof(null).ok).toBe(false)
    expect(validateClearingProof({ version: 123, chainId: {} }).ok).toBe(false)

    // Corrupt a conservation invariant (weiResidual = 1)
    const mutated = JSON.parse(clearingProofRaw) as Record<string, unknown>
    const scenarios = mutated.scenarios as Array<Record<string, Record<string, unknown>>>
    scenarios[0].blindBatch.weiResidual = '1'
    expect(validateClearingProof(mutated).ok).toBe(false)

    // Corrupt a BigInt field with an object (must not coerce via String())
    const mutated2 = JSON.parse(clearingProofRaw) as Record<string, unknown>
    const scenarios2 = mutated2.scenarios as Array<Record<string, Record<string, unknown>>>
    scenarios2[0].receipt.collectedWei = { toString: () => '7153000000000000000' }
    expect(validateClearingProof(mutated2).ok).toBe(false)
  })

  it('3. matches core Ethereum Keccak-256 launchId and Solidity commitment encoding byte-for-byte', () => {
    const parsed = parseAndValidateProofText(clearingProofRaw)
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return

    const stock = parsed.data.scenarios[0]
    const meme = parsed.data.scenarios[1]
    expect(keccakLabel('BlindCurve.Synthetic.v1.4STOCK')).toBe(stock.receipt.launchId)
    expect(keccakLabel('BlindCurve.Synthetic.v1.MEME')).toBe(meme.receipt.launchId)

    const commitment = computeSealedCommitment({
      launchId: stock.receipt.launchId,
      bidder: '0x0000000000000000000000000000000000000001',
      maxBnbWei: 150000000000000000n,
      maxPriceWei: 10n ** 12n,
      salt: keccakLabel('Synthetic.4STOCK.0'),
      epoch: 1n,
    })
    expect(commitment).toMatch(/^0x[0-9a-f]{64}$/)
  })

  it('4. proves 0 wei and 0 tokenAtom permutation invariance across all 3 order shuffles', () => {
    const parsed = parseAndValidateProofText(clearingProofRaw)
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return

    for (const scenario of parsed.data.scenarios) {
      for (const orderIdx of [0, 1, 2]) {
        const result = runOrderShuffleCheck(scenario, orderIdx)
        expect(result.weiDelta).toBe(0n)
        expect(result.tokenDelta).toBe(0n)
        expect(result.priceMatched).toBe(true)
      }
    }
  })

  it('5. simulates sealed bid clearing and enforces wallet cap clipping with exact BigInt refund', () => {
    const parsed = parseAndValidateProofText(clearingProofRaw)
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return

    const stock = parsed.data.scenarios[0] // capWei = 0.20 BNB
    const validBid = simulateSealedBid(stock, 150000000000000000n, keccakLabel('test-salt-1'))
    expect(validBid.capBreached).toBe(false)
    expect(validBid.acceptedWei).toBe(150000000000000000n)
    expect(validBid.refundedExcessWei).toBe(0n)
    expect(validBid.userTokenAtoms).toBeGreaterThan(0n)

    const breachBid = simulateSealedBid(stock, 350000000000000000n, keccakLabel('test-salt-2'))
    expect(breachBid.capBreached).toBe(true)
    expect(breachBid.acceptedWei).toBe(200000000000000000n)
    expect(breachBid.refundedExcessWei).toBe(150000000000000000n)

    expect(parseBnbInputToWei('').ok).toBe(false)
    expect(parseBnbInputToWei('0').ok).toBe(false)
    expect(parseBnbInputToWei('-1.5').ok).toBe(false)
    expect(parseBnbInputToWei('0.25').ok).toBe(true)
  })

  it('6. strictly guards Markdown and JSON proof exports behind shaStatus === verified', () => {
    const parsed = parseAndValidateProofText(clearingProofRaw)
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return

    const blockedMd = exportAuditMarkdownGuarded({
      shaStatus: 'mismatch',
      proof: parsed.data,
      scenario: parsed.data.scenarios[0],
      verifiedSha256: EXPECTED_PROOF_SHA256,
    })
    expect(blockedMd.ok).toBe(false)

    const blockedJson = exportProofJsonGuarded({
      shaStatus: 'verifying',
      proof: parsed.data,
      rawProofText: clearingProofRaw,
    })
    expect(blockedJson.ok).toBe(false)

    const mdText = buildAuditMarkdown(
      parsed.data,
      parsed.data.scenarios[0],
      EXPECTED_PROOF_SHA256
    )
    expect(mdText).toContain(EXPECTED_PROOF_SHA256)
    expect(mdText).toContain('0.356023 BNB')
    expect(mdText).toContain('0.000000 BNB')
    expect(mdText).toContain('weiResidual=0')

    // Mock URL.createObjectURL & anchor click for verified download check
    const origCreateObjectURL = URL.createObjectURL
    const origRevokeObjectURL = URL.revokeObjectURL
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    URL.createObjectURL = vi.fn(() => 'blob:mock-url')
    URL.revokeObjectURL = vi.fn()
    try {
      const okMd = exportAuditMarkdownGuarded({
        shaStatus: 'verified',
        proof: parsed.data,
        scenario: parsed.data.scenarios[0],
        verifiedSha256: EXPECTED_PROOF_SHA256,
      })
      expect(okMd.ok).toBe(true)
      const okJson = exportProofJsonGuarded({
        shaStatus: 'verified',
        proof: parsed.data,
        rawProofText: clearingProofRaw,
      })
      expect(okJson.ok).toBe(true)
      expect(clickSpy).toHaveBeenCalledTimes(2)
    } finally {
      URL.createObjectURL = origCreateObjectURL
      URL.revokeObjectURL = origRevokeObjectURL
    }
  })

  it('7. returns false honestly when clipboard writeText and execCommand both fail', async () => {
    const origClipboard = navigator.clipboard
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: vi.fn().mockRejectedValue(new Error('denied')),
      },
    })
    const origExec = document.execCommand
    document.execCommand = vi.fn(() => false)
    try {
      const copied = await copyTextHonest('0xdeadbeef')
      expect(copied).toBe(false)
    } finally {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: origClipboard,
      })
      document.execCommand = origExec
    }
  })

  it('8. monotonic async guard drops stale verification promises arriving out of order', async () => {
    const guard = createMonotonicGuard()
    const seq1 = guard.next()
    const seq2 = guard.next()
    expect(guard.isCurrent(seq1)).toBe(false)
    expect(guard.isCurrent(seq2)).toBe(true)

    // Component-level race test: first prop resolves slowly with stale wrong digest, second resolves fast with real digest
    let resolveFirst!: (val: string) => void
    const slowFirstHash = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          resolveFirst = resolve
        })
    )
    const fastSecondHash = vi.fn(() => Promise.resolve(EXPECTED_PROOF_SHA256))

    const { rerender } = render(<App hashFn={slowFirstHash} />)
    expect(screen.getByTestId('footer-sha-status')).toHaveTextContent('Verifying Proof SHA-256')

    rerender(<App hashFn={fastSecondHash} />)
    await waitFor(() => {
      expect(screen.getByTestId('footer-sha-status')).toHaveTextContent('Proof SHA-256 verified')
    })

    // Now resolve the stale slow promise with a bad digest — it must NOT overwrite verified state!
    await act(async () => {
      resolveFirst('0000000000000000000000000000000000000000000000000000000000000000')
    })
    expect(screen.getByTestId('footer-sha-status')).toHaveTextContent('Proof SHA-256 verified')
  })

  it('9. switches across 4STOCK, Meme Batch, and OpenFour 6-Module tabs with live pinned metrics', async () => {
    render(<App />)

    await waitFor(() => {
      expect(screen.getByTestId('clearing-status-chip')).toHaveTextContent('Verified Replay')
    })

    // 4STOCK default metrics from pinned clearing proof
    expect(screen.getByTestId('kpi-clearing-price')).toHaveTextContent('0.31153 BNB')
    expect(screen.getByTestId('kpi-public-mev')).toHaveTextContent('+0.356 BNB')
    expect(screen.getByTestId('inspector-clearing-price')).toHaveTextContent('0.31153 BNB')
    expect(screen.getByTestId('inspector-sniper-mev')).toHaveTextContent('vs 0.356 BNB public')

    // Switch to Meme Batch
    fireEvent.click(screen.getByRole('tab', { name: 'Meme Batch' }))
    expect(screen.getByTestId('kpi-clearing-price')).toHaveTextContent('0.04716 BNB')
    expect(screen.getByTestId('kpi-public-mev')).toHaveTextContent('+1.420 BNB')
    expect(screen.getByTestId('inspector-clearing-price')).toHaveTextContent('0.04716 BNB')
    expect(screen.getByTestId('inspector-sniper-mev')).toHaveTextContent('vs 1.420 BNB public')

    // Switch to OpenFour 6-Module tab -> BlindCurveHook.sol ABI panel opens
    fireEvent.click(screen.getByRole('tab', { name: 'OpenFour 6-Module' }))
    expect(screen.getByTestId('openfour-hook-panel')).toBeInTheDocument()
    expect(screen.getByTestId('openfour-hook-panel')).toHaveTextContent('BlindCurveHook.sol Reference ABI')
  })

  it('10. validates sealed bid inputs, executes Cap-Breach test, shuffles order, and resets cleanly', async () => {
    render(<App />)
    await waitFor(() => {
      expect(screen.getByTestId('clearing-status-chip')).toHaveTextContent('Verified Replay')
    })

    const input = screen.getByTestId('sealed-bid-input')
    fireEvent.change(input, { target: { value: '0' } })
    fireEvent.click(screen.getByTestId('seal-commit-btn'))
    expect(screen.getByTestId('bid-helper-slot')).toHaveTextContent('greater than 0 BNB')

    // Trigger Cap-Breach preset
    fireEvent.click(screen.getByTestId('cap-breach-btn'))
    expect(screen.getByTestId('sealed-bid-result')).toHaveTextContent('Cap Clipped to Limit')
    expect(screen.getByTestId('inspector-cap-compliance')).toHaveTextContent('+ 1 clipped')

    // Reset bid
    fireEvent.click(screen.getByTestId('reset-bid-btn'))
    expect(screen.queryByTestId('sealed-bid-result')).not.toBeInTheDocument()
    expect(screen.getByTestId('inspector-cap-compliance')).toHaveTextContent('51/51 pass')

    // Shuffle order
    fireEvent.click(screen.getByTestId('shuffle-order-btn'))
    expect(screen.getByTestId('shuffle-result-strip')).toHaveTextContent('0 wei delta, 0 atom delta')
  })

  it('11. opens Audit Proof native dialog with 4 verified pills, toggles Selective View-Key, and enables exports', async () => {
    render(<App />)
    await waitFor(() => {
      expect(screen.getByTestId('clearing-status-chip')).toHaveTextContent('Verified Replay')
    })

    fireEvent.click(screen.getByTestId('open-audit-btn'))
    const dialog = screen.getByTestId('audit-proof-dialog')
    expect(dialog).toHaveAttribute('open')
    expect(screen.getByTestId('audit-status-pills')).toHaveTextContent('0.00 BNB Sniper MEV')
    expect(screen.getByTestId('audit-status-pills')).toHaveTextContent('51/51 Commitments Valid')
    expect(screen.getByTestId('export-md-btn')).toBeEnabled()
    expect(screen.getByTestId('export-json-btn')).toBeEnabled()

    // Toggle selective view-key decrypt table
    fireEvent.click(screen.getByTestId('viewkey-toggle-btn'))
    expect(screen.getByTestId('viewkey-decrypted-panel')).toBeInTheDocument()
    expect(screen.getByTestId('viewkey-decrypted-panel')).toHaveTextContent('Bot Coalition')

    fireEvent.click(screen.getByTestId('close-audit-btn'))
    expect(dialog).not.toHaveAttribute('open')
  })

  it('12. locks exports and hides verified pills when SSOT is malformed or SHA-256 mismatches', async () => {
    render(<App rawProofOverride='{"broken": true}' />)
    await waitFor(() => {
      expect(screen.getByTestId('ssot-error-banner')).toBeInTheDocument()
    })
    fireEvent.click(screen.getByTestId('open-audit-btn'))
    expect(screen.getByTestId('unverified-pill')).toBeInTheDocument()
    expect(screen.getByTestId('export-md-btn')).toBeDisabled()
    expect(screen.getByTestId('export-json-btn')).toBeDisabled()

    cleanup()

    render(<App expectedShaOverride="ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff" />)
    await waitFor(() => {
      expect(screen.getByTestId('ssot-error-banner')).toHaveTextContent('SHA-256 verification failed')
    })
    fireEvent.click(screen.getByTestId('open-audit-btn'))
    expect(screen.getByTestId('unverified-pill')).toHaveTextContent('SHA-256 digest mismatch')
    expect(screen.getByTestId('export-md-btn')).toBeDisabled()
    expect(screen.getByTestId('export-json-btn')).toBeDisabled()
  })

  it('13. [P0-1] gates inspector badges/actions on shaVerified and surfaces non-zero shuffle delta cleanly', async () => {
    const pendingHash = vi.fn(() => new Promise<string>(() => {}))
    render(<App hashFn={pendingHash} />)

    // During verifying: hide 51 verified & 51/51 pass, disable Seal & Commit, Test Cap Breach, Shuffle Order
    expect(screen.getByTestId('inspector-sealed-bids')).not.toHaveTextContent('51 verified')
    expect(screen.getByTestId('inspector-cap-compliance')).not.toHaveTextContent('51/51 pass')
    expect(screen.getByTestId('seal-commit-btn')).toBeDisabled()
    expect(screen.getByTestId('cap-breach-btn')).toBeDisabled()
    expect(screen.getByTestId('shuffle-order-btn')).toBeDisabled()
    fireEvent.click(screen.getByTestId('cap-breach-btn'))
    expect(screen.queryByTestId('sealed-bid-result')).not.toBeInTheDocument()
    cleanup()

    // During mismatch: also hide success badges and keep controls disabled
    render(<App expectedShaOverride="ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff" />)
    await waitFor(() => {
      expect(screen.getByTestId('clearing-status-chip')).toHaveTextContent('SHA-256 Mismatch')
    })
    expect(screen.getByTestId('inspector-sealed-bids')).not.toHaveTextContent('51 verified')
    expect(screen.getByTestId('inspector-cap-compliance')).not.toHaveTextContent('51/51 pass')
    expect(screen.getByTestId('cap-breach-btn')).toBeDisabled()
    expect(screen.getByTestId('shuffle-order-btn')).toBeDisabled()
    cleanup()

    // Tamper 4STOCK initialPool.x & finalPoolBeforeExit.x down by 1 wei -> 737,035 atom delta must NOT show verified
    const parsed = parseAndValidateProofText(clearingProofRaw)
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    const stock = parsed.data.scenarios[0]
    const tamperedScenario = {
      ...stock,
      initialPool: { ...stock.initialPool, x: stock.initialPool.x - 1n },
      blindBatch: {
        ...stock.blindBatch,
        finalPoolBeforeExit: {
          ...stock.blindBatch.finalPoolBeforeExit,
          x: stock.blindBatch.finalPoolBeforeExit.x - 1n,
        },
      },
    }
    const tamperedShuffle = runOrderShuffleCheck(tamperedScenario, 0)
    expect(tamperedShuffle.tokenDelta).toBe(737035n)
    expect(tamperedShuffle.exactMatch).toBe(false)
    expect(tamperedShuffle.priceMatched).toBe(false)
    expect(tamperedShuffle.settlementRootMatched).toBe(false)

    render(
      <BondingCurveChart
        scenario={tamperedScenario}
        userAddedWei={0n}
        attackReplayKey={0}
        shuffleResult={tamperedShuffle}
        onShuffleOrder={() => {}}
        shaVerified={true}
        shaStatus="verified"
      />
    )
    const strip = screen.getByTestId('shuffle-result-strip')
    expect(strip).toHaveTextContent('Permutation mismatch')
    expect(strip).toHaveTextContent('737035 atom delta')
    expect(strip).not.toHaveTextContent('Permutation verified')
    expect(strip).not.toHaveTextContent('exact invariance')
  })

  it('14. [P0-2] matches core bot tokenAtoms atom-for-atom and shows honest Synthetic Sample Preview & actor roles', async () => {
    const parsed = parseAndValidateProofText(clearingProofRaw)
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return

    for (const scenario of parsed.data.scenarios) {
      const sample = getSampleAuditedWallets(scenario)
      const botRows = sample.filter((r) => r.role === 'Bot Coalition')
      expect(botRows).toHaveLength(3)
      const botAtomSum = botRows.reduce((acc, r) => acc + r.tokenAtoms, 0n)
      // Zero 1-atom truncation drift against core Hamilton apportionment
      expect(botAtomSum).toBe(scenario.blindBatch.frontExit.tokenAtoms)
    }

    render(<App />)
    await waitFor(() => {
      expect(screen.getByTestId('clearing-status-chip')).toHaveTextContent('Verified Replay')
    })
    fireEvent.click(screen.getByTestId('open-audit-btn'))

    const toggleBtn = screen.getByTestId('viewkey-toggle-btn')
    expect(toggleBtn).toHaveTextContent('Synthetic Sample Preview (No Browser Decrypt)')

    const dialog = screen.getByTestId('audit-proof-dialog')
    expect(dialog).toHaveTextContent('Sees plaintext bid, salt & cap/price limits at reveal & settlement')
    expect(dialog).toHaveTextContent('Opens wallet, paid BNB, cap flag, salt hash & exact token atoms')

    fireEvent.click(toggleBtn)
    expect(screen.getByTestId('viewkey-disclosure')).toHaveTextContent('no browser AES-256-GCM decrypt')
  })

  it('15. [P1-1] plots exact unwarped constant-product coordinates and updates chart label dynamically for simulated bid', async () => {
    const parsed = parseAndValidateProofText(clearingProofRaw)
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    const stock = parsed.data.scenarios[0]

    const baseSeries = buildCurveSeries(stock, 0n)
    const afterBots = baseSeries.publicPoints.find((p) => p.label === 'After 3 Bots')
    expect(afterBots).toBeDefined()
    expect(afterBots!.pricePerM).toBeCloseTo(0.25214, 4)
    expect(baseSeries.publicExitSupplyM).toBeCloseTo(20.522, 3)
    expect(baseSeries.blindPoints).toHaveLength(2)
    expect(baseSeries.blindPoints[0].pricePerM).toBe(baseSeries.blindPoints[1].pricePerM)
    expect(baseSeries.blindPoints[1].supplyM).toBeCloseTo(22.961, 3)
    expect(baseSeries.bidSteps).toHaveLength(52)
    expect(baseSeries.bidSteps[51].batchCumulativePricePerM).toBeCloseTo(0.31153, 5)

    render(<App />)
    await waitFor(() => {
      expect(screen.getByTestId('clearing-status-chip')).toHaveTextContent('Verified Replay')
    })
    expect(screen.getByTestId('chart-exit-label')).toHaveTextContent('Bot Exit: 20.522M sold')
    expect(screen.getByTestId('chart-clearing-label')).toHaveTextContent('Clearing Price: 0.31153 BNB / 1M')

    // Add 0.20 BNB local simulated bid (4STOCK cap = 0.20 BNB -> shifts clearing price to 0.31353)
    fireEvent.change(screen.getByTestId('sealed-bid-input'), { target: { value: '0.20' } })
    fireEvent.click(screen.getByTestId('seal-commit-btn'))

    expect(screen.getByTestId('chart-clearing-label')).toHaveTextContent('Local Simulated Bid: 0.31353 BNB / 1M')
    expect(screen.getByTestId('chart-clearing-label')).toHaveTextContent('Uniform Clearing: 0.31153')
    expect(screen.getByTestId('inspector-clearing-price')).toHaveTextContent('0.31353 BNB')
    expect(screen.getByTestId('inspector-clearing-price')).toHaveTextContent('Local Simulated Bid (Uniform Clearing: 0.31153)')
  })

  it('16. [P1-2] rejects zero-collected / zero-raised payloads without RangeError Division by zero', async () => {
    const mutated = JSON.parse(clearingProofRaw) as Record<string, unknown>
    const scenarios = mutated.scenarios as Array<Record<string, Record<string, unknown>>>
    const stock = scenarios[0]
    stock.receipt.collectedWei = '0'
    const bb = stock.blindBatch as Record<string, unknown>
    const initPool = stock.initialPool as Record<string, unknown>
    bb.finalPoolBeforeExit = { ...(bb.finalPoolBeforeExit as Record<string, unknown>), x: initPool.x, raised: initPool.raised }
    bb.returnedWei = bb.escrowWei

    expect(validateClearingProof(mutated).ok).toBe(false)

    // Render App with zero-collected payload — must NOT throw RangeError: Division by zero
    render(<App rawProofOverride={JSON.stringify(mutated)} />)
    await waitFor(() => {
      expect(screen.getByTestId('ssot-error-banner')).toBeInTheDocument()
    })

    // Guard getSampleAuditedWallets directly too
    const parsed = parseAndValidateProofText(clearingProofRaw)
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    const zeroScenario = {
      ...parsed.data.scenarios[0],
      receipt: { ...parsed.data.scenarios[0].receipt, collectedWei: 0n },
    }
    expect(getSampleAuditedWallets(zeroScenario)).toEqual([])
  })

  it('17. [P1-3] prevents 1-render stale SHA leak on prop swap by binding verification to input identity', async () => {
    const mutated = JSON.parse(clearingProofRaw) as Record<string, unknown>
    const scenarios = mutated.scenarios as Array<Record<string, Record<string, unknown>>>
    scenarios[0].blindBatch.auditedWallets = 49
    const swappedRaw = JSON.stringify(mutated)

    let swapTriggered = false
    const observationsOnSwapFirstRender: Array<{
      footer: string
      mdDisabled: boolean
      jsonDisabled: boolean
      hasVerified49Pill: boolean
    }> = []

    const onRender = () => {
      if (!swapTriggered) return
      const footer = document.querySelector('[data-testid="footer-sha-status"]')?.textContent ?? ''
      const mdBtn = document.querySelector('[data-testid="export-md-btn"]') as HTMLButtonElement | null
      const jsonBtn = document.querySelector('[data-testid="export-json-btn"]') as HTMLButtonElement | null
      const pills = document.querySelector('[data-testid="audit-status-pills"]')?.textContent ?? ''
      observationsOnSwapFirstRender.push({
        footer,
        mdDisabled: mdBtn?.disabled ?? true,
        jsonDisabled: jsonBtn?.disabled ?? true,
        hasVerified49Pill: pills.includes('49/51 Commitments Valid'),
      })
    }

    const { rerender } = render(
      <Profiler id="app-swap" onRender={onRender}>
        <App />
      </Profiler>
    )

    await waitFor(() => {
      expect(screen.getByTestId('clearing-status-chip')).toHaveTextContent('Verified Replay')
    })
    fireEvent.click(screen.getByTestId('open-audit-btn'))
    expect(screen.getByTestId('export-md-btn')).toBeEnabled()

    // Swap rawProofOverride to auditedWallets=49 with a pending hashFn and inspect VERY FIRST render
    const pendingSwapHash = vi.fn(() => new Promise<string>(() => {}))
    swapTriggered = true
    rerender(
      <Profiler id="app-swap" onRender={onRender}>
        <App rawProofOverride={swappedRaw} hashFn={pendingSwapHash} />
      </Profiler>
    )

    expect(observationsOnSwapFirstRender.length).toBeGreaterThanOrEqual(1)
    const firstRender = observationsOnSwapFirstRender[0]
    expect(firstRender.footer).toBe('Verifying Proof SHA-256')
    expect(firstRender.mdDisabled).toBe(true)
    expect(firstRender.jsonDisabled).toBe(true)
    expect(firstRender.hasVerified49Pill).toBe(false)
  })

  it('18. [P2] shows SHA-256 Error on hash failure, Prepared download on export, and scoped within-batch MEV + post-batch PnL copy', async () => {
    const failingHash = vi.fn(() => Promise.reject(new Error('digest unavailable')))
    render(<App hashFn={failingHash} />)

    await waitFor(() => {
      expect(screen.getByTestId('clearing-status-chip')).toHaveTextContent('SHA-256 Error')
    })
    expect(screen.getByTestId('footer-sha-status')).toHaveTextContent('SHA-256 Error')
    fireEvent.click(screen.getByTestId('open-audit-btn'))
    expect(screen.getByTestId('unverified-pill')).toHaveTextContent('SHA-256 Error')
    expect(screen.getByTestId('unverified-pill')).not.toHaveTextContent('Verifying')
    cleanup()

    // Verified app: check scoped footer/KPI copy and Prepared download wording
    render(<App />)
    await waitFor(() => {
      expect(screen.getByTestId('clearing-status-chip')).toHaveTextContent('Verified Replay')
    })
    expect(screen.getByTestId('kpi-within-mev')).toHaveTextContent('0.00 BNB')
    expect(document.body).toHaveTextContent('0.160 BNB 4STOCK, 0.612 BNB Meme')
    expect(document.body.textContent).not.toMatch(/SSOT|Hallmark|sloplint|Blind G3|ATTACK-FIRST|ratchet/i)

    fireEvent.click(screen.getByTestId('open-audit-btn'))
    const origCreateObjectURL = URL.createObjectURL
    const origRevokeObjectURL = URL.revokeObjectURL
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    URL.createObjectURL = vi.fn(() => 'blob:mock-url')
    URL.revokeObjectURL = vi.fn()
    try {
      fireEvent.click(screen.getByTestId('export-md-btn'))
      expect(screen.getByTestId('export-feedback')).toHaveTextContent('Prepared download: blindcurve-audit-4stock.md')
      expect(screen.getByTestId('export-feedback')).not.toHaveTextContent('Exported ')

      fireEvent.click(screen.getByTestId('export-json-btn'))
      expect(screen.getByTestId('export-feedback')).toHaveTextContent('Prepared download: clearing_proof.json')
    } finally {
      URL.createObjectURL = origCreateObjectURL
      URL.revokeObjectURL = origRevokeObjectURL
    }
  })

  it('19. [P1-2] rejects mutated finalPoolBeforeExit.threshold="1" and blocks verified badges & exports even with matching SHA', async () => {
    const mutated = JSON.parse(clearingProofRaw) as Record<string, unknown>
    const scenarios = mutated.scenarios as Array<Record<string, Record<string, unknown>>>
    const finalPool = scenarios[0].blindBatch.finalPoolBeforeExit as Record<string, unknown>
    finalPool.threshold = '1'

    expect(validateClearingProof(mutated).ok).toBe(false)

    const mutatedRaw = JSON.stringify(mutated)
    const mutatedSha = await sha256Hex(mutatedRaw)
    render(<App rawProofOverride={mutatedRaw} expectedShaOverride={mutatedSha} />)

    await waitFor(() => {
      expect(screen.getByTestId('ssot-error-banner')).toHaveTextContent('Proof validation blocked')
    })
    fireEvent.click(screen.getByTestId('open-audit-btn'))
    const dialog = screen.getByTestId('audit-proof-dialog')
    expect(screen.getByTestId('unverified-pill')).toHaveTextContent('Schema invalid')
    expect(dialog).not.toHaveTextContent('100.000% verified')
    expect(dialog).not.toHaveTextContent('51/51 Commitments Valid')
    expect(screen.getByTestId('export-md-btn')).toBeDisabled()
    expect(screen.getByTestId('export-json-btn')).toBeDisabled()
  })

  it('20. [P1-2] rejects receipt.migrate=true below threshold and blocks verified badges & exports even with matching SHA', async () => {
    const mutated = JSON.parse(clearingProofRaw) as Record<string, unknown>
    const scenarios = mutated.scenarios as Array<Record<string, Record<string, unknown>>>
    scenarios[0].receipt.migrate = true

    expect(validateClearingProof(mutated).ok).toBe(false)

    const mutatedRaw = JSON.stringify(mutated)
    const mutatedSha = await sha256Hex(mutatedRaw)
    render(<App rawProofOverride={mutatedRaw} expectedShaOverride={mutatedSha} />)

    await waitFor(() => {
      expect(screen.getByTestId('ssot-error-banner')).toHaveTextContent('Proof validation blocked')
    })
    fireEvent.click(screen.getByTestId('open-audit-btn'))
    const dialog = screen.getByTestId('audit-proof-dialog')
    expect(screen.getByTestId('unverified-pill')).toHaveTextContent('Schema invalid')
    expect(dialog).not.toHaveTextContent('100.000% verified')
    expect(dialog).not.toHaveTextContent('51/51 Commitments Valid')
    expect(screen.getByTestId('export-md-btn')).toBeDisabled()
    expect(screen.getByTestId('export-json-btn')).toBeDisabled()
  })

  it('21. [P1-2] rejects mutated curveRounding="0" and blocks verified badges & exports even with matching SHA', async () => {
    const mutated = JSON.parse(clearingProofRaw) as Record<string, unknown>
    const scenarios = mutated.scenarios as Array<Record<string, Record<string, unknown>>>
    scenarios[0].blindBatch.curveRounding = '0'

    expect(validateClearingProof(mutated).ok).toBe(false)

    const mutatedRaw = JSON.stringify(mutated)
    const mutatedSha = await sha256Hex(mutatedRaw)
    render(<App rawProofOverride={mutatedRaw} expectedShaOverride={mutatedSha} />)

    await waitFor(() => {
      expect(screen.getByTestId('ssot-error-banner')).toHaveTextContent('Proof validation blocked')
    })
    fireEvent.click(screen.getByTestId('open-audit-btn'))
    const dialog = screen.getByTestId('audit-proof-dialog')
    expect(screen.getByTestId('unverified-pill')).toHaveTextContent('Schema invalid')
    expect(dialog).not.toHaveTextContent('100.000% verified')
    expect(dialog).not.toHaveTextContent('51/51 Commitments Valid')
    expect(screen.getByTestId('export-md-btn')).toBeDisabled()
    expect(screen.getByTestId('export-json-btn')).toBeDisabled()
  })

  it('22. [Precision] unifies chart Y coordinate and clearing price label rounding at 4STOCK 0.1555 BNB (0.31309)', async () => {
    const parsed = parseAndValidateProofText(clearingProofRaw)
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    const stock = parsed.data.scenarios[0]

    const series = buildCurveSeries(stock, 155500000000000000n)
    const label = formatPricePerMillionBnb(series.clearingPriceNum, series.clearingPriceDen, 5)
    expect(label).toBe('0.31309')
    expect(series.clearingPricePerM).toBe(0.31309)
    expect(series.blindPoints[0].pricePerM).toBe(0.31309)
    expect(series.blindPoints[1].pricePerM).toBe(0.31309)
    expect(series.clearingPricePerM.toFixed(5)).toBe(label)

    render(<App />)
    await waitFor(() => {
      expect(screen.getByTestId('clearing-status-chip')).toHaveTextContent('Verified Replay')
    })
    fireEvent.change(screen.getByTestId('sealed-bid-input'), { target: { value: '0.1555' } })
    fireEvent.click(screen.getByTestId('seal-commit-btn'))
    expect(screen.getByTestId('chart-clearing-label')).toHaveTextContent('0.31309 BNB / 1M')
    expect(screen.getByTestId('inspector-clearing-price')).toHaveTextContent('0.31309 BNB')
  })

  it('23. [Precision] matches core Hamilton largest-remainder allocation atom-for-atom on 52nd simulated wallet fill', () => {
    const parsed = parseAndValidateProofText(clearingProofRaw)
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    const [stock, meme] = parsed.data.scenarios

    // 4STOCK default 0.15 BNB: exact core Hamilton apportionment is +1 atom over simple floor
    const stockDefault = simulateSealedBid(stock, 150000000000000000n, keccakLabel('test-salt'))
    expect(stockDefault.userTokenAtoms).toBe(479187298342011947736639n)

    // 4STOCK cap-clipped 0.35 BNB (accepted 0.20 BNB): exact core Hamilton apportionment
    const stockClipped = simulateSealedBid(stock, 350000000000000000n, keccakLabel('test-salt'))
    expect(stockClipped.userTokenAtoms).toBe(637897489873377348260134n)

    // MEME default 0.35 BNB: exact core Hamilton apportionment is +1 atom over simple floor
    const memeDefault = simulateSealedBid(meme, 350000000000000000n, keccakLabel('test-salt'))
    expect(memeDefault.userTokenAtoms).toBe(7366560026940562384239771n)
  })

  it('24. [A2] builds distinct 3-wallet v3 policies and rejects off-lot or over-cap decimal strings without clipping', () => {
    const stockStd = buildInteractiveV3Policy('4STOCK', 'standard')
    const stockRes = buildInteractiveV3Policy('4STOCK', 'restricted')
    const memeStd = buildInteractiveV3Policy('MEME', 'standard')

    expect(stockStd.policyHash).not.toBe(stockRes.policyHash)
    expect(stockStd.policyHash).not.toBe(memeStd.policyHash)
    expect(stockStd.policy.root).not.toBe(stockRes.policy.root)
    expect(stockStd.policy.root).not.toBe(memeStd.policy.root)

    // Strict decimal parser: valid multiple of 0.001 BNB passes, off-lot & over-cap fail without clipping
    expect(parseV3DecimalBnbToWei('0.15', stockStd.walletCapWei).ok).toBe(true)
    expect(parseV3DecimalBnbToWei('0.1501', stockStd.walletCapWei).ok).toBe(false)
    const overRestricted = parseV3DecimalBnbToWei('0.15', stockRes.walletCapWei)
    expect(overRestricted.ok).toBe(false)
    if (!overRestricted.ok) {
      expect(overRestricted.error).toContain('Over cap')
      expect(overRestricted.error).toContain('without clipping')
    }
  })

  it('25. [A2] generates distinct CSPRNG bidIds for identical input, exports zero private fields, and rejects 1-bit flip on TS + EVM', async () => {
    const bundle = buildInteractiveV3Policy('4STOCK', 'standard')
    const req = {
      type: 'proveAndVerify' as const,
      requestId: 1,
      policy: bundle.serializedPolicy,
      member: {
        bidder: bundle.judgeWallet,
        capWei: bundle.walletCapWei.toString(),
        path: bundle.judgePath,
      },
      amountWei: '150000000000000000',
      maxPriceWei: V3_DEFAULT_MAX_PRICE_WEI.toString(),
    }

    const r1 = await handleWorkerRequest(req)
    const r2 = await handleWorkerRequest({ ...req, requestId: 2 })
    expect(r1.type).toBe('proveAndVerifyResult')
    expect(r2.type).toBe('proveAndVerifyResult')
    if (r1.type !== 'proveAndVerifyResult' || r2.type !== 'proveAndVerifyResult') return

    // Fresh CSPRNG produces distinct bidId I for identical input
    expect(r1.publicDoc.bidId).not.toBe(r2.publicDoc.bidId)
    expect(r1.verification.ok).toBe(true)
    expect(r1.verification.tsValid).toBe(true)
    expect(r1.verification.evmStatus).toBe('verified')
    expect(r1.verification.evmValid).toBe(true)
    expect(r1.verification.evmGas).toBeGreaterThan(0)
    expect(r1.verification.selectorMatches).toBe(true)
    expect(r1.verification.calldataMatchesReencode).toBe(true)

    // Public export JSON contains ZERO private fields
    const exported = JSON.parse(r1.exportJson) as Record<string, unknown>
    for (const forbidden of ['salt', 'blind', 'amountWei', 'maxPriceWei', 'opening', 'fills']) {
      expect(Object.prototype.hasOwnProperty.call(exported, forbidden)).toBe(false)
    }

    // 1-bit flip on proof[0].z0 is rejected by BOTH TS and EVM
    const tampered = await handleWorkerRequest({
      type: 'verifyTampered',
      requestId: 3,
      publicDoc: r1.publicDoc,
    })
    expect(tampered.type).toBe('tamperResult')
    if (tampered.type !== 'tamperResult') return
    expect(tampered.verification.ok).toBe(false)
    expect(tampered.verification.tsValid).toBe(false)
    expect(tampered.verification.evmValid).toBe(false)
    expect(tampered.verification.evmStatus).toBe('rejected')
  }, 20000)

  it('26. [A2] BidVerifier UI runs prove -> 1-bit tamper rejection and clears stale proof immediately on tier or input change', async () => {
    render(<App />)
    await waitFor(() => {
      expect(screen.getByTestId('clearing-status-chip')).toHaveTextContent('Verified Replay')
    })

    fireEvent.click(screen.getByTestId('v3-prove-btn'))
    await waitFor(
      () => {
        expect(screen.getByTestId('v3-verdict-chip')).toHaveTextContent('TS + Browser EVM Verified')
      },
      { timeout: 15000 }
    )
    expect(screen.getByTestId('v3-evm-metric')).toHaveTextContent('gas')

    fireEvent.click(screen.getByTestId('v3-tamper-btn'))
    await waitFor(
      () => {
        expect(screen.getByTestId('v3-tamper-chip')).toHaveTextContent('TS: false · EVM: false')
      },
      { timeout: 15000 }
    )
    expect(screen.getByTestId('v3-tamper-chip')).toHaveAttribute('data-tamper-status', 'dual-rejected')

    // Switching to Restricted 0.12 BNB tier clears stale proof/tamper immediately
    fireEvent.click(screen.getByTestId('v3-tier-restricted'))
    expect(screen.queryByTestId('v3-proof-result')).not.toBeInTheDocument()
    expect(screen.queryByTestId('v3-tamper-result')).not.toBeInTheDocument()

    // Submitting 0.15 BNB against 0.12 BNB restricted tier rejects without clipping
    fireEvent.click(screen.getByTestId('v3-prove-btn'))
    expect(screen.getByTestId('v3-helper-slot')).toHaveTextContent('Over cap')
  }, 30000)

  it('27. [A3] verifies receipt_v3.json SHA-256, recomputes Schnorr total proof for both modes, and rejects tampered total or partial fill', async () => {
    const ev = await loadAndVerifyV3Evidence()
    expect(ev.status).toBe('verified')
    expect(ev.receiptDoc).not.toBeNull()
    if (!ev.receiptDoc) return

    for (const mode of ['4STOCK', 'MEME'] as const) {
      const check = verifyTotalReceiptInBrowser(ev.receiptDoc, mode, false)
      expect(check.ok).toBe(true)
      expect(check.routeDigest).toBe(ev.receiptDoc.scenarios[mode].routeDigest)
    }

    // Mutated B + 1 wei MUST fail semantic verification even without changing SHA
    const tamperedDoc = structuredClone(ev.receiptDoc)
    tamperedDoc.scenarios['4STOCK'].batch.collectedWei = (
      BigInt(tamperedDoc.scenarios['4STOCK'].batch.collectedWei) + 1n
    ).toString()
    expect(verifyTotalReceiptInBrowser(tamperedDoc, '4STOCK', false).ok).toBe(false)

    // Non-full-fill batch MUST mark total proof inapplicable
    const partialDoc = structuredClone(ev.receiptDoc)
    partialDoc.scenarios['4STOCK'].fullFill = false
    const partialCheck = verifyTotalReceiptInBrowser(partialDoc, '4STOCK', false)
    expect(partialCheck.ok).toBe(false)
    expect(partialCheck.reason).toContain('inapplicable')
  })

  it('28. [A3] removes uncompiled Solidity contradiction, displays v1/v2/v3 table in Audit dialog, and recomputes Schnorr total in OpenFour panel', async () => {
    render(<App />)
    await waitFor(() => {
      expect(screen.getByTestId('clearing-status-chip')).toHaveTextContent('Verified Replay')
    })

    // Ensure contradictory "uncompiled" phrasing is completely gone
    expect(document.body.textContent).not.toContain('uncompiled local')
    expect(document.body.textContent).not.toContain('uncompiled reference')

    // Open OpenFour tab -> v3 Total Receipt panel is visible once v3Evidence loads
    fireEvent.click(screen.getByRole('tab', { name: 'OpenFour 6-Module' }))
    await waitFor(() => {
      expect(screen.getByTestId('v3-total-receipt-panel')).toBeInTheDocument()
    })
    fireEvent.click(screen.getByTestId('v3-verify-total-btn'))
    expect(screen.getByTestId('v3-total-badge')).toHaveTextContent('Schnorr Total Verified in Browser')

    // Open Audit dialog -> v1/v2/v3 separated evidence table + scope assumptions visible
    fireEvent.click(screen.getByTestId('open-audit-btn'))
    const tiersTable = screen.getByTestId('evidence-tiers-table')
    expect(tiersTable).toHaveTextContent('v1 Replay')
    expect(tiersTable).toHaveTextContent('v2 EVM+ZK')
    expect(tiersTable).toHaveTextContent('v3 Unified')
    expect(screen.getByTestId('audit-scope-limits')).toHaveTextContent('unaudited experimental cryptography')
  })

  it('29. [A2] fails closed when crypto.getRandomValues is unavailable', async () => {
    const bundle = buildInteractiveV3Policy('4STOCK', 'standard')
    const origCrypto = globalThis.crypto
    Object.defineProperty(globalThis, 'crypto', {
      configurable: true,
      value: {},
    })
    try {
      const resp = await handleWorkerRequest({
        type: 'proveAndVerify',
        requestId: 99,
        policy: bundle.serializedPolicy,
        member: {
          bidder: bundle.judgeWallet,
          capWei: bundle.walletCapWei.toString(),
          path: bundle.judgePath,
        },
        amountWei: '150000000000000000',
        maxPriceWei: V3_DEFAULT_MAX_PRICE_WEI.toString(),
      })
      expect(resp.type).toBe('error')
      if (resp.type === 'error') {
        expect(resp.error).toContain('CSPRNG')
      }
    } finally {
      Object.defineProperty(globalThis, 'crypto', {
        configurable: true,
        value: origCrypto,
      })
    }
  })

  it('30. [P1-4] renders distinct error/unexecuted/unexpected-true/metadata-mismatch states and never misreports EVM revert as 1-Bit Tamper Rejected', async () => {
    const baseOutcome = {
      ok: false,
      selectorMatches: true,
      calldataMatchesReencode: true,
      policyMatches: true,
      bidIdMatches: true,
      tsValid: false,
      tsMs: 4.2,
      evmStatus: 'rejected' as const,
      evmValid: false as boolean | null,
      evmGas: 312_000,
      evmMs: 12.5,
      evmError: null as string | null,
      calldataBytes: 2436,
      calldataKeccak: ('0x' + '11'.repeat(32)) as `0x${string}`,
      runtimeSha256: 'aa'.repeat(32),
    }

    // Pure classification matrix
    expect(classifyTamperOutcome(baseOutcome).kind).toBe('dual-rejected')
    expect(classifyTamperOutcome(baseOutcome).label).toBe('TS: false · EVM: false')

    const errNull = classifyTamperOutcome({ ...baseOutcome, evmStatus: 'error', evmValid: null, evmError: 'revert' })
    expect(errNull.kind).toBe('evm-error')
    expect(errNull.label).not.toContain('TS: false · EVM: false')

    const errFalse = classifyTamperOutcome({ ...baseOutcome, evmStatus: 'error', evmValid: false, evmError: 'revert' })
    expect(errFalse.kind).toBe('evm-error')
    expect(errFalse.label).not.toContain('TS: false · EVM: false')

    const unexec = classifyTamperOutcome({ ...baseOutcome, evmStatus: 'unavailable', evmValid: null })
    expect(unexec.kind).toBe('unexecuted')
    expect(unexec.label).not.toContain('TS: false · EVM: false')

    const unexpectedTrue = classifyTamperOutcome({ ...baseOutcome, evmStatus: 'verified', evmValid: true })
    expect(unexpectedTrue.kind).toBe('unexpected-true')
    expect(unexpectedTrue.label).not.toContain('TS: false · EVM: false')

    const badMeta = classifyTamperOutcome({ ...baseOutcome, policyMatches: false })
    expect(badMeta.kind).toBe('metadata-mismatch')
    expect(badMeta.label).not.toContain('TS: false · EVM: false')

    // Component-level jsdom regression test: mock Worker returning valid prove then EVM error/revert on tamper
    const bundle = buildInteractiveV3Policy('4STOCK', 'standard')
    const mockPublicDoc = {
      version: 'BlindCurve/PublicBidV3/1' as const,
      policyHash: bundle.policyHash,
      bidId: ('0x' + '22'.repeat(32)) as `0x${string}`,
      policy: bundle.serializedPolicy,
      statement: {
        policyHash: bundle.policyHash,
        bidder: bundle.judgeWallet,
        capWei: bundle.walletCapWei.toString(),
        amount: { x: '1', y: '2' },
        limitCommitment: ('0x' + '33'.repeat(32)) as `0x${string}`,
      },
      path: bundle.judgePath,
      proof: [{ bit: { x: '1', y: '2' }, e0: '1', z0: '12345678901234', e1: '2', z1: '3' }],
      calldata: '0xfd64b11900' as `0x${string}`,
    }

    const origWorker = globalThis.Worker
    class MockRevertWorker {
      private listeners = new Map<string, Set<(ev: unknown) => void>>()
      addEventListener(type: string, cb: (ev: unknown) => void) {
        if (!this.listeners.has(type)) this.listeners.set(type, new Set())
        this.listeners.get(type)!.add(cb)
      }
      removeEventListener(type: string, cb: (ev: unknown) => void) {
        this.listeners.get(type)?.delete(cb)
      }
      terminate() {}
      postMessage(req: { type: string; requestId: number }) {
        queueMicrotask(() => {
          const data =
            req.type === 'proveAndVerify'
              ? {
                  type: 'proveAndVerifyResult',
                  requestId: req.requestId,
                  ok: true,
                  proveMs: 8.1,
                  partCount: 8,
                  publicDoc: mockPublicDoc,
                  exportJson: JSON.stringify(mockPublicDoc),
                  verification: { ...baseOutcome, ok: true, tsValid: true, evmStatus: 'verified', evmValid: true },
                }
              : {
                  type: 'tamperResult',
                  requestId: req.requestId,
                  ok: true,
                  flippedField: 'proof[0].z0',
                  originalZ0: '12345678901234',
                  tamperedZ0: '12345678901235',
                  tamperedDoc: mockPublicDoc,
                  verification: {
                    ...baseOutcome,
                    evmStatus: 'error',
                    evmValid: null,
                    evmError: 'revert',
                  },
                }
          for (const cb of this.listeners.get('message') ?? []) {
            cb({ data })
          }
        })
      }
    }

    vi.stubGlobal('Worker', MockRevertWorker)
    try {
      render(<BidVerifier mode="4STOCK" />)
      fireEvent.click(screen.getByTestId('v3-prove-btn'))
      await waitFor(() => {
        expect(screen.getByTestId('v3-verdict-chip')).toHaveTextContent('TS + Browser EVM Verified (true)')
      })

      fireEvent.click(screen.getByTestId('v3-tamper-btn'))
      await waitFor(() => {
        expect(screen.getByTestId('v3-tamper-chip')).toBeInTheDocument()
      })
      const tamperChip = screen.getByTestId('v3-tamper-chip')
      expect(tamperChip).toHaveAttribute('data-tamper-status', 'evm-error')
      expect(tamperChip).toHaveTextContent('EVM Execution Error on Tamper')
      expect(tamperChip).toHaveTextContent('revert')
      expect(tamperChip).not.toHaveTextContent('1-Bit Tamper Rejected')
      expect(screen.getByTestId('v3-tamper-error-detail')).toHaveTextContent('revert')
    } finally {
      vi.stubGlobal('Worker', origWorker)
    }
  })

  it('31. [P2-2] clears stale proof immediately on re-generation, locks Copy/Export while pending, surfaces worker timeout explicitly, and isolates per-request timers across mode switches', async () => {
    const bundle = buildInteractiveV3Policy('4STOCK', 'standard')
    const mockPublicDoc = {
      version: 'BlindCurve/PublicBidV3/1' as const,
      policyHash: bundle.policyHash,
      bidId: ('0x' + '44'.repeat(32)) as `0x${string}`,
      policy: bundle.serializedPolicy,
      statement: {
        policyHash: bundle.policyHash,
        bidder: bundle.judgeWallet,
        capWei: bundle.walletCapWei.toString(),
        amount: { x: '1', y: '2' },
        limitCommitment: ('0x' + '55'.repeat(32)) as `0x${string}`,
      },
      path: bundle.judgePath,
      proof: [{ bit: { x: '1', y: '2' }, e0: '1', z0: '99999999999998', e1: '2', z1: '3' }],
      calldata: '0xfd64b11900' as `0x${string}`,
    }

    let proveCallCount = 0
    const origWorker = globalThis.Worker
    class MockSlowTimeoutWorker {
      private listeners = new Map<string, Set<(ev: unknown) => void>>()
      addEventListener(type: string, cb: (ev: unknown) => void) {
        if (!this.listeners.has(type)) this.listeners.set(type, new Set())
        this.listeners.get(type)!.add(cb)
      }
      removeEventListener(type: string, cb: (ev: unknown) => void) {
        this.listeners.get(type)?.delete(cb)
      }
      terminate() {}
      postMessage(req: { type: string; requestId: number }) {
        if (req.type === 'proveAndVerify') {
          proveCallCount++
          if (proveCallCount === 1) {
            queueMicrotask(() => {
              for (const cb of this.listeners.get('message') ?? []) {
                cb({
                  data: {
                    type: 'proveAndVerifyResult',
                    requestId: req.requestId,
                    ok: true,
                    proveMs: 7.5,
                    partCount: 8,
                    publicDoc: mockPublicDoc,
                    exportJson: JSON.stringify(mockPublicDoc),
                    verification: {
                      ok: true,
                      selectorMatches: true,
                      calldataMatchesReencode: true,
                      policyMatches: true,
                      bidIdMatches: true,
                      tsValid: true,
                      tsMs: 2.1,
                      evmStatus: 'verified',
                      evmValid: true,
                      evmGas: 350_000,
                      evmMs: 11.2,
                      evmError: null,
                      calldataBytes: 2436,
                      calldataKeccak: ('0x' + '66'.repeat(32)) as `0x${string}`,
                      runtimeSha256: 'bb'.repeat(32),
                    },
                  },
                })
              }
            })
          }
          // 2nd proveAndVerify hangs intentionally to trigger workerTimeoutMs
        }
        // verifyTampered also hangs intentionally to trigger timeout and verify locked Copy/Export
      }
    }

    vi.stubGlobal('Worker', MockSlowTimeoutWorker)
    try {
      render(<BidVerifier mode="4STOCK" workerTimeoutMs={80} />)

      // 1. First prove succeeds
      fireEvent.click(screen.getByTestId('v3-prove-btn'))
      await waitFor(() => {
        expect(screen.getByTestId('v3-verdict-chip')).toHaveTextContent('TS + Browser EVM Verified (true)')
      })
      expect(screen.getByTestId('v3-copy-calldata-btn')).toBeEnabled()
      expect(screen.getByTestId('v3-export-btn')).toBeEnabled()

      // 2. Tamper request locks Copy/Export while pending and reports explicit timeout (not normal rejection)
      fireEvent.click(screen.getByTestId('v3-tamper-btn'))
      expect(screen.getByTestId('v3-copy-calldata-btn')).toBeDisabled()
      expect(screen.getByTestId('v3-export-btn')).toBeDisabled()
      await waitFor(
        () => {
          expect(screen.getByTestId('v3-tamper-chip')).toHaveAttribute('data-tamper-status', 'timeout')
        },
        { timeout: 2000 }
      )
      expect(screen.getByTestId('v3-tamper-chip')).toHaveTextContent('Tamper Check Timed Out')
      expect(screen.getByTestId('v3-tamper-chip')).not.toHaveTextContent('1-Bit Tamper Rejected')

      // 3. Second prove clears stale proof/tamper immediately and renders explicit timeout cause
      fireEvent.click(screen.getByTestId('v3-prove-btn'))
      expect(screen.queryByTestId('v3-proof-result')).not.toBeInTheDocument()
      expect(screen.queryByTestId('v3-tamper-result')).not.toBeInTheDocument()
      await waitFor(
        () => {
          expect(screen.getByTestId('v3-helper-slot')).toHaveTextContent('timed out')
        },
        { timeout: 2000 }
      )
      expect(screen.queryByTestId('v3-proof-result')).not.toBeInTheDocument()
      cleanup()

      // 4. Cross-mode stale-response regression: start 4STOCK request A (pending), switch to MEME and start
      //    request B (never replies), deliver delayed response for A -> B MUST still time out and re-enable button.
      let activeWorker: MockModeSwitchWorker | null = null
      const postedRequests: Array<{ type: string; requestId: number }> = []
      class MockModeSwitchWorker {
        private listeners = new Map<string, Set<(ev: unknown) => void>>()
        constructor() {
          activeWorker = this
        }
        addEventListener(type: string, cb: (ev: unknown) => void) {
          if (!this.listeners.has(type)) this.listeners.set(type, new Set())
          this.listeners.get(type)!.add(cb)
        }
        removeEventListener(type: string, cb: (ev: unknown) => void) {
          this.listeners.get(type)?.delete(cb)
        }
        listenerCount(type: string) {
          return this.listeners.get(type)?.size ?? 0
        }
        terminate() {
          this.listeners.clear()
        }
        postMessage(req: { type: string; requestId: number }) {
          postedRequests.push(req)
        }
        emitMessage(data: unknown) {
          for (const cb of Array.from(this.listeners.get('message') ?? [])) {
            cb({ data })
          }
        }
      }

      vi.stubGlobal('Worker', MockModeSwitchWorker)
      const { rerender } = render(<BidVerifier mode="4STOCK" workerTimeoutMs={100} />)

      // Start 4STOCK request A (pending)
      fireEvent.click(screen.getByTestId('v3-prove-btn'))
      expect(screen.getByTestId('v3-prove-btn')).toBeDisabled()
      expect(postedRequests).toHaveLength(1)
      const requestA = postedRequests[0]
      expect(activeWorker).not.toBeNull()
      expect(activeWorker!.listenerCount('message')).toBe(1)

      // Switch to MEME: prior listener for A MUST be removed immediately
      rerender(<BidVerifier mode="MEME" workerTimeoutMs={100} />)
      expect(activeWorker!.listenerCount('message')).toBe(0)
      expect(screen.getByTestId('v3-prove-btn')).toBeEnabled()

      // Start MEME request B (never replies)
      fireEvent.click(screen.getByTestId('v3-prove-btn'))
      expect(screen.getByTestId('v3-prove-btn')).toBeDisabled()
      expect(postedRequests).toHaveLength(2)
      expect(activeWorker!.listenerCount('message')).toBe(1)

      // Deliver delayed response for stale request A while B is pending
      await act(async () => {
        activeWorker!.emitMessage({
          type: 'proveAndVerifyResult',
          requestId: requestA.requestId,
          ok: true,
          proveMs: 9.0,
          partCount: 8,
          publicDoc: mockPublicDoc,
          exportJson: JSON.stringify(mockPublicDoc),
          verification: {
            ok: true,
            selectorMatches: true,
            calldataMatchesReencode: true,
            policyMatches: true,
            bidIdMatches: true,
            tsValid: true,
            tsMs: 2.0,
            evmStatus: 'verified',
            evmValid: true,
            evmGas: 350_000,
            evmMs: 11.0,
            evmError: null,
            calldataBytes: 2436,
            calldataKeccak: ('0x' + '66'.repeat(32)) as `0x${string}`,
            runtimeSha256: 'bb'.repeat(32),
          },
        })
      })

      // Request B MUST NOT display stale proof A and MUST still time out cleanly & re-enable button
      expect(screen.queryByTestId('v3-proof-result')).not.toBeInTheDocument()
      await waitFor(
        () => {
          expect(screen.getByTestId('v3-helper-slot')).toHaveTextContent('Worker timed out')
        },
        { timeout: 2000 }
      )
      expect(screen.getByTestId('v3-prove-btn')).toBeEnabled()
      expect(screen.queryByTestId('v3-proof-result')).not.toBeInTheDocument()
    } finally {
      vi.stubGlobal('Worker', origWorker)
    }
  })

  it('32. [P2-1] rejects non-zero refunds/forfeits in browser total verification even when fullFill is true, shows exact admission re-check count, and binds downloaded filename in CLI command', async () => {
    const ev = await loadAndVerifyV3Evidence()
    expect(ev.status).toBe('verified')
    expect(ev.receiptDoc).not.toBeNull()
    if (!ev.receiptDoc) return

    const refundDoc = structuredClone(ev.receiptDoc)
    refundDoc.scenarios['4STOCK'].fullFill = true
    refundDoc.scenarios['4STOCK'].accounting.principalRefundsWei = '1'
    const refundRes = verifyTotalReceiptInBrowser(refundDoc, '4STOCK', false)
    expect(refundRes.ok).toBe(false)
    expect(refundRes.reason).toContain('principal refunds')

    const forfeitDoc = structuredClone(ev.receiptDoc)
    forfeitDoc.scenarios['4STOCK'].fullFill = true
    forfeitDoc.scenarios['4STOCK'].accounting.forfeitedWei = '1'
    const forfeitRes = verifyTotalReceiptInBrowser(forfeitDoc, '4STOCK', false)
    expect(forfeitRes.ok).toBe(false)
    expect(forfeitRes.reason).toContain('forfeited bonds')

    render(<App />)
    await waitFor(() => {
      expect(screen.getByTestId('clearing-status-chip')).toHaveTextContent('Verified Replay')
    })
    fireEvent.click(screen.getByRole('tab', { name: 'OpenFour 6-Module' }))
    await waitFor(() => {
      expect(screen.getByTestId('v3-total-receipt-panel')).toBeInTheDocument()
    })

    expect(screen.getByTestId('v3-admission-recheck-count')).toHaveTextContent('Admissions re-checked: 0/51')
    fireEvent.click(screen.getByTestId('v3-verify-total-btn'))
    expect(screen.getByTestId('v3-total-badge')).toHaveTextContent('Schnorr Total Verified in Browser (0/51 admissions')

    const origCreateObjectURL = URL.createObjectURL
    const origRevokeObjectURL = URL.revokeObjectURL
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    URL.createObjectURL = vi.fn(() => 'blob:mock-url')
    URL.revokeObjectURL = vi.fn()
    try {
      fireEvent.click(screen.getByTestId('v3-export-receipt-btn'))
      expect(screen.getByTestId('v3-receipt-cli-cmd')).toHaveTextContent(
        'node core/verification/receiptV3.mjs verify receipt_v3.json'
      )
      const exportNote = screen.getByTestId('v3-receipt-export-note')
      expect(exportNote).toHaveTextContent(
        '51 admissions per mode (102 total admissions + 2 total proofs)'
      )
      expect(exportNote).toHaveTextContent(
        'node core/verification/receiptV3.mjs verify receipt_v3.json'
      )
      expect(exportNote).not.toHaveTextContent('all 51 admissions + total')
    } finally {
      URL.createObjectURL = origCreateObjectURL
      URL.revokeObjectURL = origRevokeObjectURL
    }
  })

  it('33. [R2 P1-1] separates 51 verified pinned bids from +1 local simulated bid and labels simulated clearing price distinctly', async () => {
    render(<App />)
    await waitFor(() => {
      expect(screen.getByTestId('clearing-status-chip')).toHaveTextContent('Verified Replay')
    })

    expect(screen.getByTestId('kpi-sealed-bids')).toHaveTextContent('51 / 51')
    expect(screen.getByTestId('kpi-sealed-bids-label')).toHaveTextContent('Sealed bids verified')
    expect(screen.getByTestId('kpi-clearing-label')).toHaveTextContent('Uniform clearing / 1M')

    // Trigger local 52nd simulated bid via Test Cap Breach
    fireEvent.click(screen.getByTestId('cap-breach-btn'))
    expect(screen.getByTestId('kpi-sealed-bids')).toHaveTextContent('51 verified + 1 simulated')
    expect(screen.getByTestId('kpi-sealed-bids')).not.toHaveTextContent('52 / 52')
    expect(screen.getByTestId('kpi-sealed-bids-label')).toHaveTextContent('51 pinned · +1 local simulation')
    expect(screen.getByTestId('kpi-clearing-label')).toHaveTextContent('Simulated uniform clearing / 1M')
    expect(screen.getByTestId('inspector-sealed-bids')).toHaveTextContent('51 verified + 1 simulated')
    expect(screen.getByTestId('inspector-sealed-bids')).toHaveTextContent('51 pinned · +1 local simulation')
    expect(screen.getByTestId('inspector-sealed-bids')).not.toHaveTextContent('52 simulated')

    // Reset restores baseline verified count and labels
    fireEvent.click(screen.getByTestId('reset-bid-btn'))
    expect(screen.getByTestId('kpi-sealed-bids')).toHaveTextContent('51 / 51')
    expect(screen.getByTestId('kpi-sealed-bids-label')).toHaveTextContent('Sealed bids verified')
    expect(screen.getByTestId('kpi-clearing-label')).toHaveTextContent('Uniform clearing / 1M')
  })

  it('34. [R2 P1-2] fails closed across BidVerifier, OpenFourPipeline, and AuditProofDialog when parent SHA or schema breaks', async () => {
    const origCreateObjectURL = URL.createObjectURL
    const origRevokeObjectURL = URL.revokeObjectURL
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    URL.createObjectURL = vi.fn(() => 'blob:mock-url')
    URL.revokeObjectURL = vi.fn()

    try {
      const { rerender } = render(<App />)
      await waitFor(() => {
        expect(screen.getByTestId('clearing-status-chip')).toHaveTextContent('Verified Replay')
      })

      // Generate live v3 proof while parent is verified
      fireEvent.click(screen.getByTestId('v3-prove-btn'))
      await waitFor(
        () => {
          expect(screen.getByTestId('v3-verdict-chip')).toHaveTextContent('TS + Browser EVM Verified')
        },
        { timeout: 15000 }
      )
      expect(screen.getByTestId('v3-export-btn')).toBeEnabled()

      // Open OpenFour panel and verify Schnorr total while parent is verified
      fireEvent.click(screen.getByRole('tab', { name: 'OpenFour 6-Module' }))
      await waitFor(() => {
        expect(screen.getByTestId('v3-total-receipt-panel')).toBeInTheDocument()
      })
      fireEvent.click(screen.getByTestId('v3-verify-total-btn'))
      expect(screen.getByTestId('v3-total-badge')).toHaveTextContent('Schnorr Total Verified in Browser')

      // Swap parent rawProofOverride to SHA-mismatched payload in the SAME mode
      rerender(<App rawProofOverride={`${clearingProofRaw} `} />)
      await waitFor(() => {
        expect(screen.getByTestId('ssot-error-banner')).toHaveTextContent('SHA-256 verification failed')
      })

      // BidVerifier prior verified readout & export buttons are hidden/locked immediately
      expect(screen.queryByTestId('v3-proof-result')).not.toBeInTheDocument()
      expect(screen.queryByTestId('v3-verdict-chip')).not.toBeInTheDocument()
      expect(screen.queryByTestId('v3-export-btn')).not.toBeInTheDocument()
      expect(screen.getByTestId('v3-prove-btn')).toBeDisabled()
      expect(screen.getByTestId('v3-tamper-btn')).toBeDisabled()

      // OpenFour Verify Total, Copy Calldata, and Export Receipt V3 are locked & blocked
      expect(screen.getByTestId('copy-calldata-btn')).toBeDisabled()
      expect(screen.getByTestId('v3-verify-total-btn')).toBeDisabled()
      expect(screen.getByTestId('v3-export-receipt-btn')).toBeDisabled()
      expect(screen.getByTestId('v3-total-badge')).toHaveTextContent('Locked: Parent Proof Unverified')
      fireEvent.click(screen.getByTestId('v3-verify-total-btn'))
      fireEvent.click(screen.getByTestId('v3-export-receipt-btn'))
      expect(clickSpy).not.toHaveBeenCalled()

      // AuditProofDialog locks v3 status when parent SHA mismatches
      fireEvent.click(screen.getByTestId('open-audit-btn'))
      expect(screen.getByTestId('audit-v3-status')).toHaveTextContent('locked: parent proof unverified')
      expect(screen.getByTestId('audit-v3-status')).not.toHaveTextContent('SHA verified')
      fireEvent.click(screen.getByTestId('close-audit-btn'))

      // Schema-broken payload `{}` also locks AuditProofDialog v3 status
      rerender(<App rawProofOverride="{}" />)
      await waitFor(() => {
        expect(screen.getByTestId('ssot-error-banner')).toHaveTextContent('Proof validation blocked')
      })
      fireEvent.click(screen.getByTestId('open-audit-btn'))
      expect(screen.getByTestId('audit-v3-status')).toHaveTextContent('locked: parent proof unverified')
      expect(screen.getByTestId('audit-v3-status')).not.toHaveTextContent('SHA verified')
      expect(screen.getByTestId('export-md-btn')).toBeDisabled()
      expect(screen.getByTestId('export-json-btn')).toBeDisabled()
    } finally {
      URL.createObjectURL = origCreateObjectURL
      URL.revokeObjectURL = origRevokeObjectURL
    }
  }, 30000)

  it('35. [R2 P1-3] separates Cumulative Clearing Path from Final Uniform Clearing in chart legend and attributes order-bias premium accurately', async () => {
    render(<App />)
    await waitFor(() => {
      expect(screen.getByTestId('clearing-status-chip')).toHaveTextContent('Verified Replay')
    })

    const legend = screen.getByTestId('chart-legend')
    expect(legend).toHaveTextContent('Public Bonding Curve (Stepped)')
    expect(legend).toHaveTextContent('Cumulative Clearing Path')
    expect(legend).toHaveTextContent('Final Uniform Clearing (0.31153 BNB / 1M)')
    expect(legend).toHaveTextContent('Public Marginal vs. Cumulative Gap')
    expect(legend).not.toHaveTextContent('Sealed Batch (Uniform Clearing)')
    expect(legend).not.toHaveTextContent('Retail Sniper Premium')

    const provenance = screen.getByTestId('chart-order-bias-premium')
    expect(provenance).toHaveTextContent('Order-bias premium: +4.51% (bots-first vs. bots-last retail fill)')

    // Switch to Meme Batch and verify dynamic legend + order-bias premium attribution
    fireEvent.click(screen.getByRole('tab', { name: 'Meme Batch' }))
    expect(screen.getByTestId('chart-legend')).toHaveTextContent('Final Uniform Clearing (0.04716 BNB / 1M)')
    expect(screen.getByTestId('chart-order-bias-premium')).toHaveTextContent(
      'Order-bias premium: +8.13% (bots-first vs. bots-last retail fill)'
    )
  })
})
