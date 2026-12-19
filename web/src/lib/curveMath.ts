import {
  abiEncodeStatic,
  bytesToHex,
  CHAIN_ID,
  computeSealedCommitment,
  generateRandomBytes32,
  hexToBytes,
  keccak256,
  keccakLabel,
  uint256Bytes,
  UNIT,
  type Hex,
} from './crypto'
import {
  pricePerMillionBnbNumber,
  type ScenarioMode,
  type ValidatedPool,
  type ValidatedScenario,
} from './ssot'

export interface CurvePoint {
  supplyM: number
  pricePerM: number
  label?: string
}

export interface BidStepPoint {
  bidIndex: number
  isBot: boolean
  publicPricePerM: number
  batchCumulativePricePerM: number
}

export interface CurveSeriesData {
  publicPoints: readonly CurvePoint[]
  blindPoints: readonly CurvePoint[]
  bidSteps: readonly BidStepPoint[]
  clearingSupplyM: number
  clearingPricePerM: number
  clearingPriceNum: bigint
  clearingPriceDen: bigint
  baselineClearingSupplyM: number
  baselineClearingPricePerM: number
  maxSupplyM: number
  maxPricePerM: number
  minBidPricePerM: number
  maxBidPricePerM: number
  peakPublicPricePerM: number
  peakPublicSupplyM: number
  publicExitSupplyM: number
  publicExitPricePerM: number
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
  exactMatch: boolean
  walletAllocationMatched: boolean
  settlementRootMatched: boolean
  computedSettlementRoot: Hex
}

export interface SyntheticAuditRow {
  wallet: Hex
  role: 'Retail' | 'Bot Coalition'
  tierCapWei: bigint
  paidWei: bigint
  tokenAtoms: bigint
  capCompliant: boolean
  saltHash: Hex
}

const SETTLED_TAG = keccakLabel('BlindCurve.Settlement.v1')
const compareHex = (a: Hex, b: Hex) => (a < b ? -1 : a > b ? 1 : 0)

// Exact Hamilton (largest-remainder) apportionment matching core/src/curve.ts atom-for-atom
export function apportion(
  total: bigint,
  rows: readonly { bidder: Hex; weight: bigint }[]
): Map<Hex, bigint> {
  const sum = rows.reduce((s, r) => s + r.weight, 0n)
  const amounts = new Map<Hex, bigint>()
  if (total <= 0n || sum <= 0n) {
    return amounts
  }
  let dust = total
  const ranks = rows
    .map(({ bidder, weight }) => {
      const q = (total * weight) / sum
      amounts.set(bidder, q)
      dust -= q
      return { bidder, rem: (total * weight) % sum }
    })
    .sort((a, b) =>
      a.rem === b.rem ? compareHex(a.bidder, b.bidder) : a.rem > b.rem ? -1 : 1
    )
  for (const { bidder } of ranks) {
    if (dust <= 0n) break
    amounts.set(bidder, (amounts.get(bidder) ?? 0n) + 1n)
    dust -= 1n
  }
  return amounts
}

function merkleParent(a: Hex, b: Hex): Hex {
  const left = a.toLowerCase() as Hex
  const right = b.toLowerCase() as Hex
  const [first, second] = left < right ? [left, right] : [right, left]
  const combined = new Uint8Array(64)
  combined.set(hexToBytes(first, 32), 0)
  combined.set(hexToBytes(second, 32), 32)
  return keccak256(combined)
}

function computeMerkleRoot(leaves: readonly Hex[]): Hex {
  if (leaves.length === 0) {
    return '0x0000000000000000000000000000000000000000000000000000000000000000'
  }
  let level = leaves.map((leaf) => leaf.toLowerCase() as Hex).sort()
  while (level.length > 1) {
    const next: Hex[] = []
    for (let i = 0; i < level.length; i += 2) {
      next.push(
        i + 1 === level.length ? level[i] : merkleParent(level[i], level[i + 1])
      )
    }
    level = next
  }
  return level[0]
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
  // Exact marginal price in BNB per 1M tokens = (x / y) * 1e6 (rounded half-up to 7 decimals)
  const scale = 10_000_000n
  const scaled = (pool.x * 1_000_000n * scale + pool.y / 2n) / pool.y
  return Number(scaled) / 10_000_000
}

