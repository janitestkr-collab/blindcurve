# BlindCurve

**Unified BN254 hidden-bid admission (`v3`), sealed uniform-price batch clearing, public aggregate total receipts (`BlindCurveTotalV3.sol`), and selective-disclosure compliance auditing for Four.meme (`4STOCK` & Meme) launches on OpenFour Hub (BNB Chain).**

- **Live Interactive Studio:** https://janitestkr-collab.github.io/blindcurve/
- **Source Repository:** https://github.com/janitestkr-collab/blindcurve
- **Hackathon Track:** BNB Privacy Hackathon | Four.meme Track (`Private Moves, Public Memes`)
- **Pinned v1 Clearing Proof SHA-256:** `6d66f3c4d87df633623244621c8ef38547f45e992372060fb19d7a1f612841b9`
- **Pinned v2 EVM+ZK Proof SHA-256:** `007a3d807d0a84960d151ebd14590ce83885e694c86ad14756e55f76b2a71b58`
- **v3 Admission Artifact SHA-256:** `eae3a975bcd1df20e7ea3fafb925b2707e96099fe707df632f43c5094426af56`
- **v3 Total Receipt SHA-256:** `42210eb44d19c73cdeed686a15477a179f88cc1458e901e3d5863026971e62ad`

---

## Executive Summary & Versioned Evidence Architecture

Public block-zero bonding curves reward mempool ordering speed: a 3-bot coalition landing ahead of 48 retail buyers extracts immediate ordering MEV (`0.356023 BNB` in `4STOCK`, `1.419625 BNB` in `Meme`) and imposes a `+4.51%` to `+8.13%` retail price premium.

BlindCurve combines three strictly separated, verifiable layers—every artifact is SHA-256 locked in [`web/src/data/evidence.json`](./web/src/data/evidence.json) and enforced by [`core/scripts/check-release.mjs`](./core/scripts/check-release.mjs):

| Layer | Artifact(s) & Companion Report | What It Proves (Exact Scope) | SHA-256 |
|---|---|---|---|
| **v1 Replay** | [`clearing_proof.json`](./core/exports/clearing_proof.json) (`7,846 B`) & [`THREAT_MODEL_REPORT.md`](./core/exports/THREAT_MODEL_REPORT.md) | Deterministic 51×2 synthetic batch clearing (`0.00 BNB` within-batch ordering MEV), Hamilton apportionment (`0 wei / 0 atom` residual), and core `HKDF-SHA256` + `AES-256-GCM` compliance audit. | `6d66f3c4…12841b9` |
| **v2 EVM+ZK** | [`evm_zk_proof.json`](./core/exports/evm_zk_proof.json) (`18,031 B`) & [`EVM_ZK_VERIFICATION_REPORT.md`](./core/exports/EVM_ZK_VERIFICATION_REPORT.md) | `solc 0.8.30` (Cancun, optimizer 200) compilation & local EthereumJS `10.1.3` EVM execution of `BlindCurveHook`, `BlindCurveSettlementVerifier`, and `BlindCurveBidProof`: `102` seven-word ABI parity checks + `2` v2 range proofs (`bids[0]` per mode). | `007a3d80…6b2a71b58` |
| **v3 Unified + Total (A1–A3)** | [`admission_v3.json`](./core/exports/admission_v3.json) (`26,268 B`) & [`receipt_v3.json`](./core/exports/receipt_v3.json) (`701,042 B`) | Single public BN254 amount commitment `C = aG + rH` + price-only `D` + mandatory `admit → freeze → open → clearV3` pipeline; **`102` individual v3 admission proofs** verified on BOTH TypeScript & EthereumJS EVM for `v3-capped` 51×2 batches; live browser Web Worker ZK + EVM 1-bit tamper verifier; and **`BlindCurveTotalV3.sol`** public Schnorr aggregate total receipt (`zH = A + eY` for 100% full-fill batches). | `eae3a975…4426af56` / `42210eb4…6971e62ad` |

