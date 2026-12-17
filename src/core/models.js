// Procedural + Blender GLB articulated robot models & animation rig.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const MODEL_CLASSES = ['scout', 'gunner', 'sniper', 'grenadier', 'rocketeer', 'robohound', 'electrobot'];
const glbCache = new Map();

export async function preloadRobotModels() {
  const loader = new GLTFLoader();
  await Promise.all(
    MODEL_CLASSES.map(async (cls) => {
      try {
        const gltf = await loader.loadAsync(`./assets/models/${cls}.glb`);
        glbCache.set(cls, gltf.scene);
      } catch (err) {
        console.warn(`[models] Falling back to procedural for ${cls}:`, err?.message || err);
      }
    })
  );
}

function mapRobotMat(mat, M, ghost) {
  const matName = mat?.name || '';
  if (matName.startsWith('TeamArmor')) return M.armor;
  if (matName.startsWith('TeamGlow')) return M.glow;
  if (matName.startsWith('DarkSteel')) return M.dark;
  if (matName.startsWith('LightPlate')) return M.plate;
  if (matName.startsWith('Hazard')) return M.hazard;
  if (matName.startsWith('Brass')) return M.brass;
  if (matName.startsWith('OpticRed')) return M.lens;
  return ghost ? M.armor : mat;
}

let _robotVertexMat = null;
function getRobotVertexMat() {
  if (!_robotVertexMat) {
    _robotVertexMat = new THREE.MeshMatcapMaterial({
      color: 0xffffff,
      vertexColors: true,
      matcap: armorMatcapTexture(),
    });
  }
  return _robotVertexMat;
}

const fusedLimbGeoCache = new Map();

function getFusedRobotLimbGeo(cls, meshObj, armorCol, glowCol) {
  const armorHex = typeof armorCol === 'number' ? armorCol.toString(16) : (armorCol?.getHexString ? armorCol.getHexString() : String(armorCol));
  const cacheKey = `${cls}|${meshObj.name}|${armorHex}`;
  if (fusedLimbGeoCache.has(cacheKey)) {
    return fusedLimbGeoCache.get(cacheKey);
  }

  const geo = meshObj.geometry;
  const nonIndexed = geo.index ? geo.toNonIndexed() : geo.clone();
  const posAttr = nonIndexed.getAttribute('position');
  const count = posAttr.count;

  const oldColorAttr = nonIndexed.getAttribute('color');
  const colors = new Float32Array(count * 3);
  if (oldColorAttr) {
    for (let i = 0; i < count; i++) {
      colors[i * 3] = oldColorAttr.getX(i);
      colors[i * 3 + 1] = oldColorAttr.getY(i);
      colors[i * 3 + 2] = oldColorAttr.getZ(i);
    }
  } else {
    colors.fill(1.0);
  }

  const mat = meshObj.material;
  const groups = nonIndexed.groups;

  if (Array.isArray(mat) && groups && groups.length > 0) {
    for (const group of groups) {
      const gMat = mat[group.materialIndex];
      const matName = gMat?.name || '';
      const isArmor = matName.startsWith('TeamArmor');
      const isGlow = matName.startsWith('TeamGlow');
      if (isArmor || isGlow) {
        const col = isArmor ? armorCol : glowCol;
        const start = group.start;
        const end = Math.min(start + group.count, count);
        for (let i = start; i < end; i++) {
          colors[i * 3] = col.r;
          colors[i * 3 + 1] = col.g;
          colors[i * 3 + 2] = col.b;
        }
      }
    }
  } else if (mat) {
    const singleMat = Array.isArray(mat) ? mat[0] : mat;
    const matName = singleMat?.name || '';
    const isArmor = matName.startsWith('TeamArmor');
    const isGlow = matName.startsWith('TeamGlow');
    if (isArmor || isGlow) {
      const col = isArmor ? armorCol : glowCol;
      for (let i = 0; i < count; i++) {
        colors[i * 3] = col.r;
        colors[i * 3 + 1] = col.g;
        colors[i * 3 + 2] = col.b;
      }
    }
  }

  nonIndexed.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  nonIndexed.clearGroups();
  fusedLimbGeoCache.set(cacheKey, nonIndexed);
  return nonIndexed;
}

const ghostBasicMatCache = new Map();
function getGhostBasicMat(hex) {
  if (ghostBasicMatCache.has(hex)) return ghostBasicMatCache.get(hex);
  const m = new THREE.MeshBasicMaterial({
    color: hex,
    transparent: true,
    opacity: 0.42,
    depthWrite: false,
  });
  ghostBasicMatCache.set(hex, m);
  return m;
}

const ghostGeoCache = new Map();
function getGhostMergedGeo(cls) {
  if (ghostGeoCache.has(cls)) return ghostGeoCache.get(cls);
  const src = glbCache.get(cls);
  if (!src) return null;
  src.updateMatrixWorld(true);
  const rootInv = src.matrixWorld.clone().invert();
  const geos = [];
  src.traverse((o) => {
    if (o.isMesh && o.geometry) {
      const g = o.geometry.index ? o.geometry.toNonIndexed() : o.geometry.clone();
      const relMat = o.matrixWorld.clone().premultiply(rootInv);
      g.applyMatrix4(relMat);
      for (const attrName of Object.keys(g.attributes)) {
        if (attrName !== 'position') g.deleteAttribute(attrName);
      }
      geos.push(g);
    }
  });
  if (geos.length === 0) return null;
  const merged = mergeGeometries(geos, false);
  for (const g of geos) g.dispose();
  ghostGeoCache.set(cls, merged);
  return merged;
}

function applyGlbMaterials(rootObj, M, opts = {}, cls = '', teamHex = null) {
  const isGhost = !!opts.ghost;
  const cName = cls || opts.cls;
  const hex = (teamHex !== null && teamHex !== undefined) ? teamHex : (opts.teamHex !== undefined ? opts.teamHex : null);
  const armorCol = (M && M.armor && M.armor.color) ? M.armor.color : (hex != null ? new THREE.Color(hex).lerp(new THREE.Color(0xb8c0cc), 0.28) : new THREE.Color(0xffffff));
  const glowCol = (M && M.glow && M.glow.color) ? M.glow.color : (hex != null ? new THREE.Color(hex) : new THREE.Color(0x39d0ff));
  const robotMat = getRobotVertexMat();

  rootObj.traverse((o) => {
    if (!o.isMesh) return;
    o.castShadow = !isGhost;
    o.receiveShadow = !isGhost;
    if (isGhost) {
      if (Array.isArray(o.material)) {
        o.material = o.material.map(m => mapRobotMat(m, M, true));
      } else if (o.material) {
        o.material = mapRobotMat(o.material, M, true);
      }
    } else if (cName && hex != null) {
      o.geometry = getFusedRobotLimbGeo(cName, o, armorCol, glowCol);
      o.material = robotMat;
    } else {
      if (Array.isArray(o.material)) {
        o.material = o.material.map(m => mapRobotMat(m, M, false));
      } else if (o.material) {
        o.material = mapRobotMat(o.material, M, false);
      }
    }
  });
}

function buildGlbBiped(cls, teamHex, opts = {}) {
  const D = DIMS[cls] || DIMS.scout;
  const root = new THREE.Group();
  const body = new THREE.Group();
  root.add(body);

  if (opts.ghost) {
    const geo = getGhostMergedGeo(cls);
    if (geo) {
      const mat = getGhostBasicMat(teamHex);
      const ghostMesh = new THREE.Mesh(geo, mat);
      ghostMesh.castShadow = false;
      ghostMesh.receiveShadow = false;
      body.add(ghostMesh);

      const hips = new THREE.Group();
      const torso = new THREE.Group();
      const head = new THREE.Group();
      const legL = new THREE.Group();
      const legR = new THREE.Group();
      const weaponPivot = new THREE.Group();
      const barrels = new THREE.Group();
      const muzzle = new THREE.Object3D();
      const muzzleOffsets = {
        scout: [0.50, 0.01, 0],
        gunner: [0.80, 0.0, 0],
        sniper: [1.10, 0.01, 0],
        grenadier: [0.55, 0.01, 0],
        rocketeer: [0.34, 0.34, 0],
      };
      const mo = muzzleOffsets[cls] || [0.5, 0, 0];
      muzzle.position.set(mo[0], mo[1], mo[2]);
      weaponPivot.add(muzzle);

      const rig = {
        root,
        body,
        hips,
        legs: [legL, legR],
        legL,
        legR,
        torso,
        head,
        weaponPivot,
        muzzle,
        barrels,
        armRig: { r: { upper: new THREE.Group() }, l: { upper: new THREE.Group() } },
        D,
        cls,
        isGlb: true,
        restHipsY: 0.45,
        restWeaponX: 0.10,
        ghostMesh,
        isGhost: true,
      };
      rig.anim = { phase: 0, crouch: 0, recoil: 0, spin: 0, spinV: 0, aimPitch: 0, idleT: Math.random() * 10, headYaw: 0 };
      poseRobot(rig, 0, false);
      return rig;
    }
  }

  const M = teamMaterials(teamHex);
  const model = glbCache.get(cls).clone(true);
  applyGlbMaterials(model, M, opts, cls, teamHex);
  body.add(model);

  const hips = model.getObjectByName('Hips') || model;
  const torso = model.getObjectByName('Torso') || model;
  const head = model.getObjectByName('Head') || new THREE.Group();
  const legL = model.getObjectByName('LegL') || null;
  const legR = model.getObjectByName('LegR') || null;
  const weaponPivot = model.getObjectByName('WeaponPivot') || torso;
  const barrels = model.getObjectByName('Barrels') || null;

  const muzzle = new THREE.Object3D();
  const muzzleOffsets = {
    scout: [0.50, 0.01, 0],
    gunner: [0.80, 0.0, 0],
    sniper: [1.10, 0.01, 0],
    grenadier: [0.55, 0.01, 0],
    rocketeer: [0.34, 0.34, 0],
  };
  const mo = muzzleOffsets[cls] || [0.5, 0, 0];
  muzzle.position.set(mo[0], mo[1], mo[2]);
  weaponPivot.add(muzzle);

  const rig = {
    root,
    body,
    hips,
    legs: [legL, legR].filter(Boolean),
    legL,
    legR,
    torso,
    head,
    weaponPivot,
    muzzle,
    barrels,
    armRig: { r: { upper: new THREE.Group() }, l: { upper: new THREE.Group() } },
    D,
    cls,
    isGlb: true,
    restHipsY: hips.position.y,
    restWeaponX: weaponPivot.position.x,
  };
  rig.anim = { phase: 0, crouch: 0, recoil: 0, spin: 0, spinV: 0, aimPitch: 0, idleT: Math.random() * 10, headYaw: 0 };
  poseRobot(rig, 0, false);
  return rig;
}

