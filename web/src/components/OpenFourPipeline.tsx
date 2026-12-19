import { useEffect, useState } from 'react'
import { copyTextHonest, triggerFileDownload } from '../lib/exportAudit'
import {
  formatTokenMillions,
  formatWeiToBnb,
  type ValidatedClearingProof,
  type ValidatedScenario,
} from '../lib/ssot'
import {
  verifyTotalReceiptInBrowser,
  type VerifiedV3EvidenceState,
} from '../lib/v3Evidence'
import { AlertIcon, CheckCircleIcon, ChevronRightIcon, CopyIcon, DownloadIcon } from './Icons'

import { boundaries, snippets } from '../lib/moduleConfig'
import type { Run } from '../lib/launch'
export type ModuleKey = keyof typeof boundaries

interface OpenFourPipelineProps {
  customRun?: Run
  editLaunch: () => void
  proof: ValidatedClearingProof
  scenario: ValidatedScenario
  selectedModule: ModuleKey
  onSelectModule: (key: ModuleKey) => void
  showHookPanel: boolean
  v3Evidence?: VerifiedV3EvidenceState
  shaVerified?: boolean
}

const MODULE_ORDER: readonly { key: ModuleKey; label: string; syntheticAddress: string }[] = [
  { key: 'token', label: 'Token', syntheticAddress: '0x0000000000000000000000000000000000000065' },
  { key: 'vault', label: 'Vault', syntheticAddress: '0x0000000000000000000000000000000000000066' },
  { key: 'curve', label: 'Curve (SealedCurve)', syntheticAddress: '0x0000000000000000000000000000000000000067' },
  { key: 'trade', label: 'Trade', syntheticAddress: '0x0000000000000000000000000000000000000068' },
  { key: 'migration', label: 'Migration', syntheticAddress: '0x0000000000000000000000000000000000000069' },
  { key: 'customData', label: 'CustomData', syntheticAddress: '0x000000000000000000000000000000000000006a' },
]

const PREVIEW_SIGNATURE =
  'preview((address,address,address,address,address,address),(bytes32,uint256,bytes32,bytes32,uint256,uint256,bool))'

