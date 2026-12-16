# BlindCurve

**Sealed uniform-price batch clearing and selective-disclosure compliance auditing for Four.meme (`4STOCK` & Meme) launches on OpenFour Hub (BNB Chain).**

- **Live Interactive Studio:** https://janitestkr-collab.github.io/blindcurve/
- **Source Repository:** https://github.com/janitestkr-collab/blindcurve
- **Hackathon Track:** BNB Privacy Hackathon | Four.meme Track (`Private Moves, Public Memes`)
- **Verified Artifact Commit:** `d1b2d62` (`Stage 6 R2 Blind G3 Audit: GO`)
- **Canonical Proof SHA-256:** `6d66f3c4d87df633623244621c8ef38547f45e992372060fb19d7a1f612841b9`

---

## Executive Summary & Verified Results

Public block-zero bonding curves reward mempool ordering speed: a 3-bot coalition landing ahead of 48 retail buyers extracts immediate ordering MEV and imposes a 4.5%–8.1% price premium on retail participants.

BlindCurve replaces sequential block-zero ordering with a **commit-reveal sealed batch** that quotes a single exact constant-product clearing price across all eligible bids, settles every wallet with **order-invariant Hamilton (largest-remainder) apportionment**, and pairs public reserve verifiability with **selective-disclosure compliance envelopes** (`HKDF-SHA256` + `AES-256-GCM`) for tiered `4STOCK` caps.

### Matched Synthetic Replay Benchmarks (`51 bids = 48 retail + 3 bots`)

All figures are exact `BigInt` values verified in [`core/exports/clearing_proof.json`](./core/exports/clearing_proof.json) (`SHA-256: 6d66f3c4d87df633623244621c8ef38547f45e992372060fb19d7a1f612841b9`) and [`core/exports/THREAT_MODEL_REPORT.md`](./core/exports/THREAT_MODEL_REPORT.md):

| Metric | 4STOCK Confidential Launch | Meme Batch Curve |
|---|---:|---:|
| **Participants** | 51 (`48 retail + 3 bots`) | 51 (`48 retail + 3 bots`) |
| **Wallet Cap / Virtual Pool (`x`, `y`)** | `0.20 BNB` tiered / `24 BNB`, `100M` tokens | `0.50 BNB` uniform / `32 BNB`, `1B` tokens |
| **Public Ordering MEV (`first - last`)** | **`0.356022795578597512 BNB`** (`0.356023 BNB`) | **`1.419625292826121009 BNB`** (`1.419625 BNB`) |
| **BlindCurve Within-Batch Ordering MEV** | **`0.000000000000000000 BNB`** (`0.00 BNB`) | **`0.000000000000000000 BNB`** (`0.00 BNB`) |
| **Sealed Order Advantage** | `0.00%` (`0 ppm`, 3 permutations byte-identical) | `0.00%` (`0 ppm`, 3 permutations byte-identical) |
| **Public Retail Price Premium** | `45,128 ppm` (`+4.51%`) | `81,264 ppm` (`+8.13%`) |
| **Regular Post-Batch Exit PnL *(honest disclosure)*** | `0.159829268292682926 BNB` (`~0.160 BNB`) | `0.611731343283582089 BNB` (`~0.612 BNB`) |
| **Collected / Refunded / Forfeited Escrow** | `7.153` / `0.788` / `0.000 BNB` (`7.941` total) | `15.162` / `0.510` / `0.000 BNB` (`15.672` total) |
| **Accounting Residual (`wei` / `tokenAtoms`)** | **`0 wei` / `0 atom`** | **`0 wei` / `0 atom`** |
| **Constant-Product Rounding Surplus (`Δ(x·y)`)** | `+10,119,000,000,000,000,000` (favors pool) | `+9,520,000,000,000,000,000` (favors pool) |

*Why regular post-batch exit PnL (`~0.160 BNB` / `~0.612 BNB`) remains positive:* Ordering MEV measures strictly `max(0, first_exit_net - last_exit_net)` within the clearing batch. Because every batch participant buys at the uniform average price while immediate post-batch selling executes against the higher post-batch marginal spot price, any buyer (bot or retail alike) selling immediately after close can realize positive post-batch PnL, with **zero advantage from bid ordering**.

