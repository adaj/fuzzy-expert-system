/* ============================================================================
   Fuzzy Studio v3 — Next-Gen Mamdani Fuzzy Expert System Workbench
   Pure vanilla JS + interactive SVG, compatible with FastAPI & GitHub Pages
   ============================================================================ */

const PALETTES = [
  { id: "celadon", label: "Celadon" },
  { id: "navy", label: "Navy" },
  { id: "crimson", label: "Crimson" },
  { id: "grey", label: "Grey" },
];

const MF_SHAPES = {
  trimf: { label: "Triangular (trimf)", params: ["start", "peak", "end"] },
  trapmf: { label: "Trapezoidal (trapmf)", params: ["start", "flat L", "flat R", "end"] },
  gaussmf: { label: "Gaussian (gaussmf)", params: ["center", "spread σ"] },
  gbellmf: { label: "Bell (gbellmf)", params: ["width", "slope", "center"] },
  smf: { label: "S-Curve (smf)", params: ["start", "end"] },
  zmf: { label: "Z-Curve (zmf)", params: ["start", "end"] },
};

const DEFUZZ_LABELS = {
  centroid: "Centroid (Center of Gravity)",
  bisector: "Bisector (Equal Area)",
  mom: "Mean of Maximum (mom)",
  som: "Smallest of Maximum (som)",
  lom: "Largest of Maximum (lom)",
};

const SERIES_VARS = [
  "var(--chart-series-0)",
  "var(--chart-series-1)",
  "var(--chart-series-2)",
  "var(--chart-series-3)",
  "var(--chart-series-4)",
  "var(--chart-series-5)",
  "var(--chart-series-6)",
  "var(--chart-series-7)",
];

const state = {
  mode: "server",
  palette: "celadon",
  theme: "light",
  examples: [],
  staticExamples: {},
  activePresetId: null,
  config: null,
  yamlText: "",
  yamlDirty: false,
  valid: true,
  errors: [],
  activeView: "rules",
  dockOpen: false, // Closed by default for a calm, uncluttered canvas
  dockRuleScoped: false,
  paletteCollapsed: false,
  paletteTab: "inputs",
  paletteFilter: "",
  rulesFilter: "",
  codeTab: "yaml",
  kmeansTab: "simulate",
  selectedVar: { kind: "inputs", index: 0 },
  activeRuleIdx: 0,
  collapsedRules: new Set(),
  textModeRules: new Set(),
  showInactiveTrace: false,
  expandedIdleOutputs: new Set(),
  simInputs: {},
  simResult: null,
  dragPayload: null,
  dropTarget: null,
  undoStack: [],
  redoStack: [],
  lastDistFit: null,
};

let validateTimer = null;
let simTimer = null;
let toastTimer = null;
let valReqSeq = 0;
let simReqSeq = 0;
let svgUid = 0;

// ============================================================================
// Utilities & AST Helpers
// ============================================================================

const $ = (id) => document.getElementById(id);
const deepClone = (obj) => JSON.parse(JSON.stringify(obj));

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function fmtNum(n, maxDec = 4) {
  if (!Number.isFinite(n)) return "0";
  return String(+Number(n).toFixed(maxDec));
}

function niceStep(lo, hi, targetSteps = 200) {
  const raw = (hi - lo) / targetSteps;
  if (!(raw > 0)) return 0.01;
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const norm = raw / mag;
  const nice = norm <= 1.5 ? 1 : norm <= 3.5 ? 2 : norm <= 7.5 ? 5 : 10;
  return +(nice * mag).toPrecision(6);
}

function slugify(str) {
  return (
    String(str || "fuzzy_model")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_|_$/g, "") || "fuzzy_model"
  );
}

function showToast(msg) {
  const el = $("toast");
  el.textContent = msg;
  el.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add("hidden"), 2300);
}

function walkAst(node, fn) {
  if (!node || typeof node !== "object") return;
  fn(node);
  if (node.not) walkAst(node.not, fn);
  if (Array.isArray(node.all)) node.all.forEach((c) => walkAst(c, fn));
  if (Array.isArray(node.any)) node.any.forEach((c) => walkAst(c, fn));
}

function collectRuleInputs(rule) {
  const set = new Set();
  if (rule?.when) walkAst(rule.when, (n) => { if (n.var) set.add(n.var); });
  return set;
}

function cascadeVarRename(oldName, newName, isOutput) {
  for (const r of state.config.rules || []) {
    if (!isOutput) {
      walkAst(r.when, (n) => { if (n.var === oldName) n.var = newName; });
    } else if (r.then && oldName in r.then) {
      r.then[newName] = r.then[oldName];
      delete r.then[oldName];
    }
  }
}

function cascadeTermRename(varName, oldTerm, newTerm, isOutput) {
  for (const r of state.config.rules || []) {
    if (!isOutput) {
      walkAst(r.when, (n) => { if (n.var === varName && n.term === oldTerm) n.term = newTerm; });
    } else if (r.then && r.then[varName] === oldTerm) {
      r.then[varName] = newTerm;
    }
  }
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
  return "(empty)";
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
  parent[path[path.length - 1]] = newValue;
}

function pruneAst(node, isRoot = true) {
  if (!node || typeof node !== "object") return null;
  if (node.var && node.term) return node;
  if ("not" in node) {
    if (node.not === null) return isRoot ? { not: null } : node;
    const inner = pruneAst(node.not, false);
    return inner ? { not: inner } : null;
  }
  const op = Array.isArray(node.all) ? "all" : Array.isArray(node.any) ? "any" : null;
  if (!op) return null;
  const cleaned = [];
  for (const c of node[op]) {
    const pc = pruneAst(c, false);
    if (pc) cleaned.push(pc);
  }
  if (cleaned.length === 0) return isRoot ? { [op]: [] } : null;
  return { [op]: cleaned };
}

function removeAstNodeByPath(rule, path) {
  if (path.length === 0) {
    rule.when = { all: [] };
    return;
  }
  const parentPath = path.slice(0, -1);
  const last = path[path.length - 1];
  const parent = getAstNodeByPath(rule.when, parentPath);
  if (Array.isArray(parent)) parent.splice(last, 1);
  else if (last === "not") {
    removeAstNodeByPath(rule, parentPath);
    return;
  }
  rule.when = pruneAst(rule.when, true) || { all: [] };
}

function purgeMovingNode(rule) {
  function strip(node) {
    if (!node || typeof node !== "object") return null;
    if (node.__moving) return null;
    if ("not" in node) {
      if (node.not && node.not.__moving) return null;
      return { not: node.not ? strip(node.not) : null };
    }
    if (Array.isArray(node.all)) return { all: node.all.map(strip).filter(Boolean) };
    if (Array.isArray(node.any)) return { any: node.any.map(strip).filter(Boolean) };
    return node;
  }
  rule.when = pruneAst(strip(rule.when), true) || { all: [] };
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
// Palette & Theme Switching (Logo Click Cycles Celadon -> Navy -> Crimson -> Grey)
// ============================================================================

function initAppearance() {
  const savedPal = localStorage.getItem("fuzzy-studio-palette");
  const savedTheme = localStorage.getItem("fuzzy-studio-theme");
  applyPalette(PALETTES.some((p) => p.id === savedPal) ? savedPal : "celadon", false);
  applyTheme(savedTheme === "dark" ? "dark" : "light", false);
}

function applyPalette(paletteId, notify = true) {
  state.palette = paletteId;
  document.documentElement.setAttribute("data-palette", paletteId);
  localStorage.setItem("fuzzy-studio-palette", paletteId);
  document.querySelectorAll(".palette-dot-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.palette === paletteId);
  });
  if (notify) {
    const info = PALETTES.find((p) => p.id === paletteId);
    showToast(`Theme palette: ${info ? info.label : paletteId}`);
  }
}

function cyclePalette() {
  const idx = PALETTES.findIndex((p) => p.id === state.palette);
  const next = PALETTES[(idx + 1) % PALETTES.length];
  applyPalette(next.id, true);
}

function applyTheme(theme, notify = false) {
  state.theme = theme;
  if (theme === "dark") {
    document.documentElement.setAttribute("data-theme", "dark");
    $("theme-mode-text").textContent = "Dark";
  } else {
    document.documentElement.removeAttribute("data-theme");
    $("theme-mode-text").textContent = "Light";
  }
  localStorage.setItem("fuzzy-studio-theme", theme);
  if (notify) showToast(`Appearance: ${theme === "dark" ? "Dark" : "Light"}`);
}

// ============================================================================
// Undo / Redo History
// ============================================================================

function pushHistory() {
  if (!state.config) return;
  state.undoStack.push(deepClone(state.config));
  if (state.undoStack.length > 40) state.undoStack.shift();
  state.redoStack = [];
  updateUndoButtons();
}

function undo() {
  if (state.undoStack.length === 0) return;
  state.redoStack.push(deepClone(state.config));
  state.config = state.undoStack.pop();
  state.yamlDirty = false;
  updateUndoButtons();
  renderAll();
  scheduleValidation(true);
  showToast("Undone");
}

function redo() {
  if (state.redoStack.length === 0) return;
  state.undoStack.push(deepClone(state.config));
  state.config = state.redoStack.pop();
  state.yamlDirty = false;
  updateUndoButtons();
  renderAll();
  scheduleValidation(true);
  showToast("Redone");
}

function updateUndoButtons() {
  const hasUndo = state.undoStack.length > 0;
  const hasRedo = state.redoStack.length > 0;
  $("btn-undo").classList.toggle("hidden", !hasUndo && !hasRedo);
  $("btn-redo").classList.toggle("hidden", !hasUndo && !hasRedo);
  $("btn-undo").disabled = !hasUndo;
  $("btn-redo").disabled = !hasRedo;
}

// ============================================================================
// Hybrid Backend Adapter (FastAPI / scikit-fuzzy OR Static Browser Engine)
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
      $("engine-mode-label").textContent = "scikit-fuzzy (Python)";
      return await res.json();
    }
  } catch (_) {}

  state.mode = "static";
  $("engine-mode-label").textContent = "Browser Engine";
  const manifest = await apiJson("examples/manifest.json");
  state.staticExamples = {};
  const list = [];
  for (const item of manifest.examples || []) {
    state.staticExamples[item.id] = item;
    list.push({ id: item.id, filename: item.filename, name: item.name, description: item.description });
  }
  return { examples: list, initial: null };
}

async function backendGetExample(exampleId) {
  if (state.mode === "server") return apiJson(`api/examples/${encodeURIComponent(exampleId)}`);
  const ex = state.staticExamples[exampleId];
  if (!ex) throw new Error(`Example '${exampleId}' not found.`);
  return { id: ex.id, config: deepClone(ex.config), yaml: ex.yaml };
}

async function backendValidate({ config = null, yaml_text = null }) {
  if (state.mode === "server") {
    return apiJson("api/validate", { method: "POST", body: JSON.stringify({ config, yaml_text }) });
  }
  try {
    const raw = yaml_text !== null ? window.FuzzyClient.parseYaml(yaml_text) : config;
    return window.FuzzyClient.validateConfig(raw);
  } catch (err) {
    return { valid: false, errors: [err.message] };
  }
}

async function backendCompute(config, inputs) {
  if (state.mode === "server") {
    return apiJson("api/compute", { method: "POST", body: JSON.stringify({ config, inputs }) });
  }
  return window.FuzzyClient.computeDetailed(config, inputs);
}

