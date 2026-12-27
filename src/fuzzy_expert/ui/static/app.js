/* ============================================================================
   Fuzzy Studio — Interactive Drag-and-Drop Fuzzy Expert System Dashboard
   ============================================================================ */

const MF_PARAM_LABELS = {
  trimf: ["a", "b", "c"],
  trapmf: ["a", "b", "c", "d"],
  gaussmf: ["mean", "sigma"],
  gbellmf: ["a", "b", "c"],
  smf: ["a", "b"],
  zmf: ["a", "b"],
};

const CURVE_COLORS = [
  "#38bdf8",
  "#10b981",
  "#f59e0b",
  "#f43f5e",
  "#a78bfa",
  "#22d3ee",
  "#fb7185",
  "#84cc16",
];

const state = {
  mode: "server", // "server" (FastAPI + scikit-fuzzy) or "static" (GitHub Pages client-side)
  staticExamples: {},
  config: null,
  yamlText: "",
  valid: true,
  errors: [],
  activeTab: "rules",
  selectedVar: { kind: "inputs", index: 0 },
  simInputs: {},
  simResult: null,
  dragPayload: null,
};

let validateTimer = null;
let simTimer = null;
let toastTimer = null;

// ============================================================================
// Utilities
// ============================================================================

function $(id) {
  return document.getElementById(id);
}

function deepClone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function showToast(msg) {
  const el = $("toast");
  el.textContent = msg;
  el.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add("hidden"), 2600);
}

function formatAst(node, parentOp = null) {
  if (!node || typeof node !== "object") return "(empty)";
  if (node.var && node.term) return `${node.var} is ${node.term}`;
  if (node.not) {
    if (node.not.var && node.not.term) return `${node.not.var} is not ${node.not.term}`;
    return `not (${formatAst(node.not, "not")})`;
  }
  if (Array.isArray(node.all)) {
    if (node.all.length === 0) return "(empty AND)";
    const inner = node.all.map((c) => formatAst(c, "all")).join(" and ");
    return parentOp === "not" ? `(${inner})` : inner;
  }
  if (Array.isArray(node.any)) {
    if (node.any.length === 0) return "(empty OR)";
    const inner = node.any.map((c) => formatAst(c, "any")).join(" or ");
    return parentOp === "all" || parentOp === "not" ? `(${inner})` : inner;
  }
  return "(invalid)";
}

function getAstNodeByPath(root, path) {
  let curr = root;
  for (const step of path) {
    if (curr == null) return null;
    curr = curr[step];
  }
  return curr;
}

function setAstNodeByPath(rule, path, newValue) {
  if (path.length === 0) {
    rule.when = newValue;
    return;
  }
  const parent = getAstNodeByPath(rule.when, path.slice(0, -1));
  const last = path[path.length - 1];
  parent[last] = newValue;
}

function removeAstNodeByPath(rule, path) {
  if (path.length === 0) {
    rule.when = { all: [] };
    return;
  }
  const parentPath = path.slice(0, -1);
  const last = path[path.length - 1];
  const parent = getAstNodeByPath(rule.when, parentPath);
  if (Array.isArray(parent)) {
    parent.splice(last, 1);
  } else if (last === "not") {
    // Removing child of NOT removes the NOT wrapper itself
    removeAstNodeByPath(rule, parentPath);
  }
}

function isDescendantPath(ancestor, candidate) {
  if (ancestor.length > candidate.length) return false;
  return ancestor.every((seg, i) => seg === candidate[i]);
}

function defaultParamsForMf(fn, range) {
  const [lo, hi] = range;
  const span = hi - lo;
  if (fn === "trimf") return [lo, +(lo + span * 0.5).toFixed(4), hi];
  if (fn === "trapmf") return [lo, +(lo + span * 0.25).toFixed(4), +(lo + span * 0.75).toFixed(4), hi];
  if (fn === "gaussmf") return [+(lo + span * 0.5).toFixed(4), +(span * 0.18).toFixed(4)];
  if (fn === "gbellmf") return [+(span * 0.2).toFixed(4), 2.0, +(lo + span * 0.5).toFixed(4)];
  if (fn === "smf" || fn === "zmf") return [+(lo + span * 0.25).toFixed(4), +(lo + span * 0.75).toFixed(4)];
  return [lo, hi];
}

// ============================================================================
// Hybrid Backend Adapter (FastAPI / scikit-fuzzy OR Static GitHub Pages JS)
// ============================================================================

async function apiJson(url, options = {}) {
  const res = await fetch(url, {
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
    ...options,
  });
  if (!res.ok) {
    let detail = `HTTP ${res.status}`;
    try {
      const body = await res.json();
      detail = Array.isArray(body.detail) ? body.detail.join("; ") : body.detail || detail;
    } catch (_) {}
    throw new Error(detail);
  }
  return res.json();
}

async function detectAndLoadExamples() {
  try {
    const res = await fetch("api/examples");
    const ct = res.headers.get("content-type") || "";
    if (res.ok && ct.includes("application/json")) {
      state.mode = "server";
      $("engine-mode-badge").textContent = "scikit-fuzzy";
      return await res.json();
    }
  } catch (_) {
    // Fall through to static mode
  }

  state.mode = "static";
  $("engine-mode-badge").textContent = "Browser Engine";
  const manifest = await apiJson("examples/manifest.json");
  state.staticExamples = {};
  const list = [];
  for (const item of manifest.examples || []) {
    state.staticExamples[item.id] = item;
    list.push({
      id: item.id,
      filename: item.filename,
      name: item.name,
      description: item.description,
    });
  }
  return { examples: list, initial: null };
}

async function backendGetExample(exampleId) {
  if (state.mode === "server") {
    return apiJson(`api/examples/${encodeURIComponent(exampleId)}`);
  }
  const ex = state.staticExamples[exampleId];
  if (!ex) throw new Error(`Example '${exampleId}' not found.`);
  return { id: ex.id, config: deepClone(ex.config), yaml: ex.yaml };
}

async function backendValidate({ config = null, yaml_text = null }) {
  if (state.mode === "server") {
    return apiJson("api/validate", {
      method: "POST",
      body: JSON.stringify({ config, yaml_text }),
    });
  }
  try {
    const raw = yaml_text !== null ? window.FuzzyClient.parseYaml(yaml_text) : config;
    return window.FuzzyClient.validateConfig(raw);
  } catch (err) {
    return { valid: false, errors: [err.message] };
  }
}

async function backendPreviewVariable(variable, resolution = 121) {
  if (state.mode === "server") {
    return apiJson("api/preview-variable", {
      method: "POST",
      body: JSON.stringify({ variable, resolution }),
    });
  }
  return window.FuzzyClient.previewVariable(variable, resolution);
}

async function backendCompute(config, inputs) {
  if (state.mode === "server") {
    return apiJson("api/compute", {
      method: "POST",
      body: JSON.stringify({ config, inputs }),
    });
  }
  return window.FuzzyClient.computeDetailed(config, inputs);
}

