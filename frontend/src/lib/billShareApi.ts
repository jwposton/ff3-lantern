import { apiFetch } from "@/lib/apiClient"
import type {
  BillShareCategoriesView,
  BillShareParty,
  BillShareReport,
  BillShareStatement,
} from "@/lib/billShare"

async function readError(res: Response, fallback: string): Promise<never> {
  let detail = fallback
  try {
    const body = (await res.json()) as { detail?: string }
    if (body.detail) detail = body.detail
  } catch {
    // keep fallback
  }
  throw new Error(detail)
}

export async function fetchBillShareParties(): Promise<BillShareParty[]> {
  const res = await apiFetch("/api/bill-share/parties")
  if (!res.ok) await readError(res, `Failed to load parties (${res.status})`)
  const json = (await res.json()) as { data: BillShareParty[] }
  return json.data
}

export async function createBillShareParty(name: string): Promise<BillShareParty> {
  const res = await apiFetch("/api/bill-share/parties", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name }),
  })
  if (!res.ok) await readError(res, `Failed to add party (${res.status})`)
  return (await res.json()) as BillShareParty
}

export async function renameBillShareParty(
  id: string,
  name: string,
): Promise<BillShareParty> {
  const res = await apiFetch(`/api/bill-share/parties/${id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name }),
  })
  if (!res.ok) await readError(res, `Failed to rename party (${res.status})`)
  return (await res.json()) as BillShareParty
}

export async function reorderBillShareParties(
  partyIds: string[],
): Promise<BillShareParty[]> {
  const res = await apiFetch("/api/bill-share/parties/order", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ party_ids: partyIds }),
  })
  if (!res.ok) await readError(res, `Failed to reorder parties (${res.status})`)
  const json = (await res.json()) as { data: BillShareParty[] }
  return json.data
}

export async function deleteBillShareParty(id: string): Promise<void> {
  const res = await apiFetch(`/api/bill-share/parties/${id}`, { method: "DELETE" })
  if (!res.ok) await readError(res, `Failed to remove party (${res.status})`)
}

export async function fetchBillShareCategories(
  start: string,
  end: string,
): Promise<BillShareCategoriesView> {
  const params = new URLSearchParams({ start, end })
  const res = await apiFetch(`/api/bill-share/categories?${params}`)
  if (!res.ok) await readError(res, `Failed to load categories (${res.status})`)
  return (await res.json()) as BillShareCategoriesView
}

export async function saveBillShareFractions(
  category: string,
  fractions: Record<string, string>,
): Promise<void> {
  const res = await apiFetch("/api/bill-share/category-fractions", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ category, fractions }),
  })
  if (!res.ok) await readError(res, `Failed to save fractions (${res.status})`)
}

export async function saveBillShareHidden(
  category: string,
  hidden: boolean,
): Promise<void> {
  const res = await apiFetch("/api/bill-share/category-hidden", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ category, hidden }),
  })
  if (!res.ok) await readError(res, `Failed to update hidden category (${res.status})`)
}

export async function reorderBillShareCategories(categories: string[]): Promise<void> {
  const res = await apiFetch("/api/bill-share/categories/order", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ categories }),
  })
  if (!res.ok) await readError(res, `Failed to reorder categories (${res.status})`)
}

export async function saveBillSharePin(
  transactionJournalId: string,
  body: {
    shares: Record<string, string>
    bill_amount: string
    category: string
    description: string
    date: string
  },
): Promise<void> {
  const res = await apiFetch(`/api/bill-share/pins/${transactionJournalId}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  })
  if (!res.ok) await readError(res, `Failed to pin journal (${res.status})`)
}

export async function clearBillSharePin(transactionJournalId: string): Promise<void> {
  const res = await apiFetch(`/api/bill-share/pins/${transactionJournalId}`, {
    method: "DELETE",
  })
  if (!res.ok) await readError(res, `Failed to clear pin (${res.status})`)
}

export async function fetchBillShareReport(params: {
  start: string
  end: string
  anchorPartyId: string
  includedPartyIds?: string[]
  showTransactions: boolean
}): Promise<BillShareReport> {
  const search = new URLSearchParams({
    start: params.start,
    end: params.end,
    anchor_party_id: params.anchorPartyId,
    show_transactions: params.showTransactions ? "true" : "false",
  })
  if (params.includedPartyIds) {
    search.set("included_party_ids", params.includedPartyIds.join(","))
  }
  const res = await apiFetch(`/api/bill-share/report?${search}`)
  if (!res.ok) await readError(res, `Failed to load report (${res.status})`)
  return (await res.json()) as BillShareReport
}

export async function saveBillShareReportPrefs(
  anchorPartyId: string,
  includedPartyIds: string[],
): Promise<void> {
  const res = await apiFetch(`/api/bill-share/report/prefs/${anchorPartyId}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ included_party_ids: includedPartyIds }),
  })
  if (!res.ok) await readError(res, `Failed to save column switches (${res.status})`)
}

export async function fetchBillShareStatements(): Promise<BillShareStatement[]> {
  const res = await apiFetch("/api/bill-share/statements")
  if (!res.ok) await readError(res, `Failed to load statements (${res.status})`)
  const json = (await res.json()) as { data: BillShareStatement[] }
  return json.data
}

export async function issueBillShareStatement(body: {
  start: string
  end: string
  anchor_party_id: string
  included_party_ids: string[]
  show_transactions: boolean
}): Promise<BillShareStatement> {
  const res = await apiFetch("/api/bill-share/statements", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  })
  if (!res.ok) await readError(res, `Failed to issue PDF (${res.status})`)
  return (await res.json()) as BillShareStatement
}

export async function downloadBillShareStatement(
  statement: BillShareStatement,
): Promise<void> {
  const res = await apiFetch(`/api/bill-share/statements/${statement.id}/pdf`)
  if (!res.ok) await readError(res, `Failed to download PDF (${res.status})`)
  const blob = await res.blob()
  const url = URL.createObjectURL(blob)
  const link = document.createElement("a")
  link.href = url
  link.download = statement.filename
  link.click()
  URL.revokeObjectURL(url)
}
