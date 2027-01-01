"""Consistency-based fault diagnosis (Reiter 1987, de Kleer & Williams 1987).

1. Compare telemetry with the expected profile and name qualitative symptoms,
   such as ("flow_rate", "low").
2. Each symptom is a conflict: at least one fault mode that can cause it is active.
   The minimal hitting sets of those conflicts are the candidate diagnoses.
3. Drop any mode whose mandatory effects are missing from the telemetry.
"""
from __future__ import annotations

from dataclasses import dataclass, field, replace
from math import prod

import numpy as np
import pandas as pd

from detector import FEATURE_COLS
from simulator import PHASES, SAMPLE_RATE, generate_telemetry

WINDOW = 20        # samples (10 s) averaged before a deviation counts
LEVEL_Z = 2.0      # windowed mean deviation, in nominal standard deviations
SPREAD_Z = 4.0     # windowed spread, in nominal standard deviations
REPEAT = 10        # identical samples in a row before a sensor counts as frozen
SWING_S = 30.0     # high and low inside this span is an oscillation
GRACE_S = 20.0     # time a mode gets to show its mandatory effects
MAX_FAULTS = 3

PUMPING = ("pressure_equalization", "main_transfer")
SEALED = (*PUMPING, "leak_check")
WET = (*SEALED, "disconnect", "retreat")
CONTACT = ("docking", "seal_check", *SEALED)

# A zero reading from one of these means a dead channel, not a real pressure.
TRANSDUCERS = ("line_pressure", "donor_tank_pressure", "receiver_tank_pressure")

SWING = {"high", "low", "oscillating"}


@dataclass(frozen=True)
class Mode:
    component: str
    label: str
    prior: float
    causes: dict[str, set[str]]
    # signal -> (value, phases): absence of this symptom in these phases refutes the mode
    requires: dict[str, tuple[str, tuple[str, ...]]] = field(default_factory=dict)
    phases: tuple[str, ...] = tuple(PHASES)


_SHORTFALL = {"receiver_tank_pressure": {"low"}, "donor_tank_pressure": {"high"}}

MODES: dict[str, Mode] = {
    "line.blocked": Mode(
        "line", "Transfer line partly blocked", 0.02,
        {"flow_rate": {"low"}, "line_pressure": {"high"}, "pump_current": {"high"}, **_SHORTFALL},
        {"flow_rate": ("low", ("main_transfer",)), "line_pressure": ("high", ("main_transfer",))},
        WET,
    ),
    "pump.degraded": Mode(
        "pump", "Pump wearing out", 0.02,
        {"pump_current": SWING, "flow_rate": {"low", "oscillating"}, "line_temperature": {"high"}, **_SHORTFALL},
        {"line_temperature": ("high", ("main_transfer",))},
        WET,
    ),
    "seal.leaking": Mode(
        "seal", "Docking seal leaking", 0.02,
        {"seal_pressure": {"low"}, "line_pressure": {"low"}, "flow_rate": {"high"}},
        {"seal_pressure": ("low", SEALED)},
        WET,
    ),
    "arm.misaligned": Mode(
        "arm", "Arm not aligned with port", 0.02,
        {"end_effector_position_error": SWING, "interface_force": SWING, "interface_torque": SWING},
        {"end_effector_position_error": ("high", CONTACT)},
    ),
    "tank.slosh": Mode(
        "tank", "Propellant sloshing in donor tank", 0.01,
        {"flow_rate": SWING, "line_pressure": SWING, "propellant_temperature": SWING},
        {"flow_rate": ("oscillating", ("main_transfer",))},
        WET,
    ),
    "line_sensor.biased": Mode(
        "line_sensor", "Line pressure sensor biased", 0.01, {"line_pressure": {"high", "low"}}),
    "line_sensor.erratic": Mode(
        "line_sensor", "Line pressure sensor erratic", 0.005, {"line_pressure": SWING},
        {"line_pressure": ("oscillating", tuple(PHASES))}),
    "line_sensor.stuck": Mode(
        "line_sensor", "Line pressure sensor stuck", 0.01, {"line_pressure": {"frozen"}}),
    "line_sensor.dropout": Mode(
        "line_sensor", "Line pressure sensor dropping out", 0.01, {"line_pressure": {"lost"}}),
    "donor_sensor.biased": Mode(
        "donor_sensor", "Donor tank sensor biased", 0.01, {"donor_tank_pressure": {"high", "low"}}),
    "donor_sensor.erratic": Mode(
        "donor_sensor", "Donor tank sensor erratic", 0.005, {"donor_tank_pressure": SWING},
        {"donor_tank_pressure": ("oscillating", tuple(PHASES))}),
    "receiver_sensor.biased": Mode(
        "receiver_sensor", "Receiver tank sensor biased", 0.01, {"receiver_tank_pressure": {"high", "low"}}),
    "receiver_sensor.dropout": Mode(
        "receiver_sensor", "Receiver tank sensor dropping out", 0.01, {"receiver_tank_pressure": {"lost"}}),
    # One electronics box reads all three pressure sensors, so one fault can corrupt several.
    "electronics.drift": Mode(
        "electronics", "Shared pressure electronics drifting", 0.003,
        {"line_pressure": {"high"}, "donor_tank_pressure": {"high"}}),
    "electronics.oscillating": Mode(
        "electronics", "Shared pressure electronics oscillating", 0.003,
        {"line_pressure": SWING, "donor_tank_pressure": SWING},
        {"line_pressure": ("oscillating", tuple(PHASES))}),
    "electronics.intermittent": Mode(
        "electronics", "Shared pressure electronics cutting out", 0.003,
        {s: {"lost"} for s in TRANSDUCERS}),
}