async function backendParseExpression(expression) {
  if (state.mode === "server") {
    return apiJson("api/parse-expression", { method: "POST", body: JSON.stringify({ expression }) });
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

// ============================================================================
// Boot, Model Loading & Sync Loop
// ============================================================================

async function initApp() {
  initAppearance();
  bindEvents();
  syncWorkbenchClass();

  const data = await detectAndLoadExamples();
  state.examples = data.examples || [];
  renderPresetsMenu();

  if (data.initial) {
    loadConfigObject(data.initial.config, data.initial.yaml, null);
  } else if (state.examples.length > 0) {
    await loadExample(state.examples[0].id, true);
  }
}

function confirmDiscardIfDirty(actionLabel) {
  if (state.undoStack.length === 0 && !state.yamlDirty) return true;
  return window.confirm(`You have unsaved edits. Discard changes and ${actionLabel}?`);
}

function createBlankModelConfig() {
  return {
    name: "New Fuzzy Model",
    description: "",
    settings: { input_resolution: 101, output_resolution: 101, default_defuzzify_method: "centroid" },
    inputs: [
      {
        name: "input_1",
        range: [0, 10],
        terms: [
          { name: "low", fn: "trimf", params: [0, 0, 5] },
          { name: "medium", fn: "trimf", params: [0, 5, 10] },
          { name: "high", fn: "trimf", params: [5, 10, 10] },
        ],
      },
    ],
    outputs: [
      {
        name: "output_1",
        range: [0, 100],
        defuzzify_method: "centroid",
        terms: [
          { name: "low", fn: "trimf", params: [0, 0, 50] },
          { name: "medium", fn: "trimf", params: [0, 50, 100] },
          { name: "high", fn: "trimf", params: [50, 100, 100] },
        ],
      },
    ],
    rules: [
      { name: "rule_1", when: { var: "input_1", term: "high" }, then: { output_1: "high" } },
      { name: "rule_2", when: { var: "input_1", term: "low" }, then: { output_1: "low" } },
    ],
  };
}

function renderPresetsMenu() {
  const list = $("menu-presets-list");
  list.innerHTML = "";
  for (const ex of state.examples) {
    const btn = document.createElement("button");
    btn.className = `menu-item ${state.activePresetId === ex.id ? "active-preset" : ""}`;
    btn.textContent = ex.name;
    btn.onclick = () => {
      closeAllPopovers();
      loadExample(ex.id);
    };
    list.appendChild(btn);
  }
}

async function loadExample(exampleId, skipConfirm = false) {
  if (!skipConfirm && !confirmDiscardIfDirty("load this example")) return;
  const data = await backendGetExample(exampleId);
  loadConfigObject(data.config, data.yaml, exampleId);
  if (!skipConfirm) showToast(`Loaded ${data.config.name}`);
}

function loadConfigObject(cfg, yamlStr = "", presetId = null) {
  state.config = cfg;
  state.yamlText = yamlStr;
  state.yamlDirty = false;
  state.activePresetId = presetId;
  state.selectedVar = { kind: "inputs", index: 0 };
  state.activeRuleIdx = 0;
  state.textModeRules.clear();
  state.expandedIdleOutputs.clear();
  state.showInactiveTrace = false;
  state.rulesFilter = "";
  $("rules-filter-input").value = "";
  state.undoStack = [];
  state.redoStack = [];
  updateUndoButtons();

  // Auto-accordion on larger models (> 4 rules) so the entire rulebase is immediately scannable!
  state.collapsedRules.clear();
  const nRules = (cfg.rules || []).length;
  if (nRules > 4) {
    for (let i = 0; i < nRules; i++) state.collapsedRules.add(i);
  }

  state.simInputs = {};
  for (const v of cfg.inputs || []) {
    const [lo, hi] = v.range;
    state.simInputs[v.name] = +((lo + hi) / 2).toFixed(4);
  }

  $("system-name-input").value = cfg.name || "";
  $("setting-defuzz").value = cfg.settings?.default_defuzzify_method || "centroid";
  $("setting-in-res").value = cfg.settings?.input_resolution || 101;
  $("setting-out-res").value = cfg.settings?.output_resolution || 101;
  $("yaml-dirty-tag").classList.add("hidden");

  renderPresetsMenu();
  renderAll();
  scheduleValidation(true);
}

function scheduleValidation(immediate = false) {
  clearTimeout(validateTimer);
  validateTimer = setTimeout(runValidation, immediate ? 0 : 180);
}

async function runValidation() {
  if (!state.config) return;
  const reqId = ++valReqSeq;
  try {
    const res = await backendValidate({ config: state.config });
    if (reqId !== valReqSeq) return;
    state.valid = !!res.valid;
    state.errors = res.errors || [];
    if (res.yaml) {
      state.yamlText = res.yaml;
      if (!state.yamlDirty) $("yaml-textarea").value = res.yaml;
    }
    updateStatusIndicator();
    updateCodeSnippets();
    if (state.valid) {
      scheduleSimulation(true);
    } else {
      state.simResult = null;
      updateRuleStrengthBadges();
    }
  } catch (err) {
    if (reqId !== valReqSeq) return;
    state.valid = false;
    state.errors = [err.message];
    updateStatusIndicator();
  }
}

function scheduleSimulation(immediate = false) {
  clearTimeout(simTimer);
  simTimer = setTimeout(runSimulation, immediate ? 0 : 40);
}

async function runSimulation() {
  if (!state.config || !state.valid) return;
  const reqId = ++simReqSeq;
  try {
    const res = await backendCompute(state.config, state.simInputs);
    if (reqId !== simReqSeq) return;
    state.simResult = res;
    renderLiveSimulationSync(res);
  } catch (err) {
    if (reqId !== simReqSeq) return;
    const w = $("sim-warnings");
    if (w) {
      w.textContent = `Simulation error: ${err.message}`;
      w.classList.remove("hidden");
    }
  }
}

function runInstantLocalSimulation() {
  if (!state.config || !state.valid || !window.FuzzyClient) return;
  try {
    const res = window.FuzzyClient.computeDetailed(state.config, state.simInputs);
    state.simResult = res;
    renderLiveSimulationSync(res);
  } catch (_) {}
}

function renderLiveSimulationSync(res) {
  updateRuleStrengthBadges();
  renderDockOutputs(res);
  updateDockFuzzLines(res);
  updateVariableCrosshair();
  if (state.activeView === "simulator") renderFullSimResults(res);
}

function updateStatusIndicator() {
  const btn = $("status-trigger");
  const txt = $("status-text");
  const list = $("validation-list");
  const nIn = (state.config?.inputs || []).length;
  const nOut = (state.config?.outputs || []).length;
  const nRules = (state.config?.rules || []).length;

  $("badge-rules").textContent = nRules;
  $("badge-vars").textContent = nIn + nOut;

  if (state.valid) {
    btn.classList.remove("invalid");
    btn.classList.add("valid");
    txt.textContent = "Valid";
    btn.title = `Valid model (${nIn} inputs, ${nOut} outputs, ${nRules} rules)`;
    $("validation-bar").classList.add("hidden");
  } else {
    btn.classList.remove("valid");
    btn.classList.add("invalid");
    txt.textContent = `${state.errors.length} issue${state.errors.length === 1 ? "" : "s"}`;
    btn.title = "Click to toggle validation issues";
    $("validation-bar-title").textContent = `Validation Issues (${state.errors.length})`;
    list.innerHTML = "";
    for (const err of state.errors) {
      const li = document.createElement("li");
      const jumpBtn = document.createElement("button");
      jumpBtn.className = "validation-jump";
      jumpBtn.textContent = err;
      jumpBtn.onclick = () => jumpToErrorTarget(err);
      li.appendChild(jumpBtn);
      list.appendChild(li);
    }
  }
}

function jumpToErrorTarget(errText) {
  const ruleMatch = errText.match(/rule '([^']+)'/i);
  if (ruleMatch) {
    const idx = (state.config.rules || []).findIndex((r) => r.name === ruleMatch[1]);
    if (idx >= 0) {
      state.activeRuleIdx = idx;
      state.collapsedRules.delete(idx);
      switchView("rules");
      renderRulesList();
      const card = $("rules-list").querySelector(`.rule-card[data-rule-idx="${idx}"]`);
      if (card) card.scrollIntoView({ behavior: "smooth", block: "center" });
      return;
    }
  }
  const varMatch = errText.match(/(?:input|output|Variable) '([^']+)'/i);
  if (varMatch) {
    const vName = varMatch[1];
    const inIdx = (state.config.inputs || []).findIndex((v) => v.name === vName);
    const outIdx = (state.config.outputs || []).findIndex((v) => v.name === vName);
    if (inIdx >= 0) state.selectedVar = { kind: "inputs", index: inIdx };
    else if (outIdx >= 0) state.selectedVar = { kind: "outputs", index: outIdx };
    switchView("variables");
  }
}

function syncWorkbenchClass() {
  const wb = $("workbench");
  const isSim = state.activeView === "simulator";
  wb.classList.toggle("sim-full", isSim);
  wb.classList.toggle("dock-open", state.dockOpen && !isSim);
  // Hide Test dock toggle when already on full Simulate view!
  $("btn-toggle-dock").classList.toggle("hidden", isSim);
  $("btn-toggle-dock").classList.toggle("active-toggle", state.dockOpen && !isSim);
}

function switchView(view) {
  state.activeView = view;
  document.querySelectorAll(".view-btn").forEach((b) => {
    const active = b.dataset.view === view;
    b.classList.toggle("active", active);
    b.setAttribute("aria-selected", String(active));
  });
  document.querySelectorAll(".view-panel").forEach((p) => {
    p.classList.toggle("active", p.id === `view-${view}`);
  });
  syncWorkbenchClass();
  if (view === "simulator") {
    renderFullSimSliders();
    if (state.simResult) renderFullSimResults(state.simResult);
    else scheduleSimulation(true);
  } else {
    renderDockInputs();
    if (state.simResult) {
      renderDockOutputs(state.simResult);
      updateDockFuzzLines(state.simResult);
    }
    if (view === "variables") {
      renderVariablesSidebar();
      renderVariableEditor();
    }
  }
}

function renderAll() {
  renderPalette();
  renderRulesList();
  renderVariablesSidebar();
  renderVariableEditor();
  renderDockInputs();
  if (state.activeView === "simulator") renderFullSimSliders();
  updateCodeSnippets();
  if (!state.yamlDirty && state.yamlText) $("yaml-textarea").value = state.yamlText;
  updateStatusIndicator();
}

function closeAllPopovers() {
  $("model-menu").classList.add("hidden");
  $("btn-model-menu").setAttribute("aria-expanded", "false");
  $("more-menu").classList.add("hidden");
  $("btn-more-menu").setAttribute("aria-expanded", "false");
  $("inline-popover").classList.add("hidden");
}

// ============================================================================
// Global Event Bindings
// ============================================================================

function bindEvents() {
  // Clickable Logo -> Cycles Palette!
  $("btn-cycle-palette").addEventListener("click", cyclePalette);

  // Palette buttons inside ··· menu
  document.querySelectorAll(".palette-dot-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      applyPalette(btn.dataset.palette, true);
      closeAllPopovers();
    });
  });

  // System Name
  $("system-name-input").addEventListener("input", (e) => {
    if (!state.config) return;
    state.config.name = e.target.value;
    scheduleValidation();
  });

  // View Switcher
  document.querySelectorAll(".view-btn").forEach((btn) => {
    btn.addEventListener("click", () => switchView(btn.dataset.view));
  });

  // Side Test Dock Toggle
  $("btn-toggle-dock").addEventListener("click", () => {
    state.dockOpen = !state.dockOpen;
    syncWorkbenchClass();
    if (state.dockOpen) {
      renderDockInputs();
      if (state.simResult) renderLiveSimulationSync(state.simResult);
      else scheduleSimulation(true);
    }
  });
  $("btn-dock-close").addEventListener("click", () => {
    state.dockOpen = false;
    syncWorkbenchClass();
  });
  $("btn-dock-expand").addEventListener("click", () => switchView("simulator"));

  // Dock Rule-Scoped Inputs Filter
  $("btn-dock-scope").addEventListener("click", () => {
    state.dockRuleScoped = !state.dockRuleScoped;
    renderDockInputs();
    if (state.simResult) updateDockFuzzLines(state.simResult);
  });

  // Menus
  const wireMenuToggle = (btnId, menuId) => {
    $(btnId).addEventListener("click", (e) => {
      e.stopPropagation();
      const menu = $(menuId);
      const open = menu.classList.contains("hidden");
      closeAllPopovers();
      if (open) {
        menu.classList.remove("hidden");
        $(btnId).setAttribute("aria-expanded", "true");
      }
    });
  };
  wireMenuToggle("btn-model-menu", "model-menu");
  wireMenuToggle("btn-more-menu", "more-menu");

  document.addEventListener("click", (e) => {
    if (!e.target.closest(".menu-anchor") && !e.target.closest("#inline-popover")) {
      closeAllPopovers();
    }
  });

  // New Blank Model
  $("btn-new-blank").addEventListener("click", () => {
    closeAllPopovers();
    if (!confirmDiscardIfDirty("create a blank model")) return;
    loadConfigObject(createBlankModelConfig(), "", null);
    switchView("variables");
    showToast("Created blank model");
  });

  // Import / Export YAML
  $("btn-import-yaml").addEventListener("click", () => {
    closeAllPopovers();
    $("file-import-yaml").click();
  });
  $("file-import-yaml").addEventListener("change", async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const text = await file.text();
    const res = await backendValidate({ yaml_text: text });
    if (res.config) {
      loadConfigObject(res.config, res.yaml || text, null);
      showToast(res.valid ? `Imported ${file.name}` : "Imported with validation issues");
    } else {
      showToast(`Import failed: ${(res.errors || []).join("; ")}`);
    }
    e.target.value = "";
  });

  $("btn-export-yaml").addEventListener("click", async () => {
    await runValidation();
    const slug = slugify(state.config?.name);
    const blob = new Blob([state.yamlText], { type: "text/yaml;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${slug}.yml`;
    a.click();
    URL.revokeObjectURL(a.href);
    showToast(`Exported ${slug}.yml — load with load_model("${slug}.yml")`);
  });

  // Light / Dark Toggle
  $("btn-theme-toggle").addEventListener("click", () => {
    applyTheme(state.theme === "dark" ? "light" : "dark", true);
    closeAllPopovers();
  });

  // Status Trigger -> Persistent Actionable Validation Bar
  $("status-trigger").addEventListener("click", () => {
    if (state.valid) {
      const m = state.mode === "server" ? "scikit-fuzzy (Python)" : "Browser Engine";
      showToast(`Model valid · running on ${m}`);
    } else {
      $("validation-bar").classList.toggle("hidden");
    }
  });
  $("btn-close-validation").addEventListener("click", () => $("validation-bar").classList.add("hidden"));

  // Code Drawer
  const openDrawer = () => {
    $("code-drawer").classList.remove("hidden");
    $("code-drawer-backdrop").classList.remove("hidden");
    updateCodeSnippets();
    if (!state.yamlDirty) runValidation();
  };
  const closeDrawer = () => {
    $("code-drawer").classList.add("hidden");
    $("code-drawer-backdrop").classList.add("hidden");
  };
  $("btn-open-code").addEventListener("click", openDrawer);
  $("btn-close-code").addEventListener("click", closeDrawer);
  $("code-drawer-backdrop").addEventListener("click", closeDrawer);

  document.querySelectorAll(".drawer-tab").forEach((tab) => {
    tab.addEventListener("click", () => {
      state.codeTab = tab.dataset.codeTab;
      document.querySelectorAll(".drawer-tab").forEach((t) => t.classList.toggle("active", t === tab));
      document.querySelectorAll(".code-panel").forEach((p) => {
        p.classList.toggle("active", p.id === `code-panel-${state.codeTab}`);
      });
      $("btn-apply-yaml").classList.toggle("hidden", state.codeTab !== "yaml");
    });
  });

  $("yaml-textarea").addEventListener("input", () => {
    state.yamlDirty = true;
    $("yaml-dirty-tag").classList.remove("hidden");
  });

  $("btn-copy-code").addEventListener("click", () => {
    const text =
      state.codeTab === "yaml"
        ? $("yaml-textarea").value
        : state.codeTab === "python"
        ? $("python-snippet").textContent
        : $("cli-snippet").textContent;
    navigator.clipboard.writeText(text);
    showToast(`Copied ${state.codeTab.toUpperCase()}`);
  });

  $("btn-apply-yaml").addEventListener("click", async () => {
    const text = $("yaml-textarea").value;
    const res = await backendValidate({ yaml_text: text });
    if (res.config) {
      pushHistory();
      loadConfigObject(res.config, res.yaml || text, null);
      showToast(res.valid ? "YAML applied" : "Applied with validation issues");
    } else {
      showToast(`YAML error: ${(res.errors || []).join("; ")}`);
    }
  });

  // Engine Settings Modal
  const closeSettings = () => $("settings-modal").classList.add("hidden");
  $("btn-open-settings").addEventListener("click", () => {
    closeAllPopovers();
    $("settings-modal").classList.remove("hidden");
  });
  $("btn-close-settings").addEventListener("click", closeSettings);
  $("btn-done-settings").addEventListener("click", closeSettings);

  $("setting-defuzz").addEventListener("change", (e) => {
    pushHistory();
    state.config.settings.default_defuzzify_method = e.target.value;
    scheduleValidation(true);
  });
  $("setting-in-res").addEventListener("change", (e) => {
    const v = parseInt(e.target.value, 10);
    if (!Number.isFinite(v) || v < 21) return;
    pushHistory();
    state.config.settings.input_resolution = Math.min(501, v);
    scheduleValidation(true);
  });
  $("setting-out-res").addEventListener("change", (e) => {
    const v = parseInt(e.target.value, 10);
    if (!Number.isFinite(v) || v < 21) return;
    pushHistory();
    state.config.settings.output_resolution = Math.min(501, v);
    scheduleValidation(true);
  });

  // Unified K-Means Modal (Simulate Distribution | Upload CSV)
  const closeKmeans = () => {
    $("kmeans-modal").classList.add("hidden");
    $("km-error").classList.add("hidden");
  };
  $("btn-open-kmeans").addEventListener("click", () => {
    $("kmeans-modal").classList.remove("hidden");
    updateDistPreview();
  });
  $("btn-close-kmeans").addEventListener("click", closeKmeans);
  $("btn-cancel-kmeans").addEventListener("click", closeKmeans);

  document.querySelectorAll(".modal-tab").forEach((tab) => {
    tab.addEventListener("click", () => {
      state.kmeansTab = tab.dataset.kmtab;
      document.querySelectorAll(".modal-tab").forEach((t) => t.classList.toggle("active", t === tab));
      document.querySelectorAll(".km-panel").forEach((p) => {
        p.classList.toggle("active", p.id === `km-panel-${state.kmeansTab}`);
      });
      $("btn-run-kmeans").textContent =
        state.kmeansTab === "simulate" ? "Add Fitted Variable" : "Fit CSV Variables";
      $("km-error").classList.add("hidden");
      if (state.kmeansTab === "simulate") updateDistPreview();
    });
  });

  ["sim-dist-name", "sim-dist-min", "sim-dist-max", "sim-dist-type", "sim-dist-samples", "sim-dist-terms", "sim-dist-mf"].forEach((id) => {
    $(id).addEventListener("input", updateDistPreview);
    $(id).addEventListener("change", updateDistPreview);
  });

  const applyCsvInputs = (data) => {
    pushHistory();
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
    state.selectedVar = { kind: "inputs", index: 0 };
    closeKmeans();
    renderAll();
    scheduleValidation(true);
    showToast(`Fitted ${data.inputs.length} input variable(s) via K-Means`);
  };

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
      applyCsvInputs(data);
    } catch (err) {
      $("km-error").textContent = err.message;
      $("km-error").classList.remove("hidden");
    }
  });

  $("btn-run-kmeans").addEventListener("click", async () => {
    $("km-error").classList.add("hidden");
    if (state.kmeansTab === "simulate") {
      try {
        updateDistPreview();
        if (!state.lastDistFit?.ok) throw new Error("Invalid distribution parameters.");
        const fitted = deepClone(state.lastDistFit.variable);
        let name = fitted.name || "sensor_value";
        const allNames = new Set([
          ...(state.config.inputs || []).map((v) => v.name),
          ...(state.config.outputs || []).map((v) => v.name),
        ]);
        if (allNames.has(name)) {
          let i = 2;
          while (allNames.has(`${name}_${i}`)) i++;
          name = `${name}_${i}`;
        }
        fitted.name = name;
        pushHistory();
        state.config.inputs.push(fitted);
        state.simInputs[name] = +((fitted.range[0] + fitted.range[1]) / 2).toFixed(4);
        state.selectedVar = { kind: "inputs", index: state.config.inputs.length - 1 };
        closeKmeans();
        renderAll();
        scheduleValidation(true);
        showToast(`Added '${name}' fitted from ${$("sim-dist-type").value} prior`);
      } catch (err) {
        $("km-error").textContent = err.message;
        $("km-error").classList.remove("hidden");
      }
      return;
    }

    const file = $("csv-file-input").files[0];
    if (!file) {
      $("km-error").textContent = "Choose a CSV file first (or click 'Use sample_data.csv').";
      $("km-error").classList.remove("hidden");
      return;
    }
    try {
      const data = await backendFitCsv(
        file,
        $("csv-n-terms").value,
        $("csv-mf-type").value,
        $("csv-columns").value.trim()
      );
      applyCsvInputs(data);
    } catch (err) {
      $("km-error").textContent = err.message;
      $("km-error").classList.remove("hidden");
    }
  });

  // Palette & Rules Toolbar
  $("btn-hide-palette").addEventListener("click", () => {
    state.paletteCollapsed = true;
    $("rules-layout").classList.add("palette-collapsed");
    $("btn-show-palette").classList.remove("hidden");
  });
  $("btn-show-palette").addEventListener("click", () => {
    state.paletteCollapsed = false;
    $("rules-layout").classList.remove("palette-collapsed");
    $("btn-show-palette").classList.add("hidden");
  });

  document.querySelectorAll(".palette-tab").forEach((tab) => {
    tab.addEventListener("click", () => {
      state.paletteTab = tab.dataset.ptab;
      document.querySelectorAll(".palette-tab").forEach((t) => t.classList.toggle("active", t === tab));
      $("palette-inputs").classList.toggle("hidden", state.paletteTab !== "inputs");
      $("palette-outputs").classList.toggle("hidden", state.paletteTab !== "outputs");
    });
  });

  $("palette-search").addEventListener("input", (e) => {
    state.paletteFilter = e.target.value.trim().toLowerCase();
    renderPalette();
  });

  $("rules-filter-input").addEventListener("input", (e) => {
    state.rulesFilter = e.target.value.trim().toLowerCase();
    renderRulesList();
  });

  $("btn-undo").addEventListener("click", undo);
  $("btn-redo").addEventListener("click", redo);

  $("btn-collapse-all").addEventListener("click", () => {
    const rules = state.config.rules || [];
    const anyExpanded = rules.some((_, i) => !state.collapsedRules.has(i));
    if (anyExpanded) {
      rules.forEach((_, i) => state.collapsedRules.add(i));
    } else {
      state.collapsedRules.clear();
    }
    renderRulesList();
  });

  $("btn-add-rule").addEventListener("click", () => {
    pushHistory();
    const cfg = state.config;
    const firstIn = cfg.inputs[0];
    const firstOut = cfg.outputs[0];
    cfg.rules.push({
      name: `rule_${cfg.rules.length + 1}`,
      when:
        firstIn && firstIn.terms[0]
          ? { all: [{ var: firstIn.name, term: firstIn.terms[0].name }] }
          : { all: [] },
      then: firstOut && firstOut.terms[0] ? { [firstOut.name]: firstOut.terms[0].name } : {},
    });
    const newIdx = cfg.rules.length - 1;
    state.activeRuleIdx = newIdx;
    state.collapsedRules.delete(newIdx);
    renderRulesList();
    renderDockInputs();
    scheduleValidation(true);
    const card = $("rules-list").querySelector(`.rule-card[data-rule-idx="${newIdx}"]`);
    if (card) card.scrollIntoView({ behavior: "smooth", block: "nearest" });
  });

  // Variables Add Buttons
  $("btn-add-input").addEventListener("click", () => addVariable("inputs"));
  $("btn-add-output").addEventListener("click", () => addVariable("outputs"));

  // Simulator Reset & Trace Disclosure
  const resetSimInputs = () => {
    for (const v of state.config.inputs || []) {
      state.simInputs[v.name] = +((v.range[0] + v.range[1]) / 2).toFixed(4);
    }
    renderDockInputs();
    if (state.activeView === "simulator") renderFullSimSliders();
    scheduleSimulation(true);
  };
  $("btn-sim-reset").addEventListener("click", resetSimInputs);
  $("btn-dock-reset").addEventListener("click", resetSimInputs);

  $("btn-trace-toggle").addEventListener("click", () => {
    state.showInactiveTrace = !state.showInactiveTrace;
    if (state.simResult) renderRuleTraceTable(state.simResult);
  });

  document.addEventListener("dragend", clearDragVisuals);

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      closeAllPopovers();
      closeDrawer();
      closeSettings();
      closeKmeans();
      return;
    }
    const mod = e.metaKey || e.ctrlKey;
    const tag = document.activeElement?.tagName;
    if (mod && tag !== "INPUT" && tag !== "TEXTAREA") {
      if (e.key.toLowerCase() === "z" && !e.shiftKey) {
        e.preventDefault();
        undo();
      } else if ((e.key.toLowerCase() === "z" && e.shiftKey) || e.key.toLowerCase() === "y") {
        e.preventDefault();
        redo();
      }
    }
  });
}

