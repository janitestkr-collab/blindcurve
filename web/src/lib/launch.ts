import { buildMerkleTree, eligibilityLeafV3, keccakLabel, policyHashV3, type Hex } from '@blindcurve/bidV3'
import { buildInteractiveV3Policy, parseV3DecimalBnbToWei, serializePolicy, v3Cap, type TierChoice } from './v3Evidence'
import type { ScenarioMode } from './ssot'

export type Role = 'retail' | 'sniper' | 'whale'
export type Row = { wallet: string; role: Role; bnb: string; second: string; tier?: TierChoice }
export type Settings = { ticker: string; supply: string; floor: string; cap: string; window: string; target: string; v3?: ScenarioMode }
export const presets: Record<string, Settings> = {
  '4STOCK': { ticker: '4STOCK', supply: '100000000', floor: '0.12', cap: '10', window: '90', target: '10' },
  Token: { ticker: 'MEME', supply: '500000000', floor: '0.02', cap: '20', window: '60', target: '20' },
}
export const roles: Role[] = ['retail', 'sniper', 'whale']
export function book(kind: string): Row[] {
  const bids: Row[] = ['1.2', '0.56', '0.92', '0.4', '1.04', '0.72'].map((bnb, i) =>
    ({ wallet: 'Buyer-' + (i + 1), role: 'retail', bnb, second: String(6 + 9 * i) }))
  if (kind === 'Whale') bids.unshift({ wallet: 'Fund', role: 'whale', bnb: '14', second: '2' })
  if (kind === 'Snipers') bids.unshift(
    { wallet: 'Bot-A', role: 'sniper', bnb: '1.6', second: '0' },
    { wallet: 'Bot-B', role: 'sniper', bnb: '1', second: '1' })
  return bids
}

export function v3Book(): Row[] {
  const amounts = ['0.2', '0.18', '0.1', '0.15', '0.12', '0.08', '0.16', '0.11']
  return book('Snipers').map((row, i) => ({
    ...row, bnb: amounts[i], tier: i === 2 || i === 4 ? 'restricted' : 'standard',
  }))
}

export const W = 10n ** 18n
const million = 1000000n
const min = (a: bigint, b: bigint) => a < b ? a : b
export function decimal(n: bigint, digits = 18) {
  const abs = n < 0n ? -n : n
  const scale = 10n ** BigInt(18 - digits)
  const rounded = (abs + scale / 2n) / scale * scale
  const tail = String(rounded % W).padStart(18, '0').replace(/0+$/, '')
  return (n < 0n ? '-' : '') + (abs && !rounded ? '<0.' + '0'.repeat(digits - 1) + '1'
    : String(rounded / W) + (tail ? '.' + tail : ''))
}
function positive(value: string, precision: number, name: string) {
  if (!/^(?:\d+|\d*\.\d+)$/.test(value) || value.length > 32)
    throw Error(name + ' must be a positive decimal.')
  const [whole, fraction = ''] = value.split('.')
  if (fraction.length > precision) throw Error(name + ' allows ' + precision + ' decimal places.')
  const n = BigInt(whole + fraction.padEnd(precision, '0'))
  if (!n) throw Error(name + ' must be positive.')
  return n
}
function readRows(rows: Row[]) {
  if (!rows.length || rows.length > 64) throw Error('Use 1–64 bids.')
  const seen = new Set<string>()
  return rows.map(({wallet, role, bnb, second}, index) => {
    const label = 'Bid ' + (index + 1)
    const key = wallet.toLowerCase()
    if (!/^[\w.-]{1,42}$/.test(wallet) || seen.has(key)) throw Error(label + ' needs a unique wallet ID (1–42 letters, digits, dots, dashes or underscores).')
    seen.add(key)
    if (!roles.includes(role) || !/^\d{1,6}$/.test(second)) throw Error(label + ' needs retail, sniper or whale and a whole arrival second.')
    const budget = positive(bnb, 18, label + ' BNB')
    if (budget >= 1n << 64n) throw Error(label + ' exceeds the BN254 bid format limit of 18.446744073709551615 BNB.')
    return { key, wallet, role, budget, time: Number(second), index }
  })
}

