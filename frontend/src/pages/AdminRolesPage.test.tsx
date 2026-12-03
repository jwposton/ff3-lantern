import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import type { ReactNode } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { MemoryRouter } from "react-router-dom"

import { AdminGate } from "@/components/admin/AdminGate"
import { Toaster } from "@/components/ui/sonner"
import { AuthProvider } from "@/context/AuthContext"
import type { AuthMe, PermissionLevel } from "@/lib/authApi"
import type { AdminRole } from "@/lib/adminApi"
import { ADMIN_RESOURCES } from "@/lib/adminResources"

import { AdminRolesPage } from "./AdminRolesPage"

type FetchCall = {
  url: string
  method: string
  credentials?: RequestCredentials
  body: unknown
}

const calls: FetchCall[] = []

function permissions(
  level: PermissionLevel,
): Record<string, PermissionLevel> {
  return Object.fromEntries(
    ADMIN_RESOURCES.map((resource) => [resource.key, level]),
  )
}

function role(partial: Partial<AdminRole> & Pick<AdminRole, "id" | "name">): AdminRole {
  return {
    slug: partial.slug ?? partial.name.toLowerCase(),
    is_system: partial.is_system ?? false,
    permissions: partial.permissions ?? permissions("none"),
    actions: partial.actions ?? {},
    ...partial,
  }
}

const SEEDED_ROLES: AdminRole[] = [
  role({ id: 2, name: "Bravo", slug: "bravo" }),
  role({ id: 1, name: "System", slug: "admin", is_system: true, permissions: permissions("write") }),
  role({ id: 3, name: "Alpha", slug: "alpha" }),
]

function systemAdminMe(): AuthMe {
  return {
    user: { id: 1, username: "admin", display_name: "Admin", role_id: 1 },
    must_change_password: false,
    is_system_admin: true,
    permissions: permissions("write"),
  }
}

function viewerMe(): AuthMe {
  return {
    user: { id: 2, username: "viewer", display_name: "Viewer", role_id: 2 },
    must_change_password: false,
    is_system_admin: false,
    permissions: permissions("read"),
  }
}

function installFetch({
  secured,
  me,
  roles = SEEDED_ROLES,
  adminResponse,
}: {
  secured: boolean
  me: AuthMe | null
  roles?: AdminRole[]
  adminResponse?: (call: FetchCall) => Response
}) {
  calls.length = 0
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input)
    const method = (init?.method ?? "GET").toUpperCase()
    if (url.includes("/api/auth/config")) {
      return new Response(
        JSON.stringify({
          auth_mode: secured ? "local" : "none",
          secured,
        }),
        { status: 200 },
      )
    }
    if (url.includes("/api/auth/refresh")) {
      if (me) return new Response(JSON.stringify({ ok: true }), { status: 200 })
      return new Response(JSON.stringify({ detail: "Not authenticated" }), {
        status: 401,
      })
    }
    if (url.includes("/api/auth/me")) {
      if (me) return new Response(JSON.stringify(me), { status: 200 })
      return new Response(JSON.stringify({ detail: "Not authenticated" }), {
        status: 401,
      })
    }
    if (url.includes("/api/admin")) {
      const call: FetchCall = {
        url,
        method,
        credentials: init?.credentials,
        body: init?.body ? JSON.parse(String(init.body)) : null,
      }
      calls.push(call)
      if (adminResponse) return adminResponse(call)
      if (method === "GET") {
        return new Response(JSON.stringify({ data: roles }), { status: 200 })
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 })
    }
    return new Response("not found", { status: 404 })
  })
}

function Providers({ children }: { children: ReactNode }) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  return (
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <AuthProvider>
          {children}
          <Toaster />
        </AuthProvider>
      </MemoryRouter>
    </QueryClientProvider>
  )
}

function renderRolesPage() {
  return render(
    <Providers>
      <AdminGate>
        <AdminRolesPage />
      </AdminGate>
    </Providers>,
  )
}

function adminCalls(method?: string): FetchCall[] {
  return calls.filter(
    (call) =>
      call.url.includes("/api/admin/roles") &&
      (method === undefined || call.method === method),
  )
}

