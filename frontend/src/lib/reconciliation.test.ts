import { describe, expect, it } from "vitest"

import {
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

  it("treats an empty side as zero", () => {
    expect(summarizeReconciliation([])).toEqual({
      spent: 0,
      received: 0,
      difference: 0,
    })
  })
})
