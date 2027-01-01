# Orbital Refuelling

A simulated spacecraft refuels another in orbit. You break a part. The system works out which part failed, explains why the other parts are not to blame, and plans the recovery.

![Cutaway view of two docked spacecraft with a blocked transfer line marked in red, next to the diagnosis and recovery plan](site/preview.png)

[Open the simulator](https://nbui23.github.io/orbital-refuelling/) or [read the illustrated explainer](https://nbui23.github.io/orbital-refuelling/about.html).

## How it works

1. `simulator.py` generates a 410-second mission: 9 phases, 17 signals, and one of 9 injected faults.
2. `diagnosis.py` compares the signals with the expected profile and names the symptoms, such as "flow rate is low". It then finds the minimal sets of component faults that explain every symptom (Reiter's hitting-set diagnosis).
3. `planner.py` searches for the cheapest recovery with A* over STRIPS-style actions. If several explanations are plausible, one plan covers all of them.
4. `site/` replays the result in three.js. Click a part to break it, watch the suspects get crossed out, then let the spacecraft carry out the plan. Python computes the data ahead of time, so the site needs no server.

The most interesting case is `sensor_dropout`. When one pressure sensor dies, the system blames that sensor. When a second sensor dies, it blames the electronics box that both sensors share, because one fault is likelier than two.

## Results

Each method ran on 90 faulty and 100 healthy missions with unseen random seeds.

| Method | Faults caught | Median delay | False alerts per healthy mission |
|---|---:|---:|---:|
| Model-based diagnosis | 90 of 90 | 9 s | 0.00 |
| Mahalanobis distance | 80 of 90 | 6 s | 0.30 |
| Z-score | 80 of 90 | 10 s | 0.32 |
| IsolationForest | 69 of 90 | 45 s | 0.52 |
| Threshold rules | 40 of 90 | 40 s | 0.00 |

The diagnosis named the correct component in all 90 faulty missions. Thresholds for the three statistical detectors were set on separate healthy missions, with a budget of 0.3 false alerts per mission.

Read these numbers with care:

- The same author wrote the fault simulator and the fault model. The diagnoser knows every fault that it meets, so the score does not show how it handles a surprise.
- The diagnoser uses the exact mission timeline. The statistical detectors know only the phase.
- Every fault runs at full strength from its earliest start time. Weaker and later faults are not measured.
- All telemetry is synthetic, and the physics is simplified. This is not flight software.

## Run it

You need Python 3.10 or later.

```bash
pip install -r requirements-dev.txt
python3 scripts/export_site.py
python3 -m http.server 8000 -d site
```

Open `http://localhost:8000`. The page loads three.js and its font from public CDNs, so it needs an internet connection.

To run the tests, use `python3 -m pytest`. To measure the results again, use `python3 scripts/evaluate.py`, which takes about 30 seconds.

## Code map

| Path | Purpose |
|---|---|
| `simulator.py` | Telemetry, fault injection and ground-truth labels |
| `diagnosis.py` | Symptoms, fault modes and minimal explanations |
| `planner.py` | Recovery actions and A* search |
| `rules.py` | Fixed engineering limits |
| `detector.py`, `baselines.py` | IsolationForest and the two statistical baselines |
| `scripts/evaluate.py` | The results table |
| `scripts/export_site.py` | Replay data for the site |
| `site/` | three.js scene and interface |

`MODEL_CARD.md` describes the IsolationForest. `CONTEXT.md` defines the project terms. `estimator.py`, `sequence_detector.py`, `explainer.py` and `replay.py` are earlier experiments that the site does not use.
