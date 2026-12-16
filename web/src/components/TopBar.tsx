import { BlindCurveMark, ChevronRightIcon } from './Icons'

export type StudioTab = '4STOCK' | 'MEME' | 'OPENFOUR'

interface TopBarProps {
  activeTab: StudioTab
  onSelectTab: (tab: StudioTab) => void
  onOpenAudit: () => void
  onSimulateAttack: () => void
  disabled?: boolean
}

const TABS: readonly { id: StudioTab; label: string }[] = [
  { id: '4STOCK', label: '4STOCK Sealed Launch' },
  { id: 'MEME', label: 'Meme Batch Curve' },
  { id: 'OPENFOUR', label: 'OpenFour 6-Module' },
]

export function TopBar({
  activeTab,
  onSelectTab,
  onOpenAudit,
  onSimulateAttack,
  disabled = false,
}: TopBarProps) {
  return (
    <header className="topbar">
      <div className="topbar-inner">
        <a
          href="#main-workspace"
          className="brand"
          aria-label="BlindCurve Confidential Bonding Curve Clearing Studio"
        >
          <BlindCurveMark className="brand-mark" />
          <span className="brand-name">BlindCurve</span>
        </a>

        <div className="segmented-control" role="tablist" aria-label="Launch simulation mode">
          {TABS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              id={`tab-${tab.id.toLowerCase()}`}
              aria-selected={activeTab === tab.id}
              className="segmented-tab"
              onClick={() => onSelectTab(tab.id)}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="topbar-actions">
          <button
            type="button"
            className="nav-ghost-btn"
            onClick={onOpenAudit}
            data-testid="open-audit-btn"
          >
            Audit Proof
          </button>
          <button
            type="button"
            className="primary-cta"
            onClick={onSimulateAttack}
            disabled={disabled}
            data-testid="simulate-attack-btn"
          >
            <span>Simulate Sniper Attack</span>
            <ChevronRightIcon />
          </button>
        </div>
      </div>
    </header>
  )
}
