"""Bill Share resolution, journal selection, and statement assembly (#160, #161)."""

from __future__ import annotations

from calendar import monthrange
from datetime import date, timedelta
from decimal import Decimal, ROUND_HALF_UP
from fractions import Fraction
from typing import Any

from app_clock import today as app_today

CENTS = Decimal("0.01")
SELF_PARTY_ID = "self"
UNCATEGORIZED = "(Uncategorized)"
LIABILITY_TYPES = frozenset({"liability", "liabilities", "debt"})


def money(value: Any) -> Decimal:
    if value is None or value == "":
        return Decimal("0.00")
    return Decimal(str(value)).quantize(CENTS, rounding=ROUND_HALF_UP)


def money_str(value: Any) -> str:
    return f"{money(value):.2f}"


def share_percent(share: Any, bill_total: Any) -> str:
    bill = money(bill_total)
    if bill == 0:
        return "0%"
    pct = (money(share) / bill * Decimal(100)).quantize(
        Decimal("0.1"), rounding=ROUND_HALF_UP
    )
    if pct == pct.to_integral():
        return f"{int(pct)}%"
    return f"{pct}%"


def parse_fraction(raw: Any) -> Fraction:
    if raw is None:
        return Fraction(0)
    if isinstance(raw, Fraction):
        return raw
    if isinstance(raw, (int, float, Decimal)):
        return Fraction(str(raw))
    text = str(raw).strip()
    if not text:
        return Fraction(0)
    if "/" in text:
        numerator, denominator = text.split("/", 1)
        den = int(denominator.strip())
        if den == 0:
            raise ValueError("fraction denominator cannot be 0")
        return Fraction(int(numerator.strip()), den)
    return Fraction(Decimal(text))


def format_fraction(value: Fraction) -> str:
    if value == 0:
        return ""
    if value.denominator == 1:
        return str(value.numerator)
    return f"{value.numerator}/{value.denominator}"


def normalize_fractions(raw: dict[str, Any] | None) -> dict[str, Fraction]:
    if not raw:
        return {}
    parsed: dict[str, Fraction] = {}
    for party_id, value in raw.items():
        fraction = parse_fraction(value)
        if fraction < 0:
            raise ValueError("fractions cannot be negative")
        if fraction:
            parsed[str(party_id)] = fraction
    total = sum(parsed.values(), Fraction(0))
    if parsed and total != 1:
        raise ValueError("category fractions must sum to the whole amount")
    return parsed


def fractions_as_display(fractions: dict[str, Fraction]) -> dict[str, str]:
    return {party_id: format_fraction(value) for party_id, value in fractions.items()}


def default_self_fractions(self_id: str = SELF_PARTY_ID) -> dict[str, Fraction]:
    return {self_id: Fraction(1)}


def allocate_by_fractions(
    amount: Decimal,
    fractions: dict[str, Fraction],
    party_ids: list[str],
    self_id: str,
) -> dict[str, Decimal]:
    total = money(amount)
    shares = {party_id: Decimal("0.00") for party_id in party_ids}
    assigned = Decimal("0.00")
    rule = fractions or default_self_fractions(self_id)
    for party_id in party_ids:
        if party_id == self_id:
            continue
        fraction = rule.get(party_id, Fraction(0))
        if not fraction:
            continue
        share = money(total * Decimal(fraction.numerator) / Decimal(fraction.denominator))
        shares[party_id] = share
        assigned += share
    if self_id in shares:
        shares[self_id] = money(total - assigned)
    elif party_ids:
        # Self missing from the party list: leftover still needs a home.
        shares[party_ids[0]] = money(shares[party_ids[0]] + (total - assigned))
    return shares


def pin_shares_valid(shares: dict[str, Any], amount: Decimal) -> bool:
    total = sum((money(value) for value in shares.values()), Decimal("0.00"))
    return total == money(amount)


