"""FastAPI backend serving the Fuzzy Studio web dashboard and inference API."""

from __future__ import annotations

import io
import threading
import time
import webbrowser
from pathlib import Path
from typing import Any, Dict, List, Optional

import numpy as np
import pandas as pd
import yaml
from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse, HTMLResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from fuzzy_expert.engine import FuzzySystem
from fuzzy_expert.fitting import (
    fit_memberships_from_dataframe,
    fit_memberships_from_distribution,
)
from fuzzy_expert.memberships import compute_membership
from fuzzy_expert.rules import format_rule_expression, parse_rule_expression
from fuzzy_expert.schema import ConfigValidationError, FuzzyConfig, VariableConfig

STATIC_DIR = Path(__file__).parent / "static"


def _find_examples_dir() -> Optional[Path]:
    candidates = [
        Path.cwd() / "examples",
        Path(__file__).resolve().parents[3] / "examples",
    ]
    for path in candidates:
        if path.is_dir() and any(path.glob("*.yml")):
            return path
    return None


class ValidateRequest(BaseModel):
    config: Optional[Dict[str, Any]] = None
    yaml_text: Optional[str] = None


class ComputeRequest(BaseModel):
    config: Dict[str, Any]
    inputs: Dict[str, float]


class PreviewVariableRequest(BaseModel):
    variable: Dict[str, Any]
    resolution: int = 101


class ParseExpressionRequest(BaseModel):
    expression: str


class FitDistributionRequest(BaseModel):
    name: str = "sensor_1"
    min_val: float = 0.0
    max_val: float = 100.0
    distribution: str = "normal"
    n_samples: int = 500
    n_terms: int = 3
    mf_type: str = "trapmf"
    seed: int = 42


