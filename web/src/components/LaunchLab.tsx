import { useEffect, useMemo, useRef, useState } from 'react'
import { pedersenCommitV3, sampleScalarV3 } from '@blindcurve/bidV3'
import { BidVerifier } from './BidVerifier'
import { admissionFor, book, clearLaunch, decimal, parseBook, presets, priceDelta, roles, v3Book, type Row, type Run, type Settings } from '../lib/launch'

const sampleLabel = 'Replace with eligible sample bids'

export function useLaunch() {
  const [settings, setSettings] = useState(presets['4STOCK'])
  const [rows, setRows] = useState(() => book('Snipers'))
  const result = useMemo(() => {
    try { return { run: clearLaunch(settings, rows) } }
    catch (e) { return { error: (e as Error).message } }
  }, [settings, rows])
  return { settings, setSettings, rows, setRows, result }
}

function price(n: bigint | null) { return n === null ? '—' : decimal(n, 7) }
function signed(n: bigint | null) { return (n !== null && n > 0n ? '+' : '') + price(n) }

function Curve({run, baseline, pin}: {run: Run; baseline?: Run; pin: () => void}) {
  const { publicRun, sealed, eliminated } = run
  const prices = publicRun.fills.map(f => f.price)
  const max = prices.reduce((a,b) => a > b ? a : b, sealed.price || run.floor)
  const y = (price: bigint) => 180 - Number(price * 15000n / max) / 100
  const x = (n: number) => 96 + n * 490 / prices.length
  const step = prices.map((price, i) => (i ? 'V' : 'M96 ') + y(price) + ' H' + x(i+1)).join(' ')
  return <section className="lab-panel lab-results">
    <div className="lab-line">
      <h2>Retail buyer · average fill price</h2>
      <span>{prices.length} of {run.wallets.length} filled</span>
    </div>
    <div className="lab-number" aria-live="polite">{signed(run.retailDelta)}
      <small>{run.retailDelta === null ? 'No comparable retail fills' : 'BNB / 1M · sealed − public'}</small>
    </div>
    <div className="lab-pair">
      {[run.openImpact, run.sealedImpact].map((side,i) => <div key={i}>
        <b>{i ? 'Sealed batch' : 'Public curve'}</b>
        <strong>{price(side.retailPrice)}</strong>
        <span>BNB / 1M · retail</span>
        <p>Total refund · {decimal(side.refund, 6)} BNB</p>
        <p>Raised · {decimal(side.raised, 6)} / {decimal(run.target)} BNB</p>
        <b>Target {side.met ? 'met' : 'unmet'}</b>
      </div>)}
    </div>
    <div className="lab-compare">
      <div className="lab-line">
        <b>Same bids · sealed policy comparison</b>
        <button className="subtle-action-btn" onClick={pin}>Pin current policy</button>
      </div>
      {baseline ? <>
        <span>vs {baseline.v3 ? 'v3 tiers' : decimal(baseline.capBps * 10n ** 16n) + '% cap'} · {String(baseline.seconds)}s</span>
        <p>Retail {signed(priceDelta(run.sealedImpact.retailPrice, baseline.sealedImpact.retailPrice))} BNB / 1M. Refund {signed(run.sealedImpact.refund - baseline.sealedImpact.refund)} BNB. Target {baseline.sealedImpact.met ? 'met' : 'unmet'} → {run.sealedImpact.met ? 'met' : 'unmet'}</p>
      </> : <span>Pin a baseline, then adjust the cap or window.</span>}
    </div>
    <div className="lab-line"><b>All fills (BNB / 1M)</b><span>Public steps · Sealed dashed</span></div>
    {prices.length ? <svg viewBox="0 0 600 222" role="img" aria-label="Effective price in BNB per million tokens by arrival. Public steps versus uniform sealed price.">
      {[0n,1n,2n,3n].map(n => {
        const v = n * max / 3n
        return <g key={String(n)}>
          <line x1="96" x2="586" y1={y(v)} y2={y(v)} stroke="var(--color-hairline)" />
          <text x="86" y={y(v)+5} textAnchor="end">{Number(decimal(v)).toPrecision(3)}</text>
        </g>
      })}
      <path d={step} fill="none" stroke="var(--color-ink)" strokeWidth="3" />
      <path d={'M96 ' + y(sealed.price) + ' H586'} stroke="var(--color-accent)" strokeWidth="4" strokeDasharray="10 5"/>
      <text x="96" y="209">First bid</text><text x="586" y="209" textAnchor="end">Arrival order →</text>
    </svg> : <p>No fills. Check the window and bid limits.</p>}
    <details>
      <summary>Bot First vs Last Ordering Spread · {signed(run.delta)} BNB</summary>
      <p>Snipers sell together immediately after the last buy. Profit with snipers first is {decimal(run.firstPnl)} BNB, versus {decimal(run.lastPnl)} BNB last. Signed difference {decimal(run.delta)} BNB.</p>
      <p>Sealed ordering difference is 0 BNB. {eliminated === 0n && 'No positive advantage to remove. '}Sealed exit PnL is {decimal(sealed.pnl)} BNB. No fees or gas modeled.</p>
    </details>
  </section>
}

