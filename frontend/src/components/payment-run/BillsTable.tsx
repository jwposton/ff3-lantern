import { ChevronDown, ChevronRight, Pencil } from "lucide-react"
import { Fragment, useMemo, useState } from "react"
import { Link } from "react-router-dom"

import { AmountDueInput } from "@/components/payment-run/AmountDueInput"
import { PlannedAmountInput } from "@/components/payment-run/PlannedAmountInput"
import { WorksheetPortalLinkAnchor } from "@/components/payment-run/WorksheetPortalLinkAnchor"
import {
  ACTIONS_CELL_CLASS,
  ACTIONS_HEAD_CLASS,
  COMPACT_TABLE,
  WorksheetNameLink,
  bucketLabel,
  cardName,
  formatPmtSrcRail,
} from "@/components/payment-run/worksheetTableUtils"
import { Badge } from "@/components/ui/badge"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { formatDisplayAmount } from "@/lib/formatDisplay"
import { buildFireflyBillUrl } from "@/lib/fireflyLinks"
import type {
  BillRow,
  CreditCardRow,
  FundingBucketRollup,
  SectionSubtotals,
  WorksheetBillGroupSummary,
} from "@/lib/paymentRunApi"
import {
  buildForecastDueAriaLabel,
  buildForecastDueTooltipLines,
  isForecastSourcedAmountDue,
  shouldShowForecastDueTooltip,
} from "@/lib/paymentRunFormat"
import {
  readExpandedBillGroups,
  writeExpandedBillGroups,
} from "@/lib/worksheetBillGroupExpand"
import {
  aggregateGroupParent,
  deriveWorksheetBillRows,
} from "@/lib/worksheetBillGroups"
import { cn } from "@/lib/utils"

export { COMPACT_TABLE }

type PaidRow = { paid_at: string | null }

export function countPaidRows<T extends PaidRow>(rows: T[]): number {
  return rows.filter((row) => Boolean(row.paid_at)).length
}

function parseAmount(value: string | null | undefined): number {
  if (!value) return 0
  const parsed = Number.parseFloat(value)
  return Number.isFinite(parsed) ? parsed : 0
}

function isMutedIntermittent(row: BillRow): boolean {
  return (
    row.amount_mode === "intermittent" &&
    parseAmount(row.planned_amount) === 0 &&
    !row.planned_amount_override &&
    !row.amount_due_override
  )
}

function ForecastDueCell({
  row,
  isPaid,
  onCommit,
}: {
  row: BillRow
  isPaid: boolean
  onCommit: BillsTableProps["onAmountDueBlur"]
}) {
  const showEmphasis = isForecastSourcedAmountDue(row) && !isPaid
  const showTooltip = shouldShowForecastDueTooltip(row)
  const showSuggestedLine = row.amount_due_source === "posted"

  const dueInput = (
    <AmountDueInput
      row={row}
      isPaid={isPaid}
      onCommit={onCommit}
    />
  )

  if (!showTooltip || !row.forecast) {
    return dueInput
  }

  const tooltipLines = buildForecastDueTooltipLines(row.forecast, {
    showSuggestedLine,
  })
  const ariaLabel = buildForecastDueAriaLabel(row.forecast, {
    showSuggestedLine,
  })

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <div
          className="relative inline-flex rounded-sm has-[:focus-visible]:outline-hidden has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring"
          aria-label={ariaLabel}
          data-testid="forecast-due-tooltip-trigger"
        >
          {showEmphasis ? (
            <span
              className="pointer-events-none absolute inset-0 rounded-sm ring-2 ring-violet-500/55"
              data-testid="forecast-due-emphasis"
            />
          ) : null}
          {dueInput}
        </div>
      </TooltipTrigger>
      <TooltipContent side="top" className="max-w-xs">
        <div className="flex flex-col gap-1 text-xs">
          {tooltipLines.map((line) => (
            <span key={line}>{line}</span>
          ))}
        </div>
      </TooltipContent>
    </Tooltip>
  )
}

function formatAggregateRail(rail: string): string {
  if (rail === "Mixed") return "Mixed"
  return rail === "credit_card" ? "Card" : "Bank"
}

function formatAggregateBucket(
  buckets: FundingBucketRollup[],
  bucketKey: string,
): string {
  if (bucketKey === "Mixed") return "Mixed"
  return bucketLabel(buckets, bucketKey)
}

type BillsTableProps = {
  rows: BillRow[]
  billGroups?: WorksheetBillGroupSummary[]
  buckets: FundingBucketRollup[]
  creditCards: CreditCardRow[]
  subtotals: SectionSubtotals["bills"]
  fireflyBaseUrl?: string
  onPlannedBlur: (
    rowKey: string,
    body: { planned_amount: string; clear_planned_override?: boolean },
  ) => Promise<void>
  onAmountDueBlur: (
    rowKey: string,
    body: { amount_due: string; clear_amount_due_override?: boolean },
  ) => Promise<void>
  onPaidChange: (row: BillRow, paid: boolean) => Promise<void>
  onEditRegistration?: (row: BillRow) => void
  readOnly?: boolean
  showPosted?: boolean
}

