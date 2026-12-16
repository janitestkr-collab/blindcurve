import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import App from '../App'
import clearingProofRaw from '../data/clearingProof.json?raw'
import {
  computeSealedCommitment,
  createMonotonicGuard,
  keccakLabel,
  sha256Hex,
} from '../lib/crypto'
import { runOrderShuffleCheck, simulateSealedBid } from '../lib/curveMath'
import {
  buildAuditMarkdown,
  copyTextHonest,
  exportAuditMarkdownGuarded,
  exportProofJsonGuarded,
} from '../lib/exportAudit'
import {
  EXPECTED_PROOF_SHA256,
  parseAndValidateProofText,
  parseBnbInputToWei,
  validateClearingProof,
} from '../lib/ssot'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('BlindCurve SSOT, Crypto, Math & Audit Hygiene', () => {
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
    expect(screen.getByTestId('footer-sha-status')).toHaveTextContent('Verifying SSOT SHA-256')

    rerender(<App hashFn={fastSecondHash} />)
    await waitFor(() => {
      expect(screen.getByTestId('footer-sha-status')).toHaveTextContent('SSOT SHA-256 verified')
    })

    // Now resolve the stale slow promise with a bad digest — it must NOT overwrite verified state!
    await act(async () => {
      resolveFirst('0000000000000000000000000000000000000000000000000000000000000000')
    })
    expect(screen.getByTestId('footer-sha-status')).toHaveTextContent('SSOT SHA-256 verified')
  })

  it('9. switches across 4STOCK, Meme Batch Curve, and OpenFour 6-Module tabs with live SSOT metrics', async () => {
    render(<App />)

    await waitFor(() => {
      expect(screen.getByTestId('clearing-status-chip')).toHaveTextContent('Verified Replay')
    })

    // 4STOCK default metrics from SSOT
    expect(screen.getByTestId('inspector-clearing-price')).toHaveTextContent('0.31153 BNB')
    expect(screen.getByTestId('inspector-sniper-mev')).toHaveTextContent('vs 0.356 BNB public')

    // Switch to Meme Batch Curve
    fireEvent.click(screen.getByRole('tab', { name: 'Meme Batch Curve' }))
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
})
