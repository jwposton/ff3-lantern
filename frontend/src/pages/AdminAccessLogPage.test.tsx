import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import type { ReactNode } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  createMemoryRouter,
  MemoryRouter,
  RouterProvider,
  type RouteObject,
} from "react-router-dom"

import { AdminGate } from "@/components/admin/AdminGate"
import { TooltipProvider } from "@/components/ui/tooltip"
import { AuthProvider } from "@/context/AuthContext"
import type { AuthMe, PermissionLevel } from "@/lib/authApi"
import { pathnameUsesGlobalDateRange } from "@/lib/globalDateRangeRoutes"
import { ADMIN_RESOURCES } from "@/lib/adminResources"
import { router } from "@/routes"

import { AdminAccessLogPage } from "./AdminAccessLogPage"

type FetchCall = {
  url: string
  method: string
  credentials?: RequestCredentials
}

type LogUser = {
  id: number
  username: string
  display_name: string | null
}

type LogRow = {
  id: number
  occurred_at: string
  event_type: string
  user_id: number | null
  actor_user_id: number | null
  ip_address: string | null
  user_agent: string | null
  detail_json: string | null
}

const OCCURRED_AT = "2026-06-15T14:30:00.000Z"

const USERS: LogUser[] = [
  { id: 4, username: "ada", display_name: "Ada Lovelace" },
]

const ROWS: LogRow[] = [
  {
    id: 7,
    occurred_at: OCCURRED_AT,
    event_type: "login_success",
    user_id: 4,
    actor_user_id: null,
    ip_address: "10.0.0.8",
    user_agent: "Mozilla/5.0 Test",
    detail_json: JSON.stringify({ result: "ok" }),
  },
  {
    id: 8,
    occurred_at: "2026-06-15T13:00:00.000Z",
    event_type: "login_failed",
    user_id: 99,
    actor_user_id: 4,
    ip_address: null,
    user_agent: "",
    detail_json: "<xss-marker>nope</xss-marker>",
  },
]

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

function installFetch({
  secured,
  me,
  rows = ROWS,
  total = rows.length,
  users = USERS,
  configResponse,
}: {
  secured: boolean
  me: AuthMe | null
  rows?: LogRow[]
  total?: number
  users?: LogUser[]
  configResponse?: Promise<Response>
}) {
  calls.length = 0
  seenUrls.length = 0
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input)
    const method = (init?.method ?? "GET").toUpperCase()
    seenUrls.push(url)
    if (url.includes("/api/auth/config")) {
      if (configResponse) return configResponse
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
    if (url.includes("/api/admin/access-log") || url.includes("/api/admin/users")) {
      calls.push({
        url,
        method,
        credentials: init?.credentials,
      })
    }
    if (url.includes("/api/admin/access-log")) {
      const parsed = new URL(url, "http://localhost")
      const offset = Number(parsed.searchParams.get("offset") ?? "0")
      const limit = Number(parsed.searchParams.get("limit") ?? "50")
      return new Response(
        JSON.stringify({
          data: rows.slice(offset, offset + rows.length),
          total,
          limit,
          offset,
        }),
        { status: 200 },
      )
    }
    if (url.includes("/api/admin/users")) {
      return new Response(JSON.stringify({ data: users }), { status: 200 })
    }
    if (url.includes("/health")) {
      return new Response(
        JSON.stringify({
          status: "ok",
          firefly_base_url_configured: false,
          firefly_api_token_configured: false,
          openrouter_configured: false,
          sidecar_writable: true,
          payment_worksheet_enabled: false,
        }),
        { status: 200 },
      )
    }
    return new Response(JSON.stringify({ data: [], meta: { count: 0 } }), { status: 200 })
  })
}

function adminCalls(): FetchCall[] {
  return calls.filter(
    (call) =>
      call.url.includes("/api/admin/access-log") || call.url.includes("/api/admin/users"),
  )
}

function logCalls(): FetchCall[] {
  return calls.filter((call) => call.url.includes("/api/admin/access-log"))
}

function Providers({ children }: { children: ReactNode }) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  return (
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <AuthProvider>{children}</AuthProvider>
      </MemoryRouter>
    </QueryClientProvider>
  )
}

function renderAccessLogPage() {
  return render(
    <Providers>
      <AdminGate>
        <AdminAccessLogPage />
      </AdminGate>
    </Providers>,
  )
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
  if (!globalThis.ResizeObserver) {
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  }
})

afterEach(() => {
  expect(seenUrls.some((url) => url.includes("/api/auth/login"))).toBe(false)
  cleanup()
  vi.restoreAllMocks()
})

