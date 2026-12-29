import type { PermissionLevel } from "@/lib/authApi"

export const ADMIN_RESOURCES = [
  { key: "dashboard", label: "Dashboard" },
  { key: "reports", label: "Reports" },
  { key: "transactions", label: "Transactions" },
  { key: "categorize", label: "Categorize" },
  { key: "loans", label: "Loans" },
  { key: "payment_worksheet", label: "Payment worksheet" },
  { key: "payment_setup", label: "Payment setup" },
  { key: "bill_discover", label: "Bill discovery" },
  { key: "bills", label: "Bills" },
  { key: "liabilities", label: "Liabilities" },
  { key: "bill_share", label: "Bill Share" },
  { key: "admin", label: "Admin" },
  { key: "ops_cache", label: "Ops cache" },
] as const

export type AdminResourceKey = (typeof ADMIN_RESOURCES)[number]["key"]

export const ADMIN_PERMISSION_LEVELS: Array<{
  value: PermissionLevel
  label: string
}> = [
  { value: "none", label: "None" },
  { value: "read", label: "Read" },
  { value: "limited", label: "Limited" },
  { value: "write", label: "Write" },
]
