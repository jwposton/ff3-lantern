import type { ReactNode } from "react"

import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"

type PermissionHintProps = {
  allowed: boolean
  message: string
  children: ReactNode
}

/** Wraps a disabled control so the permission tooltip still appears. */
export function PermissionHint({
  allowed,
  message,
  children,
}: PermissionHintProps) {
  if (allowed) return children
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="inline-flex">{children}</span>
      </TooltipTrigger>
      <TooltipContent>{message}</TooltipContent>
    </Tooltip>
  )
}