async function backendParseExpression(expression) {
  if (state.mode === "server") {
    return apiJson("api/parse-expression", {
      method: "POST",
      body: JSON.stringify({ expression }),
    });
  }
  try {
    const ast = window.FuzzyClient.parseRuleExpression(expression);
    return { ok: true, ast, formatted: window.FuzzyClient.formatRuleExpression(ast) };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

async function backendFitCsv(fileOrText, nTerms, mfType, columns) {
  if (state.mode === "server" && fileOrText instanceof File) {
    const form = new FormData();
    form.append("file", fileOrText);
    form.append("n_terms", String(nTerms));
    form.append("mf_type", mfType);
    if (columns) form.append("columns", columns);
    const res = await fetch("api/fit-csv", { method: "POST", body: form });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || "Failed to fit CSV");
    return data;
  }
  const csvText = typeof fileOrText === "string" ? fileOrText : await fileOrText.text();
  return window.FuzzyClient.fitMembershipsFromCsvText(csvText, Number(nTerms), mfType, columns || null);
}

async function initApp() {
  bindTopEvents();
  const data = await detectAndLoadExamples();
  const select = $("example-select");
  select.innerHTML = "";
  for (const ex of data.examples || []) {
    const opt = document.createElement("option");
    opt.value = ex.id;
    opt.textContent = ex.name;
    select.appendChild(opt);
  }

  if (data.initial) {
    loadConfigObject(data.initial.config, data.initial.yaml);
  } else if (data.examples && data.examples.length > 0) {
    await loadExample(data.examples[0].id);
  }
}

async function loadExample(exampleId) {
  const data = await backendGetExample(exampleId);
  $("example-select").value = exampleId;
  loadConfigObject(data.config, data.yaml);
  showToast(`Loaded "${data.config.name}"`);
}

function loadConfigObject(cfg, yamlStr = "") {
  state.config = cfg;
  state.yamlText = yamlStr;
  state.selectedVar = { kind: "inputs", index: 0 };

  // Reset simulator inputs to variable midpoints
  state.simInputs = {};
  for (const v of cfg.inputs || []) {
    const [lo, hi] = v.range;
    state.simInputs[v.name] = +((lo + hi) / 2).toFixed(4);
  }

  $("system-name-input").value = cfg.name || "";
  $("setting-defuzz").value = cfg.settings?.default_defuzzify_method || "centroid";
  $("setting-in-res").value = cfg.settings?.input_resolution || 101;
  $("setting-out-res").value = cfg.settings?.output_resolution || 101;

  renderAll();
  scheduleValidation(true);
}

function scheduleValidation(immediate = false) {
  clearTimeout(validateTimer);
  validateTimer = setTimeout(runValidation, immediate ? 0 : 250);
}

async function runValidation() {
  if (!state.config) return;
  try {
    const res = await backendValidate({ config: state.config });
    state.valid = !!res.valid;
    state.errors = res.errors || [];
    if (res.yaml) {
      state.yamlText = res.yaml;
      $("yaml-textarea").value = res.yaml;
    }
    updateStatusPill();
    updateCodeSnippets();
    if (state.valid && state.activeTab === "simulator") {
      scheduleSimulation(true);
    }
  } catch (err) {
    state.valid = false;
    state.errors = [err.message];
    updateStatusPill();
  }
}

function updateStatusPill() {
  const pill = $("status-pill");
  const text = $("status-text");
  const list = $("validation-list");

  const nIn = (state.config?.inputs || []).length;
  const nOut = (state.config?.outputs || []).length;
  const nRules = (state.config?.rules || []).length;
  $("badge-rules").textContent = nRules;
  $("badge-vars").textContent = nIn + nOut;

  if (state.valid) {
    pill.classList.remove("invalid");
    pill.classList.add("valid");
    text.textContent = `Valid (${nIn} in · ${nOut} out · ${nRules} rules)`;
    $("validation-banner").classList.add("hidden");
  } else {
    pill.classList.remove("valid");
    pill.classList.add("invalid");
    text.textContent = `${state.errors.length} issue${state.errors.length === 1 ? "" : "s"}`;
    list.innerHTML = state.errors.map((e) => `<li>${escapeHtml(e)}</li>`).join("");
  }
}

function renderAll() {
  renderPalette();
  renderRulesList();
  renderVariablesSidebar();
  renderVariableEditor();
  renderSimSliders();
  updateCodeSnippets();
  if (state.yamlText) $("yaml-textarea").value = state.yamlText;
}

// ============================================================================
// Top Bar & Tab Navigation
// ============================================================================

function bindTopEvents() {
  $("system-name-input").addEventListener("input", (e) => {
    if (!state.config) return;
    state.config.name = e.target.value;
    scheduleValidation();
  });

  $("btn-load-example").addEventListener("click", () => {
    const id = $("example-select").value;
    if (id) loadExample(id);
  });

  $("btn-import-yaml").addEventListener("click", () => $("file-import-yaml").click());
  $("file-import-yaml").addEventListener("change", async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const text = await file.text();
    const res = await backendValidate({ yaml_text: text });
    if (res.config) {
      loadConfigObject(res.config, res.yaml || text);
      showToast(res.valid ? `Imported ${file.name}` : `Imported with validation warnings`);
    } else {
      showToast(`Import failed: ${(res.errors || []).join("; ")}`);
    }
    e.target.value = "";
  });

  $("btn-export-yaml").addEventListener("click", async () => {
    await runValidation();
    const slug = (state.config?.name || "fuzzy_system")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_|_$/g, "");
    const blob = new Blob([state.yamlText], { type: "text/yaml;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${slug || "fuzzy_system"}.yml`;
    a.click();
    URL.revokeObjectURL(a.href);
    showToast(`Exported ${slug || "fuzzy_system"}.yml`);
  });

  $("status-pill").addEventListener("click", () => {
    if (!state.valid) {
      $("validation-banner").classList.toggle("hidden");
    } else {
      showToast("Configuration is valid and compiled with scikit-fuzzy!");
    }
  });
  $("btn-close-validation").addEventListener("click", () => {
    $("validation-banner").classList.add("hidden");
  });

  // Tabs
  document.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const tab = btn.dataset.tab;
      state.activeTab = tab;
      document.querySelectorAll(".tab-btn").forEach((b) => b.classList.toggle("active", b === btn));
      document.querySelectorAll(".tab-panel").forEach((p) => {
        p.classList.toggle("active", p.id === `tab-${tab}`);
      });
      if (tab === "simulator") {
        renderSimSliders();
        scheduleSimulation(true);
      } else if (tab === "variables") {
        renderVariablesSidebar();
        renderVariableEditor();
      } else if (tab === "yaml") {
        runValidation();
      }
    });
  });

  // Rule Builder Buttons
  $("btn-add-rule").addEventListener("click", () => {
    const cfg = state.config;
    const firstIn = cfg.inputs[0];
    const firstOut = cfg.outputs[0];
    const newRule = {
      name: `rule_${cfg.rules.length + 1}`,
      when: firstIn && firstIn.terms[0]
        ? { all: [{ var: firstIn.name, term: firstIn.terms[0].name }] }
        : { all: [] },
      then: firstOut && firstOut.terms[0]
        ? { [firstOut.name]: firstOut.terms[0].name }
        : {},
    };
    cfg.rules.push(newRule);
    renderRulesList();
    scheduleValidation();
    showToast(`Added ${newRule.name}`);
  });

  $("btn-parse-expr").addEventListener("click", async () => {
    const expr = $("quick-expr-input").value.trim();
    if (!expr) return;
    const res = await backendParseExpression(expr);
    if (!res.ok) {
      showToast(`Syntax error: ${res.error}`);
      return;
    }
    const firstOut = state.config.outputs[0];
    const newRule = {
      name: `rule_${state.config.rules.length + 1}`,
      when: res.ast,
      then: firstOut && firstOut.terms[0] ? { [firstOut.name]: firstOut.terms[0].name } : {},
    };
    state.config.rules.push(newRule);
    $("quick-expr-input").value = "";
    renderRulesList();
    scheduleValidation();
    showToast(`Created blocks for "${res.formatted}"`);
  });

  // Variable Editor Controls
  $("btn-add-input").addEventListener("click", () => addVariable("inputs"));
  $("btn-add-output").addEventListener("click", () => addVariable("outputs"));

  $("setting-defuzz").addEventListener("change", (e) => {
    state.config.settings.default_defuzzify_method = e.target.value;
    scheduleValidation();
  });
  $("setting-in-res").addEventListener("change", (e) => {
    state.config.settings.input_resolution = Math.max(21, parseInt(e.target.value, 10) || 101);
    scheduleValidation();
  });
  $("setting-out-res").addEventListener("change", (e) => {
    state.config.settings.output_resolution = Math.max(21, parseInt(e.target.value, 10) || 101);
    scheduleValidation();
  });

  // Simulator Reset
  $("btn-sim-reset").addEventListener("click", () => {
    for (const v of state.config.inputs || []) {
      state.simInputs[v.name] = +((v.range[0] + v.range[1]) / 2).toFixed(4);
    }
    renderSimSliders();
    scheduleSimulation(true);
  });

  // YAML Tab
  $("btn-apply-yaml").addEventListener("click", async () => {
    const text = $("yaml-textarea").value;
    const res = await backendValidate({ yaml_text: text });
    if (res.config) {
      loadConfigObject(res.config, res.yaml || text);
      showToast(res.valid ? "YAML applied to Studio!" : "Applied with validation issues");
    } else {
      showToast(`YAML error: ${(res.errors || []).join("; ")}`);
    }
  });

  $("btn-copy-yaml").addEventListener("click", () => {
    navigator.clipboard.writeText($("yaml-textarea").value);
    showToast("YAML copied to clipboard");
  });

  $("btn-copy-python").addEventListener("click", () => {
    navigator.clipboard.writeText($("python-snippet").textContent);
    showToast("Python snippet copied");
  });

  // CSV Modal
  const closeCsv = () => {
    $("csv-modal").classList.add("hidden");
    $("csv-error").classList.add("hidden");
  };
  const applyFittedInputs = (data) => {
    if ($("csv-replace-inputs").checked) {
      state.config.inputs = data.inputs;
    } else {
      const existing = new Set(state.config.inputs.map((v) => v.name));
      for (const v of data.inputs) {
        if (!existing.has(v.name)) state.config.inputs.push(v);
      }
    }
    for (const v of data.inputs) {
      state.simInputs[v.name] = +((v.range[0] + v.range[1]) / 2).toFixed(4);
    }
    closeCsv();
    renderAll();
    scheduleValidation(true);
    showToast(`Fitted ${data.inputs.length} input variable(s) via K-Means!`);
  };
  $("btn-open-csv").addEventListener("click", () => $("csv-modal").classList.remove("hidden"));
  $("btn-close-csv").addEventListener("click", closeCsv);
  $("btn-cancel-csv").addEventListener("click", closeCsv);
  $("btn-csv-sample").addEventListener("click", async () => {
    try {
      const res = await fetch("examples/sample_data.csv");
      if (!res.ok) throw new Error(`Could not load sample_data.csv (HTTP ${res.status})`);
      const csvText = await res.text();
      const data = await backendFitCsv(
        csvText,
        $("csv-n-terms").value,
        $("csv-mf-type").value,
        $("csv-columns").value.trim()
      );
      applyFittedInputs(data);
    } catch (err) {
      $("csv-error").textContent = err.message;
      $("csv-error").classList.remove("hidden");
    }
  });
  $("btn-run-csv").addEventListener("click", async () => {
    const file = $("csv-file-input").files[0];
    if (!file) {
      $("csv-error").textContent = "Please choose a CSV file first (or click 'Use sample_data.csv').";
      $("csv-error").classList.remove("hidden");
      return;
    }
    try {
      const data = await backendFitCsv(
        file,
        $("csv-n-terms").value,
        $("csv-mf-type").value,
        $("csv-columns").value.trim()
      );
      applyFittedInputs(data);
    } catch (err) {
      $("csv-error").textContent = err.message;
      $("csv-error").classList.remove("hidden");
    }
  });
}

