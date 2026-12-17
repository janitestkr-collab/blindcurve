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

export const WORKER_TIMEOUT_MS = 20_000

interface BidVerifierProps {
  mode: ScenarioMode
  disabled?: boolean
  workerTimeoutMs?: number
}

interface ProofState {
  proveMs: number
  partCount: number
  publicDoc: SerializedPublicBidDoc
  exportJson: string
  verification: VerificationOutcome
}

export type TamperVerdictKind =
  | 'dual-rejected'
  | 'unexecuted'
  | 'evm-error'
  | 'unexpected-true'
  | 'metadata-mismatch'
  | 'timeout'
  | 'worker-error'

export function classifyTamperOutcome(v: VerificationOutcome): {
  kind: Exclude<TamperVerdictKind, 'timeout' | 'worker-error'>
  label: string
} {
  const metadataValid =
    v.selectorMatches && v.calldataMatchesReencode && v.policyMatches && v.bidIdMatches

  if (v.tsValid === true || v.evmValid === true || v.evmStatus === 'verified') {
    const evmText =
      v.evmStatus === 'verified'
        ? 'true'
        : v.evmStatus === 'unavailable'
          ? 'unexecuted'
          : String(v.evmValid ?? v.evmStatus)
    return {
      kind: 'unexpected-true',
      label: `Unexpected Tamper Acceptance (TS: ${String(v.tsValid)}, EVM: ${evmText})`,
    }
  }

  if (!metadataValid) {
    return {
      kind: 'metadata-mismatch',
      label: 'Tamper Replay Mismatch (ABI/P/I check failed)',
    }
  }

  if (v.evmStatus === 'error') {
    return {
      kind: 'evm-error',
      label: `EVM Execution Error on Tamper (TS: ${String(v.tsValid)}, EVM: ${v.evmError ?? 'revert/error'})`,
    }
  }

  if (v.evmStatus === 'unavailable') {
    return {
      kind: 'unexecuted',
      label: 'TS-Only Tamper Rejected (TS: false, EVM: Unexecuted — CLI Replay)',
    }
  }

  if (
    v.tsValid === false &&
    v.evmStatus === 'rejected' &&
    v.evmValid === false &&
    v.evmError === null
  ) {
    return {
      kind: 'dual-rejected',
      label: '1-Bit Tamper Rejected (TS: false, EVM: false)',
    }
  }

  return {
    kind: 'evm-error',
    label: `Indeterminate Tamper Result (TS: ${String(v.tsValid)}, EVM: ${v.evmStatus})`,
  }
}

type TamperState =
  | {
      kind: 'result'
      flippedField: string
      originalZ0: string
      tamperedZ0: string
      verification: VerificationOutcome
    }
  | {
      kind: 'timeout' | 'worker-error'
      error: string
    }

