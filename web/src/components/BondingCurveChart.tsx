import { useMemo } from 'react'
import { buildCurveSeries, type ShuffleCheckResult } from '../lib/curveMath'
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
}: BondingCurveChartProps) {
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
  const peakX = toX(series.peakPublicSupplyM)
  const peakY = toY(series.peakPublicPricePerM)

  const publicMevBnb = formatWeiToBnb(scenario.publicSequential.frontRunMevWei, 3)
  const premiumPct = formatPpmPercent(scenario.publicSequential.retailPricePremiumPpm, 2)
  const clearingPriceLabel = formatPricePerMillionBnb(
    scenario.blindBatch.priceWeiPerToken.numerator,
    scenario.blindBatch.priceWeiPerToken.denominator,
    5
  )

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
            data-testid="shuffle-order-btn"
          >
            <ShuffleIcon />
            <span>Shuffle Order</span>
          </button>
          <span
            role="status"
            className={`status-chip ${shaVerified ? 'status-chip-verified' : 'status-chip-warning'}`}
            data-testid="clearing-status-chip"
          >
            {shaVerified ? 'Verified Replay' : 'Verifying Proof'}
          </span>
        </div>
      </div>

      <div className="chart-legend" aria-label="Chart series legend">
        <span className="legend-item">
          <span className="legend-line-crimson" aria-hidden="true" />
          <span>Public Mempool ({publicMevBnb} BNB Sniper MEV)</span>
        </span>
        <span className="legend-item">
          <span className="legend-line-emerald" aria-hidden="true" />
          <span>BlindCurve Sealed Clearing (0.00 BNB MEV, Uniform Price)</span>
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

          {/* Public Mempool Sniper Attack Trajectory */}
          <path
            key={`pub-${scenario.mode}-${attackReplayKey}`}
            d={publicPath}
            className={`svg-path-public ${attackReplayKey > 0 ? 'svg-path-public-animate' : ''}`}
          />

          {/* BlindCurve Uniform Clearing Trajectory */}
          <path d={blindPath} className="svg-path-blind" />

          {/* Clearing Marker */}
          <circle
            cx={clearingX}
            cy={clearingY}
            r={userAddedWei > 0n ? 6.5 : 5.5}
            className={userAddedWei > 0n ? 'svg-marker-user' : 'svg-marker-emerald'}
          />

          {/* Callouts positioned cleanly inside bounds */}
          <text
            x={Math.min(Math.max(peakX, PAD_L + 135), CHART_W - PAD_R - 135)}
            y={Math.max(peakY - 10, PAD_T + 14)}
            textAnchor="middle"
            className="svg-callout-crimson"
          >
            +{premiumPct} Retail Premium ({publicMevBnb} BNB MEV)
          </text>

          <text
            x={Math.min(Math.max(clearingX, PAD_L + 165), CHART_W - PAD_R - 155)}
            y={Math.min(clearingY + 24, PAD_T + PLOT_H - 12)}
            textAnchor="middle"
            className="svg-callout-emerald"
          >
            Uniform Clearing: {clearingPriceLabel} BNB / 1M (0% MEV)
          </text>
        </svg>
      </div>

      {shuffleResult && (
        <div className="shuffle-strip" data-testid="shuffle-result-strip" role="status">
          <span className="shuffle-label">
            Permutation verified: {shuffleResult.permutationName}
          </span>
          <span className="shuffle-delta">
            {shuffleResult.weiDelta.toString()} wei delta, {shuffleResult.tokenDelta.toString()} atom delta (exact invariance)
          </span>
        </div>
      )}
    </section>
  )
}
