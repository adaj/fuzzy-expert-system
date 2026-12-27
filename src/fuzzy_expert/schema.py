"""Typed configuration schema and validation for unified fuzzy YAML files."""

from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple, Union

import yaml

from fuzzy_expert.rules import (
    normalize_rule_ast,
    parse_legacy_antecedents,
    parse_rule_expression,
    validate_rule_ast,
)

SUPPORTED_MFS = ("trimf", "trapmf", "gaussmf", "gbellmf", "smf", "zmf")
SUPPORTED_DEFUZZ_METHODS = ("centroid", "bisector", "mom", "som", "lom")

MF_PARAM_COUNTS: Dict[str, int] = {
    "trimf": 3,
    "trapmf": 4,
    "gaussmf": 2,
    "gbellmf": 3,
    "smf": 2,
    "zmf": 2,
}


class ConfigValidationError(ValueError):
    """Raised when a fuzzy system configuration is invalid."""

    def __init__(self, errors: List[str]):
        self.errors = list(errors)
        joined = "\n  - ".join(self.errors)
        super().__init__(f"Invalid fuzzy configuration:\n  - {joined}")


def _extract_params(term_dict: Dict[str, Any], fn: str) -> List[float]:
    """Normalize parameter representations into a list of floats."""
    if "params" in term_dict and term_dict["params"] is not None:
        raw = term_dict["params"]
        if isinstance(raw, dict):
            if fn == "gaussmf":
                return [float(raw["mean"]), float(raw["sigma"])]
            if fn == "gbellmf":
                return [float(raw["a"]), float(raw["b"]), float(raw["c"])]
            if fn in ("smf", "zmf"):
                return [float(raw["a"]), float(raw["b"])]
            raise ValueError(f"Unsupported dict params for '{fn}': {raw}")
        return [float(v) for v in raw]

    # Legacy / skfuzzy-style named keys
    if fn == "trimf" and "abc" in term_dict:
        return [float(v) for v in term_dict["abc"]]
    if fn == "trapmf" and "abcd" in term_dict:
        return [float(v) for v in term_dict["abcd"]]
    if fn == "gaussmf" and "mean" in term_dict and "sigma" in term_dict:
        return [float(term_dict["mean"]), float(term_dict["sigma"])]
    if fn == "gbellmf" and all(k in term_dict for k in ("a", "b", "c")):
        return [float(term_dict["a"]), float(term_dict["b"]), float(term_dict["c"])]
    if fn in ("smf", "zmf") and "a" in term_dict and "b" in term_dict:
        return [float(term_dict["a"]), float(term_dict["b"])]

    raise ValueError(f"Missing parameters for term '{term_dict.get('name')}' with fn='{fn}'.")


@dataclass
class SettingsConfig:
    """Engine-level numerical settings."""

    input_resolution: int = 101
    output_resolution: int = 101
    default_defuzzify_method: str = "centroid"

    @classmethod
    def from_dict(cls, data: Optional[Dict[str, Any]]) -> "SettingsConfig":
        data = data or {}
        return cls(
            input_resolution=int(data.get("input_resolution", 101)),
            output_resolution=int(data.get("output_resolution", 101)),
            default_defuzzify_method=str(data.get("default_defuzzify_method", "centroid")),
        )

    def to_dict(self) -> Dict[str, Any]:
        return {
            "input_resolution": self.input_resolution,
            "output_resolution": self.output_resolution,
            "default_defuzzify_method": self.default_defuzzify_method,
        }


@dataclass
class TermConfig:
    """A single linguistic term and its membership function."""

    name: str
    fn: str
    params: List[float]

    @classmethod
    def from_dict(cls, data: Dict[str, Any]) -> "TermConfig":
        name = str(data["name"]).strip()
        fn = str(data["fn"]).strip()
        params = _extract_params(data, fn)
        return cls(name=name, fn=fn, params=params)

    def to_dict(self) -> Dict[str, Any]:
        return {
            "name": self.name,
            "fn": self.fn,
            "params": [round(float(p), 6) if isinstance(p, float) else p for p in self.params],
        }


@dataclass
class VariableConfig:
    """An input (antecedent) or output (consequent) fuzzy variable."""

    name: str
    range: Tuple[float, float]
    terms: List[TermConfig]
    defuzzify_method: Optional[str] = None
    default_value: Optional[float] = None
    unit: Optional[str] = None
    description: Optional[str] = None

    @classmethod
    def from_dict(cls, data: Dict[str, Any]) -> "VariableConfig":
        rng = data["range"]
        if not isinstance(rng, (list, tuple)) or len(rng) != 2:
            raise ValueError(f"Variable '{data.get('name')}' range must be [min, max].")
        terms = [TermConfig.from_dict(t) for t in data.get("terms", [])]
        return cls(
            name=str(data["name"]).strip(),
            range=(float(rng[0]), float(rng[1])),
            terms=terms,
            defuzzify_method=data.get("defuzzify_method"),
            default_value=(
                float(data["default_value"]) if data.get("default_value") is not None else None
            ),
            unit=data.get("unit"),
            description=data.get("description"),
        )

    def to_dict(self, is_output: bool = False) -> Dict[str, Any]:
        d: Dict[str, Any] = {
            "name": self.name,
            "range": [self.range[0], self.range[1]],
        }
        if self.unit:
            d["unit"] = self.unit
        if self.description:
            d["description"] = self.description
        if is_output and self.defuzzify_method:
            d["defuzzify_method"] = self.defuzzify_method
        if is_output and self.default_value is not None:
            d["default_value"] = self.default_value
        d["terms"] = [t.to_dict() for t in self.terms]
        return d


