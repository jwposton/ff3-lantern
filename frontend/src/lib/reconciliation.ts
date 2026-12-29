import { enumerateMonths, monthKey } from "@/lib/trends"
import type { OmniRow } from "@/types/NormalizedTransaction"

export type ReconciliationCheck = {
  id: string
  name: string
  out_budgets: string[]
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

export type ReconciliationMonthBar = {
  month: string
  spent: number
  received: number
}

function parseAmount(amount: string | null): number {
  if (amount == null || amount === "") return 0
  const parsed = Number.parseFloat(amount)
  return Number.isFinite(parsed) ? Math.abs(parsed) : 0
}

function nameInList(value: string | null, list: string[]): boolean {
  if (!value) return false
  return list.includes(value)
}

function withdrawalMatchesOut(
  row: OmniRow,
  check: Pick<ReconciliationCheck, "out_budgets" | "out_categories">,
): boolean {
  return (
    nameInList(row.budget, check.out_budgets) ||
    nameInList(row.category, check.out_categories)
  )
}

export function selectReconciliationRows(
  rows: OmniRow[],
  check: Pick<
    ReconciliationCheck,
    "out_budgets" | "out_categories" | "in_categories"
  >,
): ReconciliationTableRow[] {
  const selected: ReconciliationTableRow[] = []
  for (const row of rows) {
    if (row.type === "transfer") continue
    if (row.type === "withdrawal" && withdrawalMatchesOut(row, check)) {
      selected.push({ ...row, side: "spent" })
    }
    if (
      row.type === "deposit" &&
      nameInList(row.category, check.in_categories)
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

export function monthlyReconciliationBars(
  rows: ReconciliationTableRow[],
  start: string,
  end: string,
): ReconciliationMonthBar[] {
  const months = enumerateMonths(start, end)
  const byMonth = new Map(
    months.map((month) => [month, { month, spent: 0, received: 0 }]),
  )
  for (const row of rows) {
    const bucket = byMonth.get(monthKey(row.date))
    if (!bucket) continue
    const amount = parseAmount(row.amount)
    if (row.side === "spent") bucket.spent += amount
    else bucket.received += amount
  }
  return months.map((month) => byMonth.get(month)!)
}
