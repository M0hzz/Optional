import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))


@pytest.fixture(autouse=True)
def _own_data_dir(tmp_path, monkeypatch):
    """No test reads or writes the real ~/.local/share/optlab."""
    monkeypatch.setenv("OPTLAB_DATA_DIR", str(tmp_path / "data"))