export function BidVerifier({
  mode,
  disabled = false,
  workerTimeoutMs = WORKER_TIMEOUT_MS,
}: BidVerifierProps) {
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
  const activeCleanupsRef = useRef<Set<() => void>>(new Set())

  const abortInFlightRequests = () => {
    const cleanups = Array.from(activeCleanupsRef.current)
    activeCleanupsRef.current.clear()
    for (const cancel of cleanups) {
      cancel()
    }
  }

  const resetWorker = () => {
    if (workerRef.current) {
      workerRef.current.terminate()
      workerRef.current = null
    }
  }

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
      abortInFlightRequests()
    }
  }, [mode])

  useEffect(() => {
    return () => {
      guardRef.current.invalidate()
      abortInFlightRequests()
      resetWorker()
    }
  }, [])

  const clearPreviousResults = () => {
    guardRef.current.invalidate()
    abortInFlightRequests()
    setBusy('idle')
    setProofState(null)
    setTamperState(null)
    setExportStatus(null)
    setCopyStatus('idle')
  }

  const dispatchWorker = async (req: WorkerRequest): Promise<WorkerResponse> => {
    abortInFlightRequests()
    const timeoutLabel =
      workerTimeoutMs >= 1000
        ? `${Math.round(workerTimeoutMs / 1000)}s`
        : `${workerTimeoutMs}ms`

    if (typeof Worker !== 'undefined') {
      if (!workerRef.current) {
        workerRef.current = new Worker(
          new URL('../workers/admission.worker.ts', import.meta.url),
          { type: 'module' }
        )
      }
      const w = workerRef.current
      return new Promise<WorkerResponse>((resolve) => {
        let settled = false
        let localTimer: ReturnType<typeof setTimeout> | null = null
        const clearLocalTimer = () => {
          if (localTimer !== null) {
            clearTimeout(localTimer)
            localTimer = null
          }
        }
        const cleanup = () => {
          w.removeEventListener('message', onMessage)
          w.removeEventListener('error', onError)
          clearLocalTimer()
          activeCleanupsRef.current.delete(cancel)
        }
        const finish = (resp: WorkerResponse) => {
          if (settled) return
          settled = true
          cleanup()
          resolve(resp)
        }
        const cancel = () => {
          finish({
            type: 'error',
            requestId: req.requestId,
            error: 'Worker request cancelled',
          })
        }
        const onMessage = (ev: MessageEvent<WorkerResponse>) => {
          if (!ev.data || ev.data.requestId !== req.requestId) return
          finish(ev.data)
        }
        const onError = (err: ErrorEvent) => {
          if (workerRef.current === w) {
            resetWorker()
          }
          finish({
            type: 'error',
            requestId: req.requestId,
            error: err.message || 'Worker execution error',
          })
        }
        activeCleanupsRef.current.add(cancel)
        localTimer = setTimeout(() => {
          if (workerRef.current === w) {
            resetWorker()
          }
          finish({
            type: 'error',
            requestId: req.requestId,
            error: `Worker timed out after ${timeoutLabel}`,
            timedOut: true,
          })
        }, workerTimeoutMs)

        w.addEventListener('message', onMessage)
        w.addEventListener('error', onError)
        w.postMessage(req)
      })
    }

    const { handleWorkerRequest } = await import('../workers/admission.worker')
    if (!guardRef.current.isCurrent(req.requestId)) {
      return {
        type: 'error',
        requestId: req.requestId,
        error: 'Worker request cancelled',
      }
    }
    return new Promise<WorkerResponse>((resolve) => {
      let settled = false
      let localTimer: ReturnType<typeof setTimeout> | null = null
      const clearLocalTimer = () => {
        if (localTimer !== null) {
          clearTimeout(localTimer)
          localTimer = null
        }
      }
      const finish = (resp: WorkerResponse) => {
        if (settled) return
        settled = true
        clearLocalTimer()
        activeCleanupsRef.current.delete(cancel)
        resolve(resp)
      }
      const cancel = () => {
        finish({
          type: 'error',
          requestId: req.requestId,
          error: 'Worker request cancelled',
        })
      }
      activeCleanupsRef.current.add(cancel)
      localTimer = setTimeout(() => {
        finish({
          type: 'error',
          requestId: req.requestId,
          error: `Worker timed out after ${timeoutLabel}`,
          timedOut: true,
        })
      }, workerTimeoutMs)
      void handleWorkerRequest(req).then(
        (resp) => {
          finish(resp)
        },
        (err: unknown) => {
          finish({
            type: 'error',
            requestId: req.requestId,
            error: err instanceof Error ? err.message : 'Worker execution failed',
          })
        }
      )
    })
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
    if (disabled || busy !== 'idle') return
    const parsed = parseV3DecimalBnbToWei(amountInput, bundle.walletCapWei, bundle.lotWei)
    if (!parsed.ok) {
      setInputError(parsed.error)
      clearPreviousResults()
      return
    }
    // Immediately clear prior proof/tamper state before starting new request so stale exports are locked.
    setInputError(null)
    setProofState(null)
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
      setTamperState(null)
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
    setTamperState(null)
    setBusy('tampering')

    const resp = await dispatchWorker({
      type: 'verifyTampered',
      requestId: seq,
      publicDoc: proofState.publicDoc,
    })

    if (!guardRef.current.isCurrent(seq)) return
    setBusy('idle')

    if (resp.type === 'error') {
      setTamperState({
        kind: resp.timedOut ? 'timeout' : 'worker-error',
        error: resp.error,
      })
      return
    }
    if (resp.type === 'tamperResult') {
      setTamperState({
        kind: 'result',
        flippedField: resp.flippedField,
        originalZ0: resp.originalZ0,
        tamperedZ0: resp.tamperedZ0,
        verification: resp.verification,
      })
    }
  }

  const handleExportPublicProof = () => {
    if (busy !== 'idle' || !proofState || !proofState.verification.ok) return
    const filename = `blindcurve-public-bid-v3-${bundle.key.toLowerCase()}.json`
    const ok = triggerFileDownload(filename, proofState.exportJson, 'application/json;charset=utf-8')
    setExportStatus(
      ok
        ? `Prepared public-only export: ${filename} (${new TextEncoder().encode(proofState.exportJson).byteLength} bytes). Replay offline: node core/verification/replayV3.mjs ${filename}`
        : 'Browser file download is unavailable in this environment.'
    )
  }

  const handleCopyCalldata = async () => {
    if (busy !== 'idle' || !proofState) return
    const ok = await copyTextHonest(proofState.publicDoc.calldata)
    setCopyStatus(ok ? 'copied' : 'failed')
    setTimeout(() => setCopyStatus('idle'), 2400)
  }

  const capLabel = (Number(bundle.walletCapWei) / 1e18).toFixed(2)
  const verified = proofState !== null && proofState.verification.ok
  const tamperVerdict =
    tamperState === null
      ? null
      : tamperState.kind === 'result'
        ? classifyTamperOutcome(tamperState.verification)
        : {
            kind: tamperState.kind,
            label:
              tamperState.kind === 'timeout'
                ? `Tamper Check Timed Out (${tamperState.error})`
                : `Tamper Check Error (${tamperState.error})`,
          }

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
                  ? proofState.verification.evmStatus === 'error'
                    ? `Verification Failed (EVM Error: ${proofState.verification.evmError ?? 'revert/error'})`
                    : 'Verification Failed'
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
                disabled={!verified || busy !== 'idle'}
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
                disabled={!verified || busy !== 'idle'}
                data-testid="v3-export-btn"
              >
                <DownloadIcon />
                <span>Export Public Proof JSON</span>
              </button>
            </div>
          </div>

          {verified ? (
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
          ) : (
            <p className="verifier-export-note" data-testid="v3-proof-error-detail" role="alert">
              {proofState.verification.evmStatus === 'error'
                ? `Browser EVM staticcall failed: ${proofState.verification.evmError ?? 'execution error or revert'} (TS valid: ${String(proofState.verification.tsValid)}).`
                : `Proof replay failed checks (TS valid: ${String(proofState.verification.tsValid)}, EVM status: ${proofState.verification.evmStatus}, ABI/P/I match: ${String(proofState.verification.selectorMatches && proofState.verification.calldataMatchesReencode && proofState.verification.policyMatches && proofState.verification.bidIdMatches)}).`}
            </p>
          )}

          {exportStatus && (
            <p className="verifier-export-note" data-testid="v3-export-status">
              {exportStatus}
            </p>
          )}
        </div>
      )}

      {tamperState && tamperVerdict && (
        <div
          className="bid-result-well verifier-tamper-well"
          data-testid="v3-tamper-result"
          data-tamper-status={tamperVerdict.kind}
          role={
            tamperVerdict.kind === 'dual-rejected' || tamperVerdict.kind === 'unexecuted'
              ? 'status'
              : 'alert'
          }
        >
          <div className="bid-result-row">
            <span
              className="status-chip status-chip-error"
              data-testid="v3-tamper-chip"
              data-tamper-status={tamperVerdict.kind}
            >
              <AlertIcon />
              <span>{tamperVerdict.label}</span>
            </span>
            {tamperState.kind === 'result' && (
              <code className="verifier-meta-code">
                {tamperState.flippedField} LSB XOR 1
              </code>
            )}
          </div>
          {tamperState.kind === 'result' ? (
            tamperVerdict.kind === 'evm-error' ? (
              <p className="verifier-export-note" data-testid="v3-tamper-error-detail">
                EVM did not return a clean boolean false (status: {tamperState.verification.evmStatus}, cause:{' '}
                {tamperState.verification.evmError ?? 'execution error/revert'}).
              </p>
            ) : (
              <div className="verifier-tamper-diff">
                <span>
                  Original z0 tail: <code>…{tamperState.originalZ0.slice(-12)}</code>
                </span>
                <span>
                  Flipped z0 tail: <code>…{tamperState.tamperedZ0.slice(-12)}</code>
                </span>
                <span>
                  Replayed:{' '}
                  <code>
                    {tamperVerdict.kind === 'dual-rejected' && tamperState.verification.evmGas !== null
                      ? `${tamperState.verification.evmGas.toLocaleString()} gas (${tamperState.verification.evmMs} ms)`
                      : `${tamperState.verification.tsMs} ms (TS)`}
                  </code>
                </span>
              </div>
            )
          ) : (
            <p className="verifier-export-note" data-testid="v3-tamper-error-detail">
              {tamperState.error}
            </p>
          )}
        </div>
      )}
    </section>
  )
}
