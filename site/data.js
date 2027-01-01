// Mission data shared by the simulator and the explainer page.
export const getJSON = async (name) => {
  const response = await fetch(`data/${name}.json`);
  if (!response.ok) throw new Error(`data/${name}.json returned ${response.status}`);
  return response.json();
};

export function phasesOf(mission) {
  const phases = [];
  for (const [name, duration] of Object.entries(mission.phases)) {
    const start = phases.length ? phases.at(-1).end : 0;
    phases.push({ name, start, end: start + duration });
  }
  return phases;
}

/** Everything known about a run at one moment, interpolated between samples. */
export function viewAt(mission, phases, run, time) {
  const pick = (series) => {
    const index = Math.min(Math.floor(time * mission.rate), series.length - 1);
    const next = Math.min(index + 1, series.length - 1);
    return series[index] + (series[next] - series[index]) * (time * mission.rate - index);
  };
  const sample = (table) => Object.fromEntries(Object.entries(table).map(([key, series]) => [key, pick(series)]));
  const phase = phases.find((p) => time < p.end) ?? phases.at(-1);
  return {
    phase: phase.name, progress: (time - phase.start) / (phase.end - phase.start), time,
    signals: sample(run.signals), expected: sample(mission.expected), mass: pick(run.mass),
  };
}