def normalize_pin_shares(
    raw: dict[str, Any],
    party_ids: list[str],
    amount: Decimal,
) -> dict[str, str]:
    shares = {party_id: money(raw.get(party_id, 0)) for party_id in party_ids}
    extra = [key for key in raw if key not in shares]
    if extra:
        raise ValueError("pin references an unknown party")
    if any(value < 0 for value in shares.values()):
        raise ValueError("pin shares cannot be negative")
    if not pin_shares_valid(shares, amount):
        raise ValueError("pin shares must sum to the journal amount")
    return {party_id: money_str(value) for party_id, value in shares.items()}


def category_key(name: str | None) -> str:
    trimmed = (name or "").strip()
    return trimmed or UNCATEGORIZED


def is_bill_share_journal(row: dict[str, Any]) -> bool:
    tx_type = row.get("type")
    if tx_type == "withdrawal":
        return True
    if tx_type == "transfer":
        dest_type = str(row.get("destination_type") or "").strip().lower()
        return dest_type in LIABILITY_TYPES
    return False


def journal_amount(row: dict[str, Any]) -> Decimal:
    return money(row.get("amount"))


def resolve_journal(
    *,
    amount: Decimal,
    category: str,
    pin: dict[str, Any] | None,
    rule_fractions: dict[str, Fraction] | None,
    party_ids: list[str],
    self_id: str,
) -> dict[str, Any]:
    stale = False
    pinned = False
    source = "self"
    shares: dict[str, Decimal]
    if pin is not None:
        pin_amount = money(pin.get("bill_amount"))
        pin_map = pin.get("shares") or {}
        if pin_amount == money(amount) and pin_shares_valid(pin_map, amount):
            shares = {
                party_id: money(pin_map.get(party_id, 0)) for party_id in party_ids
            }
            pinned = True
            source = "pin"
        else:
            stale = True
            pin = None
    if not pinned:
        if rule_fractions:
            shares = allocate_by_fractions(
                amount, rule_fractions, party_ids, self_id
            )
            source = "category"
        else:
            shares = allocate_by_fractions(
                amount, default_self_fractions(self_id), party_ids, self_id
            )
            source = "self"
    return {
        "shares": {party_id: money_str(value) for party_id, value in shares.items()},
        "pinned": pinned,
        "stale": stale,
        "source": source,
        "category": category,
    }


def last_completed_month(reference: date | None = None) -> tuple[date, date]:
    current = reference or app_today()
    first_this = current.replace(day=1)
    last_prev = first_this - timedelta(days=1)
    start = last_prev.replace(day=1)
    return start, last_prev


def this_month(reference: date | None = None) -> tuple[date, date]:
    current = reference or app_today()
    start = current.replace(day=1)
    end = current.replace(day=monthrange(current.year, current.month)[1])
    return start, end


def last_three_months(reference: date | None = None) -> tuple[date, date]:
    start_this, end_this = this_month(reference)
    month = start_this.month - 2
    year = start_this.year
    while month <= 0:
        month += 12
        year -= 1
    start = date(year, month, 1)
    return start, end_this


def parse_iso_date(value: str) -> date:
    return date.fromisoformat(value)


def period_label(start: date, end: date) -> str:
    if start.day == 1 and end == date(
        end.year, end.month, monthrange(end.year, end.month)[1]
    ):
        if start.year == end.year and start.month == end.month:
            return f"{start.year:04d}-{start.month:02d}"
        return (
            f"{start.year:04d}-{start.month:02d}-"
            f"{end.year:04d}-{end.month:02d}"
        )
    return f"{start.isoformat()}_{end.isoformat()}"


def month_key(value: str) -> str:
    return value[:7]


def slugify_party_name(name: str) -> str:
    chars: list[str] = []
    prev_dash = False
    for char in name.strip().lower():
        if char.isalnum():
            chars.append(char)
            prev_dash = False
        elif not prev_dash:
            chars.append("-")
            prev_dash = True
    slug = "".join(chars).strip("-")
    return slug or "party"


