// Runs in YOUR backend. The approver key must never reach the browser or the app.
// The node executes a sponsored supertransaction only with this approval, and pays its gas
// from the node's own worker EOAs.
import { type Hex, concat, numberToHex } from "viem"
import { privateKeyToAccount } from "viem/accounts"

const NODE_URL = process.env.MEE_NODE_URL! // e.g. https://mee.example.com/v1
const approver = privateKeyToAccount(process.env.SPONSOR_APPROVER_KEY as Hex) // address = SPONSORSHIP_GAS_TANK_OWNER

type SignedQuote = {
  hash: Hex
  userOps: Array<{ userOpHash: Hex; upperBoundTimestamp: number | string; userOp: { signature: Hex } }>
}

export async function approveSponsorship<T extends SignedQuote>(signedQuote: T): Promise<T> {
  // Add your own checks here: which app or user is asking, rate limits, allowed targets, spend caps.

  const { node } = await (await fetch(`${NODE_URL}/info`)).json()
  const payment = signedQuote.userOps[0]

  const message = concat([
    node,
    signedQuote.hash,
    payment.userOpHash,
    numberToHex(signedQuote.userOps.length, { size: 32 }),
    numberToHex(Number(payment.upperBoundTimestamp), { size: 32 }),
  ])

  payment.userOp.signature = await approver.signMessage({ message: { raw: message } })
  return signedQuote
}
