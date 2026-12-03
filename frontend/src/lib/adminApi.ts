import type { PermissionLevel } from "@/lib/authApi"
import { apiFetch } from "@/lib/apiClient"

const ADMIN_ERROR_FALLBACK = "Something went wrong. Try again."

export class AdminRequestError extends Error {
  status: number

  constructor(status: number, message: string) {
    super(message)
    this.name = "AdminRequestError"
    this.status = status
  }
}

export async function parseAdminError(res: Response): Promise<never> {
  let detail = ADMIN_ERROR_FALLBACK
  try {
    const json = (await res.json()) as {
      detail?: string | Array<string | { msg?: string }>
    }
    if (typeof json.detail === "string" && json.detail.trim()) {
      detail = json.detail
    } else if (Array.isArray(json.detail)) {
      const messages = json.detail
        .map((item) => {
          if (typeof item === "string") return item.trim()
          return item.msg?.trim() ?? ""
        })
        .filter((msg): msg is string => Boolean(msg))
      if (messages.length > 0) {
        detail = messages.join("; ")
      }
    }
  } catch {
    // ignore parse errors
  }
  throw new AdminRequestError(res.status, detail)
}

export type AdminRole = {
  id: number
  name: string
  slug: string
  is_system: boolean
  permissions: Record<string, PermissionLevel>
  actions: Record<string, string[]>
}

export type AdminRoleWriteBody = {
  name: string
  permissions: Record<string, PermissionLevel>
  actions: Record<string, string[]>
}

export function adminRolesQueryKey() {
  return ["admin", "roles"] as const
}

async function readJson<T>(res: Response): Promise<T> {
  if (!res.ok) {
    await parseAdminError(res)
  }
  return (await res.json()) as T
}

function jsonInit(method: string, body?: unknown): RequestInit {
  return {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  }
}

export async function fetchAdminRoles(): Promise<AdminRole[]> {
  const res = await apiFetch("/api/admin/roles")
  const payload = await readJson<{ data: AdminRole[] }>(res)
  return payload.data
}

export async function createAdminRole(
  body: AdminRoleWriteBody,
): Promise<AdminRole> {
  const res = await apiFetch("/api/admin/roles", jsonInit("POST", body))
  return readJson<AdminRole>(res)
}

export async function updateAdminRole(
  id: number,
  body: AdminRoleWriteBody,
): Promise<AdminRole> {
  const res = await apiFetch(`/api/admin/roles/${id}`, jsonInit("PUT", body))
  return readJson<AdminRole>(res)
}

export async function deleteAdminRole(id: number): Promise<void> {
  const res = await apiFetch(`/api/admin/roles/${id}`, { method: "DELETE" })
  if (!res.ok) {
    await parseAdminError(res)
  }
}

export async function duplicateAdminRole(
  id: number,
  name: string,
): Promise<AdminRole> {
  const res = await apiFetch(
    `/api/admin/roles/${id}/duplicate`,
    jsonInit("POST", { name }),
  )
  return readJson<AdminRole>(res)
}
