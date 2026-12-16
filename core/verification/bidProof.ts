// Optional, development-only BN254 admission proof. No changes to v1 replay semantics.
import { createHmac, randomBytes } from 'node:crypto'
import { bn254 } from '@noble/curves/bn254.js'
import { abi, address, bytes, CHAIN, check, commit, eligibility, keccak, label, uint, verify,
  type Bid, type Domain, type Hex, type Member } from '../dist/index.js'

const Point = bn254.G1.Point
type Group = InstanceType<typeof Point>
export type XY = { x: bigint; y: bigint }
export type Statement = Domain & Member & {
  root: Hex; launchCapWei: bigint; lotWei: bigint; legacy: Hex; amount: XY
}
export type Part = { bit: XY; e0: bigint; z0: bigint; e1: bigint; z1: bigint }
export type Policy = Domain & { root: Hex; capWei: bigint; lotWei?: bigint }
const G = Point.BASE
const Q = Point.Fn.ORDER
const mod = (x: bigint) => ((x % Q) + Q) % Q
const mul = (p: Group, k: bigint) => k === 0n ? Point.ZERO : p.multiply(k)
const coords = (p: XY) => [p.x, p.y] as const

// Public, transparent generator derivation. Reject non-canonical x before taking sqrt.
function generator() {
  const fp = Point.Fp
  for (let i = 0; i <= 7; i++) {
    const x = BigInt(label('BlindCurve.Pedersen.H.v1.' + i))
    if (x >= fp.ORDER) continue
    const rhs = (x ** 3n + 3n) % fp.ORDER
    let y: bigint
    try { y = fp.sqrt(rhs) } catch { continue }
    return checked({x, y: y % 2n ? fp.ORDER - y : y})
  }
  throw new Error('BN254 generator derivation failed')
}
function checked(p: XY) {
  const result = Point.fromAffine(p)
  result.assertValidity()
  check(!result.is0(), 'infinity')
  return result
}
const H = generator().precompute(6)
const TAG = label('BlindCurve.Bid.v2')
function prefix(s: Omit<Statement,'amount'>) {
  bytes(s.launchId,32)
  bytes(s.root,32)
  bytes(s.legacy,32)
  return abi(TAG, CHAIN, s.launchId, s.epoch, s.root, address(s.bidder), s.capWei, s.launchCapWei, s.lotWei, s.legacy)
}
export function bidId(s: Statement) {
  return keccak(Buffer.concat([prefix(s),abi(...coords(s.amount))]))
}
function challenge(id: Hex, i: number, w: bigint, b: XY, a0: Group, a1: Group) {
  return BigInt(keccak(abi(id,BigInt(i),w,...coords(b),...coords(a0.toAffine()),...coords(a1.toAffine())))) % Q
}

// Values are one lot plus a subset of these weights, measured in wei.
// The last, possibly repeated weight closes the interval for arbitrary caps.
function weights(s: Pick<Statement,'capWei'|'launchCapWei'|'lotWei'>) {
  const cap = s.capWei < s.launchCapWei ? s.capWei : s.launchCapWei
  check(cap > 0n && cap < 1n << 64n, 'unsupported cap')
  check(s.lotWei > 0n && s.lotWei <= cap, 'invalid lot')
  const lots = cap / s.lotWei
  const out = []
  let top = 1n
  while (2n * top < lots) { out.push(top); top *= 2n }
  return [...out, lots - top].map(w=>w*s.lotWei)
}

function nonces(seed: Uint8Array, context: Buffer) {
  check(seed.length === 32, '32 byte entropy required')
  const key = createHmac('sha256', seed).update(context).digest()
  let counter = 0n
  return () => {
    for (;;) {
      const x = BigInt('0x'+createHmac('sha256',key).update(uint(counter++)).digest('hex'))
      if (x > 0n && x < Q) return x
    }
  }
}

// Reconstruct the first Schnorr message from a public statement and response.
function response(y: Group, e: bigint, z: bigint) {
  // e is a public transcript scalar. Use the fixed-time API for private witnesses.
  return mul(H,z).subtract(y.multiplyUnsafe(e))
}

