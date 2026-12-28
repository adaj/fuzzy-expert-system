"""Allow running via `python -m fuzzystudio`."""

from fuzzystudio.cli import main

if __name__ == "__main__":
    raise SystemExit(main())
