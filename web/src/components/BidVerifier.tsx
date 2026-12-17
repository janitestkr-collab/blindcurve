import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { createMonotonicGuard } from '../lib/crypto'
import { copyTextHonest, triggerFileDownload } from '../lib/exportAudit'
import type { ScenarioMode } from '../lib/ssot'
import {
  buildInteractiveV3Policy,
  parseV3DecimalBnbToWei,
  V3_DEFAULT_MAX_PRICE_WEI,
  type TierChoice,
} from '../lib/v3Evidence'
import type {
  SerializedPublicBidDoc,
  VerificationOutcome,
  WorkerRequest,
  WorkerResponse,
} from '../workers/admission.worker'
import { AlertIcon, CopyIcon, DownloadIcon, ShieldCheckIcon } from './Icons'

interface BidVerifierProps {
  mode: ScenarioMode
  disabled?: boolean
}

interface ProofState {
  proveMs: number
  partCount: number
  publicDoc: SerializedPublicBidDoc
  exportJson: string
  verification: VerificationOutcome
}

interface TamperState {
  flippedField: string
  originalZ0: string
  tamperedZ0: string
  verification: VerificationOutcome
}

export function BidVerifier({ mode, disabled = false }: BidVerifierProps) {
  const [tier, setTier] = useState<TierChoice>('standard')
  const [trackedMode, setTrackedMode] = useState<ScenarioMode>(mode)
  const [amountInput, setAmountInput] = useState(mode === '4STOCK' ? '0.15' : '0.35')
  const [inputError, setInputError] = useState<string | null>(null)
  const [busy, setBusy] = useState<'idle' | 'proving' | 'tampering'>('idle')
  const [proofState, setProofState] = useState<ProofState | null>(null)
  const [tamperState, setTamperState] = useState<TamperState | null>(null)
  const [exportStatus, setExportStatus] = useState<string | null>(null)
  const [copyStatus, setCopyStatus] = useState<'idle' | 'copied' | 'failed'>('idle')

  const guardRef = useRef(createMonotonicGuard())
  const workerRef = useRef<Worker | null>(null)

  const effectiveTier: TierChoice = mode === '4STOCK' ? tier : 'standard'
  const bundle = useMemo(
    () => buildInteractiveV3Policy(mode, effectiveTier),
    [mode, effectiveTier]
  )

  if (trackedMode !== mode) {
    setTrackedMode(mode)
    setTier('standard')
    setAmountInput(mode === '4STOCK' ? '0.15' : '0.35')
    setInputError(null)
    setBusy('idle')
    setProofState(null)
    setTamperState(null)
    setExportStatus(null)
    setCopyStatus('idle')
    guardRef.current.invalidate()
  }

  useEffect(() => {
    return () => {
      guardRef.current.invalidate()
      if (workerRef.current) {
        workerRef.current.terminate()
        workerRef.current = null
      }
    }
  }, [])

  const clearPreviousResults = () => {
    guardRef.current.invalidate()
    setBusy('idle')
    setProofState(null)
    setTamperState(null)
    setExportStatus(null)
    setCopyStatus('idle')
  }

  const dispatchWorker = async (req: WorkerRequest): Promise<WorkerResponse> => {
    if (typeof Worker !== 'undefined') {
      if (!workerRef.current) {
        workerRef.current = new Worker(
          new URL('../workers/admission.worker.ts', import.meta.url),
          { type: 'module' }
        )
      }
      const w = workerRef.current
      return new Promise<WorkerResponse>((resolve) => {
        const onMessage = (ev: MessageEvent<WorkerResponse>) => {
          if (ev.data.requestId !== req.requestId) return
          w.removeEventListener('message', onMessage)
          w.removeEventListener('error', onError)
          resolve(ev.data)
        }
        const onError = (err: ErrorEvent) => {
          w.removeEventListener('message', onMessage)
          w.removeEventListener('error', onError)
          resolve({
            type: 'error',
            requestId: req.requestId,
            error: err.message || 'Worker execution error',
          })
        }
        w.addEventListener('message', onMessage)
        w.addEventListener('error', onError)
        w.postMessage(req)
      })
    }
    const { handleWorkerRequest } = await import('../workers/admission.worker')
    return handleWorkerRequest(req)
  }

  const handleSelectTier = (nextTier: TierChoice) => {
    if (nextTier === tier) return
    setTier(nextTier)
    setInputError(null)
    clearPreviousResults()
  }

  const handleInputChange = (val: string) => {
    setAmountInput(val)
    setInputError(null)
    clearPreviousResults()
  }

  const handleProveAndVerify = async (e: FormEvent) => {
    e.preventDefault()
    if (disabled) return
    const parsed = parseV3DecimalBnbToWei(amountInput, bundle.walletCapWei, bundle.lotWei)
    if (!parsed.ok) {
      setInputError(parsed.error)
      clearPreviousResults()
      return
    }
    setInputError(null)
    setTamperState(null)
    setExportStatus(null)
    setCopyStatus('idle')

    const seq = guardRef.current.next()
    setBusy('proving')

    const resp = await dispatchWorker({
      type: 'proveAndVerify',
      requestId: seq,
      policy: bundle.serializedPolicy,
      member: {
        bidder: bundle.judgeWallet,
        capWei: bundle.walletCapWei.toString(),
        path: bundle.judgePath,
      },
      amountWei: parsed.wei.toString(),
      maxPriceWei: V3_DEFAULT_MAX_PRICE_WEI.toString(),
    })

    if (!guardRef.current.isCurrent(seq)) return
    setBusy('idle')

    if (resp.type === 'error') {
      setInputError(resp.error)
      setProofState(null)
      return
    }
    if (resp.type === 'proveAndVerifyResult') {
      setProofState({
        proveMs: resp.proveMs,
        partCount: resp.partCount,
        publicDoc: resp.publicDoc,
        exportJson: resp.exportJson,
        verification: resp.verification,
      })
    }
  }

  const handleFlipBitTamper = async () => {
    if (!proofState || busy !== 'idle') return
    const seq = guardRef.current.next()
    setBusy('tampering')

    const resp = await dispatchWorker({
      type: 'verifyTampered',
      requestId: seq,
      publicDoc: proofState.publicDoc,
    })

    if (!guardRef.current.isCurrent(seq)) return
    setBusy('idle')

    if (resp.type === 'error') {
      setInputError(resp.error)
      return
    }
    if (resp.type === 'tamperResult') {
      setTamperState({
        flippedField: resp.flippedField,
        originalZ0: resp.originalZ0,
        tamperedZ0: resp.tamperedZ0,
        verification: resp.verification,
      })
    }
  }

  const handleExportPublicProof = () => {
    if (!proofState || !proofState.verification.ok) return
    const filename = `blindcurve-public-bid-v3-${bundle.key.toLowerCase()}.json`
    const ok = triggerFileDownload(filename, proofState.exportJson, 'application/json;charset=utf-8')
    setExportStatus(
      ok
        ? `Prepared public-only export: ${filename} (${new TextEncoder().encode(proofState.exportJson).byteLength} bytes). Replay offline: node core/verification/replayV3.mjs ${filename}`
        : 'Browser file download is unavailable in this environment.'
    )
  }

  const handleCopyCalldata = async () => {
    if (!proofState) return
    const ok = await copyTextHonest(proofState.publicDoc.calldata)
    setCopyStatus(ok ? 'copied' : 'failed')
    setTimeout(() => setCopyStatus('idle'), 2400)
  }

  const capLabel = (Number(bundle.walletCapWei) / 1e18).toFixed(2)
  const verified = proofState !== null && proofState.verification.ok

  return (
    <section
      className="surface-panel verifier-panel"
      aria-labelledby="v3-verifier-heading"
      data-testid="v3-bid-verifier"
    >
      <div className="verifier-head">
        <div className="verifier-title-wrap">
          <h2 id="v3-verifier-heading" className="verifier-title">
            Live v3 BN254 ZK + EVM Admission Verifier
          </h2>
          <p className="verifier-sub">
            Isolated 3-wallet synthetic policy, single commitment C, 0.001 BNB lots (rejects over-cap without clipping).
          </p>
        </div>

        {mode === '4STOCK' && (
          <div className="tier-toggle" role="group" aria-label="4STOCK v3 tier cap policy">
            <button
              type="button"
              className="tier-pill"
              aria-pressed={effectiveTier === 'standard'}
              onClick={() => handleSelectTier('standard')}
              data-testid="v3-tier-standard"
            >
              Standard 0.20 BNB
            </button>
            <button
              type="button"
              className="tier-pill"
              aria-pressed={effectiveTier === 'restricted'}
              onClick={() => handleSelectTier('restricted')}
              data-testid="v3-tier-restricted"
            >
              Restricted 0.12 BNB
            </button>
          </div>
        )}
      </div>

      <div className="verifier-policy-strip" data-testid="v3-policy-strip">
        <div className="verifier-meta-cell">
          <span className="verifier-meta-label">Policy digest P</span>
          <code className="verifier-meta-code" title={bundle.policyHash}>
            {bundle.policyHash.slice(0, 14)}…{bundle.policyHash.slice(-6)}
          </code>
        </div>
        <div className="verifier-meta-cell">
          <span className="verifier-meta-label">3-Wallet Root</span>
          <code className="verifier-meta-code" title={bundle.policy.root}>
            {bundle.policy.root.slice(0, 14)}…{bundle.policy.root.slice(-6)}
          </code>
        </div>
        <div className="verifier-meta-cell">
          <span className="verifier-meta-label">Tier Cap / Lot L</span>
          <code className="verifier-meta-code">
            {capLabel} BNB / 0.001 BNB
          </code>
        </div>
      </div>

      <form className="verifier-form" onSubmit={handleProveAndVerify} noValidate>
        <div className="verifier-input-row">
          <label htmlFor="v3-bid-input" className="sr-only">
            v3 BN254 hidden bid amount in BNB
          </label>
          <div className="input-box verifier-input-box">
            <input
              id="v3-bid-input"
              type="text"
              inputMode="decimal"
              value={amountInput}
              onChange={(e) => handleInputChange(e.target.value)}
              className="bid-input"
              placeholder={bundle.defaultInputBnb}
              disabled={disabled || busy !== 'idle'}
              aria-describedby="v3-helper-slot"
              aria-invalid={inputError !== null}
              data-testid="v3-bid-input"
            />
            <span className="input-unit" aria-hidden="true">
              BNB
            </span>
          </div>

          <button
            type="submit"
            className="secondary-btn"
            disabled={disabled || busy !== 'idle'}
            data-testid="v3-prove-btn"
          >
            {busy === 'proving' ? 'Proving & Verifying…' : 'Generate & Verify Proof'}
          </button>

          <button
            type="button"
            className="subtle-action-btn"
            onClick={handleFlipBitTamper}
            disabled={!verified || busy !== 'idle'}
            data-testid="v3-tamper-btn"
          >
            {busy === 'tampering' ? 'Testing 1-Bit Flip…' : 'Flip 1 Bit & Re-Verify'}
          </button>
        </div>

        <div
          id="v3-helper-slot"
          className={`helper-slot ${inputError ? 'helper-slot-error' : ''}`}
          role={inputError ? 'alert' : 'status'}
          data-testid="v3-helper-slot"
        >
          {inputError
            ? inputError
            : 'Generates fresh CSPRNG commitment C and Schnorr OR proof in a Web Worker, then replays public calldata only.'}
        </div>
      </form>

      {proofState && (
        <div className="bid-result-well verifier-result" data-testid="v3-proof-result" role="status">
          <div className="bid-result-row">
            <span
              className={`status-chip ${
                verified ? 'status-chip-verified' : 'status-chip-error'
              }`}
              data-testid="v3-verdict-chip"
            >
              {verified ? <ShieldCheckIcon /> : <AlertIcon />}
              <span>
                {!verified
                  ? 'Verification Failed'
                  : proofState.verification.evmStatus === 'verified'
                    ? 'TS + Browser EVM Verified (true)'
                    : 'TS Verified / EVM Offline CLI Replay'}
              </span>
            </span>

            <div className="verifier-result-actions">
              <button
                type="button"
                className="subtle-action-btn"
                onClick={handleCopyCalldata}
                data-testid="v3-copy-calldata-btn"
              >
                <CopyIcon />
                <span>
                  {copyStatus === 'copied'
                    ? 'Copied'
                    : copyStatus === 'failed'
                      ? 'Failed'
                      : 'Copy Calldata'}
                </span>
              </button>
              <button
                type="button"
                className="subtle-action-btn"
                onClick={handleExportPublicProof}
                disabled={!verified}
                data-testid="v3-export-btn"
              >
                <DownloadIcon />
                <span>Export Public Proof JSON</span>
              </button>
            </div>
          </div>

          <div className="verifier-metrics-grid">
            <div className="verifier-metric">
              <span className="verifier-meta-label">Fresh Bid ID (I)</span>
              <code className="verifier-meta-code" data-testid="v3-bid-id" title={proofState.publicDoc.bidId}>
                {proofState.publicDoc.bidId.slice(0, 18)}…{proofState.publicDoc.bidId.slice(-6)}
              </code>
            </div>
            <div className="verifier-metric">
              <span className="verifier-meta-label">Public Calldata / Parts</span>
              <code className="verifier-meta-code">
                {proofState.verification.calldataBytes} B ({proofState.partCount} OR parts, {proofState.publicDoc.calldata.slice(0, 10)})
              </code>
            </div>
            <div className="verifier-metric">
              <span className="verifier-meta-label">Prove / TS Verify</span>
              <code className="verifier-meta-code">
                {proofState.proveMs} ms / {proofState.verification.tsMs} ms
              </code>
            </div>
            <div className="verifier-metric">
              <span className="verifier-meta-label">Local EVM Staticcall</span>
              <code className="verifier-meta-code" data-testid="v3-evm-metric">
                {proofState.verification.evmStatus === 'verified' && proofState.verification.evmGas !== null
                  ? `${proofState.verification.evmGas.toLocaleString()} gas (${proofState.verification.evmMs} ms)`
                  : 'Offline CLI: node core/verification/replayV3.mjs <file>'}
              </code>
            </div>
            <div className="verifier-metric">
              <span className="verifier-meta-label">Contract Runtime SHA-256</span>
              <code className="verifier-meta-code" title={proofState.verification.runtimeSha256}>
                {proofState.verification.runtimeSha256.slice(0, 18)}…
              </code>
            </div>
            <div className="verifier-metric">
              <span className="verifier-meta-label">Private Opening Exported</span>
              <code className="verifier-meta-code">None (0 private fields in JSON)</code>
            </div>
          </div>

          {exportStatus && (
            <p className="verifier-export-note" data-testid="v3-export-status">
              {exportStatus}
            </p>
          )}
        </div>
      )}

      {tamperState && (
        <div
          className="bid-result-well verifier-tamper-well"
          data-testid="v3-tamper-result"
          role="status"
        >
          <div className="bid-result-row">
            <span className="status-chip status-chip-error" data-testid="v3-tamper-chip">
              <AlertIcon />
              <span>
                1-Bit Tamper Rejected (TS: {String(tamperState.verification.tsValid)}, EVM:{' '}
                {tamperState.verification.evmStatus === 'unavailable'
                  ? 'CLI Replay'
                  : String(tamperState.verification.evmValid)}
                )
              </span>
            </span>
            <code className="verifier-meta-code">
              {tamperState.flippedField} LSB XOR 1
            </code>
          </div>
          <div className="verifier-tamper-diff">
            <span>
              Original z0 tail: <code>…{tamperState.originalZ0.slice(-12)}</code>
            </span>
            <span>
              Flipped z0 tail: <code>…{tamperState.tamperedZ0.slice(-12)}</code>
            </span>
            <span>
              Replayed gas:{' '}
              <code>
                {tamperState.verification.evmGas !== null
                  ? `${tamperState.verification.evmGas.toLocaleString()} gas (${tamperState.verification.evmMs} ms)`
                  : `${tamperState.verification.tsMs} ms (TS)`}
              </code>
            </span>
          </div>
        </div>
      )}
    </section>
  )
}
