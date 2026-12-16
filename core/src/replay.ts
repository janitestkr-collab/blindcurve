import { abi, canonical, CHAIN, check, hex, label, uint, UNIT, type Hex } from './abi.js'
import { allowlist, commit, eligibility, type Bid } from './identity.js'
import { buy, clear, sell, type Launch, type Pool, type Ticket } from './curve.js'
import { audit, seal, viewKey } from './audit.js'
import { encodePreview, modules, type Routes } from './hub.js'

export const modes = ['4STOCK','MEME'] as const
export type Mode = typeof modes[number]
export function fixture(mode: Mode) {
  const stock = mode === '4STOCK'
  const d = {launchId:label('BlindCurve.Synthetic.v1.'+mode),epoch:1n}
  const pool = { x:(stock ? 24n : 32n)*UNIT, y:(stock ? 100_000_000n : 1_000_000_000n)*UNIT,
    raised:0n, threshold:(stock ? 10n : 20n)*UNIT }
  const capWei = UNIT / (stock ? 5n : 2n)
  const bids: Bid[] = Array.from({length:51},(_,i) => ({
    bidder:hex(uint(BigInt(i+1)).subarray(12)),
    maxBnbWei: i >= 48 ? capWei : BigInt(85+(i*37)%113)*UNIT/(stock ? 1000n : 500n),
    maxPriceWei:10n**12n,
    // Published reproducibility fixtures only. Use freshSalt() for real commitments.
    salt:label('Synthetic.'+mode+'.'+i)
  }))
  const members = bids.map((b,i) => ({bidder:b.bidder,
    capWei:stock && i < 48 && i%4 === 0 ? 12n*UNIT/100n : capWei}))
  const list = allowlist(d,members)
  const launch: Launch = {...d,pool,root:list.root,bondWei:UNIT/100n,capWei}
  const tickets: Ticket[] = members.map((m,i) => ({...m,proof:list.proof(eligibility(d,m)),
    commitment:commit(d,bids[i]),depositWei:bids[i].maxBnbWei}))
  return {launch,tickets,bids}
}

type Order = {bidder: Hex; amountWei: bigint}
function unwind(pool: Pool, bots: {amountWei: bigint; tokenAtoms: bigint}[]) {
  const spentWei = bots.reduce((n,r) => n+r.amountWei,0n)
  const tokenAtoms = bots.reduce((n,r) => n+r.tokenAtoms,0n)
  const exit = sell(pool,tokenAtoms)
  return {spentWei,tokenAtoms,proceedsWei:exit.proceeds,netWei:exit.proceeds-spentWei,finalPool:exit.pool}
}
function sequential(initial: Pool, order: Order[], botIds: Set<Hex>) {
  let pool = initial, retailAtoms = 0n
  const bots = []
  for (const o of order) {
    const q = buy(pool,o.amountWei)
    check(q.refund === 0n, 'fixture hit migration early')
    pool = q.pool
    if (botIds.has(o.bidder)) bots.push({...o,tokenAtoms:q.tokens})
    else retailAtoms += q.tokens
  }
  const exit = unwind(pool,bots)
  check(exit.finalPool.y + retailAtoms === initial.y &&
    exit.finalPool.x + exit.proceedsWei === initial.x + order.reduce((s,v)=>s+v.amountWei,0n),
    'sequential conservation')
  return {retailAtoms,exit}
}
const positive = (v: bigint) => v > 0n ? v : 0n
const permute = <T>(rows: T[]) => rows.map((_,i) => rows[(i*17+7)%rows.length])

export function replay(mode: Mode) {
  const {launch:l,tickets,bids} = fixture(mode)
  const retail = bids.slice(0,48), bots = bids.slice(48)
  const ids = new Set(bots.map(b => b.bidder))
  const orders = tickets.map(t => ({bidder:t.bidder,
    amountWei:t.capWei < t.depositWei ? t.capWei : t.depositWei}))
  const front = sequential(l.pool,[...orders.slice(48),...orders.slice(0,48)],ids)
  const back = sequential(l.pool,orders,ids)
  const batch = clear(l,tickets,[...bots,...retail])
  const last = clear(l,[...tickets].reverse(),bids)
  const shuffled = clear(l,tickets,[...permute(retail),...bots])
  check(canonical(batch) === canonical(last) && canonical(batch) === canonical(shuffled),
    'order dependence')
  check(batch.settlementRoot && batch.price && batch.collectedWei === orders.reduce((s,o)=>s+o.amountWei,0n),
    'incomparable budgets')
  const botExit = (result: typeof batch) => unwind(result.pool,result.fills.filter(f => ids.has(f.bidder)))
  const blindFront = botExit(batch), blindBack = botExit(last)
  const publicMevWei = positive(front.exit.netWei-back.exit.netWei)
  const blindMevWei = positive(blindFront.netWei-blindBack.netWei)
  const key = viewKey()
  const encrypted = batch.fills.map(f => seal(l,f,key))
  const verified = audit(l,{...batch,revealedCount:bids.length},tickets,encrypted,key)
  const receipt = {launchId:l.launchId,epoch:l.epoch,eligibilityRoot:l.root,
    settlementRoot:batch.settlementRoot,collectedWei:batch.collectedWei,tokensOut:batch.tokensOut,
    migrate:batch.migrated}
  const routes = Object.fromEntries(Object.keys(modules).map((name,i) =>
    [name,hex(abi(BigInt(101+i)).subarray(12))])) as Routes
  return {
    mode, title: mode === '4STOCK' ? '4STOCK Confidential Launch' : 'Meme Batch Curve',
    retailCount:retail.length, botCount:bots.length, initialPool:l.pool, capWei:l.capWei, bondWei:l.bondWei,
    receipt, syntheticHook:encodePreview(routes,receipt),
    publicSequential:{front,back,frontRunMevWei:publicMevWei,
      retailTokenShortfallPpm:(back.retailAtoms-front.retailAtoms)*1_000_000n/back.retailAtoms,
      retailPricePremiumPpm:(back.retailAtoms-front.retailAtoms)*1_000_000n/front.retailAtoms},
    blindBatch:{priceWeiPerToken:batch.price, finalPoolBeforeExit:batch.pool,
      retailAtoms:batch.tokensOut-blindFront.tokenAtoms,frontExit:blindFront,backExit:blindBack,
      frontRunMevWei:blindMevWei,orderingAdvantagePpm:
        (blindFront.tokenAtoms-blindBack.tokenAtoms)*1_000_000n/blindBack.tokenAtoms,
      escrowWei:batch.escrow,returnedWei:batch.returned,forfeitedWei:batch.forfeitedWei,
      tokenResidual: l.pool.y-batch.pool.y-batch.tokensOut,
      weiResidual:batch.escrow-batch.collectedWei-batch.returned-batch.forfeitedWei,
      curveRounding:batch.pool.x*batch.pool.y-l.pool.x*l.pool.y,
      auditedWallets:verified, permutationsChecked:3},
    savedWei:publicMevWei-blindMevWei
  }
}
export function proof() {
  return {version:'BlindCurve/1',chainId:CHAIN,synthetic:true,tokenDecimals:18,
    scope:'Local synthetic fixtures. No RPC, gas, fees, deployment or production privacy claim.',
    mevDefinition:'Positive difference in bot coalition exit P&L between first and last placement.',
    modules,scenarios:modes.map(replay)}
}
