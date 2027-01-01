#!/usr/bin/env python3
"""Precompute every mission replay as JSON for the static site. Run scripts/evaluate.py first."""
from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT), str(ROOT / "scripts")]

from detector import FEATURE_COLS
from diagnosis import MODES, Diagnosis, NominalProfile, diagnose_run
from evaluate import ALERT_GAP_S, TRAIN, fit_detectors
from planner import plan_recovery
from rules import RULES
from simulator import ANOMALY_SCENARIOS, PHASE_DURATIONS, SAMPLE_RATE, generate_telemetry

DATA = ROOT / "site" / "data"
SEED = 42


def spans(times: np.ndarray) -> list[list[float]]:
    """Merge alert times into [start, end] spans."""
    if not len(times):
        return []
    groups = np.split(times, np.flatnonzero(np.diff(times) > ALERT_GAP_S) + 1)
    return [[float(g[0]), float(g[-1])] for g in groups]


def rule_mask(run) -> np.ndarray:
    hit = np.zeros(len(run), dtype=bool)
    for rule in RULES:
        active = np.ones(len(run), dtype=bool) if rule.phases is None else run["phase"].isin(rule.phases)
        hit |= active & run[rule.signal].map(rule.condition)
    return np.asarray(hit, dtype=bool)


def describe(diagnosis: Diagnosis) -> dict:
    plan = plan_recovery(diagnosis)
    return {
        "time": diagnosis.time,
        "symptoms": [{"signal": s.signal, "value": s.value, "time": s.time} for s in diagnosis.symptoms],
        "candidates": [{"modes": c.modes, "probability": round(c.probability, 3)} for c in diagnosis.candidates],
        "ruled_out": diagnosis.ruled_out,
        "plan": {
            "goal": plan.goal, "cost": plan.cost, "states": plan.states_expanded,
            "actions": [{"name": a.name, "component": a.component} for a in plan.actions],
        },
    }


def main() -> None:
    thresholds = json.loads((DATA / "evaluation.json").read_text())["thresholds"]
    detectors = fit_detectors()
    profile = NominalProfile(TRAIN)

    def columns(values: np.ndarray) -> dict:
        return {name: np.round(values[:, j], 3).tolist() for j, name in enumerate(FEATURE_COLS)}

    def write(name: str, payload: dict) -> None:
        (DATA / f"{name}.json").write_text(json.dumps(payload, separators=(",", ":")))

    write("mission", {
        "rate": SAMPLE_RATE,
        "phases": PHASE_DURATIONS,
        "expected": columns(profile.mean),
        "noise": columns(profile.std),
        "modes": {k: {
            "component": m.component, "label": m.label, "phases": m.phases,
            "causes": {signal: sorted(values) for signal, values in m.causes.items()},
        } for k, m in MODES.items()},
    })
    for scenario in ANOMALY_SCENARIOS:
        run = generate_telemetry(scenario, SEED)
        times = run["time"].to_numpy()
        history = diagnose_run(run, profile)
        write(scenario, {
            "signals": columns(run[FEATURE_COLS].to_numpy()),
            "mass": np.round(run["total_mass_transferred"], 2).tolist(),
            "fault": spans(times[run["is_anomaly"]]),
            "alerts": {
                "diagnosis": [[history[0].time, float(times[-1])]] if history else [],
                "rules": spans(times[rule_mask(run)]),
                "forest": spans(times[detectors["IsolationForest"].score(run) >= thresholds["IsolationForest"]]),
            },
            "diagnoses": [describe(d) for d in history],
        })
    print(f"Wrote {len(ANOMALY_SCENARIOS)} replays to {DATA}")


if __name__ == "__main__":
    main()
