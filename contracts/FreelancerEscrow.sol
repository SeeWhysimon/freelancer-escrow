// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/// @title Freelancer Escrow with Dispute Resolution
/// @author Cai Yang
/// @notice Holds one native Ether deposit until approval, arbitration or phase expiry.
/// @dev Withdrawals use OpenZeppelin ReentrancyGuard v5.0.2.
contract FreelancerEscrow is ReentrancyGuard {
    uint256 public constant WORK_PERIOD = 7 days;
    uint256 public constant REVIEW_PERIOD = 3 days;
    uint256 public constant ARBITRATION_PERIOD = 7 days;

    enum State { Funded, Submitted, Disputed, Settled }
    enum Resolution { Approved, Arbitrated, WorkExpired, ReviewExpired, ArbitrationExpired }

    address public immutable client;
    address public immutable worker;
    address public immutable arbiter;
    uint256 public immutable deposit;
    uint256 public immutable workDeadline;
    uint256 public phaseDeadline;
    bytes32 public evidenceHash;
    State public state;
    mapping(address => uint256) public credit;

    /// @notice Records the initial deposit, fixed roles and work deadline.
    event Funded(address indexed client, address indexed worker, address indexed arbiter, uint256 deposit, uint256 workDeadline);
    /// @notice Identifies the delivery and the last boundary of the review phase.
    event Submitted(address indexed worker, bytes32 indexed evidenceHash, uint256 reviewDeadline);
    /// @notice Records the client's dispute and the arbitration deadline.
    event Disputed(address indexed client, uint256 arbitrationDeadline);
    /// @notice Records the settlement path, caller and each party's share in wei.
    event Settled(Resolution indexed resolution, address indexed triggeredBy, uint256 clientAward, uint256 workerAward);
    /// @notice Records a completed recipient withdrawal in wei.
    event Withdrawn(address indexed recipient, uint256 amount);

    /// @notice A commission requires a positive deposit.
    error ZeroDeposit();
    /// @notice A designated role is the zero address.
    error InvalidRoleAddress();
    /// @notice Two designated roles share an address.
    error OverlappingRoles();
    /// @notice The caller lacks permission for this action.
    error UnauthorizedCaller();
    /// @notice The current phase does not permit the requested action.
    error InvalidState(State current);
    /// @notice The delivery digest cannot be zero.
    error ZeroEvidenceHash();
    /// @notice The active phase ended at or before the current block.
    error DeadlineExpired(uint256 deadline, uint256 currentTimestamp);
    /// @notice The current block precedes the timeout boundary.
    error DeadlineNotReached(uint256 deadline, uint256 currentTimestamp);
    /// @notice The requested worker award exceeds the initial deposit.
    error ExcessiveAward(uint256 requestedAward, uint256 depositAmount);
    /// @notice The caller has no outstanding award.
    error EmptyCredit();
    /// @notice The recipient rejected the Ether transfer.
    error TransferFailed();

    /// @notice Fund a commission and assign its permanent roles.
    /// @param worker_ Address authorized to submit the delivery digest.
    /// @param arbiter_ Address authorized to divide a disputed deposit.
    constructor(address worker_, address arbiter_) payable {
        if (msg.value == 0) revert ZeroDeposit();
        if (worker_ == address(0) || arbiter_ == address(0)) revert InvalidRoleAddress();
        if (msg.sender == worker_ || msg.sender == arbiter_ || worker_ == arbiter_) revert OverlappingRoles();
        client = msg.sender;
        worker = worker_;
        arbiter = arbiter_;
        deposit = msg.value;
        workDeadline = block.timestamp + WORK_PERIOD;
        phaseDeadline = workDeadline;
        state = State.Funded;
        emit Funded(client, worker, arbiter, deposit, workDeadline);
    }

    /// @notice Start the review period with a commitment to the delivered bytes.
    /// @param hash Keccak-256 digest of the agreed off-chain file.
    function submit(bytes32 hash) external {
        _requireActive(worker, State.Funded);
        if (hash == bytes32(0)) revert ZeroEvidenceHash();
        evidenceHash = hash;
        state = State.Submitted;
        phaseDeadline = block.timestamp + REVIEW_PERIOD;
        emit Submitted(worker, hash, phaseDeadline);
    }

    /// @notice Approve the delivery and credit the entire deposit to the worker.
    function approve() external {
        _requireActive(client, State.Submitted);
        _settle(Resolution.Approved, deposit);
    }

    /// @notice Ask the pre-agreed arbiter to decide the payment.
    function dispute() external {
        _requireActive(client, State.Submitted);
        state = State.Disputed;
        phaseDeadline = block.timestamp + ARBITRATION_PERIOD;
        emit Disputed(client, phaseDeadline);
    }

    /// @notice Divide the disputed deposit between worker and client.
    /// @param workerAward Amount in wei credited to the worker.
    function resolve(uint256 workerAward) external {
        _requireActive(arbiter, State.Disputed);
        if (workerAward > deposit) revert ExcessiveAward(workerAward, deposit);
        _settle(Resolution.Arbitrated, workerAward);
    }

    /// @notice Settle an expired phase. Anyone may submit this transaction.
    function timeout() external {
        if (state == State.Settled) revert InvalidState(state);
        if (block.timestamp < phaseDeadline) revert DeadlineNotReached(phaseDeadline, block.timestamp);
        if (state == State.Funded) _settle(Resolution.WorkExpired, 0);
        else if (state == State.Submitted) _settle(Resolution.ReviewExpired, deposit);
        else _settle(Resolution.ArbitrationExpired, deposit / 2);
    }

    /// @notice Transfer the caller's full credit to its own address.
    /// @dev A recipient revert rolls back both the credit change and the event.
    function withdraw() external nonReentrant {
        uint256 amount = credit[msg.sender];
        if (amount == 0) revert EmptyCredit();
        credit[msg.sender] = 0;
        emit Withdrawn(msg.sender, amount);
        (bool ok, ) = msg.sender.call{value: amount}("");
        if (!ok) revert TransferFailed();
    }

    function _requireActive(address authorized, State required) private view {
        if (msg.sender != authorized) revert UnauthorizedCaller();
        if (state != required) revert InvalidState(state);
        if (block.timestamp >= phaseDeadline) revert DeadlineExpired(phaseDeadline, block.timestamp);
    }

    function _settle(Resolution resolution, uint256 workerAward) private {
        uint256 clientAward = deposit - workerAward;
        state = State.Settled;
        if (workerAward > 0) credit[worker] += workerAward;
        if (clientAward > 0) credit[client] += clientAward;
        emit Settled(resolution, msg.sender, clientAward, workerAward);
    }
}
