import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import type { ReactNode } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { MemoryRouter } from "react-router-dom"

import { AdminGate } from "@/components/admin/AdminGate"
import { Toaster } from "@/components/ui/sonner"
import { AuthProvider } from "@/context/AuthContext"
import type { AdminRole, AdminUser } from "@/lib/adminApi"
import type { AuthMe, PermissionLevel } from "@/lib/authApi"
import { ADMIN_RESOURCES } from "@/lib/adminResources"

import { AdminUsersPage } from "./AdminUsersPage"

const PASSWORD = "lantern-pass-12"

type FetchCall = {
  url: string
  method: string
  credentials?: RequestCredentials
  body: unknown
}

const calls: FetchCall[] = []
const seenUrls: string[] = []

function permissions(level: PermissionLevel): Record<string, PermissionLevel> {
  return Object.fromEntries(ADMIN_RESOURCES.map((resource) => [resource.key, level]))
}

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

function makeRole(id: number, name: string): AdminRole {
  return {
    id,
    name,
    slug: name.toLowerCase(),
    is_system: id === 1,
    permissions: permissions(id === 1 ? "write" : "read"),
    actions: {},
  }
}

function makeUser(partial: Partial<AdminUser> & Pick<AdminUser, "id" | "username">): AdminUser {
  return {
    display_name: null,
    role_id: 2,
    role_name: "Viewer",
    enabled: true,
    must_change_password: false,
    created_at: "2026-01-01T00:00:00Z",
    last_login_at: null,
    ...partial,
  }
}

const ROLES = [makeRole(1, "System"), makeRole(2, "Viewer")]

function installFetch({
  secured,
  me,
  users = [makeUser({ id: 4, username: "ada", display_name: "Ada Lovelace" })],
  onPatch,
}: {
  secured: boolean
  me: AuthMe | null
  users?: AdminUser[]
  onPatch?: (call: FetchCall, users: AdminUser[]) => Response | null
}) {
  calls.length = 0
  seenUrls.length = 0
  const directory = users.map((user) => ({ ...user }))
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input)
    const method = (init?.method ?? "GET").toUpperCase()
    seenUrls.push(url)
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
      return new Response(JSON.stringify({ detail: "Not authenticated" }), { status: 401 })
    }
    if (url.includes("/api/auth/me")) {
      if (me) return new Response(JSON.stringify(me), { status: 200 })
      return new Response(JSON.stringify({ detail: "Not authenticated" }), { status: 401 })
    }
    if (url.includes("/api/admin")) {
      const call: FetchCall = {
        url,
        method,
        credentials: init?.credentials,
        body: init?.body ? JSON.parse(String(init.body)) : null,
      }
      calls.push(call)
      if (url.includes("/api/admin/roles")) {
        return new Response(JSON.stringify({ data: ROLES }), { status: 200 })
      }
      if (url.includes("reset-password")) {
        return new Response(JSON.stringify({ ok: true }), { status: 200 })
      }
      if (url.includes("/api/admin/users") && method === "PATCH") {
        const blocked = onPatch?.(call, directory)
        if (blocked) return blocked
        const id = Number(url.match(/\/users\/(\d+)/)?.[1])
        const user = directory.find((item) => item.id === id)
        const body = call.body as {
          enabled?: boolean
          role_id?: number
          display_name?: string | null
        }
        if (user) {
          if (body.enabled !== undefined) user.enabled = body.enabled
          if (body.role_id !== undefined) {
            user.role_id = body.role_id
            user.role_name = ROLES.find((role) => role.id === body.role_id)?.name ?? user.role_name
          }
          if (body.display_name !== undefined) user.display_name = body.display_name
        }
        return new Response(JSON.stringify(user), { status: 200 })
      }
      if (url.includes("/api/admin/users") && method === "POST") {
        return new Response(JSON.stringify({ id: 9, username: "new" }), { status: 201 })
      }
      if (url.includes("/api/admin/users") && method === "GET") {
        return new Response(JSON.stringify({ data: directory }), { status: 200 })
      }
    }
    return new Response("not found", { status: 404 })
  })
}

