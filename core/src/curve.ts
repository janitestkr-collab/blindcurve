import { address, bytes, check, hex, keccak, UNIT, uint, type Hex } from './abi.js'
import { commit, eligibility, settlementLeaf, tree, verify, type Bid, type Member, type Domain } from './identity.js'

export interface Pool {
  x: bigint // virtual BNB + actual BNB, wei
  y: bigint // unsold token atoms
  raised: bigint
  threshold: bigint
}
function validate(p: Pool) {
  for (const n of [p.x,p.y,p.raised,p.threshold]) uint(n)
  check(p.x > p.raised && p.y > 0n && p.raised < p.threshold, 'invalid or migrated pool')
}
const min = (a: bigint, b: bigint) => a < b ? a : b
export function buy(p: Pool, budget: bigint) {
  validate(p)
  uint(budget)
  const cost = min(budget, p.threshold - p.raised)
  const tokens = p.y * cost / (p.x + cost)
  check(tokens > 0n, 'dust purchase')
  uint(p.x + cost)
  return { cost, tokens, refund: budget-cost,
    pool: { ...p, x:p.x+cost, y:p.y-tokens, raised:p.raised+cost } }
}
export function sell(p: Pool, tokens: bigint) {
  validate(p)
  uint(tokens)
  uint(p.y + tokens)
  const proceeds = p.x * tokens / (p.y + tokens)
  check(proceeds > 0n && proceeds <= p.raised, 'dust or insufficient real BNB')
  return { proceeds, pool:{ ...p, x:p.x-proceeds, y:p.y+tokens, raised:p.raised-proceeds } }
}

type Weight = { bidder: Hex; weight: bigint }
const compare = (a: Hex,b: Hex) => a < b ? -1 : a > b ? 1 : 0
// Hamilton apportionment. Remainders use canonical wallet bytes as final tie breaker.
export function apportion(total: bigint, rows: readonly Weight[]) {
  const sum = rows.reduce((s,r) => s + r.weight, 0n)
  const amounts = new Map<Hex,bigint>()
  check(total >= 0n && sum > 0n, 'invalid total')
  let dust = total
  const ranks = rows.map(({bidder,weight}) => {
    check(weight >= 0n && !amounts.has(bidder), 'invalid weight')
    const q = total * weight / sum
    amounts.set(bidder,q)
    dust -= q
    return {bidder, rem: total * weight % sum}
  }).sort((a,b) => a.rem === b.rem ? compare(a.bidder,b.bidder) : a.rem > b.rem ? -1 : 1)
  for (const {bidder} of ranks) {
    if (!dust) break
    amounts.set(bidder, amounts.get(bidder)! + 1n)
    dust--
  }
  check(!dust,'allocation residue')
  return amounts
}

export interface Launch extends Domain {
  pool: Pool
  root: Hex
  bondWei: bigint
  capWei: bigint
}
export interface Ticket extends Member {
  proof: Hex[]
  commitment: Hex
  depositWei: bigint // privately escrowed budget, plus the separate fixed bond
}
export interface Fill extends Member {
  commitment: Hex
  amountWei: bigint
  tokenAtoms: bigint
  refundWei: bigint
  bondRefundWei: bigint
  reason: 'filled' | 'unrevealed' | 'limit' | 'dust'
  saltHash: Hex | null
}

