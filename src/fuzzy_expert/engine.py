"""Core Mamdani FuzzySystem engine built on scikit-fuzzy."""

from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Dict, List, Mapping, Optional, Set, Union

import numpy as np
import skfuzzy as fuzz
from skfuzzy import control as ctrl

from fuzzy_expert.memberships import compute_membership
from fuzzy_expert.rules import (
    build_skfuzzy_rule,
    collect_referenced_inputs,
    evaluate_rule_ast,
    format_rule_expression,
)
from fuzzy_expert.schema import FuzzyConfig


@dataclass
class RuleActivation:
    """Firing strength and metadata of a single evaluated rule."""

    name: str
    strength: float
    expression: str
    then: Dict[str, str]

    def to_dict(self) -> Dict[str, Any]:
        return {
            "name": self.name,
            "strength": self.strength,
            "expression": self.expression,
            "then": dict(self.then),
        }


@dataclass
class OutputCurve:
    """Detailed membership and defuzzification curve for an output variable."""

    name: str
    universe: List[float]
    terms: Dict[str, List[float]]
    aggregated: List[float]
    crisp: float
    fired: bool
    defuzzify_method: str

    def to_dict(self) -> Dict[str, Any]:
        return {
            "name": self.name,
            "universe": self.universe,
            "terms": self.terms,
            "aggregated": self.aggregated,
            "crisp": self.crisp,
            "fired": self.fired,
            "defuzzify_method": self.defuzzify_method,
        }


@dataclass
class DetailedInferenceResult:
    """Full diagnostic trace of a single fuzzy inference pass."""

    inputs: Dict[str, float]
    outputs: Dict[str, float]
    fuzzified_inputs: Dict[str, Dict[str, float]]
    rule_activations: List[RuleActivation]
    output_curves: Dict[str, OutputCurve]
    warnings: List[str] = field(default_factory=list)

    def to_dict(self) -> Dict[str, Any]:
        return {
            "inputs": dict(self.inputs),
            "outputs": dict(self.outputs),
            "fuzzified_inputs": {k: dict(v) for k, v in self.fuzzified_inputs.items()},
            "rule_activations": [r.to_dict() for r in self.rule_activations],
            "output_curves": {k: v.to_dict() for k, v in self.output_curves.items()},
            "warnings": list(self.warnings),
        }


