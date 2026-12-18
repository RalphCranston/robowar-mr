// Visual effects (particles, tracers, explosions, decals, lights) and synthesized audio.
import * as THREE from 'three';

// ---------------------------------------------------------------------------
// Soft round sprite texture
function radialTex(stops) {
  const c = document.createElement('canvas'); c.width = c.height = 64;
  const g = c.getContext('2d');
  const gr = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  for (const [o, col] of stops) gr.addColorStop(o, col);
  g.fillStyle = gr; g.fillRect(0, 0, 64, 64);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
function smokeTex() {
  const c = document.createElement('canvas'); c.width = c.height = 128;
  const g = c.getContext('2d');
  for (let i = 0; i < 26; i++) {
    const x = 34 + Math.random() * 60, y = 34 + Math.random() * 60, r = 14 + Math.random() * 26;
    const gr = g.createRadialGradient(x, y, 0, x, y, r);
    gr.addColorStop(0, 'rgba(255,255,255,0.22)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = gr; g.fillRect(0, 0, 128, 128);
  }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
function scorchTex() {
  const c = document.createElement('canvas'); c.width = c.height = 128;
  const g = c.getContext('2d');
  const gr = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  gr.addColorStop(0, 'rgba(0,0,0,0.9)'); gr.addColorStop(0.5, 'rgba(10,8,6,0.6)'); gr.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = gr; g.fillRect(0, 0, 128, 128);
  for (let i = 0; i < 40; i++) {
    const a = Math.random() * Math.PI * 2, l = 30 + Math.random() * 30;
    g.strokeStyle = 'rgba(0,0,0,0.35)'; g.lineWidth = 1 + Math.random() * 3;
    g.beginPath(); g.moveTo(64, 64); g.lineTo(64 + Math.cos(a) * l, 64 + Math.sin(a) * l); g.stroke();
  }
  return new THREE.CanvasTexture(c);
}

const TEX = {};
function tex() {
  if (!TEX.spark) {
    TEX.spark = radialTex([[0, 'rgba(255,255,255,1)'], [0.25, 'rgba(255,220,150,0.9)'], [1, 'rgba(255,120,20,0)']]);
    TEX.fire = radialTex([[0, 'rgba(255,255,230,1)'], [0.3, 'rgba(255,180,60,0.9)'], [0.7, 'rgba(200,60,10,0.4)'], [1, 'rgba(100,20,0,0)']]);
    TEX.smoke = smokeTex();
    TEX.scorch = scorchTex();
  }
  return TEX;
}

// Particle system using a single Points geometry per blend type with per-particle size/colour/alpha.
class ParticlePool {
  constructor(scene, texture, blending, max = 3000) {
    this.max = max; this.n = 0;
    this.p = [];
    this._prevCount = 0;
    const g = new THREE.BufferGeometry();
    this.pos = new Float32Array(max * 3); this.col = new Float32Array(max * 4); this.size = new Float32Array(max);
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('color', new THREE.BufferAttribute(this.col, 4).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('size', new THREE.BufferAttribute(this.size, 1).setUsage(THREE.DynamicDrawUsage));
    const m = new THREE.ShaderMaterial({
      uniforms: { map: { value: texture }, scale: { value: 600 } },
      vertexShader: `attribute float size; attribute vec4 color; varying vec4 vC; uniform float scale;
        void main(){ vC = color; vec4 mv = modelViewMatrix * vec4(position,1.0); gl_PointSize = size * scale / -mv.z; gl_Position = projectionMatrix * mv; }`,
      fragmentShader: `uniform sampler2D map; varying vec4 vC;
        void main(){ vec4 t = texture2D(map, gl_PointCoord); gl_FragColor = vec4(vC.rgb * t.rgb, vC.a * t.a); }`,
      transparent: true, depthWrite: false, blending,
    });
    this.points = new THREE.Points(g, m);
    this.points.frustumCulled = false;
    this.points.renderOrder = blending === THREE.AdditiveBlending ? 3 : 2;
    this.points.visible = false;
    scene.add(this.points);
  }
  add(o) { if (this.p.length < this.max) this.p.push(o); }
  clear() {
    this.p.length = 0;
    this._prevCount = 0;
    this.points.visible = false;
    const g = this.points.geometry;
    g.setDrawRange(0, 0);
  }
  update(dt) {
    const P = this.p; let w = 0;
    for (let i = 0; i < P.length; i++) {
      const q = P[i];
      q.age += dt;
      if (q.age >= q.life) continue;
      q.vz -= (q.g ?? 0) * dt;
      const drag = Math.exp(-(q.drag ?? 0) * dt);
      q.vx *= drag; q.vy *= drag; q.vz *= drag;
      q.x += q.vx * dt; q.y += q.vy * dt; q.z += q.vz * dt;
      if (q.z < 0.02 && q.bounce) { q.z = 0.02; q.vz = -q.vz * 0.35; q.vx *= 0.6; q.vy *= 0.6; }
      P[w++] = q;
    }
    P.length = w;
    if (w === 0 && this._prevCount === 0) return;
    this._prevCount = w;
    this.points.visible = w > 0;
    const g = this.points.geometry;
    g.setDrawRange(0, w);
    if (w > 0) {
      for (let i = 0; i < w; i++) {
        const q = P[i], t = q.age / q.life;
        this.pos[i * 3] = q.x; this.pos[i * 3 + 1] = q.z; this.pos[i * 3 + 2] = q.y;
        const c0 = q.c0, c1 = q.c1 || q.c0;
        this.col[i * 4] = c0[0] + (c1[0] - c0[0]) * t;
        this.col[i * 4 + 1] = c0[1] + (c1[1] - c0[1]) * t;
        this.col[i * 4 + 2] = c0[2] + (c1[2] - c0[2]) * t;
        const fadeIn = q.fadeIn ? Math.min(1, q.age / q.fadeIn) : 1;
        this.col[i * 4 + 3] = (q.a ?? 1) * fadeIn * (1 - t) ** (q.fade ?? 1);
        this.size[i] = q.s0 + ((q.s1 ?? q.s0) - q.s0) * t;
      }
      if (typeof g.attributes.position.clearUpdateRanges === 'function') {
        g.attributes.position.clearUpdateRanges();
        g.attributes.position.addUpdateRange(0, w * 3);
        g.attributes.color.clearUpdateRanges();
        g.attributes.color.addUpdateRange(0, w * 4);
        g.attributes.size.clearUpdateRanges();
        g.attributes.size.addUpdateRange(0, w * 1);
      }
      g.attributes.position.needsUpdate = true;
      g.attributes.color.needsUpdate = true;
      g.attributes.size.needsUpdate = true;
    }
  }
}

const rnd = (a, b) => a + Math.random() * (b - a);
const sph = (s) => { const a = Math.random() * Math.PI * 2, z = rnd(-1, 1), r = Math.sqrt(1 - z * z); return [Math.cos(a) * r * s, Math.sin(a) * r * s, z * s]; };

export class Effects {
  constructor(scene, audio) {
    this.scene = scene; this.audio = audio;
    const T = tex();
    this.add = new ParticlePool(scene, T.spark, THREE.AdditiveBlending, 1200);
    this.fire = new ParticlePool(scene, T.fire, THREE.AdditiveBlending, 700);
    this.smoke = new ParticlePool(scene, T.smoke, THREE.NormalBlending, 800);
    this.tracers = []; this.lights = []; this.debris = []; this.decals = []; this.shocks = [];
    this.timers = [];
    this.shake = 0;
    for (let i = 0; i < 6; i++) {
      const l = new THREE.PointLight(0xffaa55, 0, 6, 1.6);
      l.userData.t = 0; scene.add(l); this.lights.push(l);
    }
    this.tracerMat = new Map();
    this.debrisGeo = [new THREE.BoxGeometry(0.08, 0.05, 0.12), new THREE.BoxGeometry(0.05, 0.05, 0.05), new THREE.TetrahedronGeometry(0.07)];
    this.debrisMat = new THREE.MeshStandardMaterial({ color: 0x3a3c40, metalness: 0.8, roughness: 0.5 });
    this.woodMat = new THREE.MeshStandardMaterial({ color: 0x7a5a36, roughness: 0.9 });
    this.decalGeo = new THREE.PlaneGeometry(1, 1); this.decalGeo.rotateX(-Math.PI / 2);
    this.scorchMat = new THREE.MeshBasicMaterial({ map: T.scorch, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 });
    this.shockGeo = new THREE.RingGeometry(0.85, 1, 48); this.shockGeo.rotateX(-Math.PI / 2);
  }

  setWorldScale(s) {
    const k = Math.max(0.01, s);
    this.add.points.material.uniforms.scale.value = 600 * k * 1.35;
    this.fire.points.material.uniforms.scale.value = 600 * k * 1.35;
    this.smoke.points.material.uniforms.scale.value = 600 * k * 1.35;
    for (const l of this.lights) l.distance = 6 * k;
  }

  schedule(fn, ms) {
    const id = setTimeout(() => {
      const idx = this.timers.indexOf(id);
      if (idx !== -1) this.timers.splice(idx, 1);
      fn();
    }, ms);
    this.timers.push(id);
  }

  clearCombatFX() {
    for (const id of this.timers) clearTimeout(id);
    this.timers.length = 0;

    for (const m of this.tracers) {
      this.scene.remove(m);
      if (m.geometry) m.geometry.dispose();
      if (m.material) m.material.dispose();
    }
    this.tracers.length = 0;

    for (const s of this.shocks) {
      this.scene.remove(s);
      if (s.material) s.material.dispose();
    }
    this.shocks.length = 0;

    for (const d of this.debris) {
      this.scene.remove(d);
    }
    this.debris.length = 0;

    for (const l of this.lights) {
      l.userData.t = 0;
      l.intensity = 0;
    }

    this.add.clear();
    this.fire.clear();
    this.smoke.clear();
    this.shake = 0;
  }

  clear() {
    this.clearCombatFX();
    for (const d of this.decals) {
      this.scene.remove(d);
    }
    this.decals.length = 0;
  }

  flash(x, y, z, color, intensity, dur, dist = 6) {
    const l = this.lights.reduce((a, b) => (a.userData.t < b.userData.t ? a : b));
    l.position.set(x, z, y); l.color.setHex(color); l.distance = dist;
    l.userData.t = dur; l.userData.dur = dur; l.userData.i = intensity;
  }

  muzzle(from, yaw, weapon) {
    const [x, y, z] = from;
    const big = weapon === 'rifle' || weapon === 'rocket' || weapon === 'grenade';
    const n = big ? 14 : 6;
    for (let i = 0; i < n; i++) {
      const s = rnd(0.5, 1) * (big ? 7 : 4);
      const a = yaw + rnd(-0.35, 0.35);
      this.fire.add({ x, y, z, vx: Math.cos(a) * s, vy: Math.sin(a) * s, vz: rnd(-0.5, 0.5), drag: 12, life: rnd(0.04, 0.09), age: 0, s0: big ? 0.35 : 0.22, s1: 0.05, c0: [1, 0.85, 0.5] });
    }
    for (let i = 0; i < (big ? 6 : 2); i++)
      this.smoke.add({ x, y, z, vx: Math.cos(yaw) * rnd(0.3, 1), vy: Math.sin(yaw) * rnd(0.3, 1), vz: rnd(0.2, 0.5), drag: 2, life: rnd(0.6, 1.2), age: 0, s0: 0.15, s1: 0.6, a: 0.35, c0: [0.7, 0.7, 0.7], fadeIn: 0.05 });
    this.flash(x, y, z, 0xffc070, big ? 9 : 4, 0.06, 5);
    if (weapon === 'mg' || weapon === 'smg' || weapon === 'rifle') {
      const a = yaw - Math.PI / 2 + rnd(-0.3, 0.3);
      this.add.add({ x, y, z, vx: Math.cos(a) * 1.5, vy: Math.sin(a) * 1.5, vz: rnd(1, 2), g: 9.8, bounce: true, life: 0.8, age: 0, s0: 0.035, c0: [1, 0.75, 0.3], fade: 0.2 });
    }
  }

  tracer(from, to, color, width = 0.025) {
    const a = new THREE.Vector3(from[0], from[2], from[1]), b = new THREE.Vector3(to[0], to[2], to[1]);
    const len = a.distanceTo(b);
    if (len < 0.05) return;
    let mat = this.tracerMat.get(color);
    if (!mat) { mat = new THREE.MeshBasicMaterial({ color, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }); this.tracerMat.set(color, mat); }
    const m = new THREE.Mesh(new THREE.CylinderGeometry(width, width, 1, 5, 1, true), mat.clone());
    m.geometry.rotateX(Math.PI / 2);
    m.position.copy(a); m.lookAt(b);
    m.userData = { a, b, len, t: 0, speed: 190, seg: Math.min(len, 2.2) };
    m.scale.set(1, 1, 0.001);
    m.renderOrder = 4;
    this.scene.add(m); this.tracers.push(m);
  }

  rail(from, to) {
    const a = new THREE.Vector3(from[0], from[2], from[1]), b = new THREE.Vector3(to[0], to[2], to[1]);
    const len = a.distanceTo(b);
    const mat = new THREE.MeshBasicMaterial({ color: 0x9be3ff, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false });
    const m = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, len, 6, 1, true), mat);
    m.geometry.rotateX(Math.PI / 2); m.geometry.translate(0, 0, len / 2);
    m.position.copy(a); m.lookAt(b);
    m.userData = { beam: true, t: 0, life: 0.45 };
    this.scene.add(m); this.tracers.push(m);
    const d = new THREE.Vector3().subVectors(b, a);
    for (let i = 0; i < len * 6; i++) {
      const t = Math.random();
      this.smoke.add({ x: a.x + d.x * t, y: a.z + d.z * t, z: a.y + d.y * t, vx: rnd(-0.1, 0.1), vy: rnd(-0.1, 0.1), vz: rnd(0.05, 0.2), drag: 1, life: rnd(0.8, 1.6), age: 0, s0: 0.08, s1: 0.3, a: 0.25, c0: [0.75, 0.9, 1] });
    }
  }

  // Crackling multi-strand electric lightning bolt for ElectroBot sentry zaps (arcs over obstacles)
  lightningBolt(from, to, arcOver = false) {
    from = Array.isArray(from) ? from : [from.x, from.y, from.z ?? 0.8];
    to = Array.isArray(to) ? to : [to.x, to.y, to.z ?? 0.6];
    const a = new THREE.Vector3(from[0], from[2], from[1]);
    const b = new THREE.Vector3(to[0], to[2], to[1]);
    const d = new THREE.Vector3().subVectors(b, a);
    const arcH = arcOver ? 2.15 : 0.35;
    const segs = 12;
    for (let strand = 0; strand < 3; strand++) {
      const pts = [a.clone()];
      const jitter = strand === 0 ? 0.14 : 0.26;

      for (let i = 1; i < segs; i++) {
        const f = i / segs;
        const env = Math.sin(f * Math.PI);
        pts.push(new THREE.Vector3(
          a.x + d.x * f + rnd(-jitter, jitter) * env,
          a.y + d.y * f + arcH * env + rnd(-jitter * 0.7, jitter * 0.7) * env,
          a.z + d.z * f + rnd(-jitter, jitter) * env
        ));
      }
      pts.push(b.clone());
      for (let i = 0; i < pts.length - 1; i++) {
        const p0 = pts[i], p1 = pts[i + 1];
        const segLen = p0.distanceTo(p1);
        if (segLen < 0.01) continue;
        const rad = strand === 0 ? 0.032 : 0.016;
        const col = strand === 0 ? 0xd8f8ff : 0x22c8ff;
        const mat = new THREE.MeshBasicMaterial({ color: col, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false });
        const cyl = new THREE.Mesh(new THREE.CylinderGeometry(rad, rad, segLen, 6, 1, true), mat);
        cyl.geometry.rotateX(Math.PI / 2);
        cyl.geometry.translate(0, 0, segLen / 2);
        cyl.position.copy(p0);
        cyl.lookAt(p1);
        cyl.userData = { beam: true, t: 0, life: strand === 0 ? 0.35 : 0.26 };
        this.scene.add(cyl);
        this.tracers.push(cyl);
      }
    }
    // Electric arcs & sparks at target and source
    for (const [px, py, pz] of [from, to]) {
      for (let i = 0; i < 24; i++) {
        const [rx, ry, rz] = sph(rnd(2.0, 6.5));
        this.add.add({
          x: px, y: py, z: pz,
          vx: rx, vy: ry, vz: Math.abs(rz) + 0.8,
          g: 6.0, drag: 2.2, bounce: true,
          life: rnd(0.25, 0.55), age: 0,
          s0: rnd(0.06, 0.12), s1: 0.01,
          c0: [0.45, 0.92, 1.0], c1: [0.1, 0.45, 1.0],
        });
      }
    }
    this.flash(to[0], to[1], to[2] + 0.3, 0x33d6ff, 18, 0.22, 6);
    this.audio?.teslaZap?.(to[0], to[1]);
  }

  impact(p, surface, dir) {
    const [x, y, z] = p;
    const back = [-Math.cos(dir), -Math.sin(dir)];
    const metal = surface === 'robot';
    const n = metal ? 14 : 8;
    for (let i = 0; i < n; i++) {
      const s = rnd(1.5, 5);
      const [rx, ry, rz] = sph(1);
      this.add.add({ x, y, z, vx: (back[0] + rx * 0.9) * s, vy: (back[1] + ry * 0.9) * s, vz: (Math.abs(rz) + 0.3) * s, g: 9.8, drag: 1.5, bounce: true, life: rnd(0.25, 0.6), age: 0, s0: rnd(0.04, 0.08), s1: 0.01, c0: metal ? [1, 0.9, 0.6] : [1, 0.7, 0.35], c1: [1, 0.3, 0.05] });
    }
    const dust = surface === 'crate' ? [0.55, 0.42, 0.28] : surface === 'ground' ? [0.5, 0.48, 0.44] : [0.6, 0.6, 0.62];
    for (let i = 0; i < (metal ? 2 : 5); i++)
      this.smoke.add({ x, y, z, vx: back[0] * rnd(0.3, 1) + rnd(-0.3, 0.3), vy: back[1] * rnd(0.3, 1) + rnd(-0.3, 0.3), vz: rnd(0.2, 0.7), drag: 2.5, life: rnd(0.6, 1.3), age: 0, s0: 0.12, s1: 0.55, a: 0.45, c0: dust, fadeIn: 0.04 });
    if (surface === 'crate') this.splinters(x, y, z, 3, this.woodMat);
    this.flash(x, y, z, 0xffb060, 1.5, 0.05, 2.5);
    this.audio?.ricochet(metal, x, y);
  }

  explosion(x, y, z, radius) {
    const R = radius;
    for (let i = 0; i < 70; i++) {
      const [rx, ry, rz] = sph(rnd(0.3, 1));
      const s = rnd(1.5, 4.5) * R;
      this.fire.add({ x, y, z: z + 0.1, vx: rx * s, vy: ry * s, vz: Math.abs(rz) * s * 0.9 + 0.6, drag: 5, life: rnd(0.3, 0.75), age: 0, s0: rnd(0.5, 0.9) * R * 0.75, s1: R * 0.25, c0: [1, 0.95, 0.75], c1: [0.9, 0.25, 0.05] });
    }
    for (let i = 0; i < 90; i++) {
      const [rx, ry, rz] = sph(1);
      const s = rnd(4, 12);
      this.add.add({ x, y, z: z + 0.1, vx: rx * s, vy: ry * s, vz: Math.abs(rz) * s + 1, g: 9.8, drag: 1.2, bounce: true, life: rnd(0.5, 1.5), age: 0, s0: rnd(0.04, 0.1), s1: 0.01, c0: [1, 0.85, 0.5], c1: [1, 0.25, 0] });
    }
    for (let i = 0; i < 45; i++) {
      const [rx, ry] = sph(1);
      this.smoke.add({ x: x + rx * R * 0.3, y: y + ry * R * 0.3, z: z + rnd(0.1, 0.6), vx: rx * rnd(0.6, 2), vy: ry * rnd(0.6, 2), vz: rnd(0.6, 2.2), drag: 1.4, life: rnd(2.2, 4.5), age: 0, s0: R * 0.5, s1: R * rnd(1.4, 2.2), a: 0.6, c0: [0.25, 0.22, 0.2], c1: [0.45, 0.44, 0.43], fadeIn: 0.25, fade: 1.4 });
    }
    for (let i = 0; i < 30; i++) {
      const a = Math.random() * Math.PI * 2;
      this.smoke.add({ x, y, z: 0.1, vx: Math.cos(a) * rnd(3, 6), vy: Math.sin(a) * rnd(3, 6), vz: 0.2, drag: 3.5, life: rnd(1, 2), age: 0, s0: 0.3, s1: 1.1, a: 0.4, c0: [0.5, 0.46, 0.4] });
    }
    const sm = new THREE.Mesh(this.shockGeo, new THREE.MeshBasicMaterial({ color: 0xffe0b0, transparent: true, opacity: 0.6, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }));
    sm.position.set(x, 0.06, y); sm.userData = { t: 0, R };
    this.scene.add(sm); this.shocks.push(sm);
    this.splinters(x, y, z, 10, this.debrisMat, 7);
    if (z < 0.4) {
      const d = new THREE.Mesh(this.decalGeo, this.scorchMat);
      d.position.set(x, 0.012 + this.decals.length * 0.0001, y); d.rotation.y = Math.random() * 6.28;
      d.scale.setScalar(R * 1.6);
      this.scene.add(d); this.decals.push(d);
      if (this.decals.length > 60) this.scene.remove(this.decals.shift());
    }
    this.flash(x, y, z + 0.6, 0xff9a40, 60 * R, 0.5, R * 6);
    this.shake = Math.min(1.2, this.shake + 0.35 * R);
    this.audio?.explosion(x, y, R);
  }

  splinters(x, y, z, n, mat, speed = 4) {
    for (let i = 0; i < n; i++) {
      const m = new THREE.Mesh(this.debrisGeo[i % 3], mat);
      m.castShadow = true;
      m.position.set(x, z + 0.1, y);
      const [rx, ry, rz] = sph(1);
      m.userData = { v: new THREE.Vector3(rx * speed, Math.abs(rz) * speed + 2, ry * speed), w: new THREE.Vector3(rnd(-15, 15), rnd(-15, 15), rnd(-15, 15)), life: rnd(2.5, 4), t: 0, smoke: Math.random() < 0.3 };
      this.scene.add(m); this.debris.push(m);
    }
  }

  crateBurst(tx, ty) {
    this.splinters(tx + 0.5, ty + 0.5, 0.4, 14, this.woodMat, 5);
    for (let i = 0; i < 16; i++)
      this.smoke.add({ x: tx + rnd(0.1, 0.9), y: ty + rnd(0.1, 0.9), z: rnd(0.1, 0.7), vx: rnd(-1, 1), vy: rnd(-1, 1), vz: rnd(0.2, 1), drag: 2, life: rnd(1, 2), age: 0, s0: 0.3, s1: 1.0, a: 0.5, c0: [0.55, 0.45, 0.33] });
    this.audio?.crate(tx, ty);
  }

  robotDeath(x, y, h, color, cls = 'gunner') {
    this.explosion(x, y, h * 0.6, 1.3);
    this.audio?.robotScream?.(x, y, cls);
    for (let k = 1; k <= 3; k++) {
      this.schedule(() => {
        const ox = x + rnd(-0.2, 0.2), oy = y + rnd(-0.2, 0.2);
        for (let i = 0; i < 20; i++) {
          const [rx, ry, rz] = sph(1);
          this.add.add({ x: ox, y: oy, z: h * 0.5, vx: rx * 4, vy: ry * 4, vz: Math.abs(rz) * 5, g: 9.8, bounce: true, life: rnd(0.4, 1), age: 0, s0: 0.06, c0: [0.6, 0.85, 1], c1: [1, 0.4, 0.1] });
        }
        this.flash(ox, oy, h * 0.5, color, 8, 0.12, 4);
        this.audio?.zap(ox, oy);
      }, k * 180 + Math.random() * 120);
    }
  }

  smolder(x, y, z, heavy) {
    if (Math.random() > (heavy ? 0.5 : 0.15)) return;
    this.smoke.add({ x: x + rnd(-0.1, 0.1), y: y + rnd(-0.1, 0.1), z, vx: rnd(-0.1, 0.1) + 0.15, vy: rnd(-0.1, 0.1), vz: rnd(0.4, 0.9), drag: 0.5, life: rnd(1.6, 3), age: 0, s0: 0.15, s1: heavy ? 0.9 : 0.5, a: heavy ? 0.45 : 0.3, c0: [0.15, 0.15, 0.15], c1: [0.35, 0.35, 0.35], fadeIn: 0.2 });
    if (heavy && Math.random() < 0.3) this.fire.add({ x, y, z: z - 0.05, vx: 0, vy: 0, vz: rnd(0.4, 0.8), life: rnd(0.2, 0.4), age: 0, s0: 0.2, s1: 0.05, c0: [1, 0.6, 0.2] });
  }

  flarePlume(x, y, z, intensity = 1) {
    if (Math.random() < 0.75 * intensity) {
      this.fire.add({
        x: x + rnd(-0.15, 0.15),
        y: y + rnd(-0.15, 0.15),
        z: z + rnd(0, 0.2),
        vx: rnd(-0.35, 0.55),
        vy: rnd(-0.35, 0.35),
        vz: rnd(1.8, 3.8) * intensity,
        drag: 1.8,
        life: rnd(0.28, 0.65),
        age: 0,
        s0: 0.42 * intensity,
        s1: 0.12,
        c0: [1, 0.92, 0.55],
        c1: [0.95, 0.22, 0.02],
      });
    }
    if (Math.random() < 0.45 * intensity) {
      this.smoke.add({
        x: x + rnd(-0.2, 0.2),
        y: y + rnd(-0.2, 0.2),
        z: z + 0.45,
        vx: rnd(0.2, 0.85),
        vy: rnd(-0.3, 0.3),
        vz: rnd(1.2, 2.4),
        drag: 0.6,
        life: rnd(2.0, 3.8),
        age: 0,
        s0: 0.35 * intensity,
        s1: 1.45 * intensity,
        a: 0.5,
        c0: [0.12, 0.11, 0.1],
        c1: [0.28, 0.27, 0.26],
        fadeIn: 0.2,
      });
    }
  }

  sakuraPetal(x, y, z) {
    if (Math.random() > 0.28) return;
    this.add.add({
      x: x + rnd(-0.9, 0.9),
      y: y + rnd(-0.9, 0.9),
      z: z + rnd(-0.2, 0.4),
      vx: rnd(0.25, 0.65),
      vy: rnd(-0.25, 0.35),
      vz: rnd(-0.45, -0.22),
      drag: 0.2,
      life: rnd(2.2, 3.8),
      age: 0,
      s0: rnd(0.05, 0.085),
      s1: 0.03,
      c0: [1.0, 0.72, 0.84],
      c1: [1.0, 0.86, 0.92],
      fadeIn: 0.2,
    });
  }

  rocketTrail(x, y, z) {
    this.fire.add({ x, y, z, vx: rnd(-0.2, 0.2), vy: rnd(-0.2, 0.2), vz: rnd(-0.2, 0.2), drag: 3, life: 0.12, age: 0, s0: 0.28, s1: 0.05, c0: [1, 0.8, 0.4] });
    this.smoke.add({ x, y, z, vx: rnd(-0.2, 0.2), vy: rnd(-0.2, 0.2), vz: rnd(0.05, 0.3), drag: 1, life: rnd(1.2, 2.2), age: 0, s0: 0.12, s1: 0.55, a: 0.45, c0: [0.75, 0.73, 0.7], fadeIn: 0.05 });
  }
  grenadeTrail(x, y, z) {
    if (Math.random() < 0.6) this.smoke.add({ x, y, z, vx: 0, vy: 0, vz: 0.1, drag: 1, life: 0.6, age: 0, s0: 0.05, s1: 0.2, a: 0.3, c0: [0.8, 0.8, 0.8] });
  }
  pickup(x, y, color) {
    for (let i = 0; i < 40; i++) {
      const a = Math.random() * Math.PI * 2;
      this.add.add({ x: x + Math.cos(a) * 0.3, y: y + Math.sin(a) * 0.3, z: rnd(0, 0.3), vx: Math.cos(a) * 0.4, vy: Math.sin(a) * 0.4, vz: rnd(1.5, 3.5), drag: 1, life: rnd(0.6, 1.2), age: 0, s0: 0.08, c0: color });
    }
    this.flash(x, y, 1, 0x88ffee, 8, 0.4, 4);
  }

  update(dt) {
    this.add.update(dt); this.fire.update(dt); this.smoke.update(dt);
    for (const l of this.lights) {
      if (l.userData.t > 0) { l.userData.t -= dt; l.intensity = l.userData.i * Math.max(0, l.userData.t / l.userData.dur) ** 1.5; }
      else l.intensity = 0;
    }
    this.tracers = this.tracers.filter(m => {
      const u = m.userData;
      u.t += dt;
      if (u.beam) {
        m.material.opacity = 1 - u.t / u.life;
        m.scale.x = m.scale.y = 1 + u.t * 4;
        if (u.t >= u.life) { this.scene.remove(m); m.geometry.dispose(); m.material.dispose(); return false; }
        return true;
      }
      const head = Math.min(u.len, u.t * u.speed), tail = Math.max(0, head - u.seg);
      if (tail >= u.len) { this.scene.remove(m); m.geometry.dispose(); m.material.dispose(); return false; }
      const dir = new THREE.Vector3().subVectors(u.b, u.a).normalize();
      m.position.copy(u.a).addScaledVector(dir, (head + tail) / 2);
      m.scale.z = Math.max(0.001, head - tail);
      return true;
    });
    this.shocks = this.shocks.filter(s => {
      s.userData.t += dt;
      const t = s.userData.t / 0.35;
      s.scale.setScalar(0.2 + t * s.userData.R * 1.4);
      s.material.opacity = 0.6 * (1 - t);
      if (t >= 1) { this.scene.remove(s); s.material.dispose(); return false; }
      return true;
    });
    this.debris = this.debris.filter(m => {
      const u = m.userData;
      u.t += dt;
      if (m.position.y > 0.03 || u.v.y > 0) {
        u.v.y -= 9.8 * dt;
        m.position.addScaledVector(u.v, dt);
        m.rotation.x += u.w.x * dt; m.rotation.y += u.w.y * dt; m.rotation.z += u.w.z * dt;
        if (m.position.y < 0.03) { m.position.y = 0.03; u.v.multiplyScalar(0.3); u.v.y = Math.abs(u.v.y) > 0.4 ? -u.v.y * 0.5 : 0; u.w.multiplyScalar(0.4); }
        if (u.smoke && Math.random() < 0.5) this.smoke.add({ x: m.position.x, y: m.position.z, z: m.position.y, vx: 0, vy: 0, vz: 0.2, drag: 1, life: 0.8, age: 0, s0: 0.06, s1: 0.25, a: 0.4, c0: [0.2, 0.2, 0.2] });
      }
      if (u.t > u.life + 6) { this.scene.remove(m); return false; }
      return true;
    });
    this.shake = Math.max(0, this.shake - dt * 2.5);
  }
}

// ---------------------------------------------------------------------------
// Procedural audio (WebAudio, no samples)
// ---------------------------------------------------------------------------
export class Audio {
  constructor() { this.ctx = null; this.enabled = true; this.listener = { x: 20, y: 20 }; this.last = {}; }
  init() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
      return;
    }
    try {
      this.ctx = new (window.AudioContext || window.webkitAudioContext)();
      if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
      this.master = this.ctx.createGain(); this.master.gain.value = 0.55;
      const comp = this.ctx.createDynamicsCompressor();
      this.master.connect(comp); comp.connect(this.ctx.destination);
      const len = this.ctx.sampleRate * 2;
      this.noise = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const d = this.noise.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
      this.brown = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const b = this.brown.getChannelData(0); let l = 0;
      for (let i = 0; i < len; i++) { l = (l + 0.02 * (Math.random() * 2 - 1)) / 1.02; b[i] = l * 3.5; }
    } catch { this.ctx = null; }
  }
  ok(key, gap) { const t = performance.now(); if (this.last[key] && t - this.last[key] < gap) return false; this.last[key] = t; return true; }
  out(x, y) {
    const c = this.ctx;
    if (c.state === 'suspended') c.resume().catch(() => {});
    const g = c.createGain();
    const d = x === undefined ? 0 : Math.hypot(x - this.listener.x, y - this.listener.y);
    g.gain.value = 1 / (1 + d * 0.035);
    if (c.createStereoPanner && x !== undefined) {
      const p = c.createStereoPanner(); p.pan.value = Math.max(-0.8, Math.min(0.8, (x - this.listener.x) / 22));
      g.connect(p); p.connect(this.master);
    } else g.connect(this.master);
    return g;
  }
  noiseBurst({ x, y, dur = 0.1, freq = 2000, q = 1, type = 'bandpass', vol = 0.5, brown = false, attack = 0.002, sweep = null }) {
    if (!this.ctx || !this.enabled) return;
    const c = this.ctx, t = c.currentTime;
    const s = c.createBufferSource(); s.buffer = brown ? this.brown : this.noise;
    s.playbackRate.value = 0.8 + Math.random() * 0.4;
    const f = c.createBiquadFilter(); f.type = type; f.frequency.value = freq; f.Q.value = q;
    if (sweep) f.frequency.exponentialRampToValueAtTime(sweep, t + dur);
    const g = c.createGain();
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(vol, t + attack); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    s.connect(f); f.connect(g); g.connect(this.out(x, y));
    s.start(t, Math.random()); s.stop(t + dur + 0.05);
  }
  tone({ x, y, f0, f1, dur, type = 'sine', vol = 0.3 }) {
    if (!this.ctx || !this.enabled) return;
    const c = this.ctx, t = c.currentTime;
    const o = c.createOscillator(); o.type = type; o.frequency.setValueAtTime(f0, t); o.frequency.exponentialRampToValueAtTime(Math.max(1, f1), t + dur);
    const g = c.createGain(); g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g); g.connect(this.out(x, y)); o.start(t); o.stop(t + dur + 0.02);
  }
  shot(weapon, x, y) {
    if (!this.ok('shot' + weapon, 35)) return;
    switch (weapon) {
      case 'smg': this.noiseBurst({ x, y, dur: 0.07, freq: 2600, q: 0.8, vol: 0.35 }); this.tone({ x, y, f0: 900, f1: 200, dur: 0.05, type: 'square', vol: 0.05 }); break;
      case 'mg': this.noiseBurst({ x, y, dur: 0.09, freq: 1500, q: 0.7, vol: 0.45 }); this.noiseBurst({ x, y, dur: 0.12, freq: 200, type: 'lowpass', vol: 0.4, brown: true }); break;
      case 'rifle':
        this.tone({ x, y, f0: 2400, f1: 120, dur: 0.35, type: 'sawtooth', vol: 0.12 });
        this.noiseBurst({ x, y, dur: 0.4, freq: 4000, q: 0.5, vol: 0.4, sweep: 300 });
        this.noiseBurst({ x, y, dur: 0.3, freq: 150, type: 'lowpass', vol: 0.6, brown: true });
        break;
      case 'grenade': this.noiseBurst({ x, y, dur: 0.18, freq: 300, type: 'lowpass', vol: 0.7, brown: true }); this.tone({ x, y, f0: 160, f1: 60, dur: 0.15, vol: 0.3 }); break;
      case 'rocket': this.noiseBurst({ x, y, dur: 0.7, freq: 900, q: 0.4, vol: 0.5, sweep: 3000, attack: 0.03 }); this.noiseBurst({ x, y, dur: 0.3, freq: 200, type: 'lowpass', vol: 0.5, brown: true }); break;
    }
  }
  explosion(x, y, R = 1) {
    this.noiseBurst({ x, y, dur: 1.6 + R * 0.4, freq: 600, type: 'lowpass', vol: 1.0, brown: true, sweep: 60 });
    this.noiseBurst({ x, y, dur: 0.5, freq: 2500, q: 0.4, vol: 0.4, sweep: 200 });
    this.tone({ x, y, f0: 90, f1: 28, dur: 0.9, vol: 0.6 });
  }
  ricochet(metal, x, y) {
    if (!this.ok('ric', 50)) return;
    if (metal) { this.tone({ x, y, f0: 3000 + Math.random() * 2000, f1: 1500, dur: 0.12, type: 'triangle', vol: 0.08 }); this.noiseBurst({ x, y, dur: 0.05, freq: 5000, q: 2, vol: 0.2 }); }
    else if (Math.random() < 0.3) this.tone({ x, y, f0: 2500 + Math.random() * 1500, f1: 900, dur: 0.25, type: 'sine', vol: 0.05 });
    else this.noiseBurst({ x, y, dur: 0.06, freq: 1200, vol: 0.15 });
  }
  crate(x, y) { this.noiseBurst({ x, y, dur: 0.4, freq: 700, q: 0.6, vol: 0.6 }); this.noiseBurst({ x, y, dur: 0.2, freq: 180, type: 'lowpass', vol: 0.5, brown: true }); }
  zap(x, y) { this.tone({ x, y, f0: 1800, f1: 80, dur: 0.2, type: 'sawtooth', vol: 0.08 }); this.noiseBurst({ x, y, dur: 0.15, freq: 3500, q: 1.5, vol: 0.25 }); }
  step(x, y, cls = 'gunner') {
    if (!this.ctx) this.init();
    if (!this.ctx || !this.enabled) return;
    if (!this.ok('step_' + cls, 65)) return;
    if (cls === 'scout') {
      // Light, nimble, higher-pitched metallic footstep + quick servo whir
      this.noiseBurst({ x, y, dur: 0.08, freq: 1150, q: 1.5, type: 'bandpass', vol: 0.28, sweep: 650 });
      this.tone({ x, y, f0: 680, f1: 310, dur: 0.07, type: 'triangle', vol: 0.20 });
      this.tone({ x, y, f0: 420, f1: 580, dur: 0.055, type: 'sine', vol: 0.11 });
    } else if (cls === 'robohound') {
      // Fast quadruped metallic paw-claws
      this.noiseBurst({ x, y, dur: 0.065, freq: 1450, q: 1.8, type: 'bandpass', vol: 0.25 });
      this.tone({ x, y, f0: 760, f1: 380, dur: 0.055, type: 'triangle', vol: 0.16 });
    } else if (cls === 'sniper') {
      // Medium tactical stride + precision servo click
      this.noiseBurst({ x, y, dur: 0.10, freq: 580, type: 'lowpass', vol: 0.34, brown: true, sweep: 220 });
      this.tone({ x, y, f0: 360, f1: 135, dur: 0.09, type: 'triangle', vol: 0.22 });
      this.tone({ x, y, f0: 290, f1: 410, dur: 0.07, type: 'sawtooth', vol: 0.07 });
    } else if (cls === 'rocketeer') {
      // Massive heavy-armor hydraulic stomp + deep sub-bass thud
      this.noiseBurst({ x, y, dur: 0.16, freq: 240, type: 'lowpass', vol: 0.52, brown: true, sweep: 75 });
      this.tone({ x, y, f0: 135, f1: 38, dur: 0.15, type: 'sine', vol: 0.38 });
      this.tone({ x, y, f0: 175, f1: 235, dur: 0.11, type: 'sawtooth', vol: 0.10 });
    } else {
      // Gunner / Grenadier medium-heavy armored mech step + hydraulic piston
      this.noiseBurst({ x, y, dur: 0.13, freq: 360, type: 'lowpass', vol: 0.42, brown: true, sweep: 110 });
      this.tone({ x, y, f0: 195, f1: 62, dur: 0.12, type: 'sine', vol: 0.28 });
      this.tone({ x, y, f0: 240, f1: 330, dur: 0.085, type: 'sawtooth', vol: 0.08 });
    }
  }
  servo(x, y) { if (this.ok('servo', 200)) this.tone({ x, y, f0: 380, f1: 520, dur: 0.18, type: 'sawtooth', vol: 0.06 }); }

  // Dramatic vocoder / FM robotic death scream when a robot is destroyed ("WAAAAH-EEE-OOOwww!")
  robotScream(x, y, cls = 'gunner') {
    if (!this.ctx) this.init();
    if (!this.ctx || !this.enabled) return;
    const c = this.ctx, t = c.currentTime;
    const outNode = this.out(x, y);
    const pitchScale = cls === 'scout' ? 1.28 : cls === 'robohound' ? 1.35 : cls === 'rocketeer' ? 0.78 : 1.0;

    // Carrier 1 & 2: detuned sawtooth + square vocal cords
    const o1 = c.createOscillator();
    const o2 = c.createOscillator();
    o1.type = 'sawtooth';
    o2.type = 'square';

    // Anguished wail contour: spike up then plunge down in pitch
    const fStart = 720 * pitchScale;
    o1.frequency.setValueAtTime(fStart, t);
    o1.frequency.exponentialRampToValueAtTime(1180 * pitchScale, t + 0.14);
    o1.frequency.exponentialRampToValueAtTime(640 * pitchScale, t + 0.34);
    o1.frequency.exponentialRampToValueAtTime(920 * pitchScale, t + 0.48);
    o1.frequency.exponentialRampToValueAtTime(85 * pitchScale, t + 0.98);

    o2.frequency.setValueAtTime(fStart * 0.505, t);
    o2.frequency.exponentialRampToValueAtTime(590 * pitchScale, t + 0.14);
    o2.frequency.exponentialRampToValueAtTime(325 * pitchScale, t + 0.34);
    o2.frequency.exponentialRampToValueAtTime(465 * pitchScale, t + 0.48);
    o2.frequency.exponentialRampToValueAtTime(42 * pitchScale, t + 0.98);

    // Fast vibrato / circuit warble LFO on pitch
    const lfo = c.createOscillator();
    const lfoGain = c.createGain();
    lfo.frequency.setValueAtTime(34, t);
    lfo.frequency.linearRampToValueAtTime(12, t + 0.95);
    lfoGain.gain.setValueAtTime(65 * pitchScale, t);
    lfo.connect(lfoGain);
    lfoGain.connect(o1.frequency);
    lfoGain.connect(o2.frequency);

    // Vocal formant resonant filter ("AAAH -> EEE -> OOO")
    const formant = c.createBiquadFilter();
    formant.type = 'bandpass';
    formant.Q.value = 3.2;
    formant.frequency.setValueAtTime(1100 * pitchScale, t);
    formant.frequency.exponentialRampToValueAtTime(1850 * pitchScale, t + 0.18);
    formant.frequency.exponentialRampToValueAtTime(880 * pitchScale, t + 0.55);
    formant.frequency.exponentialRampToValueAtTime(240, t + 0.98);

    const g = c.createGain();
    g.gain.setValueAtTime(0.001, t);
    g.gain.exponentialRampToValueAtTime(0.46, t + 0.03);
    g.gain.setValueAtTime(0.44, t + 0.52);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 1.02);

    o1.connect(formant);
    o2.connect(formant);
    formant.connect(g);
    g.connect(outNode);

    o1.start(t); o2.start(t); lfo.start(t);
    o1.stop(t + 1.05); o2.stop(t + 1.05); lfo.stop(t + 1.05);

    // High-voltage circuit overload screech burst
    this.noiseBurst({ x, y, dur: 0.55, freq: 2400 * pitchScale, q: 2.5, type: 'bandpass', vol: 0.32, sweep: 320 });
  }

  // Expressive vocoder / formant robotic belly-laugh ("MWUA-HA-HA-HA-HAAA!") when a robot kills an enemy
  robotLaugh(x, y) {
    if (!this.ctx) this.init();
    if (!this.ctx || !this.enabled) return;
    // 5 expressive laugh syllables: menacing intro chuckle + 4 booming "HA!" bursts
    const syllables = [
      { delay: 0,   f0: 290, fPeak: 380, f1: 240, dur: 0.12, formant0: 750,  formant1: 1050, vol: 0.34 },
      { delay: 135, f0: 440, fPeak: 540, f1: 310, dur: 0.14, formant0: 1150, formant1: 780,  vol: 0.42 },
      { delay: 295, f0: 410, fPeak: 500, f1: 285, dur: 0.14, formant0: 1100, formant1: 740,  vol: 0.42 },
      { delay: 455, f0: 380, fPeak: 470, f1: 260, dur: 0.15, formant0: 1050, formant1: 700,  vol: 0.44 },
      { delay: 625, f0: 460, fPeak: 580, f1: 210, dur: 0.28, formant0: 1250, formant1: 620,  vol: 0.46 },
    ];
    for (const s of syllables) {
      setTimeout(() => {
        if (!this.ctx || !this.enabled) return;
        const c = this.ctx, t = c.currentTime;
        const outNode = this.out(x, y);

        // Dual vocal oscillators (sawtooth + sub-octave square) + throat growl LFO
        const o1 = c.createOscillator();
        const o2 = c.createOscillator();
        o1.type = 'sawtooth';
        o2.type = 'square';

        o1.frequency.setValueAtTime(s.f0, t);
        o1.frequency.exponentialRampToValueAtTime(s.fPeak, t + s.dur * 0.28);
        o1.frequency.exponentialRampToValueAtTime(s.f1, t + s.dur);

        o2.frequency.setValueAtTime(s.f0 * 0.5, t);
        o2.frequency.exponentialRampToValueAtTime(s.fPeak * 0.5, t + s.dur * 0.28);
        o2.frequency.exponentialRampToValueAtTime(s.f1 * 0.5, t + s.dur);

        // Metallic vocoder throat modulation (48 Hz)
        const mod = c.createOscillator();
        const modG = c.createGain();
        mod.type = 'sine';
        mod.frequency.value = 48;
        modG.gain.value = 28;
        mod.connect(modG);
        modG.connect(o1.frequency);

        // Vowel formant filter ("HAAA")
        const filter = c.createBiquadFilter();
        filter.type = 'bandpass';
        filter.Q.value = 2.6;
        filter.frequency.setValueAtTime(s.formant0, t);
        filter.frequency.exponentialRampToValueAtTime(s.formant1, t + s.dur);

        const g = c.createGain();
        g.gain.setValueAtTime(0.001, t);
        g.gain.exponentialRampToValueAtTime(s.vol, t + 0.018);
        g.gain.exponentialRampToValueAtTime(0.0001, t + s.dur + 0.02);

        o1.connect(filter);
        o2.connect(filter);
        filter.connect(g);
        g.connect(outNode);

        o1.start(t); o2.start(t); mod.start(t);
        o1.stop(t + s.dur + 0.03); o2.stop(t + s.dur + 0.03); mod.stop(t + s.dur + 0.03);

        // Aspirated "H-" breath burst at the start of each laugh syllable
        this.noiseBurst({ x, y, dur: 0.035, freq: 1600, q: 1.5, type: 'bandpass', vol: s.vol * 0.35 });
      }, s.delay);
    }
  }

  // Restorative chime for Health Kits & Team Health Care Package
  heal(x, y) {
    if (!this.ctx || !this.enabled) return;
    [587, 784, 987, 1175].forEach((f, i) => {
      setTimeout(() => this.tone({ x, y, f0: f, f1: f * 1.04, dur: 0.14, type: 'triangle', vol: 0.18 }), i * 65);
    });
  }

  // Seismic rumble when Storm sector collapses into a bottomless pit
  stormCrumble() {
    if (!this.ctx || !this.enabled) return;
    this.noiseBurst({ dur: 2.2, freq: 240, type: 'lowpass', vol: 0.95, brown: true, attack: 0.08, sweep: 45 });
    this.tone({ f0: 75, f1: 24, dur: 1.8, type: 'sawtooth', vol: 0.35 });
  }

  // Airplane / Jet flyby audio for Care Package & Air Strike
  airplaneFlyby(jet = false) {
    if (!this.ctx || !this.enabled) return;
    this.noiseBurst({
      dur: jet ? 2.2 : 2.8,
      freq: jet ? 950 : 380,
      q: 0.7,
      type: 'bandpass',
      vol: 0.48,
      brown: !jet,
      attack: 0.4,
      sweep: jet ? 220 : 140,
    });
  }

  // High-voltage Tesla discharge sound for ElectroBot
  teslaZap(x, y) {
    if (!this.ctx || !this.enabled) return;
    this.tone({ x, y, f0: 2400, f1: 140, dur: 0.28, type: 'sawtooth', vol: 0.18 });
    this.tone({ x, y, f0: 960, f1: 60, dur: 0.32, type: 'square', vol: 0.12 });
    this.noiseBurst({ x, y, dur: 0.24, freq: 4200, q: 1.8, vol: 0.35, sweep: 600 });
  }

  // Mechanical bark/howl when RoboHound is deployed or locks onto an enemy
  houndBark(x, y) {
    if (!this.ctx || !this.enabled) return;
    this.tone({ x, y, f0: 360, f1: 640, dur: 0.11, type: 'sawtooth', vol: 0.18 });
    setTimeout(() => this.tone({ x, y, f0: 520, f1: 210, dur: 0.15, type: 'square', vol: 0.16 }), 95);
  }

  ui(kind = 'click') {
    if (!this.ctx) return;
    if (kind === 'click') this.tone({ f0: 1200, f1: 900, dur: 0.05, type: 'square', vol: 0.04 });
    else if (kind === 'ok') { this.tone({ f0: 600, f1: 600, dur: 0.08, type: 'triangle', vol: 0.1 }); setTimeout(() => this.tone({ f0: 900, f1: 900, dur: 0.12, type: 'triangle', vol: 0.1 }), 80); }
    else if (kind === 'bad') this.tone({ f0: 220, f1: 140, dur: 0.18, type: 'square', vol: 0.06 });
    else if (kind === 'score') [523, 659, 784, 1046].forEach((f, i) => setTimeout(() => this.tone({ f0: f, f1: f, dur: 0.15, type: 'triangle', vol: 0.12 }), i * 90));
  }
}