// ============================================================================
// TAB 1: Palette & Drag-and-Drop Rule Builder
// ============================================================================

function renderPalette() {
  const inBox = $("palette-inputs");
  const outBox = $("palette-outputs");
  inBox.innerHTML = "";
  outBox.innerHTML = "";

  // Wire logic palette blocks once
  document.querySelectorAll(".palette-block").forEach((el) => {
    el.ondragstart = (e) => {
      state.dragPayload = { source: "palette", kind: "logic", op: el.dataset.op };
      e.dataTransfer.setData("text/plain", JSON.stringify(state.dragPayload));
      e.dataTransfer.effectAllowed = "copy";
    };
  });

  for (const v of state.config.inputs || []) {
    const grp = document.createElement("div");
    grp.className = "palette-var-group";
    grp.innerHTML = `<div class="palette-var-name">${escapeHtml(v.name)}</div>`;
    const wrap = document.createElement("div");
    wrap.className = "chip-wrap";

    for (const t of v.terms || []) {
      const chip = document.createElement("div");
      chip.className = "drag-chip chip-input";
      chip.draggable = true;
      chip.textContent = `${v.name} is ${t.name}`;
      chip.addEventListener("dragstart", (e) => {
        state.dragPayload = { source: "palette", kind: "condition", var: v.name, term: t.name };
        e.dataTransfer.setData("text/plain", JSON.stringify(state.dragPayload));
        e.dataTransfer.effectAllowed = "copy";
      });
      wrap.appendChild(chip);
    }
    grp.appendChild(wrap);
    inBox.appendChild(grp);
  }

  for (const v of state.config.outputs || []) {
    const grp = document.createElement("div");
    grp.className = "palette-var-group";
    grp.innerHTML = `<div class="palette-var-name">${escapeHtml(v.name)}</div>`;
    const wrap = document.createElement("div");
    wrap.className = "chip-wrap";

    for (const t of v.terms || []) {
      const chip = document.createElement("div");
      chip.className = "drag-chip chip-output";
      chip.draggable = true;
      chip.textContent = `${v.name} → ${t.name}`;
      chip.addEventListener("dragstart", (e) => {
        state.dragPayload = { source: "palette", kind: "consequent", var: v.name, term: t.name };
        e.dataTransfer.setData("text/plain", JSON.stringify(state.dragPayload));
        e.dataTransfer.effectAllowed = "copy";
      });
      wrap.appendChild(chip);
    }
    grp.appendChild(wrap);
    outBox.appendChild(grp);
  }
}

