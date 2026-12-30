import { referenceDate } from "@/lib/appClock"

export type BillShareParty = {
  id: string
  name: string
  sort_order: number
  is_self: boolean
}

export type BillShareJournal = {
  transaction_journal_id: string
  journal_id?: string | null
  date: string
  description: string
  amount: string
  category: string
  shares: Record<string, string>
  pinned: boolean
  stale: boolean
  source: string
  orphan?: boolean
}

export type BillShareCategoryRow = {
  category: string
  hidden: boolean
  sort_order: number | null
  fractions: Record<string, string>
  has_rule: boolean
  bill_total: string
  totals: Record<string, string>
  journals: BillShareJournal[]
}

export type BillShareCategoriesView = {
  parties: BillShareParty[]
  categories: BillShareCategoryRow[]
  hidden_count: number
  orphan_pins: Array<Record<string, unknown>>
  start: string
  end: string
}

export type BillShareReport = {
  start: string
  end: string
  period_label: string
  anchor: BillShareParty
  parties: BillShareParty[]
  included_parties: BillShareParty[]
  included_party_ids: string[]
  show_transactions: boolean
  categories: Array<{
    category: string
    bill_total: string
    totals: Record<string, string>
    journals: Array<{
      transaction_journal_id: string
      date: string
      description: string
      amount: string
      pinned: boolean
      shares: Record<string, string>
    }>
  }>
  months: Array<{
    month: string
    bill_total: string
    totals: Record<string, string>
  }>
  bill_total: string
  totals: Record<string, string>
  named_parties: string[]
}

export type BillShareStatement = {
  id: string
  period_start: string
  period_end: string
  period_label: string
  anchor_party_id: string
  anchor_name: string
  included_party_ids: string[]
  included_party_names: string[]
  show_transactions: boolean
  issued_at: string
  issued_by: string | null
  filename: string
}

export type PeriodPreset = "last-month" | "this-month" | "last-3-months" | "custom"

function iso(date: Date): string {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, "0")
  const day = String(date.getDate()).padStart(2, "0")
  return `${year}-${month}-${day}`
}

function monthStart(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), 1)
}

function monthEnd(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth() + 1, 0)
}

export function periodForPreset(
  preset: PeriodPreset,
  custom?: { start: string; end: string },
): { start: string; end: string } {
  const today = referenceDate()
  if (preset === "this-month") {
    return { start: iso(monthStart(today)), end: iso(monthEnd(today)) }
  }
  if (preset === "last-3-months") {
    const start = new Date(today.getFullYear(), today.getMonth() - 2, 1)
    return { start: iso(start), end: iso(monthEnd(today)) }
  }
  if (preset === "custom" && custom?.start && custom.end) {
    return custom
  }
  const lastMonth = new Date(today.getFullYear(), today.getMonth() - 1, 1)
  return { start: iso(monthStart(lastMonth)), end: iso(monthEnd(lastMonth)) }
}

export function formatBillShareMonth(monthKey: string): string {
  const [year, month] = monthKey.split("-")
  const date = new Date(Number(year), Number(month) - 1, 1)
  if (Number.isNaN(date.getTime())) return monthKey
  return date.toLocaleDateString("en-US", { month: "long", year: "numeric" })
}

export function formatMoney(value: string | number | null | undefined): string {
  const parsed = typeof value === "number" ? value : Number.parseFloat(String(value ?? "0"))
  if (!Number.isFinite(parsed)) return "$0.00"
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
  }).format(parsed)
}

export function formatSharePercent(
  share: string | number | null | undefined,
  billTotal: string | number | null | undefined,
): string {
  const amount = parseAmount(String(share ?? "0"))
  const bill = parseAmount(String(billTotal ?? "0"))
  if (bill === 0) return "0%"
  const rounded = Math.round((amount / bill) * 1000) / 10
  return Number.isInteger(rounded) ? `${rounded}%` : `${rounded.toFixed(1)}%`
}

export function displayFraction(
  fractions: Record<string, string>,
  partyId: string,
  selfId: string,
  hasRule: boolean,
): string {
  if (!hasRule) {
    return partyId === selfId ? "1/1" : ""
  }
  const value = fractions[partyId]
  if (!value) return ""
  return value === "1" && partyId === selfId ? "1/1" : value
}

export function parseAmount(value: string): number {
  const parsed = Number.parseFloat(value)
  return Number.isFinite(parsed) ? parsed : 0
}

export function moneyFixed(value: number): string {
  return value.toFixed(2)
}

export function formatShareInput(value: string): string {
  return moneyFixed(parseAmount(value))
}

export function formatShareDrafts(
  shares: Record<string, string>,
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(shares).map(([partyId, value]) => [
      partyId,
      formatShareInput(value),
    ]),
  )
}

export function rebalanceShares(
  shares: Record<string, string>,
  changedPartyId: string,
  nextValue: string,
  total: string,
  selfId: string,
): Record<string, string> {
  const next = { ...shares, [changedPartyId]: nextValue }
  const bill = parseAmount(total)
  if (changedPartyId === selfId) {
    return next
  }
  const others = Object.entries(next)
    .filter(([partyId]) => partyId !== selfId)
    .reduce((sum, [, amount]) => sum + parseAmount(amount), 0)
  next[selfId] = moneyFixed(bill - others)
  return next
}

export function commitShareEdit(
  shares: Record<string, string>,
  changedPartyId: string,
  total: string,
  selfId: string,
): Record<string, string> {
  return rebalanceShares(
    shares,
    changedPartyId,
    formatShareInput(shares[changedPartyId] ?? ""),
    total,
    selfId,
  )
}

export function journalPinDirty(
  saved: Record<string, string>,
  draft: Record<string, string> | undefined,
  partyIds: string[],
): boolean {
  if (!draft) return false
  return partyIds.some(
    (partyId) =>
      formatShareInput(draft[partyId] ?? "") !==
      formatShareInput(saved[partyId] ?? "0"),
  )
}