> **v1 vs `v3-capped` Transparency Note:** In the original v1 `4STOCK` fixture, 7 tiered-cap bids (indices `8, 12, 20, 24, 32, 36, 44`) exceed their `0.12 BNB` wallet cap by `0.278 BNB` total; v1 accepts and refunds that excess, whereas v3 rejects over-cap bids at admission. Therefore, `v3-capped` explicitly commits `a = min(original, walletCap, launchCap)` *before* admission. Per-wallet `paid` and `tokenAtoms` match v1 atom-for-atom (`7.153 BNB` / `15.162 BNB` collected), while `4STOCK` `escrow` (`7.663 BNB`) and `returned` (`0.510 BNB`) are each exactly `0.278 BNB` smaller than v1. All v3 `launchId`, eligibility roots, settlement roots, and `routeDigest` values are strictly distinct from v1.

---

## Custom Launch Lab

Open **Custom Launch Lab**, choose a token preset, then edit the ticker, whole-token supply, reserve floor in BNB per million tokens, wallet cap as a percentage of supply and window in seconds. Pick an attack preset to replace the book or enter up to 64 distinct wallet IDs. Each **Custom Simulation** starts independently of the 51 verified replay bids. Local changes reset on page reload.

Paste plain CSV or a JSON array such as `[{"wallet":"Ada","role":"retail","bnb":"0.75","second":5}]`. Quote BNB values in JSON for exact wei precision. Each budget must be positive and fit an unsigned 64-bit wei amount.

```csv
wallet,role,bnb,second
Bot-A,sniper,1.6,0
Ada,retail,0.75,5
Fund,whale,12,30
```

- The starting token reserve is the supply. The virtual BNB reserve equals supply times the floor per token. Public buys update the constant-product pool sequentially, breaking arrival ties by row. The sealed batch finds the largest common spend ceiling respecting the token cap, quotes once, then allocates token atoms by largest remainder with wallet ID tie breaks. Both return unspent budgets and fully refund arrivals at or beyond close.
- The chart compares public fill prices with the sealed average. Ordering MEV measures the positive difference in sniper liquidation profit between buying first and last, with all snipers exiting together after the buys. The sealed allocation ignores arrival order within the window. Its ordering difference is zero even when exit profit remains. The exact comparison expands below the chart. This model excludes fees and gas.
- Fresh BN254 points commit to proposed amounts in the browser. Custom runs generate no admission, settlement or aggregate proof. Only the separate replay panels verify pinned receipts.
- **OpenFour 6-Module** follows the current custom settings. Choose a module to inspect its proposed local boundary and copy or download JSON or Solidity. Place the preview beside the contracts in `core/contracts`. Supply module addresses, epoch, nonzero roots and migration decision yourself. The preview compares the two local route digests without executing trades or verifying a total. Exports omit wallet inputs and stay locked until the replay checks pass.

## Matched Synthetic Replay Benchmarks (`51 bids = 48 retail + 3 bots`)