function clearDragVisuals() {
  state.dragPayload = null;
  document.body.classList.remove("dragging-when", "dragging-then");
  document.querySelectorAll(".drop-active").forEach((el) => el.classList.remove("drop-active"));
  document.querySelectorAll(".drop-indicator").forEach((el) => el.remove());
}

// ============================================================================
// Simulated Distribution K-Means Preview (Histogram + Fitted Curves Overlay)
// ============================================================================

function updateDistPreview() {
  const box = $("sim-dist-preview");
  if (!box || !window.FuzzyClient) return;
  try {
    const res = window.FuzzyClient.fitMembershipsFromDistribution({
      name: $("sim-dist-name").value.trim() || "sensor_value",
      min_val: parseFloat($("sim-dist-min").value),
      max_val: parseFloat($("sim-dist-max").value),
      distribution: $("sim-dist-type").value,
      n_samples: parseInt($("sim-dist-samples").value, 10) || 500,
      n_terms: parseInt($("sim-dist-terms").value, 10) || 3,
      mf_type: $("sim-dist-mf").value,
      seed: 42,
    });
    state.lastDistFit = res;
    $("km-error").classList.add("hidden");

    const v = res.variable;
    const diag = res.diagnostics;
    const preview = window.FuzzyClient.previewVariable(v, 101);
    const W = 500, H = 152, padL = 28, padR = 12, padT = 12, padB = 24;
    const plotW = W - padL - padR, plotH = H - padT - padB;
    const [xMin, xMax] = v.range;
    const xSpan = xMax - xMin || 1;
    const sx = (x) => padL + ((x - xMin) / xSpan) * plotW;
    const sy = (y) => padT + (1 - y) * plotH;
    const maxCount = Math.max(1, ...diag.bins.map((b) => b.count));

    const parts = [];
    // Histogram bars colored by cluster
    for (const b of diag.bins) {
      const bx = sx(b.x0);
      const bw = Math.max(1, sx(b.x1) - bx - 1);
      const bh = (b.count / maxCount) * plotH * 0.88;
      const color = SERIES_VARS[b.cluster % SERIES_VARS.length];
      parts.push(`<rect x="${bx.toFixed(1)}" y="${(H - padB - bh).toFixed(1)}" width="${bw.toFixed(1)}" height="${bh.toFixed(1)}" fill="${color}" fill-opacity="0.22"/>`);
    }
    // Centroid vertical markers
    diag.centroids.forEach((c, idx) => {
      const cx = sx(c);
      parts.push(`<line x1="${cx.toFixed(1)}" y1="${padT}" x2="${cx.toFixed(1)}" y2="${H - padB}" stroke="${SERIES_VARS[idx % SERIES_VARS.length]}" stroke-width="1" stroke-dasharray="2 2"/>`);
    });
    // Fitted MF curves overlaid
    v.terms.forEach((t, idx) => {
      const vals = preview.terms[t.name] || [];
      const pts = preview.universe.map((ux, i) => `${sx(ux).toFixed(1)},${sy(vals[i]).toFixed(1)}`).join(" ");
      parts.push(`<polyline fill="none" stroke="${SERIES_VARS[idx % SERIES_VARS.length]}" stroke-width="2" points="${pts}"/>`);
    });
    // Baseline & ticks
    parts.push(`<line x1="${padL}" y1="${H - padB}" x2="${W - padR}" y2="${H - padB}" stroke="var(--chart-axis)" stroke-width="1"/>`);
    for (let i = 0; i <= 4; i++) {
      const val = xMin + (xSpan * i) / 4;
      parts.push(`<text x="${sx(val).toFixed(1)}" y="${H - 8}" class="chart-tick" text-anchor="middle">${fmtNum(val, 1)}</text>`);
    }

    box.innerHTML = `
      <svg viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg">${parts.join("")}</svg>
      <div class="dist-centroids-meta">K-Means centroids: [${diag.centroids.map((c) => fmtNum(c, 2)).join(", ")}] → terms: ${v.terms.map((t) => t.name).join(", ")}</div>
    `;
  } catch (err) {
    state.lastDistFit = null;
    box.innerHTML = `<div class="error-text">${escapeHtml(err.message)}</div>`;
  }
}

// ============================================================================
// VIEW 2: PALETTE & RULES BUILDER (Accordion, Stacked THEN, Inline Text Mode)
// ============================================================================

function renderPalette() {
  const inBox = $("palette-inputs");
  const outBox = $("palette-outputs");
  inBox.innerHTML = "";
  outBox.innerHTML = "";

  document.querySelectorAll(".logic-token").forEach((el) => {
    const op = el.dataset.op;
    el.ondragstart = (e) => {
      state.dragPayload = { source: "palette", kind: "logic", op };
      document.body.classList.add("dragging-when");
      e.dataTransfer.setData("text/plain", JSON.stringify(state.dragPayload));
      e.dataTransfer.effectAllowed = "copy";
    };
    el.onclick = () => {
      const rule = state.config.rules[state.activeRuleIdx];
      if (!rule) return;
      pushHistory();
      state.collapsedRules.delete(state.activeRuleIdx);
      insertIntoWhen(rule, [], op === "not" ? { not: null } : { [op]: [] });
      rerenderRuleCard(state.activeRuleIdx);
      scheduleValidation();
    };
  });

  const q = state.paletteFilter;

  for (const v of state.config.inputs || []) {
    if (q && !v.name.toLowerCase().includes(q) && !v.terms.some((t) => t.name.toLowerCase().includes(q))) continue;
    const grp = document.createElement("div");
    grp.innerHTML = `<div class="palette-var-name">${escapeHtml(v.name)}</div>`;
    const wrap = document.createElement("div");
    wrap.className = "chip-wrap";
    for (const t of v.terms || []) {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "drag-chip";
      chip.draggable = true;
      chip.textContent = t.name;
      chip.title = `Click to add to active rule, or drag: ${v.name} is ${t.name}`;
      chip.addEventListener("dragstart", (e) => {
        state.dragPayload = { source: "palette", kind: "condition", var: v.name, term: t.name };
        document.body.classList.add("dragging-when");
        e.dataTransfer.setData("text/plain", JSON.stringify(state.dragPayload));
        e.dataTransfer.effectAllowed = "copy";
      });
      chip.addEventListener("click", () => {
        const rule = state.config.rules[state.activeRuleIdx];
        if (!rule) return;
        pushHistory();
        state.collapsedRules.delete(state.activeRuleIdx);
        insertIntoWhen(rule, [], { var: v.name, term: t.name });
        rerenderRuleCard(state.activeRuleIdx);
        scheduleValidation(true);
      });
      wrap.appendChild(chip);
    }
    grp.appendChild(wrap);
    inBox.appendChild(grp);
  }

  for (const v of state.config.outputs || []) {
    if (q && !v.name.toLowerCase().includes(q) && !v.terms.some((t) => t.name.toLowerCase().includes(q))) continue;
    const grp = document.createElement("div");
    grp.innerHTML = `<div class="palette-var-name">${escapeHtml(v.name)}</div>`;
    const wrap = document.createElement("div");
    wrap.className = "chip-wrap";
    for (const t of v.terms || []) {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "drag-chip chip-output";
      chip.draggable = true;
      chip.textContent = t.name;
      chip.title = `Click to set THEN on active rule, or drag: ${v.name} → ${t.name}`;
      chip.addEventListener("dragstart", (e) => {
        state.dragPayload = { source: "palette", kind: "consequent", var: v.name, term: t.name };
        document.body.classList.add("dragging-then");
        e.dataTransfer.setData("text/plain", JSON.stringify(state.dragPayload));
        e.dataTransfer.effectAllowed = "copy";
      });
      chip.addEventListener("click", () => {
        const rule = state.config.rules[state.activeRuleIdx];
        if (!rule) return;
        pushHistory();
        state.collapsedRules.delete(state.activeRuleIdx);
        rule.then = rule.then || {};
        rule.then[v.name] = t.name;
        rerenderRuleCard(state.activeRuleIdx);
        scheduleValidation(true);
      });
      wrap.appendChild(chip);
    }
    grp.appendChild(wrap);
    outBox.appendChild(grp);
  }
}

function updateCollapseButtonLabel() {
  const rules = state.config?.rules || [];
  const anyExpanded = rules.some((_, i) => !state.collapsedRules.has(i));
  $("btn-collapse-all").textContent = anyExpanded ? "Collapse all" : "Expand all";
}

function renderRulesList() {
  const container = $("rules-list");
  container.innerHTML = "";
  const rules = state.config.rules || [];
  $("badge-rules").textContent = rules.length;
  updateCollapseButtonLabel();

  if (rules.length === 0) {
    container.innerHTML = `<div class="rule-card" style="padding:24px;text-align:center;"><span class="empty-hint">No rules yet. Click <strong>+ New Rule</strong> to create one.</span></div>`;
    return;
  }

  const q = state.rulesFilter;
  let shown = 0;
  rules.forEach((rule, idx) => {
    if (q) {
      const hay = `${rule.name} ${formatAst(rule.when)} ${Object.entries(rule.then || {}).map(([k, v]) => `${k} ${v}`).join(" ")}`.toLowerCase();
      if (!hay.includes(q)) return;
    }
    container.appendChild(buildRuleCard(idx));
    shown++;
  });
  if (shown === 0) {
    container.innerHTML = `<div class="rule-card" style="padding:18px;text-align:center;"><span class="empty-hint">No rules match "${escapeHtml(q)}".</span></div>`;
  }
  updateRuleStrengthBadges();
}

