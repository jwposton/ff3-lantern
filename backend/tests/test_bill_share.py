"""Bill Share sidecar, resolution, report, and PDF library (#160–#165)."""

from __future__ import annotations

from decimal import Decimal
from fractions import Fraction

import pytest
from fastapi.testclient import TestClient

import bill_share
import bill_share_store
import sidecar_db


JOURNALS = [
    {
        "journal_id": "10",
        "transaction_journal_id": "1842",
        "description": "Verizon",
        "amount": "375.00",
        "type": "withdrawal",
        "source_type": "Asset account",
        "destination_type": "Expense account",
        "category": "Cell",
        "date": "2026-03-04",
    },
    {
        "journal_id": "11",
        "transaction_journal_id": "1843",
        "description": "Market",
        "amount": "80.00",
        "type": "withdrawal",
        "source_type": "Asset account",
        "destination_type": "Expense account",
        "category": "Groceries",
        "date": "2026-03-08",
    },
    {
        "journal_id": "12",
        "transaction_journal_id": "1844",
        "description": "Phone",
        "amount": "300.00",
        "type": "withdrawal",
        "source_type": "Asset account",
        "destination_type": "Expense account",
        "category": "Phone",
        "date": "2026-03-10",
    },
    {
        "journal_id": "13",
        "transaction_journal_id": "1845",
        "description": "Verizon",
        "amount": "375.00",
        "type": "withdrawal",
        "source_type": "Asset account",
        "destination_type": "Expense account",
        "category": "Cell",
        "date": "2026-04-04",
    },
]


class FakeFirefly:
    def __init__(self, rows: list[dict] | None = None) -> None:
        self.rows = rows if rows is not None else JOURNALS

    async def fetch_splits(self, start: str, end: str) -> list[dict]:
        return [
            {
                "journal_id": row["journal_id"],
                "transaction_journal_id": row["transaction_journal_id"],
                "description": row["description"],
                "amount": row["amount"],
                "type": row["type"],
                "source_type": row["source_type"],
                "destination_type": row.get("destination_type"),
                "category_name": row["category"],
                "date": row["date"],
            }
            for row in self.rows
            if start <= row["date"] <= end
        ]


@pytest.fixture
def data_dir(tmp_path, monkeypatch):
    monkeypatch.setenv("FF3LANTERN_DATA_DIR", str(tmp_path))
    monkeypatch.setenv("FF3LANTERN_AUTH_MODE", "none")
    return tmp_path


@pytest.fixture
def client(data_dir, monkeypatch):
    import importlib

    monkeypatch.setenv("FF3LANTERN_AUTH_MODE", "none")
    monkeypatch.delenv("FIREFLY_BASE_URL", raising=False)
    monkeypatch.delenv("FIREFLY_API_TOKEN", raising=False)
    import main

    importlib.reload(main)
    from routes import bill_share as bill_share_routes

    main.app.dependency_overrides[bill_share_routes.get_firefly_client] = (
        lambda: FakeFirefly()
    )
    with TestClient(main.app) as test_client:
        yield test_client
    main.app.dependency_overrides.clear()


def test_share_percent_uses_resolved_dollars():
    assert bill_share.share_percent("150.00", "375.00") == "40%"
    assert bill_share.share_percent("225.00", "375.00") == "60%"
    assert bill_share.share_percent("100.00", "300.00") == "33.3%"
    assert bill_share.share_percent("0.00", "300.00") == "0%"
    assert bill_share.share_percent("10.00", "0.00") == "0%"


def test_unconfigured_journal_resolves_to_self():
    resolved = bill_share.resolve_journal(
        amount=Decimal("50.00"),
        category="Cell",
        pin=None,
        rule_fractions=None,
        party_ids=["self", "spouse", "kids"],
        self_id="self",
    )
    assert resolved["shares"] == {
        "self": "50.00",
        "spouse": "0.00",
        "kids": "0.00",
    }
    assert resolved["source"] == "self"


def test_category_fraction_and_leftover_cent_goes_to_self():
    shares = bill_share.allocate_by_fractions(
        Decimal("375.00"),
        {"self": Fraction(2, 5), "spouse": Fraction(3, 5)},
        ["self", "spouse", "kids"],
        "self",
    )
    assert shares["self"] == Decimal("150.00")
    assert shares["spouse"] == Decimal("225.00")

    odd = bill_share.allocate_by_fractions(
        Decimal("10.00"),
        {"spouse": Fraction(1, 3), "self": Fraction(2, 3)},
        ["self", "spouse"],
        "self",
    )
    assert odd["spouse"] == Decimal("3.33")
    assert odd["self"] == Decimal("6.67")


