// Cross-chain supertransaction on a self-hosted node: a source step, then a destination step
// that waits until the bridged funds arrive. Sponsored, so the user pays no gas.
// Tested on Base Sepolia -> Arbitrum Sepolia with a 7702 EOA on MEE 2.2.3.
import {
  ConditionType,
  DEFAULT_MEE_SPONSORSHIP_PAYMASTER_ACCOUNT,
  MEEVersion,
  createCondition,
  createMeeClient,
  getDefaultMEENetworkUrl,
  getMEEVersion,
  toMultichainNexusAccount,
} from "@biconomy/abstractjs"
import { type Address, erc20Abi, http } from "viem"
import { arbitrumSepolia, baseSepolia } from "viem/chains"
import { approveSponsorship } from "./approve-sponsorship"

declare const signer: any // the user's wallet (viem account or wallet client)
declare const SOURCE_TOKEN: Address, DEST_TOKEN: Address, RECIPIENT: Address
declare const SOURCE_AMOUNT: bigint, EXPECTED_ON_DEST: bigint

const version = getMEEVersion(MEEVersion.V2_2_3)
const account = await toMultichainNexusAccount({
  signer,
  chainConfigurations: [
    { chain: baseSepolia, transport: http(), version, accountAddress: signer.address },
    { chain: arbitrumSepolia, transport: http(), version, accountAddress: signer.address },
  ],
})

// The only client change: point at your node.
const meeClient = await createMeeClient({ account, url: "https://mee.example.com/v1" })

// Source step, for example the bridge deposit.
const source = await account.buildComposable({
  type: "default",
  data: { chainId: baseSepolia.id, to: SOURCE_TOKEN, abi: erc20Abi, functionName: "transfer", args: [RECIPIENT, SOURCE_AMOUNT] },
})

// Destination step: runs once the account holds the bridged amount.
const destination = await account.buildComposable({
  type: "default",
  data: {
    chainId: arbitrumSepolia.id,
    to: DEST_TOKEN,
    abi: erc20Abi,
    functionName: "transfer",
    args: [RECIPIENT, EXPECTED_ON_DEST],
    conditions: [
      createCondition({
        targetContract: DEST_TOKEN,
        functionAbi: erc20Abi,
        functionName: "balanceOf",
        args: [signer.address],
        value: EXPECTED_ON_DEST,
        type: ConditionType.GTE,
      }),
    ],
    upperBoundTimestamp: Math.floor(Date.now() / 1000) + 600,
    executionSimulationRetryDelay: 5000,
  },
})

const quote = await meeClient.getQuote({
  instructions: [...source, ...destination],
  delegate: true,
  multichain7702Auth: true,
  sponsorship: true,
  // Mainnet: `sponsorship: true` alone is enough. Its payment userOp is on Base (8453) and is
  // skipped by the node, but ./chains must include Base.
  // Testnet: the SDK default payment chain is Base mainnet, so name a testnet chain. The url is
  // only a marker that makes the SDK use trusted sponsorship; nothing is sent to it.
  sponsorshipOptions: {
    url: getDefaultMEENetworkUrl(),
    gasTank: {
      address: DEFAULT_MEE_SPONSORSHIP_PAYMASTER_ACCOUNT,
      token: "0x036CbD53842c5426634e7929541eC2318f3dCF7e", // USDC on Base Sepolia
      chainId: baseSepolia.id,
    },
  },
  simulation: {
    simulate: true,
    overrides: {
      tokenOverrides: [{ tokenAddress: DEST_TOKEN, accountAddress: signer.address, chainId: arbitrumSepolia.id, balance: EXPECTED_ON_DEST }],
    },
  },
})

const signedQuote = await meeClient.signQuote({ quote })
const approved = await approveSponsorship(signedQuote) // in production: a call to your backend
const { hash } = await meeClient.executeSignedQuote({ signedQuote: approved })
const receipt = await meeClient.waitForSupertransactionReceipt({ hash })
console.log(receipt.transactionStatus)
