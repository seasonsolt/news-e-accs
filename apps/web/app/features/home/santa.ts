// Procedural 3D Santa sleigh, two prancing reindeer (with Rudolph's glowing nose), golden stardust wake,
// and parachute gift drops interacting with the 1:4:9 obsidian monolith during the Christmas edition.
// Zero external models or textures; loaded only with field.ts on the front page during Dec 24–27.
import * as THREE from "three";

const TRAIL_COUNT = 56;
const SPARK_COUNT = 36;
const MAX_LANDED_GIFTS = 3;

const STONE_TOP_Y = 7.8;
const STONE_Z = -40;

const linearColor = (hex: number, gain = 1) => new THREE.Color(hex).convertSRGBToLinear().multiplyScalar(gain);

function extrude(shape: THREE.Shape, depth: number, bevel = 0.025, small = false): THREE.ExtrudeGeometry {
  const geom = new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: bevel > 0, bevelThickness: bevel, bevelSize: bevel, bevelSegments: small ? 1 : 2, curveSegments: small ? 5 : 10 });
  geom.translate(0, 0, -depth / 2);
  return geom;
}

/** Graceful leaping reindeer profile facing +X, sculpted with smooth Bezier curves. */
function makeReindeer(rudolph: boolean, small = false): { group: THREE.Group; frontLegs: THREE.Mesh; backLegs: THREE.Mesh; nose?: THREE.Mesh } {
  const group = new THREE.Group();
  const coat = new THREE.MeshBasicMaterial({ color: linearColor(0x5a3420, 0.92) });
  const antlerMat = new THREE.MeshBasicMaterial({ color: linearColor(0xc79e63, 1.05) });
  const collarMat = new THREE.MeshBasicMaterial({ color: linearColor(0xb82929, 1.15) });

  // Torso, neck, head and tail in one clean silhouette.
  const body = new THREE.Shape();
  body.moveTo(-0.52, 0.04);
  body.bezierCurveTo(-0.46, 0.24, -0.14, 0.26, 0.16, 0.22);
  body.bezierCurveTo(0.28, 0.28, 0.36, 0.46, 0.44, 0.56);
  body.bezierCurveTo(0.50, 0.62, 0.64, 0.60, 0.72, 0.52); // snout
  body.bezierCurveTo(0.68, 0.44, 0.54, 0.42, 0.46, 0.36);
  body.bezierCurveTo(0.40, 0.22, 0.34, 0.08, 0.24, -0.02);
  body.bezierCurveTo(0.02, -0.08, -0.26, -0.08, -0.44, -0.02);
  body.bezierCurveTo(-0.56, 0.02, -0.60, 0.12, -0.52, 0.04);
  group.add(new THREE.Mesh(extrude(body, 0.14, 0.02, small), coat));

  // Front legs (pivot at chest).
  const fShape = new THREE.Shape();
  fShape.moveTo(0, 0);
  fShape.lineTo(0.07, 0.02);
  fShape.bezierCurveTo(0.18, -0.14, 0.28, -0.22, 0.36, -0.34);
  fShape.lineTo(0.30, -0.37);
  fShape.bezierCurveTo(0.18, -0.24, 0.08, -0.16, -0.02, -0.02);
  const frontLegs = new THREE.Mesh(extrude(fShape, 0.12, 0.01, small), coat);
  frontLegs.position.set(0.24, 0.04, 0);
  group.add(frontLegs);

  // Back legs (pivot at hip).
  const bShape = new THREE.Shape();
  bShape.moveTo(0, 0);
  bShape.lineTo(-0.07, 0.02);
  bShape.bezierCurveTo(-0.18, -0.16, -0.32, -0.26, -0.42, -0.34);
  bShape.lineTo(-0.36, -0.38);
  bShape.bezierCurveTo(-0.24, -0.28, -0.10, -0.18, 0.02, -0.02);
  const backLegs = new THREE.Mesh(extrude(bShape, 0.12, 0.01, small), coat);
  backLegs.position.set(-0.36, 0.02, 0);
  group.add(backLegs);

  // Branching antlers.
  const ant = new THREE.Shape();
  ant.moveTo(0, 0);
  ant.bezierCurveTo(-0.04, 0.14, -0.08, 0.28, -0.02, 0.40);
  ant.lineTo(0.03, 0.38);
  ant.lineTo(0.01, 0.26);
  ant.lineTo(0.14, 0.34);
  ant.lineTo(0.16, 0.30);
  ant.lineTo(0.03, 0.20);
  ant.lineTo(0.05, 0.02);
  const antlerGeom = extrude(ant, 0.03, 0.005, small);
  for (const z of [-0.045, 0.045]) {
    const a = new THREE.Mesh(antlerGeom, antlerMat);
    a.position.set(0.46, 0.56, z);
    a.rotation.x = z > 0 ? 0.14 : -0.14;
    group.add(a);
  }

  // Festive crimson collar band.
  const collar = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.08, 0.19), collarMat);
  collar.position.set(0.34, 0.24, 0);
  collar.rotation.z = -0.52;
  group.add(collar);

  let nose: THREE.Mesh | undefined;
  if (rudolph) {
    // HDR ruby glow: triggers the post-processing bloom in field.ts for a warm lantern halo.
    nose = new THREE.Mesh(
      new THREE.SphereGeometry(0.075, 10, 10),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(3.4, 0.24, 0.18) }),
    );
    nose.position.set(0.75, 0.52, 0);
    group.add(nose);
  }
  return { group, frontLegs, backLegs, nose };
}

