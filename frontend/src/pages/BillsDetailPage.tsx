import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { AlertTriangle, ExternalLink, Plus, RefreshCw } from "lucide-react"
import {
  Link,
  Navigate,
  NavLink,
  useNavigate,
  useParams,
} from "react-router-dom"
import { useQueryClient } from "@tanstack/react-query"
import { toast } from "sonner"

import { BillRegistrationSheet, type BillRegistrationEditTarget } from "@/components/payment-run/BillRegistrationSheet"
import { BillDiscoveryConfigSection } from "@/components/payment-run/BillDiscoveryConfigSection"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import { Skeleton } from "@/components/ui/skeleton"
import {
  registeredBillsQueryKey,
  useBillHistory,
  useRegisteredBills,
  billHistoryQueryKey,
} from "@/hooks/useBillHistory"
import { useHealth } from "@/hooks/useHealth"
import {
  paymentRunQueryKey,
  usePaymentWorksheet,
} from "@/hooks/usePaymentWorksheet"
import {
  buildFireflyBillUrl,
  buildFireflyTransactionUrl,
} from "@/lib/fireflyLinks"
import { formatDisplayAmount, formatDisplayDate } from "@/lib/formatDisplay"
import {
  billGroupsQueryKey,
  currentMonthKey,
  deleteBillRegistry,
  externalLinksQueryKey,
  fetchAvailableBills,
  registerBill,
  repairBillLinkRule,
  updateBillRegistry,
  type AvailableFireflyBill,
  type BillForecast,
  type BillHistoryTransaction,
  type RegisterBillPayload,
  type RegisteredBillListItem,
} from "@/lib/paymentRunApi"

function hasPositiveSuggestedAmount(amount: string | null | undefined): boolean {
  if (amount == null || amount === "") {
    return false
  }
  const parsed = Number.parseFloat(amount)
  return Number.isFinite(parsed) && parsed > 0
}

function formatForecastMonthLabel(monthKey: string): string {
  const [yearPart, monthPart] = monthKey.split("-")
  const year = Number.parseInt(yearPart ?? "", 10)
  const month = Number.parseInt(monthPart ?? "", 10)
  if (!Number.isFinite(year) || !Number.isFinite(month)) {
    return monthKey
  }
  return new Date(year, month - 1, 1).toLocaleDateString("en-US", {
    month: "long",
    year: "numeric",
  })
}

function shouldShowBillDetailForecast(
  amountMode: string | undefined,
  forecast: BillForecast | undefined,
): boolean {
  return amountMode === "intermittent" && forecast != null
}

function BillDetailForecastCard({ forecast }: { forecast: BillForecast }) {
  const monthLabel = formatForecastMonthLabel(forecast.month)
  const hasSuggested = hasPositiveSuggestedAmount(forecast.suggested_amount)

  return (
    <Card data-testid="bill-detail-forecast">
      <CardContent className="space-y-2 pt-6">
        <h3 className="text-sm font-medium">
          Worksheet forecast for {monthLabel}
        </h3>
        <p className="text-sm">
          Likelihood: {forecast.likelihood}
        </p>
        {hasSuggested ? (
          <p className="text-sm">
            Suggested amount: {formatDisplayAmount(forecast.suggested_amount)}
          </p>
        ) : (
          <p className="text-sm text-muted-foreground">
            No suggested amount for this month.
          </p>
        )}
        {forecast.last_payment_date ? (
          <p className="text-sm text-muted-foreground">
            Last payment: {forecast.last_payment_date}
          </p>
        ) : null}
        {forecast.seasonal?.detected && forecast.seasonal.active_month_labels ? (
          <p className="text-sm">
            Active season: {forecast.seasonal.active_month_labels}
          </p>
        ) : null}
        {forecast.n > 0 ? (
          <p className="text-sm text-muted-foreground">
            Based on average of {forecast.n} recent payments
          </p>
        ) : null}
        <p className="text-sm text-muted-foreground">
          Advisory only — does not set planned amount. Edit Due on the Payment
          Worksheet to confirm.
        </p>
      </CardContent>
    </Card>
  )
}

function MetricBlock({
  label,
  value,
  hint,
}: {
  label: string
  value: string
  hint?: string
}) {
  return (
    <div className="space-y-1">
      <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
        {label}
      </p>
      <p className="text-2xl font-bold leading-tight tracking-tight tabular-nums sm:text-[28px]">
        {value}
      </p>
      {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
    </div>
  )
}

function formatWindowCaption(window: { start: string; end: string }): string {
  const startDate = new Date(window.start)
  const endDate = new Date(window.end)
  const startPart = startDate.toLocaleDateString("en-US", {
    month: "short",
    year: "numeric",
  })
  const endPart = endDate.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  })
  return `${startPart} – ${endPart}`
}