function renderRulesList() {
  const container = $("rules-list");
  container.innerHTML = "";
  const rules = state.config.rules || [];
  $("badge-rules").textContent = rules.length;

  if (rules.length === 0) {
    container.innerHTML = `<div class="rule-card"><div class="empty-drop-hint">No rules yet. Click <strong>+ New Rule</strong> or type an expression above.</div></div>`;
    return;
  }

  rules.forEach((rule, ruleIdx) => {
    const card = document.createElement("div");
    card.className = "rule-card";

    // Header
    const header = document.createElement("div");
    header.className = "rule-card-header";

    const titleGrp = document.createElement("div");
    titleGrp.className = "rule-title-group";
    titleGrp.innerHTML = `<span class="rule-index">#${ruleIdx + 1}</span>`;
    const nameInput = document.createElement("input");
    nameInput.type = "text";
    nameInput.className = "rule-name-input";
    nameInput.value = rule.name || `rule_${ruleIdx + 1}`;
    nameInput.addEventListener("input", (e) => {
      rule.name = e.target.value;
      scheduleValidation();
    });
    titleGrp.appendChild(nameInput);

    const actions = document.createElement("div");
    actions.className = "btn-row";
    const dupBtn = document.createElement("button");
    dupBtn.className = "btn btn-sm btn-ghost";
    dupBtn.textContent = "Duplicate";
    dupBtn.onclick = () => {
      const copy = deepClone(rule);
      copy.name = `${rule.name}_copy`;
      rules.splice(ruleIdx + 1, 0, copy);
      renderRulesList();
      scheduleValidation();
    };
    const delBtn = document.createElement("button");
    delBtn.className = "btn btn-sm btn-danger";
    delBtn.textContent = "Delete";
    delBtn.onclick = () => {
      rules.splice(ruleIdx, 1);
      renderRulesList();
      scheduleValidation();
    };
    actions.append(dupBtn, delBtn);
    header.append(titleGrp, actions);

    // Human-readable preview
    const thenStr = Object.entries(rule.then || {})
      .map(([k, v]) => `${k} is ${v}`)
      .join(", ");
    const preview = document.createElement("div");
    preview.className = "rule-expr-preview";
    preview.textContent = `IF ${formatAst(rule.when)}  THEN  ${thenStr || "(drop output action)"}`;

    // Body: WHEN tree + THEN tray
    const body = document.createElement("div");
    body.className = "rule-body-grid";

    // WHEN column
    const whenCol = document.createElement("div");
    whenCol.innerHTML = `<div class="rule-section-label">WHEN (Conditions &amp; Logic Blocks)</div>`;
    const whenZone = document.createElement("div");
    whenZone.className = "when-zone";
    attachWhenDropTarget(whenZone, ruleIdx, []);

    if (rule.when && Object.keys(rule.when).length > 0) {
      whenZone.appendChild(renderAstNode(rule, ruleIdx, rule.when, []));
    } else {
      whenZone.innerHTML = `<div class="empty-drop-hint">Drop an Input Condition or AND / OR / NOT block here</div>`;
    }
    whenCol.appendChild(whenZone);

    // THEN column
    const thenCol = document.createElement("div");
    thenCol.innerHTML = `<div class="rule-section-label">THEN (Output Actions)</div>`;
    const thenZone = document.createElement("div");
    thenZone.className = "then-zone";
    attachThenDropTarget(thenZone, ruleIdx);

    const thenEntries = Object.entries(rule.then || {});
    if (thenEntries.length === 0) {
      thenZone.innerHTML = `<div class="empty-drop-hint">Drop Output Action chips here</div>`;
    } else {
      const thenList = document.createElement("div");
      thenList.className = "then-list";
      for (const [outVar, outTerm] of thenEntries) {
        const pill = document.createElement("div");
        pill.className = "then-pill";
        pill.innerHTML = `<span>${escapeHtml(outVar)} = <strong>${escapeHtml(outTerm)}</strong></span>`;
        const rm = document.createElement("button");
        rm.className = "mini-btn danger";
        rm.textContent = "×";
        rm.title = "Remove consequent";
        rm.onclick = () => {
          delete rule.then[outVar];
          renderRulesList();
          scheduleValidation();
        };
        pill.appendChild(rm);
        thenList.appendChild(pill);
      }
      thenZone.appendChild(thenList);
    }
    thenCol.appendChild(thenZone);

    body.append(whenCol, thenCol);
    card.append(header, preview, body);
    container.appendChild(card);
  });
}

