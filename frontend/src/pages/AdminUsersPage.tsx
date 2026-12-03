import { useState } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { KeyRound, Pencil, Plus } from "lucide-react"
import { toast } from "sonner"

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
import { Badge } from "@/components/ui/badge"
import { Button, buttonVariants } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet"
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
import {
  AdminRequestError,
  adminRolesQueryKey,
  adminUsersQueryKey,
  createAdminUser,
  fetchAdminRoles,
  fetchAdminUsers,
  patchAdminUser,
  resetAdminUserPassword,
  type AdminUser,
} from "@/lib/adminApi"

const SELECT_CLASS =
  "border-input bg-background ring-offset-background focus-visible:ring-ring flex h-9 w-full rounded-md border px-3 py-1 text-sm shadow-xs focus-visible:ring-2 focus-visible:outline-hidden"

const PASSWORD_HELPER =
  "At least 12 characters. They must change this password the next time they sign in locally. This does not change an identity-provider password."

type SheetMode =
  | { kind: "create" }
  | { kind: "edit"; user: AdminUser }
  | { kind: "reset"; user: AdminUser }

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message.trim()) return error.message
  return "Something went wrong. Try again."
}

function passwordProblem(password: string, confirm: string): string | null {
  if (password !== confirm) return "Passwords do not match."
  if (new TextEncoder().encode(password).length > 72) {
    return "Password must be at most 72 bytes."
  }
  if (password.length < 12) return "At least 12 characters."
  return null
}

function formatLastLogin(value: string | null): string {
  if (!value) return "Never"
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return "Never"
  return date.toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  })
}

function sortUsers(users: AdminUser[]): AdminUser[] {
  return [...users].sort((a, b) => a.username.localeCompare(b.username))
}

