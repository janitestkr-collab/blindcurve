import {
  buildMerkleTree,
  eligibilityLeafV3,
  keccakLabel,
  modulesHashV3,
  policyHashV3,
  type Hex,
  type PartV3,
  type PolicyV3,
  type RoutesV3,
  type StatementV3,
} from '@blindcurve/bidV3'
import { verifyTotalV3, type BatchV3, type TotalProofV3 } from '@blindcurve/totalV3'
import admissionV3Raw from '../data/admissionV3.json?raw'
import evidenceManifest from '../data/evidence.json'
import { sha256Hex } from './crypto'
import type { ScenarioMode } from './ssot'
import type { SerializedPolicyV3 } from '../workers/admission.worker'

export type TierChoice = 'standard' | 'restricted'

export const V3_LOT_WEI = 10n ** 15n // 0.001 BNB
export const V3_DEFAULT_MAX_PRICE_WEI = 10n ** 12n

export const V3_SYNTHETIC_ROUTES: RoutesV3 = {
  token: '0x0000000000000000000000000000000000000065',
  vault: '0x0000000000000000000000000000000000000066',
  curve: '0x0000000000000000000000000000000000000067',
  trade: '0x0000000000000000000000000000000000000068',
  migration: '0x0000000000000000000000000000000000000069',
  customData: '0x000000000000000000000000000000000000006a',
}

export interface InteractivePolicyBundle {
  key: string
  mode: ScenarioMode
  tier: TierChoice
  label: string
  defaultInputBnb: string
  walletCapWei: bigint
  launchCapWei: bigint
  lotWei: bigint
  policy: PolicyV3
  serializedPolicy: SerializedPolicyV3
  policyHash: Hex
  judgeWallet: Hex
  judgePath: Hex[]
  rosterSize: number
}

const INTERACTIVE_WALLETS: readonly [Hex, Hex, Hex] = [
  '0x0000000000000000000000000000000000000a01',
  '0x0000000000000000000000000000000000000a02',
  '0x0000000000000000000000000000000000000a03',
]

export function serializePolicy(p: PolicyV3): SerializedPolicyV3 {
  return {
    launchId: p.launchId,
    epoch: p.epoch.toString(),
    root: p.root,
    launchCapWei: p.launchCapWei.toString(),
    lotWei: p.lotWei.toString(),
    bondWei: p.bondWei.toString(),
    x: p.x.toString(),
    y: p.y.toString(),
    raised: p.raised.toString(),
    threshold: p.threshold.toString(),
    modulesHash: p.modulesHash,
  }
}

export function v3Cap(mode: ScenarioMode, tier: TierChoice) {
  if (mode === 'MEME') return 500_000_000_000_000_000n
  return tier === 'restricted' ? 120_000_000_000_000_000n : 200_000_000_000_000_000n
}

export function buildInteractiveV3Policy(
  mode: ScenarioMode,
  tier: TierChoice
): InteractivePolicyBundle {
  const isStock = mode === '4STOCK'
  const effectiveTier: TierChoice = isStock ? tier : 'standard'
  const launchCapWei = v3Cap(mode, 'standard')
  const walletCapWei = v3Cap(mode, effectiveTier)
  const key = `${mode}-${effectiveTier}`
  const launchId = keccakLabel(`BlindCurve.InteractiveV3.${key}`)
  const epoch = 1n

  const members: Array<{ bidder: Hex; capWei: bigint }> = [
    { bidder: INTERACTIVE_WALLETS[0], capWei: walletCapWei },
    { bidder: INTERACTIVE_WALLETS[1], capWei: launchCapWei },
    { bidder: INTERACTIVE_WALLETS[2], capWei: launchCapWei },
  ]
  const leaves = members.map((m) => eligibilityLeafV3(launchId, epoch, m.bidder, m.capWei))
  const tree = buildMerkleTree(leaves)
  const judgeLeaf = eligibilityLeafV3(launchId, epoch, members[0].bidder, members[0].capWei)

  const policy: PolicyV3 = {
    launchId,
    epoch,
    root: tree.root,
    launchCapWei,
    lotWei: V3_LOT_WEI,
    bondWei: 10_000_000_000_000_000n,
    x: (isStock ? 24n : 32n) * 10n ** 18n,
    y: (isStock ? 100_000_000n : 1_000_000_000n) * 10n ** 18n,
    raised: 0n,
    threshold: (isStock ? 10n : 20n) * 10n ** 18n,
    modulesHash: modulesHashV3(V3_SYNTHETIC_ROUTES),
  }

  return {
    key,
    mode,
    tier: effectiveTier,
    label: isStock
      ? effectiveTier === 'restricted'
        ? '4STOCK Restricted Tier (0.12 BNB cap)'
        : '4STOCK Standard Tier (0.20 BNB cap)'
      : 'MEME Standard Tier (0.50 BNB cap)',
    defaultInputBnb: isStock ? '0.15' : '0.35',
    walletCapWei,
    launchCapWei,
    lotWei: V3_LOT_WEI,
    policy,
    serializedPolicy: serializePolicy(policy),
    policyHash: policyHashV3(policy),
    judgeWallet: members[0].bidder,
    judgePath: tree.proof(judgeLeaf),
    rosterSize: 3,
  }
}

