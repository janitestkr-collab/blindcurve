import { useState, type FormEvent } from 'react'
import { simulateSealedBid, type SealedBidSimulation } from '../lib/curveMath'
import { copyTextHonest, type ShaStatus } from '../lib/exportAudit'
import {
  formatPricePerMillionBnb,
  formatTokenMillions,
  formatWeiToBnb,
  parseBnbInputToWei,
  type ValidatedScenario,
} from '../lib/ssot'
import { ChevronRightIcon, CopyIcon } from './Icons'

interface LaunchInspectorProps {
  scenario: ValidatedScenario
  simulation: SealedBidSimulation | null
  onCommitBid: (sim: SealedBidSimulation | null) => void
  onOpenAudit: () => void
  shaVerified: boolean
  shaStatus?: ShaStatus
}

export function LaunchInspector({
  scenario,
  simulation,
  onCommitBid,
  onOpenAudit,
  shaVerified,
  shaStatus,
}: LaunchInspectorProps) {
  const defaultInput = scenario.mode === '4STOCK' ? '0.15' : '0.35'
  const [bidInput, setBidInput] = useState(defaultInput)
  const [inputError, setInputError] = useState<string | null>(null)
  const [copyStatus, setCopyStatus] = useState<'idle' | 'copied' | 'failed'>('idle')
  const [trackedMode, setTrackedMode] = useState(scenario.mode)

  if (trackedMode !== scenario.mode) {
    setTrackedMode(scenario.mode)
    setBidInput(defaultInput)
    setInputError(null)
    setCopyStatus('idle')
  }

  const effectiveStatus: ShaStatus = shaStatus ?? (shaVerified ? 'verified' : 'verifying')
  const activeSimulation = shaVerified ? simulation : null

  const activePriceNum = activeSimulation
    ? activeSimulation.newPriceNum
    : scenario.blindBatch.priceWeiPerToken.numerator
  const activePriceDen = activeSimulation
    ? activeSimulation.newPriceDen
    : scenario.blindBatch.priceWeiPerToken.denominator

  const baselinePriceLabel = formatPricePerMillionBnb(
    scenario.blindBatch.priceWeiPerToken.numerator,
    scenario.blindBatch.priceWeiPerToken.denominator,
    5
  )
  const clearingPriceLabel = formatPricePerMillionBnb(activePriceNum, activePriceDen, 5)
  const publicMevBnb = formatWeiToBnb(scenario.publicSequential.frontRunMevWei, 3)
  const blindMevBnb = formatWeiToBnb(scenario.blindBatch.frontRunMevWei, 2)
  const blindExitPnlBnb = formatWeiToBnb(scenario.blindBatch.frontExit.netWei, 3)
  const capBnb = formatWeiToBnb(scenario.capWei, 2)
  const baseTotal = scenario.retailCount + scenario.botCount

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault()
    if (!shaVerified) return
    const parsed = parseBnbInputToWei(bidInput)
    if (!parsed.ok) {
      setInputError(parsed.error)
      return
    }
    setInputError(null)
    setCopyStatus('idle')
    const result = simulateSealedBid(scenario, parsed.wei)
    onCommitBid(result)
  }

  const handleCapBreachPreset = () => {
    if (!shaVerified) return
    const breachAmount = scenario.mode === '4STOCK' ? '0.35' : '0.80'
    setBidInput(breachAmount)
    setInputError(null)
    setCopyStatus('idle')
    const parsed = parseBnbInputToWei(breachAmount)
    if (parsed.ok) {
      onCommitBid(simulateSealedBid(scenario, parsed.wei))
    }
  }

  const handleReset = () => {
    setBidInput(defaultInput)
    setInputError(null)
    setCopyStatus('idle')
    onCommitBid(null)
  }

  const handleCopyHash = async () => {
    if (!simulation) return
    const ok = await copyTextHonest(simulation.commitment)
    setCopyStatus(ok ? 'copied' : 'failed')
    setTimeout(() => setCopyStatus('idle'), 2400)
  }

  return (
    <aside className="surface-panel inspector-panel" aria-labelledby="inspector-heading">
      <div className="inspector-head">
        <h2 id="inspector-heading" className="inspector-title">
          {scenario.mode === '4STOCK' ? '4STOCK Launch Inspector' : 'Meme Batch Inspector'}
        </h2>
      </div>

      <dl className="metric-list">
        <div className="metric-row">
          <dt className="metric-label">
            {activeSimulation ? 'Simulated Clearing Price' : 'Clearing Price'}
          </dt>
          <dd className="metric-value" data-testid="inspector-clearing-price">
            {clearingPriceLabel} BNB
            <span className="metric-sub">
              {activeSimulation
                ? `Local Simulated Bid (Uniform Clearing: ${baselinePriceLabel})`
                : 'Uniform clearing per 1M tokens'}
            </span>
          </dd>
        </div>

        <div className="metric-row">
          <dt className="metric-label">Within-Batch Ordering MEV</dt>
          <dd className="metric-value" data-testid="inspector-sniper-mev">
            {blindMevBnb} BNB
            <span className="metric-sub">
              vs {publicMevBnb} BNB public (post-batch PnL: {blindExitPnlBnb} BNB)
            </span>
          </dd>
        </div>

        <div className="metric-row">
          <dt className="metric-label">Sealed Bids</dt>
          <dd className="metric-value" data-testid="inspector-sealed-bids">
            {!shaVerified
              ? effectiveStatus === 'verifying'
                ? 'Verifying proof'
                : effectiveStatus === 'error'
                  ? 'SHA-256 Error'
                  : 'Unverified'
              : activeSimulation
                ? `${scenario.blindBatch.auditedWallets} verified + 1 simulated`
                : `${scenario.blindBatch.auditedWallets} verified`}
            <span className="metric-sub">
              {!shaVerified
                ? 'Awaiting SHA-256 verification'
                : activeSimulation
                  ? `${scenario.blindBatch.auditedWallets} pinned · +1 local simulation`
                  : `${scenario.retailCount} retail, ${scenario.botCount} bots`}
            </span>
          </dd>
        </div>

        <div className="metric-row">
          <dt className="metric-label">Cap Compliance</dt>
          <dd
            className={`metric-value ${
              !shaVerified
                ? effectiveStatus === 'verifying'
                  ? 'metric-value-amber'
                  : 'metric-value-crimson'
                : activeSimulation?.capBreached
                  ? 'metric-value-amber'
                  : 'metric-value-emerald'
            }`}
            data-testid="inspector-cap-compliance"
          >
            {!shaVerified
              ? effectiveStatus === 'verifying'
                ? 'Pending check'
                : 'Unverified'
              : activeSimulation?.capBreached
                ? `${scenario.blindBatch.auditedWallets}/${baseTotal} + 1 clipped`
                : `${scenario.blindBatch.auditedWallets}/${baseTotal} pass`}
            <span className="metric-sub">Wallet cap {capBnb} BNB</span>
          </dd>
        </div>
      </dl>

      <form className="bid-form" onSubmit={handleSubmit} noValidate>
        <div className="bid-form-head">
          <label htmlFor="sealed-bid-input" className="bid-label">
            Submit Sealed Bid
          </label>
          <button
            type="button"
            className="text-link-btn"
            onClick={handleCapBreachPreset}
            disabled={!shaVerified}
            data-testid="cap-breach-btn"
          >
            Test Cap Breach
          </button>
        </div>

        <div className="input-box">
          <input
            id="sealed-bid-input"
            type="text"
            inputMode="decimal"
            value={bidInput}
            onChange={(e) => {
              setBidInput(e.target.value)
              if (inputError) setInputError(null)
            }}
            className="bid-input"
            aria-describedby="bid-helper-slot"
            aria-invalid={inputError !== null}
            placeholder={defaultInput}
            disabled={!shaVerified}
            data-testid="sealed-bid-input"
          />
          <span className="input-unit" aria-hidden="true">
            BNB
          </span>
        </div>

        <div
          id="bid-helper-slot"
          className={`helper-slot ${inputError ? 'helper-slot-error' : ''}`}
          role={inputError ? 'alert' : 'status'}
          data-testid="bid-helper-slot"
        >
          {inputError
            ? inputError
            : `v1 local 52nd-wallet preview with cap clipping (max cap ${capBnb} BNB). For strict v3 ZK + EVM admission, use the verifier panel.`}
        </div>

        <button
          type="submit"
          className="secondary-btn primary-cta-full"
          disabled={!shaVerified}
          data-testid="seal-commit-btn"
        >
          Seal &amp; Commit
        </button>
      </form>

      {activeSimulation && (
        <div className="bid-result-well" data-testid="sealed-bid-result" role="status">
          <div className="bid-result-row">
            <strong>
              {activeSimulation.capBreached ? 'Cap Clipped to Limit' : 'Commitment Sealed'}
            </strong>
            <button
              type="button"
              className="text-link-btn"
              onClick={handleReset}
              data-testid="reset-bid-btn"
            >
              Reset
            </button>
          </div>

          <div className="bid-result-row">
            <span>Accepted / Refunded</span>
            <span className="viewkey-mono">
              {formatWeiToBnb(activeSimulation.acceptedWei, 3)} / {formatWeiToBnb(activeSimulation.refundedExcessWei, 3)} BNB
            </span>
          </div>

          <div className="bid-result-row">
            <span>Est. Uniform Fill</span>
            <span className="viewkey-mono">
              {formatTokenMillions(activeSimulation.userTokenAtoms, 3)} tokens
            </span>
          </div>

          <div className="bid-result-actions">
            <code className="bid-hash-line" title={activeSimulation.commitment}>
              {activeSimulation.commitment}
            </code>
            <button
              type="button"
              className="subtle-action-btn"
              onClick={handleCopyHash}
              data-testid="copy-commitment-btn"
            >
              <CopyIcon />
              <span>
                {copyStatus === 'copied'
                  ? 'Copied'
                  : copyStatus === 'failed'
                    ? 'Failed'
                    : 'Copy'}
              </span>
            </button>
          </div>
        </div>
      )}

      <details className="scope-disclosure" data-testid="scope-disclosure">
        <summary className="scope-summary">
          <span>Threat Model &amp; Simulated Scope</span>
          <ChevronRightIcon className="scope-chevron" />
        </summary>
        <div className="scope-body">
          <p>
            Offline synthetic replay on BSC Chain ID 56. No live RPC, mainnet order flow, gas,
            protocol fee, or production key custody is claimed.
          </p>
          <p>
            Solidity contracts (v2 hook/verifier/bidProof and v3 admission/total) compile locally with solc 0.8.30 (Cancun, 200 runs) and run on EthereumJS EVM (warm precompiles, no RPC). OpenFour Hook is a proposed local adapter; verify official Hub addresses, ABI, fees, and custody before any deployment.
          </p>
          <p>
            Public inputs include wallet, tier cap, and Merkle path. Operator plaintext access at reveal, censorship resistance, private transport, and symmetric key custody remain external trust assumptions. Experimental BN254 proofs are unaudited.
          </p>
          <button
            type="button"
            className="subtle-action-btn"
            onClick={onOpenAudit}
          >
            Inspect Full Audit Proof
          </button>
        </div>
      </details>
    </aside>
  )
}
