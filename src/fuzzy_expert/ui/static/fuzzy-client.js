/* ============================================================================
   FuzzyClient — Pure JavaScript Mamdani Fuzzy Inference Engine
   Provides full client-side parity with scikit-fuzzy for static hosting
   (e.g., GitHub Pages) when no FastAPI backend is running.
   Works both in the browser (window.FuzzyClient) and Node.js (module.exports).
   ============================================================================ */

(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.FuzzyClient = factory();
  }
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const SUPPORTED_MFS = ["trimf", "trapmf", "gaussmf", "gbellmf", "smf", "zmf"];
  const SUPPORTED_DEFUZZ = ["centroid", "bisector", "mom", "som", "lom"];
  const MF_PARAM_COUNTS = {
    trimf: 3,
    trapmf: 4,
    gaussmf: 2,
    gbellmf: 3,
    smf: 2,
    zmf: 2,
  };

  // --------------------------------------------------------------------------
  // Numerical & Membership Functions (matching scikit-fuzzy 0.5.0)
  // --------------------------------------------------------------------------

  function linspace(lo, hi, n) {
    const out = new Array(n);
    if (n <= 1) {
      out[0] = lo;
      return out;
    }
    const step = (hi - lo) / (n - 1);
    for (let i = 0; i < n; i++) {
      out[i] = i === n - 1 ? hi : lo + step * i;
    }
    return out;
  }

  function evalMfScalar(x, fn, p) {
    if (fn === "trimf") {
      const [a, b, c] = p;
      if (x === b) return 1.0;
      if (x > a && x < b) return (x - a) / (b - a);
      if (x > b && x < c) return (c - x) / (c - b);
      return 0.0;
    }
    if (fn === "trapmf") {
      const [a, b, c, d] = p;
      if (x >= b && x <= c) return 1.0;
      if (x > a && x < b) return (x - a) / (b - a);
      if (x > c && x < d) return (d - x) / (d - c);
      return 0.0;
    }
    if (fn === "gaussmf") {
      const [mean, sigma] = p;
      const z = (x - mean) / sigma;
      return Math.exp(-0.5 * z * z);
    }
    if (fn === "gbellmf") {
      const [a, b, c] = p;
      return 1.0 / (1.0 + Math.pow(Math.abs((x - c) / a), 2.0 * b));
    }
    if (fn === "smf") {
      const [a, b] = p;
      if (x <= a) return 0.0;
      if (x >= b) return 1.0;
      const mid = (a + b) / 2.0;
      if (x <= mid) {
        const t = (x - a) / (b - a);
        return 2.0 * t * t;
      }
      const t = (x - b) / (b - a);
      return 1.0 - 2.0 * t * t;
    }
    if (fn === "zmf") {
      return 1.0 - evalMfScalar(x, "smf", p);
    }
    throw new Error(`Unsupported membership function: '${fn}'.`);
  }

  function computeMembership(universe, fn, params) {
    const p = params.map(Number);
    return universe.map((x) => evalMfScalar(x, fn, p));
  }

  function interpMembership(universe, mf, x) {
    const n = universe.length;
    if (n === 0) return 0.0;
    if (x <= universe[0]) return mf[0];
    if (x >= universe[n - 1]) return mf[n - 1];

    // Binary search for bracketing interval
    let lo = 0;
    let hi = n - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (universe[mid] <= x) lo = mid;
      else hi = mid;
    }
    const x0 = universe[lo];
    const x1 = universe[hi];
    if (x1 === x0) return mf[lo];
    const ratio = (x - x0) / (x1 - x0);
    return mf[lo] + ratio * (mf[hi] - mf[lo]);
  }

  // --------------------------------------------------------------------------
  // Defuzzification (matching scikit-fuzzy defuzzify.centroid / bisector / etc.)
  // --------------------------------------------------------------------------

  function defuzz(universe, mfx, method) {
    const n = universe.length;
    if (method === "centroid") {
      let sumMomentArea = 0.0;
      let sumArea = 0.0;
      for (let i = 1; i < n; i++) {
        const x1 = universe[i - 1];
        const x2 = universe[i];
        const y1 = mfx[i - 1];
        const y2 = mfx[i];
        if (y1 === 0.0 && y2 === 0.0) continue;
        if (y1 === y2) {
          const moment = 0.5 * (x1 + x2);
          const area = (x2 - x1) * y1;
          sumMomentArea += moment * area;
          sumArea += area;
        } else if (y1 === 0.0 && y2 !== 0.0) {
          const moment = (2.0 / 3.0) * (x2 - x1) + x1;
          const area = 0.5 * (x2 - x1) * y2;
          sumMomentArea += moment * area;
          sumArea += area;
        } else if (y2 === 0.0 && y1 !== 0.0) {
          const moment = (1.0 / 3.0) * (x2 - x1) + x1;
          const area = 0.5 * (x2 - x1) * y1;
          sumMomentArea += moment * area;
          sumArea += area;
        } else {
          // Split trapezoid into rectangle + triangle (exact skfuzzy formula)
          const minY = Math.min(y1, y2);
          const maxY = Math.max(y1, y2);
          const dx = x2 - x1;
          const rectArea = dx * minY;
          const rectMoment = 0.5 * (x1 + x2);
          const triArea = 0.5 * dx * (maxY - minY);
          const triMoment = y2 > y1 ? (2.0 / 3.0) * dx + x1 : (1.0 / 3.0) * dx + x1;
          sumMomentArea += rectMoment * rectArea + triMoment * triArea;
          sumArea += rectArea + triArea;
        }
      }
      if (sumArea === 0.0) return 0.0;
      return sumMomentArea / sumArea;
    }

    if (method === "bisector") {
      const segAreas = new Array(n - 1);
      let totalArea = 0.0;
      for (let i = 1; i < n; i++) {
        const a = 0.5 * (universe[i] - universe[i - 1]) * (mfx[i - 1] + mfx[i]);
        segAreas[i - 1] = a;
        totalArea += a;
      }
      if (totalArea === 0.0) return 0.0;
      const half = totalArea / 2.0;
      let acc = 0.0;
      for (let i = 0; i < n - 1; i++) {
        const nextAcc = acc + segAreas[i];
        if (nextAcc >= half) {
          const rem = half - acc;
          const x1 = universe[i];
          const x2 = universe[i + 1];
          const y1 = mfx[i];
          const y2 = mfx[i + 1];
          const dx = x2 - x1;
          if (Math.abs(y2 - y1) < 1e-12) {
            return y1 > 0 ? x1 + rem / y1 : 0.5 * (x1 + x2);
          }
          // Solve 0.5 * (y1 + (y1 + m*t)) * t = rem, where m = (y2 - y1) / dx
          const m = (y2 - y1) / dx;
          const disc = Math.max(0.0, y1 * y1 + 2.0 * m * rem);
          const t = (-y1 + Math.sqrt(disc)) / m;
          return x1 + t;
        }
        acc = nextAcc;
      }
      return universe[n - 1];
    }

    // Extremum-based methods: mom, som, lom
    let maxVal = -Infinity;
    for (let i = 0; i < n; i++) {
      if (mfx[i] > maxVal) maxVal = mfx[i];
    }
    const tol = 1e-12;
    const maxXs = [];
    for (let i = 0; i < n; i++) {
      if (Math.abs(mfx[i] - maxVal) <= tol) maxXs.push(universe[i]);
    }
    if (maxXs.length === 0) return 0.0;
    if (method === "mom") {
      return maxXs.reduce((acc, v) => acc + v, 0.0) / maxXs.length;
    }
    if (method === "som") {
      return Math.min(...maxXs);
    }
    if (method === "lom") {
      return Math.max(...maxXs);
    }
    throw new Error(`Unsupported defuzzification method: '${method}'.`);
  }

  // --------------------------------------------------------------------------
  // Rule Expression Parser, Formatter, Validator & Evaluator
  // --------------------------------------------------------------------------

  const KEYWORDS = new Set(["and", "or", "not", "is"]);

  function tokenizeExpr(expr) {
    const tokens = [];
    const re = /\s*(?:(\()|(\))|(!=)|(==)|([A-Za-z0-9_.\-]+))/y;
    let pos = 0;
    while (pos < expr.length) {
      re.lastIndex = pos;
      const m = re.exec(expr);
      if (!m) {
        throw new Error(`Unexpected character '${expr[pos]}' at position ${pos}.`);
      }
      if (m[0].length === 0) break;
      if (m[1]) tokens.push({ kind: "LPAREN", text: "(", pos });
      else if (m[2]) tokens.push({ kind: "RPAREN", text: ")", pos });
      else if (m[3]) tokens.push({ kind: "NEQ", text: "!=", pos });
      else if (m[4]) tokens.push({ kind: "EQ", text: "==", pos });
      else if (m[5]) {
        const lower = m[5].toLowerCase();
        if (KEYWORDS.has(lower)) {
          tokens.push({ kind: lower.toUpperCase(), text: m[5], pos });
        } else {
          tokens.push({ kind: "IDENT", text: m[5], pos });
        }
      }
      pos = re.lastIndex;
    }
    return tokens;
  }

  function parseRuleExpression(expr) {
    const trimmed = String(expr || "").trim();
    if (!trimmed) throw new Error("Rule expression cannot be empty.");
    const tokens = tokenizeExpr(trimmed);
    let idx = 0;
    const peek = () => (idx < tokens.length ? tokens[idx] : null);
    const consume = (expected) => {
      const tok = peek();
      if (!tok) throw new Error(`Unexpected end of expression (expected ${expected || "token"}).`);
      if (expected && tok.kind !== expected) {
        throw new Error(`Expected ${expected} but found '${tok.text}' at position ${tok.pos}.`);
      }
      idx++;
      return tok;
    };

    function parseOr() {
      const items = [parseAnd()];
      while (peek() && peek().kind === "OR") {
        consume("OR");
        items.push(parseAnd());
      }
      return items.length === 1 ? items[0] : { any: items };
    }

    function parseAnd() {
      const items = [parseNot()];
      while (peek() && peek().kind === "AND") {
        consume("AND");
        items.push(parseNot());
      }
      return items.length === 1 ? items[0] : { all: items };
    }

    function parseNot() {
      if (peek() && peek().kind === "NOT") {
        consume("NOT");
        return { not: parseNot() };
      }
      return parseAtom();
    }

    function parseAtom() {
      const tok = peek();
      if (!tok) throw new Error("Expected condition in expression.");
      if (tok.kind === "LPAREN") {
        consume("LPAREN");
        const node = parseOr();
        consume("RPAREN");
        return node;
      }
      const varTok = consume("IDENT");
      const opTok = peek();
      if (!opTok || !["IS", "EQ", "NEQ"].includes(opTok.kind)) {
        throw new Error(`Expected 'is', '==', or '!=' after '${varTok.text}'.`);
      }
      consume();
      let negated = opTok.kind === "NEQ";
      if (opTok.kind === "IS" && peek() && peek().kind === "NOT") {
        consume("NOT");
        negated = true;
      }
      const termTok = consume("IDENT");
      const leaf = { var: varTok.text, term: termTok.text };
      return negated ? { not: leaf } : leaf;
    }

    const ast = parseOr();
    if (peek()) {
      throw new Error(`Unexpected trailing token '${peek().text}' at position ${peek().pos}.`);
    }
    return ast;
  }

  function formatRuleExpression(node, parentOp = null) {
    if (!node || typeof node !== "object") return "(empty)";
    if (node.var && node.term) return `${node.var} is ${node.term}`;
    if (node.not) {
      if (node.not.var && node.not.term) return `${node.not.var} is not ${node.not.term}`;
      return `not (${formatRuleExpression(node.not, "not")})`;
    }
    if (Array.isArray(node.all)) {
      const inner = node.all.map((c) => formatRuleExpression(c, "all")).join(" and ");
      return parentOp === "not" ? `(${inner})` : inner;
    }
    if (Array.isArray(node.any)) {
      const inner = node.any.map((c) => formatRuleExpression(c, "any")).join(" or ");
      return parentOp === "all" || parentOp === "not" ? `(${inner})` : inner;
    }
    return "(invalid)";
  }

  function normalizeAst(node) {
    if (typeof node === "string") return parseRuleExpression(node);
    if (!node || typeof node !== "object") throw new Error("Rule AST node must be an object or string.");
    if (node.var && node.term) return { var: String(node.var).trim(), term: String(node.term).trim() };
    if ("not" in node) return { not: normalizeAst(node.not) };
    if ("all" in node || "and" in node) {
      const raw = node.all || node.and;
      if (!Array.isArray(raw) || raw.length === 0) throw new Error("'all'/'and' must be a non-empty list.");
      const kids = raw.map(normalizeAst);
      return kids.length === 1 ? kids[0] : { all: kids };
    }
    if ("any" in node || "or" in node) {
      const raw = node.any || node.or;
      if (!Array.isArray(raw) || raw.length === 0) throw new Error("'any'/'or' must be a non-empty list.");
      const kids = raw.map(normalizeAst);
      return kids.length === 1 ? kids[0] : { any: kids };
    }
    throw new Error(`Unrecognized AST node keys: ${Object.keys(node).join(", ")}`);
  }

  function validateRuleAst(node, inputTermsMap, path) {
    const errors = [];
    if (!node || typeof node !== "object") return [`${path}: AST node must be an object.`];
    if (node.var && node.term) {
      if (!inputTermsMap.has(node.var)) {
        errors.push(`${path}: unknown input variable '${node.var}'.`);
      } else if (!inputTermsMap.get(node.var).has(node.term)) {
        errors.push(`${path}: unknown term '${node.term}' for input variable '${node.var}'.`);
      }
      return errors;
    }
    if ("not" in node) {
      if (!node.not) return [`${path}.not: empty NOT block.`];
      return validateRuleAst(node.not, inputTermsMap, `${path}.not`);
    }
    if (Array.isArray(node.all)) {
      if (node.all.length === 0) return [`${path}: 'all' block cannot be empty.`];
      node.all.forEach((c, i) => errors.push(...validateRuleAst(c, inputTermsMap, `${path}.all[${i}]`)));
      return errors;
    }
    if (Array.isArray(node.any)) {
      if (node.any.length === 0) return [`${path}: 'any' block cannot be empty.`];
      node.any.forEach((c, i) => errors.push(...validateRuleAst(c, inputTermsMap, `${path}.any[${i}]`)));
      return errors;
    }
    return [`${path}: unrecognized AST node.`];
  }

  function evaluateRuleAst(node, fuzzifiedInputs) {
    if (node.var && node.term) {
      return Number(fuzzifiedInputs[node.var]?.[node.term] ?? 0.0);
    }
    if (node.not) {
      return 1.0 - evaluateRuleAst(node.not, fuzzifiedInputs);
    }
    if (Array.isArray(node.all)) {
      let m = Infinity;
      for (const c of node.all) m = Math.min(m, evaluateRuleAst(c, fuzzifiedInputs));
      return m === Infinity ? 0.0 : m;
    }
    if (Array.isArray(node.any)) {
      let m = -Infinity;
      for (const c of node.any) m = Math.max(m, evaluateRuleAst(c, fuzzifiedInputs));
      return m === -Infinity ? 0.0 : m;
    }
    return 0.0;
  }

  function collectReferencedInputs(node, out = new Set()) {
    if (!node || typeof node !== "object") return out;
    if (node.var) out.add(node.var);
    else if (node.not) collectReferencedInputs(node.not, out);
    else if (Array.isArray(node.all)) node.all.forEach((c) => collectReferencedInputs(c, out));
    else if (Array.isArray(node.any)) node.any.forEach((c) => collectReferencedInputs(c, out));
    return out;
  }

  // --------------------------------------------------------------------------
  // Config Normalization, Validation & YAML Dump
  // --------------------------------------------------------------------------

  function normalizeTerm(t) {
    const fn = String(t.fn || "").trim();
    let params = t.params;
    if (params == null) {
      if (fn === "trimf" && t.abc) params = t.abc;
      else if (fn === "trapmf" && t.abcd) params = t.abcd;
      else if (fn === "gaussmf" && t.mean != null && t.sigma != null) params = [t.mean, t.sigma];
      else if (fn === "gbellmf" && t.a != null && t.b != null && t.c != null) params = [t.a, t.b, t.c];
      else if ((fn === "smf" || fn === "zmf") && t.a != null && t.b != null) params = [t.a, t.b];
      else params = [];
    } else if (!Array.isArray(params) && typeof params === "object") {
      if (fn === "gaussmf") params = [params.mean, params.sigma];
      else if (fn === "gbellmf") params = [params.a, params.b, params.c];
      else params = [params.a, params.b];
    }
    return {
      name: String(t.name || "").trim(),
      fn,
      params: params.map(Number),
    };
  }

  function normalizeConfig(raw) {
    const settings = {
      input_resolution: Number(raw.settings?.input_resolution ?? 101),
      output_resolution: Number(raw.settings?.output_resolution ?? 101),
      default_defuzzify_method: String(raw.settings?.default_defuzzify_method ?? "centroid"),
    };
    const inputs = (raw.inputs || []).map((v) => ({
      name: String(v.name || "").trim(),
      range: [Number(v.range?.[0]), Number(v.range?.[1])],
      ...(v.unit ? { unit: v.unit } : {}),
      ...(v.description ? { description: v.description } : {}),
      terms: (v.terms || []).map(normalizeTerm),
    }));
    const outputs = (raw.outputs || []).map((v) => ({
      name: String(v.name || "").trim(),
      range: [Number(v.range?.[0]), Number(v.range?.[1])],
      ...(v.unit ? { unit: v.unit } : {}),
      ...(v.description ? { description: v.description } : {}),
      ...(v.defuzzify_method ? { defuzzify_method: v.defuzzify_method } : {}),
      ...(v.default_value != null ? { default_value: Number(v.default_value) } : {}),
      terms: (v.terms || []).map(normalizeTerm),
    }));
    const rules = (raw.rules || []).map((r, idx) => {
      let when = r.when;
      if (typeof when === "string") when = parseRuleExpression(when);
      const thenObj = r.then || r.consequent || {};
      return {
        name: String(r.name || `rule_${idx + 1}`).trim(),
        ...(r.description ? { description: r.description } : {}),
        when,
        then: { ...thenObj },
      };
    });
    return {
      name: String(raw.name || "Untitled Fuzzy System"),
      description: String(raw.description || ""),
      settings,
      inputs,
      outputs,
      rules,
    };
  }

  function validateConfig(rawConfig) {
    let cfg;
    try {
      cfg = normalizeConfig(rawConfig);
    } catch (err) {
      return { valid: false, errors: [err.message] };
    }

    const errors = [];
    if (cfg.settings.input_resolution < 2) errors.push("settings.input_resolution must be >= 2.");
    if (cfg.settings.output_resolution < 2) errors.push("settings.output_resolution must be >= 2.");
    if (!SUPPORTED_DEFUZZ.includes(cfg.settings.default_defuzzify_method)) {
      errors.push(`Unsupported default_defuzzify_method '${cfg.settings.default_defuzzify_method}'.`);
    }
    if (cfg.inputs.length === 0) errors.push("At least one input variable must be defined.");
    if (cfg.outputs.length === 0) errors.push("At least one output variable must be defined.");
    if (cfg.rules.length === 0) errors.push("At least one rule must be defined.");

    const inputTerms = new Map();
    for (const v of cfg.inputs) {
      if (!v.name) errors.push("Input variable name cannot be empty.");
      if (inputTerms.has(v.name)) errors.push(`Duplicate input variable '${v.name}'.`);
      validateVariable(v, false, errors);
      inputTerms.set(v.name, new Set(v.terms.map((t) => t.name)));
    }

    const outputTerms = new Map();
    for (const v of cfg.outputs) {
      if (!v.name) errors.push("Output variable name cannot be empty.");
      if (outputTerms.has(v.name)) errors.push(`Duplicate output variable '${v.name}'.`);
      if (inputTerms.has(v.name)) errors.push(`Variable '${v.name}' cannot be both input and output.`);
      validateVariable(v, true, errors);
      outputTerms.set(v.name, new Set(v.terms.map((t) => t.name)));
    }

    const seenRules = new Set();
    for (const r of cfg.rules) {
      if (seenRules.has(r.name)) errors.push(`Duplicate rule name '${r.name}'.`);
      seenRules.add(r.name);
      errors.push(...validateRuleAst(r.when, inputTerms, `rule '${r.name}'`));
      const thenEntries = Object.entries(r.then || {});
      if (thenEntries.length === 0) {
        errors.push(`Rule '${r.name}' must define at least one output action (THEN).`);
      }
      for (const [outVar, outTerm] of thenEntries) {
        if (!outputTerms.has(outVar)) {
          errors.push(`Rule '${r.name}' references unknown output variable '${outVar}'.`);
        } else if (!outputTerms.get(outVar).has(outTerm)) {
          errors.push(`Rule '${r.name}' references unknown term '${outTerm}' for output '${outVar}'.`);
        }
      }
    }

    return {
      valid: errors.length === 0,
      errors,
      config: cfg,
      yaml: dumpYaml(cfg),
    };
  }

  function validateVariable(v, isOutput, errors) {
    const kind = isOutput ? "output" : "input";
    if (!Number.isFinite(v.range[0]) || !Number.isFinite(v.range[1]) || v.range[0] >= v.range[1]) {
      errors.push(`${kind} '${v.name}': range min (${v.range[0]}) must be < max (${v.range[1]}).`);
    }
    if (isOutput && v.defuzzify_method && !SUPPORTED_DEFUZZ.includes(v.defuzzify_method)) {
      errors.push(`output '${v.name}': unsupported defuzzify_method '${v.defuzzify_method}'.`);
    }
    if (!v.terms || v.terms.length === 0) {
      errors.push(`${kind} '${v.name}': must define at least one linguistic term.`);
      return;
    }
    const seen = new Set();
    for (const t of v.terms) {
      if (!t.name) errors.push(`${kind} '${v.name}': term name cannot be empty.`);
      if (seen.has(t.name)) errors.push(`${kind} '${v.name}': duplicate term '${t.name}'.`);
      seen.add(t.name);
      if (!SUPPORTED_MFS.includes(t.fn)) {
        errors.push(`Variable '${v.name}', term '${t.name}': unsupported fn '${t.fn}'.`);
        continue;
      }
      const need = MF_PARAM_COUNTS[t.fn];
      if (t.params.length !== need || t.params.some((x) => !Number.isFinite(x))) {
        errors.push(`Variable '${v.name}', term '${t.name}': fn '${t.fn}' requires ${need} numeric params.`);
        continue;
      }
      const p = t.params;
      if (t.fn === "trimf" && !(p[0] <= p[1] && p[1] <= p[2])) {
        errors.push(`Variable '${v.name}', term '${t.name}': trimf requires a <= b <= c.`);
      } else if (t.fn === "trapmf" && !(p[0] <= p[1] && p[1] <= p[2] && p[2] <= p[3])) {
        errors.push(`Variable '${v.name}', term '${t.name}': trapmf requires a <= b <= c <= d.`);
      } else if (t.fn === "gaussmf" && p[1] <= 0) {
        errors.push(`Variable '${v.name}', term '${t.name}': gaussmf requires sigma > 0.`);
      } else if (t.fn === "gbellmf" && p[0] <= 0) {
        errors.push(`Variable '${v.name}', term '${t.name}': gbellmf requires a > 0.`);
      } else if ((t.fn === "smf" || t.fn === "zmf") && !(p[0] <= p[1])) {
        errors.push(`Variable '${v.name}', term '${t.name}': ${t.fn} requires a <= b.`);
      }
    }
  }

  function previewVariable(variable, resolution = 101) {
    try {
      const v = {
        name: String(variable.name || ""),
        range: [Number(variable.range?.[0]), Number(variable.range?.[1])],
        terms: (variable.terms || []).map(normalizeTerm),
      };
      if (!Number.isFinite(v.range[0]) || !Number.isFinite(v.range[1]) || v.range[0] >= v.range[1]) {
        throw new Error("Range min must be strictly less than max.");
      }
      const res = Math.max(21, Math.min(401, Number(resolution) || 101));
      const universe = linspace(v.range[0], v.range[1], res);
      const terms = {};
      for (const t of v.terms) {
        terms[t.name] = computeMembership(universe, t.fn, t.params);
      }
      return { ok: true, universe, terms };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }

  // --------------------------------------------------------------------------
  // Full Mamdani Inference Engine (matching FuzzySystem.compute_detailed)
  // --------------------------------------------------------------------------

  function computeDetailed(rawConfig, rawInputs) {
    const valRes = validateConfig(rawConfig);
    if (!valRes.valid) {
      throw new Error(valRes.errors.join("; "));
    }
    const cfg = valRes.config;
    const inRes = cfg.settings.input_resolution;
    const outRes = cfg.settings.output_resolution;
    const defaultDefuzz = cfg.settings.default_defuzzify_method;

    const usedInputs = new Set();
    cfg.rules.forEach((r) => collectReferencedInputs(r.when, usedInputs));

    // Prepare inputs (with clamping + warnings)
    const prepared = {};
    const warnings = [];
    const knownIn = new Set(cfg.inputs.map((v) => v.name));
    for (const k of Object.keys(rawInputs || {})) {
      if (!knownIn.has(k)) warnings.push(`Ignoring unknown input variable '${k}'.`);
    }
    for (const v of cfg.inputs) {
      const [lo, hi] = v.range;
      const rawVal = rawInputs?.[v.name];
      if (rawVal === undefined || rawVal === null || Number.isNaN(Number(rawVal))) {
        const def = lo <= 0 && 0 <= hi ? 0.0 : lo;
        prepared[v.name] = def;
        if (usedInputs.has(v.name)) {
          warnings.push(`Input '${v.name}' not provided; defaulting to ${def}.`);
        }
        continue;
      }
      let num = Number(rawVal);
      if (num < lo || num > hi) {
        const clamped = Math.min(Math.max(num, lo), hi);
        warnings.push(`Input '${v.name}'=${num} clamped to universe range [${lo}, ${hi}] -> ${clamped}.`);
        num = clamped;
      }
      prepared[v.name] = num;
    }

    // Build input universes & fuzzify via interpMembership
    const inputCurves = {};
    const fuzzifiedInputs = {};
    for (const v of cfg.inputs) {
      const universe = linspace(v.range[0], v.range[1], inRes);
      const terms = {};
      fuzzifiedInputs[v.name] = {};
      for (const t of v.terms) {
        const mf = computeMembership(universe, t.fn, t.params);
        terms[t.name] = mf;
        fuzzifiedInputs[v.name][t.name] = interpMembership(universe, mf, prepared[v.name]);
      }
      inputCurves[v.name] = {
        name: v.name,
        range: v.range,
        unit: v.unit || null,
        universe,
        terms,
      };
    }

    // Build output universes & zero aggregated curves
    const outputMeta = {};
    for (const v of cfg.outputs) {
      const universe = linspace(v.range[0], v.range[1], outRes);
      const terms = {};
      for (const t of v.terms) {
        terms[t.name] = computeMembership(universe, t.fn, t.params);
      }
      outputMeta[v.name] = {
        varCfg: v,
        universe,
        terms,
        aggregated: new Array(outRes).fill(0.0),
        method: v.defuzzify_method || defaultDefuzz,
      };
    }

    // Evaluate rules & aggregate Mamdani implication (min -> max)
    const ruleActivations = [];
    for (const r of cfg.rules) {
      const strength = evaluateRuleAst(r.when, fuzzifiedInputs);
      ruleActivations.push({
        name: r.name,
        strength,
        expression: formatRuleExpression(r.when),
        then: { ...r.then },
      });
      if (strength > 0.0) {
        for (const [outName, outTerm] of Object.entries(r.then)) {
          const meta = outputMeta[outName];
          const termMf = meta.terms[outTerm];
          const agg = meta.aggregated;
          for (let i = 0; i < agg.length; i++) {
            const clipped = Math.min(strength, termMf[i]);
            if (clipped > agg[i]) agg[i] = clipped;
          }
        }
      }
    }

    // Defuzzify outputs
    const outputs = {};
    const outputCurves = {};
    for (const v of cfg.outputs) {
      const meta = outputMeta[v.name];
      let maxAgg = 0.0;
      for (let i = 0; i < meta.aggregated.length; i++) {
        if (meta.aggregated[i] > maxAgg) maxAgg = meta.aggregated[i];
      }
      const fired = maxAgg > 0.0;
      let crisp;
      if (!fired) {
        if (v.default_value != null) crisp = v.default_value;
        else crisp = v.range[0] <= 0 && 0 <= v.range[1] ? 0.0 : v.range[0];
        warnings.push(`No rules fired for output '${v.name}'; returning default value ${crisp}.`);
      } else {
        crisp = defuzz(meta.universe, meta.aggregated, meta.method);
      }
      outputs[v.name] = crisp;
      outputCurves[v.name] = {
        name: v.name,
        universe: meta.universe,
        terms: meta.terms,
        aggregated: meta.aggregated,
        crisp,
        fired,
        defuzzify_method: meta.method,
      };
    }

    return {
      inputs: prepared,
      outputs,
      fuzzified_inputs: fuzzifiedInputs,
      rule_activations: ruleActivations,
      output_curves: outputCurves,
      input_curves: inputCurves,
      warnings,
    };
  }

  // --------------------------------------------------------------------------
  // 1D K-Means CSV Fitter (matching fitting.py)
  // --------------------------------------------------------------------------

  const DEFAULT_NAMES = {
    2: ["low", "high"],
    3: ["low", "medium", "high"],
    4: ["very_low", "low", "high", "very_high"],
    5: ["very_low", "low", "medium", "high", "very_high"],
  };

  function kmeans1D(values, k) {
    const sorted = [...values].sort((a, b) => a - b);
    const unique = [...new Set(sorted)];
    const lo = sorted[0];
    const hi = sorted[sorted.length - 1];
    if (unique.length < k) {
      return linspace(lo, lo === hi ? lo + 1.0 : hi, k);
    }

    // Quantile initialization (deterministic and well-spread for 1D data)
    let centers = [];
    for (let i = 0; i < k; i++) {
      const q = ((i + 0.5) / k) * (sorted.length - 1);
      centers.push(sorted[Math.round(q)]);
    }

    for (let iter = 0; iter < 80; iter++) {
      const sums = new Array(k).fill(0.0);
      const counts = new Array(k).fill(0);
      for (const x of values) {
        let bestIdx = 0;
        let bestDist = Infinity;
        for (let c = 0; c < k; c++) {
          const d = Math.abs(x - centers[c]);
          if (d < bestDist) {
            bestDist = d;
            bestIdx = c;
          }
        }
        sums[bestIdx] += x;
        counts[bestIdx] += 1;
      }
      let shift = 0.0;
      const next = centers.map((oldC, c) => {
        const updated = counts[c] > 0 ? sums[c] / counts[c] : oldC;
        shift = Math.max(shift, Math.abs(updated - oldC));
        return updated;
      });
      centers = next;
      if (shift < 1e-7) break;
    }
    return centers.sort((a, b) => a - b);
  }

  function fitMembershipsFromCsvText(csvText, nTerms = 3, mfType = "trapmf", columnsArg = null) {
    const lines = csvText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0);
    if (lines.length < 2) throw new Error("CSV must contain a header row and at least one data row.");

    // Detect delimiter
    const first = lines[0];
    const delim = first.includes(",") ? "," : first.includes(";") ? ";" : first.includes("|") ? "|" : ",";
    const headers = first.split(delim).map((h) => h.trim().replace(/^"|"$/g, ""));
    const colData = Object.fromEntries(headers.map((h) => [h, []]));

    for (let i = 1; i < lines.length; i++) {
      const cells = lines[i].split(delim);
      headers.forEach((h, idx) => {
        const raw = (cells[idx] || "").trim().replace(/^"|"$/g, "");
        const num = Number(raw);
        if (raw !== "" && Number.isFinite(num)) colData[h].push(num);
      });
    }

    let selected = columnsArg
      ? columnsArg.split(",").map((c) => c.trim()).filter(Boolean)
      : headers.filter((h) => colData[h].length > 0);

    if (selected.length === 0) throw new Error("No numeric columns found in CSV.");

    const names = DEFAULT_NAMES[nTerms] || Array.from({ length: nTerms }, (_, i) => `term_${i + 1}`);
    const inputs = [];
    const summary = [];

    for (const col of selected) {
      const vals = colData[col];
      if (!vals || vals.length === 0) throw new Error(`Column '${col}' not found or non-numeric.`);
      const lo = Math.min(...vals);
      let hi = Math.max(...vals);
      if (lo === hi) hi = lo + 1.0;

      const c = kmeans1D(vals, nTerms);
      const terms = [];
      if (mfType === "trapmf") {
        const mids = [];
        for (let i = 0; i < nTerms - 1; i++) mids.push((c[i] + c[i + 1]) / 2.0);
        for (let i = 0; i < nTerms; i++) {
          let params;
          if (i === 0) params = [lo, lo, mids[0], c[1]];
          else if (i === nTerms - 1) params = [c[nTerms - 2], mids[nTerms - 2], hi, hi];
          else params = [c[i - 1], mids[i - 1], mids[i], c[i + 1]];
          for (let j = 1; j < params.length; j++) params[j] = Math.max(params[j], params[j - 1]);
          terms.push({ name: names[i], fn: "trapmf", params: params.map((x) => +x.toFixed(6)) });
        }
      } else {
        for (let i = 0; i < nTerms; i++) {
          let params;
          if (i === 0) params = [lo, lo, c[1]];
          else if (i === nTerms - 1) params = [c[nTerms - 2], hi, hi];
          else params = [c[i - 1], c[i], c[i + 1]];
          for (let j = 1; j < params.length; j++) params[j] = Math.max(params[j], params[j - 1]);
          terms.push({ name: names[i], fn: "trimf", params: params.map((x) => +x.toFixed(6)) });
        }
      }

      inputs.push({ name: col, range: [+lo.toFixed(6), +hi.toFixed(6)], terms });
      const row = { variable: col, min: lo, max: hi };
      names.forEach((nm, i) => {
        row[`centroid_${nm}`] = +c[i].toFixed(6);
      });
      summary.push(row);
    }

    return { ok: true, inputs, summary };
  }

  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a |= 0;
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function randNormal(rng) {
    let u = 0, v = 0;
    while (u === 0) u = rng();
    while (v === 0) v = rng();
    return Math.sqrt(-2.0 * Math.log(u)) * Math.cos(2.0 * Math.PI * v);
  }

  function fitMembershipsFromDistribution({
    name = "sensor_1",
    min_val = 0,
    max_val = 100,
    distribution = "normal",
    n_samples = 500,
    n_terms = 3,
    mf_type = "trapmf",
    seed = 42,
  }) {
    const lo = Number(min_val);
    const hi = Number(max_val);
    if (!Number.isFinite(lo) || !Number.isFinite(hi) || lo >= hi) {
      throw new Error("Range min must be strictly less than max.");
    }
    const k = Math.max(2, Math.min(7, Number(n_terms) || 3));
    const n = Math.max(20, Math.min(5000, Number(n_samples) || 500));
    const span = hi - lo;
    const rng = mulberry32(Number(seed) || 42);
    const dist = String(distribution || "normal").toLowerCase();

    const samples = new Array(n);
    if (dist === "normal") {
      for (let i = 0; i < n; i++) samples[i] = lo + 0.5 * span + randNormal(rng) * 0.18 * span;
    } else if (dist === "bimodal") {
      const half = Math.floor(n / 2);
      for (let i = 0; i < half; i++) samples[i] = lo + 0.28 * span + randNormal(rng) * 0.11 * span;
      for (let i = half; i < n; i++) samples[i] = lo + 0.72 * span + randNormal(rng) * 0.11 * span;
    } else if (dist === "skewed") {
      const raw = new Array(n);
      for (let i = 0; i < n; i++) raw[i] = -Math.log(Math.max(1e-9, 1 - rng()));
      const sorted = [...raw].sort((a, b) => a - b);
      const p99 = sorted[Math.floor(0.99 * (n - 1))] || 1;
      for (let i = 0; i < n; i++) samples[i] = lo + (raw[i] / p99) * span;
    } else if (dist === "uniform") {
      for (let i = 0; i < n; i++) samples[i] = lo + rng() * span;
    } else {
      throw new Error(`Unsupported distribution '${dist}'.`);
    }

    for (let i = 0; i < n; i++) samples[i] = Math.min(hi, Math.max(lo, samples[i]));

    const c = kmeans1D(samples, k);
    const names = DEFAULT_NAMES[k] || Array.from({ length: k }, (_, i) => `term_${i + 1}`);
    const terms = [];
    if (mf_type === "trapmf") {
      const mids = [];
      for (let i = 0; i < k - 1; i++) mids.push((c[i] + c[i + 1]) / 2.0);
      for (let i = 0; i < k; i++) {
        let params;
        if (i === 0) params = [lo, lo, mids[0], c[1]];
        else if (i === k - 1) params = [c[k - 2], mids[k - 2], hi, hi];
        else params = [c[i - 1], mids[i - 1], mids[i], c[i + 1]];
        for (let j = 1; j < params.length; j++) params[j] = Math.max(params[j], params[j - 1]);
        terms.push({ name: names[i], fn: "trapmf", params: params.map((x) => +x.toFixed(4)) });
      }
    } else {
      for (let i = 0; i < k; i++) {
        let params;
        if (i === 0) params = [lo, lo, c[1]];
        else if (i === k - 1) params = [c[k - 2], hi, hi];
        else params = [c[i - 1], c[i], c[i + 1]];
        for (let j = 1; j < params.length; j++) params[j] = Math.max(params[j], params[j - 1]);
        terms.push({ name: names[i], fn: "trimf", params: params.map((x) => +x.toFixed(4)) });
      }
    }

    // Build 24 histogram bins colored by nearest centroid
    const nBins = 24;
    const step = span / nBins;
    const bins = [];
    for (let b = 0; b < nBins; b++) {
      const x0 = lo + b * step;
      const x1 = b === nBins - 1 ? hi : lo + (b + 1) * step;
      const clusterCounts = new Array(k).fill(0);
      let count = 0;
      for (let i = 0; i < n; i++) {
        const s = samples[i];
        if (s >= x0 && (b === nBins - 1 ? s <= x1 : s < x1)) {
          count++;
          let best = 0, bestD = Infinity;
          for (let j = 0; j < k; j++) {
            const d = Math.abs(s - c[j]);
            if (d < bestD) { bestD = d; best = j; }
          }
          clusterCounts[best]++;
        }
      }
      let dominant = 0;
      for (let j = 1; j < k; j++) if (clusterCounts[j] > clusterCounts[dominant]) dominant = j;
      bins.push({ x0, x1, count, cluster: dominant });
    }

    return {
      ok: true,
      variable: { name: String(name || "variable").trim(), range: [lo, hi], terms },
      diagnostics: {
        distribution: dist,
        n_samples: n,
        centroids: c.map((v) => +v.toFixed(4)),
        bins,
      },
    };
  }

  // --------------------------------------------------------------------------
  // YAML Serialization & Parsing (uses window.jsyaml if loaded, plus clean dump)
  // --------------------------------------------------------------------------

  function yamlScalar(v) {
    if (v === null || v === undefined) return "null";
    if (typeof v === "number" || typeof v === "boolean") return String(v);
    const s = String(v);
    if (
      s === "" ||
      /[:#\-\[\]\{\},&\*!\?\|>'"%@`\n]/.test(s) ||
      /^(true|false|null|yes|no|on|off)$/i.test(s) ||
      /^\s|\s$/.test(s) ||
      !Number.isNaN(Number(s))
    ) {
      return JSON.stringify(s);
    }
    return s;
  }

  function dumpAstYaml(node, indent) {
    const pad = " ".repeat(indent);
    if (node.var && node.term) {
      return `${pad}var: ${yamlScalar(node.var)}\n${pad}term: ${yamlScalar(node.term)}`;
    }
    if ("not" in node && node.not) {
      return `${pad}not:\n${dumpAstYaml(node.not, indent + 2)}`;
    }
    const op = Array.isArray(node.all) ? "all" : "any";
    const list = node[op] || [];
    const lines = [`${pad}${op}:`];
    for (const child of list) {
      const rendered = dumpAstYaml(child, indent + 4);
      const childLines = rendered.split("\n");
      lines.push(`${pad}  - ${childLines[0].trimStart()}`);
      for (let i = 1; i < childLines.length; i++) lines.push(childLines[i]);
    }
    return lines.join("\n");
  }

  function dumpYaml(cfg) {
    if (typeof window !== "undefined" && window.jsyaml && typeof window.jsyaml.dump === "function") {
      return window.jsyaml.dump(cfg, { noRefs: true, lineWidth: 100 });
    }
    const lines = [];
    lines.push(`name: ${yamlScalar(cfg.name)}`);
    if (cfg.description) lines.push(`description: ${yamlScalar(cfg.description)}`);
    lines.push("settings:");
    lines.push(`  input_resolution: ${cfg.settings.input_resolution}`);
    lines.push(`  output_resolution: ${cfg.settings.output_resolution}`);
    lines.push(`  default_defuzzify_method: ${yamlScalar(cfg.settings.default_defuzzify_method)}`);

    for (const kind of ["inputs", "outputs"]) {
      lines.push(`${kind}:`);
      for (const v of cfg[kind] || []) {
        lines.push(`  - name: ${yamlScalar(v.name)}`);
        lines.push(`    range: [${v.range[0]}, ${v.range[1]}]`);
        if (v.unit) lines.push(`    unit: ${yamlScalar(v.unit)}`);
        if (v.description) lines.push(`    description: ${yamlScalar(v.description)}`);
        if (kind === "outputs" && v.defuzzify_method) {
          lines.push(`    defuzzify_method: ${yamlScalar(v.defuzzify_method)}`);
        }
        lines.push("    terms:");
        for (const t of v.terms || []) {
          lines.push(`      - name: ${yamlScalar(t.name)}`);
          lines.push(`        fn: ${yamlScalar(t.fn)}`);
          lines.push(`        params: [${t.params.join(", ")}]`);
        }
      }
    }

    lines.push("rules:");
    for (const r of cfg.rules || []) {
      lines.push(`  - name: ${yamlScalar(r.name)}`);
      if (r.description) lines.push(`    description: ${yamlScalar(r.description)}`);
      lines.push("    when:");
      lines.push(dumpAstYaml(r.when, 6));
      lines.push("    then:");
      for (const [k, v] of Object.entries(r.then || {})) {
        lines.push(`      ${yamlScalar(k)}: ${yamlScalar(v)}`);
      }
    }
    return lines.join("\n") + "\n";
  }

  function parseYaml(yamlText) {
    if (typeof window !== "undefined" && window.jsyaml && typeof window.jsyaml.load === "function") {
      return window.jsyaml.load(yamlText);
    }
    throw new Error(
      "YAML parser library (js-yaml) is unavailable offline. Run locally with `fuzzy-expert ui` or check internet connection."
    );
  }

  return {
    computeMembership,
    interpMembership,
    defuzz,
    parseRuleExpression,
    formatRuleExpression,
    normalizeAst,
    validateConfig,
    previewVariable,
    computeDetailed,
    fitMembershipsFromCsvText,
    fitMembershipsFromDistribution,
    dumpYaml,
    parseYaml,
  };
});
