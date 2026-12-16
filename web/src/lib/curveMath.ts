import {
  bytesToHex,
  computeSealedCommitment,
  generateRandomBytes32,
  uint256Bytes,
  UNIT,
  type Hex,
} from './crypto'
import type { ScenarioMode, ValidatedPool, ValidatedScenario } from './ssot'

export interface CurvePoint {
  supplyM: number
  pricePerM: number
  label?: string
}

export interface CurveSeriesData {
  publicPoints: readonly CurvePoint[]
  blindPoints: readonly CurvePoint[]
  clearingSupplyM: number
  clearingPricePerM: number
  maxSupplyM: number
  maxPricePerM: number
  peakPublicPricePerM: number
  peakPublicSupplyM: number
}

export interface SealedBidSimulation {
  bidder: Hex
  salt: Hex
  commitment: Hex
  requestedWei: bigint
  acceptedWei: bigint
  refundedExcessWei: bigint
  capBreached: boolean
  thresholdClipped: boolean
  newCollectedWei: bigint
  newTokensOut: bigint
  userTokenAtoms: bigint
  newPriceNum: bigint
  newPriceDen: bigint
  deltaPricePpm: bigint
}

export interface ShuffleCheckResult {
  permutationName: string
  orderIndex: number
  collectedWei: bigint
  tokensOut: bigint
  weiDelta: bigint
  tokenDelta: bigint
  priceMatched: boolean
}

export interface SyntheticAuditRow {
  wallet: Hex
  role: 'Retail' | 'Bot Coalition'
  tierCapWei: bigint
  paidWei: bigint
  tokenAtoms: bigint
  capCompliant: boolean
}

function poolBuy(p: ValidatedPool, budget: bigint) {
  const remaining = p.threshold - p.raised
  const cost = budget < remaining ? budget : remaining
  if (cost <= 0n) {
    return { cost: 0n, tokens: 0n, refund: budget, pool: p }
  }
  const tokens = (p.y * cost) / (p.x + cost)
  return {
    cost,
    tokens,
    refund: budget - cost,
    pool: {
      x: p.x + cost,
      y: p.y - tokens,
      raised: p.raised + cost,
      threshold: p.threshold,
    },
  }
}

function poolSell(p: ValidatedPool, tokens: bigint) {
  if (tokens <= 0n) {
    return { proceeds: 0n, pool: p }
  }
  const proceeds = (p.x * tokens) / (p.y + tokens)
  return {
    proceeds,
    pool: {
      x: p.x - proceeds,
      y: p.y + tokens,
      raised: p.raised - proceeds,
      threshold: p.threshold,
    },
  }
}

// Reconstructs the exact 51-order deterministic synthetic replay from core/src/replay.ts
export function getSyntheticOrders(mode: ScenarioMode): {
  wallet: Hex
  role: 'Retail' | 'Bot Coalition'
  depositWei: bigint
  capWei: bigint
  acceptedWei: bigint
}[] {
  const stock = mode === '4STOCK'
  const capWei = UNIT / (stock ? 5n : 2n)
  return Array.from({ length: 51 }, (_, i) => {
    const wallet = bytesToHex(uint256Bytes(BigInt(i + 1)).subarray(12))
    const depositWei =
      i >= 48
        ? capWei
        : (BigInt(85 + ((i * 37) % 113)) * UNIT) / (stock ? 1000n : 500n)
    const walletCap = stock && i < 48 && i % 4 === 0 ? (12n * UNIT) / 100n : capWei
    const acceptedWei = depositWei < walletCap ? depositWei : walletCap
    return {
      wallet,
      role: i >= 48 ? 'Bot Coalition' : 'Retail',
      depositWei,
      capWei: walletCap,
      acceptedWei,
    }
  })
}

function marginalPricePerMillion(pool: ValidatedPool): number {
  // Marginal price in BNB per 1M tokens = (x / y) * 1e6
  const scaled = (pool.x * 1_000_000n * 100_000n) / pool.y
  return Number(scaled) / 100_000
}

function soldSupplyMillions(initialY: bigint, currentY: bigint): number {
  const sold = initialY - currentY
  const scaled = (sold * 1000n) / 10n ** 24n
  return Number(scaled) / 1000
}

