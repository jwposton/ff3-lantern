import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import type { ReactNode } from "react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { MemoryRouter } from "react-router-dom"

import { AuthProvider } from "@/context/AuthContext"
import { DateRangeProvider } from "@/context/DateRangeContext"
import { ReconciliationPage } from "./ReconciliationPage"

vi.mock("@/components/TwoSeriesBarChart", () => ({
  TwoSeriesBarChart: ({ title }: { title: string }) => <div>{title}</div>,
}))

const RANGE = { start: "2026-03-01", end: "2026-03-31" }

function TestProviders({ children }: { children: ReactNode }) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  return (
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[`/?start=${RANGE.start}&end=${RANGE.end}`]}>
        <AuthProvider>
          <DateRangeProvider>{children}</DateRangeProvider>
        </AuthProvider>
      </MemoryRouter>
    </QueryClientProvider>
  )
}

function mockFetch(options: {
  checks?: Array<{
    id: string
    name: string
    out_budgets: string[]
    out_categories: string[]
    in_categories: string[]
    sort_order: number
  }>
  rows?: unknown[]
}) {
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = String(input)
    if (url.includes("/api/auth/config")) {
      return new Response(
        JSON.stringify({ auth_mode: "none", secured: false }),
        { status: 200 },
      )
    }
    if (url.includes("/api/reconciliation/checks")) {
      return new Response(JSON.stringify({ data: options.checks ?? [] }), {
        status: 200,
      })
    }
    if (url.includes("/api/transactions/meta")) {
      return new Response(
        JSON.stringify({
          categories: [
            { id: "1", name: "DemandChain Expense" },
            { id: "2", name: "Reimbursement" },
          ],
          budgets: [{ id: "b1", name: "Reimbursable" }],
        }),
        { status: 200 },
      )
    }
    if (url.includes("/api/normalized_transactions")) {
      return new Response(JSON.stringify({ data: options.rows ?? [] }), {
        status: 200,
      })
    }
    return new Response("not found", { status: 404 })
  })
}

describe("ReconciliationPage", () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it("shows an empty state before any check exists", async () => {
    mockFetch({ checks: [] })
    render(
      <TestProviders>
        <ReconciliationPage />
      </TestProviders>,
    )
    await waitFor(() => {
      expect(screen.getByText(/No reconciliation checks yet/i)).toBeTruthy()
    })
  })

  it("renders totals from fixture rows for a saved check", async () => {
    mockFetch({
      checks: [
        {
          id: "c1",
          name: "Demand Chain",
          out_budgets: ["Reimbursable"],
          out_categories: [],
          in_categories: ["Reimbursement"],
          sort_order: 0,
        },
      ],
      rows: [
        {
          amount: "40.00",
          type: "withdrawal",
          source_account: "Checking",
          destination_account: "Vendor",
          budget: "Reimbursable",
          category: "Travel",
          date: "2026-03-10",
          description: "Supplies",
          journal_id: "1",
        },
        {
          amount: "25.00",
          type: "deposit",
          source_account: "Employer",
          destination_account: "Checking",
          category: "Reimbursement",
          date: "2026-03-20",
          description: "Payback",
          journal_id: "2",
        },
      ],
    })
    render(
      <TestProviders>
        <ReconciliationPage />
      </TestProviders>,
    )
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Demand Chain" })).toBeTruthy()
    })
    expect(screen.getByText("Spent")).toBeTruthy()
    expect(screen.getByText("Received")).toBeTruthy()
    expect(screen.getByText("Difference")).toBeTruthy()
    expect(screen.getAllByText("$40.00").length).toBeGreaterThan(0)
    expect(screen.getAllByText("$25.00").length).toBeGreaterThan(0)
    expect(screen.getByText("-$15.00")).toBeTruthy()
    expect(screen.getByText("Spent and received by month")).toBeTruthy()
  })

  it("filters category options as the user types", async () => {
    mockFetch({ checks: [] })
    render(
      <TestProviders>
        <ReconciliationPage />
      </TestProviders>,
    )
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Add check" })).toBeTruthy()
    })
    fireEvent.click(screen.getByRole("button", { name: "Add check" }))
    const inSearch = screen.getByLabelText("Search in categories")
    const inFieldset = inSearch.closest("fieldset")
    expect(inFieldset?.textContent).toContain("DemandChain Expense")
    fireEvent.change(inSearch, { target: { value: "reimb" } })
    expect(inFieldset?.textContent).toContain("Reimbursement")
    expect(inFieldset?.textContent).not.toContain("DemandChain Expense")
  })
})
