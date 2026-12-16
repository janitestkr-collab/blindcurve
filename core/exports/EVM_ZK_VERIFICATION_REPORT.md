# BlindCurve | Local bytecode and private bid verification

Both 51-wallet receipts match the compiled Solidity outputs byte for byte. Two separate admission proofs demonstrate hidden bid amounts, one for the first eligible wallet in each scenario. All data is synthetic.

The original [clearing proof](clearing_proof.json) remains pinned to SHA-256 `6d66f3c4d87df633623244621c8ef38547f45e992372060fb19d7a1f612841b9`. The [original threat model](THREAT_MODEL_REPORT.md) describes the v1 JavaScript replay. This companion records the additional local verification in [evm_zk_proof.json](evm_zk_proof.json).

## What ran

| Local execution | 4STOCK | MEME |
|---|---:|---:|
| Seven-word bids matched against viem and EVM | 51/51 | 51/51 |
| Eligibility and settlement paths checked | 51 + 51 | 51 + 51 |
| Commitment gas | 874 | 874 |
| First wallet eligibility gas | 2,920 | 2,910 |
| Six-module preview gas | 3,082 | 3,082 |
| Settlement gas, 51 rows | 451,185 | 451,531 |
| Hidden bid verification gas | 310,239 | 396,251 |
| Public proof call bytes, including policy and path | 1,988 | 2,372 |
| Reference proof generation, ms | 393.34 | 142.47 |
| Reference TypeScript verification, ms | 124.67 | 131.64 |
| Reference local EVM verification, ms | 890.33 | 429.80 |

Solidity `0.8.30+commit.73712a01.Emscripten.clang` compiled all three contracts with zero diagnostics, Cancun target and 200 optimizer runs. EthereumJS EVM 10.1.3 executed creation code, compared the returned runtime with the compiler output, then ran static calls against those bytes. The JSON records SHA-256 of the binary creation and runtime code. Gas measures interpreter execution with warm ECADD and ECMUL addresses. It excludes transaction base cost, calldata charges, deployment and network fees. Chain ID 56 is a local domain setting. No RPC or live deployment was used.

### Commitments and receipts

1. For every order, viem 2.58.13, the original TypeScript encoder and Solidity agree on the 224-byte static layout and Ethereum Keccak digest. The tests compare the seven words and commitment calldata on the client, then check the digest returned by the EVM.
2. Both proposed OpenFour previews use selector `0xebad61de`. The tests compare all six module addresses, both tuple encodings, complete calldata and returned route digest with the pinned fixtures. The addresses and ABI are illustrative. No official Hub compatibility or execution is implied.
3. The settlement verifier checks ascending unique wallets, both sorted-pair Merkle paths, per-wallet and launch caps, deposit refunds, missing-reveal bonds, token allocation within one atom, migration and aggregate totals. It checks `escrow = returned + forfeited + paid`. The returned pool, product remainder and five totals match the exact ABI words derived from the original file.
4. With initial reserves x and y, paid B and tokens T, the verifier checks `0 ≤ yB − T(x+B) < x+B` with two-limb products. This uniquely selects the floor quote. Tests cover products above 256 bits, ±1 atom, migration bounds and nonzero forfeiture. The off-chain engine still selects active bids, rejects price tiers and resolves largest-remainder ties. The EVM reconciles supplied rows against pinned inputs. It cannot establish external roster completeness or fair ordering by itself.

## Hidden bid statement

The public v2 record binds chain, launch, epoch, eligibility root, wallet, wallet cap, launch cap, lot size, original seven-word digest K and a Pedersen point C in one domain-separated bid ID. The verifier checks a **public** Merkle path for the wallet and cap. It proves knowledge of a hidden amount within both caps. The wallet, policy, cap and path remain visible. The calling application must pin the policy and bid ID, authenticate the bidder and prevent reuse.

- On BN254 G1, G is (1,2). H uses the first canonical x from Ethereum Keccak of `BlindCurve.Pedersen.H.v1.` followed by a decimal counter starting at zero that gives a curve point. Counter 7 succeeds. Choose the even y. The construction assumes the discrete logarithm between G and H is unknown.
- C = amount × G + blind × H. Let L be the public lot size and N = floor(min(wallet cap, launch cap) / L). Both replay samples use L = 10¹⁵ wei because all 102 original budgets use whole units of 0.001 BNB. The proof module defaults to one wei. Boundary tests exercise one-wei increments and tightening a launch limit from 12 to 11 wei. The effective cap must fit uint64. The v1 replay retains its original clipping and refund policy. V2 rejects over-cap bids at admission.
- For the largest power t of two strictly below N, use weights 1, 2, …, t/2 and N − t, scaled by L. N = 1 uses one zero weight. The weights sum to (N − 1)L. The verifier checks C = L × G + Σ Bᵢ. Each Bᵢ hides either zero or its weight wᵢ. The upper bound prevents group-order wraparound.
- Each part is a Schnorr OR proof of knowledge of the log to H of Bᵢ or Bᵢ − wᵢG. Each branch reconstructs A = zH − eY. The sum of the challenges must equal Keccak of the bid ID, index, weight, Bᵢ and both A values modulo the scalar order. Solidity calls the [EIP-196 precompiles](https://eips.ethereum.org/EIPS/eip-196), and the TypeScript verifier uses Noble BN254. EthereumJS also uses Noble internally for precompiles. The verification logic runs separately, with a shared curve library underneath.

**Binding limit.** The Fiat–Shamir transcript binds K as public context. It does not prove a Keccak preimage in zero knowledge. The private opening checks the same bid against both K and C, including a negative test for inconsistent amounts. A consumer must require both checks before clearing. The standalone v1 replay has no v2 admission gate. Never publish the private opening or the settlement call with real bid data.

The matrix covers valid proofs, modified responses, noncanonical challenges, truncation, off-curve input, wrong membership, wallet, epoch, lot, digest, wrong blinding, one wei above cap and changed policy. Malformed points revert in Solidity. Other tested rejections return false. These examples use public deterministic seeds and salts for replay, so the fixtures offer no operational secrecy. The prover defaults to fresh random entropy. This experimental construction has no independent cryptographic audit, side-channel guarantee, custody, KYC or private-transport service.

## Reproduce offline

With Node 22.18+ and the locked development packages installed, run from `core`.

```sh
npx tsc --noEmit
npm run build
npm test
npm run verify
```

The build type-checks the optional proof module separately from the dependency-free v1 runtime. Tests generate fresh deterministic fixture proofs and enforce a 15-second limit per sample for generation plus both verifications. That interval excludes compilation, fixture generation and other tests. The JSON includes complete public verification calldata. It contains no private opening fields.

`npm run export:evm` regenerates only the companion JSON. A frozen [reference measurement](../verification/benchmark.json) is bound to the deterministic evidence digest so wall-clock variation cannot change the output. The current run prints its own timings. Only `npm run measure:evm` intentionally replaces the timing sample and companion JSON. No EVM script writes the original clearing file.