---

## Mapping to Four.meme Track Evaluation Rubric (100%)

| Rubric Criterion | Weight | How BlindCurve Delivers | Primary Evidence |
|---|---:|---|---|
| **1. Privacy & Threat Model** | **30%** | Formal 4-actor visibility matrix, domain-separated Solidity ABI commitments, Merkle eligibility/settlement proofs, per-replay `HKDF-SHA256` + `AES-256-GCM` compliance envelopes, and explicit operator trust boundaries. | [`THREAT_MODEL_REPORT.md`](./core/exports/THREAT_MODEL_REPORT.md), `core/src/abi.ts`, `core/src/audit.ts` |
| **2. Ecosystem Fit (Four.meme & BNB Chain)** | **25%** | Native alignment to OpenFour Hub's 6-module standard (`Token`, `Vault`, `Curve`, `Trade`, `Migration`, `CustomData`) plus dual `4STOCK` (Stock Meme) and Meme Curve launch modes on BSC Chain ID `56`. | [`BlindCurveHook.sol`](./core/contracts/BlindCurveHook.sol), `core/src/hub.ts` |
| **3. Innovation** | **20%** | Exact `BigInt` constant-product batch clearing with order-invariant Hamilton apportionment (`0 wei / 0 atom` residual), iterative rational limit-price requoting, and selective view-key auditing that independently recomputes wallet caps. | `core/src/curve.ts`, `core/src/identity.ts`, `core/src/replay.ts` |
| **4. Execution, Tests & Security** | **15%** | Zero-dependency TypeScript core (`30/30` tests) + React/Vite web studio (`23/23` tests) = **`53/53` automated tests**, canonical SHA-256 SSOT gating, Chrome 3-tier E2E, and independent **Stage 6 R2 Blind G3 GO** audit. | `core/test/engine.test.mjs`, `web/src/test/blindcurve.test.tsx`, `web/scripts/e2e-3tier.mjs` |
| **5. User Experience** | **10%** | Daylight clinical UI (`4STOCK` / `Meme` / `OpenFour 6-Module`), live sniper attack vs uniform curve replay, 3-permutation `Shuffle Order` proof, interactive `Submit Sealed Bid` + `Test Cap Breach`, native `<dialog>` audit modal, responsive `360px`–`1440px`. | [`DESIGN.md`](./DESIGN.md), `web/src/App.tsx` |

---

## 1. Privacy & Threat Model (`30%`)

### What Stays Private, Who Can See It, and How Others Verify

| Actor | Before Batch Close | Private Reveal & Clearing | After Settlement |
|---|---|---|---|
| **Public** | Commitment digests, policy root, timing if published | No plaintext bid channel | Aggregate receipt, eligibility & settlement Merkle roots, pool totals (`Public transfers could link addresses`) |
| **MEV Sniper** | Same public metadata plus own bid | Cannot read honest bids under the private-channel assumption | Can trade after close (`Cross-batch strategies remain possible`) |
| **Operator** | Frozen authenticated tickets, private deposits and caps | Full bids including salts and price limits (`Can leak, censor, or omit`) | Produces receipt and encrypts disclosures (`Trusted for completeness and key custody`) |
| **Compliance Auditor** | Privately supplied eligibility roster and pinned policy | No raw salt or price limit needed | View key opens wallet, amount, cap flag, salt hash, and token atoms; independently rechecks proofs, unique wallets, caps, coverage, root, and sums |

### Cryptographic Boundary

- **Commitments (BSC Chain ID `56`, non-packed static ABI):**
  `keccak256(abi.encode(uint256(56), bytes32 launchId, address bidder, uint256 maxBnbWei, uint256 maxPriceWei, bytes32 salt, uint256 epoch))`
  Static 7-word left-padded encoding eliminates `abi.encodePacked` collision risks. Launch and epoch replay fails even with fresh eligibility proofs.
- **Eligibility & Settlement Merkle Trees:**
  - Eligibility leaf: `keccak256(abi.encode(keccak256("BlindCurve.Eligibility.v1"), 56, launchId, epoch, wallet, capWei))`
  - Settlement leaf: `keccak256(abi.encode(keccak256("BlindCurve.Settlement.v1"), 56, launchId, epoch, commitment, wallet, acceptedWei, tokenAtoms, saltHash))`
  - Leaves are sorted deterministically, binary sibling pairs are lexicographically ordered before hashing, odd nodes are promoted, and duplicate wallets (including mixed-case addresses) are rejected.
