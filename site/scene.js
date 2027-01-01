// A cutaway drawing of two spacecraft, posed from telemetry.
// Coordinates: the client craft is fixed with its port at x = 0. The servicer slides along -x.
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";

const COLOR = {
  ink: 0x142730, sky: 0xc6d3d7, hull: 0xf3f5f4, steel: 0x8ea1a9, dark: 0x3b505a,
  propellant: 0x1c5fa8, panel: 0x27476b, suspect: 0xf0a81c, fault: 0xd8371f, focus: 0x3d8be0, fixed: 0x2b8a66,
};
const ease = (t) => t * t * (3 - 2 * t);
const mix = THREE.MathUtils.lerp;
const clamp = THREE.MathUtils.clamp;

const LABEL_HEIGHT = 26; // matches #labels span in style.css
// Gap between the craft in scene units, at the start and end of each phase.
const GAP = {
  approach: [9, 3], arm_alignment: [3, 1.1], docking: [1.1, 0], seal_check: [0, 0],
  pressure_equalization: [0, 0], main_transfer: [0, 0], leak_check: [0, 0],
  disconnect: [0, 0.8], retreat: [0.8, 9],
};
const ARM_REACH = { approach: [0, 0], arm_alignment: [0, 1], disconnect: [1, 0], retreat: [0, 0] };

// Everything the drawing needs, as plain numbers, so a recovery can tween between poses.
export function poseFrom({ phase, progress, signals: s, expected: e, mass, time }) {
  const gap = mix(...GAP[phase], ease(progress));
  const flowing = phase === "main_transfer" || phase === "pressure_equalization";
  return {
    gap, time, mass,
    reach: ease(mix(...(ARM_REACH[phase] ?? [1, 1]), progress)),
    miss: clamp((s.end_effector_position_error - e.end_effector_position_error) / 60, 0, 1),
    slosh: phase === "main_transfer" ? clamp((s.flow_rate - e.flow_rate) * 2.2, -0.5, 0.5) : 0,
    leak: gap === 0 ? clamp((e.seal_pressure - s.seal_pressure - 0.3) / 2.5, 0, 1) : 0,
    flow: s.flow_rate, pump: s.pump_current, seal: s.seal_pressure,
    roll: s.attitude_error, valve: flowing ? 1 : 0, vent: 0, thrust: 0,
  };
}

export const NAMES = {
  pump: "Pump", line: "Transfer line", seal: "Docking seal", arm: "Arm", tank: "Donor tank",
  line_sensor: "Line sensor", donor_sensor: "Donor sensor", receiver_sensor: "Receiver sensor",
  electronics: "Sensor electronics",
};

