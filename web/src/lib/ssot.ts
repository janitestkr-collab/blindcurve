import type { Hex } from './crypto'

export const EXPECTED_PROOF_SHA256 =
  '6d66f3c4d87df633623244621c8ef38547f45e992372060fb19d7a1f612841b9'

export type ScenarioMode = '4STOCK' | 'MEME'

export interface ValidatedPool {
  x: bigint
  y: bigint
  raised: bigint
  threshold: bigint
}

export interface ValidatedExit {
  finalPool: ValidatedPool
  netWei: bigint
  proceedsWei: bigint
  spentWei: bigint
  tokenAtoms: bigint
}

export interface ValidatedScenario {
  mode: ScenarioMode
  title: string
  retailCount: number
  botCount: number
  capWei: bigint
  bondWei: bigint
  initialPool: ValidatedPool
  savedWei: bigint
  receipt: {
    collectedWei: bigint
    eligibilityRoot: Hex
    epoch: bigint
    launchId: Hex
    migrate: boolean
    settlementRoot: Hex
    tokensOut: bigint
  }
  syntheticHook: {
    chainId: bigint
    data: Hex
    routeDigest: Hex
  }
  publicSequential: {
    front: { exit: ValidatedExit; retailAtoms: bigint }
    back: { exit: ValidatedExit; retailAtoms: bigint }
    frontRunMevWei: bigint
    retailPricePremiumPpm: bigint
    retailTokenShortfallPpm: bigint
  }
  blindBatch: {
    auditedWallets: number
    permutationsChecked: number
    priceWeiPerToken: { numerator: bigint; denominator: bigint }
    finalPoolBeforeExit: ValidatedPool
    frontExit: ValidatedExit
    backExit: ValidatedExit
    frontRunMevWei: bigint
    orderingAdvantagePpm: bigint
    retailAtoms: bigint
    escrowWei: bigint
    returnedWei: bigint
    forfeitedWei: bigint
    weiResidual: bigint
    tokenResidual: bigint
    curveRounding: bigint
  }
}

export interface ValidatedClearingProof {
  version: string
  chainId: bigint
  synthetic: boolean
  tokenDecimals: number
  scope: string
  mevDefinition: string
  modules: {
    token: string
    vault: string
    curve: string
    trade: string
    migration: string
    customData: string
  }
  scenarios: readonly ValidatedScenario[]
}

export type ValidationResult =
  | { ok: true; data: ValidatedClearingProof }
  | { ok: false; error: string }

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function readString(obj: Record<string, unknown>, key: string): string | null {
  const v = obj[key]
  return typeof v === 'string' && v.length > 0 ? v : null
}

function readBool(obj: Record<string, unknown>, key: string): boolean | null {
  const v = obj[key]
  return typeof v === 'boolean' ? v : null
}

function readSafeInt(obj: Record<string, unknown>, key: string): number | null {
  const v = obj[key]
  return typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : null
}

function readBigInt(
  obj: Record<string, unknown>,
  key: string,
  allowNegative = false
): bigint | null {
  const v = obj[key]
  if (typeof v !== 'string') return null
  const pattern = allowNegative ? /^-?\d+$/ : /^\d+$/
  if (!pattern.test(v)) return null
  try {
    return BigInt(v)
  } catch {
    return null
  }
}

function readHex(
  obj: Record<string, unknown>,
  key: string,
  exactBytes?: number
): Hex | null {
  const v = obj[key]
  if (typeof v !== 'string' || !/^0x[0-9a-fA-F]+$/.test(v) || v.length % 2 !== 0) {
    return null
  }
  if (exactBytes !== undefined && v.length !== exactBytes * 2 + 2) {
    return null
  }
  return v as Hex
}

function parsePool(raw: unknown): ValidatedPool | null {
  if (!isRecord(raw)) return null
  const x = readBigInt(raw, 'x')
  const y = readBigInt(raw, 'y')
  const raised = readBigInt(raw, 'raised')
  const threshold = readBigInt(raw, 'threshold')
  if (x === null || y === null || raised === null || threshold === null) return null
  if (x <= 0n || y <= 0n || threshold <= 0n) return null
  return { x, y, raised, threshold }
}

function parseExit(raw: unknown): ValidatedExit | null {
  if (!isRecord(raw)) return null
  const finalPool = parsePool(raw.finalPool)
  const netWei = readBigInt(raw, 'netWei', true)
  const proceedsWei = readBigInt(raw, 'proceedsWei')
  const spentWei = readBigInt(raw, 'spentWei')
  const tokenAtoms = readBigInt(raw, 'tokenAtoms')
  if (
    !finalPool ||
    netWei === null ||
    proceedsWei === null ||
    spentWei === null ||
    tokenAtoms === null
  ) {
    return null
  }
  return { finalPool, netWei, proceedsWei, spentWei, tokenAtoms }
}

