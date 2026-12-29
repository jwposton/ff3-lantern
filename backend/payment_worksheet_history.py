"""Past-month worksheet posted amounts and closed credit-card cycles (#167, #173)."""

from __future__ import annotations

from calendar import monthrange
from datetime import date, timedelta
from decimal import Decimal
from typing import Any

import profile_store
import sidecar_db
from firefly_client import FireflyClient
from loan_journal_splits import (
    component_destinations_by_role,
    format_decimal,
    group_splits_by_journal,
    payment_amounts_from_liability_journal,
)
from payment_worksheet_cc import classify_cc_activity_category
from payment_worksheet_compute import (
    bill_row_key,
    cc_row_key,
    credit_card_display_sort_key,
)
from payment_worksheet_liabilities import (
    is_liability_summary,
    liability_row_key,
)
from payment_worksheet_refresh import (
    _activity_description,
    _activity_fetch_start,
    _activity_kind_label,
    _activity_payee,
    _amount_for_card_activity,
    _format_decimal,
    _is_payment_to_card,
    _split_date,
    _touches_card,
    fee_categories,
    interest_categories,
)


def month_bounds(month: str) -> tuple[str, str]:
    year = int(month[:4])
    mon = int(month[5:7])
    last = monthrange(year, mon)[1]
    return f"{month}-01", f"{month}-{last:02d}"


def _day_before(iso_day: str) -> str:
    return (date.fromisoformat(iso_day) - timedelta(days=1)).isoformat()


def _card_payment_dates(splits: list[dict[str, Any]], card_id: str) -> list[str]:
    return sorted(
        {
            _split_date(split)
            for split in splits
            if _is_payment_to_card(split, card_id) and _split_date(split)
        }
    )


def cards_missing_prior_payment(
    splits: list[dict[str, Any]],
    card_ids: list[str],
    month: str,
) -> list[str]:
    """Cards paid in *month* whose previous payment is not in *splits*."""
    missing: list[str] = []
    for card_id in card_ids:
        payment_dates = _card_payment_dates(splits, card_id)
        in_month = [value for value in payment_dates if value[:7] == month]
        if not in_month:
            continue
        end_payment = in_month[-1]
        if not any(value < end_payment for value in payment_dates):
            missing.append(card_id)
    return missing


async def fetch_splits_for_closed_cycles(
    client: FireflyClient,
    month: str,
    card_ids: list[str],
    *,
    max_lookback_months: int = 36,
) -> list[dict[str, Any]]:
    """Load selected + previous month, then walk back until prior card payments exist."""
    month_end = month_bounds(month)[1]
    window_start = _activity_fetch_start(month)
    splits = await client.fetch_splits(window_start, month_end)
    months_loaded = 2
    while (
        cards_missing_prior_payment(splits, card_ids, month)
        and months_loaded < max_lookback_months
    ):
        older_end = _day_before(window_start)
        window_start = _activity_fetch_start(window_start[:7])
        older = await client.fetch_splits(window_start, older_end)
        months_loaded += 1
        if not older:
            break
        splits = older + splits
    return splits


def _decimal_amount(value: Any) -> Decimal:
    if value is None or value == "":
        return Decimal("0")
    return Decimal(str(value))


def _in_month(split_date: str, month: str) -> bool:
    return bool(split_date) and split_date[:7] == month


def bill_posted_amount(rows: list[dict[str, Any]], month: str) -> str:
    total = Decimal("0")
    for row in rows:
        split_date = _split_date(row)
        if not _in_month(split_date, month):
            continue
        tx_type = (row.get("type") or "").strip().lower()
        if tx_type and tx_type != "withdrawal":
            continue
        total += abs(_decimal_amount(row.get("amount")))
    return _format_decimal(total)


def credit_card_posted_amount(
    splits: list[dict[str, Any]], card_id: str, month: str
) -> str:
    total = Decimal("0")
    for split in splits:
        if not _is_payment_to_card(split, card_id):
            continue
        if not _in_month(_split_date(split), month):
            continue
        total += abs(_decimal_amount(split.get("amount")))
    return _format_decimal(total)


