"""Matplotlib plotting utilities for memberships, K-Means clusters, and defuzzification."""

from __future__ import annotations

from pathlib import Path
from typing import List, Sequence, Union

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np

from fuzzy_expert.engine import DetailedInferenceResult, FuzzySystem

_PALETTE = [
    "#2563eb",
    "#10b981",
    "#f59e0b",
    "#ef4444",
    "#8b5cf6",
    "#06b6d4",
    "#ec4899",
    "#84cc16",
]


def plot_memberships(
    system: FuzzySystem,
    output_dir: Union[str, Path],
    include_outputs: bool = True,
) -> List[Path]:
    """Save membership function plots for every input (and optionally output) variable."""
    out_dir = Path(output_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    saved: List[Path] = []

    var_groups = [("input", system.antecedents)]
    if include_outputs:
        var_groups.append(("output", system.consequents))

    for kind, mapping in var_groups:
        for var_name, fuzzy_var in mapping.items():
            fig, ax = plt.subplots(figsize=(7, 4), facecolor="white")
            for idx, (term_name, term_obj) in enumerate(fuzzy_var.terms.items()):
                color = _PALETTE[idx % len(_PALETTE)]
                ax.plot(fuzzy_var.universe, term_obj.mf, label=term_name, linewidth=2.2, color=color)
                ax.fill_between(fuzzy_var.universe, 0, term_obj.mf, alpha=0.08, color=color)

            ax.set_title(f"{var_name} ({kind})", fontsize=13, fontweight="bold")
            ax.set_xlabel(var_name)
            ax.set_ylabel("Membership Degree")
            ax.set_ylim(-0.05, 1.1)
            ax.grid(True, linestyle="--", alpha=0.35)
            ax.legend(loc="best", frameon=True)
            fig.tight_layout()

            dest = out_dir / f"{kind}_{var_name}.png"
            fig.savefig(dest, dpi=150)
            plt.close(fig)
            saved.append(dest)

    return saved


def plot_inference(
    result: DetailedInferenceResult,
    output_path: Union[str, Path],
) -> Path:
    """Save a figure visualizing output membership curves, aggregated area, and crisp result."""
    curves = list(result.output_curves.values())
    n = len(curves)
    fig, axes = plt.subplots(n, 1, figsize=(8, max(3.5, 3.2 * n)), facecolor="white", squeeze=False)

    for ax, curve in zip(axes.ravel(), curves):
        u = np.array(curve.universe, dtype=float)
        agg = np.array(curve.aggregated, dtype=float)

        for idx, (term_name, mf_vals) in enumerate(curve.terms.items()):
            color = _PALETTE[idx % len(_PALETTE)]
            ax.plot(u, mf_vals, linestyle="--", linewidth=1.4, alpha=0.75, label=term_name, color=color)

        ax.fill_between(u, 0, agg, color="#f59e0b", alpha=0.38, label="aggregated")
        ax.plot(u, agg, color="#d97706", linewidth=2.0)

        status = f"crisp = {curve.crisp:.4f} ({curve.defuzzify_method})"
        if not curve.fired:
            status += " [no rule fired]"
        ax.axvline(curve.crisp, color="#dc2626", linestyle="-", linewidth=2.2, label=status)

        ax.set_title(f"Output: {curve.name}", fontsize=12, fontweight="bold")
        ax.set_xlabel(curve.name)
        ax.set_ylabel("Membership")
        ax.set_ylim(-0.05, 1.1)
        ax.grid(True, linestyle="--", alpha=0.35)
        ax.legend(loc="best", fontsize=9)

    fig.tight_layout()
    dest = Path(output_path)
    dest.parent.mkdir(parents=True, exist_ok=True)
    fig.savefig(dest, dpi=150)
    plt.close(fig)
    return dest


def plot_kmeans_clusters(
    values: Sequence[float],
    labels: Sequence[int],
    centroids: Sequence[float],
    var_name: str,
    output_path: Union[str, Path],
) -> Path:
    """Save a cluster distribution histogram with K-Means centroid markers."""
    arr = np.asarray(values, dtype=float)
    lbl = np.asarray(labels, dtype=int)
    fig, ax = plt.subplots(figsize=(6.5, 4.2), facecolor="white")

    bins = np.linspace(float(arr.min()), float(arr.max()), 25) if arr.min() != arr.max() else 10
    for cluster_id in sorted(set(lbl.tolist())):
        cluster_vals = arr[lbl == cluster_id]
        color = _PALETTE[cluster_id % len(_PALETTE)]
        ax.hist(cluster_vals, bins=bins, alpha=0.55, color=color, label=f"Cluster {cluster_id}")

    for idx, c in enumerate(centroids):
        ax.axvline(float(c), color="#111827", linestyle="--", linewidth=1.8)
        ax.text(
            float(c),
            ax.get_ylim()[1] * 0.92,
            f" C{idx}={c:.2f}",
            fontsize=8,
            fontweight="bold",
            color="#111827",
        )

    ax.set_title(f"K-Means Clusters: {var_name}", fontsize=12, fontweight="bold")
    ax.set_xlabel(var_name)
    ax.set_ylabel("Count")
    ax.grid(True, linestyle="--", alpha=0.3)
    ax.legend(loc="best", fontsize=9)
    fig.tight_layout()

    dest = Path(output_path)
    dest.parent.mkdir(parents=True, exist_ok=True)
    fig.savefig(dest, dpi=150)
    plt.close(fig)
    return dest
