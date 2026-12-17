// Browser-pure A3 public aggregate total proof for 100% full-fill v3 batches.
import { keccak256 } from 'viem'
import {
  abiEncodeWords,
  assertCond,
  bidIdV3,
  BN254_Q,
  buildMerkleTree,
  CHAIN_ID_V3,
  checkedPoint,
  G1_G,
  G1_H,
  G1_ZERO,
  htag,
  isCanonicalPointCoords,
  modQ,
  modulesHashV3,
  mulPoint,
  mulPointPublic,
  normalizeAddress,
  normalizeBytes32,
  policyHashV3,
  sampleScalarV3,
  ticketLeafV3,
  validatePolicyV3,
  verifyBidV3,
  webCryptoBytes32,
  ZERO_BYTES32,
  type Hex,
  type PartV3,
  type PolicyV3,
  type RoutesV3,
  type StatementV3,
  type XY,
} from './bidV3.ts'

export interface BatchV3 {
  launchId: Hex
  epoch: bigint
  eligibilityRoot: Hex
  settlementRoot: Hex
  collectedWei: bigint
  tokensOut: bigint
  migrate: boolean
}

export interface TotalProofV3 {
  A: XY
  z: bigint
}

export interface AdmittedTicketV3 {
  statement: StatementV3
  path: Hex[]
  proof: PartV3[]
}

export interface PinnedBatchContextV3 {
  policyHash: Hex
  ticketRoot: Hex
  ticketCount: number
}

export const MIN_TOTAL_PARTICIPANTS = 3
export const MAX_TOTAL_PARTICIPANTS = 64

export function computeRouteDigestV3(routes: RoutesV3, batch: BatchV3): Hex {
  assertCond(batch.collectedWei > 0n && batch.tokensOut > 0n, 'empty batch')
  const launchId = normalizeBytes32(batch.launchId)
  const eligibilityRoot = normalizeBytes32(batch.eligibilityRoot)
  const settlementRoot = normalizeBytes32(batch.settlementRoot)
  assertCond(
    eligibilityRoot !== ZERO_BYTES32 && settlementRoot !== ZERO_BYTES32,
    'zero root'
  )
  return keccak256(
    abiEncodeWords(
      CHAIN_ID_V3,
      normalizeAddress(routes.token),
      normalizeAddress(routes.vault),
      normalizeAddress(routes.curve),
      normalizeAddress(routes.trade),
      normalizeAddress(routes.migration),
      normalizeAddress(routes.customData),
      launchId,
      batch.epoch,
      eligibilityRoot,
      settlementRoot,
      batch.collectedWei,
      batch.tokensOut,
      batch.migrate ? 1n : 0n
    )
  )
}

export function totalChallengeV3(
  policyHash: Hex,
  ticketRoot: Hex,
  ticketCount: number,
  routeDigest: Hex,
  Y: XY,
  A: XY
): bigint {
  return (
    BigInt(
      htag(
        'Total',
        normalizeBytes32(policyHash),
        normalizeBytes32(ticketRoot),
        BigInt(ticketCount),
        normalizeBytes32(routeDigest),
        Y.x,
        Y.y,
        A.x,
        A.y
      )
    ) % BN254_Q
  )
}

export interface ProveTotalV3Input {
  policy: PolicyV3
  routes: RoutesV3
  batch: BatchV3
  tickets: readonly AdmittedTicketV3[]
  sumBlindModQ: bigint
  fullFillPreconditionsMet: boolean
  drawBytes32?: () => Uint8Array
}

export type ProveTotalV3Result =
  | {
      applicable: true
      policyHash: Hex
      ticketRoot: Hex
      ticketCount: number
      routeDigest: Hex
      proof: TotalProofV3
    }
  | {
      applicable: false
      reason: string
    }

