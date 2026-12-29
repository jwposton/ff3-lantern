"""Past-month posted amounts and closed credit-card cycles (#167)."""

from __future__ import annotations

from payment_worksheet_history import (
    bill_posted_amount,
    closed_cc_cycle,
    credit_card_posted_amount,
)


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
