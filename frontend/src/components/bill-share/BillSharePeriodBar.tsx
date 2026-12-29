import { Button } from "@/components/ui/button"
import type { PeriodPreset } from "@/lib/billShare"

const PRESETS: Array<{ id: PeriodPreset; label: string }> = [
  { id: "last-month", label: "Last month" },
  { id: "this-month", label: "This month" },
  { id: "last-3-months", label: "Last 3 months" },
  { id: "custom", label: "Custom" },
]

export function BillSharePeriodBar({
  preset,
  start,
  end,
  onPreset,
  onCustom,
}: {
  preset: PeriodPreset
  start: string
  end: string
  onPreset: (preset: PeriodPreset) => void
  onCustom: (next: { start: string; end: string }) => void
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      {PRESETS.map((item) => (
        <Button
          key={item.id}
          type="button"
          size="sm"
          variant={preset === item.id ? "default" : "outline"}
          onClick={() => onPreset(item.id)}
        >
          {item.label}
        </Button>
      ))}
      {preset === "custom" ? (
        <>
          <label className="sr-only" htmlFor="bill-share-start">
            Start date
          </label>
          <input
            id="bill-share-start"
            type="date"
            className="border-input bg-background h-8 rounded-md border px-2 text-sm"
            value={start}
            onChange={(event) => onCustom({ start: event.target.value, end })}
          />
          <label className="sr-only" htmlFor="bill-share-end">
            End date
          </label>
          <input
            id="bill-share-end"
            type="date"
            className="border-input bg-background h-8 rounded-md border px-2 text-sm"
            value={end}
            onChange={(event) => onCustom({ start, end: event.target.value })}
          />
        </>
      ) : (
        <span className="text-muted-foreground text-sm">
          {start} to {end}
        </span>
      )}
    </div>
  )
}
