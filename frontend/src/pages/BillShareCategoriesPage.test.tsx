import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import type { ReactNode } from "react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { MemoryRouter } from "react-router-dom"

import { AuthProvider } from "@/context/AuthContext"
import { BillShareCategoriesPage } from "./BillShareCategoriesPage"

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

describe("BillShareCategoriesPage", () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it("shows category fractions and a stale pin after opening the row", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input)
      if (url.includes("/api/auth/config")) {
        return new Response(
          JSON.stringify({ auth_mode: "none", secured: false }),
          { status: 200 },
        )
      }
      if (url.includes("/api/bill-share/categories")) {
        return new Response(
          JSON.stringify({
            parties: [
              { id: "self", name: "Self", sort_order: 0, is_self: true },
              { id: "spouse", name: "Spouse", sort_order: 1, is_self: false },
            ],
            hidden_count: 1,
            orphan_pins: [],
            start: "2026-03-01",
            end: "2026-03-31",
            categories: [
              {
                category: "Cell",
                hidden: false,
                sort_order: 0,
                fractions: { self: "2/5", spouse: "3/5" },
                has_rule: true,
                bill_total: "375.00",
                totals: { self: "150.00", spouse: "225.00" },
                journals: [
                  {
                    transaction_journal_id: "1842",
                    date: "2026-03-04",
                    description: "Verizon",
                    amount: "375.00",
                    category: "Cell",
                    shares: { self: "150.00", spouse: "225.00" },
                    pinned: false,
                    stale: true,
                    source: "category",
                  },
                ],
              },
            ],
          }),
          { status: 200 },
        )
      }
      return new Response("not found", { status: 404 })
    })

    render(
      <TestProviders>
        <BillShareCategoriesPage />
      </TestProviders>,
    )

    await waitFor(() => {
      expect(screen.getByText("Cell")).toBeTruthy()
    })
    expect(screen.getByText("1 hidden")).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "Cell" }))
    await waitFor(() => {
      expect(screen.getByText(/stale pin/)).toBeTruthy()
    })
  })
})