def default_included_party_ids(
    parties: list[dict[str, Any]],
    anchor_id: str,
    self_id: str,
) -> list[str]:
    included: list[str] = []
    for party in parties:
        party_id = party["id"]
        if party_id in (anchor_id, self_id) and party_id not in included:
            included.append(party_id)
    if anchor_id not in included:
        included.append(anchor_id)
    return included


def assemble_categories_view(
    *,
    journals: list[dict[str, Any]],
    parties: list[dict[str, Any]],
    rules: dict[str, dict[str, Any]],
    pins: dict[str, dict[str, Any]],
    self_id: str,
    start: str,
    end: str,
) -> dict[str, Any]:
    party_ids = [party["id"] for party in parties]
    journals_by_category: dict[str, list[dict[str, Any]]] = {}
    seen_journal_ids: set[str] = set()

    for row in journals:
        if not is_bill_share_journal(row):
            continue
        journal_id = str(row.get("transaction_journal_id") or "")
        if not journal_id:
            continue
        seen_journal_ids.add(journal_id)
        category = category_key(row.get("category"))
        pin = pins.get(journal_id)
        rule = rules.get(category)
        fractions = None
        if rule and rule.get("fractions"):
            fractions = {
                party_id: parse_fraction(value)
                for party_id, value in rule["fractions"].items()
            }
        resolved = resolve_journal(
            amount=journal_amount(row),
            category=category,
            pin=pin,
            rule_fractions=fractions,
            party_ids=party_ids,
            self_id=self_id,
        )
        journals_by_category.setdefault(category, []).append(
            {
                "transaction_journal_id": journal_id,
                "journal_id": row.get("journal_id"),
                "date": row.get("date") or "",
                "description": row.get("description") or "",
                "amount": money_str(journal_amount(row)),
                "category": category,
                **resolved,
            }
        )

    orphan_pins: list[dict[str, Any]] = []
    for journal_id, pin in pins.items():
        pin_date = str(pin.get("date") or "")
        if journal_id in seen_journal_ids:
            continue
        if pin_date and (pin_date < start or pin_date > end):
            continue
        orphan_pins.append(
            {
                **pin,
                "orphan": True,
                "stale": False,
                "pinned": True,
            }
        )
        category = category_key(pin.get("category"))
        journals_by_category.setdefault(category, [])

    category_names = set(journals_by_category) | set(rules)
    ordered = _ordered_categories(category_names, rules)

    categories: list[dict[str, Any]] = []
    hidden_count = 0
    for index, name in enumerate(ordered):
        rule = rules.get(name) or {}
        hidden = bool(rule.get("hidden"))
        if hidden:
            hidden_count += 1
        fractions = rule.get("fractions") or {self_id: "1/1"}
        rows = journals_by_category.get(name, [])
        totals = {party_id: Decimal("0.00") for party_id in party_ids}
        bill_total = Decimal("0.00")
        for row in rows:
            if row.get("orphan"):
                continue
            bill_total += money(row["amount"])
            for party_id in party_ids:
                totals[party_id] += money(row["shares"].get(party_id, 0))
        categories.append(
            {
                "category": name,
                "hidden": hidden,
                "sort_order": rule.get("sort_order", index),
                "fractions": fractions if rule.get("fractions") else {self_id: "1/1"},
                "has_rule": bool(rule.get("fractions")),
                "bill_total": money_str(bill_total),
                "totals": {
                    party_id: money_str(totals[party_id]) for party_id in party_ids
                },
                "journals": rows,
            }
        )

    return {
        "parties": parties,
        "categories": categories,
        "hidden_count": hidden_count,
        "orphan_pins": orphan_pins,
        "start": start,
        "end": end,
    }


def _ordered_categories(
    names: set[str],
    rules: dict[str, dict[str, Any]],
) -> list[str]:
    ranked: list[tuple[int, str]] = []
    unranked: list[str] = []
    for name in names:
        rule = rules.get(name)
        if rule is not None and rule.get("sort_order") is not None:
            ranked.append((int(rule["sort_order"]), name))
        else:
            unranked.append(name)
    ranked.sort(key=lambda item: (item[0], item[1].casefold()))
    unranked.sort(key=str.casefold)
    return [name for _, name in ranked] + unranked


