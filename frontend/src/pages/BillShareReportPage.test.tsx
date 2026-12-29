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
    fireEvent.click(screen.getByRole("button", { name: "Show transactions" }))
    await waitFor(() => {
      expect(screen.getByText(/Verizon/)).toBeTruthy()
    })
  })
})