function buildGlbRoboHound(teamHex, opts = {}) {
  const root = new THREE.Group();
  const body = new THREE.Group();
  root.add(body);

  if (opts.ghost) {
    const geo = getGhostMergedGeo('robohound');
    if (geo) {
      const mat = getGhostBasicMat(teamHex);
      const ghostMesh = new THREE.Mesh(geo, mat);
      ghostMesh.castShadow = false;
      ghostMesh.receiveShadow = false;
      body.add(ghostMesh);

      const hips = new THREE.Group();
      const torso = new THREE.Group();
      const head = new THREE.Group();
      const weaponPivot = new THREE.Group();
      const legs = [new THREE.Group(), new THREE.Group(), new THREE.Group(), new THREE.Group()];
      const muzzle = new THREE.Object3D();
      muzzle.position.set(0.46, 0.095, 0);
      weaponPivot.add(muzzle);

      const rig = {
        root,
        body,
        hips,
        legs,
        torso,
        head,
        weaponPivot,
        muzzle,
        armRig: { r: { upper: new THREE.Group() }, l: { upper: new THREE.Group() } },
        D: { thigh: 0.24, shin: 0.24, knee: 1, head: 0.8 },
        cls: 'robohound',
        isGlb: true,
        restHipsY: 0.45,
        ghostMesh,
        isGhost: true,
      };
      rig.anim = { phase: 0, crouch: 0, recoil: 0, spin: 0, spinV: 0, aimPitch: 0, idleT: Math.random() * 10, headYaw: 0 };
      poseRoboHound(rig, 0, false);
      return rig;
    }
  }

  const M = teamMaterials(teamHex);
  const model = glbCache.get('robohound').clone(true);
  applyGlbMaterials(model, M, opts, 'robohound', teamHex);
  body.add(model);

  const hips = model.getObjectByName('Hips') || model;
  const torso = model.getObjectByName('Torso') || model;
  const head = model.getObjectByName('Head') || new THREE.Group();
  const weaponPivot = model.getObjectByName('WeaponPivot') || torso;
  const legs = ['LegFL', 'LegFR', 'LegBL', 'LegBR'].map(n => model.getObjectByName(n)).filter(Boolean);

  const muzzle = new THREE.Object3D();
  muzzle.position.set(0.46, 0.095, 0);
  weaponPivot.add(muzzle);

  const rig = {
    root,
    body,
    hips,
    legs,
    torso,
    head,
    weaponPivot,
    muzzle,
    armRig: { r: { upper: new THREE.Group() }, l: { upper: new THREE.Group() } },
    D: { thigh: 0.24, shin: 0.24, knee: 1, head: 0.8 },
    cls: 'robohound',
    isGlb: true,
    restHipsY: hips.position.y,
  };
  rig.anim = { phase: 0, crouch: 0, recoil: 0, spin: 0, spinV: 0, aimPitch: 0, idleT: Math.random() * 10, headYaw: 0 };
  poseRoboHound(rig, 0, false);
  return rig;
}

const geoCache = new Map();
const cached = (key, fn) => { if (!geoCache.has(key)) geoCache.set(key, fn()); return geoCache.get(key); };

// Chamfered box built from an extruded rectangle with bevels; centered at origin.
export function bevelBox(w, h, d, r = 0.02) {
  return cached(`bb${w}|${h}|${d}|${r}`, () => {
    r = Math.min(r, w / 3, h / 3, d / 3);
    const s = new THREE.Shape();
    const iw = w / 2 - r, ih = h / 2 - r;
    s.moveTo(-iw, -ih); s.lineTo(iw, -ih); s.lineTo(iw, ih); s.lineTo(-iw, ih); s.lineTo(-iw, -ih);
    const g = new THREE.ExtrudeGeometry(s, { depth: Math.max(0.001, d - 2 * r), bevelEnabled: true, bevelThickness: r, bevelSize: r, bevelSegments: 2, curveSegments: 1 });
    g.translate(0, 0, -(d - 2 * r) / 2);
    g.computeVertexNormals();
    // planar UVs scaled so panel textures look consistent across sizes
    const p = g.attributes.position, n = g.attributes.normal, uv = g.attributes.uv;
    for (let i = 0; i < p.count; i++) {
      const ax = Math.abs(n.getX(i)), ay = Math.abs(n.getY(i));
      let u, v;
      if (ax > 0.6) { u = p.getZ(i); v = p.getY(i); } else if (ay > 0.6) { u = p.getX(i); v = p.getZ(i); } else { u = p.getX(i); v = p.getY(i); }
      uv.setXY(i, u * 2.2 + 0.5, v * 2.2 + 0.5);
    }
    return g;
  });
}
const cyl = (rt, rb, h, seg = 16) => cached(`cy${rt}|${rb}|${h}|${seg}`, () => new THREE.CylinderGeometry(rt, rb, h, seg));
const sph = (r, seg = 16) => cached(`sp${r}|${seg}`, () => new THREE.SphereGeometry(r, seg, Math.max(8, seg * 0.75 | 0)));
const box = (w, h, d) => cached(`bx${w}|${h}|${d}`, () => new THREE.BoxGeometry(w, h, d));
const torus = (r, t) => cached(`to${r}|${t}`, () => new THREE.TorusGeometry(r, t, 8, 24));

// ---------------------------------------------------------------------------
// Procedural textures
// ---------------------------------------------------------------------------
let _panelTex = null, _roughTex = null, _hazardTex = null;
function panelTexture() {
  if (_panelTex) return _panelTex;
  const c = document.createElement('canvas'); c.width = c.height = 512;
  const g = c.getContext('2d');
  g.fillStyle = '#d6d6d6'; g.fillRect(0, 0, 512, 512);
  // grain
  const id = g.getImageData(0, 0, 512, 512);
  for (let i = 0; i < id.data.length; i += 4) {
    const n = (Math.random() - 0.5) * 18;
    id.data[i] += n; id.data[i + 1] += n; id.data[i + 2] += n;
  }
  g.putImageData(id, 0, 0);
  // panel seams
  g.strokeStyle = 'rgba(40,40,40,0.75)'; g.lineWidth = 3;
  const rects = [[16, 16, 230, 150], [262, 16, 234, 230], [16, 182, 230, 314], [262, 262, 234, 120], [262, 398, 234, 98]];
  for (const [x, y, w, h] of rects) { g.strokeRect(x, y, w, h); }
  g.strokeStyle = 'rgba(255,255,255,0.35)'; g.lineWidth = 1;
  for (const [x, y, w, h] of rects) { g.strokeRect(x + 2, y + 2, w, h); }
  // rivets
  g.fillStyle = 'rgba(60,60,60,0.8)';
  for (const [x, y, w, h] of rects) {
    for (const [px, py] of [[x + 8, y + 8], [x + w - 8, y + 8], [x + 8, y + h - 8], [x + w - 8, y + h - 8]]) {
      g.beginPath(); g.arc(px, py, 3, 0, Math.PI * 2); g.fill();
    }
  }
  // scratches / wear
  for (let i = 0; i < 140; i++) {
    g.strokeStyle = `rgba(${Math.random() < 0.5 ? '255,255,255' : '30,30,30'},${Math.random() * 0.25})`;
    g.lineWidth = Math.random() * 1.5;
    const x = Math.random() * 512, y = Math.random() * 512, a = Math.random() * Math.PI, l = 5 + Math.random() * 30;
    g.beginPath(); g.moveTo(x, y); g.lineTo(x + Math.cos(a) * l, y + Math.sin(a) * l); g.stroke();
  }
  // grime at bottom
  const gr = g.createLinearGradient(0, 380, 0, 512);
  gr.addColorStop(0, 'rgba(60,45,30,0)'); gr.addColorStop(1, 'rgba(60,45,30,0.25)');
  g.fillStyle = gr; g.fillRect(0, 380, 512, 132);
  _panelTex = new THREE.CanvasTexture(c);
  _panelTex.wrapS = _panelTex.wrapT = THREE.RepeatWrapping;
  _panelTex.colorSpace = THREE.SRGBColorSpace;
  _panelTex.anisotropy = 1;
  return _panelTex;
}
function roughTexture() {
  if (_roughTex) return _roughTex;
  const c = document.createElement('canvas'); c.width = c.height = 256;
  const g = c.getContext('2d');
  g.fillStyle = '#8a8a8a'; g.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 400; i++) {
    g.fillStyle = `rgba(${Math.random() < 0.5 ? 255 : 0},${Math.random() < 0.5 ? 255 : 0},${Math.random() < 0.5 ? 255 : 0},0.05)`;
    const v = Math.random() < 0.5 ? 255 : 30;
    g.fillStyle = `rgba(${v},${v},${v},${Math.random() * 0.12})`;
    g.beginPath(); g.arc(Math.random() * 256, Math.random() * 256, Math.random() * 14, 0, Math.PI * 2); g.fill();
  }
  _roughTex = new THREE.CanvasTexture(c);
  _roughTex.wrapS = _roughTex.wrapT = THREE.RepeatWrapping;
  return _roughTex;
}
export function hazardTexture() {
  if (_hazardTex) return _hazardTex;
  const c = document.createElement('canvas'); c.width = c.height = 128;
  const g = c.getContext('2d');
  g.fillStyle = '#e8b818'; g.fillRect(0, 0, 128, 128);
  g.fillStyle = '#1a1a1a';
  for (let i = -128; i < 256; i += 32) { g.beginPath(); g.moveTo(i, 0); g.lineTo(i + 16, 0); g.lineTo(i + 16 + 128, 128); g.lineTo(i + 128, 128); g.fill(); }
  _hazardTex = new THREE.CanvasTexture(c);
  _hazardTex.wrapS = _hazardTex.wrapT = THREE.RepeatWrapping;
  _hazardTex.colorSpace = THREE.SRGBColorSpace;
  return _hazardTex;
}

// ---------------------------------------------------------------------------
// Studio Rim-Lit MatCap Textures (sharp miniature highlights at near-zero GPU cost)
// ---------------------------------------------------------------------------
let _armorMatcap = null;
let _metalMatcap = null;