function WalletFill({fill}: {fill: Run['wallets'][number]['open']}) {
  return <div className="lab-fill">
    <b>{decimal(fill.tokens, 3)}</b>
    <span>{decimal(fill.refund, 6)} returned</span>
    <span>{fill.tokens ? decimal(fill.price, 7) : '—'} / 1M</span>
  </div>
}

function Commitments({run}: {run: Run}) {
  const [points, setPoints] = useState<{run: Run; data: string[]}>()
  useEffect(() => {
    const timer = setTimeout(() => {
      try {
        const data = run.wallets.map(({budget}) => {
          const {x, y} = pedersenCommitV3(budget, sampleScalarV3())
          return [x,y].map(n => '0x' + n.toString(16).padStart(64,'0')).join(' · ')
        })
        setPoints({run, data})
      } catch { setPoints({run, data: []}) }
    }, 240)
    return () => clearTimeout(timer)
  }, [run])
  const data = points?.run === run ? points.data : undefined
  return <details className="lab-commit">
    <summary>Browser BN254 commitments · {data ? data.length ? data.length + ' generated' : 'unavailable' : 'generating…'}</summary>
    <p>Each proposed budget gets a fresh random blinding factor on edit. These local points (x, y) do not attest admission or settlement.</p>
    {data?.map((point,i) => <p key={i}><b>{run.wallets[i].wallet}</b> <code>{point}</code></p>)}
  </details>
}

const fields: [keyof Settings,string][] = [
  ['ticker','Ticker'], ['supply','Supply · tokens'], ['floor','Floor · BNB / 1M'],
  ['cap','Wallet cap · % supply'], ['window','Window · seconds'], ['target','Raise target · BNB'],
]

