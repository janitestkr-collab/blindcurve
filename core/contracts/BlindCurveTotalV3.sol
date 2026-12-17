// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "./BlindCurveAdmissionV3.sol";

/// Public aggregate total receipt verifier for 100% full-fill v3 batches (3 <= n <= 64).
/// Proves sum(C_i) - B*G = s*H bound to pinned (P, R, n) and OpenFour 6-module routeDigest.
/// Proposed local adapter — does not alter existing BlindCurveHook.preview ABI.
contract BlindCurveTotalV3 is BlindCurveAdmissionV3 {
    uint256 public constant MIN_PARTICIPANTS = 3;
    uint256 public constant MAX_PARTICIPANTS = 64;

    struct Modules {
        address token;
        address vault;
        address curve;
        address trade;
        address migration;
        address customData;
    }

    struct Batch {
        bytes32 launchId;
        uint256 epoch;
        bytes32 eligibilityRoot;
        bytes32 settlementRoot;
        uint256 collectedWei;
        uint256 tokensOut;
        bool migrate;
    }

    struct Pinned {
        bytes32 policyHash;
        bytes32 ticketRoot;
        uint256 ticketCount;
    }

    struct TotalProof {
        Point A;
        uint256 z;
    }

    function modulesHash(Modules calldata m) public pure returns (bytes32) {
        if (
            m.token == address(0) ||
            m.vault == address(0) ||
            m.curve == address(0) ||
            m.trade == address(0) ||
            m.migration == address(0) ||
            m.customData == address(0)
        ) {
            return bytes32(0);
        }
        return keccak256(
            abi.encode(m.token, m.vault, m.curve, m.trade, m.migration, m.customData)
        );
    }

    function computeRouteDigest(Modules calldata m, Batch calldata b)
        public
        pure
        returns (bytes32)
    {
        require(modulesHash(m) != bytes32(0), "module");
        require(b.collectedWei > 0 && b.tokensOut > 0, "empty");
        require(b.eligibilityRoot != bytes32(0) && b.settlementRoot != bytes32(0), "root");
        return keccak256(abi.encode(CHAIN_ID, m, b));
    }

    // Two-limb 512-bit exact floor check identical to BlindCurveSettlementVerifier.
    function _product(uint256 a, uint256 b) private pure returns (uint256 high, uint256 low) {
        unchecked {
            low = a * b;
            uint256 residue = mulmod(a, b, type(uint256).max);
            high = residue - low - (residue < low ? 1 : 0);
        }
    }

    function _validFloorQuote(uint256 x, uint256 y, uint256 paid, uint256 tokens)
        private
        pure
        returns (bool)
    {
        if (paid == 0 || tokens == 0 || tokens >= y) return false;
        if (x > type(uint256).max - paid) return false;
        uint256 divisor = x + paid;
        (uint256 hi, uint256 lo) = _product(y, paid);
        (uint256 qhi, uint256 qlo) = _product(tokens, divisor);
        if (hi != qhi + (lo < qlo ? 1 : 0)) return false;
        uint256 rem;
        unchecked {
            rem = lo - qlo;
        }
        return rem < divisor;
    }

    function _ticketMerkleRoot(bytes32[] memory leaves) private pure returns (bytes32, bool) {
        uint256 n = leaves.length;
        if (n == 0) return (bytes32(0), false);
        // Insertion sort ascending to match canonical sorted Merkle tree.
        for (uint256 i = 1; i < n; ++i) {
            bytes32 key = leaves[i];
            uint256 j = i;
            while (j > 0 && leaves[j - 1] > key) {
                leaves[j] = leaves[j - 1];
                --j;
            }
            leaves[j] = key;
        }
        for (uint256 i = 1; i < n; ++i) {
            if (leaves[i] == leaves[i - 1]) return (bytes32(0), false);
        }
        uint256 len = n;
        while (len > 1) {
            uint256 nextLen = (len + 1) / 2;
            for (uint256 i; i < nextLen; ++i) {
                uint256 leftIdx = i * 2;
                if (leftIdx + 1 == len) {
                    leaves[i] = leaves[leftIdx];
                } else {
                    bytes32 a = leaves[leftIdx];
                    bytes32 b = leaves[leftIdx + 1];
                    leaves[i] = a < b
                        ? keccak256(abi.encode(a, b))
                        : keccak256(abi.encode(b, a));
                }
            }
            len = nextLen;
        }
        return (leaves[0], true);
    }

    function _aggregateTickets(
        bytes32 expectedPolicyHash,
        uint256 launchCapWei,
        Statement[] calldata tickets
    ) private view returns (bool ok, bytes32 computedR, Point memory sumC, uint256 capSum) {
        uint256 n = tickets.length;
        bytes32[] memory leaves = new bytes32[](n);
        address prevBidder;

        for (uint256 i; i < n; ++i) {
            Statement calldata s = tickets[i];
            if (s.bidder <= prevBidder || s.policyHash != expectedPolicyHash) {
                return (false, bytes32(0), Point(0, 0), 0);
            }
            prevBidder = s.bidder;
            if (!_isValidNonZeroPoint(s.amount)) return (false, bytes32(0), Point(0, 0), 0);
            uint256 effCap = s.capWei < launchCapWei ? s.capWei : launchCapWei;
            if (effCap == 0 || effCap > type(uint64).max) {
                return (false, bytes32(0), Point(0, 0), 0);
            }
            capSum += effCap;

            bytes32 id = bidId(s);
            leaves[i] = ticketLeaf(expectedPolicyHash, s.bidder, id);
            sumC = i == 0 ? s.amount : _add(sumC, s.amount);
        }

        bool treeOk;
        (computedR, treeOk) = _ticketMerkleRoot(leaves);
        if (!treeOk) return (false, bytes32(0), Point(0, 0), 0);
        return (true, computedR, sumC, capSum);
    }

    function _verifySchnorrTotal(
        Pinned calldata pinned,
        bytes32 routeDigest,
        Point memory sumC,
        uint256 collectedWei,
        TotalProof calldata proof
    ) private view returns (bool) {
        if (!_isValidNonZeroPoint(proof.A) || proof.z == 0 || proof.z >= Q) {
            return false;
        }
        // Y = sum(C_i) - B*G = sum(C_i) + B*(-G)
        Point memory Y = _add(sumC, _mul(Point(1, FP - 2), collectedWei));
        if (!_isValidNonZeroPoint(Y)) return false;

        bytes32 challengeHash = keccak256(
            abi.encode(
                keccak256("BlindCurve.Total.v3"),
                pinned.policyHash,
                pinned.ticketRoot,
                pinned.ticketCount,
                routeDigest,
                Y.x,
                Y.y,
                proof.A.x,
                proof.A.y
            )
        );
        uint256 e = uint256(challengeHash) % Q;
        Point memory lhs = _mul(_h(), proof.z);
        Point memory rhs = e == 0 ? proof.A : _add(proof.A, _mul(Y, e));
        return lhs.x == rhs.x && lhs.y == rhs.y;
    }

    function _validBatchEconomics(Policy calldata policy, Batch calldata b, uint256 capSum)
        private
        pure
        returns (bool)
    {
        uint256 remaining = policy.threshold - policy.raised;
        uint256 maxB = remaining < capSum ? remaining : capSum;
        if (b.collectedWei == 0 || b.collectedWei > maxB || b.collectedWei >= Q) {
            return false;
        }
        if (!_validFloorQuote(policy.x, policy.y, b.collectedWei, b.tokensOut)) {
            return false;
        }
        return b.migrate == (policy.raised + b.collectedWei == policy.threshold);
    }

    /// Recomputes P, R, sum(C_i), B bounds, exact curve quote, migration boundary,
    /// OpenFour 6-module routeDigest, Y = sum(C_i) - B*G, e, and z*H == A + e*Y.
    /// Never trusts Y or e as caller inputs.
    function verifyTotal(
        Pinned calldata pinned,
        Policy calldata policy,
        Modules calldata m,
        Batch calldata b,
        Statement[] calldata tickets,
        TotalProof calldata proof
    ) public view returns (bool ok, bytes32 routeDigest) {
        if (!_validPolicy(policy) || policyHash(policy) != pinned.policyHash) {
            return (false, bytes32(0));
        }
        if (modulesHash(m) != policy.modulesHash) return (false, bytes32(0));

        if (
            tickets.length != pinned.ticketCount ||
            tickets.length < MIN_PARTICIPANTS ||
            tickets.length > MAX_PARTICIPANTS
        ) {
            return (false, bytes32(0));
        }
        if (
            b.launchId != policy.launchId ||
            b.epoch != policy.epoch ||
            b.eligibilityRoot != policy.root ||
            b.settlementRoot == bytes32(0)
        ) {
            return (false, bytes32(0));
        }

        Point memory sumC;
        {
            (bool aggOk, bytes32 computedR, Point memory aggC, uint256 capSum) =
                _aggregateTickets(pinned.policyHash, policy.launchCapWei, tickets);
            if (!aggOk || computedR != pinned.ticketRoot) return (false, bytes32(0));
            if (!_validBatchEconomics(policy, b, capSum)) return (false, bytes32(0));
            sumC = aggC;
        }

        routeDigest = keccak256(abi.encode(CHAIN_ID, m, b));
        ok = _verifySchnorrTotal(pinned, routeDigest, sumC, b.collectedWei, proof);
        if (!ok) routeDigest = bytes32(0);
    }
}