function armorMatcapTexture() {
  if (_armorMatcap) return _armorMatcap;
  const c = document.createElement('canvas'); c.width = c.height = 128;
  const g = c.getContext('2d');
  // Base warm-cool ambient sphere
  const base = g.createRadialGradient(48, 42, 6, 64, 64, 64);
  base.addColorStop(0.0, '#ffffff');
  base.addColorStop(0.32, '#dcdde2');
  base.addColorStop(0.74, '#7d8594');
  base.addColorStop(1.0, '#464d59');
  g.fillStyle = base;
  g.fillRect(0, 0, 128, 128);
  // Crisp upper-left key specular lobe
  const spec = g.createRadialGradient(42, 36, 1, 42, 36, 26);
  spec.addColorStop(0.0, 'rgba(255,255,255,0.65)');
  spec.addColorStop(1.0, 'rgba(255,255,255,0)');
  g.fillStyle = spec;
  g.fillRect(0, 0, 128, 128);
  // Cool rim Fresnel ring around silhouette
  g.strokeStyle = 'rgba(205, 232, 255, 0.36)';
  g.lineWidth = 6;
  g.beginPath(); g.arc(64, 64, 59, 0, Math.PI * 2); g.stroke();

  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  _armorMatcap = t;
  return t;
}

function metalMatcapTexture() {
  if (_metalMatcap) return _metalMatcap;
  const c = document.createElement('canvas'); c.width = c.height = 128;
  const g = c.getContext('2d');
  const grad = g.createLinearGradient(0, 0, 128, 128);
  grad.addColorStop(0.0, '#eef4ff');
  grad.addColorStop(0.28, '#aeb8c6');
  grad.addColorStop(0.55, '#434a54');
  grad.addColorStop(0.82, '#828b99');
  grad.addColorStop(1.0, '#2b3038');
  g.fillStyle = grad;
  g.fillRect(0, 0, 128, 128);
  const spec = g.createRadialGradient(40, 34, 2, 40, 34, 22);
  spec.addColorStop(0.0, 'rgba(255,255,255,0.85)');
  spec.addColorStop(1.0, 'rgba(255,255,255,0)');
  g.fillStyle = spec;
  g.fillRect(0, 0, 128, 128);

  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  _metalMatcap = t;
  return t;
}

// ---------------------------------------------------------------------------
// Materials (cached per team colour — MatCap + Basic for blazing Quest 3S FPS)
// ---------------------------------------------------------------------------
const matCache = new Map();
export function teamMaterials(hex) {
  if (matCache.has(hex)) return matCache.get(hex);
  const team = new THREE.Color(hex);
  const armorCol = team.clone().lerp(new THREE.Color(0xb8c0cc), 0.28);
  const armorCap = armorMatcapTexture();
  const metalCap = metalMatcapTexture();
  const m = {
    armor: new THREE.MeshMatcapMaterial({ color: armorCol, matcap: armorCap, map: panelTexture() }),
    plate: new THREE.MeshMatcapMaterial({ color: 0xd0d4dc, matcap: armorCap, map: panelTexture() }),
    dark: new THREE.MeshMatcapMaterial({ color: 0x525866, matcap: metalCap }),
    joint: new THREE.MeshMatcapMaterial({ color: 0x9aa2b0, matcap: metalCap }),
    rubber: new THREE.MeshMatcapMaterial({ color: 0x26282e, matcap: armorCap }),
    gun: new THREE.MeshMatcapMaterial({ color: 0x5d6470, matcap: metalCap }),
    glow: new THREE.MeshBasicMaterial({ color: team }),
    lens: new THREE.MeshBasicMaterial({ color: 0xff4526 }),
    stripe: new THREE.MeshMatcapMaterial({ color: team, matcap: armorCap }),
    hazard: new THREE.MeshMatcapMaterial({ map: hazardTexture(), matcap: armorCap }),
    brass: new THREE.MeshMatcapMaterial({ color: 0xebb648, matcap: metalCap }),
  };
  matCache.set(hex, m);
  return m;
}
export const charredMaterial = new THREE.MeshLambertMaterial({ color: 0x1b1a19 });

function mesh(geo, mat, x = 0, y = 0, z = 0, parent = null) {
  const m = new THREE.Mesh(geo, mat);
  m.position.set(x, y, z);
  m.castShadow = true; m.receiveShadow = true;
  if (parent) parent.add(m);
  return m;
}

// ---------------------------------------------------------------------------
const DIMS = {
  scout:     { thigh: 0.33, shin: 0.36, hipW: 0.12, tw: 0.36, th: 0.3, td: 0.28, knee: -1, leg: 0.085, head: 0.8 },
  gunner:    { thigh: 0.32, shin: 0.33, hipW: 0.2, tw: 0.56, th: 0.42, td: 0.44, knee: 1, leg: 0.13, head: 0.9 },
  sniper:    { thigh: 0.38, shin: 0.39, hipW: 0.13, tw: 0.38, th: 0.36, td: 0.3, knee: 1, leg: 0.09, head: 0.9 },
  grenadier: { thigh: 0.33, shin: 0.34, hipW: 0.17, tw: 0.46, th: 0.38, td: 0.38, knee: 1, leg: 0.11, head: 0.9 },
  rocketeer: { thigh: 0.34, shin: 0.35, hipW: 0.19, tw: 0.5, th: 0.42, td: 0.42, knee: 1, leg: 0.12, head: 1.0 },
};

function buildLeg(M, D, side) {
  const hip = new THREE.Group(); hip.position.set(0, 0, side * D.hipW);
  const lw = D.leg;
  mesh(sph(lw * 0.75), M.joint, 0, 0, 0, hip);
  const thigh = new THREE.Group(); hip.add(thigh);
  mesh(bevelBox(lw * 1.1, D.thigh, lw * 1.1, 0.018), M.armor, 0, -D.thigh / 2, 0, thigh);
  mesh(bevelBox(lw * 0.5, D.thigh * 0.6, lw * 1.25, 0.01), M.plate, lw * 0.5, -D.thigh * 0.45, 0, thigh);
  // hydraulic piston on the side
  mesh(cyl(0.014, 0.014, D.thigh * 0.8, 8), M.joint, -lw * 0.55, -D.thigh * 0.5, side * lw * 0.3, thigh);
  const knee = new THREE.Group(); knee.position.y = -D.thigh; thigh.add(knee);
  const kj = mesh(cyl(lw * 0.55, lw * 0.55, lw * 1.3, 14), M.dark, 0, 0, 0, knee); kj.rotation.x = Math.PI / 2;
  mesh(cyl(lw * 0.3, lw * 0.3, lw * 1.36, 10), M.joint, 0, 0, 0, knee).rotation.x = Math.PI / 2;
  const shin = new THREE.Group(); knee.add(shin);
  mesh(bevelBox(lw * 0.95, D.shin, lw * 0.95, 0.016), M.dark, 0, -D.shin / 2, 0, shin);
  mesh(bevelBox(lw * 0.45, D.shin * 0.7, lw * 1.05, 0.012), M.armor, lw * 0.45 * -D.knee, -D.shin * 0.45, 0, shin);
  mesh(cyl(0.012, 0.012, D.shin * 0.7, 8), M.joint, -lw * 0.5 * D.knee, -D.shin * 0.5, 0, shin);
  const ankle = new THREE.Group(); ankle.position.y = -D.shin; shin.add(ankle);
  mesh(sph(lw * 0.45, 10), M.joint, 0, 0, 0, ankle);
  const footL = lw * 2.6;
  mesh(bevelBox(footL, 0.05, lw * 1.5, 0.015), M.dark, footL * 0.18, -0.035, 0, ankle);
  mesh(bevelBox(footL * 0.35, 0.03, lw * 1.6, 0.01), M.rubber, footL * 0.45, -0.05, 0, ankle);
  mesh(bevelBox(footL * 0.25, 0.04, lw * 1.2, 0.01), M.armor, footL * 0.22, -0.005, 0, ankle);
  return { hip, thigh, shin, ankle };
}

function buildWeapon(M, kind) {
  const g = new THREE.Group();
  const muzzle = new THREE.Object3D();
  let barrels = null;
  switch (kind) {
    case 'smg': {
      mesh(bevelBox(0.32, 0.09, 0.07, 0.015), M.gun, 0.12, 0, 0, g);
      mesh(cyl(0.022, 0.022, 0.18, 10), M.dark, 0.36, 0.01, 0, g).rotation.z = Math.PI / 2;
      mesh(cyl(0.03, 0.03, 0.06, 10), M.gun, 0.45, 0.01, 0, g).rotation.z = Math.PI / 2;
      mesh(bevelBox(0.05, 0.13, 0.045, 0.01), M.dark, 0.08, -0.09, 0, g).rotation.z = -0.15;
      mesh(box(0.2, 0.012, 0.074), M.glow, 0.13, 0.045, 0, g);
      muzzle.position.set(0.5, 0.01, 0);
      break;
    }
    case 'mg': {
      mesh(cyl(0.085, 0.085, 0.26, 16), M.gun, 0.12, 0, 0, g).rotation.z = Math.PI / 2;
      mesh(cyl(0.095, 0.095, 0.04, 16), M.joint, 0.26, 0, 0, g).rotation.z = Math.PI / 2;
      barrels = new THREE.Group(); barrels.position.x = 0.26; g.add(barrels);
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * Math.PI * 2;
        mesh(cyl(0.016, 0.016, 0.5, 8), M.dark, 0.25, Math.cos(a) * 0.045, Math.sin(a) * 0.045, barrels).rotation.z = Math.PI / 2;
      }
      mesh(cyl(0.07, 0.07, 0.03, 16), M.gun, 0.42, 0, 0, barrels).rotation.z = Math.PI / 2;
      mesh(cyl(0.07, 0.07, 0.03, 16), M.gun, 0.12, 0, 0, barrels).rotation.z = Math.PI / 2;
      // ammo box + belt
      mesh(bevelBox(0.2, 0.16, 0.12, 0.015), M.hazard, 0.05, -0.04, -0.13, g);
      for (let i = 0; i < 5; i++) mesh(box(0.025, 0.02, 0.04), M.brass, 0.13 + i * 0.012, -0.1 + i * 0.02, -0.06 + i * 0.01, g);
      muzzle.position.set(0.78, 0, 0);
      break;
    }
    case 'rifle': {
      mesh(bevelBox(0.4, 0.08, 0.06, 0.012), M.gun, 0.1, 0, 0, g);
      mesh(cyl(0.018, 0.022, 0.75, 10), M.dark, 0.67, 0.01, 0, g).rotation.z = Math.PI / 2;
      mesh(bevelBox(0.08, 0.04, 0.05, 0.008), M.gun, 1.05, 0.01, 0, g);
      mesh(box(0.5, 0.012, 0.012), M.glow, 0.55, 0.035, 0, g); // rail coil glow
      mesh(cyl(0.028, 0.028, 0.26, 12), M.dark, 0.14, 0.085, 0, g).rotation.z = Math.PI / 2;
      mesh(cyl(0.032, 0.032, 0.02, 12), M.lens, 0.275, 0.085, 0, g).rotation.z = Math.PI / 2;
      mesh(bevelBox(0.18, 0.1, 0.05, 0.012), M.gun, -0.16, -0.02, 0, g);
      mesh(bevelBox(0.05, 0.12, 0.04, 0.01), M.dark, 0.02, -0.09, 0, g);
      muzzle.position.set(1.1, 0.01, 0);
      break;
    }
    case 'grenade': {
      mesh(bevelBox(0.26, 0.1, 0.08, 0.015), M.gun, 0.06, 0, 0, g);
      const drum = mesh(cyl(0.11, 0.11, 0.13, 6), M.dark, 0.12, -0.03, 0, g); drum.rotation.z = Math.PI / 2;
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * Math.PI * 2 + Math.PI / 6;
        mesh(cyl(0.025, 0.025, 0.135, 8), M.brass, 0.12, -0.03 + Math.cos(a) * 0.07, Math.sin(a) * 0.07, g).rotation.z = Math.PI / 2;
      }
      mesh(cyl(0.05, 0.055, 0.32, 14), M.gun, 0.36, 0.01, 0, g).rotation.z = Math.PI / 2;
      mesh(torus(0.055, 0.012), M.hazard, 0.52, 0.01, 0, g).rotation.y = Math.PI / 2;
      muzzle.position.set(0.55, 0.01, 0);
      break;
    }
    case 'rocket': {
      // targeting designator held in hand; the pod itself is shoulder-mounted (see below)
      mesh(bevelBox(0.18, 0.07, 0.06, 0.012), M.gun, 0.08, 0, 0, g);
      mesh(cyl(0.02, 0.02, 0.04, 8), M.lens, 0.19, 0, 0, g).rotation.z = Math.PI / 2;
      break;
    }
  }
  g.add(muzzle);
  return { group: g, muzzle, barrels };
}

