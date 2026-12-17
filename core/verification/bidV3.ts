// Browser-pure BN254 v3 admission proof & policy primitives.
// Zero Node built-ins (no node:crypto, no Buffer, no dist/index.js).
import { bn254 } from '@noble/curves/bn254.js'
import { keccak256 } from 'viem'

export type Hex = `0x${string}`
export type XY = { x: bigint; y: bigint }

export interface RoutesV3 {
  token: Hex
  vault: Hex
  curve: Hex
  trade: Hex
  migration: Hex
  customData: Hex
}

export interface PolicyV3 {
  launchId: Hex
  epoch: bigint
  root: Hex
  launchCapWei: bigint
  lotWei: bigint
  bondWei: bigint
  x: bigint
  y: bigint
  raised: bigint
  threshold: bigint
  modulesHash: Hex
}

export interface StatementV3 {
  policyHash: Hex
  bidder: Hex
  capWei: bigint
  amount: XY
  limitCommitment: Hex
}

export interface PartV3 {
  bit: XY
  e0: bigint
  z0: bigint
  e1: bigint
  z1: bigint
}

export interface PublicBidV3 {
  policyHash: Hex
  statement: StatementV3
  path: Hex[]
  proof: PartV3[]
}

export interface OpeningV3 {
  bidder: Hex
  amountWei: bigint
  maxPriceWei: bigint
  salt: Hex
  blind: bigint
}

export const CHAIN_ID_V3 = 56n
export const ZERO_BYTES32: Hex =
  '0x0000000000000000000000000000000000000000000000000000000000000000'
export const BN254_FP = bn254.G1.Point.Fp.ORDER
export const BN254_Q = bn254.G1.Point.Fn.ORDER

const Point = bn254.G1.Point
export type G1Point = InstanceType<typeof Point>
export const G1_G = Point.BASE
export const G1_ZERO = Point.ZERO

const UTF8 = new TextEncoder()

export function assertCond(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message)
}

export function bytesToHex(data: Uint8Array): Hex {
  let out = '0x'
  for (let i = 0; i < data.length; i++) {
    out += data[i].toString(16).padStart(2, '0')
  }
  return out as Hex
}

export function hexToBytes(value: string, expectedSize: number): Uint8Array {
  assertCond(
    typeof value === 'string' &&
      value.length === expectedSize * 2 + 2 &&
      /^0x[0-9a-fA-F]+$/.test(value),
    'invalid hex length or characters'
  )
  const out = new Uint8Array(expectedSize)
  for (let i = 0; i < expectedSize; i++) {
    out[i] = parseInt(value.slice(2 + i * 2, 4 + i * 2), 16)
  }
  return out
}

export function normalizeAddress(value: string): Hex {
  const b = hexToBytes(value, 20)
  assertCond(b.some((v) => v !== 0), 'zero address')
  return bytesToHex(b)
}

export function normalizeBytes32(value: string): Hex {
  return bytesToHex(hexToBytes(value, 32))
}

export function uint256ToBytes(value: bigint): Uint8Array {
  assertCond(typeof value === 'bigint' && value >= 0n && value < 1n << 256n, 'uint256 overflow')
  const h = value.toString(16).padStart(64, '0')
  const out = new Uint8Array(32)
  for (let i = 0; i < 32; i++) {
    out[i] = parseInt(h.slice(i * 2, i * 2 + 2), 16)
  }
  return out
}

// Static ABI encoding allowing ONLY address (20B), bytes32 (32B), or uint256 (bigint).
export function abiEncodeWords(...words: readonly (Hex | bigint)[]): Uint8Array {
  const out = new Uint8Array(words.length * 32)
  for (let i = 0; i < words.length; i++) {
    const w = words[i]
    const offset = i * 32
    if (typeof w === 'bigint') {
      out.set(uint256ToBytes(w), offset)
    } else if (typeof w === 'string' && w.length === 42) {
      out.set(hexToBytes(w, 20), offset + 12)
    } else if (typeof w === 'string' && w.length === 66) {
      out.set(hexToBytes(w, 32), offset)
    } else {
      throw new Error('unsupported static ABI word')
    }
  }
  return out
}

export function keccakLabel(text: string): Hex {
  return keccak256(UTF8.encode(text))
}

export function htag(tag: string, ...words: readonly (Hex | bigint)[]): Hex {
  const domainTag = keccakLabel(`BlindCurve.${tag}.v3`)
  return keccak256(abiEncodeWords(domainTag, ...words))
}