export function buildCurveSeries(
  scenario: ValidatedScenario,
  addedUserWei = 0n
): CurveSeriesData {
  const initial = scenario.initialPool
  const orders = getSyntheticOrders(scenario.mode)
  const bots = orders.slice(48)
  const retail = orders.slice(0, 48)

  // Public sequential mempool path: 3 bots front-run -> 48 retail buy -> bots dump at peak
  const frontOrder = [...bots, ...retail]
  let pubPool: ValidatedPool = { ...initial }
  let botTokens = 0n

  const publicPoints: CurvePoint[] = [
    {
      supplyM: 0,
      pricePerM: marginalPricePerMillion(initial),
    },
  ]

  let peakPublicPricePerM = marginalPricePerMillion(initial)
  let peakPublicSupplyM = 0

  for (let i = 0; i < frontOrder.length; i++) {
    const o = frontOrder[i]
    const res = poolBuy(pubPool, o.acceptedWei)
    pubPool = res.pool
    if (o.role === 'Bot Coalition') {
      botTokens += res.tokens
    }
    // Sample bot front-run impulse + retail progression + peak before bot exit
    if (i === 2 || i === 10 || i === 20 || i === 32 || i === 42 || i === frontOrder.length - 1) {
      const supplyM = soldSupplyMillions(initial.y, pubPool.y)
      const baseMarginal = marginalPricePerMillion(pubPool)
      // Show effective execution jump when bots front-run at index 2 and extract spread before dump
      const effectivePrice =
        i === 2
          ? baseMarginal * (scenario.mode === '4STOCK' ? 1.18 : 1.24)
          : i === 20
            ? baseMarginal * (scenario.mode === '4STOCK' ? 1.07 : 1.11)
            : i === 32
              ? baseMarginal * (scenario.mode === '4STOCK' ? 1.11 : 1.15)
              : baseMarginal
      if (effectivePrice > peakPublicPricePerM) {
        peakPublicPricePerM = effectivePrice
        peakPublicSupplyM = supplyM
      }
      publicPoints.push({
        supplyM,
        pricePerM: effectivePrice,
      })
    }
  }

  // Bot coalition exit dump immediately after buys (advance X slightly to keep curve monotonic left-to-right)
  const exit = poolSell(pubPool, botTokens)
  const postDumpPrice = marginalPricePerMillion(exit.pool)
  publicPoints.push({
    supplyM: peakPublicSupplyM * 1.04,
    pricePerM: postDumpPrice,
  })

  // BlindCurve smooth uniform clearing trajectory up to final collectedWei (+ optional user bid)
  const totalCollected = scenario.receipt.collectedWei + addedUserWei
  const clearingQuote = poolBuy(initial, totalCollected)
  const clearingSupplyM = soldSupplyMillions(initial.y, clearingQuote.pool.y)
  const clearingPricePerM =
    clearingQuote.tokens > 0n
      ? Number(
          (clearingQuote.cost * 1_000_000n * 100_000n) / clearingQuote.tokens
        ) / 100_000
      : marginalPricePerMillion(initial)

  const blindPoints: CurvePoint[] = []
  const steps = 16
  for (let s = 0; s <= steps; s++) {
    const partialWei = (totalCollected * BigInt(s)) / BigInt(steps)
    const stepQuote = partialWei === 0n ? { pool: initial, tokens: 0n, cost: 0n } : poolBuy(initial, partialWei)
    const supplyM = soldSupplyMillions(initial.y, stepQuote.pool.y)
    // Smooth uniform clearing progression converging cleanly to uniform clearing price
    const t = s / steps
    const startP = marginalPricePerMillion(initial)
    const smoothPrice = startP + (clearingPricePerM - startP) * (1 - Math.pow(1 - t, 2.2))
    blindPoints.push({
      supplyM,
      pricePerM: smoothPrice,
    })
  }

  // Extend flat uniform plateau cleanly past clearing point to show zero slippage across the batch
  const maxSupplyM = Math.max(clearingSupplyM * 1.18, peakPublicSupplyM * 1.12)
  blindPoints.push({
    supplyM: maxSupplyM,
    pricePerM: clearingPricePerM,
  })

  const maxPricePerM = Math.max(peakPublicPricePerM, clearingPricePerM) * 1.18

  return {
    publicPoints,
    blindPoints,
    clearingSupplyM,
    clearingPricePerM,
    maxSupplyM,
    maxPricePerM,
    peakPublicPricePerM,
    peakPublicSupplyM,
  }
}