export function createRobotModel(cls, teamHex, opts = {}) {
  if (cls === 'robohound') {
    if (glbCache.has('robohound')) return buildGlbRoboHound(teamHex, opts);
    return createRoboHoundModel(teamHex, opts);
  }
  if (cls === 'electrobot') return createElectroBotModel(teamHex, opts.theme || 'suburbs', opts);
  if (glbCache.has(cls)) return buildGlbBiped(cls, teamHex, opts);
  const M = opts.ghost ? ghostMats(teamHex) : teamMaterials(teamHex);
  const D = DIMS[cls] || DIMS.scout;
  const root = new THREE.Group();
  const body = new THREE.Group(); root.add(body); // body yaws with heading
  const hips = new THREE.Group(); body.add(hips);
  mesh(bevelBox(0.2, 0.12, D.hipW * 2 + 0.06, 0.02), M.dark, 0, 0.02, 0, hips);
  mesh(cyl(0.05, 0.06, 0.08, 12), M.joint, 0, 0.1, 0, hips);
  const legs = [buildLeg(M, D, -1), buildLeg(M, D, 1)];
  for (const l of legs) hips.add(l.hip);

  // torso
  const torso = new THREE.Group(); torso.position.y = 0.13; hips.add(torso);
  const chest = new THREE.Group(); torso.add(chest);
  mesh(bevelBox(D.td, D.th, D.tw, 0.04), M.armor, 0, D.th / 2, 0, chest);
  mesh(bevelBox(D.td * 0.5, D.th * 0.7, D.tw * 0.7, 0.02), M.plate, D.td * 0.32, D.th * 0.55, 0, chest);
  mesh(box(0.012, D.th * 0.12, D.tw * 0.72), M.stripe, D.td * 0.57, D.th * 0.82, 0, chest);
  mesh(box(0.012, 0.025, D.tw * 0.5), M.glow, D.td * 0.57, D.th * 0.3, 0, chest);
  // side vents
  for (const s of [-1, 1]) {
    for (let i = 0; i < 3; i++) mesh(box(D.td * 0.5, 0.015, 0.01), M.dark, 0, D.th * (0.35 + i * 0.1), s * (D.tw / 2 + 0.002), chest);
  }
  // abdomen
  mesh(cyl(D.tw * 0.25, D.tw * 0.3, 0.08, 14), M.dark, 0, -0.01, 0, chest);
  // back unit
  const backpack = mesh(bevelBox(D.td * 0.45, D.th * 0.75, D.tw * 0.7, 0.03), M.dark, -D.td * 0.6, D.th * 0.52, 0, chest);
  mesh(cyl(0.03, 0.03, D.th * 0.6, 10), M.joint, -D.td * 0.85, D.th * 0.5, D.tw * 0.22, chest);
  mesh(cyl(0.03, 0.03, D.th * 0.6, 10), M.joint, -D.td * 0.85, D.th * 0.5, -D.tw * 0.22, chest);
  void backpack;

  // head
  const head = new THREE.Group(); head.position.set(D.td * 0.08, D.th + 0.02, 0); torso.add(head);
  const hs = D.head;
  mesh(cyl(0.04, 0.05, 0.05, 10), M.joint, 0, 0.02, 0, head);
  mesh(bevelBox(0.18 * hs, 0.12 * hs, 0.16 * hs, 0.03), M.armor, 0, 0.09 * hs + 0.03, 0, head);
  mesh(bevelBox(0.03, 0.035 * hs, 0.13 * hs, 0.01), M.glow, 0.09 * hs, 0.1 * hs + 0.03, 0, head);
  mesh(bevelBox(0.06 * hs, 0.02, 0.18 * hs, 0.008), M.dark, 0.0, 0.155 * hs + 0.03, 0, head);
  if (cls === 'scout' || cls === 'sniper') {
    mesh(cyl(0.005, 0.008, 0.32, 6), M.joint, -0.05, 0.3 * hs, -0.06, head);
    mesh(sph(0.014, 8), M.glow, -0.05, 0.46 * hs, -0.06, head);
  }
  if (cls === 'sniper') {
    mesh(cyl(0.03, 0.035, 0.08, 12), M.dark, 0.11, 0.12, 0.05, head).rotation.z = Math.PI / 2;
    mesh(cyl(0.027, 0.027, 0.01, 12), M.lens, 0.155, 0.12, 0.05, head).rotation.z = Math.PI / 2;
  }

  // shoulders + arms
  const shoulderY = D.th * 0.82;
  const armR = new THREE.Group(); armR.position.set(0, shoulderY, D.tw / 2 + 0.05); torso.add(armR);
  const armL = new THREE.Group(); armL.position.set(0, shoulderY, -(D.tw / 2 + 0.05)); torso.add(armL);
  for (const [arm, s] of [[armR, 1], [armL, -1]]) {
    mesh(sph(0.065, 12), M.joint, 0, 0, 0, arm);
    mesh(bevelBox(0.17, 0.08, 0.13, 0.03), M.armor, 0, 0.05, s * 0.02, arm);
    mesh(box(0.15, 0.012, 0.135), M.stripe, 0, 0.095, s * 0.02, arm);
  }
  // upper arm hangs down, forearm points forward toward the weapon
  const mkArm = (arm, s) => {
    const upper = new THREE.Group(); arm.add(upper);
    upper.rotation.z = 0.35;
    mesh(bevelBox(0.07, 0.2, 0.07, 0.015), M.dark, 0, -0.1, 0, upper);
    const elbow = new THREE.Group(); elbow.position.y = -0.2; upper.add(elbow);
    mesh(sph(0.04, 10), M.joint, 0, 0, 0, elbow);
    const fore = new THREE.Group(); fore.rotation.z = 1.2; elbow.add(fore);
    mesh(bevelBox(0.075, 0.2, 0.08, 0.015), M.armor, 0, -0.1, 0, fore);
    const hand = new THREE.Group(); hand.position.y = -0.2; fore.add(hand);
    mesh(bevelBox(0.06, 0.06, 0.06, 0.012), M.dark, 0, -0.02, 0, hand);
    void s;
    return { upper, elbow, fore, hand };
  };
  const armRig = { r: mkArm(armR, 1), l: mkArm(armL, -1) };
  armRig.l.upper.rotation.x = 0.35; // reach inward to support the weapon

  const wkind = { scout: 'smg', gunner: 'mg', sniper: 'rifle', grenadier: 'grenade', rocketeer: 'rocket' }[cls];
  const weapon = buildWeapon(M, wkind);
  // weapon pivot sits at the right shoulder so aim/recoil rotate around it
  const weaponPivot = new THREE.Group();
  weaponPivot.position.set(0.12, shoulderY - 0.2, D.tw / 2 + 0.03);
  torso.add(weaponPivot);
  weaponPivot.add(weapon.group);
  let muzzle = weapon.muzzle;

  if (cls === 'rocketeer') {
    const pod = new THREE.Group(); pod.position.set(-0.02, shoulderY + 0.17, D.tw / 2 - 0.02); torso.add(pod);
    mesh(bevelBox(0.5, 0.22, 0.22, 0.03), M.armor, 0.05, 0, 0, pod);
    mesh(box(0.4, 0.012, 0.225), M.stripe, 0, 0.08, 0, pod);
    for (const [y, z] of [[-0.05, -0.05], [-0.05, 0.05], [0.05, -0.05], [0.05, 0.05]]) {
      mesh(cyl(0.04, 0.04, 0.02, 12), M.dark, 0.3, y, z, pod).rotation.z = Math.PI / 2;
      mesh(sph(0.025, 8), M.lens, 0.29, y, z, pod);
    }
    mesh(cyl(0.035, 0.035, 0.1, 10), M.joint, -0.05, -0.14, 0, pod);
    const pm = new THREE.Object3D(); pm.position.set(0.32, 0, 0); pod.add(pm);
    muzzle = pm;
    weapon.pod = pod;
  }
  if (cls === 'grenadier') {
    // grenade bandolier on the back
    for (let i = 0; i < 4; i++) mesh(sph(0.04, 10), M.brass, -D.td * 0.85, D.th * (0.3 + i * 0.15), -D.tw * 0.25, chest);
  }
  if (cls === 'gunner') {
    // heavy shoulder armor
    mesh(bevelBox(0.22, 0.06, 0.2, 0.02), M.plate, 0, shoulderY + 0.11, D.tw / 2 + 0.06, torso);
    mesh(bevelBox(0.22, 0.06, 0.2, 0.02), M.plate, 0, shoulderY + 0.11, -D.tw / 2 - 0.06, torso);
  }

  root.traverse(o => { if (o.isMesh) { o.castShadow = !opts.ghost; o.receiveShadow = !opts.ghost; } });

  const rig = { root, body, hips, legs, torso, head, armR, armL, armRig, weaponPivot, weapon, muzzle, barrels: weapon.barrels, D, cls };
  rig.anim = { phase: 0, crouch: 0, recoil: 0, spin: 0, spinV: 0, aimPitch: 0, idleT: Math.random() * 10, headYaw: 0 };
  poseRobot(rig, 0, false);
  return rig;
}

