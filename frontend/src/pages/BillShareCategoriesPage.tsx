import { Fragment, useMemo, useState } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"

import { BillSharePeriodBar } from "@/components/bill-share/BillSharePeriodBar"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { useCanWriteResource } from "@/hooks/useCanWriteResource"
import {
  commitShareEdit,
  displayFraction,
  formatMoney,
  formatShareDrafts,
  journalPinDirty,
  periodForPreset,
  rebalanceShares,
  type BillShareCategoryRow,
  type BillShareJournal,
  type PeriodPreset,
} from "@/lib/billShare"
import {
  clearBillSharePin,
  fetchBillShareCategories,
  reorderBillShareCategories,
  saveBillShareFractions,
  saveBillShareHidden,
  saveBillSharePin,
} from "@/lib/billShareApi"

export function BillShareCategoriesPage() {
  const canWrite = useCanWriteResource("bill_share")
  const queryClient = useQueryClient()
  const [preset, setPreset] = useState<PeriodPreset>("last-month")
  const initial = periodForPreset("last-month")
  const [start, setStart] = useState(initial.start)
  const [end, setEnd] = useState(initial.end)
  const [showHidden, setShowHidden] = useState(false)
  const [openCategory, setOpenCategory] = useState<string | null>(null)
  const [fractionDrafts, setFractionDrafts] = useState<
    Record<string, Record<string, string>>
  >({})
  const [shareDrafts, setShareDrafts] = useState<
    Record<string, Record<string, string>>
  >({})
  const [error, setError] = useState<string | null>(null)
  const [dragCategory, setDragCategory] = useState<string | null>(null)

  const viewQuery = useQuery({
    queryKey: ["billShareCategories", start, end],
    queryFn: () => fetchBillShareCategories(start, end),
  })

  const parties = viewQuery.data?.parties ?? []
  const selfId = parties.find((party) => party.is_self)?.id ?? "self"
  const categories = viewQuery.data?.categories ?? []
  const visible = useMemo(
    () => categories.filter((row) => showHidden || !row.hidden),
    [categories, showHidden],
  )

  async function refresh() {
    await queryClient.invalidateQueries({ queryKey: ["billShareCategories"] })
    await queryClient.invalidateQueries({ queryKey: ["billShareReport"] })
  }

  async function run(action: () => Promise<void>) {
    setError(null)
    try {
      await action()
      await refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : "Request failed")
    }
  }

  function applyPreset(next: PeriodPreset) {
    setPreset(next)
    if (next !== "custom") {
      const range = periodForPreset(next)
      setStart(range.start)
      setEnd(range.end)
    }
  }

  async function dropCategory(target: string) {
    if (!dragCategory || dragCategory === target) return
    const names = categories.map((row) => row.category)
    const from = names.indexOf(dragCategory)
    const to = names.indexOf(target)
    if (from < 0 || to < 0) return
    names.splice(from, 1)
    names.splice(to, 0, dragCategory)
    await run(async () => {
      await reorderBillShareCategories(names)
    })
  }

  function journalShares(journal: BillShareJournal): Record<string, string> {
    return shareDrafts[journal.transaction_journal_id] ?? journal.shares
  }

  function savedFractions(row: BillShareCategoryRow): Record<string, string> {
    return Object.fromEntries(
      parties.map((party) => [
        party.id,
        displayFraction(row.fractions, party.id, selfId, row.has_rule),
      ]),
    )
  }

  function categoryFractions(row: BillShareCategoryRow): Record<string, string> {
    return fractionDrafts[row.category] ?? savedFractions(row)
  }

  function categoryRuleDirty(
    row: BillShareCategoryRow,
    drafts: Record<string, string>,
  ): boolean {
    const saved = savedFractions(row)
    return parties.some(
      (party) => (drafts[party.id] ?? "") !== (saved[party.id] ?? ""),
    )
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Categories</h1>
        <p className="text-muted-foreground mt-1 text-sm">
          Standing fractions and one-off journal pins. A category with no rule
          stays 1/1 Self.
        </p>
      </div>

      <BillSharePeriodBar
        preset={preset}
        start={start}
        end={end}
        onPreset={applyPreset}
        onCustom={(range) => {
          setPreset("custom")
          setStart(range.start)
          setEnd(range.end)
        }}
      />

      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          size="sm"
          variant="outline"
          aria-pressed={showHidden}
          onClick={() => setShowHidden((value) => !value)}
        >
          {showHidden ? "Hide hidden" : "Show hidden"}
        </Button>
        {(viewQuery.data?.hidden_count ?? 0) > 0 && !showHidden ? (
          <span className="text-muted-foreground text-sm">
            {viewQuery.data?.hidden_count} hidden
          </span>
        ) : null}
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Working list</CardTitle>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Category</TableHead>
                {parties.map((party) => (
                  <TableHead key={party.id}>{party.name}</TableHead>
                ))}
                {parties.map((party) => (
                  <TableHead key={`${party.id}-amt`} className="text-right">
                    {party.name} $
                  </TableHead>
                ))}
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {visible.map((row) => {
                const drafts = categoryFractions(row)
                const ruleDirty = categoryRuleDirty(row, drafts)
                return (
                  <Fragment key={row.category}>
                    <TableRow
                      draggable={canWrite}
                      onDragStart={() => setDragCategory(row.category)}
                      onDragOver={(event) => event.preventDefault()}
                      onDrop={() => dropCategory(row.category)}
                    >
                      <TableCell>
                        <button
                          type="button"
                          className="font-medium underline-offset-2 hover:underline"
                          onClick={() =>
                            setOpenCategory((current) =>
                              current === row.category ? null : row.category,
                            )
                          }
                        >
                          {row.category}
                        </button>
                        {row.hidden ? (
                          <span className="text-muted-foreground ml-2 text-xs">
                            Hidden
                          </span>
                        ) : null}
                      </TableCell>
                      {parties.map((party) => (
                        <TableCell key={party.id}>
                          {canWrite ? (
                            <Input
                              aria-label={`${row.category} ${party.name} fraction`}
                              value={drafts[party.id] ?? ""}
                              onChange={(event) =>
                                setFractionDrafts((current) => ({
                                  ...current,
                                  [row.category]: {
                                    ...drafts,
                                    [party.id]: event.target.value,
                                  },
                                }))
                              }
                            />
                          ) : (
                            displayFraction(
                              row.fractions,
                              party.id,
                              selfId,
                              row.has_rule,
                            )
                          )}
                        </TableCell>
                      ))}
                      {parties.map((party) => (
                        <TableCell
                          key={`${party.id}-amt`}
                          className="text-right tabular-nums"
                        >
                          {formatMoney(row.totals[party.id])}
                        </TableCell>
                      ))}
                      <TableCell className="space-x-2 whitespace-nowrap">
                        {canWrite ? (
                          <>
                            <Button
                              type="button"
                              size="sm"
                              variant={ruleDirty ? "default" : "outline"}
                              onClick={() =>
                                run(async () => {
                                  const fractions = Object.fromEntries(
                                    Object.entries(drafts).filter(
                                      ([, value]) => value.trim() !== "",
                                    ),
                                  )
                                  await saveBillShareFractions(
                                    row.category,
                                    fractions,
                                  )
                                  setFractionDrafts((current) => {
                                    const next = { ...current }
                                    delete next[row.category]
                                    return next
                                  })
                                })
                              }
                            >
                              Save rule
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              onClick={() =>
                                run(async () => {
                                  await saveBillShareHidden(
                                    row.category,
                                    !row.hidden,
                                  )
                                })
                              }
                            >
                              {row.hidden ? "Unhide" : "Hide"}
                            </Button>
                          </>
                        ) : null}
                      </TableCell>
                    </TableRow>
                    {openCategory === row.category ? (
                      <TableRow>
                        <TableCell colSpan={parties.length * 2 + 2}>
                          <Table>
                            <TableHeader>
                              <TableRow>
                                <TableHead>Journal</TableHead>
                                <TableHead>Date</TableHead>
                                <TableHead>Description</TableHead>
                                <TableHead className="text-right">Total</TableHead>
                                {parties.map((party) => (
                                  <TableHead key={party.id} className="text-right">
                                    {party.name}
                                  </TableHead>
                                ))}
                                <TableHead />
                              </TableRow>
                            </TableHeader>
                            <TableBody>
                              {row.journals.map((journal) => {
                                const shares = journalShares(journal)
                                const pinDirty = journalPinDirty(
                                  journal.shares,
                                  shareDrafts[journal.transaction_journal_id],
                                  parties.map((party) => party.id),
                                )
                                return (
                                  <TableRow key={journal.transaction_journal_id}>
                                    <TableCell>
                                      {journal.transaction_journal_id}
                                      {journal.pinned ? " · pin" : ""}
                                      {journal.stale ? " · stale pin" : ""}
                                    </TableCell>
                                    <TableCell>{journal.date}</TableCell>
                                    <TableCell>{journal.description}</TableCell>
                                    <TableCell className="text-right tabular-nums">
                                      {formatMoney(journal.amount)}
                                    </TableCell>
                                    {parties.map((party) => (
                                      <TableCell key={party.id}>
                                        {canWrite ? (
                                          <Input
                                            aria-label={`${journal.description} ${party.name}`}
                                            inputMode="decimal"
                                            value={shares[party.id] ?? "0.00"}
                                            onChange={(event) =>
                                              setShareDrafts((current) => ({
                                                ...current,
                                                [journal.transaction_journal_id]:
                                                  rebalanceShares(
                                                    shares,
                                                    party.id,
                                                    event.target.value,
                                                    journal.amount,
                                                    selfId,
                                                  ),
                                              }))
                                            }
                                            onBlur={() =>
                                              setShareDrafts((current) => {
                                                const draft =
                                                  current[
                                                    journal.transaction_journal_id
                                                  ]
                                                if (!draft) return current
                                                return {
                                                  ...current,
                                                  [journal.transaction_journal_id]:
                                                    commitShareEdit(
                                                      draft,
                                                      party.id,
                                                      journal.amount,
                                                      selfId,
                                                    ),
                                                }
                                              })
                                            }
                                          />
                                        ) : (
                                          formatMoney(shares[party.id])
                                        )}
                                      </TableCell>
                                    ))}
                                    <TableCell className="space-x-2 whitespace-nowrap">
                                      {canWrite ? (
                                        <>
                                          <Button
                                            type="button"
                                            size="sm"
                                            variant={
                                              pinDirty ? "default" : "outline"
                                            }
                                            onClick={() =>
                                              run(async () => {
                                                await saveBillSharePin(
                                                  journal.transaction_journal_id,
                                                  {
                                                    shares:
                                                      formatShareDrafts(shares),
                                                    bill_amount: journal.amount,
                                                    category: journal.category,
                                                    description:
                                                      journal.description,
                                                    date: journal.date,
                                                  },
                                                )
                                                setShareDrafts((current) => {
                                                  const next = { ...current }
                                                  delete next[
                                                    journal.transaction_journal_id
                                                  ]
                                                  return next
                                                })
                                              })
                                            }
                                          >
                                            Pin
                                          </Button>
                                          {journal.pinned || journal.stale ? (
                                            <Button
                                              type="button"
                                              size="sm"
                                              variant="outline"
                                              onClick={() =>
                                                run(async () => {
                                                  await clearBillSharePin(
                                                    journal.transaction_journal_id,
                                                  )
                                                })
                                              }
                                            >
                                              Clear pin
                                            </Button>
                                          ) : null}
                                        </>
                                      ) : null}
                                    </TableCell>
                                  </TableRow>
                                )
                              })}
                            </TableBody>
                          </Table>
                        </TableCell>
                      </TableRow>
                    ) : null}
                  </Fragment>
                )
              })}
            </TableBody>
          </Table>
          {(viewQuery.data?.orphan_pins.length ?? 0) > 0 ? (
            <div className="mt-4 space-y-2">
              <p className="text-sm font-medium">Orphan pins</p>
              {viewQuery.data?.orphan_pins.map((pin) => {
                const id = String(pin.transaction_journal_id ?? "")
                return (
                  <div
                    key={id}
                    className="flex items-center justify-between gap-2 text-sm"
                  >
                    <span>
                      Journal {id} · {String(pin.description ?? "")} ·{" "}
                      {formatMoney(String(pin.bill_amount ?? "0"))}
                    </span>
                    {canWrite ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() =>
                          run(async () => {
                            await clearBillSharePin(id)
                          })
                        }
                      >
                        Clear pin
                      </Button>
                    ) : null}
                  </div>
                )
              })}
            </div>
          ) : null}
          {error ? <p className="text-destructive mt-3 text-sm">{error}</p> : null}
        </CardContent>
      </Card>
    </div>
  )
}