function rerenderRuleCard(ruleIdx) {
  const container = $("rules-list");
  const existing = container.querySelector(`.rule-card[data-rule-idx="${ruleIdx}"]`);
  if (!existing || !state.config.rules[ruleIdx]) {
    renderRulesList();
    return;
  }
  container.replaceChild(buildRuleCard(ruleIdx), existing);
  updateCollapseButtonLabel();
  updateRuleStrengthBadges();
}

function setActiveRule(ruleIdx) {
  if (state.activeRuleIdx === ruleIdx) return;
  state.activeRuleIdx = ruleIdx;
  document.querySelectorAll(".rule-card.active-rule").forEach((c) => c.classList.remove("active-rule"));
  const el = $("rules-list").querySelector(`.rule-card[data-rule-idx="${ruleIdx}"]`);
  if (el) el.classList.add("active-rule");
  if (state.dockRuleScoped) renderDockInputs();
}

function buildRuleCard(ruleIdx) {
  const rule = state.config.rules[ruleIdx];
  const isCollapsed = state.collapsedRules.has(ruleIdx);
  const isTextMode = state.textModeRules.has(ruleIdx);

  const card = document.createElement("div");
  card.className = `rule-card ${state.activeRuleIdx === ruleIdx ? "active-rule" : ""} ${isCollapsed ? "collapsed" : ""}`;
  card.dataset.ruleIdx = ruleIdx;
  card.addEventListener("pointerdown", () => setActiveRule(ruleIdx));

  // Header
  const header = document.createElement("div");
  header.className = "rule-card-header";
  if (isCollapsed) {
    header.onclick = (e) => {
      if (e.target.closest("button") || e.target.closest("input")) return;
      state.collapsedRules.delete(ruleIdx);
      setActiveRule(ruleIdx);
      rerenderRuleCard(ruleIdx);
    };
  }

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

  const strengthWrap = document.createElement("div");
  strengthWrap.className = "rule-strength-wrap";
  strengthWrap.dataset.strengthRule = ruleIdx;
  strengthWrap.title = "Live rule firing strength (0.00 to 1.00)";
  strengthWrap.innerHTML = `<div class="rule-strength-bar"><div class="rule-strength-fill" style="width:0%"></div></div><span class="rule-strength-tag">0.00</span>`;

  const actions = document.createElement("div");
  actions.className = "rule-actions";

  if (!isCollapsed) {
    const textBtn = document.createElement("button");
    textBtn.className = `mini-text-btn ${isTextMode ? "active" : ""}`;
    textBtn.textContent = isTextMode ? "Blocks" : "Text";
    textBtn.title = isTextMode ? "Switch back to visual blocks" : "Edit condition as text expression";
    textBtn.onclick = (e) => {
      e.stopPropagation();
      if (isTextMode) state.textModeRules.delete(ruleIdx);
      else state.textModeRules.add(ruleIdx);
      rerenderRuleCard(ruleIdx);
    };
    actions.appendChild(textBtn);
  }

  const colBtn = document.createElement("button");
  colBtn.className = "icon-btn";
  colBtn.title = isCollapsed ? "Expand rule" : "Collapse rule";
  colBtn.textContent = isCollapsed ? "▸" : "▾";
  colBtn.onclick = (e) => {
    e.stopPropagation();
    if (isCollapsed) state.collapsedRules.delete(ruleIdx);
    else state.collapsedRules.add(ruleIdx);
    rerenderRuleCard(ruleIdx);
  };

  const moreBtn = document.createElement("button");
  moreBtn.className = "icon-btn";
  moreBtn.title = "Rule actions";
  moreBtn.textContent = "⋯";
  moreBtn.onclick = (e) => {
    e.stopPropagation();
    openRuleActionsPopover(moreBtn, ruleIdx);
  };

  actions.append(colBtn, moreBtn);
  header.append(titleGrp, strengthWrap, actions);
  card.appendChild(header);

  // Collapsed 1-line scannable summary (click anywhere to expand!)
  if (isCollapsed) {
    const thenEntries = Object.entries(rule.then || {});
    const thenStr =
      thenEntries.length <= 2
        ? thenEntries.map(([k, v]) => `${k} = ${v}`).join(", ")
        : `${thenEntries[0][0]} = ${thenEntries[0][1]} (+${thenEntries.length - 1} more)`;
    const sum = document.createElement("div");
    sum.className = "rule-summary-line";
    sum.innerHTML = `<span class="summary-kw">IF</span> ${escapeHtml(formatAst(rule.when))} <span class="summary-kw">→</span> <span class="summary-then">${escapeHtml(thenStr || "(no output)")}</span>`;
    sum.onclick = () => {
      state.collapsedRules.delete(ruleIdx);
      setActiveRule(ruleIdx);
      rerenderRuleCard(ruleIdx);
    };
    card.appendChild(sum);
    return card;
  }

  // Expanded: IF section (either Inline Text Editor OR Visual Blocks)
  if (isTextMode) {
    const editor = document.createElement("div");
    editor.className = "rule-text-editor";
    const exprIn = document.createElement("input");
    exprIn.type = "text";
    exprIn.value = formatAst(rule.when);
    exprIn.placeholder = "e.g. var_a is high and not (var_b is low)";
    const applyExpr = async () => {
      const res = await backendParseExpression(exprIn.value.trim());
      if (!res.ok) {
        showToast(`Syntax error: ${res.error}`);
        return;
      }
      pushHistory();
      rule.when = res.ast;
      state.textModeRules.delete(ruleIdx);
      rerenderRuleCard(ruleIdx);
      scheduleValidation(true);
    };
    exprIn.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        applyExpr();
      }
    });
    const row = document.createElement("div");
    row.className = "btn-row";
    const applyBtn = document.createElement("button");
    applyBtn.className = "btn btn-sm btn-primary";
    applyBtn.textContent = "Apply expression";
    applyBtn.onclick = applyExpr;
    const cancelBtn = document.createElement("button");
    cancelBtn.className = "btn btn-sm btn-ghost";
    cancelBtn.textContent = "Cancel";
    cancelBtn.onclick = () => {
      state.textModeRules.delete(ruleIdx);
      rerenderRuleCard(ruleIdx);
    };
    row.append(applyBtn, cancelBtn);
    editor.append(exprIn, row);
    card.appendChild(editor);
  } else {
    const ifSec = document.createElement("div");
    ifSec.className = "rule-if-section";
    const whenZone = document.createElement("div");
    whenZone.className = "when-zone";
    attachWhenDropTarget(whenZone, ruleIdx, []);
    if (rule.when && Object.keys(rule.when).length > 0) {
      whenZone.appendChild(renderAstNode(rule, ruleIdx, rule.when, []));
    } else {
      whenZone.innerHTML = `<div class="empty-hint">Drop a condition or click a term in the Blocks panel</div>`;
    }
    ifSec.appendChild(whenZone);
    card.appendChild(ifSec);
  }

  // Stacked Compact THEN Strip (no wasted 248px right column!)
  const thenStrip = document.createElement("div");
  thenStrip.className = "rule-then-strip";
  thenStrip.innerHTML = `<span class="strip-kw">THEN</span>`;

  const thenZone = document.createElement("div");
  thenZone.className = "then-zone";
  attachThenDropTarget(thenZone, ruleIdx);

  for (const [outVar, outTerm] of Object.entries(rule.then || {})) {
    const pill = document.createElement("div");
    pill.className = "then-pill";
    pill.innerHTML = `<span class="then-var">${escapeHtml(outVar)}</span><span class="muted">is</span>`;
    pill.appendChild(
      buildTermSelect(outVar, outTerm, true, (newTerm) => {
        pushHistory();
        rule.then[outVar] = newTerm;
        scheduleValidation(true);
      })
    );
    const rm = document.createElement("button");
    rm.className = "micro-btn danger";
    rm.textContent = "×";
    rm.title = "Remove output action";
    rm.onclick = () => {
      pushHistory();
      delete rule.then[outVar];
      rerenderRuleCard(ruleIdx);
      scheduleValidation(true);
    };
    pill.appendChild(rm);
    thenZone.appendChild(pill);
  }

  const addOutBtn = document.createElement("button");
  addOutBtn.className = "add-inline-btn";
  addOutBtn.textContent = "+ Output";
  addOutBtn.onclick = (e) => {
    e.stopPropagation();
    openAddOutputPopover(addOutBtn, ruleIdx);
  };
  thenZone.appendChild(addOutBtn);
  thenStrip.appendChild(thenZone);
  card.appendChild(thenStrip);

  return card;
}

function buildTermSelect(varName, currentTerm, isOutput, onChange) {
  const list = isOutput ? state.config.outputs : state.config.inputs;
  const varDef = (list || []).find((v) => v.name === varName);
  const sel = document.createElement("select");
  sel.className = "chip-select";
  sel.draggable = false;
  sel.addEventListener("mousedown", (e) => e.stopPropagation());
  sel.addEventListener("pointerdown", (e) => e.stopPropagation());

  const terms = varDef ? varDef.terms.map((t) => t.name) : [currentTerm];
  if (!terms.includes(currentTerm)) terms.unshift(currentTerm);
  for (const t of terms) {
    const opt = document.createElement("option");
    opt.value = t;
    opt.textContent = t;
    if (t === currentTerm) opt.selected = true;
    sel.appendChild(opt);
  }
  sel.addEventListener("change", (e) => onChange(e.target.value));
  return sel;
}

function renderAstNode(rule, ruleIdx, node, path) {
  // Leaf OR Inline Negated Leaf ("is" / "is not")
  const isNegatedLeaf = node.not && node.not.var && node.not.term;
  if ((node.var && node.term) || isNegatedLeaf) {
    const leafData = isNegatedLeaf ? node.not : node;
    const leaf = document.createElement("div");
    leaf.className = `ast-leaf ${isNegatedLeaf ? "negated" : ""}`;
    leaf.draggable = true;
    leaf.addEventListener("dragstart", (e) => {
      e.stopPropagation();
      state.dragPayload = { source: "ast", ruleIdx, path };
      document.body.classList.add("dragging-when");
      e.dataTransfer.setData("text/plain", JSON.stringify(state.dragPayload));
      e.dataTransfer.effectAllowed = "move";
    });

    const varSpan = document.createElement("span");
    varSpan.className = "leaf-var";
    varSpan.textContent = leafData.var;

    const opBtn = document.createElement("span");
    opBtn.className = "leaf-op";
    opBtn.textContent = isNegatedLeaf ? "is not" : "is";
    opBtn.title = "Click to toggle is / is not";
    opBtn.onclick = (e) => {
      e.stopPropagation();
      pushHistory();
      if (isNegatedLeaf) setAstNodeByPath(rule, path, { var: leafData.var, term: leafData.term });
      else setAstNodeByPath(rule, path, { not: { var: leafData.var, term: leafData.term } });
      rerenderRuleCard(ruleIdx);
      scheduleValidation(true);
    };

    const termSel = buildTermSelect(leafData.var, leafData.term, false, (newTerm) => {
      pushHistory();
      leafData.term = newTerm;
      scheduleValidation(true);
    });

    const rmBtn = document.createElement("button");
    rmBtn.className = "micro-btn danger";
    rmBtn.textContent = "×";
    rmBtn.title = "Remove condition";
    rmBtn.onclick = (e) => {
      e.stopPropagation();
      pushHistory();
      removeAstNodeByPath(rule, path);
      rerenderRuleCard(ruleIdx);
      scheduleValidation(true);
    };

    leaf.append(varSpan, opBtn, termSel, rmBtn);
    return leaf;
  }

  // Compound NOT group
  if (node.not !== undefined) {
    const box = document.createElement("div");
    box.className = "ast-group ast-group-not";
    box.draggable = path.length > 0;
    if (path.length > 0) {
      box.addEventListener("dragstart", (e) => {
        e.stopPropagation();
        state.dragPayload = { source: "ast", ruleIdx, path };
        document.body.classList.add("dragging-when");
        e.dataTransfer.setData("text/plain", JSON.stringify(state.dragPayload));
        e.dataTransfer.effectAllowed = "move";
      });
    }

    const hdr = document.createElement("div");
    hdr.className = "ast-group-header";
    hdr.innerHTML = `<span class="ast-op-btn op-not">NOT</span>`;
    const acts = document.createElement("div");
    acts.className = "ast-group-actions";
    const moreBtn = document.createElement("button");
    moreBtn.className = "micro-btn";
    moreBtn.textContent = "⋯";
    moreBtn.onclick = (e) => {
      e.stopPropagation();
      openGroupActionsPopover(moreBtn, ruleIdx, path, "not", node);
    };
    acts.appendChild(moreBtn);
    hdr.appendChild(acts);

    const body = document.createElement("div");
    body.className = "ast-children";
    attachWhenDropTarget(body, ruleIdx, [...path, "not"]);
    if (node.not) body.appendChild(renderAstNode(rule, ruleIdx, node.not, [...path, "not"]));
    else body.innerHTML = `<span class="empty-hint">Drop a condition or group to negate</span>`;

    box.append(hdr, body);
    return box;
  }

  // AND / OR group (only 2 inline controls: operator toggle + `+` and quiet `⋯` menu!)
  const op = Array.isArray(node.all) ? "all" : "any";
  const children = node[op] || [];
  const box = document.createElement("div");
  box.className = `ast-group ast-group-${op}`;
  box.draggable = path.length > 0;
  if (path.length > 0) {
    box.addEventListener("dragstart", (e) => {
      e.stopPropagation();
      state.dragPayload = { source: "ast", ruleIdx, path };
      document.body.classList.add("dragging-when");
      e.dataTransfer.setData("text/plain", JSON.stringify(state.dragPayload));
      e.dataTransfer.effectAllowed = "move";
    });
  }

  const hdr = document.createElement("div");
  hdr.className = "ast-group-header";

  const toggleBtn = document.createElement("button");
  toggleBtn.className = `ast-op-btn op-${op}`;
  toggleBtn.textContent = op === "all" ? "AND ▾" : "OR ▾";
  toggleBtn.title = op === "all" ? "All must hold — click to switch to OR" : "Any may hold — click to switch to AND";
  toggleBtn.onclick = (e) => {
    e.stopPropagation();
    pushHistory();
    setAstNodeByPath(rule, path, { [op === "all" ? "any" : "all"]: deepClone(children) });
    rerenderRuleCard(ruleIdx);
    scheduleValidation(true);
  };

  const acts = document.createElement("div");
  acts.className = "ast-group-actions";

  const addBtn = document.createElement("button");
  addBtn.className = "micro-btn";
  addBtn.textContent = "+";
  addBtn.title = "Add condition or nested group";
  addBtn.onclick = (e) => {
    e.stopPropagation();
    openAstAddPopover(addBtn, ruleIdx, [...path, op]);
  };

  const moreBtn = document.createElement("button");
  moreBtn.className = "micro-btn";
  moreBtn.textContent = "⋯";
  moreBtn.title = "Group actions";
  moreBtn.onclick = (e) => {
    e.stopPropagation();
    openGroupActionsPopover(moreBtn, ruleIdx, path, op, node);
  };

  acts.append(addBtn, moreBtn);
  hdr.append(toggleBtn, acts);

  const hasNested = children.some((c) => c && (c.all || c.any || (c.not !== undefined && !(c.not && c.not.var))));
  const body = document.createElement("div");
  body.className = `ast-children ${hasNested ? "vertical" : ""}`;
  attachWhenDropTarget(body, ruleIdx, [...path, op]);

  if (children.length === 0) {
    body.innerHTML = `<span class="empty-hint">Click + or drop conditions here</span>`;
  } else {
    children.forEach((child, idx) => {
      body.appendChild(renderAstNode(rule, ruleIdx, child, [...path, op, idx]));
    });
  }

  box.append(hdr, body);
  return box;
}

