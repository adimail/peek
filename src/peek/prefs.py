"""Theme, font and layout choices, remembered between runs."""
import json
import os
import threading
from pathlib import Path

DEFAULTS = {"theme": "system", "font": "serif", "size": 17, "width": 280, "closed": False,
            "wide": False}
CHOICES = {"theme": ("system", "light", "dark"), "font": ("serif", "sans", "mono")}
RANGES = {"size": (13, 24), "width": (180, 640)}


def _file():
    base = os.environ.get("XDG_CONFIG_HOME") or Path.home() / ".config"
    return Path(base) / "peek" / "prefs.json"


def clean(data):
    """Only known keys with sensible values."""
    out = {}
    for key, value in data.items() if isinstance(data, dict) else ():
        if key in CHOICES and value in CHOICES[key]:
            out[key] = value
        elif key in RANGES and type(value) in (int, float):
            low, high = RANGES[key]
            out[key] = int(min(max(value, low), high))
        elif key in ("closed", "wide") and isinstance(value, bool):
            out[key] = value
    return out


def load():
    try:
        return {**DEFAULTS, **clean(json.loads(_file().read_text("utf-8")))}
    except (OSError, ValueError):
        return dict(DEFAULTS)


def save(prefs):
    try:
        path = _file()
        path.parent.mkdir(parents=True, exist_ok=True)
        part = path.with_name(f".prefs-{os.getpid()}-{threading.get_ident()}")
        part.write_text(json.dumps(prefs), "utf-8")
        os.replace(part, path)  # never half written, even if two windows save at once
    except OSError:
        pass  # still applies to this run
