import {
  formatPpmPercent,
  formatPricePerMillionBnb,
  formatTokenMillions,
  formatWeiToBnb,
  type ValidatedClearingProof,
  type ValidatedScenario,
} from './ssot'

export type ShaStatus = 'verifying' | 'verified' | 'mismatch' | 'error'

export function buildAuditMarkdown(
  proof: ValidatedClearingProof,
  scenario: ValidatedScenario,
  verifiedSha256: string
): string {
  const clearingPricePerM = formatPricePerMillionBnb(
    scenario.blindBatch.priceWeiPerToken.numerator,
    scenario.blindBatch.priceWeiPerToken.denominator,
    5
  )
  const publicMev = formatWeiToBnb(scenario.publicSequential.frontRunMevWei, 6)
  const blindMev = formatWeiToBnb(scenario.blindBatch.frontRunMevWei, 6)
  const premiumPct = formatPpmPercent(scenario.publicSequential.retailPricePremiumPpm, 2)
  const shortfallPct = formatPpmPercent(scenario.publicSequential.retailTokenShortfallPpm, 2)
  const collectedBnb = formatWeiToBnb(scenario.receipt.collectedWei, 6)
  const returnedBnb = formatWeiToBnb(scenario.blindBatch.returnedWei, 6)
  const escrowBnb = formatWeiToBnb(scenario.blindBatch.escrowWei, 6)
  const tokensOutM = formatTokenMillions(scenario.receipt.tokensOut, 3)

  return [
    `# BlindCurve Clearing Audit Report (${scenario.title})`,
    '',
    `- **Schema version**: \`${proof.version}\``,
    `- **Domain**: BSC Chain ID \`${proof.chainId.toString()}\` (Synthetic offline replay: \`${String(proof.synthetic)}\`)`,
    `- **Verified Proof SHA-256**: \`${verifiedSha256}\``,
    `- **Scope**: ${proof.scope}`,
    '',
    '## Clearing Summary',
    '',
    '| Metric | Public Mempool (Bots First) | BlindCurve Sealed Batch |',
    '| --- | ---: | ---: |',
    `| Ordering MEV (BNB) | ${publicMev} BNB | ${blindMev} BNB |`,
    `| Retail Price Premium | +${premiumPct} | 0.00% |`,
    `| Retail Token Shortfall | -${shortfallPct} | 0.00% |`,
    `| Uniform Clearing Price | Varying per order | ${clearingPricePerM} BNB / 1M tokens |`,
    `| Audited Wallets | ${scenario.retailCount} retail + ${scenario.botCount} bots | ${scenario.blindBatch.auditedWallets} / ${scenario.retailCount + scenario.botCount} verified |`,
    `| Permutations Checked | Order-dependent | ${scenario.blindBatch.permutationsChecked} (0 wei delta) |`,
    `| Reserve Conservation | Conserved | 100.000% (weiResidual=${scenario.blindBatch.weiResidual.toString()}, tokenResidual=${scenario.blindBatch.tokenResidual.toString()}) |`,
    '',
    '## Settlement Roots & Accounting',
    '',
    `- **Launch ID**: \`${scenario.receipt.launchId}\``,
    `- **Eligibility Root**: \`${scenario.receipt.eligibilityRoot}\``,
    `- **Settlement Root**: \`${scenario.receipt.settlementRoot}\``,
    `- **OpenFour Hook Route Digest**: \`${scenario.syntheticHook.routeDigest}\``,
    `- **Escrow Reconciliation**: \`${escrowBnb} BNB\` escrow = \`${collectedBnb} BNB\` collected + \`${returnedBnb} BNB\` refunded + \`${formatWeiToBnb(scenario.blindBatch.forfeitedWei, 6)} BNB\` forfeited`,
    `- **Tokens Delivered**: \`${tokensOutM}\` (\`${scenario.receipt.tokensOut.toString()}\` atoms)`,
    '',
    '## Honest Simulation Disclosure',
    '',
    'This report is generated from deterministic offline synthetic fixtures on BSC Chain ID 56 (v1 clearing proof).',
    'Companion local solc 0.8.30 (Cancun, optimizer 200) EVM artifacts (v2 evm_zk_proof.json and v3 admission_v3.json / receipt_v3.json) execute locally on EthereumJS EVM with warm precompiles and zero live RPC.',
    'There is no live mainnet RPC, gas/fee settlement, official OpenFour Hub deployment, or production key custody claimed.',
    '',
  ].join('\n')
}

export function triggerFileDownload(
  filename: string,
  content: string,
  mimeType: string
): boolean {
  if (typeof document === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
    return false
  }
  const blob = new Blob([content], { type: mimeType })
  const url = URL.createObjectURL(blob)
  try {
    const a = document.createElement('a')
    a.href = url
    a.download = filename
    a.rel = 'noopener'
    a.style.display = 'none'
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
    return true
  } finally {
    setTimeout(() => {
      if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
        URL.revokeObjectURL(url)
      }
    }, 1000)
  }
}

export async function copyTextHonest(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    try {
      await navigator.clipboard.writeText(text)
      return true
    } catch {
      // Fall through to execCommand fallback
    }
  }
  if (typeof document === 'undefined' || typeof document.execCommand !== 'function') {
    return false
  }
  const textarea = document.createElement('textarea')
  textarea.value = text
  textarea.setAttribute('readonly', '')
  textarea.style.position = 'fixed'
  textarea.style.opacity = '0'
  textarea.style.pointerEvents = 'none'
  document.body.appendChild(textarea)
  textarea.focus()
  textarea.select()
  let copied = false
  try {
    copied = document.execCommand('copy') === true
  } catch {
    copied = false
  } finally {
    document.body.removeChild(textarea)
  }
  return copied
}

export function exportAuditMarkdownGuarded(params: {
  shaStatus: ShaStatus
  proof: ValidatedClearingProof | null
  scenario: ValidatedScenario | null
  verifiedSha256: string | null
}): { ok: true; filename: string; content: string } | { ok: false; error: string } {
  if (params.shaStatus !== 'verified' || !params.proof || !params.scenario || !params.verifiedSha256) {
    return { ok: false, error: 'Export blocked until Proof SHA-256 and schema verification succeed' }
  }
  const content = buildAuditMarkdown(params.proof, params.scenario, params.verifiedSha256)
  const filename = `blindcurve-audit-${params.scenario.mode.toLowerCase()}.md`
  const downloaded = triggerFileDownload(filename, content, 'text/markdown;charset=utf-8')
  if (!downloaded) {
    return { ok: false, error: 'Browser file download is unavailable in this environment' }
  }
  return { ok: true, filename, content }
}

export function exportProofJsonGuarded(params: {
  shaStatus: ShaStatus
  proof: ValidatedClearingProof | null
  rawProofText: string
}): { ok: true; filename: string; byteLength: number } | { ok: false; error: string } {
  if (params.shaStatus !== 'verified' || !params.proof) {
    return { ok: false, error: 'Export blocked until Proof SHA-256 and schema verification succeed' }
  }
  const filename = 'clearing_proof.json'
  const downloaded = triggerFileDownload(filename, params.rawProofText, 'application/json;charset=utf-8')
  if (!downloaded) {
    return { ok: false, error: 'Browser file download is unavailable in this environment' }
  }
  return {
    ok: true,
    filename,
    byteLength: new TextEncoder().encode(params.rawProofText).byteLength,
  }
}