function sectionBadgeVariant(section: string): "secondary" | "outline" {
  return section === "liabilities" ? "outline" : "secondary"
}

function sectionBadgeLabel(section: string): string {
  return section === "liabilities" ? "Liabilities" : "Bills"
}

function BillPickerList({
  bills,
  loading,
  error,
  onRetry,
  onLinkExisting,
  onRegisterNew,
}: {
  bills: RegisteredBillListItem[]
  loading: boolean
  error: boolean
  onRetry: () => void
  onLinkExisting: () => void
  onRegisterNew: () => void
}) {
  if (loading) {
    return (
      <div className="rounded-lg border bg-card p-3 space-y-2">
        {Array.from({ length: 5 }).map((_, index) => (
          <Skeleton key={index} className="h-11 w-full" />
        ))}
      </div>
    )
  }

  if (error) {
    return (
      <div className="rounded-lg border border-destructive/50 bg-card p-4 space-y-3">
        <p className="text-destructive text-sm">
          Could not load registered bills. Try again.
        </p>
        <Button variant="outline" size="sm" onClick={onRetry}>
          Try again
        </Button>
      </div>
    )
  }

  if (bills.length === 0) {
    return (
      <div className="rounded-lg border bg-card p-8 text-center space-y-3">
        <p className="font-medium">No bills registered yet</p>
        <p className="text-muted-foreground text-sm">
          Link a bill that already exists in Firefly, or register a new one, to
          see payment history here.
        </p>
        <div className="flex flex-col items-center gap-2 sm:flex-row sm:justify-center">
          <Button type="button" onClick={onLinkExisting}>
            Link existing bill
          </Button>
          <Button type="button" variant="outline" onClick={onRegisterNew}>
            Register new bill
          </Button>
        </div>
        <p className="text-muted-foreground text-sm">
          Or{" "}
          <Link
            to="/manage/payment-run/discover"
            className="font-medium text-primary underline-offset-2 hover:underline"
          >
            find recurring bills
          </Link>{" "}
          from withdrawal history.
        </p>
      </div>
    )
  }

  return (
    <div className="rounded-lg border bg-card max-h-[calc(100vh-12rem)] overflow-y-auto lg:max-h-[calc(100vh-12rem)] max-lg:max-h-64">
      <ul>
        {bills.map((bill) => (
          <li key={bill.registry_id}>
            <NavLink
              to={`/manage/bills/${bill.registry_id}`}
              className={({ isActive }) =>
                [
                  "flex min-h-[44px] items-center justify-between gap-2 px-3 py-2.5 text-sm font-medium hover:bg-muted/50",
                  isActive ? "bg-muted font-semibold" : "",
                ].join(" ")
              }
            >
              <span className="truncate">{bill.row_label ?? "Unnamed bill"}</span>
              <Badge variant={sectionBadgeVariant(bill.worksheet_section)}>
                {sectionBadgeLabel(bill.worksheet_section)}
              </Badge>
            </NavLink>
          </li>
        ))}
      </ul>
    </div>
  )
}

