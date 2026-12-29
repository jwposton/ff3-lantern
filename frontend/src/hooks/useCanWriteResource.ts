import { useAuth } from "@/context/AuthContext"

/** True when auth is off, or the signed-in user may write the resource. */
export function useCanWriteResource(resource: string): boolean {
  const { secured, hasPermission, isSystemAdmin } = useAuth()
  if (!secured) return true
  if (isSystemAdmin) return true
  return hasPermission(resource, "write")
}