// ============================================================================
// Shared Positioned Popovers (Searchable + Condition, + Output, Group ···, Rule ···)
// ============================================================================

function positionPopover(pop, anchorEl) {
  const r = anchorEl.getBoundingClientRect();
  pop.classList.remove("hidden");
  const pw = pop.offsetWidth || 220;
  const ph = pop.offsetHeight || 260;
  const left = Math.max(8, Math.min(r.left, window.innerWidth - pw - 10));
  const top = r.bottom + ph + 8 < window.innerHeight ? r.bottom + 4 : Math.max(8, r.top - ph - 4);
  pop.style.left = `${left}px`;
  pop.style.top = `${top}px`;
}

function openRuleActionsPopover(anchorEl, ruleIdx) {
  closeAllPopovers();
  const pop = $("inline-popover");
  const rules = state.config.rules;
  pop.innerHTML = "";

  const addItem = (label, fn, danger = false) => {
    const b = document.createElement("button");
    b.className = `menu-item ${danger ? "danger" : ""}`;
    b.textContent = label;
    b.onclick = () => { closeAllPopovers(); fn(); };
    pop.appendChild(b);
  };

  addItem("Edit condition as text", () => {
    state.collapsedRules.delete(ruleIdx);
    state.textModeRules.add(ruleIdx);
    rerenderRuleCard(ruleIdx);
  });
  addItem("Duplicate rule", () => {
    pushHistory();
    const copy = deepClone(rules[ruleIdx]);
    copy.name = `${copy.name}_copy`;
    rules.splice(ruleIdx + 1, 0, copy);
    state.activeRuleIdx = ruleIdx + 1;
    state.collapsedRules.delete(ruleIdx + 1);
    renderRulesList();
    scheduleValidation(true);
  });
  addItem(
    "Delete rule",
    () => {
      pushHistory();
      rules.splice(ruleIdx, 1);
      state.collapsedRules.clear();
      state.activeRuleIdx = Math.max(0, Math.min(state.activeRuleIdx, rules.length - 1));
      renderRulesList();
      scheduleValidation(true);
    },
    true
  );

  positionPopover(pop, anchorEl);
}

function openGroupActionsPopover(anchorEl, ruleIdx, path, op, node) {
  closeAllPopovers();
  const pop = $("inline-popover");
  const rule = state.config.rules[ruleIdx];
  pop.innerHTML = "";

  const addItem = (label, fn, danger = false) => {
    const b = document.createElement("button");
    b.className = `menu-item ${danger ? "danger" : ""}`;
    b.textContent = label;
    b.onclick = () => { closeAllPopovers(); fn(); };
    pop.appendChild(b);
  };

  if (op !== "not") {
    addItem("Negate this group (NOT)", () => {
      pushHistory();
      setAstNodeByPath(rule, path, { not: deepClone(node) });
      rerenderRuleCard(ruleIdx);
      scheduleValidation(true);
    });
  } else {
    addItem("Remove NOT wrapper", () => {
      pushHistory();
      if (node.not) setAstNodeByPath(rule, path, deepClone(node.not));
      else removeAstNodeByPath(rule, path);
      rerenderRuleCard(ruleIdx);
      scheduleValidation(true);
    });
  }

  if (path.length > 0 && op !== "not") {
    const children = node[op] || [];
    addItem("Flatten into parent group", () => {
      pushHistory();
      const parentArr = getAstNodeByPath(rule.when, path.slice(0, -1));
      const idx = path[path.length - 1];
      if (Array.isArray(parentArr)) parentArr.splice(idx, 1, ...deepClone(children));
      else if (children.length === 1) setAstNodeByPath(rule, path, deepClone(children[0]));
      rerenderRuleCard(ruleIdx);
      scheduleValidation(true);
    });
  }

  if (path.length > 0) {
    addItem(
      "Delete group",
      () => {
        pushHistory();
        removeAstNodeByPath(rule, path);
        rerenderRuleCard(ruleIdx);
        scheduleValidation(true);
      },
      true
    );
  }

  positionPopover(pop, anchorEl);
}

function openAstAddPopover(anchorEl, ruleIdx, targetPath) {
  closeAllPopovers();
  const pop = $("inline-popover");
  pop.innerHTML = "";

  const search = document.createElement("input");
  search.type = "text";
  search.className = "inline-popover-search";
  search.placeholder = "Search input or group…";
  pop.appendChild(search);

  const listBox = document.createElement("div");
  pop.appendChild(listBox);

  const renderOptions = (q = "") => {
    listBox.innerHTML = "";
    const low = q.trim().toLowerCase();

    if (!low || "and or not group".includes(low)) {
      const hdr = document.createElement("div");
      hdr.className = "menu-section-label";
      hdr.textContent = "Nested Group";
      listBox.appendChild(hdr);
      for (const [label, factory] of [
        ["AND group", () => ({ all: [] })],
        ["OR group", () => ({ any: [] })],
        ["NOT group", () => ({ not: null })],
      ]) {
        if (low && !label.toLowerCase().includes(low)) continue;
        const b = document.createElement("button");
        b.className = "menu-item";
        b.textContent = label;
        b.onclick = () => {
          pushHistory();
          insertIntoWhen(state.config.rules[ruleIdx], targetPath, factory());
          closeAllPopovers();
          rerenderRuleCard(ruleIdx);
          scheduleValidation();
        };
        listBox.appendChild(b);
      }
      const d = document.createElement("div");
      d.className = "menu-divider";
      listBox.appendChild(d);
    }

    const chdr = document.createElement("div");
    chdr.className = "menu-section-label";
    chdr.textContent = "Input Condition";
    listBox.appendChild(chdr);

    for (const v of state.config.inputs || []) {
      if (!v.terms.length) continue;
      if (low && !v.name.toLowerCase().includes(low)) continue;
      const b = document.createElement("button");
      b.className = "menu-item";
      b.innerHTML = `<span>${escapeHtml(v.name)}</span><span class="muted">${escapeHtml(v.terms[0].name)}</span>`;
      b.onclick = () => {
        pushHistory();
        insertIntoWhen(state.config.rules[ruleIdx], targetPath, { var: v.name, term: v.terms[0].name });
        closeAllPopovers();
        rerenderRuleCard(ruleIdx);
        scheduleValidation(true);
      };
      listBox.appendChild(b);
    }
  };

  renderOptions("");
  search.addEventListener("input", (e) => renderOptions(e.target.value));
  positionPopover(pop, anchorEl);
  search.focus();
}

function openAddOutputPopover(anchorEl, ruleIdx) {
  closeAllPopovers();
  const pop = $("inline-popover");
  const rule = state.config.rules[ruleIdx];
  pop.innerHTML = `<div class="menu-section-label">Set Output Action</div>`;
  for (const v of state.config.outputs || []) {
    if (!v.terms.length) continue;
    const b = document.createElement("button");
    b.className = "menu-item";
    b.innerHTML = `<span>${escapeHtml(v.name)}</span><span class="muted">${escapeHtml(v.terms[0].name)}</span>`;
    b.onclick = () => {
      pushHistory();
      rule.then = rule.then || {};
      rule.then[v.name] = v.terms[0].name;
      closeAllPopovers();
      rerenderRuleCard(ruleIdx);
      scheduleValidation(true);
    };
    pop.appendChild(b);
  }
  positionPopover(pop, anchorEl);
}

// ============================================================================
// Drag-and-Drop Targets (Bulletproof Sentinel Move + Directional Indicator)
// ============================================================================

function computeDropIndex(containerEl, clientX, clientY) {
  const isVert = containerEl.classList.contains("vertical");
  const kids = [...containerEl.children].filter((c) => !c.classList.contains("drop-indicator") && !c.classList.contains("empty-hint"));
  for (let i = 0; i < kids.length; i++) {
    const r = kids[i].getBoundingClientRect();
    const mid = isVert ? r.top + r.height / 2 : r.left + r.width / 2;
    if ((isVert ? clientY : clientX) < mid) return { index: i, refEl: kids[i], isVert };
  }
  return { index: kids.length, refEl: null, isVert };
}

function attachWhenDropTarget(el, targetRuleIdx, targetPath) {
  el.addEventListener("dragover", (e) => {
    const p = state.dragPayload;
    if (!p || p.kind === "consequent") return;
    e.preventDefault();
    e.stopPropagation();
    el.classList.add("drop-active");
    if (el.classList.contains("ast-children") && targetPath[targetPath.length - 1] !== "not") {
      document.querySelectorAll(".drop-indicator").forEach((d) => d.remove());
      const { index, refEl, isVert } = computeDropIndex(el, e.clientX, e.clientY);
      state.dropTarget = { index };
      const bar = document.createElement("div");
      bar.className = `drop-indicator ${isVert ? "vertical" : "horizontal"}`;
      if (refEl) el.insertBefore(bar, refEl);
      else el.appendChild(bar);
    } else {
      state.dropTarget = { index: null };
    }
  });

  el.addEventListener("dragleave", (e) => {
    if (e.relatedTarget && el.contains(e.relatedTarget)) return;
    e.stopPropagation();
    el.classList.remove("drop-active");
    el.querySelectorAll(":scope > .drop-indicator").forEach((d) => d.remove());
  });

  el.addEventListener("drop", (e) => {
    e.preventDefault();
    e.stopPropagation();
    const payload = state.dragPayload;
    const dropIndex = state.dropTarget?.index ?? null;
    clearDragVisuals();
    if (!payload || payload.kind === "consequent") return;
    const targetRule = state.config.rules[targetRuleIdx];

    if (payload.source === "palette") {
      pushHistory();
      const newNode =
        payload.kind === "condition"
          ? { var: payload.var, term: payload.term }
          : payload.op === "not"
          ? { not: null }
          : { [payload.op]: [] };
      insertIntoWhen(targetRule, targetPath, newNode, dropIndex);
      rerenderRuleCard(targetRuleIdx);
      scheduleValidation(true);
      return;
    }

    if (payload.source === "ast") {
      if (payload.ruleIdx === targetRuleIdx && isDescendantPath(payload.path, targetPath)) return;
      pushHistory();
      const srcRule = state.config.rules[payload.ruleIdx];
      const srcNode = getAstNodeByPath(srcRule.when, payload.path);
      if (!srcNode) return;
      const movedCopy = deepClone(srcNode);
      srcNode.__moving = true;
      insertIntoWhen(targetRule, targetPath, movedCopy, dropIndex);
      purgeMovingNode(srcRule);
      if (payload.ruleIdx !== targetRuleIdx) rerenderRuleCard(payload.ruleIdx);
      rerenderRuleCard(targetRuleIdx);
      scheduleValidation(true);
    }
  });
}

