"""Rule AST, string expression parser/formatter, and scikit-fuzzy compiler."""

from __future__ import annotations

import functools
import operator
import re
from typing import Any, Dict, List, Mapping, Sequence, Set, Tuple

from skfuzzy import control as ctrl

# Canonical AST node shapes:
#   {"var": "service", "term": "good"}
#   {"not": <node>}
#   {"all": [<node>, ...]}   # AND
#   {"any": [<node>, ...]}   # OR

_TOKEN_RE = re.compile(
    r"""
    (?P<LPAREN>\() |
    (?P<RPAREN>\)) |
    (?P<NEQ>!=) |
    (?P<EQ>==) |
    (?P<IDENT>[A-Za-z0-9_.\-]+) |
    (?P<WS>\s+)
    """,
    re.VERBOSE,
)

_KEYWORDS = {"and", "or", "not", "is"}


class RuleSyntaxError(ValueError):
    """Raised when a string rule expression cannot be parsed."""


def _tokenize(expr: str) -> List[Tuple[str, str, int]]:
    tokens: List[Tuple[str, str, int]] = []
    pos = 0
    while pos < len(expr):
        match = _TOKEN_RE.match(expr, pos)
        if not match:
            raise RuleSyntaxError(
                f"Unexpected character '{expr[pos]}' at position {pos} in expression: {expr!r}"
            )
        kind = match.lastgroup
        text = match.group()
        if kind != "WS":
            if kind == "IDENT" and text.lower() in _KEYWORDS:
                tokens.append((text.upper(), text, pos))
            else:
                tokens.append((kind or "IDENT", text, pos))
        pos = match.end()
    return tokens


class _Parser:
    def __init__(self, tokens: List[Tuple[str, str, int]], expr: str):
        self.tokens = tokens
        self.expr = expr
        self.idx = 0

    def _peek(self) -> Tuple[str, str, int] | None:
        return self.tokens[self.idx] if self.idx < len(self.tokens) else None

    def _consume(self, expected_kind: str | None = None) -> Tuple[str, str, int]:
        tok = self._peek()
        if tok is None:
            raise RuleSyntaxError(
                f"Unexpected end of expression (expected {expected_kind or 'token'}) in: {self.expr!r}"
            )
        if expected_kind is not None and tok[0] != expected_kind:
            raise RuleSyntaxError(
                f"Expected {expected_kind} but found '{tok[1]}' at position {tok[2]} in: {self.expr!r}"
            )
        self.idx += 1
        return tok

    def parse(self) -> Dict[str, Any]:
        if not self.tokens:
            raise RuleSyntaxError("Rule expression cannot be empty.")
        node = self._parse_or()
        if self._peek() is not None:
            tok = self._peek()
            assert tok is not None
            raise RuleSyntaxError(
                f"Unexpected trailing token '{tok[1]}' at position {tok[2]} in: {self.expr!r}"
            )
        return node

    def _parse_or(self) -> Dict[str, Any]:
        items = [self._parse_and()]
        while self._peek() is not None and self._peek()[0] == "OR":  # type: ignore[index]
            self._consume("OR")
            items.append(self._parse_and())
        return items[0] if len(items) == 1 else {"any": items}

    def _parse_and(self) -> Dict[str, Any]:
        items = [self._parse_not()]
        while self._peek() is not None and self._peek()[0] == "AND":  # type: ignore[index]
            self._consume("AND")
            items.append(self._parse_not())
        return items[0] if len(items) == 1 else {"all": items}

    def _parse_not(self) -> Dict[str, Any]:
        if self._peek() is not None and self._peek()[0] == "NOT":  # type: ignore[index]
            self._consume("NOT")
            return {"not": self._parse_not()}
        return self._parse_atom()

    def _parse_atom(self) -> Dict[str, Any]:
        tok = self._peek()
        if tok is None:
            raise RuleSyntaxError(f"Expected condition in expression: {self.expr!r}")

        if tok[0] == "LPAREN":
            self._consume("LPAREN")
            node = self._parse_or()
            self._consume("RPAREN")
            return node

        var_tok = self._consume("IDENT")
        op_tok = self._peek()
        if op_tok is None or op_tok[0] not in ("IS", "EQ", "NEQ"):
            raise RuleSyntaxError(
                f"Expected 'is', '==', or '!=' after '{var_tok[1]}' in: {self.expr!r}"
            )
        self._consume()

        negated = op_tok[0] == "NEQ"
        if op_tok[0] == "IS" and self._peek() is not None and self._peek()[0] == "NOT":  # type: ignore[index]
            self._consume("NOT")
            negated = True

        term_tok = self._consume("IDENT")
        leaf: Dict[str, Any] = {"var": var_tok[1], "term": term_tok[1]}
        return {"not": leaf} if negated else leaf


