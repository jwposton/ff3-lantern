import { Fragment, useEffect, useState } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"

import { BillSharePeriodBar } from "@/components/bill-share/BillSharePeriodBar"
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
import { useCanWriteResource } from "@/hooks/useCanWriteResource"
import {
  formatBillShareMonth,
  formatMoney,
  formatSharePercent,
  periodForPreset,
  type PeriodPreset,
} from "@/lib/billShare"
import {
  downloadBillShareStatement,
  fetchBillShareParties,
  fetchBillShareReport,
  fetchBillShareStatements,
  issueBillShareStatement,
  saveBillShareReportPrefs,
} from "@/lib/billShareApi"

function ShareAmount({
  amount,
  billTotal,
}: {
  amount: string | undefined
  billTotal: string
}) {
  return (
    <TableCell className="text-right tabular-nums">
      <div>{formatMoney(amount)}</div>
      <div className="text-muted-foreground text-xs">
        {formatSharePercent(amount, billTotal)}
      </div>
    </TableCell>
  )
}

export function BillShareReportPage() {
  const canWrite = useCanWriteResource("bill_share")
  const queryClient = useQueryClient()
  const [preset, setPreset] = useState<PeriodPreset>("last-month")
  const initial = periodForPreset("last-month")
  const [start, setStart] = useState(initial.start)
  const [end, setEnd] = useState(initial.end)
  const [anchorId, setAnchorId] = useState("spouse")
  const [included, setIncluded] = useState<string[] | null>(null)
  const [showTransactions, setShowTransactions] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const partiesQuery = useQuery({
    queryKey: ["billShareParties"],
    queryFn: fetchBillShareParties,
  })
  const parties = partiesQuery.data ?? []
  const selfId = parties.find((party) => party.is_self)?.id ?? "self"

  useEffect(() => {
    if (!parties.length) return
    if (!parties.some((party) => party.id === anchorId)) {
      setAnchorId(parties.find((party) => party.id === "spouse")?.id ?? parties[0].id)
    }
  }, [anchorId, parties])

  const reportQuery = useQuery({
    queryKey: [
      "billShareReport",
      start,
      end,
      anchorId,
      included?.join(",") ?? "",
      showTransactions,
    ],
    queryFn: () =>
      fetchBillShareReport({
        start,
        end,
        anchorPartyId: anchorId,
        includedPartyIds: included ?? undefined,
        showTransactions,
      }),
    enabled: Boolean(anchorId),
  })

  useEffect(() => {
    const ids = reportQuery.data?.included_party_ids
    if (!ids) return
    setIncluded((current) => {
      if (current && current.join(",") === ids.join(",")) return current
      return ids
    })
  }, [reportQuery.data])

  const statementsQuery = useQuery({
    queryKey: ["billShareStatements"],
    queryFn: fetchBillShareStatements,
  })

  const report = reportQuery.data
  const includedParties = report?.included_parties ?? []

  function applyPreset(next: PeriodPreset) {
    setPreset(next)
    if (next !== "custom") {
      const range = periodForPreset(next)
      setStart(range.start)
      setEnd(range.end)
    }
  }

  async function changeAnchor(nextAnchor: string) {
    setAnchorId(nextAnchor)
    setIncluded(null)
  }

  async function toggleParty(partyId: string) {
    if (partyId === anchorId) return
    const current = included ?? report?.included_party_ids ?? [selfId, anchorId]
    const next = current.includes(partyId)
      ? current.filter((id) => id !== partyId)
      : [...current, partyId]
    if (!next.includes(anchorId)) next.push(anchorId)
    setIncluded(next)
    try {
      await saveBillShareReportPrefs(anchorId, next)
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save columns")
    }
  }

  async function issue() {
    setError(null)
    try {
      await issueBillShareStatement({
        start,
        end,
        anchor_party_id: anchorId,
        included_party_ids: included ?? report?.included_party_ids ?? [],
        show_transactions: showTransactions,
      })
      await queryClient.invalidateQueries({ queryKey: ["billShareStatements"] })
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not issue PDF")
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Bill Share</h1>
        <p className="text-muted-foreground mt-1 text-sm">
          Statement for one anchor party. Lines appear when that party&apos;s
          share is greater than zero.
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
        <label className="text-sm" htmlFor="bill-share-anchor">
          Anchor
        </label>
        <select
          id="bill-share-anchor"
          className="border-input bg-background h-8 rounded-md border px-2 text-sm"
          value={anchorId}
          onChange={(event) => changeAnchor(event.target.value)}
        >
          {parties.map((party) => (
            <option key={party.id} value={party.id}>
              {party.name}
            </option>
          ))}
        </select>
        {parties.map((party) => {
          const on =
            (included ?? report?.included_party_ids ?? []).includes(party.id) ||
            party.id === anchorId
          return (
            <Button
              key={party.id}
              type="button"
              size="sm"
              variant={on ? "default" : "outline"}
              disabled={party.id === anchorId}
              aria-pressed={on}
              onClick={() => toggleParty(party.id)}
            >
              {party.name} {on ? "on" : "off"}
            </Button>
          )
        })}
        <Button
          type="button"
          size="sm"
          variant={showTransactions ? "default" : "outline"}
          aria-pressed={showTransactions}
          onClick={() => setShowTransactions((value) => !value)}
        >
          Show transactions
        </Button>
        {canWrite ? (
          <Button type="button" size="sm" onClick={issue}>
            Issue PDF
          </Button>
        ) : null}
      </div>

      {report ? (
        <>
          <Card>
            <CardHeader>
              <CardTitle>
                {report.anchor.name} · {report.start} to {report.end}
              </CardTitle>
              <p className="text-muted-foreground text-sm">
                Parties included: {report.named_parties.join(", ")}. Bill total
                stays the full bill when a party column is off. Percents are
                each party&apos;s dollars divided by that row&apos;s bill total,
                after pins.
              </p>
            </CardHeader>
          </Card>
          {report.months.length > 0 ? (
            <Card>
              <CardHeader>
                <CardTitle>Month subtotals</CardTitle>
                <p className="text-muted-foreground text-sm">
                  Each month adds up to the statement total.
                </p>
              </CardHeader>
              <CardContent className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Month</TableHead>
                      <TableHead className="text-right">Bill total</TableHead>
                      {includedParties.map((party) => (
                        <TableHead key={party.id} className="text-right">
                          {party.name}
                        </TableHead>
                      ))}
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {report.months.map((month) => (
                      <TableRow key={month.month}>
                        <TableCell className="font-medium">
                          {formatBillShareMonth(month.month)}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {formatMoney(month.bill_total)}
                        </TableCell>
                        {includedParties.map((party) => (
                          <ShareAmount
                            key={party.id}
                            amount={month.totals[party.id]}
                            billTotal={month.bill_total}
                          />
                        ))}
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
          ) : null}
          <Card>
            <CardHeader>
              <CardTitle>Categories</CardTitle>
            </CardHeader>
            <CardContent className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Category</TableHead>
                    <TableHead className="text-right">Bill total</TableHead>
                    {includedParties.map((party) => (
                      <TableHead key={party.id} className="text-right">
                        {party.name}
                      </TableHead>
                    ))}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {report.categories.map((category) => (
                    <Fragment key={category.category}>
                      <TableRow>
                        <TableCell className="font-medium">
                          {category.category}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {formatMoney(category.bill_total)}
                        </TableCell>
                        {includedParties.map((party) => (
                          <ShareAmount
                            key={party.id}
                            amount={category.totals[party.id]}
                            billTotal={category.bill_total}
                          />
                        ))}
                      </TableRow>
                      {showTransactions
                        ? category.journals.map((journal) => (
                            <TableRow key={journal.transaction_journal_id}>
                              <TableCell className="text-muted-foreground pl-6">
                                {journal.date} {journal.description}
                                {journal.pinned ? " · pin" : ""}
                              </TableCell>
                              <TableCell className="text-right tabular-nums">
                                {formatMoney(journal.amount)}
                              </TableCell>
                              {includedParties.map((party) => (
                                <ShareAmount
                                  key={party.id}
                                  amount={journal.shares[party.id]}
                                  billTotal={journal.amount}
                                />
                              ))}
                            </TableRow>
                          ))
                        : null}
                    </Fragment>
                  ))}
                  <TableRow>
                    <TableCell className="font-medium">Total</TableCell>
                    <TableCell className="text-right tabular-nums">
                      {formatMoney(report.bill_total)}
                    </TableCell>
                    {includedParties.map((party) => (
                      <ShareAmount
                        key={party.id}
                        amount={report.totals[party.id]}
                        billTotal={report.bill_total}
                      />
                    ))}
                  </TableRow>
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>Issued statements</CardTitle>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Period</TableHead>
                <TableHead>Anchor</TableHead>
                <TableHead>Parties</TableHead>
                <TableHead>Transactions</TableHead>
                <TableHead>Issued</TableHead>
                <TableHead>Issuer</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {(statementsQuery.data ?? []).map((statement) => (
                <TableRow key={statement.id}>
                  <TableCell>
                    {statement.period_start} to {statement.period_end}
                  </TableCell>
                  <TableCell>{statement.anchor_name}</TableCell>
                  <TableCell>
                    {statement.included_party_names.join(", ")}
                  </TableCell>
                  <TableCell>
                    {statement.show_transactions ? "Shown" : "Hidden"}
                  </TableCell>
                  <TableCell>{statement.issued_at.slice(0, 10)}</TableCell>
                  <TableCell>{statement.issued_by ?? "—"}</TableCell>
                  <TableCell>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => downloadBillShareStatement(statement)}
                    >
                      Download
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
      {error ? <p className="text-destructive text-sm">{error}</p> : null}
    </div>
  )
}