async function openAddRole(name: string) {
  await waitFor(() => {
    expect(screen.getByTestId("admin-roles-add")).toBeTruthy()
  })
  fireEvent.click(screen.getByTestId("admin-roles-add"))
  const nameInput = await screen.findByLabelText("Name")
  fireEvent.change(nameInput, { target: { value: name } })
}

function setResourceLevel(label: string, value: string) {
  fireEvent.change(screen.getByRole("combobox", { name: `${label} level` }), {
    target: { value },
  })
}

async function saveRole() {
  fireEvent.click(screen.getByRole("button", { name: "Save role" }))
  await waitFor(() => {
    expect(
      calls.some(
        (call) =>
          call.method === "POST" &&
          call.url.includes("/api/admin/roles") &&
          !call.url.includes("/duplicate"),
      ),
    ).toBe(true)
  })
}

function lastCreateBody(): {
  name: string
  permissions: Record<string, string>
  actions: Record<string, string[]>
} {
  const create = [...calls]
    .reverse()
    .find(
      (call) =>
        call.method === "POST" &&
        call.url.includes("/api/admin/roles") &&
        !call.url.includes("/duplicate"),
    )
  expect(create).toBeTruthy()
  return create!.body as {
    name: string
    permissions: Record<string, string>
    actions: Record<string, string[]>
  }
}