def create_app(initial_config: Optional[str] = None) -> FastAPI:
    app = FastAPI(title="Fuzzy Studio", version="1.0.0")
    app.state.initial_config_path = initial_config

    if STATIC_DIR.is_dir():
        app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")

    @app.get("/", response_class=HTMLResponse)
    def index() -> FileResponse:
        return FileResponse(STATIC_DIR / "index.html")

    @app.get("/examples/sample_data.csv")
    def sample_csv() -> FileResponse:
        examples_dir = _find_examples_dir()
        if examples_dir is None or not (examples_dir / "sample_data.csv").is_file():
            raise HTTPException(status_code=404, detail="sample_data.csv not found.")
        return FileResponse(examples_dir / "sample_data.csv", media_type="text/csv")

    @app.get("/api/examples")
    def list_examples() -> Dict[str, Any]:
        examples_dir = _find_examples_dir()
        items: List[Dict[str, str]] = []
        if examples_dir is not None:
            preferred_order = ["tipping", "sendai_train", "clair_apt_base"]
            files = sorted(
                examples_dir.glob("*.yml"),
                key=lambda p: (
                    preferred_order.index(p.stem) if p.stem in preferred_order else 999,
                    p.stem,
                ),
            )
            for path in files:
                try:
                    raw = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
                    items.append(
                        {
                            "id": path.stem,
                            "filename": path.name,
                            "name": str(raw.get("name", path.stem)),
                            "description": str(raw.get("description", "")).strip(),
                        }
                    )
                except Exception:
                    continue

        initial_payload = None
        if app.state.initial_config_path:
            init_path = Path(app.state.initial_config_path)
            if init_path.is_file():
                cfg = FuzzyConfig.from_yaml(init_path)
                initial_payload = {"config": cfg.to_dict(), "yaml": cfg.to_yaml()}

        return {"examples": items, "initial": initial_payload}

    @app.get("/api/examples/{example_id}")
    def get_example(example_id: str) -> Dict[str, Any]:
        examples_dir = _find_examples_dir()
        if examples_dir is None:
            raise HTTPException(status_code=404, detail="Examples directory not found.")
        target = (examples_dir / f"{example_id}.yml").resolve()
        if target.parent != examples_dir.resolve() or not target.is_file():
            raise HTTPException(status_code=404, detail=f"Example '{example_id}' not found.")

        cfg = FuzzyConfig.from_yaml(target)
        return {"id": example_id, "config": cfg.to_dict(), "yaml": cfg.to_yaml()}

    @app.post("/api/validate")
    def validate_config(req: ValidateRequest) -> Dict[str, Any]:
        try:
            if req.yaml_text is not None:
                cfg = FuzzyConfig.from_yaml_str(req.yaml_text)
            elif req.config is not None:
                cfg = FuzzyConfig.from_dict(req.config)
            else:
                raise HTTPException(status_code=400, detail="Provide 'config' or 'yaml_text'.")
        except ConfigValidationError as exc:
            return {"valid": False, "errors": exc.errors}
        except Exception as exc:
            return {"valid": False, "errors": [str(exc)]}

        errors = cfg.validate()
        if errors:
            return {
                "valid": False,
                "errors": errors,
                "config": cfg.to_dict(),
                "yaml": cfg.to_yaml(),
            }

        try:
            system = FuzzySystem(cfg)
        except Exception as exc:
            return {
                "valid": False,
                "errors": [str(exc)],
                "config": cfg.to_dict(),
                "yaml": cfg.to_yaml(),
            }

        return {
            "valid": True,
            "errors": [],
            "config": cfg.to_dict(),
            "yaml": cfg.to_yaml(),
            "input_curves": system.get_input_curves(),
        }

    @app.post("/api/preview-variable")
    def preview_variable(req: PreviewVariableRequest) -> Dict[str, Any]:
        try:
            var = VariableConfig.from_dict(req.variable)
            lo, hi = var.range
            if lo >= hi:
                raise ValueError("Range min must be strictly less than max.")
            universe = np.linspace(lo, hi, max(21, min(401, int(req.resolution))))
            terms: Dict[str, List[float]] = {}
            for term in var.terms:
                mf = compute_membership(universe, term.fn, term.params)
                terms[term.name] = [float(y) for y in mf]
            return {
                "ok": True,
                "universe": [float(x) for x in universe],
                "terms": terms,
            }
        except Exception as exc:
            return {"ok": False, "error": str(exc)}

    @app.post("/api/compute")
    def compute(req: ComputeRequest) -> Dict[str, Any]:
        try:
            system = FuzzySystem.from_dict(req.config)
            result = system.compute_detailed(req.inputs)
        except ConfigValidationError as exc:
            raise HTTPException(status_code=422, detail=exc.errors)
        except Exception as exc:
            raise HTTPException(status_code=400, detail=str(exc))

        payload = result.to_dict()
        payload["input_curves"] = system.get_input_curves()
        return payload

    @app.post("/api/parse-expression")
    def parse_expression(req: ParseExpressionRequest) -> Dict[str, Any]:
        try:
            ast = parse_rule_expression(req.expression)
            return {"ok": True, "ast": ast, "formatted": format_rule_expression(ast)}
        except Exception as exc:
            return {"ok": False, "error": str(exc)}

    @app.post("/api/fit-csv")
    async def fit_csv(
        file: UploadFile = File(...),
        n_terms: int = Form(3),
        mf_type: str = Form("trapmf"),
        columns: Optional[str] = Form(None),
    ) -> Dict[str, Any]:
        try:
            raw_bytes = await file.read()
            text = raw_bytes.decode("utf-8")
            df = pd.read_csv(io.StringIO(text), sep=None, engine="python")
            col_list = [c.strip() for c in columns.split(",") if c.strip()] if columns else None
            variables, summary_df = fit_memberships_from_dataframe(
                df=df,
                columns=col_list,
                n_terms=n_terms,
                mf_type=mf_type,
            )
            return {
                "ok": True,
                "inputs": [v.to_dict(is_output=False) for v in variables],
                "summary": summary_df.to_dict(orient="records"),
            }
        except Exception as exc:
            raise HTTPException(status_code=400, detail=str(exc))

    @app.post("/api/fit-distribution")
    def fit_distribution(req: FitDistributionRequest) -> Dict[str, Any]:
        try:
            variable, diag = fit_memberships_from_distribution(
                name=req.name,
                min_val=req.min_val,
                max_val=req.max_val,
                distribution=req.distribution,
                n_samples=req.n_samples,
                n_terms=req.n_terms,
                mf_type=req.mf_type,
                random_state=req.seed,
            )
            return {
                "ok": True,
                "variable": variable.to_dict(is_output=False),
                "diagnostics": diag,
            }
        except Exception as exc:
            raise HTTPException(status_code=400, detail=str(exc))

    return app


def run_server(
    host: str = "127.0.0.1",
    port: int = 8000,
    initial_config: Optional[str] = None,
    open_browser: bool = True,
) -> None:
    import uvicorn

    app = create_app(initial_config=initial_config)
    url = f"http://{host}:{port}"

    if open_browser:
        def _open() -> None:
            time.sleep(0.9)
            webbrowser.open(url)

        threading.Thread(target=_open, daemon=True).start()

    print(f"Starting Fuzzy Studio at {url}")
    uvicorn.run(app, host=host, port=port, log_level="info")