| Metric | 4STOCK Confidential Launch | Meme Batch Curve |
|---|---:|---:|
| **Participants** | 51 (`48 retail + 3 bots`) | 51 (`48 retail + 3 bots`) |
| **Wallet Cap / Virtual Pool (`x`, `y`)** | `0.20 BNB` (`0.12` restricted) / `24 BNB`, `100M` tokens | `0.50 BNB` uniform / `32 BNB`, `1B` tokens |
| **Public Ordering MEV (`first - last`)** | **`0.356022795578597512 BNB`** (`0.356023 BNB`) | **`1.419625292826121009 BNB`** (`1.419625 BNB`) |
| **BlindCurve Within-Batch Ordering MEV** | **`0.000000000000000000 BNB`** (`0.00 BNB`) | **`0.000000000000000000 BNB`** (`0.00 BNB`) |
| **Sealed Order Advantage** | `0.00%` (`0 ppm`, 3 permutations identical in v1 & v3) | `0.00%` (`0 ppm`, 3 permutations identical in v1 & v3) |
| **Public Retail Price Premium** | `45,128 ppm` (`+4.51%`) | `81,264 ppm` (`+8.13%`) |
| **Regular Post-Batch Exit PnL *(honest disclosure)*** | `0.159829268292682926 BNB` (`~0.160 BNB`) | `0.611731343283582089 BNB` (`~0.612 BNB`) |
| **v1 Collected / Refunded / Forfeited Escrow** | `7.153` / `0.788` / `0.000 BNB` (`7.941` total) | `15.162` / `0.510` / `0.000 BNB` (`15.672` total) |
| **`v3-capped` Collected / Returned / Forfeited Escrow** | `7.153` / `0.510` / `0.000 BNB` (`7.663` total; `-0.278` over-cap) | `15.162` / `0.510` / `0.000 BNB` (`15.672` total) |
| **v3 EVM Admission Gas (51 individual proofs avg)** | `352,217 gas` (local EthereumJS Cancun, warm `0x06`/`0x07`) | `406,361 gas` (local EthereumJS Cancun, warm `0x06`/`0x07`) |
| **v3 EVM `BlindCurveTotalV3.verifyTotal` Gas** | `660,905 gas` (`zH = A + eY`, 100% full-fill, `n = 51`) | `640,673 gas` (`zH = A + eY`, 100% full-fill, `n = 51`) |
| **Accounting Residual (`wei` / `tokenAtoms`)** | **`0 wei` / `0 atom`** | **`0 wei` / `0 atom`** |

---

## Mapping to Four.meme Track Evaluation Rubric (100%)

| Rubric Criterion | Weight | How BlindCurve Delivers | Primary Evidence |
|---|---:|---|---|
| **1. Privacy & Threat Model** | **30%** | Unified v3 single Pedersen amount commitment `C = aG + rH` + price-only `D` + mandatory `admit → freeze → open → clearV3`, 4-actor visibility matrix, per-replay `HKDF-SHA256` + `AES-256-GCM` compliance envelopes, and explicit operator trust boundaries. | `core/verification/{bidV3.ts,clearV3.mjs}`, `core/contracts/BlindCurveAdmissionV3.sol`, [`THREAT_MODEL_REPORT.md`](./core/exports/THREAT_MODEL_REPORT.md) |
| **2. Ecosystem Fit (Four.meme & BNB Chain)** | **25%** | Proposed local OpenFour Hub 6-module adapter (`Token`, `Vault`, `Curve`, `Trade`, `Migration`, `CustomData`) preserving existing `BlindCurveHook.preview` (`0xebad61de`) ABI plus `BlindCurveTotalV3.sol` public full-fill total receipt on BSC Chain ID `56`. | `core/contracts/{BlindCurveHook,BlindCurveTotalV3}.sol`, `core/verification/{totalV3.ts,receiptV3.mjs}` |
| **3. Innovation** | **20%** | Single amount commitment carried end-to-end from admission to settlement, public Schnorr aggregate total proof (`sum(C_i) - B*G = s*H`) issued strictly on 100% full-fill batches (`3 <= n <= 64`), exact `BigInt` constant-product batch clearing, and order-invariant Hamilton apportionment. | `core/src/curve.ts`, `core/verification/{bidV3.ts,totalV3.ts,clearV3.mjs}` |
| **4. Execution, Tests & Security** | **15%** | **`53/53` core tests** (`30` v1 engine + `11` v2 EVM/ZK + `12` v3 unified/total) + **`40/40` web tests** = **`93/93` automated tests** (separate from `102` v2 ABI parity checks and `102` v3 admission checks), `core/scripts/check-release.mjs` SHA lock, Automated UI quality lint (`0 FAIL / 0 WARN`), and live Chrome 3-tier E2E. | `core/test/{engine,evm,v3}.test.mjs`, `web/src/test/{blindcurve,launch}.test.tsx`, `web/scripts/e2e-3tier.mjs`, `core/scripts/check-release.mjs` |
| **5. User Experience** | **10%** | Warm ivory & amber-gold editorial clearing workbench (`4STOCK Launch` / `Meme Batch` / `OpenFour 6-Module`) with above-the-fold stepped public curve vs. uniform clearing comparison, **live browser Web Worker v3 BN254 ZK + EthereumJS Cancun EVM 1-bit tamper verifier**, and OpenFour `BlindCurveTotalV3` browser Schnorr verification. | [`DESIGN.md`](./DESIGN.md), `web/src/components/{BondingCurveChart,BidVerifier,OpenFourPipeline,AuditProofDialog}.tsx`, `web/src/workers/admission.worker.ts` |