// Applies pose. `moving` drives walk cycle; anim fields are integrated by caller.
export function poseRobot(rig, dt, moving, speed = 2) {
  if (rig.cls === 'robohound') return poseRoboHound(rig, dt, moving, speed);
  if (rig.cls === 'electrobot') return poseElectroBot(rig, dt, rig.revealed ?? true);
  if (rig.isGlb) {
    if (rig.isGhost && rig.ghostMesh) {
      rig.ghostMesh.position.y = -0.14 * (rig.anim.crouch || 0);
    }
    const A = rig.anim;
    A.idleT += dt;
    if (moving) A.phase += dt * speed * 4.2;
    const walkAmt = A.walk = THREE.MathUtils.lerp(A.walk || 0, moving ? 1 : 0, Math.min(1, dt * 8));
    const c = A.crouch;
    if (rig.legL) rig.legL.rotation.z = Math.sin(A.phase) * 0.45 * walkAmt - c * 0.25;
    if (rig.legR) rig.legR.rotation.z = Math.sin(A.phase + Math.PI) * 0.45 * walkAmt - c * 0.25;
    const hipY = rig.restHipsY * (1 - 0.30 * c) + Math.abs(Math.sin(A.phase)) * 0.022 * walkAmt;
    rig.hips.position.y = hipY;
    rig.torso.rotation.x = Math.sin(A.phase) * 0.04 * walkAmt;
    rig.torso.rotation.z = -0.06 * walkAmt - c * 0.14 + Math.sin(A.idleT * 1.7) * 0.008;
    rig.head.rotation.y = Math.sin(A.idleT * 0.6) * 0.35 * (1 - walkAmt) * (A.recoil > 0.01 ? 0 : 1);
    A.recoil = Math.max(0, A.recoil - dt * 6);
    rig.weaponPivot.position.x = (rig.restWeaponX ?? 0.10) - A.recoil * 0.07;
    rig.weaponPivot.rotation.z = A.aimPitch + A.recoil * 0.22 + Math.sin(A.phase * 2) * 0.03 * walkAmt;
    if (rig.barrels) {
      rig.barrels.rotation.x += A.spinV * dt;
      A.spinV = Math.max(0, A.spinV - dt * 30);
    }
    return hipY;
  }
  const A = rig.anim, D = rig.D, kd = D.knee;
  A.idleT += dt;
  if (moving) A.phase += dt * speed * 4.2;
  const walkAmt = A.walk = THREE.MathUtils.lerp(A.walk || 0, moving ? 1 : 0, Math.min(1, dt * 8));
  const c = A.crouch;
  const a0 = 0.22 * kd + 0.75 * c * kd, b0 = -0.45 * kd - 1.45 * c * kd;
  let hipY = 0;
  rig.legs.forEach((L, i) => {
    const ph = A.phase + i * Math.PI;
    const swing = Math.sin(ph) * 0.42 * walkAmt;
    const lift = Math.max(0, Math.cos(ph)) * 0.75 * walkAmt;
    const a = a0 + swing;
    const b = b0 - lift * kd;
    L.thigh.rotation.z = a;
    L.shin.rotation.z = b;
    L.ankle.rotation.z = -(a + b);
    const h = D.thigh * Math.cos(a) + D.shin * Math.cos(a + b) + 0.06;
    L._h = h;
  });
  hipY = Math.max(rig.legs[0]._h, rig.legs[1]._h);
  rig.hips.position.y = hipY + Math.abs(Math.sin(A.phase)) * 0.02 * walkAmt;
  // torso sway / lean
  rig.torso.rotation.x = Math.sin(A.phase) * 0.04 * walkAmt;
  rig.torso.rotation.z = -0.06 * walkAmt - c * 0.12 + Math.sin(A.idleT * 1.7) * 0.008;
  // breathing / idle head scan
  rig.head.rotation.y = Math.sin(A.idleT * 0.6) * 0.35 * (1 - walkAmt) * (A.recoil > 0.01 ? 0 : 1);
  // recoil & aim
  A.recoil = Math.max(0, A.recoil - dt * 6);
  rig.weaponPivot.position.x = 0.12 - A.recoil * 0.08;
  rig.weaponPivot.rotation.z = A.aimPitch + A.recoil * 0.25 + Math.sin(A.phase * 2) * 0.03 * walkAmt;
  rig.armRig.r.upper.rotation.z = 0.35 - A.recoil * 0.2;
  if (rig.barrels) {
    rig.barrels.rotation.x += A.spinV * dt;
    A.spinV = Math.max(0, A.spinV - dt * 30);
  }
  return hipY;
}

// ---------------------------------------------------------------------------
// RoboHound — Autonomous Four-Legged Hunter-Killer Robotic Dog (matching mockup)
// ---------------------------------------------------------------------------
export function createRoboHoundModel(teamHex, opts = {}) {
  const M = opts.ghost ? ghostMats(teamHex) : teamMaterials(teamHex);
  const oliveMat = opts.ghost ? M.armor : new THREE.MeshStandardMaterial({
    color: new THREE.Color(0x5d6b4d).lerp(new THREE.Color(teamHex), 0.18),
    metalness: 0.5, roughness: 0.44, map: panelTexture(), roughnessMap: roughTexture(),
  });
  const darkSlateMat = opts.ghost ? M.dark : new THREE.MeshStandardMaterial({
    color: 0x2c3138, metalness: 0.72, roughness: 0.46, roughnessMap: roughTexture(),
  });
  const cyanEyeMat = opts.ghost ? M.glow : new THREE.MeshStandardMaterial({
    color: 0x33ccff, emissive: 0x00b8ff, emissiveIntensity: 3.4, roughness: 0.2,
  });
  const amberSideMat = opts.ghost ? M.glow : new THREE.MeshStandardMaterial({
    color: 0xff9922, emissive: 0xff7700, emissiveIntensity: 2.5, roughness: 0.25,
  });
  const redWarheadMat = opts.ghost ? M.lens : new THREE.MeshStandardMaterial({
    color: 0xff3322, emissive: 0xd92211, emissiveIntensity: 1.8, roughness: 0.3,
  });

  const root = new THREE.Group();
  const body = new THREE.Group(); root.add(body);
  const hips = new THREE.Group(); hips.position.y = 0.46; body.add(hips);
  const torso = new THREE.Group(); hips.add(torso);

  // Quadrupedal armored spine & ribcage chassis
  mesh(bevelBox(0.76, 0.21, 0.32, 0.03), oliveMat, 0.02, 0.04, 0, torso);
  mesh(bevelBox(0.64, 0.13, 0.26, 0.02), darkSlateMat, -0.02, -0.08, 0, torso);
  // Top carbon-gray armor deck plate
  mesh(bevelBox(0.32, 0.05, 0.24, 0.015), darkSlateMat, 0.24, 0.15, 0, torso);
  // Side ammo/battery saddle pods + team color accent stripe
  for (const s of [-1, 1]) {
    mesh(bevelBox(0.24, 0.12, 0.07, 0.015), darkSlateMat, -0.02, 0.02, s * 0.19, torso);
    mesh(box(0.52, 0.02, 0.012), M.stripe, 0.04, 0.10, s * 0.165, torso);
  }
  // Rear bumper & exhaust vents
  mesh(bevelBox(0.14, 0.15, 0.28, 0.02), darkSlateMat, -0.37, 0.04, 0, torso);

  // Angled Robotic Hound Head with glowing cyan visor, central optic lens & twin chin barrels
  const head = new THREE.Group();
  head.position.set(0.41, 0.04, 0);
  torso.add(head);
  mesh(bevelBox(0.28, 0.15, 0.26, 0.025), oliveMat, 0.08, 0.01, 0, head);
  mesh(bevelBox(0.22, 0.04, 0.21, 0.01), darkSlateMat, 0.09, 0.085, 0, head);
  // Central blue optical camera lens
  const camHousing = mesh(cyl(0.046, 0.046, 0.05, 14), darkSlateMat, 0.22, -0.005, 0, head);
  camHousing.rotation.z = Math.PI / 2;
  const camLens = mesh(cyl(0.033, 0.033, 0.055, 14), cyanEyeMat, 0.225, -0.005, 0, head);
  camLens.rotation.z = Math.PI / 2;
  // Glowing blue angled eyes + orange side markers
  for (const s of [-1, 1]) {
    const eye = mesh(box(0.03, 0.026, 0.072), cyanEyeMat, 0.215, 0.024, s * 0.075, head);
    eye.rotation.x = s * -0.18;
    mesh(box(0.08, 0.02, 0.015), amberSideMat, 0.13, 0.022, s * 0.132, head);
  }
  // Under-chin twin gun barrels
  for (const s of [-1, 1]) {
    const b = mesh(cyl(0.014, 0.014, 0.24, 8), M.gun, 0.25, -0.065, s * 0.055, head);
    b.rotation.z = Math.PI / 2;
  }

  // Top-Mounted Dorsal Dual-Barrel Turret + 4-Cell Micro-Missile Pod + Antennas
  const weaponPivot = new THREE.Group();
  weaponPivot.position.set(-0.08, 0.19, 0);
  torso.add(weaponPivot);
  mesh(cyl(0.11, 0.13, 0.06, 14), darkSlateMat, 0, 0.01, 0, weaponPivot);
  mesh(bevelBox(0.28, 0.13, 0.22, 0.02), oliveMat, 0, 0.09, 0, weaponPivot);
  // Top optical sight box
  mesh(bevelBox(0.11, 0.065, 0.09, 0.01), oliveMat, 0.02, 0.185, 0, weaponPivot);
  mesh(box(0.02, 0.04, 0.065), cyanEyeMat, 0.076, 0.185, 0, weaponPivot);
  // Dual heavy autocannon barrels
  for (const s of [-1, 1]) {
    const brl = mesh(cyl(0.02, 0.02, 0.36, 10), M.gun, 0.28, 0.095, s * 0.045, weaponPivot);
    brl.rotation.z = Math.PI / 2;
    const tip = mesh(cyl(0.025, 0.025, 0.045, 10), darkSlateMat, 0.44, 0.095, s * 0.045, weaponPivot);
    tip.rotation.z = Math.PI / 2;
  }
  // Side 4-tube red micro-missile pod
  const mPod = new THREE.Group();
  mPod.position.set(-0.01, 0.095, 0.155);
  weaponPivot.add(mPod);
  mesh(bevelBox(0.16, 0.11, 0.09, 0.015), darkSlateMat, 0, 0, 0, mPod);
  for (const [dy, dz] of [[-0.026, -0.022], [-0.026, 0.022], [0.026, -0.022], [0.026, 0.022]]) {
    mesh(sph(0.016, 8), redWarheadMat, 0.075, dy, dz, mPod);
  }
  // Rear twin antennas
  const ant1 = mesh(cyl(0.004, 0.006, 0.24, 6), M.joint, -0.11, 0.25, -0.06, weaponPivot);
  ant1.rotation.z = 0.18;
  const ant2 = mesh(cyl(0.004, 0.006, 0.19, 6), M.joint, -0.07, 0.23, 0.06, weaponPivot);
  ant2.rotation.z = 0.05;

  // 4 Articulated Quadruped Legs (frontL, frontR, rearL, rearR)
  const buildHoundLeg = (fx, fz, isFront) => {
    const s = fz > 0 ? 1 : -1;
    const hip = new THREE.Group();
    hip.position.set(fx, -0.02, fz);
    hip.rotation.x = s * 0.12; // subtle outward splay matching mockup
    hips.add(hip);

    // Shoulder/hip drum with yellow/black hazard ring
    const drum = mesh(cyl(0.072, 0.072, 0.09, 14), darkSlateMat, 0, 0, 0, hip);
    drum.rotation.x = Math.PI / 2;
    const hBand = mesh(cyl(0.058, 0.058, 0.04, 12), M.hazard, 0, 0, -s * 0.04, hip);
    hBand.rotation.x = Math.PI / 2;

    const thigh = new THREE.Group();
    hip.add(thigh);
    mesh(bevelBox(0.11, 0.25, 0.085, 0.016), oliveMat, 0, -0.12, 0, thigh);
    mesh(cyl(0.012, 0.012, 0.21, 8), M.joint, -0.055, -0.12, 0, thigh);

    const knee = new THREE.Group();
    knee.position.y = -0.24;
    thigh.add(knee);
    const kj = mesh(cyl(0.045, 0.045, 0.095, 12), darkSlateMat, 0, 0, 0, knee);
    kj.rotation.x = Math.PI / 2;
    mesh(box(0.05, 0.032, 0.098), M.hazard, 0.03, 0, 0, knee);

    const shin = new THREE.Group();
    knee.add(shin);
    mesh(bevelBox(0.075, 0.25, 0.07, 0.012), darkSlateMat, 0, -0.125, 0, shin);

    const ankle = new THREE.Group();
    ankle.position.y = -0.24;
    shin.add(ankle);
    mesh(sph(0.036, 10), M.joint, 0, 0, 0, ankle);
    mesh(bevelBox(0.15, 0.042, 0.105, 0.01), darkSlateMat, 0.03, -0.02, 0, ankle);
    mesh(bevelBox(0.06, 0.028, 0.11, 0.008), M.hazard, 0.075, -0.025, 0, ankle);

    return { hip, thigh, shin, ankle, isFront, s };
  };

  const legs = [
    buildHoundLeg(0.25, -0.18, true),
    buildHoundLeg(0.25, 0.18, true),
    buildHoundLeg(-0.25, -0.18, false),
    buildHoundLeg(-0.25, 0.18, false),
  ];

  const muzzle = new THREE.Object3D();
  muzzle.position.set(0.46, 0.095, 0);
  weaponPivot.add(muzzle);

  root.traverse(o => { if (o.isMesh) { o.castShadow = !opts.ghost; o.receiveShadow = !opts.ghost; } });

  const rig = {
    root, body, hips, legs, torso, head, weaponPivot, muzzle,
    armRig: { r: { upper: new THREE.Group() }, l: { upper: new THREE.Group() } },
    D: { thigh: 0.24, shin: 0.24, knee: 1, head: 0.8 },
    cls: 'robohound',
  };
  rig.anim = { phase: 0, crouch: 0, recoil: 0, spin: 0, spinV: 0, aimPitch: 0, idleT: Math.random() * 10, headYaw: 0 };
  poseRoboHound(rig, 0, false);
  return rig;
}

