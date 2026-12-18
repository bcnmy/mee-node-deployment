# MEE Node: self-hosted deployment

Run your own MEE node with Docker Compose. It is the same node software Biconomy runs, and it serves the same API, so AbstractJS works against it unchanged: `getQuote`, `signQuote`, `executeSignedQuote`, multichain supertransactions, execution conditions, 7702 accounts and sponsorship.

## What runs

| Service | Image | Purpose |
|---|---|---|
| `mee-node` | `bcnmy/mee-node:1.5.0-beta.1` | API, simulation, execution on every configured chain |
| `token-storage-detection` | `bcnmy/token-storage-detection:1.5.0-beta.1` | Finds ERC-20 balance slots so the node can simulate with token balance overrides (for example funds a bridge will deliver) |
| `redis` | `redis:7-alpine` | Queues, quotes and supertransaction state |

```mermaid
flowchart LR
  App[Your app + AbstractJS] -->|quote / execute| Node[mee-node :3000]
  Backend[Your backend] -.->|approves sponsored stx| App
  Node --> Redis[(redis)]
  Node --> TSD[token-storage-detection]
  Node -->|RPC| Chains[(EVM chains)]
  TSD -->|RPC| Chains
```

Images are `linux/amd64`. Measured memory on 2026-12-18 with two chains: mee-node 620 to 730 MiB, token-storage-detection 15 to 20 MiB idle (it starts Anvil forks on demand, capped by `ANVIL_MEMORY_LIMIT`), Redis 35 MiB.

## Requirements

- A Linux amd64 host with Docker and Docker Compose.
- An RPC per chain that supports `debug_traceCall` (and the debug API with struct logs for token-storage-detection). The node simulates every userOp before execution.
- If your chain configs price gas tokens with Chainlink oracles on Ethereum (the mainnet templates do), an Ethereum chain config (`1.json`) with a working RPC.
- A node key funded with native gas on every chain you configure (see "Funding").

## Setup

```bash
git clone https://github.com/bcnmy/mee-node-deployment
cd mee-node-deployment

cp node.env.example node.env && chmod 600 node.env   # set NODE_PRIVATE_KEY, SPONSORSHIP_GAS_TANK_OWNER
cp tsd.env.example tsd.env && chmod 600 tsd.env      # set <CHAIN>_RPC for your chains

cp chains-mainnet/8453.json chains-mainnet/1.json chains/   # every chain you serve
# edit chains/*.json: put your RPC URL in "rpcs"

docker compose up -d
curl localhost:3000/v1/info
```

On first start, per chain, the node deploys its paymaster, funds its EntryPoint deposit (`paymasterFunding`), whitelists its executor EOAs and funds them (`executor.workerFunding`). Logs show `Paymaster contract deployed and funded.` and `Workers whitelisted.`

## Chain configs

The node loads every `*.json` in `./chains`. Templates:

- `chains-mainnet/`: Biconomy's production configs (payment tokens, oracles, gas settings) with the RPC removed. Tune funding and worker counts to your volume.
- `chains-testnet/`: Base Sepolia and Arbitrum Sepolia, used for the end-to-end test below. Prices are fixed, so no Ethereum config is needed.

Key fields:

| Field | Meaning |
|---|---|
| `rpcs` | 1 to 5 RPC URLs, first is primary. Must support `debug_traceCall` |
| `type` | `evm`, `optimism` or `arbitrum` (L1 data fee handling) |
| `price` | Native token price: `{ "chainId": "1", "oracle": "<Chainlink feed>" }` or `{ "type": "fixed", "value": "3000", "decimals": "0" }` |
| `paymentTokens` | Tokens users may pay fees with (at least one) |
| `paymasterFunding` / `paymasterFundingThreshold` | EntryPoint deposit the node keeps for its paymaster |
| `executor.workerCount` / `workerFunding` / `workerFundingThreshold` | Executor EOAs per chain and how much native gas each is topped up with |
| `executionBaseFeeMultiplier` | EIP-1559 chains: bundle `maxFeePerGas` headroom over the base fee (default 2) |

For token-storage-detection, set `<CHAIN>_RPC` in `tsd.env` for each chain. Names: `ETHEREUM`, `BASE`, `ARBITRUM`, `OPTIMISM`, `POLYGON`, `BSC`, `GNOSIS`, `AVALANCHE`, `SONIC`, `UNICHAIN`, `WORLDCHAIN`, `SEI`, `KATANA`, `HYPEREVM`, `PLASMA`, `MONAD`, `APECHAIN`, `ROBINHOOD`, and testnets such as `BASESEPOLIA`, `ARBITRUMSEPOLIA`. A chain without an RPC there is skipped, and simulations with token overrides on it fail with `Failed to detect token slot`.

