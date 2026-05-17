import { isAddress, type Address } from "viem"

export function parseAddress(value: string, label = "address"): Address {
  if (!isAddress(value)) throw new Error(`Invalid ${label}: ${value}`)
  return value as Address
}

export function bigintReplacer(_key: string, value: unknown) {
  return typeof value === "bigint" ? value.toString() : value
}

export function stringifyBigInts(value: unknown, spacing = 2) {
  return JSON.stringify(value, bigintReplacer, spacing)
}

export function totalAmount(items: readonly { amount: bigint }[]) {
  return items.reduce((sum, item) => sum + item.amount, 0n)
}