function parseScenario(raw: unknown): ValidatedScenario | null {
  if (!isRecord(raw)) return null
  const modeRaw = readString(raw, 'mode')
  if (modeRaw !== '4STOCK' && modeRaw !== 'MEME') return null
  const title = readString(raw, 'title')
  const retailCount = readSafeInt(raw, 'retailCount')
  const botCount = readSafeInt(raw, 'botCount')
  const capWei = readBigInt(raw, 'capWei')
  const bondWei = readBigInt(raw, 'bondWei')
  const savedWei = readBigInt(raw, 'savedWei')
  const initialPool = parsePool(raw.initialPool)

  if (
    !title ||
    retailCount === null ||
    botCount === null ||
    capWei === null ||
    bondWei === null ||
    savedWei === null ||
    !initialPool
  ) {
    return null
  }

  if (!isRecord(raw.receipt)) return null
  const collectedWei = readBigInt(raw.receipt, 'collectedWei')
  const eligibilityRoot = readHex(raw.receipt, 'eligibilityRoot', 32)
  const epoch = readBigInt(raw.receipt, 'epoch')
  const launchId = readHex(raw.receipt, 'launchId', 32)
  const migrate = readBool(raw.receipt, 'migrate')
  const settlementRoot = readHex(raw.receipt, 'settlementRoot', 32)
  const tokensOut = readBigInt(raw.receipt, 'tokensOut')
  if (
    collectedWei === null ||
    collectedWei <= 0n ||
    !eligibilityRoot ||
    epoch === null ||
    !launchId ||
    migrate === null ||
    !settlementRoot ||
    tokensOut === null ||
    tokensOut <= 0n
  ) {
    return null
  }

  if (!isRecord(raw.syntheticHook)) return null
  const hookChainId = readBigInt(raw.syntheticHook, 'chainId')
  const hookData = readHex(raw.syntheticHook, 'data')
  const routeDigest = readHex(raw.syntheticHook, 'routeDigest', 32)
  if (hookChainId === null || !hookData || !routeDigest) return null

  if (!isRecord(raw.publicSequential)) return null
  if (!isRecord(raw.publicSequential.front) || !isRecord(raw.publicSequential.back)) return null
  const pubFrontExit = parseExit(raw.publicSequential.front.exit)
  const pubFrontRetail = readBigInt(raw.publicSequential.front, 'retailAtoms')
  const pubBackExit = parseExit(raw.publicSequential.back.exit)
  const pubBackRetail = readBigInt(raw.publicSequential.back, 'retailAtoms')
  const pubMev = readBigInt(raw.publicSequential, 'frontRunMevWei')
  const retailPricePremiumPpm = readBigInt(raw.publicSequential, 'retailPricePremiumPpm')
  const retailTokenShortfallPpm = readBigInt(raw.publicSequential, 'retailTokenShortfallPpm')
  if (
    !pubFrontExit ||
    pubFrontRetail === null ||
    !pubBackExit ||
    pubBackRetail === null ||
    pubMev === null ||
    retailPricePremiumPpm === null ||
    retailTokenShortfallPpm === null
  ) {
    return null
  }

  if (!isRecord(raw.blindBatch)) return null
  const bb = raw.blindBatch
  if (!isRecord(bb.priceWeiPerToken)) return null
  const priceNum = readBigInt(bb.priceWeiPerToken, 'numerator')
  const priceDen = readBigInt(bb.priceWeiPerToken, 'denominator')
  const auditedWallets = readSafeInt(bb, 'auditedWallets')
  const permutationsChecked = readSafeInt(bb, 'permutationsChecked')
  const finalPoolBeforeExit = parsePool(bb.finalPoolBeforeExit)
  const blindFrontExit = parseExit(bb.frontExit)
  const blindBackExit = parseExit(bb.backExit)
  const blindMev = readBigInt(bb, 'frontRunMevWei')
  const orderingAdvantagePpm = readBigInt(bb, 'orderingAdvantagePpm')
  const blindRetailAtoms = readBigInt(bb, 'retailAtoms')
  const escrowWei = readBigInt(bb, 'escrowWei')
  const returnedWei = readBigInt(bb, 'returnedWei')
  const forfeitedWei = readBigInt(bb, 'forfeitedWei')
  const weiResidual = readBigInt(bb, 'weiResidual')
  const tokenResidual = readBigInt(bb, 'tokenResidual')
  const curveRounding = readBigInt(bb, 'curveRounding')

  if (
    priceNum === null ||
    priceDen === null ||
    priceDen <= 0n ||
    auditedWallets === null ||
    permutationsChecked === null ||
    !finalPoolBeforeExit ||
    !blindFrontExit ||
    !blindBackExit ||
    blindMev === null ||
    orderingAdvantagePpm === null ||
    blindRetailAtoms === null ||
    escrowWei === null ||
    returnedWei === null ||
    forfeitedWei === null ||
    weiResidual === null ||
    tokenResidual === null ||
    curveRounding === null
  ) {
    return null
  }

  // Exact reserve, quote, threshold, migration & curve-rounding conservation invariants
  const raisedDelta = finalPoolBeforeExit.raised - initialPool.raised
  const expectedQuoteTokens = (initialPool.y * collectedWei) / (initialPool.x + collectedWei)
  const expectedCurveRounding =
    finalPoolBeforeExit.x * finalPoolBeforeExit.y - initialPool.x * initialPool.y
  const escrowBalanced = escrowWei === collectedWei + returnedWei + forfeitedWei
  const poolBalanced =
    collectedWei > 0n &&
    initialPool.x > initialPool.raised &&
    initialPool.raised < initialPool.threshold &&
    finalPoolBeforeExit.threshold === initialPool.threshold &&
    raisedDelta === collectedWei &&
    finalPoolBeforeExit.raised <= finalPoolBeforeExit.threshold &&
    migrate === (finalPoolBeforeExit.raised >= finalPoolBeforeExit.threshold) &&
    finalPoolBeforeExit.x - initialPool.x === collectedWei &&
    initialPool.y - finalPoolBeforeExit.y === tokensOut &&
    expectedQuoteTokens === tokensOut &&
    expectedCurveRounding >= 0n &&
    expectedCurveRounding < finalPoolBeforeExit.x &&
    curveRounding === expectedCurveRounding &&
    priceNum > 0n &&
    priceNum === collectedWei * 10n ** 18n &&
    priceDen === tokensOut
  const residualsZero = weiResidual === 0n && tokenResidual === 0n
  if (!escrowBalanced || !poolBalanced || !residualsZero) {
    return null
  }

  return {
    mode: modeRaw,
    title,
    retailCount,
    botCount,
    capWei,
    bondWei,
    initialPool,
    savedWei,
    receipt: {
      collectedWei,
      eligibilityRoot,
      epoch,
      launchId,
      migrate,
      settlementRoot,
      tokensOut,
    },
    syntheticHook: {
      chainId: hookChainId,
      data: hookData,
      routeDigest,
    },
    publicSequential: {
      front: { exit: pubFrontExit, retailAtoms: pubFrontRetail },
      back: { exit: pubBackExit, retailAtoms: pubBackRetail },
      frontRunMevWei: pubMev,
      retailPricePremiumPpm,
      retailTokenShortfallPpm,
    },
    blindBatch: {
      auditedWallets,
      permutationsChecked,
      priceWeiPerToken: { numerator: priceNum, denominator: priceDen },
      finalPoolBeforeExit,
      frontExit: blindFrontExit,
      backExit: blindBackExit,
      frontRunMevWei: blindMev,
      orderingAdvantagePpm,
      retailAtoms: blindRetailAtoms,
      escrowWei,
      returnedWei,
      forfeitedWei,
      weiResidual,
      tokenResidual,
      curveRounding,
    },
  }
}

