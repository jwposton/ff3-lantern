import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import type { ReactNode } from "react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { MemoryRouter, Route, Routes } from "react-router-dom"

import { AuthProvider } from "@/context/AuthContext"
import { TooltipProvider } from "@/components/ui/tooltip"
import { BillsDetailPage } from "./BillsDetailPage"
import type {
  BillForecast,
  BillHistoryEnvelope,
  PaymentWorksheetEnvelope,
  RegisteredBillListItem,
} from "@/lib/paymentRunApi"

const EMPTY_WORKSHEET: PaymentWorksheetEnvelope = {
  month: "2026-07",
  refreshed_at: null,
  buckets: [
    {
      id: "checking",
      label: "Checking",
      sort_order: 0,
      reported_balance: "5000.00",
      user_balance: "5000.00",
      user_balance_override: false,
      planned_outflows: "0.00",
      remaining: "5000.00",
    },
  ],
  credit_cards: [],
  excluded_credit_cards: [],
  bills: [],
  liabilities: [],
  excluded_liabilities: [],
  bill_groups: [],
  section_subtotals: {
    bills: { owed: "0.00", due: "0.00", planned_cash: "0.00" },
    liabilities: { owed: "0.00", due: "0.00", planned_cash: "0.00" },
    credit_cards: { planned_cash: "0.00" },
  },
  grand_totals: {
    owed: "0.00",
    due: "0.00",
    planned_cash: "0.00",
    planned_total: "0.00",
    breakdown: {
      owed: { liabilities: "0.00", revolving: "0.00" },
      due: { cash: "0.00", credit: "0.00" },
      planned: { cash: "0.00", credit: "0.00" },
      due_planned: {
        liabilities: {
          cash: { due: "0.00", planned: "0.00" },
          credit: { due: "0.00", planned: "0.00" },
        },
        bills: {
          cash: { due: "0.00", planned: "0.00" },
          credit: { due: "0.00", planned: "0.00" },
        },
        credit_card_pmts: {
          cash: { due: "0.00", planned: "0.00" },
          credit: { due: "0.00", planned: "0.00" },
        },
      },
    },
  },
  shortfall: false,
  totals: {
    reported_balance: "5000.00",
    user_balance: "5000.00",
    remaining: "5000.00",
  },
}

const HEALTH_ENABLED = {
  status: "ok",
  firefly_base_url_configured: true,
  firefly_api_token_configured: true,
  openrouter_configured: false,
  sidecar_writable: true,
  payment_worksheet_enabled: true,
}

const BILL_ALPHA: RegisteredBillListItem = {
  registry_id: 1,
  row_label: "Internet",
  firefly_bill_id: "11",
  worksheet_section: "bills",
  payment_rail: "cash",
  amount_mode: "auto",
}

const BILL_BETA: RegisteredBillListItem = {
  registry_id: 2,
  row_label: "Electric",
  firefly_bill_id: "10",
  worksheet_section: "bills",
  payment_rail: "cash",
  amount_mode: "auto",
}

const BILL_CC: RegisteredBillListItem = {
  registry_id: 3,
  row_label: "Visa Payment",
  firefly_bill_id: "12",
  worksheet_section: "bills",
  payment_rail: "credit_card",
  amount_mode: "auto",
}

const BILL_INTERMITTENT: RegisteredBillListItem = {
  registry_id: 4,
  row_label: "Heating oil",
  firefly_bill_id: "13",
  worksheet_section: "bills",
  payment_rail: "cash",
  amount_mode: "intermittent",
}

const MOCK_FORECAST: BillForecast = {
  month: "2026-07",
  likelihood: "possible",
  suggested_amount: "405.00",
  basis: "average of 3 recent payments",
  n: 3,
  lookback_months: 24,
  seasonal: {
    detected: true,
    active_months: [10, 11, 12, 1, 2, 3],
    active_month_labels: "Oct–Mar",
  },
  cadence_label: "seasonal",
  last_payment_date: "2026-03-05",
  note: "Advisory — verify before planning",
}

const MOCK_HISTORY: BillHistoryEnvelope = {
  registry_id: 1,
  row_label: "Internet",
  firefly_bill_id: "11",
  firefly_base_url: "https://firefly.example.com",
  window: { start: "2025-08-01", end: "2026-07-03" },
  total: "1200.00",
  calendar_average: "100.00",
  active_month_average: "600.00",
  active_month_count: 2,
  monthly_totals: [],
  transactions: [
    {
      journal_id: "501",
      date: "2026-06-15",
      description: "Monthly internet",
      payee: "ISP Co",
      amount: "79.99",
    },
    {
      journal_id: "502",
      date: "2026-05-15",
      description: "Monthly internet",
      payee: null,
      amount: "79.99",
    },
  ],
}