type RenderBillRowOptions = {
  indent?: boolean
}

export function BillsTable({
  rows,
  billGroups = [],
  buckets,
  creditCards,
  subtotals,
  fireflyBaseUrl,
  onPlannedBlur,
  onAmountDueBlur,
  onPaidChange,
  onEditRegistration,
  readOnly = false,
  showPosted = false,
}: BillsTableProps) {
  const paidCount = countPaidRows(rows)
  const derivedRows = useMemo(
    () => deriveWorksheetBillRows("bills", rows, billGroups ?? []),
    [rows, billGroups],
  )
  const [expandedGroupIds, setExpandedGroupIds] = useState(() =>
    readExpandedBillGroups(),
  )

  function toggleGroup(groupId: string) {
    setExpandedGroupIds((prev) => {
      const next = new Set(prev)
      if (next.has(groupId)) {
        next.delete(groupId)
      } else {
        next.add(groupId)
      }
      writeExpandedBillGroups(next)
      return next
    })
  }

  function renderBillRow(row: BillRow, options: RenderBillRowOptions = {}) {
    const { indent = false } = options
    const isPaid = Boolean(row.paid_at)
    const billName = row.row_label ?? `Bill ${row.registry_id}`
    const muted = isMutedIntermittent(row)
    const isCcRail = row.payment_rail === "credit_card"
    const viaCard = cardName(creditCards, row.credit_card_account_id)
    const fireflyBillUrl = buildFireflyBillUrl(
      fireflyBaseUrl,
      row.firefly_bill_id,
    )

    return (
      <TableRow
        key={row.row_key}
        data-state={
          muted ? "muted-intermittent" : isPaid ? "paid" : undefined
        }
        className={cn(
          muted && "opacity-70",
          isPaid &&
            "!bg-emerald-50/80 hover:!bg-emerald-50/70 dark:!bg-emerald-950/25",
        )}
      >
        <TableCell className={cn("min-w-[8.75rem]", indent && "pl-6")}>
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <WorksheetNameLink
              href={fireflyBillUrl}
              muted={muted}
              paid={isPaid}
            >
              {billName}
            </WorksheetNameLink>
            {isCcRail && viaCard ? (
              <Badge
                variant="outline"
                className="text-muted-foreground shrink-0 text-[10px]"
              >
                Via {viaCard}
              </Badge>
            ) : null}
          </div>
        </TableCell>
        <TableCell className="text-muted-foreground">
          {formatPmtSrcRail(row)}
        </TableCell>
        <TableCell className="max-w-[6rem] truncate text-muted-foreground">
          {isCcRail ? "—" : bucketLabel(buckets, row.funding_bucket_key)}
        </TableCell>
        <TableCell className="text-right">
          {readOnly ? (
            <span className="tabular-nums">
              {formatDisplayAmount(row.amount_due)}
            </span>
          ) : (
            <ForecastDueCell
              row={row}
              isPaid={isPaid}
              onCommit={onAmountDueBlur}
            />
          )}
        </TableCell>
        <TableCell className="text-right">
          {readOnly ? (
            <span className="tabular-nums">
              {formatDisplayAmount(row.planned_amount)}
            </span>
          ) : (
            <PlannedAmountInput
              row={row}
              isPaid={isPaid}
              onCommit={onPlannedBlur}
            />
          )}
        </TableCell>
        {showPosted ? (
          <TableCell className="text-right tabular-nums">
            {formatDisplayAmount(row.posted_amount ?? "0.00")}
          </TableCell>
        ) : null}
        <TableCell className="text-center">
          <input
            type="checkbox"
            role="checkbox"
            className="size-3.5"
            aria-label={`Mark ${billName} paid`}
            checked={isPaid}
            disabled={readOnly}
            onChange={(event) => void onPaidChange(row, event.target.checked)}
          />
        </TableCell>
        <TableCell className={ACTIONS_CELL_CLASS}>
          <div className="inline-flex items-center justify-center gap-0.5">
            {row.external_link ? (
              <WorksheetPortalLinkAnchor
                link={row.external_link}
                rowName={billName}
              />
            ) : null}
            {!readOnly && onEditRegistration ? (
              <button
                type="button"
                className="text-muted-foreground hover:text-foreground rounded p-0.5"
                aria-label={`Edit ${billName} registration`}
                onClick={() => onEditRegistration(row)}
              >
                <Pencil className="size-3" aria-hidden />
              </button>
            ) : row.registry_id ? (
              <Link
                to={`/manage/bills/${row.registry_id}`}
                className="text-muted-foreground hover:text-foreground inline-flex rounded p-0.5"
                aria-label={`Manage ${billName}`}
              >
                <Pencil className="size-3" aria-hidden />
              </Link>
            ) : null}
          </div>
        </TableCell>
      </TableRow>
    )
  }

  return (
    <div className="overflow-x-auto rounded-md border">
      <Table className={COMPACT_TABLE}>
        <TableHeader>
          <TableRow>
            <TableHead className="min-w-[8.75rem]">Bill</TableHead>
            <TableHead className="w-[5.5rem]">Pay from</TableHead>
            <TableHead className="w-[6rem]">Account</TableHead>
            <TableHead className="w-[6rem] text-right">Amt. Due</TableHead>
            <TableHead className="w-[7rem] text-right">Planned</TableHead>
            {showPosted ? (
              <TableHead className="w-[6rem] text-right">Posted</TableHead>
            ) : null}
            <TableHead className="w-[4.5rem] text-center">Paid</TableHead>
            <TableHead className={ACTIONS_HEAD_CLASS}>Actions</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {derivedRows.map((item) => {
            if (item.kind === "individual") {
              return renderBillRow(item.row)
            }

            if (item.kind === "group_child") {
              return null
            }

            const { group, children } = item
            const isExpanded = expandedGroupIds.has(group.id)
            const aggregate = aggregateGroupParent(children)

            return (
              <Fragment key={`group:${group.id}`}>
                <TableRow>
                  <TableCell className="min-w-[8.75rem]">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <button
                        type="button"
                        className="text-muted-foreground hover:text-foreground shrink-0 rounded p-0.5"
                        aria-expanded={isExpanded}
                        aria-label={`${isExpanded ? "Collapse" : "Expand"} ${group.label} bills`}
                        onClick={() => toggleGroup(group.id)}
                      >
                        {isExpanded ? (
                          <ChevronDown className="size-3.5" aria-hidden />
                        ) : (
                          <ChevronRight className="size-3.5" aria-hidden />
                        )}
                      </button>
                      <span className="font-medium">{group.label}</span>
                    </div>
                  </TableCell>
                  <TableCell className="text-muted-foreground">
                    {formatAggregateRail(aggregate.payment_rail)}
                  </TableCell>
                  <TableCell className="max-w-[6rem] truncate text-muted-foreground">
                    {formatAggregateBucket(
                      buckets,
                      aggregate.funding_bucket_key,
                    )}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {formatDisplayAmount(aggregate.amount_due)}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {formatDisplayAmount(aggregate.planned_amount)}
                  </TableCell>
                  {showPosted ? (
                    <TableCell className="text-right tabular-nums">
                      {formatDisplayAmount(
                        children
                          .reduce(
                            (sum, child) =>
                              sum + parseAmount(child.posted_amount ?? "0"),
                            0,
                          )
                          .toFixed(2),
                      )}
                    </TableCell>
                  ) : null}
                  <TableCell className="text-center tabular-nums text-muted-foreground">
                    {aggregate.paid}
                  </TableCell>
                  <TableCell className={ACTIONS_CELL_CLASS}>
                    <Link
                      to={`/manage/payment-run/bill-groups?group=${encodeURIComponent(group.id)}`}
                      className="text-primary text-xs underline-offset-2 hover:underline"
                    >
                      Manage group
                    </Link>
                  </TableCell>
                </TableRow>
                {isExpanded
                  ? children.map((child) =>
                      renderBillRow(child, { indent: true }),
                    )
                  : null}
              </Fragment>
            )
          })}
          {rows.length > 0 ? (
            <TableRow className="bg-muted/40 font-semibold hover:bg-muted/40">
              <TableCell colSpan={3}>Subtotal</TableCell>
              <TableCell
                className="text-right tabular-nums"
                data-testid="bills-due-subtotal"
              >
                {formatDisplayAmount(subtotals.due)}
              </TableCell>
              <TableCell
                className="text-right tabular-nums"
                data-testid="bills-planned-cash-subtotal"
              >
                {formatDisplayAmount(subtotals.planned_cash)}
              </TableCell>
              {showPosted ? (
                <TableCell className="text-right tabular-nums">
                  {formatDisplayAmount(
                    rows
                      .reduce(
                        (sum, row) => sum + parseAmount(row.posted_amount ?? "0"),
                        0,
                      )
                      .toFixed(2),
                  )}
                </TableCell>
              ) : null}
              <TableCell className="text-center tabular-nums text-muted-foreground font-normal">
                {paidCount}/{rows.length}
              </TableCell>
              <TableCell className={ACTIONS_CELL_CLASS}>—</TableCell>
            </TableRow>
          ) : null}
        </TableBody>
      </Table>
    </div>
  )
}
