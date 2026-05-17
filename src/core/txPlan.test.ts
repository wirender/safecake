import { describe, expect, it } from "vitest"
import { CONTRACTS } from "./contracts"
import { parseSafeAmount, planClaimWithdrawal, planStake, planUnstake } from "./txPlan"
import { toSafeTransactionPayload } from "./safePayload"
import type { Address } from "viem"

const account = "0xbf3d000000000000000000000000000000008c49" as Address
const validator = "0xCc00DE0eA14c08669b26DcBFE365dBD9890B04D9" as Address

describe("Safenet transaction planning", () => {
  it("plans approval before staking when allowance is insufficient", () => {
    const plan = planStake({ account, validator, amount: "100", allowance: 0n })

    expect(plan.action).toBe("stake")
    expect(plan.txs).toHaveLength(2)
    expect(plan.txs[0].to).toBe(CONTRACTS.safeToken)
    expect(plan.txs[1].to).toBe(CONTRACTS.staking)
    expect(plan.warnings).toHaveLength(1)
  })

  it("skips approval when allowance covers the stake amount", () => {
    const plan = planStake({ account, validator, amount: "100", allowance: parseSafeAmount("100") })

    expect(plan.txs).toHaveLength(1)
    expect(plan.txs[0].label).toBe("Stake SAFE to validator")
  })

  it("plans unstake and Safe payload export with stable transaction shape", () => {
    const plan = planUnstake({ account, validator, amount: "12.5" })
    const payload = toSafeTransactionPayload(plan, 1)

    expect(plan.txs).toHaveLength(1)
    expect(payload.version).toBe("1.0")
    expect(payload.chainId).toBe("1")
    expect(payload.transactions[0].to).toBe(CONTRACTS.staking)
    expect(payload.transactions[0].value).toBe("0")
  })

  it("builds withdrawal claims without an amount input", () => {
    const plan = planClaimWithdrawal(account)

    expect(plan.title).toBe("Claim withdrawal")
    expect(plan.txs).toHaveLength(1)
    expect(plan.txs[0].to).toBe(CONTRACTS.staking)
  })

  it("rejects invalid SAFE amounts", () => {
    expect(() => parseSafeAmount("0")).toThrow()
    expect(() => parseSafeAmount("-1")).toThrow()
    expect(() => parseSafeAmount("1.1234567891234567891")).toThrow()
  })
})