function TestProviders({
  children,
  initialEntry = "/manage/bills/1",
}: {
  children: ReactNode
  initialEntry?: string
}) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  return (
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <TooltipProvider>
          <MemoryRouter initialEntries={[initialEntry]}>
            <Routes>
              <Route path="/manage/bills" element={children} />
              <Route path="/manage/bills/:registryId" element={children} />
            </Routes>
          </MemoryRouter>
        </TooltipProvider>
      </AuthProvider>
    </QueryClientProvider>
  )
}

function mockFetch(options: {
  bills?: RegisteredBillListItem[]
  history?: BillHistoryEnvelope | null
  historyStatus?: number
  historyStatusesByRegistry?: Record<string, number>
  worksheet?: PaymentWorksheetEnvelope
  availableBills?: { id: string; name: string }[]
}) {
  const billsState = [...(options.bills ?? [BILL_ALPHA, BILL_BETA])]
  const worksheet = options.worksheet ?? EMPTY_WORKSHEET
  const availableBills = options.availableBills ?? [
    { id: "99", name: "Trash service" },
  ]
  let billsFetchCalls = 0
  const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input)
    const method = init?.method ?? "GET"
    if (url.includes("/health")) {
      return new Response(JSON.stringify(HEALTH_ENABLED), { status: 200 })
    }
    if (url.includes("/api/categorize/meta")) {
      return new Response(JSON.stringify({ categories: [], budgets: [] }), {
        status: 200,
      })
    }
    if (url.includes("/api/payment-run?") && !url.includes("bill-suggestions")) {
      return new Response(JSON.stringify(worksheet), { status: 200 })
    }
    if (url.includes("/api/payment-run/available")) {
      return new Response(JSON.stringify({ data: availableBills }), { status: 200 })
    }
    if (url.includes("/api/payment-run/bills/register") && method === "POST") {
      return new Response(
        JSON.stringify({
          id: 42,
          firefly_bill_id: "99",
          worksheet_section: "bills",
          funding_bucket_key: "checking",
          amount_mode: "recurring",
          planned_sync: "auto",
          payment_rail: "bank",
          counts_toward_cash_plan: true,
          rule_id: "1",
          row_label: "Trash service",
          credit_card_account_id: null,
        }),
        { status: 200 },
      )
    }
    if (url.match(/\/api\/payment-run\/bills\/\d+\/history/)) {
      const match = url.match(/\/api\/payment-run\/bills\/(\d+)\/history/)
      const registryId = match?.[1] ?? ""
      const mappedStatus = options.historyStatusesByRegistry?.[registryId]
      if (mappedStatus && mappedStatus >= 400) {
        return new Response("not found", { status: mappedStatus })
      }
      if (options.historyStatus && options.historyStatus >= 400) {
        return new Response("not found", { status: options.historyStatus })
      }
      return new Response(JSON.stringify(options.history ?? MOCK_HISTORY), {
        status: 200,
      })
    }
    if (url.match(/\/api\/payment-run\/bills\/\d+$/) && method === "DELETE") {
      const match = url.match(/\/api\/payment-run\/bills\/(\d+)$/)
      const registryId = Number.parseInt(match?.[1] ?? "", 10)
      const idx = billsState.findIndex((row) => row.registry_id === registryId)
      if (idx >= 0) {
        billsState.splice(idx, 1)
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 })
    }
    if (url.includes("/api/payment-run/bills") && !url.includes("/history")) {
      billsFetchCalls += 1
      return new Response(JSON.stringify({ data: billsState }), { status: 200 })
    }
    return new Response("not found", { status: 404 })
  })
  return { fetchSpy, getBillsFetchCalls: () => billsFetchCalls }
}

