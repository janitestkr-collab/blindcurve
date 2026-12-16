# BlindCurve — Design System & Architecture Contract

## 1. Visual Philosophy & Aesthetic Anchor
- **Design lineage**: Apple Pro (precision daylight canvas, quiet glass hierarchy) × Stripe (tabular financial clarity, whisper hairlines) × Robinhood Legend (immediate curve legibility and interactive market feedback).
- **Theme mode**: Daylight clinical precision (`#F5F5F7` canvas, elevated `#FCFCFD` surfaces, `#1D1D1F` primary ink, `#58585E` secondary ink).
- **Color silence**: Monochrome daylight architecture with **one** primary action hue (Action Blue `#0071E3`) and two semantic data hues reserved strictly for curve/audit comparison:
  - **Crimson** (`#D92D20`) — Public Mempool Sniper Attack ordering MEV & retail price premium.
  - **Emerald** (`#0F8A4B`) — BlindCurve Uniform Sealed Clearing, 0.00 BNB ordering MEV, and 100.000% reserve conservation.
  - **Amber** (`#B45309`) — Launchpad Operator trust boundary & cap-breach warning state.
- **Zero AI Slop guarantees**:
  - Every color, spacing step, radius, and font family is tokenized in `:root` (no literal colors or raw padding/margin/gap values outside `:root`).
  - No em-dashes, no buzzwords, no tracked uppercase eyebrows, no card-inside-card nesting, no middle-dot meta chains, no arrows glued to button text, no decorative status dots.
  - Every animation uses `transform` / `opacity` / SVG stroke transitions only, paired with `@media (prefers-reduced-motion: reduce)` fallbacks.

## 2. Typography & Hierarchy
- **Display**: `Plus Jakarta Sans` (tight negative tracking `-0.025em`, `text-wrap: balance`, `overflow-wrap: break-word; min-width: 0`).
- **Body & UI labels**: `DM Sans` (15–16px base, sentence case, untracked).
- **Financial numerals & cryptographic hashes**: `JetBrains Mono` / `font-variant-numeric: tabular-nums` restricted strictly to prices, BNB amounts, calldata, digests, and commitment hashes (never generic UI labels).

## 3. Spatial Architecture (1:1 Stage 2.5 Mockup Alignment)
1. **Top Navigation Bar (`height: 64px`, sticky)**:
   - Left: Custom SVG BlindCurve shield-curve mark + `BlindCurve` wordmark.
   - Center: 3-way segmented pill switcher (`4STOCK Sealed Launch` | `Meme Batch Curve` | `OpenFour 6-Module`).
   - Right: Quiet `Audit Proof` trigger button + single primary Action Blue CTA (`Simulate Sniper Attack` with separate chevron icon).
2. **Hero Asymmetric Split (70% / 30%, max-width `1320px` centered)**:
   - **Left 70% Column**:
     - Interactive SVG Bonding Curve card (`Bonding Curve Performance`) with crimson dashed Public Mempool Sniper Attack trajectory vs smooth emerald solid BlindCurve Uniform Clearing curve, animated attack replay, and `Shuffle Order` (3-permutation, 0 wei invariance check).
     - Interactive OpenFour 6-Module Pipeline Strip (`Token` → `Vault` → `Curve (SealedCurve)` → `Trade` → `Migration` → `CustomData`). Selecting Tab 3 (`OpenFour 6-Module`) or clicking any module expands the inline `BlindCurveHook.sol` ABI & routing digest inspector without nesting cards.
     - 3-Column Visibility Boundary Bar (`Private: Bid Size & Wallet`, `Publicly Verifiable: Total Supply & Clearing Price`, `Selective View-Key: Cap Compliance`).
   - **Right 30% Floating Inspector**:
     - Live SSOT-derived metrics (`Clearing Price`, `Sniper MEV Extracted`, `Sealed Bids`, `Cap Compliance`).
     - Interactive `Submit Sealed Bid` panel (BNB input, quick `Test Cap Breach` helper, live browser Solidity-compatible Keccak-256 commitment hash, cap compliance verification, real BigInt constant-product clearing delta, and `Reset`).
     - Collapsed `<details>` disclosure (`Threat Model & Simulated Scope`) honestly stating offline synthetic BSC Chain ID 56 fixtures and uncompiled reference Solidity.
3. **Audit Proof Native `<dialog>` (1:1 `stage25-blindcurve-s2-audit.jpg`)**:
   - Native modal `<dialog closedby="any">` opened via `showModal()` with scroll-chaining prevention (`overscroll-behavior: contain` on `dialog:modal` and `overflow: hidden; overscroll-behavior: contain` on `dialog::backdrop`) and light-dismiss fallback for browsers lacking `closedBy`.
   - 4 verification status pills gated strictly on `shaStatus === 'verified'` and zero-throw schema validation.
   - 4-row Actor Visibility Matrix + interactive **Compliance View-Key selective decrypt toggle** revealing/masking synthetic audited wallet cap compliance records.
   - Public Mempool vs BlindCurve Replay Apple-Health horizontal bars (`scaleX` animated).
   - Footer scope disclosure + `Export Audit MD` and `Export Proof JSON` buttons strictly disabled until `shaStatus === 'verified'`.

## 4. Verification & Audit Hygiene Contract
- **SSOT Integrity**: Verbatim copy of `core/exports/clearing_proof.json` verified at runtime against expected SHA-256 `6d66f3c4d87df633623244621c8ef38547f45e992372060fb19d7a1f612841b9` using a monotonic async sequence guard (zero stale overwrite race).
- **Zero-Throw Schema Validation**: Strict runtime parser rejecting malformed JSON, missing fields, non-BigInt numeric strings, or invalid hex without unsafe `String()` coercion.
- **Honest Clipboard & Downloads**: Real Blob downloads for `.md` and `.json` exports; clipboard copy only confirms success when `navigator.clipboard.writeText` or `execCommand('copy')` actually resolves true.
- **Portable Asset Paths**: `base: "./"` in `vite.config.ts`.
