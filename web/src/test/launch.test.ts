import { describe, expect, it } from 'vitest'
import { W, admissionFor, book, clearLaunch, parseBook, presets, v3Book } from '../lib/launch'
import { boundaries, snippets, type ModuleKey } from '../lib/moduleConfig'

const settings = presets['4STOCK']
describe('Custom Simulation', () => {
  it('weights retail by tokens, excludes bots and reacts to actual arrival order', () => {
    const rows = book('Snipers')
    const a = clearLaunch(settings, rows)
    const retail = a.publicRun.fills.filter(f => f.role === 'retail')
    const price = retail.reduce((s, f) => s + f.paid, 0n) * W * 1000000n /
      retail.reduce((s, f) => s + f.tokens, 0n)
    expect(a.openImpact.retailPrice).toBe(price)
    expect(a.retailDelta).toBe(a.sealedImpact.retailPrice! - price)
    const b = clearLaunch(settings, rows.map(r => r.role === 'sniper' ? {...r, second: '85'} : r))
    expect(b.delta).toBe(a.delta)
    expect(b.retailDelta).not.toBe(a.retailDelta)
  })
  it('compares the same bids across cap and window changes including full late refunds', () => {
    const rows = parseBook('bot,sniper,1,0\nbuyer,retail,1,1')
    const a = clearLaunch({...settings, target:'2'}, rows)
    const b = clearLaunch({...settings, target:'2', window:'1', cap:'1'}, rows)
    expect(a.sealedImpact.met).toBe(true)
    expect(b.sealedImpact.met).toBe(false)
    expect(b.sealedImpact.refund).toBe(2n * W - b.sealed.paid)
    expect(b.sealedImpact.refund).toBeGreaterThan(W)
    expect(b.retailDelta).toBeNull()
  })
  it('rejects invalid lots, over-cap and late v3 rows before escrow without clipping', () => {
    const rows = v3Book()
    rows[0].bnb = '0.201'
    rows[1].bnb = '0.0011'
    rows[2].bnb = '0.121'
    rows[3].second = '90'
    const run = clearLaunch({...settings, v3:'4STOCK'}, rows)
    expect(run.sealed.fills).toHaveLength(4)
    expect(run.sealedImpact.refund).toBe(0n)
    for (const i of [0,1,2,3]) expect(() => admissionFor(run, i, 'session')).toThrow(/eligible/)
    expect(clearLaunch({...settings, v3:'MEME'}, rows).sealed.fills).toHaveLength(6)
  })
  it('shares the local roster across tiers and passes the exact selected amount and wallet', () => {
    const rows = v3Book()
    rows[2].bnb = '0.117'
    const run = clearLaunch({...settings, v3:'4STOCK'}, rows)
    const a = admissionFor(run, 0, 'session'), b = admissionFor(run, 2, 'session')
    expect(b.amount).toBe('0.117')
    expect(b.bundle.policyHash).toBe(a.bundle.policyHash)
    expect(b.bundle.judgeWallet).not.toBe(a.bundle.judgeWallet)
    expect(b.bundle.walletCapWei).toBe(12n * W / 100n)
    expect(b.bundle.policy.x).toBe(24n * W)
    expect(b.bundle.policy.threshold).toBe(run.target)
  })
  it('conserves escrow and clears identical wallet amounts after reordering tied arrivals', () => {
    const rows = book('Snipers').map(row => ({...row, second: '0'}))
    const a = clearLaunch(settings, rows)
    const b = clearLaunch(settings, rows.reverse())
    expect(a.publicRun.fills[0].key).not.toBe(b.publicRun.fills[0].key)
    for (const f of a.sealed.fills) {
      expect(f.paid + f.refund).toBe(f.budget)
      expect(b.sealed.fills.find(g => g.key === f.key)?.tokens).toBe(f.tokens)
    }
    expect(a.sealed.tokens).toBe(a.supply * W * a.sealed.paid / (12n * W + a.sealed.paid))
  })
  it('clips a whale against the supply cap in both markets and refunds late arrivals', () => {
    const run = clearLaunch({...settings, window: '6'}, book('Whale'))
    for (const f of [run.wallets[0].open, run.wallets[0].sealed]) {
      expect(f.tokens).toBeLessThanOrEqual(10000000n * W)
      expect(f.refund).toBeGreaterThan(0n)
    }
    expect(run.wallets[1].sealed.refund).toBe(run.wallets[1].budget)
    expect(run.wallets[1].open.tokens).toBe(0n)
  })
  it('measures first-minus-last unwind in wei and removes no MEV without snipers', () => {
    const pair = parseBook('bot,sniper,1,0\nbuyer,retail,1,1')
    const run = clearLaunch({...settings, cap:'100'}, pair)
    const [a,b] = run.publicRun.fills
    const cash = 14n * W
    expect(run.eliminated).toBe(cash*a.tokens/(run.supply*W-b.tokens) - cash*b.tokens/(run.supply*W-a.tokens))
    expect(run.eliminated).toBeGreaterThan(0n)
    expect(clearLaunch(settings, book('Whale')).eliminated).toBe(0n)
  })
  it('imports exact JSON decimals and blocks duplicate wallets across roles', () => {
    const rows = parseBook('[{"wallet":"Ada","role":"retail","bnb":"0.100000000000000001","second":2}]')
    expect(clearLaunch(settings, rows).sealed.paid).toBe(100000000000000001n)
    expect(() => parseBook('Ada,retail,1,0\nada,whale,1,2')).toThrow(/unique/)
  })
  it('exports six parameter-bound local previews without wallet IDs or replay evidence', () => {
    const run = clearLaunch({...settings, ticker:'SUN', window:'32'}, book('Snipers'))
    for (const key of Object.keys(boundaries) as ModuleKey[]) {
      const {json,sol} = snippets(run, key)
      expect(JSON.parse(json)).toMatchObject({mode:'Custom Simulation', proof:null, ticker:'SUN',
        windowSeconds:32, collectedWei:String(run.sealed.paid), module:boundaries[key][0]})
      expect(json + sol).not.toContain('Bot-A')
      expect(sol).toContain('selected = m.' + key)
      expect(sol).toContain(String(run.sealed.tokens))
    }
  })
})