export function parseV3DecimalBnbToWei(
  input: string,
  capWei: bigint,
  lotWei: bigint = V3_LOT_WEI
): { ok: true; wei: bigint } | { ok: false; error: string } {
  const trimmed = input.trim()
  if (!trimmed) {
    return { ok: false, error: 'Enter a BNB amount in 0.001 BNB lots' }
  }
  if (!/^\d+(\.\d{0,18})?$/.test(trimmed)) {
    return { ok: false, error: 'Use a positive decimal BNB string (up to 18 decimals)' }
  }
  const [wholeStr, fracStr = ''] = trimmed.split('.')
  if (wholeStr.length > 6) {
    return { ok: false, error: 'Amount exceeds cap limit' }
  }
  const paddedFrac = fracStr.padEnd(18, '0').slice(0, 18)
  const wei = BigInt(wholeStr) * 10n ** 18n + BigInt(paddedFrac)
  if (wei <= 0n) {
    return { ok: false, error: 'Bid amount must be greater than 0 BNB' }
  }
  if (wei % lotWei !== 0n) {
    return { ok: false, error: 'Amount must be an exact multiple of 0.001 BNB lot size (L)' }
  }
  if (wei > capWei) {
    const capBnb = (Number(capWei) / 1e18).toFixed(2)
    return {
      ok: false,
      error: `Over cap: ${trimmed} BNB exceeds ${capBnb} BNB tier cap (v3 rejects without clipping)`,
    }
  }
  return { ok: true, wei }
}

export interface ReceiptV3ScenarioSummary {
  mode: ScenarioMode
  scenarioType: string
  fullFill: boolean
  overCapIndicesInV1: number[]
  overCapExcessRemovedWei: string
  pinned: {
    policyHash: Hex
    ticketRoot: Hex
    ticketCount: number
  }
  routeDigest: Hex
  previewCalldata: Hex
  previewCalldataBytes: number
  evmMetrics: {
    admittedCount: number
    avgAdmissionGas: number
    minAdmissionGas: number
    maxAdmissionGas: number
    settlementGas: number
    verifyTotalGas: number
    verifyTotalCalldataBytes: number
    verifyTotalCalldataKeccak: Hex
  }
  accounting: {
    collectedWei: string
    tokensOut: string
    escrowWei: string
    returnedWei: string
    forfeitedWei: string
    principalRefundsWei: string
    auditedWallets: number
  }
}

export interface ReceiptV3Document {
  version: string
  synthetic: boolean
  chainId: string
  adapterStatus: string
  parentSha256: {
    clearingProof: string
    evmZkProof: string
    admissionV3: string
  }
  compiler: {
    version: string
    evmVersion: string
    optimizer: { enabled: boolean; runs: number }
    diagnostics: number
  }
  contracts: {
    BlindCurveAdmissionV3: { initSha256: string; runtimeSha256: string; runtimeBytes: number }
    BlindCurveTotalV3: { initSha256: string; runtimeSha256: string; runtimeBytes: number }
  }
  scope: string
  scenarios: Record<
    ScenarioMode,
    ReceiptV3ScenarioSummary & {
      policy: SerializedPolicyV3
      routes: RoutesV3
      batch: {
        launchId: Hex
        epoch: string
        eligibilityRoot: Hex
        settlementRoot: Hex
        collectedWei: string
        tokensOut: string
        migrate: boolean
      }
      totalProof: {
        A: { x: string; y: string }
        z: string
      }
      tickets: Array<{
        statement: {
          policyHash: Hex
          bidder: Hex
          capWei: string
          amount: { x: string; y: string }
          limitCommitment: Hex
        }
        path: Hex[]
        proof: Array<{
          bit: { x: string; y: string }
          e0: string
          z0: string
          e1: string
          z1: string
        }>
      }>
    }
  >
}

