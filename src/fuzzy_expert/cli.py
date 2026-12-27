"""Command-line interface for fuzzy-expert-system."""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Dict, List, Optional

import yaml

from fuzzy_expert.engine import FuzzySystem
from fuzzy_expert.fitting import fit_memberships_from_csv
from fuzzy_expert.plotting import plot_inference, plot_memberships
from fuzzy_expert.schema import ConfigValidationError, FuzzyConfig


def _parse_inputs_arg(inputs_json: Optional[str], set_pairs: Optional[List[str]]) -> Dict[str, float]:
    values: Dict[str, float] = {}
    if inputs_json:
        parsed = json.loads(inputs_json)
        if not isinstance(parsed, dict):
            raise ValueError("--inputs must be a JSON object mapping variable names to numbers.")
        for k, v in parsed.items():
            values[str(k)] = float(v)
    if set_pairs:
        for pair in set_pairs:
            if "=" not in pair:
                raise ValueError(f"--set argument must be KEY=VALUE, got '{pair}'.")
            k, v = pair.split("=", 1)
            values[k.strip()] = float(v.strip())
    return values


def _cmd_validate(args: argparse.Namespace) -> int:
    try:
        cfg = FuzzyConfig.from_yaml(args.config)
        cfg.validate_or_raise()
        # Also verify full scikit-fuzzy compilation
        FuzzySystem(cfg)
    except ConfigValidationError as exc:
        print(f"INVALID: {exc}", file=sys.stderr)
        return 1
    except Exception as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 1

    print(
        f"VALID: '{cfg.name}' "
        f"({len(cfg.inputs)} inputs, {len(cfg.outputs)} outputs, {len(cfg.rules)} rules)"
    )
    return 0


def _cmd_compute(args: argparse.Namespace) -> int:
    system = FuzzySystem.from_yaml(args.config)
    inputs = _parse_inputs_arg(args.inputs, args.set)
    result = system.compute_detailed(inputs, clamp=not args.no_clamp, strict=args.strict)

    if args.detailed:
        print(json.dumps(result.to_dict(), indent=2))
    else:
        print(json.dumps(result.outputs, indent=2))
    return 0


def _cmd_plot(args: argparse.Namespace) -> int:
    system = FuzzySystem.from_yaml(args.config)
    saved = plot_memberships(system, output_dir=args.out_dir, include_outputs=not args.inputs_only)
    for p in saved:
        print(f"Saved: {p}")

    if args.inputs or args.set:
        inputs = _parse_inputs_arg(args.inputs, args.set)
        result = system.compute_detailed(inputs)
        inf_path = plot_inference(result, Path(args.out_dir) / "inference.png")
        print(f"Saved: {inf_path}")
    return 0


def _cmd_fit_csv(args: argparse.Namespace) -> int:
    columns = [c.strip() for c in args.columns.split(",") if c.strip()] if args.columns else None
    term_names = (
        [t.strip() for t in args.term_names.split(",") if t.strip()] if args.term_names else None
    )
    variables, summary = fit_memberships_from_csv(
        csv_path=args.csv,
        columns=columns,
        n_terms=args.terms,
        term_names=term_names,
        mf_type=args.mf,
        sep=args.sep,
        save_plots_dir=args.plots_dir,
    )

    doc = {
        "name": args.name or f"Fitted from {Path(args.csv).name}",
        "description": "Auto-generated input memberships via K-Means clustering. Add outputs and rules to complete.",
        "settings": {
            "input_resolution": 101,
            "output_resolution": 101,
            "default_defuzzify_method": "centroid",
        },
        "inputs": [v.to_dict(is_output=False) for v in variables],
        "outputs": [
            {
                "name": "decision",
                "range": [0, 1],
                "defuzzify_method": "centroid",
                "terms": [
                    {"name": "low", "fn": "trimf", "params": [0, 0, 0.5]},
                    {"name": "medium", "fn": "trimf", "params": [0, 0.5, 1]},
                    {"name": "high", "fn": "trimf", "params": [0.5, 1, 1]},
                ],
            }
        ],
        "rules": [],
    }
    if variables:
        first_var = variables[0]
        doc["rules"] = [
            {
                "name": "starter_rule",
                "when": {"var": first_var.name, "term": first_var.terms[-1].name},
                "then": {"decision": "high"},
            }
        ]

    yaml_text = yaml.safe_dump(doc, sort_keys=False, allow_unicode=True)
    if args.out:
        Path(args.out).write_text(yaml_text, encoding="utf-8")
        print(f"Wrote starter YAML configuration to {args.out}")
        print(summary.to_string(index=False))
    else:
        print(yaml_text)
    return 0