function renderAstNode(rule, ruleIdx, node, path) {
  // Leaf condition
  if (node.var && node.term) {
    const leaf = document.createElement("div");
    leaf.className = "ast-leaf";
    leaf.draggable = true;
    leaf.innerHTML = `<span>${escapeHtml(node.var)}</span><span class="leaf-is">is</span><span class="leaf-term">${escapeHtml(node.term)}</span>`;

    leaf.addEventListener("dragstart", (e) => {
      e.stopPropagation();
      state.dragPayload = { source: "ast", ruleIdx, path };
      e.dataTransfer.setData("text/plain", JSON.stringify(state.dragPayload));
      e.dataTransfer.effectAllowed = "move";
    });

    const notBtn = document.createElement("button");
    notBtn.className = "mini-btn";
    notBtn.textContent = "NOT";
    notBtn.title = "Wrap in NOT";
    notBtn.onclick = (e) => {
      e.stopPropagation();
      setAstNodeByPath(rule, path, { not: deepClone(node) });
      renderRulesList();
      scheduleValidation();
    };

    const rmBtn = document.createElement("button");
    rmBtn.className = "mini-btn danger";
    rmBtn.textContent = "×";
    rmBtn.title = "Remove condition";
    rmBtn.onclick = (e) => {
      e.stopPropagation();
      removeAstNodeByPath(rule, path);
      renderRulesList();
      scheduleValidation();
    };

    leaf.append(notBtn, rmBtn);
    return leaf;
  }

  // NOT container
  if (node.not !== undefined) {
    const box = document.createElement("div");
    box.className = "ast-group ast-group-not";
    box.draggable = true;
    box.addEventListener("dragstart", (e) => {
      e.stopPropagation();
      state.dragPayload = { source: "ast", ruleIdx, path };
      e.dataTransfer.setData("text/plain", JSON.stringify(state.dragPayload));
      e.dataTransfer.effectAllowed = "move";
    });

    const hdr = document.createElement("div");
    hdr.className = "ast-group-header";
    hdr.innerHTML = `<div class="ast-group-title"><span class="op-tag tag-not">NOT</span><span class="muted">Negates inner block</span></div>`;
    const btns = document.createElement("div");
    btns.className = "btn-row";

    const unwrapBtn = document.createElement("button");
    unwrapBtn.className = "mini-btn";
    unwrapBtn.textContent = "Unwrap";
    unwrapBtn.onclick = (e) => {
      e.stopPropagation();
      if (node.not) setAstNodeByPath(rule, path, deepClone(node.not));
      else removeAstNodeByPath(rule, path);
      renderRulesList();
      scheduleValidation();
    };
    const rmBtn = document.createElement("button");
    rmBtn.className = "mini-btn danger";
    rmBtn.textContent = "×";
    rmBtn.onclick = (e) => {
      e.stopPropagation();
      removeAstNodeByPath(rule, path);
      renderRulesList();
      scheduleValidation();
    };
    btns.append(unwrapBtn, rmBtn);
    hdr.appendChild(btns);

    const body = document.createElement("div");
    body.className = "ast-children";
    attachWhenDropTarget(body, ruleIdx, [...path, "not"]);
    if (node.not) {
      body.appendChild(renderAstNode(rule, ruleIdx, node.not, [...path, "not"]));
    } else {
      body.innerHTML = `<span class="empty-drop-hint">Drop a condition or block to negate</span>`;
    }

    box.append(hdr, body);
    return box;
  }

  // ALL (AND) or ANY (OR) container
  const op = Array.isArray(node.all) ? "all" : "any";
  const children = node[op] || [];
  const box = document.createElement("div");
  box.className = `ast-group ast-group-${op}`;
  box.draggable = path.length > 0;
  if (path.length > 0) {
    box.addEventListener("dragstart", (e) => {
      e.stopPropagation();
      state.dragPayload = { source: "ast", ruleIdx, path };
      e.dataTransfer.setData("text/plain", JSON.stringify(state.dragPayload));
      e.dataTransfer.effectAllowed = "move";
    });
  }

  const hdr = document.createElement("div");
  hdr.className = "ast-group-header";

  const title = document.createElement("div");
  title.className = "ast-group-title";
  const toggleBtn = document.createElement("button");
  toggleBtn.className = `ast-toggle-btn tag-${op}`;
  toggleBtn.textContent = op === "all" ? "AND (ALL)" : "OR (ANY)";
  toggleBtn.title = "Click to toggle between AND and OR";
  toggleBtn.onclick = (e) => {
    e.stopPropagation();
    const other = op === "all" ? "any" : "all";
    setAstNodeByPath(rule, path, { [other]: deepClone(children) });
    renderRulesList();
    scheduleValidation();
  };
  title.appendChild(toggleBtn);
  const hint = document.createElement("span");
  hint.className = "muted";
  hint.textContent = op === "all" ? "Click badge to toggle · Drop blocks below" : "Click badge to toggle · Drop blocks below";
  title.appendChild(hint);

  const btns = document.createElement("div");
  btns.className = "btn-row";
  const notWrap = document.createElement("button");
  notWrap.className = "mini-btn";
  notWrap.textContent = "Wrap NOT";
  notWrap.onclick = (e) => {
    e.stopPropagation();
    setAstNodeByPath(rule, path, { not: deepClone(node) });
    renderRulesList();
    scheduleValidation();
  };
  btns.appendChild(notWrap);

  if (path.length > 0) {
    const rmBtn = document.createElement("button");
    rmBtn.className = "mini-btn danger";
    rmBtn.textContent = "×";
    rmBtn.onclick = (e) => {
      e.stopPropagation();
      removeAstNodeByPath(rule, path);
      renderRulesList();
      scheduleValidation();
    };
    btns.appendChild(rmBtn);
  }

  hdr.append(title, btns);

  const hasNestedContainer = children.some((c) => c && (c.all || c.any || c.not !== undefined));
  const body = document.createElement("div");
  body.className = `ast-children ${hasNestedContainer ? "vertical" : ""}`;
  attachWhenDropTarget(body, ruleIdx, [...path, op]);

  if (children.length === 0) {
    body.innerHTML = `<span class="empty-drop-hint">Drop conditions or nested logic blocks here</span>`;
  } else {
    children.forEach((child, idx) => {
      body.appendChild(renderAstNode(rule, ruleIdx, child, [...path, op, idx]));
    });
  }

  box.append(hdr, body);
  return box;
}

function attachWhenDropTarget(el, targetRuleIdx, targetPath) {
  el.addEventListener("dragover", (e) => {
    const p = state.dragPayload;
    if (!p || p.kind === "consequent") return;
    e.preventDefault();
    e.stopPropagation();
    el.classList.add("drop-active");
  });

  el.addEventListener("dragleave", (e) => {
    e.stopPropagation();
    el.classList.remove("drop-active");
  });

  el.addEventListener("drop", (e) => {
    e.preventDefault();
    e.stopPropagation();
    el.classList.remove("drop-active");
    const payload = state.dragPayload;
    state.dragPayload = null;
    if (!payload || payload.kind === "consequent") return;

    const targetRule = state.config.rules[targetRuleIdx];
    let newNode = null;

    if (payload.source === "palette") {
      if (payload.kind === "condition") {
        newNode = { var: payload.var, term: payload.term };
      } else if (payload.kind === "logic") {
        if (payload.op === "not") newNode = { not: null };
        else newNode = { [payload.op]: [] };
      }
    } else if (payload.source === "ast") {
      // Prevent dropping a block inside itself
      if (payload.ruleIdx === targetRuleIdx && isDescendantPath(payload.path, targetPath)) {
        return;
      }
      const srcRule = state.config.rules[payload.ruleIdx];
      newNode = deepClone(getAstNodeByPath(srcRule.when, payload.path));
      // Insert first, or remove carefully depending on index ordering
      if (payload.ruleIdx === targetRuleIdx) {
        // Handle same-rule move safely by cloning & removing source
        insertIntoWhen(targetRule, targetPath, newNode);
        // If targetPath was earlier in same array, adjust removal? Simpler: check if same parent array
        const srcParent = payload.path.slice(0, -1);
        const sameParent =
          srcParent.length === targetPath.length &&
          srcParent.every((s, i) => s === targetPath[i]);
        if (sameParent) {
          // Since insert appended at end, source index did not shift!
          removeAstNodeByPath(srcRule, payload.path);
        } else {
          // Remove source if still valid
          removeAstNodeByPath(srcRule, payload.path);
        }
        renderRulesList();
        scheduleValidation();
        return;
      } else {
        removeAstNodeByPath(srcRule, payload.path);
      }
    }

    if (newNode) {
      insertIntoWhen(targetRule, targetPath, newNode);
      renderRulesList();
      scheduleValidation();
    }
  });
}

function insertIntoWhen(rule, targetPath, newNode) {
  if (targetPath.length === 0) {
    // Dropped on root zone
    if (!rule.when || (Array.isArray(rule.when.all) && rule.when.all.length === 0)) {
      rule.when = newNode;
    } else if (Array.isArray(rule.when.all)) {
      rule.when.all.push(newNode);
    } else if (Array.isArray(rule.when.any)) {
      rule.when.any.push(newNode);
    } else {
      rule.when = { all: [rule.when, newNode] };
    }
    return;
  }

  const last = targetPath[targetPath.length - 1];
  if (last === "not") {
    const parent = getAstNodeByPath(rule.when, targetPath.slice(0, -1));
    parent.not = newNode;
    return;
  }

  const targetArr = getAstNodeByPath(rule.when, targetPath);
  if (Array.isArray(targetArr)) {
    targetArr.push(newNode);
  }
}

