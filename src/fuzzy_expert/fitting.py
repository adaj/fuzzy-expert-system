"""Data-driven membership function generation from CSV / DataFrame via K-Means."""

from __future__ import annotations

from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple, Union

import numpy as np
import pandas as pd
from sklearn.cluster import KMeans

from fuzzy_expert.schema import TermConfig, VariableConfig

_DEFAULT_TERM_NAMES: Dict[int, List[str]] = {
    2: ["low", "high"],
    3: ["low", "medium", "high"],
    4: ["very_low", "low", "high", "very_high"],
    5: ["very_low", "low", "medium", "high", "very_high"],
}


def default_term_names(n_terms: int) -> List[str]:
    if n_terms in _DEFAULT_TERM_NAMES:
        return list(_DEFAULT_TERM_NAMES[n_terms])
    return [f"term_{i + 1}" for i in range(n_terms)]


def _compute_centroids(
    values: np.ndarray,
    n_terms: int,
    random_state: int = 42,
) -> Tuple[np.ndarray, np.ndarray]:
    """Compute sorted 1D K-Means centroids and cluster labels, handling degenerate data."""
    arr = np.asarray(values, dtype=float)
    arr = arr[~np.isnan(arr)]
    if arr.size == 0:
        raise ValueError("Column contains no valid numeric values.")

    unique_vals = np.unique(arr)
    if unique_vals.size < n_terms:
        lo, hi = float(arr.min()), float(arr.max())
        if lo == hi:
            hi = lo + 1.0
        centroids = np.linspace(lo, hi, n_terms)
        labels = np.argmin(np.abs(arr[:, None] - centroids[None, :]), axis=1)
        return centroids, labels

    kmeans = KMeans(n_clusters=n_terms, n_init=10, random_state=random_state)
    raw_labels = kmeans.fit_predict(arr.reshape(-1, 1))
    raw_centers = kmeans.cluster_centers_.ravel()
    order = np.argsort(raw_centers)
    centroids = raw_centers[order]
    remap = {old_idx: new_idx for new_idx, old_idx in enumerate(order)}
    labels = np.array([remap[int(lbl)] for lbl in raw_labels], dtype=int)
    return centroids, labels


def _build_terms_from_centroids(
    lo: float,
    hi: float,
    centroids: np.ndarray,
    names: Sequence[str],
    mf_type: str = "trapmf",
) -> List[TermConfig]:
    """Generate monotonically ordered trapmf or trimf terms from sorted centroids."""
    k = len(centroids)
    c = [float(v) for v in centroids]
    terms: List[TermConfig] = []

    if mf_type == "trapmf":
        mids = [(c[i] + c[i + 1]) / 2.0 for i in range(k - 1)]
        for i, name in enumerate(names):
            if i == 0:
                params = [lo, lo, mids[0], c[1]]
            elif i == k - 1:
                params = [c[k - 2], mids[k - 2], hi, hi]
            else:
                params = [c[i - 1], mids[i - 1], mids[i], c[i + 1]]
            # Enforce monotonicity against floating-point edge cases
            params = [round(float(x), 6) for x in np.maximum.accumulate(params)]
            terms.append(TermConfig(name=name, fn="trapmf", params=params))
    elif mf_type == "trimf":
        for i, name in enumerate(names):
            if i == 0:
                params = [lo, lo, c[1]]
            elif i == k - 1:
                params = [c[k - 2], hi, hi]
            else:
                params = [c[i - 1], c[i], c[i + 1]]
            params = [round(float(x), 6) for x in np.maximum.accumulate(params)]
            terms.append(TermConfig(name=name, fn="trimf", params=params))
    else:
        raise ValueError(f"mf_type must be 'trapmf' or 'trimf', got '{mf_type}'.")

    return terms


def fit_memberships_from_dataframe(
    df: pd.DataFrame,
    columns: Optional[Sequence[str]] = None,
    n_terms: int = 3,
    term_names: Optional[Sequence[str]] = None,
    mf_type: str = "trapmf",
    random_state: int = 42,
    save_plots_dir: Optional[Union[str, Path]] = None,
) -> Tuple[List[VariableConfig], pd.DataFrame]:
    """Fit input fuzzy membership functions for numeric columns using 1D K-Means.

    Returns:
        (variables, summary_df) where `variables` is a list of `VariableConfig`
        and `summary_df` holds min, max, and centroid positions per variable.
    """
    if n_terms < 2:
        raise ValueError("n_terms must be >= 2.")

    names = list(term_names) if term_names is not None else default_term_names(n_terms)
    if len(names) != n_terms:
        raise ValueError(f"Expected {n_terms} term_names, got {len(names)}.")

    if columns is None:
        selected_cols = list(df.select_dtypes(include=[np.number]).columns)
    else:
        selected_cols = list(columns)
        missing = [c for c in selected_cols if c not in df.columns]
        if missing:
            raise KeyError(f"Columns not found in dataset: {missing}")

    if not selected_cols:
        raise ValueError("No numeric columns available to fit.")

    variables: List[VariableConfig] = []
    summary_rows: List[Dict[str, Any]] = []

    plot_dir_path = Path(save_plots_dir) if save_plots_dir is not None else None
    if plot_dir_path is not None:
        plot_dir_path.mkdir(parents=True, exist_ok=True)
        from fuzzy_expert.plotting import plot_kmeans_clusters

    for col in selected_cols:
        series = pd.to_numeric(df[col], errors="coerce").dropna()
        values = series.to_numpy(dtype=float)
        if values.size == 0:
            continue

        lo = float(values.min())
        hi = float(values.max())
        if lo == hi:
            hi = lo + 1.0

        centroids, labels = _compute_centroids(values, n_terms=n_terms, random_state=random_state)
        terms = _build_terms_from_centroids(lo=lo, hi=hi, centroids=centroids, names=names, mf_type=mf_type)

        variables.append(
            VariableConfig(
                name=str(col),
                range=(round(lo, 6), round(hi, 6)),
                terms=terms,
            )
        )

        row: Dict[str, Any] = {"variable": col, "min": lo, "max": hi}
        for name, c_val in zip(names, centroids):
            row[f"centroid_{name}"] = round(float(c_val), 6)
        summary_rows.append(row)

        if plot_dir_path is not None:
            plot_kmeans_clusters(
                values=values,
                labels=labels,
                centroids=centroids,
                var_name=str(col),
                output_path=plot_dir_path / f"{col}.png",
            )

    return variables, pd.DataFrame(summary_rows)


