"""Non-ML detectors that the IsolationForest must beat (ADR-0002). Same features, one fit per phase."""
from __future__ import annotations

import numpy as np
import pandas as pd
from sklearn.covariance import LedoitWolf

from detector import FEATURE_COLS


class PhaseZScore:
    """Largest absolute z-score across all signals."""

    def fit(self, nominal: pd.DataFrame) -> "PhaseZScore":
        groups = nominal.groupby("phase")[FEATURE_COLS]
        self._mean, self._std = groups.mean(), groups.std()
        return self

    def score(self, df: pd.DataFrame) -> np.ndarray:
        mean = self._mean.loc[df["phase"]].to_numpy()
        std = self._std.loc[df["phase"]].to_numpy()
        return np.abs((df[FEATURE_COLS].to_numpy() - mean) / std).max(axis=1)


class PhaseMahalanobis:
    """Distance from the phase mean that accounts for correlation between signals."""

    def fit(self, nominal: pd.DataFrame) -> "PhaseMahalanobis":
        self._models = {}
        for phase, rows in nominal.groupby("phase")[FEATURE_COLS]:
            mean, std = rows.mean().to_numpy(), rows.std().to_numpy()
            self._models[phase] = mean, std, LedoitWolf().fit((rows.to_numpy() - mean) / std)
        return self

    def score(self, df: pd.DataFrame) -> np.ndarray:
        scores = np.empty(len(df))
        for phase, rows in df.groupby("phase").indices.items():
            mean, std, model = self._models[phase]
            scores[rows] = model.mahalanobis((df[FEATURE_COLS].to_numpy()[rows] - mean) / std)
        return np.sqrt(scores)