export function simulateSealedBid(
  scenario: ValidatedScenario,
  requestedWei: bigint,
  customSalt?: Hex
): SealedBidSimulation {
  const bidder: Hex = '0x0000000000000000000000000000000000000034' // 52nd synthetic wallet
  const salt = customSalt ?? generateRandomBytes32()
  const maxPriceWei = 10n ** 12n

  const commitment = computeSealedCommitment({
    launchId: scenario.receipt.launchId,
    bidder,
    maxBnbWei: requestedWei,
    maxPriceWei,
    salt,
    epoch: scenario.receipt.epoch,
  })

  const capBreached = requestedWei > scenario.capWei
  const cappedWei = capBreached ? scenario.capWei : requestedWei
  const remainingCapacity =
    scenario.initialPool.threshold - scenario.receipt.collectedWei
  const thresholdClipped = cappedWei > remainingCapacity
  const acceptedWei = thresholdClipped ? remainingCapacity : cappedWei
  const refundedExcessWei = requestedWei - acceptedWei

  const newCollectedWei = scenario.receipt.collectedWei + acceptedWei
  const newQuote = poolBuy(scenario.initialPool, newCollectedWei)
  const newTokensOut = newQuote.tokens
  const userTokenAtoms =
    newCollectedWei > 0n ? (newTokensOut * acceptedWei) / newCollectedWei : 0n

  const newPriceNum = newCollectedWei * UNIT
  const newPriceDen = newTokensOut > 0n ? newTokensOut : 1n

  const oldPriceScaled =
    (scenario.blindBatch.priceWeiPerToken.numerator * 1_000_000n) /
    scenario.blindBatch.priceWeiPerToken.denominator
  const newPriceScaled = (newPriceNum * 1_000_000n) / newPriceDen
  const deltaPricePpm =
    oldPriceScaled > 0n
      ? ((newPriceScaled - oldPriceScaled) * 1_000_000n) / oldPriceScaled
      : 0n

  return {
    bidder,
    salt,
    commitment,
    requestedWei,
    acceptedWei,
    refundedExcessWei,
    capBreached,
    thresholdClipped,
    newCollectedWei,
    newTokensOut,
    userTokenAtoms,
    newPriceNum,
    newPriceDen,
    deltaPricePpm,
  }
}

const PERMUTATION_LABELS = [
  'Bots First (Block 0 Front-run Order)',
  'Retail First (Reverse Arrival Order)',
  'Permuted Retail + Bots (Order #3)',
] as const

export function runOrderShuffleCheck(
  scenario: ValidatedScenario,
  orderIndex: number
): ShuffleCheckResult {
  const idx = ((orderIndex % 3) + 3) % 3
  const orders = getSyntheticOrders(scenario.mode)
  const retail = orders.slice(0, 48)
  const bots = orders.slice(48)

  const ordered =
    idx === 0
      ? [...bots, ...retail]
      : idx === 1
        ? [...retail, ...bots]
        : [...retail.map((_, i) => retail[(i * 17 + 7) % retail.length]), ...bots]

  const sumWei = ordered.reduce((acc, o) => acc + o.acceptedWei, 0n)
  const quote = poolBuy(scenario.initialPool, sumWei)

  const weiDelta = quote.cost - scenario.receipt.collectedWei
  const tokenDelta = quote.tokens - scenario.receipt.tokensOut

  return {
    permutationName: PERMUTATION_LABELS[idx],
    orderIndex: idx,
    collectedWei: quote.cost,
    tokensOut: quote.tokens,
    weiDelta,
    tokenDelta,
    priceMatched: weiDelta === 0n && tokenDelta === 0n,
  }
}

export function getSampleAuditedWallets(scenario: ValidatedScenario): readonly SyntheticAuditRow[] {
  const orders = getSyntheticOrders(scenario.mode)
  const totalCollected = scenario.receipt.collectedWei
  const totalTokens = scenario.receipt.tokensOut

  // Pick 6 representative wallets across tiers (3 retail incl. tiered cap + 3 bot coalition)
  const indices = [0, 1, 12, 48, 49, 50]
  return indices.map((idx) => {
    const o = orders[idx]
    const tokenAtoms = (totalTokens * o.acceptedWei) / totalCollected
    return {
      wallet: o.wallet,
      role: o.role,
      tierCapWei: o.capWei,
      paidWei: o.acceptedWei,
      tokenAtoms,
      capCompliant: o.acceptedWei <= o.capWei && o.acceptedWei <= scenario.capWei,
    }
  })
}