function BillTransactionTable({
  transactions,
  fireflyBaseUrl,
}: {
  transactions: BillHistoryTransaction[]
  fireflyBaseUrl?: string
}) {
  if (transactions.length === 0) {
    return (
      <div className="rounded-md border p-6 space-y-2">
        <p className="font-medium">No payments in this period</p>
        <p className="text-muted-foreground text-sm">
          No payments linked to this bill in the last 12 months. Check that
          import rules attach withdrawals in Firefly, or open the bill in
          Firefly to review links.
        </p>
      </div>
    )
  }

  return (
    <div className="rounded-md border overflow-x-auto">
      <div className="px-4 py-2.5">
        <table className="w-full min-w-[24rem] table-fixed text-xs [&_th]:font-medium [&_th]:text-muted-foreground [&_td]:py-1 [&_th]:py-1">
          <colgroup>
            <col style={{ width: "5.5rem" }} />
            <col style={{ width: "8rem" }} />
            <col style={{ width: "8rem" }} />
            <col style={{ width: "5.5rem" }} />
          </colgroup>
          <thead>
            <tr>
              <th className="pr-3 text-left whitespace-nowrap">Date</th>
              <th className="pr-3 text-left">Description</th>
              <th className="pr-3 text-left">Payee</th>
              <th className="text-right whitespace-nowrap">Amount</th>
            </tr>
          </thead>
          <tbody>
            {transactions.map((txn, index) => {
              const fireflyUrl = buildFireflyTransactionUrl(
                fireflyBaseUrl,
                txn.journal_id,
              )
              const rowKey = `${txn.date}-${txn.journal_id ?? index}`
              return (
                <tr key={rowKey} className="border-t border-border/40">
                  <td className="pr-3 tabular-nums whitespace-nowrap">
                    {formatDisplayDate(txn.date)}
                  </td>
                  <td className="pr-3 truncate">
                    {fireflyUrl ? (
                      <a
                        href={fireflyUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-primary block truncate underline-offset-2 hover:underline"
                        title={txn.description ?? undefined}
                      >
                        {txn.description ?? "—"}
                      </a>
                    ) : (
                      <span
                        className="block truncate"
                        title={txn.description ?? undefined}
                      >
                        {txn.description ?? "—"}
                      </span>
                    )}
                  </td>
                  <td
                    className="text-muted-foreground pr-3 truncate"
                    title={txn.payee ?? undefined}
                  >
                    {txn.payee ?? "—"}
                  </td>
                  <td className="text-right tabular-nums whitespace-nowrap">
                    {formatDisplayAmount(txn.amount)}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </div>
  )
}

function BillRuleSyncWarning({
  registryId,
  onRepaired,
}: {
  registryId: number
  onRepaired: () => void
}) {
  const [repairing, setRepairing] = useState(false)

  return (
    <div className="rounded-lg border border-amber-500/50 bg-amber-500/5 p-4 space-y-3">
      <div className="flex items-start gap-2">
        <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" />
        <div className="space-y-1">
          <p className="text-sm font-medium">Import rule out of sync</p>
          <p className="text-muted-foreground text-sm">
            The Firefly rule that links withdrawals to this bill still points at
            an old bill name. New imports may not attach to this bill until you
            repair the rule.
          </p>
        </div>
      </div>
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={repairing}
        onClick={() => {
          setRepairing(true)
          void repairBillLinkRule(registryId)
            .then(() => {
              toast.success("Import rule repaired")
              onRepaired()
            })
            .catch((error: unknown) => {
              toast.error(
                error instanceof Error
                  ? error.message
                  : "Could not repair import rule.",
              )
            })
            .finally(() => setRepairing(false))
        }}
      >
        {repairing ? "Repairing…" : "Repair rule"}
      </Button>
    </div>
  )
}

function BillDetailPanel({
  registryId,
  bills,
  billsLoaded,
  onEditRegistration,
  onRowLabelSynced,
  onDeleteRegistration,
}: {
  registryId: string | undefined
  bills: RegisteredBillListItem[]
  billsLoaded: boolean
  onEditRegistration?: (bill: RegisteredBillListItem) => void
  onRowLabelSynced?: (registryId: number, rowLabel: string) => void
  onDeleteRegistration?: (bill: RegisteredBillListItem) => void
}) {
  const parsedId =
    registryId != null ? Number.parseInt(registryId, 10) : Number.NaN
  const validId = Number.isFinite(parsedId) ? parsedId : null
  const selectedBill =
    validId != null
      ? bills.find((bill) => bill.registry_id === validId)
      : undefined

  const historyEnabled =
    validId != null && (!billsLoaded || selectedBill != null)
  const {
    data: history,
    isPending: historyPending,
    isError: historyError,
    refetch: refetchHistory,
  } = useBillHistory(historyEnabled ? validId : null)

  const rowLabelSyncedHandled = useRef(false)
  useEffect(() => {
    rowLabelSyncedHandled.current = false
  }, [validId])

  useEffect(() => {
    if (!history?.row_label_synced || validId == null || rowLabelSyncedHandled.current) {
      return
    }
    const label = (history.row_label ?? history.name ?? "").trim()
    if (!label) return
    rowLabelSyncedHandled.current = true
    onRowLabelSynced?.(validId, label)
  }, [
    history?.row_label_synced,
    history?.row_label,
    history?.name,
    validId,
    onRowLabelSynced,
  ])

  if (!registryId) {
    if (bills.length > 0) {
      return (
        <p className="text-muted-foreground text-sm">
          Select a bill to view its payment history.
        </p>
      )
    }
    return null
  }

  if (billsLoaded && validId != null && !selectedBill) {
    return (
      <div className="rounded-lg border border-destructive/50 bg-card p-4 space-y-2">
        <p className="text-destructive text-sm">
          This bill is no longer registered or was removed from Firefly. Return
          to the list or update registration on the payment worksheet.
        </p>
      </div>
    )
  }

  const fireflyBaseUrl = history?.firefly_base_url
  const billUrl = buildFireflyBillUrl(
    fireflyBaseUrl,
    history?.firefly_bill_id ?? selectedBill?.firefly_bill_id,
  )

  return (
    <div className="space-y-4">
      {historyPending && (
        <>
          <Skeleton className="h-8 w-48" />
          <Card>
            <CardContent className="pt-6">
              <div className="grid grid-cols-1 gap-6 sm:grid-cols-3">
                {Array.from({ length: 3 }).map((_, index) => (
                  <Skeleton key={index} className="h-16 w-full" />
                ))}
              </div>
            </CardContent>
          </Card>
          <div className="space-y-2">
            <Skeleton className="h-5 w-32" />
            {Array.from({ length: 3 }).map((_, index) => (
              <Skeleton key={index} className="h-6 w-full" />
            ))}
          </div>
        </>
      )}

      {historyError && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-3">
            <h2 className="text-xl font-semibold">
              {selectedBill?.row_label ?? "Bill"}
            </h2>
            {selectedBill && onEditRegistration ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => onEditRegistration(selectedBill)}
              >
                Edit registration
              </Button>
            ) : null}
            {selectedBill && onDeleteRegistration ? (
              <Button
                type="button"
                variant="destructive"
                size="sm"
                onClick={() => onDeleteRegistration(selectedBill)}
              >
                Delete
              </Button>
            ) : null}
          </div>
          <div className="rounded-lg border border-destructive/50 bg-card p-4 space-y-3">
            <p className="text-destructive text-sm">
              Could not load bill history. Try again.
            </p>
            <Button variant="outline" size="sm" onClick={() => refetchHistory()}>
              Try again
            </Button>
          </div>
        </div>
      )}

      {!historyPending && !historyError && history && (
        <>
          {history.rule_sync_status === "out_of_sync" && validId != null ? (
            <BillRuleSyncWarning
              registryId={validId}
              onRepaired={() => {
                void refetchHistory()
                if (validId != null && history?.name) {
                  onRowLabelSynced?.(validId, history.name)
                }
              }}
            />
          ) : null}
          <div className="flex flex-wrap items-center gap-3">
            <h2 className="text-xl font-semibold">
              {history.name ?? history.row_label ?? selectedBill?.row_label ?? "Bill"}
            </h2>
            {selectedBill && onEditRegistration ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => onEditRegistration(selectedBill)}
              >
                Edit registration
              </Button>
            ) : null}
            {selectedBill && onDeleteRegistration ? (
              <Button
                type="button"
                variant="destructive"
                size="sm"
                onClick={() => onDeleteRegistration(selectedBill)}
              >
                Delete
              </Button>
            ) : null}
            {billUrl ? (
              <Button asChild variant="link" size="sm" className="h-auto px-0">
                <a href={billUrl} target="_blank" rel="noopener noreferrer">
                  Open in Firefly
                  <ExternalLink className="ml-1 size-3.5" />
                </a>
              </Button>
            ) : null}
          </div>

          <Card>
            <CardContent className="pt-6">
              <div className="grid grid-cols-1 gap-6 sm:grid-cols-3">
                <MetricBlock
                  label="12-month total"
                  value={formatDisplayAmount(history.total)}
                />
                <MetricBlock
                  label="Calendar average"
                  value={formatDisplayAmount(history.calendar_average)}
                  hint="12-month window ÷ 12 (prior 12 months until this month's bill posts)"
                />
                <MetricBlock
                  label="Active-month average"
                  value={formatDisplayAmount(history.active_month_average)}
                  hint={
                    history.active_month_count > 0
                      ? `Avg of ${history.active_month_count} months with payments`
                      : "No months with payments"
                  }
                />
              </div>
            </CardContent>
          </Card>

          {shouldShowBillDetailForecast(
            selectedBill?.amount_mode,
            history.forecast,
          ) && history.forecast ? (
            <BillDetailForecastCard forecast={history.forecast} />
          ) : null}

          <div className="space-y-3">
            <h3 className="text-sm font-medium">Linked payments</h3>
            <BillTransactionTable
              transactions={history.transactions}
              fireflyBaseUrl={fireflyBaseUrl}
            />
          </div>
        </>
      )}
    </div>
  )
}