function attachThenDropTarget(el, targetRuleIdx) {
  el.addEventListener("dragover", (e) => {
    const p = state.dragPayload;
    if (!p || p.kind !== "consequent") return;
    e.preventDefault();
    e.stopPropagation();
    el.classList.add("drop-active");
  });
  el.addEventListener("dragleave", () => el.classList.remove("drop-active"));
  el.addEventListener("drop", (e) => {
    e.preventDefault();
    e.stopPropagation();
    el.classList.remove("drop-active");
    const p = state.dragPayload;
    state.dragPayload = null;
    if (!p || p.kind !== "consequent") return;

    const rule = state.config.rules[targetRuleIdx];
    rule.then = rule.then || {};
    rule.then[p.var] = p.term;
    renderRulesList();
    scheduleValidation();
  });
}

// ============================================================================
// TAB 2: Variables & Membership Function Editor
// ============================================================================

function addVariable(kind) {
  const list = state.config[kind];
  const prefix = kind === "inputs" ? "input" : "output";
  let n = list.length + 1;
  while (list.some((v) => v.name === `${prefix}_${n}`)) n++;

  const newVar = {
    name: `${prefix}_${n}`,
    range: [0, 10],
    terms: [
      { name: "low", fn: "trimf", params: [0, 0, 5] },
      { name: "medium", fn: "trimf", params: [0, 5, 10] },
      { name: "high", fn: "trimf", params: [5, 10, 10] },
    ],
  };
  if (kind === "outputs") {
    newVar.defuzzify_method = state.config.settings?.default_defuzzify_method || "centroid";
  } else {
    state.simInputs[newVar.name] = 5;
  }

  list.push(newVar);
  state.selectedVar = { kind, index: list.length - 1 };
  renderAll();
  scheduleValidation();
}

function renderVariablesSidebar() {
  $("badge-vars").textContent = (state.config.inputs || []).length + (state.config.outputs || []).length;
  for (const kind of ["inputs", "outputs"]) {
    const box = $(kind === "inputs" ? "inputs-list" : "outputs-list");
    box.innerHTML = "";
    (state.config[kind] || []).forEach((v, idx) => {
      const item = document.createElement("div");
      const isSelected = state.selectedVar.kind === kind && state.selectedVar.index === idx;
      item.className = `var-nav-item ${isSelected ? "active" : ""}`;
      item.innerHTML = `<span>${escapeHtml(v.name)}</span><span class="var-nav-meta">[${v.range[0]}, ${v.range[1]}] · ${v.terms.length}t</span>`;
      item.onclick = () => {
        state.selectedVar = { kind, index: idx };
        renderVariablesSidebar();
        renderVariableEditor();
      };
      box.appendChild(item);
    });
  }
}

async function renderVariableEditor() {
  const host = $("variable-editor");
  const { kind, index } = state.selectedVar;
  const list = state.config[kind] || [];
  const variable = list[index];

  if (!variable) {
    host.innerHTML = `<div class="empty-drop-hint">Select or add a variable on the left to edit its membership functions.</div>`;
    return;
  }

  const isOutput = kind === "outputs";
  host.innerHTML = `
    <div class="var-editor-header">
      <div>
        <h2>${escapeHtml(variable.name)} <span class="muted">(${isOutput ? "Output" : "Input"})</span></h2>
      </div>
      <div class="btn-row">
        <button id="btn-add-term" class="btn btn-sm btn-secondary">+ Add Term</button>
        <button id="btn-delete-var" class="btn btn-sm btn-danger">Delete Variable</button>
      </div>
    </div>

    <div class="var-form-grid">
      <label class="field-label">Variable Name
        <input id="edit-var-name" type="text" value="${escapeHtml(variable.name)}" />
      </label>
      <label class="field-label">Range Min
        <input id="edit-var-min" type="number" step="any" value="${variable.range[0]}" />
      </label>
      <label class="field-label">Range Max
        <input id="edit-var-max" type="number" step="any" value="${variable.range[1]}" />
      </label>
      <label class="field-label">Unit (optional)
        <input id="edit-var-unit" type="text" value="${escapeHtml(variable.unit || "")}" placeholder="e.g. %, km/h, m" />
      </label>
      ${
        isOutput
          ? `<label class="field-label">Defuzzification Method
              <select id="edit-var-defuzz" class="select-control">
                ${["centroid", "bisector", "mom", "som", "lom"]
                  .map(
                    (m) =>
                      `<option value="${m}" ${(variable.defuzzify_method || state.config.settings.default_defuzzify_method) === m ? "selected" : ""}>${m}</option>`
                  )
                  .join("")}
              </select>
            </label>`
          : ""
      }
    </div>

    <div class="chart-box" id="var-preview-chart"></div>
    <div class="rule-section-label">Linguistic Terms &amp; Membership Functions</div>
    <div id="terms-table" class="terms-table"></div>
  `;

  // Bind variable fields
  $("edit-var-name").onchange = (e) => {
    const oldName = variable.name;
    const newName = e.target.value.trim();
    if (!newName || newName === oldName) return;
    variable.name = newName;
    if (!isOutput && oldName in state.simInputs) {
      state.simInputs[newName] = state.simInputs[oldName];
      delete state.simInputs[oldName];
    }
    renderAll();
    scheduleValidation();
  };

  $("edit-var-min").onchange = (e) => {
    variable.range[0] = parseFloat(e.target.value);
    renderVariablesSidebar();
    updateVariablePreviewChart(variable);
    scheduleValidation();
  };
  $("edit-var-max").onchange = (e) => {
    variable.range[1] = parseFloat(e.target.value);
    renderVariablesSidebar();
    updateVariablePreviewChart(variable);
    scheduleValidation();
  };
  $("edit-var-unit").oninput = (e) => {
    variable.unit = e.target.value.trim() || undefined;
    scheduleValidation();
  };
  if (isOutput) {
    $("edit-var-defuzz").onchange = (e) => {
      variable.defuzzify_method = e.target.value;
      scheduleValidation();
    };
  }

  $("btn-delete-var").onclick = () => {
    list.splice(index, 1);
    state.selectedVar = { kind, index: Math.max(0, index - 1) };
    renderAll();
    scheduleValidation();
  };

  $("btn-add-term").onclick = () => {
    variable.terms.push({
      name: `term_${variable.terms.length + 1}`,
      fn: "trimf",
      params: defaultParamsForMf("trimf", variable.range),
    });
    renderVariableEditor();
    renderPalette();
    scheduleValidation();
  };

  renderTermsTable(variable);
  await updateVariablePreviewChart(variable);
}

