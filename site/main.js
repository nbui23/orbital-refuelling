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

// What you can break, and the scenario that breaks it.
const BREAKS = {
  line: [["Block it", "partial_blockage"]],
  seal: [["Make it leak", "slow_leak"]],
  pump: [["Wear it out", "pump_degradation"]],
  arm: [["Knock it out of line", "arm_misalignment"]],
  tank: [["Make the propellant slosh", "unstable_slosh"]],
  line_sensor: [["Freeze its reading", "stuck_at_pressure"]],
  electronics: [["Make readings drift", "sensor_drift"], ["Make readings cut out", "sensor_dropout"], ["Make readings oscillate", "bias_oscillation"]],
};
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
const state = { recovery: null, slowUntil: 0, run: null, time: 150, playing: !reducedMotion, shown: null };

function openBreakMenu(component, names, box) {
  const menu = $("break-menu");
  menu.replaceChildren(element("strong", { textContent: names[component] }), ...BREAKS[component].map(([label, scenario]) => {
    const button = element("button", { type: "button", textContent: label });
    button.onclick = () => {
      menu.hidePopover();
      if (location.hash.slice(1) === scenario) load(scenario);
      else location.hash = scenario;
      setPlaying(!reducedMotion);
    };
    return button;
  }));
  menu.showPopover();
  menu.style.left = `${Math.max(8, Math.min(box.right + 8, innerWidth - menu.offsetWidth - 8))}px`;
  menu.style.top = `${Math.max(8, Math.min(box.top, innerHeight - menu.offsetHeight - 8))}px`;
  menu.querySelector("button").focus();
}

let world = null;
let poseFrom = null;
let partNames = {};
try {
  const module = await import("./scene.js");
  poseFrom = module.poseFrom;
  partNames = module.NAMES;
  world = module.createScene($("scene"), $("labels"), {
    breakable: Object.keys(BREAKS),
    onFocusChange: (focused) => { $("reset-view").hidden = !focused || Boolean(state.recovery); },
    onPick: (component, box) => openBreakMenu(component, module.NAMES, box),
  });
} catch (error) {
  console.error(error);
  $("scene-error").hidden = false;
}

// ---- reasoning panel
function focusButton(component, ...children) {
  const button = element("button", { type: "button" }, ...children);
  button.onclick = () => { if (!state.recovery) world?.setFocus(component); };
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
  // Each label shows how likely it is that the part is broken, over all its fault modes.
  const share = {};
  for (const c of d.candidates) {
    for (const id of new Set(c.modes.map((m) => mission.modes[m].component))) share[id] = (share[id] ?? 0) + c.probability;
  }
  for (const c of d.candidates.filter((c) => c.probability >= 0.1)) {
    for (const mode of c.modes) {
      const { component, label } = mission.modes[mode];
      states[component] = sure ? { kind: "fault", text: label }
        : { kind: "suspect", text: `${partNames[component]} ${Math.round(share[component] * 100)}%` };
    }
  }
  world?.setStates(states);

  const nodes = [...drawEvidence(d, sure),
    element("h3", { textContent: d.plan.goal }),
    element("ol", {}, ...d.plan.actions.map((a) => focusButton(a.component, a.name))),
    element("p", { textContent: `Cheapest plan found after checking ${d.plan.states} states.` })];
  if (world) {
    const button = element("button", { type: "button", className: "recover", textContent: "Carry out this plan" });
    button.onclick = () => startRecovery(d, Object.keys(states));
    nodes.splice(2, 0, button);
  }
  detail.replaceChildren(...nodes);
  linkEvidence();
}

