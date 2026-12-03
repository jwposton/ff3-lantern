import { useEffect, useRef, useState } from "react"
import { useQuery } from "@tanstack/react-query"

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
import { useAuth } from "@/context/AuthContext"
import { apiFetch } from "@/lib/apiClient"

const LEVELS = ["DEBUG", "INFO", "WARNING", "ERROR"] as const

type LogRow = {
  id: string
  timestamp: string
  level: string
  logger: string
  message: string
}

type LogPage = {
  data: LogRow[]
  total: number
  limit: number
  next_before_id: string | null
}

async function fetchLogs(params: URLSearchParams): Promise<LogPage> {
  const res = await apiFetch(`/api/admin/logs?${params.toString()}`)
  if (!res.ok) {
    throw new Error("Could not load system logs.")
  }
  return (await res.json()) as LogPage
}

export function AdminSystemLogsPage() {
  const { isLoading, secured, isSystemAdmin } = useAuth()
  const enabled = !isLoading && secured && isSystemAdmin
  const [level, setLevel] = useState("")
  const [query, setQuery] = useState("")
  const [beforeId, setBeforeId] = useState<string | null>(null)
  const [tail, setTail] = useState(false)
  const [paused, setPaused] = useState(false)
  const [liveRows, setLiveRows] = useState<LogRow[]>([])
  const bottomRef = useRef<HTMLDivElement | null>(null)

  const params = new URLSearchParams()
  if (level) params.set("level", level)
  if (query.trim()) params.set("q", query.trim())
  if (beforeId) params.set("before_id", beforeId)
  params.set("limit", "100")

  const logQuery = useQuery({
    queryKey: ["admin", "system-logs", params.toString()],
    queryFn: () => fetchLogs(params),
    enabled: enabled && !tail,
  })

  useEffect(() => {
    if (!enabled || !tail || paused) return
    const source = new EventSource("/api/admin/logs/stream")
    source.onmessage = (event) => {
      const row = JSON.parse(event.data) as LogRow
      setLiveRows((current) => [...current, row].slice(-200))
    }
    return () => source.close()
  }, [enabled, tail, paused])

  useEffect(() => {
    if (tail && !paused) {
      bottomRef.current?.scrollIntoView?.({ block: "end" })
    }
  }, [liveRows, tail, paused])

  async function downloadLogs() {
    const res = await apiFetch("/api/admin/logs/download?lines=1000")
    if (!res.ok) return
    const blob = await res.blob()
    const url = URL.createObjectURL(blob)
    const link = document.createElement("a")
    link.href = url
    link.download = "lantern-backend.log"
    link.click()
    URL.revokeObjectURL(url)
  }

  const rows = tail ? liveRows : (logQuery.data?.data ?? [])
  const empty = enabled && !logQuery.isLoading && rows.length === 0

  return (
    <Card>
      <CardHeader>
        <CardTitle>System logs</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant={level === "" ? "default" : "outline"}
            onClick={() => {
              setLevel("")
              setBeforeId(null)
            }}
          >
            All
          </Button>
          {LEVELS.map((item) => (
            <Button
              key={item}
              type="button"
              size="sm"
              variant={level === item ? "default" : "outline"}
              onClick={() => {
                setLevel(item)
                setBeforeId(null)
              }}
            >
              {item}
            </Button>
          ))}
          <Input
            aria-label="Search system logs"
            value={query}
            placeholder="Search"
            className="max-w-xs"
            onChange={(event) => {
              setQuery(event.target.value)
              setBeforeId(null)
            }}
          />
          <Button
            type="button"
            size="sm"
            variant={tail ? "default" : "outline"}
            onClick={() => {
              setTail((current) => !current)
              setPaused(false)
              setLiveRows([])
            }}
          >
            Live tail
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={!tail}
            onClick={() => setPaused((current) => !current)}
          >
            {paused ? "Resume" : "Pause"}
          </Button>
          <Button type="button" size="sm" variant="outline" onClick={() => void downloadLogs()}>
            Download
          </Button>
        </div>
        {empty ? (
          <p data-testid="system-logs-empty">
            No system log lines yet. The log file is created when the backend starts. You can also use docker compose logs backend.
          </p>
        ) : (
          <div className="max-h-[32rem] overflow-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Timestamp</TableHead>
                  <TableHead>Level</TableHead>
                  <TableHead>Message</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((row, index) => (
                  <TableRow key={`${row.id}-${index}`}>
                    <TableCell className="font-mono text-xs whitespace-nowrap">
                      {row.timestamp || "—"}
                    </TableCell>
                    <TableCell className="font-mono text-xs">{row.level || "—"}</TableCell>
                    <TableCell className="font-mono text-xs">{row.message}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            <div ref={bottomRef} />
          </div>
        )}
        {!tail && logQuery.data?.next_before_id ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => setBeforeId(logQuery.data?.next_before_id ?? null)}
          >
            Older
          </Button>
        ) : null}
      </CardContent>
    </Card>
  )
}