export function proveTotalV3(input: ProveTotalV3Input): ProveTotalV3Result {
  const { policy, routes, batch, tickets, sumBlindModQ, fullFillPreconditionsMet } = input
  if (!fullFillPreconditionsMet) {
    return {
      applicable: false,
      reason: 'Total proof inapplicable: batch is not 100% full-fill with 0 refunds and 0 forfeits',
    }
  }
  const n = tickets.length
  if (n < MIN_TOTAL_PARTICIPANTS || n > MAX_TOTAL_PARTICIPANTS) {
    return {
      applicable: false,
      reason: `Total proof inapplicable: participant count ${n} outside [${MIN_TOTAL_PARTICIPANTS}, ${MAX_TOTAL_PARTICIPANTS}]`,
    }
  }

  assertCond(validatePolicyV3(policy), 'invalid policy')
  assertCond(modulesHashV3(routes) === normalizeBytes32(policy.modulesHash), 'modulesHash mismatch')
  const P = policyHashV3(policy)

  let sumC = G1_ZERO
  let capSum = 0n
  let prevWallet: Hex | null = null
  const leaves: Hex[] = []
  for (const t of tickets) {
    const wallet = normalizeAddress(t.statement.bidder)
    assertCond(prevWallet === null || wallet > prevWallet, 'tickets must be unique ascending wallets')
    prevWallet = wallet
    assertCond(
      verifyBidV3(P, policy, t.statement, t.path, t.proof),
      'admission proof failed during total proof generation'
    )
    const id = bidIdV3(t.statement)
    leaves.push(ticketLeafV3(P, wallet, id))
    sumC = sumC.add(checkedPoint(t.statement.amount))
    const effCap = t.statement.capWei < policy.launchCapWei ? t.statement.capWei : policy.launchCapWei
    capSum += effCap
  }

  const R = buildMerkleTree(leaves).root
  const B = batch.collectedWei
  const T = batch.tokensOut
  const remaining = policy.threshold - policy.raised
  const maxB = remaining < capSum ? remaining : capSum
  assertCond(B > 0n && B <= maxB && B < BN254_Q, 'collectedWei out of bounds')
  assertCond(
    normalizeBytes32(batch.launchId) === normalizeBytes32(policy.launchId) &&
      batch.epoch === policy.epoch &&
      normalizeBytes32(batch.eligibilityRoot) === normalizeBytes32(policy.root),
    'batch domain mismatch'
  )
  const expectedT = (policy.y * B) / (policy.x + B)
  assertCond(T > 0n && T < policy.y && T === expectedT, 'curve quote mismatch')
  assertCond(batch.migrate === (policy.raised + B === policy.threshold), 'migration flag mismatch')

  const routeDigest = computeRouteDigestV3(routes, batch)
  const YPoint = sumC.subtract(mulPoint(G1_G, B))
  assertCond(!YPoint.is0(), 'degenerate zero aggregate blind')
  const Y = YPoint.toAffine()
  assertCond(isCanonicalPointCoords(Y), 'invalid Y')

  const s = modQ(sumBlindModQ)
  assertCond(mulPoint(G1_H, s).equals(YPoint), 'aggregate blind witness does not match sum(C) - BG')

  const draw = input.drawBytes32 ?? webCryptoBytes32
  for (;;) {
    const k = sampleScalarV3(draw)
    const APoint = mulPoint(G1_H, k)
    if (APoint.is0()) continue
    const A = APoint.toAffine()
    const e = totalChallengeV3(P, R, n, routeDigest, Y, A)
    const z = modQ(k + e * s)
    if (z === 0n) continue
    return {
      applicable: true,
      policyHash: P,
      ticketRoot: R,
      ticketCount: n,
      routeDigest,
      proof: { A, z },
    }
  }
}

export interface VerifyTotalV3Options {
  verifyAdmissions?: boolean
}

