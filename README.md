# Freelancer Escrow

A Solidity contract holds one native Ether deposit for one freelance commission. The worker submits a delivery digest. The client can approve the work or open a dispute, and a designated arbiter can divide the deposit. Settlement records individual credits that each recipient withdraws independently.

| Phase | Time allowed | Result when anyone calls `timeout()` after expiry |
| --- | --- | --- |
| Work | 7 days | Refund the client |
| Review | 3 days | Pay the worker |
| Arbitration | 7 days | Divide equally, with any odd wei going to the client |

Active decisions must be mined before the phase deadline. Timeout becomes available at the deadline. The digest identifies the off-chain bytes and the arbiter judges the disputed work.

## Build and test

Use Node.js 22.23.5 or 24.15.0 and npm 11.12.1. From the repository root run

```sh
npm ci
npm run compile
npm test
npm run audit
```

Compilation uses Solidity 0.8.30, the Shanghai EVM and optimization at 200 runs. OpenZeppelin Contracts 5.0.2 supplies the withdrawal guard. The 28 Ganache tests exercise role checks, deadlines, payment rejection, callback observations and deposit conservation. The audit command runs Remix Static Analysis and Solhint. These commands work locally without wallet credentials.

## Sepolia deployment

Copy `.env.example` to `.env` and set `SEPOLIA_RPC_URL`, `SEPOLIA_PRIVATE_KEY` and `ETHERSCAN_API_KEY`. Optional `WORKER_PRIVATE_KEY` and `ARBITER_PRIVATE_KEY` select existing role accounts. With those fields empty, the deployment script creates the accounts and saves their keys in `.env.local`.

```sh
npm run compile
npm run deploy:sepolia
npm run demo:sepolia
npm run verify:sepolia
```

Deployment creates two contracts on Sepolia, each funded with 0.001 test ETH, and tops up each signing role used for work and arbitration to 0.0015 test ETH when needed. The demo completes an approval and a 60/40 arbitration, then withdraws all awards. Keep the local deployment journal and role keys to resume an interrupted demo. Source verification uses the exact Standard JSON input from the compilation step.
