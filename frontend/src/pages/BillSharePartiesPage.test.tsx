import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import type { ReactNode } from "react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { MemoryRouter } from "react-router-dom"

import { AuthProvider } from "@/context/AuthContext"
import { BillSharePartiesPage } from "./BillSharePartiesPage"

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

describe("BillSharePartiesPage", () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it("lists seeded parties and hides Remove on Self", async () => {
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
      return new Response("not found", { status: 404 })
    })

    render(
      <TestProviders>
        <BillSharePartiesPage />
      </TestProviders>,
    )

    await waitFor(() => {
      expect(screen.getByDisplayValue("Self")).toBeTruthy()
    })
    expect(screen.getByDisplayValue("Spouse")).toBeTruthy()
    expect(screen.getAllByRole("button", { name: "Remove" })).toHaveLength(2)
  })

  it("adds a party", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(
      async (input, init) => {
        const url = String(input)
        if (url.includes("/api/auth/config")) {
          return new Response(
            JSON.stringify({ auth_mode: "none", secured: false }),
            { status: 200 },
          )
        }
        if (url.includes("/api/bill-share/parties") && init?.method === "POST") {
          return new Response(
            JSON.stringify({
              id: "biz",
              name: "Business",
              sort_order: 3,
              is_self: false,
            }),
            { status: 200 },
          )
        }
        if (url.includes("/api/bill-share/parties")) {
          return new Response(JSON.stringify({ data: PARTIES }), { status: 200 })
        }
        return new Response("not found", { status: 404 })
      },
    )

    render(
      <TestProviders>
        <BillSharePartiesPage />
      </TestProviders>,
    )

    await waitFor(() => {
      expect(screen.getByLabelText("New party name")).toBeTruthy()
    })
    fireEvent.change(screen.getByLabelText("New party name"), {
      target: { value: "Business" },
    })
    fireEvent.click(screen.getByRole("button", { name: "Add" }))
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(
          ([url, init]) =>
            String(url).includes("/api/bill-share/parties") &&
            (init as RequestInit | undefined)?.method === "POST",
        ),
      ).toBe(true)
    })
  })
})
