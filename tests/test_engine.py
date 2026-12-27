"""Core engine tests: all 6 MFs, defuzzification methods, skfuzzy parity, and edge cases."""

from __future__ import annotations

import numpy as np
import pytest
import skfuzzy as fuzz
from skfuzzy import control as ctrl

from fuzzy_expert import ConfigValidationError, FuzzySystem
from fuzzy_expert.memberships import evaluate_point


def test_all_six_membership_functions():
    # Including shoulder triangles [0, 1, 1] and [0, 0, 1]
    assert evaluate_point(1.0, "trimf", [0, 1, 1]) == pytest.approx(1.0)
    assert evaluate_point(0.0, "trimf", [0, 0, 1]) == pytest.approx(1.0)
    assert evaluate_point(0.5, "trimf", [0, 1, 1]) == pytest.approx(0.5)

    assert evaluate_point(0.5, "trapmf", [0, 0.2, 0.8, 1.0]) == pytest.approx(1.0)
    assert evaluate_point(5.0, "gaussmf", [5.0, 1.5]) == pytest.approx(1.0)
    assert evaluate_point(5.0, "gbellmf", [2.0, 4.0, 5.0]) == pytest.approx(1.0)
    assert evaluate_point(10.0, "smf", [2.0, 8.0]) == pytest.approx(1.0)
    assert evaluate_point(0.0, "zmf", [2.0, 8.0]) == pytest.approx(1.0)


@pytest.mark.parametrize("method", ["centroid", "bisector", "mom", "som", "lom"])
def test_defuzzification_methods_match_raw_skfuzzy(method: str):
    cfg = {
        "name": f"Test {method}",
        "settings": {"input_resolution": 101, "output_resolution": 101, "default_defuzzify_method": method},
        "inputs": [
            {
                "name": "x",
                "range": [0, 10],
                "terms": [
                    {"name": "low", "fn": "gaussmf", "params": [2.0, 2.0]},
                    {"name": "high", "fn": "smf", "params": [4.0, 8.0]},
                ],
            }
        ],
        "outputs": [
            {
                "name": "y",
                "range": [0, 100],
                "defuzzify_method": method,
                "terms": [
                    {"name": "small", "fn": "trimf", "params": [0, 0, 50]},
                    {"name": "large", "fn": "trimf", "params": [50, 100, 100]},
                ],
            }
        ],
        "rules": [
            {"name": "r1", "when": "x is low", "then": {"y": "small"}},
            {"name": "r2", "when": "x is high", "then": {"y": "large"}},
        ],
    }

    system = FuzzySystem.from_dict(cfg)
    result = system.compute({"x": 6.2})

    # Reference raw scikit-fuzzy simulation
    u_x = np.linspace(0, 10, 101)
    u_y = np.linspace(0, 100, 101)
    x = ctrl.Antecedent(u_x, "x")
    y = ctrl.Consequent(u_y, "y", defuzzify_method=method)
    x["low"] = fuzz.gaussmf(u_x, 2.0, 2.0)
    x["high"] = fuzz.smf(u_x, 4.0, 8.0)
    y["small"] = fuzz.trimf(u_y, [0, 0, 50])
    y["large"] = fuzz.trimf(u_y, [50, 100, 100])
    sim = ctrl.ControlSystemSimulation(ctrl.ControlSystem([ctrl.Rule(x["low"], y["small"]), ctrl.Rule(x["high"], y["large"])]))
    sim.input["x"] = 6.2
    sim.compute()

    assert result["y"] == pytest.approx(float(sim.output["y"]), abs=1e-6)


def test_multi_consequent_rule_and_zero_firing_fallback():
    cfg = {
        "name": "Multi-Output Fallback Test",
        "inputs": [
            {
                "name": "temp",
                "range": [0, 100],
                "terms": [
                    {"name": "hot", "fn": "trapmf", "params": [60, 80, 100, 100]},
                ],
            }
        ],
        "outputs": [
            {
                "name": "fan",
                "range": [0, 1],
                "defuzzify_method": "som",
                "default_value": 0.0,
                "terms": [
                    {"name": "on", "fn": "trimf", "params": [0, 1, 1]},
                ],
            },
            {
                "name": "alarm",
                "range": [0, 1],
                "defuzzify_method": "som",
                "default_value": 0.0,
                "terms": [
                    {"name": "on", "fn": "trimf", "params": [0, 1, 1]},
                ],
            },
        ],
        "rules": [
            {
                "name": "overheat",
                "when": "temp is hot",
                "then": {"fan": "on", "alarm": "on"},
            }
        ],
    }

    system = FuzzySystem.from_dict(cfg)

    # Both consequents fire when temp=90
    hot_res = system.compute_detailed({"temp": 90})
    assert hot_res.outputs["fan"] == pytest.approx(1.0)
    assert hot_res.outputs["alarm"] == pytest.approx(1.0)
    assert hot_res.output_curves["fan"].fired is True
    assert hot_res.output_curves["alarm"].fired is True

    # Neither fires when temp=10 -> graceful fallback without ValueError
    cold_res = system.compute_detailed({"temp": 10})
    assert cold_res.outputs["fan"] == pytest.approx(0.0)
    assert cold_res.outputs["alarm"] == pytest.approx(0.0)
    assert cold_res.output_curves["fan"].fired is False
    assert any("No rules fired" in w for w in cold_res.warnings)


def test_clamping_and_strict_mode():
    cfg = {
        "name": "Clamp Test",
        "inputs": [
            {
                "name": "x",
                "range": [0, 10],
                "terms": [{"name": "high", "fn": "trimf", "params": [0, 10, 10]}],
            }
        ],
        "outputs": [
            {
                "name": "y",
                "range": [0, 10],
                "terms": [{"name": "high", "fn": "trimf", "params": [0, 10, 10]}],
            }
        ],
        "rules": [{"name": "r1", "when": "x is high", "then": {"y": "high"}}],
    }
    system = FuzzySystem.from_dict(cfg)
    detailed = system.compute_detailed({"x": 50}, clamp=True)
    assert detailed.inputs["x"] == 10.0
    assert any("clamped" in w for w in detailed.warnings)

    with pytest.raises(ValueError):
        system.compute({"x": 50}, clamp=False)

    with pytest.raises(KeyError):
        system.compute({}, strict=True)


def test_invalid_config_raises_validation_error():
    bad_cfg = {
        "name": "Broken",
        "inputs": [
            {"name": "x", "range": [10, 0], "terms": [{"name": "a", "fn": "trimf", "params": [5, 1, 2]}]}
        ],
        "outputs": [],
        "rules": [],
    }
    with pytest.raises(ConfigValidationError) as exc_info:
        FuzzySystem.from_dict(bad_cfg)
    assert len(exc_info.value.errors) >= 3
