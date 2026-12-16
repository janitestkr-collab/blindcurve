// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// Proposed local integration boundary. No official deployment or Hub selector is implied.
interface IBlindCurveHook {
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
    function preview(Modules calldata modules, Batch calldata batch)
        external view returns (bytes32 routeDigest);
}

/// Purely a routing preview. No custody, transfers, proof attestation or state writes.
contract BlindCurveHook is IBlindCurveHook {
    uint256 public constant CHAIN_ID = 56;

    function commitment(bytes32 launchId, address bidder, uint256 maxBnbWei,
        uint256 maxPriceWei, bytes32 salt, uint256 epoch) external pure returns (bytes32)
    {
        return keccak256(abi.encode(CHAIN_ID, launchId, bidder, maxBnbWei, maxPriceWei, salt, epoch));
    }

    function eligible(bytes32 root, bytes32 launchId, uint256 epoch, address bidder,
        uint256 capWei, bytes32[] calldata siblings) external pure returns (bool)
    {
        if (bidder == address(0) || capWei == 0 || siblings.length > 256) return false;
        bytes32 node = keccak256(abi.encode(keccak256("BlindCurve.Eligibility.v1"),
            CHAIN_ID, launchId, epoch, bidder, capWei));
        for (uint256 i; i < siblings.length; ++i) {
            bytes32 other = siblings[i];
            node = node < other ? keccak256(abi.encode(node, other))
                                : keccak256(abi.encode(other, node));
        }
        return node == root;
    }

    function preview(Modules calldata m, Batch calldata b)
        external pure override returns (bytes32 routeDigest)
    {
        require(m.token != address(0) && m.vault != address(0) && m.curve != address(0)
            && m.trade != address(0) && m.migration != address(0)
            && m.customData != address(0), "module");
        require(b.collectedWei > 0 && b.tokensOut > 0, "empty");
        return keccak256(abi.encode(CHAIN_ID, m, b));
    }
}
