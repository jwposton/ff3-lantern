import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { cleanup, render, screen, waitFor } from "@testing-library/react"
import type { ReactNode } from "react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { MemoryRouter } from "react-router-dom"

import { DateRangeProvider } from "@/context/DateRangeContext"
import { ReimbursementReportPage } from "./ReimbursementReportPage"

const RANGE = { start: "2026-03-01", end: "2026-05-31" }

function TestProviders({ children }: { children: ReactNode }) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  return (
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[`/?start=${RANGE.start}&end=${RANGE.end}`]}>
        <DateRangeProvider>{children}</DateRangeProvider>
      </MemoryRouter>
    </QueryClientProvider>
  )
}

function mockFetch(options: {
  settings?: {
    expense_budget: string | null
    reimbursement_category: string | null
  }
  rows?: unknown[]
}) {
  const settings = options.settings ?? {
    expense_budget: "Reimbursable",
    reimbursement_category: "Reimbursements",
  }
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = String(input)
    if (url.includes("/api/reports/reimbursement-settings")) {
      return new Response(JSON.stringify(settings), { status: 200 })
    }
    if (url.includes("/api/transactions/meta")) {
      return new Response(
        JSON.stringify({
          categories: [{ id: "1", name: "Reimbursements" }],
          budgets: [{ id: "2", name: "Reimbursable" }],
        }),
        { status: 200 },
      )
    }
    if (url.includes("/api/normalized_transactions")) {
      return new Response(
        JSON.stringify({ data: options.rows ?? [], firefly_base_url: "https://ff.example" }),
        { status: 200 },
      )
    }
    return new Response("not found", { status: 404 })
  })
}

describe("ReimbursementReportPage", () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it("prompts when budget or category is not configured", async () => {
    mockFetch({
      settings: { expense_budget: null, reimbursement_category: null },
    })
    render(
      <TestProviders>
        <ReimbursementReportPage />
      </TestProviders>,
    )
    await waitFor(() => {
      expect(
        screen.getByText(/Choose an expense budget and a reimbursement category/i),
      ).toBeTruthy()
    })
    expect(screen.queryByText("Expenses")).toBeNull()
  })

  it("shows $0.00 summary cards when configured with no matching rows", async () => {
    mockFetch({ rows: [] })
    render(
      <TestProviders>
        <ReimbursementReportPage />
      </TestProviders>,
    )
    await waitFor(() => {
      expect(screen.getByText("Expenses")).toBeTruthy()
    })
    expect(screen.getByText("Reimbursed")).toBeTruthy()
    expect(screen.getByText("Delta")).toBeTruthy()
    expect(screen.getAllByText("$0.00").length).toBeGreaterThanOrEqual(3)
    expect(
      screen.getByText(/Expenses and reimbursements are not matched/i),
    ).toBeTruthy()
    expect(screen.queryByText("Budget")).toBeNull()
  })
})
