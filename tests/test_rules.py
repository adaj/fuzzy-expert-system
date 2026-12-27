"""Tests for rule AST normalization, string DSL parser, and formatting."""

from __future__ import annotations

import pytest

from fuzzy_expert.rules import (
    RuleSyntaxError,
    evaluate_rule_ast,
    format_rule_expression,
    normalize_rule_ast,
    parse_legacy_antecedents,
    parse_rule_expression,
    validate_rule_ast,
)


def test_parse_expression_precedence_and_roundtrip():
    expr = "(food is good or service is good) and not (price is high) and speed is not slow"
    ast = parse_rule_expression(expr)
    assert ast == {
        "all": [
            {"any": [{"var": "food", "term": "good"}, {"var": "service", "term": "good"}]},
            {"not": {"var": "price", "term": "high"}},
            {"not": {"var": "speed", "term": "slow"}},
        ]
    }
    formatted = format_rule_expression(ast)
    assert parse_rule_expression(formatted) == ast


def test_parse_expression_operators_and_case_insensitivity():
    ast = parse_rule_expression("A == high AND B != low OR NOT C IS medium")
    assert ast == {
        "any": [
            {"all": [{"var": "A", "term": "high"}, {"not": {"var": "B", "term": "low"}}]},
            {"not": {"var": "C", "term": "medium"}},
        ]
    }


def test_parse_expression_errors():
    with pytest.raises(RuleSyntaxError):
        parse_rule_expression("")
    with pytest.raises(RuleSyntaxError):
        parse_rule_expression("temp high")
    with pytest.raises(RuleSyntaxError):
        parse_rule_expression("(temp is high")
    with pytest.raises(RuleSyntaxError):
        parse_rule_expression("temp is high @ bad")


def test_normalize_aliases():
    ast = normalize_rule_ast({"and": [{"or": [{"var": "x", "term": "low"}, {"var": "y", "term": "high"}]}]})
    assert ast == {"any": [{"var": "x", "term": "low"}, {"var": "y", "term": "high"}]}


def test_legacy_antecedents_conversion():
    ast = parse_legacy_antecedents({"TSIM": ["medium", "high", "not low"], "TACC": ["low"]})
    assert ast == {
        "all": [
            {"not": {"var": "TSIM", "term": "low"}},
            {"any": [{"var": "TSIM", "term": "medium"}, {"var": "TSIM", "term": "high"}]},
            {"var": "TACC", "term": "low"},
        ]
    }


def test_evaluate_and_validate_ast():
    ast = parse_rule_expression("(a is high or b is high) and not (c is low)")
    fuzzified = {
        "a": {"high": 0.2},
        "b": {"high": 0.8},
        "c": {"low": 0.3},
    }
    # max(0.2, 0.8) = 0.8; 1 - 0.3 = 0.7 -> min(0.8, 0.7) = 0.7
    assert evaluate_rule_ast(ast, fuzzified) == pytest.approx(0.7)

    errors = validate_rule_ast(ast, {"a": {"high"}, "b": {"high"}, "c": {"low"}})
    assert errors == []

    bad_errors = validate_rule_ast(ast, {"a": {"high"}, "b": {"low"}})
    assert len(bad_errors) == 2