// ---------------------------------------------------------------------------
// Game Soundtrack Music Player (Main Theme + 3 Map Soundtracks, low volume + toggle)
// ---------------------------------------------------------------------------
export const MUSIC_TRACKS = {
  menu: './audio/Sporkets.mp3',
  suburbs: './audio/Rust_Belt_Suburb.mp3',
  japan: './audio/Sakura_Valley.mp3',
  oilrig: './audio/Deepwater_Rig.mp3',
  office: './audio/Office_Floor.mp3?v=2',
};

export class MusicPlayer {
  constructor() {
    this.mode = 'normal'; // 'normal' (100%), 'quiet' (50%), 'off' (0%)
    this.enabled = true;
    this.baseVolume = 0.18; // Normal volume kept unobtrusive during gameplay
    this.volume = this.baseVolume;
    this.currentKey = null;
    this.audioEl = null;
    this.tracks = new Map();
    this._unlocked = false;

    const unlock = () => {
      this._unlocked = true;
      if (this.enabled && this.currentKey) {
        this._playCurrent();
      }
    };
    if (typeof window !== 'undefined') {
      window.addEventListener('pointerdown', unlock, { Passive: true });
      window.addEventListener('keydown', unlock, { Passive: true });
    }
  }

  _getTrack(key) {
    const src = MUSIC_TRACKS[key] || MUSIC_TRACKS.menu;
    if (!this.tracks.has(key) && typeof window !== 'undefined' && typeof window.Audio !== 'undefined') {
      const el = new window.Audio(src);
      el.loop = true;
      el.volume = this.volume;
      el.preload = 'auto';
      this.tracks.set(key, el);
    }
    return this.tracks.get(key) || null;
  }

