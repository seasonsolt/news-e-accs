// The front page's field: wheat, a 1:4:9 stone and a sky, all generated here (no model or texture is
// downloaded). Loaded with three.js on demand by walk.ts, never in the page's own bundle. It only draws the
// frame it is given; walk.ts owns the clock, the scroll and the pointer.
import * as THREE from "three";
import { LIGHTS, lightsAt, type Light } from "../sky/sky.ts";
import { createSanta, type SantaController } from "./santa.ts";

const STONE = { w: 3.6, h: 8.1, d: 0.9, yaw: 0.42, x: 0, z: -40 };

const COLORS = [["top", "uTop"], ["mid", "uMid"], ["hor", "uHor"], ["glow", "uGlow"], ["amb", "uAmb"], ["wheat", "uWheat"], ["cloud", "uCloud"]] as const;
const TRAIL = 14;

const COMMON = /* glsl */`
uniform float uT, uWind, uStars, uSunI, uMoonI, uStill, uSnow, uPulse;
uniform vec4 uSleigh;
uniform vec3 uSun, uKey, uKeyC, uTop, uMid, uHor, uGlow, uAmb, uWheat, uCloud, uCam, uMoon;
uniform vec4 uTrail[${TRAIL}];
const vec3 SP = vec3(${STONE.x.toFixed(1)}, 0., ${STONE.z.toFixed(1)});
const vec3 SH = vec3(${(STONE.w / 2).toFixed(3)}, ${(STONE.h / 2).toFixed(3)}, ${(STONE.d / 2).toFixed(3)});
const vec2 SR = vec2(${Math.cos(STONE.yaw).toFixed(5)}, ${Math.sin(STONE.yaw).toFixed(5)});
float land(vec2 p){
  float far = smoothstep(4., 60., abs(p.x)) ;
  return .16*sin(p.x*.21+p.y*.13)+.12*sin(p.y*.31-p.x*.07)+ far*(1.9*sin(p.x*.035+1.1)*cos(p.y*.028)+.8*sin(p.y*.05+p.x*.02))
    + 1.5*smoothstep(-70.,-190.,p.y)*sin(p.x*.018+.7);
}
float h21(vec2 p){ p=fract(p*vec2(123.34,456.21)); p+=dot(p,p+45.32); return fract(p.x*p.y); }
float vn(vec2 p){ vec2 i=floor(p),f=fract(p); f=f*f*(3.-2.*f); return mix(mix(h21(i),h21(i+vec2(1,0)),f.x),mix(h21(i+vec2(0,1)),h21(i+vec2(1,1)),f.x),f.y); }
// Gusts: one wave front after another crossing the field.
float gust(vec2 p){
  vec2 q=vec2(dot(p,vec2(.93,.36)),dot(p,vec2(-.36,.93)));
  float a=vn(vec2(q.x*.085-uT*.62,q.y*.045+uT*.05)), b=vn(vec2(q.x*.23-uT*1.25,q.y*.12));
  return smoothstep(.28,.85,a)*.8+b*.28;
}
// 0 where the stone stands between a point and the light.
float lit(vec3 p, vec3 l){
  vec3 o=p-SP-vec3(0.,SH.y-.3,0.);
  o.xz=vec2(SR.x*o.x-SR.y*o.z, SR.y*o.x+SR.x*o.z); vec3 r=l; r.xz=vec2(SR.x*l.x-SR.y*l.z, SR.y*l.x+SR.x*l.z);
  vec3 m=1./(r+vec3(1e-5)), n=m*o, k=abs(m)*SH, a=-n-k, b=-n+k;
  float tn=max(max(a.x,a.y),a.z), tf=min(min(b.x,b.y),b.z);
  return (tn>tf||tf<0.)?1.:0.;
}
vec3 skyBase(vec3 d){
  float u=max(d.y,0.);
  vec3 c=mix(uHor,uMid,smoothstep(0.,.17,u)); c=mix(c,uTop,smoothstep(.1,.62,u));
  float g=max(dot(d,normalize(vec3(uSun.x,max(uSun.y,-.02),uSun.z))),0.);
  float low=exp(-u*7.);
  c+=uGlow*(pow(g,7.)*.42*low+pow(g,60.)*.35)*(.35+.65*uSunI);
  c+=vec3(1.,.86,.62)*pow(g,900.)*1.1*uSunI*smoothstep(-.02,.02,uSun.y);
  float m=max(dot(d,uMoon),0.);
  c+=vec3(.55,.72,.9)*(pow(m,14.)*.03+pow(m,220.)*.16)*uMoonI;
  return c;
}`;

type Vec = [number, number, number];