- **Selective Disclosure Envelopes (`core/src/audit.ts`):**
  - Each replay generates a fresh 256-bit symmetric view key in memory.
  - `HKDF-SHA256` binds `(launchId, epoch, chainId, policyRoot, globalCap, commitment)` to derive per-record encryption keys.
  - `AES-256-GCM` encrypts fixed `160`-byte plaintext records with fresh `96`-bit IVs and `128`-bit authentication tags.
  - The auditor **recomputes wallet cap compliance independently** rather than trusting the encrypted cap flag; raw salts, keys, and envelopes stay out of the deterministic public export.
- **Fail-Closed Verification:** Missing reveals forfeit only one fixed bond (`0.01 BNB` in fixtures) and refund principal; invalid paths, mismatched commitments, omitted records, or tampered ciphertexts throw atomically.

---

## 2. Ecosystem Fit: OpenFour 6-Module Hub & `4STOCK` (`25%`)

Rather than building an isolated standalone launchpad, BlindCurve aligns directly to **OpenFour Hub's 6-module composable architecture** and explicitly serves both **Four.meme `4STOCK` (Stock Meme)** launches requiring wallet-cap compliance auditability and high-velocity **Meme** launches:

| OpenFour Module | Role in BlindCurve (`clearing_proof.json` & `BlindCurveHook.sol`) |
|---|---|
| **1. `Token`** | Delivers Hamilton-apportioned token atoms (`0 atom` residual) to settled wallets |
| **2. `Vault`** | Reconciles escrowed BNB, excess/unfilled refunds, and unrevealed bond forfeits (`escrow = returned + forfeited + paid`) |
| **3. `Curve`** | Quotes one aggregate constant-product buy (`T = floor(y·B / (x + B))`) with pool-favoring rounding |
| **4. `Trade`** | Accepts a single atomic batch receipt (`collectedWei`, `tokensOut`, `launchId`, `epoch`) instead of sequential block-zero buys |
| **5. `Migration`** | Truncates pro rata at the migration threshold and signals threshold crossing (`migrate: bool`) before closing the curve |
| **6. `CustomData`** | Binds `eligibilityRoot` and `settlementRoot` into the 6-module static-tuple routing digest (`IBlindCurveHook.preview`) |

The proposed local integration boundary in [`core/contracts/BlindCurveHook.sol`](./core/contracts/BlindCurveHook.sol) exposes pure Solidity helpers (`commitment`, `eligible`, and `preview(Modules, Batch) -> bytes32 routeDigest`) whose static ABI word layout is verified against `core/src/hub.ts` (`4STOCK routeDigest: 0xcbaa07668adb4bd259e598fb675bf1a94693ce5b278941b1b518afefdc2798a2`, `MEME routeDigest: 0x84c74927678e3e8cb69cc247e812f1ce05ed953b5dd50ed92d801ac3eb7dd1a6`).

---

## 3. Mechanism Innovation (`20%`)

1. **Exact BigInt Constant-Product Batch Clearing:**
   Given virtual + real BNB reserve `x` and unsold token atoms `y`, an aggregate sealed batch of `B` wei yields `T = floor(y·B / (x + B))`. Rounding strictly favors the pool (`0 <= (x + B)(y - T) - x·y < x + B`), preserving exact integer conservation across reserves and delivered atoms.
2. **Order-Invariant Hamilton Apportionment:**
   Accepted wei and allocated token atoms are distributed independently by largest remainder with canonical ascending wallet-byte tie-breaking. Every wallet's token rounding error is strictly `< 1 atom`, total residuals are `0 wei / 0 atom`, and permuting bid arrival order produces byte-identical fills, refunds, reserves, and Merkle roots across all 3 checked permutations.
3. **Cross-Multiplied Rational Limit-Price Requoting:**
   All fills are checked against the exact rational clearing price `B · 10^18 / T` via cross-multiplication (zero floating-point drift). Unfillable dust is refunded, and the lowest failing limit-price tier is iteratively removed and requoted until every remaining bid is strictly satisfied.