export function poseRoboHound(rig, dt, moving, speed = 5.0) {
  const A = rig.anim;
  A.idleT += dt;
  if (moving) A.phase += dt * speed * 4.5;
  const walkAmt = A.walk = THREE.MathUtils.lerp(A.walk || 0, moving ? 1 : 0, Math.min(1, dt * 10));
  const phaseOffsets = [0, Math.PI, Math.PI * 0.85, Math.PI * 1.85];
  if (rig.isGlb) {
    if (rig.isGhost && rig.ghostMesh) {
      rig.ghostMesh.position.y = -0.14 * (rig.anim.crouch || 0);
    }
    rig.legs.forEach((L, i) => {
      const ph = A.phase + phaseOffsets[i];
      L.rotation.z = Math.sin(ph) * 0.50 * walkAmt;
    });
    rig.hips.position.y = (rig.restHipsY ?? 0.45) + Math.abs(Math.sin(A.phase * 2)) * 0.045 * walkAmt;
    rig.torso.rotation.z = Math.sin(A.phase) * 0.07 * walkAmt - 0.05 * walkAmt;
    rig.head.rotation.y = Math.sin(A.idleT * 2.4) * 0.16 * (1 - walkAmt * 0.5);
    rig.weaponPivot.rotation.y = Math.sin(A.idleT * 1.6) * 0.22;
    return rig.hips.position.y;
  }
  // Diagonal quadruped trot/gallop phases
  rig.legs.forEach((L, i) => {
    const ph = A.phase + phaseOffsets[i];
    const swing = Math.sin(ph) * 0.55 * walkAmt;
    const lift = Math.max(0, Math.cos(ph)) * 0.65 * walkAmt;
    const baseThigh = L.isFront ? -0.36 : 0.42;
    const baseShin = L.isFront ? 0.68 : -0.78;
    const a = baseThigh + swing;
    const b = baseShin + (L.isFront ? lift : -lift);
    L.thigh.rotation.z = a;
    L.shin.rotation.z = b;
    L.ankle.rotation.z = -(a + b);
  });
  rig.hips.position.y = 0.43 + Math.abs(Math.sin(A.phase * 2)) * 0.045 * walkAmt;
  rig.torso.rotation.z = Math.sin(A.phase) * 0.07 * walkAmt - 0.05 * walkAmt;
  rig.head.rotation.y = Math.sin(A.idleT * 2.4) * 0.16 * (1 - walkAmt * 0.5);
  rig.weaponPivot.rotation.y = Math.sin(A.idleT * 1.6) * 0.22;
  return 0.43;
}

