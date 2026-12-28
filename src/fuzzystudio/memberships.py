"""Membership function wrappers around scikit-fuzzy."""

from __future__ import annotations

from typing import Sequence

import numpy as np
import skfuzzy as fuzz


def compute_membership(universe: np.ndarray, fn: str, params: Sequence[float]) -> np.ndarray:
    """Compute a membership function array over `universe` using scikit-fuzzy."""
    x = np.asarray(universe, dtype=float)
    p = [float(v) for v in params]

    if fn == "trimf":
        return fuzz.trimf(x, p)
    if fn == "trapmf":
        return fuzz.trapmf(x, p)
    if fn == "gaussmf":
        return fuzz.gaussmf(x, p[0], p[1])
    if fn == "gbellmf":
        return fuzz.gbellmf(x, p[0], p[1], p[2])
    if fn == "smf":
        return fuzz.smf(x, p[0], p[1])
    if fn == "zmf":
        return fuzz.zmf(x, p[0], p[1])

    raise ValueError(f"Unsupported membership function: '{fn}'.")


def evaluate_point(value: float, fn: str, params: Sequence[float]) -> float:
    """Evaluate exact membership degree at a single scalar value."""
    arr = compute_membership(np.array([float(value)], dtype=float), fn, params)
    return float(arr[0])