def parse_rule_expression(expr: str) -> Dict[str, Any]:
    """Parse a human-readable boolean fuzzy rule expression into canonical AST."""
    tokens = _tokenize(expr.strip())
    return _Parser(tokens, expr).parse()


def normalize_rule_ast(node: Any) -> Dict[str, Any]:
    """Validate and normalize a structured AST dict (supporting 'and'/'or' aliases)."""
    if isinstance(node, str):
        return parse_rule_expression(node)
    if not isinstance(node, dict):
        raise ValueError(f"Rule AST node must be a dict or string, got {type(node).__name__}.")

    if "var" in node and "term" in node:
        return {"var": str(node["var"]).strip(), "term": str(node["term"]).strip()}

    if "not" in node:
        return {"not": normalize_rule_ast(node["not"])}

    if "all" in node or "and" in node:
        raw_children = node.get("all", node.get("and"))
        if not isinstance(raw_children, list) or not raw_children:
            raise ValueError("'all'/'and' node must contain a non-empty list of child nodes.")
        children = [normalize_rule_ast(c) for c in raw_children]
        return children[0] if len(children) == 1 else {"all": children}

    if "any" in node or "or" in node:
        raw_children = node.get("any", node.get("or"))
        if not isinstance(raw_children, list) or not raw_children:
            raise ValueError("'any'/'or' node must contain a non-empty list of child nodes.")
        children = [normalize_rule_ast(c) for c in raw_children]
        return children[0] if len(children) == 1 else {"any": children}

    raise ValueError(
        f"Unrecognized rule AST node keys {list(node.keys())}. "
        "Expected one of: {'var', 'term'}, {'all'}, {'any'}, {'not'}."
    )


def parse_legacy_antecedents(antecedents: Dict[str, Sequence[str]]) -> Dict[str, Any]:
    """Convert simple {var: [term1, 'not term2', ...]} mapping into canonical AST.

    Positive terms within the same variable are OR'd; negations ('not X') and
    different variables are AND'd.
    """
    if not isinstance(antecedents, dict) or not antecedents:
        raise ValueError("Legacy 'antecedents' must be a non-empty mapping.")

    clauses: List[Dict[str, Any]] = []
    for var_name, values in antecedents.items():
        if isinstance(values, str):
            values = [values]
        positives: List[Dict[str, Any]] = []
        for raw_val in values:
            val = str(raw_val).strip()
            if val.lower().startswith("not "):
                clauses.append({"not": {"var": var_name, "term": val[4:].strip()}})
            else:
                positives.append({"var": var_name, "term": val})
        if len(positives) == 1:
            clauses.append(positives[0])
        elif len(positives) > 1:
            clauses.append({"any": positives})

    if not clauses:
        raise ValueError("Legacy 'antecedents' produced no conditions.")
    return clauses[0] if len(clauses) == 1 else {"all": clauses}


def format_rule_expression(node: Dict[str, Any], _parent_op: str | None = None) -> str:
    """Render a canonical rule AST back into a readable boolean string."""
    if "var" in node and "term" in node:
        return f"{node['var']} is {node['term']}"

    if "not" in node:
        child = node["not"]
        if "var" in child and "term" in child:
            return f"{child['var']} is not {child['term']}"
        return f"not ({format_rule_expression(child, 'not')})"

    if "all" in node:
        inner = " and ".join(format_rule_expression(c, "all") for c in node["all"])
        return f"({inner})" if _parent_op == "not" else inner

    if "any" in node:
        inner = " or ".join(format_rule_expression(c, "any") for c in node["any"])
        return f"({inner})" if _parent_op in ("all", "not") else inner

    raise ValueError(f"Invalid AST node: {node}")


