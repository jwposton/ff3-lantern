"""Past-month posted amounts and closed credit-card cycles (#167, #173)."""

from __future__ import annotations

import asyncio

from payment_worksheet_history import (
    bill_posted_amount,
    cards_missing_prior_payment,
    closed_cc_cycle,
    credit_card_posted_amount,
    fetch_splits_for_closed_cycles,
)
from payment_worksheet_refresh import _activity_fetch_start


def _payment(card_id: str, date: str, amount: str = "100.00") -> dict:
    return {
        "journal_id": f"p-{date}",
        "type": "transfer",
        "amount": amount,
        "date": date,
        "source_id": "bank",
        "destination_id": card_id,
        "source_type": "Asset account",
        "source_role": "Default account",
        "destination_type": "Asset account",
        "destination_role": "Credit card",
        "description": "Payment",
    }


def _charge(card_id: str, date: str, amount: str, description: str) -> dict:
    return {
        "journal_id": f"c-{date}-{description}",
        "type": "withdrawal",
        "amount": amount,
        "date": date,
        "source_id": card_id,
        "destination_id": "store",
        "source_type": "Asset account",
        "source_role": "Credit card",
        "destination_type": "Expense account",
        "description": description,
        "category_name": "Groceries",
    }


def test_past_month_cycle_lookback_starts_previous_month():
    assert _activity_fetch_start("2026-11") == "2026-10-01"
    assert _activity_fetch_start("2026-01") == "2025-12-01"


def test_cards_missing_prior_payment_only_when_month_was_paid():
    splits = [
        _payment("cc1", "2026-06-18"),
        _payment("cc2", "2026-05-20"),
        _payment("cc2", "2026-06-12"),
    ]
    assert cards_missing_prior_payment(splits, ["cc1", "cc2", "cc3"], "2026-06") == [
        "cc1"
    ]


class _WindowClient:
    def __init__(self, windows: dict[tuple[str, str], list[dict]]):
        self.windows = windows
        self.calls: list[tuple[str, str]] = []

    async def fetch_splits(self, start: str, end: str) -> list[dict]:
        self.calls.append((start, end))
        return list(self.windows.get((start, end), []))


def test_fetch_splits_stops_after_previous_month_when_prior_payment_exists():
    client = _WindowClient(
        {
            ("2026-05-01", "2026-06-30"): [
                _payment("cc1", "2026-05-20"),
                _payment("cc1", "2026-06-18"),
            ]
        }
    )
    splits = asyncio.run(fetch_splits_for_closed_cycles(client, "2026-06", ["cc1"]))
    assert client.calls == [("2026-05-01", "2026-06-30")]
    assert [row["date"] for row in splits] == ["2026-05-20", "2026-06-18"]


def test_fetch_splits_walks_back_until_prior_payment():
    client = _WindowClient(
        {
            ("2026-05-01", "2026-06-30"): [_payment("cc1", "2026-06-18")],
            ("2026-04-01", "2026-04-30"): [_payment("cc1", "2026-04-22")],
        }
    )
    splits = asyncio.run(fetch_splits_for_closed_cycles(client, "2026-06", ["cc1"]))
    assert client.calls == [
        ("2026-05-01", "2026-06-30"),
        ("2026-04-01", "2026-04-30"),
    ]
    cycle = closed_cc_cycle(splits, "cc1", "2026-06", [], [])
    assert cycle["posted_amount"] == "100.00"


def test_bill_posted_sums_month_withdrawals():
    rows = [
        {"type": "withdrawal", "amount": "40.00", "date": "2026-06-04"},
        {"type": "withdrawal", "amount": "10.00", "date": "2026-07-01"},
        {"type": "transfer", "amount": "99.00", "date": "2026-06-08"},
    ]
    assert bill_posted_amount(rows, "2026-06") == "40.00"


def test_closed_cycle_uses_previous_payment_and_excludes_end_day():
    splits = [
        _payment("cc1", "2026-05-20", "200.00"),
        _charge("cc1", "2026-05-20", "15.00", "Same day as start payment"),
        _charge("cc1", "2026-06-02", "30.00", "June charge"),
        _payment("cc1", "2026-06-18", "80.00"),
        _charge("cc1", "2026-06-18", "12.00", "Same day as end payment"),
        _charge("cc1", "2026-06-25", "9.00", "After payment"),
        _payment("cc1", "2026-06-28", "20.00"),
    ]
    cycle = closed_cc_cycle(splits, "cc1", "2026-06", [], [])
    assert cycle["posted_amount"] == "100.00"
    descriptions = [row["description"] for row in cycle["new_transactions"]]
    assert descriptions == ["After payment", "Same day as end payment"]
    assert "June charge" not in descriptions
    assert "Same day as start payment" not in descriptions


def test_card_with_no_payment_in_month_has_zero_posted_and_empty_expand():
    splits = [
        _payment("cc1", "2026-05-20", "200.00"),
        _charge("cc1", "2026-06-02", "30.00", "June charge"),
    ]
    cycle = closed_cc_cycle(splits, "cc1", "2026-06", [], [])
    assert cycle["posted_amount"] == "0.00"
    assert cycle["new_transactions"] == []
    assert credit_card_posted_amount(splits, "cc1", "2026-06") == "0.00"