def assemble_report(
    *,
    categories_view: dict[str, Any],
    parties: list[dict[str, Any]],
    anchor_id: str,
    included_party_ids: list[str],
    show_transactions: bool,
    start: str,
    end: str,
) -> dict[str, Any]:
    party_by_id = {party["id"]: party for party in parties}
    if anchor_id not in party_by_id:
        raise ValueError("unknown anchor party")
    included = [party_id for party_id in included_party_ids if party_id in party_by_id]
    if anchor_id not in included:
        included.append(anchor_id)
    included_parties = [party_by_id[party_id] for party_id in included]
    included_set = set(included)

    months: dict[str, dict[str, Any]] = {}
    category_rows: list[dict[str, Any]] = []
    grand_totals = {party_id: Decimal("0.00") for party_id in included}
    grand_bill = Decimal("0.00")

    for category in categories_view["categories"]:
        qualifying: list[dict[str, Any]] = []
        for journal in category["journals"]:
            if journal.get("orphan"):
                continue
            anchor_share = money(journal["shares"].get(anchor_id, 0))
            if anchor_share > 0:
                qualifying.append(journal)
        if not qualifying:
            continue
        totals = {party_id: Decimal("0.00") for party_id in included}
        bill_total = Decimal("0.00")
        tx_rows: list[dict[str, Any]] = []
        for journal in qualifying:
            bill_total += money(journal["amount"])
            shares = {
                party_id: journal["shares"].get(party_id, "0.00")
                for party_id in included
            }
            for party_id in included:
                totals[party_id] += money(shares[party_id])
            tx_rows.append(
                {
                    "transaction_journal_id": journal["transaction_journal_id"],
                    "journal_id": journal.get("journal_id"),
                    "date": journal["date"],
                    "description": journal["description"],
                    "amount": journal["amount"],
                    "pinned": journal["pinned"],
                    "shares": shares,
                    "month": month_key(journal["date"]),
                }
            )
            month = month_key(journal["date"] or start)
            bucket = months.setdefault(
                month,
                {
                    "month": month,
                    "bill_total": Decimal("0.00"),
                    "totals": {party_id: Decimal("0.00") for party_id in included},
                },
            )
            bucket["bill_total"] += money(journal["amount"])
            for party_id in included:
                bucket["totals"][party_id] += money(shares[party_id])
        category_rows.append(
            {
                "category": category["category"],
                "bill_total": money_str(bill_total),
                "totals": {
                    party_id: money_str(totals[party_id]) for party_id in included
                },
                "journals": tx_rows if show_transactions else [],
            }
        )
        grand_bill += bill_total
        for party_id in included:
            grand_totals[party_id] += totals[party_id]

    multi_month = month_key(start) != month_key(end)
    month_rows = []
    if multi_month:
        for month in sorted(months):
            bucket = months[month]
            month_rows.append(
                {
                    "month": month,
                    "bill_total": money_str(bucket["bill_total"]),
                    "totals": {
                        party_id: money_str(bucket["totals"][party_id])
                        for party_id in included
                    },
                }
            )

    return {
        "start": start,
        "end": end,
        "period_label": period_label(parse_iso_date(start), parse_iso_date(end)),
        "anchor": party_by_id[anchor_id],
        "parties": parties,
        "included_parties": included_parties,
        "included_party_ids": included,
        "show_transactions": show_transactions,
        "categories": category_rows,
        "months": month_rows,
        "bill_total": money_str(grand_bill),
        "totals": {
            party_id: money_str(grand_totals[party_id]) for party_id in included
        },
        "named_parties": [party["name"] for party in included_parties],
        "omitted_party_ids": [
            party["id"] for party in parties if party["id"] not in included_set
        ],
    }