export function proveBid(policy: Policy, member: Member & {proof: Hex[]}, bid: Bid,
  seed: Uint8Array = randomBytes(32)) {
  const s = {launchId:policy.launchId, epoch:policy.epoch, root:policy.root, bidder:address(bid.bidder),
    capWei:member.capWei, launchCapWei:policy.capWei, lotWei:policy.lotWei ?? 1n, legacy:commit(policy,bid)}
  check(s.bidder === address(member.bidder) && verify(s.root,eligibility(s,s),member.proof),'ineligible')
  check(bid.maxBnbWei <= s.capWei && bid.maxBnbWei <= s.launchCapWei,'over cap')
  const ws = weights(s)
  check(bid.maxBnbWei % s.lotWei === 0n,'off lot')
  const sample = nonces(seed,prefix(s))
  const blind = sample()
  const amount = mul(G,bid.maxBnbWei).add(mul(H,blind)).toAffine()
  const statement = {...s, amount}
  const id = bidId(statement)
  let rest = bid.maxBnbWei - s.lotWei
  const bits = new Array<boolean>(ws.length)
  for (let i = ws.length-1; i >= 0; i--) {
    bits[i] = rest >= ws[i]
    if (bits[i]) rest -= ws[i]
  }
  check(rest === 0n,'range')
  let balance = blind
  const proof: Part[] = ws.map((w,i) => {
    const r = i === ws.length-1 ? balance : sample()
    balance = mod(balance-r)
    const delta = mul(G,w)
    const b = mul(H,r).add(bits[i] ? delta : Point.ZERO)
    const bit = b.toAffine()
    // Simulate one branch, use fresh Schnorr randomness for the actual opening.
    const fakeE = sample(), fakeZ = sample(), k = sample()
    const simulated = response(bits[i] ? b : b.subtract(delta), fakeE, fakeZ)
    const real = mul(H,k)
    const e = mod(challenge(id,i,w,bit,bits[i] ? simulated : real,bits[i] ? real : simulated)-fakeE)
    const z = mod(k+e*r)
    return bits[i] ? {bit,e0:fakeE,z0:fakeZ,e1:e,z1:z} : {bit,e0:e,z0:z,e1:fakeE,z1:fakeZ}
  })
  // Only 'publicBid' goes to a verifier. Never serialize the private opening.
  return {publicBid:{statement,path:[...member.proof],proof}, blind}
}

export function verifyBid(s: Statement, path: Hex[], proof: Part[]) {
  try {
    if (!verify(s.root,eligibility(s,s),path)) return false
    const ws = weights(s)
    if (ws.length !== proof.length) return false
    const amount = checked(s.amount)
    const id = bidId(s)
    let sum = mul(G,s.lotWei)
    for (const [i,w] of ws.entries()) {
      const {bit,e0,z0,e1,z1} = proof[i]
      if ([e0,z0,e1,z1].some(n=>n<0n || n>=Q)) return false
      const b = checked(bit)
      const a0 = response(b,e0,z0)
      const a1 = response(b.subtract(mul(G,w)),e1,z1)
      if (mod(e0+e1) !== challenge(id,i,w,bit,a0,a1)) return false
      sum = sum.add(b)
    }
    return sum.equals(amount)
  } catch { return false }
}

// Private reveal joins both commitments to one bid before it can be used in clear().
export function opensBid(s: Statement, bid: Bid, blind: bigint) {
  try {
    return blind > 0n && blind < Q && s.lotWei > 0n && bid.maxBnbWei % s.lotWei === 0n &&
      bid.maxBnbWei <= s.capWei && bid.maxBnbWei <= s.launchCapWei &&
      bid.maxBnbWei < 1n << 64n && address(bid.bidder) === address(s.bidder) &&
      commit(s,bid) === s.legacy && mul(G,bid.maxBnbWei).add(mul(H,blind)).equals(checked(s.amount))
  } catch { return false }
}
