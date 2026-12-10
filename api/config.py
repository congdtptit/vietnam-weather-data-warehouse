"""api/config.py: Configuration and canonical location metadata for the FastAPI backend."""

from __future__ import annotations

import os
import sys
from pathlib import Path
from typing import Any

ROOT_DIR = Path(__file__).resolve().parent.parent
SCRIPTS_DIR = ROOT_DIR / "scripts"
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

try:
    from dotenv import load_dotenv

    load_dotenv(ROOT_DIR / ".env")
except ImportError:
    pass

CACHE_TTL_SECONDS = int(os.getenv("WEATHER_API_CACHE_TTL", "900"))  # 15 minutes
MODEL_CACHE_DIR = ROOT_DIR / "outputs" / "model_cache"
OPEN_METEO_FORECAST_URL = "https://api.open-meteo.com/v1/forecast"

# Canonical 8 northern Vietnam research points (matching dim_location)
CANONICAL_POINTS: dict[str, dict[str, Any]] = {
    "HAN": {
        "location_code": "HAN",
        "location_name": "Hà Nội",
        "province": "Hà Nội",
        "latitude": 21.0285,
        "longitude": 105.8542,
        "elevation_m": 12.0,
    },
    "PTO": {
        "location_code": "PTO",
        "location_name": "Việt Trì (Phú Thọ)",
        "province": "Phú Thọ",
        "latitude": 21.3227,
        "longitude": 105.4019,
        "elevation_m": 25.0,
    },
    "TNG": {
        "location_code": "TNG",
        "location_name": "Thái Nguyên",
        "province": "Thái Nguyên",
        "latitude": 21.5942,
        "longitude": 105.8482,
        "elevation_m": 32.0,
    },
    "TUQ": {
        "location_code": "TUQ",
        "location_name": "Tuyên Quang",
        "province": "Tuyên Quang",
        "latitude": 21.8233,
        "longitude": 105.2140,
        "elevation_m": 55.0,
    },
    "LCA": {
        "location_code": "LCA",
        "location_name": "Lào Cai",
        "province": "Lào Cai",
        "latitude": 22.4856,
        "longitude": 103.9707,
        "elevation_m": 97.0,
    },
    "HBI": {
        "location_code": "HBI",
        "location_name": "Hòa Bình",
        "province": "Hòa Bình",
        "latitude": 20.8133,
        "longitude": 105.3383,
        "elevation_m": 45.0,
    },
    "HPH": {
        "location_code": "HPH",
        "location_name": "Hải Phòng",
        "province": "Hải Phòng",
        "latitude": 20.8449,
        "longitude": 106.6881,
        "elevation_m": 10.0,
    },
    "NBI": {
        "location_code": "NBI",
        "location_name": "Ninh Bình",
        "province": "Ninh Bình",
        "latitude": 20.2506,
        "longitude": 105.9745,
        "elevation_m": 5.0,
    },
}