@dataclass
class RuleConfig:
    """A single IF-THEN fuzzy rule backed by a canonical AST."""

    name: str
    when: Dict[str, Any]
    then: Dict[str, str]
    description: Optional[str] = None

    @classmethod
    def from_dict(cls, data: Dict[str, Any], index: int = 0) -> "RuleConfig":
        name = str(data.get("name") or f"rule_{index + 1}").strip()

        raw_when = data.get("when")
        if raw_when is None and "antecedents" in data:
            ast = parse_legacy_antecedents(data["antecedents"])
        elif isinstance(raw_when, str):
            ast = parse_rule_expression(raw_when)
        elif isinstance(raw_when, dict):
            ast = normalize_rule_ast(raw_when)
        else:
            raise ValueError(f"Rule '{name}' must define 'when' (AST dict or expression string).")

        raw_then = data.get("then")
        if raw_then is None:
            raw_then = data.get("consequent")
        if not isinstance(raw_then, dict) or not raw_then:
            raise ValueError(f"Rule '{name}' must define a non-empty 'then' mapping.")

        then = {str(k).strip(): str(v).strip() for k, v in raw_then.items()}
        return cls(name=name, when=ast, then=then, description=data.get("description"))

    def to_dict(self) -> Dict[str, Any]:
        d: Dict[str, Any] = {"name": self.name}
        if self.description:
            d["description"] = self.description
        d["when"] = self.when
        d["then"] = dict(self.then)
        return d


@dataclass
class FuzzyConfig:
    """Complete unified configuration of a Fuzzy Expert System."""

    name: str = "Untitled Fuzzy System"
    description: str = ""
    settings: SettingsConfig = field(default_factory=SettingsConfig)
    inputs: List[VariableConfig] = field(default_factory=list)
    outputs: List[VariableConfig] = field(default_factory=list)
    rules: List[RuleConfig] = field(default_factory=list)

    @classmethod
    def from_dict(cls, data: Dict[str, Any]) -> "FuzzyConfig":
        if not isinstance(data, dict):
            raise ConfigValidationError(["Top-level YAML document must be a mapping."])

        errors: List[str] = []
        settings = SettingsConfig.from_dict(data.get("settings"))

        inputs: List[VariableConfig] = []
        for idx, raw_in in enumerate(data.get("inputs") or []):
            try:
                inputs.append(VariableConfig.from_dict(raw_in))
            except Exception as exc:
                errors.append(f"inputs[{idx}]: {exc}")

        outputs: List[VariableConfig] = []
        for idx, raw_out in enumerate(data.get("outputs") or []):
            try:
                outputs.append(VariableConfig.from_dict(raw_out))
            except Exception as exc:
                errors.append(f"outputs[{idx}]: {exc}")

        rules: List[RuleConfig] = []
        for idx, raw_rule in enumerate(data.get("rules") or []):
            try:
                rules.append(RuleConfig.from_dict(raw_rule, index=idx))
            except Exception as exc:
                errors.append(f"rules[{idx}]: {exc}")

        if errors:
            raise ConfigValidationError(errors)

        cfg = cls(
            name=str(data.get("name", "Untitled Fuzzy System")),
            description=str(data.get("description", "")),
            settings=settings,
            inputs=inputs,
            outputs=outputs,
            rules=rules,
        )
        return cfg

    @classmethod
    def from_yaml(cls, path: Union[str, Path]) -> "FuzzyConfig":
        with open(path, "r", encoding="utf-8") as f:
            data = yaml.safe_load(f)
        return cls.from_dict(data)

    @classmethod
    def from_yaml_str(cls, text: str) -> "FuzzyConfig":
        data = yaml.safe_load(text)
        return cls.from_dict(data)

    def to_dict(self) -> Dict[str, Any]:
        return {
            "name": self.name,
            "description": self.description,
            "settings": self.settings.to_dict(),
            "inputs": [v.to_dict(is_output=False) for v in self.inputs],
            "outputs": [v.to_dict(is_output=True) for v in self.outputs],
            "rules": [r.to_dict() for r in self.rules],
        }

    def to_yaml(self) -> str:
        return yaml.safe_dump(self.to_dict(), sort_keys=False, allow_unicode=True)

    def validate(self) -> List[str]:
        """Validate the configuration and return a list of human-readable errors."""
        errors: List[str] = []

        if self.settings.input_resolution < 2:
            errors.append("settings.input_resolution must be >= 2.")
        if self.settings.output_resolution < 2:
            errors.append("settings.output_resolution must be >= 2.")
        if self.settings.default_defuzzify_method not in SUPPORTED_DEFUZZ_METHODS:
            errors.append(
                f"settings.default_defuzzify_method '{self.settings.default_defuzzify_method}' "
                f"must be one of {SUPPORTED_DEFUZZ_METHODS}."
            )

        if not self.inputs:
            errors.append("At least one input variable must be defined.")
        if not self.outputs:
            errors.append("At least one output variable must be defined.")
        if not self.rules:
            errors.append("At least one rule must be defined.")

        input_terms_map: Dict[str, set[str]] = {}
        for var in self.inputs:
            if not var.name:
                errors.append("Input variable name cannot be empty.")
                continue
            if var.name in input_terms_map:
                errors.append(f"Duplicate input variable '{var.name}'.")
            errors.extend(_validate_variable(var, is_output=False))
            input_terms_map[var.name] = {t.name for t in var.terms}

        output_terms_map: Dict[str, set[str]] = {}
        for var in self.outputs:
            if not var.name:
                errors.append("Output variable name cannot be empty.")
                continue
            if var.name in output_terms_map:
                errors.append(f"Duplicate output variable '{var.name}'.")
            if var.name in input_terms_map:
                errors.append(f"Variable '{var.name}' cannot be both an input and an output.")
            errors.extend(_validate_variable(var, is_output=True))
            output_terms_map[var.name] = {t.name for t in var.terms}

        seen_rules: set[str] = set()
        for idx, rule in enumerate(self.rules):
            if rule.name in seen_rules:
                errors.append(f"Duplicate rule name '{rule.name}'.")
            seen_rules.add(rule.name)

            errors.extend(validate_rule_ast(rule.when, input_terms_map, path=f"rule '{rule.name}'"))
            for out_var, out_term in rule.then.items():
                if out_var not in output_terms_map:
                    errors.append(
                        f"Rule '{rule.name}' references unknown output variable '{out_var}'."
                    )
                elif out_term not in output_terms_map[out_var]:
                    errors.append(
                        f"Rule '{rule.name}' references unknown term '{out_term}' for output '{out_var}'."
                    )

        return errors

    def validate_or_raise(self) -> None:
        errors = self.validate()
        if errors:
            raise ConfigValidationError(errors)


