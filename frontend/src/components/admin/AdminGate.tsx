import type { ReactNode } from "react"

import {
  Card,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { useAuth } from "@/context/AuthContext"
import { ForbiddenPage } from "@/pages/ForbiddenPage"

export function AdminGate({ children }: { children: ReactNode }) {
  const { isLoading, secured, isSystemAdmin } = useAuth()

  if (isLoading) {
    return <p className="text-sm text-muted-foreground">Loading…</p>
  }

  if (!secured) {
    return (
      <Card data-testid="admin-unsecured">
        <CardHeader>
          <CardTitle>Admin tools are off</CardTitle>
          <CardDescription>
            In-app authentication is not enabled, so this screen is inactive. Set FF3LANTERN_AUTH_MODE to local or oidc and restart. This page does not request admin data.
          </CardDescription>
        </CardHeader>
      </Card>
    )
  }

  if (!isSystemAdmin) {
    return <ForbiddenPage />
  }

  return children
}
