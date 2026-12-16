import { EyeIcon, KeyIcon, LockIcon } from './Icons'

export function VisibilityBar() {
  return (
    <section
      className="surface-panel visibility-bar"
      aria-label="Confidentiality boundary overview"
    >
      <div className="visibility-cell">
        <LockIcon className="visibility-icon" />
        <span>Private: Bid Size &amp; Wallet</span>
      </div>
      <div className="visibility-cell">
        <EyeIcon className="visibility-icon" />
        <span>Publicly Verifiable: Total Supply &amp; Clearing Price</span>
      </div>
      <div className="visibility-cell">
        <KeyIcon className="visibility-icon" />
        <span>Selective View-Key: Cap Compliance</span>
      </div>
    </section>
  )
}