export function modQ(x: bigint): bigint {
  return ((x % BN254_Q) + BN254_Q) % BN254_Q
}

export function mulPoint(p: G1Point, k: bigint): G1Point {
  const s = modQ(k)
  return s === 0n ? G1_ZERO : p.multiply(s)
}

export function mulPointPublic(p: G1Point, k: bigint): G1Point {
  const s = modQ(k)
  return s === 0n ? G1_ZERO : p.multiplyUnsafe(s)
}

export function isCanonicalPointCoords(pt: XY): boolean {
  if (typeof pt?.x !== 'bigint' || typeof pt?.y !== 'bigint') return false
  if (pt.x < 0n || pt.x >= BN254_FP || pt.y < 0n || pt.y >= BN254_FP) return false
  if (pt.x === 0n && pt.y === 0n) return false
  const lhs = (pt.y * pt.y) % BN254_FP
  const rhs = ((((pt.x * pt.x) % BN254_FP) * pt.x) % BN254_FP + 3n) % BN254_FP
  return lhs === rhs
}

export function checkedPoint(pt: XY): G1Point {
  assertCond(isCanonicalPointCoords(pt), 'invalid BN254 point')
  const result = Point.fromAffine(pt)
  result.assertValidity()
  assertCond(!result.is0(), 'infinity point')
  return result
}

// Same transparent H derivation as v2 (counter 7, even y).
function deriveGeneratorH(): G1Point {
  const fp = Point.Fp
  for (let i = 0; i <= 7; i++) {
    const x = BigInt(keccakLabel('BlindCurve.Pedersen.H.v1.' + i))
    if (x >= fp.ORDER) continue
    const rhs = (x ** 3n + 3n) % fp.ORDER
    let y: bigint
    try {
      y = fp.sqrt(rhs)
    } catch {
      continue
    }
    return checkedPoint({ x, y: y % 2n ? fp.ORDER - y : y })
  }
  throw new Error('BN254 H generator derivation failed')
}

export const G1_H = deriveGeneratorH().precompute(6)

export function modulesHashV3(m: RoutesV3): Hex {
  return keccak256(
    abiEncodeWords(
      normalizeAddress(m.token),
      normalizeAddress(m.vault),
      normalizeAddress(m.curve),
      normalizeAddress(m.trade),
      normalizeAddress(m.migration),
      normalizeAddress(m.customData)
    )
  )
}

export function validatePolicyV3(p: PolicyV3): boolean {
  try {
    const launchId = normalizeBytes32(p.launchId)
    const root = normalizeBytes32(p.root)
    const modHash = normalizeBytes32(p.modulesHash)
    if (launchId === ZERO_BYTES32 || root === ZERO_BYTES32 || modHash === ZERO_BYTES32) {
      return false
    }
    for (const v of [
      p.epoch,
      p.launchCapWei,
      p.lotWei,
      p.bondWei,
      p.x,
      p.y,
      p.raised,
      p.threshold,
    ]) {
      uint256ToBytes(v)
    }
    if (p.launchCapWei <= 0n || p.lotWei <= 0n || p.bondWei <= 0n) return false
    if (p.y <= 0n || p.x <= p.raised || p.raised >= p.threshold) return false
    return true
  } catch {
    return false
  }
}

export function policyHashV3(p: PolicyV3): Hex {
  assertCond(validatePolicyV3(p), 'invalid policy')
  return htag(
    'Policy',
    CHAIN_ID_V3,
    normalizeBytes32(p.launchId),
    p.epoch,
    normalizeBytes32(p.root),
    p.launchCapWei,
    p.lotWei,
    p.bondWei,
    p.x,
    p.y,
    p.raised,
    p.threshold,
    normalizeBytes32(p.modulesHash)
  )
}

const ELIGIBILITY_TAG = keccakLabel('BlindCurve.Eligibility.v1')

export function eligibilityLeafV3(
  launchId: Hex,
  epoch: bigint,
  bidder: Hex,
  capWei: bigint
): Hex {
  assertCond(capWei > 0n, 'empty cap')
  return keccak256(
    abiEncodeWords(
      ELIGIBILITY_TAG,
      CHAIN_ID_V3,
      normalizeBytes32(launchId),
      epoch,
      normalizeAddress(bidder),
      capWei
    )
  )
}