def test_valid_pin_overrides_category_and_stale_pin_falls_back():
    parties = ["self", "spouse", "kids"]
    rule = {"self": Fraction(1, 2), "spouse": Fraction(1, 2)}
    pin = {
        "bill_amount": "100.00",
        "shares": {"self": "40.00", "spouse": "60.00", "kids": "0.00"},
    }
    valid = bill_share.resolve_journal(
        amount=Decimal("100.00"),
        category="Cell",
        pin=pin,
        rule_fractions=rule,
        party_ids=parties,
        self_id="self",
    )
    assert valid["pinned"] is True
    assert valid["shares"]["spouse"] == "60.00"

    stale = bill_share.resolve_journal(
        amount=Decimal("120.00"),
        category="Cell",
        pin=pin,
        rule_fractions=rule,
        party_ids=parties,
        self_id="self",
    )
    assert stale["stale"] is True
    assert stale["pinned"] is False
    assert stale["shares"]["self"] == "60.00"
    assert stale["shares"]["spouse"] == "60.00"


@pytest.mark.asyncio
async def test_seed_parties_and_self_cannot_be_deleted(data_dir):
    await sidecar_db.init_db()
    parties = await bill_share_store.list_parties()
    assert [party["name"] for party in parties] == ["Self", "Spouse", "Kids"]
    with pytest.raises(bill_share_store.BillShareError, match="Self cannot be deleted"):
        await bill_share_store.delete_party("self")


def test_party_crud_and_in_use_delete(client):
    listed = client.get("/api/bill-share/parties")
    assert listed.status_code == 200
    assert [row["name"] for row in listed.json()["data"]] == ["Self", "Spouse", "Kids"]

    created = client.post("/api/bill-share/parties", json={"name": "Business"})
    assert created.status_code == 200
    business_id = created.json()["id"]

    duplicate = client.post("/api/bill-share/parties", json={"name": "business"})
    assert duplicate.status_code == 422

    renamed = client.put(
        f"/api/bill-share/parties/{business_id}", json={"name": "Studio"}
    )
    assert renamed.status_code == 200
    assert renamed.json()["name"] == "Studio"

    order = ["kids", "self", "spouse", business_id]
    reordered = client.put("/api/bill-share/parties/order", json={"party_ids": order})
    assert [row["id"] for row in reordered.json()["data"]] == order

    blocked_self = client.delete("/api/bill-share/parties/self")
    assert blocked_self.status_code == 422

    client.put(
        "/api/bill-share/category-fractions",
        json={"category": "Cell", "fractions": {"self": "2/5", "spouse": "3/5"}},
    )
    blocked_spouse = client.delete("/api/bill-share/parties/spouse")
    assert blocked_spouse.status_code == 422

    deleted = client.delete(f"/api/bill-share/parties/{business_id}")
    assert deleted.status_code == 200


def test_categories_fraction_pin_stale_and_orphan(client):
    fractions = client.put(
        "/api/bill-share/category-fractions",
        json={"category": "Cell", "fractions": {"self": "2/5", "spouse": "3/5"}},
    )
    assert fractions.status_code == 200

    view = client.get(
        "/api/bill-share/categories",
        params={"start": "2026-03-01", "end": "2026-03-31"},
    )
    assert view.status_code == 200
    cell = next(row for row in view.json()["categories"] if row["category"] == "Cell")
    journal = cell["journals"][0]
    assert journal["shares"]["self"] == "150.00"
    assert journal["shares"]["spouse"] == "225.00"
    groceries = next(
        row for row in view.json()["categories"] if row["category"] == "Groceries"
    )
    assert groceries["journals"][0]["shares"]["self"] == "80.00"

    pin = client.put(
        "/api/bill-share/pins/1843",
        json={
            "bill_amount": "80.00",
            "shares": {"self": "35.00", "spouse": "0.00", "kids": "45.00"},
            "category": "Groceries",
            "description": "Market",
            "date": "2026-03-08",
        },
    )
    assert pin.status_code == 200
    pinned_view = client.get(
        "/api/bill-share/categories",
        params={"start": "2026-03-01", "end": "2026-03-31"},
    ).json()
    groceries = next(
        row for row in pinned_view["categories"] if row["category"] == "Groceries"
    )
    assert groceries["journals"][0]["pinned"] is True
    assert groceries["journals"][0]["shares"]["kids"] == "45.00"

    stale_client = client
    from routes import bill_share as bill_share_routes
    import main

    changed = [dict(row) for row in JOURNALS]
    changed[1] = {**changed[1], "amount": "90.00"}
    main.app.dependency_overrides[bill_share_routes.get_firefly_client] = (
        lambda: FakeFirefly(changed)
    )
    stale_view = stale_client.get(
        "/api/bill-share/categories",
        params={"start": "2026-03-01", "end": "2026-03-31"},
    ).json()
    groceries = next(
        row for row in stale_view["categories"] if row["category"] == "Groceries"
    )
    assert groceries["journals"][0]["stale"] is True
    assert groceries["journals"][0]["shares"]["self"] == "90.00"

    main.app.dependency_overrides[bill_share_routes.get_firefly_client] = (
        lambda: FakeFirefly([])
    )
    orphan_view = client.get(
        "/api/bill-share/categories",
        params={"start": "2026-03-01", "end": "2026-03-31"},
    ).json()
    assert orphan_view["orphan_pins"]
    assert orphan_view["orphan_pins"][0]["transaction_journal_id"] == "1843"


