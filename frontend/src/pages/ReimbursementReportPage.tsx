import { useEffect, useMemo, useState } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { ExternalLink } from "lucide-react"

import { TwoSeriesBarChart } from "@/components/TwoSeriesBarChart"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Skeleton } from "@/components/ui/skeleton"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { useDateRange } from "@/context/DateRangeContext"
import { useNormalizedTransactions } from "@/hooks/useNormalizedTransactions"
import { buildFireflyTransactionUrl } from "@/lib/fireflyLinks"
import { formatDisplayDate } from "@/lib/formatDisplay"
import {
  fetchReimbursementSettings,
  saveReimbursementSettings,
} from "@/lib/reimbursementApi"
import {
  monthlyReimbursementBars,
  selectReimbursementRows,
  summarizeReimbursement,
  type ReimbursementTableRow,
} from "@/lib/reimbursementReport"
import { PAGE_SIZE } from "@/lib/transactionTable"
import { fetchTransactionsMeta } from "@/lib/transactionsApi"

function formatMoney(value: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
  }).format(value)
}

function formatMetric(value: number): string {
  return formatMoney(value)
}

export function ReimbursementReportPage() {
  const { committedRange } = useDateRange()
  const { start, end } = committedRange
  const queryClient = useQueryClient()
  const txQuery = useNormalizedTransactions(start, end)
  const settingsQuery = useQuery({
    queryKey: ["reimbursementSettings"],
    queryFn: fetchReimbursementSettings,
  })
  const metaQuery = useQuery({
    queryKey: ["transactionsMeta"],
    queryFn: fetchTransactionsMeta,
  })

  const [expenseBudget, setExpenseBudget] = useState("")
  const [reimbursementCategory, setReimbursementCategory] = useState("")
  const [pageIndex, setPageIndex] = useState(0)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)

  useEffect(() => {
    if (!settingsQuery.data) return
    setExpenseBudget(settingsQuery.data.expense_budget ?? "")
    setReimbursementCategory(settingsQuery.data.reimbursement_category ?? "")
  }, [settingsQuery.data])

  useEffect(() => {
    setPageIndex(0)
  }, [start, end, expenseBudget, reimbursementCategory])

  const configured = Boolean(expenseBudget && reimbursementCategory)
  const selected = useMemo(() => {
    if (!configured) return []
    return selectReimbursementRows(
      txQuery.data?.data ?? [],
      expenseBudget,
      reimbursementCategory,
    ).sort((a, b) => b.date.localeCompare(a.date))
  }, [configured, txQuery.data?.data, expenseBudget, reimbursementCategory])

  const summary = summarizeReimbursement(selected)
  const bars = monthlyReimbursementBars(selected, start, end)
  const totalPages = Math.max(1, Math.ceil(selected.length / PAGE_SIZE) || 1)
  const pageRows: ReimbursementTableRow[] = selected.slice(
    pageIndex * PAGE_SIZE,
    pageIndex * PAGE_SIZE + PAGE_SIZE,
  )
  const fireflyBaseUrl = txQuery.data?.firefly_base_url

  async function handleSave() {
    setSaving(true)
    setSaveError(null)
    try {
      const saved = await saveReimbursementSettings({
        expense_budget: expenseBudget || null,
        reimbursement_category: reimbursementCategory || null,
      })
      queryClient.setQueryData(["reimbursementSettings"], saved)
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : "Save failed")
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">
          Reimbursement Report
        </h1>
        <p className="text-muted-foreground mt-1 text-sm">
          Delta for the selected period. Expenses and reimbursements are not
          matched transaction-by-transaction.
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Configuration</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-wrap items-end gap-3">
          <label className="space-y-1 text-sm">
            <span className="text-muted-foreground">Expense budget</span>
            <select
              className="border-input bg-background h-9 min-w-[12rem] rounded-md border px-3 text-sm"
              value={expenseBudget}
              onChange={(event) => setExpenseBudget(event.target.value)}
            >
              <option value="">Select budget…</option>
              {(metaQuery.data?.budgets ?? []).map((budget) => (
                <option key={budget.id} value={budget.name}>
                  {budget.name}
                </option>
              ))}
            </select>
          </label>
          <label className="space-y-1 text-sm">
            <span className="text-muted-foreground">Reimbursement category</span>
            <select
              className="border-input bg-background h-9 min-w-[12rem] rounded-md border px-3 text-sm"
              value={reimbursementCategory}
              onChange={(event) => setReimbursementCategory(event.target.value)}
            >
              <option value="">Select category…</option>
              {(metaQuery.data?.categories ?? []).map((category) => (
                <option key={category.id} value={category.name}>
                  {category.name}
                </option>
              ))}
            </select>
          </label>
          <Button type="button" onClick={() => void handleSave()} disabled={saving}>
            {saving ? "Saving…" : "Save"}
          </Button>
          {saveError ? (
            <p className="text-destructive text-sm">{saveError}</p>
          ) : null}
        </CardContent>
      </Card>

      {!configured ? (
        <Card>
          <CardContent className="text-muted-foreground py-8 text-sm">
            Choose an expense budget and a reimbursement category to run this
            report.
          </CardContent>
        </Card>
      ) : (
        <>
          <div className="grid gap-4 md:grid-cols-3">
            {[
              ["Expenses", summary.expenses],
              ["Reimbursed", summary.reimbursed],
              ["Delta", summary.delta],
            ].map(([label, value]) => (
              <Card key={String(label)}>
                <CardHeader>
                  <CardTitle className="text-sm font-medium">{label}</CardTitle>
                </CardHeader>
                <CardContent>
                  {txQuery.isPending ? (
                    <Skeleton className="h-8 w-24" />
                  ) : (
                    <p className="text-2xl font-semibold tabular-nums">
                      {formatMetric(Number(value))}
                    </p>
                  )}
                </CardContent>
              </Card>
            ))}
          </div>

          <TwoSeriesBarChart
            title="Expenses and reimbursements by month"
            months={bars.map((bar) => bar.month)}
            firstLabel="Expense"
            secondLabel="Reimbursed"
            firstValues={bars.map((bar) => bar.expenses)}
            secondValues={bars.map((bar) => bar.reimbursed)}
            loading={txQuery.isPending}
          />

          <Card>
            <CardHeader>
              <CardTitle>Transactions</CardTitle>
            </CardHeader>
            <CardContent>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Date</TableHead>
                    <TableHead>Description</TableHead>
                    <TableHead>Source account</TableHead>
                    <TableHead>Destination account</TableHead>
                    <TableHead>Category</TableHead>
                    <TableHead className="text-right">Expense</TableHead>
                    <TableHead className="text-right">Income</TableHead>
                    <TableHead />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {pageRows.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={8} className="text-muted-foreground">
                        No matching transactions in this date range.
                      </TableCell>
                    </TableRow>
                  ) : (
                    pageRows.map((row) => {
                      const href = buildFireflyTransactionUrl(
                        fireflyBaseUrl,
                        row.journal_id,
                      )
                      return (
                        <TableRow key={`${row.side}-${row.journal_id}-${row.date}`}>
                          <TableCell>{formatDisplayDate(row.date)}</TableCell>
                          <TableCell>{row.description ?? "—"}</TableCell>
                          <TableCell>{row.source_account ?? "—"}</TableCell>
                          <TableCell>{row.destination_account ?? "—"}</TableCell>
                          <TableCell>{row.category ?? "—"}</TableCell>
                          <TableCell className="text-right tabular-nums">
                            {row.side === "expense"
                              ? formatMoney(Math.abs(Number(row.amount) || 0))
                              : ""}
                          </TableCell>
                          <TableCell className="text-right tabular-nums">
                            {row.side === "income"
                              ? formatMoney(Math.abs(Number(row.amount) || 0))
                              : ""}
                          </TableCell>
                          <TableCell>
                            {href ? (
                              <a
                                href={href}
                                target="_blank"
                                rel="noreferrer"
                                aria-label="Open in Firefly"
                              >
                                <ExternalLink className="size-4" />
                              </a>
                            ) : null}
                          </TableCell>
                        </TableRow>
                      )
                    })
                  )}
                </TableBody>
              </Table>
              {totalPages > 1 ? (
                <div className="mt-3 flex items-center justify-end gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={pageIndex === 0}
                    onClick={() => setPageIndex((value) => value - 1)}
                  >
                    Previous
                  </Button>
                  <span className="text-muted-foreground text-sm">
                    Page {pageIndex + 1} of {totalPages}
                  </span>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={pageIndex + 1 >= totalPages}
                    onClick={() => setPageIndex((value) => value + 1)}
                  >
                    Next
                  </Button>
                </div>
              ) : null}
            </CardContent>
          </Card>
        </>
      )}
    </div>
  )
}