let linkEvidence = () => {};
let drawnLinks = new Set();
function drawEvidence(d, sure) {
  const clues = new Map(); // signal -> symptoms, in the order they appeared
  for (const s of d.symptoms) clues.set(s.signal, [...(clues.get(s.signal) ?? []), s]);
  const weight = {};
  for (const c of d.candidates) for (const m of c.modes) weight[m] = (weight[m] ?? 0) + c.probability;
  const likely = Object.keys(weight).filter((m) => weight[m] >= 0.01).sort((a, b) => weight[b] - weight[a]).slice(0, 6);
  const out = Object.keys(d.ruled_out).slice(0, Math.max(6 - likely.length, 0));

  const why = element("p", { className: "why" });
  const clueItems = new Map([...clues].map(([signal, list]) => [signal, element("li", {},
    `${capital(plain(signal))} ${list.map((s) => s.value).join(", ")}`,
    element("small", { textContent: `from ${clock(list[0].time)}` }))]));
  const suspectItems = new Map([...likely, ...out].map((mode) => {
    const { component, label } = mission.modes[mode];
    const ruledOut = d.ruled_out[mode];
    const fill = element("i");
    fill.style.width = `${(weight[mode] ?? 0) * 100}%`;
    const item = focusButton(component,
      ...(ruledOut ? [] : [element("small", { textContent: `${Math.min(Math.round(weight[mode] * 100), 100)}%` })]), label, fill);
    item.className = ruledOut ? "out" : "";
    const show = () => select(mode);
    item.firstChild.addEventListener("pointerenter", show);
    item.firstChild.addEventListener("focus", show);
    return [mode, item];
  }));

  const explains = (mode, s) => {
    const { causes, phases: when } = mission.modes[mode];
    return causes[s.signal]?.includes(s.value) && when.includes(phases.find((p) => s.time < p.end).name);
  };
  const lines = [];
  for (const mode of likely) {
    for (const [signal, list] of clues) {
      if (!list.every((s) => explains(mode, s))) continue;
      const path = svg("path", { pathLength: 1 });
      const key = `${mode} ${signal}`;
      if (!drawnLinks.has(key)) path.classList.add("new");
      lines.push({ path, mode, signal, key });
    }
  }
  drawnLinks = new Set(lines.map((l) => l.key));

  function select(mode) {
    for (const l of lines) l.path.classList.toggle("hot", l.mode === mode);
    if (d.ruled_out[mode]) why.textContent = `${mission.modes[mode].label}: ruled out. ${plain(d.ruled_out[mode])}`;
    else {
      const count = lines.filter((l) => l.mode === mode).length;
      why.textContent = count === clues.size
        ? `${mission.modes[mode].label}: explains ${count === 1 ? "the only clue" : count === 2 ? "both clues" : `all ${count} clues`}.`
        : `${mission.modes[mode].label}: explains ${count} of ${clues.size} clues, so a second fault would be needed.`;
    }
  }
  if (likely.length) select(likely[0]);

  const canvas = svg("svg", { "aria-hidden": "true" });
  canvas.append(...lines.map((l) => l.path));
  const graph = element("div", { className: `evidence${sure ? " sure" : ""}` }, canvas,
    element("h3", { textContent: "Clues" }), element("h3", { textContent: "Suspects" }),
    element("ul", { className: "clues" }, ...clueItems.values()),
    element("ul", { className: "suspects" }, ...suspectItems.values()));
  linkEvidence = () => {
    const box = graph.getBoundingClientRect();
    for (const { path, mode, signal } of lines) {
      const a = clueItems.get(signal).getBoundingClientRect();
      const b = suspectItems.get(mode).getBoundingClientRect();
      const [x1, y1, x2, y2] = [a.right - box.left, a.top + a.height / 2 - box.top, b.left - box.left, b.top + b.height / 2 - box.top];
      const bend = (x2 - x1) / 2;
      path.setAttribute("d", `M${x1},${y1} C${x1 + bend},${y1} ${x2 - bend},${y2} ${x2},${y2}`);
    }
  };
  return [graph, why];
}

