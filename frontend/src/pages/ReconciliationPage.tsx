import { useMemo, useState } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { ExternalLink } from "lucide-react"

import { TwoSeriesBarChart } from "@/components/TwoSeriesBarChart"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { useDateRange } from "@/context/DateRangeContext"
import { useCanWriteResource } from "@/hooks/useCanWriteResource"
import { useNormalizedTransactions } from "@/hooks/useNormalizedTransactions"
import { buildFireflyTransactionUrl } from "@/lib/fireflyLinks"
import { formatDisplayDate } from "@/lib/formatDisplay"
import {
  createReconciliationCheck,
  deleteReconciliationCheck,
  fetchReconciliationChecks,
  updateReconciliationCheck,
} from "@/lib/reconciliationApi"
import {
  monthlyReconciliationBars,
  selectReconciliationRows,
  summarizeReconciliation,
  type ReconciliationCheck,
} from "@/lib/reconciliation"
import { fetchTransactionsMeta } from "@/lib/transactionsApi"
import { cn } from "@/lib/utils"

function formatMoney(value: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
  }).format(value)
}

function NameMultiSelect({
  label,
  searchLabel,
  emptyLabel,
  options,
  value,
  disabled,
  onChange,
}: {
  label: string
  searchLabel: string
  emptyLabel: string
  options: string[]
  value: string[]
  disabled: boolean
  onChange: (next: string[]) => void
}) {
  const [query, setQuery] = useState("")
  const needle = query.trim().toLocaleLowerCase()
  const visible = needle
    ? options.filter((name) => name.toLocaleLowerCase().includes(needle))
    : options

  return (
    <fieldset className="space-y-2">
      <legend className="text-sm font-medium">{label}</legend>
      <input
        type="search"
        aria-label={searchLabel}
        placeholder="Search"
        className="border-input bg-background h-8 w-full rounded-md border px-2 text-sm"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
      />
      <div className="max-h-40 space-y-1 overflow-y-auto rounded-md border p-2">
        {options.length === 0 ? (
          <p className="text-muted-foreground text-xs">{emptyLabel}</p>
        ) : visible.length === 0 ? (
          <p className="text-muted-foreground text-xs">No matches.</p>
        ) : (
          visible.map((name) => {
            const checked = value.includes(name)
            return (
              <label key={name} className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={checked}
                  disabled={disabled}
                  onChange={() => {
                    onChange(
                      checked
                        ? value.filter((item) => item !== name)
                        : [...value, name],
                    )
                  }}
                />
                {name}
              </label>
            )
          })
        )}
      </div>
    </fieldset>
  )
}