/** Curved Victorian sleigh + Santa with flowing white beard, floppy hat, and waving arm. */
function makeSleighAndSanta(small = false): { group: THREE.Group; arm: THREE.Group; hatTip: THREE.Mesh; lantern: THREE.Mesh } {
  const group = new THREE.Group();
  const red = new THREE.MeshBasicMaterial({ color: linearColor(0x9e1f24, 1.08) });
  const brightRed = new THREE.MeshBasicMaterial({ color: linearColor(0xc4282b, 1.12) });
  const gold = new THREE.MeshBasicMaterial({ color: linearColor(0xdca94a, 1.25) });
  const white = new THREE.MeshBasicMaterial({ color: linearColor(0xf8f3ea, 1.05) });
  const faceMat = new THREE.MeshBasicMaterial({ color: linearColor(0xf0c29e, 1.0) });
  const sackMat = new THREE.MeshBasicMaterial({ color: linearColor(0x6e4a2b, 0.92) });

  // Double curved golden runners.
  const runner = new THREE.Shape();
  runner.moveTo(-0.92, -0.34);
  runner.lineTo(0.84, -0.34);
  runner.bezierCurveTo(1.06, -0.34, 1.18, -0.18, 1.08, -0.02);
  runner.bezierCurveTo(1.02, 0.06, 0.92, 0.04, 0.94, -0.04);
  runner.bezierCurveTo(1.02, -0.12, 0.94, -0.26, 0.80, -0.26);
  runner.lineTo(-0.92, -0.26);
  const runnerGeom = extrude(runner, 0.04, 0.008, small);
  for (const z of [-0.26, 0.26]) {
    const r = new THREE.Mesh(runnerGeom, gold);
    r.position.z = z;
    group.add(r);
  }
  // Struts connecting hull to runners.
  for (const x of [-0.55, 0.42]) {
    for (const z of [-0.26, 0.26]) {
      const strut = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.24, 0.04), gold);
      strut.position.set(x, -0.16, z);
      group.add(strut);
    }
  }

  // Sleigh hull.
  const hull = new THREE.Shape();
  hull.moveTo(-0.88, 0.56);
  hull.bezierCurveTo(-0.94, 0.16, -0.78, -0.08, -0.52, -0.08);
  hull.lineTo(0.62, -0.08);
  hull.bezierCurveTo(0.86, -0.08, 0.96, 0.18, 0.84, 0.36);
  hull.bezierCurveTo(0.76, 0.24, 0.64, 0.18, 0.38, 0.18);
  hull.lineTo(-0.34, 0.18);
  hull.bezierCurveTo(-0.56, 0.20, -0.66, 0.42, -0.78, 0.58);
  group.add(new THREE.Mesh(extrude(hull, 0.52, 0.03, small), red));

  // Golden top trim strip along the bow.
  const trim = new THREE.Mesh(new THREE.BoxGeometry(1.16, 0.05, 0.56), gold);
  trim.position.set(0.02, 0.18, 0);
  group.add(trim);

  // Bulging gift sack in the back.
  const sack = new THREE.Mesh(new THREE.SphereGeometry(0.34, 12, 10), sackMat);
  sack.scale.set(0.95, 1.15, 0.88);
  sack.position.set(-0.48, 0.42, 0);
  group.add(sack);

  // Santa seated upright at x = 0.08.
  const santa = new THREE.Group();
  santa.position.set(0.10, 0.24, 0);
  const torso = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.27, 0.52, 10), brightRed);
  torso.position.y = 0.24;
  santa.add(torso);
  const furCollar = new THREE.Mesh(new THREE.TorusGeometry(0.18, 0.045, 8, 14), white);
  furCollar.rotation.x = Math.PI / 2;
  furCollar.position.y = 0.48;
  santa.add(furCollar);
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.155, 10, 10), faceMat);
  head.position.set(0.02, 0.61, 0);
  santa.add(head);
  const beard = new THREE.Mesh(new THREE.ConeGeometry(0.13, 0.26, 8), white);
  beard.rotation.x = Math.PI;
  beard.rotation.z = -0.35;
  beard.position.set(0.11, 0.48, 0);
  santa.add(beard);
  const hatBrim = new THREE.Mesh(new THREE.TorusGeometry(0.14, 0.042, 8, 14), white);
  hatBrim.rotation.x = Math.PI / 2;
  hatBrim.position.set(0.01, 0.72, 0);
  santa.add(hatBrim);
  const hatCone = new THREE.Mesh(new THREE.ConeGeometry(0.135, 0.36, 9), brightRed);
  hatCone.position.set(-0.07, 0.86, 0);
  hatCone.rotation.z = 0.55;
  santa.add(hatCone);
  const hatTip = new THREE.Mesh(new THREE.SphereGeometry(0.055, 8, 8), white);
  hatTip.position.set(-0.22, 0.98, 0);
  santa.add(hatTip);

  // Articulated waving arm!
  const arm = new THREE.Group();
  arm.position.set(0.08, 0.42, 0.20);
  const sleeve = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.065, 0.36, 8), brightRed);
  sleeve.position.y = 0.16;
  arm.add(sleeve);
  const cuff = new THREE.Mesh(new THREE.CylinderGeometry(0.068, 0.068, 0.06, 8), white);
  cuff.position.y = 0.33;
  arm.add(cuff);
  const mitten = new THREE.Mesh(new THREE.SphereGeometry(0.062, 8, 8), white);
  mitten.position.y = 0.39;
  arm.add(mitten);
  santa.add(arm);
  group.add(santa);

  // Warm glowing bow lantern (HDR gold glow).
  const lantern = new THREE.Mesh(
    new THREE.SphereGeometry(0.075, 10, 10),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(2.4, 1.55, 0.45) }),
  );
  lantern.position.set(0.88, 0.36, 0);
  group.add(lantern);

  return { group, arm, hatTip, lantern };
}