  play(key = 'menu') {
    if (!MUSIC_TRACKS[key]) key = 'menu';
    if (this.currentKey === key && this.audioEl && !this.audioEl.paused && this.enabled) {
      this.audioEl.volume = this.volume;
      return;
    }
    if (this.audioEl && this.currentKey !== key) {
      try {
        this.audioEl.pause();
        this.audioEl.currentTime = 0;
      } catch {}
    }
    this.currentKey = key;
    this.audioEl = this._getTrack(key);
    if (this.enabled) {
      this._playCurrent();
    }
  }

  _playCurrent() {
    if (!this.audioEl || !this.enabled) return;
    this.audioEl.volume = this.volume;
    const p = this.audioEl.play();
    if (p && typeof p.catch === 'function') {
      p.catch(() => {});
    }
  }

  setMode(mode) {
    if (mode === true) mode = 'normal';
    else if (mode === false) mode = 'off';
    if (!['normal', 'quiet', 'off'].includes(mode)) mode = 'normal';
    this.mode = mode;
    this.enabled = mode !== 'off';
    // Quiet is 30% quieter than before (0.5 * 0.7 = 0.35 of baseVolume)
    this.volume = mode === 'normal' ? this.baseVolume : mode === 'quiet' ? this.baseVolume * 0.35 : 0;
    for (const el of this.tracks.values()) {
      el.volume = this.volume;
    }
    if (!this.enabled) {
      if (this.audioEl) {
        try { this.audioEl.pause(); } catch {}
      }
    } else {
      if (!this.currentKey) this.currentKey = 'menu';
      this.audioEl = this._getTrack(this.currentKey);
      this._playCurrent();
    }
    return this.mode;
  }

  toggle(forceState = null) {
    if (forceState !== null) {
      return this.setMode(forceState);
    }
    const order = ['normal', 'quiet', 'off'];
    const next = order[(order.indexOf(this.mode) + 1) % order.length];
    return this.setMode(next);
  }
}
