import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { canonical, check, sha256, UNIT } from './abi.js'
import { proof } from './replay.js'

function bnb(n: bigint) {
  const a = n < 0n ? -n : n
  return (n < 0n ? '-' : '') + (a/UNIT).toString() + '.' + (a%UNIT).toString().padStart(18,'0')
}

const result = proof()
const json = canonical(result)+'\n'
const digest = sha256(json)
const report = `# BlindCurve | What a sealed batch protects

**Scope** — Local synthetic replay on a BSC chain-ID 56 domain. These are two illustrative parameter sets for a Four.meme-style launch. There is no live order flow, RPC, real asset, deployment, gas, fee, KYC decision, or measured mainnet return. The fixture generator is public. Its deterministic salts and wallets offer **no secrecy**. Use independent random 32-byte salts and private channels outside a replay.

## Matched replay

48 retail orders and three bots spend the same capped budgets in both paths. Public block zero places the coalition first or last while keeping retail order fixed. All three sell their combined allocation immediately after all buys. This is one fee-free coalition exit, avoiding exit-order effects. The sealed path replays both placements and a third permutation of retail bids. Every fill, refund, reserve and root must match byte-for-byte.

| Mode | Public first net BNB | Public last net BNB | Public ordering MEV BNB | Sealed ordering MEV BNB | Sealed exit net BNB | Retail price premium ppm |
|---|---:|---:|---:|---:|---:|---:|
${result.scenarios.map(s=> {
  const p=s.publicSequential, q=s.blindBatch
  return '| '+[s.title,bnb(p.front.exit.netWei),bnb(p.back.exit.netWei),bnb(p.frontRunMevWei),
    bnb(q.frontRunMevWei),bnb(q.frontExit.netWei),p.retailPricePremiumPpm].join(' | ')+' |'
}).join('\n')}

Ordering MEV = max(0, first exit net − last exit net). Net = sale proceeds − paid wei. The public last trade loses one wei to rounding in each fixture. Sealed order advantage is 0.00% in both. Positive sealed exit P&L remains possible because the post-batch marginal price exceeds the uniform average. The result only covers within-batch ordering. The two scenarios are alternatives and should be reported separately. The premium is floor(10⁶ × (retail atoms last / retail atoms first − 1)), with first and last referring to bot placement.

## Actor visibility matrix

| Actor | Before close | Private reveal and clearing | After settlement |
|---|---|---|---|
| Public | Commitment digests, policy root, timing if published | No plaintext bid channel | Aggregate receipt, roots, pool totals. Public transfers could link addresses. |
| MEV sniper | Same public metadata plus own bid | Cannot read honest bids under the private-channel assumption | Can trade after close. Cross-batch strategies remain possible. |
| Operator | Frozen authenticated tickets, private deposits and caps | Full bids including salts and limits. Can leak, censor or omit. | Produces receipt and encrypts disclosures. Trusted for completeness and key custody. |
| Compliance auditor | Privately supplied eligibility roster and pinned policy | No raw salt or price limit needed | View key opens wallet, amount, cap flag, salt hash and token atoms. Rechecks proofs, unique wallets, caps, coverage, root and sums. |

## Cryptographic boundary

- Commit = Keccak-256 of Solidity abi.encode(uint256(56), bytes32 launchId, address bidder, uint256 maxBnbWei, uint256 maxPriceWei, bytes32 salt, uint256 epoch). No packed encoding. The issuer must enforce launch and epoch uniqueness.
- Eligibility leaves hash static ABI words for Keccak("BlindCurve.Eligibility.v1"), chain, launch, epoch, wallet and cap. Settlement leaves use Keccak("BlindCurve.Settlement.v1"), chain, launch, epoch, commitment, wallet, accepted wei, token atoms and salt hash. Sort leaves, hash lexicographically ordered binary sibling pairs, promote odd leaves. A duplicate wallet is rejected. Distinct identities controlled by the same person require an external issuer policy.
- Each replay generates a fresh 256-bit symmetric view key in memory. HKDF-SHA256 binds launch, epoch, chain, policy root, global cap and commitment. AES-256-GCM uses a fresh 96-bit IV, a 128-bit tag and 160 bytes of plaintext. The verifier recomputes caps independently of the flag. Envelopes, keys, bidder records and raw proofs stay out of the deterministic export.
- The private roster, revealed count and root must be independently pinned. A symmetric key holder can forge ciphertext. This verifier checks consistency with the receipt, not operator honesty, original bid validity without salts, a complete external order book, or zero knowledge. Addresses, deposit sizes and timing leak through public escrow or reveal. Private custody and authenticated transport are assumed, not implemented.

## Clearing and conservation

Let x be virtual plus real BNB wei and y unsold token atoms. A buy of B wei returns T = floor(yB/(x+B)). A sale of T atoms returns floor(xT/(y+T)) wei, bounded by real liquidity. Rounding favors the pool, so 0 ≤ (x+B)(y−T) − xy < x+B. Integer accounting conserves BNB and token atoms exactly. The product can increase by rounding dust.

1. Freeze authenticated tickets before private reveal. Invalid paths or mismatches throw atomically. The caller can discard an invalid reveal before retrying. Missing reveals lose one fixed bond and recover principal. There is no live deadline or enforcement service.
2. Clip each budget by both wallet and launch caps. 4STOCK models tiered eligibility. Meme uses a uniform wallet cap. Clip total to remaining migration capacity. Split wei and token atoms separately by largest remainder, with ascending wallet bytes breaking ties. A wallet's token rounding error is strictly below one atom.
3. All fills reference the same exact rational price B × 10¹⁸ / T wei per token. Check both this price and each rounded fill by cross multiplication. Refund unfillable dust. Remove the lowest failing price tier and requote until feasible. This conservative rule can leave capacity unused. It does not optimize marginal participation.
4. Exact accounting requires escrow = returned + forfeited + paid, Δx = Δraised = paid, and initial y = final y + delivered. At the migration threshold trading stops. Migration itself is a signal only. The two demos stay below threshold to permit an exit.

## Integration and reproduction

The Token, Vault, Curve, Trade, Migration and CustomData addresses in the preview are synthetic. The Solidity reference exposes a static-tuple routing digest, commitment hash and inclusion check. It holds no funds. Its proposed ABI needs comparison with a pinned official OpenFour deployment before integration. This local run uses a static TypeScript ABI encoder and Ethereum Keccak vectors. No Solidity compilation, viem runtime comparison or live Hub execution is claimed.

Run **npx tsc --noEmit**, **npm run build**, **node --test**, **npm run export**, then **npm run verify** from core. The verifier rebuilds both scenarios with fresh audit keys and compares the exact artifacts. JSON uses sorted ASCII object keys, numeric counts, base-10 strings for BigInt and one final LF. The digest covers every byte including that LF. It detects changes relative to a trusted copy and supplies no signature.

**clearing_proof.json SHA-256** ${digest}
`

const dir = new URL('../exports/',import.meta.url)
const verifyOnly = process.argv.includes('--verify')
if (!verifyOnly) mkdirSync(dir,{recursive:true})
for (const [name,content] of Object.entries({
  'clearing_proof.json':json,
  'clearing_proof.sha256':digest+'  clearing_proof.json\n',
  'THREAT_MODEL_REPORT.md':report
})) {
  const file = new URL(name,dir)
  if (verifyOnly) check(readFileSync(file).equals(Buffer.from(content)), 'mismatch: '+name)
  else writeFileSync(file,content)
}
console.log(verifyOnly ? 'verified' : 'exported',digest)
for (const s of result.scenarios) console.log(s.mode,'public',bnb(s.publicSequential.frontRunMevWei),
  'sealed',bnb(s.blindBatch.frontRunMevWei),'saved',bnb(s.savedWei),'BNB')
