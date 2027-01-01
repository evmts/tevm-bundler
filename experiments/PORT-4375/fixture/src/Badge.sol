// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC721} from "@openzeppelin/contracts/token/ERC721/ERC721.sol";
import {ERC721URIStorage} from "@openzeppelin/contracts/token/ERC721/extensions/ERC721URIStorage.sol";
import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";

contract PilotBadge is ERC721, ERC721URIStorage, AccessControl {
    bytes32 public constant ISSUER = keccak256("ISSUER");
    uint256 public nextId;

    constructor(address admin) ERC721("Pilot Badge", "PLT") {
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
    }

    /// @notice Issues a badge
    /// @param to who receives it
    function issue(address to, string calldata uri) external onlyRole(ISSUER) returns (uint256 id) {
        id = nextId++;
        _safeMint(to, id);
        _setTokenURI(id, uri);
    }

    function tokenURI(uint256 id) public view override(ERC721, ERC721URIStorage) returns (string memory) {
        return super.tokenURI(id);
    }

    function supportsInterface(bytes4 id) public view override(ERC721, ERC721URIStorage, AccessControl) returns (bool) {
        return super.supportsInterface(id);
    }
}