4. **Decoupled Compliance Without Public Doxxing:**
   `4STOCK` launches can prove tiered cap enforcement to a designated compliance auditor via `HKDF-SHA256` + `AES-256-GCM` envelopes while keeping individual bid amounts, wallets, and salts hidden from public mempools and sniper bots.

---

## 4. Execution, Verification & Audit Trail (`15%`)

Every claim in this repository is backed by reproducible local verification on commit `d1b2d62` (Node `24.18.0`, verified `2026-12-17`):

| Layer | Command / Check | Verified Result |
|---|---|---|
| **Core Engine (`core/`)** | `npx tsc --noEmit && npm test` | **30 / 30 tests PASS** (`3.84s`), zero runtime npm dependencies |
| **Canonical SSOT Export** | `npm run export && npm run verify` | `clearing_proof.json` (`7,846 B`) rebuilt & verified byte-for-byte against `SHA-256: 6d66f3c4...` |
| **Web Studio (`web/`)** | `npx tsc --noEmit && npm test` | **23 / 23 tests PASS** (`Vitest 3.2.7`): tamper rejection, 52nd-wallet `0 atom` parity, zero-stale SHA guard, and XSS/input guards |
| **Production Bundle** | `npm run build` (`Vite 6.4.6`, `base: './'`) | **PASS** (`41 modules`, `dist/index.html` `1.49 kB`, CSS `25.19 kB`, JS `287.89 kB`) |
| **Design Hygiene** | Hallmark `sloplint` (default & `modern-minimal/app`) | **0 FAIL, 0 WARN** across 13 files |
| **Live Browser E2E** | `node scripts/e2e-3tier.mjs` (Headless Chrome CDP) | **ALL 3 TIERS PASS** (`1440x900`, `390x844`, `360x800`), `0` console/page errors, real `.md` & `.json` download hash verification |
| **Independent Blind Audit** | Stage 6 R2 Blind G3 Re-Audit (cross-model) | **GO**: verified schema tamper blocking (`2 modes × 5 mutations`), `0 atom` 52nd-wallet parity across fixed scenarios, exact chart coordinates (`0.31309` 4STOCK / `0.04732` MEME), and SSOT parity |

### Repository Layout

```text
blindcurve/
├── core/
│   ├── contracts/BlindCurveHook.sol      # Uncompiled Solidity reference interface for OpenFour 6-module Hub
│   ├── exports/
│   │   ├── clearing_proof.json           # Canonical deterministic SSOT proof (7,846 bytes)
│   │   ├── clearing_proof.sha256         # Exact SHA-256 checksum
│   │   └── THREAT_MODEL_REPORT.md        # Formal threat model, visibility matrix & clearing equations
│   ├── src/                              # abi.ts, audit.ts, curve.ts, export.ts, hub.ts, identity.ts, replay.ts
│   └── test/engine.test.mjs              # 30 cryptographic, BigInt conservation & permutation invariance tests
├── web/
│   ├── scripts/e2e-3tier.mjs             # Live Chrome 3-tier E2E harness (desktop + mobile + CDP downloads)
│   ├── src/
│   │   ├── components/                   # BondingCurveChart, LaunchInspector, OpenFourPipeline, AuditProofDialog, VisibilityBar
│   │   ├── data/clearingProof.json       # Verbatim SSOT copy verified via Web Crypto SHA-256 at runtime
│   │   ├── lib/                          # ssot.ts, curveMath.ts, crypto.ts, exportAudit.ts
│   │   └── test/blindcurve.test.tsx      # 23 Vitest unit, tamper-gating & React Profiler tests
├── DESIGN.md                             # Visual hierarchy & audit-hygiene contract
└── LICENSE                               # MIT License
```

---

## 5. User Experience (`10%`)

