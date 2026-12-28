"""Tests for K-Means CSV/DataFrame membership fitting."""

from __future__ import annotations

from pathlib import Path

import pandas as pd

from fuzzy_expert import (
    FuzzySystem,
    fit_memberships_from_csv,
    fit_memberships_from_dataframe,
    fit_memberships_from_distribution,
    load_model,
)

EXAMPLES_DIR = Path(__file__).resolve().parents[1] / "examples"


def test_fit_memberships_from_sample_csv(tmp_path: Path):
    plots_dir = tmp_path / "clusters"
    variables, summary = fit_memberships_from_csv(
        EXAMPLES_DIR / "sample_data.csv",
        n_terms=3,
        mf_type="trapmf",
        save_plots_dir=plots_dir,
    )

    assert len(variables) == 3
    assert [v.name for v in variables] == ["temperature", "humidity", "air_quality"]
    assert len(summary) == 3
    for v in variables:
        assert [t.name for t in v.terms] == ["low", "medium", "high"]
        assert (plots_dir / f"{v.name}.png").is_file()

    # Verify fitted variables compile cleanly inside a live FuzzySystem
    cfg = {
        "name": "Fitted System",
        "inputs": [v.to_dict(is_output=False) for v in variables],
        "outputs": [
            {
                "name": "fan",
                "range": [0, 100],
                "terms": [
                    {"name": "low", "fn": "trimf", "params": [0, 0, 50]},
                    {"name": "high", "fn": "trimf", "params": [50, 100, 100]},
                ],
            }
        ],
        "rules": [
            {"name": "cool", "when": "temperature is high", "then": {"fan": "high"}},
            {"name": "idle", "when": "temperature is low", "then": {"fan": "low"}},
        ],
    }
    system = FuzzySystem.from_dict(cfg)
    assert system.compute({"temperature": 35.0})["fan"] > system.compute({"temperature": 14.0})["fan"]


def test_fit_trimf_and_degenerate_constant_column():
    df = pd.DataFrame({"const": [5.0] * 10, "grad": list(range(10))})
    variables, _ = fit_memberships_from_dataframe(df, n_terms=3, mf_type="trimf")
    assert len(variables) == 2
    assert variables[0].range == (5.0, 6.0)
    assert all(t.fn == "trimf" for t in variables[1].terms)


def test_fit_distribution_and_load_model_predict():
    for dist in ("normal", "bimodal", "skewed", "uniform"):
        var, diag = fit_memberships_from_distribution(
            name=f"var_{dist}",
            min_val=0.0,
            max_val=100.0,
            distribution=dist,
            n_samples=300,
            n_terms=3,
            mf_type="trapmf",
        )
        assert var.name == f"var_{dist}"
        assert len(var.terms) == 3
        assert len(diag["centroids"]) == 3
        assert len(diag["bins"]) == 24

    model = load_model(EXAMPLES_DIR / "tipping.yml")
    pred = model.predict({"food_quality": 6.5, "service_quality": 9.8})
    assert 18.0 < pred["tip"] < 22.0
