"""General-purpose Mamdani Fuzzy Expert System powered by scikit-fuzzy."""

from __future__ import annotations

from fuzzy_expert.engine import DetailedInferenceResult, FuzzySystem
from fuzzy_expert.fitting import fit_memberships_from_csv, fit_memberships_from_dataframe
from fuzzy_expert.rules import format_rule_expression, parse_rule_expression
from fuzzy_expert.schema import (
    SUPPORTED_DEFUZZ_METHODS,
    SUPPORTED_MFS,
    ConfigValidationError,
    FuzzyConfig,
    RuleConfig,
    SettingsConfig,
    TermConfig,
    VariableConfig,
)

__all__ = [
    "ConfigValidationError",
    "DetailedInferenceResult",
    "FuzzyConfig",
    "FuzzySystem",
    "RuleConfig",
    "SettingsConfig",
    "SUPPORTED_DEFUZZ_METHODS",
    "SUPPORTED_MFS",
    "TermConfig",
    "VariableConfig",
    "fit_memberships_from_csv",
    "fit_memberships_from_dataframe",
    "format_rule_expression",
    "parse_rule_expression",
]

__version__ = "1.0.0"