function merkleParent(a: Hex, b: Hex): Hex {
  const x = hexToBytes(a, 32)
  const y = hexToBytes(b, 32)
  let cmp = 0
  for (let i = 0; i < 32; i++) {
    if (x[i] !== y[i]) {
      cmp = x[i] < y[i] ? -1 : 1
      break
    }
  }
  const combined = new Uint8Array(64)
  if (cmp <= 0) {
    combined.set(x, 0)
    combined.set(y, 32)
  } else {
    combined.set(y, 0)
    combined.set(x, 32)
  }
  return keccak256(combined)
}

export function buildMerkleTree(leaves: readonly Hex[]) {
  const base = leaves.map((v) => normalizeBytes32(v)).sort()
  assertCond(base.length > 0 && new Set(base).size === base.length, 'empty or duplicate leaves')
  const layers: Hex[][] = [base]
  let level = base
  while (level.length > 1) {
    const next: Hex[] = []
    for (let i = 0; i < level.length; i += 2) {
      next.push(i + 1 === level.length ? level[i] : merkleParent(level[i], level[i + 1]))
    }
    layers.push(next)
    level = next
  }
  return {
    root: level[0],
    proof(leaf: Hex): Hex[] {
      let index = base.indexOf(normalizeBytes32(leaf))
      assertCond(index >= 0, 'unknown leaf')
      const out: Hex[] = []
      for (const row of layers.slice(0, -1)) {
        if ((index ^ 1) < row.length) out.push(row[index ^ 1])
        index = Math.floor(index / 2)
      }
      return out
    },
  }
}

export function verifyMerklePath(root: Hex, leaf: Hex, path: readonly Hex[]): boolean {
  try {
    if (path.length > 256) return false
    let node = normalizeBytes32(leaf)
    for (const sibling of path) {
      node = merkleParent(node, normalizeBytes32(sibling))
    }
    return node === normalizeBytes32(root)
  } catch {
    return false
  }
}

export function limitCommitmentV3(
  policyHash: Hex,
  wallet: Hex,
  maxPriceWei: bigint,
  salt: Hex
): Hex {
  assertCond(maxPriceWei > 0n, 'empty price limit')
  return htag(
    'Limit',
    normalizeBytes32(policyHash),
    normalizeAddress(wallet),
    maxPriceWei,
    normalizeBytes32(salt)
  )
}

export function bidIdV3(s: StatementV3): Hex {
  assertCond(isCanonicalPointCoords(s.amount), 'invalid commitment point')
  return htag(
    'Bid',
    normalizeBytes32(s.policyHash),
    normalizeAddress(s.bidder),
    s.capWei,
    s.amount.x,
    s.amount.y,
    normalizeBytes32(s.limitCommitment)
  )
}

export function ticketLeafV3(policyHash: Hex, wallet: Hex, id: Hex): Hex {
  return htag(
    'Ticket',
    normalizeBytes32(policyHash),
    normalizeAddress(wallet),
    normalizeBytes32(id)
  )
}

export function partChallengeV3(
  id: Hex,
  index: number,
  weight: bigint,
  bit: XY,
  a0: XY,
  a1: XY
): bigint {
  return (
    BigInt(
      htag(
        'Part',
        normalizeBytes32(id),
        BigInt(index),
        weight,
        bit.x,
        bit.y,
        a0.x,
        a0.y,
        a1.x,
        a1.y
      )
    ) % BN254_Q
  )
}

export function weightsV3(walletCapWei: bigint, launchCapWei: bigint, lotWei: bigint): bigint[] {
  const cap = walletCapWei < launchCapWei ? walletCapWei : launchCapWei
  assertCond(cap > 0n && cap < 1n << 64n, 'unsupported cap')
  assertCond(lotWei > 0n && lotWei <= cap, 'invalid lot')
  const lots = cap / lotWei
  const out: bigint[] = []
  let top = 1n
  while (2n * top < lots) {
    out.push(top)
    top *= 2n
  }
  return [...out, lots - top].map((w) => w * lotWei)
}

export function webCryptoBytes32(): Uint8Array {
  assertCond(
    typeof globalThis.crypto !== 'undefined' &&
      typeof globalThis.crypto.getRandomValues === 'function',
    'CSPRNG crypto.getRandomValues unavailable'
  )
  const buf = new Uint8Array(32)
  globalThis.crypto.getRandomValues(buf)
  return buf
}