export interface VerifiedV3EvidenceState {
  status: 'verifying' | 'verified' | 'mismatch'
  admissionSha256: string | null
  receiptSha256: string | null
  receiptDoc: ReceiptV3Document | null
  receiptRaw: string | null
  error: string | null
}

export const EVIDENCE_MANIFEST = evidenceManifest

export async function loadAndVerifyV3Evidence(): Promise<VerifiedV3EvidenceState> {
  try {
    const receiptMod = await import('../data/receiptV3.json?raw')
    const receiptRaw = receiptMod.default
    const [admissionSha256, receiptSha256] = await Promise.all([
      sha256Hex(admissionV3Raw),
      sha256Hex(receiptRaw),
    ])

    const expectedAdmission = evidenceManifest.artifacts.admissionV3.sha256.toLowerCase()
    const expectedReceipt = evidenceManifest.artifacts.receiptV3.sha256.toLowerCase()
    if (
      admissionSha256.toLowerCase() !== expectedAdmission ||
      receiptSha256.toLowerCase() !== expectedReceipt
    ) {
      return {
        status: 'mismatch',
        admissionSha256,
        receiptSha256,
        receiptDoc: null,
        receiptRaw: null,
        error: 'V3 evidence artifact SHA-256 mismatch against manifest',
      }
    }

    const receiptDoc = JSON.parse(receiptRaw) as ReceiptV3Document
    if (
      receiptDoc.version !== 'BlindCurve/ReceiptV3/1' ||
      receiptDoc.parentSha256.admissionV3.toLowerCase() !== expectedAdmission
    ) {
      return {
        status: 'mismatch',
        admissionSha256,
        receiptSha256,
        receiptDoc: null,
        receiptRaw: null,
        error: 'V3 receipt schema or parent hash mismatch',
      }
    }

    return {
      status: 'verified',
      admissionSha256,
      receiptSha256,
      receiptDoc,
      receiptRaw,
      error: null,
    }
  } catch (err) {
    return {
      status: 'mismatch',
      admissionSha256: null,
      receiptSha256: null,
      receiptDoc: null,
      receiptRaw: null,
      error: err instanceof Error ? err.message : 'Failed to load v3 evidence',
    }
  }
}

