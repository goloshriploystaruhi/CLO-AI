"""Run from the repository root with python -m unittest discover -s tests -t ."""
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "engine"))
(ROOT / "research").mkdir(exist_ok=True)