/** One stalk (four thin ones at the farthest level), with leaves, grains and awns as the distance allows. */
function wheatGeometry(level: 0 | 1 | 2): THREE.InstancedBufferGeometry {
  const positions: number[] = [], normals: number[] = [], kinds: number[] = [];
  // kind: 0 stalk, 1 leaf, 2 grain, 3 awn.
  const tri = (a: Vec, b: Vec, c: Vec, n: Vec, kind: number) => {
    for (const p of [a, b, c]) { positions.push(...p); normals.push(...n); kinds.push(kind); }
  };
  const quad = (a: Vec, b: Vec, c: Vec, d: Vec, n: Vec, kind: number) => { tri(a, b, c, n, kind); tri(a, c, d, n, kind); };
  let seed = 7;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const far = level === 2;
  for (let s = 0; s < (far ? 4 : 1); s++) {
    const ox = far ? (random() - 0.5) * 0.5 : 0, oz = far ? (random() - 0.5) * 0.5 : 0, height = far ? 0.82 + random() * 0.3 : 1;
    const at = (t: number): Vec => [ox + 0.05 * t * t, t * 0.84 * height, oz];
    const w = [0.0032, 0.0055, 0.011][level]!, segments = [6, 3, 1][level]!;
    for (let i = 0; i < segments; i++) {
      const a = at(i / segments), b = at((i + 1) / segments);
      quad([a[0], a[1], a[2] - w], [a[0], a[1], a[2] + w], [b[0], b[1], b[2] + w], [b[0], b[1], b[2] - w], [1, 0, 0], 0);
      quad([a[0] - w, a[1], a[2]], [a[0] + w, a[1], a[2]], [b[0] + w, b[1], b[2]], [b[0] - w, b[1], b[2]], [0, 0, 1], 0);
    }
    for (let l = 0; l < [3, 1, 0][level]!; l++) {
      const angle = l * 2.3 + 0.6, y0 = 0.28 + l * 0.17, length = 0.24, n = level ? 2 : 5, dx = Math.cos(angle), dz = Math.sin(angle), width = level ? 0.012 : 0.0085;
      const point = (u: number): Vec => [ox + dx * length * u, y0 + 0.17 * u - 0.27 * u * u * (l === 2 ? 0.5 : 1), oz + dz * length * u];
      const wide = (u: number) => width * Math.sin(Math.PI * Math.min(1, 0.16 + u * 0.84));
      for (let i = 0; i < n; i++) {
        const u = i / n, v = (i + 1) / n, a = point(u), b = point(v), x = wide(u), y = wide(v);
        quad([a[0] - dz * x, a[1], a[2] + dx * x], [a[0] + dz * x, a[1], a[2] - dx * x], [b[0] + dz * y, b[1], b[2] - dx * y], [b[0] - dz * y, b[1], b[2] + dx * y], [-dx * 0.4, 0.9, -dz * 0.4], 1);
      }
    }
    // The ear hangs a little; up close it is grain by grain.
    const ear = (t: number): Vec => { const b = at(1); return [b[0] + 0.05 * t + 0.05 * t * t, b[1] + (0.165 * t - 0.025 * t * t) * height, b[2]]; };
    if (level === 0) {
      for (let i = 0; i < 9; i++) for (let j = 0; j < 3; j++) {
        const t = (i + j * 0.33) / 9, c = ear(t), a = j * 2.094 + i * 0.5, taper = 0.6 + 0.5 * Math.sin((0.12 + t * 0.8) * Math.PI), dx = Math.cos(a), dz = Math.sin(a), r = 0.0088 * taper, l = 0.02 * taper;
        const o: Vec = [c[0] + dx * r * 0.95, c[1], c[2] + dz * r * 0.95];
        const m = Math.hypot(dx * 0.32 + 0.22, 1, dz * 0.32), up: Vec = [(dx * 0.32 + 0.22) / m, 1 / m, (dz * 0.32) / m];
        const along = (k: number): Vec => [o[0] + up[0] * k, o[1] + up[1] * k, o[2] + up[2] * k];
        const bottom = along(-l * 0.8), top = along(l);
        const ring = [0, 1, 2, 3].map((k): Vec => { const f = k * Math.PI / 2 + a; return [o[0] + Math.cos(f) * r, o[1], o[2] + Math.sin(f) * r]; });
        for (let k = 0; k < 4; k++) {
          const p = ring[k]!, q = ring[(k + 1) % 4]!, f = (k + 0.5) * Math.PI / 2 + a, n: Vec = [Math.cos(f), 0.25, Math.sin(f)];
          tri(bottom, q, p, n, 2); tri(p, q, top, n, 2);
        }
        const awn = 0.05 + 0.03 * (1 - t) + random() * 0.015, g = 0.0011;
        const tip: Vec = [top[0] + (up[0] + dx * 0.2) * awn, top[1] + up[1] * awn, top[2] + (up[2] + dz * 0.2) * awn];
        tri([top[0] - dz * g, top[1], top[2] + dx * g], [top[0] + dz * g, top[1], top[2] - dx * g], tip, [dx, 0.3, dz], 3);
        tri([top[0] - dx * g, top[1], top[2] - dz * g], [top[0] + dx * g, top[1], top[2] + dz * g], tip, [-dz, 0.3, dx], 3);
      }
    } else {
      const r = level === 1 ? 0.0125 : 0.02, a = ear(0), b = ear(0.45), c = ear(1.05);
      quad(a, [b[0] + r, b[1], b[2]], c, [b[0] - r, b[1], b[2]], [0, 0.2, 1], 2);
      quad(a, [b[0], b[1], b[2] + r], c, [b[0], b[1], b[2] - r], [1, 0.2, 0], 2);
      const awns = level === 1 ? 5 : 1, g = level === 1 ? 0.0013 : 0.003;
      for (let i = 0; i < awns; i++) {
        const f = i * 2.4, q = ear(0.35 + 0.6 * i / awns);
        tri([q[0] - g, q[1], q[2]], [q[0] + g, q[1], q[2]], [q[0] + Math.cos(f) * 0.035 + 0.02, q[1] + 0.085, q[2] + Math.sin(f) * 0.035], [Math.cos(f), 0.3, Math.sin(f)], 3);
      }
    }
  }
  const geometry = new THREE.InstancedBufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute("normal", new THREE.Float32BufferAttribute(normals, 3));
  geometry.setAttribute("kind", new THREE.Float32BufferAttribute(kinds, 1));
  return geometry;
}

export interface FieldFrame {
  /** The sky's time in Beijing hours. */
  hours: number;
  /** How far into the field, 0 to 1, and how close to the stone at the end, 0 to 1. */
  depth: number;
  arrival: number;
  /** Seconds, for the wind. */
  time: number;
  wind: number;
  lean: readonly [number, number];
  bob: number;
}