describe("BillsDetailPage picker", () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it("renders Bill history title and bill names in picker", async () => {
    mockFetch({ bills: [BILL_ALPHA, BILL_BETA, BILL_CC] })
    render(
      <TestProviders initialEntry="/manage/bills/1">
        <BillsDetailPage />
      </TestProviders>,
    )

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Bill history" })).toBeTruthy()
      expect(screen.getByText("Internet")).toBeTruthy()
    })

    expect(screen.getByText("Electric")).toBeTruthy()
    expect(screen.getByText("Visa Payment")).toBeTruthy()
  })

  it("redirects /manage/bills to first bill by row_label sort", async () => {
    mockFetch({ bills: [BILL_BETA, BILL_ALPHA] })
    render(
      <TestProviders initialEntry="/manage/bills">
        <BillsDetailPage />
      </TestProviders>,
    )

    await waitFor(() => {
      expect(screen.getByText("Internet")).toBeTruthy()
    })
  })

  it("empty picker offers link and register actions plus discover link", async () => {
    mockFetch({ bills: [] })
    render(
      <TestProviders initialEntry="/manage/bills">
        <BillsDetailPage />
      </TestProviders>,
    )

    await waitFor(() => {
      expect(screen.getByText("No bills registered yet")).toBeTruthy()
    })

    expect(screen.getAllByRole("button", { name: "Link existing bill" }).length).toBeGreaterThan(0)
    expect(screen.getAllByRole("button", { name: "Register new bill" }).length).toBeGreaterThan(0)
    expect(
      screen.getByRole("link", { name: "find recurring bills" }).getAttribute("href"),
    ).toBe("/manage/payment-run/discover")
  })

  it("opens registration sheet in link mode from header", async () => {
    mockFetch({ bills: [BILL_ALPHA] })
    render(
      <TestProviders initialEntry="/manage/bills/1">
        <BillsDetailPage />
      </TestProviders>,
    )

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Link existing bill" })).toBeTruthy()
    })

    fireEvent.click(screen.getByRole("button", { name: "Link existing bill" }))

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Register a bill" })).toBeTruthy()
    })

    expect(screen.getByRole("button", { name: "Link existing", pressed: true })).toBeTruthy()
  })

  it("shows inline error for invalid registry id while picker stays usable", async () => {
    mockFetch({ bills: [BILL_ALPHA] })
    render(
      <TestProviders initialEntry="/manage/bills/999">
        <BillsDetailPage />
      </TestProviders>,
    )

    await waitFor(() => {
      expect(
        screen.getByText(/no longer registered or was removed from Firefly/i),
      ).toBeTruthy()
    })

    expect(screen.getByText("Internet")).toBeTruthy()
  })

  it("shows delete action even when bill history fails to load", async () => {
    mockFetch({
      bills: [BILL_ALPHA],
      historyStatusesByRegistry: { "1": 502 },
    })
    render(
      <TestProviders initialEntry="/manage/bills/1">
        <BillsDetailPage />
      </TestProviders>,
    )

    await waitFor(() => {
      expect(screen.getByText(/Could not load bill history/i)).toBeTruthy()
    })

    expect(screen.getByRole("button", { name: "Delete" })).toBeTruthy()
  })

  it("deletes selected bill after confirmation and navigates to next bill", async () => {
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(true)
    mockFetch({ bills: [BILL_ALPHA, BILL_BETA] })
    render(
      <TestProviders initialEntry="/manage/bills/1">
        <BillsDetailPage />
      </TestProviders>,
    )

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Delete" })).toBeTruthy()
    })

    fireEvent.click(screen.getByRole("button", { name: "Delete" }))

    await waitFor(() => {
      const activeLink = document.querySelector('a[href="/manage/bills/2"][aria-current="page"]')
      expect(activeLink).toBeTruthy()
      expect(screen.queryAllByText("Internet").length).toBeLessThanOrEqual(1)
    })

    expect(confirmSpy).toHaveBeenCalled()
  })
})

describe("BillsDetailPage stats and table", () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it("shows stat labels and Firefly deep link on description", async () => {
    mockFetch({ bills: [BILL_ALPHA], history: MOCK_HISTORY })
    render(
      <TestProviders initialEntry="/manage/bills/1">
        <BillsDetailPage />
      </TestProviders>,
    )

    await waitFor(() => {
      expect(screen.getByText("12-month total")).toBeTruthy()
    })

    expect(screen.getByText("Calendar average")).toBeTruthy()
    expect(screen.getByText("Active-month average")).toBeTruthy()

    const txnLinks = screen.getAllByRole("link", { name: "Monthly internet" })
    expect(txnLinks[0]?.getAttribute("href")).toContain("/transactions/show/501")
  })

  it("header Refresh button refetches registered bills list", async () => {
    const { getBillsFetchCalls } = mockFetch({ bills: [BILL_ALPHA, BILL_BETA] })
    render(
      <TestProviders initialEntry="/manage/bills/1">
        <BillsDetailPage />
      </TestProviders>,
    )

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Refresh" })).toBeTruthy()
    })
    expect(getBillsFetchCalls()).toBe(1)

    fireEvent.click(screen.getByRole("button", { name: "Refresh" }))

    expect(screen.queryByRole("button", { name: "Refreshing…" })).toBeNull()

    await waitFor(() => {
      expect(getBillsFetchCalls()).toBe(2)
    })
    expect(screen.getByRole("button", { name: "Refresh" })).toBeTruthy()
  })

  it("empty history renders empty table copy not error card", async () => {
    mockFetch({
      bills: [BILL_ALPHA],
      history: {
        ...MOCK_HISTORY,
        total: "0.00",
        calendar_average: "0.00",
        active_month_average: "0.00",
        active_month_count: 0,
        transactions: [],
      },
    })
    render(
      <TestProviders initialEntry="/manage/bills/1">
        <BillsDetailPage />
      </TestProviders>,
    )

    await waitFor(() => {
      expect(screen.getByText("No payments in this period")).toBeTruthy()
    })

    expect(
      screen.queryByText("Could not load bill history. Try again."),
    ).toBeNull()
  })
})

