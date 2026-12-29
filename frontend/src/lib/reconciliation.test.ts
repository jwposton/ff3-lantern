import { describe, expect, it } from "vitest"

import {
  monthlyReconciliationBars,
  selectReconciliationRows,
  summarizeReconciliation,
} from "./reconciliation"
import type { OmniRow } from "@/types/NormalizedTransaction"

function row(overrides: Partial<OmniRow>): OmniRow {
  return {
    amount: "10.00",
    type: "withdrawal",
    source_account: "Checking",
    source_type: "Asset account",
    source_role: "Default account",
    destination_account: "Vendor",
    destination_type: "Expense account",
    destination_role: null,
    budget: null,
    category: "DemandChain Expense",
    date: "2026-03-10",
    description: "Supplies",
    journal_id: "1",
    ...overrides,
  }
}

describe("reconciliation filters", () => {
  it("splits withdrawals and deposits by side and drops transfers", () => {
    const selected = selectReconciliationRows(
      [
        row({ journal_id: "1", amount: "40.00" }),
        row({
          journal_id: "2",
          type: "deposit",
          category: "Reimbursement",
          amount: "25.00",
        }),
        row({
          journal_id: "3",
          type: "transfer",
          category: "Reimbursement",
        }),
        row({
          journal_id: "4",
          type: "withdrawal",
          category: "Insurance Reimbursement",
          amount: "12.00",
        }),
        row({
          journal_id: "5",
          type: "deposit",
          category: "Insurance Reimbursement",
          amount: "12.00",
        }),
      ],
      {
        out_budgets: [],
        out_categories: ["DemandChain Expense", "Insurance Reimbursement"],
        in_categories: ["Reimbursement", "Insurance Reimbursement"],
      },
    )
    expect(selected.map((item) => [item.journal_id, item.side])).toEqual([
      ["1", "spent"],
      ["2", "received"],
      ["4", "spent"],
      ["5", "received"],
    ])
    expect(summarizeReconciliation(selected)).toEqual({
      spent: 52,
      received: 37,
      difference: -15,
    })
  })

  it("counts a withdrawal once when it matches both an out budget and category", () => {
    const selected = selectReconciliationRows(
      [
        row({
          journal_id: "1",
          budget: "Reimbursable",
          category: "DemandChain Expense",
          amount: "40.00",
        }),
        row({
          journal_id: "2",
          budget: "Reimbursable",
          category: "Travel",
          amount: "15.00",
        }),
        row({
          journal_id: "3",
          type: "deposit",
          budget: "Reimbursable",
          category: "Reimbursement",
          amount: "25.00",
        }),
        row({
          journal_id: "4",
          type: "withdrawal",
          budget: "Groceries",
          category: "Food",
          amount: "9.00",
        }),
      ],
      {
        out_budgets: ["Reimbursable"],
        out_categories: ["DemandChain Expense"],
        in_categories: ["Reimbursement"],
      },
    )
    expect(selected.map((item) => [item.journal_id, item.side])).toEqual([
      ["1", "spent"],
      ["2", "spent"],
      ["3", "received"],
    ])
    expect(summarizeReconciliation(selected)).toEqual({
      spent: 55,
      received: 25,
      difference: -30,
    })
  })

  it("fills every month in the range, including months with no activity", () => {
    const selected = selectReconciliationRows(
      [
        row({ amount: "40.00", date: "2026-03-02", budget: "Reimbursable" }),
        row({
          journal_id: "2",
          type: "deposit",
          category: "Reimbursement",
          amount: "15.00",
          date: "2026-05-04",
        }),
      ],
      {
        out_budgets: ["Reimbursable"],
        out_categories: [],
        in_categories: ["Reimbursement"],
      },
    )
    expect(
      monthlyReconciliationBars(selected, "2026-03-01", "2026-05-31"),
    ).toEqual([
      { month: "2026-03", spent: 40, received: 0 },
      { month: "2026-04", spent: 0, received: 0 },
      { month: "2026-05", spent: 0, received: 15 },
    ])
  })

  it("treats an empty side as zero", () => {
    expect(summarizeReconciliation([])).toEqual({
      spent: 0,
      received: 0,
      difference: 0,
    })
  })
})