export function parseAndValidateProofText(rawText: string): ValidationResult {
  if (typeof rawText !== 'string' || rawText.trim().length === 0) {
    return { ok: false, error: 'Empty proof payload' }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  } catch {
    return { ok: false, error: 'Malformed JSON in clearing proof' }
  }
  return validateClearingProof(parsed)
}

export function validateClearingProof(raw: unknown): ValidationResult {
  if (!isRecord(raw)) {
    return { ok: false, error: 'Proof root must be a JSON object' }
  }
  const version = readString(raw, 'version')
  const chainId = readBigInt(raw, 'chainId')
  const synthetic = readBool(raw, 'synthetic')
  const tokenDecimals = readSafeInt(raw, 'tokenDecimals')
  const scope = readString(raw, 'scope')
  const mevDefinition = readString(raw, 'mevDefinition')

  if (
    !version ||
    chainId === null ||
    synthetic === null ||
    tokenDecimals === null ||
    !scope ||
    !mevDefinition
  ) {
    return { ok: false, error: 'Missing or invalid top-level proof metadata' }
  }

  if (!isRecord(raw.modules)) {
    return { ok: false, error: 'Missing OpenFour modules descriptor' }
  }
  const token = readString(raw.modules, 'token')
  const vault = readString(raw.modules, 'vault')
  const curve = readString(raw.modules, 'curve')
  const trade = readString(raw.modules, 'trade')
  const migration = readString(raw.modules, 'migration')
  const customData = readString(raw.modules, 'customData')
  if (!token || !vault || !curve || !trade || !migration || !customData) {
    return { ok: false, error: 'Incomplete OpenFour 6-module mapping' }
  }

  if (!Array.isArray(raw.scenarios) || raw.scenarios.length < 2) {
    return { ok: false, error: 'Expected 4STOCK and MEME scenarios in proof' }
  }

  const scenarios: ValidatedScenario[] = []
  for (const entry of raw.scenarios) {
    const scenario = parseScenario(entry)
    if (!scenario) {
      return { ok: false, error: 'Scenario schema or conservation invariant check failed' }
    }
    scenarios.push(scenario)
  }

  const has4Stock = scenarios.some((s) => s.mode === '4STOCK')
  const hasMeme = scenarios.some((s) => s.mode === 'MEME')
  if (!has4Stock || !hasMeme) {
    return { ok: false, error: 'Proof must include both 4STOCK and MEME modes' }
  }

  return {
    ok: true,
    data: {
      version,
      chainId,
      synthetic,
      tokenDecimals,
      scope,
      mevDefinition,
      modules: { token, vault, curve, trade, migration, customData },
      scenarios,
    },
  }
}