describe("AdminAccessLogPage", () => {
  it("shows Loading… and does not call admin APIs while auth is loading", async () => {
    let releaseConfig!: (response: Response) => void
    const configResponse = new Promise<Response>((resolve) => {
      releaseConfig = resolve
    })
    installFetch({
      secured: true,
      me: systemAdminMe(),
      configResponse,
    })
    renderAccessLogPage()

    expect(screen.getByText("Loading…")).toBeTruthy()
    expect(adminCalls()).toEqual([])

    releaseConfig(
      new Response(JSON.stringify({ auth_mode: "local", secured: true }), { status: 200 }),
    )
    await screen.findByTestId("admin-access-log-table")
  })

  it("shows admin tools are off and does not call admin APIs when auth is off", async () => {
    installFetch({ secured: false, me: null })
    renderAccessLogPage()

    await waitFor(() => {
      expect(screen.getByTestId("admin-unsecured")).toBeTruthy()
    })
    expect(screen.getByText("Admin tools are off")).toBeTruthy()
    expect(screen.getByText(/this screen is inactive/i)).toBeTruthy()
    expect(screen.queryByTestId("admin-access-log-table")).toBeNull()
    expect(adminCalls()).toEqual([])
  })

  it("shows Access denied and does not call admin APIs for a non-admin", async () => {
    installFetch({ secured: true, me: viewerMe() })
    renderAccessLogPage()

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Access denied" })).toBeTruthy()
    })
    expect(screen.queryByTestId("admin-access-log-table")).toBeNull()
    expect(adminCalls()).toEqual([])
  })

  it("renders access-log rows in API order for a system admin", async () => {
    installFetch({ secured: true, me: systemAdminMe() })
    renderAccessLogPage()

    const table = await screen.findByTestId("admin-access-log-table")
    const when = new Date(OCCURRED_AT).toLocaleString(undefined, {
      dateStyle: "medium",
      timeStyle: "short",
    })
    expect(screen.getByRole("heading", { name: "Access log" })).toBeTruthy()
    expect(await screen.findByText(when)).toBeTruthy()
    expect(screen.getByText("Signed in")).toBeTruthy()
    expect(screen.getAllByText("Ada Lovelace").length).toBeGreaterThan(0)
    expect(screen.getByText("User 99")).toBeTruthy()
    expect(screen.getByText("10.0.0.8")).toBeTruthy()
    expect(screen.getAllByText("—").length).toBeGreaterThan(0)

    const text = table.textContent ?? ""
    expect(text.indexOf("Signed in")).toBeLessThan(text.indexOf("Sign-in failed"))

    await waitFor(() => {
      expect(logCalls().length).toBeGreaterThan(0)
    })
    const request = logCalls()[0]
    const url = new URL(request.url, "http://localhost")
    expect(request.method).toBe("GET")
    expect(request.credentials).toBe("include")
    expect(url.pathname).toBe("/api/admin/access-log")
    expect(url.searchParams.get("limit")).toBe("50")
    expect(url.searchParams.get("offset")).toBe("0")
    expect([...url.searchParams.keys()].sort()).toEqual(["limit", "offset"])
    expect(calls.some((call) => call.url.includes("/api/admin/users") && call.credentials === "include")).toBe(
      true,
    )
  })

  it("shows detail as text and keeps only one row expanded", async () => {
    installFetch({ secured: true, me: systemAdminMe() })
    renderAccessLogPage()
    await screen.findByTestId("admin-access-log-table")

    fireEvent.click(screen.getByRole("button", { name: "Show detail 8" }))
    expect(screen.getByText("<xss-marker>nope</xss-marker>")).toBeTruthy()
    expect(document.querySelector("xss-marker")).toBeNull()

    fireEvent.click(screen.getByRole("button", { name: "Show detail 7" }))
    expect(screen.queryByText("<xss-marker>nope</xss-marker>")).toBeNull()
    expect(screen.getByText(/"result": "ok"/)).toBeTruthy()
    expect(screen.getByText(/User agent: Mozilla\/5.0 Test/)).toBeTruthy()
    expect(document.querySelector("xss-marker")).toBeNull()

    fireEvent.click(screen.getByRole("button", { name: "Hide detail 7" }))
    expect(screen.queryByText(/"result": "ok"/)).toBeNull()
    expect(screen.queryByText(/User agent: Mozilla\/5.0 Test/)).toBeNull()
  })

  it("renders on a direct visit and is outside the global date range", async () => {
    installFetch({ secured: true, me: systemAdminMe() })
    const memory = createMemoryRouter(router.routes as RouteObject[], {
      initialEntries: ["/manage/admin/access-log"],
    })
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    })
    render(
      <QueryClientProvider client={queryClient}>
        <AuthProvider>
          <TooltipProvider>
            <RouterProvider router={memory} />
          </TooltipProvider>
        </AuthProvider>
      </QueryClientProvider>,
    )

    expect(await screen.findByRole("heading", { name: "Access log" })).toBeTruthy()
    expect(screen.queryByLabelText("Start date")).toBeNull()
    expect(pathnameUsesGlobalDateRange("/manage/admin/access-log")).toBe(false)
  })
})