// Rejection sampling in [1, q) from independent 32-byte random draws.
export function sampleScalarV3(drawBytes32: () => Uint8Array = webCryptoBytes32): bigint {
  for (;;) {
    const raw = drawBytes32()
    assertCond(raw instanceof Uint8Array && raw.length === 32, '32-byte random draw required')
    const x = BigInt(bytesToHex(raw))
    if (x > 0n && x < BN254_Q) return x
  }
}

export function pedersenCommitV3(amountWei: bigint, blind: bigint): XY {
  assertCond(amountWei > 0n && amountWei < 1n << 64n, 'amount out of bounds')
  assertCond(blind > 0n && blind < BN254_Q, 'blind out of bounds')
  return mulPoint(G1_G, amountWei).add(mulPoint(G1_H, blind)).toAffine()
}

function reconstructA(y: G1Point, e: bigint, z: bigint): G1Point {
  const zh = mulPoint(G1_H, z)
  return e === 0n ? zh : zh.subtract(mulPointPublic(y, e))
}

export interface ProveBidV3Options {
  drawBytes32?: () => Uint8Array
  salt?: Hex
}

export function proveBidV3(
  policy: PolicyV3,
  member: { bidder: Hex; capWei: bigint; path: readonly Hex[] },
  bid: { bidder: Hex; amountWei: bigint; maxPriceWei: bigint },
  options: ProveBidV3Options = {}
): { publicBid: PublicBidV3; bidId: Hex; opening: OpeningV3 } {
  const draw = options.drawBytes32 ?? webCryptoBytes32
  const pHash = policyHashV3(policy)
  const bidder = normalizeAddress(bid.bidder)
  assertCond(bidder === normalizeAddress(member.bidder), 'bidder mismatch')
  assertCond(
    verifyMerklePath(
      policy.root,
      eligibilityLeafV3(policy.launchId, policy.epoch, bidder, member.capWei),
      member.path
    ),
    'ineligible'
  )
  assertCond(bid.maxPriceWei > 0n, 'empty price limit')
  assertCond(bid.amountWei > 0n, 'empty bid')
  assertCond(bid.amountWei <= member.capWei && bid.amountWei <= policy.launchCapWei, 'over cap')
  const ws = weightsV3(member.capWei, policy.launchCapWei, policy.lotWei)
  assertCond(bid.amountWei % policy.lotWei === 0n, 'off lot')

  const salt: Hex = options.salt ? normalizeBytes32(options.salt) : bytesToHex(draw())
  const blind = sampleScalarV3(draw)
  const amount = pedersenCommitV3(bid.amountWei, blind)
  const limitCommitment = limitCommitmentV3(pHash, bidder, bid.maxPriceWei, salt)
  const statement: StatementV3 = {
    policyHash: pHash,
    bidder,
    capWei: member.capWei,
    amount,
    limitCommitment,
  }
  const id = bidIdV3(statement)

  let rest = bid.amountWei - policy.lotWei
  const bits = new Array<boolean>(ws.length)
  for (let i = ws.length - 1; i >= 0; i--) {
    bits[i] = rest >= ws[i]
    if (bits[i]) rest -= ws[i]
  }
  assertCond(rest === 0n, 'range decomposition failed')

  let balance = blind
  const proof: PartV3[] = ws.map((w, i) => {
    const r = i === ws.length - 1 ? balance : sampleScalarV3(draw)
    balance = modQ(balance - r)
    const delta = mulPoint(G1_G, w)
    const b = mulPoint(G1_H, r).add(bits[i] ? delta : G1_ZERO)
    const bit = b.toAffine()
    assertCond(isCanonicalPointCoords(bit), 'degenerate bit commitment')

    const fakeE = sampleScalarV3(draw)
    const fakeZ = sampleScalarV3(draw)
    const k = sampleScalarV3(draw)
    const simulated = reconstructA(bits[i] ? b : b.subtract(delta), fakeE, fakeZ)
    const real = mulPoint(G1_H, k)
    const a0 = bits[i] ? simulated : real
    const a1 = bits[i] ? real : simulated
    const e = modQ(partChallengeV3(id, i, w, bit, a0.toAffine(), a1.toAffine()) - fakeE)
    const z = modQ(k + e * r)
    return bits[i]
      ? { bit, e0: fakeE, z0: fakeZ, e1: e, z1: z }
      : { bit, e0: e, z0: z, e1: fakeE, z1: fakeZ }
  })

  return {
    publicBid: {
      policyHash: pHash,
      statement,
      path: member.path.map((p) => normalizeBytes32(p)),
      proof,
    },
    bidId: id,
    opening: {
      bidder,
      amountWei: bid.amountWei,
      maxPriceWei: bid.maxPriceWei,
      salt,
      blind,
    },
  }
}

