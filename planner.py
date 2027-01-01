"""STRIPS-style recovery planner: A* over sets of facts with the admissible h-max heuristic."""
from __future__ import annotations

import heapq
from dataclasses import dataclass
from itertools import count

from diagnosis import MODES, Diagnosis


@dataclass(frozen=True)
class Action:
    name: str
    component: str
    cost: int
    needs: frozenset[str]
    adds: frozenset[str]
    removes: frozenset[str] = frozenset()


@dataclass(frozen=True)
class Plan:
    goal: str
    actions: tuple[Action, ...]
    cost: int
    states_expanded: int


def _action(name: str, component: str, cost: int, needs: str, adds: str, removes: str = "") -> Action:
    return Action(name, component, cost, *(frozenset(s.split()) for s in (needs, adds, removes)))


_HEALTHY = "pump_healthy line_clear propellant_settled pressure_known electronics_ok seal_good arm_aligned"

# Costs are relative effort and risk, not minutes.
ACTIONS: tuple[Action, ...] = (
    _action("Stop the pump", "pump", 1, "pump_on", "pump_off", "pump_on"),
    _action("Close the transfer valve", "line", 1, "valve_open pump_off", "valve_closed", "valve_open"),
    _action("Vent the transfer line", "line", 2, "valve_closed pump_off", "line_vented"),
    _action("Back-flush the line", "line", 4, "valve_closed pump_off docked pressure_known", "line_clear"),
    _action("Switch to the spare pump", "pump", 2, "valve_closed pump_off", "pump_healthy"),
    _action("Fire thrusters to settle the propellant", "tank", 3, "valve_closed pump_off", "propellant_settled"),
    _action("Switch to the backup pressure sensors", "line_sensor", 1, "electronics_ok", "pressure_known"),
    _action("Switch to the backup sensor electronics", "electronics", 3, "pump_off",
            "electronics_ok pressure_known"),
    _action("Undock", "seal", 3, "docked valve_closed pump_off line_vented", "separated", "docked sealed"),
    _action("Realign the arm", "arm", 4, "separated", "arm_aligned"),
    _action("Dock", "arm", 4, "separated arm_aligned line_vented", "docked", "separated clear"),
    _action("Swap to the secondary seal", "seal", 4, "docked line_vented valve_closed", "seal_good", "sealed"),
    _action("Pressurize the seal", "seal", 2, "docked arm_aligned seal_good line_vented", "sealed"),
    _action("Open the transfer valve", "line", 1, "sealed seal_good valve_closed", "valve_open",
            "valve_closed line_vented"),
    _action("Start the pump", "pump", 1, f"valve_open sealed pump_off {_HEALTHY}", "pump_on", "pump_off"),
    _action("Finish the transfer", "tank", 5, f"pump_on valve_open sealed {_HEALTHY}", "refuelled"),
    _action("Back away to a safe distance", "arm", 2, "separated", "clear"),
)

_IDLE = "pump_off valve_closed line_vented"
_FLOWING = "docked sealed pump_on valve_open"
PHASE_FACTS: dict[str, str] = {
    "approach": f"separated clear {_IDLE}",
    "arm_alignment": f"separated {_IDLE}",
    "docking": f"docked {_IDLE}",
    "seal_check": f"docked {_IDLE}",
    "pressure_equalization": _FLOWING,
    "main_transfer": _FLOWING,
    "leak_check": "docked sealed pump_off valve_closed refuelled",
    "disconnect": f"docked refuelled {_IDLE}",
    "retreat": f"separated refuelled {_IDLE}",
}

BROKEN_BY: dict[str, str] = {
    "line": "line_clear",
    "pump": "pump_healthy",
    "seal": "seal_good",
    "arm": "arm_aligned",
    "tank": "propellant_settled",
    "line_sensor": "pressure_known",
    "donor_sensor": "pressure_known",
    "receiver_sensor": "pressure_known",
    "electronics": "pressure_known electronics_ok",
}

GOALS = {
    "Finish refuelling, then leave": frozenset({"refuelled", "clear"}),
    "Abort and leave": frozenset({"clear", "pump_off", "valve_closed"}),
}


def _h_max(state: frozenset[str], goal: frozenset[str]) -> float:
    """Cost of the hardest goal fact when actions never delete anything. Never overestimates."""
    cost = dict.fromkeys(state, 0)
    changed = True
    while changed:
        changed = False
        for action in ACTIONS:
            if all(fact in cost for fact in action.needs):
                reach = action.cost + max((cost[fact] for fact in action.needs), default=0)
                for fact in action.adds:
                    if reach < cost.get(fact, float("inf")):
                        cost[fact] = reach
                        changed = True
    return max(cost.get(fact, float("inf")) for fact in goal)


def search(start: frozenset[str], goal: frozenset[str]) -> tuple[tuple[Action, ...], int, int] | None:
    """Return (actions, cost, states expanded) for a cheapest plan, or None."""
    tie = count()
    frontier = [(_h_max(start, goal), next(tie), 0, start, ())]
    best = {start: 0}
    expanded = 0
    while frontier:
        estimate, _, cost, state, path = heapq.heappop(frontier)
        if estimate == float("inf"):
            return None
        if cost > best[state]:
            continue
        if goal <= state:
            return path, cost, expanded
        expanded += 1
        for action in ACTIONS:
            if action.needs <= state:
                after = (state - action.removes) | action.adds
                total = cost + action.cost
                if total < best.get(after, float("inf")):
                    best[after] = total
                    heapq.heappush(
                        frontier, (total + _h_max(after, goal), next(tie), total, after, (*path, action)))
    return None


def plan_recovery(diagnosis: Diagnosis, min_probability: float = 0.1) -> Plan:
    """Plan for every plausible candidate at once, so the plan is safe whichever one is true.

    If nothing explains the symptoms, the only goal is to leave.
    """
    facts = set(PHASE_FACTS[diagnosis.phase].split()) | set(_HEALTHY.split())
    for candidate in diagnosis.candidates:
        if candidate.probability >= min_probability:
            for mode in candidate.modes:
                facts -= set(BROKEN_BY[MODES[mode].component].split())
    if any(s.signal == "receiver_tank_pressure" and s.value == "low" for s in diagnosis.symptoms):
        facts.discard("refuelled")  # the transfer phase ended, but the receiver is under-filled
    goal = "Finish refuelling, then leave" if diagnosis.candidates else "Abort and leave"
    result = search(frozenset(facts), GOALS[goal])
    if result is None:
        raise RuntimeError(f"No plan from {sorted(facts)}")
    return Plan(goal, *result)
