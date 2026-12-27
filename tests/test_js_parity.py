"""Numerical parity tests comparing client-side JS FuzzyClient against Python scikit-fuzzy."""

from __future__ import annotations

import json
import shutil
import subprocess
from pathlib import Path

import pytest

from fuzzy_expert import FuzzyConfig, FuzzySystem

REPO_ROOT = Path(__file__).resolve().parents[1]
JS_ENGINE = REPO_ROOT / "src" / "fuzzy_expert" / "ui" / "static" / "fuzzy-client.js"
EXAMPLES_DIR = REPO_ROOT / "examples"


def _run_js_compute(cfg_dict: dict, inputs: dict) -> dict:
    script = (
        "const fc = require(process.argv[1]);\n"
        "const payload = JSON.parse(process.argv[2]);\n"
        "const res = fc.computeDetailed(payload.config, payload.inputs);\n"
        "process.stdout.write(JSON.stringify(res.outputs));\n"
    )
    payload = json.dumps({"config": cfg_dict, "inputs": inputs})
    proc = subprocess.run(
        ["node", "-e", script, str(JS_ENGINE), payload],
        capture_output=True,
        text=True,
        check=True,
    )
    return json.loads(proc.stdout)


@pytest.mark.skipif(shutil.which("node") is None, reason="Node.js not installed")
@pytest.mark.parametrize("method", ["centroid", "bisector", "mom", "som", "lom"])
def test_js_parity_all_defuzz_methods_and_mfs(method: str):
    cfg = {
        "name": f"Parity {method}",
        "settings": {"input_resolution": 101, "output_resolution": 101, "default_defuzzify_method": method},
        "inputs": [
            {
                "name": "x",
                "range": [0, 10],
                "terms": [
                    {"name": "low", "fn": "gaussmf", "params": [2.0, 1.8]},
                    {"name": "mid", "fn": "gbellmf", "params": [2.0, 3.0, 5.0]},
                    {"name": "high", "fn": "smf", "params": [5.0, 9.0]},
                ],
            },
            {
                "name": "z",
                "range": [0, 10],
                "terms": [
                    {"name": "falling", "fn": "zmf", "params": [2.0, 8.0]},
                    {"name": "flat", "fn": "trapmf", "params": [3.0, 4.0, 6.0, 7.0]},
                ],
            },
        ],
        "outputs": [
            {
                "name": "y",
                "range": [0, 100],
                "defuzzify_method": method,
                "terms": [
                    {"name": "small", "fn": "trimf", "params": [0, 0, 50]},
                    {"name": "medium", "fn": "trimf", "params": [20, 50, 80]},
                    {"name": "large", "fn": "trimf", "params": [50, 100, 100]},
                ],
            }
        ],
        "rules": [
            {"name": "r1", "when": "x is low and z is falling", "then": {"y": "small"}},
            {"name": "r2", "when": "x is mid or z is flat", "then": {"y": "medium"}},
            {"name": "r3", "when": "x is high and not (z is falling)", "then": {"y": "large"}},
        ],
    }

    py_sys = FuzzySystem.from_dict(cfg)
    inputs = {"x": 6.4, "z": 5.3}
    py_out = py_sys.compute(inputs)
    js_out = _run_js_compute(py_sys.config.to_dict(), inputs)

    assert js_out["y"] == pytest.approx(py_out["y"], abs=1e-4)


@pytest.mark.skipif(shutil.which("node") is None, reason="Node.js not installed")
def test_js_parity_all_three_examples():
    cases = [
        ("tipping.yml", {"food_quality": 1.0, "service_quality": 1.0}),
        ("tipping.yml", {"food_quality": 6.5, "service_quality": 9.8}),
        ("sendai_train.yml", {"distance_to_station": 10, "speed": 70, "speed_error": 20}),
        ("sendai_train.yml", {"distance_to_station": 150, "speed": 65, "speed_error": 15}),
        ("sendai_train.yml", {"distance_to_station": 500, "speed": 45, "speed_error": 0}),
        ("sendai_train.yml", {"distance_to_station": 900, "speed": 10, "speed_error": -20}),
        (
            "clair_apt_base.yml",
            {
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
            },
        ),
        (
            "clair_apt_base.yml",
            {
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
                "PACE": 120.0,
                "TIME": 1200.0,
            },
        ),
    ]

    for filename, inputs in cases:
        cfg = FuzzyConfig.from_yaml(EXAMPLES_DIR / filename)
        py_out = FuzzySystem(cfg).compute(inputs)
        js_out = _run_js_compute(cfg.to_dict(), inputs)
        for out_name, py_val in py_out.items():
            assert js_out[out_name] == pytest.approx(py_val, abs=5e-3), (
                f"Mismatch in {filename} ({out_name}): JS={js_out[out_name]} vs Py={py_val}"
            )
