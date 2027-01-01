# Orbital Refuelling

Synthetic telemetry for an autonomous orbital refuelling operation, with rules that
detect limit violations, a model-based diagnoser that names the failed component, and a planner that
proposes the recovery. Rules are authoritative. The ML detector is a comparison.

## Language

### Operations

**Run**:
One complete simulated refuelling operation, from `approach` to `retreat`, produced by a single
`(scenario, seed)` pair.
_Avoid_: episode, trace, session

**Phase**:
One named stage of a run, such as `main_transfer` or `leak_check`. Phase boundaries are fixed and
identical across every run.
_Avoid_: stage, step

**Scenario**:
The named fault injected into a run, or `nominal` for none.
_Avoid_: fault type, anomaly class, condition

### Ground truth

**Labelled range**:
A contiguous span of rows marked positive. A scenario's labelled range is the union of its root
cause interval and its extended effect interval, and may be split into more than one segment.
_Avoid_: anomaly window, ground-truth window, positive region

**Root cause interval**:
The rows where the injector is actively modifying telemetry. Follows the injector exactly, so rows
inside a phase where the injector is gated off are outside it.
_Avoid_: injection window, RCI (unabbreviated on first use in prose)

**Extended effect interval**:
The rows after the root cause interval where the run has not recovered from the fault. Declared per
scenario, never computed from a magnitude threshold. Empty for seven of the nine scenarios.
_Avoid_: aftermath, recovery window, EEI (unabbreviated on first use in prose)

**Gated sub-window**:
Rows inside a scenario's phases where the injector's own condition excludes it, leaving telemetry
bit-identical to nominal. Labelled negative.
_Avoid_: dead zone, inactive window

**Event**:
One injected fault, one per run by construction, whose labelled range may span several segments.
Detected when the detector raises an alert anywhere inside any of its segments.
_Avoid_: incident, anomaly instance

**Segment**:
One contiguous span of a labelled range. Most scenarios have exactly one; `sensor_dropout` and
`stuck_at_pressure` have two, separated by rows that are labelled negative.
_Avoid_: block, chunk, sub-window

**Detection latency**:
Time from the start of the segment in which the detector first raises an alert, to that alert.
An event never detected scores the event's total labelled duration.
_Avoid_: delay, lag, response time

### Detection

**Rules layer**:
The deterministic threshold checks in `rules.py`. Authoritative — its verdict is the system's verdict.
_Avoid_: heuristics, checks

**ML detector**:
The phase-aware model in `detector.py`. Advisory — it informs, it does not decide.
_Avoid_: the model, the classifier, AI layer

**Alert**:
One grouped firing of a detector — consecutive firings merged when the gap between them is under
15 seconds. What an operator counts. The unit both layers' false-alarm counts are denominated in.
_Avoid_: alarm, detection, trigger

### Diagnosis

**Symptom**:
A qualitative deviation of one signal from its expected profile, such as `flow_rate` is `low`.
_Avoid_: alert, flag, anomaly

**Fault mode**:
One way one component can fail, with the symptoms it can cause and the symptoms it must cause.
_Avoid_: scenario (the injected fault, which the diagnoser never sees), failure

**Candidate**:
A minimal set of fault modes that together explain every symptom seen so far.
_Avoid_: hypothesis, guess, prediction

### Comparison

**Baseline**:
A non-ML detector the ML detector must outscore before the repo claims the ML layer adds value.
Trained on the same nominal data, over the same features, under the same threshold policy.
_Avoid_: control, reference model, comparison model

**Standalone comparison**:
Ranking of the ML detector against every baseline as an isolated detector, ignoring the rules layer.
Answers whether the model is any good.
_Avoid_: bake-off, head-to-head, benchmark

**Marginal value**:
The change in detection when a detector is added to the rules layer, measured as rules alone versus
rules plus that detector. Answers whether a layer earns its place in the architecture.
_Avoid_: uplift, incremental value, added value

**Parity**:
The conditions held identical across the ML detector and every baseline — training seeds, feature
set, tuning budget, threshold policy — so that a difference in score is attributable to the
detector alone.
_Avoid_: fairness, level playing field, apples-to-apples

**Gate**:
The pre-registered rule, fixed before the numbers exist, that decides whether the ML detector is
justified on this data.
_Avoid_: acceptance criteria, bar, kill criterion

### Measurement

**False-alarm budget**:
A ceiling on alerts per nominal mission, stated before a threshold is chosen. Every detector is
compared at the same budget, so a difference in what they catch is not a difference in how freely
they fire.
_Avoid_: false-positive rate, alert budget, FAR

**Headline metric**:
The single number a reader takes away: the fraction of events detected at the quoted false-alarm
budget.
_Avoid_: primary metric, key metric, north star

**Metric floor**:
The score a detector with no information reaches on a metric, stated in closed form rather than
assumed to be zero. A metric whose floor a random detector beats is a rejected metric.
_Avoid_: chance level, null score, random baseline

**Coverage**:
The count of scenarios detected in a majority of runs across all of that scenario's cells.
_Avoid_: hit rate, scenario recall

### Evaluation data

**Pool**:
A set of runs reserved for one role — training, calibration, tuning, or test. Pools never share seed
numbers, because two runs at the same seed share their pre-onset rows exactly.
_Avoid_: split, fold, partition

**Severity**:
How strongly a fault is injected, on a scale where 0 reproduces nominal exactly and 1 reproduces the
scenario's declared constants. Additive terms scale by it; ratios interpolate toward no effect.
_Avoid_: intensity, magnitude, strength

**Onset**:
Where inside its start phase a scenario's injector begins, drawn per run as a fraction of that
phase. A later onset shortens the labelled range rather than sliding it.
_Avoid_: trigger time, injection time, start time

**Reference configuration**:
Severity 1 at onset 0 — the scenario as originally written. What the dashboard renders and the cell
every table reports first. Named this way because *baseline* already means a non-ML detector.
_Avoid_: baseline configuration, default configuration, canonical run

**Cell**:
One (scenario, severity level) combination. The unit the gate aggregates over and the unit every
per-scenario table breaks down to.
_Avoid_: bucket, condition, group