---

## Key Protocol Flows (A1 / A2 / A3)

### A1 · Unified Single Amount Commitment & Mandatory Settlement Pipeline
- **Domain Separation (`Htag`):** `Htag(x, …) = keccak256(abi.encode(keccak256("BlindCurve." + x + ".v3"), …))` using static `address`, `bytes32`, and `uint256` words only.
- **Policy Digest (`P`):** `Htag("Policy", 56, launchId, epoch, root, launchCap, L, bond, x, y, raised, threshold, modulesHash)`.
- **Single Amount Commitment (`C`) & Price-Only Limit (`D`):** `C = aG + rH` on BN254 G1, `D = Htag("Limit", P, wallet, p, salt)`, `I = Htag("Bid", P, wallet, walletCap, Cx, Cy, D)`. No legacy `K` in public admission state.
- **Mandatory State Machine (`core/verification/clearV3.mjs`):** `admit → freeze → open → clearV3`. Freezing commits ascending wallets into `R = tree(Htag("Ticket", P, wallet, I))` and count `n`. Opening re-verifies `C`, `D`, `I`, deposit equality, lot alignment, and caps. `clearV3` derives internal `K` strictly inside the adapter, replaces commitments with `I`, recomputes `settlementLeaf` and `settlementRoot` under `I`, runs `audit.ts`, and reconciles all rows on local `BlindCurveSettlementVerifier.settle` whenever `B > 0`.

### A2 · Interactive Browser ZK + EVM 1-Bit Tamper Verifier
- `web/src/workers/admission.worker.ts` shares browser-pure `core/verification/bidV3.ts` (`crypto.getRandomValues` CSPRNG only; zero Node `crypto`/`Buffer`, zero `solc`, zero fixed seeds).
- Runs an isolated 3-wallet synthetic policy (`4STOCK` Standard `0.20 BNB` / Restricted `0.12 BNB`, `MEME` `0.50 BNB`; `L = 0.001 BNB`) cleanly separated from the v1 52nd-wallet simulator.
- Probes EthereumJS Cancun BN254 `ECADD (0x06)` / `ECMUL (0x07)` valid & invalid vectors at runtime, replays **only public calldata** through both TypeScript `verifyBidV3` and `evm.runCode({ isStatic: true })`, flips 1 bit on `proof[0].z0` to prove live rejection (`TS: false, EVM: false`), and exports public-only `BlindCurve/PublicBidV3/1` JSON replayable via:
  ```bash
  node core/verification/replayV3.mjs <exported-public-bid-v3.json>
  ```

### A3 · OpenFour Public Aggregate Total Receipt (`BlindCurveTotalV3.sol`)
- Issued **strictly** when `3 <= n <= 64`, all admission proofs pass, every frozen ticket opens and fills 100%, principal refunds `= 0`, forfeits `= 0`, and `B = Σ a_i`. Any partial fill, price rejection, dust, or unrevealed ticket marks the total proof inapplicable.
- Proves `z·H = A + e·Y` where `Y = Σ C_i - B·G` and `e = Htag("Total", P, R, n, routeDigest, Y, A) mod q` without trusting `Y` or `e` from caller inputs.
- Preserves existing `BlindCurveHook.preview` ABI (`0xebad61de`) untouched; `P`, `R`, and total proof attach as companion data for the proposed local OpenFour 6-module adapter.
- Independently verify all 102 admissions + both total receipts offline:
  ```bash
  node core/verification/receiptV3.mjs verify
  ```

