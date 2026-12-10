// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

interface IPayment {
    function submit(bytes32 hash) external;
    function withdraw() external;
    function credit(address who) external view returns (uint256);
    function state() external view returns (uint8);
}

/// @notice Local fixture. The receiver only reads escrow state during a payment.
contract ObservingReceiver {
    uint256 public observedCredit = type(uint256).max;
    uint8 public observedState;
    event Received(uint256 amount);

    function submit(IPayment escrow, bytes32 hash) external { escrow.submit(hash); }
    function collect(IPayment escrow) external { escrow.withdraw(); }

    receive() external payable virtual {
        observedCredit = IPayment(msg.sender).credit(address(this));
        observedState = IPayment(msg.sender).state();
        emit Received(msg.value);
    }
}

contract RejectingReceiver is ObservingReceiver {
    receive() external payable override { revert(); }
}
