import { Fragment, useState } from "react"
import { useQuery } from "@tanstack/react-query"

import { Badge } from "@/components/ui/badge"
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
import { apiFetch } from "@/lib/apiClient"
import { useAuth } from "@/context/AuthContext"

const PAGE_LIMIT = 50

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

async function readJson<T>(res: Response): Promise<T> {
  if (!res.ok) {
    throw new Error("Could not load this page. Refresh and try again.")
  }
  return (await res.json()) as T
}

async function fetchAccessLog(): Promise<AccessLogResponse> {
  const params = new URLSearchParams()
  params.set("limit", String(PAGE_LIMIT))
  params.set("offset", "0")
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

  const logQuery = useQuery({
    queryKey: ["admin", "access-log", { limit: PAGE_LIMIT, offset: 0 }],
    queryFn: fetchAccessLog,
    enabled,
  })
  const usersQuery = useQuery({
    queryKey: ["admin", "access-log", "users"],
    queryFn: fetchAccessLogUsers,
    enabled,
  })

  const rows = logQuery.data?.data ?? []
  const users = usersQuery.data ?? []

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

      {logQuery.isLoading ? (
        <Skeleton className="h-32 w-full" />
      ) : logQuery.isError ? (
        <Card>
          <CardContent className="py-8 text-sm">
            Could not load this page. Refresh and try again.
          </CardContent>
        </Card>
      ) : rows.length === 0 && (logQuery.data?.total ?? 0) === 0 ? (
        <Card>
          <CardHeader>
            <CardTitle>No security events yet</CardTitle>
          </CardHeader>
          <CardContent className="text-muted-foreground text-sm">
            Events appear here after someone signs in, is denied, or is changed by an
            admin.
          </CardContent>
        </Card>
      ) : (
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
                      <TableRow key={`${row.id}-detail`}>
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
      )}
    </div>
  )
}
