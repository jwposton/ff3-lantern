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

  it("highlights Save rule only while that category has unsaved fractions", async () => {
    let cellSelf = "2/5"
    let cellSpouse = "3/5"
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input)
      if (url.includes("/api/auth/config")) {
        return new Response(
          JSON.stringify({ auth_mode: "none", secured: false }),
          { status: 200 },
        )
      }
      if (
        url.includes("/api/bill-share/category-fractions") &&
        init?.method === "PUT"
      ) {
        const body = JSON.parse(String(init.body)) as {
          category: string
          fractions: Record<string, string>
        }
        if (body.category === "Cell") {
          cellSelf = body.fractions.self ?? ""
          cellSpouse = body.fractions.spouse ?? ""
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 })
      }
      if (url.includes("/api/bill-share/categories")) {
        return new Response(
          JSON.stringify({
            parties: [
              { id: "self", name: "Self", sort_order: 0, is_self: true },
              { id: "spouse", name: "Spouse", sort_order: 1, is_self: false },
            ],
            hidden_count: 0,
            orphan_pins: [],
            start: "2026-03-01",
            end: "2026-03-31",
            categories: [
              {
                category: "Cell",
                hidden: false,
                sort_order: 0,
                fractions: { self: cellSelf, spouse: cellSpouse },
                has_rule: true,
                bill_total: "375.00",
                totals: { self: "150.00", spouse: "225.00" },
                journals: [],
              },
              {
                category: "Groceries",
                hidden: false,
                sort_order: 1,
                fractions: { self: "1/1" },
                has_rule: true,
                bill_total: "80.00",
                totals: { self: "80.00", spouse: "0.00" },
                journals: [],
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

    const saveButtons = () =>
      screen.getAllByRole("button", { name: "Save rule" })
    expect(saveButtons()[0]?.getAttribute("data-variant")).toBe("outline")
    expect(saveButtons()[1]?.getAttribute("data-variant")).toBe("outline")

    fireEvent.change(screen.getByLabelText("Cell Self fraction"), {
      target: { value: "1/2" },
    })
    expect(saveButtons()[0]?.getAttribute("data-variant")).toBe("default")
    expect(saveButtons()[1]?.getAttribute("data-variant")).toBe("outline")

    fireEvent.change(screen.getByLabelText("Cell Self fraction"), {
      target: { value: "2/5" },
    })
    expect(saveButtons()[0]?.getAttribute("data-variant")).toBe("outline")

    fireEvent.change(screen.getByLabelText("Cell Self fraction"), {
      target: { value: "1/2" },
    })
    fireEvent.change(screen.getByLabelText("Cell Spouse fraction"), {
      target: { value: "1/2" },
    })
    fireEvent.click(saveButtons()[0]!)
    await waitFor(() => {
      expect(saveButtons()[0]?.getAttribute("data-variant")).toBe("outline")
    })
    expect(
      (screen.getByLabelText("Cell Self fraction") as HTMLInputElement).value,
    ).toBe("1/2")
  })

  it("keeps typed journal amounts and highlights Pin until the split is saved", async () => {
    let spouseShare = "225.00"
    let selfShare = "150.00"
    let pinned = false
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input)
      if (url.includes("/api/auth/config")) {
        return new Response(
          JSON.stringify({ auth_mode: "none", secured: false }),
          { status: 200 },
        )
      }
      if (url.includes("/api/bill-share/pins/1842") && init?.method === "PUT") {
        const body = JSON.parse(String(init.body)) as {
          shares: Record<string, string>
        }
        selfShare = body.shares.self ?? selfShare
        spouseShare = body.shares.spouse ?? spouseShare
        pinned = true
        return new Response(JSON.stringify({ ok: true }), { status: 200 })
      }
      if (url.includes("/api/bill-share/categories")) {
        return new Response(
          JSON.stringify({
            parties: [
              { id: "self", name: "Self", sort_order: 0, is_self: true },
              { id: "spouse", name: "Spouse", sort_order: 1, is_self: false },
            ],
            hidden_count: 0,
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
                totals: { self: selfShare, spouse: spouseShare },
                journals: [
                  {
                    transaction_journal_id: "1842",
                    date: "2026-03-04",
                    description: "Verizon",
                    amount: "375.00",
                    category: "Cell",
                    shares: { self: selfShare, spouse: spouseShare },
                    pinned,
                    stale: false,
                    source: pinned ? "pin" : "category",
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
    fireEvent.click(screen.getByRole("button", { name: "Cell" }))
    await waitFor(() => {
      expect(screen.getByLabelText("Verizon Spouse")).toBeTruthy()
    })

    const pinButton = () => screen.getByRole("button", { name: "Pin" })
    expect(pinButton().getAttribute("data-variant")).toBe("outline")

    fireEvent.change(screen.getByLabelText("Verizon Spouse"), {
      target: { value: "2" },
    })
    expect(
      (screen.getByLabelText("Verizon Spouse") as HTMLInputElement).value,
    ).toBe("2")
    fireEvent.change(screen.getByLabelText("Verizon Spouse"), {
      target: { value: "200" },
    })
    expect(
      (screen.getByLabelText("Verizon Spouse") as HTMLInputElement).value,
    ).toBe("200")
    expect(
      (screen.getByLabelText("Verizon Self") as HTMLInputElement).value,
    ).toBe("175.00")
    expect(pinButton().getAttribute("data-variant")).toBe("default")

    fireEvent.change(screen.getByLabelText("Verizon Spouse"), {
      target: { value: "225" },
    })
    expect(pinButton().getAttribute("data-variant")).toBe("outline")

    fireEvent.change(screen.getByLabelText("Verizon Spouse"), {
      target: { value: "200" },
    })
    fireEvent.blur(screen.getByLabelText("Verizon Spouse"))
    expect(
      (screen.getByLabelText("Verizon Spouse") as HTMLInputElement).value,
    ).toBe("200.00")
    fireEvent.click(pinButton())
    await waitFor(() => {
      expect(pinButton().getAttribute("data-variant")).toBe("outline")
    })
    expect(screen.getByText(/· pin/)).toBeTruthy()
  })
})
