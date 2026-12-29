import { describe, expect, it } from "vitest"

import {
  displayFraction,
  formatBillShareMonth,
  periodForPreset,
  rebalanceShares,
} from "./billShare"

describe("bill share helpers", () => {
  it("defaults last month from a pinned reference date", () => {
    const range = periodForPreset("last-month")
    expect(range.start <= range.end).toBe(true)
    expect(range.start.endsWith("-01")).toBe(true)
  })

  it("shows 1/1 Self when a category has no rule", () => {
    expect(displayFraction({}, "self", "self", false)).toBe("1/1")
    expect(displayFraction({}, "spouse", "self", false)).toBe("")
  })

  it("formats a month key as a month name", () => {
    expect(formatBillShareMonth("2026-10")).toBe("October 2026")
  })

  it("keeps a journal row summed to the bill when a party share changes", () => {
    const next = rebalanceShares(
      { self: "120.00", spouse: "0.00", kids: "0.00" },
      "kids",
      "45",
      "120.00",
      "self",
    )
    expect(next.kids).toBe("45.00")
    expect(next.self).toBe("75.00")
  })
})
