import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import type { ReactNode } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { MemoryRouter } from "react-router-dom"

import { AdminGate } from "@/components/admin/AdminGate"
import { AuthProvider } from "@/context/AuthContext"
import type { AuthMe, PermissionLevel } from "@/lib/authApi"
import { pathnameUsesGlobalDateRange } from "@/lib/globalDateRangeRoutes"

import { AdminSystemLogsPage } from "./AdminSystemLogsPage"

const calls: string[] = []

function permissions(level: PermissionLevel): AuthMe["permissions"] {
  return {
    dashboard: level,
    reports: level,
    categorize: level,
    loans: level,
    bills: level,
    settings: level,
  }
}

function systemAdminMe(): AuthMe {
  return {
    user: { id: 1, username: "admin", display_name: "Admin", role_id: 1 },
    must_change_password: false,
    is_system_admin: true,
    permissions: permissions("write"),
  }
}

function installFetch(secured: boolean, me: AuthMe | null, rows: Array<Record<string, string>> = []) {
  calls.length = 0
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = String(input)
    calls.push(url)
    if (url.includes("/api/auth/config")) {
      return new Response(
        JSON.stringify({ auth_mode: secured ? "local" : "none", secured }),
        { status: 200 },
      )
    }
    if (url.includes("/api/auth/me")) {
      if (!me) return new Response("{}", { status: 401 })
      return new Response(JSON.stringify(me), { status: 200 })
    }
    if (url.includes("/api/auth/refresh")) {
      return new Response("{}", { status: me ? 200 : 401 })
    }
    if (url.includes("/api/admin/logs/download")) {
      return new Response("line\n", { status: 200 })
    }
    if (url.includes("/api/admin/logs")) {
      const parsed = new URL(url, "http://localhost")
      const level = parsed.searchParams.get("level")
      const q = parsed.searchParams.get("q")
      const visible = rows.filter((row) => {
        if (level && row.level !== level) return false
        if (q && !row.message.toLowerCase().includes(q.toLowerCase())) return false
        return true
      })
      return new Response(
        JSON.stringify({
          data: visible,
          total: visible.length,
          limit: 100,
          next_before_id: null,
        }),
        { status: 200 },
      )
    }
    return new Response("{}", { status: 200 })
  })
}

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <AuthProvider>
          <AdminGate>
            <AdminSystemLogsPage />
          </AdminGate>
        </AuthProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  if (!globalThis.ResizeObserver) {
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  }
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe("AdminSystemLogsPage", () => {
  it("stays empty and does not call the logs API when auth is off", async () => {
    installFetch(false, null)
    renderPage()
    expect(await screen.findByText("Admin tools are off")).toBeTruthy()
    expect(calls.some((url) => url.includes("/api/admin/logs"))).toBe(false)
  })

  it("filters rows and shows the empty state", async () => {
    installFetch(true, systemAdminMe(), [
      {
        id: "0:1",
        timestamp: "2026-12-03T00:00:01",
        level: "INFO",
        logger: "app",
        message: "started",
      },
    ])
    renderPage()
    expect(await screen.findByText("started")).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "ERROR" }))
    expect(await screen.findByTestId("system-logs-empty")).toBeTruthy()
    await waitFor(() => {
      expect(calls.some((url) => url.includes("level=ERROR"))).toBe(true)
    })
  })

  it("opens a live tail and downloads the log", async () => {
    installFetch(true, systemAdminMe(), [])
    const source = {
      onmessage: null as ((event: MessageEvent) => void) | null,
      close: vi.fn(),
    }
    vi.stubGlobal(
      "EventSource",
      vi.fn(function MockEventSource() {
        return source
      }),
    )
    renderPage()
    expect(await screen.findByTestId("system-logs-empty")).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "Live tail" }))
    await waitFor(() => {
      expect(EventSource).toHaveBeenCalledWith("/api/admin/logs/stream")
    })
    source.onmessage?.({ data: JSON.stringify({
      id: "0:2",
      timestamp: "2026-12-03T00:00:02",
      level: "INFO",
      logger: "app",
      message: "tailed",
    }) } as MessageEvent)
    expect(await screen.findByText("tailed")).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "Pause" }))
    expect(source.close).toHaveBeenCalled()
    URL.createObjectURL = vi.fn(() => "blob:log")
    URL.revokeObjectURL = vi.fn()
    fireEvent.click(screen.getByRole("button", { name: "Download" }))
    await waitFor(() => {
      expect(calls.some((url) => url.includes("/api/admin/logs/download?lines=1000"))).toBe(true)
    })
  })

  it("is outside the global date range", () => {
    expect(pathnameUsesGlobalDateRange("/manage/admin/logs")).toBe(false)
  })
})
