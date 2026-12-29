import { useState } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"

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
import type { BillShareParty } from "@/lib/billShare"
import {
  createBillShareParty,
  deleteBillShareParty,
  fetchBillShareParties,
  renameBillShareParty,
  reorderBillShareParties,
} from "@/lib/billShareApi"

export function BillSharePartiesPage() {
  const canWrite = useCanWriteResource("bill_share")
  const queryClient = useQueryClient()
  const partiesQuery = useQuery({
    queryKey: ["billShareParties"],
    queryFn: fetchBillShareParties,
  })
  const [newName, setNewName] = useState("")
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [error, setError] = useState<string | null>(null)
  const [dragId, setDragId] = useState<string | null>(null)

  const parties = partiesQuery.data ?? []

  async function refresh() {
    await queryClient.invalidateQueries({ queryKey: ["billShareParties"] })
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

  async function moveParty(targetId: string) {
    if (!dragId || dragId === targetId) return
    const ids = parties.map((party) => party.id)
    const from = ids.indexOf(dragId)
    const to = ids.indexOf(targetId)
    if (from < 0 || to < 0) return
    ids.splice(from, 1)
    ids.splice(to, 0, dragId)
    await run(async () => {
      await reorderBillShareParties(ids)
    })
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Parties</h1>
        <p className="text-muted-foreground mt-1 text-sm">
          Names and list order become the column headers on Categories and
          Report. Self can be renamed and cannot be removed.
        </p>
      </div>

      {canWrite ? (
        <Card>
          <CardHeader>
            <CardTitle>Add party</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-wrap items-center gap-2">
            <Input
              value={newName}
              onChange={(event) => setNewName(event.target.value)}
              placeholder="Business"
              aria-label="New party name"
              className="max-w-xs"
            />
            <Button
              type="button"
              onClick={() =>
                run(async () => {
                  await createBillShareParty(newName)
                  setNewName("")
                })
              }
            >
              Add
            </Button>
          </CardContent>
        </Card>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>Party list</CardTitle>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead className="w-48">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {parties.map((party: BillShareParty) => (
                <TableRow
                  key={party.id}
                  draggable={canWrite}
                  onDragStart={() => setDragId(party.id)}
                  onDragOver={(event) => event.preventDefault()}
                  onDrop={() => moveParty(party.id)}
                >
                  <TableCell>
                    {canWrite ? (
                      <Input
                        value={drafts[party.id] ?? party.name}
                        aria-label={`Rename ${party.name}`}
                        onChange={(event) =>
                          setDrafts((current) => ({
                            ...current,
                            [party.id]: event.target.value,
                          }))
                        }
                      />
                    ) : (
                      party.name
                    )}
                  </TableCell>
                  <TableCell className="space-x-2">
                    {canWrite ? (
                      <>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() =>
                            run(async () => {
                              await renameBillShareParty(
                                party.id,
                                drafts[party.id] ?? party.name,
                              )
                            })
                          }
                        >
                          Save
                        </Button>
                        {party.is_self ? null : (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() =>
                              run(async () => {
                                await deleteBillShareParty(party.id)
                              })
                            }
                          >
                            Remove
                          </Button>
                        )}
                      </>
                    ) : null}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          {error ? <p className="text-destructive mt-3 text-sm">{error}</p> : null}
        </CardContent>
      </Card>
    </div>
  )
}
