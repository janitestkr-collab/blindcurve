import { useMemo } from 'react'
import { buildCurveSeries, type ShuffleCheckResult } from '../lib/curveMath'
import type { ShaStatus } from '../lib/exportAudit'
import {
  formatPpmPercent,
  formatPricePerMillionBnb,
  formatWeiToBnb,
  type ValidatedScenario,
} from '../lib/ssot'
import { ShuffleIcon } from './Icons'

interface BondingCurveChartProps {
  scenario: ValidatedScenario
  userAddedWei: bigint
  attackReplayKey: number
  shuffleResult: ShuffleCheckResult | null
  onShuffleOrder: () => void
  shaVerified: boolean
  shaStatus?: ShaStatus
}

const CHART_W = 680
const CHART_H = 264
const PAD_L = 58
const PAD_R = 16
const PAD_T = 18
const PAD_B = 38
const PLOT_W = CHART_W - PAD_L - PAD_R
const PLOT_H = CHART_H - PAD_T - PAD_B
const TOTAL_BIDS = 51

export function BondingCurveChart({
  scenario,
  userAddedWei,
  attackReplayKey,
  shuffleResult,
  onShuffleOrder,
  shaVerified,
  shaStatus,
}: BondingCurveChartProps) {
  const effectiveStatus: ShaStatus = shaStatus ?? (shaVerified ? 'verified' : 'verifying')
  const series = useMemo(
    () => buildCurveSeries(scenario, userAddedWei),
    [scenario, userAddedWei]
  )

  const minPrice = series.minBidPricePerM
  const maxPrice = series.maxBidPricePerM
  const priceSpan = Math.max(maxPrice - minPrice, 0.0001)

  const toX = (bidIdx: number) =>
    PAD_L + Math.min(1, Math.max(0, bidIdx / TOTAL_BIDS)) * PLOT_W
  const toY = (price: number) =>
    PAD_T + PLOT_H - Math.min(1, Math.max(0, (price - minPrice) / priceSpan)) * PLOT_H

  const steps = series.bidSteps

  // Exact stepped public bonding curve (3 bots first, then 48 ascending retail bids)
  const steppedPublicPath = useMemo(() => {
    if (steps.length === 0) return ''
    const parts: string[] = [
      `M ${toX(0).toFixed(1)} ${toY(steps[0].publicPricePerM).toFixed(1)}`,
    ]
    for (let i = 1; i < steps.length; i++) {
      const y = toY(steps[i].publicPricePerM).toFixed(1)
      const x = toX(steps[i].bidIndex).toFixed(1)
      parts.push(`V ${y} H ${x}`)
    }
    return parts.join(' ')
  }, [steps, minPrice, priceSpan])

  // Exact cumulative sealed-batch demand progression ending at uniform clearing price
  const batchCurvePath = useMemo(() => {
    if (steps.length === 0) return ''
    return steps
      .map(
        (pt, i) =>
          `${i === 0 ? 'M' : 'L'} ${toX(pt.bidIndex).toFixed(1)} ${toY(pt.batchCumulativePricePerM).toFixed(1)}`
      )
      .join(' ')
  }, [steps, minPrice, priceSpan])

  // Softly shaded crimson retail sniper premium wedge (bids 3..51)
  const sniperWedgePath = useMemo(() => {
    if (steps.length <= 3) return ''
    const parts: string[] = [
      `M ${toX(3).toFixed(1)} ${toY(steps[3].publicPricePerM).toFixed(1)}`,
    ]
    for (let i = 4; i < steps.length; i++) {
      parts.push(
        `V ${toY(steps[i].publicPricePerM).toFixed(1)} H ${toX(steps[i].bidIndex).toFixed(1)}`
      )
    }
    for (let i = steps.length - 1; i >= 3; i--) {
      parts.push(
        `L ${toX(steps[i].bidIndex).toFixed(1)} ${toY(steps[i].batchCumulativePricePerM).toFixed(1)}`
      )
    }
    parts.push('Z')
    return parts.join(' ')
  }, [steps, minPrice, priceSpan])

  const yTicks = [0, 0.333, 0.666, 1].map((ratio) => {
    const value = minPrice + ratio * priceSpan
    return {
      y: toY(value),
      label: value.toFixed(scenario.mode === '4STOCK' ? 2 : 3),
    }
  })

  const xTicks = [1, 10, 20, 30, 40, 51].map((bid) => ({
    x: toX(bid),
    label: String(bid),
  }))

  const clearingY = toY(series.clearingPricePerM)
  const baselineY = toY(series.baselineClearingPricePerM)
  const botStep = steps[3] ?? steps[0]
  const botX = toX(3)
  const botY = toY(botStep.publicPricePerM)

  const wedgeAnchorIdx = 42
  const wedgeStep = steps[wedgeAnchorIdx] ?? steps[steps.length - 1]
  const wedgeLabelX = toX(wedgeAnchorIdx)
  const wedgeLabelY = Math.min(
    clearingY - 40,
    toY(wedgeStep.publicPricePerM) + 26
  )

  const publicMevBnb = formatWeiToBnb(scenario.publicSequential.frontRunMevWei, 3)
  const premiumPct = formatPpmPercent(scenario.publicSequential.retailPricePremiumPpm, 2)
  const baselinePriceLabel = formatPricePerMillionBnb(
    scenario.blindBatch.priceWeiPerToken.numerator,
    scenario.blindBatch.priceWeiPerToken.denominator,
    5
  )
  const activeClearingPriceLabel = formatPricePerMillionBnb(
    series.clearingPriceNum,
    series.clearingPriceDen,
    5
  )
  const isSimulatedBid = userAddedWei > 0n

  const statusChipClass = shaVerified
    ? 'status-chip-verified'
    : effectiveStatus === 'verifying'
      ? 'status-chip-warning'
      : 'status-chip-error'
  const statusChipLabel = shaVerified
    ? 'Verified Replay'
    : effectiveStatus === 'error'
      ? 'SHA-256 Error'
      : effectiveStatus === 'mismatch'
        ? 'SHA-256 Mismatch'
        : 'Verifying Proof'

  const shuffleExact =
    shuffleResult !== null &&
    shuffleResult.exactMatch &&
    shuffleResult.priceMatched &&
    shuffleResult.weiDelta === 0n &&
    shuffleResult.tokenDelta === 0n

  return (
    <section className="surface-panel chart-panel" aria-labelledby="chart-heading">
      <div className="chart-head">
        <div className="chart-title-wrap">
          <h2 id="chart-heading" className="chart-title">
            Sealed Batch vs. Public Bonding Curve
          </h2>
          <p className="chart-subtitle">
            Stepped public marginal price vs. cumulative clearing path
          </p>
        </div>
        <span
          role="status"
          className={`status-chip ${statusChipClass}`}
          data-testid="clearing-status-chip"
        >
          {statusChipLabel}
        </span>
      </div>

      <div className="chart-canvas-wrap">
        <svg
          className="curve-svg"
          viewBox={`0 0 ${CHART_W} ${CHART_H}`}
          role="img"
          aria-label={`Stepped public bonding curve vs sealed batch uniform clearing for ${scenario.title}: public mempool ordering MEV of ${publicMevBnb} BNB versus 0.00 BNB within-batch ordering MEV`}
        >
          {/* Subtle Horizontal Gridlines & Y Ticks */}
          {yTicks.map((tick, idx) => (
            <g key={idx}>
              <line
                x1={PAD_L}
                y1={tick.y}
                x2={CHART_W - PAD_R}
                y2={tick.y}
                className="svg-grid-line"
              />
              <text
                x={PAD_L - 8}
                y={tick.y + 4}
                textAnchor="end"
                className="svg-axis-text"
              >
                {tick.label}
              </text>
            </g>
          ))}

          {/* X Axis Line & Sparse Ticks */}
          <line
            x1={PAD_L}
            y1={PAD_T + PLOT_H}
            x2={CHART_W - PAD_R}
            y2={PAD_T + PLOT_H}
            className="svg-axis-line"
          />
          {xTicks.map((tick) => (
            <g key={tick.label}>
              <line
                x1={tick.x}
                y1={PAD_T + PLOT_H}
                x2={tick.x}
                y2={PAD_T + PLOT_H + 5}
                className="svg-axis-line"
              />
              <text
                x={tick.x}
                y={PAD_T + PLOT_H + 17}
                textAnchor="middle"
                className="svg-axis-text"
              >
                {tick.label}
              </text>
            </g>
          ))}

          {/* X Axis Caption & Bot Exit Supply Disclosure */}
          <text
            x={PAD_L + PLOT_W / 2}
            y={CHART_H - 4}
            textAnchor="middle"
            className="svg-axis-caption"
          >
            Sealed bids (1..51)
          </text>
          <text
            x={CHART_W - PAD_R}
            y={CHART_H - 4}
            textAnchor="end"
            className="svg-callout-muted"
            data-testid="chart-exit-label"
          >
            Bot Exit: {series.publicExitSupplyM.toFixed(3)}M sold
          </text>

          {/* Softly Shaded Crimson Retail Sniper Premium Wedge */}
          <path
            key={`wedge-${scenario.mode}-${attackReplayKey}`}
            d={sniperWedgePath}
            className={`svg-wedge-crimson ${attackReplayKey > 0 ? 'svg-path-public-animate' : ''}`}
          />

          {/* Baseline reference dashed line when local 52nd bid shifts uniform clearing */}
          {isSimulatedBid && (
            <line
              x1={PAD_L}
              y1={baselineY}
              x2={CHART_W - PAD_R}
              y2={baselineY}
              className="svg-path-baseline"
            />
          )}

          {/* Crisp Amber-Gold Dashed Uniform Clearing Price Line */}
          <line
            x1={PAD_L}
            y1={clearingY}
            x2={CHART_W - PAD_R}
            y2={clearingY}
            className="svg-clearing-dashed"
          />

          {/* Amber-Gold Sealed Batch Cumulative Demand Progression */}
          <path d={batchCurvePath} className="svg-path-blind" />

          {/* Exact Stepped Public Bonding Curve (3 bots + 48 ascending retail bids) */}
          <path
            key={`pub-${scenario.mode}-${attackReplayKey}`}
            d={steppedPublicPath}
            className={`svg-path-public ${attackReplayKey > 0 ? 'svg-path-public-animate' : ''}`}
          />

          {/* 3-Bot Front-Run Marker & Subtle Pointer */}
          <line
            x1={botX}
            y1={PAD_T + 56}
            x2={botX}
            y2={botY - 6}
            className="svg-pointer-line"
          />
          <circle
            cx={botX}
            cy={botY}
            r={3.5}
            className="svg-marker-public"
            data-testid="public-exit-marker"
          />

          {/* Final Uniform Clearing Marker at Bid 51 */}
          <circle
            cx={toX(TOTAL_BIDS)}
            cy={clearingY}
            r={4.5}
            className="svg-marker-clearing"
            data-testid="clearing-marker"
          />

          {/* Clean Non-Overlapping Callouts */}
          <text
            x={PAD_L + 10}
            y={PAD_T + 26}
            textAnchor="start"
            className="svg-callout-ink"
          >
            3 bots front-running
          </text>
          <text
            x={PAD_L + 10}
            y={PAD_T + 42}
            textAnchor="start"
            className="svg-callout-sub"
          >
            48 retail buyers
          </text>

          <text
            x={wedgeLabelX}
            y={Math.max(PAD_T + 26, wedgeLabelY)}
            textAnchor="middle"
            className="svg-callout-crimson-sub"
          >
            Public marginal vs.
          </text>
          <text
            x={wedgeLabelX}
            y={Math.max(PAD_T + 40, wedgeLabelY + 14)}
            textAnchor="middle"
            className="svg-callout-crimson-sub"
          >
            cumulative gap
          </text>

          <text
            x={CHART_W - PAD_R - 2}
            y={isSimulatedBid ? PAD_T + PLOT_H - 10 : Math.max(PAD_T + 14, clearingY - 8)}
            textAnchor="end"
            className="svg-callout-gold"
            data-testid="chart-clearing-label"
          >
            {isSimulatedBid
              ? `Local Simulated Bid: ${activeClearingPriceLabel} BNB / 1M (Uniform Clearing: ${baselinePriceLabel})`
              : `Final Uniform Clearing Price: ${baselinePriceLabel} BNB / 1M`}
          </text>
        </svg>
      </div>

      <div className="chart-legend" aria-label="Chart series legend" data-testid="chart-legend">
        <span className="legend-item">
          <span className="legend-line-public" aria-hidden="true" />
          <span>Public Bonding Curve (Stepped)</span>
        </span>
        <span className="legend-item">
          <span className="legend-line-gold" aria-hidden="true" />
          <span>Cumulative Clearing Path</span>
        </span>
        <span className="legend-item">
          <span className="legend-line-gold-dashed" aria-hidden="true" />
          <span>
            {isSimulatedBid
              ? `Simulated Uniform Clearing (${activeClearingPriceLabel} BNB / 1M)`
              : `Final Uniform Clearing (${activeClearingPriceLabel} BNB / 1M)`}
          </span>
        </span>
        <span className="legend-item">
          <span className="legend-swatch-crimson" aria-hidden="true" />
          <span>Public Marginal vs. Cumulative Gap</span>
        </span>
      </div>

      <p className="chart-provenance-note" data-testid="chart-order-bias-premium">
        <span className="chart-provenance-metric">Order-bias premium: +{premiumPct}</span>{' '}
        <span>(bots-first vs. bots-last retail fill)</span>
      </p>

      <div className="chart-footer-row">
        <div className="shuffle-control-group">
          <button
            type="button"
            className="shuffle-pill-btn"
            onClick={onShuffleOrder}
            disabled={!shaVerified}
            data-testid="shuffle-order-btn"
          >
            <ShuffleIcon />
            <span>Shuffle 3 Permutations</span>
          </button>
          <span className="shuffle-drift-tag">(0.00% drift)</span>
        </div>

        {shuffleResult && (
          <div className="shuffle-inline-status" data-testid="shuffle-result-strip" role="status">
            <span className="shuffle-label">
              {shuffleExact
                ? `Permutation verified: ${shuffleResult.permutationName}`
                : `Permutation mismatch: ${shuffleResult.permutationName}`}
            </span>
            <span className={shuffleExact ? 'shuffle-delta' : 'shuffle-delta-error'}>
              {shuffleExact
                ? '0 wei delta, 0 atom delta'
                : `${shuffleResult.weiDelta.toString()} wei delta, ${shuffleResult.tokenDelta.toString()} atom delta`}
            </span>
          </div>
        )}
      </div>
    </section>
  )
}
