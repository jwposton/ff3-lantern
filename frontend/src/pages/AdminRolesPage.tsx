import { useState } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { Copy, Pencil, Plus, Trash2 } from "lucide-react"
import { toast } from "sonner"

import { Badge } from "@/components/ui/badge"
import { Button, buttonVariants } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import {
  Sheet,
  SheetContent,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { useAuth } from "@/context/AuthContext"
import {
  AdminRequestError,
  adminRolesQueryKey,
  createAdminRole,
  deleteAdminRole,
  duplicateAdminRole,
  fetchAdminRoles,
  updateAdminRole,
  type AdminRole,
  type AdminRoleWriteBody,
} from "@/lib/adminApi"
import type { PermissionLevel } from "@/lib/authApi"
import {
  ADMIN_PERMISSION_LEVELS,
  ADMIN_RESOURCES,
  type AdminResourceKey,
} from "@/lib/adminResources"

const SELECT_CLASS =
  "border-input bg-background ring-offset-background focus-visible:ring-ring flex h-9 w-full rounded-md border px-3 py-1 text-sm shadow-xs focus-visible:ring-2 focus-visible:outline-hidden"

const WRITE_TOKEN = "write"

type RoleDraft = {
  name: string
  permissions: Record<AdminResourceKey, PermissionLevel>
  allowMutations: Record<AdminResourceKey, boolean>
}

function emptyDraft(): RoleDraft {
  const permissions = {} as Record<AdminResourceKey, PermissionLevel>
  const allowMutations = {} as Record<AdminResourceKey, boolean>
  for (const resource of ADMIN_RESOURCES) {
    permissions[resource.key] = "none"
    allowMutations[resource.key] = false
  }
  return { name: "", permissions, allowMutations }
}

function draftFromRole(role: AdminRole): RoleDraft {
  const permissions = {} as Record<AdminResourceKey, PermissionLevel>
  const allowMutations = {} as Record<AdminResourceKey, boolean>
  for (const resource of ADMIN_RESOURCES) {
    const level = role.permissions[resource.key]
    const normalized: PermissionLevel =
      level === "read" || level === "limited" || level === "write" || level === "none"
        ? level
        : "none"
    permissions[resource.key] = normalized
    const tokens = role.actions?.[resource.key] ?? []
    allowMutations[resource.key] =
      normalized === "limited" && tokens.includes(WRITE_TOKEN)
  }
  return { name: role.name, permissions, allowMutations }
}

function writeBody(draft: RoleDraft): AdminRoleWriteBody {
  const permissions = {} as Record<string, PermissionLevel>
  const actions: Record<string, string[]> = {}
  for (const resource of ADMIN_RESOURCES) {
    const level = draft.permissions[resource.key]
    permissions[resource.key] = level
    actions[resource.key] =
      level === "limited" && draft.allowMutations[resource.key]
        ? [WRITE_TOKEN]
        : []
  }
  return { name: draft.name.trim(), permissions, actions }
}

function sortRoles(roles: AdminRole[]): AdminRole[] {
  return [...roles].sort((a, b) => {
    if (a.is_system !== b.is_system) return a.is_system ? -1 : 1
    return a.name.localeCompare(b.name)
  })
}

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message.trim()) return error.message
  return "Something went wrong. Try again."
}