export function OpenFourPipeline({
  customRun,
  editLaunch,
  proof,
  scenario,
  selectedModule,
  onSelectModule,
  showHookPanel,
  v3Evidence,
  shaVerified = true,
}: OpenFourPipelineProps) {
  const parentLocked = !shaVerified
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle')
  const [trackedMode, setTrackedMode] = useState(scenario.mode)
  const [totalCheck, setTotalCheck] = useState<{
    ok: boolean
    ms: number
    checkedAdmissions: number
    totalTickets: number
    reason?: string
  } | null>(null)
  const [exportedFilename, setExportedFilename] = useState<string | null>(null)
  const [receiptExportNote, setReceiptExportNote] = useState<string | null>(null)

  if (trackedMode !== scenario.mode) {
    setTrackedMode(scenario.mode)
    setTotalCheck(null)
    setExportedFilename(null)
    setReceiptExportNote(null)
  }

  useEffect(() => {
    if (!parentLocked) return
    setTotalCheck(null)
    setExportedFilename(null)
    setReceiptExportNote(null)
    setCopyState('idle')
  }, [parentLocked])

  const visibleTotalCheck = parentLocked ? null : totalCheck
  const visibleExportedFilename = parentLocked ? null : exportedFilename
  const visibleReceiptExportNote = parentLocked ? null : receiptExportNote

  const activeMeta =
    MODULE_ORDER.find((m) => m.key === selectedModule) ?? MODULE_ORDER[2]
  const rawDescription = proof.modules[selectedModule]
  // Replace middle-dot separator with clean colon phrasing
  const cleanDescription = rawDescription.replace(/\s*•\s*/g, ': ')

  const v3Scenario =
    v3Evidence?.status === 'verified' && v3Evidence.receiptDoc
      ? v3Evidence.receiptDoc.scenarios[scenario.mode]
      : null

  const moduleRoleEvidence: Record<ModuleKey, string> = {
    token: `Delivers ${formatTokenMillions(scenario.receipt.tokensOut, 3)} tokens (${scenario.receipt.tokensOut.toString()} atoms, 0 atom residual).`,
    vault: `Escrow conservation: ${formatWeiToBnb(scenario.blindBatch.escrowWei, 3)} BNB = ${formatWeiToBnb(scenario.receipt.collectedWei, 3)} collected + ${formatWeiToBnb(scenario.blindBatch.returnedWei, 3)} returned + ${formatWeiToBnb(scenario.blindBatch.forfeitedWei, 3)} forfeited (v3-capped removes ${v3Scenario ? formatWeiToBnb(BigInt(v3Scenario.overCapExcessRemovedWei), 3) : '0.000'} BNB over-cap excess before admission).`,
    curve: `Single constant-product quote T = floor(y*B / (x+B)) with pool-favoring rounding surplus ${scenario.blindBatch.curveRounding.toString()} wei-atoms.`,
    trade: `Single atomic batch receipt (B = ${formatWeiToBnb(scenario.receipt.collectedWei, 3)} BNB, T = ${formatTokenMillions(scenario.receipt.tokensOut, 3)} tokens) replacing 51 sequential block-zero swaps.`,
    migration: `Boundary check: raised + B (${formatWeiToBnb(scenario.blindBatch.finalPoolBeforeExit.raised, 3)} BNB) vs threshold (${formatWeiToBnb(scenario.initialPool.threshold, 3)} BNB), migrate = ${String(scenario.receipt.migrate)}.`,
    customData: v3Scenario
      ? `Binds v3 policy digest P (${v3Scenario.pinned.policyHash.slice(0, 12)}…), frozen ticket root R (${v3Scenario.pinned.ticketRoot.slice(0, 12)}…), settlementRoot, and BlindCurveTotalV3 aggregate receipt (n=${v3Scenario.pinned.ticketCount}).`
      : `Binds eligibilityRoot (${scenario.receipt.eligibilityRoot.slice(0, 12)}…) and settlementRoot (${scenario.receipt.settlementRoot.slice(0, 12)}…) into preview routeDigest.`,
  }

  const handleCopyCalldata = async () => {
    if (parentLocked) return
    const ok = await copyTextHonest(scenario.syntheticHook.data)
    setCopyState(ok ? 'copied' : 'failed')
    setTimeout(() => setCopyState('idle'), 2400)
  }

  const handleVerifyTotalReceipt = () => {
    if (parentLocked || !v3Evidence || v3Evidence.status !== 'verified' || !v3Evidence.receiptDoc) return
    const res = verifyTotalReceiptInBrowser(v3Evidence.receiptDoc, scenario.mode, false)
    setTotalCheck({
      ok: res.ok,
      ms: res.ms,
      checkedAdmissions: res.checkedAdmissions,
      totalTickets: res.totalTickets,
      reason: res.reason,
    })
  }

  const handleExportReceiptV3 = () => {
    if (parentLocked || !v3Evidence || v3Evidence.status !== 'verified' || !v3Evidence.receiptRaw || !v3Evidence.receiptDoc) return
    const filename = 'receipt_v3.json'
    const ok = triggerFileDownload(filename, v3Evidence.receiptRaw, 'application/json;charset=utf-8')
    const allScenarios = Object.values(v3Evidence.receiptDoc.scenarios)
    const perModeCount = v3Scenario?.pinned.ticketCount ?? 51
    const totalAdmissions = allScenarios.reduce((sum, s) => sum + s.pinned.ticketCount, 0)
    const totalProofCount = allScenarios.length
    setExportedFilename(ok ? filename : null)
    setReceiptExportNote(
      ok
        ? `Prepared download: ${filename}. Verify downloaded file for ${perModeCount} admissions per mode (${totalAdmissions} total admissions + ${totalProofCount} total proofs): node core/verification/receiptV3.mjs verify ${filename}`
        : 'Browser file download is unavailable in this environment.'
    )
  }

  return (
    <div className="pipeline-wrap">
      <nav className="pipeline-row" aria-label="OpenFour 6-module hook pipeline">
        {MODULE_ORDER.map((mod, idx) => (
          <div key={mod.key} className="pipeline-step-group">
            <button
              type="button"
              className="module-pill"
              aria-pressed={selectedModule === mod.key}
              onClick={() => onSelectModule(mod.key)}
              data-testid={`module-pill-${mod.key}`}
            >
              <span className="module-index" aria-hidden="true">0{idx + 1}</span>
              <span>{mod.label}</span>
            </button>
            {idx < MODULE_ORDER.length - 1 && (
              <ChevronRightIcon className="pipeline-arrow" />
            )}
          </div>
        ))}
      </nav>

      {showHookPanel && <>
        <ModuleExport key={selectedModule} module={selectedModule} run={customRun}
          edit={editLaunch} locked={parentLocked || v3Evidence?.status !== 'verified'} />
        <h2 className="replay-heading">{scenario.mode} · 51 {parentLocked ? 'locked' : 'verified'} replay bids</h2>
      </>}
      {showHookPanel && (
        <section
          className="surface-panel hook-panel"
          aria-labelledby="hook-panel-title"
          data-testid="openfour-hook-panel"
        >
          <div className="hook-panel-head">
            <h3 id="hook-panel-title" className="hook-panel-title">
              BlindCurveHook.sol Reference ABI &amp; v3 Total Receipt ({activeMeta.label})
            </h3>
            <button
              type="button"
              className="subtle-action-btn"
              onClick={handleCopyCalldata}
              disabled={parentLocked}
              data-testid="copy-calldata-btn"
            >
              <CopyIcon />
              <span>
                {copyState === 'copied'
                  ? 'Calldata Copied'
                  : copyState === 'failed'
                    ? 'Copy Unavailable'
                    : 'Copy Calldata'}
              </span>
            </button>
          </div>

          <p className="hook-desc">{cleanDescription}</p>
          <p className="hook-module-evidence" data-testid="hook-module-evidence">
            {moduleRoleEvidence[selectedModule]}
          </p>

          <div className="hook-grid">
            <div className="hook-kv">
              <span className="hook-key">Synthetic module address (BSC Chain 56)</span>
              <code className="hook-code">{activeMeta.syntheticAddress}</code>
            </div>
            <div className="hook-kv">
              <span className="hook-key">v1 Static-tuple routeDigest (preview 0xebad61de)</span>
              <code className="hook-code">{scenario.syntheticHook.routeDigest}</code>
            </div>
            <div className="hook-kv">
              <span className="hook-key">Solidity preview signature (unchanged ABI)</span>
              <code className="hook-code">{PREVIEW_SIGNATURE}</code>
            </div>
            <div className="hook-kv">
              <span className="hook-key">Encoded calldata selector + payload</span>
              <code className="hook-code">
                {scenario.syntheticHook.data.slice(0, 54)}… ({(scenario.syntheticHook.data.length - 2) / 2} bytes)
              </code>
            </div>
          </div>

          {v3Scenario && (
            <div className="total-receipt-well" data-testid="v3-total-receipt-panel">
              <div className="bid-result-row">
                <div className="total-receipt-head">
                  <strong>OpenFour v3 Public Aggregate Total Receipt (BlindCurveTotalV3.sol)</strong>
                  <span
                    className={`status-chip ${
                      !parentLocked && v3Scenario.fullFill && (!visibleTotalCheck || visibleTotalCheck.ok)
                        ? 'status-chip-verified'
                        : 'status-chip-error'
                    }`}
                    data-testid="v3-total-badge"
                  >
                    {!parentLocked && v3Scenario.fullFill && (!visibleTotalCheck || visibleTotalCheck.ok) ? (
                      <CheckCircleIcon />
                    ) : (
                      <AlertIcon />
                    )}
                    <span>
                      {parentLocked
                        ? 'Locked: Parent Proof Unverified'
                        : !v3Scenario.fullFill
                          ? 'Total Proof Inapplicable (Partial Fill)'
                          : visibleTotalCheck
                            ? visibleTotalCheck.ok
                              ? `Schnorr Total Verified in Browser (${visibleTotalCheck.checkedAdmissions}/${visibleTotalCheck.totalTickets} admissions, ${visibleTotalCheck.ms} ms)`
                              : `Verification Failed: ${visibleTotalCheck.reason}`
                            : `100% Full-Fill Receipt Locked (n=${v3Scenario.pinned.ticketCount})`}
                    </span>
                  </span>
                </div>

                <div className="verifier-result-actions">
                  <span className="verifier-meta-code" data-testid="v3-admission-recheck-count">
                    Admissions re-checked: {visibleTotalCheck ? visibleTotalCheck.checkedAdmissions : 0}/
                    {visibleTotalCheck ? visibleTotalCheck.totalTickets : v3Scenario.pinned.ticketCount}
                  </span>
                  <button
                    type="button"
                    className="subtle-action-btn"
                    onClick={handleVerifyTotalReceipt}
                    disabled={parentLocked}
                    data-testid="v3-verify-total-btn"
                  >
                    Verify Total Proof
                  </button>
                  <button
                    type="button"
                    className="subtle-action-btn"
                    onClick={handleExportReceiptV3}
                    disabled={parentLocked}
                    data-testid="v3-export-receipt-btn"
                  >
                    <DownloadIcon />
                    <span>Export Receipt V3</span>
                  </button>
                </div>
              </div>

              <div className="hook-grid">
                <div className="hook-kv">
                  <span className="hook-key">v3 Policy digest P / Ticket root R</span>
                  <code className="hook-code">
                    P: {v3Scenario.pinned.policyHash.slice(0, 14)}… | R: {v3Scenario.pinned.ticketRoot.slice(0, 14)}…
                  </code>
                </div>
                <div className="hook-kv">
                  <span className="hook-key">v3-capped routeDigest (distinct from v1)</span>
                  <code className="hook-code">{v3Scenario.routeDigest}</code>
                </div>
                <div className="hook-kv">
                  <span className="hook-key">Local EVM Gas (51 admissions avg / verifyTotal)</span>
                  <code className="hook-code">
                    {v3Scenario.evmMetrics.avgAdmissionGas.toLocaleString()} gas / {v3Scenario.evmMetrics.verifyTotalGas.toLocaleString()} gas
                  </code>
                </div>
                <div className="hook-kv">
                  <span className="hook-key">Independent Offline CLI Replay</span>
                  <code className="hook-code hook-code-wrap" data-testid="v3-receipt-cli-cmd">
                    node core/verification/receiptV3.mjs verify {visibleExportedFilename ?? 'core/exports/receipt_v3.json'}
                  </code>
                </div>
              </div>

              <p className="verifier-export-note" data-testid="v3-receipt-export-note">
                {visibleReceiptExportNote ??
                  'Proves sum(C_i) - B*G = s*H only when all frozen tickets open and fill 100% (3 <= n <= 64, 0 refunds, 0 forfeits). Does not prove individual price satisfaction, transfers, or off-roster omission.'}
              </p>
            </div>
          )}

          <div className="hook-foot">
            <span>
              Proposed local OpenFour adapter compiled with solc 0.8.30 (Cancun, 200 runs) and verified on local EthereumJS EVM. Official OpenFour Hub ABI, selectors, fees, and deployment addresses are unverified.
            </span>
          </div>
        </section>
      )}
    </div>
  )
}