class FuzzySystem:
    """General-purpose Mamdani Fuzzy Expert System backed by scikit-fuzzy.

    Instantiate from a unified YAML file path, a YAML string, a dictionary,
    or a `FuzzyConfig` instance.
    """

    def __init__(self, config: Union[str, Path, Dict[str, Any], FuzzyConfig]):
        if isinstance(config, FuzzyConfig):
            self.config = config
        elif isinstance(config, (str, Path)):
            self.config = FuzzyConfig.from_yaml(config)
        elif isinstance(config, dict):
            self.config = FuzzyConfig.from_dict(config)
        else:
            raise TypeError(
                f"Expected path, dict, or FuzzyConfig; got {type(config).__name__}."
            )

        self.config.validate_or_raise()

        self.antecedents: Dict[str, ctrl.Antecedent] = {}
        self.consequents: Dict[str, ctrl.Consequent] = {}
        self.skfuzzy_rules: List[ctrl.Rule] = []
        self.used_inputs: Set[str] = set()
        self.control_system: ctrl.ControlSystem

        self._build_skfuzzy_system()

    @classmethod
    def from_yaml(cls, path: Union[str, Path]) -> "FuzzySystem":
        return cls(FuzzyConfig.from_yaml(path))

    @classmethod
    def from_yaml_str(cls, text: str) -> "FuzzySystem":
        return cls(FuzzyConfig.from_yaml_str(text))

    @classmethod
    def from_dict(cls, data: Dict[str, Any]) -> "FuzzySystem":
        return cls(FuzzyConfig.from_dict(data))

    def _build_skfuzzy_system(self) -> None:
        in_res = self.config.settings.input_resolution
        out_res = self.config.settings.output_resolution
        default_defuzz = self.config.settings.default_defuzzify_method

        for var in self.config.inputs:
            universe = np.linspace(var.range[0], var.range[1], in_res)
            ant = ctrl.Antecedent(universe, label=var.name)
            for term in var.terms:
                ant[term.name] = compute_membership(universe, term.fn, term.params)
            self.antecedents[var.name] = ant

        for var in self.config.outputs:
            universe = np.linspace(var.range[0], var.range[1], out_res)
            method = var.defuzzify_method or default_defuzz
            cons = ctrl.Consequent(universe, label=var.name, defuzzify_method=method)
            for term in var.terms:
                cons[term.name] = compute_membership(universe, term.fn, term.params)
            self.consequents[var.name] = cons

        self.used_inputs = set()
        self.skfuzzy_rules = []
        for rule in self.config.rules:
            self.used_inputs.update(collect_referenced_inputs(rule.when))
            sk_rule = build_skfuzzy_rule(
                name=rule.name,
                when_ast=rule.when,
                then_map=rule.then,
                antecedents=self.antecedents,
                consequents=self.consequents,
            )
            self.skfuzzy_rules.append(sk_rule)

        self.control_system = ctrl.ControlSystem(self.skfuzzy_rules)

    def _prepare_inputs(
        self,
        raw_inputs: Mapping[str, float],
        clamp: bool = True,
        strict: bool = False,
    ) -> tuple[Dict[str, float], List[str]]:
        prepared: Dict[str, float] = {}
        warnings: List[str] = []

        known_names = {v.name for v in self.config.inputs}
        for key in raw_inputs:
            if key not in known_names:
                msg = f"Ignoring unknown input variable '{key}'."
                if strict:
                    raise KeyError(msg)
                warnings.append(msg)

        for var in self.config.inputs:
            lo, hi = var.range
            if var.name not in raw_inputs or raw_inputs[var.name] is None:
                if strict and var.name in self.used_inputs:
                    raise KeyError(f"Missing required input variable '{var.name}'.")
                default_val = 0.0 if lo <= 0.0 <= hi else lo
                prepared[var.name] = float(default_val)
                if var.name in self.used_inputs:
                    warnings.append(
                        f"Input '{var.name}' not provided; defaulting to {default_val}."
                    )
                continue

            val = float(raw_inputs[var.name])
            if val < lo or val > hi:
                if strict or not clamp:
                    raise ValueError(
                        f"Input '{var.name}'={val} is outside universe range [{lo}, {hi}]."
                    )
                clamped = min(max(val, lo), hi)
                warnings.append(
                    f"Input '{var.name}'={val} clamped to universe range [{lo}, {hi}] -> {clamped}."
                )
                val = clamped
            prepared[var.name] = val

        return prepared, warnings

    def _default_output_value(self, out_name: str) -> float:
        var = next(v for v in self.config.outputs if v.name == out_name)
        if var.default_value is not None:
            return float(var.default_value)
        lo, hi = var.range
        return 0.0 if lo <= 0.0 <= hi else float(lo)

    def compute(
        self,
        inputs: Mapping[str, float],
        clamp: bool = True,
        strict: bool = False,
    ) -> Dict[str, float]:
        """Run Mamdani fuzzy inference and return crisp output values."""
        return self.compute_detailed(inputs, clamp=clamp, strict=strict).outputs

    def predict(
        self,
        inputs: Mapping[str, float],
        clamp: bool = True,
        strict: bool = False,
    ) -> Dict[str, float]:
        """Alias for `compute()` for ergonomic scikit-learn-style usage."""
        return self.compute(inputs, clamp=clamp, strict=strict)

    def compute_detailed(
        self,
        inputs: Mapping[str, float],
        clamp: bool = True,
        strict: bool = False,
    ) -> DetailedInferenceResult:
        """Run Mamdani fuzzy inference and return full trace including curves and rule strengths."""
        prepared, warnings = self._prepare_inputs(inputs, clamp=clamp, strict=strict)

        # 1. Fuzzify inputs using scikit-fuzzy's interp_membership on each Antecedent universe
        fuzzified_inputs: Dict[str, Dict[str, float]] = {}
        for var_name, ant in self.antecedents.items():
            val = prepared[var_name]
            fuzzified_inputs[var_name] = {
                term_name: float(fuzz.interp_membership(ant.universe, term.mf, val))
                for term_name, term in ant.terms.items()
            }

        # 2. Evaluate firing strength of every rule
        rule_activations: List[RuleActivation] = []
        aggregated_mfs: Dict[str, np.ndarray] = {
            name: np.zeros_like(cons.universe, dtype=float)
            for name, cons in self.consequents.items()
        }

        for rule in self.config.rules:
            strength = evaluate_rule_ast(rule.when, fuzzified_inputs)
            rule_activations.append(
                RuleActivation(
                    name=rule.name,
                    strength=float(strength),
                    expression=format_rule_expression(rule.when),
                    then=dict(rule.then),
                )
            )
            if strength > 0.0:
                for out_name, out_term in rule.then.items():
                    term_mf = self.consequents[out_name][out_term].mf
                    clipped = np.fmin(strength, term_mf)
                    aggregated_mfs[out_name] = np.fmax(aggregated_mfs[out_name], clipped)

        # 3. Run skfuzzy ControlSystemSimulation when all outputs have non-zero activation;
        #    for outputs with zero firing area, gracefully use fallback default without crashing.
        all_fired = all(float(np.max(agg)) > 0.0 for agg in aggregated_mfs.values())
        sim_outputs: Optional[Dict[str, float]] = None
        if all_fired:
            sim = ctrl.ControlSystemSimulation(self.control_system)
            for var_name in self.used_inputs:
                sim.input[var_name] = prepared[var_name]
            try:
                sim.compute()
                sim_outputs = {k: float(v) for k, v in sim.output.items()}
            except ValueError:
                sim_outputs = None

        outputs: Dict[str, float] = {}
        output_curves: Dict[str, OutputCurve] = {}
        for out_name, cons in self.consequents.items():
            agg = aggregated_mfs[out_name]
            fired = float(np.max(agg)) > 0.0
            if not fired:
                crisp = self._default_output_value(out_name)
                warnings.append(
                    f"No rules fired for output '{out_name}'; returning default value {crisp}."
                )
            elif sim_outputs is not None and out_name in sim_outputs:
                crisp = sim_outputs[out_name]
            else:
                crisp = float(fuzz.defuzz(cons.universe, agg, cons.defuzzify_method))

            outputs[out_name] = float(crisp)
            output_curves[out_name] = OutputCurve(
                name=out_name,
                universe=[float(x) for x in cons.universe],
                terms={
                    t_name: [float(y) for y in t_obj.mf]
                    for t_name, t_obj in cons.terms.items()
                },
                aggregated=[float(y) for y in agg],
                crisp=float(crisp),
                fired=fired,
                defuzzify_method=cons.defuzzify_method,
            )

        return DetailedInferenceResult(
            inputs=prepared,
            outputs=outputs,
            fuzzified_inputs=fuzzified_inputs,
            rule_activations=rule_activations,
            output_curves=output_curves,
            warnings=warnings,
        )

    def get_input_curves(self) -> Dict[str, Dict[str, Any]]:
        """Return discretized membership curves for all inputs (useful for plotting & UI)."""
        result: Dict[str, Dict[str, Any]] = {}
        for var in self.config.inputs:
            ant = self.antecedents[var.name]
            result[var.name] = {
                "name": var.name,
                "range": [var.range[0], var.range[1]],
                "unit": var.unit,
                "universe": [float(x) for x in ant.universe],
                "terms": {
                    t_name: [float(y) for y in t_obj.mf]
                    for t_name, t_obj in ant.terms.items()
                },
            }
        return result

    def to_yaml(self) -> str:
        """Serialize the current system configuration to a unified YAML string."""
        return self.config.to_yaml()

    def save_yaml(self, path: Union[str, Path]) -> None:
        """Write the current system configuration to a unified YAML file."""
        Path(path).write_text(self.to_yaml(), encoding="utf-8")


def load_model(path: Union[str, Path]) -> FuzzySystem:
    """Load an exported fuzzy model YAML file into a ready-to-run FuzzySystem."""
    return FuzzySystem.from_yaml(path)