/** Wrapped crimson-and-gold gift box with an optional glowing cream parachute canopy. */
function makeGift(withChute: boolean): { group: THREE.Group; chute?: THREE.Group } {
  const group = new THREE.Group();
  const box = new THREE.Mesh(
    new THREE.BoxGeometry(0.76, 0.68, 0.76),
    new THREE.MeshBasicMaterial({ color: linearColor(0xb82428, 1.12) }),
  );
  group.add(box);
  const ribMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(1.9, 1.35, 0.42) });
  group.add(new THREE.Mesh(new THREE.BoxGeometry(0.80, 0.72, 0.14), ribMat));
  group.add(new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.72, 0.80), ribMat));
  // Bow loops on top.
  for (const s of [-1, 1]) {
    const bow = new THREE.Mesh(new THREE.TorusGeometry(0.12, 0.032, 6, 10), ribMat);
    bow.position.set(s * 0.11, 0.42, 0);
    bow.rotation.y = s * 0.35;
    group.add(bow);
  }

  let chute: THREE.Group | undefined;
  if (withChute) {
    chute = new THREE.Group();
    const canopy = new THREE.Mesh(
      new THREE.SphereGeometry(0.95, 14, 8, 0, Math.PI * 2, 0, Math.PI * 0.46),
      new THREE.MeshBasicMaterial({ color: linearColor(0xf7efe0, 1.18), side: THREE.DoubleSide }),
    );
    canopy.position.y = 1.15;
    chute.add(canopy);
    const lineMat = new THREE.LineBasicMaterial({ color: linearColor(0xe6be68, 1.1), transparent: true, opacity: 0.75 });
    for (const [cx, cz] of [[-0.72, -0.45], [0.72, -0.45], [-0.72, 0.45], [0.72, 0.45]]) {
      const geo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 0.34, 0), new THREE.Vector3(cx, 1.25, cz)]);
      chute.add(new THREE.Line(geo, lineMat));
    }
    group.add(chute);
  }
  return { group, chute };
}