function renderTermsTable(variable) {
  const table = $("terms-table");
  table.innerHTML = "";

  variable.terms.forEach((term, tIdx) => {
    const row = document.createElement("div");
    row.className = "term-row";

    const nameIn = document.createElement("input");
    nameIn.type = "text";
    nameIn.value = term.name;
    nameIn.onchange = (e) => {
      term.name = e.target.value.trim() || term.name;
      renderPalette();
      updateVariablePreviewChart(variable);
      scheduleValidation();
    };

    const fnSel = document.createElement("select");
    fnSel.className = "select-control";
    for (const fn of Object.keys(MF_PARAM_LABELS)) {
      const opt = document.createElement("option");
      opt.value = fn;
      opt.textContent = fn;
      if (fn === term.fn) opt.selected = true;
      fnSel.appendChild(opt);
    }
    fnSel.onchange = (e) => {
      term.fn = e.target.value;
      term.params = defaultParamsForMf(term.fn, variable.range);
      renderTermsTable(variable);
      updateVariablePreviewChart(variable);
      scheduleValidation();
    };

    const paramsWrap = document.createElement("div");
    paramsWrap.className = "params-inline";
    const labels = MF_PARAM_LABELS[term.fn] || [];
    labels.forEach((lbl, pIdx) => {
      const pBox = document.createElement("label");
      pBox.className = "param-box";
      pBox.innerHTML = `<span>${lbl}</span>`;
      const pIn = document.createElement("input");
      pIn.type = "number";
      pIn.step = "any";
      pIn.value = term.params[pIdx] ?? 0;
      pIn.onchange = (e) => {
        term.params[pIdx] = parseFloat(e.target.value);
        updateVariablePreviewChart(variable);
        scheduleValidation();
      };
      pBox.appendChild(pIn);
      paramsWrap.appendChild(pBox);
    });

    const delBtn = document.createElement("button");
    delBtn.className = "btn btn-sm btn-danger";
    delBtn.textContent = "×";
    delBtn.onclick = () => {
      variable.terms.splice(tIdx, 1);
      renderTermsTable(variable);
      renderPalette();
      updateVariablePreviewChart(variable);
      scheduleValidation();
    };

    row.append(nameIn, fnSel, paramsWrap, delBtn);
    table.appendChild(row);
  });
}

async function updateVariablePreviewChart(variable) {
  const chartBox = $("var-preview-chart");
  if (!chartBox) return;
  try {
    const res = await backendPreviewVariable(variable, 121);
    if (!res.ok) {
      chartBox.innerHTML = `<div class="error-text">Preview error: ${escapeHtml(res.error)}</div>`;
      return;
    }
    chartBox.innerHTML = buildMembershipSvg({
      universe: res.universe,
      terms: res.terms,
      title: `${variable.name}${variable.unit ? ` (${variable.unit})` : ""}`,
      height: 220,
    });
  } catch (err) {
    chartBox.innerHTML = `<div class="error-text">${escapeHtml(err.message)}</div>`;
  }
}

// ============================================================================
// TAB 3: Live Simulator
// ============================================================================

function renderSimSliders() {
  const box = $("sim-sliders");
  box.innerHTML = "";

  for (const v of state.config.inputs || []) {
    const [lo, hi] = v.range;
    const step = (hi - lo) / 200;
    const curVal = state.simInputs[v.name] ?? +((lo + hi) / 2).toFixed(4);
    state.simInputs[v.name] = curVal;

    const card = document.createElement("div");
    card.className = "slider-card";
    card.dataset.varName = v.name;

    const top = document.createElement("div");
    top.className = "slider-top";
    top.innerHTML = `<span class="slider-name">${escapeHtml(v.name)} <span class="muted">${escapeHtml(v.unit || "")}</span></span>`;

    const numIn = document.createElement("input");
    numIn.type = "number";
    numIn.className = "slider-num";
    numIn.step = "any";
    numIn.min = lo;
    numIn.max = hi;
    numIn.value = curVal;

    const rangeIn = document.createElement("input");
    rangeIn.type = "range";
    rangeIn.className = "slider-range";
    rangeIn.min = lo;
    rangeIn.max = hi;
    rangeIn.step = step > 0 ? step : 0.01;
    rangeIn.value = curVal;

    const syncVal = (raw) => {
      const num = parseFloat(raw);
      if (Number.isNaN(num)) return;
      state.simInputs[v.name] = num;
      numIn.value = +num.toFixed(4);
      rangeIn.value = num;
      scheduleSimulation();
    };
    rangeIn.addEventListener("input", (e) => syncVal(e.target.value));
    numIn.addEventListener("input", (e) => syncVal(e.target.value));

    top.appendChild(numIn);

    const bounds = document.createElement("div");
    bounds.className = "slider-bounds";
    bounds.innerHTML = `<span>${lo}</span><span>${hi}</span>`;

    const badges = document.createElement("div");
    badges.className = "fuzz-badges";
    badges.id = `fuzz-badges-${v.name}`;

    card.append(top, rangeIn, bounds, badges);
    box.appendChild(card);
  }
}

function scheduleSimulation(immediate = false) {
  clearTimeout(simTimer);
  simTimer = setTimeout(runSimulation, immediate ? 0 : 90);
}

async function runSimulation() {
  if (!state.config) return;
  try {
    const res = await backendCompute(state.config, state.simInputs);
    state.simResult = res;
    renderSimResults(res);
  } catch (err) {
    $("sim-warnings").textContent = `Cannot run inference: ${err.message}`;
    $("sim-warnings").classList.remove("hidden");
  }
}

function renderSimResults(res) {
  // Warnings
  const warnBox = $("sim-warnings");
  if (res.warnings && res.warnings.length > 0) {
    warnBox.innerHTML = res.warnings.map((w) => `<div>⚠ ${escapeHtml(w)}</div>`).join("");
    warnBox.classList.remove("hidden");
  } else {
    warnBox.classList.add("hidden");
  }

  // Fuzzification badges under sliders
  for (const [varName, termMap] of Object.entries(res.fuzzified_inputs || {})) {
    const el = document.getElementById(`fuzz-badges-${varName}`);
    if (!el) continue;
    el.innerHTML = Object.entries(termMap)
      .map(([t, score]) => {
        const cls = score > 0.001 ? "fuzz-badge" : "fuzz-badge zero";
        return `<span class="${cls}">${escapeHtml(t)}: ${score.toFixed(2)}</span>`;
      })
      .join("");
  }

  // Output Metric Cards
  const cardsBox = $("sim-output-cards");
  cardsBox.innerHTML = "";
  for (const outVar of state.config.outputs || []) {
    const curve = res.output_curves[outVar.name];
    if (!curve) continue;
    const card = document.createElement("div");
    card.className = "output-metric-card";
    card.innerHTML = `
      <div class="metric-label">${escapeHtml(outVar.name)}</div>
      <div class="metric-value">${curve.crisp.toFixed(3)}<span class="metric-unit">${escapeHtml(outVar.unit || "")}</span></div>
      <div class="metric-meta">
        <span>Method: ${escapeHtml(curve.defuzzify_method)}</span>
        <span style="color:${curve.fired ? "#6ee7b7" : "#fbbf24"}">${curve.fired ? "Fired" : "Default"}</span>
      </div>
    `;
    cardsBox.appendChild(card);
  }

  // Output Defuzzification SVG Charts
  const chartsBox = $("sim-output-charts");
  chartsBox.innerHTML = "";
  for (const outVar of state.config.outputs || []) {
    const curve = res.output_curves[outVar.name];
    if (!curve) continue;
    const card = document.createElement("div");
    card.className = "sim-chart-card";
    card.innerHTML = `<h3>${escapeHtml(outVar.name)} — Aggregated &amp; Defuzzified (${curve.crisp.toFixed(3)}${outVar.unit ? " " + escapeHtml(outVar.unit) : ""})</h3>`;
    const svgWrap = document.createElement("div");
    svgWrap.innerHTML = buildMembershipSvg({
      universe: curve.universe,
      terms: curve.terms,
      aggregated: curve.aggregated,
      crisp: curve.crisp,
      height: 205,
    });
    card.appendChild(svgWrap);
    chartsBox.appendChild(card);
  }

  // Rule Activation Table
  const rulesBox = $("sim-rules-table");
  const sorted = [...(res.rule_activations || [])].sort((a, b) => b.strength - a.strength);
  rulesBox.innerHTML = sorted
    .map((r) => {
      const pct = Math.round(r.strength * 100);
      const thenTxt = Object.entries(r.then)
        .map(([k, v]) => `${k}=${v}`)
        .join(", ");
      return `
        <div class="sim-rule-row" style="opacity:${r.strength > 0 ? 1 : 0.45}">
          <div><strong>${escapeHtml(r.name)}</strong><div class="muted">${escapeHtml(thenTxt)}</div></div>
          <div style="font-family: ui-monospace, monospace; font-size: 11.5px; color: #cbd5e1;">${escapeHtml(r.expression)}</div>
          <div class="strength-bar-wrap">
            <div class="strength-bar-bg"><div class="strength-bar-fill" style="width:${pct}%"></div></div>
            <span class="strength-val">${r.strength.toFixed(2)}</span>
          </div>
        </div>
      `;
    })
    .join("");
}