// ---------------------------------------------------------------------------
// ElectroBot — Camouflaged Stationary Tesla Sentry (matching mockup + 3 map disguises)
// ---------------------------------------------------------------------------
export function createElectroBotModel(teamHex, theme = 'suburbs', opts = {}) {
  const M = opts.ghost ? ghostMats(teamHex) : teamMaterials(teamHex);
  const oliveMat = opts.ghost ? M.armor : new THREE.MeshStandardMaterial({
    color: new THREE.Color(0x5d6b4d).lerp(new THREE.Color(teamHex), 0.15),
    metalness: 0.52, roughness: 0.42, map: panelTexture(), roughnessMap: roughTexture(),
  });
  const darkSlateMat = opts.ghost ? M.dark : new THREE.MeshStandardMaterial({
    color: 0x282d34, metalness: 0.75, roughness: 0.45, roughnessMap: roughTexture(),
  });
  const teslaGlowMat = opts.ghost ? M.glow : new THREE.MeshStandardMaterial({
    color: 0x66e8ff, emissive: 0x00bfff, emissiveIntensity: 3.8, roughness: 0.15,
  });
  const gaugeOrangeMat = opts.ghost ? M.glow : new THREE.MeshStandardMaterial({
    color: 0xff9922, emissive: 0xff6600, emissiveIntensity: 2.2, roughness: 0.25,
  });

  const root = new THREE.Group();
  const body = new THREE.Group(); root.add(body);
  const hips = new THREE.Group(); body.add(hips);
  const torso = new THREE.Group(); hips.add(torso);
  const head = new THREE.Group(); torso.add(head);

  // 1. Revealed ElectroBot Sentry Model (uses Blender GLB when loaded, with procedural fallback)
  let sentryGroup;
  let weaponPivot;
  let coilTower = null;
  let arcGroup = null;
  if (glbCache.has('electrobot')) {
    sentryGroup = glbCache.get('electrobot').clone(true);
    applyGlbMaterials(sentryGroup, M, opts, 'electrobot', teamHex);
    torso.add(sentryGroup);
    coilTower = sentryGroup.getObjectByName('CoilTower') || null;
    weaponPivot = coilTower || new THREE.Group();
    if (!coilTower) sentryGroup.add(weaponPivot);
  } else {
    sentryGroup = new THREE.Group();
    torso.add(sentryGroup);

  // Heavy octagonal olive-drab & dark steel base
  mesh(cyl(0.38, 0.44, 0.22, 8), oliveMat, 0, 0.20, 0, sentryGroup);
  mesh(cyl(0.32, 0.37, 0.08, 16), darkSlateMat, 0, 0.33, 0, sentryGroup);
  // Front & side armored vent grilles + hazard stripes
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2;
    const gPlate = mesh(bevelBox(0.10, 0.14, 0.22, 0.015), darkSlateMat, Math.cos(a) * 0.37, 0.20, Math.sin(a) * 0.37, sentryGroup);
    gPlate.rotation.y = -a;
  }

  // 4 Splayed articulated stabilizer legs at 45° corners
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
    const legG = new THREE.Group();
    legG.rotation.y = -a;
    sentryGroup.add(legG);
    mesh(bevelBox(0.18, 0.14, 0.16, 0.02), oliveMat, 0.33, 0.21, 0, legG);
    mesh(box(0.08, 0.09, 0.165), M.hazard, 0.35, 0.21, 0, legG);
    const strut = mesh(bevelBox(0.24, 0.10, 0.13, 0.015), darkSlateMat, 0.46, 0.13, 0, legG);
    strut.rotation.z = -0.52;
    mesh(bevelBox(0.22, 0.045, 0.18, 0.012), darkSlateMat, 0.56, 0.025, 0, legG);
  }

  // Rotating Upper Tesla Turret
  weaponPivot = new THREE.Group();
  weaponPivot.position.y = 0.37;
  sentryGroup.add(weaponPivot);

  // Main turret housing
  mesh(bevelBox(0.42, 0.28, 0.30, 0.03), oliveMat, -0.04, 0.18, 0, weaponPivot);
  mesh(bevelBox(0.22, 0.05, 0.22, 0.01), M.hazard, 0.02, 0.04, 0, weaponPivot);

  // Circular side power gauges (blue & orange segmented dial)
  for (const s of [-1, 1]) {
    const dialRim = mesh(cyl(0.11, 0.11, 0.04, 18), darkSlateMat, -0.02, 0.18, s * 0.155, weaponPivot);
    dialRim.rotation.x = Math.PI / 2;
    const dialOrange = mesh(cyl(0.08, 0.08, 0.045, 14, 1, false, 0, Math.PI), gaugeOrangeMat, -0.02, 0.18, s * 0.156, weaponPivot);
    dialOrange.rotation.x = Math.PI / 2;
    const dialBlue = mesh(cyl(0.08, 0.08, 0.045, 14, 1, false, Math.PI, Math.PI), teslaGlowMat, -0.02, 0.18, s * 0.156, weaponPivot);
    dialBlue.rotation.x = Math.PI / 2;
    const hub = mesh(cyl(0.038, 0.038, 0.052, 12), darkSlateMat, -0.02, 0.18, s * 0.158, weaponPivot);
    hub.rotation.x = Math.PI / 2;
  }

  // Rear twin glowing blue Tesla coil canisters
  for (const s of [-1, 1]) {
    const coilCap1 = mesh(cyl(0.058, 0.058, 0.04, 12), darkSlateMat, -0.20, 0.24, s * 0.17, weaponPivot);
    coilCap1.rotation.z = Math.PI / 2;
    const coilGlass = mesh(cyl(0.048, 0.048, 0.16, 12), teslaGlowMat, -0.11, 0.24, s * 0.17, weaponPivot);
    coilGlass.rotation.z = Math.PI / 2;
    const coilCap2 = mesh(cyl(0.058, 0.058, 0.04, 12), darkSlateMat, -0.02, 0.24, s * 0.17, weaponPivot);
    coilCap2.rotation.z = Math.PI / 2;
  }

  // Top optical sight & 4-cell sensor pod
  mesh(bevelBox(0.14, 0.07, 0.10, 0.012), oliveMat, 0.02, 0.35, 0, weaponPivot);
  mesh(box(0.02, 0.04, 0.07), teslaGlowMat, 0.092, 0.35, 0, weaponPivot);
  mesh(bevelBox(0.08, 0.07, 0.07, 0.01), darkSlateMat, 0.02, 0.35, -0.095, weaponPivot);

  // Forward Tesla Coil Barrel & 3 Articulated Collector Claws
  const collar = mesh(cyl(0.095, 0.105, 0.10, 16), darkSlateMat, 0.21, 0.18, 0, weaponPivot);
  collar.rotation.z = Math.PI / 2;
  const barrelCore = mesh(cyl(0.062, 0.062, 0.22, 14), teslaGlowMat, 0.35, 0.18, 0, weaponPivot);
  barrelCore.rotation.z = Math.PI / 2;
  for (let r = 0; r < 3; r++) {
    const ring = mesh(cyl(0.078, 0.078, 0.02, 14), M.brass, 0.28 + r * 0.065, 0.18, 0, weaponPivot);
    ring.rotation.z = Math.PI / 2;
  }
  const tipNode = mesh(cyl(0.02, 0.045, 0.15, 10), teslaGlowMat, 0.50, 0.18, 0, weaponPivot);
  tipNode.rotation.z = -Math.PI / 2;

  // 3 Emitter Claws (1 top, 2 angled lower)
  const clawGroup = new THREE.Group();
  clawGroup.position.set(0.45, 0.18, 0);
  weaponPivot.add(clawGroup);
  for (let c = 0; c < 3; c++) {
    const ca = (c / 3) * Math.PI * 2;
    const cg = new THREE.Group();
    cg.rotation.x = ca;
    clawGroup.add(cg);
    const arm1 = mesh(bevelBox(0.14, 0.028, 0.032, 0.006), M.joint, 0.05, 0.10, 0, cg);
    arm1.rotation.z = 0.42;
    const arm2 = mesh(bevelBox(0.14, 0.024, 0.028, 0.006), M.joint, 0.16, 0.11, 0, cg);
    arm2.rotation.z = -0.28;
  }

  // Crackling electric arc rings at muzzle
  arcGroup = new THREE.Group();
  arcGroup.position.set(0.50, 0.18, 0);
  weaponPivot.add(arcGroup);
  const arcMat = new THREE.MeshBasicMaterial({ color: 0x77f0ff, transparent: true, opacity: 0.85, blending: THREE.AdditiveBlending });
  for (let i = 0; i < 3; i++) {
    const ar = mesh(torus(0.09 + i * 0.02, 0.009), arcMat, 0, 0, 0, arcGroup);
    ar.rotation.set(i * 1.1, i * 0.7, 0);
  }
  } // end procedural sentryGroup branch

  if (coilTower) {
    // Crackling plasma arc rings around top orb on GLB ElectroBot
    arcGroup = new THREE.Group();
    arcGroup.position.set(0, 0.62, 0);
    coilTower.add(arcGroup);
    const arcMat = new THREE.MeshBasicMaterial({ color: 0x77f0ff, transparent: true, opacity: 0.85, blending: THREE.AdditiveBlending });
    for (let i = 0; i < 3; i++) {
      const ar = mesh(torus(0.16 + i * 0.025, 0.01), arcMat, 0, 0, 0, arcGroup);
      ar.rotation.set(i * 1.1, i * 0.7, 0);
    }
  }

  // 2. Camouflage Group (car for Suburbs, cherry tree for Japan, cargo box for Oilrig)
  const camoGroup = new THREE.Group();
  torso.add(camoGroup);
  if (theme === 'japan') {
    // Camouflaged as a blooming Sakura Cherry Tree matching the upgraded map cherry trees
    const barkMat = new THREE.MeshStandardMaterial({ color: 0x3b2016, roughness: 0.88 });
    mesh(cyl(0.14, 0.24, 0.22, 8), barkMat, 0, 0.11, 0, camoGroup);
    const trunk = mesh(cyl(0.10, 0.15, 0.68, 8), barkMat, 0, 0.42, 0, camoGroup);
    trunk.rotation.z = 0.06;
    for (const [bx, by, bz, rx, rz] of [
      [0.16, 0.78, 0.10, 0.35, -0.58],
      [-0.17, 0.76, -0.10, -0.32, 0.55],
      [-0.08, 0.80, 0.16, 0.55, 0.25],
    ]) {
      const br = mesh(cyl(0.035, 0.075, 0.48, 6), barkMat, bx, by, bz, camoGroup);
      br.rotation.set(rx, 0, rz);
    }
    const pinkMat1 = new THREE.MeshStandardMaterial({ color: 0xff7da0, emissive: 0x380818, emissiveIntensity: 0.06, roughness: 0.78 });
    const pinkMat2 = new THREE.MeshStandardMaterial({ color: 0xf25c86, emissive: 0x2e0612, emissiveIntensity: 0.05, roughness: 0.80 });
    const whitePink = new THREE.MeshStandardMaterial({ color: 0xffb8cc, emissive: 0x330815, emissiveIntensity: 0.05, roughness: 0.76 });
    const cMain = mesh(new THREE.IcosahedronGeometry(0.48, 1), pinkMat1, 0, 1.16, 0, camoGroup);
    cMain.scale.set(1.30, 0.72, 1.30);
    const c1 = mesh(new THREE.IcosahedronGeometry(0.35, 1), pinkMat2, 0.32, 0.96, 0.18, camoGroup);
    c1.scale.set(1.18, 0.75, 1.15);
    const c2 = mesh(new THREE.IcosahedronGeometry(0.35, 1), pinkMat1, -0.32, 0.95, -0.16, camoGroup);
    c2.scale.set(1.18, 0.75, 1.18);
    const c3 = mesh(new THREE.IcosahedronGeometry(0.32, 1), whitePink, 0.02, 1.38, 0.02, camoGroup);
    c3.scale.set(1.15, 0.68, 1.15);
  } else if (theme === 'oilrig') {
    // Camouflaged as an offshore industrial cargo crate / box
    const boxMat = new THREE.MeshStandardMaterial({ color: 0x3b6ea5, roughness: 0.6, metalness: 0.25 });
    mesh(bevelBox(0.86, 0.76, 0.86, 0.04), boxMat, 0, 0.38, 0, camoGroup);
    mesh(bevelBox(0.88, 0.12, 0.88, 0.01), M.hazard, 0, 0.62, 0, camoGroup);
  } else if (theme === 'office') {
    // Office Floor: Camouflaged as a corporate office copier / printer unit
    const housingMat = new THREE.MeshLambertMaterial({ color: 0xd2d6dc });
    const lidMat = new THREE.MeshLambertMaterial({ color: 0x242830 });
    const trayMat = new THREE.MeshLambertMaterial({ color: 0x484e58 });
    const ledMat = new THREE.MeshLambertMaterial({ color: 0x00f0ff, emissive: 0x00c4dd });
    const paperMat = new THREE.MeshLambertMaterial({ color: 0xf5f7fa });
    const panelMat = new THREE.MeshLambertMaterial({ color: 0x323740 });

    // Main lower pedestal and paper drawer base
    mesh(bevelBox(0.72, 0.44, 0.62, 0.03), housingMat, 0, 0.22, 0, camoGroup);
    // Dark base plinth
    mesh(bevelBox(0.74, 0.06, 0.64, 0.015), lidMat, 0, 0.03, 0, camoGroup);
    // Upper scanning & printing engine section
    mesh(bevelBox(0.72, 0.22, 0.62, 0.025), housingMat, 0, 0.55, 0, camoGroup);
    // Dark scanner platen lid on top
    mesh(bevelBox(0.68, 0.04, 0.58, 0.015), lidMat, 0, 0.68, 0, camoGroup);
    // Automatic document feeder on top of scanner
    mesh(bevelBox(0.44, 0.07, 0.40, 0.015), housingMat, -0.04, 0.73, 0, camoGroup);
    // Angled touch control panel on front right
    mesh(bevelBox(0.18, 0.06, 0.16, 0.01), panelMat, 0.22, 0.69, 0.22, camoGroup);
    // Cyan status LED indicator on control panel
    mesh(box(0.04, 0.02, 0.04), ledMat, 0.22, 0.73, 0.26, camoGroup);
    // Side paper exit / sorter tray
    mesh(bevelBox(0.24, 0.03, 0.38, 0.01), trayMat, 0.44, 0.48, 0, camoGroup);
    // Printed paper sheet stack resting on tray
    mesh(bevelBox(0.18, 0.02, 0.30, 0.005), paperMat, 0.42, 0.50, 0, camoGroup);
  } else {
    // Suburbs: Camouflaged as a rusted junk car
    const carMat = new THREE.MeshStandardMaterial({ color: 0x8c3b2f, roughness: 0.72, metalness: 0.25 });
    const glassMat = new THREE.MeshStandardMaterial({ color: 0x1d242b, roughness: 0.4, metalness: 0.5 });
    const tireMat = new THREE.MeshStandardMaterial({ color: 0x1a1a1d, roughness: 0.9 });
    mesh(bevelBox(0.88, 0.34, 0.52, 0.04), carMat, 0, 0.25, 0, camoGroup);
    mesh(bevelBox(0.50, 0.32, 0.46, 0.04), carMat, -0.05, 0.56, 0, camoGroup);
    mesh(bevelBox(0.52, 0.22, 0.47, 0.02), glassMat, -0.05, 0.56, 0, camoGroup);
    for (const wx of [-0.27, 0.27]) {
      for (const wz of [-0.25, 0.25]) {
        const w = mesh(cyl(0.11, 0.11, 0.08, 12), tireMat, wx, 0.11, wz, camoGroup);
        w.rotation.x = Math.PI / 2;
      }
    }
  }

  const muzzle = new THREE.Object3D();
  muzzle.position.set(coilTower ? 0 : 0.52, coilTower ? 0.62 : 0.18, 0);
  weaponPivot.add(muzzle);

  root.traverse(o => { if (o.isMesh) { o.castShadow = !opts.ghost; o.receiveShadow = !opts.ghost; } });

  const rig = {
    root, body, hips, legs: [], torso, head, weaponPivot, muzzle,
    sentryGroup, camoGroup, arcGroup,
    coilTower,
    armRig: { r: { upper: new THREE.Group() }, l: { upper: new THREE.Group() } },
    D: { thigh: 0.2, shin: 0.2, knee: 1, head: 0.8 },
    cls: 'electrobot',
    revealed: false,
  };
  rig.anim = { phase: 0, crouch: 0, recoil: 0, spin: 0, spinV: 0, aimPitch: 0, idleT: Math.random() * 10, headYaw: 0 };
  poseElectroBot(rig, 0, false);
  return rig;
}