function insertIntoWhen(rule, targetPath, newNode, dropIndex = null) {
  if (targetPath.length === 0) {
    if (!rule.when || (Array.isArray(rule.when.all) && rule.when.all.length === 0)) rule.when = newNode;
    else if (Array.isArray(rule.when.all)) rule.when.all.push(newNode);
    else if (Array.isArray(rule.when.any)) rule.when.any.push(newNode);
    else rule.when = { all: [rule.when, newNode] };
    return;
  }
  const last = targetPath[targetPath.length - 1];
  if (last === "not") {
    const parent = getAstNodeByPath(rule.when, targetPath.slice(0, -1));
    parent.not = parent.not ? { all: [parent.not, newNode] } : newNode;
    return;
  }
  const targetArr = getAstNodeByPath(rule.when, targetPath);
  if (Array.isArray(targetArr)) {
    if (dropIndex !== null && dropIndex >= 0 && dropIndex <= targetArr.length) targetArr.splice(dropIndex, 0, newNode);
    else targetArr.push(newNode);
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
  el.addEventListener("dragleave", (e) => {
    if (e.relatedTarget && el.contains(e.relatedTarget)) return;
    el.classList.remove("drop-active");
  });
  el.addEventListener("drop", (e) => {
    e.preventDefault();
    e.stopPropagation();
    const p = state.dragPayload;
    clearDragVisuals();
    if (!p || p.kind !== "consequent") return;
    pushHistory();
    const rule = state.config.rules[targetRuleIdx];
    rule.then = rule.then || {};
    rule.then[p.var] = p.term;
    rerenderRuleCard(targetRuleIdx);
    scheduleValidation(true);
  });
}

function updateRuleStrengthBadges() {
  const acts = state.simResult?.rule_activations || [];
  const byName = new Map(acts.map((r) => [r.name, r.strength]));
  document.querySelectorAll("[data-strength-rule]").forEach((wrap) => {
    const idx = Number(wrap.dataset.strengthRule);
    const rule = state.config?.rules?.[idx];
    const s = rule ? Number(byName.get(rule.name) ?? 0) : 0;
    const fill = wrap.querySelector(".rule-strength-fill");
    const tag = wrap.querySelector(".rule-strength-tag");
    if (fill) fill.style.width = `${Math.round(s * 100)}%`;
    if (tag) tag.textContent = s.toFixed(2);
    wrap.classList.toggle("firing", s > 0.001);
  });
}

// ============================================================================
// VIEW 1: VARIABLES & UNOCCLUDED DIRECT-MANIPULATION MF EDITOR
// ============================================================================

function addVariable(kind) {
  pushHistory();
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
  if (kind === "outputs") newVar.defuzzify_method = state.config.settings?.default_defuzzify_method || "centroid";
  else state.simInputs[newVar.name] = 5;

  list.push(newVar);
  state.selectedVar = { kind, index: list.length - 1 };
  renderAll();
  scheduleValidation(true);
}

function renderVariablesSidebar() {
  $("badge-vars").textContent = (state.config.inputs || []).length + (state.config.outputs || []).length;
  for (const kind of ["inputs", "outputs"]) {
    const box = $(kind === "inputs" ? "inputs-list" : "outputs-list");
    box.innerHTML = "";
    (state.config[kind] || []).forEach((v, idx) => {
      const item = document.createElement("div");
      const active = state.selectedVar.kind === kind && state.selectedVar.index === idx;
      item.className = `var-nav-item ${active ? "active" : ""}`;
      item.innerHTML = `<span title="${escapeHtml(v.name)}">${escapeHtml(v.name)}</span><span class="var-nav-meta">[${fmtNum(v.range[0], 1)}, ${fmtNum(v.range[1], 1)}]</span>`;
      item.onclick = () => {
        state.selectedVar = { kind, index: idx };
        renderVariablesSidebar();
        renderVariableEditor();
      };
      box.appendChild(item);
    });
  }
}

function renderVariableEditor() {
  const host = $("variable-editor");
  const { kind, index } = state.selectedVar;
  const list = state.config[kind] || [];
  const variable = list[index];

  if (!variable) {
    host.innerHTML = `<div class="empty-hint" style="padding:32px;text-align:center;">Select or add a variable on the left.</div>`;
    return;
  }

  const isOutput = kind === "outputs";
  const curDefuzz = variable.defuzzify_method || state.config.settings.default_defuzzify_method;

  host.innerHTML = `
    <div class="var-header-row">
      <div class="var-title-wrap">
        <input id="edit-var-name" class="var-title-input" type="text" value="${escapeHtml(variable.name)}" />
        <span class="kind-tag ${isOutput ? "output" : ""}">${isOutput ? "Output" : "Input"}</span>
      </div>
      <button id="btn-delete-var" class="btn btn-sm btn-danger">Delete</button>
    </div>

    <div class="var-meta-strip">
      <label class="field-label">Range Min
        <input id="edit-var-min" type="number" step="any" value="${fmtNum(variable.range[0])}" />
      </label>
      <label class="field-label">Range Max
        <input id="edit-var-max" type="number" step="any" value="${fmtNum(variable.range[1])}" />
      </label>
      <label class="field-label">Unit
        <input id="edit-var-unit" type="text" value="${escapeHtml(variable.unit || "")}" placeholder="%, km/h, m…" />
      </label>
      ${
        isOutput
          ? `<label class="field-label">Defuzzification
              <select id="edit-var-defuzz" class="select-control">
                ${Object.entries(DEFUZZ_LABELS)
                  .map(([k, lbl]) => `<option value="${k}" ${curDefuzz === k ? "selected" : ""}>${lbl}</option>`)
                  .join("")}
              </select>
            </label>`
          : ""
      }
    </div>

    <div class="chart-section">
      <div class="chart-header-bar">
        <div id="var-chart-legend" class="chart-legend"></div>
        <span class="chart-drag-hint">Drag vertices on chart · Hold Shift for fine control</span>
      </div>
      <div id="var-preview-chart" class="chart-canvas"></div>
    </div>

    <div class="terms-header">
      <span></span><span>Term</span><span>Shape</span><span>Parameters</span><span></span>
    </div>
    <div id="terms-table"></div>
    <button id="btn-add-term" class="add-term-row-btn">+ Add linguistic term</button>
  `;

  $("edit-var-name").onchange = (e) => {
    const oldName = variable.name;
    const newName = e.target.value.trim();
    if (!newName || newName === oldName) { e.target.value = oldName; return; }
    const allNames = new Set([
      ...(state.config.inputs || []).map((v) => v.name),
      ...(state.config.outputs || []).map((v) => v.name),
    ]);
    if (allNames.has(newName)) {
      showToast(`Variable '${newName}' already exists`);
      e.target.value = oldName;
      return;
    }
    pushHistory();
    variable.name = newName;
    cascadeVarRename(oldName, newName, isOutput);
    if (!isOutput && oldName in state.simInputs) {
      state.simInputs[newName] = state.simInputs[oldName];
      delete state.simInputs[oldName];
    }
    renderAll();
    scheduleValidation(true);
    showToast(`Renamed '${oldName}' → '${newName}'`);
  };

  $("edit-var-min").onchange = (e) => {
    const val = parseFloat(e.target.value);
    if (!Number.isFinite(val) || val >= variable.range[1]) { e.target.value = fmtNum(variable.range[0]); return; }
    pushHistory();
    variable.range[0] = val;
    if (!isOutput) state.simInputs[variable.name] = Math.max(val, state.simInputs[variable.name] ?? val);
    renderVariablesSidebar();
    renderInteractiveMfChart(variable, isOutput);
    renderDockInputs();
    scheduleValidation(true);
  };

  $("edit-var-max").onchange = (e) => {
    const val = parseFloat(e.target.value);
    if (!Number.isFinite(val) || val <= variable.range[0]) { e.target.value = fmtNum(variable.range[1]); return; }
    pushHistory();
    variable.range[1] = val;
    if (!isOutput) state.simInputs[variable.name] = Math.min(val, state.simInputs[variable.name] ?? val);
    renderVariablesSidebar();
    renderInteractiveMfChart(variable, isOutput);
    renderDockInputs();
    scheduleValidation(true);
  };

  $("edit-var-unit").oninput = (e) => {
    variable.unit = e.target.value.trim() || undefined;
    scheduleValidation();
  };

  if (isOutput) {
    $("edit-var-defuzz").onchange = (e) => {
      pushHistory();
      variable.defuzzify_method = e.target.value;
      scheduleValidation(true);
    };
  }

  $("btn-delete-var").onclick = () => {
    pushHistory();
    const removedName = variable.name;
    list.splice(index, 1);
    if (!isOutput) delete state.simInputs[removedName];
    state.selectedVar = { kind, index: Math.max(0, index - 1) };
    renderAll();
    scheduleValidation(true);
  };

  $("btn-add-term").onclick = () => {
    pushHistory();
    variable.terms.push({
      name: `term_${variable.terms.length + 1}`,
      fn: "trimf",
      params: defaultParamsForMf("trimf", variable.range),
    });
    renderVariableEditor();
    renderPalette();
    scheduleValidation(true);
  };

  renderTermsTable(variable, isOutput);
  renderInteractiveMfChart(variable, isOutput);
}

function renderTermsTable(variable, isOutput) {
  const table = $("terms-table");
  table.innerHTML = "";

  variable.terms.forEach((term, tIdx) => {
    const row = document.createElement("div");
    row.className = "term-row";
    row.dataset.termIdx = tIdx;
    row.addEventListener("mouseenter", () => highlightMfTerm(tIdx));
    row.addEventListener("mouseleave", () => highlightMfTerm(null));

    const swatch = document.createElement("span");
    swatch.className = "term-swatch";
    swatch.style.background = SERIES_VARS[tIdx % SERIES_VARS.length];

    const nameIn = document.createElement("input");
    nameIn.type = "text";
    nameIn.value = term.name;
    nameIn.onchange = (e) => {
      const oldTerm = term.name;
      const newTerm = e.target.value.trim();
      if (!newTerm || newTerm === oldTerm) { e.target.value = oldTerm; return; }
      if (variable.terms.some((t, i) => i !== tIdx && t.name === newTerm)) {
        showToast(`Term '${newTerm}' already exists`);
        e.target.value = oldTerm;
        return;
      }
      pushHistory();
      term.name = newTerm;
      cascadeTermRename(variable.name, oldTerm, newTerm, isOutput);
      renderPalette();
      renderRulesList();
      renderInteractiveMfChart(variable, isOutput);
      scheduleValidation(true);
    };

    const fnSel = document.createElement("select");
    fnSel.className = "select-control";
    for (const [fn, info] of Object.entries(MF_SHAPES)) {
      const opt = document.createElement("option");
      opt.value = fn;
      opt.textContent = info.label;
      if (fn === term.fn) opt.selected = true;
      fnSel.appendChild(opt);
    }
    fnSel.onchange = (e) => {
      pushHistory();
      term.fn = e.target.value;
      term.params = defaultParamsForMf(term.fn, variable.range);
      renderTermsTable(variable, isOutput);
      renderInteractiveMfChart(variable, isOutput);
      scheduleValidation(true);
    };

    const paramsWrap = document.createElement("div");
    paramsWrap.className = "params-inline";
    const paramLabels = MF_SHAPES[term.fn]?.params || [];
    paramLabels.forEach((lbl, pIdx) => {
      const pBox = document.createElement("label");
      pBox.className = "param-box";
      pBox.innerHTML = `<span>${lbl}</span>`;
      const pIn = document.createElement("input");
      pIn.type = "number";
      pIn.step = "any";
      pIn.dataset.termIdx = tIdx;
      pIn.dataset.paramIdx = pIdx;
      pIn.value = fmtNum(term.params[pIdx] ?? 0, 3);
      pIn.onchange = (e) => {
        const val = parseFloat(e.target.value);
        if (!Number.isFinite(val)) { e.target.value = fmtNum(term.params[pIdx] ?? 0, 3); return; }
        pushHistory();
        term.params[pIdx] = val;
        renderInteractiveMfChart(variable, isOutput);
        scheduleValidation(true);
      };
      pBox.appendChild(pIn);
      paramsWrap.appendChild(pBox);
    });

    const delBtn = document.createElement("button");
    delBtn.className = "icon-btn";
    delBtn.textContent = "×";
    delBtn.title = "Delete term";
    delBtn.onclick = () => {
      pushHistory();
      variable.terms.splice(tIdx, 1);
      renderTermsTable(variable, isOutput);
      renderPalette();
      renderInteractiveMfChart(variable, isOutput);
      scheduleValidation(true);
    };

    row.append(swatch, nameIn, fnSel, paramsWrap, delBtn);
    table.appendChild(row);
  });
}

function highlightMfTerm(activeIdx) {
  const svg = document.querySelector("#var-preview-chart svg");
  if (!svg) return;
  svg.querySelectorAll(".mf-curve-group").forEach((g) => {
    const idx = Number(g.dataset.termIdx);
    g.classList.toggle("dimmed", activeIdx !== null && idx !== activeIdx);
  });
  // Bring hovered term's handles to front of the handles layer so stacked vertices are easily grabbable!
  if (activeIdx !== null) {
    const hLayer = svg.querySelector(".mf-handles-layer");
    const hGrp = hLayer?.querySelector(`.mf-handle-group[data-term-idx="${activeIdx}"]`);
    if (hLayer && hGrp) hLayer.appendChild(hGrp);
  }
}

function getHandleSpecs(term) {
  const p = term.params;
  if (term.fn === "trimf") return [{ pIdx: 0, x: p[0], y: 0 }, { pIdx: 1, x: p[1], y: 1 }, { pIdx: 2, x: p[2], y: 0 }];
  if (term.fn === "trapmf") return [{ pIdx: 0, x: p[0], y: 0 }, { pIdx: 1, x: p[1], y: 1 }, { pIdx: 2, x: p[2], y: 1 }, { pIdx: 3, x: p[3], y: 0 }];
  if (term.fn === "gaussmf") return [{ pIdx: 0, x: p[0], y: 1 }, { pIdx: 1, x: p[0] + p[1], y: 0.6065, isSpread: true }];
  if (term.fn === "gbellmf") return [{ pIdx: 2, x: p[2], y: 1 }, { pIdx: 0, x: p[2] + p[0], y: 0.5, isWidth: true }];
  if (term.fn === "smf") return [{ pIdx: 0, x: p[0], y: 0 }, { pIdx: 1, x: p[1], y: 1 }];
  if (term.fn === "zmf") return [{ pIdx: 0, x: p[0], y: 1 }, { pIdx: 1, x: p[1], y: 0 }];
  return [];
}

function renderInteractiveMfChart(variable, isOutput) {
  const chartBox = $("var-preview-chart");
  const legendBox = $("var-chart-legend");
  if (!chartBox || !legendBox || !window.FuzzyClient) return;

  const preview = window.FuzzyClient.previewVariable(variable, 141);
  if (!preview.ok) {
    chartBox.innerHTML = `<div class="error-text">Preview error: ${escapeHtml(preview.error)}</div>`;
    return;
  }

  legendBox.innerHTML = "";
  variable.terms.forEach((t, idx) => {
    const item = document.createElement("span");
    item.className = "chart-legend-item";
    item.innerHTML = `<span class="chart-swatch" style="background:${SERIES_VARS[idx % SERIES_VARS.length]}"></span><span>${escapeHtml(t.name)}</span>`;
    item.addEventListener("mouseenter", () => highlightMfTerm(idx));
    item.addEventListener("mouseleave", () => highlightMfTerm(null));
    legendBox.appendChild(item);
  });

  const W = 700, H = 224, padL = 42, padR = 20, padT = 20, padB = 30;
  const plotW = W - padL - padR, plotH = H - padT - padB;
  const u = preview.universe;
  const xMin = u[0], xMax = u[u.length - 1], xSpan = xMax - xMin || 1;
  const sx = (x) => padL + ((x - xMin) / xSpan) * plotW;
  const sy = (y) => padT + (1 - y) * plotH;

  const gridParts = [`<text x="${padL - 8}" y="${padT - 7}" class="chart-tick" text-anchor="end">μ(x)</text>`];
  for (const gy of [0, 0.25, 0.5, 0.75, 1.0]) {
    const y = sy(gy);
    const dash = gy === 0 || gy === 1 ? "" : 'stroke-dasharray="2 3"';
    const stroke = gy === 0 ? "var(--chart-axis)" : "var(--chart-grid)";
    gridParts.push(`<line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="${stroke}" stroke-width="1" ${dash}/>`);
    if (gy === 0 || gy === 0.5 || gy === 1) {
      gridParts.push(`<text x="${padL - 8}" y="${y + 3.5}" class="chart-tick" text-anchor="end">${gy.toFixed(1)}</text>`);
    }
  }
  for (let i = 0; i <= 4; i++) {
    const val = xMin + (xSpan * i) / 4;
    const x = sx(val);
    gridParts.push(`<line x1="${x}" y1="${H - padB}" x2="${x}" y2="${H - padB + 4}" stroke="var(--chart-axis)" stroke-width="1"/>`);
    gridParts.push(`<text x="${x}" y="${H - 11}" class="chart-tick" text-anchor="middle">${fmtNum(val, 2)}</text>`);
  }
  if (variable.unit) {
    gridParts.push(`<text x="${W - padR}" y="${H - 2}" class="chart-tick" text-anchor="end">${escapeHtml(variable.unit)}</text>`);
  }

  // Layer 1: Curves ONLY (pointer-events="none" so they NEVER occlude vertex handles!)
  const curveGroups = [];
  // Layer 2: Vertex Handles ONLY (always on top!)
  const handleGroups = [];

  variable.terms.forEach((term, tIdx) => {
    const vals = preview.terms[term.name] || [];
    const color = SERIES_VARS[tIdx % SERIES_VARS.length];
    const pts = u.map((x, i) => `${sx(x).toFixed(1)},${sy(vals[i]).toFixed(1)}`).join(" ");
    const polyPts = `${sx(xMin).toFixed(1)},${sy(0).toFixed(1)} ${pts} ${sx(xMax).toFixed(1)},${sy(0).toFixed(1)}`;

    curveGroups.push(`<g class="mf-curve-group" data-term-idx="${tIdx}">
      <polygon data-role="poly" fill="${color}" fill-opacity="0.07" points="${polyPts}"/>
      <polyline data-role="line" fill="none" stroke="${color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" points="${pts}"/>
    </g>`);

    const handles = getHandleSpecs(term)
      .map((h) => {
        const cx = sx(Math.min(Math.max(h.x, xMin), xMax));
        const cy = sy(h.y);
        return `<g class="mf-handle" data-term-idx="${tIdx}" data-param-idx="${h.pIdx}" data-spread="${h.isSpread ? 1 : 0}" data-width="${h.isWidth ? 1 : 0}">
          <circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="10" fill="transparent"/>
          <circle class="mf-handle-dot" cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="4.5" fill="var(--chart-bg)" stroke="${color}" stroke-width="2"/>
        </g>`;
      })
      .join("");
    handleGroups.push(`<g class="mf-handle-group" data-term-idx="${tIdx}">${handles}</g>`);
  });

  const crosshair =
    !isOutput && variable.name in state.simInputs
      ? `<line id="mf-sim-crosshair" pointer-events="none" x1="${sx(Math.min(Math.max(state.simInputs[variable.name], xMin), xMax)).toFixed(1)}" y1="${padT}" x2="${sx(Math.min(Math.max(state.simInputs[variable.name], xMin), xMax)).toFixed(1)}" y2="${H - padB}" stroke="var(--chart-crisp)" stroke-width="1.25" stroke-dasharray="3 3" opacity="0.8"/>`
      : "";

  chartBox.innerHTML = `<svg viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg">
    <g pointer-events="none">${gridParts.join("")}</g>
    <line id="mf-snap-guide" pointer-events="none" x1="0" y1="${padT}" x2="0" y2="${H - padB}" stroke="var(--accent)" stroke-width="1" stroke-dasharray="3 3" opacity="0"/>
    ${crosshair}
    <g class="mf-curves-layer" pointer-events="none">${curveGroups.join("")}</g>
    <g class="mf-handles-layer">${handleGroups.join("")}</g>
    <g id="mf-drag-tooltip" pointer-events="none" opacity="0"><rect x="0" y="0" width="96" height="18" rx="3" fill="var(--ink-primary)"/><text x="48" y="12.5" text-anchor="middle" fill="var(--ink-inverse)" font-family="var(--font-mono)" font-size="10.5"></text></g>
  </svg>`;

  wireMfVertexDragging(chartBox.querySelector("svg"), variable, u, { padL, padR, padT, padB, plotW, plotH, xMin, xMax, xSpan, sx, sy });
}

function updateVariableCrosshair() {
  if (state.activeView !== "variables" || state.selectedVar.kind !== "inputs") return;
  const v = state.config?.inputs?.[state.selectedVar.index];
  const line = $("mf-sim-crosshair");
  if (!v || !line) return;
  const [xMin, xMax] = v.range;
  const val = Math.min(Math.max(state.simInputs[v.name] ?? xMin, xMin), xMax);
  const cx = 42 + ((val - xMin) / (xMax - xMin || 1)) * (700 - 42 - 20);
  line.setAttribute("x1", cx.toFixed(1));
  line.setAttribute("x2", cx.toFixed(1));
}

function wireMfVertexDragging(svg, variable, universe, geom) {
  const snapStep = niceStep(geom.xMin, geom.xMax, 100);
  const snapGuide = svg.querySelector("#mf-snap-guide");
  const tooltip = svg.querySelector("#mf-drag-tooltip");
  const hideTip = () => {
    snapGuide.setAttribute("opacity", "0");
    tooltip.setAttribute("opacity", "0");
  };
  svg.addEventListener("pointerleave", hideTip);

  function pointerToDataX(clientX) {
    const ctm = svg.getScreenCTM();
    let svgX;
    if (ctm) {
      const pt = svg.createSVGPoint();
      pt.x = clientX; pt.y = 0;
      svgX = pt.matrixTransform(ctm.inverse()).x;
    } else {
      const r = svg.getBoundingClientRect();
      svgX = ((clientX - r.left) / (r.width || 1)) * 700;
    }
    return geom.xMin + ((svgX - geom.padL) / geom.plotW) * geom.xSpan;
  }

  svg.querySelectorAll(".mf-handle").forEach((handleEl) => {
    handleEl.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      const tIdx = Number(handleEl.dataset.termIdx);
      const pIdx = Number(handleEl.dataset.paramIdx);
      const isSpread = handleEl.dataset.spread === "1";
      const isWidth = handleEl.dataset.width === "1";
      const term = variable.terms[tIdx];
      const curveGroup = svg.querySelector(`.mf-curve-group[data-term-idx="${tIdx}"]`);
      const handleGroup = svg.querySelector(`.mf-handle-group[data-term-idx="${tIdx}"]`);
      const tableRow = document.querySelector(`.term-row[data-term-idx="${tIdx}"]`);

      pushHistory();
      handleEl.setPointerCapture(e.pointerId);
      svg.querySelector(".mf-handles-layer").appendChild(handleGroup);
      if (tableRow) tableRow.classList.add("active-drag");

      const otherVertices = [];
      variable.terms.forEach((other, oIdx) => {
        if (oIdx === tIdx) return;
        getHandleSpecs(other).forEach((h) => otherVertices.push(h.x));
      });

      const onMove = (ev) => {
        let x = Math.min(Math.max(pointerToDataX(ev.clientX), geom.xMin), geom.xMax);
        let snapped = null;
        if (!ev.shiftKey) {
          for (const ov of otherVertices) {
            if (Math.abs(x - ov) <= geom.xSpan * 0.015) { x = ov; snapped = ov; break; }
          }
          if (snapped === null) {
            x = Math.round((x - geom.xMin) / snapStep) * snapStep + geom.xMin;
            x = Math.min(Math.max(x, geom.xMin), geom.xMax);
          }
        }
        x = +x.toFixed(4);

        const p = term.params;
        if (isSpread) p[1] = Math.max(+(geom.xSpan * 0.01).toFixed(4), +(x - p[0]).toFixed(4));
        else if (isWidth) p[0] = Math.max(+(geom.xSpan * 0.01).toFixed(4), +(x - p[2]).toFixed(4));
        else if (term.fn === "trimf" || term.fn === "trapmf" || term.fn === "smf" || term.fn === "zmf") {
          const leftBound = pIdx > 0 ? p[pIdx - 1] : geom.xMin;
          const rightBound = pIdx < p.length - 1 ? p[pIdx + 1] : geom.xMax;
          p[pIdx] = Math.min(Math.max(x, leftBound), rightBound);
        } else {
          p[pIdx] = x;
        }

        const vals = window.FuzzyClient.computeMembership(universe, term.fn, term.params);
        const pts = universe.map((ux, i) => `${geom.sx(ux).toFixed(1)},${geom.sy(vals[i]).toFixed(1)}`).join(" ");
        const polyPts = `${geom.sx(geom.xMin).toFixed(1)},${geom.sy(0).toFixed(1)} ${pts} ${geom.sx(geom.xMax).toFixed(1)},${geom.sy(0).toFixed(1)}`;
        curveGroup.querySelector('[data-role="line"]').setAttribute("points", pts);
        curveGroup.querySelector('[data-role="poly"]').setAttribute("points", polyPts);

        getHandleSpecs(term).forEach((h) => {
          const g = handleGroup.querySelector(`.mf-handle[data-param-idx="${h.pIdx}"]`);
          if (!g) return;
          const hx = geom.sx(Math.min(Math.max(h.x, geom.xMin), geom.xMax)).toFixed(1);
          const hy = geom.sy(h.y).toFixed(1);
          g.querySelectorAll("circle").forEach((c) => { c.setAttribute("cx", hx); c.setAttribute("cy", hy); });
        });

        const numInput = document.querySelector(`#terms-table input[data-term-idx="${tIdx}"][data-param-idx="${pIdx}"]`);
        if (numInput) numInput.value = fmtNum(p[pIdx], 3);

        if (snapped !== null) {
          const gx = geom.sx(snapped).toFixed(1);
          snapGuide.setAttribute("x1", gx);
          snapGuide.setAttribute("x2", gx);
          snapGuide.setAttribute("opacity", "0.75");
        } else {
          snapGuide.setAttribute("opacity", "0");
        }

        const lbl = MF_SHAPES[term.fn]?.params?.[pIdx] || "p";
        const tx = Math.min(Math.max(geom.sx(p[pIdx]) - 48, geom.padL), 700 - geom.padR - 96);
        tooltip.setAttribute("transform", `translate(${tx.toFixed(1)}, 2)`);
        tooltip.setAttribute("opacity", "1");
        tooltip.querySelector("text").textContent = `${lbl} = ${fmtNum(p[pIdx], 2)}`;

        runInstantLocalSimulation();
      };

      const onUp = () => {
        handleEl.removeEventListener("pointermove", onMove);
        handleEl.removeEventListener("pointerup", onUp);
        handleEl.removeEventListener("pointercancel", onUp);
        hideTip();
        if (tableRow) tableRow.classList.remove("active-drag");
        scheduleValidation(true);
      };

      handleEl.addEventListener("pointermove", onMove);
      handleEl.addEventListener("pointerup", onUp);
      handleEl.addEventListener("pointercancel", onUp);
    });
  });
}