export function formatWeiToBnb(wei: bigint, decimals = 3): string {
  const neg = wei < 0n
  const abs = neg ? -wei : wei
  const unit = 10n ** 18n
  const scale = 10n ** BigInt(decimals)
  // Round half-up in BigInt
  const scaled = (abs * scale + unit / 2n) / unit
  const whole = scaled / scale
  const frac = (scaled % scale).toString().padStart(decimals, '0')
  return `${neg ? '-' : ''}${whole.toString()}.${frac}`
}

export function scalePricePerMillionBnb(
  numerator: bigint,
  denominator: bigint,
  decimals = 5
): bigint {
  if (denominator <= 0n) return 0n
  // price per 1 token in wei = numerator / denominator
  // price per 1,000,000 tokens in BNB = (numerator * 1_000_000 / denominator) / 1e18
  const scale = 10n ** BigInt(decimals)
  const denom = denominator * 10n ** 18n
  return (numerator * 1_000_000n * scale + denom / 2n) / denom
}

export function pricePerMillionBnbNumber(
  numerator: bigint,
  denominator: bigint,
  decimals = 5
): number {
  if (denominator <= 0n) return 0
  return Number(scalePricePerMillionBnb(numerator, denominator, decimals)) / 10 ** decimals
}

export function formatPricePerMillionBnb(
  numerator: bigint,
  denominator: bigint,
  decimals = 5
): string {
  if (denominator <= 0n) return `0.${'0'.repeat(decimals)}`
  const scale = 10n ** BigInt(decimals)
  const scaled = scalePricePerMillionBnb(numerator, denominator, decimals)
  const whole = scaled / scale
  const frac = (scaled % scale).toString().padStart(decimals, '0')
  return `${whole.toString()}.${frac}`
}

export function formatTokenMillions(atoms: bigint, decimals = 2): string {
  const divisor = 10n ** 24n // 1e18 atoms * 1e6 million
  const scale = 10n ** BigInt(decimals)
  const scaled = (atoms * scale + divisor / 2n) / divisor
  const whole = scaled / scale
  const frac = (scaled % scale).toString().padStart(decimals, '0')
  return `${whole.toString()}.${frac}M`
}

export function formatPpmPercent(ppm: bigint, decimals = 2): string {
  const scale = 10n ** BigInt(decimals)
  // ppm / 10_000 = percent
  const scaled = (ppm * scale + 5_000n) / 10_000n
  const whole = scaled / scale
  const frac = (scaled % scale).toString().padStart(decimals, '0')
  return `${whole.toString()}.${frac}%`
}

export function parseBnbInputToWei(input: string): { ok: true; wei: bigint } | { ok: false; error: string } {
  const trimmed = input.trim()
  if (!trimmed) {
    return { ok: false, error: 'Enter a BNB bid amount' }
  }
  if (!/^\d+(\.\d{0,18})?$/.test(trimmed)) {
    return { ok: false, error: 'Use a positive decimal BNB amount (up to 18 decimals)' }
  }
  const [wholeStr, fracStr = ''] = trimmed.split('.')
  if (wholeStr.length > 9) {
    return { ok: false, error: 'Amount exceeds synthetic pool limit' }
  }
  const paddedFrac = fracStr.padEnd(18, '0').slice(0, 18)
  const wei = BigInt(wholeStr) * 10n ** 18n + BigInt(paddedFrac)
  if (wei <= 0n) {
    return { ok: false, error: 'Bid amount must be greater than 0 BNB' }
  }
  return { ok: true, wei }
}
