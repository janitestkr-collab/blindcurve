// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// Unified v3 admission predicate with a single public Pedersen amount commitment C
/// and a price-only limit commitment D bound to policy digest P.
contract BlindCurveAdmissionV3 {
    uint256 public constant CHAIN_ID = 56;
    uint256 internal constant FP =
        21888242871839275222246405745257275088696311157297823662689037894645226208583;
    uint256 internal constant Q =
        21888242871839275222246405745257275088548364400416034343698204186575808495617;

    struct Point {
        uint256 x;
        uint256 y;
    }

    struct Policy {
        bytes32 launchId;
        uint256 epoch;
        bytes32 root;
        uint256 launchCapWei;
        uint256 lotWei;
        uint256 bondWei;
        uint256 x;
        uint256 y;
        uint256 raised;
        uint256 threshold;
        bytes32 modulesHash;
    }

    struct Statement {
        bytes32 policyHash;
        address bidder;
        uint256 capWei;
        Point amount;
        bytes32 limitCommitment;
    }

    struct Part {
        Point bit;
        uint256 e0;
        uint256 z0;
        uint256 e1;
        uint256 z1;
    }

    function _validPolicy(Policy calldata policy) internal pure returns (bool) {
        if (
            policy.launchId == bytes32(0) ||
            policy.root == bytes32(0) ||
            policy.modulesHash == bytes32(0) ||
            policy.launchCapWei == 0 ||
            policy.lotWei == 0 ||
            policy.bondWei == 0 ||
            policy.y == 0 ||
            policy.x <= policy.raised ||
            policy.raised >= policy.threshold
        ) {
            return false;
        }
        return true;
    }

    function policyHash(Policy calldata policy) public pure returns (bytes32) {
        require(_validPolicy(policy), "invalid policy");
        return keccak256(
            abi.encode(
                keccak256("BlindCurve.Policy.v3"),
                CHAIN_ID,
                policy.launchId,
                policy.epoch,
                policy.root,
                policy.launchCapWei,
                policy.lotWei,
                policy.bondWei,
                policy.x,
                policy.y,
                policy.raised,
                policy.threshold,
                policy.modulesHash
            )
        );
    }

    function limitCommitment(
        bytes32 policyDigest,
        address bidder,
        uint256 maxPriceWei,
        bytes32 salt
    ) public pure returns (bytes32) {
        require(bidder != address(0) && maxPriceWei > 0, "invalid limit");
        return keccak256(
            abi.encode(keccak256("BlindCurve.Limit.v3"), policyDigest, bidder, maxPriceWei, salt)
        );
    }

    function bidId(Statement calldata s) public pure returns (bytes32) {
        require(s.bidder != address(0) && _isValidNonZeroPoint(s.amount), "invalid statement");
        return keccak256(
            abi.encode(
                keccak256("BlindCurve.Bid.v3"),
                s.policyHash,
                s.bidder,
                s.capWei,
                s.amount.x,
                s.amount.y,
                s.limitCommitment
            )
        );
    }

    function ticketLeaf(bytes32 policyDigest, address bidder, bytes32 id)
        public
        pure
        returns (bytes32)
    {
        require(bidder != address(0), "zero address");
        return keccak256(abi.encode(keccak256("BlindCurve.Ticket.v3"), policyDigest, bidder, id));
    }

    function eligible(
        bytes32 root,
        bytes32 launchId,
        uint256 epoch,
        address bidder,
        uint256 capWei,
        bytes32[] calldata siblings
    ) public pure returns (bool) {
        if (bidder == address(0) || capWei == 0) return false;
        bytes32 node = keccak256(
            abi.encode(
                keccak256("BlindCurve.Eligibility.v1"),
                CHAIN_ID,
                launchId,
                epoch,
                bidder,
                capWei
            )
        );
        return _included(root, node, siblings);
    }

    function _included(bytes32 root, bytes32 node, bytes32[] calldata siblings)
        internal
        pure
        returns (bool)
    {
        if (siblings.length > 256) return false;
        for (uint256 i; i < siblings.length; ++i) {
            bytes32 other = siblings[i];
            node = node < other
                ? keccak256(abi.encode(node, other))
                : keccak256(abi.encode(other, node));
        }
        return node == root;
    }

    function _isValidNonZeroPoint(Point memory pt) internal pure returns (bool) {
        if (pt.x >= FP || pt.y >= FP || (pt.x == 0 && pt.y == 0)) return false;
        uint256 lhs = mulmod(pt.y, pt.y, FP);
        uint256 rhs = addmod(mulmod(mulmod(pt.x, pt.x, FP), pt.x, FP), 3, FP);
        return lhs == rhs;
    }

    function _h() internal pure returns (Point memory) {
        return Point(
            11113174484792279992983146369585396769414220456882346550895600111866716366282,
            13519355858955710855753029918677967633078925245768244400479829326384494320282
        );
    }

    function _add(Point memory a, Point memory b) internal view returns (Point memory) {
        (bool ok, bytes memory result) = address(6).staticcall(abi.encode(a, b));
        require(ok && result.length == 64, "ECADD");
        return abi.decode(result, (Point));
    }

    function _mul(Point memory a, uint256 n) internal view returns (Point memory) {
        (bool ok, bytes memory result) = address(7).staticcall(abi.encode(a, n));
        require(ok && result.length == 64, "ECMUL");
        return abi.decode(result, (Point));
    }

    function _response(Point memory y, uint256 e, uint256 z) internal view returns (Point memory) {
        Point memory zh = _mul(_h(), z);
        if (e == 0) return zh;
        return _add(zh, _mul(y, Q - e));
    }

    function _validPart(bytes32 id, uint256 i, uint256 weight, Part calldata t)
        internal
        view
        returns (bool)
    {
        if (t.e0 >= Q || t.e1 >= Q || t.z0 >= Q || t.z1 >= Q || !_isValidNonZeroPoint(t.bit)) {
            return false;
        }
        Point memory one =
            weight == 0 ? t.bit : _add(t.bit, _mul(Point(1, FP - 2), weight));
        Point memory a0 = _response(t.bit, t.e0, t.z0);
        Point memory a1 = _response(one, t.e1, t.z1);
        bytes32 hash = keccak256(
            abi.encode(
                keccak256("BlindCurve.Part.v3"),
                id,
                i,
                weight,
                t.bit.x,
                t.bit.y,
                a0.x,
                a0.y,
                a1.x,
                a1.y
            )
        );
        return addmod(t.e0, t.e1, Q) == uint256(hash) % Q;
    }

    /// Public stateless v3 admission verification. Returns false on any policy, Merkle,
    /// point-validity, scalar-range, or Schnorr OR failure.
    function verifyBid(
        bytes32 expectedPolicyHash,
        Policy calldata policy,
        Statement calldata s,
        bytes32[] calldata path,
        Part[] calldata proof
    ) public view returns (bool) {
        if (!_validPolicy(policy)) return false;
        bytes32 computedP = policyHash(policy);
        if (computedP != expectedPolicyHash || s.policyHash != expectedPolicyHash) return false;
        if (!eligible(policy.root, policy.launchId, policy.epoch, s.bidder, s.capWei, path)) {
            return false;
        }
        if (!_isValidNonZeroPoint(s.amount)) return false;

        uint256 cap = s.capWei < policy.launchCapWei ? s.capWei : policy.launchCapWei;
        if (cap == 0 || cap > type(uint64).max || policy.lotWei > cap) return false;

        uint256 lots = cap / policy.lotWei;
        uint256 top = 1;
        uint256 size = 1;
        while (top * 2 < lots) {
            top *= 2;
            ++size;
        }
        if (proof.length != size) return false;

        bytes32 id = bidId(s);
        Point memory sum = _mul(Point(1, 2), policy.lotWei);
        for (uint256 i; i < size; ++i) {
            uint256 weight = (i + 1 == size ? lots - top : 1 << i) * policy.lotWei;
            if (!_validPart(id, i, weight, proof[i])) return false;
            sum = _add(sum, proof[i].bit);
        }
        return sum.x == s.amount.x && sum.y == s.amount.y;
    }

    /// Local private reveal verification. Never broadcast private reveal inputs on-chain.
    function opensBid(
        bytes32 expectedPolicyHash,
        Policy calldata policy,
        Statement calldata s,
        bytes32 expectedBidId,
        uint256 depositWei,
        uint256 amountWei,
        uint256 maxPriceWei,
        bytes32 salt,
        uint256 blind
    ) external view returns (bool) {
        if (!_validPolicy(policy)) return false;
        if (policyHash(policy) != expectedPolicyHash || s.policyHash != expectedPolicyHash) {
            return false;
        }
        if (s.bidder == address(0) || !_isValidNonZeroPoint(s.amount)) return false;
        if (bidId(s) != expectedBidId) return false;
        if (maxPriceWei == 0 || blind == 0 || blind >= Q || amountWei != depositWei) return false;
        uint256 cap = s.capWei < policy.launchCapWei ? s.capWei : policy.launchCapWei;
        if (
            amountWei == 0 ||
            amountWei > cap ||
            amountWei > type(uint64).max ||
            amountWei % policy.lotWei != 0
        ) {
            return false;
        }
        if (limitCommitment(expectedPolicyHash, s.bidder, maxPriceWei, salt) != s.limitCommitment) {
            return false;
        }
        Point memory c = _add(_mul(Point(1, 2), amountWei), _mul(_h(), blind));
        return c.x == s.amount.x && c.y == s.amount.y;
    }
}