export function verifyTotalReceiptInBrowser(
  doc: ReceiptV3Document,
  mode: ScenarioMode,
  verifyAllAdmissions = false
): {
  ok: boolean
  reason?: string
  routeDigest?: Hex
  ms: number
  checkedAdmissions: number
  totalTickets: number
} {
  const start = performance.now()
  const sc = doc.scenarios?.[mode]
  const totalTickets = Array.isArray(sc?.tickets) ? sc.tickets.length : 0
  if (!sc || !sc.fullFill) {
    return {
      ok: false,
      reason: 'Total proof inapplicable for non-full-fill batch',
      ms: 0,
      checkedAdmissions: 0,
      totalTickets,
    }
  }

  if (sc.mode !== mode) {
    return {
      ok: false,
      reason: `Scenario mode mismatch (${sc.mode} !== ${mode})`,
      ms: 0,
      checkedAdmissions: 0,
      totalTickets,
    }
  }

  if (!sc.accounting) {
    return {
      ok: false,
      reason: 'Missing scenario accounting metadata',
      ms: 0,
      checkedAdmissions: 0,
      totalTickets,
    }
  }

  let accRefunds: bigint
  let accForfeits: bigint
  let accCollected: bigint
  let accTokensOut: bigint
  let accEscrow: bigint
  let accReturned: bigint
  try {
    accRefunds = BigInt(sc.accounting.principalRefundsWei)
    accForfeits = BigInt(sc.accounting.forfeitedWei)
    accCollected = BigInt(sc.accounting.collectedWei)
    accTokensOut = BigInt(sc.accounting.tokensOut)
    accEscrow = BigInt(sc.accounting.escrowWei)
    accReturned = BigInt(sc.accounting.returnedWei)
  } catch {
    return {
      ok: false,
      reason: 'Invalid accounting numeric fields',
      ms: 0,
      checkedAdmissions: 0,
      totalTickets,
    }
  }

  if (accRefunds !== 0n) {
    return {
      ok: false,
      reason: 'Total proof inapplicable: non-zero principal refunds',
      ms: 0,
      checkedAdmissions: 0,
      totalTickets,
    }
  }
  if (accForfeits !== 0n) {
    return {
      ok: false,
      reason: 'Total proof inapplicable: non-zero forfeited bonds',
      ms: 0,
      checkedAdmissions: 0,
      totalTickets,
    }
  }

  const policy: PolicyV3 = {
    launchId: sc.policy.launchId,
    epoch: BigInt(sc.policy.epoch),
    root: sc.policy.root,
    launchCapWei: BigInt(sc.policy.launchCapWei),
    lotWei: BigInt(sc.policy.lotWei),
    bondWei: BigInt(sc.policy.bondWei),
    x: BigInt(sc.policy.x),
    y: BigInt(sc.policy.y),
    raised: BigInt(sc.policy.raised),
    threshold: BigInt(sc.policy.threshold),
    modulesHash: sc.policy.modulesHash,
  }
  const batch: BatchV3 = {
    launchId: sc.batch.launchId,
    epoch: BigInt(sc.batch.epoch),
    eligibilityRoot: sc.batch.eligibilityRoot,
    settlementRoot: sc.batch.settlementRoot,
    collectedWei: BigInt(sc.batch.collectedWei),
    tokensOut: BigInt(sc.batch.tokensOut),
    migrate: sc.batch.migrate,
  }

  if (accCollected !== batch.collectedWei || accTokensOut !== batch.tokensOut) {
    return {
      ok: false,
      reason: 'Accounting B/T mismatch with batch receipt',
      ms: 0,
      checkedAdmissions: 0,
      totalTickets,
    }
  }
  if (accEscrow !== accCollected + accReturned + accForfeits) {
    return {
      ok: false,
      reason: 'Escrow conservation check failed',
      ms: 0,
      checkedAdmissions: 0,
      totalTickets,
    }
  }
  if (sc.accounting.auditedWallets !== sc.pinned.ticketCount) {
    return {
      ok: false,
      reason: 'Audited wallet count mismatch with ticket count',
      ms: 0,
      checkedAdmissions: 0,
      totalTickets,
    }
  }

  const tickets = sc.tickets.map((t) => ({
    statement: {
      policyHash: t.statement.policyHash,
      bidder: t.statement.bidder,
      capWei: BigInt(t.statement.capWei),
      amount: { x: BigInt(t.statement.amount.x), y: BigInt(t.statement.amount.y) },
      limitCommitment: t.statement.limitCommitment,
    } satisfies StatementV3,
    path: t.path,
    proof: t.proof.map(
      (part): PartV3 => ({
        bit: { x: BigInt(part.bit.x), y: BigInt(part.bit.y) },
        e0: BigInt(part.e0),
        z0: BigInt(part.z0),
        e1: BigInt(part.e1),
        z1: BigInt(part.z1),
      })
    ),
  }))
  const totalProof: TotalProofV3 = {
    A: { x: BigInt(sc.totalProof.A.x), y: BigInt(sc.totalProof.A.y) },
    z: BigInt(sc.totalProof.z),
  }

  const res = verifyTotalV3(sc.pinned, policy, sc.routes, batch, tickets, totalProof, {
    verifyAdmissions: verifyAllAdmissions,
  })
  const ms = Math.round((performance.now() - start) * 100) / 100
  if (!res.ok || res.routeDigest !== sc.routeDigest) {
    return {
      ok: false,
      reason: res.reason ?? 'routeDigest mismatch',
      ms,
      checkedAdmissions: res.verifiedAdmissions ?? 0,
      totalTickets,
    }
  }
  return {
    ok: true,
    routeDigest: res.routeDigest,
    ms,
    checkedAdmissions: res.verifiedAdmissions ?? 0,
    totalTickets,
  }
}