## Sponsorship

With sponsorship your users pay nothing. The node skips the payment userOp and pays all gas from its executor EOAs. To stop anyone else from spending your gas through the node's public API, the node executes a sponsored supertransaction only with an approval signed by your key.

1. In `node.env`: keep `TRUSTED_GAS_TANK_ADDRESS=0x18eAc826f3dD77d065E75E285d3456B751AC80d5` (the address AbstractJS uses for `sponsorship: true`) and set `SPONSORSHIP_GAS_TANK_OWNER` to the address of a key only your backend holds.
2. In the app: `getQuote({ ..., sponsorship: true })`, then `signQuote` as today.
3. Send the signed quote to your backend, which checks the request and adds the approval (`examples/approve-sponsorship.ts`), then call `executeSignedQuote` with the result.

The approval covers this node, this supertransaction, its payment userOp, the number of userOps and the execution window, so it cannot be reused.

On mainnet, `sponsorship: true` puts the payment userOp on Base (8453), so `./chains` must include Base. It is skipped, so no gas is spent on it. On testnets, pass `sponsorshipOptions` naming a testnet chain (see `examples/cross-chain-client.ts`).

## Connecting AbstractJS

```ts
const meeClient = await createMeeClient({ account, url: "https://mee.example.com/v1" })
```

Everything else stays as it is. `examples/cross-chain-client.ts` is a full sponsored cross-chain flow: a source step, then a destination step with a `balanceOf >= amount` condition, `upperBoundTimestamp` and `executionSimulationRetryDelay`, which the node re-simulates until the bridged funds arrive.

Tested end to end on 2026-12-18 with this compose file and the testnet templates (7702 EOA, MEE 2.2.3, AbstractJS 2.0.3, sponsored): the source step mined on Base Sepolia, the destination step mined on Arbitrum Sepolia 4 seconds after the funds arrived. Supertransaction `0x03b31b08ee2f459d324d14781131c0854fa5611cd46463e3c60740bc4a20ebe5`.

## Funding

The node key pays for the paymaster deposit and tops up the executor EOAs, which pay the gas of every bundle. With sponsorship nothing flows back, so watch the balances:

- node address: `GET /v1/info` (`node`)
- executor EOAs and paymaster: node logs at start, per chain

Keep the node address and the executor EOAs funded on every chain. Bundles fail when an executor cannot cover `gasLimit * maxFeePerGas`.

## Operations

| Task | How |
|---|---|
| Health | `GET /v1/info` (version, node address, supported chains and gas tokens) |
| Supertransaction status | `GET /v1/explorer/<supertransaction hash>` |
| Logs | `docker compose logs -f mee-node` |
| Upgrade | change the image tags in `docker-compose.yml`, `docker compose up -d` |
| Add a chain | add `chains/<id>.json` and `<CHAIN>_RPC` in `tsd.env`, fund the node key, `docker compose up -d --force-recreate` |

Config and env are read at start, so restart the node after any change. Redis holds in-flight supertransactions; keep its volume across restarts.

## Security

- `node.env` holds the node key. Keep it `chmod 600`, out of git, and on a host only you control.
- The node API has no authentication. Without an approval, sponsored supertransactions are refused. Non-sponsored ones are paid by the user to your node. Put the node behind TLS (a reverse proxy) and restrict access if only your app uses it.
- The sponsorship approver key belongs in your backend, never in the app.

## Troubleshooting

| Symptom | Cause |
|---|---|
| node exits with a config error | a chain file does not match the schema: `rpcs` must be an array, `paymentTokens` must not be empty |
| token-storage-detection exits with `path not found` | `tsd.env` is not mounted at `/home/nonroot/.env` |
| `Failed to detect token slot` | token-storage-detection is down, or has no RPC for that chain |
| `Invalid sponsorship payment userOp. Signature verification failed` | approval missing, signed by a key other than `SPONSORSHIP_GAS_TANK_OWNER`, or for a different node or quote |
| `Supertransactions cannot mix testnet and mainnet instructions` | sponsored testnet quote without `sponsorshipOptions` (default payment chain is Base mainnet) |
| `Execution deadline limit exceeded` | the supertransaction was not executable within its window, for example the destination condition never held |

## Changes from the previous version of this repo

The previous version (node 1.1.94, 2025) no longer works with current images: the key variable is now `NODE_PRIVATE_KEY` with `NODE_ID`, chain files need `rpcs` (array) and at least one payment token, the gateway is gone, and the token-storage-detection service is required.
