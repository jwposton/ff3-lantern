"""Deterministic intermittent bill forecast for payment worksheet (#95).

Cadence and amount come only from linked payment history. Firefly repeat frequency
is ignored: intermittent bills are due when the observed gap says a charge falls
in the worksheet month (or is already overdue), for the average of recent charges.
"""

from __future__ import annotations

from collections import defaultdict
from datetime import date, timedelta
from decimal import Decimal
from typing import Any

import app_clock
from payment_worksheet_bill_history import bill_history_date_window
from payment_worksheet_bill_suggestions import _classify_freq

ADVISORY_NOTE = "Advisory — verify before planning"

_MONTH_LABELS = (
    "Jan",
    "Feb",
    "Mar",
    "Apr",
    "May",
    "Jun",
    "Jul",
    "Aug",
    "Sep",
    "Oct",
    "Nov",
    "Dec",
)

def _decimal_amount(value: Any) -> Decimal:
    if value is None or value == "":
        return Decimal("0")
    return Decimal(str(value))


def _format_decimal(value: Decimal) -> str:
    return f"{value.quantize(Decimal('0.01'))}"


def _parse_row_date(value: Any) -> date | None:
    raw = str(value or "")[:10]
    if len(raw) < 10:
        return None
    try:
        return date.fromisoformat(raw)
    except ValueError:
        return None


