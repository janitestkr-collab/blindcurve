import { EyeIcon, KeyIcon, LockIcon } from './Icons'

export function VisibilityBar() {
  return (
    <section
      className="surface-panel visibility-bar"
      aria-label="Confidentiality boundary overview"
    >
      <div className="visibility-cell">
        <LockIcon className="visibility-icon" />
        <span>Sealed Pre-Close: Plaintext Bid &amp; Salt</span>
      </div>
      <div className="visibility-cell">
        <EyeIcon className="visibility-icon" />
        <span>Publicly Verifiable: Total Supply &amp; Clearing Price</span>
      </div>
      <div className="visibility-cell">
        <KeyIcon className="visibility-icon" />
        <span>Auditor View-Key: Wallet, BNB, Cap, Salt Hash &amp; Atoms</span>
      </div>
    </section>
  )
}
