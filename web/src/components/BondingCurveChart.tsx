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

const CHART_W = 720
const CHART_H = 300
const PAD_L = 72
const PAD_R = 24
const PAD_T = 22
const PAD_B = 46
const PLOT_W = CHART_W - PAD_L - PAD_R
const PLOT_H = CHART_H - PAD_T - PAD_B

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

  const minPrice = 0
  const maxPrice = series.maxPricePerM
  const maxSupply = series.maxSupplyM

  const toX = (supplyM: number) =>
    PAD_L + Math.min(1, Math.max(0, supplyM / maxSupply)) * PLOT_W
  const toY = (price: number) =>
    PAD_T + PLOT_H - Math.min(1, Math.max(0, (price - minPrice) / (maxPrice - minPrice))) * PLOT_H

  const publicPath = series.publicPoints
    .map((pt, i) => `${i === 0 ? 'M' : 'L'} ${toX(pt.supplyM).toFixed(1)} ${toY(pt.pricePerM).toFixed(1)}`)
    .join(' ')

  const blindPath = series.blindPoints
    .map((pt, i) => `${i === 0 ? 'M' : 'L'} ${toX(pt.supplyM).toFixed(1)} ${toY(pt.pricePerM).toFixed(1)}`)
    .join(' ')

  const yTicks = [0, 0.25, 0.5, 0.75, 1].map((ratio) => {
    const value = minPrice + ratio * (maxPrice - minPrice)
    return {
      y: toY(value),
      label: value.toFixed(scenario.mode === '4STOCK' ? 2 : 3),
    }
  })

  const xTicks = [0, 0.2, 0.4, 0.6, 0.8, 1].map((ratio) => {
    const value = ratio * maxSupply
    return {
      x: toX(value),
      label: `${value.toFixed(scenario.mode === '4STOCK' ? 0 : 0)}M`,
    }
  })

  const clearingX = toX(series.clearingSupplyM)
  const clearingY = toY(series.clearingPricePerM)
  const baselineX = toX(series.baselineClearingSupplyM)
  const baselineY = toY(series.baselineClearingPricePerM)
  const peakX = toX(series.peakPublicSupplyM)
  const peakY = toY(series.peakPublicPricePerM)
  const exitX = toX(series.publicExitSupplyM)
  const exitY = toY(series.publicExitPricePerM)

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
        <h2 id="chart-heading" className="chart-title">
          Bonding Curve Performance
        </h2>
        <div className="chart-controls">
          <button
            type="button"
            className="subtle-action-btn"
            onClick={onShuffleOrder}
            disabled={!shaVerified}
            data-testid="shuffle-order-btn"
          >
            <ShuffleIcon />
            <span>Shuffle Order</span>
          </button>
          <span
            role="status"
            className={`status-chip ${statusChipClass}`}
            data-testid="clearing-status-chip"
          >
            {statusChipLabel}
          </span>
        </div>
      </div>

      <div className="chart-legend" aria-label="Chart series legend">
        <span className="legend-item">
          <span className="legend-line-crimson" aria-hidden="true" />
          <span>Public Pool Spot Price ({publicMevBnb} BNB Ordering MEV)</span>
        </span>
        <span className="legend-item">
          <span className="legend-line-emerald" aria-hidden="true" />
          <span>
            {isSimulatedBid
              ? 'Local Simulated Uniform Clearing vs Baseline SSOT'
              : 'BlindCurve Uniform Clearing (0.00 BNB Within-Batch MEV)'}
          </span>
        </span>
      </div>

      <div className="chart-canvas-wrap">
        <svg
          className="curve-svg"
          viewBox={`0 0 ${CHART_W} ${CHART_H}`}
          role="img"
          aria-label={`Bonding curve comparison for ${scenario.title}: public mempool ordering MEV of ${publicMevBnb} BNB versus BlindCurve uniform clearing with 0.00 BNB ordering MEV`}
        >
          {/* Horizontal Gridlines and Y ticks */}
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
                x={PAD_L - 10}
                y={tick.y + 4}
                textAnchor="end"
                className="svg-axis-text"
              >
                {tick.label}
              </text>
            </g>
          ))}

          {/* X Axis line and ticks */}
          <line
            x1={PAD_L}
            y1={PAD_T + PLOT_H}
            x2={CHART_W - PAD_R}
            y2={PAD_T + PLOT_H}
            className="svg-axis-line"
          />
          {xTicks.map((tick, idx) => (
            <text
              key={idx}
              x={tick.x}
              y={PAD_T + PLOT_H + 20}
              textAnchor="middle"
              className="svg-axis-text"
            >
              {tick.label}
            </text>
          ))}

          {/* Axis Captions */}
          <text
            x={18}
            y={PAD_T + PLOT_H / 2}
            textAnchor="middle"
            transform={`rotate(-90 18 ${PAD_T + PLOT_H / 2})`}
            className="svg-axis-caption"
          >
            Price (BNB / 1M)
          </text>
          <text
            x={PAD_L + PLOT_W / 2}
            y={CHART_H - 6}
            textAnchor="middle"
            className="svg-axis-caption"
          >
            Token Supply Sold
          </text>

          {/* Public Mempool Sniper Attack Trajectory (exact constant-product spot price) */}
          <path
            key={`pub-${scenario.mode}-${attackReplayKey}`}
            d={publicPath}
            className={`svg-path-public ${attackReplayKey > 0 ? 'svg-path-public-animate' : ''}`}
          />

          {/* Exact Bot Exit Endpoint Marker */}
          <circle
            cx={exitX}
            cy={exitY}
            r={4.5}
            className="svg-marker-crimson"
            data-testid="public-exit-marker"
          />

          {/* Baseline SSOT reference when a local simulated bid shifts the uniform clearing point */}
          {isSimulatedBid && (
            <>
              <line
                x1={toX(0)}
                y1={baselineY}
                x2={baselineX}
                y2={baselineY}
                className="svg-path-baseline"
              />
              <circle
                cx={baselineX}
                cy={baselineY}
                r={4.5}
                className="svg-marker-baseline"
              />
            </>
          )}

          {/* BlindCurve Uniform Clearing Trajectory (exact unwarped flat clearing price to filled supply) */}
          <path d={blindPath} className="svg-path-blind" />

          {/* Clearing Marker */}
          <circle
            cx={clearingX}
            cy={clearingY}
            r={isSimulatedBid ? 6.5 : 5.5}
            className={isSimulatedBid ? 'svg-marker-user' : 'svg-marker-emerald'}
            data-testid="clearing-marker"
          />

          {/* Callouts positioned cleanly inside bounds */}
          <text
            x={Math.min(Math.max(peakX, PAD_L + 135), CHART_W - PAD_R - 145)}
            y={Math.max(peakY - 12, PAD_T + 14)}
            textAnchor="middle"
            className="svg-callout-crimson"
          >
            +{premiumPct} Retail Premium ({publicMevBnb} BNB MEV)
          </text>

          <text
            x={Math.max(exitX - 10, PAD_L + 130)}
            y={exitY - 7}
            textAnchor="end"
            className="svg-callout-crimson-sub"
            data-testid="chart-exit-label"
          >
            Bot Exit: {series.publicExitSupplyM.toFixed(3)}M sold
          </text>

          <text
            x={Math.min(Math.max(clearingX, PAD_L + 195), CHART_W - PAD_R - 185)}
            y={Math.min(clearingY + 24, PAD_T + PLOT_H - 10)}
            textAnchor="middle"
            className={isSimulatedBid ? 'svg-callout-user' : 'svg-callout-emerald'}
            data-testid="chart-clearing-label"
          >
            {isSimulatedBid
              ? `Local Simulated Bid: ${activeClearingPriceLabel} BNB / 1M (Baseline SSOT: ${baselinePriceLabel})`
              : `Baseline SSOT Clearing: ${baselinePriceLabel} BNB / 1M (0.00 BNB MEV)`}
          </text>
        </svg>
      </div>

      {shuffleResult && (
        <div className="shuffle-strip" data-testid="shuffle-result-strip" role="status">
          <span className="shuffle-label">
            {shuffleExact
              ? `Permutation verified: ${shuffleResult.permutationName}`
              : `Permutation mismatch: ${shuffleResult.permutationName}`}
          </span>
          <span className={shuffleExact ? 'shuffle-delta' : 'shuffle-delta-error'}>
            {shuffleExact
              ? '0 wei delta, 0 atom delta (exact invariance across 51 wallets & root)'
              : `${shuffleResult.weiDelta.toString()} wei delta, ${shuffleResult.tokenDelta.toString()} atom delta (allocation / root mismatch)`}
          </span>
        </div>
      )}
    </section>
  )
}
