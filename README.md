# Fuzzy Expert System

A general-purpose **Mamdani Fuzzy Expert System** library, CLI, and interactive **Drag-and-Drop Fuzzy Studio**, powered by [`scikit-fuzzy`](https://pythonhosted.org/scikit-fuzzy/) and driven by a **single unified YAML configuration file**.

**Live Interactive Studio (GitHub Pages):** `https://adaj.github.io/fuzzy-expert-system/`

*(Runs 100% in the browser via a client-side Mamdani engine validated for numerical parity against `scikit-fuzzy` — and automatically switches to the local Python `scikit-fuzzy` backend when launched via `fuzzy-expert ui`.)*

## Features

- **Single-file YAML configuration**: define inputs, outputs, membership functions, defuzzification methods, and rules in one portable `.yml` file.
- **Powered by `scikit-fuzzy`**: supports all 6 membership functions (`trimf`, `trapmf`, `gaussmf`, `gbellmf`, `smf`, `zmf`) and all 5 defuzzification methods (`centroid`, `bisector`, `mom`, `som`, `lom`).
- **Expressive, domain-agnostic rules**:
  - Nested boolean AST (`all` / `any` / `not` / `{var, term}`) mapping 1-to-1 with visual drag-and-drop blocks.
  - Readable string DSL (`"(service_quality is good or food_quality is good) and not (price is high)"`).
  - Full support for **multiple consequents per rule** and graceful fallback when no rule fires.
- **Interactive Fuzzy Studio (`fuzzy-expert ui`)**:
  - Visual variable & membership function editor with real-time SVG curves.
  - **Drag-and-Drop Rule Builder** for nesting `AND`, `OR`, `NOT`, input conditions, and output actions.
  - **Live Simulator** with input sliders, fuzzification badges, aggregated defuzzification plots, and rule firing trace.
  - Two-way YAML editor + CSV K-Means wizard.
- **Data-driven K-Means membership fitting**: automatically generate trapezoidal or triangular input membership functions directly from any CSV dataset.
- **Built-in examples**:
  - [`examples/tipping.yml`](examples/tipping.yml) — Classic Mamdani tipping problem.
  - [`examples/sendai_train.yml`](examples/sendai_train.yml) — Fuzzy Automatic Train Operation (ATO) controller inspired by Japan's Sendai Subway.
  - [`examples/clair_apt_base.yml`](examples/clair_apt_base.yml) — Multi-variable, multi-output triggering system with `som` defuzzification and suppression rules.

---

## Installation

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -e ".[ui,dev]"
```

*(Install without `[ui]` if you only need the headless Python library and CLI.)*

---

## Quick Start

### 1. Launch the Drag-and-Drop Fuzzy Studio

```bash
fuzzy-expert ui
```

Open `http://127.0.0.1:8000` to load the built-in examples (*Tipping*, *Sendai Subway*, *Clair APT-Base*), drag and drop rule blocks, simulate inputs in real time, fit variables from a CSV, and export your `.yml` file.

### 2. Python API

```python
from fuzzy_expert import FuzzySystem

system = FuzzySystem.from_yaml("examples/sendai_train.yml")

# Crisp outputs
outputs = system.compute({
    "distance_to_station": 150,
    "speed": 65,
    "speed_error": 15,
})
print(outputs)  # {'traction_brake': -45.0...}

# Full diagnostic trace (fuzzified inputs, firing strengths, defuzzified curves)
trace = system.compute_detailed({
    "distance_to_station": 150,
    "speed": 65,
    "speed_error": 15,
})
for rule in trace.rule_activations:
    if rule.strength > 0:
        print(f"{rule.name}: {rule.strength:.2f} -> {rule.then}")
```

### 3. CLI Usage

```bash
# Validate a unified YAML configuration
fuzzy-expert validate examples/tipping.yml

# Run inference (JSON or --set KEY=VALUE)
fuzzy-expert compute examples/tipping.yml --inputs '{"food_quality": 6.5, "service_quality": 9.8}'
fuzzy-expert compute examples/sendai_train.yml --set distance_to_station=10 --set speed=70 --set speed_error=20

# Generate membership & defuzzification plots
fuzzy-expert plot examples/tipping.yml --out-dir ./plots --inputs '{"food_quality": 7, "service_quality": 8}'

# Auto-fit input memberships from a CSV dataset via K-Means
fuzzy-expert fit-csv examples/sample_data.csv --terms 3 --mf trapmf --out fitted_system.yml --plots-dir ./clusters
```

---

## Unified YAML Format

```yaml
name: Tipping Problem
settings:
  input_resolution: 101
  output_resolution: 101
  default_defuzzify_method: centroid

inputs:
  - name: service_quality
    range: [0, 10]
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
  # Structured AST (1-to-1 with the Studio Drag-and-Drop blocks)
  - name: great_experience
    when:
      any:
        - { var: service_quality, term: good }
        - { var: food_quality, term: good }
    then:
      tip: high

  # Or human-readable string expression (compiles to the exact same AST)
  - name: average_service
    when: "service_quality is average"
    then:
      tip: medium
```

---

## Running Tests

```bash
pytest -v
```
