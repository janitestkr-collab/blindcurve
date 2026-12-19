import type { Run } from './launch'

export const boundaries = {
  token: ['Token', 'm.token · b.tokensOut', 'Public', 'The preview binds aggregate token atoms. Distribution stays outside the hook.'],
  vault: ['Vault', 'm.vault · b.collectedWei', 'Private → Public', 'Keep wallet budgets and refunds local. Only the net amount enters the batch.'],
  curve: ['Curve', 'm.curve · b.collectedWei → b.tokensOut', 'Public', 'Quote once against the virtual reserves. The routing digest alone does not validate the price.'],
  trade: ['Trade', 'm.trade · b.epoch · b.settlementRoot', 'Private → Public', 'Replace arrival order with one settlement root. The caller supplies the epoch and roots.'],
  migration: ['Migration', 'm.migration · b.migrate', 'Public', 'The caller decides migration before preview. No liquidity moves here.'],
  customData: ['CustomData', 'm.customData · b.eligibilityRoot · b.settlementRoot', 'Verified Proof · replay only', 'The separate v3 verifier binds a frozen ticket root and policy to the route. Custom previews exclude single-bid admission proofs.'],
} as const
export type ModuleKey = keyof typeof boundaries

export function snippets(run: Run, key: ModuleKey) {
  const [name, boundary, visibility] = boundaries[key]
  const { ticker, supply, floor, capBps, seconds, sealed } = run
  const json = JSON.stringify({
    mode: 'Custom Simulation', proof: null, chainId: 56,
    module: name, boundary, visibility, ticker, supply: String(supply),
    floorWeiPerMillion: String(floor), walletCapBps: run.v3 ? null : Number(capBps),
    admission: run.v3 ? 'v3 tier caps · reject excess' : 'Refund excess', windowSeconds: Number(seconds),
    activeBids: sealed.fills.length, collectedWei: String(sealed.paid), tokensOutAtoms: String(sealed.tokens),
  }, null, 2)
  const sol = `// SPDX-License-Identifier: MIT
// Custom Simulation · ${name} · ${boundary}
// Local route preview only. No proof, transfers or live addresses.
pragma solidity ^0.8.20;
import "./BlindCurveHook.sol";
import "./BlindCurveTotalV3.sol";

contract Custom${name}Preview {
    bytes32 public constant LAUNCH = keccak256(
        "Custom Simulation|${ticker}|${supply}|${floor}|${run.v3 ? "v3" : capBps}|${seconds}"
    ); // ticker | supply | floor wei/1M | cap bps | seconds
    function inspect(
        IBlindCurveHook hook, BlindCurveTotalV3 total,
        IBlindCurveHook.Modules calldata m,
        uint256 epoch, bytes32 eligibility, bytes32 settlement, bool migrate
    ) external view returns (address selected, bytes32 digest) {
        IBlindCurveHook.Batch memory b = IBlindCurveHook.Batch(
            LAUNCH, epoch, eligibility, settlement,
            ${sealed.paid}, ${sealed.tokens}, migrate
        );
        digest = hook.preview(m, b);
        // Check routing parity only. verifyTotal requires separate full-fill evidence.
        require(digest == total.computeRouteDigest(
            BlindCurveTotalV3.Modules(m.token, m.vault, m.curve, m.trade, m.migration, m.customData),
            BlindCurveTotalV3.Batch(b.launchId, b.epoch, b.eligibilityRoot,
                b.settlementRoot, b.collectedWei, b.tokensOut, b.migrate)
        ), "route mismatch");
        selected = m.${key};
    }
}
`
  return { json, sol }
}
