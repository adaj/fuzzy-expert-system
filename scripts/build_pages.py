"""Build a self-contained static site bundle of Fuzzy Studio for GitHub Pages."""

from __future__ import annotations

import argparse
import json
import shutil
from pathlib import Path

from fuzzy_expert import FuzzyConfig, FuzzySystem

REPO_ROOT = Path(__file__).resolve().parents[1]
STATIC_SRC = REPO_ROOT / "src" / "fuzzy_expert" / "ui" / "static"
EXAMPLES_SRC = REPO_ROOT / "examples"


def build_pages(output_dir: Path) -> None:
    if output_dir.exists():
        shutil.rmtree(output_dir)
    output_dir.mkdir(parents=True, exist_ok=True)

    # 1. Copy index.html to root and assets to static/
    shutil.copy2(STATIC_SRC / "index.html", output_dir / "index.html")
    static_dest = output_dir / "static"
    static_dest.mkdir(parents=True, exist_ok=True)
    for asset in STATIC_SRC.iterdir():
        if asset.is_file() and asset.name != "index.html":
            shutil.copy2(asset, static_dest / asset.name)

    # 2. Validate & compile all YAML examples into examples/manifest.json
    examples_dest = output_dir / "examples"
    examples_dest.mkdir(parents=True, exist_ok=True)

    preferred_order = ["tipping", "sendai_train", "clair_apt_base"]
    yml_files = sorted(
        EXAMPLES_SRC.glob("*.yml"),
        key=lambda p: (
            preferred_order.index(p.stem) if p.stem in preferred_order else 999,
            p.stem,
        ),
    )

    manifest_items = []
    for yml_path in yml_files:
        cfg = FuzzyConfig.from_yaml(yml_path)
        cfg.validate_or_raise()
        FuzzySystem(cfg)  # ensure scikit-fuzzy compilation succeeds
        manifest_items.append(
            {
                "id": yml_path.stem,
                "filename": yml_path.name,
                "name": cfg.name,
                "description": cfg.description,
                "config": cfg.to_dict(),
                "yaml": cfg.to_yaml(),
            }
        )
        shutil.copy2(yml_path, examples_dest / yml_path.name)

    (examples_dest / "manifest.json").write_text(
        json.dumps({"examples": manifest_items}, indent=2, ensure_ascii=False),
        encoding="utf-8",
    )

    sample_csv = EXAMPLES_SRC / "sample_data.csv"
    if sample_csv.is_file():
        shutil.copy2(sample_csv, examples_dest / "sample_data.csv")

    # Prevent Jekyll from ignoring files/folders
    (output_dir / ".nojekyll").write_text("", encoding="utf-8")

    print(f"Built static GitHub Pages bundle in {output_dir} ({len(manifest_items)} examples).")


def main() -> int:
    parser = argparse.ArgumentParser(description="Build static Fuzzy Studio site for GitHub Pages.")
    parser.add_argument("--out", default="site", help="Output directory (default: site).")
    args = parser.parse_args()
    build_pages(Path(args.out))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
