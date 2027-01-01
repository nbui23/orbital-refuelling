import itertools
from pathlib import Path

import pytest

from baselines import PhaseMahalanobis, PhaseZScore
from detector import FEATURE_COLS
from diagnosis import MODES, NominalProfile, Symptom, diagnose, diagnose_run
from planner import ACTIONS, BROKEN_BY, GOALS, PHASE_FACTS, _h_max, plan_recovery, search
from simulator import ANOMALY_SCENARIOS, generate_telemetry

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


@pytest.fixture(scope="module")
def profile():
    return NominalProfile()


def test_nominal_runs_have_no_symptoms(profile):
    assert not any(diagnose_run(generate_telemetry("nominal", s), profile) for s in range(700, 710))


@pytest.mark.parametrize("scenario", TRUE_MODE)
def test_fault_is_isolated_and_every_step_has_a_plan(profile, scenario):
    history = diagnose_run(generate_telemetry(scenario, seed=701), profile)
    assert history[-1].candidates[0].modes == (TRUE_MODE[scenario],)
    for step in history:
        assert plan_recovery(step).actions


def test_shared_electronics_beats_two_independent_sensor_faults():
    one = Symptom("line_pressure", "lost", 230, "main_transfer")
    two = Symptom("receiver_tank_pressure", "lost", 321, "leak_check")
    assert diagnose([one], 231, "main_transfer").candidates[0].modes == ("line_sensor.dropout",)
    both = diagnose([one, two], 322, "leak_check").candidates
    assert both[0].modes == ("electronics.intermittent",)
    assert both[1].modes == ("line_sensor.dropout", "receiver_sensor.dropout")


def test_missing_mandatory_effect_rules_out_a_mode():
    high = [Symptom("line_pressure", "high", 200, "main_transfer")]
    assert "line.blocked" not in diagnose(high, 205, "main_transfer").ruled_out
    assert "flow_rate" in diagnose(high, 230, "main_transfer").ruled_out["line.blocked"]


def test_unexplained_symptom_aborts():
    diagnosis = diagnose([Symptom("bus_voltage", "low", 200, "main_transfer")], 200, "main_transfer")
    assert not diagnosis.candidates
    plan = plan_recovery(diagnosis)
    assert plan.goal == "Abort and leave"
    assert [a.name for a in plan.actions][:2] == ["Stop the pump", "Close the transfer valve"]


def test_planner_matches_exhaustive_search_and_never_skips_preconditions():
    healthy = frozenset(itertools.chain(*(facts.split() for facts in BROKEN_BY.values())))
    goal = GOALS["Finish refuelling, then leave"]
    for phase, broken in itertools.product(PHASE_FACTS, BROKEN_BY.values()):
        start = (healthy - set(broken.split())) | set(PHASE_FACTS[phase].split())
        actions, cost, _ = search(start, goal)
        state = start
        for action in actions:
            assert action.needs <= state
            state = (state - action.removes) | action.adds
        assert goal <= state

        best, frontier = {start: 0}, [start]  # Bellman-Ford over every reachable state
        while frontier:
            s = frontier.pop()
            for a in ACTIONS:
                if a.needs <= s:
                    after = (s - a.removes) | a.adds
                    if best[s] + a.cost < best.get(after, 1e9):
                        best[after] = best[s] + a.cost
                        frontier.append(after)
        assert cost == min(c for s, c in best.items() if goal <= s)
        assert _h_max(start, goal) <= cost


def test_baselines_score_a_fault_above_nominal():
    nominal = generate_telemetry("nominal", 0)
    fault = generate_telemetry("partial_blockage", 1)
    for detector in (PhaseZScore().fit(nominal), PhaseMahalanobis().fit(nominal)):
        scores = detector.score(fault)
        assert scores[fault["is_anomaly"]].mean() > 2 * scores[~fault["is_anomaly"]].mean()


def test_labels_match_adr_0001():
    assert "is_anomaly" not in FEATURE_COLS
    rows = {s: generate_telemetry(s)["is_anomaly"] for s in ANOMALY_SCENARIOS}
    assert rows["nominal"].sum() == 0
    assert rows["stuck_at_pressure"].sum() == 200
    assert not rows["sensor_drift"].iloc[0] and rows["sensor_drift"].iloc[1:].all()
    assert rows["partial_blockage"].iloc[-1] and not rows["slow_leak"].iloc[-1]


def test_site_can_animate_every_action():
    script = (Path(__file__).parents[1] / "site" / "main.js").read_text()
    missing = [a.name for a in ACTIONS if f'"{a.name}": {{' not in script]
    assert not missing
