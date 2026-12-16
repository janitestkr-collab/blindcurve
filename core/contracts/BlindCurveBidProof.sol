// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "./BlindCurveHook.sol";

/// Stateless admission predicate. Callers pin the root, launch policy and bid ID.
/// Only the Pedersen amount is range-proved. Opening K and C together is private.
contract BlindCurveBidProof is BlindCurveHook {
    uint256 private constant P = 21888242871839275222246405745257275088696311157297823662689037894645226208583;
    uint256 private constant Q = 21888242871839275222246405745257275088548364400416034343698204186575808495617;
    struct Point { uint256 x; uint256 y; }
    struct Statement {
        bytes32 launchId;
        uint256 epoch;
        bytes32 root;
        address bidder;
        uint256 capWei;
        uint256 launchCapWei;
        uint256 lotWei;
        bytes32 legacy;
        Point amount;
    }
    struct Part {
        Point bit;
        uint256 e0;
        uint256 z0;
        uint256 e1;
        uint256 z1;
    }

    function bidId(Statement calldata s) public pure returns (bytes32) {
        return keccak256(abi.encode(keccak256("BlindCurve.Bid.v2"), CHAIN_ID, s));
    }

    function _add(Point memory a, Point memory b) private view returns (Point memory) {
        (bool ok, bytes memory result) = address(6).staticcall(abi.encode(a, b));
        require(ok && result.length == 64, "ECADD");
        return abi.decode(result, (Point));
    }

    function _mul(Point memory a, uint256 n) private view returns (Point memory) {
        (bool ok, bytes memory result) = address(7).staticcall(abi.encode(a, n));
        require(ok && result.length == 64, "ECMUL");
        return abi.decode(result, (Point));
    }

    // First valid x = Keccak("BlindCurve.Pedersen.H.v1." || decimal counter),
    // starting at 0, x < P, even y. Counter 7. No known log relative to G.
    function _h() private pure returns (Point memory) {
        return Point(11113174484792279992983146369585396769414220456882346550895600111866716366282,
                     13519355858955710855753029918677967633078925245768244400479829326384494320282);
    }

    function _response(Point memory y, uint256 e, uint256 z) private view returns (Point memory) {
        return _add(_mul(_h(), z), _mul(y, Q - e));
    }

    function _validPart(bytes32 id, uint256 i, uint256 weight, Part calldata t)
        private view returns (bool)
    {
        if (t.e0 >= Q || t.e1 >= Q || t.z0 >= Q || t.z1 >= Q ||
            (t.bit.x == 0 && t.bit.y == 0)) return false;
        Point memory one = _add(t.bit, _mul(Point(1, P - 2), weight));
        Point memory a0 = _response(t.bit, t.e0, t.z0);
        Point memory a1 = _response(one, t.e1, t.z1);
        bytes32 hash = keccak256(abi.encode(id, i, weight, t.bit, a0, a1));
        return addmod(t.e0, t.e1, Q) == uint256(hash) % Q;
    }

    /// Invalid EC encodings revert. No amount, price, salt or blinding factor in calldata.
    function verifyBid(Statement calldata s, bytes32[] calldata path, Part[] calldata proof)
        external view returns (bool)
    {
        if (!eligible(s.root, s.launchId, s.epoch, s.bidder, s.capWei, path)) return false;
        uint256 cap = s.capWei < s.launchCapWei ? s.capWei : s.launchCapWei;
        if (cap == 0 || cap > type(uint64).max || (s.amount.x == 0 && s.amount.y == 0)) return false;
        if (s.lotWei == 0 || s.lotWei > cap) return false;
        // Prove a positive number of whole lots. Set lotWei to 1 for wei precision.
        // Even at maximum cap, no weighted sum can wrap mod Q.
        uint256 lots = cap / s.lotWei;
        uint256 top = 1;
        uint256 size = 1;
        while (top * 2 < lots) { top *= 2; ++size; }
        if (proof.length != size) return false;
        Point memory sum = _mul(Point(1, 2), s.lotWei);
        bytes32 id = bidId(s);
        for (uint256 i; i < size; ++i) {
            uint256 weight = (i + 1 == size ? lots - top : 1 << i) * s.lotWei;
            if (!_validPart(id, i, weight, proof[i])) return false;
            sum = _add(sum, proof[i].bit);
        }
        return sum.x == s.amount.x && sum.y == s.amount.y;
    }

    /// Local reveal check only. Never broadcast this call with an actual private bid.
    function opensBid(Statement calldata s, uint256 amountWei, uint256 priceWei,
        bytes32 salt, uint256 blind) external view returns (bool)
    {
        if (blind == 0 || blind >= Q || s.lotWei == 0 || amountWei % s.lotWei != 0 ||
            amountWei > s.capWei || amountWei > s.launchCapWei ||
            amountWei > type(uint64).max) return false;
        if (commitment(s.launchId, s.bidder, amountWei, priceWei, salt, s.epoch) != s.legacy) return false;
        Point memory c = _add(_mul(Point(1, 2), amountWei), _mul(_h(), blind));
        return c.x == s.amount.x && c.y == s.amount.y;
    }
}
