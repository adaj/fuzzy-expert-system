"""Integration tests for the FastAPI Fuzzy Studio backend."""

from __future__ import annotations

from pathlib import Path

from fastapi.testclient import TestClient

from fuzzy_expert.ui.server import create_app

EXAMPLES_DIR = Path(__file__).resolve().parents[1] / "examples"


def test_studio_api_endpoints():
    app = create_app()
    client = TestClient(app)

    # Index HTML
    r_index = client.get("/")
    assert r_index.status_code == 200
    assert "Fuzzy Studio" in r_index.text

    # List examples
    r_list = client.get("/api/examples")
    assert r_list.status_code == 200
    ids = [ex["id"] for ex in r_list.json()["examples"]]
    assert {"tipping", "sendai_train", "clair_apt_base"}.issubset(set(ids))

    # Load tipping example and compute
    r_tip = client.get("/api/examples/tipping")
    assert r_tip.status_code == 200
    cfg = r_tip.json()["config"]

    r_val = client.post("/api/validate", json={"config": cfg})
    assert r_val.status_code == 200
    assert r_val.json()["valid"] is True

    r_comp = client.post(
        "/api/compute",
        json={"config": cfg, "inputs": {"food_quality": 6.5, "service_quality": 9.8}},
    )
    assert r_comp.status_code == 200
    body = r_comp.json()
    assert 18.0 < body["outputs"]["tip"] < 22.0
    assert "output_curves" in body
    assert len(body["rule_activations"]) == 3

    # Preview variable
    r_prev = client.post("/api/preview-variable", json={"variable": cfg["inputs"][0], "resolution": 51})
    assert r_prev.status_code == 200
    assert r_prev.json()["ok"] is True
    assert len(r_prev.json()["universe"]) == 51

    # Parse expression
    r_expr = client.post(
        "/api/parse-expression",
        json={"expression": "food_quality is good and not (service_quality is poor)"},
    )
    assert r_expr.status_code == 200
    assert r_expr.json()["ok"] is True
    assert "all" in r_expr.json()["ast"]

    # CSV K-Means upload
    csv_bytes = (EXAMPLES_DIR / "sample_data.csv").read_bytes()
    r_csv = client.post(
        "/api/fit-csv",
        files={"file": ("sample_data.csv", csv_bytes, "text/csv")},
        data={"n_terms": "3", "mf_type": "trapmf"},
    )
    assert r_csv.status_code == 200
    assert len(r_csv.json()["inputs"]) == 3

    # Simulated distribution K-Means fitting
    r_dist = client.post(
        "/api/fit-distribution",
        json={"name": "latency", "min_val": 0, "max_val": 500, "distribution": "bimodal", "n_terms": 3},
    )
    assert r_dist.status_code == 200
    assert r_dist.json()["variable"]["name"] == "latency"
    assert len(r_dist.json()["diagnostics"]["bins"]) == 24
