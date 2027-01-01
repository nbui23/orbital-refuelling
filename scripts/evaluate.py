#!/usr/bin/env python3
"""Measure every detection layer on unseen seeds and write site/data/evaluation.json.

Covers the reference configuration only: full fault severity at the earliest onset.
The severity and onset sweep in ADR-0003 is not built, so the ADR-0002 gate has no verdict yet.
"""
from __future__ import annotations

import json
import sys
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import numpy as np
import pandas as pd
from sklearn.metrics import average_precision_score

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from baselines import PhaseMahalanobis, PhaseZScore
from detector import PhaseAwareDetector
from diagnosis import NominalProfile, diagnose_run
from rules import evaluate_rules
from simulator import ANOMALY_SCENARIOS, SAMPLE_RATE, generate_telemetry

# Pools never share seeds (ADR-0003).
TRAIN, CALIBRATE, NOMINAL_TEST, FAULT_TEST = (
    range(0, 20), range(3000, 3100), range(4000, 4100), range(5000, 5010))
ALERT_BUDGET = 0.3  # false alerts per nominal run (ADR-0004)
ALERT_GAP_S = 15.0
FAULTS = ANOMALY_SCENARIOS[1:]

TRUE_MODE = {
    "slow_leak": "seal.leaking",
    "partial_blockage": "line.blocked",
    "pump_degradation": "pump.degraded",
    "arm_misalignment": "arm.misaligned",
    "sensor_drift": "electronics.drift",
    "sensor_dropout": "electronics.intermittent",
    "stuck_at_pressure": "line_sensor.stuck",
    "bias_oscillation": "electronics.oscillating",
    "unstable_slosh": "tank.slosh",
}


def count_alerts(times: np.ndarray) -> int:
    return int(len(times) > 0) + int((np.diff(times) > ALERT_GAP_S).sum())


def pick_threshold(scores: list[np.ndarray]) -> float:
    """Lowest threshold whose mean alert count on calibration runs stays inside the budget."""
    best = float("inf")
    for threshold in np.sort(np.concatenate(scores))[::-1]:
        alerts = np.mean([count_alerts(np.flatnonzero(s >= threshold) / SAMPLE_RATE) for s in scores])
        if alerts > ALERT_BUDGET:
            break
        best = float(threshold)
    return best


def summarize(name: str, fault_hits: dict[str, list[float | None]], false_alerts: list[int],
              precision: float | None) -> dict:
    """fault_hits holds the delay to the first true alert per run, or None for a miss."""
    delays = [d for hits in fault_hits.values() for d in hits]
    found = [d for d in delays if d is not None]
    return {
        "name": name,
        "detected": len(found),
        "runs": len(delays),
        "median_delay_s": float(np.median(found)) if found else None,
        "false_alerts_per_run": float(np.mean(false_alerts)),
        "average_precision": precision,
        "missed": sorted(f for f, hits in fault_hits.items() if None in hits),
    }


def delay(alert_times: np.ndarray, run: pd.DataFrame) -> float | None:
    """Seconds from fault start to the first alert raised on a labelled row."""
    labelled = run.loc[run["is_anomaly"], "time"].to_numpy()
    hits = alert_times[np.isin(alert_times, labelled)]
    return float(hits.min() - labelled[0]) if len(hits) else None


def rule_times(run: pd.DataFrame) -> np.ndarray:
    return np.array(sorted({a.time for a in evaluate_rules(run)}))


def fit_detectors() -> dict:
    train = pd.concat([generate_telemetry("nominal", s) for s in TRAIN], ignore_index=True)
    return {
        "IsolationForest": PhaseAwareDetector(n_estimators=200).fit(train),
        "Z-score": PhaseZScore().fit(train),
        "Mahalanobis distance": PhaseMahalanobis().fit(train),
    }


def main() -> None:
    with ProcessPoolExecutor(max_workers=4) as pool:
        evaluate(pool)


def evaluate(pool: ProcessPoolExecutor) -> None:
    def simulate(scenario: str, seeds: range) -> list[pd.DataFrame]:
        return list(pool.map(generate_telemetry, [scenario] * len(seeds), seeds, chunksize=5))

    calibrate, nominal = simulate("nominal", CALIBRATE), simulate("nominal", NOMINAL_TEST)
    faults = {f: simulate(f, FAULT_TEST) for f in FAULTS}
    rows, thresholds = [], {}

    for name, detector in fit_detectors().items():
        threshold = thresholds[name] = pick_threshold([detector.score(run) for run in calibrate])
        nominal_scores = [detector.score(run) for run in nominal]
        hits, precisions = {}, []
        for fault, runs in faults.items():
            scores = [detector.score(run) for run in runs]
            hits[fault] = [delay(run["time"].to_numpy()[s >= threshold], run) for run, s in zip(runs, scores)]
            precisions.append(average_precision_score(
                np.concatenate([run["is_anomaly"] for run in runs] + [run["is_anomaly"] for run in nominal[:10]]),
                np.concatenate(scores + nominal_scores[:10])))
        false = [count_alerts(run["time"].to_numpy()[s >= threshold]) for run, s in zip(nominal, nominal_scores)]
        rows.append(summarize(name, hits, false, float(np.mean(precisions))))

    rows.append(summarize(
        "Threshold rules",
        {f: [delay(t, r) for t, r in zip(pool.map(rule_times, runs), runs)] for f, runs in faults.items()},
        [count_alerts(t) for t in pool.map(rule_times, nominal, chunksize=5)], None))

    profile = NominalProfile(TRAIN)
    hits, correct = {}, {}
    for fault, runs in faults.items():
        histories = list(pool.map(diagnose_run, runs, [profile] * len(runs)))
        hits[fault] = [delay(np.array([d.time for d in h]), run) for h, run in zip(histories, runs)]
        correct[fault] = sum(
            bool(h and h[-1].candidates and h[-1].candidates[0].modes == (TRUE_MODE[fault],)) for h in histories)
    rows.append(summarize(
        "Model-based diagnosis", hits, [len(diagnose_run(r, profile)) for r in nominal], None))

    result = {"detectors": rows, "diagnosis_correct": correct, "runs_per_fault": len(FAULT_TEST),
              "nominal_runs": len(NOMINAL_TEST), "alert_budget": ALERT_BUDGET,
              "thresholds": thresholds}
    out = ROOT / "site" / "data" / "evaluation.json"
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(result, indent=2) + "\n")
    print(pd.DataFrame(rows).to_string(index=False))
    print("Correct final diagnosis:", correct)


if __name__ == "__main__":
    main()