export function ReconciliationPage() {
  const { committedRange } = useDateRange()
  const { start, end } = committedRange
  const queryClient = useQueryClient()
  const canWrite = useCanWriteResource("categorize")
  const checksQuery = useQuery({
    queryKey: ["reconciliationChecks"],
    queryFn: fetchReconciliationChecks,
  })
  const txQuery = useNormalizedTransactions(start, end)
  const metaQuery = useQuery({
    queryKey: ["transactionsMeta"],
    queryFn: fetchTransactionsMeta,
  })

  const checks = checksQuery.data ?? []
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const selected =
    checks.find((check) => check.id === selectedId) ?? checks[0] ?? null

  const [draftName, setDraftName] = useState("")
  const [draftOutBudgets, setDraftOutBudgets] = useState<string[]>([])
  const [draftOutCategories, setDraftOutCategories] = useState<string[]>([])
  const [draftIn, setDraftIn] = useState<string[]>([])
  const [editing, setEditing] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const categoryNames = (metaQuery.data?.categories ?? []).map((row) => row.name)
  const budgetNames = (metaQuery.data?.budgets ?? []).map((row) => row.name)

  const rows = useMemo(() => {
    if (!selected) return []
    return selectReconciliationRows(txQuery.data?.data ?? [], selected).sort(
      (a, b) => b.date.localeCompare(a.date),
    )
  }, [selected, txQuery.data?.data])
  const totals = summarizeReconciliation(rows)
  const bars = useMemo(
    () => monthlyReconciliationBars(rows, start, end),
    [rows, start, end],
  )
  const fireflyBaseUrl = txQuery.data?.firefly_base_url

  function startCreate() {
    setEditing(true)
    setSelectedId(null)
    setDraftName("")
    setDraftOutBudgets([])
    setDraftOutCategories([])
    setDraftIn([])
  }

  function startEdit(check: ReconciliationCheck) {
    setEditing(true)
    setSelectedId(check.id)
    setDraftName(check.name)
    setDraftOutBudgets(check.out_budgets)
    setDraftOutCategories(check.out_categories)
    setDraftIn(check.in_categories)
  }

  async function saveDraft() {
    setError(null)
    try {
      const body = {
        name: draftName,
        out_budgets: draftOutBudgets,
        out_categories: draftOutCategories,
        in_categories: draftIn,
      }
      const saved = selected
        ? await updateReconciliationCheck(selected.id, body)
        : await createReconciliationCheck(body)
      await queryClient.invalidateQueries({ queryKey: ["reconciliationChecks"] })
      setSelectedId(saved.id)
      setEditing(false)
    } catch (err) {
      setError(err instanceof Error ? err.message : "Save failed")
    }
  }

  async function removeSelected() {
    if (!selected) return
    setError(null)
    try {
      await deleteReconciliationCheck(selected.id)
      await queryClient.invalidateQueries({ queryKey: ["reconciliationChecks"] })
      setSelectedId(null)
      setEditing(false)
    } catch (err) {
      setError(err instanceof Error ? err.message : "Delete failed")
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold tracking-tight">Reconciliation</h1>
        {canWrite ? (
          <Button type="button" onClick={startCreate}>
            Add check
          </Button>
        ) : null}
      </div>

      {checks.length === 0 && !editing ? (
        <Card>
          <CardContent className="text-muted-foreground py-8 text-sm">
            No reconciliation checks yet. Add a check to compare spent budgets
            or categories with received categories for the selected date range.
          </CardContent>
        </Card>
      ) : null}

      {checks.length > 0 ? (
        <div className="flex flex-wrap gap-2" role="tablist" aria-label="Checks">
          {checks.map((check) => (
            <Button
              key={check.id}
              type="button"
              size="sm"
              variant={selected?.id === check.id ? "default" : "outline"}
              onClick={() => {
                setSelectedId(check.id)
                setEditing(false)
              }}
            >
              {check.name}
            </Button>
          ))}
        </div>
      ) : null}

      {editing ? (
        <Card>
          <CardHeader>
            <CardTitle>{selected ? "Edit check" : "New check"}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <label className="block space-y-1 text-sm">
              <span>Name</span>
              <input
                className="border-input bg-background h-9 w-full max-w-sm rounded-md border px-3"
                value={draftName}
                onChange={(event) => setDraftName(event.target.value)}
              />
            </label>
            <div className="grid gap-4 md:grid-cols-3">
              <NameMultiSelect
                label="Out budgets"
                searchLabel="Search out budgets"
                emptyLabel="No budgets loaded."
                options={budgetNames}
                value={draftOutBudgets}
                disabled={!canWrite}
                onChange={setDraftOutBudgets}
              />
              <NameMultiSelect
                label="Out categories"
                searchLabel="Search out categories"
                emptyLabel="No categories loaded."
                options={categoryNames}
                value={draftOutCategories}
                disabled={!canWrite}
                onChange={setDraftOutCategories}
              />
              <NameMultiSelect
                label="In categories"
                searchLabel="Search in categories"
                emptyLabel="No categories loaded."
                options={categoryNames}
                value={draftIn}
                disabled={!canWrite}
                onChange={setDraftIn}
              />
            </div>
            <div className="flex gap-2">
              <Button type="button" onClick={() => void saveDraft()}>
                Save
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={() => setEditing(false)}
              >
                Cancel
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : null}

      {selected && !editing ? (
        <>
          <div className="flex flex-wrap gap-2">
            {canWrite ? (
              <>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => startEdit(selected)}
                >
                  Edit
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => void removeSelected()}
                >
                  Remove
                </Button>
              </>
            ) : null}
          </div>
          <div className="grid gap-4 md:grid-cols-3">
            {[
              ["Spent", totals.spent],
              ["Received", totals.received],
              ["Difference", totals.difference],
            ].map(([label, value]) => (
              <Card key={String(label)}>
                <CardHeader>
                  <CardTitle className="text-sm font-medium">{label}</CardTitle>
                </CardHeader>
                <CardContent>
                  <p
                    className={cn(
                      "text-2xl font-semibold tabular-nums",
                      label === "Difference" && Number(value) < 0
                        ? "text-destructive"
                        : "",
                    )}
                  >
                    {formatMoney(Number(value))}
                  </p>
                </CardContent>
              </Card>
            ))}
          </div>
          <TwoSeriesBarChart
            title="Spent and received by month"
            months={bars.map((bar) => bar.month)}
            firstLabel="Spent"
            secondLabel="Received"
            firstValues={bars.map((bar) => bar.spent)}
            secondValues={bars.map((bar) => bar.received)}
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
                    <TableHead>Side</TableHead>
                    <TableHead>Date</TableHead>
                    <TableHead>Description</TableHead>
                    <TableHead>Source account</TableHead>
                    <TableHead>Destination account</TableHead>
                    <TableHead>Budget</TableHead>
                    <TableHead>Category</TableHead>
                    <TableHead className="text-right">Amount</TableHead>
                    <TableHead />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={9} className="text-muted-foreground">
                        No matching transactions in this date range.
                      </TableCell>
                    </TableRow>
                  ) : (
                    rows.map((row) => {
                      const href = buildFireflyTransactionUrl(
                        fireflyBaseUrl,
                        row.journal_id,
                      )
                      return (
                        <TableRow
                          key={`${row.side}-${row.journal_id}-${row.date}-${row.amount}`}
                        >
                          <TableCell className="capitalize">{row.side}</TableCell>
                          <TableCell>{formatDisplayDate(row.date)}</TableCell>
                          <TableCell>{row.description ?? "—"}</TableCell>
                          <TableCell>{row.source_account ?? "—"}</TableCell>
                          <TableCell>{row.destination_account ?? "—"}</TableCell>
                          <TableCell>{row.budget ?? "—"}</TableCell>
                          <TableCell>{row.category ?? "—"}</TableCell>
                          <TableCell className="text-right tabular-nums">
                            {formatMoney(Math.abs(Number(row.amount) || 0))}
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
            </CardContent>
          </Card>
        </>
      ) : null}

      {error ? <p className="text-destructive text-sm">{error}</p> : null}
    </div>
  )
}
