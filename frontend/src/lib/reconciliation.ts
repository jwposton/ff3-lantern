import type { OmniRow } from "@/types/NormalizedTransaction"

export type ReconciliationCheck = {
  id: string
  name: string
  out_categories: string[]
  in_categories: string[]
  sort_order: number
}

export type ReconciliationSide = "spent" | "received"

export type ReconciliationTableRow = OmniRow & {
  side: ReconciliationSide
}

export type ReconciliationTotals = {
  spent: number
  received: number
  difference: number
}

function parseAmount(amount: string | null): number {
  if (amount == null || amount === "") return 0
  const parsed = Number.parseFloat(amount)
  return Number.isFinite(parsed) ? Math.abs(parsed) : 0
}

function categoryInList(category: string | null, list: string[]): boolean {
  if (!category) return false
  return list.includes(category)
}

export function selectReconciliationRows(
  rows: OmniRow[],
  check: Pick<ReconciliationCheck, "out_categories" | "in_categories">,
): ReconciliationTableRow[] {
  const selected: ReconciliationTableRow[] = []
  for (const row of rows) {
    if (row.type === "transfer") continue
    if (
      row.type === "withdrawal" &&
      categoryInList(row.category, check.out_categories)
    ) {
      selected.push({ ...row, side: "spent" })
    }
    if (
      row.type === "deposit" &&
      categoryInList(row.category, check.in_categories)
    ) {
      selected.push({ ...row, side: "received" })
    }
  }
  return selected
}

export function summarizeReconciliation(
  rows: ReconciliationTableRow[],
): ReconciliationTotals {
  let spent = 0
  let received = 0
  for (const row of rows) {
    const amount = parseAmount(row.amount)
    if (row.side === "spent") spent += amount
    else received += amount
  }
  return {
    spent,
    received,
    difference: received - spent,
  }
}
