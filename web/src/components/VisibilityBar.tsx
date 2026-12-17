import { EyeIcon, KeyIcon, LockIcon } from './Icons'

export function VisibilityBar() {
  return (
    <section
      className="surface-panel visibility-bar"
      aria-label="Confidentiality boundary overview"
    >
      <div className="visibility-cell">
        <LockIcon className="visibility-icon" />
        <span>Sealed Pre-Close: Hidden Amount (C), Price (D) &amp; Salt</span>
      </div>
      <div className="visibility-cell">
        <EyeIcon className="visibility-icon" />
        <span>Publicly Verifiable: Wallet Cap Proof, Roots (P, R) &amp; Full-Fill Total</span>
      </div>
      <div className="visibility-cell">
        <KeyIcon className="visibility-icon" />
        <span>Auditor View-Key: Wallet, Paid BNB, Cap Flag, Salt Hash &amp; Atoms</span>
      </div>
    </section>
  )
}