def _payment_rows(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    payments: list[dict[str, Any]] = []
    for row in rows:
        if abs(_decimal_amount(row.get("amount"))) <= 0:
            continue
        if _parse_row_date(row.get("date")) is None:
            continue
        payments.append(row)
    return payments


def _gap_days(payments: list[dict[str, Any]]) -> list[int]:
    dates = sorted(
        parsed
        for parsed in (_parse_row_date(row.get("date")) for row in payments)
        if parsed is not None
    )
    if len(dates) < 2:
        return []
    return [(dates[index + 1] - dates[index]).days for index in range(len(dates) - 1)]


def _recent_gap_days(payments: list[dict[str, Any]], *, max_gaps: int = 3) -> list[int]:
    """Most recent payment intervals (newest gaps last)."""
    return _gap_days(payments)[-max_gaps:]


def _median_gap_days(payments: list[dict[str, Any]]) -> float | None:
    gaps = _gap_days(payments)
    if not gaps:
        return None
    ordered = sorted(gaps)
    mid = len(ordered) // 2
    if len(ordered) % 2 == 1:
        return float(ordered[mid])
    return (ordered[mid - 1] + ordered[mid]) / 2


def _typical_gap_days(payments: list[dict[str, Any]]) -> float | None:
    """Observed interval: a stable recent pair, otherwise the median gap."""
    recent_gaps = _recent_gap_days(payments)
    if len(recent_gaps) >= 2 and _recent_gaps_are_regular(recent_gaps):
        return sum(recent_gaps[-2:]) / 2
    if len(recent_gaps) == 1:
        return float(recent_gaps[0])
    return _median_gap_days(payments)


def _recent_gaps_are_regular(gaps: list[int], *, tolerance: float = 0.4) -> bool:
    """True when the two most recent intervals are close enough to share one cadence."""
    if len(gaps) < 2:
        return True
    earlier, latest = gaps[-2], gaps[-1]
    if earlier <= 0 or latest <= 0:
        return False
    return abs(earlier - latest) / max(earlier, latest) <= tolerance


def _infer_gap_cadence_freq(payments: list[dict[str, Any]]) -> str:
    """Infer cadence from payment gaps. A single odd interval does not reset the pattern."""
    recent_gaps = _recent_gap_days(payments)
    if len(recent_gaps) >= 2 and _recent_gaps_are_regular(recent_gaps):
        recent_avg = sum(recent_gaps[-2:]) / 2
        recent_freq = _classify_freq(recent_avg)
        if recent_freq != "irregular":
            return recent_freq
    typical = _typical_gap_days(payments)
    if typical is None:
        return "irregular"
    return _classify_freq(typical)


def _rows_in_window(
    payments: list[dict[str, Any]],
    *,
    today: date,
    months: int,
) -> list[dict[str, Any]]:
    start, end = bill_history_date_window(today, months=months)
    start_date = date.fromisoformat(start)
    end_date = date.fromisoformat(end)
    scoped: list[dict[str, Any]] = []
    for row in payments:
        row_date = _parse_row_date(row.get("date"))
        if row_date is None:
            continue
        if start_date <= row_date <= end_date:
            scoped.append(row)
    return scoped


def _format_active_month_labels(active_months: list[int]) -> str:
    if not active_months:
        return ""
    if len(active_months) == 1:
        return _MONTH_LABELS[active_months[0] - 1]
    first = _MONTH_LABELS[active_months[0] - 1]
    last = _MONTH_LABELS[active_months[-1] - 1]
    return f"{first}–{last}"


def detect_seasonal_active_months(
    rows: list[dict[str, Any]],
    *,
    today: date | None = None,
) -> dict[str, Any]:
    """Calendar-month clustering across years (D-14–D-15)."""
    if today is None:
        today = app_clock.today()
    payments = _payment_rows(rows)
    scoped = _rows_in_window(payments, today=today, months=24)
    month_years: dict[int, set[int]] = defaultdict(set)
    years_with_data: set[int] = set()
    for row in scoped:
        row_date = _parse_row_date(row.get("date"))
        if row_date is None:
            continue
        month_years[row_date.month].add(row_date.year)
        years_with_data.add(row_date.year)

    active_months = sorted(
        month for month, years in month_years.items() if len(years) >= 2
    )
    # One repeated calendar month is not a season (an annual bill, or a single
    # overlapping delivery). Require a cluster of months that each recur.
    detected = (
        len(active_months) >= 3
        and len(active_months) < 12
        and len(years_with_data) >= 2
    )
    return {
        "detected": detected,
        "active_months": active_months if detected else [],
        "active_month_labels": _format_active_month_labels(active_months) if detected else None,
    }


def _last_payment_date(payments: list[dict[str, Any]]) -> str | None:
    dates = [
        parsed
        for parsed in (_parse_row_date(row.get("date")) for row in payments)
        if parsed is not None
    ]
    if not dates:
        return None
    return max(dates).isoformat()


def _mean_last_n(
    payments: list[dict[str, Any]],
    *,
    max_n: int = 3,
    min_payments: int = 2,
) -> tuple[str | None, int]:
    if len(payments) < min_payments:
        return None, 0
    ordered = sorted(
        payments,
        key=lambda row: str(row.get("date") or ""),
        reverse=True,
    )[:max_n]
    amounts = [_decimal_amount(row.get("amount")).copy_abs() for row in ordered]
    mean = sum(amounts, Decimal("0")) / Decimal(len(amounts))
    return _format_decimal(mean), len(ordered)


def _worksheet_month_number(month_key: str) -> int:
    return int(month_key.split("-", 1)[1])


def _base_forecast(
    month: str,
    *,
    likelihood: str,
    suggested_amount: str | None,
    basis: str | None,
    n: int,
    lookback_months: int,
    seasonal: dict[str, Any],
    cadence_label: str,
    last_payment_date: str | None,
) -> dict[str, Any]:
    return {
        "month": month,
        "likelihood": likelihood,
        "suggested_amount": suggested_amount,
        "basis": basis,
        "n": n,
        "lookback_months": lookback_months,
        "seasonal": seasonal,
        "cadence_label": cadence_label,
        "last_payment_date": last_payment_date,
        "note": ADVISORY_NOTE,
    }


def _cadence_label_from_freq(freq: str, *, seasonal_detected: bool) -> str:
    if seasonal_detected:
        return "within-season"
    if freq == "annual":
        return "annual"
    if freq == "monthly":
        return "monthly"
    if freq == "bimonthly":
        return "bimonthly"
    if freq == "quarterly":
        return "quarterly"
    if freq == "biweekly":
        return "biweekly"
    return "irregular"


def _resolve_lookback_months(
    *,
    freq: str,
    seasonal_detected: bool,
) -> int:
    # Payload lookback_months is the semantic amount/gap window (A3), not fetch width.
    if seasonal_detected or freq == "annual":
        return 24
    if freq in {"monthly", "bimonthly", "quarterly", "biweekly"}:
        return 12
    return 24


def _payments_in_active_season(
    payments: list[dict[str, Any]],
    active_months: list[int],
) -> list[dict[str, Any]]:
    active = set(active_months)
    return [
        row
        for row in payments
        if (_parsed := _parse_row_date(row.get("date"))) is not None
        and _parsed.month in active
    ]


_REGULAR_GAP_CADENCES = frozenset(
    {"monthly", "bimonthly", "quarterly", "biweekly", "annual"}
)


def _sparse_seasonal_confidence_failure(
    payments: list[dict[str, Any]],
    *,
    today: date,
    seasonal: dict[str, Any],
) -> bool:
    """D-18: clustered months without multi-year hits → unknown, no flat-gap amount."""
    if seasonal.get("detected"):
        return False
    recent_gaps = _recent_gap_days(payments)
    if len(recent_gaps) >= 2:
        recent_freq = _classify_freq(sum(recent_gaps[-2:]) / 2)
        # Recent bimonthly+ cadence is strong enough to skip sparse-seasonal (UAT Propane).
        # Monthly-like recent gaps alone must not bypass D-18 sparse-seasonal guard.
        if recent_freq in {"bimonthly", "quarterly", "biweekly", "annual"}:
            return False
    scoped = _rows_in_window(payments, today=today, months=24)
    months_hit: set[int] = set()
    month_years: dict[int, set[int]] = defaultdict(set)
    for row in scoped:
        row_date = _parse_row_date(row.get("date"))
        if row_date is None:
            continue
        months_hit.add(row_date.month)
        month_years[row_date.month].add(row_date.year)
    if len(months_hit) < 4 or len(months_hit) >= 12:
        return False
    return not any(len(years) >= 2 for years in month_years.values())


def _months_between_calendar(start: date, end_year: int, end_month: int) -> int:
    return (end_year - start.year) * 12 + (end_month - start.month)


def _is_bimonthly_on_month(
    last_payment: date,
    *,
    worksheet_year: int,
    worksheet_month: int,
) -> bool:
    """True when worksheet month aligns with every-other-month cadence from last payment."""
    months_elapsed = _months_between_calendar(
        last_payment,
        worksheet_year,
        worksheet_month,
    )
    if months_elapsed <= 0:
        return False
    return months_elapsed % 2 == 0


_CADENCE_PERIOD_MONTHS: dict[str, int] = {
    "monthly": 1,
    "bimonthly": 2,
    "quarterly": 3,
}

_EXPLICIT_PERIOD_MONTHS: dict[str, int] = {
    "quarterly": 3,
    "half-year": 6,
    "half-yearly": 6,
    "semiannual": 6,
    "yearly": 12,
    "annual": 12,
}


def explicit_period_months(repeat_freq: str | None) -> int | None:
    """Months implied by a repeat longer than monthly. Monthly itself is not a floor."""
    normalized = str(repeat_freq or "").strip().lower().replace("_", "-")
    if not normalized:
        return None
    return _EXPLICIT_PERIOD_MONTHS.get(normalized)


def _min_recent_gap_days(payments: list[dict[str, Any]]) -> int | None:
    gaps = _recent_gap_days(payments)
    return min(gaps) if gaps else None


def _is_too_soon_after_last_payment(
    payments: list[dict[str, Any]],
    *,
    last_payment_date: str | None,
    today: date,
) -> bool:
    """Suppress repeat forecast until at least ~85% of the shortest recent gap has elapsed."""
    last = _parse_row_date(last_payment_date)
    if last is None:
        return False
    min_gap = _min_recent_gap_days(payments)
    if min_gap is None:
        return False
    days_since = (today - last).days
    return days_since < int(min_gap * 0.85)


def _cadence_period_months(freq: str) -> int:
    if freq == "biweekly":
        return 0
    return _CADENCE_PERIOD_MONTHS.get(freq, 0)


def _payments_on_date(payments: list[dict[str, Any]], payment_date: date) -> list[dict[str, Any]]:
    matched: list[dict[str, Any]] = []
    for row in payments:
        row_date = _parse_row_date(row.get("date"))
        if row_date == payment_date:
            matched.append(row)
    return matched


def _forecast_lengthened_schedule(
    payments: list[dict[str, Any]],
    *,
    month: str,
    period_months: int,
    seasonal: dict[str, Any],
    last_payment_date: str | None,
) -> dict[str, Any]:
    """Due only on the anniversary of the last charge, for that charge's amount.

    Used when the operator set a longer repeat than the older gaps show, so a
    switch from monthly to yearly does not keep forecasting every month.
    """
    label = {3: "quarterly", 6: "semiannual", 12: "annual"}.get(period_months, "annual")
    lookback_months = 24 if period_months >= 12 else 12
    last = _parse_row_date(last_payment_date)
    worksheet_year = int(month.split("-", 1)[0])
    worksheet_month = _worksheet_month_number(month)
    elapsed = (
        _months_between_calendar(last, worksheet_year, worksheet_month)
        if last is not None
        else 0
    )
    if last is None or elapsed <= 0 or elapsed % period_months != 0:
        return _off_cycle_forecast(
            month,
            lookback_months=lookback_months,
            seasonal=seasonal,
            cadence_label=f"{label}-off-month",
            last_payment_date=last_payment_date,
        )
    same_day = _payments_on_date(payments, last)
    total = sum((_decimal_amount(row.get("amount")).copy_abs() for row in same_day), Decimal("0"))
    if total <= 0:
        return _base_forecast(
            month,
            likelihood="unknown",
            suggested_amount=None,
            basis=None,
            n=0,
            lookback_months=lookback_months,
            seasonal=seasonal,
            cadence_label=label,
            last_payment_date=last_payment_date,
        )
    return _base_forecast(
        month,
        likelihood="likely",
        suggested_amount=_format_decimal(total),
        basis="last_payment",
        n=len(same_day),
        lookback_months=lookback_months,
        seasonal=seasonal,
        cadence_label=label,
        last_payment_date=last_payment_date,
    )


def _is_observed_gap_due_month(
    last_payment: date,
    *,
    typical_gap_days: float,
    worksheet_year: int,
    worksheet_month: int,
) -> bool:
    """True when the next charge, projected from the observed gap, is in this month or overdue."""
    expected = last_payment + timedelta(days=int(round(typical_gap_days)))
    return (worksheet_year, worksheet_month) >= (expected.year, expected.month)


def _is_periodic_cadence_due_month(
    last_payment: date,
    *,
    worksheet_year: int,
    worksheet_month: int,
    freq: str,
) -> bool:
    if freq == "bimonthly":
        return _is_bimonthly_on_month(
            last_payment,
            worksheet_year=worksheet_year,
            worksheet_month=worksheet_month,
        )
    period = _CADENCE_PERIOD_MONTHS.get(freq)
    if period is None:
        return True
    months_elapsed = _months_between_calendar(
        last_payment,
        worksheet_year,
        worksheet_month,
    )
    if months_elapsed <= 0:
        return False
    return months_elapsed >= period and months_elapsed % period == 0


def _off_cycle_forecast(
    month: str,
    *,
    lookback_months: int,
    seasonal: dict[str, Any],
    cadence_label: str,
    last_payment_date: str | None,
) -> dict[str, Any]:
    return _base_forecast(
        month,
        likelihood="unlikely",
        suggested_amount=None,
        basis=None,
        n=0,
        lookback_months=lookback_months,
        seasonal=seasonal,
        cadence_label=cadence_label,
        last_payment_date=last_payment_date,
    )


def _month_has_historical_payment(
    payments: list[dict[str, Any]],
    *,
    worksheet_month: int,
) -> bool:
    for row in payments:
        row_date = _parse_row_date(row.get("date"))
        if row_date is None:
            continue
        if row_date.month == worksheet_month:
            return True
    return False


def compute_intermittent_bill_forecast(
    rows: list[dict[str, Any]],
    *,
    month: str,
    repeat_freq: str | None,
    today: date | None = None,
) -> dict[str, Any]:
    """Pure forecast dict for the worksheet month (WS-04–WS-06).

    Cadence follows observed payment gaps. A repeat longer than that pattern
    (quarterly, half-year, yearly) is a minimum wait from the last charge, so an
    explicit yearly setting is not kept on an old monthly rhythm.
    """
    if today is None:
        today = app_clock.today()
    payments = _payment_rows(rows)
    seasonal = detect_seasonal_active_months(payments, today=today)
    last_payment_date = _last_payment_date(payments)

    explicit_months = explicit_period_months(repeat_freq)
    if explicit_months and payments:
        observed_months = 0
        if len(payments) >= 2:
            observed_months = _cadence_period_months(_infer_gap_cadence_freq(payments))
        if explicit_months > observed_months:
            return _forecast_lengthened_schedule(
                payments,
                month=month,
                period_months=explicit_months,
                seasonal=seasonal,
                last_payment_date=last_payment_date,
            )

    if len(payments) < 2:
        return _base_forecast(
            month,
            likelihood="unknown",
            suggested_amount=None,
            basis=None,
            n=0,
            lookback_months=12,
            seasonal=seasonal,
            cadence_label="insufficient-history",
            last_payment_date=last_payment_date,
        )

    freq = _infer_gap_cadence_freq(payments)
    lookback_months = _resolve_lookback_months(
        freq=freq,
        seasonal_detected=bool(seasonal["detected"]),
    )

    if _sparse_seasonal_confidence_failure(payments, today=today, seasonal=seasonal):
        return _base_forecast(
            month,
            likelihood="unknown",
            suggested_amount=None,
            basis=None,
            n=0,
            lookback_months=24,
            seasonal=seasonal,
            cadence_label="sparse-seasonal",
            last_payment_date=last_payment_date,
        )

    scoped = _rows_in_window(payments, today=today, months=lookback_months)
    worksheet_month = _worksheet_month_number(month)
    cadence_label = _cadence_label_from_freq(freq, seasonal_detected=bool(seasonal["detected"]))

    if seasonal["detected"]:
        active_months = list(seasonal["active_months"])
        if worksheet_month not in active_months:
            return _base_forecast(
                month,
                likelihood="unlikely",
                suggested_amount=None,
                basis=None,
                n=0,
                lookback_months=lookback_months,
                seasonal=seasonal,
                cadence_label="off-season",
                last_payment_date=last_payment_date,
            )
        in_season = _payments_in_active_season(scoped, active_months)
        suggested_amount, n = _mean_last_n(in_season)
        if suggested_amount is None:
            return _base_forecast(
                month,
                likelihood="unknown",
                suggested_amount=None,
                basis=None,
                n=0,
                lookback_months=lookback_months,
                seasonal=seasonal,
                cadence_label=cadence_label,
                last_payment_date=last_payment_date,
            )
        return _base_forecast(
            month,
            likelihood="likely",
            suggested_amount=suggested_amount,
            basis="mean_last_n",
            n=n,
            lookback_months=lookback_months,
            seasonal=seasonal,
            cadence_label=cadence_label,
            last_payment_date=last_payment_date,
        )

    if freq == "annual":
        if not _month_has_historical_payment(scoped, worksheet_month=worksheet_month):
            return _base_forecast(
                month,
                likelihood="unlikely",
                suggested_amount=None,
                basis=None,
                n=0,
                lookback_months=lookback_months,
                seasonal=seasonal,
                cadence_label="annual-off-month",
                last_payment_date=last_payment_date,
            )
        suggested_amount, n = _mean_last_n(
            [
                row
                for row in scoped
                if (_parsed := _parse_row_date(row.get("date"))) is not None
                and _parsed.month == worksheet_month
            ]
        )
        if suggested_amount is None:
            return _base_forecast(
                month,
                likelihood="unknown",
                suggested_amount=None,
                basis=None,
                n=0,
                lookback_months=lookback_months,
                seasonal=seasonal,
                cadence_label=cadence_label,
                last_payment_date=last_payment_date,
            )
        return _base_forecast(
            month,
            likelihood="likely",
            suggested_amount=suggested_amount,
            basis="mean_last_n",
            n=n,
            lookback_months=lookback_months,
            seasonal=seasonal,
            cadence_label=cadence_label,
            last_payment_date=last_payment_date,
        )

    if freq == "bimonthly":
        last_parsed = _parse_row_date(last_payment_date)
        worksheet_year = int(month.split("-", 1)[0])
        if last_parsed is None or not _is_bimonthly_on_month(
            last_parsed,
            worksheet_year=worksheet_year,
            worksheet_month=worksheet_month,
        ):
            return _off_cycle_forecast(
                month,
                lookback_months=lookback_months,
                seasonal=seasonal,
                cadence_label="bimonthly-off-month",
                last_payment_date=last_payment_date,
            )
        suggested_amount, n = _mean_last_n(scoped)
        if suggested_amount is None:
            return _base_forecast(
                month,
                likelihood="unknown",
                suggested_amount=None,
                basis=None,
                n=0,
                lookback_months=lookback_months,
                seasonal=seasonal,
                cadence_label=cadence_label,
                last_payment_date=last_payment_date,
            )
        return _base_forecast(
            month,
            likelihood="likely",
            suggested_amount=suggested_amount,
            basis="mean_last_n",
            n=n,
            lookback_months=lookback_months,
            seasonal=seasonal,
            cadence_label=cadence_label,
            last_payment_date=last_payment_date,
        )

    if freq in {"monthly", "quarterly", "biweekly"}:
        last_parsed = _parse_row_date(last_payment_date)
        worksheet_year = int(month.split("-", 1)[0])
        off_cycle_label = f"{cadence_label}-off-cycle"
        if last_parsed is not None and (
            _is_too_soon_after_last_payment(
                payments,
                last_payment_date=last_payment_date,
                today=today,
            )
            or (
                freq != "biweekly"
                and not _is_periodic_cadence_due_month(
                    last_parsed,
                    worksheet_year=worksheet_year,
                    worksheet_month=worksheet_month,
                    freq=freq,
                )
            )
        ):
            return _off_cycle_forecast(
                month,
                lookback_months=lookback_months,
                seasonal=seasonal,
                cadence_label=off_cycle_label,
                last_payment_date=last_payment_date,
            )
        suggested_amount, n = _mean_last_n(scoped)
        if suggested_amount is None:
            return _base_forecast(
                month,
                likelihood="unknown",
                suggested_amount=None,
                basis=None,
                n=0,
                lookback_months=lookback_months,
                seasonal=seasonal,
                cadence_label=cadence_label,
                last_payment_date=last_payment_date,
            )
        return _base_forecast(
            month,
            likelihood="likely",
            suggested_amount=suggested_amount,
            basis="mean_last_n",
            n=n,
            lookback_months=lookback_months,
            seasonal=seasonal,
            cadence_label=cadence_label,
            last_payment_date=last_payment_date,
        )

    last_parsed = _parse_row_date(last_payment_date)
    typical_gap = _typical_gap_days(payments)
    worksheet_year = int(month.split("-", 1)[0])
    if (
        last_parsed is None
        or typical_gap is None
        or not _is_observed_gap_due_month(
            last_parsed,
            typical_gap_days=typical_gap,
            worksheet_year=worksheet_year,
            worksheet_month=worksheet_month,
        )
    ):
        return _off_cycle_forecast(
            month,
            lookback_months=lookback_months,
            seasonal=seasonal,
            cadence_label="irregular-off-cycle",
            last_payment_date=last_payment_date,
        )
    suggested_amount, n = _mean_last_n(scoped)
    if suggested_amount is None:
        return _base_forecast(
            month,
            likelihood="unknown",
            suggested_amount=None,
            basis=None,
            n=0,
            lookback_months=lookback_months,
            seasonal=seasonal,
            cadence_label=cadence_label,
            last_payment_date=last_payment_date,
        )
    return _base_forecast(
        month,
        likelihood="likely",
        suggested_amount=suggested_amount,
        basis="mean_last_n",
        n=n,
        lookback_months=lookback_months,
        seasonal=seasonal,
        cadence_label=cadence_label,
        last_payment_date=last_payment_date,
    )


def _sum_posted_in_month(rows: list[dict[str, Any]], month_key: str) -> Decimal:
    total = Decimal("0")
    for row in rows:
        row_month = str(row.get("date") or "")[:7]
        if row_month != month_key:
            continue
        total += _decimal_amount(row.get("amount")).copy_abs()
    return total


def resolve_intermittent_owed(
    forecast: dict[str, Any],
    rows: list[dict[str, Any]],
    month: str,
) -> str:
    """Map forecast + posted payments to owed string (D-01/D-03/D-04)."""
    posted_total = _sum_posted_in_month(rows, month)
    if posted_total > 0:
        return _format_decimal(posted_total)
    likelihood = str(forecast.get("likelihood") or "")
    if likelihood in {"likely", "possible"}:
        suggested = forecast.get("suggested_amount")
        if suggested is not None and str(suggested).strip():
            return str(suggested)
    return "0.00"


def same_month_posted_payment(rows: list[dict[str, Any]], month: str) -> bool:
    """True when at least one linked payment posted in the worksheet month."""
    return _sum_posted_in_month(rows, month) > 0
