import { enumerateMonths, monthKey } from "@/lib/trends"
import type { OmniRow } from "@/types/NormalizedTransaction"

export type ReimbursementSide = "expense" | "income"

export type ReimbursementTableRow = OmniRow & {
  side: ReimbursementSide
}

export type ReimbursementSummary = {
  expenses: number
  reimbursed: number
  delta: number
}

export type ReimbursementMonthBar = {
  month: string
  expenses: number
  reimbursed: number
}

function parseAmount(amount: string | null): number {
  if (amount == null || amount === "") return 0
  const parsed = Number.parseFloat(amount)
  return Number.isFinite(parsed) ? Math.abs(parsed) : 0
}

export function isReimbursementExpense(
  row: OmniRow,
  expenseBudget: string,
): boolean {
  return row.type === "withdrawal" && (row.budget ?? "") === expenseBudget
}

export function isReimbursementDeposit(
  row: OmniRow,
  reimbursementCategory: string,
): boolean {
  return row.type === "deposit" && (row.category ?? "") === reimbursementCategory
}

export function selectReimbursementRows(
  rows: OmniRow[],
  expenseBudget: string,
  reimbursementCategory: string,
): ReimbursementTableRow[] {
  const selected: ReimbursementTableRow[] = []
  for (const row of rows) {
    if (isReimbursementExpense(row, expenseBudget)) {
      selected.push({ ...row, side: "expense" })
    } else if (isReimbursementDeposit(row, reimbursementCategory)) {
      selected.push({ ...row, side: "income" })
    }
  }
  return selected
}

export function summarizeReimbursement(
  rows: ReimbursementTableRow[],
): ReimbursementSummary {
  let expenses = 0
  let reimbursed = 0
  for (const row of rows) {
    const amount = parseAmount(row.amount)
    if (row.side === "expense") expenses += amount
    else reimbursed += amount
  }
  return {
    expenses,
    reimbursed,
    delta: expenses - reimbursed,
  }
}

export function monthlyReimbursementBars(
  rows: ReimbursementTableRow[],
  start: string,
  end: string,
): ReimbursementMonthBar[] {
  const months = enumerateMonths(start, end)
  const byMonth = new Map(
    months.map((month) => [month, { month, expenses: 0, reimbursed: 0 }]),
  )
  for (const row of rows) {
    const bucket = byMonth.get(monthKey(row.date))
    if (!bucket) continue
    const amount = parseAmount(row.amount)
    if (row.side === "expense") bucket.expenses += amount
    else bucket.reimbursed += amount
  }
  return months.map((month) => byMonth.get(month)!)
}