def _cmd_ui(args: argparse.Namespace) -> int:
    try:
        from fuzzy_expert.ui.server import run_server
    except ImportError as exc:
        print(
            "UI dependencies are not installed. Install with: pip install 'fuzzy-expert-system[ui]'",
            file=sys.stderr,
        )
        print(f"Details: {exc}", file=sys.stderr)
        return 1

    run_server(
        host=args.host,
        port=args.port,
        initial_config=args.config,
        open_browser=not args.no_browser,
    )
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="fuzzy-expert",
        description="Universal Mamdani Fuzzy Expert System CLI (powered by scikit-fuzzy).",
    )
    sub = parser.add_subparsers(dest="command", required=True)

    p_val = sub.add_parser("validate", help="Validate a unified YAML fuzzy configuration.")
    p_val.add_argument("config", help="Path to YAML configuration file.")
    p_val.set_defaults(func=_cmd_validate)

    p_comp = sub.add_parser("compute", help="Run fuzzy inference for given crisp inputs.")
    p_comp.add_argument("config", help="Path to YAML configuration file.")
    p_comp.add_argument("--inputs", help="JSON object of crisp inputs, e.g. '{\"x\": 5}'.")
    p_comp.add_argument(
        "--set",
        action="append",
        help="Set a single input as KEY=VALUE (can be passed multiple times).",
    )
    p_comp.add_argument("--detailed", action="store_true", help="Include fuzzification, rules, and curves.")
    p_comp.add_argument("--no-clamp", action="store_true", help="Raise instead of clamping out-of-range inputs.")
    p_comp.add_argument("--strict", action="store_true", help="Fail on unknown or missing inputs.")
    p_comp.set_defaults(func=_cmd_compute)

    p_plot = sub.add_parser("plot", help="Plot membership functions and optional inference curves.")
    p_plot.add_argument("config", help="Path to YAML configuration file.")
    p_plot.add_argument("--out-dir", default="plots", help="Output directory for PNG files.")
    p_plot.add_argument("--inputs-only", action="store_true", help="Only plot input variables.")
    p_plot.add_argument("--inputs", help="Optional JSON inputs to also plot defuzzified outputs.")
    p_plot.add_argument("--set", action="append", help="Optional KEY=VALUE input overrides.")
    p_plot.set_defaults(func=_cmd_plot)

    p_fit = sub.add_parser("fit-csv", help="Auto-generate input memberships from a CSV via K-Means.")
    p_fit.add_argument("csv", help="Path to CSV dataset.")
    p_fit.add_argument("--out", help="Output YAML file path (prints to stdout if omitted).")
    p_fit.add_argument("--columns", help="Comma-separated list of numeric columns (default: all).")
    p_fit.add_argument("--terms", type=int, default=3, help="Number of linguistic terms/clusters per variable.")
    p_fit.add_argument("--term-names", help="Comma-separated custom term names (length must match --terms).")
    p_fit.add_argument("--mf", choices=["trapmf", "trimf"], default="trapmf", help="Membership function type.")
    p_fit.add_argument("--sep", default=None, help="CSV delimiter (auto-detected if omitted).")
    p_fit.add_argument("--plots-dir", default=None, help="Optional directory to save cluster histograms.")
    p_fit.add_argument("--name", default=None, help="Name for the generated fuzzy system.")
    p_fit.set_defaults(func=_cmd_fit_csv)

    p_ui = sub.add_parser("ui", help="Launch the interactive Fuzzy Studio Web UI.")
    p_ui.add_argument("--host", default="127.0.0.1", help="Bind host (default: 127.0.0.1).")
    p_ui.add_argument("--port", type=int, default=8000, help="Port number (default: 8000).")
    p_ui.add_argument("--config", default=None, help="Optional YAML config file to pre-load.")
    p_ui.add_argument("--no-browser", action="store_true", help="Do not auto-open the web browser.")
    p_ui.set_defaults(func=_cmd_ui)

    return parser


def main(argv: Optional[List[str]] = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    return int(args.func(args))


if __name__ == "__main__":
    raise SystemExit(main())