export function LaunchLab({lab, verified, canProve, openModules}: {
  lab: ReturnType<typeof useLaunch>; verified: boolean; canProve: boolean; openModules: () => void
}) {
  const { settings, setSettings, rows, setRows, result: {run, error} } = lab
  const { v3 } = settings
  const [reference, setReference] = useState<{cap: string; window: string; tiers: Map<string, Row['tier']>}>({
    cap: '10', window: '90', tiers: new Map(),
  })
  const baseline = useMemo(() => {
    try {
      return clearLaunch({...settings, cap: reference.cap, window: reference.window},
        rows.map(row => reference.tiers.has(row.wallet) ? {...row, tier: reference.tiers.get(row.wallet)} : row))
    } catch { return undefined }
  }, [settings, reference, rows])
  const pin = () => setReference({cap: settings.cap, window: settings.window,
    tiers: new Map(rows.map(row => [row.wallet, row.tier ?? 'standard']))})
  const nonce = useRef('')
  const [selection, select] = useState<{run: Run; index: number; bid: ReturnType<typeof admissionFor>}>()
  const [proofError, setProofError] = useState('')
  function verify(index: number) {
    if (!canProve || !run) return
    try {
      nonce.current ||= crypto.randomUUID()
      select({run, index, bid: admissionFor(run, index, nonce.current)})
      setProofError('')
    } catch (e) { setProofError((e as Error).message) }
  }
  const [paste, setPaste] = useState('')
  const [issue, setIssue] = useState('')
  const update = (index: number, field: keyof Row, value: string) =>
    setRows(rows.map((r,i) => i === index ? {...r, [field]: value} : r))
  function add() {
    let n = rows.length + 1
    while (rows.some(r => r.wallet.toLowerCase() === 'buyer-' + n)) n++
    setRows([...rows, {wallet: 'Buyer-' + n, role:'retail', bnb:v3 ? '0.1' : '0.5', second:'0'}])
  }
  function replace() {
    try {
      setRows(parseBook(paste))
      setIssue('')
      setPaste('')
    } catch (e) { setIssue((e as Error).message) }
  }
  return <div className="lab">
    <div className="lab-line lab-head">
      <div>
        <h1 className="hero-title">Custom Launch Lab</h1>
        <strong className="lab-tag">Custom Simulation</strong>
      </div>
      <button className="lab-primary" onClick={openModules}>OpenFour workbench</button>
    </div>
    <div className="lab-line">
      <div className="lab-toggle" role="group" aria-label="Admission policy">
        <button aria-pressed={!v3} onClick={() => setSettings({...settings, v3: undefined})}>Refund excess</button>
        <button aria-pressed={!!v3} onClick={() => setSettings({...settings, v3: v3 ?? (settings.ticker === 'MEME' ? 'MEME' : '4STOCK')})}>v3 Policy Compatible</button>
      </div>
      {v3 ? <button className="subtle-action-btn sample-bids" aria-label={sampleLabel} onClick={() => setRows(v3Book())}>
        <span className="tab-long">{sampleLabel}</span>
        <span className="tab-short">Load eligible bids</span>
      </button>
        : <span>Choose v3 to verify a bid and export its admission proof.</span>}
    </div>
    <div className="lab-grid">
      {run ? <Curve run={run} baseline={baseline} pin={pin} /> : <section className="lab-panel"><h2>Clearing paused</h2><p role="alert">{error}</p></section>}
      <section className="lab-panel">
        <div className="lab-line"><h2>Launch settings</h2>
          <div className="lab-toggle">{Object.entries(presets).map(([name, p]) =>
            <button key={name} aria-pressed={v3 ? v3 === p.ticker : fields.every(([key]) => settings[key] === p[key])}
              onClick={() => setSettings(v3 ? {...settings, v3: name === 'Token' ? 'MEME' : '4STOCK'} : p)}>{v3 ? p.ticker : name}</button>)}</div>
        </div>
        <div className="lab-fields">
          {fields.filter(([key]) => !v3 || key === 'window').map(([key, label]) => <label key={key}>{label}
            <input inputMode={key === 'ticker' ? 'text' : 'decimal'} maxLength={32}
              value={settings[key]} onChange={e => setSettings({...settings,[key]:e.target.value})}/>
          </label>)}
          <label>Replace bid book
            <select value="" onChange={e => setRows(e.target.value === 'v3' ? v3Book() : book(e.target.value))}>
              <option value="" disabled>Attack preset…</option>
              {v3 ? <option value="v3">Eligible sample</option> : <><option>Snipers</option><option>Whale</option><option>Retail only</option></>}
            </select>
          </label>
        </div>
        {v3 ? <>
          <p><b>{v3 === '4STOCK' ? '0.20 standard · 0.12 restricted' : '0.50 standard'} BNB cap</b> · 0.001 BNB lots. Late and over-cap bids are rejected before payment. No clipping or refunds.</p>
          <p>Reserves · {v3 === '4STOCK' ? '24 BNB / 100M' : '32 BNB / 1B'} tokens. Verify a row below using a local wallet. Only single-bid admission is proven. Settlement stays simulated.</p>
          {!canProve && <p role="status">Verification locked until both evidence checks pass.</p>}
        </> : <p>Both curves refund excess above the token cap and bids at or after close. Adjust your target to check the raise.</p>}
        <p>Retail price uses retail payments divided by tokens received. Refunds and raised funds cover all buyers.</p>
        <p>Local inputs stay separate from the 51 {verified ? 'verified' : 'pinned'} replay bids.</p>
      </section>
    </div>
    <section className="lab-panel bid-book">
      <div className="lab-line"><h2>Bid book ({rows.length}) <span className="lab-tag">Custom Simulation</span></h2>
        <button className="lab-primary" disabled={rows.length >= 64} onClick={add}>+ Add bid</button>
      </div>
      <details>
        <summary>Paste CSV or JSON</summary>
        <p>One wallet per row. CSV columns are wallet,role,bnb,second. For JSON use an array with the same keys and quoted BNB amounts.</p>
        <textarea aria-label="Import bids" rows={4} value={paste} onChange={e => setPaste(e.target.value)}
          placeholder={'Bot,sniper,1.5,0\nLee,retail,0.4,5\nFund,whale,8,12'}/>
        <button className="subtle-action-btn" onClick={replace}>Replace bids</button>
        {issue && <p role="alert">{issue}</p>}
      </details>
      {proofError && <p role="alert">{proofError}</p>}
      <p>Each result shows tokens filled, BNB returned and effective BNB per million. Ties on the public curve follow row order.</p>
      <div className="lab-row lab-labels">
        <b>Wallet</b><b>Role</b><b>Bid (BNB)</b><b>Arrival (s)</b><b>Public curve</b><b>Sealed batch</b>
      </div>
      {rows.map((row, i) => {
        const wallet = run?.wallets[i]
        return <div className="lab-row" key={i}>
          {(['wallet','role','bnb','second'] as const).map((field,j) => {
            const label = ['Wallet','Role','Bid · BNB','Arrival · s'][j]
            const props = {value: row[field], 'aria-label': label + ' ' + (i+1)}
            return <label key={field}><span>{label}</span>{field === 'role'
              ? <select {...props} className={'role-picker role-' + row.role} onChange={e => update(i, field, e.target.value)}>{roles.map(r => <option key={r} value={r}>{r[0].toUpperCase() + r.slice(1)}</option>)}</select>
              : <input {...props} maxLength={42} inputMode={field === 'wallet' ? 'text' : 'decimal'} onChange={e => update(i, field, e.target.value)}/>}</label>
          })}
          {wallet?.rejection ? <div className="lab-empty">Rejected · {wallet.rejection}</div> : wallet ? <>
            <div><strong>Public curve</strong><WalletFill fill={wallet.open}/></div>
            <div><strong>Sealed batch</strong><WalletFill fill={wallet.sealed}/></div>
          </> : <div className="lab-empty">Pending</div>}
          <button className="lab-remove" aria-label={'Remove bid ' + (i+1)} onClick={() => setRows(rows.filter((_,j) => i !== j))}>×</button>
          {!v3 && wallet?.late && <b className="lab-late">Outside window · full refund</b>}
          {v3 && <div className="lab-admit">
            {v3 === '4STOCK' ? <label>Tier
              <select aria-label={'Tier ' + (i+1)} value={row.tier ?? 'standard'} onChange={e => update(i, 'tier', e.target.value)}>
                <option value="standard">Standard (0.20)</option><option value="restricted">Restricted (0.12)</option>
              </select>
            </label> : <span>Standard (0.50 BNB)</span>}
            <button className="lab-primary verify-row" disabled={!canProve || !wallet || !!wallet.rejection}
              onClick={() => selection?.run === run && selection?.index === i ? select(undefined) : verify(i)}>
              {selection?.run === run && selection?.index === i ? 'Close verifier' : 'Verify this bid'}
            </button>
          </div>}
          {selection && selection.run === run && selection.index === i && canProve &&
            <BidVerifier key={selection.bid.bundle.policyHash + i} mode={selection.bid.bundle.mode}
              custom={selection.bid} shaVerified={canProve}/>}
        </div>
      })}
      {!v3 && run && verified && <Commitments run={run}/>}
    </section>
  </div>
}