export function parseBook(raw: string): Row[] {
  if (raw.length > 32000) throw Error('Paste up to 32,000 characters.')
  const text = raw.trim()
  const data: unknown = text.startsWith('[') ? JSON.parse(text) :
    text.replace(/^wallet,role,bnb,second\r?\n/i, '').split(/\r?\n/).map(line => {
      const fields = line.split(',').map(v => v.trim())
      if (fields.length !== 4) throw Error('CSV needs wallet,role,bnb,second.')
      const [wallet, role, bnb, second] = fields
      return {wallet, role, bnb, second}
    })
  if (!Array.isArray(data)) throw Error('Expected an array of bids.')
  const rows = data.map(r => {
    if (typeof r?.wallet !== 'string' || typeof r.bnb !== 'string' ||
      !['string','number'].includes(typeof r.second)) throw Error('Use a wallet string, quoted BNB amount and arrival second.')
    if (r.tier !== undefined && r.tier !== 'standard' && r.tier !== 'restricted')
      throw Error('Use standard or restricted for tier.')
    return { wallet: r.wallet, role: r.role, bnb: r.bnb, second: String(r.second), tier: r.tier }
  })
  readRows(rows)
  return rows
}

type Bid = ReturnType<typeof readRows>[number]
function fill(bid: Bid, paid: bigint, tokens: bigint) {
  return { ...bid, paid, tokens, refund: bid.budget - paid, price: tokens ? paid * W * million / tokens : 0n }
}
type Fill = ReturnType<typeof fill>
function totals(fills: Fill[], x: bigint, y: bigint) {
  const paid = fills.reduce((s, f) => s + f.paid, 0n)
  const tokens = fills.reduce((s, f) => s + f.tokens, 0n)
  const bots = fills.filter(f => f.role === 'sniper')
  const inventory = bots.reduce((s, f) => s + f.tokens, 0n)
  const pnl = (x + paid) * inventory / (y - tokens + inventory) - bots.reduce((s, f) => s + f.paid, 0n)
  return { fills, paid, tokens, pnl, price: tokens ? paid * W * million / tokens : 0n }
}
function sequential(order: Bid[], x: bigint, y: bigint, cap: bigint) {
  let cash = x, stock = y
  const fills = order.map(b => {
    const tokens = min(stock * b.budget / (cash + b.budget), cap)
    const paid = !tokens ? 0n : tokens === cap ? (cash * tokens + stock - tokens - 1n) / (stock - tokens) : b.budget
    cash += paid
    stock -= tokens
    return fill(b, paid, tokens)
  })
  return totals(fills, x, y)
}

// Solve the common budget ceiling c <= cap * (x + sum(min(b_i,c))) / y.
// The difference is concave and positive at zero, so feasible ceilings form a prefix.
function uniform(order: Bid[], x: bigint, y: bigint, cap: bigint) {
  const sum = (c: bigint) => order.reduce((s, b) => s + min(b.budget, c), 0n)
  let lo = 0n, hi = order.reduce((s, b) => s + b.budget, 0n)
  while (lo < hi) {
    const mid = (lo + hi + 1n) / 2n
    if (mid * y <= cap * (x + sum(mid))) lo = mid
    else hi = mid - 1n
  }
  const paid = sum(lo)
  const sold = y * paid / (x + paid)
  const shares = order.map(b => {
    const amount = min(b.budget, lo)
    return { b, amount, base: sold * amount / paid, remainder: sold * amount % paid }
  })
  // Largest remainder with a stable wallet tie break, independent of arrival.
  shares.sort((a,b) => a.remainder === b.remainder ? (a.b.key < b.b.key ? -1 : 1) : a.remainder > b.remainder ? -1 : 1)
  const extra = sold - shares.reduce((s, f) => s + f.base, 0n)
  const fills = shares.map(({b, amount, base}, i) => fill(b, amount, base + (BigInt(i) < extra ? 1n : 0n)))
  if (fills.some(f => !f.tokens)) throw Error('A bid is too small to receive one token atom. Increase its budget or the supply.')
  return totals(fills, x, y)
}