// ============================================================================
// SIDE TEST DOCK (Pinned Outputs Top + Optional Rule-Scoped Inputs)
// ============================================================================

function renderDockInputs() {
  const box = $("dock-inputs");
  box.innerHTML = "";
  const allInputs = state.config.inputs || [];
  const activeRule = state.config.rules?.[state.activeRuleIdx];
  const ruleVars = collectRuleInputs(activeRule);

  const scopeBtn = $("btn-dock-scope");
  if (state.activeView === "rules" && allInputs.length > 4 && ruleVars.size > 0 && ruleVars.size < allInputs.length) {
    scopeBtn.classList.remove("hidden");
    scopeBtn.classList.toggle("active", state.dockRuleScoped);
    scopeBtn.textContent = state.dockRuleScoped
      ? `Rule inputs (${ruleVars.size})`
      : `All (${allInputs.length})`;
  } else {
    scopeBtn.classList.add("hidden");
    state.dockRuleScoped = false;
  }

  const visibleInputs = state.dockRuleScoped
    ? allInputs.filter((v) => ruleVars.has(v.name))
    : allInputs;

  for (const v of visibleInputs) {
    const [lo, hi] = v.range;
    const step = niceStep(lo, hi, 200);
    const val = state.simInputs[v.name] ?? +((lo + hi) / 2).toFixed(4);
    state.simInputs[v.name] = val;

    const item = document.createElement("div");
    item.className = "dock-slider-item";

    const top = document.createElement("div");
    top.className = "slider-top";
    top.innerHTML = `<span class="slider-name">${escapeHtml(v.name)}</span>`;

    const numIn = document.createElement("input");
    numIn.type = "number";
    numIn.className = "slider-num";
    numIn.step = "any";
    numIn.value = fmtNum(val);

    const rangeIn = document.createElement("input");
    rangeIn.type = "range";
    rangeIn.className = "slider-range";
    rangeIn.min = lo;
    rangeIn.max = hi;
    rangeIn.step = step;
    rangeIn.value = val;

    rangeIn.addEventListener("input", (e) => {
      const n = parseFloat(e.target.value);
      if (!Number.isFinite(n)) return;
      state.simInputs[v.name] = n;
      numIn.value = fmtNum(n);
      runInstantLocalSimulation();
      scheduleSimulation();
    });
    numIn.addEventListener("input", (e) => {
      const n = parseFloat(e.target.value);
      if (!Number.isFinite(n)) return;
      state.simInputs[v.name] = n;
      rangeIn.value = Math.min(Math.max(n, lo), hi);
      runInstantLocalSimulation();
      scheduleSimulation();
    });
    numIn.addEventListener("blur", () => { numIn.value = fmtNum(state.simInputs[v.name]); });

    top.appendChild(numIn);
    const fuzzLine = document.createElement("div");
    fuzzLine.className = "active-fuzz-line";
    fuzzLine.dataset.dockFuzz = v.name;

    item.append(top, rangeIn, fuzzLine);
    box.appendChild(item);
  }
}

function updateDockFuzzLines(res) {
  document.querySelectorAll("[data-dock-fuzz]").forEach((el) => {
    const terms = res.fuzzified_inputs?.[el.dataset.dockFuzz] || {};
    const active = Object.entries(terms)
      .filter(([, s]) => s > 0.01)
      .sort((a, b) => b[1] - a[1])
      .map(([t, s]) => `${t} ${s.toFixed(2)}`);
    el.textContent = active.length ? active.join(" · ") : "—";
  });
}

function renderDockOutputs(res) {
  const box = $("dock-outputs");
  box.innerHTML = "";
  const sorted = [...(state.config.outputs || [])].sort((a, b) => {
    const fa = res.output_curves?.[a.name]?.fired ? 1 : 0;
    const fb = res.output_curves?.[b.name]?.fired ? 1 : 0;
    return fb - fa;
  });

  for (const outVar of sorted) {
    const curve = res.output_curves?.[outVar.name];
    if (!curve) continue;
    const [lo, hi] = outVar.range;
    const pct = Math.min(100, Math.max(0, ((curve.crisp - lo) / (hi - lo || 1)) * 100));
    const row = document.createElement("div");
    row.className = "dock-output-row";
    row.style.opacity = curve.fired ? "1" : "0.55";
    row.innerHTML = `
      <div class="dock-output-top">
        <span><span class="fired-dot ${curve.fired ? "" : "idle"}"></span>${escapeHtml(outVar.name)}</span>
        <span class="dock-output-val">${curve.crisp.toFixed(2)}${outVar.unit ? " " + escapeHtml(outVar.unit) : ""}</span>
      </div>
      <div class="dock-output-bar-track">
        <div class="dock-output-bar-marker" style="left:${pct.toFixed(1)}%"></div>
      </div>
    `;
    box.appendChild(row);
  }
}

// ============================================================================
// VIEW 3: FULL SIMULATOR (Unified Desmos MF Scrubbers + Smart Multi-Output Grid)
// ============================================================================

function renderFullSimSliders() {
  const box = $("sim-sliders");
  box.innerHTML = "";

  for (const v of state.config.inputs || []) {
    const [lo, hi] = v.range;
    const step = niceStep(lo, hi, 200);
    const val = state.simInputs[v.name] ?? +((lo + hi) / 2).toFixed(4);
    state.simInputs[v.name] = val;

    const row = document.createElement("div");
    row.className = "slider-row";

    const top = document.createElement("div");
    top.className = "slider-top";
    top.innerHTML = `<span class="slider-name">${escapeHtml(v.name)} <span class="muted">${escapeHtml(v.unit || "")}</span></span>`;

    const numIn = document.createElement("input");
    numIn.type = "number";
    numIn.className = "slider-num";
    numIn.step = "any";
    numIn.value = fmtNum(val);

    // Single unified interactive MF scrubber (replaces stacked sparkline + range slider!)
    const scrubber = document.createElement("div");
    scrubber.className = "scrubber-box";
    scrubber.tabIndex = 0;
    scrubber.setAttribute("role", "slider");
    scrubber.setAttribute("aria-label", v.name);
    scrubber.setAttribute("aria-valuemin", String(lo));
    scrubber.setAttribute("aria-valuemax", String(hi));
    scrubber.setAttribute("aria-valuenow", String(val));
    scrubber.title = `Drag across curve or use ← / → keys to adjust ${v.name}`;
    scrubber.innerHTML = buildDesmosScrubberSvg(v, val);

    const footer = document.createElement("div");
    footer.className = "scrubber-footer";
    footer.innerHTML = `<span class="scrubber-bounds">${fmtNum(lo, 1)}</span><span class="active-fuzz-line" data-full-fuzz="${escapeHtml(v.name)}"></span><span class="scrubber-bounds">${fmtNum(hi, 1)}</span>`;

    const applyNewVal = (n, updateNum) => {
      const clamped = Math.min(Math.max(n, lo), hi);
      state.simInputs[v.name] = clamped;
      scrubber.setAttribute("aria-valuenow", String(clamped));
      if (updateNum) numIn.value = fmtNum(clamped);
      updateDesmosScrubberCursor(scrubber, v, clamped);
      runInstantLocalSimulation();
      scheduleSimulation();
    };

    numIn.addEventListener("input", (e) => {
      const n = parseFloat(e.target.value);
      if (Number.isFinite(n)) applyNewVal(n, false);
    });
    numIn.addEventListener("blur", () => { numIn.value = fmtNum(state.simInputs[v.name]); });

    wireDesmosScrubber(scrubber, v, step, (n) => applyNewVal(n, true));

    top.appendChild(numIn);
    row.append(top, scrubber, footer);
    box.appendChild(row);
  }
}