def test_report_percent_follows_pinned_dollars(client):
    client.put(
        "/api/bill-share/category-fractions",
        json={"category": "Cell", "fractions": {"self": "1/2", "spouse": "1/2"}},
    )
    pin = client.put(
        "/api/bill-share/pins/1842",
        json={
            "bill_amount": "375.00",
            "shares": {"self": "150.00", "spouse": "225.00", "kids": "0.00"},
            "category": "Cell",
            "description": "Verizon",
            "date": "2026-03-04",
        },
    )
    assert pin.status_code == 200
    report = client.get(
        "/api/bill-share/report",
        params={
            "start": "2026-03-01",
            "end": "2026-03-31",
            "anchor_party_id": "spouse",
            "included_party_ids": "self,spouse",
            "show_transactions": True,
        },
    ).json()
    cell = next(row for row in report["categories"] if row["category"] == "Cell")
    assert cell["totals"]["self"] == "150.00"
    assert cell["totals"]["spouse"] == "225.00"
    assert bill_share.share_percent(cell["totals"]["self"], cell["bill_total"]) == "40%"
    assert bill_share.share_percent(cell["totals"]["spouse"], cell["bill_total"]) == "60%"
    journal = cell["journals"][0]
    assert journal["pinned"] is True
    assert bill_share.share_percent(journal["shares"]["self"], journal["amount"]) == "40%"
    from bill_share_pdf import render_statement_pdf

    pdf = render_statement_pdf(
        report, issued_at="2026-03-31T00:00:00+00:00", issuer="Lantern"
    )
    text = pdf.decode("latin-1")
    assert "40%" in text
    assert "60%" in text
    assert "50%" not in text


def test_hide_order_and_report_anchor(client):
    client.put(
        "/api/bill-share/category-fractions",
        json={"category": "Cell", "fractions": {"self": "2/5", "spouse": "3/5"}},
    )
    client.put(
        "/api/bill-share/category-fractions",
        json={"category": "Groceries", "fractions": {"self": "1/2", "kids": "1/2"}},
    )
    client.put(
        "/api/bill-share/category-fractions",
        json={
            "category": "Phone",
            "fractions": {"self": "1/3", "spouse": "1/3", "kids": "1/3"},
        },
    )
    client.put(
        "/api/bill-share/categories/order",
        json={"categories": ["Phone", "Cell", "Groceries"]},
    )
    client.put(
        "/api/bill-share/category-hidden",
        json={"category": "Groceries", "hidden": True},
    )

    view = client.get(
        "/api/bill-share/categories",
        params={"start": "2026-03-01", "end": "2026-03-31"},
    ).json()
    names = [row["category"] for row in view["categories"]]
    assert names[:3] == ["Phone", "Cell", "Groceries"]
    groceries = next(row for row in view["categories"] if row["category"] == "Groceries")
    assert groceries["hidden"] is True
    assert view["hidden_count"] == 1

    spouse = client.get(
        "/api/bill-share/report",
        params={
            "start": "2026-03-01",
            "end": "2026-03-31",
            "anchor_party_id": "spouse",
            "included_party_ids": "self,spouse",
            "show_transactions": True,
        },
    ).json()
    spouse_categories = [row["category"] for row in spouse["categories"]]
    assert "Cell" in spouse_categories
    assert "Phone" in spouse_categories
    assert "Groceries" not in spouse_categories
    phone = next(row for row in spouse["categories"] if row["category"] == "Phone")
    assert phone["bill_total"] == "300.00"
    assert phone["totals"]["self"] == "100.00"
    assert phone["totals"]["spouse"] == "100.00"
    assert "kids" not in phone["totals"]
    assert phone["journals"]
    cell = next(row for row in spouse["categories"] if row["category"] == "Cell")
    assert bill_share.share_percent(cell["totals"]["self"], cell["bill_total"]) == "40%"
    assert bill_share.share_percent(cell["totals"]["spouse"], cell["bill_total"]) == "60%"

    kids = client.get(
        "/api/bill-share/report",
        params={
            "start": "2026-03-01",
            "end": "2026-03-31",
            "anchor_party_id": "kids",
            "included_party_ids": "self,kids",
        },
    ).json()
    kids_categories = [row["category"] for row in kids["categories"]]
    assert "Groceries" in kids_categories
    assert "Cell" not in kids_categories


