import { useEffect, useMemo, useRef, useState } from 'react'
import { getSampleAuditedWallets } from '../lib/curveMath'
import {
  exportAuditMarkdownGuarded,
  exportProofJsonGuarded,
  type ShaStatus,
} from '../lib/exportAudit'
import {
  formatPpmPercent,
  formatPricePerMillionBnb,
  formatTokenMillions,
  formatWeiToBnb,
  type ValidatedClearingProof,
  type ValidatedScenario,
} from '../lib/ssot'
import { EVIDENCE_MANIFEST, type VerifiedV3EvidenceState } from '../lib/v3Evidence'
import {
  AlertIcon,
  BlindCurveMark,
  CheckCircleIcon,
  CloseIcon,
  DownloadIcon,
  KeyIcon,
  UserActorIcon,
} from './Icons'

interface AuditProofDialogProps {
  open: boolean
  onClose: () => void
  proof: ValidatedClearingProof | null
  scenario: ValidatedScenario | null
  rawProofText: string
  shaStatus: ShaStatus
  shaVerified?: boolean
  computedSha256: string | null
  schemaError: string | null
  v3Evidence?: VerifiedV3EvidenceState
}

export function AuditProofDialog({
  open,
  onClose,
  proof,
  scenario,
  rawProofText,
  shaStatus,
  shaVerified = true,
  computedSha256,
  schemaError,
  v3Evidence,
}: AuditProofDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const [viewKeyUnlocked, setViewKeyUnlocked] = useState(false)
  const [exportFeedback, setExportFeedback] = useState<string | null>(null)

  const isVerified =
    shaVerified &&
    shaStatus === 'verified' &&
    proof !== null &&
    scenario !== null &&
    schemaError === null

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return

    if (open && !dialog.open) {
      if (typeof dialog.showModal === 'function') {
        dialog.showModal()
      } else {
        dialog.setAttribute('open', '')
      }
    } else if (!open && dialog.open) {
      dialog.close()
    }
  }, [open])

  // Modern Web Guidance light-dismiss fallback for browsers without HTMLDialogElement.prototype.closedBy
  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return

    const handleClose = () => {
      dialog.returnValue = ''
      setExportFeedback(null)
      onClose()
    }

    dialog.addEventListener('close', handleClose)

    if (!('closedBy' in HTMLDialogElement.prototype)) {
      let pressedOutside = false
      const isOutside = (e: PointerEvent) => {
        const r = dialog.getBoundingClientRect()
        return (
          e.clientX < r.left ||
          e.clientX > r.right ||
          e.clientY < r.top ||
          e.clientY > r.bottom
        )
      }
      const onPointerDown = (e: PointerEvent) => {
        pressedOutside = isOutside(e)
      }
      const onPointerUp = (e: PointerEvent) => {
        if (pressedOutside && isOutside(e) && dialog.open) {
          dialog.close()
        }
      }
      dialog.addEventListener('pointerdown', onPointerDown)
      dialog.addEventListener('pointerup', onPointerUp)
      return () => {
        dialog.removeEventListener('close', handleClose)
        dialog.removeEventListener('pointerdown', onPointerDown)
        dialog.removeEventListener('pointerup', onPointerUp)
      }
    }

    return () => {
      dialog.removeEventListener('close', handleClose)
    }
  }, [onClose])

  const sampleWallets = useMemo(
    () =>
      open && isVerified && scenario && scenario.receipt.collectedWei > 0n
        ? getSampleAuditedWallets(scenario)
        : [],
    [open, isVerified, scenario]
  )

  const handleExportMd = () => {
    const effectiveStatus: ShaStatus = isVerified
      ? shaStatus
      : shaStatus === 'verified'
        ? 'mismatch'
        : shaStatus
    const res = exportAuditMarkdownGuarded({
      shaStatus: effectiveStatus,
      proof: isVerified ? proof : null,
      scenario: isVerified ? scenario : null,
      verifiedSha256: isVerified ? computedSha256 : null,
    })
    setExportFeedback(res.ok ? `Prepared download: ${res.filename}` : res.error)
  }

  const handleExportJson = () => {
    const effectiveStatus: ShaStatus = isVerified
      ? shaStatus
      : shaStatus === 'verified'
        ? 'mismatch'
        : shaStatus
    const res = exportProofJsonGuarded({
      shaStatus: effectiveStatus,
      proof: isVerified ? proof : null,
      rawProofText,
    })
    setExportFeedback(
      res.ok ? `Prepared download: ${res.filename} (${res.byteLength} bytes)` : res.error
    )
  }

  const publicMevBnb = scenario
    ? formatWeiToBnb(scenario.publicSequential.frontRunMevWei, 3)
    : '0.000'
  const blindMevBnb = scenario
    ? formatWeiToBnb(scenario.blindBatch.frontRunMevWei, 2)
    : '0.00'
  const blindExitPnlBnb = scenario
    ? formatWeiToBnb(scenario.blindBatch.frontExit.netWei, 3)
    : '0.000'
  const premiumPct = scenario
    ? formatPpmPercent(scenario.publicSequential.retailPricePremiumPpm, 2)
    : '0.00%'
  const uniformPrice = scenario
    ? formatPricePerMillionBnb(
        scenario.blindBatch.priceWeiPerToken.numerator,
        scenario.blindBatch.priceWeiPerToken.denominator,
        5
      )
    : '0.00000'

  // Normalized scaleX ratios (0..1) for horizontal bars without width transitions
  const mevScale = scenario
    ? Math.min(1, Number(scenario.publicSequential.frontRunMevWei) / 2e18 + 0.32)
    : 0.5
  const premiumScale = scenario
    ? Math.min(1, Number(scenario.publicSequential.retailPricePremiumPpm) / 140_000 + 0.12)
    : 0.3

  const v3StatusLabel = !isVerified
    ? 'locked: parent proof unverified'
    : v3Evidence?.status === 'verified'
      ? 'SHA verified'
      : v3Evidence?.status ?? 'pending'

  return (
    <dialog
      ref={dialogRef}
      id="audit-proof-dialog"
      className="audit-dialog"
      aria-labelledby="audit-dialog-title"
      data-testid="audit-proof-dialog"
      {...({ closedby: 'any' } as Record<string, string>)}
    >
      <div className="dialog-top">
        <div className="brand">
          <BlindCurveMark className="brand-mark" />
          <span className="brand-name">BlindCurve</span>
        </div>
        <button
          type="button"
          className="dialog-close-btn"
          aria-label="Close audit proof dialog"
          onClick={() => dialogRef.current?.close()}
          data-testid="close-audit-btn"
        >
          <CloseIcon />
        </button>
      </div>

      <div className="dialog-content">
        <h1 id="audit-dialog-title" className="dialog-title">
          Threat Model &amp; Verifiable Clearing Proof
        </h1>

        {/* 4 Status Pills — strictly gated on shaStatus === 'verified' & schema validation */}
        <div className="pill-strip" data-testid="audit-status-pills">
          {isVerified && scenario ? (
            <>
              <span className="proof-pill proof-pill-emerald">
                <CheckCircleIcon />
                <span>{blindMevBnb} BNB Sniper MEV</span>
              </span>
              <span className="proof-pill proof-pill-emerald">
                <CheckCircleIcon />
                <span>
                  {scenario.blindBatch.auditedWallets}/{scenario.retailCount + scenario.botCount} Commitments Valid
                </span>
              </span>
              <span className="proof-pill">
                <span>Uniform Price {uniformPrice} BNB / 1M</span>
              </span>
              <span className="proof-pill">
                <span>OpenFour 6-Module Hook</span>
              </span>
            </>
          ) : (
            <span className="proof-pill proof-pill-crimson" role="alert" data-testid="unverified-pill">
              <AlertIcon />
              <span>
                {schemaError
                  ? `Schema invalid: ${schemaError}`
                  : shaStatus === 'mismatch'
                    ? 'SHA-256 digest mismatch: exports disabled'
                    : shaStatus === 'error'
                      ? 'SHA-256 Error: verification failed, exports disabled'
                      : 'Verifying Proof SHA-256 digest'}
              </span>
            </span>
          )}
        </div>

        {/* Versioned Evidence Separation: v1 replay / v2 EVM+ZK / v3 unified admission + total */}
        <section className="dialog-section" aria-labelledby="evidence-tiers-heading">
          <h2 id="evidence-tiers-heading" className="dialog-section-title">
            Evidence artifacts separated by verification layer (v1 / v2 / v3)
          </h2>
          <div className="viewkey-panel" data-testid="evidence-tiers-table">
            <table className="viewkey-table evidence-table" aria-label="Versioned verification evidence summary">
              <thead>
                <tr>
                  <th>Layer</th>
                  <th>Artifact</th>
                  <th>Scope &amp; Execution</th>
                  <th>SHA-256 (prefix)</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td><strong>v1 Replay</strong></td>
                  <td className="viewkey-mono">clearing_proof.json</td>
                  <td>51x2 synthetic clearing + core HKDF/AES-256-GCM audit</td>
                  <td className="viewkey-mono" title={EVIDENCE_MANIFEST.artifacts.clearingProof.sha256}>
                    {EVIDENCE_MANIFEST.artifacts.clearingProof.sha256.slice(0, 14)}…
                  </td>
                </tr>
                <tr>
                  <td><strong>v2 EVM+ZK</strong></td>
                  <td className="viewkey-mono">evm_zk_proof.json</td>
                  <td>solc 0.8.30 Cancun (3 contracts), 102 ABI checks + 2 v2 range proofs</td>
                  <td className="viewkey-mono" title={EVIDENCE_MANIFEST.artifacts.evmZkProof.sha256}>
                    {EVIDENCE_MANIFEST.artifacts.evmZkProof.sha256.slice(0, 14)}…
                  </td>
                </tr>
                <tr>
                  <td><strong>v3 Unified</strong></td>
                  <td className="viewkey-mono">admission_v3.json + receipt_v3.json</td>
                  <td>
                    Single C + mandatory admit/freeze/open/clearV3, 102 v3 proofs + full-fill total receipt (
                    <span data-testid="audit-v3-status">{v3StatusLabel}</span>)
                  </td>
                  <td className="viewkey-mono" title={EVIDENCE_MANIFEST.artifacts.receiptV3.sha256}>
                    {EVIDENCE_MANIFEST.artifacts.receiptV3.sha256.slice(0, 14)}…
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>

        {/* 4-Row Actor Visibility Matrix + Selective View-Key Decrypt Toggle */}
        <section className="dialog-section" aria-labelledby="actor-matrix-heading">
          <div className="dialog-section-head">
            <h2 id="actor-matrix-heading" className="dialog-section-title">
              Actor visibility matrix
            </h2>
            <button
              type="button"
              className="subtle-action-btn"
              onClick={() => setViewKeyUnlocked((v) => !v)}
              aria-pressed={viewKeyUnlocked}
              disabled={!isVerified}
              data-testid="viewkey-toggle-btn"
            >
              <KeyIcon />
              <span>
                {viewKeyUnlocked
                  ? 'Hide Synthetic Sample Preview'
                  : 'Synthetic Sample Preview (No Browser Decrypt)'}
              </span>
            </button>
          </div>

          <div className="actor-list">
            <div className="actor-row">
              <span className="actor-name-wrap">
                <UserActorIcon className="actor-icon-accent" />
                <span>Public Observer</span>
              </span>
              <span className="actor-detail">
                Public wallet, tier cap, Merkle path, commitment C, roots P/R &amp; aggregate total proof (full-fill only)
              </span>
            </div>
            <div className="actor-row">
              <span className="actor-name-wrap">
                <AlertIcon className="actor-icon-crimson" />
                <span>MEV Sniper Bot</span>
              </span>
              <span className="actor-detail">
                Public metadata + own bid only; 0.00 BNB within-batch ordering MEV (post-batch PnL remains separate)
              </span>
            </div>
            <div className="actor-row">
              <span className="actor-name-wrap">
                <CheckCircleIcon className="actor-icon-amber" />
                <span>Launchpad Operator</span>
              </span>
              <span className="actor-detail">
                Sees plaintext bid, salt &amp; cap/price limits at reveal &amp; settlement; trusted for censorship resistance &amp; key custody
              </span>
            </div>
            <div className="actor-row">
              <span className="actor-name-wrap">
                <KeyIcon className="actor-icon-emerald" />
                <span>Compliance Auditor (View Key)</span>
              </span>
              <span className="actor-detail">
                Opens wallet, paid BNB, cap flag, salt hash &amp; exact token atoms (HKDF + AES-256-GCM in core)
              </span>
            </div>
          </div>

          {viewKeyUnlocked && isVerified && scenario && (
            <div className="viewkey-panel" data-testid="viewkey-decrypted-panel">
              <p className="viewkey-disclosure" data-testid="viewkey-disclosure">
                Synthetic Sample Preview (no browser AES-256-GCM decrypt). Core runs HKDF-SHA256 + AES-256-GCM; rows below match core Hamilton-apportioned atoms exactly.
              </p>
              <table className="viewkey-table" aria-label="Synthetic sample compliance audit rows">
                <thead>
                  <tr>
                    <th>Synthetic Wallet</th>
                    <th>Role</th>
                    <th>Paid BNB</th>
                    <th>Tier Cap</th>
                    <th>Allocated</th>
                    <th>Salt Hash</th>
                    <th>Cap Check</th>
                  </tr>
                </thead>
                <tbody>
                  {sampleWallets.map((row) => (
                    <tr key={row.wallet}>
                      <td className="viewkey-mono">
                        {row.wallet.slice(0, 6)}…{row.wallet.slice(-4)}
                      </td>
                      <td>{row.role}</td>
                      <td className="viewkey-mono">{formatWeiToBnb(row.paidWei, 3)}</td>
                      <td className="viewkey-mono">{formatWeiToBnb(row.tierCapWei, 2)}</td>
                      <td className="viewkey-mono" title={`${row.tokenAtoms.toString()} atoms`}>
                        {formatTokenMillions(row.tokenAtoms, 2)}
                      </td>
                      <td className="viewkey-mono" title={row.saltHash}>
                        {row.saltHash.slice(0, 6)}…{row.saltHash.slice(-4)}
                      </td>
                      <td className="viewkey-pass">{row.capCompliant ? 'Pass' : 'Violation'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {/* Public Mempool vs BlindCurve Replay Apple-Health Bars */}
        <section className="dialog-section" aria-labelledby="replay-bars-heading">
          <h2 id="replay-bars-heading" className="dialog-section-title">
            Public mempool vs BlindCurve replay
          </h2>

          <div className="bar-group">
            <div className="bar-row">
              <span className="bar-label">Sniper Ordering MEV</span>
              <div className="bar-tracks" aria-hidden="true">
                <div className="bar-track">
                  <div
                    className="bar-fill bar-fill-crimson"
                    style={{ transform: `scaleX(${mevScale.toFixed(3)})` }}
                  />
                </div>
                <div className="bar-track">
                  <div
                    className="bar-fill bar-fill-emerald"
                    style={{ transform: 'scaleX(0.02)' }}
                  />
                </div>
              </div>
              <div className="bar-metrics">
                <span className="bar-metric-public">{publicMevBnb} BNB Public</span>
                <span className="bar-metric-blind">
                  {blindMevBnb} BNB BlindCurve (post-batch PnL: {blindExitPnlBnb} BNB)
                </span>
              </div>
            </div>

            <div className="bar-row">
              <span className="bar-label">Retail Price Premium</span>
              <div className="bar-tracks" aria-hidden="true">
                <div className="bar-track">
                  <div
                    className="bar-fill bar-fill-crimson"
                    style={{ transform: `scaleX(${premiumScale.toFixed(3)})` }}
                  />
                </div>
                <div className="bar-track">
                  <div
                    className="bar-fill bar-fill-emerald"
                    style={{ transform: 'scaleX(0.02)' }}
                  />
                </div>
              </div>
              <div className="bar-metrics">
                <span className="bar-metric-public">+{premiumPct} Public</span>
                <span className="bar-metric-blind">0.00% BlindCurve</span>
              </div>
            </div>

            <div className="bar-row">
              <span className="bar-label">Reserve Conservation</span>
              <div className="bar-tracks" aria-hidden="true">
                <div className="bar-track">
                  <div
                    className="bar-fill bar-fill-emerald"
                    style={{ transform: isVerified ? 'scaleX(1)' : 'scaleX(0.02)' }}
                  />
                </div>
              </div>
              <div className="bar-metrics">
                <span className="bar-metric-blind">
                  {isVerified ? '100.000% verified (0 wei residual)' : 'Unverified'}
                </span>
              </div>
            </div>
          </div>
        </section>

        {/* Bottom Scope & Limitations Disclosure */}
        <section className="dialog-section" aria-labelledby="scope-limits-heading">
          <h2 id="scope-limits-heading" className="dialog-section-title">
            Scope &amp; trust assumptions
          </h2>
          <p className="scope-inline-text" data-testid="audit-scope-limits">
            Public inputs include wallet address, tier cap, and Merkle path. Operator retains plaintext access at reveal, censorship risk, and symmetric view-key custody; external authentication, private transport, and escrow custody are assumed outside this repository. BN254 v2/v3 proofs are unaudited experimental cryptography; EVM gas reflects local EthereumJS Cancun execution (warm ECADD/ECMUL, no RPC or mainnet fees). 0.00 BNB measures within-batch ordering advantage on the synthetic batch only; regular post-batch exit PnL remains separate.
          </p>
        </section>
      </div>

      <div className="dialog-footer">
        <div className="dialog-scope-note" role="status" data-testid="export-feedback">
          {exportFeedback
            ? exportFeedback
            : 'Synthetic Benchmark & Proposed Local OpenFour Adapter (BSC Chain ID 56, offline replay).'}
        </div>

        <div className="dialog-actions">
          <button
            type="button"
            className="secondary-btn"
            onClick={handleExportMd}
            disabled={!isVerified}
            data-testid="export-md-btn"
          >
            <DownloadIcon />
            <span>Export Audit MD</span>
          </button>
          <button
            type="button"
            className="dark-export-btn"
            onClick={handleExportJson}
            disabled={!isVerified}
            data-testid="export-json-btn"
          >
            <DownloadIcon />
            <span>Export Proof JSON</span>
          </button>
        </div>
      </div>
    </dialog>
  )
}