export interface SantaController {
  /** Called on monolith click or "Call Santa" button: triggers golden monolith pulse, flyby, and gift drop. */
  greet(): void;
  /** Advance simulation and update sleigh light & monolith pulse uniforms. */
  update(time: number, dt: number, still: boolean, sleighLight: THREE.Vector4): number;
  dispose(): void;
}

export function createSanta(scene: THREE.Scene, small = false): SantaController {
  const rig = new THREE.Group();
  const sleigh = makeSleighAndSanta(small);
  sleigh.group.position.set(-1.35, 0, 0);
  rig.add(sleigh.group);

  const deerBack = makeReindeer(false, small);
  deerBack.group.position.set(0.75, 0.08, 0.16);
  rig.add(deerBack.group);

  const deerLead = makeReindeer(true, small);
  deerLead.group.position.set(2.25, 0.22, -0.14);
  rig.add(deerLead.group);

  // Slender golden reins linking Santa's hands to both reindeer.
  const reinMat = new THREE.LineBasicMaterial({ color: linearColor(0xe8be62, 1.1), transparent: true, opacity: 0.75 });
  const reinPts = [
    new THREE.Vector3(-0.95, 0.56, 0.12),
    new THREE.Vector3(0.05, 0.34, 0.15),
    new THREE.Vector3(1.08, 0.38, 0.12),
    new THREE.Vector3(2.60, 0.52, -0.10),
  ];
  rig.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(reinPts), reinMat));
  rig.scale.setScalar(small ? 0.85 : 1.24);
  scene.add(rig);

  // Golden stardust wake behind the sleigh.
  const trailPos = new Float32Array(TRAIL_COUNT * 3);
  const trailAge = new Float32Array(TRAIL_COUNT).fill(99);
  const trailGeo = new THREE.BufferGeometry();
  trailGeo.setAttribute("position", new THREE.BufferAttribute(trailPos, 3));
  trailGeo.setAttribute("aAge", new THREE.BufferAttribute(trailAge, 1));
  const trailMat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    vertexShader: `attribute float aAge; varying float vA; void main(){
      vA=max(0.,1.-aAge/2.2); vec4 mv=modelViewMatrix*vec4(position,1.);
      gl_Position=projectionMatrix*mv; gl_PointSize=clamp(170./max(-mv.z,1.)*vA,1.5,9.);
    }`,
    fragmentShader: `varying float vA; void main(){
      float r=length(gl_PointCoord-.5); float a=vA*(1.-smoothstep(.08,.5,r));
      gl_FragColor=vec4(1.4,1.02,.46,a*.85);
    }`,
  });
  const trailPts = new THREE.Points(trailGeo, trailMat);
  trailPts.frustumCulled = false;
  scene.add(trailPts);

  // Golden landing spark burst when a gift touches down by the monolith.
  const sparkPos = new Float32Array(SPARK_COUNT * 3);
  const sparkVel = Array.from({ length: SPARK_COUNT }, () => new THREE.Vector3());
  const sparkGeo = new THREE.BufferGeometry();
  sparkGeo.setAttribute("position", new THREE.BufferAttribute(sparkPos, 3));
  let sparkLife = 0;
  const sparkMat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    uniforms: { uLife: { value: 0 } },
    vertexShader: `uniform float uLife; void main(){
      vec4 mv=modelViewMatrix*vec4(position,1.);
      gl_Position=projectionMatrix*mv; gl_PointSize=clamp(220./max(-mv.z,1.)*uLife,1.5,11.);
    }`,
    fragmentShader: `uniform float uLife; void main(){
      float r=length(gl_PointCoord-.5); float a=uLife*(1.-smoothstep(.06,.5,r));
      gl_FragColor=vec4(1.8,1.25,.5,a);
    }`,
  });
  const sparks = new THREE.Points(sparkGeo, sparkMat);
  sparks.frustumCulled = false;
  scene.add(sparks);

  // Active falling parachute gift + up to 3 landed gifts nestled beside the monolith.
  const drop = makeGift(true);
  drop.group.visible = false;
  scene.add(drop.group);
  const landed: THREE.Group[] = [];
  const landedSlots: Array<[number, number, number]> = [
    [-2.55, 0.36, -37.2],
    [2.55, 0.36, -37.6],
    [-1.45, 0.36, -36.0],
  ];

  // State machine: calm ambient orbit over the monolith + interactive flyby & gift delivery on greet().
  let visitT = -1; // >= 0 while an active greeted flyby is running
  let dropT = -1;  // >= 0 while a parachute gift is descending
  let pulse = 0;   // 0..1 golden light wave sweeping up the monolith
  let dropSlot = 0;
  let spawnTimer = 0;
  let trailSlot = 0;
  let clockOffset = 0;

  const worldPos = new THREE.Vector3();
  const prevPos = new THREE.Vector3(-4, 9.8, -37);
  const nextPos = new THREE.Vector3();

  const triggerSparks = (origin: THREE.Vector3) => {
    sparkLife = 1;
    for (let i = 0; i < SPARK_COUNT; i++) {
      sparkPos[i * 3] = origin.x;
      sparkPos[i * 3 + 1] = origin.y + 0.35;
      sparkPos[i * 3 + 2] = origin.z;
      const a = (i / SPARK_COUNT) * Math.PI * 2 + Math.random() * 0.4;
      const spd = 1.4 + Math.random() * 2.2;
      sparkVel[i]!.set(Math.cos(a) * spd, 1.8 + Math.random() * 2.4, Math.sin(a) * spd);
    }
    sparkGeo.attributes.position!.needsUpdate = true;
  };

  const ambientPath = (t: number, out: THREE.Vector3) => {
    // Graceful arc centered around the monolith's sky theatre so Santa never crosses the hero copy on desktop or phones.
    const phase = (t + clockOffset) * 0.38 + 0.45;
    const x = (small ? -0.2 : 2.2) + Math.sin(phase) * (small ? 4.0 : 6.2);
    const z = STONE_Z + 2.4 + Math.cos(phase) * 4.6;
    const baseH = small ? STONE_TOP_Y - 0.55 : STONE_TOP_Y + 1.85;
    const y = baseH + Math.sin(phase * 2) * (small ? 0.22 : 0.75) + Math.max(0, -Math.cos(phase)) * (small ? 0.32 : 1.15);
    return out.set(x, y, z);
  };

  const visitPath = (vt: number, out: THREE.Vector3) => {
    // Sweeps in from the right, dips close over the monolith crown to drop the gift, then banks gently back behind it.
    const u = Math.min(1, vt / 3.8);
    const s = u * u * (3 - 2 * u);
    const x = small
      ? THREE.MathUtils.lerp(6.0, -4.8, s)
      : THREE.MathUtils.lerp(11.0, -3.6, s);
    const arch = Math.sin(s * Math.PI);
    const y = small
      ? STONE_TOP_Y + 0.35 - arch * 0.45 + Math.sin(vt * 2.2) * 0.08
      : STONE_TOP_Y + 2.85 - arch * 1.65 + Math.sin(vt * 2.2) * 0.14;
    const z = STONE_Z + 3.4 - arch * 1.0 - s * s * 4.5;
    return out.set(x, y, z);
  };

  return {
    greet() {
      pulse = 0.001;
      visitT = 0;
      dropT = -1;
      drop.group.visible = false;
    },
    update(time, dt, still, sleighLight) {
      const safeDt = Math.min(0.05, Math.max(0, dt));

      // Monolith golden pulse (sweeps up over 1.7s).
      if (pulse > 0) {
        pulse += safeDt / 1.7;
        if (pulse >= 1) pulse = 0;
      }

      if (still) {
        // Reduced motion: poised serenely right beside the monolith's crown, clear of hero text.
        rig.position.set(small ? -1.4 : 2.1, STONE_TOP_Y + (small ? -0.35 : 1.75), STONE_Z + 3.0);
        rig.rotation.set(0, small ? -0.15 : Math.PI - 0.18, 0.06);
        sleigh.arm.rotation.z = -0.35;
        rig.updateMatrixWorld();
        sleighLight.set(rig.position.x, rig.position.y + 0.3, rig.position.z, 0.85);
        return pulse;
      }

      // Compute sleigh world position & facing tangent.
      prevPos.copy(rig.position);
      if (visitT >= 0) {
        visitT += safeDt;
        visitPath(visitT, nextPos);
        if (dropT < 0 && visitT >= 1.55) {
          dropT = 0;
          drop.group.visible = true;
          drop.group.position.set(nextPos.x * 0.4, nextPos.y - 0.5, STONE_Z + 2.6);
        }
        if (visitT >= 3.8) {
          visitT = -1;
          clockOffset = ((Math.PI * 1.5 - 0.35) / 0.36) - time;
        }
      } else {
        ambientPath(time, nextPos);
      }

      rig.position.copy(nextPos);
      const dx = nextPos.x - prevPos.x;
      const dy = nextPos.y - prevPos.y;
      const dz = nextPos.z - prevPos.z;
      if (dx * dx + dz * dz > 1e-6) {
        rig.rotation.y = Math.atan2(-dz, dx);
        rig.rotation.z = THREE.MathUtils.clamp(dy / Math.max(0.05, Math.hypot(dx, dz)) * 0.45, -0.25, 0.25);
      }

      // Animated reindeer galloping + Santa waving enthusiastically near the monolith!
      const gallop = Math.sin(time * 8.5);
      const gallop2 = Math.sin(time * 8.5 + 0.85);
      deerLead.frontLegs.rotation.z = gallop * 0.42;
      deerLead.backLegs.rotation.z = -gallop * 0.42;
      deerLead.group.position.y = 0.22 + Math.sin(time * 8.5 - 0.4) * 0.08;
      deerBack.frontLegs.rotation.z = gallop2 * 0.42;
      deerBack.backLegs.rotation.z = -gallop2 * 0.42;
      deerBack.group.position.y = 0.08 + Math.sin(time * 8.5 + 0.45) * 0.08;

      const nearStone = Math.hypot(rig.position.x, rig.position.z - STONE_Z) < 6.5;
      const waveAmp = visitT >= 0 || nearStone ? 0.52 : 0.14;
      sleigh.arm.rotation.z = -0.35 + Math.sin(time * 9.5) * waveAmp;
      sleigh.hatTip.position.y = 0.98 + Math.sin(time * 6.0) * 0.04;

      // Spawn golden stardust wake behind the sleigh runners.
      spawnTimer += safeDt;
      if (spawnTimer >= 0.045) {
        spawnTimer = 0;
        worldPos.set(-1.9, -0.2, 0).applyMatrix4(rig.matrixWorld);
        trailPos[trailSlot * 3] = worldPos.x + (Math.random() - 0.5) * 0.25;
        trailPos[trailSlot * 3 + 1] = worldPos.y + (Math.random() - 0.5) * 0.22;
        trailPos[trailSlot * 3 + 2] = worldPos.z + (Math.random() - 0.5) * 0.25;
        trailAge[trailSlot] = 0;
        trailSlot = (trailSlot + 1) % TRAIL_COUNT;
      }
      for (let i = 0; i < TRAIL_COUNT; i++) {
        if (trailAge[i]! < 3) {
          trailAge[i]! += safeDt;
          trailPos[i * 3 + 1]! -= safeDt * 0.22;
        }
      }
      trailGeo.attributes.position!.needsUpdate = true;
      trailGeo.attributes.aAge!.needsUpdate = true;

      // Parachute gift descent & landing beside the monolith.
      if (dropT >= 0) {
        dropT += safeDt;
        const duration = 2.6;
        const p = Math.min(1, dropT / duration);
        const [tx, ty, tz] = landedSlots[dropSlot % landedSlots.length]!;
        drop.group.position.set(
          THREE.MathUtils.lerp(0, tx, p) + Math.sin(dropT * 4.2) * 0.28 * (1 - p),
          THREE.MathUtils.lerp(STONE_TOP_Y + 1.1, ty, p * p * (3 - 2 * p)),
          THREE.MathUtils.lerp(STONE_Z + 2.8, tz, p),
        );
        drop.group.rotation.z = Math.sin(dropT * 4.2) * 0.22 * (1 - p);
        drop.group.rotation.y = dropT * 0.7;
        if (p >= 1) {
          dropT = -1;
          drop.group.visible = false;
          // Leave a wrapped gift nestled beside the monolith (up to 3).
          const idx = dropSlot % MAX_LANDED_GIFTS;
          if (!landed[idx]) {
            const gift = makeGift(false).group;
            gift.position.set(tx, ty, tz);
            gift.rotation.y = 0.42 + idx * 0.6;
            scene.add(gift);
            landed[idx] = gift;
          }
          triggerSparks(new THREE.Vector3(tx, ty, tz));
          dropSlot++;
        }
      }

      // Sparkle burst physics.
      if (sparkLife > 0) {
        sparkLife = Math.max(0, sparkLife - safeDt * 0.85);
        for (let i = 0; i < SPARK_COUNT; i++) {
          sparkVel[i]!.y -= 4.2 * safeDt;
          sparkPos[i * 3]! += sparkVel[i]!.x * safeDt;
          sparkPos[i * 3 + 1]! += sparkVel[i]!.y * safeDt;
          sparkPos[i * 3 + 2]! += sparkVel[i]!.z * safeDt;
        }
        sparkGeo.attributes.position!.needsUpdate = true;
      }
      sparkMat.uniforms.uLife!.value = sparkLife;

      // Feed Rudolph's / lantern's world light into the obsidian monolith shader.
      const dist = Math.hypot(rig.position.x, rig.position.y - STONE_TOP_Y * 0.6, rig.position.z - STONE_Z);
      const glow = Math.max(0, 1 - dist / 14);
      sleighLight.set(rig.position.x, rig.position.y, rig.position.z, glow);
      return pulse;
    },
    dispose() {
      for (const obj of [rig, trailPts, sparks, drop.group, ...landed]) {
        scene.remove(obj);
        obj.traverse((child) => {
          const m = child as THREE.Mesh | THREE.Points | THREE.Line;
          m.geometry?.dispose();
          if (Array.isArray(m.material)) m.material.forEach((mat) => mat.dispose());
          else m.material?.dispose();
        });
      }
    },
  };
}
