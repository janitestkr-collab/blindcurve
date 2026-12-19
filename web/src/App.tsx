import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import clearingProofRaw from './data/clearingProof.json?raw'
import { AuditProofDialog } from './components/AuditProofDialog'
import { BidVerifier } from './components/BidVerifier'
import { LaunchLab, useLaunch } from './components/LaunchLab'
import { BondingCurveChart } from './components/BondingCurveChart'
import { AlertIcon } from './components/Icons'
import { LaunchInspector } from './components/LaunchInspector'
import { OpenFourPipeline, type ModuleKey } from './components/OpenFourPipeline'
import { TopBar, type StudioTab } from './components/TopBar'
import { VisibilityBar } from './components/VisibilityBar'
import {
  runOrderShuffleCheck,
  type SealedBidSimulation,
  type ShuffleCheckResult,
} from './lib/curveMath'
import { createMonotonicGuard, sha256Hex } from './lib/crypto'
import type { ShaStatus } from './lib/exportAudit'
import {
  EXPECTED_PROOF_SHA256,
  formatPricePerMillionBnb,
  formatWeiToBnb,
  parseAndValidateProofText,
  type ScenarioMode,
} from './lib/ssot'
import { loadAndVerifyV3Evidence, type VerifiedV3EvidenceState } from './lib/v3Evidence'

export interface AppProps {
  rawProofOverride?: string
  expectedShaOverride?: string
  hashFn?: (rawText: string) => Promise<string>
}

interface ShaVerificationRecord {
  rawProofText: string
  expectedSha: string
  hashFn: (rawText: string) => Promise<string>
  status: ShaStatus
  computedSha256: string | null
}