// ============================================================================
// Pure SVG Membership & Defuzzification Chart Renderer
// ============================================================================

function buildMembershipSvg({ universe, terms, aggregated = null, crisp = null, height = 210 }) {
  const W = 640;
  const H = height;
  const padL = 42;
  const padR = 16;
  const padT = 24;
  const padB = 30;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const xMin = universe[0];
  const xMax = universe[universe.length - 1];
  const xSpan = xMax - xMin || 1;

  const sx = (x) => padL + ((x - xMin) / xSpan) * plotW;
  const sy = (y) => padT + (1 - y) * plotH;

  const lines = [];
  // Horizontal grid
  for (const gy of [0, 0.25, 0.5, 0.75, 1.0]) {
    const y = sy(gy);
    lines.push(`<line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="#1e293b" stroke-width="1" />`);
    if (gy === 0 || gy === 0.5 || gy === 1.0) {
      lines.push(`<text x="${padL - 8}" y="${y + 4}" fill="#64748b" font-size="10.5" text-anchor="end">${gy.toFixed(1)}</text>`);
    }
  }

  // X-axis ticks
  for (let i = 0; i <= 4; i++) {
    const val = xMin + (xSpan * i) / 4;
    const x = sx(val);
    lines.push(`<line x1="${x}" y1="${padT}" x2="${x}" y2="${H - padB}" stroke="#1e293b" stroke-width="1" />`);
    const formatted = Math.abs(val) >= 100 ? val.toFixed(0) : +val.toFixed(2);
    lines.push(`<text x="${x}" y="${H - 10}" fill="#94a3b8" font-size="10.5" text-anchor="middle">${formatted}</text>`);
  }

  // Term curves & legend
  const termEntries = Object.entries(terms || {});
  let legendX = padL;
  termEntries.forEach(([name, vals], idx) => {
    const color = CURVE_COLORS[idx % CURVE_COLORS.length];
    const pts = universe.map((x, i) => `${sx(x).toFixed(1)},${sy(vals[i]).toFixed(1)}`).join(" ");
    const dash = aggregated ? 'stroke-dasharray="4 3" opacity="0.7"' : "";
    lines.push(`<polyline fill="none" stroke="${color}" stroke-width="${aggregated ? 1.6 : 2.3}" ${dash} points="${pts}" />`);
    if (!aggregated) {
      const polyPts = `${sx(xMin).toFixed(1)},${sy(0).toFixed(1)} ${pts} ${sx(xMax).toFixed(1)},${sy(0).toFixed(1)}`;
      lines.push(`<polygon fill="${color}" fill-opacity="0.09" points="${polyPts}" />`);
    }
    lines.push(`<rect x="${legendX}" y="6" width="9" height="9" rx="2" fill="${color}" />`);
    lines.push(`<text x="${legendX + 13}" y="14" fill="#cbd5e1" font-size="11">${escapeHtml(name)}</text>`);
    legendX += 26 + name.length * 6.5;
  });

  // Aggregated fuzzy output area
  if (aggregated && aggregated.length === universe.length) {
    const pts = universe.map((x, i) => `${sx(x).toFixed(1)},${sy(aggregated[i]).toFixed(1)}`).join(" ");
    const polyPts = `${sx(xMin).toFixed(1)},${sy(0).toFixed(1)} ${pts} ${sx(xMax).toFixed(1)},${sy(0).toFixed(1)}`;
    lines.push(`<polygon fill="#f59e0b" fill-opacity="0.34" points="${polyPts}" />`);
    lines.push(`<polyline fill="none" stroke="#fbbf24" stroke-width="2.2" points="${pts}" />`);
  }

  // Crisp defuzzified vertical marker
  if (crisp !== null && !Number.isNaN(crisp)) {
    const cx = sx(Math.min(Math.max(crisp, xMin), xMax));
    lines.push(`<line x1="${cx.toFixed(1)}" y1="${padT}" x2="${cx.toFixed(1)}" y2="${H - padB}" stroke="#f43f5e" stroke-width="2.4" />`);
    lines.push(`<circle cx="${cx.toFixed(1)}" cy="${sy(0).toFixed(1)}" r="4.5" fill="#f43f5e" />`);
  }

  return `<svg viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg">${lines.join("")}</svg>`;
}

// ============================================================================
// TAB 4: YAML & Python/CLI Snippets
// ============================================================================

function updateCodeSnippets() {
  if (!state.config) return;
  const slug = (state.config.name || "my_system")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_|_$/g, "");
  const sampleInputs = {};
  for (const v of state.config.inputs || []) {
    sampleInputs[v.name] = state.simInputs[v.name] ?? +((v.range[0] + v.range[1]) / 2).toFixed(2);
  }
  const pyInputs = JSON.stringify(sampleInputs, null, 4);
  $("python-snippet").textContent = `from fuzzy_expert import FuzzySystem

system = FuzzySystem.from_yaml("${slug}.yml")

outputs = system.compute(${pyInputs})
print(outputs)

# Detailed trace (fuzzified inputs, rule strengths, defuzzified curves)
detailed = system.compute_detailed(${pyInputs})
for r in detailed.rule_activations:
    if r.strength > 0:
        print(f"{r.name}: {r.strength:.3f} -> {r.then}")`;

  $("cli-snippet").textContent = `fuzzy-expert validate ${slug}.yml
fuzzy-expert compute ${slug}.yml --inputs '${JSON.stringify(sampleInputs)}'
fuzzy-expert plot ${slug}.yml --out-dir ./plots --inputs '${JSON.stringify(sampleInputs)}'`;
}

// Boot
document.addEventListener("DOMContentLoaded", initApp);