export function AdminRolesPage() {
  const { secured, isSystemAdmin } = useAuth()
  const queryClient = useQueryClient()
  const rolesQuery = useQuery({
    queryKey: adminRolesQueryKey(),
    queryFn: fetchAdminRoles,
    enabled: secured && isSystemAdmin,
  })

  const [sheetOpen, setSheetOpen] = useState(false)
  const [editing, setEditing] = useState<AdminRole | null>(null)
  const [draft, setDraft] = useState<RoleDraft>(emptyDraft)
  const [formError, setFormError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [deleteTarget, setDeleteTarget] = useState<AdminRole | null>(null)
  const [deleting, setDeleting] = useState(false)

  const roles = sortRoles(rolesQuery.data ?? [])

  async function invalidateRoles() {
    await queryClient.invalidateQueries({ queryKey: adminRolesQueryKey() })
  }

  function openCreate() {
    setEditing(null)
    setDraft(emptyDraft())
    setFormError(null)
    setSheetOpen(true)
  }

  function openEdit(role: AdminRole) {
    setEditing(role)
    setDraft(draftFromRole(role))
    setFormError(null)
    setSheetOpen(true)
  }

  function closeSheet() {
    setSheetOpen(false)
    setFormError(null)
    setSaving(false)
  }

  function setLevel(key: AdminResourceKey, level: PermissionLevel) {
    setDraft((current) => ({
      ...current,
      permissions: { ...current.permissions, [key]: level },
      allowMutations: {
        ...current.allowMutations,
        [key]: level === "limited" ? current.allowMutations[key] : false,
      },
    }))
  }

  async function handleSave() {
    if (editing?.is_system) return
    setSaving(true)
    setFormError(null)
    const body = writeBody(draft)
    try {
      if (editing) {
        await updateAdminRole(editing.id, body)
      } else {
        await createAdminRole(body)
      }
      toast.success("Role saved")
      closeSheet()
      await invalidateRoles()
    } catch (error) {
      const message = errorMessage(error)
      if (
        error instanceof AdminRequestError &&
        (error.status === 409 || error.status === 422)
      ) {
        setFormError(message)
      } else {
        toast.error(message)
      }
    } finally {
      setSaving(false)
    }
  }

  async function handleDuplicate(role: AdminRole) {
    try {
      await duplicateAdminRole(role.id, `${role.name} copy`)
      toast.success("Role duplicated")
      await invalidateRoles()
    } catch (error) {
      toast.error(errorMessage(error))
    }
  }

  async function handleDelete() {
    if (!deleteTarget) return
    setDeleting(true)
    try {
      await deleteAdminRole(deleteTarget.id)
      toast.success("Role deleted")
      setDeleteTarget(null)
      await invalidateRoles()
    } catch (error) {
      const message = errorMessage(error)
      setDeleteTarget(null)
      if (error instanceof AdminRequestError && error.status === 409) {
        toast.error(message)
      } else {
        toast.error(message)
      }
    } finally {
      setDeleting(false)
    }
  }

  const isSystemSheet = Boolean(editing?.is_system)
  const sheetTitle = isSystemSheet
    ? "System admin"
    : editing
      ? "Edit role"
      : "Add role"

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Roles</h1>
          <p className="text-muted-foreground text-sm">
            Create roles and set what each one can see and change. One role per
            user.
          </p>
        </div>
        <Button type="button" onClick={openCreate} data-testid="admin-roles-add">
          <Plus className="mr-2 size-4" />
          Add role
        </Button>
      </div>

      {rolesQuery.isLoading ? (
        <Skeleton className="h-32 w-full" />
      ) : rolesQuery.isError ? (
        <Card>
          <CardContent className="py-8 text-sm">
            Could not load this page. Refresh and try again.
          </CardContent>
        </Card>
      ) : roles.length === 0 ? (
        <Card>
          <CardHeader>
            <CardTitle>No roles yet</CardTitle>
          </CardHeader>
          <CardContent className="text-muted-foreground text-sm">
            No roles were returned. Refresh the page. Seeded roles appear after
            authentication is enabled.
          </CardContent>
        </Card>
      ) : (
        <div className="overflow-x-auto rounded-md border" data-testid="admin-roles-table">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead>Type</TableHead>
                <TableHead className="w-[8rem]">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {roles.map((role) => (
                <TableRow key={role.id} data-testid={`admin-role-row-${role.id}`}>
                  <TableCell>
                    <p className="font-semibold">{role.name}</p>
                    <p className="text-muted-foreground text-xs">{role.slug}</p>
                  </TableCell>
                  <TableCell>
                    {role.is_system ? (
                      <Badge variant="secondary">System</Badge>
                    ) : (
                      <Badge variant="outline">Custom</Badge>
                    )}
                  </TableCell>
                  <TableCell>
                    <div className="flex items-center gap-1">
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        aria-label={`Edit ${role.name}`}
                        onClick={() => openEdit(role)}
                      >
                        <Pencil />
                      </Button>
                      {role.is_system ? null : (
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          aria-label={`Duplicate ${role.name}`}
                          onClick={() => void handleDuplicate(role)}
                        >
                          <Copy />
                        </Button>
                      )}
                      {role.is_system ? null : (
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          aria-label={`Delete ${role.name}`}
                          onClick={() => setDeleteTarget(role)}
                        >
                          <Trash2 />
                        </Button>
                      )}
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}

      <Sheet
        open={sheetOpen}
        onOpenChange={(open) => {
          if (!open) closeSheet()
          else setSheetOpen(true)
        }}
      >
        <SheetContent
          side="right"
          className="flex w-full flex-col gap-0 sm:max-w-lg"
          aria-describedby={undefined}
        >
          <SheetHeader>
            <SheetTitle>{sheetTitle}</SheetTitle>
          </SheetHeader>
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4">
            <div className="space-y-1">
              <label className="text-sm font-semibold" htmlFor="admin-role-name">
                Name
              </label>
              <Input
                id="admin-role-name"
                value={draft.name}
                disabled={isSystemSheet}
                onChange={(event) =>
                  setDraft((current) => ({ ...current, name: event.target.value }))
                }
              />
              <p className="text-muted-foreground text-xs">
                {editing
                  ? `Slug: ${editing.slug}. The slug is updated from the name when you save.`
                  : "Slug is assigned from the name when you save."}
              </p>
            </div>

            {isSystemSheet ? (
              <p className="text-sm">
                This role bypasses permissions. Its name and matrix cannot be
                edited, and it cannot be deleted.
              </p>
            ) : null}

            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Resource</TableHead>
                  <TableHead>Level</TableHead>
                  <TableHead>Mutations</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {ADMIN_RESOURCES.map((resource) => {
                  const level = draft.permissions[resource.key]
                  return (
                    <TableRow key={resource.key}>
                      <TableCell>{resource.label}</TableCell>
                      <TableCell>
                        <select
                          aria-label={`${resource.label} level`}
                          className={SELECT_CLASS}
                          disabled={isSystemSheet}
                          value={level}
                          onChange={(event) =>
                            setLevel(
                              resource.key,
                              event.target.value as PermissionLevel,
                            )
                          }
                        >
                          {ADMIN_PERMISSION_LEVELS.map((option) => (
                            <option key={option.value} value={option.value}>
                              {option.label}
                            </option>
                          ))}
                        </select>
                      </TableCell>
                      <TableCell>
                        {!isSystemSheet && level === "limited" ? (
                          <div className="space-y-1">
                            <label className="flex items-center gap-2 text-sm">
                              <input
                                type="checkbox"
                                checked={draft.allowMutations[resource.key]}
                                onChange={(event) =>
                                  setDraft((current) => ({
                                    ...current,
                                    allowMutations: {
                                      ...current.allowMutations,
                                      [resource.key]: event.target.checked,
                                    },
                                  }))
                                }
                              />
                              Allow mutations
                            </label>
                            <p className="text-muted-foreground text-xs">
                              Grants the write action for this resource. Off until
                              you check it.
                            </p>
                          </div>
                        ) : null}
                      </TableCell>
                    </TableRow>
                  )
                })}
              </TableBody>
            </Table>

            {formError ? (
              <p className="text-destructive text-sm">{formError}</p>
            ) : null}
          </div>
          <SheetFooter className={isSystemSheet ? undefined : "flex-row justify-end"}>
            {isSystemSheet ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={closeSheet}
              >
                Close
              </Button>
            ) : (
              <>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={closeSheet}
                  disabled={saving}
                >
                  Discard changes
                </Button>
                <Button type="button" size="sm" onClick={() => void handleSave()} disabled={saving}>
                  {saving ? "Saving…" : "Save role"}
                </Button>
              </>
            )}
          </SheetFooter>
        </SheetContent>
      </Sheet>

      <AlertDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open && !deleting) setDeleteTarget(null)
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete role?</AlertDialogTitle>
            <AlertDialogDescription>
              Delete {deleteTarget?.name}? This cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>Keep role</AlertDialogCancel>
            <AlertDialogAction
              className={buttonVariants({ variant: "destructive" })}
              disabled={deleting}
              onClick={(event) => {
                event.preventDefault()
                void handleDelete()
              }}
            >
              {deleting ? "Deleting…" : "Delete role"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