beforeEach(() => {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe("AdminRolesPage", () => {
  it("shows admin tools are off and does not call the roles API when auth is off", async () => {
    installFetch({ secured: false, me: null })

    renderRolesPage()

    await waitFor(() => {
      expect(screen.getByTestId("admin-unsecured")).toBeTruthy()
    })
    expect(screen.getByText("Admin tools are off")).toBeTruthy()
    expect(adminCalls()).toEqual([])
  })

  it("shows Access denied and does not call the roles API for a non-admin", async () => {
    installFetch({ secured: true, me: viewerMe() })

    renderRolesPage()

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Access denied" })).toBeTruthy()
    })
    expect(adminCalls()).toEqual([])
  })

  it("lists the system role first, then names with localeCompare", async () => {
    installFetch({ secured: true, me: systemAdminMe() })

    renderRolesPage()

    await waitFor(() => {
      expect(screen.getByTestId("admin-roles-table")).toBeTruthy()
    })
    const rows = screen.getAllByTestId(/admin-role-row-/)
    expect(rows.map((row) => row.getAttribute("data-testid"))).toEqual([
      "admin-role-row-1",
      "admin-role-row-3",
      "admin-role-row-2",
    ])
    expect(adminCalls("GET")[0]?.credentials).toBe("include")
  })

  it("creates a role with every resource at none and no write token", async () => {
    installFetch({ secured: true, me: systemAdminMe() })
    renderRolesPage()
    await openAddRole("Auditor")
    await saveRole()

    const body = lastCreateBody()
    expect(body.name).toBe("Auditor")
    for (const resource of ADMIN_RESOURCES) {
      expect(body.permissions[resource.key]).toBe("none")
      expect(body.actions[resource.key] ?? []).not.toContain("write")
    }
    expect(calls.find((call) => call.method === "POST")?.credentials).toBe("include")
  })

  it("does not send the write token when limited is unchecked, including bill discovery", async () => {
    installFetch({ secured: true, me: systemAdminMe() })
    renderRolesPage()
    await openAddRole("Limited off")
    setResourceLevel("Bill discovery", "limited")
    expect(screen.getByRole("checkbox", { name: "Allow mutations" })).toBeTruthy()
    expect(
      (screen.getByRole("checkbox", { name: "Allow mutations" }) as HTMLInputElement)
        .checked,
    ).toBe(false)
    await saveRole()

    const body = lastCreateBody()
    expect(body.permissions.bill_discover).toBe("limited")
    expect(body.actions.bill_discover ?? []).not.toContain("write")
  })

  it("sends only the write token when limited and Allow mutations is checked", async () => {
    installFetch({ secured: true, me: systemAdminMe() })
    renderRolesPage()
    await openAddRole("Limited on")
    setResourceLevel("Dashboard", "limited")
    fireEvent.click(screen.getByRole("checkbox", { name: "Allow mutations" }))
    await saveRole()

    const body = lastCreateBody()
    expect(body.actions.dashboard).toEqual(["write"])
    expect(body.permissions.dashboard).toBe("limited")
  })

  it("drops the write token when a limited row is changed to read", async () => {
    installFetch({ secured: true, me: systemAdminMe() })
    renderRolesPage()
    await openAddRole("Back to read")
    setResourceLevel("Transactions", "limited")
    fireEvent.click(screen.getByRole("checkbox", { name: "Allow mutations" }))
    setResourceLevel("Transactions", "read")
    await saveRole()

    const body = lastCreateBody()
    expect(body.permissions.transactions).toBe("read")
    expect(body.actions.transactions ?? []).not.toContain("write")
  })

  it("drops the write token when a limited row is changed to none", async () => {
    installFetch({ secured: true, me: systemAdminMe() })
    renderRolesPage()
    await openAddRole("Back to none")
    setResourceLevel("Loans", "limited")
    fireEvent.click(screen.getByRole("checkbox", { name: "Allow mutations" }))
    setResourceLevel("Loans", "none")
    await saveRole()

    const body = lastCreateBody()
    expect(body.permissions.loans).toBe("none")
    expect(body.actions.loans ?? []).not.toContain("write")
  })

  it("duplicates a role without opening a sheet", async () => {
    installFetch({ secured: true, me: systemAdminMe() })
    renderRolesPage()

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Duplicate Alpha" })).toBeTruthy()
    })
    fireEvent.click(screen.getByRole("button", { name: "Duplicate Alpha" }))

    await waitFor(() => {
      expect(screen.getByText("Role duplicated")).toBeTruthy()
    })
    const duplicate = calls.find((call) => call.url.includes("/duplicate"))
    expect(duplicate?.method).toBe("POST")
    expect(duplicate?.url).toContain("/api/admin/roles/3/duplicate")
    expect(duplicate?.body).toEqual({ name: "Alpha copy" })
    expect(duplicate?.credentials).toBe("include")
    expect(screen.queryByRole("dialog")).toBeNull()
  })

  it("toasts a 409 delete detail and leaves the row", async () => {
    const detail = "Cannot delete role while 1 user(s) are assigned."
    installFetch({
      secured: true,
      me: systemAdminMe(),
      adminResponse: (call) => {
        if (call.method === "DELETE") {
          return new Response(JSON.stringify({ detail }), { status: 409 })
        }
        return new Response(JSON.stringify({ data: SEEDED_ROLES }), { status: 200 })
      },
    })
    renderRolesPage()

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Delete Alpha" })).toBeTruthy()
    })
    fireEvent.click(screen.getByRole("button", { name: "Delete Alpha" }))
    const confirm = await screen.findByRole("button", { name: "Delete role" })
    fireEvent.click(confirm)

    await waitFor(() => {
      expect(screen.getByText(detail)).toBeTruthy()
    })
    expect(screen.queryByRole("dialog")).toBeNull()
    expect(screen.getByTestId("admin-role-row-3")).toBeTruthy()
  })

  it("opens the system role as read-only", async () => {
    installFetch({ secured: true, me: systemAdminMe() })
    renderRolesPage()

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Edit System" })).toBeTruthy()
    })
    fireEvent.click(screen.getByRole("button", { name: "Edit System" }))

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "System admin" })).toBeTruthy()
    })
    expect((screen.getByLabelText("Name") as HTMLInputElement).disabled).toBe(true)
    expect(screen.queryByRole("checkbox", { name: "Allow mutations" })).toBeNull()
    expect(screen.queryByRole("button", { name: "Save role" })).toBeNull()
    expect(screen.getAllByRole("button", { name: "Close" }).length).toBeGreaterThan(0)
    expect(
      screen.getByText(
        "This role bypasses permissions. Its name and matrix cannot be edited, and it cannot be deleted.",
      ),
    ).toBeTruthy()
  })
})
