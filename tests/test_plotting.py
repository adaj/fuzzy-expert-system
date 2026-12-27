"""Smoke tests for matplotlib plotting helpers."""

from __future__ import annotations

from pathlib import Path

from fuzzy_expert import FuzzySystem
from fuzzy_expert.plotting import plot_inference, plot_memberships

EXAMPLES_DIR = Path(__file__).resolve().parents[1] / "examples"


def test_plot_memberships_and_inference(tmp_path: Path):
    system = FuzzySystem.from_yaml(EXAMPLES_DIR / "tipping.yml")
    saved = plot_memberships(system, tmp_path / "mfs", include_outputs=True)
    assert len(saved) == 3
    for p in saved:
        assert p.is_file()
        assert p.stat().st_size > 1000

    res = system.compute_detailed({"food_quality": 7.5, "service_quality": 8.0})
    inf_path = plot_inference(res, tmp_path / "inference.png")
    assert inf_path.is_file()
    assert inf_path.stat().st_size > 1000
