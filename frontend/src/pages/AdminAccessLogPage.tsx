import { Fragment, useState } from "react"
import { keepPreviousData, useQuery } from "@tanstack/react-query"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { useAuth } from "@/context/AuthContext"
import { apiFetch } from "@/lib/apiClient"

const PAGE_LIMIT = 50

const selectClassName =
  "border-input bg-background ring-offset-background focus-visible:ring-ring flex h-9 w-full rounded-md border px-3 py-1 text-sm shadow-xs focus-visible:ring-2 focus-visible:outline-hidden"

const ACCESS_LOG_EVENTS = [
  ["login_success", "Signed in"],
  ["login_failed", "Sign-in failed"],
  ["logout", "Signed out"],
  ["refresh_success", "Session refreshed"],
  ["refresh_reuse", "Refresh token reused"],
  ["oidc_jit_provision", "OIDC user created"],
  ["permission_denied", "Permission denied"],
  ["user_admin_action", "User admin action"],
] as const

const ALLOWED_EVENTS = new Set<string>(ACCESS_LOG_EVENTS.map(([token]) => token))

type AccessLogUser = {
  id: number
  username: string
  display_name: string | null
}

type AccessLogRow = {
  id: number
  occurred_at: string
  event_type: string
  user_id: number | null
  actor_user_id: number | null
  ip_address: string | null
  user_agent: string | null
  detail_json: string | null
}

type AccessLogResponse = {
  data: AccessLogRow[]
  total: number
  limit: number
  offset: number
}

type AccessLogFilters = {
  userId: string
  event: string
  dateFrom: string
  dateTo: string
  limit: number
  offset: number
}

function eventLabel(token: string): string {
  return ACCESS_LOG_EVENTS.find(([value]) => value === token)?.[1] ?? token
}

function userLabel(id: number | null, users: AccessLogUser[]): string {
  if (id == null) return "—"
  const match = users.find((user) => user.id === id)
  if (!match) return `User ${id}`
  const display = match.display_name?.trim()
  return display || match.username
}

function formatWhen(value: string): string {
  return new Date(value).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  })
}

function formatDetail(detailJson: string | null, userAgent: string | null): string {
  const trimmed = detailJson?.trim() ?? ""
  let body = "No detail"
  if (trimmed) {
    try {
      body = JSON.stringify(JSON.parse(trimmed) as unknown, null, 2)
    } catch {
      body = detailJson ?? trimmed
    }
  }
  const agent = userAgent?.trim() ?? ""
  if (!agent) return body
  return `${body}\nUser agent: ${agent}`
}

function buildAccessLogParams(filters: AccessLogFilters): URLSearchParams {
  const params = new URLSearchParams()
  if (filters.userId) params.set("user", filters.userId)
  if (filters.event && ALLOWED_EVENTS.has(filters.event)) {
    params.set("event", filters.event)
  }
  if (filters.dateFrom) params.set("date_from", filters.dateFrom)
  if (filters.dateTo) params.set("date_to", filters.dateTo)
  params.set("limit", String(filters.limit))
  params.set("offset", String(filters.offset))
  return params
}

async function readJson<T>(res: Response): Promise<T> {
  if (!res.ok) {
    throw new Error("Could not load this page. Refresh and try again.")
  }
  return (await res.json()) as T
}

async function fetchAccessLog(params: URLSearchParams): Promise<AccessLogResponse> {
  const res = await apiFetch(`/api/admin/access-log?${params.toString()}`)
  return readJson<AccessLogResponse>(res)
}

async function fetchAccessLogUsers(): Promise<AccessLogUser[]> {
  const res = await apiFetch("/api/admin/users")
  const payload = await readJson<{ data: AccessLogUser[] }>(res)
  return payload.data ?? []
}

