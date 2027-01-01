const $ = (id) => document.getElementById(id);
const getJSON = async (name) => {
  const response = await fetch(`data/${name}.json`);
  if (!response.ok) throw new Error(`data/${name}.json returned ${response.status}`);
  return response.json();
};

const UNITS = {
  line_pressure: "bar", donor_tank_pressure: "bar", receiver_tank_pressure: "bar", seal_pressure: "bar",
  flow_rate: "kg/s", pump_current: "A", line_temperature: "°C", propellant_temperature: "°C",
  end_effector_position_error: "mm", interface_force: "N", interface_torque: "Nm",
};
const plain = (text) => text
  .replaceAll("end_effector_position_error", "arm position error")
  .replaceAll("_", " ");
const capital = (text) => text[0].toUpperCase() + text.slice(1);
const clock = (t) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, "0")}`;

function element(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

const mission = await getJSON("mission").catch((error) => {
  $("verdict").textContent = "The mission data did not load";
  $("detail").textContent = `${error.message}. Run scripts/export_site.py, then reload.`;
  throw error;
});
const phases = [];
for (const [name, duration] of Object.entries(mission.phases)) {
  const start = phases.length ? phases.at(-1).end : 0;
  phases.push({ name, start, end: start + duration });
}
const DURATION = phases.at(-1).end;
const LAST = DURATION - 1 / mission.rate;

const state = { run: null, time: 150, playing: !matchMedia("(prefers-reduced-motion: reduce)").matches, shown: null };

let world = null;
try {
  const { createScene } = await import("./scene.js");
  world = createScene($("scene"), $("labels"), (focused) => { $("reset-view").hidden = !focused; });
} catch (error) {
  console.error(error);
  $("scene-error").hidden = false;
}

// ---- reasoning panel
function focusButton(component, ...children) {
  const button = element("button", { type: "button" }, ...children);
  button.onclick = () => world?.setFocus(component);
  return element("li", {}, button);
}

function showDiagnosis(d) {
  const detail = $("detail");
  if (!d) {
    $("verdict").textContent = "Everything matches the expected mission";
    detail.replaceChildren(element("p", { textContent: "No signal is far enough from its expected value to need an explanation." }));
    world?.setStates({});
    return;
  }
  const best = d.candidates[0];
  const names = (modes) => capital(modes.map((m) => mission.modes[m].label.toLowerCase()).join(" and "));
  const sure = best?.probability >= 0.9;
  $("verdict").textContent = !best ? "Nothing in the model explains this"
    : sure ? names(best.modes)
      : `${d.candidates.length} possible causes`;

  const states = {};
  for (const c of d.candidates.filter((c) => c.probability >= 0.1).reverse()) {
    for (const mode of c.modes) {
      const { component, label } = mission.modes[mode];
      states[component] = { kind: sure ? "fault" : "suspect", text: sure ? label : `${label}?` };
    }
  }
  world?.setStates(states);

  const symptoms = element("ul", { className: "symptoms" }, ...d.symptoms.map((s) => element("li", {},
    element("span", { textContent: `${capital(plain(s.signal))} is ${s.value}` }),
    element("time", { textContent: clock(s.time) }))));
  const causes = element("ul", { className: "causes" }, ...d.candidates.slice(0, 4).map((c, i) => {
    const fill = element("i");
    fill.style.width = `${c.probability * 100}%`;
    const percent = c.probability < 0.01 ? "under 1%" : c.probability > 0.99 && c.probability < 1 ? "over 99%" : `${Math.round(c.probability * 100)}%`;
    const row = focusButton(mission.modes[c.modes[0]].component,
      element("span", { textContent: names(c.modes) }), element("span", { textContent: percent }),
      element("span", { className: "bar" }, fill));
    if (sure && i === 0) row.className = "sure";
    return row;
  }));
  const ruledOut = Object.entries(d.ruled_out);
  const wasOpen = detail.querySelector("details")?.open ?? false;
  const nodes = [element("h3", { textContent: "What looks wrong" }), symptoms,
    element("h3", { textContent: "What could cause it" }), causes];
  if (ruledOut.length) {
    nodes.push(element("details", { open: wasOpen },
      element("summary", { textContent: `Ruled out: ${ruledOut.length}` }),
      element("ul", {}, ...ruledOut.map(([mode, reason]) => element("li", {},
        element("s", { textContent: mission.modes[mode].label }), plain(reason))))));
  }
  nodes.push(
    element("h3", { textContent: d.plan.goal }),
    element("ol", {}, ...d.plan.actions.map((a) => focusButton(a.component, a.name))),
    element("p", { textContent: `Cheapest plan found after checking ${d.plan.states} states.` }));
  detail.replaceChildren(...nodes);
}

// ---- timeline
const svg = (tag, attributes, text) => {
  const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
  if (text !== undefined) node.textContent = text;
  return node;
};
const LANES = [
  ["fault", "Fault present", "#8a9ca4"],
  ["diagnosis", "Diagnosis", "#c8321c"],
  ["rules", "Threshold rules", "#3b505a"],
  ["forest", "IsolationForest", "#3b505a"],
];
let readouts = [];

function drawPlot() {
  const plot = $("plot");
  const width = plot.clientWidth;
  if (!width || !state.run) return;
  const narrow = width < 620;
  const left = narrow ? 104 : 168;
  const right = narrow ? 8 : 92;
  const x = (t) => left + (t / DURATION) * (width - left - right);
  const nodes = [];
  let y = 0;

  phases.forEach((p, i) => {
    const w = x(p.end) - x(p.start);
    nodes.push(svg("rect", { x: x(p.start), y, width: w - 1, height: 20, fill: i % 2 ? "#d5dfe2" : "#c6d3d7" }));
    const label = capital(plain(p.name));
    const short = label.split(" ").at(-1);
    const text = [label, capital(short)].find((candidate) => candidate.length * 7.4 < w - 8);
    if (text) nodes.push(svg("text", { x: x(p.start) + 5, y: y + 14 }, text));
  });
  y += 27;
  for (const [key, label, fill] of LANES) {
    nodes.push(svg("text", { x: 0, y: y + 10 }, label));
    nodes.push(svg("line", { x1: x(0), x2: x(DURATION), y1: y + 6, y2: y + 6, stroke: "#a9b9bf" }));
    for (const [from, to] of key === "fault" ? state.run.fault : state.run.alerts[key]) {
      nodes.push(svg("rect", { x: x(from), y: y + 2, width: Math.max(x(to) - x(from), 3), height: 8, fill }));
    }
    y += 16;
  }
  y += 8;

  const symptomatic = state.run.diagnoses.at(-1)?.symptoms.map((s) => s.signal) ?? [];
  const picks = [...new Set([...symptomatic, "line_pressure", "flow_rate"])].slice(0, 2);
  const height = 46;
  readouts = [];
  for (const signal of picks) {
    const actual = state.run.signals[signal];
    const expected = mission.expected[signal];
    const noise = mission.noise[signal];
    const low = Math.min(...actual, ...expected);
    const high = Math.max(...actual, ...expected);
    const top = y;
    const sy = (v) => top + height - ((v - low) / (high - low || 1)) * height;
    const at = (v, i) => `${x(i / mission.rate).toFixed(1)},${sy(v).toFixed(1)}`;
    const band = [...expected.map((v, i) => at(v + 3 * noise[i], i)), ...expected.map((v, i) => at(v - 3 * noise[i], i)).reverse()];
    nodes.push(svg("text", { x: 0, y: top + 18 }, capital(plain(signal))));
    nodes.push(svg("text", { x: 0, y: top + 34, class: "quiet" }, narrow ? "band: normal" : "shaded band: expected"));
    nodes.push(svg("polygon", { points: band.join(" "), fill: "#b3c4cb" }));
    nodes.push(svg("polyline", { points: actual.map(at).join(" "), fill: "none", stroke: "#1c5fa8", "stroke-width": 1.5 }));
    if (!narrow) {
      const readout = svg("text", { x: width, y: top + 26, "text-anchor": "end" });
      nodes.push(readout);
      readouts.push([readout, signal]);
    }
    y += height + 12;
  }
  plot.setAttribute("height", y);
  plot.replaceChildren(...nodes);
  // The thumb is 2px wide, so the track overhangs by 1px on each side.
  Object.assign($("scrub").style, { left: `${left - 1}px`, width: `${(width - left - right) * (LAST / DURATION) + 2}px` });
}

// ---- playback
function pick(series, time) {
  const index = Math.min(Math.floor(time * mission.rate), series.length - 1);
  const next = Math.min(index + 1, series.length - 1);
  return series[index] + (series[next] - series[index]) * (time * mission.rate - index);
}
const sample = (table, time) => Object.fromEntries(Object.entries(table).map(([k, v]) => [k, pick(v, time)]));

function update(step, seconds) {
  const { run, time } = state;
  const phase = phases.find((p) => time < p.end);
  const current = run.diagnoses.findLast((d) => d.time <= time) ?? false; // false: no symptom yet
  if (current !== state.shown) {
    state.shown = current;
    showDiagnosis(current);
  }
  $("scrub").value = time;
  $("scrub").setAttribute("aria-valuetext", `${clock(time)}, ${plain(phase.name)}`);
  $("clock").textContent = `${clock(time)}  ${capital(plain(phase.name))}`;
  const signals = sample(run.signals, time);
  for (const [node, signal] of readouts) node.textContent = `${signals[signal].toFixed(signal === "flow_rate" ? 2 : 1).replace(/^-(0\.0+)$/, "$1")} ${UNITS[signal] ?? ""}`;
  world?.render({
    phase: phase.name, progress: (time - phase.start) / (phase.end - phase.start),
    signals, expected: sample(mission.expected, time), mass: pick(run.mass, time), time,
  }, step, seconds);
}

function setPlaying(playing) {
  if (playing && state.time >= LAST) state.time = 0;
  state.playing = playing;
  $("play").textContent = playing ? "Pause" : "Play";
}

let request = 0;
async function load(name) {
  const ticket = ++request;
  try {
    const run = await getJSON(name);
    if (ticket !== request) return;
    Object.assign(state, { run, shown: null });
  } catch (error) {
    $("verdict").textContent = "This replay did not load";
    $("detail").textContent = error.message;
    return;
  }
  $("scenario").value = name;
  $("jump").disabled = !state.run.diagnoses.length;
  world?.setFocus(null);
  const first = state.run.diagnoses[0]?.time ?? 150;
  state.time = Math.max(first - 12, 0);
  drawPlot();
}

$("play").onclick = () => setPlaying(!state.playing);
$("jump").onclick = () => { state.time = state.run.diagnoses[0].time; };
$("scrub").oninput = (event) => { state.time = Number(event.target.value); setPlaying(false); };
$("reset-view").onclick = () => world.setFocus(null);
$("scenario").onchange = (event) => { location.hash = event.target.value; };
const fromHash = () => {
  const name = location.hash.slice(1);
  return [...$("scenario").options].some((o) => o.value === name) ? name : "partial_blockage";
};
addEventListener("hashchange", () => load(fromHash()));
new ResizeObserver(drawPlot).observe($("plot").parentElement);

setPlaying(state.playing);
await load(fromHash());
let last = performance.now();
requestAnimationFrame(function frame(now) {
  const seconds = Math.min((now - last) / 1000, 0.1);
  last = now;
  let step = 0;
  if (state.run) {
    if (state.playing) {
      step = seconds * Number($("speed").value);
      state.time = Math.min(state.time + step, LAST);
      if (state.time >= LAST) setPlaying(false);
    }
    update(step, seconds);
  }
  requestAnimationFrame(frame);
});

// ---- measured results
const results = await getJSON("evaluation");
const order = ["Model-based diagnosis", "Mahalanobis distance", "Z-score", "IsolationForest", "Threshold rules"];
const correct = Object.values(results.diagnosis_correct).reduce((a, b) => a + b, 0);
const runs = results.detectors[0].runs;
$("results-intro").textContent =
  `I tested every method on ${runs} faulty and ${results.nominal_runs} healthy missions that it had not seen. ` +
  `The diagnosis named the right broken part in ${correct} of ${runs}.`;
$("results").tBodies[0].append(...order.map((name) => {
  const r = results.detectors.find((d) => d.name === name);
  return element("tr", {},
    element("th", { scope: "row", textContent: name }),
    element("td", { textContent: `${r.detected} of ${r.runs}` }),
    element("td", { textContent: `${Math.round(r.median_delay_s)} s` }),
    element("td", { textContent: r.false_alerts_per_run.toFixed(2) }));
}));