export function clearLaunch(settings: Settings, rows: Row[]) {
  const { v3 } = settings
  const policy = v3 && buildInteractiveV3Policy(v3, 'standard').policy
  const ticker = v3 ?? settings.ticker
  if (!/^[A-Za-z0-9]{1,12}$/.test(ticker)) throw Error('Ticker needs 1–12 letters or digits.')
  const supply = policy ? policy.y / W : positive(settings.supply, 0, 'Supply')
  const floor = policy ? policy.x * million / supply : positive(settings.floor, 12, 'Floor') * million
  const target = policy?.threshold ?? positive(settings.target, 18, 'Raise target')
  // A full-supply ceiling leaves admitted v3 amounts untouched on both curves.
  const capBps = policy ? 10000n : positive(settings.cap, 2, 'Wallet cap')
  const seconds = positive(settings.window, 0, 'Window')
  if (supply > 10n ** 15n || floor > 1000n * W || capBps > 10000n || seconds > 86400n)
    throw Error('Use ≤10¹⁵ tokens, ≤1,000 BNB per million, ≤100% cap and ≤86,400 seconds.')
  const y = supply * W, x = supply * floor / million, cap = y * capBps / 10000n
  if (x * capBps < 10000n) throw Error('Raise supply, floor or cap to cover one wei per wallet.')
  const bids = readRows(rows)
  const checked = bids.map(b => {
    const row = rows[b.index]
    const tier = v3 === '4STOCK' && row.tier === 'restricted' ? 'restricted' as const : 'standard' as const
    const parsed = v3 && parseV3DecimalBnbToWei(row.bnb, v3Cap(v3, tier))
    const rejection = parsed && !parsed.ok ? parsed.error : v3 && b.time >= seconds ? 'Outside window' : null
    return { ...b, tier, rejection }
  })
  const active = checked.filter(b => !b.rejection && b.time < seconds).sort((a,b) => a.time - b.time)
  const first = active.filter(b => b.role === 'sniper')
  const rest = active.filter(b => b.role !== 'sniper')
  const publicRun = sequential(active, x, y, cap)
  const sealed = uniform(active, x, y, cap)
  const front = sequential([...first, ...rest], x, y, cap)
  const back = sequential([...rest, ...first], x, y, cap)
  const delta = front.pnl - back.pnl
  const wallets = checked.map(b => {
    const empty = fill(b, 0n, 0n)
    // A rejected offer never entered escrow.
    if (b.rejection) empty.refund = 0n
    return { ...b, late: b.time >= seconds,
      open: publicRun.fills.find(f => f.index === b.index) ?? empty,
      sealed: sealed.fills.find(f => f.index === b.index) ?? empty }
  })
  function impact(side: 'open' | 'sealed') {
    let paid = 0n, tokens = 0n, refund = 0n
    for (const w of wallets) {
      const f = w[side]
      refund += f.refund
      if (w.role === 'retail') {
        paid += f.paid
        tokens += f.tokens
      }
    }
    const raised = side === 'open' ? publicRun.paid : sealed.paid
    return { retailPrice: tokens ? paid * W * million / tokens : null, refund, raised, met: raised >= target }
  }
  const openImpact = impact('open'), sealedImpact = impact('sealed')
  return { ticker, supply, floor, capBps, seconds, wallets, publicRun, sealed, v3, target, openImpact, sealedImpact,
    retailDelta: priceDelta(sealedImpact.retailPrice, openImpact.retailPrice),
    firstPnl: front.pnl, lastPnl: back.pnl, delta, eliminated: delta > 0n ? delta : 0n }
}
export function priceDelta(price: bigint | null, baseline: bigint | null) {
  return price === null || baseline === null ? null : price - baseline
}

export type Run = ReturnType<typeof clearLaunch>

// Bind the local roster and policy without publishing labels, bids or arrival times.
// The private session nonce prevents guessing wallet labels from the public addresses.
export function admissionFor(run: Run, index: number, nonce: string) {
  const selected = run.wallets[index]
  if (!run.v3 || !selected || selected.rejection || !selected.sealed.paid || !nonce)
    throw Error('Select an eligible v3 bid inside the window.')
  const base = buildInteractiveV3Policy(run.v3, selected.tier)
  const launchId = keccakLabel(`BlindCurve.CustomV3.${nonce}.${run.v3}.${run.seconds}`)
  const addresses = run.wallets.map(w => ('0x' + keccakLabel(nonce + ':' + w.key).slice(-40)) as Hex)
  const leaves = run.wallets.map((w, i) =>
    eligibilityLeafV3(launchId, base.policy.epoch, addresses[i], v3Cap(base.mode, w.tier)))
  const tree = buildMerkleTree(leaves)
  const policy = { ...base.policy, launchId, root: tree.root }
  return {
    wallet: selected.wallet, amount: decimal(selected.budget),
    bundle: { ...base, key: 'custom-' + base.key, policy, serializedPolicy: serializePolicy(policy),
      policyHash: policyHashV3(policy), judgeWallet: addresses[index], judgePath: tree.proof(leaves[index]),
      rosterSize: leaves.length },
  }
}