function buildDesmosScrubberSvg(variable, currentVal) {
  const W = 264, H = 64, padL = 8, padR = 8, padT = 8, padB = 12;
  const plotW = W - padL - padR, plotH = H - padT - padB;
  const preview = window.FuzzyClient.previewVariable(variable, 61);
  if (!preview.ok) return "";
  const u = preview.universe;
  const xMin = u[0], xMax = u[u.length - 1], xSpan = xMax - xMin || 1;
  const sx = (x) => padL + ((x - xMin) / xSpan) * plotW;
  const sy = (y) => padT + (1 - y) * plotH;

  const lines = [`<line x1="${padL}" y1="${sy(0)}" x2="${W - padR}" y2="${sy(0)}" stroke="var(--border-strong)" stroke-width="2" stroke-linecap="round"/>`];
  variable.terms.forEach((t, idx) => {
    const vals = preview.terms[t.name] || [];
    const color = SERIES_VARS[idx % SERIES_VARS.length];
    const pts = u.map((x, i) => `${sx(x).toFixed(1)},${sy(vals[i]).toFixed(1)}`).join(" ");
    lines.push(`<polyline fill="none" stroke="${color}" stroke-width="1.35" opacity="0.82" points="${pts}"/>`);
  });

  const cx = sx(Math.min(Math.max(currentVal, xMin), xMax));
  lines.push(`<line data-role="cursor" x1="${cx.toFixed(1)}" y1="${padT}" x2="${cx.toFixed(1)}" y2="${sy(0)}" stroke="var(--chart-crisp)" stroke-width="1.6"/>`);
  lines.push(`<circle data-role="thumb" cx="${cx.toFixed(1)}" cy="${sy(0)}" r="5.5" fill="var(--bg-surface)" stroke="var(--chart-crisp)" stroke-width="2.2"/>`);
  return `<svg viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg">${lines.join("")}</svg>`;
}

function updateDesmosScrubberCursor(scrubber, variable, val) {
  const [lo, hi] = variable.range;
  const cx = (8 + ((Math.min(Math.max(val, lo), hi) - lo) / (hi - lo || 1)) * (264 - 16)).toFixed(1);
  const line = scrubber.querySelector('[data-role="cursor"]');
  const thumb = scrubber.querySelector('[data-role="thumb"]');
  if (line) { line.setAttribute("x1", cx); line.setAttribute("x2", cx); }
  if (thumb) thumb.setAttribute("cx", cx);
}

function wireDesmosScrubber(scrubber, variable, step, onValue) {
  const [lo, hi] = variable.range;
  const toVal = (clientX) => {
    const r = scrubber.getBoundingClientRect();
    const padRatio = 8 / 264;
    const rawRatio = ((clientX - r.left) / (r.width || 1) - padRatio) / (1 - 2 * padRatio);
    const ratio = Math.min(1, Math.max(0, rawRatio));
    const raw = lo + ratio * (hi - lo);
    return Math.min(hi, Math.max(lo, +(Math.round((raw - lo) / step) * step + lo).toFixed(4)));
  };

  scrubber.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    scrubber.focus();
    scrubber.setPointerCapture(e.pointerId);
    onValue(toVal(e.clientX));
    const onMove = (ev) => onValue(toVal(ev.clientX));
    const onUp = () => {
      scrubber.removeEventListener("pointermove", onMove);
      scrubber.removeEventListener("pointerup", onUp);
      scrubber.removeEventListener("pointercancel", onUp);
    };
    scrubber.addEventListener("pointermove", onMove);
    scrubber.addEventListener("pointerup", onUp);
    scrubber.addEventListener("pointercancel", onUp);
  });

  scrubber.addEventListener("keydown", (e) => {
    const cur = state.simInputs[variable.name] ?? lo;
    const delta = e.shiftKey ? step * 10 : step * 2;
    if (e.key === "ArrowRight" || e.key === "ArrowUp") {
      e.preventDefault();
      onValue(Math.min(hi, +(cur + delta).toFixed(4)));
    } else if (e.key === "ArrowLeft" || e.key === "ArrowDown") {
      e.preventDefault();
      onValue(Math.max(lo, +(cur - delta).toFixed(4)));
    }
  });
}

function renderFullSimResults(res) {
  const warnBox = $("sim-warnings");
  const filteredWarnings = (res.warnings || []).filter((w) => !w.includes("No rules fired"));
  if (filteredWarnings.length > 0) {
    warnBox.innerHTML = filteredWarnings.map((w) => `<div>${escapeHtml(w)}</div>`).join("");
    warnBox.classList.remove("hidden");
  } else {
    warnBox.classList.add("hidden");
  }

  document.querySelectorAll("[data-full-fuzz]").forEach((el) => {
    const terms = res.fuzzified_inputs?.[el.dataset.fullFuzz] || {};
    const active = Object.entries(terms)
      .filter(([, s]) => s > 0.01)
      .sort((a, b) => b[1] - a[1])
      .map(([t, s]) => `${t} ${s.toFixed(2)}`);
    el.textContent = active.length ? active.join(" · ") : "—";
  });

  // Smart Multi-Output Density: show full charts for fired outputs (+ user-expanded); compact strip for idle when > 3 outputs
  const allOutputs = state.config.outputs || [];
  const condenseIdle = allOutputs.length > 3;
  const fullList = [];
  const idleList = [];

  for (const outVar of allOutputs) {
    const curve = res.output_curves?.[outVar.name];
    if (!curve) continue;
    if (!condenseIdle || curve.fired || state.expandedIdleOutputs.has(outVar.name)) fullList.push({ outVar, curve });
    else idleList.push({ outVar, curve });
  }
  if (fullList.length === 0 && idleList.length > 0) {
    fullList.push(...idleList.splice(0, 2));
  }

  const grid = $("sim-output-grid");
  grid.innerHTML = "";
  for (const { outVar, curve } of fullList) {
    const sheet = document.createElement("div");
    sheet.className = "output-sheet";
    sheet.innerHTML = `
      <div class="output-sheet-top">
        <div>
          <div class="output-sheet-title">${escapeHtml(outVar.name)}</div>
          <div class="output-sheet-meta"><span class="fired-dot ${curve.fired ? "" : "idle"}"></span>${curve.fired ? "Active" : "No rules matched"} · ${escapeHtml(curve.defuzzify_method)}</div>
        </div>
        <div class="metric-value">${curve.crisp.toFixed(2)}<span class="metric-unit">${escapeHtml(outVar.unit || "")}</span></div>
      </div>
      <div class="chart-legend">${buildOutputLegendHtml(curve)}</div>
      <div class="chart-canvas">${buildOutputDefuzzSvg(curve, outVar.unit)}</div>
    `;
    grid.appendChild(sheet);
  }

  const idleBox = $("sim-idle-outputs");
  if (idleList.length > 0) {
    idleBox.classList.remove("hidden");
    idleBox.innerHTML = `
      <div class="idle-outputs-header">
        <span>${idleList.length} inactive output${idleList.length === 1 ? "" : "s"} (click to inspect chart)</span>
      </div>
      <div class="idle-chips"></div>
    `;
    const chips = idleBox.querySelector(".idle-chips");
    for (const { outVar, curve } of idleList) {
      const chip = document.createElement("button");
      chip.className = "idle-chip";
      chip.textContent = `${outVar.name}: ${curve.crisp.toFixed(2)}`;
      chip.onclick = () => {
        state.expandedIdleOutputs.add(outVar.name);
        renderFullSimResults(res);
      };
      chips.appendChild(chip);
    }
  } else {
    idleBox.classList.add("hidden");
  }

  renderRuleTraceTable(res);
}

function buildOutputLegendHtml(curve) {
  const items = Object.keys(curve.terms || {}).map(
    (name, idx) =>
      `<span class="chart-legend-item"><span class="chart-swatch" style="background:${SERIES_VARS[idx % SERIES_VARS.length]}"></span><span>${escapeHtml(name)}</span></span>`
  );
  items.push(
    `<span class="chart-legend-item"><span class="chart-swatch" style="background:var(--chart-agg-stroke)"></span><span>aggregated</span></span>`
  );
  return items.join("");
}

function buildOutputDefuzzSvg(curve, unit) {
  const uid = ++svgUid;
  const W = 540, H = 176, padL = 38, padR = 16, padT = 24, padB = 26;
  const plotW = W - padL - padR, plotH = H - padT - padB;
  const u = curve.universe;
  const xMin = u[0], xMax = u[u.length - 1], xSpan = xMax - xMin || 1;
  const sx = (x) => padL + ((x - xMin) / xSpan) * plotW;
  const sy = (y) => padT + (1 - y) * plotH;

  const lines = [
    `<defs>
      <pattern id="agg-hatch-${uid}" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
        <line x1="0" y1="0" x2="0" y2="6" stroke="var(--chart-agg-hatch)" stroke-width="1.5"/>
      </pattern>
    </defs>`,
  ];

  for (const gy of [0, 0.5, 1.0]) {
    const y = sy(gy);
    const stroke = gy === 0 ? "var(--chart-axis)" : "var(--chart-grid)";
    const dash = gy === 0.5 ? 'stroke-dasharray="2 3"' : "";
    lines.push(`<line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="${stroke}" stroke-width="1" ${dash}/>`);
    lines.push(`<text x="${padL - 7}" y="${y + 3.5}" class="chart-tick" text-anchor="end">${gy.toFixed(1)}</text>`);
  }
  for (let i = 0; i <= 4; i++) {
    const val = xMin + (xSpan * i) / 4;
    const x = sx(val);
    lines.push(`<line x1="${x}" y1="${H - padB}" x2="${x}" y2="${H - padB + 4}" stroke="var(--chart-axis)" stroke-width="1"/>`);
    lines.push(`<text x="${x}" y="${H - 9}" class="chart-tick" text-anchor="middle">${fmtNum(val, 2)}</text>`);
  }

  Object.entries(curve.terms || {}).forEach(([, vals], idx) => {
    const color = SERIES_VARS[idx % SERIES_VARS.length];
    const pts = u.map((x, i) => `${sx(x).toFixed(1)},${sy(vals[i]).toFixed(1)}`).join(" ");
    lines.push(`<polyline fill="none" stroke="${color}" stroke-width="1.35" stroke-dasharray="4 3" opacity="0.65" points="${pts}"/>`);
  });

  if (curve.aggregated && curve.aggregated.length === u.length) {
    const pts = u.map((x, i) => `${sx(x).toFixed(1)},${sy(curve.aggregated[i]).toFixed(1)}`).join(" ");
    const polyPts = `${sx(xMin).toFixed(1)},${sy(0).toFixed(1)} ${pts} ${sx(xMax).toFixed(1)},${sy(0).toFixed(1)}`;
    lines.push(`<polygon fill="var(--chart-agg-fill)" points="${polyPts}"/>`);
    lines.push(`<polygon fill="url(#agg-hatch-${uid})" points="${polyPts}"/>`);
    lines.push(`<polyline fill="none" stroke="var(--chart-agg-stroke)" stroke-width="2" stroke-linejoin="round" points="${pts}"/>`);
  }

  const cx = sx(Math.min(Math.max(curve.crisp, xMin), xMax));
  lines.push(`<line x1="${cx.toFixed(1)}" y1="${padT}" x2="${cx.toFixed(1)}" y2="${H - padB}" stroke="var(--chart-crisp)" stroke-width="1.75"/>`);
  lines.push(`<circle cx="${cx.toFixed(1)}" cy="${sy(0).toFixed(1)}" r="4" fill="var(--chart-bg)" stroke="var(--chart-crisp)" stroke-width="2"/>`);

  const labelText = `Output = ${curve.crisp.toFixed(2)}${unit ? " " + unit : ""}`;
  const tagW = Math.max(82, labelText.length * 6.5 + 14);
  const tagX = Math.min(Math.max(cx - tagW / 2, padL), W - padR - tagW);
  lines.push(`<rect x="${tagX.toFixed(1)}" y="3" width="${tagW.toFixed(1)}" height="17" rx="3" fill="var(--chart-bg)" stroke="var(--chart-crisp)" stroke-width="1"/>`);
  lines.push(`<text x="${(tagX + tagW / 2).toFixed(1)}" y="14.5" text-anchor="middle" fill="var(--chart-crisp)" font-family="var(--font-mono)" font-size="10.5" font-weight="600">${escapeHtml(labelText)}</text>`);

  return `<svg viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg">${lines.join("")}</svg>`;
}

function renderRuleTraceTable(res) {
  const box = $("sim-rules-table");
  const all = [...(res.rule_activations || [])].sort((a, b) => b.strength - a.strength);
  const active = all.filter((r) => r.strength > 0.001);
  const inactiveCount = all.length - active.length;

  const toggleBtn = $("btn-trace-toggle");
  if (inactiveCount > 0) {
    toggleBtn.classList.remove("hidden");
    toggleBtn.textContent = state.showInactiveTrace
      ? `Hide ${inactiveCount} inactive`
      : `Show ${inactiveCount} inactive`;
  } else {
    toggleBtn.classList.add("hidden");
  }

  const shown = state.showInactiveTrace ? all : active;
  if (shown.length === 0) {
    box.innerHTML = `<div class="empty-hint">No rules fired for the current input values.</div>`;
    return;
  }

  box.innerHTML = "";
  for (const r of shown) {
    const row = document.createElement("div");
    row.className = "sim-rule-row";
    row.style.opacity = r.strength > 0.001 ? "1" : "0.45";
    const thenEntries = Object.entries(r.then);
    const thenTxt =
      thenEntries.length <= 2
        ? thenEntries.map(([k, v]) => `${k} = ${v}`).join(", ")
        : `${thenEntries[0][0]} = ${thenEntries[0][1]} (+${thenEntries.length - 1})`;

    row.innerHTML = `
      <div>
        <strong>${escapeHtml(r.name)}</strong><span class="sim-rule-edit-hint">Edit →</span>
        <div class="muted" style="font-size:11px;">${escapeHtml(thenTxt)}</div>
      </div>
      <div class="sim-rule-expr" title="${escapeHtml(r.expression)}">${escapeHtml(r.expression)}</div>
      <div class="strength-bar-wrap">
        <div class="strength-bar-bg"><div class="strength-bar-fill" style="width:${Math.round(r.strength * 100)}%"></div></div>
        <span class="strength-val">${r.strength.toFixed(2)}</span>
      </div>
    `;
    row.onclick = () => {
      const idx = (state.config.rules || []).findIndex((cr) => cr.name === r.name);
      if (idx >= 0) {
        state.activeRuleIdx = idx;
        state.collapsedRules.delete(idx);
        switchView("rules");
        renderRulesList();
        const el = $("rules-list").querySelector(`.rule-card[data-rule-idx="${idx}"]`);
        if (el) el.scrollIntoView({ behavior: "smooth", block: "center" });
      }
    };
    box.appendChild(row);
  }
}

// ============================================================================
// CODE DRAWER SNIPPETS (Showcases `load_model` + `.predict()`)
// ============================================================================

function updateCodeSnippets() {
  if (!state.config) return;
  const slug = slugify(state.config.name);
  const sampleInputs = {};
  for (const v of state.config.inputs || []) {
    sampleInputs[v.name] = +(state.simInputs[v.name] ?? (v.range[0] + v.range[1]) / 2).toFixed(3);
  }
  const pyInputs = JSON.stringify(sampleInputs, null, 4);

  $("python-snippet").textContent = `# Install once:
#   pip install git+https://github.com/adaj/fuzzy-expert-system.git

from fuzzy_expert import load_model

# Load the YAML model exported from Fuzzy Studio
model = load_model("${slug}.yml")

outputs = model.predict(${pyInputs})
print(outputs)

# Optional: inspect which rules fired and why
trace = model.compute_detailed(${pyInputs})
for rule in trace.rule_activations:
    if rule.strength > 0:
        print(f"{rule.name}: {rule.strength:.2f} -> {rule.then}")`;

  $("cli-snippet").textContent = `fuzzy-expert validate ${slug}.yml
fuzzy-expert compute ${slug}.yml --inputs '${JSON.stringify(sampleInputs)}'
fuzzy-expert plot ${slug}.yml --out-dir ./plots --inputs '${JSON.stringify(sampleInputs)}'`;
}

document.addEventListener("DOMContentLoaded", initApp);
