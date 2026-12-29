import { apiFetch } from "@/lib/apiClient"

export type ReimbursementSettings = {
  expense_budget: string | null
  reimbursement_category: string | null
}

export async function fetchReimbursementSettings(): Promise<ReimbursementSettings> {
  const res = await apiFetch("/api/reports/reimbursement-settings")
  if (!res.ok) {
    throw new Error(`Failed to load reimbursement settings (${res.status})`)
  }
  return (await res.json()) as ReimbursementSettings
}

export async function saveReimbursementSettings(
  body: ReimbursementSettings,
): Promise<ReimbursementSettings> {
  const res = await apiFetch("/api/reports/reimbursement-settings", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  })
  if (!res.ok) {
    throw new Error(`Failed to save reimbursement settings (${res.status})`)
  }
  return (await res.json()) as ReimbursementSettings
}