// Caller supplies the frozen escrow roster and authenticated private reveals.
// Invalid submissions fail atomically. A caller may retry without an invalid reveal.
export function clear(l: Launch, tickets: readonly Ticket[], reveals: readonly Bid[]) {
  validate(l.pool)
  uint(l.bondWei)
  uint(l.capWei)
  check(l.bondWei > 0n && l.capWei > 0n && tickets.length, 'empty launch')
  const roster = new Map<Hex, Ticket>()
  for (const t of tickets) {
    const id = address(t.bidder)
    check(!roster.has(id), 'duplicate bidder')
    check(verify(l.root, eligibility(l,t), t.proof), 'invalid eligibility proof')
    uint(t.depositWei)
    check(t.depositWei > 0n, 'empty escrow')
    roster.set(id, {...t, bidder:id, commitment:hex(bytes(t.commitment,32))})
  }
  const bids = new Map<Hex,Bid>()
  for (const b of reveals) {
    const id = address(b.bidder), t = roster.get(id)
    check(t && !bids.has(id), 'unknown or duplicate reveal')
    check(commit(l,b) === t.commitment, 'commitment mismatch')
    check(b.maxBnbWei === t.depositWei, 'escrow mismatch')
    bids.set(id,b)
  }
  const fills: Fill[] = [...roster.keys()].sort().map(id => {
    const t = roster.get(id)!, b = bids.get(id)
    return {bidder:id,capWei:t.capWei,commitment:t.commitment,
      amountWei:0n,tokenAtoms:0n,refundWei:t.depositWei,bondRefundWei:b ? l.bondWei : 0n,
      reason:b ? 'filled' : 'unrevealed',saltHash:b ? keccak(bytes(b.salt,32)) : null}
  })
  const forfeitedWei = BigInt(tickets.length-bids.size)*l.bondWei
  let pool = {...l.pool}
  let price: { numerator: bigint; denominator: bigint } | null = null
  // Reject the lowest violating price tier, then recompute. This intentionally
  // avoids marginal repricing of a bid. At least one row exits on every retry.
  while (true) {
    const active = fills.filter(r => r.reason === 'filled')
    if (!active.length) break
    const demand = active.map(r => ({bidder:r.bidder, weight:min(r.refundWei,min(l.capWei,r.capWei))}))
    const total = min(demand.reduce((s,r) => s+r.weight,0n), pool.threshold-pool.raised)
    if (pool.y*total < pool.x+total) {
      for (const r of active) r.reason = 'dust'
      break
    }
    const quote = buy(pool,total)
    const paid = apportion(total,demand)
    const tokens = apportion(quote.tokens,active.map(r => ({bidder:r.bidder,weight:paid.get(r.bidder)!})))
    const limit = (r: Fill) => bids.get(r.bidder)!.maxPriceWei
    const dust = active.filter(r => !paid.get(r.bidder) || !tokens.get(r.bidder))
    if (dust.length) {
      for (const r of dust) r.reason = 'dust'
      continue
    }
    const failed = active.filter(r => total*UNIT > limit(r)*quote.tokens ||
      paid.get(r.bidder)!*UNIT > limit(r)*tokens.get(r.bidder)!)
    if (failed.length) {
      const bottom = failed.map(limit).reduce(min)
      for (const r of failed) if (limit(r) === bottom) r.reason = 'limit'
      continue
    }
    for (const r of active) {
      r.amountWei = paid.get(r.bidder)!
      r.tokenAtoms = tokens.get(r.bidder)!
      r.refundWei -= r.amountWei
    }
    price = {numerator:total*UNIT,denominator:quote.tokens}
    pool = quote.pool
    break
  }
  const collectedWei = fills.reduce((s,r) => s+r.amountWei,0n)
  const tokensOut = fills.reduce((s,r) => s+r.tokenAtoms,0n)
  const escrow = tickets.reduce((s,t) => s+t.depositWei+l.bondWei,0n)
  const returned = fills.reduce((s,r) => s+r.refundWei+r.bondRefundWei,0n)
  check(escrow === returned+collectedWei+forfeitedWei && pool.x-l.pool.x === collectedWei &&
    pool.raised-l.pool.raised === collectedWei && pool.y+tokensOut === l.pool.y &&
    pool.x*pool.y >= l.pool.x*l.pool.y && pool.x*pool.y-l.pool.x*l.pool.y < pool.x,
    'conservation failure')
  const leaves = fills.filter(r => r.saltHash).map(r =>
    settlementLeaf(l,r.commitment,r.bidder,r.amountWei,r.tokenAtoms,r.saltHash!))
  return {fills, price, pool, collectedWei, tokensOut, forfeitedWei, escrow, returned,
    migrated:pool.raised === pool.threshold, settlementRoot:leaves.length ? tree(leaves).root : null}
}