@dataclass(frozen=True)
class Symptom:
    signal: str
    value: str
    time: float
    phase: str


@dataclass(frozen=True)
class Candidate:
    modes: tuple[str, ...]
    probability: float  # normalized over the surviving candidates only


@dataclass(frozen=True)
class Diagnosis:
    time: float
    phase: str
    symptoms: tuple[Symptom, ...]
    candidates: tuple[Candidate, ...]
    ruled_out: dict[str, str]  # mode -> reason


class NominalProfile:
    """Expected value and noise of every signal at every step of the fixed mission script.

    ponytail: aligned by row index, which works because every run has the same timeline.
    Index by phase progress if phase durations ever vary.
    """

    def __init__(self, seeds: range = range(20)) -> None:
        runs = [generate_telemetry("nominal", seed) for seed in seeds]
        phases = runs[0]["phase"].to_numpy()
        stack = np.stack([run[FEATURE_COLS].to_numpy() for run in runs])
        self.mean = stack.mean(axis=0)
        self.std = np.empty_like(self.mean)
        for phase in PHASES:
            rows = phases == phase
            self.std[rows] = (stack[:, rows] - self.mean[rows]).std(axis=(0, 1))


def find_symptoms(df: pd.DataFrame, profile: NominalProfile) -> list[Symptom]:
    """Return the first occurrence of each (signal, value) symptom, in time order."""
    if len(df) != len(profile.mean):
        raise ValueError(f"Expected {len(profile.mean)} rows, got {len(df)}")
    times, phases = df["time"].to_numpy(), df["phase"].to_numpy()
    found: list[Symptom] = []
    for j, signal in enumerate(FEATURE_COLS):
        raw = df[signal].to_numpy(dtype=float)
        lost = (signal in TRANSDUCERS) & (raw == 0.0) & (profile.mean[:, j] > 10 * profile.std[:, j])
        z = pd.Series((raw - profile.mean[:, j]) / profile.std[:, j]).mask(lost)
        # Group by phase so that no window mixes two different noise scales.
        rolling = z.groupby(phases, sort=False).rolling(WINDOW, min_periods=WINDOW)
        level, spread = rolling.mean().to_numpy(), rolling.std().to_numpy()
        same = pd.Series(np.r_[False, np.diff(raw) == 0.0] & (raw != 0.0))
        frozen = same.rolling(REPEAT).sum().to_numpy() == REPEAT

        high, low = level > LEVEL_Z, level < -LEVEL_Z
        swing = pd.Series(high).rolling(int(SWING_S * SAMPLE_RATE), min_periods=1).max().astype(bool) & \
            pd.Series(low).rolling(int(SWING_S * SAMPLE_RATE), min_periods=1).max().astype(bool)
        oscillating = swing.to_numpy() | ((spread > SPREAD_Z) & ~high & ~low)
        for value, hits in (("lost", lost), ("frozen", frozen), ("high", high),
                            ("low", low), ("oscillating", oscillating)):
            if hits.any():
                i = int(hits.argmax())
                found.append(Symptom(signal, value, float(times[i]), str(phases[i])))
    return sorted(found, key=lambda s: s.time)