export function AdminAccessLogPage() {
  const { isLoading, secured, isSystemAdmin } = useAuth()
  const enabled = !isLoading && secured && isSystemAdmin
  const [openId, setOpenId] = useState<number | null>(null)
  const [userId, setUserId] = useState("")
  const [event, setEvent] = useState("")
  const [dateFrom, setDateFrom] = useState("")
  const [dateTo, setDateTo] = useState("")
  const [offset, setOffset] = useState(0)
  const [limit, setLimit] = useState(PAGE_LIMIT)

  const params = buildAccessLogParams({
    userId,
    event,
    dateFrom,
    dateTo,
    limit,
    offset,
  })

  const logQuery = useQuery({
    queryKey: ["admin", "access-log", params.toString()],
    queryFn: () => fetchAccessLog(params),
    enabled,
    placeholderData: keepPreviousData,
  })
  const usersQuery = useQuery({
    queryKey: ["admin", "access-log", "users"],
    queryFn: fetchAccessLogUsers,
    enabled,
  })

  const rows = logQuery.data?.data ?? []
  const users = usersQuery.data ?? []
  const total = logQuery.data?.total ?? 0
  const hasFilters = Boolean(userId || event || dateFrom || dateTo)
  const pending = logQuery.isPending && logQuery.data === undefined
  const filteredEmpty = !pending && !logQuery.isError && rows.length === 0 && hasFilters
  const unfilteredEmpty =
    !pending && !logQuery.isError && rows.length === 0 && !hasFilters && total === 0
  const showTable = !pending && !logQuery.isError && !filteredEmpty && !unfilteredEmpty

  function resetOffset() {
    setOffset(0)
  }

  function movePage(direction: 1 | -1) {
    const step = logQuery.data?.limit ?? limit
    setLimit(step)
    setOffset((current) => Math.max(0, current + direction * step))
  }

  function clearFilters() {
    setUserId("")
    setEvent("")
    setDateFrom("")
    setDateTo("")
    setOffset(0)
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Access log</h1>
          <p className="text-muted-foreground text-sm">
            Sign-in and security events for this server. Older entries are removed
            automatically after the retention period.
          </p>
        </div>
      </div>

      <div className="space-y-2">
        <div className="flex flex-wrap items-end gap-4">
          <div className="space-y-1">
            <label htmlFor="admin-access-log-user-filter" className="text-sm font-semibold">
              User
            </label>
            <select
              id="admin-access-log-user-filter"
              data-testid="admin-access-log-user-filter"
              className={`${selectClassName} min-w-40`}
              value={userId}
              onChange={(change) => {
                setUserId(change.target.value)
                resetOffset()
              }}
            >
              <option value="">All users</option>
              {users.map((user) => (
                <option key={user.id} value={String(user.id)}>
                  {user.display_name?.trim() || user.username}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1">
            <label htmlFor="admin-access-log-event-filter" className="text-sm font-semibold">
              Event
            </label>
            <select
              id="admin-access-log-event-filter"
              data-testid="admin-access-log-event-filter"
              className={`${selectClassName} min-w-40`}
              value={event}
              onChange={(change) => {
                setEvent(change.target.value)
                resetOffset()
              }}
            >
              <option value="">All events</option>
              {ACCESS_LOG_EVENTS.map(([token, label]) => (
                <option key={token} value={token}>
                  {label}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1">
            <label htmlFor="admin-access-log-date-from" className="text-sm font-semibold">
              From
            </label>
            <Input
              id="admin-access-log-date-from"
              type="date"
              data-testid="admin-access-log-date-from"
              className="min-w-40"
              value={dateFrom}
              onChange={(change) => {
                setDateFrom(change.target.value)
                resetOffset()
              }}
            />
          </div>
          <div className="space-y-1">
            <label htmlFor="admin-access-log-date-to" className="text-sm font-semibold">
              To
            </label>
            <Input
              id="admin-access-log-date-to"
              type="date"
              data-testid="admin-access-log-date-to"
              className="min-w-40"
              value={dateTo}
              onChange={(change) => {
                setDateTo(change.target.value)
                resetOffset()
              }}
            />
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-testid="admin-access-log-clear"
            onClick={clearFilters}
          >
            Clear filters
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">
          Failed sign-ins that do not match an account stay visible only when User is All
          users.
        </p>
      </div>

      {pending ? (
        <Skeleton className="h-32 w-full" />
      ) : logQuery.isError ? (
        <Card>
          <CardContent className="py-8 text-sm">
            Could not load this page. Refresh and try again.
          </CardContent>
        </Card>
      ) : filteredEmpty ? (
        <Card>
          <CardHeader>
            <CardTitle>No events match these filters</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <p className="text-muted-foreground text-sm">Clear filters to see the full log.</p>
            <Button type="button" variant="outline" size="sm" onClick={clearFilters}>
              Clear filters
            </Button>
          </CardContent>
        </Card>
      ) : unfilteredEmpty ? (
        <Card>
          <CardHeader>
            <CardTitle>No security events yet</CardTitle>
          </CardHeader>
          <CardContent className="text-muted-foreground text-sm">
            Events appear here after someone signs in, is denied, or is changed by an admin.
          </CardContent>
        </Card>
      ) : showTable ? (
        <div className="space-y-4">
          <div className="overflow-x-auto rounded-md border" data-testid="admin-access-log-table">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>When</TableHead>
                  <TableHead>Event</TableHead>
                  <TableHead>User</TableHead>
                  <TableHead>Actor</TableHead>
                  <TableHead>IP</TableHead>
                  <TableHead>Detail</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((row) => {
                  const open = openId === row.id
                  return (
                    <Fragment key={row.id}>
                      <TableRow>
                        <TableCell>{formatWhen(row.occurred_at)}</TableCell>
                        <TableCell>
                          <Badge variant="outline">{eventLabel(row.event_type)}</Badge>
                        </TableCell>
                        <TableCell>{userLabel(row.user_id, users)}</TableCell>
                        <TableCell>{userLabel(row.actor_user_id, users)}</TableCell>
                        <TableCell>{row.ip_address?.trim() ? row.ip_address : "—"}</TableCell>
                        <TableCell>
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            aria-label={`${open ? "Hide detail" : "Show detail"} ${row.id}`}
                            onClick={() => setOpenId(open ? null : row.id)}
                          >
                            {open ? "Hide detail" : "Show detail"}
                          </Button>
                        </TableCell>
                      </TableRow>
                      {open ? (
                        <TableRow>
                          <TableCell colSpan={6}>
                            <div className="rounded-md border bg-muted/30 p-4 text-xs whitespace-pre-wrap break-all">
                              {formatDetail(row.detail_json, row.user_agent)}
                            </div>
                          </TableCell>
                        </TableRow>
                      ) : null}
                    </Fragment>
                  )
                })}
              </TableBody>
            </Table>
          </div>
          <div className="flex items-center justify-between gap-4">
            <p className="text-sm text-muted-foreground">
              {`Showing ${offset + 1}–${offset + rows.length} of ${total}`}
            </p>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={offset === 0}
                onClick={() => movePage(-1)}
              >
                Previous
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={offset + rows.length >= total}
                onClick={() => movePage(1)}
              >
                Next
              </Button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  )
}
