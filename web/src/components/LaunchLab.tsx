import { useEffect, useMemo, useState } from 'react'
import { pedersenCommitV3, sampleScalarV3 } from '@blindcurve/bidV3'
import { book, clearLaunch, decimal, parseBook, presets, roles, type Row, type Run, type Settings } from '../lib/launch'

export function useLaunch() {
  const [settings, setSettings] = useState(presets['4STOCK'])
  const [rows, setRows] = useState(() => book('Snipers'))
  const result = useMemo(() => {
    try { return { run: clearLaunch(settings, rows) } }
    catch (e) { return { error: (e as Error).message } }
  }, [settings, rows])
  return { settings, setSettings, rows, setRows, result }
}

function Curve({run}: {run: Run}) {
  const { publicRun, sealed, eliminated } = run
  const prices = publicRun.fills.map(f => f.price)
  const max = prices.reduce((a,b) => a > b ? a : b, sealed.price || run.floor)
  const y = (price: bigint) => 180 - Number(price * 15000n / max) / 100
  const x = (n: number) => 96 + n * 490 / prices.length
  const step = prices.map((price, i) => (i ? 'V' : 'M96 ') + y(price) + ' H' + x(i+1)).join(' ')
  return <section className="lab-panel lab-results">
    <div className="lab-line">
      <h2>Ordering MEV eliminated</h2>
      <span>{prices.length} of {run.wallets.length} in window</span>
    </div>
    <div className="lab-number" aria-live="polite">{decimal(eliminated, 6)} BNB
      {eliminated > 0n && <small>100%</small>}</div>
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
    </svg> : <p>All bids arrived after close. Increase the window to clear them.</p>}
    <div className="lab-pair">
      {[publicRun, sealed].map((side,i) => <div key={i}>
        <b>{i ? 'Sealed batch' : 'Public curve'}</b>
        <strong>{side.tokens ? decimal(side.price, 6) : '—'}</strong>
        <span>BNB / 1M · average</span>
        <p>{decimal(side.paid, 5)} BNB raised</p>
      </div>)}
    </div>
    <details>
      <summary>Exact ordering comparison</summary>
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
  ['cap','Wallet cap · % supply'], ['window','Window · seconds'],
]

export function LaunchLab({lab, verified, openModules}: {
  lab: ReturnType<typeof useLaunch>; verified: boolean; openModules: () => void
}) {
  const { settings, setSettings, rows, setRows, result: {run, error} } = lab
  const [paste, setPaste] = useState('')
  const [issue, setIssue] = useState('')
  const update = (index: number, field: keyof Row, value: string) =>
    setRows(rows.map((r,i) => i === index ? {...r, [field]: value} : r))
  function add() {
    let n = rows.length + 1
    while (rows.some(r => r.wallet.toLowerCase() === 'buyer-' + n)) n++
    setRows([...rows, {wallet: 'Buyer-' + n, role:'retail', bnb:'0.5', second:'0'}])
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
        <strong className="lab-tag">Custom Simulation</strong>
        <h1 className="hero-title">Custom Launch Lab</h1>
      </div>
      <button className="lab-primary" onClick={openModules}>OpenFour workbench →</button>
    </div>
    <div className="lab-grid">
      {run ? <Curve run={run} /> : <section className="lab-panel"><h2>Clearing paused</h2><p role="alert">{error}</p></section>}
      <section className="lab-panel">
        <div className="lab-line"><h2>Launch settings</h2>
          <div className="lab-toggle">{Object.entries(presets).map(([name, p]) =>
            <button key={name} aria-pressed={fields.every(([key]) => settings[key] === p[key])}
              onClick={() => setSettings(p)}>{name}</button>)}</div>
        </div>
        <div className="lab-fields">
          {fields.map(([key, label]) => <label key={key}>{label}
            <input inputMode={key === 'ticker' ? 'text' : 'decimal'} maxLength={32}
              value={settings[key]} onChange={e => setSettings({...settings,[key]:e.target.value})}/>
          </label>)}
          <label>Replace bid book
            <select value="" onChange={e => setRows(book(e.target.value))}>
              <option value="" disabled>Attack preset…</option>
              <option>Snipers</option><option>Whale</option><option>Retail only</option>
            </select>
          </label>
        </div>
        <p>The public curve fills each bid in arrival order. The sealed batch shares a single price. Both refund excess and bids at or after close.</p>
        <p>Local inputs stay separate from the 51 {verified ? 'verified' : 'pinned'} replay bids.</p>
      </section>
    </div>
    <section className="lab-panel">
      <div className="lab-line"><h2>Bid book · {rows.length}</h2>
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
      <p>Each result shows tokens filled, BNB returned and effective BNB per million. Ties on the public curve follow row order.</p>
      <div className="lab-row lab-labels">
        <b>Wallet</b><b>Role</b><b>Bid · BNB</b><b>Arrival · s</b><b>Public curve</b><b>Sealed batch</b>
      </div>
      {rows.map((row, i) => {
        const wallet = run?.wallets[i]
        return <div className="lab-row" key={i}>
          {(['wallet','role','bnb','second'] as const).map((field,j) => {
            const label = ['Wallet','Role','Bid · BNB','Arrival · s'][j]
            const props = {value: row[field], 'aria-label': label + ' ' + (i+1)}
            return <label key={field}><span>{label}</span>{field === 'role'
              ? <select {...props} onChange={e => update(i, field, e.target.value)}>{roles.map(r => <option key={r}>{r}</option>)}</select>
              : <input {...props} maxLength={42} inputMode={field === 'wallet' ? 'text' : 'decimal'} onChange={e => update(i, field, e.target.value)}/>}</label>
          })}
          {wallet ? <>
            <div><strong>Public curve</strong><WalletFill fill={wallet.open}/></div>
            <div><strong>Sealed batch</strong><WalletFill fill={wallet.sealed}/></div>
          </> : <div className="lab-empty">—</div>}
          <button className="lab-remove" aria-label={'Remove bid ' + (i+1)} onClick={() => setRows(rows.filter((_,j) => i !== j))}>×</button>
          {wallet?.late && <b className="lab-late">Outside window · full refund</b>}
        </div>
      })}
      {run && verified && <Commitments run={run}/>}
    </section>
  </div>
}
