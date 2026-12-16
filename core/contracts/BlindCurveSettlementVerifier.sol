// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "./BlindCurveHook.sol";

/// Local reconciliation of a nonempty receipt against a privately supplied roster.
/// No funds or persistent state. The operator must independently pin the inputs.
contract BlindCurveSettlementVerifier is BlindCurveHook {
    struct Pool { uint256 x; uint256 y; uint256 raised; uint256 threshold; }
    struct Ledger {
        uint256 capWei;
        uint256 bondWei;
        uint256 escrow;
        uint256 returned;
        uint256 forfeitedWei;
    }
    struct Row {
        address bidder;
        uint256 capWei;
        uint256 depositWei;
        bytes32 commitment;
        bool revealed;
        uint256 amountWei;
        uint256 tokenAtoms;
        uint256 refundWei;
        bytes32 saltHash;
        bytes32[] eligibilityPath;
        bytes32[] settlementPath;
    }
    struct Totals {
        uint256 paid;
        uint256 tokens;
        uint256 escrow;
        uint256 returned;
        uint256 forfeited;
    }

    // Recover both limbs of a*b from its residues modulo 2^256 and 2^256-1.
    function _product(uint256 a, uint256 b) private pure returns (uint256 high, uint256 low) {
        unchecked {
            low = a * b;
            uint256 residue = mulmod(a, b, type(uint256).max);
            high = residue - low - (residue < low ? 1 : 0);
        }
    }

    // Exact floor, including cases where either intermediate product overflows uint256.
    function _floorRemainder(uint256 a, uint256 b, uint256 q, uint256 divisor)
        private pure returns (uint256 remainder)
    {
        (uint256 hi, uint256 lo) = _product(a, b);
        (uint256 qhi, uint256 qlo) = _product(q, divisor);
        require(hi == qhi + (lo < qlo ? 1 : 0), "product");
        unchecked { remainder = lo - qlo; }
        require(remainder < divisor, "rounding");
    }

    function quote(Pool calldata p, uint256 paid, uint256 tokens)
        public pure returns (Pool memory next, uint256 rounding)
    {
        require(p.x > p.raised && p.raised < p.threshold && paid > 0 &&
            paid <= p.threshold - p.raised && tokens > 0 && tokens < p.y, "pool");
        next = Pool(p.x + paid, p.y - tokens, p.raised + paid, p.threshold);
        // y*paid - tokens*(x+paid) = next.x*next.y - x*y.
        rounding = _floorRemainder(p.y, paid, tokens, next.x);
    }

    function _verifyRow(Batch calldata b, Ledger calldata l, Row calldata r) private pure {
        require(eligible(b.eligibilityRoot, b.launchId, b.epoch, r.bidder,
            r.capWei, r.eligibilityPath), "membership");
        require(r.depositWei > 0 && r.amountWei + r.refundWei == r.depositWei &&
            r.amountWei <= r.capWei && r.amountWei <= l.capWei, "budget");
        require((r.amountWei == 0) == (r.tokenAtoms == 0), "dust");
        if (!r.revealed) {
            require(r.amountWei == 0 && r.saltHash == 0 && r.settlementPath.length == 0, "missing");
            return;
        }
        bytes32 leaf = keccak256(abi.encode(keccak256("BlindCurve.Settlement.v1"),
            CHAIN_ID, b.launchId, b.epoch, r.commitment, r.bidder, r.amountWei, r.tokenAtoms, r.saltHash));
        require(_included(b.settlementRoot, leaf, r.settlementPath), "settlement leaf");
        // A largest-remainder allocation is the floor or, for a nonzero residue, floor+1.
        (uint256 hi, uint256 lo) = _product(r.amountWei, b.tokensOut);
        (uint256 actualHi, uint256 actualLo) = _product(r.tokenAtoms, b.collectedWei);
        bool ceiling = actualHi > hi || (actualHi == hi && actualLo > lo);
        uint256 rem = _floorRemainder(r.amountWei, b.tokensOut,
            ceiling ? r.tokenAtoms - 1 : r.tokenAtoms, b.collectedWei);
        require(!ceiling || rem != 0, "extra atom");
    }

    function settle(Pool calldata p, Batch calldata b, Ledger calldata l, Row[] calldata rows)
        external pure returns (Pool memory next, uint256 rounding, Totals memory sums)
    {
        (next, rounding) = quote(p, b.collectedWei, b.tokensOut);
        require(b.migrate == (next.raised == p.threshold) && l.bondWei > 0, "policy");
        address previous;
        for (uint256 i; i < rows.length; ++i) {
            Row calldata r = rows[i];
            require(r.bidder > previous, "wallet order");
            previous = r.bidder;
            _verifyRow(b, l, r);
            sums.paid += r.amountWei;
            sums.tokens += r.tokenAtoms;
            sums.escrow += r.depositWei + l.bondWei;
            sums.returned += r.refundWei + (r.revealed ? l.bondWei : 0);
            if (!r.revealed) sums.forfeited += l.bondWei;
        }
        require(sums.tokens == b.tokensOut && sums.paid == b.collectedWei, "fills");
        require(sums.escrow == l.escrow && sums.returned == l.returned &&
            sums.forfeited == l.forfeitedWei &&
            l.escrow == l.returned + l.forfeitedWei + b.collectedWei, "escrow");
    }
}