def closed_cc_cycle(
    splits: list[dict[str, Any]],
    card_id: str,
    month: str,
    interest_cats: list[str] | None = None,
    fee_cats: list[str] | None = None,
) -> dict[str, Any]:
    """Closed cycle covered by the latest bank→card payment in *month*."""
    interest_cats = interest_cats if interest_cats is not None else interest_categories()
    fee_cats = fee_cats if fee_cats is not None else fee_categories()
    card_splits = [split for split in splits if _touches_card(split, card_id)]
    payment_dates = sorted(
        {
            _split_date(split)
            for split in card_splits
            if _is_payment_to_card(split, card_id) and _split_date(split)
        }
    )
    in_month = [value for value in payment_dates if value[:7] == month]
    posted = credit_card_posted_amount(splits, card_id, month)
    if not in_month:
        return {
            "posted_amount": posted,
            "new_total": "0.00",
            "interest_accrued": "0.00",
            "fees": "0.00",
            "new_transactions": [],
        }

    end_payment = in_month[-1]
    prior = [value for value in payment_dates if value < end_payment]
    start_payment = prior[-1] if prior else None

    interest = Decimal("0")
    fees = Decimal("0")
    charges = Decimal("0")
    transactions: list[dict[str, str | None]] = []
    for split in card_splits:
        split_date = _split_date(split)
        if not split_date or split_date >= end_payment:
            continue
        if start_payment and split_date < start_payment:
            continue
        if _is_payment_to_card(split, card_id):
            continue
        amount = _amount_for_card_activity(split, card_id)
        if amount == 0:
            continue
        category = classify_cc_activity_category(split, interest_cats, fee_cats)
        if category == "interest":
            interest += amount
        elif category == "fee":
            fees += amount
        else:
            charges += amount
        transactions.append(
            {
                "journal_id": split.get("journal_id"),
                "date": split_date,
                "description": _activity_description(split, card_id),
                "payee": _activity_payee(split, card_id),
                "category": (split.get("category_name") or "").strip() or None,
                "budget": (split.get("budget_name") or "").strip() or None,
                "kind": _activity_kind_label(category),
                "amount": _format_decimal(amount),
            }
        )
    transactions.sort(key=lambda row: row["date"] or "", reverse=True)
    return {
        "posted_amount": posted,
        "new_total": _format_decimal(interest + fees + charges),
        "interest_accrued": _format_decimal(interest),
        "fees": _format_decimal(fees),
        "new_transactions": transactions,
    }


def liability_posted_amount(
    splits: list[dict[str, Any]],
    account_id: str,
    month: str,
    *,
    loan_profile: dict[str, Any] | None = None,
    accounts: dict[str, dict[str, Any]] | None = None,
) -> str:
    destinations = (
        component_destinations_by_role(loan_profile)
        if loan_profile and loan_profile.get("enabled")
        else {}
    )
    total = Decimal("0")
    for _journal_id, journal_splits in group_splits_by_journal(splits).items():
        journal_date = ""
        for split in journal_splits:
            journal_date = _split_date(split)
            if journal_date:
                break
        if not _in_month(journal_date, month):
            continue
        amounts = payment_amounts_from_liability_journal(
            journal_splits,
            account_id=account_id,
            sibling_destinations_by_role=destinations or None,
            accounts=accounts,
        )
        if amounts is None:
            continue
        principal, interest, escrow = amounts
        total += principal + interest + escrow
    return format_decimal(total)


def _state_by_key(worksheet_state: list[dict[str, Any]]) -> dict[str, dict[str, Any]]:
    return {row["row_key"]: row for row in worksheet_state}


def _planned_from_state(state: dict[str, Any] | None) -> tuple[str, bool]:
    if not state:
        return "", False
    return str(state.get("planned_amount") or ""), bool(
        state.get("planned_amount_override")
    )


