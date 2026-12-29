"""Tests for reimbursement settings and reconciliation checks (#148, #159)."""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient


@pytest.fixture
def data_dir(tmp_path, monkeypatch):
    monkeypatch.setenv("FF3LANTERN_DATA_DIR", str(tmp_path))
    return tmp_path


@pytest.fixture
def client(data_dir):
    from main import app

    return TestClient(app)


def test_reimbursement_settings_round_trip(client):
    empty = client.get("/api/reports/reimbursement-settings")
    assert empty.status_code == 200
    assert empty.json() == {
        "expense_budget": None,
        "reimbursement_category": None,
    }

    saved = client.put(
        "/api/reports/reimbursement-settings",
        json={
            "expense_budget": "Reimbursable",
            "reimbursement_category": "Reimbursements",
        },
    )
    assert saved.status_code == 200
    assert saved.json()["expense_budget"] == "Reimbursable"
    loaded = client.get("/api/reports/reimbursement-settings")
    assert loaded.json()["reimbursement_category"] == "Reimbursements"


def test_reconciliation_check_crud(client):
    listed = client.get("/api/reconciliation/checks")
    assert listed.status_code == 200
    assert listed.json()["data"] == []

    created = client.post(
        "/api/reconciliation/checks",
        json={
            "name": "Insurance",
            "out_categories": ["Insurance Reimbursement"],
            "in_categories": ["Insurance Reimbursement"],
        },
    )
    assert created.status_code == 200
    check_id = created.json()["id"]
    assert created.json()["out_categories"] == ["Insurance Reimbursement"]

    updated = client.put(
        f"/api/reconciliation/checks/{check_id}",
        json={
            "name": "Insurance renamed",
            "out_categories": ["Insurance Reimbursement", "DemandChain Expense"],
            "in_categories": ["Reimbursement"],
        },
    )
    assert updated.status_code == 200
    assert updated.json()["name"] == "Insurance renamed"

    deleted = client.delete(f"/api/reconciliation/checks/{check_id}")
    assert deleted.status_code == 200
    assert client.get("/api/reconciliation/checks").json()["data"] == []