def fit_memberships_from_csv(
    csv_path: Union[str, Path],
    columns: Optional[Sequence[str]] = None,
    n_terms: int = 3,
    term_names: Optional[Sequence[str]] = None,
    mf_type: str = "trapmf",
    sep: Optional[str] = None,
    random_state: int = 42,
    save_plots_dir: Optional[Union[str, Path]] = None,
) -> Tuple[List[VariableConfig], pd.DataFrame]:
    """Read a CSV file and fit K-Means fuzzy input memberships."""
    if sep is not None:
        df = pd.read_csv(csv_path, sep=sep)
    else:
        df = pd.read_csv(csv_path, sep=None, engine="python")
    return fit_memberships_from_dataframe(
        df=df,
        columns=columns,
        n_terms=n_terms,
        term_names=term_names,
        mf_type=mf_type,
        random_state=random_state,
        save_plots_dir=save_plots_dir,
    )


def fit_memberships_from_distribution(
    name: str,
    min_val: float = 0.0,
    max_val: float = 100.0,
    distribution: str = "normal",
    n_samples: int = 500,
    n_terms: int = 3,
    term_names: Optional[Sequence[str]] = None,
    mf_type: str = "trapmf",
    random_state: int = 42,
) -> Tuple[VariableConfig, Dict[str, Any]]:
    """Simulate a 1D prior distribution and fit fuzzy memberships via K-Means.

    Supported distributions: 'normal', 'bimodal', 'skewed', 'uniform'.
    Returns `(VariableConfig, diagnostics)` with centroids and histogram bins.
    """
    lo, hi = float(min_val), float(max_val)
    if lo >= hi:
        raise ValueError("min_val must be strictly less than max_val.")
    if n_terms < 2:
        raise ValueError("n_terms must be >= 2.")
    n_samples = max(20, min(10000, int(n_samples)))

    rng = np.random.default_rng(random_state)
    span = hi - lo
    dist = distribution.lower().strip()

    if dist == "normal":
        samples = rng.normal(loc=lo + 0.5 * span, scale=0.18 * span, size=n_samples)
    elif dist == "bimodal":
        half = n_samples // 2
        s1 = rng.normal(loc=lo + 0.28 * span, scale=0.11 * span, size=half)
        s2 = rng.normal(loc=lo + 0.72 * span, scale=0.11 * span, size=n_samples - half)
        samples = np.concatenate([s1, s2])
    elif dist == "skewed":
        raw = rng.exponential(scale=1.0, size=n_samples)
        raw = raw / (np.percentile(raw, 99) + 1e-9)
        samples = lo + raw * span
    elif dist == "uniform":
        samples = rng.uniform(lo, hi, size=n_samples)
    else:
        raise ValueError(
            f"Unsupported distribution '{distribution}'. Use: normal, bimodal, skewed, uniform."
        )

    samples = np.clip(samples, lo, hi)
    names = list(term_names) if term_names is not None else default_term_names(n_terms)
    centroids, labels = _compute_centroids(samples, n_terms=n_terms, random_state=random_state)
    terms = _build_terms_from_centroids(lo=lo, hi=hi, centroids=centroids, names=names, mf_type=mf_type)

    variable = VariableConfig(name=name.strip() or "variable", range=(lo, hi), terms=terms)

    n_bins = 24
    edges = np.linspace(lo, hi, n_bins + 1)
    bin_counts: List[Dict[str, Any]] = []
    for b in range(n_bins):
        left, right = float(edges[b]), float(edges[b + 1])
        mask = (samples >= left) & (samples <= right if b == n_bins - 1 else samples < right)
        count = int(np.sum(mask))
        cluster = int(np.bincount(labels[mask]).argmax()) if count > 0 else 0
        bin_counts.append({"x0": left, "x1": right, "count": count, "cluster": cluster})

    diagnostics = {
        "distribution": dist,
        "n_samples": n_samples,
        "centroids": [round(float(c), 4) for c in centroids],
        "bins": bin_counts,
    }
    return variable, diagnostics