- **3-Second Comprehension:** Sticky top bar switches cleanly between `4STOCK Sealed Launch`, `Meme Batch Curve`, and `OpenFour 6-Module`. The 70/30 bento layout contrasts the dashed crimson public sniper trajectory directly against the flat emerald BlindCurve uniform clearing line using exact unwarped pool coordinates.
- **Interactive Cryptographic Verification:**
  - **`Simulate Sniper Attack`** replays the 3-bot block-zero front-run vs sealed batch clearing.
  - **`Shuffle Order`** executes real 51-wallet Hamilton apportionment + Keccak-256 settlement Merkle root checks in-browser and proves `0 wei / 0 atom` delta across 3 orderings.
  - **`Submit Sealed Bid` & `Test Cap Breach`** compute a live Solidity-compatible Keccak-256 commitment hash, demonstrate automatic cap clipping and refund split, and plot the live local simulated bid delta against the Baseline SSOT clearing price.
- **Fail-Closed Audit Modal:** Native `<dialog>` displays SHA-256 verification pills, the 4-row Actor Visibility Matrix, an honestly labeled `Synthetic Sample Preview (No Browser Decrypt)` wallet table, and SHA-gated `.md` / `.json` downloads (disabled until cryptographic verification succeeds).

---

## 30-Second Local Quickstart

**Prerequisites:** Node.js `>= 22.18` (verified on Node `24.18.0`) and `npm`.

### 1. Verify the Cryptographic Core & Recompute `clearing_proof.json`

```bash
cd core
npm ci
npx tsc --noEmit
npm test
npm run export
npm run verify
```

Expected: `30/30` tests pass and `npm run verify` confirms byte-for-byte match with SHA-256 `6d66f3c4d87df633623244621c8ef38547f45e992372060fb19d7a1f612841b9`.

### 2. Run the Web Studio & Frontend Verification Suite

```bash
cd ../web
npm ci
npx tsc --noEmit
npm test
npm run dev
```

Open the local Vite URL printed in your terminal (default `http://localhost:5173`). To build the static production bundle (`base: "./"`):

```bash
npm run build
```

---

## Scope & Limitations

In full compliance with the Four.meme track disclosure rules, simulated and non-production components are explicitly labeled below:

1. **Offline Synthetic Simulation Only:** All replays run locally on deterministic synthetic fixtures scoped to BSC Chain ID `56`. There is no live mainnet/testnet RPC connection, real BNB/token transfer, gas modeling, protocol fee deduction, KYC decisioning, or measured mainnet return.
2. **Public Fixture Salts Offer No Secrecy:** The deterministic replay generator and its salts/wallets are public so anyone can reproduce `clearing_proof.json` byte-for-byte. Any production deployment must use independent cryptographically secure random 32-byte salts and authenticated private transport.
3. **Uncompiled Reference Solidity:** `core/contracts/BlindCurveHook.sol` is an uncompiled local integration reference with synthetic module addresses and holds no funds. No `solc` compilation, live OpenFour Hub execution, or `viem` runtime ABI parity check against a deployed Hub is claimed; its ABI must be diffed against a pinned official OpenFour Hub deployment prior to onchain integration.
4. **Operator Trust Boundary (No Zero-Knowledge Claim):** During private reveal and clearing, the launchpad operator sees plaintext bids, salts, and limits and is trusted for liveness, censorship resistance, completeness, and symmetric key custody. Symmetric key holders can forge ciphertexts; the verifier checks receipt consistency and cap compliance, not operator honesty or zero-knowledge validity.
5. **Browser Sample Preview vs Core Encryption:** The Audit Proof dialog's wallet table (`Synthetic Sample Preview (No Browser Decrypt)`) displays deterministic sample records reconciled by exact Hamilton apportionment without performing browser-side AES-256-GCM decryption; full `HKDF-SHA256` + `AES-256-GCM` envelope encryption/decryption and verification execute in `core/` (`npm test` / `npm run verify`).
6. **Interactive 52nd-Wallet Near-Threshold Caveat:** On both fixed SSOT scenarios (`4STOCK` remaining capacity `2.847 BNB` > `0.20 BNB` cap; `MEME` remaining capacity `4.838 BNB` > `0.50 BNB` cap), the browser's 52nd-wallet interactive simulator matches `core` with `0 atom` drift. If pool thresholds were altered manually to sit below a single wallet's cap, the lightweight browser preview clips the 52nd wallet against remaining capacity first whereas `core` scales all 52 wallets pro rata.

---

## License

Released under the [MIT License](./LICENSE) (`2026 BlindCurve Contributors`).
