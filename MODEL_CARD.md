# Model card: IsolationForest anomaly detector

## What it is

Nine scikit-learn `IsolationForest` models, one for each mission phase. Each model reads 17 telemetry signals and returns a score from 0 to 1. A higher score means that the reading looks less like a healthy mission.

The evaluation uses 200 trees per model and a contamination value of 0.02. The models train on 20 healthy synthetic missions.

## Role

The detector is a comparison. It does not raise alarms, name faults or influence the recovery plan.

## Performance

On 90 faulty missions with unseen seeds, the detector caught 69. Its median delay was 45 seconds. It raised 0.52 false alerts per healthy mission, above the 0.3 budget that its threshold was tuned for.

Both simpler baselines did better. Mahalanobis distance and a plain z-score each caught 80 of 90. Mean average precision was 0.61 for the IsolationForest, 0.84 for the z-score and 0.87 for Mahalanobis distance.

`site/data/evaluation.json` holds the full results. `scripts/evaluate.py` produces them.

## Limits

- Training and test data come from the same simulator. The results say nothing about real telemetry.
- The model scores each reading alone, so it misses faults that only show over time. It missed frozen, oscillating and interrupted pressure readings in some or all runs.
- The model relies on a correct phase label.
- The score is not a probability.
- The evaluation covers full-strength faults only.