export function AdminUsersPage() {
  const { secured, isSystemAdmin } = useAuth()
  const queryClient = useQueryClient()
  const usersQuery = useQuery({
    queryKey: adminUsersQueryKey(),
    queryFn: fetchAdminUsers,
    enabled: secured && isSystemAdmin,
  })
  const rolesQuery = useQuery({
    queryKey: adminRolesQueryKey(),
    queryFn: fetchAdminRoles,
    enabled: secured && isSystemAdmin,
  })

  const [sheet, setSheet] = useState<SheetMode | null>(null)
  const [username, setUsername] = useState("")
  const [displayName, setDisplayName] = useState("")
  const [roleId, setRoleId] = useState("")
  const [password, setPassword] = useState("")
  const [confirmPassword, setConfirmPassword] = useState("")
  const [formError, setFormError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [disableTarget, setDisableTarget] = useState<AdminUser | null>(null)
  const [disabling, setDisabling] = useState(false)

  const users = sortUsers(usersQuery.data ?? [])
  const roles = [...(rolesQuery.data ?? [])].sort((a, b) =>
    a.name.localeCompare(b.name),
  )

  async function invalidateUsers() {
    await queryClient.invalidateQueries({ queryKey: adminUsersQueryKey() })
  }

  function resetFields() {
    setUsername("")
    setDisplayName("")
    setRoleId("")
    setPassword("")
    setConfirmPassword("")
    setFormError(null)
    setSaving(false)
  }

  function openCreate() {
    resetFields()
    setSheet({ kind: "create" })
  }

  function openEdit(user: AdminUser) {
    resetFields()
    setUsername(user.username)
    setDisplayName(user.display_name ?? "")
    setRoleId(String(user.role_id))
    setSheet({ kind: "edit", user })
  }

  function openReset(user: AdminUser) {
    resetFields()
    setSheet({ kind: "reset", user })
  }

  function closeSheet() {
    setSheet(null)
    setFormError(null)
    setSaving(false)
    setPassword("")
    setConfirmPassword("")
  }

  async function handleSave() {
    if (!sheet || sheet.kind === "reset") return
    setFormError(null)

    if (sheet.kind === "create") {
      const problem = passwordProblem(password, confirmPassword)
      if (problem) {
        setFormError(problem)
        return
      }
      if (!username.trim()) {
        setFormError("Username is required.")
        return
      }
      if (!roleId) {
        setFormError("Select a role.")
        return
      }
    }

    setSaving(true)
    try {
      if (sheet.kind === "create") {
        const body: {
          username: string
          password: string
          role_id: number
          display_name?: string
        } = {
          username: username.trim(),
          password,
          role_id: Number(roleId),
        }
        const trimmedName = displayName.trim()
        if (trimmedName) body.display_name = trimmedName
        await createAdminUser(body)
      } else {
        await patchAdminUser(sheet.user.id, {
          display_name: displayName.trim(),
          role_id: Number(roleId),
        })
      }
      toast.success("User saved")
      closeSheet()
      await invalidateUsers()
    } catch (error) {
      const message = errorMessage(error)
      if (
        error instanceof AdminRequestError &&
        (error.status === 409 || error.status === 422 || error.status === 403)
      ) {
        setFormError(message)
      } else {
        toast.error(message)
      }
    } finally {
      setSaving(false)
    }
  }

  async function handleReset() {
    if (!sheet || sheet.kind !== "reset") return
    const problem = passwordProblem(password, confirmPassword)
    if (problem) {
      setFormError(problem)
      return
    }
    setSaving(true)
    setFormError(null)
    try {
      await resetAdminUserPassword(sheet.user.id, password)
      toast.success("Password reset")
      closeSheet()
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

  async function confirmDisable() {
    if (!disableTarget) return
    setDisabling(true)
    try {
      await patchAdminUser(disableTarget.id, { enabled: false })
      toast.success("User disabled")
      setDisableTarget(null)
      await invalidateUsers()
    } catch (error) {
      setDisableTarget(null)
      toast.error(errorMessage(error))
    } finally {
      setDisabling(false)
    }
  }

  async function enableUser(user: AdminUser) {
    try {
      await patchAdminUser(user.id, { enabled: true })
      toast.success("User enabled")
      await invalidateUsers()
    } catch (error) {
      toast.error(errorMessage(error))
    }
  }

  const sheetTitle =
    sheet?.kind === "create"
      ? "Add user"
      : sheet?.kind === "edit"
        ? "Edit user"
        : sheet?.kind === "reset"
          ? "Reset password"
          : ""

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Users</h1>
          <p className="text-muted-foreground text-sm">
            Create accounts, assign one role, and reset Lantern passwords.
          </p>
        </div>
        <Button type="button" onClick={openCreate} data-testid="admin-users-add">
          <Plus className="mr-2 size-4" />
          Add user
        </Button>
      </div>

      {usersQuery.isLoading ? (
        <Skeleton className="h-32 w-full" />
      ) : usersQuery.isError ? (
        <Card>
          <CardContent className="py-8 text-sm">
            Could not load this page. Refresh and try again.
          </CardContent>
        </Card>
      ) : users.length === 0 ? (
        <Card>
          <CardHeader>
            <CardTitle>No users yet</CardTitle>
          </CardHeader>
          <CardContent className="text-muted-foreground text-sm">
            Add a user to give someone a role and a Lantern password.
          </CardContent>
        </Card>
      ) : (
        <div className="overflow-x-auto rounded-md border" data-testid="admin-users-table">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Username</TableHead>
                <TableHead>Role</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Last login</TableHead>
                <TableHead className="w-[14rem]">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {users.map((user) => (
                <TableRow key={user.id} data-testid={`admin-user-row-${user.id}`}>
                  <TableCell>
                    <p className="font-semibold">{user.username}</p>
                    {user.display_name?.trim() ? (
                      <p className="text-muted-foreground text-xs">
                        {user.display_name}
                      </p>
                    ) : null}
                  </TableCell>
                  <TableCell>{user.role_name}</TableCell>
                  <TableCell>
                    <div className="flex flex-wrap items-center gap-1">
                      <Badge
                        variant={user.enabled ? "secondary" : "outline"}
                        data-testid="admin-user-status"
                      >
                        {user.enabled ? "Enabled" : "Disabled"}
                      </Badge>
                      {user.must_change_password ? (
                        <Badge variant="outline">Must change password</Badge>
                      ) : null}
                    </div>
                  </TableCell>
                  <TableCell>{formatLastLogin(user.last_login_at)}</TableCell>
                  <TableCell>
                    <div className="flex flex-wrap items-center gap-1">
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        aria-label={`Edit ${user.username}`}
                        onClick={() => openEdit(user)}
                      >
                        <Pencil />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        aria-label={`Reset password for ${user.username}`}
                        onClick={() => openReset(user)}
                      >
                        <KeyRound />
                      </Button>
                      {user.enabled ? (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => setDisableTarget(user)}
                        >
                          Disable
                        </Button>
                      ) : (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => void enableUser(user)}
                        >
                          Enable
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
        open={sheet !== null}
        onOpenChange={(open) => {
          if (!open) closeSheet()
        }}
      >
        <SheetContent
          side="right"
          className="flex w-full flex-col gap-0 sm:max-w-md"
          aria-describedby={undefined}
        >
          <SheetHeader>
            <SheetTitle>{sheetTitle}</SheetTitle>
            {sheet?.kind === "reset" ? (
              <SheetDescription>
                Sets a Lantern password for {sheet.user.username} and requires a
                change on the next local login. This does not change an
                identity-provider password.
              </SheetDescription>
            ) : null}
          </SheetHeader>
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4">
            {sheet?.kind === "create" || sheet?.kind === "edit" ? (
              <>
                <div className="space-y-1">
                  <label className="text-sm font-semibold" htmlFor="admin-user-username">
                    Username
                  </label>
                  <Input
                    id="admin-user-username"
                    value={username}
                    autoComplete="off"
                    required
                    disabled={sheet.kind === "edit"}
                    onChange={(event) => setUsername(event.target.value)}
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-sm font-semibold" htmlFor="admin-user-display-name">
                    Display name
                  </label>
                  <Input
                    id="admin-user-display-name"
                    value={displayName}
                    placeholder="Optional"
                    onChange={(event) => setDisplayName(event.target.value)}
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-sm font-semibold" htmlFor="admin-user-role">
                    Role
                  </label>
                  <select
                    id="admin-user-role"
                    className={SELECT_CLASS}
                    required
                    value={roleId}
                    onChange={(event) => setRoleId(event.target.value)}
                  >
                    <option value="">Select a role</option>
                    {roles.map((role) => (
                      <option key={role.id} value={role.id}>
                        {role.name}
                      </option>
                    ))}
                  </select>
                </div>
              </>
            ) : null}

            {sheet?.kind === "create" || sheet?.kind === "reset" ? (
              <>
                <div className="space-y-1">
                  <label className="text-sm font-semibold" htmlFor="admin-user-password">
                    Password
                  </label>
                  <Input
                    id="admin-user-password"
                    type="password"
                    autoComplete="new-password"
                    minLength={12}
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-sm font-semibold" htmlFor="admin-user-confirm">
                    Confirm password
                  </label>
                  <Input
                    id="admin-user-confirm"
                    type="password"
                    autoComplete="new-password"
                    minLength={12}
                    value={confirmPassword}
                    onChange={(event) => setConfirmPassword(event.target.value)}
                  />
                </div>
                <p className="text-muted-foreground text-xs">{PASSWORD_HELPER}</p>
              </>
            ) : null}

            {formError ? (
              <p className="text-destructive text-sm">{formError}</p>
            ) : null}
          </div>
          <SheetFooter className="flex-row justify-end">
            <Button type="button" variant="outline" size="sm" onClick={closeSheet} disabled={saving}>
              Discard changes
            </Button>
            {sheet?.kind === "reset" ? (
              <Button type="button" size="sm" onClick={() => void handleReset()} disabled={saving}>
                {saving ? "Resetting…" : "Reset password"}
              </Button>
            ) : (
              <Button type="button" size="sm" onClick={() => void handleSave()} disabled={saving}>
                {saving ? "Saving…" : "Save user"}
              </Button>
            )}
          </SheetFooter>
        </SheetContent>
      </Sheet>

      <AlertDialog
        open={disableTarget !== null}
        onOpenChange={(open) => {
          if (!open && !disabling) setDisableTarget(null)
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Disable user?</AlertDialogTitle>
            <AlertDialogDescription>
              Disable {disableTarget?.username}? They cannot sign in until you
              enable them again.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={disabling}>Keep enabled</AlertDialogCancel>
            <AlertDialogAction
              className={buttonVariants({ variant: "outline" })}
              disabled={disabling}
              onClick={(event) => {
                event.preventDefault()
                void confirmDisable()
              }}
            >
              Disable user
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