export function BillsDetailPage() {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const month = currentMonthKey()
  const { registryId } = useParams<{ registryId?: string }>()
  const { data: health, isPending: healthPending } = useHealth()
  const { data: worksheetData } = usePaymentWorksheet(month)
  const {
    data: billsData,
    isPending: billsPending,
    isFetching: billsFetching,
    isError: billsError,
    refetch: refetchBills,
  } = useRegisteredBills()
  const refreshing = billsFetching && !billsPending

  const handleRowLabelSynced = useCallback(
    (registryId: number, rowLabel: string) => {
      queryClient.setQueryData<{ data: RegisteredBillListItem[] }>(
        registeredBillsQueryKey(),
        (old) => {
          if (!old) return old
          let changed = false
          const data = old.data.map((bill) => {
            if (bill.registry_id !== registryId) return bill
            if (bill.row_label === rowLabel) return bill
            changed = true
            return { ...bill, row_label: rowLabel }
          })
          return changed ? { data } : old
        },
      )
    },
    [queryClient],
  )

  const [billRegistrationOpen, setBillRegistrationOpen] = useState(false)
  const [billRegistrationMode, setBillRegistrationMode] = useState<
    "create_new" | "link_existing"
  >("link_existing")
  const [availableBills, setAvailableBills] = useState<AvailableFireflyBill[]>(
    [],
  )
  const [loadingAvailableBills, setLoadingAvailableBills] = useState(false)
  const [editTarget, setEditTarget] = useState<BillRegistrationEditTarget | null>(
    null,
  )

  const bills = useMemo(() => {
    const rows = billsData?.data ?? []
    return [...rows].sort((a, b) =>
      (a.row_label ?? "").localeCompare(b.row_label ?? "", undefined, {
        sensitivity: "base",
      }),
    )
  }, [billsData])

  async function openBillRegistration(
    mode: "create_new" | "link_existing",
  ) {
    setBillRegistrationMode(mode)
    setBillRegistrationOpen(true)
    setLoadingAvailableBills(true)
    try {
      const { data } = await fetchAvailableBills()
      setAvailableBills(data)
    } catch {
      setAvailableBills([])
    } finally {
      setLoadingAvailableBills(false)
    }
  }

  async function openEditRegistration(bill: RegisteredBillListItem) {
    setEditTarget({
      registryId: bill.registry_id,
      row_label: bill.row_label,
      worksheet_section: bill.worksheet_section,
      payment_rail: bill.payment_rail,
      funding_bucket_key: null,
      credit_card_account_id: null,
      amount_mode: bill.amount_mode,
    })
    setBillRegistrationOpen(true)
  }

  async function handleRegisterBill(payload: RegisterBillPayload) {
    if (editTarget) {
      await updateBillRegistry(editTarget.registryId, {
        name: payload.name,
        row_label: payload.name,
        amount_mode: payload.amount_mode,
        worksheet_section: payload.worksheet_section,
        payment_rail: payload.payment_rail,
        funding_bucket_key: payload.funding_bucket_key,
        credit_card_account_id: payload.credit_card_account_id,
        amount_min: payload.amount_min,
        amount_max: payload.amount_max,
        repeat_freq: payload.repeat_freq,
        bill_group_id: payload.bill_group_id,
        show_in_group: payload.show_in_group,
        external_link_id: payload.external_link_id ?? null,
      })
      await queryClient.invalidateQueries({ queryKey: paymentRunQueryKey(month) })
      await queryClient.invalidateQueries({ queryKey: registeredBillsQueryKey() })
      await queryClient.invalidateQueries({ queryKey: billGroupsQueryKey() })
      await queryClient.invalidateQueries({ queryKey: externalLinksQueryKey() })
      await queryClient.invalidateQueries({
        queryKey: billHistoryQueryKey(editTarget.registryId),
      })
      setBillRegistrationOpen(false)
      setEditTarget(null)
      toast.success(`${payload.name} updated`, { duration: 4000 })
      await refetchBills()
      return
    }

    const result = await registerBill(payload)
    await queryClient.invalidateQueries({ queryKey: paymentRunQueryKey(month) })
    await queryClient.invalidateQueries({ queryKey: registeredBillsQueryKey() })
    await queryClient.invalidateQueries({ queryKey: billGroupsQueryKey() })
    setBillRegistrationOpen(false)
    toast.success(`${payload.name} registered`, { duration: 4000 })
    if (result.id) {
      navigate(`/manage/bills/${result.id}`)
    } else {
      await refetchBills()
    }
  }

  async function handleDeleteRegistration(bill: RegisteredBillListItem) {
    const billName = bill.row_label?.trim() || "this bill"
    const confirmed = window.confirm(
      `Delete ${billName}?\n\nLantern will remove this registration, delete the Firefly subscription, and delete its link rule. Existing transactions stay as they are.`,
    )
    if (!confirmed) return

    try {
      await deleteBillRegistry(bill.registry_id)
      await queryClient.invalidateQueries({ queryKey: paymentRunQueryKey(month) })
      await queryClient.invalidateQueries({ queryKey: registeredBillsQueryKey() })
      await queryClient.invalidateQueries({ queryKey: billGroupsQueryKey() })
      await queryClient.invalidateQueries({ queryKey: externalLinksQueryKey() })
      const refreshed = await refetchBills()
      const nextBills = refreshed.data?.data ?? []
      const nextTarget = nextBills.find((row) => row.registry_id !== bill.registry_id)
      if (nextTarget) {
        navigate(`/manage/bills/${nextTarget.registry_id}`)
      } else {
        navigate("/manage/bills")
      }
      toast.success(`${billName} deleted`)
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : "Could not delete bill registration.",
      )
    }
  }

  if (!healthPending && health && !health.payment_worksheet_enabled) {
    return <Navigate to="/" replace />
  }

  if (!registryId && !billsPending && bills.length > 0) {
    return <Navigate to={`/manage/bills/${bills[0].registry_id}`} replace />
  }

  return (
    <div className="space-y-8">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight">Bill history</h1>
          <p className="text-muted-foreground text-sm">
            Last 12 months of payments for bills registered on your payment
            worksheet. Link or register bills here to start tracking history.
          </p>
          {registryId ? (
            <BillWindowCaption registryId={registryId} />
          ) : null}
        </div>
        {!billsPending ? (
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              onClick={() => void openBillRegistration("link_existing")}
            >
              <Plus className="mr-2 size-4" />
              Link existing bill
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void openBillRegistration("create_new")}
            >
              Register new bill
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="min-w-[7.5rem]"
              onClick={() => void refetchBills()}
              disabled={refreshing}
            >
              <RefreshCw
                className={
                  refreshing ? "mr-2 size-4 animate-spin" : "mr-2 size-4"
                }
              />
              Refresh
            </Button>
          </div>
        ) : null}
      </div>

      <div className="flex flex-col gap-4 lg:grid lg:grid-cols-[minmax(240px,280px)_1fr] lg:gap-6">
        <BillPickerList
          bills={bills}
          loading={billsPending}
          error={billsError}
          onRetry={() => refetchBills()}
          onLinkExisting={() => void openBillRegistration("link_existing")}
          onRegisterNew={() => void openBillRegistration("create_new")}
        />
        <BillDetailPanel
          registryId={registryId}
          bills={bills}
          billsLoaded={!billsPending}
          onEditRegistration={(bill) => void openEditRegistration(bill)}
          onRowLabelSynced={handleRowLabelSynced}
          onDeleteRegistration={(bill) => void handleDeleteRegistration(bill)}
        />
      </div>

      <BillRegistrationSheet
        open={billRegistrationOpen}
        onOpenChange={(open) => {
          setBillRegistrationOpen(open)
          if (!open) setEditTarget(null)
        }}
        defaultSection="bills"
        initialMode={billRegistrationMode}
        editTarget={editTarget}
        creditCards={worksheetData?.credit_cards ?? []}
        buckets={worksheetData?.buckets ?? []}
        availableBills={availableBills}
        loadingAvailable={loadingAvailableBills}
        fireflyBaseUrl={worksheetData?.firefly_base_url}
        onSubmit={handleRegisterBill}
      />

      <BillDiscoveryConfigSection />
    </div>
  )
}

function BillWindowCaption({ registryId }: { registryId: string }) {
  const parsedId = Number.parseInt(registryId, 10)
  const validId = Number.isFinite(parsedId) ? parsedId : null
  const { data: history } = useBillHistory(validId)

  if (!history?.window) {
    return null
  }

  return (
    <p className="text-muted-foreground text-sm">
      {formatWindowCaption(history.window)}
    </p>
  )
}