function soldSupplyMillions(initialY: bigint, currentY: bigint): number {
  const sold = initialY - currentY
  const divisor = 10n ** 24n
  const scale = 1_000_000n
  const scaled = (sold * scale + divisor / 2n) / divisor
  return Number(scaled) / 1_000_000
}

export function buildCurveSeries(
  scenario: ValidatedScenario,
  addedUserWei = 0n
): CurveSeriesData {
  const initial = scenario.initialPool
  const orders = getSyntheticOrders(scenario.mode)
  const bots = orders.slice(48)
  const retail = orders.slice(0, 48)

  // Public sequential mempool path: exact unwarped constant-product marginal prices & sold supply
  const frontOrder = [...bots, ...retail]
  let pubPool: ValidatedPool = { ...initial }
  let botTokens = 0n
  let cumAcceptedWei = 0n

  const initialPricePerM = marginalPricePerMillion(initial)
  const publicPoints: CurvePoint[] = [
    {
      supplyM: 0,
      pricePerM: initialPricePerM,
      label: 'Initial Pool',
    },
  ]

  const bidSteps: BidStepPoint[] = [
    {
      bidIndex: 0,
      isBot: false,
      publicPricePerM: initialPricePerM,
      batchCumulativePricePerM: initialPricePerM,
    },
  ]

  let peakPublicPricePerM = initialPricePerM
  let peakPublicSupplyM = 0

  for (let i = 0; i < frontOrder.length; i++) {
    const o = frontOrder[i]
    const res = poolBuy(pubPool, o.acceptedWei)
    pubPool = res.pool
    cumAcceptedWei += o.acceptedWei
    if (o.role === 'Bot Coalition') {
      botTokens += res.tokens
    }
    const supplyM = soldSupplyMillions(initial.y, pubPool.y)
    const exactMarginal = marginalPricePerMillion(pubPool)
    if (exactMarginal > peakPublicPricePerM) {
      peakPublicPricePerM = exactMarginal
      peakPublicSupplyM = supplyM
    }
    const cumBatchQuote = poolBuy(initial, cumAcceptedWei)
    const batchCumulativePricePerM =
      cumBatchQuote.tokens > 0n
        ? pricePerMillionBnbNumber(cumBatchQuote.cost * UNIT, cumBatchQuote.tokens, 5)
        : initialPricePerM
    bidSteps.push({
      bidIndex: i + 1,
      isBot: o.role === 'Bot Coalition',
      publicPricePerM: exactMarginal,
      batchCumulativePricePerM,
    })
    // Sample exact unwarped pool coordinates after each bot buy, every 4th retail buy, and final buy
    if (i <= 2 || i % 4 === 0 || i === frontOrder.length - 1) {
      publicPoints.push({
        supplyM,
        pricePerM: exactMarginal,
        label: i === 2 ? 'After 3 Bots' : i === frontOrder.length - 1 ? 'Peak Before Exit' : undefined,
      })
    }
  }

  // Exact post-exit pool coordinate after bot coalition dumps (real supply falls back to 20.522M / 276.712M)
  const exit = poolSell(pubPool, botTokens)
  const publicExitSupplyM = soldSupplyMillions(initial.y, exit.pool.y)
  const publicExitPricePerM = marginalPricePerMillion(exit.pool)
  publicPoints.push({
    supplyM: publicExitSupplyM,
    pricePerM: publicExitPricePerM,
    label: 'After Bot Exit',
  })

  // Baseline uniform clearing coordinate (exact rational round half-up, matching labels)
  const baselineCollected = scenario.receipt.collectedWei
  const baselineTokens = scenario.receipt.tokensOut
  const baselineClearingSupplyM = soldSupplyMillions(initial.y, initial.y - baselineTokens)
  const baselineClearingPricePerM =
    baselineTokens > 0n
      ? pricePerMillionBnbNumber(
          scenario.blindBatch.priceWeiPerToken.numerator,
          scenario.blindBatch.priceWeiPerToken.denominator,
          5
        )
      : initialPricePerM

  // Active BlindCurve uniform clearing coordinate (pinned proof or pinned + local simulated bid)
  const totalCollected = baselineCollected + addedUserWei
  const clearingQuote =
    addedUserWei > 0n
      ? poolBuy(initial, totalCollected)
      : { cost: baselineCollected, tokens: baselineTokens, pool: scenario.blindBatch.finalPoolBeforeExit }
  const clearingSupplyM = soldSupplyMillions(initial.y, clearingQuote.pool.y)
  const clearingPriceNum =
    addedUserWei > 0n
      ? clearingQuote.cost * UNIT
      : scenario.blindBatch.priceWeiPerToken.numerator
  const clearingPriceDen =
    addedUserWei > 0n
      ? clearingQuote.tokens > 0n
        ? clearingQuote.tokens
        : 1n
      : scenario.blindBatch.priceWeiPerToken.denominator
  const clearingPricePerM =
    clearingQuote.tokens > 0n
      ? pricePerMillionBnbNumber(clearingPriceNum, clearingPriceDen, 5)
      : initialPricePerM

  // Flat uniform clearing price across the entire filled supply [0 .. clearingSupplyM]
  // (No exponential warping and no virtual extension beyond clearingSupplyM)
  const blindPoints: CurvePoint[] = [
    {
      supplyM: 0,
      pricePerM: clearingPricePerM,
      label: 'Uniform Start',
    },
    {
      supplyM: clearingSupplyM,
      pricePerM: clearingPricePerM,
      label: addedUserWei > 0n ? 'Local Simulated Clearing' : 'Uniform Clearing Price',
    },
  ]

  const maxSupplyM = Math.max(clearingSupplyM, peakPublicSupplyM, 1) * 1.12
  const maxPricePerM = Math.max(peakPublicPricePerM, clearingPricePerM, 0.001) * 1.18
  const minBidPricePerM = Math.min(initialPricePerM, clearingPricePerM) * 0.94
  const maxBidPricePerM = Math.max(peakPublicPricePerM, clearingPricePerM, 0.001) * 1.07

  return {
    publicPoints,
    blindPoints,
    bidSteps,
    clearingSupplyM,
    clearingPricePerM,
    clearingPriceNum,
    clearingPriceDen,
    baselineClearingSupplyM,
    baselineClearingPricePerM,
    maxSupplyM,
    maxPricePerM,
    minBidPricePerM,
    maxBidPricePerM,
    peakPublicPricePerM,
    peakPublicSupplyM,
    publicExitSupplyM,
    publicExitPricePerM,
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
  const orders52 = [
    ...getSyntheticOrders(scenario.mode).map((o) => ({
      bidder: o.wallet,
      weight: o.acceptedWei,
    })),
    { bidder, weight: acceptedWei },
  ]
  const paid52 = apportion(newQuote.cost, orders52)
  const tokens52 = apportion(
    newTokensOut,
    orders52.map((o) => ({ bidder: o.bidder, weight: paid52.get(o.bidder) ?? 0n }))
  )
  const userTokenAtoms = acceptedWei > 0n ? (tokens52.get(bidder) ?? 0n) : 0n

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
  const orders = getSyntheticOrders(scenario.mode).map((o, i) => ({ ...o, fixtureIndex: i }))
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

  // Recompute exact per-wallet Hamilton apportionment under the shuffled order
  const shuffledPaid = apportion(
    quote.cost,
    ordered.map((o) => ({ bidder: o.wallet, weight: o.acceptedWei }))
  )
  const shuffledTokens = apportion(
    quote.tokens,
    ordered.map((o) => ({ bidder: o.wallet, weight: shuffledPaid.get(o.wallet) ?? 0n }))
  )

  // Compare per-wallet allocations against the receipt totals apportioned canonically
  const receiptPaid =
    scenario.receipt.collectedWei > 0n
      ? apportion(
          scenario.receipt.collectedWei,
          orders.map((o) => ({ bidder: o.wallet, weight: o.acceptedWei }))
        )
      : new Map<Hex, bigint>()
  const receiptTokens =
    scenario.receipt.tokensOut > 0n && scenario.receipt.collectedWei > 0n
      ? apportion(
          scenario.receipt.tokensOut,
          orders.map((o) => ({ bidder: o.wallet, weight: receiptPaid.get(o.wallet) ?? 0n }))
        )
      : new Map<Hex, bigint>()

  let walletAllocationMatched =
    shuffledPaid.size === orders.length &&
    shuffledTokens.size === orders.length &&
    receiptTokens.size === orders.length
  if (walletAllocationMatched) {
    for (const o of orders) {
      if (
        shuffledPaid.get(o.wallet) !== receiptPaid.get(o.wallet) ||
        shuffledTokens.get(o.wallet) !== receiptTokens.get(o.wallet)
      ) {
        walletAllocationMatched = false
        break
      }
    }
  }

  // Recompute exact settlement Merkle root from all 51 per-wallet fills
  const leaves: Hex[] = ordered.map((o) => {
    const salt = keccakLabel(`Synthetic.${scenario.mode}.${o.fixtureIndex}`)
    const saltHash = keccak256(hexToBytes(salt, 32))
    const commitment = computeSealedCommitment({
      launchId: scenario.receipt.launchId,
      bidder: o.wallet,
      maxBnbWei: o.depositWei,
      maxPriceWei: 10n ** 12n,
      salt,
      epoch: scenario.receipt.epoch,
    })
    const amountWei = shuffledPaid.get(o.wallet) ?? 0n
    const tokenAtoms = shuffledTokens.get(o.wallet) ?? 0n
    return keccak256(
      abiEncodeStatic(
        SETTLED_TAG,
        CHAIN_ID,
        scenario.receipt.launchId,
        scenario.receipt.epoch,
        commitment,
        o.wallet,
        amountWei,
        tokenAtoms,
        saltHash
      )
    )
  })
  const computedSettlementRoot = computeMerkleRoot(leaves)
  const settlementRootMatched =
    computedSettlementRoot.toLowerCase() === scenario.receipt.settlementRoot.toLowerCase()

  const weiDelta = quote.cost - scenario.receipt.collectedWei
  const tokenDelta = quote.tokens - scenario.receipt.tokensOut
  const exactMatch =
    weiDelta === 0n &&
    tokenDelta === 0n &&
    walletAllocationMatched &&
    settlementRootMatched

  return {
    permutationName: PERMUTATION_LABELS[idx],
    orderIndex: idx,
    collectedWei: quote.cost,
    tokensOut: quote.tokens,
    weiDelta,
    tokenDelta,
    priceMatched: exactMatch,
    exactMatch,
    walletAllocationMatched,
    settlementRootMatched,
    computedSettlementRoot,
  }
}

export function getSampleAuditedWallets(scenario: ValidatedScenario): readonly SyntheticAuditRow[] {
  const totalCollected = scenario.receipt.collectedWei
  const totalTokens = scenario.receipt.tokensOut
  if (totalCollected <= 0n || totalTokens <= 0n) {
    return []
  }

  const orders = getSyntheticOrders(scenario.mode)
  const paidMap = apportion(
    totalCollected,
    orders.map((o) => ({ bidder: o.wallet, weight: o.acceptedWei }))
  )
  const tokenMap = apportion(
    totalTokens,
    orders.map((o) => ({ bidder: o.wallet, weight: paidMap.get(o.wallet) ?? 0n }))
  )

  // Pick 6 representative wallets across tiers (3 retail incl. tiered cap + 3 bot coalition)
  const indices = [0, 1, 12, 48, 49, 50]
  return indices.map((idx) => {
    const o = orders[idx]
    const paidWei = paidMap.get(o.wallet) ?? 0n
    const tokenAtoms = tokenMap.get(o.wallet) ?? 0n
    const salt = keccakLabel(`Synthetic.${scenario.mode}.${idx}`)
    const saltHash = keccak256(hexToBytes(salt, 32))
    return {
      wallet: o.wallet,
      role: o.role,
      tierCapWei: o.capWei,
      paidWei,
      tokenAtoms,
      capCompliant: paidWei <= o.capWei && paidWei <= scenario.capWei,
      saltHash,
    }
  })
}
