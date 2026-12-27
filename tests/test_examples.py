"""Behavioral verification of the 3 built-in examples: Tipping, Sendai Train, and Clair APT-Base."""

from __future__ import annotations

from pathlib import Path

import pytest

from fuzzy_expert import FuzzySystem

EXAMPLES_DIR = Path(__file__).resolve().parents[1] / "examples"


def test_tipping_example():
    system = FuzzySystem.from_yaml(EXAMPLES_DIR / "tipping.yml")

    worst = system.compute({"food_quality": 0.0, "service_quality": 0.0})["tip"]
    poor = system.compute({"food_quality": 1.0, "service_quality": 1.0})["tip"]
    mid = system.compute({"food_quality": 5.0, "service_quality": 5.0})["tip"]
    great = system.compute({"food_quality": 6.5, "service_quality": 9.8})["tip"]

    assert worst < 5.0
    assert poor < 9.0
    assert 10.0 < mid < 15.0
    assert 18.0 < great < 22.0
    assert worst < poor < mid < great


def test_sendai_train_example():
    system = FuzzySystem.from_yaml(EXAMPLES_DIR / "sendai_train.yml")

    # 1. Safety: entering station zone at high speed -> emergency brake
    emergency = system.compute(
        {"distance_to_station": 10, "speed": 70, "speed_error": 20}
    )["traction_brake"]
    assert emergency < -65.0

    # 2. Approaching fast -> firm service brake
    approaching_fast = system.compute(
        {"distance_to_station": 150, "speed": 65, "speed_error": 15}
    )["traction_brake"]
    assert -65.0 < approaching_fast < -25.0

    # 3. Cruising on target between stations -> coast near 0
    coasting = system.compute(
        {"distance_to_station": 500, "speed": 45, "speed_error": 0}
    )["traction_brake"]
    assert -10.0 <= coasting <= 10.0

    # 4. Departing station (far, slow, below target speed) -> strong acceleration
    departing = system.compute(
        {"distance_to_station": 900, "speed": 10, "speed_error": -20}
    )["traction_brake"]
    assert departing > 55.0

    assert emergency < approaching_fast < coasting < departing


def test_clair_apt_base_example_activation_and_suppression():
    system = FuzzySystem.from_yaml(EXAMPLES_DIR / "clair_apt_base.yml")

    # Active dialogue state from original Clair tests/test_triggering.py
    active_state = {
        "L1_DOM": 1.0,
        "L1_COO": 0.0,
        "L1_OFF": 0.0,
        "L2C_IN": 0.0,
        "L2C_AR": 1.0,
        "L2C_AI": 0.0,
        "L2C_AM": 0.0,
        "L2C_NOS": 0.0,
        "TSIM": 0.3,
        "TACC": 0.3,
        "PACE": 5.0,
        "TIME": 1200.0,
    }
    active_out = system.compute(active_state)
    assert active_out["expand_reasoning"] == pytest.approx(1.0, abs=0.02)

    # High PACE triggers `no_action_PACE` -> suppresses ALL 8 outputs to 0 via `not_active` + `som`!
    fast_pace_state = dict(active_state, PACE=120.0)
    suppressed_pace = system.compute(fast_pace_state)
    for out_name, val in suppressed_pace.items():
        assert val == pytest.approx(0.0, abs=1e-6), f"{out_name} should be suppressed by high PACE"

    # High L1_OFF triggers `no_action_L1` -> suppresses ALL 8 outputs to 0!
    off_topic_state = dict(active_state, L1_OFF=0.95)
    suppressed_off = system.compute(off_topic_state)
    for out_name, val in suppressed_off.items():
        assert val == pytest.approx(0.0, abs=1e-6), f"{out_name} should be suppressed by high L1_OFF"