def _explains(name: str, symptom: Symptom) -> bool:
    mode = MODES[name]
    return symptom.phase in mode.phases and symptom.value in mode.causes.get(symptom.signal, ())


def _hitting_sets(symptoms: list[Symptom], modes: list[str]) -> list[frozenset[str]]:
    """Minimal sets of modes that explain every symptom, one mode per component."""
    found: set[frozenset[str]] = set()

    def extend(chosen: frozenset[str]) -> None:
        conflict = next((s for s in symptoms if not any(_explains(m, s) for m in chosen)), None)
        if conflict is None:
            found.add(chosen)
        elif len(chosen) < MAX_FAULTS:
            used = {MODES[m].component for m in chosen}
            for mode in modes:
                if MODES[mode].component not in used and _explains(mode, conflict):
                    extend(chosen | {mode})

    extend(frozenset())
    return [s for s in found if not any(other < s for other in found)]


def diagnose(symptoms: list[Symptom], time: float, phase: str) -> Diagnosis:
    """Diagnose from the symptoms seen up to `time`."""
    seen = [s for s in symptoms if s.time <= time]
    observed = {(s.signal, s.value) for s in seen}
    ruled_out: dict[str, str] = {}
    viable: list[str] = []
    for name, mode in MODES.items():
        explained = [s for s in seen if _explains(name, s)]
        if not explained:
            continue
        missing = [
            (signal, value) for signal, (value, phases) in mode.requires.items()
            if phase in phases and (signal, value) not in observed
            and time - explained[0].time >= GRACE_S
        ]
        if missing:
            signal, value = missing[0]
            ruled_out[name] = f"It would make {signal} {value}, and {signal} is not {value}."
        else:
            viable.append(name)

    sets = _hitting_sets(seen, viable) if seen else []
    weights = [prod(MODES[m].prior for m in s) for s in sets]
    candidates = sorted(
        (Candidate(tuple(sorted(s)), w / sum(weights)) for s, w in zip(sets, weights)),
        key=lambda c: (-c.probability, c.modes),
    )
    kept = {m for c in candidates for m in c.modes}
    for name in viable:
        if name not in kept:
            gap = next((s for s in seen if not _explains(name, s)), None)
            ruled_out[name] = (
                f"It does not explain why {gap.signal} is {gap.value}." if gap
                else "A simpler explanation covers the same symptoms."
            )
    return Diagnosis(time, phase, tuple(seen), tuple(candidates), ruled_out)


def diagnose_run(df: pd.DataFrame, profile: NominalProfile) -> list[Diagnosis]:
    """Diagnose at every step and keep the moments when the conclusion or the phase changes."""
    symptoms = find_symptoms(df, profile)
    if not symptoms:
        return []
    history: list[Diagnosis] = []
    for time, phase in zip(df["time"], df["phase"]):
        if time < symptoms[0].time:
            continue
        current = diagnose(symptoms, float(time), str(phase))
        if not history or replace(current, time=history[-1].time) != history[-1]:
            history.append(current)
    return history
