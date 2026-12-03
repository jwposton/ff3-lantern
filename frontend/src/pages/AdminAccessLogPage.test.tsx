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
  accessLog,
}: {
  secured: boolean
  me: AuthMe | null
  rows?: LogRow[]
  total?: number
  users?: LogUser[]
  configResponse?: Promise<Response>
  accessLog?: (url: URL) => { data: LogRow[]; total: number }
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
      const page = accessLog?.(parsed) ?? { data: rows, total }
      return new Response(
        JSON.stringify({
          data: page.data,
          total: page.total,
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

function lastLogUrl(): URL {
  const call = logCalls().at(-1)
  if (!call) throw new Error("no access log request")
  return new URL(call.url, "http://localhost")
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
    expect(table.textContent).toContain("Signed in")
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

  it("refetches when the event filter changes and omits event for all events", async () => {
    installFetch({ secured: true, me: systemAdminMe() })
    renderAccessLogPage()
    await screen.findByTestId("admin-access-log-event-filter")

    fireEvent.change(screen.getByTestId("admin-access-log-event-filter"), {
      target: { value: "login_failed" },
    })
    await waitFor(() => {
      const url = lastLogUrl()
      expect(url.searchParams.get("event")).toBe("login_failed")
      expect(url.searchParams.get("offset")).toBe("0")
    })
    const filtered = lastLogUrl().toString()
    expect(filtered).not.toContain("detail_json")
    expect(filtered).not.toMatch(/[?&](?:search|q)=/)

    fireEvent.change(screen.getByTestId("admin-access-log-event-filter"), {
      target: { value: "" },
    })
    await waitFor(() => {
      expect(lastLogUrl().searchParams.has("event")).toBe(false)
    })
    expect(
      screen.getByText(
        "Failed sign-ins that do not match an account stay visible only when User is All users.",
      ),
    ).toBeTruthy()
  })

  it("sends user and date filters and clears them", async () => {
    installFetch({ secured: true, me: systemAdminMe(), total: 80 })
    renderAccessLogPage()
    await screen.findByRole("option", { name: "Ada Lovelace" })

    fireEvent.click(screen.getByRole("button", { name: "Next" }))
    await waitFor(() => {
      expect(lastLogUrl().searchParams.get("offset")).toBe("50")
    })

    fireEvent.change(screen.getByTestId("admin-access-log-user-filter"), {
      target: { value: "4" },
    })
    await waitFor(() => {
      const url = lastLogUrl()
      expect(url.searchParams.get("user")).toBe("4")
      expect(url.searchParams.get("offset")).toBe("0")
    })

    fireEvent.change(screen.getByTestId("admin-access-log-date-from"), {
      target: { value: "2026-06-01" },
    })
    fireEvent.change(screen.getByTestId("admin-access-log-date-to"), {
      target: { value: "2026-06-02" },
    })
    await waitFor(() => {
      const url = lastLogUrl()
      expect(url.searchParams.get("date_from")).toBe("2026-06-01")
      expect(url.searchParams.get("date_to")).toBe("2026-06-02")
      expect(url.searchParams.get("user")).toBe("4")
      expect(url.searchParams.get("offset")).toBe("0")
    })

    fireEvent.change(screen.getByTestId("admin-access-log-user-filter"), {
      target: { value: "" },
    })
    fireEvent.change(screen.getByTestId("admin-access-log-date-from"), {
      target: { value: "" },
    })
    fireEvent.change(screen.getByTestId("admin-access-log-date-to"), {
      target: { value: "" },
    })
    await waitFor(() => {
      const url = lastLogUrl()
      expect(url.searchParams.has("user")).toBe(false)
      expect(url.searchParams.has("date_from")).toBe(false)
      expect(url.searchParams.has("date_to")).toBe(false)
    })

    fireEvent.change(screen.getByTestId("admin-access-log-event-filter"), {
      target: { value: "logout" },
    })
    await waitFor(() => {
      expect(lastLogUrl().searchParams.get("event")).toBe("logout")
    })
    fireEvent.click(screen.getByTestId("admin-access-log-clear"))
    await waitFor(() => {
      const url = lastLogUrl()
      expect(url.searchParams.has("user")).toBe(false)
      expect(url.searchParams.has("event")).toBe(false)
      expect(url.searchParams.has("date_from")).toBe(false)
      expect(url.searchParams.has("date_to")).toBe(false)
      expect(url.searchParams.get("offset")).toBe("0")
      expect(url.searchParams.get("limit")).toBe("50")
    })
  })

  it("pages with the returned limit and shows the range", async () => {
    installFetch({ secured: true, me: systemAdminMe(), total: 80 })
    renderAccessLogPage()
    await screen.findByTestId("admin-access-log-table")

    expect(screen.getByText("Showing 1\u20132 of 80")).toBeTruthy()
    expect((screen.getByRole("button", { name: "Previous" }) as HTMLButtonElement).disabled).toBe(
      true,
    )
    expect((screen.getByRole("button", { name: "Next" }) as HTMLButtonElement).disabled).toBe(
      false,
    )

    fireEvent.click(screen.getByRole("button", { name: "Next" }))
    await waitFor(() => {
      expect(lastLogUrl().searchParams.get("offset")).toBe("50")
      expect(lastLogUrl().searchParams.get("limit")).toBe("50")
    })
    expect(screen.getByText("Showing 51\u201352 of 80")).toBeTruthy()
    expect((screen.getByRole("button", { name: "Previous" }) as HTMLButtonElement).disabled).toBe(
      false,
    )

    fireEvent.click(screen.getByRole("button", { name: "Previous" }))
    await waitFor(() => {
      expect(lastLogUrl().searchParams.get("offset")).toBe("0")
    })
  })

  it("disables Next on the last page", async () => {
    installFetch({ secured: true, me: systemAdminMe() })
    renderAccessLogPage()
    await screen.findByTestId("admin-access-log-table")
    expect(screen.getByText("Showing 1\u20132 of 2")).toBeTruthy()
    expect((screen.getByRole("button", { name: "Next" }) as HTMLButtonElement).disabled).toBe(true)
  })

  it("shows the filtered empty state instead of the unfiltered copy", async () => {
    installFetch({
      secured: true,
      me: systemAdminMe(),
      accessLog: (url) =>
        url.searchParams.get("event") === "login_failed"
          ? { data: [], total: 0 }
          : { data: ROWS, total: ROWS.length },
    })
    renderAccessLogPage()
    await screen.findByTestId("admin-access-log-table")

    fireEvent.change(screen.getByTestId("admin-access-log-event-filter"), {
      target: { value: "login_failed" },
    })
    expect(await screen.findByText("No events match these filters")).toBeTruthy()
    expect(screen.getByText("Clear filters to see the full log.")).toBeTruthy()
    expect(screen.queryByText("No security events yet")).toBeNull()
    expect(screen.queryByTestId("admin-access-log-table")).toBeNull()
    expect(screen.getAllByRole("button", { name: "Clear filters" }).length).toBeGreaterThan(1)
  })
})
