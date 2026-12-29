import { apiFetch } from "@/lib/apiClient"
import type { ReconciliationCheck } from "@/lib/reconciliation"

export type ReconciliationCheckBody = {
  name: string
  out_budgets: string[]
  out_categories: string[]
  in_categories: string[]
}

function normalizeCheck(check: ReconciliationCheck): ReconciliationCheck {
  return {
    ...check,
    out_budgets: check.out_budgets ?? [],
    out_categories: check.out_categories ?? [],
    in_categories: check.in_categories ?? [],
  }
}

export async function fetchReconciliationChecks(): Promise<ReconciliationCheck[]> {
  const res = await apiFetch("/api/reconciliation/checks")
  if (!res.ok) {
    throw new Error(`Failed to load reconciliation checks (${res.status})`)
  }
  const json = (await res.json()) as { data: ReconciliationCheck[] }
  return json.data.map(normalizeCheck)
}

export async function createReconciliationCheck(
  body: ReconciliationCheckBody,
): Promise<ReconciliationCheck> {
  const res = await apiFetch("/api/reconciliation/checks", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  })
  if (!res.ok) {
    throw new Error(`Failed to create reconciliation check (${res.status})`)
  }
  return normalizeCheck((await res.json()) as ReconciliationCheck)
}

export async function updateReconciliationCheck(
  id: string,
  body: ReconciliationCheckBody,
): Promise<ReconciliationCheck> {
  const res = await apiFetch(`/api/reconciliation/checks/${id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  })
  if (!res.ok) {
    throw new Error(`Failed to update reconciliation check (${res.status})`)
  }
  return normalizeCheck((await res.json()) as ReconciliationCheck)
}

export async function deleteReconciliationCheck(id: string): Promise<void> {
  const res = await apiFetch(`/api/reconciliation/checks/${id}`, {
    method: "DELETE",
  })
  if (!res.ok) {
    throw new Error(`Failed to delete reconciliation check (${res.status})`)
  }
}
