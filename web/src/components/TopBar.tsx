import { ArrowRightIcon, BlindCurveMark } from './Icons'

export type StudioTab = '4STOCK' | 'MEME' | 'OPENFOUR' | 'LAB'

interface TopBarProps {
  activeTab: StudioTab
  onSelectTab: (tab: StudioTab) => void
  onOpenAudit: () => void
  onSimulateAttack: () => void
  disabled?: boolean
}

const SHORT_LABELS: Record<StudioTab, string> = {
  '4STOCK': '4STOCK', MEME: 'Meme', LAB: 'Launch Lab', OPENFOUR: 'OpenFour',
}

const TABS: readonly { id: StudioTab; label: string }[] = [
  { id: '4STOCK', label: '4STOCK Launch' },
  { id: 'MEME', label: 'Meme Batch' },
  { id: 'LAB', label: 'Custom Launch Lab' },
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
          aria-label="BlindCurve Sealed-Bid Bonding Curve Clearing"
        >
          <BlindCurveMark className="brand-mark" />
          <span className="brand-name">BlindCurve</span>
        </a>

        <div className="underline-tabs" role="tablist" aria-label="Launch simulation mode">
          {TABS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              id={`tab-${tab.id.toLowerCase()}`}
              aria-label={tab.label}
              aria-selected={activeTab === tab.id}
              className="underline-tab"
              onClick={() => {
                onSelectTab(tab.id)
                document.documentElement.scrollTop = 0
              }}
            >
              <span className="tab-long">{tab.label}</span>
              <span className="tab-short">{SHORT_LABELS[tab.id]}</span>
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
            {activeTab === 'LAB' ? 'Audit Replay' : 'Audit Proof'}
          </button>
          <button
            type="button"
            className="dark-cta"
            onClick={onSimulateAttack}
            disabled={disabled}
            data-testid="simulate-attack-btn"
          >
            <span>{activeTab === 'LAB' ? 'View Replay' : 'Replay Sniper'}</span>
            <ArrowRightIcon />
          </button>
        </div>
      </div>
    </header>
  )
}
