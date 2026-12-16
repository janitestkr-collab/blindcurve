import { useState } from 'react'
import { copyTextHonest } from '../lib/exportAudit'
import type { ValidatedClearingProof, ValidatedScenario } from '../lib/ssot'
import { ChevronRightIcon, CopyIcon } from './Icons'

export type ModuleKey = 'token' | 'vault' | 'curve' | 'trade' | 'migration' | 'customData'

interface OpenFourPipelineProps {
  proof: ValidatedClearingProof
  scenario: ValidatedScenario
  selectedModule: ModuleKey
  onSelectModule: (key: ModuleKey) => void
  showHookPanel: boolean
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
  proof,
  scenario,
  selectedModule,
  onSelectModule,
  showHookPanel,
}: OpenFourPipelineProps) {
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle')

  const activeMeta =
    MODULE_ORDER.find((m) => m.key === selectedModule) ?? MODULE_ORDER[2]
  const rawDescription = proof.modules[selectedModule]
  // Replace middle-dot separator with clean colon phrasing for Hallmark Gate 63 compliance
  const cleanDescription = rawDescription.replace(/\s*•\s*/g, ': ')

  const handleCopyCalldata = async () => {
    const ok = await copyTextHonest(scenario.syntheticHook.data)
    setCopyState(ok ? 'copied' : 'failed')
    setTimeout(() => setCopyState('idle'), 2400)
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
              <span>{mod.label}</span>
            </button>
            {idx < MODULE_ORDER.length - 1 && (
              <ChevronRightIcon className="pipeline-arrow" />
            )}
          </div>
        ))}
      </nav>

      {showHookPanel && (
        <section
          className="surface-panel hook-panel"
          aria-labelledby="hook-panel-title"
          data-testid="openfour-hook-panel"
        >
          <div className="hook-panel-head">
            <h3 id="hook-panel-title" className="hook-panel-title">
              BlindCurveHook.sol Reference ABI ({activeMeta.label})
            </h3>
            <button
              type="button"
              className="subtle-action-btn"
              onClick={handleCopyCalldata}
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

          <div className="hook-grid">
            <div className="hook-kv">
              <span className="hook-key">Synthetic module address (BSC Chain 56)</span>
              <code className="hook-code">{activeMeta.syntheticAddress}</code>
            </div>
            <div className="hook-kv">
              <span className="hook-key">Static-tuple routeDigest</span>
              <code className="hook-code">{scenario.syntheticHook.routeDigest}</code>
            </div>
            <div className="hook-kv">
              <span className="hook-key">Solidity preview signature</span>
              <code className="hook-code">{PREVIEW_SIGNATURE}</code>
            </div>
            <div className="hook-kv">
              <span className="hook-key">Encoded calldata selector + payload</span>
              <code className="hook-code">
                {scenario.syntheticHook.data.slice(0, 54)}… ({(scenario.syntheticHook.data.length - 2) / 2} bytes)
              </code>
            </div>
          </div>

          <div className="hook-foot">
            <span>
              Reference Solidity interface only (uncompiled local static-tuple preview, zero live Hub custody or mainnet deployment).
            </span>
          </div>
        </section>
      )}
    </div>
  )
}
