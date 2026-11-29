from pathlib import Path

import pytest

from wifisense.config import load_config

HUB = Path(__file__).resolve().parent.parent
EXAMPLE = HUB / "config.example.yaml"
FIRMWARE = HUB.parent / "firmware"


@pytest.fixture
def cfg(tmp_path):
    config = load_config(EXAMPLE)
    config.data_dir = tmp_path / "data"
    config.path = None
    return config
