import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { createMonotonicGuard } from '../lib/crypto'
import { copyTextHonest, triggerFileDownload } from '../lib/exportAudit'
import type { admissionFor } from '../lib/launch'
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
import { AlertIcon, CheckCircleIcon, CopyIcon, DownloadIcon } from './Icons'

export const WORKER_TIMEOUT_MS = 20_000

interface BidVerifierProps {
  mode: ScenarioMode
  disabled?: boolean
  shaVerified?: boolean
  custom?: ReturnType<typeof admissionFor>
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
      label: 'TS-Only Tamper Rejected (TS: false, EVM: Unexecuted)',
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
      label: 'TS: false · EVM: false',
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
  custom,
  disabled = false,
  shaVerified = true,
  workerTimeoutMs = WORKER_TIMEOUT_MS,
}: BidVerifierProps) {
  const isLocked = disabled || !shaVerified
  const formRef = useRef<HTMLFormElement>(null)
  const [tier, setTier] = useState<TierChoice>('standard')
  const [trackedMode, setTrackedMode] = useState<ScenarioMode>(mode)
  const [manualInput, setAmountInput] = useState(mode === '4STOCK' ? '0.15' : '0.35')
  const amountInput = custom?.amount ?? manualInput
  const [inputError, setInputError] = useState<string | null>(null)
  const [busy, setBusy] = useState<'idle' | 'proving' | 'tampering'>('idle')
  const [proofState, setProofState] = useState<ProofState | null>(null)
  const [tamperState, setTamperState] = useState<TamperState | null>(null)
  const [exportStatus, setExportStatus] = useState<string | null>(null)
  const [copyStatus, setCopyStatus] = useState<'idle' | 'copied' | 'failed'>('idle')

  const guardRef = useRef(createMonotonicGuard())
  const workerRef = useRef<Worker | null>(null)
  const activeCleanupsRef = useRef<Set<() => void>>(new Set())
  const isLockedRef = useRef(isLocked)
  isLockedRef.current = isLocked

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
    () => custom?.bundle ?? buildInteractiveV3Policy(mode, effectiveTier),
    [mode, effectiveTier, custom]
  )

  // A selected lab row owns this verifier until the next edit or selection.
  useEffect(() => {
    if (!custom || isLocked) return
    const timer = setTimeout(() => {
      const form = formRef.current
      form?.closest('section')?.scrollIntoView?.({block: 'center'})
      form?.requestSubmit()
    }, 0)
    return () => clearTimeout(timer)
  }, [custom, isLocked])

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
    if (!isLocked) return
    guardRef.current.invalidate()
    abortInFlightRequests()
    setBusy('idle')
    setProofState(null)
    setTamperState(null)
    setExportStatus(null)
    setCopyStatus('idle')
  }, [isLocked])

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
    if (isLocked || nextTier === tier) return
    setTier(nextTier)
    setInputError(null)
    clearPreviousResults()
  }

  const handleInputChange = (val: string) => {
    if (isLocked) return
    setAmountInput(val)
    setInputError(null)
    clearPreviousResults()
  }

  const handleProveAndVerify = async (e: FormEvent) => {
    e.preventDefault()
    if (isLocked || busy !== 'idle') return
    const parsed = parseV3DecimalBnbToWei(amountInput, bundle.walletCapWei, bundle.lotWei)
    if (!parsed.ok) {
      setInputError(parsed.error)
      clearPreviousResults()
      return
    }
    setInputError(null)
    setProofState(null)
    setTamperState(null)
    setExportStatus(null)
    setCopyStatus('idle')

    const seq = guardRef.current.next()
    setBusy('proving')

    const resp: WorkerResponse = await dispatchWorker({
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
    }).catch(() => ({ type: 'error' as const, requestId: seq, error: 'Browser proof worker unavailable. Retry verification.' }))

    if (!guardRef.current.isCurrent(seq) || isLockedRef.current) return
    setBusy('idle')

    if (resp.type === 'error') {
      setInputError(resp.error)
      setProofState(null)
      setTamperState(null)
      return
    }
    if (resp.type === 'proveAndVerifyResult') {
      if (custom && (resp.verification.evmStatus !== 'verified' || !resp.verification.evmValid ||
          resp.publicDoc.policyHash !== bundle.policyHash || resp.publicDoc.statement.bidder !== bundle.judgeWallet ||
          resp.publicDoc.statement.capWei !== bundle.walletCapWei.toString())) {
        setInputError('Live EVM verification did not confirm this bid and policy. Export locked.')
        return
      }
      setProofState({
        proveMs: resp.proveMs,
        partCount: resp.partCount,
        publicDoc: resp.publicDoc,
        exportJson: resp.exportJson,
        verification: resp.verification,
      })
    }
  }

  const visibleProofState = isLocked ? null : proofState
  const visibleTamperState = isLocked ? null : tamperState
  const visibleExportStatus = isLocked ? null : exportStatus

  const handleFlipBitTamper = async () => {
    if (isLocked || !visibleProofState || !visibleProofState.verification.ok || busy !== 'idle') return
    const seq = guardRef.current.next()
    setTamperState(null)
    setBusy('tampering')

    const resp = await dispatchWorker({
      type: 'verifyTampered',
      requestId: seq,
      publicDoc: visibleProofState.publicDoc,
    })

    if (!guardRef.current.isCurrent(seq) || isLockedRef.current) return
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
    if (isLocked || busy !== 'idle' || !visibleProofState || !visibleProofState.verification.ok) return
    const filename = custom
      ? `blindcurve-custom-admission-${visibleProofState.publicDoc.bidId.slice(2, 14)}.json`
      : `blindcurve-public-bid-v3-${bundle.key.toLowerCase()}.json`
    const ok = triggerFileDownload(filename, visibleProofState.exportJson, 'application/json;charset=utf-8')
    setExportStatus(
      ok
        ? `Prepared public-only export: ${filename} (${new TextEncoder().encode(visibleProofState.exportJson).byteLength} bytes). Replay offline: node core/verification/replayV3.mjs ${filename}`
        : 'Browser file download is unavailable in this environment.'
    )
  }

  const handleCopyCalldata = async () => {
    if (isLocked || busy !== 'idle' || !visibleProofState || !visibleProofState.verification.ok) return
    const ok = await copyTextHonest(visibleProofState.publicDoc.calldata)
    setCopyStatus(ok ? 'copied' : 'failed')
    setTimeout(() => setCopyStatus('idle'), 2400)
  }

  const capLabel = (Number(bundle.walletCapWei) / 1e18).toFixed(2)
  const verified = !isLocked && visibleProofState !== null && visibleProofState.verification.ok
  const tamperVerdict =
    visibleTamperState === null
      ? null
      : visibleTamperState.kind === 'result'
        ? classifyTamperOutcome(visibleTamperState.verification)
        : {
            kind: visibleTamperState.kind,
            label:
              visibleTamperState.kind === 'timeout'
                ? `Tamper Check Timed Out (${visibleTamperState.error})`
                : `Tamper Check Error (${visibleTamperState.error})`,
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
            Live Browser ZK + EVM Verifier
          </h2>
          <p className="verifier-sub">
            BN254 hidden-bid admission · EthereumJS Cancun
          </p>
        </div>
        <span className="verifier-scope">1 bid</span>
      </div>

      {custom && <div className="lab-selection">
        <b>{custom.wallet} · {custom.amount} BNB · {bundle.tier} · {capLabel} BNB cap</b>
        <div>Local wallet <code>{bundle.judgeWallet}</code></div>
        <div>Public JSON proves admission for one hidden bid only. Arrival, fills and batch settlement remain simulated.</div>
      </div>}
      <form ref={formRef} className="verifier-form" onSubmit={handleProveAndVerify} noValidate>
        {!custom && <div className="verifier-compact-bar">
          <label htmlFor="v3-bid-input" className="sr-only">
            BN254 hidden bid amount in BNB
          </label>
          <div className="input-box verifier-compact-input">
            <input
              id="v3-bid-input"
              type="text"
              inputMode="decimal"
              value={amountInput}
              onChange={(e) => handleInputChange(e.target.value)}
              className="bid-input"
              placeholder={bundle.defaultInputBnb}
              disabled={isLocked || busy !== 'idle'}
              aria-describedby="v3-helper-slot"
              aria-invalid={inputError !== null}
              data-testid="v3-bid-input"
            />
            <span className="input-unit" aria-hidden="true">
              BNB
            </span>
          </div>

          {mode === '4STOCK' ? (
            <div className="tier-toggle" role="group" aria-label="4STOCK tier cap policy">
              <button
                type="button"
                className="tier-pill"
                aria-pressed={effectiveTier === 'standard'}
                onClick={() => handleSelectTier('standard')}
                disabled={isLocked || busy !== 'idle'}
                data-testid="v3-tier-standard"
              >
                0.20 Cap
              </button>
              <button
                type="button"
                className="tier-pill"
                aria-pressed={effectiveTier === 'restricted'}
                onClick={() => handleSelectTier('restricted')}
                disabled={isLocked || busy !== 'idle'}
                data-testid="v3-tier-restricted"
              >
                0.12 Cap
              </button>
            </div>
          ) : (
            <span className="verifier-cap-tag">Cap {capLabel} BNB</span>
          )}
        </div>}

        {inputError && (
          <div
            id="v3-helper-slot"
            className="helper-slot helper-slot-error"
            role="alert"
            data-testid="v3-helper-slot"
          >
            {inputError}
          </div>
        )}
        {!inputError && (
          <div
            id="v3-helper-slot"
            className="sr-only"
            role="status"
            data-testid="v3-helper-slot"
          >
            Policy cap {capLabel} BNB in 0.001 BNB lots, rejects over-cap without clipping.
          </div>
        )}

        <div className="verifier-btn-pair">
          <button
            type="submit"
            className="primary-cta verifier-cta-btn"
            disabled={isLocked || busy !== 'idle'}
            data-testid="v3-prove-btn"
          >
            {busy === 'proving' ? 'Proving…' : 'Generate & Verify Proof'}
          </button>

          <button
            type="button"
            className="outline-cta verifier-cta-btn"
            onClick={handleFlipBitTamper}
            disabled={isLocked || !verified || busy !== 'idle'}
            data-testid="v3-tamper-btn"
          >
            {busy === 'tampering' ? 'Testing…' : 'Flip 1 Bit & Re-Verify'}
          </button>
        </div>
      </form>

      {/* 4 Crisp Editorial Readout Rows */}
      <dl className="verifier-readout-list">
        <div className="verifier-readout-row">
          <dt className="verifier-readout-label">Commitment C = aG + rH</dt>
          <dd className="verifier-readout-val">
            {visibleProofState ? (
              <span
                className={`readout-badge ${
                  verified ? 'readout-badge-emerald' : 'readout-badge-crimson'
                }`}
              >
                {verified ? 'Valid' : 'Invalid'}
              </span>
            ) : (
              <span className="readout-muted">{isLocked ? 'Locked' : 'Ready'}</span>
            )}
          </dd>
        </div>

        <div className="verifier-readout-row">
          <dt className="verifier-readout-label">TypeScript Verifier</dt>
          <dd
            className={`verifier-readout-val verifier-mono ${
              visibleProofState
                ? visibleProofState.verification.tsValid
                  ? 'val-emerald'
                  : 'val-crimson'
                : 'readout-muted'
            }`}
          >
            {visibleProofState ? String(visibleProofState.verification.tsValid) : isLocked ? 'Locked' : 'Pending'}
          </dd>
        </div>

        <div className="verifier-readout-row">
          <dt className="verifier-readout-label">EVM Precompile (0x06/0x07)</dt>
          <dd
            className={`verifier-readout-val verifier-mono ${
              visibleProofState
                ? visibleProofState.verification.evmStatus === 'verified'
                  ? 'val-emerald'
                  : visibleProofState.verification.evmStatus === 'error' ||
                      visibleProofState.verification.evmStatus === 'rejected'
                    ? 'val-crimson'
                    : 'readout-muted'
                : 'readout-muted'
            }`}
            data-testid="v3-evm-metric"
          >
            {!visibleProofState
              ? isLocked
                ? 'Locked'
                : 'Pending'
              : visibleProofState.verification.evmStatus === 'verified' &&
                  visibleProofState.verification.evmGas !== null
                ? `true · ${visibleProofState.verification.evmGas.toLocaleString()} gas`
                : visibleProofState.verification.evmStatus === 'unavailable'
                  ? 'Offline CLI replay'
                  : `false (${visibleProofState.verification.evmError ?? 'rejected'})`}
          </dd>
        </div>

        <div className="verifier-readout-row">
          <dt className="verifier-readout-label">1-Bit Tamper Test</dt>
          <dd className="verifier-readout-val">
            {visibleTamperState && tamperVerdict ? (
              <span
                className="readout-badge readout-badge-crimson verifier-mono"
                data-testid="v3-tamper-chip"
                data-tamper-status={tamperVerdict.kind}
              >
                {tamperVerdict.label}
              </span>
            ) : (
              <span className="readout-muted">
                {isLocked ? 'Locked' : verified ? 'Click Flip 1 Bit' : 'Pending'}
              </span>
            )}
          </dd>
        </div>
      </dl>

      {visibleProofState && (
        <div className="verifier-proof-footer" data-testid="v3-proof-result" role="status">
          <div className="verifier-proof-meta">
            <span
              className={`verifier-verdict-inline ${
                verified ? 'val-emerald' : 'val-crimson'
              }`}
              data-testid="v3-verdict-chip"
            >
              {verified ? <CheckCircleIcon /> : <AlertIcon />}
              <span>
                {!verified
                  ? visibleProofState.verification.evmStatus === 'error'
                    ? `Verification Failed (EVM Error: ${visibleProofState.verification.evmError ?? 'revert/error'})`
                    : 'Verification Failed'
                  : visibleProofState.verification.evmStatus === 'verified'
                    ? 'TS + Browser EVM Verified (true)'
                    : 'TS Verified / EVM Offline CLI Replay'}
              </span>
            </span>

            {verified && (
              <code
                className="verifier-bid-id"
                data-testid="v3-bid-id"
                title={visibleProofState.publicDoc.bidId}
              >
                Bid ID {visibleProofState.publicDoc.bidId.slice(0, 10)}…{visibleProofState.publicDoc.bidId.slice(-4)}
              </code>
            )}
          </div>

          {verified ? (
            <div className="verifier-result-actions">
              <button
                type="button"
                className="subtle-action-btn"
                onClick={handleCopyCalldata}
                disabled={isLocked || !verified || busy !== 'idle'}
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
                disabled={isLocked || !verified || busy !== 'idle'}
                data-testid="v3-export-btn"
              >
                <DownloadIcon />
                <span>{custom ? 'Export admission JSON' : 'Export Public JSON'}</span>
              </button>
            </div>
          ) : (
            <p className="verifier-export-note" data-testid="v3-proof-error-detail" role="alert">
              {visibleProofState.verification.evmStatus === 'error'
                ? `Browser EVM staticcall failed: ${visibleProofState.verification.evmError ?? 'execution error or revert'} (TS valid: ${String(visibleProofState.verification.tsValid)}).`
                : `Proof replay failed checks (TS valid: ${String(visibleProofState.verification.tsValid)}, EVM status: ${visibleProofState.verification.evmStatus}).`}
            </p>
          )}

          {visibleExportStatus && (
            <p className="verifier-export-note" data-testid="v3-export-status">
              {visibleExportStatus}
            </p>
          )}
        </div>
      )}

      {visibleTamperState && tamperVerdict && (
        <div
          className="verifier-tamper-note"
          data-testid="v3-tamper-result"
          data-tamper-status={tamperVerdict.kind}
          role={
            tamperVerdict.kind === 'dual-rejected' || tamperVerdict.kind === 'unexecuted'
              ? 'status'
              : 'alert'
          }
        >
          {visibleTamperState.kind === 'result' ? (
            tamperVerdict.kind === 'evm-error' ? (
              <p className="verifier-export-note" data-testid="v3-tamper-error-detail">
                EVM did not return a clean boolean false (status: {visibleTamperState.verification.evmStatus}, cause:{' '}
                {visibleTamperState.verification.evmError ?? 'execution error/revert'}).
              </p>
            ) : (
              <div className="verifier-tamper-diff">
                <span>
                  {visibleTamperState.flippedField}: <code>…{visibleTamperState.originalZ0.slice(-8)}</code> to{' '}
                  <code>…{visibleTamperState.tamperedZ0.slice(-8)}</code>
                </span>
                <code>
                  {tamperVerdict.kind === 'dual-rejected' && visibleTamperState.verification.evmGas !== null
                    ? `${visibleTamperState.verification.evmGas.toLocaleString()} gas`
                    : `${visibleTamperState.verification.tsMs} ms TS`}
                </code>
              </div>
            )
          ) : (
            <p className="verifier-export-note" data-testid="v3-tamper-error-detail">
              {visibleTamperState.error}
            </p>
          )}
        </div>
      )}
    </section>
  )
}