export function verifyTotalV3(
  pinned: PinnedBatchContextV3,
  policy: PolicyV3,
  routes: RoutesV3,
  batch: BatchV3,
  tickets: readonly AdmittedTicketV3[],
  proof: TotalProofV3,
  options: VerifyTotalV3Options = {}
): {
  ok: boolean
  reason?: string
  routeDigest?: Hex
  computedTicketRoot?: Hex
  verifiedAdmissions?: number
} {
  const checkAdmissions = options.verifyAdmissions ?? true
  try {
    if (!validatePolicyV3(policy)) return { ok: false, reason: 'invalid policy' }
    const expectedP = normalizeBytes32(pinned.policyHash)
    const expectedR = normalizeBytes32(pinned.ticketRoot)
    if (policyHashV3(policy) !== expectedP) return { ok: false, reason: 'policy hash mismatch' }
    if (modulesHashV3(routes) !== normalizeBytes32(policy.modulesHash)) {
      return { ok: false, reason: 'modulesHash mismatch' }
    }

    const n = tickets.length
    if (
      !Number.isSafeInteger(pinned.ticketCount) ||
      n !== pinned.ticketCount ||
      n < MIN_TOTAL_PARTICIPANTS ||
      n > MAX_TOTAL_PARTICIPANTS
    ) {
      return { ok: false, reason: 'participant count mismatch or out of [3, 64]' }
    }

    if (
      normalizeBytes32(batch.launchId) !== normalizeBytes32(policy.launchId) ||
      batch.epoch !== policy.epoch ||
      normalizeBytes32(batch.eligibilityRoot) !== normalizeBytes32(policy.root) ||
      normalizeBytes32(batch.settlementRoot) === ZERO_BYTES32
    ) {
      return { ok: false, reason: 'batch metadata mismatch' }
    }

    let sumC = G1_ZERO
    let capSum = 0n
    let prevWallet: Hex | null = null
    const leaves: Hex[] = []
    let verifiedAdmissions = 0

    for (let i = 0; i < n; i++) {
      const t = tickets[i]
      const wallet = normalizeAddress(t.statement.bidder)
      if (prevWallet !== null && wallet <= prevWallet) {
        return { ok: false, reason: 'duplicate or non-ascending wallet' }
      }
      prevWallet = wallet
      if (normalizeBytes32(t.statement.policyHash) !== expectedP) {
        return { ok: false, reason: 'ticket policyHash mismatch' }
      }
      if (!isCanonicalPointCoords(t.statement.amount)) {
        return { ok: false, reason: 'non-canonical commitment point' }
      }
      if (checkAdmissions) {
        if (!verifyBidV3(expectedP, policy, t.statement, t.path, t.proof)) {
          return { ok: false, reason: `admission proof failed at index ${i}` }
        }
        verifiedAdmissions++
      }
      const id = bidIdV3({ ...t.statement, policyHash: expectedP, bidder: wallet })
      leaves.push(ticketLeafV3(expectedP, wallet, id))
      sumC = sumC.add(checkedPoint(t.statement.amount))
      const effCap =
        t.statement.capWei < policy.launchCapWei ? t.statement.capWei : policy.launchCapWei
      if (effCap <= 0n || effCap >= 1n << 64n) return { ok: false, reason: 'cap out of bounds' }
      capSum += effCap
    }

    const computedR = buildMerkleTree(leaves).root
    if (computedR !== expectedR) {
      return { ok: false, reason: 'ticket root R mismatch', computedTicketRoot: computedR }
    }

    const B = batch.collectedWei
    const T = batch.tokensOut
    const remaining = policy.threshold - policy.raised
    const maxB = remaining < capSum ? remaining : capSum
    if (B <= 0n || B > maxB || B >= BN254_Q) {
      return { ok: false, reason: 'collectedWei out of bounds' }
    }
    if (T <= 0n || T >= policy.y) {
      return { ok: false, reason: 'tokensOut out of bounds' }
    }
    const expectedT = (policy.y * B) / (policy.x + B)
    if (T !== expectedT) {
      return { ok: false, reason: 'constant-product quote mismatch' }
    }
    if (batch.migrate !== (policy.raised + B === policy.threshold)) {
      return { ok: false, reason: 'migration boundary mismatch' }
    }

    const routeDigest = computeRouteDigestV3(routes, batch)

    if (!isCanonicalPointCoords(proof.A)) {
      return { ok: false, reason: 'invalid proof point A' }
    }
    if (typeof proof.z !== 'bigint' || proof.z <= 0n || proof.z >= BN254_Q) {
      return { ok: false, reason: 'non-canonical proof scalar z' }
    }

    const YPoint = sumC.subtract(mulPoint(G1_G, B))
    if (YPoint.is0()) {
      return { ok: false, reason: 'aggregate blind point Y is infinity' }
    }
    const Y = YPoint.toAffine()
    if (!isCanonicalPointCoords(Y)) {
      return { ok: false, reason: 'invalid Y point' }
    }

    const APoint = checkedPoint(proof.A)
    const e = totalChallengeV3(expectedP, expectedR, n, routeDigest, Y, proof.A)
    const lhs = mulPoint(G1_H, proof.z)
    const rhs = APoint.add(mulPointPublic(YPoint, e))
    if (!lhs.equals(rhs)) {
      return { ok: false, reason: 'Schnorr aggregate total equation failed' }
    }

    return { ok: true, routeDigest, computedTicketRoot: computedR, verifiedAdmissions }
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : 'verification error' }
  }
}