function ModuleExport({module, run, locked, edit}: {
  module: ModuleKey; run?: Run; locked: boolean; edit: () => void
}) {
  const [format, setFormat] = useState<'json' | 'sol'>('json')
  const [notice, setNotice] = useState('')
  const [label, boundary, visibility, description] = boundaries[module]
  const source = run && !locked && run.sealed.paid > 0n ? snippets(run, module)[format] : ''
  return <section className="lab-panel module-export">
    <div className="module-description">
      <h2>{boundary}</h2>
      <p className="lab-tag">Custom Simulation · {run?.ticker} · {label}</p>
      <p><b>{visibility}</b> · {description}</p>
      {source && <p className="module-scope">Local preview with BlindCurveHook and BlindCurveTotalV3. Provide your own module addresses and roots. No batch proof or live Hub integration.</p>}
      <button className="subtle-action-btn" onClick={edit}>Edit in Launch Lab</button>
    </div>
    {source ? <div className="code-viewer">
      <div className="lab-line code-toolbar">
        <div className="lab-toggle">
          {(['json','sol'] as const).map(f => <button key={f} aria-pressed={format === f}
            onClick={() => { setFormat(f); setNotice('') }}>{f === 'sol' ? 'Solidity' : 'JSON'}</button>)}
        </div>
        <div className="lab-actions">
          <button className="subtle-action-btn" onClick={async () =>
            setNotice(await copyTextHonest(source) ? 'Copied' : 'Copy unavailable')}><CopyIcon />Copy</button>
          <button className="subtle-action-btn" onClick={() => setNotice(triggerFileDownload(
            'Custom' + label + 'Preview.' + format, source, format === 'json' ? 'application/json' : 'text/plain'
          ) ? 'Download prepared' : 'Download unavailable')}><DownloadIcon />Download</button>
        </div>
      </div>
      <span role="status">{notice}</span>
      <pre tabIndex={0} aria-label={label + ' ' + format + ' preview'}><code>{
        source.split(/("[^"\n]+"(?=:)|\/\/[^\n]*|\b(?:pragma|import|contract|function|external|returns|constant|public|view|require)\b)/g)
          .map((part, i) => i % 2 ? <span className={part.startsWith('//') ? 'code-comment' : 'code-key'} key={i}>{part}</span> : part)
      }</code></pre>
    </div> : <p role="status">{locked ? 'Exports locked pending proof verification.' : 'Configure at least one valid, in-window bid to export.'}</p>}
  </section>
}