export function App({
  rawProofOverride,
  expectedShaOverride,
  hashFn = sha256Hex,
}: AppProps) {
  const rawProofText = rawProofOverride ?? clearingProofRaw
  const expectedSha = expectedShaOverride ?? EXPECTED_PROOF_SHA256

  const validation = useMemo(
    () => parseAndValidateProofText(rawProofText),
    [rawProofText]
  )

  const [shaRecord, setShaRecord] = useState<ShaVerificationRecord>(() => ({
    rawProofText,
    expectedSha,
    hashFn,
    status: 'verifying',
    computedSha256: null,
  }))
  const [activeTab, setActiveTab] = useState<StudioTab>('4STOCK')
  const lab = useLaunch()
  const [lastScenarioMode, setLastScenarioMode] = useState<ScenarioMode>('4STOCK')
  const [selectedModule, setSelectedModule] = useState<ModuleKey>('curve')
  const [modulePanelOpen, setModulePanelOpen] = useState(false)
  const [auditOpen, setAuditOpen] = useState(false)
  const [attackReplayKey, setAttackReplayKey] = useState(0)
  const [shuffleIndex, setShuffleIndex] = useState(0)
  const [shuffleResult, setShuffleResult] = useState<ShuffleCheckResult | null>(null)
  const [bidSimulation, setBidSimulation] = useState<SealedBidSimulation | null>(null)
  const [v3Evidence, setV3Evidence] = useState<VerifiedV3EvidenceState>({
    status: 'verifying',
    admissionSha256: null,
    receiptSha256: null,
    receiptDoc: null,
    receiptRaw: null,
    error: null,
  })

  // Bind SHA result to exact (rawProofText, expectedSha, hashFn) identity so prop swaps
  // evaluate to 'verifying' synchronously on the very first render (zero 1-render stale leak).
  const isCurrentShaRecord =
    shaRecord.rawProofText === rawProofText &&
    shaRecord.expectedSha === expectedSha &&
    shaRecord.hashFn === hashFn

  const effectiveShaStatus: ShaStatus = isCurrentShaRecord ? shaRecord.status : 'verifying'
  const effectiveComputedSha256: string | null = isCurrentShaRecord
    ? shaRecord.computedSha256
    : null
  const shaVerified = effectiveShaStatus === 'verified' && validation.ok

  // Monotonic async sequence guard preventing stale verification overwrites
  const guardRef = useRef(createMonotonicGuard())

  useEffect(() => {
    const guard = guardRef.current
    const seq = guard.next()
    setShaRecord({
      rawProofText,
      expectedSha,
      hashFn,
      status: 'verifying',
      computedSha256: null,
    })
    setBidSimulation(null)
    setShuffleResult(null)

    Promise.resolve()
      .then(() => hashFn(rawProofText))
      .then((digest) => {
        if (!guard.isCurrent(seq)) return
        const normalized = digest.toLowerCase()
        const status: ShaStatus =
          normalized === expectedSha.toLowerCase() && validation.ok ? 'verified' : 'mismatch'
        setShaRecord({
          rawProofText,
          expectedSha,
          hashFn,
          status,
          computedSha256: normalized,
        })
      })
      .catch(() => {
        if (!guard.isCurrent(seq)) return
        setShaRecord({
          rawProofText,
          expectedSha,
          hashFn,
          status: 'error',
          computedSha256: null,
        })
      })

    return () => {
      guard.invalidate()
    }
  }, [rawProofText, expectedSha, hashFn, validation.ok])

  useEffect(() => {
    let active = true
    void loadAndVerifyV3Evidence().then((res) => {
      if (active) setV3Evidence(res)
    })
    return () => {
      active = false
    }
  }, [])

  const activeScenarioMode: ScenarioMode =
    activeTab === 'OPENFOUR' || activeTab === 'LAB' ? lastScenarioMode : activeTab

  const activeScenario = useMemo(() => {
    if (!validation.ok) return null
    return (
      validation.data.scenarios.find((s) => s.mode === activeScenarioMode) ??
      validation.data.scenarios[0]
    )
  }, [validation, activeScenarioMode])

  const handleSelectTab = useCallback((tab: StudioTab) => {
    setActiveTab(tab)
    if (tab === '4STOCK' || tab === 'MEME') {
      setLastScenarioMode(tab)
      setModulePanelOpen(false)
      setBidSimulation(null)
      setShuffleResult(null)
    } else {
      setModulePanelOpen(true)
    }
  }, [])

  const handleSelectModule = useCallback((mod: ModuleKey) => {
    setSelectedModule(mod)
    setModulePanelOpen(true)
  }, [])

  const handleSimulateAttack = useCallback(() => {
    if (activeTab === 'OPENFOUR' || activeTab === 'LAB') {
      setActiveTab(lastScenarioMode)
      setModulePanelOpen(false)
    }
    setAttackReplayKey((k) => k + 1)
  }, [activeTab, lastScenarioMode])

  const handleShuffleOrder = useCallback(() => {
    if (!activeScenario || !shaVerified) return
    const nextIdx = (shuffleIndex + 1) % 3
    setShuffleIndex(nextIdx)
    setShuffleResult(runOrderShuffleCheck(activeScenario, nextIdx))
  }, [activeScenario, shaVerified, shuffleIndex])

  const handleCommitBid = useCallback(
    (sim: SealedBidSimulation | null) => {
      if (!shaVerified && sim !== null) return
      setBidSimulation(sim)
    },
    [shaVerified]
  )

  const visibleBidSimulation = shaVerified ? bidSimulation : null
  const visibleShuffleResult = shaVerified ? shuffleResult : null

  const heroKpis = useMemo(() => {
    if (!activeScenario) return null
    const baseTotal = activeScenario.retailCount + activeScenario.botCount
    const activePriceNum = visibleBidSimulation
      ? visibleBidSimulation.newPriceNum
      : activeScenario.blindBatch.priceWeiPerToken.numerator
    const activePriceDen = visibleBidSimulation
      ? visibleBidSimulation.newPriceDen
      : activeScenario.blindBatch.priceWeiPerToken.denominator

    return {
      withinBatchMev: `${formatWeiToBnb(activeScenario.blindBatch.frontRunMevWei, 2)} BNB`,
      publicExtracted: `+${formatWeiToBnb(activeScenario.publicSequential.frontRunMevWei, 3)} BNB`,
      uniformClearing: `${formatPricePerMillionBnb(activePriceNum, activePriceDen, 5)} BNB`,
      uniformClearingLabel: visibleBidSimulation
        ? 'Simulated uniform clearing / 1M'
        : 'Uniform clearing / 1M',
      sealedVerified: !shaVerified
        ? effectiveShaStatus === 'verifying'
          ? 'Verifying'
          : 'Unverified'
        : visibleBidSimulation
          ? `${activeScenario.blindBatch.auditedWallets} verified + 1 simulated`
          : `${activeScenario.blindBatch.auditedWallets} / ${baseTotal}`,
      sealedVerifiedLabel:
        shaVerified && visibleBidSimulation
          ? `${activeScenario.blindBatch.auditedWallets} pinned · +1 local simulation`
          : 'Sealed bids verified',
    }
  }, [activeScenario, visibleBidSimulation, shaVerified, effectiveShaStatus])

  return (
    <>
      <TopBar
        activeTab={activeTab}
        onSelectTab={handleSelectTab}
        onOpenAudit={() => setAuditOpen(true)}
        onSimulateAttack={handleSimulateAttack}
        disabled={!shaVerified}
      />

      <main id="main-workspace" className={activeTab === 'OPENFOUR' ? 'studio-shell module-view' : 'studio-shell'}>
        {activeTab === 'LAB' ? (
          <LaunchLab lab={lab} verified={shaVerified} canProve={shaVerified && v3Evidence.status === 'verified'} openModules={() => handleSelectTab('OPENFOUR')} />
        ) : activeTab === 'OPENFOUR' ? (
          <h1 className="hero-title">OpenFour integration workbench</h1>
        ) : <div className="hero-header">
          <h1 className="hero-title">Sealed-Bid Clearing, Zero Ordering MEV</h1>

          {heroKpis && (
            <dl className="kpi-strip" aria-label="Active scenario clearing summary" data-testid="hero-kpi-strip">
              <div className="kpi-cell">
                <dd className="kpi-figure" data-testid="kpi-within-mev">
                  {heroKpis.withinBatchMev}
                </dd>
                <dt className="kpi-label">Within-batch MEV</dt>
              </div>
              <div className="kpi-cell">
                <dd className="kpi-figure" data-testid="kpi-public-mev">
                  {heroKpis.publicExtracted}
                </dd>
                <dt className="kpi-label">Public sniper extracted</dt>
              </div>
              <div className="kpi-cell">
                <dd className="kpi-figure" data-testid="kpi-clearing-price">
                  {heroKpis.uniformClearing}
                </dd>
                <dt className="kpi-label" data-testid="kpi-clearing-label">
                  {heroKpis.uniformClearingLabel}
                </dt>
              </div>
              <div className="kpi-cell">
                <dd className="kpi-figure" data-testid="kpi-sealed-bids">
                  {heroKpis.sealedVerified}
                </dd>
                <dt className="kpi-label" data-testid="kpi-sealed-bids-label">
                  {heroKpis.sealedVerifiedLabel}
                </dt>
              </div>
            </dl>
          )}
        </div>}

        {(!validation.ok || effectiveShaStatus === 'mismatch' || effectiveShaStatus === 'error') && (
          <div className="integrity-banner" role="alert" data-testid="ssot-error-banner">
            <AlertIcon />
            <span>
              {!validation.ok
                ? `Proof validation blocked: ${validation.error}`
                : effectiveShaStatus === 'error'
                  ? 'SHA-256 Error: digest verification failed. Proof exports and bid sealing are locked.'
                  : 'Proof SHA-256 verification failed. Proof exports and bid sealing are locked.'}
            </span>
          </div>
        )}

        {validation.ok && activeScenario && activeTab !== 'LAB' && (
          <>
            {/* Primary Above-the-Fold 2-Column Workbench (58% Chart | 42% Live ZK+EVM Verifier) */}
            <div className="workbench-grid">
              <BondingCurveChart
                scenario={activeScenario}
                userAddedWei={visibleBidSimulation?.acceptedWei ?? 0n}
                attackReplayKey={attackReplayKey}
                shuffleResult={visibleShuffleResult}
                onShuffleOrder={handleShuffleOrder}
                shaVerified={shaVerified}
                shaStatus={effectiveShaStatus}
              />

              <BidVerifier
                mode={activeScenarioMode}
                disabled={!shaVerified}
                shaVerified={shaVerified}
              />
            </div>

            {/* Below-the-Fold OpenFour 6-Module Adapter, Visibility Boundary & Launch Inspector */}
            <div className={activeTab === 'OPENFOUR' ? 'modules-only' : 'lower-workbench-grid'}>
              <div className="lower-left-col">
                <OpenFourPipeline
                  customRun={lab.result.run}
                  editLaunch={() => handleSelectTab('LAB')}
                  proof={validation.data}
                  scenario={activeScenario}
                  selectedModule={selectedModule}
                  onSelectModule={handleSelectModule}
                  showHookPanel={activeTab === 'OPENFOUR' || modulePanelOpen}
                  v3Evidence={v3Evidence}
                  shaVerified={shaVerified}
                />

                <VisibilityBar />
              </div>

              <LaunchInspector
                scenario={activeScenario}
                simulation={visibleBidSimulation}
                onCommitBid={handleCommitBid}
                onOpenAudit={() => setAuditOpen(true)}
                shaVerified={shaVerified}
                shaStatus={effectiveShaStatus}
              />
            </div>
          </>
        )}
      </main>

      {activeTab === 'LAB' ? <footer className="studio-footer">Custom Simulation · Local single-bid admission only. Batch settlement is simulated. No custody or RPC.</footer> : <footer className="studio-footer">
        <span>
          Offline synthetic BSC Chain 56 replay. Post-batch exit PnL remains possible (0.160 BNB 4STOCK, 0.612 BNB Meme). No live RPC or custody claimed.
        </span>
        <span className="footer-sha" data-testid="footer-sha-status">
          {shaVerified && effectiveComputedSha256
            ? `Proof SHA-256 verified: ${effectiveComputedSha256.slice(0, 16)}…`
            : effectiveShaStatus === 'verifying'
              ? 'Verifying Proof SHA-256'
              : effectiveShaStatus === 'error'
                ? 'SHA-256 Error'
                : 'Proof SHA-256 mismatch'}
        </span>
      </footer>}

      <AuditProofDialog
        open={auditOpen}
        onClose={() => setAuditOpen(false)}
        proof={validation.ok ? validation.data : null}
        scenario={activeScenario}
        rawProofText={rawProofText}
        shaStatus={effectiveShaStatus}
        shaVerified={shaVerified}
        computedSha256={effectiveComputedSha256}
        schemaError={validation.ok ? null : validation.error}
        v3Evidence={v3Evidence}
      />
    </>
  )
}

export default App
