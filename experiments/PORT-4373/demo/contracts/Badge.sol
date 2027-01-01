// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC721} from "@openzeppelin/contracts/token/ERC721/ERC721.sol";
import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {Strings} from "@openzeppelin/contracts/utils/Strings.sol";

contract Badge is ERC721, AccessControl {
    using Strings for uint256;

    enum Level { Visitor, Member, Keeper }
    struct Record { Level level; uint64 since; string note; }

    bytes32 public constant KEEPER = keccak256("KEEPER");
    mapping(uint256 id => Record) public records;
    uint256 private _next = 1;

    /// @notice A badge changed level
    /// @param id The badge
    event LevelChanged(uint256 indexed id, Level level);

    constructor() ERC721("Badge", "BDG") {
        _grantRole(DEFAULT_ADMIN_ROLE, msg.sender);
    }

    /// @notice Hands out a new badge
    function award(address to, Record calldata record) external onlyRole(KEEPER) returns (uint256 id) {
        id = _next++;
        records[id] = record;
        _safeMint(to, id);
        emit LevelChanged(id, record.level);
    }

    function tokenURI(uint256 id) public view override returns (string memory) {
        _requireOwned(id);
        return string.concat("badge:", id.toString());
    }

    function supportsInterface(bytes4 id) public view override(ERC721, AccessControl) returns (bool) {
        return super.supportsInterface(id);
    }
}