async def fill_unrefreshed_past_month(
    client: FireflyClient,
    envelope: dict[str, Any],
    month: str,
) -> dict[str, Any]:
    """Show registry/profile rows with blank owed/due when the month was never refreshed."""
    worksheet_state = await sidecar_db.get_worksheet_state_for_month(month)
    state_by_key = _state_by_key(worksheet_state)
    registry_rows = await sidecar_db.list_worksheet_registry()

    bills: list[dict[str, Any]] = []
    bill_liabilities: list[dict[str, Any]] = []
    for reg in registry_rows:
        row_key = bill_row_key(reg["id"])
        planned, planned_override = _planned_from_state(state_by_key.get(row_key))
        payload = {
            "registry_id": reg["id"],
            "row_key": row_key,
            "row_label": reg.get("row_label"),
            "firefly_bill_id": reg.get("firefly_bill_id"),
            "amount_due": "",
            "amount_due_override": False,
            "planned_amount": planned,
            "planned_amount_override": planned_override,
            "paid_at": (state_by_key.get(row_key) or {}).get("paid_at"),
            "payment_rail": reg.get("payment_rail"),
            "counts_toward_cash_plan": bool(reg.get("counts_toward_cash_plan")),
            "funding_bucket_key": reg.get("funding_bucket_key"),
            "credit_card_account_id": reg.get("credit_card_account_id"),
            "amount_mode": reg.get("amount_mode"),
            "worksheet_section": reg.get("worksheet_section"),
            "bill_group_id": reg.get("bill_group_id"),
            "show_in_group": bool(reg.get("show_in_group")),
            "est_interest": None,
            "remaining_payments": None,
        }
        if reg.get("worksheet_section") == "liabilities":
            bill_liabilities.append(payload)
        else:
            bills.append(payload)

    accounts: dict[str, dict[str, Any]] = {}
    try:
        accounts = await client.fetch_accounts()
    except Exception:
        accounts = {}

    cc_profiles = {
        row["firefly_account_id"]: row["profile"]
        for row in await sidecar_db.list_cc_worksheet_profiles()
    }
    cards: list[dict[str, Any]] = []
    for account_id, summary in accounts.items():
        if summary.get("type") != "Asset account" or summary.get("role") != "Credit card":
            continue
        profile = cc_profiles.get(account_id) or {}
        if profile.get("included") is False:
            continue
        row_key = cc_row_key(account_id)
        planned, planned_override = _planned_from_state(state_by_key.get(row_key))
        cards.append(
            {
                "account_id": account_id,
                "row_key": row_key,
                "name": summary.get("name"),
                "credit_limit": profile.get("credit_limit"),
                "funding_bucket_key": profile.get("funding_bucket_key"),
                "default_planned_payment": profile.get("default_planned_payment"),
                "apr_percent": profile.get("apr_percent"),
                "payment_due_day": profile.get("payment_due_day"),
                "sort_order": profile.get("sort_order"),
                "owed": "",
                "new_total": "0.00",
                "interest_accrued": "0.00",
                "fees": "0.00",
                "last_payment_date": None,
                "last_payment_amount": "0.00",
                "new_transactions": [],
                "planned_amount": planned,
                "planned_amount_override": planned_override,
                "paid_at": (state_by_key.get(row_key) or {}).get("paid_at"),
            }
        )
    cards.sort(key=credit_card_display_sort_key)

    liab_profiles = {
        row["firefly_account_id"]: row["profile"]
        for row in await sidecar_db.list_liability_worksheet_profiles()
    }
    liability_accounts: list[dict[str, Any]] = []
    for account_id, summary in accounts.items():
        if not is_liability_summary(summary):
            continue
        profile = liab_profiles.get(account_id) or {}
        if profile.get("included") is False:
            continue
        row_key = liability_row_key(account_id)
        planned, planned_override = _planned_from_state(state_by_key.get(row_key))
        liability_accounts.append(
            {
                "account_id": account_id,
                "row_key": row_key,
                "name": summary.get("name"),
                "funding_bucket_key": profile.get("funding_bucket_key"),
                "default_planned_payment": profile.get("default_planned_payment"),
                "owed": "",
                "amount_due": "",
                "amount_due_override": False,
                "est_interest": None,
                "remaining_payments": None,
                "planned_amount": planned,
                "planned_amount_override": planned_override,
                "paid_at": (state_by_key.get(row_key) or {}).get("paid_at"),
            }
        )
    liability_accounts.sort(key=lambda row: (row.get("name") or "", row["account_id"]))

    envelope["bills"] = bills
    envelope["credit_cards"] = cards
    envelope["liabilities"] = liability_accounts + bill_liabilities
    return envelope


async def enrich_past_month_envelope(
    client: FireflyClient,
    envelope: dict[str, Any],
    month: str,
) -> dict[str, Any]:
    """Attach Firefly posted amounts and closed card cycles. Does not refresh."""
    if envelope.get("refreshed_at") is None:
        envelope = await fill_unrefreshed_past_month(client, envelope, month)

    month_start, month_end = month_bounds(month)
    card_ids = [
        str(card["account_id"])
        for card in envelope.get("credit_cards") or []
        if card.get("account_id")
    ]
    splits = await fetch_splits_for_closed_cycles(client, month, card_ids)
    accounts = await client.fetch_accounts()

    async def posted_for_bill(row: dict[str, Any]) -> None:
        bill_id = row.get("firefly_bill_id")
        if not bill_id:
            row["posted_amount"] = "0.00"
            return
        try:
            rows = await client.fetch_bill_transactions(
                str(bill_id), month_start, month_end
            )
        except Exception:
            row["posted_amount"] = "0.00"
            return
        row["posted_amount"] = bill_posted_amount(rows, month)

    for row in envelope.get("bills") or []:
        await posted_for_bill(row)

    for card in envelope.get("credit_cards") or []:
        cycle = closed_cc_cycle(splits, str(card["account_id"]), month)
        card["posted_amount"] = cycle["posted_amount"]
        card["new_total"] = cycle["new_total"]
        card["interest_accrued"] = cycle["interest_accrued"]
        card["fees"] = cycle["fees"]
        card["new_transactions"] = cycle["new_transactions"]

    for row in envelope.get("liabilities") or []:
        account_id = row.get("account_id")
        if account_id:
            notes = ""
            try:
                full = await client.fetch_account(str(account_id))
                notes = str((full.get("attributes") or {}).get("notes") or "")
            except Exception:
                notes = ""
            profile = await profile_store.get_loan_profile(str(account_id), notes)
            row["posted_amount"] = liability_posted_amount(
                splits,
                str(account_id),
                month,
                loan_profile=profile,
                accounts=accounts,
            )
        else:
            await posted_for_bill(row)

    envelope["read_only"] = True
    envelope["month"] = month
    return envelope