export function poseElectroBot(rig, dt, revealed = false) {
  const A = rig.anim;
  A.idleT += dt;
  rig.revealed = revealed;
  if (rig.sentryGroup && rig.camoGroup) {
    rig.sentryGroup.visible = !!revealed;
    rig.camoGroup.visible = !revealed;
  }
  if (revealed && rig.coilTower) {
    rig.coilTower.rotation.y += dt * 1.4;
  }
  if (revealed && rig.arcGroup) {
    rig.arcGroup.rotation.x += dt * 14;
    rig.arcGroup.rotation.y += dt * 19;
    const s = 0.85 + Math.sin(A.idleT * 28) * 0.25;
    rig.arcGroup.scale.setScalar(s);
  }
  return 0.35;
}

const ghostCache = new Map();
function ghostMats(hex) {
  if (ghostCache.has(hex)) return ghostCache.get(hex);
  const mat = new THREE.MeshBasicMaterial({ color: hex, transparent: true, opacity: 0.22, depthWrite: false });
  const glow = new THREE.MeshBasicMaterial({ color: hex, transparent: true, opacity: 0.5, depthWrite: false });
  const m = new Proxy({}, { get: (t, k) => (k === 'glow' || k === 'lens' ? glow : mat) });
  ghostCache.set(hex, m);
  return m;
}

// ---------------------------------------------------------------------------
// Civilian hostage droid
// ---------------------------------------------------------------------------
export function createHostageModel() {
  const white = new THREE.MeshStandardMaterial({ color: 0xe9e6df, metalness: 0.2, roughness: 0.45, map: panelTexture() });
  const orange = new THREE.MeshStandardMaterial({ color: 0xff7a1a, metalness: 0.3, roughness: 0.4 });
  const dark = new THREE.MeshStandardMaterial({ color: 0x222428, metalness: 0.6, roughness: 0.5 });
  const face = new THREE.MeshStandardMaterial({ color: 0x0a1a20, emissive: 0x39d0ff, emissiveIntensity: 1.8 });
  const root = new THREE.Group();
  const body = new THREE.Group(); root.add(body);
  const legs = [];
  for (const s of [-1, 1]) {
    const leg = new THREE.Group(); leg.position.set(0, 0.36, s * 0.08); body.add(leg);
    mesh(cyl(0.04, 0.035, 0.32, 10), dark, 0, -0.17, 0, leg);
    mesh(bevelBox(0.12, 0.04, 0.08, 0.012), orange, 0.02, -0.34, 0, leg);
    legs.push(leg);
  }
  const torso = mesh(cached('hcap', () => new THREE.CapsuleGeometry(0.15, 0.22, 6, 14)), white, 0, 0.6, 0, body);
  mesh(cached('hband', () => new THREE.CylinderGeometry(0.155, 0.155, 0.05, 16)), orange, 0, 0.55, 0, body);
  const head = new THREE.Group(); head.position.y = 0.88; body.add(head);
  mesh(sph(0.11, 16), white, 0, 0, 0, head);
  mesh(bevelBox(0.03, 0.06, 0.13, 0.01), face, 0.095, 0.01, 0, head);
  const arms = [];
  for (const s of [-1, 1]) {
    const arm = new THREE.Group(); arm.position.set(0, 0.74, s * 0.18); body.add(arm);
    mesh(cyl(0.03, 0.025, 0.28, 8), white, 0, 0.14, 0, arm);
    mesh(sph(0.035, 8), orange, 0, 0.29, 0, arm);
    arms.push(arm);
  }
  root.traverse(o => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
  void torso;
  return { root, body, legs, arms, head, t: Math.random() * 5 };
}

export function poseHostage(h, dt, moving, free) {
  h.t += dt;
  const ph = h.t * 9;
  h.legs.forEach((l, i) => { l.rotation.z = moving ? Math.sin(ph + i * Math.PI) * 0.5 : 0; });
  h.arms.forEach((a, i) => {
    if (free) { a.rotation.x = (i ? -1 : 1) * (0.25 + Math.sin(h.t * 6 + i) * 0.15); a.rotation.z = 0; }
    else { a.rotation.x = (i ? -1 : 1) * 2.9; a.rotation.z = moving ? Math.sin(ph + i * Math.PI) * 0.4 : 0; }
  });
  h.body.position.y = moving ? Math.abs(Math.sin(ph)) * 0.03 : Math.sin(h.t * 3) * 0.005;
  h.head.rotation.y = free ? Math.sin(h.t * 2.2) * 0.6 : 0;
}

// ---------------------------------------------------------------------------
// Flag & data core
// ---------------------------------------------------------------------------
export function createFlagModel(hex) {
  const g = new THREE.Group();
  const pole = mesh(cyl(0.025, 0.03, 1.9, 10), new THREE.MeshStandardMaterial({ color: 0xcfd3d8, metalness: 1, roughness: 0.25 }), 0, 0.95, 0, g);
  mesh(sph(0.05, 10), new THREE.MeshStandardMaterial({ color: hex, emissive: hex, emissiveIntensity: 2 }), 0, 1.92, 0, g);
  const geo = new THREE.PlaneGeometry(0.85, 0.52, 16, 8);
  geo.translate(0.425, 0, 0);
  const cloth = mesh(geo, new THREE.MeshStandardMaterial({ color: hex, side: THREE.DoubleSide, roughness: 0.8, emissive: hex, emissiveIntensity: 0.25 }), 0.02, 1.6, 0, g);
  cloth.userData.base = Float32Array.from(geo.attributes.position.array);
  void pole;
  return { group: g, cloth, t: Math.random() * 10 };
}
export function animateFlag(f, dt) {
  f.t += dt;
  const geo = f.cloth.geometry, p = geo.attributes.position, b = f.cloth.userData.base;
  for (let i = 0; i < p.count; i++) {
    const x = b[i * 3], y = b[i * 3 + 1];
    const k = x / 0.85;
    p.setZ(i, Math.sin(x * 7 - f.t * 6 + y * 2) * 0.07 * k);
    p.setY(i, y - k * k * 0.05);
  }
  p.needsUpdate = true;
  geo.computeVertexNormals();
}

export function createCoreModel() {
  const g = new THREE.Group();
  const ped = new THREE.MeshStandardMaterial({ color: 0x2b2f36, metalness: 0.8, roughness: 0.35 });
  mesh(cyl(0.22, 0.28, 0.12, 8), ped, 0, 0.06, 0, g);
  const crystal = mesh(cached('oct', () => new THREE.OctahedronGeometry(0.17, 0)),
    new THREE.MeshStandardMaterial({ color: 0x66ffe0, emissive: 0x22ffcc, emissiveIntensity: 2.2, metalness: 0.2, roughness: 0.1, transparent: true, opacity: 0.92 }), 0, 0.55, 0, g);
  const ring = mesh(torus(0.26, 0.012), new THREE.MeshStandardMaterial({ color: 0xffd36b, emissive: 0xffb020, emissiveIntensity: 1.5, metalness: 1, roughness: 0.2 }), 0, 0.55, 0, g);
  return { group: g, crystal, ring, t: Math.random() * 10 };
}