def test_multi_month_report_month_totals_match_category_total(client):
    client.put(
        "/api/bill-share/category-fractions",
        json={"category": "Cell", "fractions": {"self": "2/5", "spouse": "3/5"}},
    )
    report = client.get(
        "/api/bill-share/report",
        params={
            "start": "2026-03-01",
            "end": "2026-04-30",
            "anchor_party_id": "spouse",
            "included_party_ids": "self,spouse",
        },
    ).json()
    assert [row["month"] for row in report["months"]] == ["2026-03", "2026-04"]
    month_bill = sum(float(row["bill_total"]) for row in report["months"])
    category_bill = sum(float(row["bill_total"]) for row in report["categories"])
    assert month_bill == category_bill == float(report["bill_total"])
    from bill_share_pdf import render_statement_pdf

    pdf = render_statement_pdf(
        report, issued_at="2026-04-30T00:00:00+00:00", issuer="Lantern"
    )
    text = pdf.decode("latin-1")
    assert "Month subtotals" in text
    assert "March 2026" in text
    assert "April 2026" in text
    assert "2026-03" not in text.split("Month subtotals", 1)[1].split("Categories", 1)[0]
    assert "40%" in text
    assert "60%" in text
    assert "after pins" in text


def test_issue_pdf_is_frozen_and_second_issue_is_new_row(client, data_dir):
    client.put(
        "/api/bill-share/category-fractions",
        json={"category": "Cell", "fractions": {"self": "2/5", "spouse": "3/5"}},
    )
    first = client.post(
        "/api/bill-share/statements",
        json={
            "start": "2026-03-01",
            "end": "2026-03-31",
            "anchor_party_id": "spouse",
            "included_party_ids": ["self", "spouse"],
            "show_transactions": False,
        },
    )
    assert first.status_code == 200
    first_body = first.json()
    assert first_body["filename"] == "bill-share-spouse-2026-03.pdf"
    pdf = client.get(f"/api/bill-share/statements/{first_body['id']}/pdf")
    assert pdf.status_code == 200
    assert pdf.content.startswith(b"%PDF")
    original = pdf.content

    client.put(
        "/api/bill-share/category-fractions",
        json={"category": "Cell", "fractions": {"self": "1/2", "spouse": "1/2"}},
    )
    again = client.get(f"/api/bill-share/statements/{first_body['id']}/pdf")
    assert again.content == original

    second = client.post(
        "/api/bill-share/statements",
        json={
            "start": "2026-03-01",
            "end": "2026-03-31",
            "anchor_party_id": "spouse",
            "included_party_ids": ["self", "spouse"],
            "show_transactions": True,
        },
    )
    assert second.status_code == 200
    assert second.json()["id"] != first_body["id"]
    assert second.json()["filename"] != first_body["filename"]
    assert b"40%" in original
    library = client.get("/api/bill-share/statements").json()["data"]
    assert len(library) == 2
    assert (data_dir / "bill-share" / first_body["filename"]).is_file()


@pytest.mark.asyncio
async def test_config_export_includes_rules_and_pins(data_dir):
    from firefly_client import FireflyClient
    from lantern_config_bundle import export_bundle
    import httpx

    await sidecar_db.init_db()
    await bill_share_store.set_category_fractions(
        "Cell", {"self": "2/5", "spouse": "3/5"}
    )
    await bill_share_store.save_pin(
        transaction_journal_id="1842",
        bill_amount="375.00",
        shares={"self": "150.00", "spouse": "225.00", "kids": "0.00"},
        category="Cell",
        description="Verizon",
        date="2026-03-04",
    )

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(404)

    bundle = await export_bundle(
        client=FireflyClient(
            transport=httpx.MockTransport(handler),
            base_url="https://firefly.example",
            api_token="tok",
        )
    )
    assert bundle["bill_share_parties"]
    assert bundle["bill_share_category_rules"][0]["category"] == "Cell"
    assert bundle["bill_share_pins"][0]["transaction_journal_id"] == "1842"
