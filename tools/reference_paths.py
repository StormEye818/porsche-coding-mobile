#!/usr/bin/env python3
"""Locate the read-only 431 reference package without machine-specific paths.

Supported layouts, in priority order:

1. ``PORSCHE_REF_ROOT`` (also accepts ``E0_ROOT``)
2. ``01-repo/ref`` in a standalone checkout
3. ``02-431-original`` beside ``01-repo`` in the handoff package
4. ``porsche-mapper/ref`` beside ``01-repo`` in the historical layout

The package is considered usable only when both ``decoded/`` and ``analysis/``
exist. An incomplete repository-local ``ref/`` therefore cannot mask the full
handoff evidence tree.
"""
from __future__ import annotations

import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


class ReferencePathError(RuntimeError):
    """Raised when a required reference file cannot be located."""


def reference_root_candidates() -> list[Path]:
    """Return candidate reference roots in deterministic priority order."""
    configured = [
        os.environ.get("PORSCHE_REF_ROOT"),
        os.environ.get("E0_ROOT"),
    ]
    candidates = [
        *(Path(value).expanduser() for value in configured if value),
        ROOT / "ref",
        ROOT.parent / "02-431-original",
        ROOT.parent / "porsche-mapper" / "ref",
    ]
    unique: list[Path] = []
    seen: set[Path] = set()
    for candidate in candidates:
        resolved = candidate.resolve()
        if resolved not in seen:
            seen.add(resolved)
            unique.append(resolved)
    return unique


def resolve_reference_root(required: bool = False) -> Path | None:
    """Return the first complete reference root, or ``None`` when optional."""
    for candidate in reference_root_candidates():
        if (candidate / "decoded").is_dir() and (candidate / "analysis").is_dir():
            return candidate
    if required:
        searched = ", ".join(str(path) for path in reference_root_candidates())
        raise ReferencePathError(
            "找不到 431 证据根目录（需同时含 decoded/ 与 analysis/）。"
            f"已尝试: {searched}。请设置 PORSCHE_REF_ROOT 指向 02-431-original。"
        )
    return None


REF_ROOT = resolve_reference_root()
DECODED = REF_ROOT / "decoded" if REF_ROOT else None
ANALYSIS = REF_ROOT / "analysis" if REF_ROOT else None


def _native_candidates(name: str) -> list[Path]:
    if REF_ROOT is None:
        return []
    names = [name]
    if not name.startswith("lib"):
        names.append("lib" + name)
    native_dirs = [
        REF_ROOT / "porche-v24.58" / "V24.58",
        REF_ROOT / "x431-porsche-v24.58" / "V24.58",
    ]
    return [directory / candidate for directory in native_dirs for candidate in names]


def native_path(name: str, required: bool = False) -> Path | None:
    """Resolve a native ``.so`` name, accepting the optional ``lib`` prefix."""
    for candidate in _native_candidates(name):
        if candidate.is_file():
            return candidate
    if required:
        searched = ", ".join(str(path) for path in _native_candidates(name))
        raise ReferencePathError(f"找不到原生证据文件 {name}。已尝试: {searched}")
    return None


def require_file(path: Path | None, label: str) -> Path:
    """Fail closed with a portable configuration hint."""
    if path is None or not path.is_file():
        raise ReferencePathError(
            f"找不到 {label}: {path}。请设置 PORSCHE_REF_ROOT 指向 02-431-original。"
        )
    return path


def reference_file(*parts: str) -> Path:
    """Resolve one required file below the detected reference root."""
    root = resolve_reference_root(required=True)
    path = root.joinpath(*parts)
    return require_file(path, "/".join(parts))


def add_analysis_to_path() -> Path | None:
    """Expose package-root codecs (``gag_codec``) and analysis helpers.

    ``gag_codec.py`` lives at the reference root, while resolve2/other helpers
    live under ``analysis/``.  Historically only the latter was inserted,
    which made a fresh generator run fail even though the evidence was inside
    the package.
    """
    if ANALYSIS is None:
        return None
    for path in (ANALYSIS, REF_ROOT):
        if path is not None:
            value = str(path)
            if value not in sys.path:
                sys.path.insert(0, value)
    return ANALYSIS
