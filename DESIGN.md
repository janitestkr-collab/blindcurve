# BlindCurve — Design System & Architecture Contract

## 1. Visual Philosophy & Identity
- **Theme mode**: Warm alabaster ivory editorial workbench (`#FAF8F3` canvas, pure white `#FFFFFF` sheets, `1px` warm stone `#E6E0D4` hairlines, deep warm charcoal `#181613` primary ink, muted taupe `#625B50` secondary ink).
- **Color silence**: Warm monochrome paper hierarchy with **one** brand accent hue (amber-gold `#B45309`, dark charcoal `#181613` secondary topbar action) and two restrained semantic hues reserved strictly for cryptographic & market verification:
  - **Muted Crimson** (`#B91C1C`) — Public mempool sniper premium wedge & 1-bit proof tamper rejection.
  - **Restrained Emerald** (`#15803D`) — Verified BN254 / EVM `true`, `Valid` commitment status, and 100.000% reserve conservation.
- **Brand mark**: Geometric dual-arc / sealed-curve monogram inside a `#181613` charcoal square with amber-gold stroke (no shield iconography, no blue accents).
- **UI craft guarantees**:
  - Every color, spacing step, radius, and font family is tokenized in `:root` (no literal colors or raw padding/margin/gap values outside `:root`).
  - No em-dashes, no buzzwords, no tracked uppercase eyebrows, no card-inside-card nesting, no decorative status dots.
  - Every animation uses `transform` / `opacity` only, paired with `@media (prefers-reduced-motion: reduce)` fallbacks.

## 2. Typography & Hierarchy
- **Hero Display (`h1`)**: Refined editorial serif (`'Newsreader', Georgia, 'Times New Roman', serif` with instant zero-blocking Georgia rendering, `text-wrap: balance`, `overflow-wrap: break-word; min-width: 0`).
- **Card Titles & Body UI**: Clean humanist sans (`'DM Sans', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif`).
- **Financial Numerals, Gas & Cryptographic Digests**: Tabular monospace (`'JetBrains Mono', ui-monospace, SFMono-Regular, Consolas, monospace` + `font-variant-numeric: tabular-nums`) restricted strictly to KPIs, gas readouts, prices, calldata, and hashes.

## 3. Spatial Architecture (Above-the-Fold 1440×900 Workbench)
1. **Editorial Top Bar (`height: 64px`, sticky, `1px` warm hairline)**:
   - Left: Charcoal-square dual-arc monogram + `BlindCurve` wordmark.
   - Center: 3 underline tabs (`4STOCK Launch` | `Meme Batch` | `OpenFour 6-Module`) with `2px` amber-gold active underline.
   - Right: Quiet `Audit Proof` trigger + dark charcoal `Replay Sniper` button.
2. **Compact Editorial Hero & 4 Horizontal KPIs**:
   - `h1`: `"Sealed-Bid Clearing, Zero Ordering MEV"`
   - 4 quiet horizontal tabular KPI figures separated by vertical hairlines (`0.00 BNB` Within-batch MEV, `+0.356 BNB` / `+1.420 BNB` Public sniper extracted, `0.31153 BNB` / `0.04716 BNB` Uniform clearing / 1M, `51 / 51` Sealed bids verified).
3. **Balanced 2-Column Main Workbench (`58% / 42%`, immediately visible above the fold at `1440×900`)**:
   - **Left (`58%`) — `BondingCurveChart`**: Exact stepped public bonding curve (3-bot jump + 48 ascending retail bids computed directly from `clearingProof.json` constant-product math) with softly shaded crimson retail sniper premium wedge (`+4.51%` 4STOCK / `+8.13%` Meme) vs. crisp amber-gold dashed uniform clearing line & cumulative sealed demand curve + interactive `Shuffle 3 Permutations (0.00% drift)` check.
   - **Right (`42%`) — `BidVerifier` (Promoted Above the Fold)**: Live browser Web Worker BN254 hidden-bid prover & EthereumJS Cancun EVM (`0x06`/`0x07`) verifier with amber-gold `Generate & Verify Proof` CTA, crisp outline `Flip 1 Bit & Re-Verify` button, compact bid amount / tier-cap control, 4 horizontal verification readout rows (`Commitment C = aG + rH`, `TypeScript Verifier`, `EVM Precompile (0x06/0x07)`, `1-Bit Tamper Test`), and public-only JSON export.
4. **Below-the-Fold OpenFour Adapter, Visibility Bar & Launch Inspector (`58% / 42%`)**:
   - **Left**: Interactive OpenFour 6-module pipeline (`Token`, `Vault`, `Curve (SealedCurve)`, `Trade`, `Migration`, `CustomData`) with `BlindCurveHook.sol` ABI inspector, `BlindCurveTotalV3.sol` public aggregate total receipt verification, and 3-column confidentiality boundary bar.
   - **Right**: `LaunchInspector` local 52nd-wallet sealed bid simulator with cap-breach test, exact Hamilton allocation preview, and collapsed `Threat Model & Simulated Scope` disclosure.
5. **Audit Proof Native `<dialog>`**:
   - Native modal `<dialog closedby="any">` opened via `showModal()` with scroll-chaining prevention and light-dismiss fallback.
   - Verification pills gated strictly on `shaStatus === 'verified'`, separated v1/v2/v3 evidence table, 4-row actor visibility matrix, synthetic sample preview toggle, horizontal comparison bars, and guarded Markdown/JSON downloads.

## 4. Verification & Audit Hygiene Contract
- **Proof Bundle Integrity**: Verbatim copy of `core/exports/clearing_proof.json` verified at runtime against SHA-256 `6d66f3c4d87df633623244621c8ef38547f45e992372060fb19d7a1f612841b9` using a monotonic async sequence guard (zero stale overwrite race).
- **Zero-Throw Schema Validation**: Strict runtime parser rejecting malformed JSON, missing fields, non-BigInt numeric strings, or invalid hex without unsafe coercion.
- **Portable Asset Paths**: `base: "./"` in `vite.config.ts`.
