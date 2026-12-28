# Fuzzy Expert System & Fuzzy Studio

A next-generation **Mamdani Fuzzy Expert System** library, CLI, and interactive **Fuzzy Studio** workbench — powered by [`scikit-fuzzy`](https://pythonhosted.org/scikit-fuzzy/) and driven by a **single portable YAML model file**.

Design membership functions visually (or calibrate them via **K-Means** from CSV datasets or simulated prior distributions), compose transparent `IF / THEN` rules with drag-and-drop blocks, simulate cause-and-effect in real time, and **export a `.yml` model** that loads directly into Python in 2 lines of code.

**Live Interactive Studio (GitHub Pages):** **[https://adaj.github.io/fuzzy-expert-system/](https://adaj.github.io/fuzzy-expert-system/)**

*(Runs 100% in the browser with a client-side Mamdani engine validated for numerical parity against `scikit-fuzzy`, and automatically uses the local Python `scikit-fuzzy` backend when launched with `fuzzystudio ui`.)*

![Fuzzy Studio Live Simulator — Sendai Subway Fuzzy Train Controller](docs/screenshots/studio_simulate.png)

---

## Visual Tour of Fuzzy Studio

The workbench follows a linear authoring flow — **Variables → Rules → Simulate → Export `.yml`** — with 4 curated color palettes (**Celadon**, **Navy**, **Crimson**, **Grey**) that you can cycle anytime by **clicking the Fuzzy Studio logo** in the top-left corner (plus optional Dark Mode under `···`).

### 1. Variables & Interactive Membership Curves
Sculpt membership functions (`Triangular`, `Trapezoidal`, `Gaussian`, `Bell`, `S-Curve`, `Z-Curve`) by **dragging vertices directly on the SVG canvas** (with magnetic alignment snapping between neighboring terms) or editing clean single-row parameters.

![Variables and Interactive Membership Curves](docs/screenshots/studio_variables.png)

### 2. Data-Driven K-Means Membership Fitting (Simulated Priors & CSV)
Calibrate input membership functions automatically using 1D K-Means clustering — either from a **historical CSV dataset** or from **simulated prior distributions** (`Normal`, `Bimodal`, `Right-Skewed`, `Uniform`) with a live cluster histogram, centroids, and overlaid curve preview.

![Auto-Fit Memberships via K-Means with Simulated Bimodal Distribution](docs/screenshots/studio_kmeans.png)

### 3. Visual Drag-and-Drop Rule Builder & Live Test Panel
Author arbitrarily nested `AND` / `OR` / `NOT` rules via drag-and-drop blocks, inline term switchers, or per-rule text mode. Larger rulebases automatically open in a scannable accordion view with live firing bars, and the collapsible **Live Test** panel pins outputs at the top while letting you scope inputs to the active rule.

![Visual Rule Builder and Pinned Live Test Panel — Clair APT-Base](docs/screenshots/studio_rules.png)

### 4. Real-Time Mamdani Simulator
Scrub directly across each input's mini membership curve (or use keyboard arrows `←`/`→`), inspect the 45° hatched Mamdani aggregated output curve and defuzzified value, and trace exactly which rules fired — clicking any rule jumps straight to it in the Rule Builder.

---

## Built-in Models

| Model | File | Inputs / Outputs / Rules | Highlights |
|---|---|---|---|
| **Tipping Problem** | [`examples/tipping.yml`](examples/tipping.yml) | 2 in · 1 out · 3 rules | Classic Mamdani tutorial (`trimf`, `centroid`) |
| **Sendai Subway Train Controller** | [`examples/sendai_train.yml`](examples/sendai_train.yml) | 3 in · 1 out · 12 rules | Bipolar traction/braking (`-100%` to `+100%`) inspired by Hitachi's Sendai ATO |
| **Clair APT-Base** | [`examples/clair_apt_base.yml`](examples/clair_apt_base.yml) | 12 in · 8 out · 12 rules | Multi-output triggering using `som` defuzzification and 8-output `not_active` suppression rules |

---

## Installation

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -e ".[ui,dev]"
```

Or install directly from GitHub into any Python project:

```bash
pip install git+https://github.com/adaj/fuzzy-expert-system.git
```

*(Installs the `fuzzystudio` Python package and CLI. Append `#egg=fuzzystudio[ui]` or install with `pip install "fuzzystudio[ui] @ git+https://github.com/adaj/fuzzy-expert-system.git"` if you also want the local FastAPI UI server.)*

---

## Quick Start

### 1. Launch Fuzzy Studio Locally

```bash
fuzzystudio ui
```

Opens at `http://127.0.0.1:8000` backed by local Python `scikit-fuzzy`. Build or tweak your model, then click **Export `.yml`**.

### 2. Load Exported Models in Python

```python
from fuzzystudio import load_model

# Load any YAML model exported from Fuzzy Studio
model = load_model("examples/sendai_train.yml")

# Run Mamdani inference
outputs = model.predict({
    "distance_to_station": 150,
    "speed": 50,
    "speed_error": 10,
})
print(outputs)  # {'traction_brake': -37.76...}

# Full diagnostic trace (fuzzified inputs, rule firing strengths, defuzzified curves)
trace = model.compute_detailed({
    "distance_to_station": 150,
    "speed": 50,
    "speed_error": 10,
})
for rule in trace.rule_activations:
    if rule.strength > 0:
        print(f"{rule.name}: {rule.strength:.2f} -> {rule.then}")
```

### 3. Generate Memberships Programmatically via K-Means

```python
from fuzzystudio import fit_memberships_from_csv, fit_memberships_from_distribution

# From a real CSV dataset
variables, summary = fit_memberships_from_csv(
    "examples/sample_data.csv",
    n_terms=3,
    mf_type="trapmf",
)

# Or from a simulated prior distribution (normal | bimodal | skewed | uniform)
var, diagnostics = fit_memberships_from_distribution(
    name="network_latency",
    min_val=0,
    max_val=500,
    distribution="bimodal",
    n_samples=500,
    n_terms=3,
    mf_type="trapmf",
)
```

### 4. CLI Usage

```bash
# Validate a unified YAML model
fuzzystudio validate examples/tipping.yml

# Run inference (JSON or --set KEY=VALUE)
fuzzystudio compute examples/tipping.yml --inputs '{"food_quality": 6.5, "service_quality": 9.8}'
fuzzystudio compute examples/sendai_train.yml --set distance_to_station=150 --set speed=50 --set speed_error=10

# Save publication-ready matplotlib plots (memberships + defuzzified output)
fuzzystudio plot examples/sendai_train.yml --out-dir ./plots --set distance_to_station=150 --set speed=50 --set speed_error=10

# Auto-fit input memberships from a CSV via K-Means
fuzzystudio fit-csv examples/sample_data.csv --terms 3 --mf trapmf --out fitted_model.yml --plots-dir ./clusters
```

---

## Unified YAML Model Format

Every model is stored in a single human-readable `.yml` file supporting all 6 `scikit-fuzzy` membership functions (`trimf`, `trapmf`, `gaussmf`, `gbellmf`, `smf`, `zmf`), all 5 defuzzification methods (`centroid`, `bisector`, `mom`, `som`, `lom`), nested boolean AST or string rules, and multiple consequents per rule:

```yaml
name: Tipping Problem
settings:
  input_resolution: 101
  output_resolution: 101
  default_defuzzify_method: centroid

inputs:
  - name: service_quality
    range: [0, 10]
    unit: pts
    terms:
      - name: poor
        fn: trimf
        params: [0, 0, 5]
      - name: average
        fn: trimf
        params: [0, 5, 10]
      - name: good
        fn: trimf
        params: [5, 10, 10]

outputs:
  - name: tip
    range: [0, 25]
    unit: "%"
    defuzzify_method: centroid
    terms:
      - name: low
        fn: trimf
        params: [0, 0, 13]
      - name: medium
        fn: trimf
        params: [0, 13, 25]
      - name: high
        fn: trimf
        params: [13, 25, 25]

rules:
  # Structured AST (maps 1-to-1 with Fuzzy Studio's drag-and-drop blocks)
  - name: great_experience
    when:
      any:
        - { var: service_quality, term: good }
        - { var: food_quality, term: good }
    then:
      tip: high

  # Or readable string expression (compiles to the exact same AST)
  - name: average_service
    when: "service_quality is average"
    then:
      tip: medium
```

---

## Testing & GitHub Pages Deployment

```bash
# Run the full test suite (engine, rules, examples, K-Means, plotting, FastAPI, and JS vs scikit-fuzzy parity)
pytest -v

# Build the static GitHub Pages bundle locally
python scripts/build_pages.py --out site
```

Pushes to `main` automatically run `pytest`, build the static Studio bundle via [`.github/workflows/pages.yml`](.github/workflows/pages.yml), and deploy to **GitHub Pages**.
