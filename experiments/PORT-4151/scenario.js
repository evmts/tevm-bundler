/** The user's task: write three functions into a contract that builds on OpenZeppelin, one keystroke at a time. */
import { openzeppelin } from './host.js'

export const entry = `${openzeppelin}/port4151/MyGovernor.sol`

const head = `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;
import {Governor} from "../governance/Governor.sol";
import {GovernorSettings} from "../governance/extensions/GovernorSettings.sol";
import {GovernorCountingSimple} from "../governance/extensions/GovernorCountingSimple.sol";
import {GovernorVotes} from "../governance/extensions/GovernorVotes.sol";
import {GovernorVotesQuorumFraction} from "../governance/extensions/GovernorVotesQuorumFraction.sol";
import {IVotes} from "../governance/utils/IVotes.sol";
import {SafeERC20, IERC20} from "../token/ERC20/utils/SafeERC20.sol";

contract MyGovernor is Governor, GovernorSettings, GovernorCountingSimple, GovernorVotes, GovernorVotesQuorumFraction {
    using SafeERC20 for IERC20;

    constructor(IVotes token)
        Governor("MyGovernor")
        GovernorSettings(7200, 50400, 0)
        GovernorVotes(token)
        GovernorVotesQuorumFraction(4)
    {}
`
const tail = `
    function proposalThreshold() public view override(Governor, GovernorSettings) returns (uint256) {
        return super.proposalThreshold();
    }
}
`
export const typed = `
    error GrantTooLarge(uint256 requested, uint256 limit);
    struct Grant { address to; uint96 amount; }
    mapping(uint256 id => Grant) public grants;

    /// @notice Pays out an approved grant.
    function payGrant(IERC20 asset, uint256 id) external onlyGovernance returns (Grant memory grant) {
        grant = grants[id];
        if (grant.amount > 1e24) {
            revert GrantTooLarge({requested: grant.amount, limit: 1e24});
        }
        asset.safeTransfer(grant.to, grant.amount);
    }
`
export const textAt = (typedCharacters) => head + typed.slice(0, typedCharacters) + tail