describe("BillsDetailPage forecast echo", () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it("shows read-only forecast card for intermittent bill with forecast payload", async () => {
    mockFetch({
      bills: [BILL_INTERMITTENT],
      history: { ...MOCK_HISTORY, registry_id: 4, forecast: MOCK_FORECAST },
    })
    render(
      <TestProviders initialEntry="/manage/bills/4">
        <BillsDetailPage />
      </TestProviders>,
    )

    await waitFor(() => {
      expect(screen.getByTestId("bill-detail-forecast")).toBeTruthy()
    })

    expect(screen.getByText(/Worksheet forecast for July 2026/i)).toBeTruthy()
    expect(screen.getByText(/Likelihood: possible/i)).toBeTruthy()
    expect(
      screen.getByText(/Advisory only — does not set planned amount/i),
    ).toBeTruthy()
    expect(screen.queryByRole("button", { name: /apply/i })).toBeNull()
  })

  it("omits forecast card for recurring bill without forecast payload", async () => {
    mockFetch({ bills: [BILL_ALPHA], history: MOCK_HISTORY })
    render(
      <TestProviders initialEntry="/manage/bills/1">
        <BillsDetailPage />
      </TestProviders>,
    )

    await waitFor(() => {
      expect(screen.getByText("12-month total")).toBeTruthy()
    })

    expect(screen.queryByTestId("bill-detail-forecast")).toBeNull()
  })

  it("shows forecast card when likelihood unknown without suggested amount", async () => {
    mockFetch({
      bills: [BILL_INTERMITTENT],
      history: {
        ...MOCK_HISTORY,
        registry_id: 4,
        forecast: {
          ...MOCK_FORECAST,
          likelihood: "unknown",
          suggested_amount: null,
          n: 0,
          last_payment_date: "2026-06-05",
        },
      },
    })
    render(
      <TestProviders initialEntry="/manage/bills/4">
        <BillsDetailPage />
      </TestProviders>,
    )

    await waitFor(() => {
      expect(screen.getByTestId("bill-detail-forecast")).toBeTruthy()
    })

    expect(screen.getByText(/Likelihood: unknown/i)).toBeTruthy()
    expect(screen.getByText(/No suggested amount for this month/i)).toBeTruthy()
    expect(screen.getByText(/Last payment: 2026-06-05/i)).toBeTruthy()
  })

  it("shows forecast card when likelihood unlikely without suggested amount", async () => {
    mockFetch({
      bills: [BILL_INTERMITTENT],
      history: {
        ...MOCK_HISTORY,
        registry_id: 4,
        forecast: {
          ...MOCK_FORECAST,
          likelihood: "unlikely",
          suggested_amount: null,
          cadence_label: "annual-off-month",
          last_payment_date: "2026-06-01",
        },
      },
    })
    render(
      <TestProviders initialEntry="/manage/bills/4">
        <BillsDetailPage />
      </TestProviders>,
    )

    await waitFor(() => {
      expect(screen.getByTestId("bill-detail-forecast")).toBeTruthy()
    })

    expect(screen.getByText(/Likelihood: unlikely/i)).toBeTruthy()
    expect(screen.queryByText(/Suggested amount:/)).toBeNull()
  })

  it("shows bimonthly likely forecast card with suggested amount for Propane shape", async () => {
    mockFetch({
      bills: [BILL_INTERMITTENT],
      history: {
        ...MOCK_HISTORY,
        registry_id: 4,
        amount_mode: "intermittent",
        forecast: {
          month: "2026-07",
          likelihood: "likely",
          suggested_amount: "200.86",
          basis: "mean_last_n",
          n: 2,
          lookback_months: 12,
          seasonal: {
            detected: false,
            active_months: [],
            active_month_labels: null,
          },
          cadence_label: "bimonthly",
          last_payment_date: "2026-05-02",
          note: "Advisory — verify before planning",
        },
      },
    })
    render(
      <TestProviders initialEntry="/manage/bills/4">
        <BillsDetailPage />
      </TestProviders>,
    )

    await waitFor(() => {
      expect(screen.getByTestId("bill-detail-forecast")).toBeTruthy()
    })

    expect(screen.getByText(/Worksheet forecast for July 2026/i)).toBeTruthy()
    expect(screen.getByText(/Likelihood: likely/i)).toBeTruthy()
    expect(screen.getByText(/Suggested amount: 200\.86/i)).toBeTruthy()
  })
})
