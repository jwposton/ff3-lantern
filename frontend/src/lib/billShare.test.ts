import { describe, expect, it } from "vitest"

import {
  displayFraction,
  formatBillShareMonth,
  formatSharePercent,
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

  it("calculates a share percent from the resolved dollars", () => {
    expect(formatSharePercent("150.00", "375.00")).toBe("40%")
    expect(formatSharePercent("225.00", "375.00")).toBe("60%")
    expect(formatSharePercent("100.00", "300.00")).toBe("33.3%")
    expect(formatSharePercent("0.00", "300.00")).toBe("0%")
    expect(formatSharePercent("10.00", "0.00")).toBe("0%")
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