export interface Field {
  resize(): void;
  /** Draw at a fraction of the current resolution, on a device that cannot keep up. */
  soften(factor: number): void;
  /** Where the pointer has been: x and z on the ground, strength, age in seconds. */
  trail: THREE.Vector4[];
  /** The spot of the field under a point of the screen (-1 to 1), or null for the sky. */
  pick(x: number, y: number): [number, number] | null;
  /** Whether a screen point (-1 to 1) hits the 1:4:9 obsidian monolith. */
  hitStone(x: number, y: number): boolean;
  /** Trigger Santa's close flyby, monolith golden resonance pulse, and parachute gift drop. */
  greetSanta(): void;
  render(frame: FieldFrame): void;
  dispose(): void;
}

const SOFTWARE_RENDERER = /swiftshader|llvmpipe|softpipe|lavapipe|basic render driver|software/i;

/** Throws where WebGL is missing or would be drawn by the processor. */
export function createField(canvas: HTMLCanvasElement, { small, still, snow = false }: { small: boolean; still: boolean; snow?: boolean }): Field {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: "high-performance", failIfMajorPerformanceCaveat: true });
  // Chromium's ANGLE/Vulkan SwiftShader can still pass failIfMajorPerformanceCaveat on headless/CPU hosts,
  // blocking the main thread for seconds per frame and stalling link clicks; fall back to the painted sky.
  const gl = renderer.getContext();
  const debugInfo = gl.getExtension("WEBGL_debug_renderer_info");
  const gpu = String((debugInfo ? gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL) : "") || gl.getParameter(gl.RENDERER) || "");
  if (SOFTWARE_RENDERER.test(gpu)) {
    renderer.dispose();
    throw new Error(`software renderer: ${gpu}`);
  }
  renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(35, 1, .12, 900);
  const u = {
    uT: { value: 20 }, uWind: { value: .4 }, uStars: { value: 0 }, uSunI: { value: 1 }, uMoonI: { value: 0 }, uStill: { value: still ? 1 : 0 }, uSnow: { value: snow ? 1 : 0 }, uPulse: { value: 0 },
    uSleigh: { value: new THREE.Vector4(0, 10, -40, 0) },
    uSun: { value: new THREE.Vector3() }, uMoon: { value: new THREE.Vector3() }, uKey: { value: new THREE.Vector3() }, uKeyC: { value: new THREE.Color() }, uCam: { value: camera.position },
    uTop: { value: new THREE.Color() }, uMid: { value: new THREE.Color() }, uHor: { value: new THREE.Color() }, uGlow: { value: new THREE.Color() }, uAmb: { value: new THREE.Color() }, uWheat: { value: new THREE.Color() }, uCloud: { value: new THREE.Color() },
    uTrail: { value: Array.from({ length: TRAIL }, () => new THREE.Vector4(0, 0, 0, 0)) },
  };
  const shader = (o: THREE.ShaderMaterialParameters) => new THREE.ShaderMaterial({ side: THREE.DoubleSide, ...o, uniforms: { ...u, ...(o.uniforms || {}) } });

  // The sky.
  const sky = new THREE.Mesh(new THREE.SphereGeometry(600, small ? 24 : 48, small ? 16 : 24), shader({
    side: THREE.BackSide, depthWrite: false,
    vertexShader: `varying vec3 vD; void main(){ vD=position; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }`,
    fragmentShader: COMMON + `varying vec3 vD;
    float fbm(vec2 p){ float a=.5,s=0.; for(int i=0;i<5;i++){ s+=a*vn(p); p=mat2(1.6,1.2,-1.2,1.6)*p+3.1; a*=.5; } return s; }
    void main(){
      vec3 d=normalize(vD); vec3 c=skyBase(d); float up=max(d.y,0.);
      // High cirrus, drawn out by the wind and brighter towards the sun.
      vec2 q=d.xz/(up+.1); vec2 w=q*vec2(.32,.9)+vec2(uT*.006,0.); w+=1.3*vec2(vn(q*.4+2.),vn(q*.4+9.));
      float f=fbm(w*1.15); float cl=smoothstep(.46,.86,f)*smoothstep(.015,.16,up)*(1.-smoothstep(.5,.95,up));
      float g=max(dot(d,normalize(vec3(uSun.x,max(uSun.y,0.),uSun.z))),0.);
      vec3 cc=uCloud*(.92+.25*f)+uGlow*pow(g,9.)*.42*uSunI; c=mix(c,cc,cl*.62);
      // Stars.
      float night=uStars*smoothstep(.02,.3,up);
      if(night>.01){
        vec3 band=normalize(vec3(.55,.5,.67)); float r=exp(-pow(dot(d,band)*3.6,2.)); float dust=fbm(d.xy*5.+d.z*3.);
        c+=vec3(.17,.2,.3)*r*smoothstep(.25,.8,dust)*night*.62*(1.-cl);
        for(int k=0;k<2;k++){ float s=k==0?170.:320.; vec3 e=d*s, i=floor(e); float h=fract(sin(dot(i,vec3(127.1,311.7,74.7)))*43758.5453);
          float lim=(k==0?.9975:.9945)-r*.004; vec3 o=.5+.3*(vec3(fract(h*913.),fract(h*517.),fract(h*271.))-.5);
          float p=1.-smoothstep(.0,k==0?.2:.3,length(fract(e)-o)); float tw=.75+.25*sin(uT*1.7+h*900.);
          c+=mix(vec3(.62,.78,1.),vec3(1.,.86,.66),fract(h*77.))*step(lim,h)*p*tw*night*(k==0?1.5:.6)*(1.-cl*.8); }
      }
      // The moon (with a crisp 4-point celestial star glint during Christmas night).
      float m=dot(d,uMoon); float disc=smoothstep(.99990,.99993,m);
      vec3 mc=vec3(.93,.95,.92)*(.78+.3*vn(d.xy*150.)); c=mix(c,mc*1.25,disc*uMoonI);
      if(uSnow>.5 && uMoonI>.1){
        vec3 upA=normalize(cross(uMoon,vec3(1.,0.,0.))); vec3 rtA=normalize(cross(upA,uMoon));
        vec2 dm=vec2(dot(d,rtA),dot(d,upA));
        float ray=exp(-abs(dm.x)*420.)*exp(-abs(dm.y)*20.)+exp(-abs(dm.y)*420.)*exp(-abs(dm.x)*20.);
        c+=vec3(1.,.93,.76)*ray*.48*uMoonI*step(.8,m);
      }
      // Far hills (snow-blanketed alpine ridges during Christmas winter).
      float az=atan(d.x,-d.z); float r1=.012+.030*vn(vec2(az*5.,3.))+.008*vn(vec2(az*24.,1.)), r2=.004+.017*vn(vec2(az*9.,8.))+.005*vn(vec2(az*60.,5.));
      vec3 hill1=mix(mix(uHor,uMid*.72,.55), mix(uMid*.68, vec3(.86,.91,.97)*(.055+.945*uSunI), smoothstep(.003,.024,d.y)), uSnow);
      vec3 hill2=mix(mix(uHor,uMid*.5,.62), mix(uMid*.56, vec3(.82,.88,.95)*(.04+.92*uSunI), smoothstep(.002,.018,d.y)), uSnow);
      c=mix(c,hill1,(1.-smoothstep(r1-.0012,r1+.0012,d.y))*.82); c=mix(c,hill2,(1.-smoothstep(r2-.001,r2+.001,d.y))*.88);
      gl_FragColor=vec4(c,1.);
    }`,
  })); sky.renderOrder = -1; sky.frustumCulled = false; scene.add(sky);

  const FOG = `vec3 haze(vec3 c, vec3 w){ vec3 d=w-uCam; float z=length(d); d/=z; vec3 f=mix(skyBase(normalize(vec3(d.x,.012,d.z))),uMid*mix(.6,.85,uSnow),mix(.42,.26,uSnow)); return mix(c,f,1.-exp(-pow(z*.0052,2.2))); }`;

  // The ground: brown earth & crop in ordinary seasons; deep sparkling snowdrifts in winter.
  const groundGeo = new THREE.PlaneGeometry(700, 460, small ? 48 : 200, small ? 38 : 180).rotateX(-Math.PI / 2).translate(0, 0, -190);
  const ground = new THREE.Mesh(groundGeo, shader({
    vertexShader: COMMON + `varying vec3 vW; void main(){ vec3 p=position; p.y=land(p.xz); vW=p; gl_Position=projectionMatrix*viewMatrix*vec4(p,1.); }`,
    fragmentShader: COMMON + FOG + `varying vec3 vW; void main(){
      float z=distance(vW,uCam); float far=smoothstep(26.,95.,z);
      float ring=smoothstep(3.4,5.4,length((vW-SP).xz)+vn(vW.xz*2.)*1.1);
      float n=vn(vW.xz*vec2(2.2,1.1))*.5+vn(vW.xz*vec2(9.,5.))*.5, g=gust(vW.xz);
      float litGround=lit(vW+vec3(0.,.05,0.),uKey);
      vec3 soil=vec3(.055,.036,.022)*(.6+vn(vW.xz*7.)*.8)*(uAmb*1.4+uKeyC*.5);
      vec3 crop=uWheat*(.35+.5*n)*(uAmb*.7+uKeyC*(.42+.3*g*uWind));
      vec3 c=mix(soil,crop,far*ring)*mix(.45,1.,litGround);
      if(uSnow>.5){
        float drift=vn(vW.xz*vec2(.32,.26))*.55+vn(vW.xz*1.6)*.3+n*.15;
        vec3 snowShade=vec3(.44,.56,.74)*(uAmb*.85+.18);
        vec3 snowLit=vec3(.92,.95,1.)*(uAmb*.68+uKeyC*.56+.12);
        vec3 blanket=mix(snowShade,snowLit,smoothstep(.22,.82,drift)*mix(.42,1.,litGround));
        // Subtle distant snow-buried wheat texture in the far drifts.
        blanket=mix(blanket,blanket*vec3(.96,.95,.92),far*ring*.35*(1.-n));
        float glint=step(.986,h21(floor(vW.xz*12.)))*smoothstep(34.,3.,z)*(.3+.7*uSunI)*litGround;
        blanket+=vec3(1.,.99,.97)*glint*.85;
        c=mix(c,blanket,uSnow);
      }
      gl_FragColor=vec4(haze(c,vW),1.); }`,
  }));
  ground.frustumCulled = false; scene.add(ground);

  // The wheat: three densities, each wrapped around the camera so the field never ends.
  const wheatVS = COMMON + `attribute vec4 seed; attribute float kind; uniform vec4 uBox; uniform vec2 uCut;
    varying vec3 vN,vW; varying float vK,vH,vL,vG,vR;
    void main(){
      vec2 c=uCam.xz+vec2(0.,uBox.z); vec2 a=c+mod(seed.xy*uBox.xy-c+uBox.xy*.5,uBox.xy)-uBox.xy*.5;
      float dist=distance(a,uCam.xz), keep=1.;
      keep*=step(uCut.x+(seed.z-.5)*uCut.x*.35,dist)*(1.-step(uCut.y+(seed.w-.5)*uCut.y*.3,dist));
      keep*=smoothstep(3.3,5.,length(a-SP.xz)+seed.w*1.3)*smoothstep(.3,.75,dist);
      float ang=seed.z*6.283, cs=cos(ang), sn=sin(ang); mat2 R=mat2(cs,-sn,sn,cs);
      float tall=.86+seed.w*.3+.16*vn(a*.35);
      vec3 p=position; p.xz=R*p.xz; p*=tall; vec3 n=normal; n.xz=R*n.xz;
      float g=gust(a); float wEff=uWind*mix(1.,.42,uSnow);
      float sway=sin(uT*(2.1+seed.z)+seed.w*6.28)*.045*(.4+g)*mix(1.,.55,uSnow);
      vec2 dir=vec2(.93,.36); vec2 bend=dir*(.05+uSnow*.16+g*.42*wEff+sway*(.5+wEff))+(R*vec2(1.,0.))*(.03+.1*seed.w*seed.w);
      // Where the pointer passed: pressed down, then springing back with damping.
      for(int i=0;i<${TRAIL};i++){ vec4 t=uTrail[i]; if(t.z<=0.) continue; vec2 o=a-t.xy; float r=length(o); if(r>2.6) continue;
        float age=t.w; float osc=exp(-age*1.7)*cos(age*7.5); bend+=normalize(o+1e-4)*exp(-r*r*1.1)*t.z*osc; }
      float B=min(length(bend),1.25); vec2 bd=bend/max(length(bend),1e-4); float y=max(p.y,0.), th=B*y*y;
      p.xz+=bd*sin(th)*y*.82; p.y=mix(p.y,p.y*cos(th),.9); n.y-=dot(n.xz,bd)*th;
      vec3 w=vec3(a.x,land(a),a.y)+p*keep; float px=max(0.,dist*.00042-.003)*step(kind,.5); w.x+=normal.x*0.+px*sign(position.x+.0001);
      vN=n; vW=w; vK=kind; vH=clamp(position.y,0.,1.2); vG=g; vR=seed.w; vL=lit(w,uKey);
      gl_Position=keep<=0.?vec4(2.,2.,2.,1.):projectionMatrix*viewMatrix*vec4(w,1.);
    }`;
  const wheatFS = COMMON + FOG + `varying vec3 vN,vW; varying float vK,vH,vL,vG,vR; void main(){
      vec3 n=normalize(vN); if(!gl_FrontFacing) n=-n; vec3 v=normalize(uCam-vW), l=uKey;
      float ear=step(1.5,vK), awn=step(2.5,vK), leaf=step(.5,vK)-ear;
      vec3 base=uWheat*mix(vec3(.62,.66,.5),vec3(1.12,1.,.86),smoothstep(.1,.85,vH))*(.5+.75*fract(vR*7.31));
      base=mix(base,uWheat*vec3(1.1,1.02,.9),awn*.6); base=mix(base,base*vec3(.62,.74,.46),leaf); base*=mix(1.,1.28,ear*(1.-awn)); base*=mix(vec3(1.),vec3(1.08,.94,.74),vR*vR);
      float ao=mix(.025,1.,pow(smoothstep(.3,1.02,vH),1.9));
      float gr=abs(fract(vH*46.+vR*3.)-.5)*2.; base*=mix(1.,mix(.66,1.14,gr),ear*(1.-awn)); base*=mix(1.,smoothstep(.72,1.04,vH)*.5+.62,ear);
      float dif=max(dot(n,l),0.)*.55+max(dot(-n,l),0.)*.42;
      float back=pow(max(dot(-v,l),0.),5.); float wrap=.35+.65*max(max(back,pow(max(dot(v,l),0.),2.)),smoothstep(.3,.75,l.y));
      vec3 c=base*(uAmb*mix(.3,.42,uSunI)*(1.+.7*max(n.y,0.))+uKeyC*dif*wrap*1.15);
      c+=base*uKeyC*vec3(1.2,.95,.62)*back*(.5*leaf+.3*ear+.42*awn)*vL;
      vec3 h=normalize(l+v); c+=uKeyC*pow(max(dot(n,h),0.),26.)*.16*(.4+ear);
      c*=mix(.42,1.,vL)*ao*(1.+vG*.22*ear);
      if(uSnow>.5){
        // Heavy Christmas snow blanketing the wheat ears & upper stalks, with cool alpine shadows and bright snow crests.
        float clump=vn(vW.xz*1.4)*.24;
        float snowCap=smoothstep(.16,.70,vH*.78+max(n.y,0.)*.44+.16*vR+.14*ear+clump);
        vec3 snowShadow=vec3(.45,.58,.77)*(uAmb*.82+.18);
        vec3 snowTop=vec3(.95,.97,1.)*(uAmb*.74+uKeyC*.68+.14);
        vec3 snowCol=mix(snowShadow,snowTop,clamp(.28+.72*dif*wrap,0.,1.))*mix(.48,1.,vL)*mix(.42,1.,ao);
        // Cool down exposed lower stalks slightly so the field reads as crisp winter rather than dry autumn.
        vec3 coolStem=mix(c,vec3(.58,.62,.68)*dot(c,vec3(.33)),.38);
        c=mix(coolStem,snowCol,snowCap*uSnow);
      }
      gl_FragColor=vec4(haze(c,vW),1.); }`;
  const layers: Array<[0 | 1 | 2, number, number, number, number, number, number]> = small
    ? [[0, 900, 9, 9, -3.6, 0, 5.2], [1, 3200, 34, 34, -14, 4.6, 24], [2, 4600, 130, 120, -52, 20, 100]]
    : [[0, 4500, 17, 13, -5.2, 0, 9], [1, 18500, 60, 48, -20, 8, 36], [2, 29000, 210, 150, -66, 31, 125]];
  for (const [level, count, w, d, off, near, far] of layers) {
    const g = wheatGeometry(level), s = new Float32Array(count * 4); for (let i = 0; i < s.length; i++) s[i] = Math.random();
    g.setAttribute("seed", new THREE.InstancedBufferAttribute(s, 4)); g.instanceCount = count;
    const m = new THREE.Mesh(g, shader({ vertexShader: wheatVS, fragmentShader: wheatFS, uniforms: { uBox: { value: new THREE.Vector4(w, d, off, 0) }, uCut: { value: new THREE.Vector2(near, far) } } }));
    m.frustumCulled = false; scene.add(m);
  }

  // The monolith of 2001: 1:4:9, one flawless black slab with razor edges and no mark on it. It has no texture
  // to find; what shows is how little light comes back, and the sun or moon behind drawing its outline.
  const stone = new THREE.Mesh(new THREE.BoxGeometry(STONE.w, STONE.h, STONE.d), shader({ side: THREE.FrontSide,
    vertexShader: `varying vec3 vN,vW,vO,vNo; void main(){ vO=position; vNo=normal; vN=mat3(modelMatrix)*normal; vec4 w=modelMatrix*vec4(position,1.); vW=w.xyz; gl_Position=projectionMatrix*viewMatrix*w; }`,
    fragmentShader: COMMON + FOG + `varying vec3 vN,vW,vO,vNo; void main(){
      vec3 n=normalize(vN), v=normalize(uCam-vW), r=reflect(-v,n);
      // A satin black: the sky comes back faint and blurred, a little more of it higher up and at a glancing angle.
      vec3 env=(skyBase(normalize(r+vec3(0.,.12,0.)))+skyBase(normalize(r+vec3(0.,.4,0.))))*.5;
      float up=clamp(vO.y/SH.y*.5+.5,0.,1.), glance=pow(1.-max(dot(n,v),0.),3.);
      vec3 c=vec3(.0012,.0013,.0016)+env*(.0015+.0055*up*up+.05*glance);
      c+=uKeyC*(.0012*max(dot(n,uKey),0.)+.007*pow(max(dot(n,normalize(uKey+v)),0.),9.));
      // Light from behind catches the outline, no wider than a hair; the edge between the two faces in view stays dark.
      float ed=min(SH.y-vO.y, vNo.z>.5?SH.x-vO.x:SH.z+vO.z), px=length(fwidth(vO))*.75;
      float behind=pow(max(dot(-v,normalize(vec3(uKey.x,max(uKey.y,0.),uKey.z))),0.),10.);
      c+=(uKeyC*.5+uGlow*.3)*behind*(1.-smoothstep(0.,max(px,.012),ed));
      // Christmas interaction: warm ruby-gold lantern reflection from Santa's sleigh + golden harmonic pulse on tap.
      if(uSleigh.w>.01){
        vec3 ls=normalize(uSleigh.xyz-vW);
        float sSpec=pow(max(dot(n,normalize(ls+v)),0.),12.)*.16+max(dot(n,ls),0.)*.035;
        c+=vec3(1.15,.36,.20)*sSpec*uSleigh.w;
      }
      if(uPulse>.001){
        float envP=sin(uPulse*3.14159);
        float band=exp(-pow((up-uPulse*1.12)*8.5,2.))*envP;
        float rim=(1.-smoothstep(0.,max(px*2.2,.04),ed))*envP;
        c+=vec3(1.1,.78,.32)*(band*.18+rim*.55);
      }
      // A razor-thin frost crown along the top lip of the obsidian slab in winter.
      if(uSnow>.5){
        float crown=smoothstep(SH.y-.11,SH.y,vO.y);
        c=mix(c,vec3(.88,.93,.98)*(.32+.62*uSunI),crown*.72);
      }
      gl_FragColor=vec4(mix(c,haze(c,vW),.1),1.); }`,
  })); stone.position.set(STONE.x, STONE.h / 2 - .3, STONE.z); stone.rotation.y = STONE.yaw; scene.add(stone);

  const santa: SantaController | null = snow ? createSanta(scene, small) : null;
  const raycaster = new THREE.Raycaster();
  let lastRenderTime = 20;

  // Dust in the air—or rich multi-depth winter snowfall during the Christmas edition.
  const M = snow ? (small ? 440 : 1100) : (small ? 160 : 420), mg = new THREE.BufferGeometry(), ms = new Float32Array(M * 3); for (let i = 0; i < ms.length; i++) ms[i] = Math.random();
  mg.setAttribute("position", new THREE.BufferAttribute(ms, 3));
  const uPx = { value: 900 };
  const motes = new THREE.Points(mg, shader({ transparent: true, depthWrite: false, blending: snow ? THREE.NormalBlending : THREE.AdditiveBlending, uniforms: { uPx },
    vertexShader: COMMON + `uniform float uPx; varying float vA; void main(){
      vec3 b=uSnow>.5?vec3(22.,6.8,24.):vec3(16.,3.4,18.);
      vec3 q=uSnow>.5
        ? position*b+vec3(uT*(.26+.16*uWind)+sin(uT*1.05+position.z*28.)*.45,-uT*(.42+.52*position.y),sin(uT*.5+position.x*34.)*.40)
        : position*b+vec3(uT*.32*(.6+position.y),sin(uT*.4+position.x*40.)*.25,sin(uT*.23+position.z*30.)*.4);
      vec3 c=uCam+vec3(0.,uSnow>.5?2.2:1.1,-9.); vec3 p=c+mod(q-c+b*.5,b)-b*.5; vec4 mv=viewMatrix*vec4(p,1.); float z=-mv.z;
      float ph=pow(max(dot(normalize(p-uCam),uKey),0.),10.);
      float vis=lit(uCam,normalize(p-uCam));
      vA=uSnow>.5
        ? smoothstep(.45,1.7,z)*(1.-smoothstep(13.,23.,z))*(.58+.38*position.z)*vis
        : smoothstep(.6,2.,z)*(1.-smoothstep(9.,17.,z))*(.05+ph)*(.35+.65*position.z)*vis;
      gl_Position=projectionMatrix*mv;
      gl_PointSize=uSnow>.5?clamp(uPx*(.011+.011*position.z)/z,2.4,14.5):clamp(uPx*.011/z,1.5,9.);
    }`,
    fragmentShader: COMMON + `varying float vA; void main(){
      float r=length(gl_PointCoord-.5);
      if(uSnow>.5){
        vec3 flake=mix(vec3(.96,.98,1.),vec3(1.,.99,.97),uSunI*.45);
        gl_FragColor=vec4(flake,vA*(1.-smoothstep(.06,.5,r)));
      }else{
        gl_FragColor=vec4(uKeyC*uSunI*vA*(1.-smoothstep(.1,.5,r)),1.);
      }
    }`,
  })); motes.frustumCulled = false; scene.add(motes);

  // The lens: depth of field, bloom, shafts of light around the stone, grain.
  // Phones skip MSAA and trim tap/raymarch counts so the hero stays smooth and cool on mobile GPUs.
  const rt = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, samples: small ? 0 : 2, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter });
  rt.depthTexture = new THREE.DepthTexture(4, 4, THREE.UnsignedIntType);
  const L = { tC: { value: rt.texture }, tD: { value: rt.depthTexture }, uRes: { value: new THREE.Vector2() }, uInv: { value: new THREE.Matrix4() }, uFocus: { value: 36 }, uAp: { value: .0115 }, uLum: { value: 1 } };
  const dofTaps = small ? 8 : 16;
  const shaftSteps = small ? 6 : 12;
  const post = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), shader({ depthTest: false, depthWrite: false, uniforms: L,
    vertexShader: `varying vec2 vU; void main(){ vU=uv; gl_Position=vec4(position.xy,0.,1.); }`,
    fragmentShader: COMMON + `uniform sampler2D tC,tD; uniform vec2 uRes; uniform mat4 uInv; uniform float uFocus,uAp; varying vec2 vU;
    const float NE=.12, FA=900.;
    float depth(vec2 q){ float z=texture2D(tD,q).r*2.-1.; return 2.*NE*FA/(FA+NE-z*(FA-NE)); }
    float coc(float z){ return min(abs(1./z-1./uFocus)*uAp*uRes.y,.024*uRes.y); }
    float ign(vec2 p){ return fract(52.9829189*fract(dot(p,vec2(.06711056,.00583715)))); }
    void main(){
      float z0=depth(vU), c0=coc(z0); vec3 s=texture2D(tC,vU).rgb; float tot=1.; float j=ign(gl_FragCoord.xy);
      float R=.024*uRes.y, a=j*6.283;
      for(int i=0;i<${dofTaps};i++){ float r=sqrt((float(i)+.5)/${dofTaps}.)*R; a+=2.39996; vec2 q=vU+vec2(cos(a),sin(a))*r/uRes; float z=depth(q), c=coc(z); if(z>z0) c=min(c,c0*2.);
        float m=smoothstep(r-1.2,r+1.2,c); vec3 t=texture2D(tC,q).rgb; s+=mix(s/tot,min(t,vec3(4.)),m); tot+=1.; }
      vec3 col=s/tot;
      vec3 bl=vec3(0.); for(int k=0;k<4;k++){ float f=float(k)*1.5708+j*1.57; vec2 o=vec2(cos(f),sin(f)); bl+=max(textureLod(tC,vU+o*14./uRes,4.).rgb-.82,0.)+max(textureLod(tC,vU+o*42./uRes,5.5).rgb-.8,0.); }
      vec4 e=uInv*vec4(vU*2.-1.,1.,1.); vec3 d=normalize(e.xyz/e.w-uCam);
      // The slab stays black: neither the glow of the lens nor the bright air is laid over it.
      float slab=(1.-lit(uCam,d))*step(uCam.z-SP.z-3.,z0); float veil=1.-.85*slab;
      col+=bl*.075*veil;
      // Shafts: integrated along the view, dark where the stone shades the air.
      float zv=min(z0/max(-d.z,.2),75.); float acc=0., all=0.;
      for(int i=0;i<${shaftSteps};i++){ float t=(float(i)+j)/${shaftSteps}.*zv; vec3 p=uCam+d*t; float den=exp(-max(p.y,0.)*.16); all+=den; acc+=den*lit(p,uKey); }
      float ph=pow(max(dot(d,uKey),0.),6.); float st=zv/75./${shaftSteps}.; col+=uKeyC*ph*st*mix(.02,.12,uSunI)*acc*veil; col*=1.-min((all-acc)*st*ph*1.2,.5)*uSunI;
      vec2 q=vU-.5; col*=1.-dot(q,q)*.34;
      vec3 hi=max(col-.62,0.); col=min(col,vec3(.62))+.38*(1.-exp(-hi/.38));
      col=mix(col*12.92,1.055*pow(max(col,vec3(0.)),vec3(1./2.4))-.055,step(vec3(.0031308),col));
      col+=(h21(gl_FragCoord.xy+fract(uT)*61.*(1.-uStill))-.5)*.022; gl_FragColor=vec4(col,1.);
    }`,
  })); post.frustumCulled = false;
  const screen = new THREE.Scene(); screen.add(post); const flat = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

  let width = 1, height = 1, ratio = Math.min(devicePixelRatio || 1, small ? 1.25 : 1.5);
  const buffer = new THREE.Vector2();
  const resize = () => {
    width = canvas.clientWidth; height = canvas.clientHeight;
    if (!width || !height) return;
    renderer.setPixelRatio(ratio); renderer.setSize(width, height, false); renderer.getDrawingBufferSize(buffer);
    rt.setSize(buffer.x, buffer.y); L.uRes.value.copy(buffer); uPx.value = buffer.y;
  };
  resize();

  const mix = (a: number, b: number, t: number) => a + (b - a) * t;
  const direction = (el: number, az: number, out: THREE.Vector3) => { el *= Math.PI / 180; az *= Math.PI / 180; return out.set(Math.sin(az) * Math.cos(el), Math.sin(el), -Math.cos(az) * Math.cos(el)); };
  const standing = (z: number) => 0.12 * Math.sin(z * 0.31) + 0.16 * Math.sin(z * 0.13);
  const ray = new THREE.Vector3(), sunColor = new THREE.Color("#ffd3a0"), highColor = new THREE.Color("#fff0da"), duskColor = new THREE.Color("#e8a8a0"), moonColor = new THREE.Color("#a9c8e6");
  const palette = LIGHTS.map((light) => COLORS.map(([name]) => new THREE.Color(light[name])));
  // Crisp Nordic winter palette blended smoothly in during Christmas so the sky, haze and wheat feel genuinely wintry.
  const winterDay = ["#6c99be", "#b2cfe3", "#edf3f8", "#f7f3eb", "#b6cbe0", "#cfc5b2", "#f2f6fa"].map((c) => new THREE.Color(c));
  const winterNight = ["#040c1c", "#0a1934", "#182d4d", "#8fb2d6", "#395275", "#8fa0b5", "#1c3150"].map((c) => new THREE.Color(c));
  const winterTarget = new THREE.Color();

  return {
    resize,
    soften(factor) { ratio = Math.max(0.65, ratio * factor); resize(); },
    trail: u.uTrail.value,
    pick(x, y) {
      ray.set(x, y, 0.5).applyMatrix4(L.uInv.value).sub(camera.position).normalize();
      if (ray.y > -0.012) return null;
      const t = Math.min(0.42 / -ray.y, 26);
      return [camera.position.x + ray.x * t, camera.position.z + ray.z * t];
    },
    hitStone(x, y) {
      ray.set(x, y, 0.5).applyMatrix4(L.uInv.value).sub(camera.position).normalize();
      raycaster.set(camera.position, ray);
      return raycaster.intersectObject(stone, false).length > 0;
    },
    greetSanta() {
      santa?.greet();
    },
    render({ hours, depth, arrival, time, wind, lean, bob }) {
      const dt = Math.min(0.05, Math.max(0, time - lastRenderTime));
      lastRenderTime = time;
      if (santa) u.uPulse.value = santa.update(time, dt, still, u.uSleigh.value);
      const { a, b, f } = lightsAt(hours), from = LIGHTS[a]!, to = LIGHTS[b]!;
      const at = (key: "el" | "az" | "sun" | "moon" | "star") => mix((from as Light)[key], to[key], f);
      const aspect = width / height, portrait = aspect < 0.85, el = at("el"), az = at("az"), sun = at("sun"), moon = at("moon");
      COLORS.forEach(([, uniform], i) => {
        u[uniform].value.copy(palette[a]![i]!).lerp(palette[b]![i]!, f);
        if (snow) {
          const dayBlend = Math.min(1, Math.max(0, (sun - moon + 1) * 0.5));
          winterTarget.copy(winterNight[i]!).lerp(winterDay[i]!, dayBlend);
          u[uniform].value.lerp(winterTarget, 0.78);
        }
      });
      u.uT.value = time; u.uWind.value = wind; u.uStars.value = at("star"); u.uSunI.value = sun; u.uMoonI.value = moon;
      direction(el, az, u.uSun.value);
      // At the end of the walk the moon stands over the slab, as in the film; on a phone it sits lower-left beside the stone so it never sits behind the hero copy.
      direction(portrait ? 4.8 : 15.5 + arrival * 6, portrait ? -9.5 - arrival * 2 : -6.4 + arrival * 6.4, u.uMoon.value);
      // The key light passes from the sun to the moon through a moment without either, so shadows never jump.
      const key = Math.max(sun, moon) * Math.min(1, Math.abs(sun - moon) / 0.12);
      if (sun > moon) {
        direction(Math.max(el, 1.6), az, u.uKey.value);
        u.uKeyC.value.copy(sunColor).lerp(highColor, Math.min(1, Math.max(0, (el - 6) / 24))).lerp(duskColor, Math.min(1, Math.max(0, -el / 5))).multiplyScalar(1.7 * key);
      } else {
        u.uKey.value.copy(u.uMoon.value);
        u.uKeyC.value.copy(moonColor).multiplyScalar(1.7 * key);
      }
      const ease = arrival * arrival * (3 - 2 * arrival);
      const z = mix(portrait ? 8 - 13 * depth : -13 * depth, portrait ? -12 : -19.6, ease);
      camera.position.set(lean[0] * 0.22, standing(z) + 1.27 + bob + lean[1] * 0.05, z);
      camera.fov = portrait ? 48 : 35; camera.aspect = aspect; camera.updateProjectionMatrix();
      // A shifted lens keeps the stone's edges upright and leaves the upper sky clear for the words.
      const e = camera.projectionMatrix.elements;
      e[8] = -(portrait ? mix(0.42, 0.25, ease) : aspect < 1.15 ? 0.5 : mix(0.44, 0.4, ease)) + lean[0] * 0.01;
      e[9] = portrait ? 0.73 : mix(0.46, 0.54, ease);
      camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert(); camera.updateMatrixWorld();
      sky.position.copy(camera.position); L.uInv.value.copy(camera.matrixWorld).multiply(camera.projectionMatrixInverse);
      L.uFocus.value = Math.max(6, z - STONE.z);
      renderer.setRenderTarget(rt); renderer.render(scene, camera); renderer.setRenderTarget(null); renderer.render(screen, flat);
    },
    dispose() {
      santa?.dispose();
      for (const root of [scene, screen]) root.traverse((object) => {
        const drawn = object as THREE.Mesh<THREE.BufferGeometry, THREE.Material>;
        drawn.geometry?.dispose(); drawn.material?.dispose();
      });
      rt.depthTexture?.dispose(); rt.dispose(); renderer.dispose(); renderer.forceContextLoss();
    },
  };
}