---

## Local Verification & Quickstart (`₩0`, Zero RPC)

**Prerequisites:** Node.js `>= 22.18` (verified on Node `24.18.0`) and `npm`.

```bash
# 1. Cryptographic core (v1 + v2 + v3): 53/53 tests + deterministic exports + release lock
cd core
npx tsc --noEmit
npm run build
npm test
npm run verify
node verification/buildV3.mjs --check
node verification/receiptV3.mjs verify
node scripts/check-release.mjs

# 2. Web studio: 40/40 tests + production bundle (base: './') + live Chrome 3-tier E2E
cd ../web
npx tsc --noEmit
npm test
npm run build
node scripts/e2e-3tier.mjs
```

---

## Scope & Limitations

In full compliance with the Four.meme track disclosure rules, simulated and non-production boundaries are explicitly stated below:

1. **Offline Synthetic Simulation & Local EVM Gas Only:** All replays and Solidity executions run locally on deterministic synthetic fixtures scoped to BSC Chain ID `56` using EthereumJS `10.1.3` (Cancun hardfork, warm `0x06`/`0x07` precompiles). No live mainnet/testnet RPC, real BNB/token transfer, transaction base gas, calldata gas, protocol fees, or KYC decisioning is executed.
2. **Public Inputs & Synthetic Fixture Secrecy:** Public admission inputs include wallet address, tier cap, and Merkle path. Deterministic synthetic replay seeds and salts live in public fixture code (`core/src/replay.ts`, `core/verification/admission.mjs`, `core/verification/clearV3.mjs`, and `core/verification/receiptV3.mjs`) rather than inside exported public JSON files (`clearing_proof.json`, `evm_zk_proof.json`, and `receipt_v3.json` contain zero raw seeds/salts, blinds, or private openings); because the fixture code is public for byte-for-byte reproducibility, synthetic fixtures provide no operational secrecy (the interactive prover defaults to fresh `crypto.getRandomValues` entropy).
3. **Proposed Local OpenFour Adapter:** `BlindCurveHook.sol`, `BlindCurveSettlementVerifier.sol`, `BlindCurveBidProof.sol`, `BlindCurveAdmissionV3.sol`, and `BlindCurveTotalV3.sol` compile cleanly with `solc 0.8.30` (Cancun, optimizer 200) and execute on local EthereumJS EVM with synthetic module addresses and no custody. Official OpenFour Hub ABI tuples, selectors, call permissions, fees, and migration contracts must be verified against a pinned official deployment prior to on-chain integration.
4. **Operator Trust Boundary & Unaudited Experimental Cryptography:** During reveal and clearing, the launchpad operator sees plaintext bids, salts, and price limits and is trusted for liveness, censorship resistance, completeness, and symmetric view-key custody. External authentication, private transport, and escrow custody are assumed outside this repository. BN254 v2/v3 range and aggregate total proofs are unaudited experimental cryptography.
5. **What the Total Proof Does and Does Not Prove:** `BlindCurveTotalV3` proves only that the sum of committed amounts in the frozen roster equals collected `B` under 100% full-fill (`0` refunds, `0` forfeits). It does not prove individual limit-price satisfaction, on-chain transfers, or off-roster omission; knowing `B` and `n - 1` individual amounts reveals the remaining participant's amount.
6. **Ordering MEV vs Regular Post-Batch PnL:** `0.00 BNB` measures strictly within-batch ordering advantage on the synthetic batch (`max(0, first_exit_net - last_exit_net)`). Regular post-batch exit PnL (`~0.160 BNB` 4STOCK / `~0.612 BNB` Meme) remains separate and unaffected by bid ordering.

---

## License

Released under the [MIT License](./LICENSE) (`2026 BlindCurve Contributors`).
