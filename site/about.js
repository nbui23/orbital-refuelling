import { getJSON, phasesOf, viewAt } from "./data.js";

const $ = (id) => document.getElementById(id);

// ---- the spacecraft act out whichever section is on screen
async function startStage() {
  const sections = [...document.querySelectorAll(".steps section")];
  const names = [...new Set(["nominal", ...sections.map((s) => s.dataset.run).filter(Boolean)])];
  const [{ createScene, poseFrom }, mission, ...loaded] = await Promise.all([import("./scene.js"), getJSON("mission"), ...names.map(getJSON)]);
  const runs = Object.fromEntries(names.map((name, i) => [name, loaded[i]]));
  const phases = phasesOf(mission);
  const world = createScene($("scene"), $("labels"), { breakable: [], onFocusChange() {}, onPick() {} });
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;

  let current = null;
  let time = Number(sections[0].dataset.time);
  function show(section) {
    if (section === current) return;
    current = section;
    const { mark = "", focus } = section.dataset;
    world.setStates(Object.fromEntries(mark.split(";").filter(Boolean).map((entry) => {
      const [part, kind, text] = entry.split(":");
      return [part, { kind, text }];
    })));
    world.setFocus(still ? null : focus ?? null);
  }

  let last = performance.now();
  let clock = 0;
  requestAnimationFrame(function frame(now) {
    const seconds = Math.min((now - last) / 1000, 0.1);
    last = now;
    // The reading line sits in the middle of the visible text, below the stage on small screens.
    const stage = $("scene").parentElement.getBoundingClientRect();
    const top = stage.width > innerWidth * 0.9 ? stage.bottom : 0;
    const line = (top + innerHeight) / 2;
    show(sections.findLast((s) => s.getBoundingClientRect().top <= line) ?? sections[0]);
    if (stage.bottom > 0) {
      const target = Number(current.dataset.time);
      time += (target - time) * (still ? 1 : 1 - Math.exp(-seconds * 2.2));
      clock += still ? 0 : seconds * 4;
      const pose = poseFrom(viewAt(mission, phases, runs[current.dataset.run ?? "nominal"], time));
      world.render({ ...pose, time: clock }, still ? 0 : seconds * 4, seconds);
    }
    requestAnimationFrame(frame);
  });
}
startStage().catch((error) => {
  // The text stands on its own, so a missing 3D view only leaves the stage empty.
  console.error(error);
});

// ---- measured results
const element = (tag, props, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};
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
