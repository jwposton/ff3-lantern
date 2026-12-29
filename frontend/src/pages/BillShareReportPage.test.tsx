import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import type { ReactNode } from "react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { MemoryRouter } from "react-router-dom"

import { AuthProvider } from "@/context/AuthContext"
import { BillShareReportPage } from "./BillShareReportPage"

function TestProviders({ children }: { children: ReactNode }) {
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

const PARTIES = [
  { id: "self", name: "Self", sort_order: 0, is_self: true },
  { id: "spouse", name: "Spouse", sort_order: 1, is_self: false },
  { id: "kids", name: "Kids", sort_order: 2, is_self: false },
]

describe("BillShareReportPage", () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it("renders the spouse statement and can show transactions", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input)
      if (url.includes("/api/auth/config")) {
        return new Response(
          JSON.stringify({ auth_mode: "none", secured: false }),
          { status: 200 },
        )
      }
      if (url.includes("/api/bill-share/parties")) {
        return new Response(JSON.stringify({ data: PARTIES }), { status: 200 })
      }
      if (url.includes("/api/bill-share/statements")) {
        return new Response(JSON.stringify({ data: [] }), { status: 200 })
      }
      if (url.includes("/api/bill-share/report")) {
        const show = url.includes("show_transactions=true")
        return new Response(
          JSON.stringify({
            start: "2026-03-01",
            end: "2026-03-31",
            period_label: "2026-03",
            anchor: PARTIES[1],
            parties: PARTIES,
            included_parties: [PARTIES[0], PARTIES[1]],
            included_party_ids: ["self", "spouse"],
            show_transactions: show,
            categories: [
              {
                category: "Cell",
                bill_total: "375.00",
                totals: { self: "150.00", spouse: "225.00" },
                journals: show
                  ? [
                      {
                        transaction_journal_id: "1842",
                        date: "2026-03-04",
                        description: "Verizon",
                        amount: "375.00",
                        pinned: false,
                        shares: { self: "150.00", spouse: "225.00" },
                      },
                    ]
                  : [],
              },
            ],
            months: [],
            bill_total: "375.00",
            totals: { self: "150.00", spouse: "225.00" },
            named_parties: ["Self", "Spouse"],
          }),
          { status: 200 },
        )
      }
      return new Response("not found", { status: 404 })
    })

    render(
      <TestProviders>
        <BillShareReportPage />
      </TestProviders>,
    )

    await waitFor(() => {
      expect(screen.getByText("Cell")).toBeTruthy()
    })
    expect(screen.getByText(/Parties included: Self, Spouse/)).toBeTruthy()
    expect(screen.getAllByText("40%").length).toBeGreaterThan(0)
    expect(screen.getAllByText("60%").length).toBeGreaterThan(0)
    fireEvent.click(screen.getByRole("button", { name: "Show transactions" }))
    await waitFor(() => {
      expect(screen.getByText(/Verizon/)).toBeTruthy()
    })
    expect(screen.getAllByText("40%").length).toBeGreaterThan(1)
    expect(screen.getAllByText("60%").length).toBeGreaterThan(1)
  })

  it("shows month subtotals apart from category rows", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input)
      if (url.includes("/api/auth/config")) {
        return new Response(
          JSON.stringify({ auth_mode: "none", secured: false }),
          { status: 200 },
        )
      }
      if (url.includes("/api/bill-share/parties")) {
        return new Response(JSON.stringify({ data: PARTIES }), { status: 200 })
      }
      if (url.includes("/api/bill-share/statements")) {
        return new Response(JSON.stringify({ data: [] }), { status: 200 })
      }
      if (url.includes("/api/bill-share/report")) {
        const parsed = new URL(url, "http://localhost")
        const start = parsed.searchParams.get("start") ?? ""
        const end = parsed.searchParams.get("end") ?? ""
        const multi = Boolean(start && end && start.slice(0, 7) !== end.slice(0, 7))
        return new Response(
          JSON.stringify({
            start: start || "2026-03-01",
            end: end || "2026-03-31",
            period_label: multi ? "2026-01-2026-03" : "2026-03",
            anchor: PARTIES[1],
            parties: PARTIES,
            included_parties: [PARTIES[0], PARTIES[1]],
            included_party_ids: ["self", "spouse"],
            show_transactions: false,
            categories: [
              {
                category: "Cell",
                bill_total: multi ? "750.00" : "375.00",
                totals: {
                  self: multi ? "300.00" : "150.00",
                  spouse: multi ? "450.00" : "225.00",
                },
                journals: [],
              },
            ],
            months: multi
              ? [
                  {
                    month: "2026-02",
                    bill_total: "375.00",
                    totals: { self: "150.00", spouse: "225.00" },
                  },
                  {
                    month: "2026-03",
                    bill_total: "375.00",
                    totals: { self: "150.00", spouse: "225.00" },
                  },
                ]
              : [],
            bill_total: multi ? "750.00" : "375.00",
            totals: {
              self: multi ? "300.00" : "150.00",
              spouse: multi ? "450.00" : "225.00",
            },
            named_parties: ["Self", "Spouse"],
          }),
          { status: 200 },
        )
      }
      return new Response("not found", { status: 404 })
    })

    render(
      <TestProviders>
        <BillShareReportPage />
      </TestProviders>,
    )

    await waitFor(() => {
      expect(screen.getByText("Cell")).toBeTruthy()
    })
    fireEvent.click(screen.getByRole("button", { name: "Last 3 months" }))
    await waitFor(() => {
      expect(screen.getByText("Month subtotals")).toBeTruthy()
    })
    expect(screen.getByText("February 2026")).toBeTruthy()
    expect(screen.getByText("March 2026")).toBeTruthy()
    expect(screen.queryByText("2026-02")).toBeNull()
    expect(screen.getByText("Categories")).toBeTruthy()
    expect(screen.getByText("Cell")).toBeTruthy()
    expect(screen.getByText("Total")).toBeTruthy()
    expect(screen.getAllByText("$750.00").length).toBeGreaterThan(0)
    expect(screen.getAllByText("40%").length).toBeGreaterThan(0)
    expect(screen.getAllByText("60%").length).toBeGreaterThan(0)
  })
})