function userCalls(method?: string): FetchCall[] {
  return calls.filter(
    (call) =>
      call.url.includes("/api/admin/users") &&
      (method === undefined || call.method === method),
  )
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

function renderUsersPage() {
  return render(
    <Providers>
      <AdminGate>
        <AdminUsersPage />
      </AdminGate>
    </Providers>,
  )
}

async function openAddUser() {
  await waitFor(() => {
    expect(screen.getByTestId("admin-users-add")).toBeTruthy()
  })
  fireEvent.click(screen.getByTestId("admin-users-add"))
  await screen.findByLabelText("Username")
}

function fillPasswords(password: string, confirm = password) {
  fireEvent.change(screen.getByLabelText("Password"), { target: { value: password } })
  fireEvent.change(screen.getByLabelText("Confirm password"), { target: { value: confirm } })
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
  expect(seenUrls.some((url) => url.includes("/api/auth/login"))).toBe(false)
  cleanup()
  vi.restoreAllMocks()
})

describe("AdminUsersPage", () => {
  it("shows admin tools are off and does not call the users API when auth is off", async () => {
    installFetch({ secured: false, me: null })
    renderUsersPage()

    await waitFor(() => {
      expect(screen.getByTestId("admin-unsecured")).toBeTruthy()
    })
    expect(userCalls()).toEqual([])
  })

  it("shows Access denied and does not call the users API for a non-admin", async () => {
    installFetch({ secured: true, me: viewerMe() })
    renderUsersPage()

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Access denied" })).toBeTruthy()
    })
    expect(userCalls()).toEqual([])
  })

  it("creates a user with display name, role, and password", async () => {
    installFetch({ secured: true, me: systemAdminMe(), users: [] })
    renderUsersPage()
    await openAddUser()
    fireEvent.change(screen.getByLabelText("Username"), { target: { value: "ada" } })
    fireEvent.change(screen.getByLabelText("Display name"), {
      target: { value: "Ada Lovelace" },
    })
    fireEvent.change(screen.getByRole("combobox", { name: "Role" }), {
      target: { value: "2" },
    })
    fillPasswords(PASSWORD)
    fireEvent.click(screen.getByRole("button", { name: "Save user" }))

    await waitFor(() => {
      expect(userCalls("POST").length).toBe(1)
    })
    const post = userCalls("POST")[0]
    expect(post?.credentials).toBe("include")
    expect(post?.body).toEqual({
      username: "ada",
      password: PASSWORD,
      role_id: 2,
      display_name: "Ada Lovelace",
    })
  })

  it("omits display name when it is empty", async () => {
    installFetch({ secured: true, me: systemAdminMe(), users: [] })
    renderUsersPage()
    await openAddUser()
    fireEvent.change(screen.getByLabelText("Username"), { target: { value: "ada" } })
    fireEvent.change(screen.getByRole("combobox", { name: "Role" }), {
      target: { value: "2" },
    })
    fillPasswords(PASSWORD)
    fireEvent.click(screen.getByRole("button", { name: "Save user" }))

    await waitFor(() => {
      expect(userCalls("POST").length).toBe(1)
    })
    expect(userCalls("POST")[0]?.body).toEqual({
      username: "ada",
      password: PASSWORD,
      role_id: 2,
    })
  })

  it("blocks mismatched passwords before the request", async () => {
    installFetch({ secured: true, me: systemAdminMe(), users: [] })
    renderUsersPage()
    await openAddUser()
    fireEvent.change(screen.getByLabelText("Username"), { target: { value: "ada" } })
    fireEvent.change(screen.getByRole("combobox", { name: "Role" }), {
      target: { value: "2" },
    })
    fillPasswords(PASSWORD, "lantern-pass-99")
    fireEvent.click(screen.getByRole("button", { name: "Save user" }))

    expect(screen.getByText("Passwords do not match.")).toBeTruthy()
    expect(userCalls("POST")).toEqual([])
  })

  it("blocks a password longer than 72 bytes before the request", async () => {
    const tooLong = "a".repeat(73)
    installFetch({ secured: true, me: systemAdminMe(), users: [] })
    renderUsersPage()
    await openAddUser()
    fireEvent.change(screen.getByLabelText("Username"), { target: { value: "ada" } })
    fireEvent.change(screen.getByRole("combobox", { name: "Role" }), {
      target: { value: "2" },
    })
    fillPasswords(tooLong)
    fireEvent.click(screen.getByRole("button", { name: "Save user" }))

    expect(screen.getByText("Password must be at most 72 bytes.")).toBeTruthy()
    expect(userCalls("POST")).toEqual([])
  })

  it("resets a Lantern password without echoing it", async () => {
    installFetch({ secured: true, me: systemAdminMe() })
    renderUsersPage()

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Reset password for ada" })).toBeTruthy()
    })
    fireEvent.click(screen.getByRole("button", { name: "Reset password for ada" }))
    await screen.findByText(/Sets a Lantern password for ada/)
    fillPasswords(PASSWORD)
    fireEvent.click(screen.getByRole("button", { name: "Reset password" }))

    await waitFor(() => {
      expect(screen.getByText("Password reset")).toBeTruthy()
    })
    const reset = calls.find((call) => call.url.includes("/reset-password"))
    expect(reset?.method).toBe("POST")
    expect(reset?.url).toContain("/api/admin/users/4/reset-password")
    expect(reset?.credentials).toBe("include")
    expect(reset?.body).toEqual({ new_password: PASSWORD })
    const toast = screen.getByText("Password reset")
    expect(toast.textContent).toBe("Password reset")
    expect(toast.textContent).not.toContain(PASSWORD)
    expect(toast.closest("[data-sonner-toast]")?.textContent ?? "").not.toContain(PASSWORD)
  })

  it("disables a user after confirmation and shows Disabled", async () => {
    installFetch({ secured: true, me: systemAdminMe() })
    renderUsersPage()

    await waitFor(() => {
      expect(screen.getByTestId("admin-user-status").textContent).toBe("Enabled")
    })
    fireEvent.click(screen.getByRole("button", { name: "Disable" }))
    expect(screen.getByRole("heading", { name: "Disable user?" })).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "Disable user" }))

    await waitFor(() => {
      expect(screen.getByTestId("admin-user-status").textContent).toBe("Disabled")
    })
    const patch = userCalls("PATCH")[0]
    expect(patch?.credentials).toBe("include")
    expect(patch?.body).toEqual({ enabled: false })
    expect(screen.getByText("User disabled")).toBeTruthy()
  })

  it("enables a user without a confirmation dialog", async () => {
    installFetch({
      secured: true,
      me: systemAdminMe(),
      users: [makeUser({ id: 4, username: "ada", enabled: false })],
    })
    renderUsersPage()

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Enable" })).toBeTruthy()
    })
    expect(screen.getByTestId("admin-user-status").textContent).toBe("Disabled")
    fireEvent.click(screen.getByRole("button", { name: "Enable" }))
    expect(screen.queryByRole("heading", { name: "Disable user?" })).toBeNull()
    expect(screen.queryByRole("alertdialog")).toBeNull()

    await waitFor(() => {
      expect(screen.getByTestId("admin-user-status").textContent).toBe("Enabled")
    })
    expect(userCalls("PATCH")[0]?.body).toEqual({ enabled: true })
    expect(userCalls("PATCH")[0]?.credentials).toBe("include")
  })

  it("toasts a last-admin 403 and keeps the Enabled badge", async () => {
    const detail = "Cannot disable the last enabled system admin."
    installFetch({
      secured: true,
      me: systemAdminMe(),
      onPatch: (call) => {
        const body = call.body as { enabled?: boolean }
        if (body.enabled === false) {
          return new Response(JSON.stringify({ detail }), { status: 403 })
        }
        return null
      },
    })
    renderUsersPage()

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Disable" })).toBeTruthy()
    })
    fireEvent.click(screen.getByRole("button", { name: "Disable" }))
    fireEvent.click(await screen.findByRole("button", { name: "Disable user" }))

    await waitFor(() => {
      expect(screen.getByText(detail)).toBeTruthy()
    })
    expect(screen.queryByRole("alertdialog")).toBeNull()
    expect(screen.getByTestId("admin-user-status").textContent).toBe("Enabled")
  })

  it("keeps an edit 403 inline and leaves the sheet open", async () => {
    const detail = "Cannot remove the last system admin."
    installFetch({
      secured: true,
      me: systemAdminMe(),
      onPatch: () => new Response(JSON.stringify({ detail }), { status: 403 }),
    })
    renderUsersPage()

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Edit ada" })).toBeTruthy()
    })
    fireEvent.click(screen.getByRole("button", { name: "Edit ada" }))
    await screen.findByRole("heading", { name: "Edit user" })
    fireEvent.click(screen.getByRole("button", { name: "Save user" }))

    await waitFor(() => {
      expect(screen.getByText(detail)).toBeTruthy()
    })
    expect(screen.getByRole("heading", { name: "Edit user" })).toBeTruthy()
    expect(screen.getByTestId("admin-user-status").textContent).toBe("Enabled")
  })
})