export function verifyBidV3(
  expectedPolicyHash: Hex,
  policy: PolicyV3,
  statement: StatementV3,
  path: readonly Hex[],
  proof: readonly PartV3[]
): boolean {
  try {
    if (!validatePolicyV3(policy)) return false
    const expectedP = normalizeBytes32(expectedPolicyHash)
    const computedP = policyHashV3(policy)
    if (computedP !== expectedP || normalizeBytes32(statement.policyHash) !== expectedP) {
      return false
    }
    const bidder = normalizeAddress(statement.bidder)
    normalizeBytes32(statement.limitCommitment)
    if (statement.capWei <= 0n) return false
    if (
      !verifyMerklePath(
        policy.root,
        eligibilityLeafV3(policy.launchId, policy.epoch, bidder, statement.capWei),
        path
      )
    ) {
      return false
    }
    const ws = weightsV3(statement.capWei, policy.launchCapWei, policy.lotWei)
    if (ws.length !== proof.length) return false

    const amountPoint = checkedPoint(statement.amount)
    const id = bidIdV3({ ...statement, policyHash: expectedP, bidder })

    let sum = mulPoint(G1_G, policy.lotWei)
    for (let i = 0; i < ws.length; i++) {
      const w = ws[i]
      const part = proof[i]
      if (!part) return false
      const { bit, e0, z0, e1, z1 } = part
      if (
        typeof e0 !== 'bigint' ||
        typeof z0 !== 'bigint' ||
        typeof e1 !== 'bigint' ||
        typeof z1 !== 'bigint' ||
        e0 < 0n ||
        e0 >= BN254_Q ||
        z0 < 0n ||
        z0 >= BN254_Q ||
        e1 < 0n ||
        e1 >= BN254_Q ||
        z1 < 0n ||
        z1 >= BN254_Q
      ) {
        return false
      }
      const b = checkedPoint(bit)
      const a0 = reconstructA(b, e0, z0)
      const bMinusW = w === 0n ? b : b.subtract(mulPoint(G1_G, w))
      const a1 = reconstructA(bMinusW, e1, z1)
      if (modQ(e0 + e1) !== partChallengeV3(id, i, w, bit, a0.toAffine(), a1.toAffine())) {
        return false
      }
      sum = sum.add(b)
    }
    return sum.equals(amountPoint)
  } catch {
    return false
  }
}

export function opensBidV3(
  expectedPolicyHash: Hex,
  policy: PolicyV3,
  statement: StatementV3,
  expectedBidId: Hex,
  depositWei: bigint,
  opening: OpeningV3
): boolean {
  try {
    if (!validatePolicyV3(policy)) return false
    const expectedP = normalizeBytes32(expectedPolicyHash)
    if (policyHashV3(policy) !== expectedP || normalizeBytes32(statement.policyHash) !== expectedP) {
      return false
    }
    const bidder = normalizeAddress(statement.bidder)
    if (normalizeAddress(opening.bidder) !== bidder) return false
    if (!isCanonicalPointCoords(statement.amount)) return false
    const computedId = bidIdV3({ ...statement, policyHash: expectedP, bidder })
    if (computedId !== normalizeBytes32(expectedBidId)) return false
    if (opening.maxPriceWei <= 0n) return false
    if (opening.blind <= 0n || opening.blind >= BN254_Q) return false
    if (opening.amountWei !== depositWei) return false
    const cap = statement.capWei < policy.launchCapWei ? statement.capWei : policy.launchCapWei
    if (
      opening.amountWei <= 0n ||
      opening.amountWei > cap ||
      opening.amountWei >= 1n << 64n ||
      opening.amountWei % policy.lotWei !== 0n
    ) {
      return false
    }
    const expectedLimit = limitCommitmentV3(
      expectedP,
      bidder,
      opening.maxPriceWei,
      normalizeBytes32(opening.salt)
    )
    if (expectedLimit !== normalizeBytes32(statement.limitCommitment)) return false
    const recomputedC = mulPoint(G1_G, opening.amountWei).add(mulPoint(G1_H, opening.blind))
    return recomputedC.equals(checkedPoint(statement.amount))
  } catch {
    return false
  }
}