// ---- recovery: animate the plan. `to` values stay, `pulse` values rise and fall during the step.
const SENSORS_SWITCHED = { line_sensor: "On backup sensors", donor_sensor: "On backup sensors", receiver_sensor: "On backup sensors" };
const STEPS = {
  "Stop the pump": { to: { pump: 0, flow: 0 } },
  "Close the transfer valve": { to: { valve: 0 } },
  "Vent the transfer line": { to: { leak: 0 }, pulse: { vent: 1 } },
  "Back-flush the line": { pulse: { flow: -0.9 }, fixes: { line: "Line cleared" }, seconds: 3 },
  "Switch to the spare pump": { pulse: { pump: 6 }, fixes: { pump: "On spare pump" } },
  "Fire thrusters to settle the propellant": { to: { slosh: 0 }, pulse: { thrust: 1 }, fixes: { tank: "Propellant settled" }, wide: true, seconds: 3 },
  "Switch to the backup pressure sensors": { fixes: SENSORS_SWITCHED },
  "Switch to the backup sensor electronics": { fixes: { electronics: "On backup electronics", ...SENSORS_SWITCHED } },
  "Undock": { to: { gap: 2.5, reach: 0, seal: 0, leak: 0 }, wide: true, seconds: 3 },
  "Realign the arm": { to: { miss: 0 }, pulse: { reach: 0.7 }, fixes: { arm: "Arm realigned" }, seconds: 3 },
  "Dock": { to: { gap: 0, reach: 1 }, wide: true, seconds: 3.5 },
  "Swap to the secondary seal": { to: { leak: 0 }, fixes: { seal: "On secondary seal" } },
  "Pressurize the seal": { to: { seal: 5 } },
  "Open the transfer valve": { to: { valve: 1 } },
  "Start the pump": { to: { pump: 8, flow: 0.5 } },
  "Finish the transfer": { to: { mass: 60 }, wide: true, seconds: 5 },
  "Back away to a safe distance": { to: { gap: 9, reach: 0 }, wide: true, seconds: 4 },
};

function startRecovery(diagnosis, suspects) {
  setPlaying(false);
  const pose = poseFrom(currentView());
  if (suspects.includes("tank")) pose.slosh = 0.35;
  state.recovery = { plan: diagnosis.plan, diagnosis, suspects, index: -1, elapsed: 0, seconds: 0, pose, from: pose };
  document.body.classList.add("recovering");
  $("caption").hidden = false;
  $("scene").parentElement.scrollIntoView({ block: "nearest" });
  document.querySelector(".reasoning").scrollTop = 0;
  $("detail").querySelector(".recover").disabled = true;
  nextStep();
}

function nextStep() {
  const r = state.recovery;
  r.index += 1;
  r.elapsed = 0;
  r.from = { ...r.pose };
  const action = r.plan.actions[r.index];
  $("detail").querySelectorAll("ol li").forEach((item, i) => {
    item.className = i < r.index ? "done" : i === r.index ? "now" : "";
  });
  if (!action) {
    r.finished = true;
    const aborted = r.plan.goal.startsWith("Abort");
    $("verdict").textContent = aborted ? "Both spacecraft are safe" : "Mission recovered";
    $("caption").replaceChildren(aborted ? "Aborted safely" : "Refuelled and clear",
      element("small", { textContent: "This animation illustrates the plan. It is not simulated telemetry." }));
    const again = $("detail").querySelector(".recover");
    again.disabled = false;
    again.textContent = "Back to the mission";
    again.onclick = stopRecovery;
    world.setFocus(null);
    return;
  }
  r.step = STEPS[action.name];
  r.seconds = r.step.seconds ?? 2;
  $("caption").replaceChildren(action.name, element("small", { textContent: `Step ${r.index + 1} of ${r.plan.actions.length}` }));
  world.setFocus(r.step.wide || reducedMotion ? null : action.component);
}

function stopRecovery() {
  if (!state.recovery) return;
  state.recovery = null;
  state.shown = null;
  document.body.classList.remove("recovering");
  $("caption").hidden = true;
  world.setFocus(null);
}

