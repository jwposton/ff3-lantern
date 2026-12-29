import { describe, expect, it } from "vitest"

import {
  monthlyReimbursementBars,
  selectReimbursementRows,
  summarizeReimbursement,
} from "./reimbursementReport"
import type { OmniRow } from "@/types/NormalizedTransaction"

function row(overrides: Partial<OmniRow>): OmniRow {
  return {
    amount: "10.00",
    type: "withdrawal",
    source_account: "Checking",
    source_type: "Asset account",
    source_role: "Default account",
    destination_account: "Store",
    destination_type: "Expense account",
    destination_role: null,
    budget: "Reimbursable",
    category: "Travel",
    date: "2026-03-10",
    description: "Taxi",
    journal_id: "1",
    ...overrides,
  }
}

describe("reimbursement report filters", () => {
  it("keeps budget withdrawals and category deposits, and drops transfers", () => {
    const selected = selectReimbursementRows(
      [
        row({ journal_id: "1" }),
        row({
          journal_id: "2",
          type: "deposit",
          budget: null,
          category: "Reimbursements",
          amount: "25.00",
        }),
        row({
          journal_id: "3",
          type: "transfer",
          budget: "Reimbursable",
        }),
        row({
          journal_id: "4",
          budget: "Groceries",
        }),
      ],
      "Reimbursable",
      "Reimbursements",
    )
    expect(selected.map((item) => item.journal_id)).toEqual(["1", "2"])
    expect(selected[0]?.side).toBe("expense")
    expect(selected[1]?.side).toBe("income")
  })

  it("computes delta as reimbursed minus expenses and fills empty months", () => {
    const selected = selectReimbursementRows(
      [
        row({ amount: "40.00", date: "2026-03-02" }),
        row({
          type: "deposit",
          category: "Reimbursements",
          budget: null,
          amount: "15.00",
          date: "2026-05-04",
        }),
      ],
      "Reimbursable",
      "Reimbursements",
    )
    expect(summarizeReimbursement(selected)).toEqual({
      expenses: 40,
      reimbursed: 15,
      delta: -25,
    })
    expect(
      summarizeReimbursement(
        selectReimbursementRows(
          [
            row({ amount: "10.00" }),
            row({
              type: "deposit",
              category: "Reimbursements",
              budget: null,
              amount: "25.00",
            }),
          ],
          "Reimbursable",
          "Reimbursements",
        ),
      ).delta,
    ).toBe(15)
    expect(
      monthlyReimbursementBars(selected, "2026-03-01", "2026-05-31"),
    ).toEqual([
      { month: "2026-03", expenses: 40, reimbursed: 0 },
      { month: "2026-04", expenses: 0, reimbursed: 0 },
      { month: "2026-05", expenses: 0, reimbursed: 15 },
    ])
  })
})