def _validate_variable(var: VariableConfig, is_output: bool) -> List[str]:
    errors: List[str] = []
    kind = "output" if is_output else "input"
    lo, hi = var.range
    if lo >= hi:
        errors.append(f"{kind} '{var.name}': range min ({lo}) must be < max ({hi}).")

    if is_output and var.defuzzify_method is not None:
        if var.defuzzify_method not in SUPPORTED_DEFUZZ_METHODS:
            errors.append(
                f"output '{var.name}': defuzzify_method '{var.defuzzify_method}' "
                f"must be one of {SUPPORTED_DEFUZZ_METHODS}."
            )

    if not var.terms:
        errors.append(f"{kind} '{var.name}': must define at least one linguistic term.")

    seen_terms: set[str] = set()
    for term in var.terms:
        if not term.name:
            errors.append(f"{kind} '{var.name}': term name cannot be empty.")
        if term.name in seen_terms:
            errors.append(f"{kind} '{var.name}': duplicate term '{term.name}'.")
        seen_terms.add(term.name)
        errors.extend(_validate_term(var.name, term))

    return errors


def _validate_term(var_name: str, term: TermConfig) -> List[str]:
    errors: List[str] = []
    if term.fn not in SUPPORTED_MFS:
        errors.append(
            f"Variable '{var_name}', term '{term.name}': unsupported fn '{term.fn}'. "
            f"Supported: {SUPPORTED_MFS}."
        )
        return errors

    expected = MF_PARAM_COUNTS[term.fn]
    if len(term.params) != expected:
        errors.append(
            f"Variable '{var_name}', term '{term.name}': fn '{term.fn}' requires "
            f"{expected} params, got {len(term.params)}."
        )
        return errors

    p = term.params
    if term.fn == "trimf" and not (p[0] <= p[1] <= p[2]):
        errors.append(f"Variable '{var_name}', term '{term.name}': trimf requires a <= b <= c, got {p}.")
    elif term.fn == "trapmf" and not (p[0] <= p[1] <= p[2] <= p[3]):
        errors.append(
            f"Variable '{var_name}', term '{term.name}': trapmf requires a <= b <= c <= d, got {p}."
        )
    elif term.fn == "gaussmf" and p[1] <= 0:
        errors.append(f"Variable '{var_name}', term '{term.name}': gaussmf requires sigma > 0, got {p}.")
    elif term.fn == "gbellmf" and p[0] <= 0:
        errors.append(f"Variable '{var_name}', term '{term.name}': gbellmf requires a > 0, got {p}.")
    elif term.fn in ("smf", "zmf") and not (p[0] <= p[1]):
        errors.append(
            f"Variable '{var_name}', term '{term.name}': {term.fn} requires a <= b, got {p}."
        )

    return errors
