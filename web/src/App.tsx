import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import clearingProofRaw from './data/clearingProof.json?raw'
import { AuditProofDialog } from './components/AuditProofDialog'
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
  parseAndValidateProofText,
  type ScenarioMode,
} from './lib/ssot'

export interface AppProps {
  rawProofOverride?: string
  expectedShaOverride?: string
  hashFn?: (rawText: string) => Promise<string>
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

  const [shaStatus, setShaStatus] = useState<ShaStatus>('verifying')
  const [computedSha256, setComputedSha256] = useState<string | null>(null)
  const [activeTab, setActiveTab] = useState<StudioTab>('4STOCK')
  const [lastScenarioMode, setLastScenarioMode] = useState<ScenarioMode>('4STOCK')
  const [selectedModule, setSelectedModule] = useState<ModuleKey>('curve')
  const [modulePanelOpen, setModulePanelOpen] = useState(false)
  const [auditOpen, setAuditOpen] = useState(false)
  const [attackReplayKey, setAttackReplayKey] = useState(0)
  const [shuffleIndex, setShuffleIndex] = useState(0)
  const [shuffleResult, setShuffleResult] = useState<ShuffleCheckResult | null>(null)
  const [bidSimulation, setBidSimulation] = useState<SealedBidSimulation | null>(null)

  // Monotonic async sequence guard preventing stale verification overwrites
  const guardRef = useRef(createMonotonicGuard())

  useEffect(() => {
    const guard = guardRef.current
    const seq = guard.next()
    setShaStatus('verifying')
    setComputedSha256(null)

    Promise.resolve()
      .then(() => hashFn(rawProofText))
      .then((digest) => {
        if (!guard.isCurrent(seq)) return
        const normalized = digest.toLowerCase()
        setComputedSha256(normalized)
        if (normalized === expectedSha.toLowerCase() && validation.ok) {
          setShaStatus('verified')
        } else {
          setShaStatus('mismatch')
        }
      })
      .catch(() => {
        if (!guard.isCurrent(seq)) return
        setShaStatus('error')
      })

    return () => {
      guard.invalidate()
    }
  }, [rawProofText, expectedSha, hashFn, validation.ok])

  const activeScenarioMode: ScenarioMode =
    activeTab === 'OPENFOUR' ? lastScenarioMode : activeTab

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
    if (activeTab === 'OPENFOUR') {
      setActiveTab(lastScenarioMode)
      setModulePanelOpen(false)
    }
    setAttackReplayKey((k) => k + 1)
  }, [activeTab, lastScenarioMode])

  const handleShuffleOrder = useCallback(() => {
    if (!activeScenario) return
    const nextIdx = (shuffleIndex + 1) % 3
    setShuffleIndex(nextIdx)
    setShuffleResult(runOrderShuffleCheck(activeScenario, nextIdx))
  }, [activeScenario, shuffleIndex])

  const shaVerified = shaStatus === 'verified' && validation.ok

  return (
    <>
      <TopBar
        activeTab={activeTab}
        onSelectTab={handleSelectTab}
        onOpenAudit={() => setAuditOpen(true)}
        onSimulateAttack={handleSimulateAttack}
        disabled={!validation.ok}
      />

      <main id="main-workspace" className="studio-shell">
        <div className="hero-header">
          <div className="hero-title-group">
            <h1 className="hero-title">Confidential Bonding Curve Clearing</h1>
            <p className="hero-subtitle">
              Sealed batch bids clear at one fair price. Zero mempool sniping, verifiable supply.
            </p>
          </div>
        </div>

        {(!validation.ok || shaStatus === 'mismatch' || shaStatus === 'error') && (
          <div className="integrity-banner" role="alert" data-testid="ssot-error-banner">
            <AlertIcon />
            <span>
              {!validation.ok
                ? `SSOT validation blocked: ${validation.error}`
                : 'SSOT SHA-256 verification failed. Proof exports and bid sealing are locked.'}
            </span>
          </div>
        )}

        {validation.ok && activeScenario && (
          <div className="studio-grid">
            <div className="hero-column">
              <BondingCurveChart
                scenario={activeScenario}
                userAddedWei={bidSimulation?.acceptedWei ?? 0n}
                attackReplayKey={attackReplayKey}
                shuffleResult={shuffleResult}
                onShuffleOrder={handleShuffleOrder}
                shaVerified={shaVerified}
              />

              <OpenFourPipeline
                proof={validation.data}
                scenario={activeScenario}
                selectedModule={selectedModule}
                onSelectModule={handleSelectModule}
                showHookPanel={activeTab === 'OPENFOUR' || modulePanelOpen}
              />

              <VisibilityBar />
            </div>

            <LaunchInspector
              scenario={activeScenario}
              simulation={bidSimulation}
              onCommitBid={setBidSimulation}
              onOpenAudit={() => setAuditOpen(true)}
              shaVerified={shaVerified}
            />
          </div>
        )}
      </main>

      <footer className="studio-footer">
        <span>
          Offline synthetic BSC Chain ID 56 replay. No live RPC, mainnet execution, or custody claimed.
        </span>
        <span className="footer-sha" data-testid="footer-sha-status">
          {shaVerified && computedSha256
            ? `SSOT SHA-256 verified: ${computedSha256.slice(0, 16)}…`
            : shaStatus === 'verifying'
              ? 'Verifying SSOT SHA-256'
              : 'SSOT unverified'}
        </span>
      </footer>

      <AuditProofDialog
        open={auditOpen}
        onClose={() => setAuditOpen(false)}
        proof={validation.ok ? validation.data : null}
        scenario={activeScenario}
        rawProofText={rawProofText}
        shaStatus={shaStatus}
        computedSha256={computedSha256}
        schemaError={validation.ok ? null : validation.error}
      />
    </>
  )
}

export default App
