import ReactECharts from "echarts-for-react"
import type { EChartsOption } from "echarts"

import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Skeleton } from "@/components/ui/skeleton"
import { formatCurrency } from "@/lib/spending"

type TwoSeriesBarChartProps = {
  title: string
  months: string[]
  firstLabel: string
  secondLabel: string
  firstValues: number[]
  secondValues: number[]
  loading: boolean
}

export function TwoSeriesBarChart({
  title,
  months,
  firstLabel,
  secondLabel,
  firstValues,
  secondValues,
  loading,
}: TwoSeriesBarChartProps) {
  const option: EChartsOption = {
    tooltip: {
      trigger: "axis",
      valueFormatter: (value) => formatCurrency(Number(value) || 0),
    },
    legend: { data: [firstLabel, secondLabel] },
    grid: { left: 48, right: 16, top: 40, bottom: 32 },
    xAxis: { type: "category", data: months },
    yAxis: {
      type: "value",
      axisLabel: { formatter: (value: number) => formatCurrency(value) },
    },
    series: [
      { name: firstLabel, type: "bar", data: firstValues },
      { name: secondLabel, type: "bar", data: secondValues },
    ],
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
      </CardHeader>
      <CardContent>
        {loading ? (
          <Skeleton className="h-72 w-full" />
        ) : (
          <ReactECharts option={option} style={{ height: 288 }} />
        )}
      </CardContent>
    </Card>
  )
}