export function createScene(canvas, labelLayer, { breakable, onFocusChange, onPick }) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.shadowMap.enabled = true;
  renderer.localClippingEnabled = true;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(COLOR.sky);
  const camera = new THREE.PerspectiveCamera(30, 1, 0.5, 400);
  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.enablePan = false;
  controls.enableZoom = false; // the page scrolls with the wheel
  canvas.style.touchAction = "pan-y";

  scene.add(new THREE.HemisphereLight(0xffffff, 0x8fb0c4, 1.9));
  const sun = new THREE.DirectionalLight(0xfff6e6, 2.6);
  sun.position.set(-7, 12, 9);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -18, right: 10, top: 8, bottom: -8, near: 1, far: 40 });
  sun.shadow.normalBias = 0.03;
  scene.add(sun);

  const servicer = new THREE.Group();
  const client = new THREE.Group();
  scene.add(servicer, client);

  // ---- drawing helpers
  const edgeMaterial = new THREE.LineBasicMaterial({ color: COLOR.ink });
  const paint = (color, extra) => new THREE.MeshStandardMaterial({ color, roughness: 0.75, ...extra });
  function part(parent, geometry, material, { at, turn, edges = true, shadow = true } = {}) {
    const mesh = new THREE.Mesh(geometry, material);
    if (at) mesh.position.set(...at);
    if (turn) mesh.rotation.set(...turn);
    mesh.castShadow = shadow;
    mesh.receiveShadow = true;
    if (edges) mesh.add(new THREE.LineSegments(new THREE.EdgesGeometry(geometry, 32), edgeMaterial));
    parent.add(mesh);
    return mesh;
  }
  const alongX = [0, 0, -Math.PI / 2];
  const tube = (points, radius, segments = 48) => new THREE.TubeGeometry(
    new THREE.CatmullRomCurve3(points.map((p) => new THREE.Vector3(...p)), false, "centripetal"), segments, radius, 12);

  // Parts that the diagnosis can point at: materials to tint, and a label anchor.
  const components = {};
  function component(id, parent, anchor, color, extra) {
    const material = paint(color, extra);
    const point = new THREE.Object3D();
    point.position.set(...anchor);
    parent.add(point);
    const label = document.createElement("span");
    label.hidden = true;
    labelLayer.append(label);
    material.userData.id = id;
    let spot = null;
    if (breakable.includes(id)) {
      spot = document.createElement("button");
      spot.type = "button";
      spot.ariaLabel = `Break the ${NAMES[id].toLowerCase()}`;
      spot.append(Object.assign(document.createElement("b"), { textContent: NAMES[id] }));
      spot.onclick = () => onPick(id, spot.getBoundingClientRect());
      label.onclick = () => onPick(id, label.getBoundingClientRect());
      labelLayer.append(spot);
    }
    components[id] = { spot, material, base: new THREE.Color(color), point, label, state: "", opacity: material.opacity };
    return material;
  }

  // ---- hulls: open toward the viewer, so the plumbing shows
  const hullMaterial = paint(COLOR.hull, { side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
  const steel = paint(COLOR.steel);
  const dark = paint(COLOR.dark);
  const OPEN = 2.35; // radians removed from each hull
  function hull(parent, radius, length, x, sides) {
    const shell = new THREE.CylinderGeometry(radius, radius, length, sides, 1, true, Math.PI / 2 + 0.55, Math.PI * 2 - OPEN);
    part(parent, shell, hullMaterial, { at: [x, 0, 0], turn: [-0.35, 0, -Math.PI / 2] });
    for (const end of [-1, 1]) {
      part(parent, new THREE.CylinderGeometry(radius, radius, 0.1, sides), hullMaterial, { at: [x + end * length / 2, 0, 0], turn: [-0.35, 0, -Math.PI / 2] });
    }
  }
  hull(servicer, 1.5, 5, -3.3, 48);
  hull(client, 1.35, 3.6, 2.5, 6);

  function wings(parent, x, span) {
    const panel = paint(COLOR.panel, { roughness: 0.35, metalness: 0.3 });
    for (const side of [-1, 1]) {
      part(parent, new THREE.CylinderGeometry(0.05, 0.05, 1, 8), steel, { at: [x, 0, side * 1.9], turn: [Math.PI / 2, 0, 0] });
      const board = part(parent, new THREE.BoxGeometry(1.5, 0.05, span), panel, { at: [x, 0, side * (2.3 + span / 2)], turn: [0, 0, 0.35] });
      const grid = [];
      for (let i = 1; i < 6; i++) grid.push(-0.75, 0.03, -span / 2 + (i * span) / 6, 0.75, 0.03, -span / 2 + (i * span) / 6);
      grid.push(0, 0.03, -span / 2, 0, 0.03, span / 2);
      board.add(new THREE.LineSegments(
        new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute(grid, 3)),
        new THREE.LineBasicMaterial({ color: 0x9db9d6 })));
    }
  }
  wings(servicer, -4.6, 3);
  wings(client, 3.2, 2.4);
  part(servicer, new THREE.CylinderGeometry(0.3, 0.75, 0.9, 32, 1, true), paint(COLOR.dark, { side: THREE.DoubleSide }), { at: [-6.3, 0, 0], turn: alongX });
  part(client, new THREE.CylinderGeometry(0.05, 0.05, 1, 8), steel, { at: [3.9, 1.75, 0] });
  part(client, new THREE.SphereGeometry(0.55, 32, 12, 0, Math.PI * 2, 0, 1.1), hullMaterial, { at: [3.9, 2.75, 0], turn: [Math.PI, 0, 0.5] });

  // ---- tanks, with a liquid surface that tilts when the propellant sloshes
  const glass = { transparent: true, opacity: 0.28, roughness: 0.1, depthWrite: false };
  function tank(parent, x, radius, material) {
    const shell = part(parent, new THREE.SphereGeometry(radius, 48, 32), material, { at: [x, 0, 0], edges: false, shadow: false });
    shell.renderOrder = 2;
    const plane = new THREE.Plane();
    const liquid = part(parent, new THREE.SphereGeometry(radius * 0.95, 48, 32),
      paint(COLOR.propellant, { clippingPlanes: [plane], side: THREE.DoubleSide, roughness: 0.3 }), { at: [x, 0, 0], edges: false, shadow: false });
    const surface = part(parent, new THREE.CircleGeometry(1, 48),
      paint(0x4f93d8, { side: THREE.DoubleSide, roughness: 0.25 }), { edges: false, shadow: false });
    for (const turn of [[0, 0, 0], [0, Math.PI / 2, 0]]) {
      part(parent, new THREE.TorusGeometry(radius * 1.01, 0.022, 8, 64), dark, { at: [x, 0, 0], turn, edges: false });
    }
    return (fill, tilt) => {
      const r = radius * 0.95;
      const level = mix(r, -r, clamp(fill, 0.02, 0.98));
      const normal = new THREE.Vector3(Math.cos(tilt), Math.sin(tilt), 0);
      const center = liquid.getWorldPosition(new THREE.Vector3());
      plane.setFromNormalAndCoplanarPoint(normal, center.addScaledVector(normal, level));
      surface.position.set(x, 0, 0).addScaledVector(normal, level);
      surface.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), normal);
      surface.scale.setScalar(Math.sqrt(Math.max(r * r - level * level, 0.0001)));
    };
  }
  const setDonor = tank(servicer, -4.2, 1.15, component("tank", servicer, [-4.2, 0.45, 1.05], 0xdfeaf0, glass));
  const setReceiver = tank(client, 2.7, 1.0, paint(0xdfeaf0, glass));

  // ---- pump, line and seal
  const pumpMaterial = component("pump", servicer, [-2.35, 0.55, 0.3], COLOR.steel);
  part(servicer, new THREE.CylinderGeometry(0.5, 0.5, 0.5, 32, 1, true), paint(COLOR.hull, { side: THREE.DoubleSide, ...glass }), { at: [-2.35, 0, 0], turn: [Math.PI / 2, 0, 0], shadow: false });
  part(servicer, new THREE.CylinderGeometry(0.52, 0.52, 0.12, 32), pumpMaterial, { at: [-2.35, 0, -0.26], turn: [Math.PI / 2, 0, 0] });
  const rotor = new THREE.Group();
  rotor.position.set(-2.35, 0, 0.02);
  servicer.add(rotor);
  part(rotor, new THREE.CylinderGeometry(0.13, 0.13, 0.5, 16), pumpMaterial, { turn: [Math.PI / 2, 0, 0] });
  for (let i = 0; i < 6; i++) {
    const a = (i * Math.PI) / 3;
    part(rotor, new THREE.BoxGeometry(0.34, 0.07, 0.4), pumpMaterial, { at: [Math.cos(a) * 0.27, Math.sin(a) * 0.27, 0], turn: [0, 0, a + 0.5] });
  }

  const lineMaterial = component("line", client, [1.3, 0.15, 0.1], 0xdfeaf0, { ...glass, opacity: 0.45 });
  part(servicer, tube([[-3.1, 0, 0], [-2.8, 0, 0]], 0.15, 4), lineMaterial, { edges: false, shadow: false });
  part(servicer, tube([[-1.9, 0, 0], [-1.5, -0.12, 0.1], [-1, 0.05, 0.1], [-0.5, 0, 0], [0, 0, 0]], 0.15), lineMaterial, { edges: false, shadow: false });
  part(client, tube([[0, 0, 0], [0.9, 0, 0], [1.75, 0, 0]], 0.15, 12), lineMaterial, { edges: false, shadow: false });
  const route = new THREE.CatmullRomCurve3(
    [[-3.2, 0, 0], [-2.8, 0, 0], [-2.35, -0.3, 0.1], [-1.9, 0, 0], [-1.5, -0.12, 0.1], [-1, 0.05, 0.1], [-0.5, 0, 0], [0, 0, 0], [0.9, 0, 0], [1.9, 0, 0]]
      .map((p) => new THREE.Vector3(...p)), false, "centripetal");

  // Transfer valve: the wheel turns a quarter when it opens or closes.
  const valve = new THREE.Group();
  valve.position.set(-1.62, -0.1, 0.1);
  servicer.add(valve);
  part(valve, new THREE.CylinderGeometry(0.2, 0.2, 0.26, 20), steel, { turn: alongX });
  const wheel = new THREE.Group();
  wheel.position.set(0, 0, 0.34);
  valve.add(wheel);
  part(valve, new THREE.CylinderGeometry(0.035, 0.035, 0.3, 8), dark, { at: [0, 0, 0.2], turn: [Math.PI / 2, 0, 0], edges: false });
  part(wheel, new THREE.TorusGeometry(0.17, 0.03, 8, 28), dark, { edges: false });
  part(wheel, new THREE.BoxGeometry(0.32, 0.045, 0.045), dark, { edges: false });

  const plume = part(servicer, new THREE.ConeGeometry(0.62, 2.6, 32, 1, true),
    new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, side: THREE.DoubleSide, depthWrite: false }),
    { at: [-7.9, 0, 0], turn: [0, 0, Math.PI / 2], edges: false, shadow: false });

  const sealMaterial = component("seal", client, [0, 0.55, 0], COLOR.dark);
  part(servicer, new THREE.CylinderGeometry(0.42, 0.7, 0.75, 32, 1, true, 2.2, 4.4), hullMaterial, { at: [-0.42, 0, 0], turn: alongX });
  part(client, new THREE.CylinderGeometry(0.7, 0.42, 0.6, 32, 1, true, 2.2, 4.4), hullMaterial, { at: [0.38, 0, 0], turn: alongX });
  const seal = part(client, new THREE.TorusGeometry(0.44, 0.085, 12, 48), sealMaterial, { turn: [0, Math.PI / 2, 0], edges: false });

  // ---- three pressure sensors wired to one electronics box
  const wire = new THREE.LineBasicMaterial({ color: COLOR.ink });
  component("electronics", servicer, [-2.5, 1.85, 0.2], COLOR.dark);
  part(servicer, new THREE.BoxGeometry(0.85, 0.36, 0.6), components.electronics.material, { at: [-2.5, 1.66, 0.1] });
  function sensor(id, parent, [x, y, z], boxEnd) {
    const material = component(id, parent, [x, y + 0.2, z], 0xffffff);
    part(parent, new THREE.CylinderGeometry(0.13, 0.13, 0.2, 20), material, { at: [x, y, z] });
    const points = new THREE.CatmullRomCurve3([[x, y, z], [x, y + 0.35, z + 0.1], boxEnd].map((p) => new THREE.Vector3(...p))).getPoints(24);
    parent.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(points), wire));
  }
  sensor("line_sensor", servicer, [-1.25, 0.2, 0.1], [-2.1, 1.6, 0.3]);
  sensor("donor_sensor", servicer, [-3.7, 1.15, 0.3], [-2.9, 1.6, 0.3]);
  sensor("receiver_sensor", client, [2.2, 1.0, 0.3], [0.75, 1.0, 0.3]);

  // ---- arm: two links posed by inverse kinematics
  const armMaterial = component("arm", scene, [0, 0, 0], 0xffffff);
  const arm = new THREE.Group();
  servicer.add(arm);
  const LINK = 1.55;
  const shoulder = new THREE.Vector3(-1.2, 1.5, 0);
  const grapple = new THREE.Vector3(1.05, 1.25, 0);
  const links = [0, 1].map(() => part(arm, new THREE.CylinderGeometry(0.09, 0.09, LINK, 16), armMaterial, { edges: false }));
  const joints = [0, 1, 2].map((i) => part(arm, new THREE.SphereGeometry(i === 2 ? 0.13 : 0.17, 20, 16), i === 2 ? dark : armMaterial, { edges: false }));
  part(servicer, new THREE.CylinderGeometry(0.22, 0.26, 0.16, 24), steel, { at: [-1.2, 1.46, 0] });
  part(client, new THREE.CylinderGeometry(0.17, 0.22, 0.14, 24), dark, { at: [1.05, 1.2, 0] });
  function setArm(target) {
    const reach = target.clone().sub(shoulder);
    const distance = Math.min(reach.length(), LINK * 2 - 0.01);
    reach.normalize();
    const along = distance / 2;
    const rise = Math.sqrt(LINK * LINK - along * along);
    const elbow = shoulder.clone().addScaledVector(reach, along).add(new THREE.Vector3(-reach.y, reach.x, 0).multiplyScalar(rise));
    const tip = shoulder.clone().addScaledVector(reach, distance);
    [[shoulder, elbow], [elbow, tip]].forEach(([a, b], i) => {
      links[i].position.copy(a).lerp(b, 0.5);
      links[i].quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize());
    });
    [shoulder, elbow, tip].forEach((p, i) => joints[i].position.copy(p));
    components.arm.point.position.copy(servicer.localToWorld(elbow.clone()));
  }

  // ---- moving propellant, and spray from a leaking seal
  const drops = new THREE.InstancedMesh(new THREE.SphereGeometry(0.085, 12, 8), paint(COLOR.propellant), 44);
  const SPRAY = 60;
  const spray = new THREE.InstancedMesh(new THREE.SphereGeometry(0.035, 8, 6), paint(COLOR.propellant), SPRAY);
  drops.frustumCulled = spray.frustumCulled = false;
  scene.add(drops, spray);
  const matrix = new THREE.Matrix4();
  let flowOffset = 0;

  // ---- Earth: flat bands of color, like a printed plate
  const earth = new THREE.Mesh(new THREE.SphereGeometry(70, 128, 96), new THREE.ShaderMaterial({
    vertexShader: `varying vec3 p; varying vec3 n; varying vec3 v;
      void main() { p = normalize(position); n = normalize(normalMatrix * normal);
        vec4 m = modelViewMatrix * vec4(position, 1.); v = normalize(-m.xyz); gl_Position = projectionMatrix * m; }`,
    fragmentShader: `varying vec3 p; varying vec3 n; varying vec3 v;
      float hash(vec3 q) { q = fract(q * .3183099 + .1); q *= 17.; return fract(q.x * q.y * q.z * (q.x + q.y + q.z)); }
      float noise(vec3 q) { vec3 i = floor(q), f = fract(q); f = f * f * (3. - 2. * f);
        return mix(mix(mix(hash(i), hash(i + vec3(1,0,0)), f.x), mix(hash(i + vec3(0,1,0)), hash(i + vec3(1,1,0)), f.x), f.y),
                   mix(mix(hash(i + vec3(0,0,1)), hash(i + vec3(1,0,1)), f.x), mix(hash(i + vec3(0,1,1)), hash(i + vec3(1,1,1)), f.x), f.y), f.z); }
      float fbm(vec3 q) { float s = 0., a = .5; for (int i = 0; i < 6; i++) { s += a * noise(q); q = q * 2.03 + 7.; a *= .5; } return s; }
      void main() {
        float warp = fbm(p * 9.);
        float cloud = fbm(p * vec3(16., 30., 16.) + warp * 4.);
        vec3 c = mix(vec3(.44, .61, .69), vec3(.52, .68, .75), step(.5, warp));
        c = mix(c, vec3(.74, .83, .86), smoothstep(.50, .515, cloud));
        c = mix(c, vec3(.90, .94, .95), smoothstep(.58, .595, cloud));
        float rim = pow(1. - max(dot(n, v), 0.), 3.);
        gl_FragColor = vec4(mix(c, vec3(.90, .95, .96), rim * .9), 1.);
      }`,
  }));
  earth.position.set(-4, -76, -22);
  scene.add(earth);

  // ---- camera
  const view = { focus: null, target: new THREE.Vector3(), distance: 0 };
  const VIEW_DIRECTION = new THREE.Vector3(-0.22, 0.34, 1).normalize();
  camera.position.copy(VIEW_DIRECTION).multiplyScalar(20);

  function setFocus(id) {
    view.focus = id;
    onFocusChange(Boolean(id));
  }

  function resize() {
    const { clientWidth: w, clientHeight: h } = canvas.parentElement;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }
  new ResizeObserver(resize).observe(canvas.parentElement);
  resize();

  // states: { componentId: { kind: "suspect" | "fault", text } }
  function setStates(states) {
    for (const [id, c] of Object.entries(components)) {
      c.state = states[id]?.kind ?? "";
      c.text = states[id]?.text ?? NAMES[id];
    }
  }

  let snap = true;
  /** pose: see poseFrom; step: mission seconds since the last frame */
  function render(pose, step, seconds) {
    const { gap, reach } = pose;
    servicer.position.x = -gap;
    servicer.rotation.x = (pose.roll * Math.PI) / 180 * 1.5 * Math.sin(pose.time * 0.4);
    scene.updateMatrixWorld();

    setDonor(0.9 - pose.mass * 0.0125, pose.slosh);
    setReceiver(0.1 + pose.mass * 0.0125, 0);
    rotor.rotation.z -= Math.max(pose.pump - 0.3, 0) * step * 0.35;
    seal.scale.setScalar(1 + 0.03 * clamp(pose.seal, 0, 5) / 5);

    wheel.rotation.z = (pose.valve * Math.PI) / 2;
    plume.visible = pose.thrust > 0.01;
    plume.material.opacity = pose.thrust * 0.75;
    plume.scale.set(1, 0.6 + pose.thrust * 0.4 + 0.05 * Math.sin(pose.time * 20), 1);
    const stowed = new THREE.Vector3(-2.3, 2.75, 0);
    const target = grapple.clone().add(new THREE.Vector3(gap, pose.miss * 0.9 * reach, 0));
    setArm(stowed.lerp(target, reach));

    const flowing = Math.abs(pose.flow) > 0.02 && gap < 0.01;
    drops.visible = flowing;
    if (flowing) {
      flowOffset = (flowOffset + pose.flow * step * 0.11 + 1) % 1;
      for (let i = 0; i < drops.count; i++) {
        drops.setMatrixAt(i, matrix.setPosition(route.getPointAt((i / drops.count + flowOffset) % 1)));
      }
      drops.instanceMatrix.needsUpdate = true;
    }
    const venting = pose.vent > 0.01;
    const amount = venting ? pose.vent : pose.leak;
    spray.visible = amount > 0.01;
    spray.count = Math.ceil(amount * SPRAY);
    for (let i = 0; i < spray.count; i++) {
      const age = (pose.time * 0.35 + i * 0.618) % 1;
      const angle = i * 1.7;
      const r = 0.5 + age * 1.3;
      if (venting) {
        const wide = age * 0.5;
        spray.setMatrixAt(i, matrix.setPosition(-1.25 - gap + Math.cos(angle) * wide, -0.3 - age * 1.2, 0.3 + age * 2.2 + Math.sin(angle) * wide));
        continue;
      }
      spray.setMatrixAt(i, matrix.setPosition(Math.sin(i * 5.1) * age * 0.5, Math.cos(angle) * r, Math.sin(angle) * r));
    }
    spray.instanceMatrix.needsUpdate = true;
    earth.rotation.z = pose.time * 0.0006;

    // Frame both craft, or the focused part.
    const point = new THREE.Vector3();
    let distance = (14.5 + gap * 1.5) * Math.max(1, 1.75 / camera.aspect);
    if (view.focus) {
      components[view.focus].point.getWorldPosition(point);
      distance *= 0.6;
    } else {
      point.set(-0.9 - gap / 2 - pose.thrust * 1.3, 0.35, 0);
      distance *= 1 + pose.thrust * 0.25; // keep the plume in frame
    }
    const rate = snap ? 1 : 1 - Math.exp(-seconds * 5);
    snap = false;
    const offset = camera.position.clone().sub(controls.target);
    controls.target.lerp(point, rate);
    camera.position.copy(controls.target).add(offset.setLength(mix(offset.length(), distance, rate)));
    controls.update();

    const { clientWidth: w, clientHeight: h } = canvas;
    const pulse = 0.5 + 0.5 * Math.sin(performance.now() / 260);
    const taken = []; // screen boxes that labels must avoid: [left, top, right, bottom]
    const labelled = [];
    for (const [id, c] of Object.entries(components)) {
      const kind = c.state || (view.focus === id ? "focus" : "");
      c.material.color.lerp(kind ? new THREE.Color(COLOR[kind]) : c.base, rate);
      c.material.opacity = kind && c.opacity < 1 ? 0.6 : c.opacity;
      c.material.emissive.set(kind ? COLOR[kind] : 0).multiplyScalar(c.state === "fault" && !still.matches ? 0.35 * pulse : 0.15);
      c.label.hidden = !kind;
      if (kind) {
        c.label.className = kind;
        if (c.label.textContent !== c.text) {
          c.label.textContent = c.text;
          c.width = c.label.offsetWidth;
        }
      }
      const p = c.point.getWorldPosition(point).project(camera);
      c.x = (p.x + 1) * w / 2;
      c.y = (1 - p.y) * h / 2;
      if (kind) labelled.push(c);
      if (c.spot) {
        c.spot.classList.toggle("covered", Boolean(kind));
        c.spot.style.transform = `translate(${c.x - 16}px, ${c.y - 16}px)`;
        if (!kind) taken.push([c.x - 14, c.y - 14, c.x + 14, c.y + 14]);
      }
    }
    // Lift each label until it touches no marker and no other label. Its pin stretches to the part.
    for (const c of labelled.sort((a, b) => a.y - b.y || a.x - b.x)) {
      const left = clamp(c.x - c.width / 2, 8, Math.max(w - c.width - 8, 8));
      let top = c.y - 24 - LABEL_HEIGHT;
      let hit;
      while ((hit = taken.find(([l, t, r, b]) => left < r + 6 && left + c.width > l - 6 && top < b + 6 && top + LABEL_HEIGHT > t - 6))) {
        top = hit[1] - 7 - LABEL_HEIGHT;
      }
      taken.push([left, top, left + c.width, top + LABEL_HEIGHT]);
      c.label.style.transform = `translate(${left}px, ${top}px)`;
      c.label.style.setProperty("--pin-x", `${c.x - left}px`);
      c.label.style.setProperty("--pin-length", `${c.y - top - LABEL_HEIGHT}px`);
    }
    renderer.render(scene, camera);
  }

  // A click that is not a drag picks the nearest breakable part under the pointer.
  const ray = new THREE.Raycaster();
  let down = null;
  canvas.addEventListener("pointerdown", (event) => { down = [event.clientX, event.clientY]; });
  canvas.addEventListener("click", (event) => {
    if (!down || Math.hypot(event.clientX - down[0], event.clientY - down[1]) > 5) return;
    const box = canvas.getBoundingClientRect();
    ray.setFromCamera(new THREE.Vector2(
      ((event.clientX - box.left) / box.width) * 2 - 1, 1 - ((event.clientY - box.top) / box.height) * 2), camera);
    const id = ray.intersectObjects(scene.children, true)
      .map((hit) => hit.object.material.userData.id).find((hit) => breakable.includes(hit));
    if (id) onPick(id, new DOMRect(event.clientX, event.clientY, 0, 0));
  });

  return { render, setStates, setFocus };
}

const still = matchMedia("(prefers-reduced-motion: reduce)");