function updateRecovery(seconds) {
  const r = state.recovery;
  r.elapsed += seconds;
  const pose = { ...r.from, time: r.pose.time + seconds * 4 };
  if (!r.finished) {
    const t = Math.min(r.elapsed / r.seconds, 1);
    const smooth = t * t * (3 - 2 * t);
    for (const [key, value] of Object.entries(r.step.to ?? {})) pose[key] += (value - pose[key]) * smooth;
    for (const [key, value] of Object.entries(r.step.pulse ?? {})) pose[key] += (value - pose[key]) * Math.sin(Math.PI * t);
    if (t >= 0.6) Object.assign(r.fixed ??= {}, r.step.fixes);
    r.pose = pose;
    if (t === 1) nextStep();
  } else r.pose = pose;
  const states = {};
  for (const id of r.suspects) {
    const text = r.fixed?.[id];
    states[id] = text ? { kind: "fixed", text } : { kind: "fault" };
  }
  world.setStates(states);
  world.render(r.pose, seconds * 4, seconds);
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
    if (key === "diagnosis") {
      // Amber while several parts are suspects, red once one explanation dominates.
      state.run.diagnoses.forEach((d, i, all) => {
        const end = all[i + 1]?.time ?? LAST;
        const color = d.candidates[0]?.probability >= 0.9 ? fill : "#f0a81c";
        nodes.push(svg("rect", { x: x(d.time), y: y + 2, width: x(end) - x(d.time) + 0.5, height: 8, fill: color }));
      });
      for (const time of state.run.clues) nodes.push(svg("circle", { cx: x(time), cy: y + 6, r: 5, fill: "#142730", stroke: "#f1f4f4", "stroke-width": 2 }));
    } else for (const [from, to] of key === "fault" ? state.run.fault : state.run.alerts[key]) {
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

function currentView() {
  const { run, time } = state;
  const phase = phases.find((p) => time < p.end);
  return {
    phase: phase.name, progress: (time - phase.start) / (phase.end - phase.start), time,
    signals: sample(run.signals, time), expected: sample(mission.expected, time), mass: pick(run.mass, time),
  };
}

function update(step, seconds) {
  const { run, time } = state;
  const view = currentView();
  const current = run.diagnoses.findLast((d) => d.time <= time) ?? false; // false: no symptom yet
  if (current !== state.shown) {
    // Slow down at each new clue, so there is time to read it.
    if (current && state.playing && run.clues.includes(current.time)) state.slowUntil = performance.now() + 2500;
    state.shown = current;
    showDiagnosis(current);
  }
  $("scrub").value = time;
  $("scrub").setAttribute("aria-valuetext", `${clock(time)}, ${plain(view.phase)}`);
  $("clock").textContent = `${clock(time)}  ${capital(plain(view.phase))}`;
  const { signals } = view;
  for (const [node, signal] of readouts) node.textContent = `${signals[signal].toFixed(signal === "flow_rate" ? 2 : 1).replace(/^-(0\.0+)$/, "$1")} ${UNITS[signal] ?? ""}`;
  world?.render(poseFrom(view), step, seconds);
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
    // A clue is a moment when a new signal looks wrong or the leading suspect changes.
    const signature = (d) => JSON.stringify([new Set(d.symptoms.map((s) => s.signal)).size, d.candidates[0]?.modes]);
    run.clues = run.diagnoses.filter((d, i, all) => i === 0 || signature(d) !== signature(all[i - 1])).map((d) => d.time);
    stopRecovery();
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

$("play").onclick = () => { stopRecovery(); setPlaying(!state.playing); };
$("jump").onclick = () => {
  stopRecovery();
  setPlaying(false);
  const { clues } = state.run;
  state.time = clues.find((time) => time > state.time) ?? clues[0];
};
$("scrub").oninput = (event) => { stopRecovery(); state.time = Number(event.target.value); setPlaying(false); };
$("reset-view").onclick = () => world.setFocus(null);
$("scenario").onchange = (event) => { location.hash = event.target.value; };
const fromHash = () => {
  const name = location.hash.slice(1);
  return [...$("scenario").options].some((o) => o.value === name) ? name : "partial_blockage";
};
addEventListener("hashchange", () => load(fromHash()));
new ResizeObserver(drawPlot).observe($("plot").parentElement);
new ResizeObserver(() => linkEvidence()).observe($("detail"));

setPlaying(state.playing);
await load(fromHash());
let last = performance.now();
requestAnimationFrame(function frame(now) {
  const seconds = Math.min((now - last) / 1000, 0.1);
  last = now;
  let step = 0;
  if (state.recovery) updateRecovery(seconds);
  else if (state.run) {
    if (state.playing) {
      step = seconds * (now < state.slowUntil ? 1 : Number($("speed").value));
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