def collect_referenced_inputs(node: Dict[str, Any]) -> Set[str]:
    """Return all input variable names referenced anywhere in the AST."""
    if "var" in node:
        return {node["var"]}
    if "not" in node:
        return collect_referenced_inputs(node["not"])
    if "all" in node:
        out: Set[str] = set()
        for child in node["all"]:
            out.update(collect_referenced_inputs(child))
        return out
    if "any" in node:
        out = set()
        for child in node["any"]:
            out.update(collect_referenced_inputs(child))
        return out
    return set()


def validate_rule_ast(
    node: Dict[str, Any],
    input_terms_map: Mapping[str, Set[str]],
    path: str = "rule",
) -> List[str]:
    """Validate an AST against available input variables and terms."""
    errors: List[str] = []
    if not isinstance(node, dict):
        return [f"{path}: AST node must be a dict."]

    if "var" in node and "term" in node:
        var_name = node["var"]
        term_name = node["term"]
        if var_name not in input_terms_map:
            errors.append(f"{path}: unknown input variable '{var_name}'.")
        elif term_name not in input_terms_map[var_name]:
            errors.append(
                f"{path}: unknown term '{term_name}' for input variable '{var_name}'."
            )
        return errors

    if "not" in node:
        return validate_rule_ast(node["not"], input_terms_map, path=f"{path}.not")

    if "all" in node:
        children = node["all"]
        if not isinstance(children, list) or not children:
            return [f"{path}: 'all' must be a non-empty list."]
        for i, child in enumerate(children):
            errors.extend(validate_rule_ast(child, input_terms_map, path=f"{path}.all[{i}]"))
        return errors

    if "any" in node:
        children = node["any"]
        if not isinstance(children, list) or not children:
            return [f"{path}: 'any' must be a non-empty list."]
        for i, child in enumerate(children):
            errors.extend(validate_rule_ast(child, input_terms_map, path=f"{path}.any[{i}]"))
        return errors

    return [f"{path}: unrecognized AST node {node}."]


def build_skfuzzy_antecedent(
    node: Dict[str, Any],
    antecedents: Mapping[str, ctrl.Antecedent],
) -> Any:
    """Compile canonical AST into a scikit-fuzzy Antecedent/Term expression."""
    if "var" in node and "term" in node:
        return antecedents[node["var"]][node["term"]]
    if "not" in node:
        return ~build_skfuzzy_antecedent(node["not"], antecedents)
    if "all" in node:
        terms = [build_skfuzzy_antecedent(c, antecedents) for c in node["all"]]
        return functools.reduce(operator.and_, terms)
    if "any" in node:
        terms = [build_skfuzzy_antecedent(c, antecedents) for c in node["any"]]
        return functools.reduce(operator.or_, terms)
    raise ValueError(f"Cannot compile AST node to skfuzzy: {node}")


def build_skfuzzy_rule(
    name: str,
    when_ast: Dict[str, Any],
    then_map: Mapping[str, str],
    antecedents: Mapping[str, ctrl.Antecedent],
    consequents: Mapping[str, ctrl.Consequent],
) -> ctrl.Rule:
    """Compile a RuleConfig into a scikit-fuzzy ctrl.Rule supporting 1+ consequents."""
    ant_expr = build_skfuzzy_antecedent(when_ast, antecedents)
    cons_terms = [consequents[out_name][term_name] for out_name, term_name in then_map.items()]
    consequent_arg = cons_terms[0] if len(cons_terms) == 1 else cons_terms
    return ctrl.Rule(antecedent=ant_expr, consequent=consequent_arg, label=name)


def evaluate_rule_ast(
    node: Dict[str, Any],
    fuzzified_inputs: Mapping[str, Mapping[str, float]],
) -> float:
    """Evaluate Mamdani firing strength (min for AND, max for OR, 1-x for NOT)."""
    if "var" in node and "term" in node:
        return float(fuzzified_inputs[node["var"]][node["term"]])
    if "not" in node:
        return 1.0 - evaluate_rule_ast(node["not"], fuzzified_inputs)
    if "all" in node:
        return min(evaluate_rule_ast(c, fuzzified_inputs) for c in node["all"])
    if "any" in node:
        return max(evaluate_rule_ast(c, fuzzified_inputs) for c in node["any"])
    raise ValueError(f"Cannot evaluate AST node: {node}")
