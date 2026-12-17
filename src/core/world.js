// Three.js scene: 40x40 multi-theme diorama renderer (Rust Belt Suburbs, Rural Japan in Spring, Flaming Oil Rig).
// Coordinate convention: sim (x, y, z-up)  ->  three (x, z, y)   (three is Y-up).
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const PROP_NAMES = [
  'suburb_car', 'suburb_dumpster', 'suburb_tires', 'suburb_fence',
  'japan_lantern', 'japan_sake_barrels', 'japan_bamboo_fence', 'japan_cart',
  'oilrig_container', 'oilrig_drums', 'oilrig_forklift', 'oilrig_blastshield',
];
const propGlbCache = new Map();
const _mrCamWorld = new THREE.Vector3();

export async function preloadPropModels() {
  const loader = new GLTFLoader();
  await Promise.all(
    PROP_NAMES.map(async (name) => {
      try {
        const gltf = await loader.loadAsync(`./assets/props/${name}.glb`);
        propGlbCache.set(name, gltf.scene);
      } catch (err) {
        console.warn(`[props] Fallback to procedural for ${name}:`, err?.message || err);
      }
    })
  );
}
import { TILE, WALL_H, LOW_H, CLASSES, WEAPONS, CRATE_HP, SIGHT_RANGE, AIRSTRIKE_RADIUS, ELECTROBOT_RANGE } from './config.js';
import { GROUND, CRATE_KIND } from './map.js';
import {
  createRobotModel, poseRobot, createHostageModel, poseHostage,
  createFlagModel, animateFlag, createCoreModel, bevelBox, charredMaterial, hazardTexture
} from './models.js';
import { Effects } from './effects.js';
import { bodyHeight, projectTimeline, stateAtTime, splitMovePathByTime, checkGrenadeArc, muzzleZ, centerZ } from './sim.js';

const v3 = (x, y, z = 0) => new THREE.Vector3(x, y ? z : 0, y);
const v3sim = (x, y, z = 0) => new THREE.Vector3(x, z, y);
const PERIMETER_WALL_H = 1.65;

// ---------------------------------------------------------------------------
// Procedural Architectural & Terrain Textures
// ---------------------------------------------------------------------------
let _shingleTex = null, _rustedTinTex = null, _kawaraTex = null, _shojiTex = null, _crateTex = null;

function shingleRoofTexture() {
  if (_shingleTex) return _shingleTex;
  const c = document.createElement('canvas'); c.width = c.height = 256;
  const g = c.getContext('2d');
  g.fillStyle = '#6c655e'; g.fillRect(0, 0, 256, 256);
  for (let y = 0; y < 256; y += 16) {
    g.fillStyle = (y / 16) % 2 === 0 ? 'rgba(0,0,0,0.12)' : 'rgba(255,255,255,0.05)';
    g.fillRect(0, y, 256, 16);
    g.strokeStyle = 'rgba(30,26,22,0.45)'; g.lineWidth = 2;
    g.beginPath(); g.moveTo(0, y); g.lineTo(256, y); g.stroke();
    const off = ((y / 16) % 2) * 16;
    for (let x = off; x < 256; x += 32) {
      g.beginPath(); g.moveTo(x, y); g.lineTo(x, y + 16); g.stroke();
    }
  }
  // Weathering patches
  g.fillStyle = 'rgba(90, 60, 35, 0.25)';
  g.beginPath(); g.arc(80, 90, 45, 0, Math.PI * 2); g.fill();
  g.beginPath(); g.arc(190, 170, 55, 0, Math.PI * 2); g.fill();
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  _shingleTex = t;
  return t;
}

function rustedTinTexture() {
  if (_rustedTinTex) return _rustedTinTex;
  const c = document.createElement('canvas'); c.width = c.height = 256;
  const g = c.getContext('2d');
  g.fillStyle = '#7d6e63'; g.fillRect(0, 0, 256, 256);
  for (let x = 0; x < 256; x += 12) {
    g.fillStyle = 'rgba(255,255,255,0.12)'; g.fillRect(x, 0, 3, 256);
    g.fillStyle = 'rgba(25,18,14,0.28)'; g.fillRect(x + 6, 0, 3, 256);
  }
  // Rust streaks
  g.fillStyle = 'rgba(135, 58, 28, 0.42)';
  g.fillRect(20, 40, 90, 65);
  g.fillRect(140, 130, 85, 90);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  _rustedTinTex = t;
  return t;
}

function kawaraTileTexture() {
  if (_kawaraTex) return _kawaraTex;
  const c = document.createElement('canvas'); c.width = c.height = 256;
  const g = c.getContext('2d');
  g.fillStyle = '#242930'; g.fillRect(0, 0, 256, 256);
  for (let x = 0; x < 256; x += 16) {
    g.fillStyle = 'rgba(255,255,255,0.14)'; g.fillRect(x, 0, 4, 256);
    g.fillStyle = 'rgba(0,0,0,0.4)'; g.fillRect(x + 9, 0, 4, 256);
  }
  g.strokeStyle = 'rgba(10,12,16,0.55)'; g.lineWidth = 2;
  for (let y = 0; y < 256; y += 24) {
    g.beginPath(); g.moveTo(0, y); g.lineTo(256, y); g.stroke();
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  _kawaraTex = t;
  return t;
}

function shojiScreenTexture() {
  if (_shojiTex) return _shojiTex;
  const c = document.createElement('canvas'); c.width = c.height = 256;
  const g = c.getContext('2d');
  g.fillStyle = '#f2e8d5'; g.fillRect(0, 0, 256, 256);
  g.strokeStyle = '#3b2618'; g.lineWidth = 10;
  g.strokeRect(5, 5, 246, 246);
  g.lineWidth = 5;
  for (let x = 64; x < 256; x += 64) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x, 256); g.stroke(); }
  for (let y = 64; y < 256; y += 64) { g.beginPath(); g.moveTo(0, y); g.lineTo(256, y); g.stroke(); }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  _shojiTex = t;
  return t;
}

function crateTexture() {
  if (_crateTex) return _crateTex;
  const c = document.createElement('canvas'); c.width = c.height = 256;
  const g = c.getContext('2d');
  g.fillStyle = '#3b6ea5'; g.fillRect(0, 0, 256, 256);
  g.strokeStyle = '#1f3d5e'; g.lineWidth = 14; g.strokeRect(7, 7, 242, 242);
  g.lineWidth = 10; g.beginPath(); g.moveTo(14, 14); g.lineTo(242, 242); g.stroke();
  g.strokeStyle = 'rgba(255,255,255,0.22)'; g.lineWidth = 3; g.strokeRect(18, 18, 220, 220);
  g.fillStyle = '#ffd24c'; g.fillRect(24, 24, 68, 22);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  _crateTex = t;
  return t;
}

function labelTexture(text, color) {
  const c = document.createElement('canvas'); c.width = 256; c.height = 64;
  const g = c.getContext('2d');
  g.font = 'bold 34px "Segoe UI", Arial'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.lineWidth = 6; g.strokeStyle = 'rgba(0,0,0,0.85)'; g.strokeText(text, 128, 32);
  g.fillStyle = color; g.fillText(text, 128, 32);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

// ---------------------------------------------------------------------------
// High-Resolution Theme-Specific Ground Canvas (2048x2048 for 40x40 grid)
// ---------------------------------------------------------------------------
let _lavaTex = null;
function lavaTexture(repeatX = 7, repeatY = 7) {
  if (!_lavaTex) {
    const c = document.createElement('canvas'); c.width = c.height = 256;
    const g = c.getContext('2d');
    g.fillStyle = '#ff4e00';
    g.fillRect(0, 0, 256, 256);
    for (let i = 0; i < 24; i++) {
      const x = (i * 73) % 256, y = (i * 137) % 256, r = 24 + (i % 4) * 14;
      const gr = g.createRadialGradient(x, y, 2, x, y, r);
      gr.addColorStop(0, 'rgba(255, 240, 120, 0.95)');
      gr.addColorStop(0.5, 'rgba(255, 110, 10, 0.65)');
      gr.addColorStop(1, 'rgba(180, 20, 0, 0)');
      g.fillStyle = gr;
      g.fillRect(0, 0, 256, 256);
    }
    g.fillStyle = '#240b06';
    for (let i = 0; i < 42; i++) {
      const x = (i * 59 + 19) % 256, y = (i * 101 + 23) % 256;
      const rx = 14 + (i % 5) * 6, ry = 10 + ((i * 3) % 5) * 5;
      g.beginPath();
      g.ellipse(x, y, rx, ry, (i * 0.7) % Math.PI, 0, Math.PI * 2);
      g.fill();
    }
    const t = new THREE.CanvasTexture(c);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.colorSpace = THREE.SRGBColorSpace;
    _lavaTex = t;
  }
  _lavaTex.repeat.set(repeatX, repeatY);
  return _lavaTex;
}

function createThemeGroundTexture(map) {
  const W = map.w, H = map.h;
  const S = W > 44 ? 1280 : 2048;
  const pp = S / W; // ~22.9 px/tile on 56x56, 51.2 px/tile on 40x40
  const theme = map.theme || 'suburbs';
  const c = document.createElement('canvas');
  c.width = c.height = S;
  const g = c.getContext('2d');

  if (theme === 'suburbs') {
    // THEME 1: POOR AMERICAN SUBURBS (patchy dead grass, cracked asphalt, mud alleys)
    g.fillStyle = '#6a733b';
    g.fillRect(0, 0, S, S);

    for (let ty = 0; ty < H; ty++) {
      for (let tx = 0; tx < W; tx++) {
        const gt = map.getGround(tx, ty);
        const x0 = tx * pp, y0 = ty * pp;
        const v = map.variant[map.idx(tx, ty)] / 255;

        if (gt === GROUND.GRASS) {
          // Overgrown yellowing crabgrass + dead dirt patches
          g.fillStyle = ((tx + ty) % 2 === 0) ? '#6e753d' : '#616934';
          g.fillRect(x0, y0, pp + 1, pp + 1);
          g.fillStyle = v > 0.45 ? 'rgba(138, 118, 66, 0.42)' : 'rgba(72, 85, 38, 0.35)';
          g.beginPath();
          g.arc(x0 + pp * (0.3 + v * 0.4), y0 + pp * 0.5, pp * 0.42, 0, Math.PI * 2);
          g.fill();
        } else if (gt === GROUND.DIRT) {
          g.fillStyle = ((tx + ty) % 2 === 0) ? '#785d43' : '#6c523a';
          g.fillRect(x0, y0, pp + 1, pp + 1);
          // Tire ruts & mud puddles
          g.fillStyle = 'rgba(48, 36, 24, 0.38)';
          g.beginPath();
          g.arc(x0 + pp * 0.5, y0 + pp * 0.5, pp * 0.34, 0, Math.PI * 2);
          g.fill();
        } else if (gt === GROUND.SIDEWALK || gt === GROUND.PLAZA) {
          g.fillStyle = gt === GROUND.PLAZA ? '#807e78' : '#8c887f';
          g.fillRect(x0, y0, pp + 1, pp + 1);
          g.strokeStyle = 'rgba(40,38,34,0.38)';
          g.lineWidth = 2;
          g.strokeRect(x0, y0, pp, pp);
          // Cracks in concrete
          if (v > 0.65) {
            g.beginPath();
            g.moveTo(x0 + 4, y0 + pp * v);
            g.lineTo(x0 + pp * 0.5, y0 + pp * 0.5);
            g.lineTo(x0 + pp - 4, y0 + pp * (1 - v));
            g.stroke();
          }
        } else if (gt === GROUND.ROAD || gt === GROUND.PARKING) {
          g.fillStyle = gt === GROUND.PARKING ? '#36383d' : '#2d2f34';
          g.fillRect(x0, y0, pp + 1, pp + 1);
          // Asphalt tar patches & potholes
          if (v > 0.72) {
            g.fillStyle = 'rgba(18, 19, 22, 0.55)';
            g.beginPath();
            g.arc(x0 + pp * 0.45, y0 + pp * 0.55, pp * 0.22, 0, Math.PI * 2);
            g.fill();
          }
          if (v < 0.35) {
            g.strokeStyle = 'rgba(15, 15, 18, 0.65)';
            g.lineWidth = 1.8;
            g.beginPath();
            g.moveTo(x0 + 6, y0 + 10);
            g.lineTo(x0 + pp * 0.6, y0 + pp * 0.5);
            g.lineTo(x0 + pp - 5, y0 + pp - 8);
            g.stroke();
          }
        }
      }
    }

    // Faded yellow dashed centerlines on suburban streets
    g.strokeStyle = 'rgba(218, 175, 52, 0.78)';
    g.lineWidth = 3.5;
    g.setLineDash([14, 14]);
    for (let ty = 1; ty < H - 1; ty++) {
      for (let tx = 1; tx < W - 1; tx++) {
        if (map.getGround(tx, ty) === GROUND.ROAD && map.getGround(tx, ty + 1) === GROUND.ROAD &&
            map.getGround(tx, ty - 1) !== GROUND.ROAD && map.getGround(tx, ty + 2) !== GROUND.ROAD) {
          const y = (ty + 1) * pp;
          g.beginPath(); g.moveTo(tx * pp + 4, y); g.lineTo((tx + 1) * pp - 4, y); g.stroke();
        }
        if (map.getGround(tx, ty) === GROUND.ROAD && map.getGround(tx + 1, ty) === GROUND.ROAD &&
            map.getGround(tx - 1, ty) !== GROUND.ROAD && map.getGround(tx + 2, ty) !== GROUND.ROAD) {
          const x = (tx + 1) * pp;
          g.beginPath(); g.moveTo(x, ty * pp + 4); g.lineTo(x, (ty + 1) * pp - 4); g.stroke();
        }
      }
    }
    g.setLineDash([]);

  } else if (theme === 'japan') {
    // THEME 2: RURAL JAPAN IN SPRING (lush moss grass, stone paths, raked zen sand, turquoise stream, bridges)
    g.fillStyle = '#438c38';
    g.fillRect(0, 0, S, S);

    for (let ty = 0; ty < H; ty++) {
      for (let tx = 0; tx < W; tx++) {
        const gt = map.getGround(tx, ty);
        const x0 = tx * pp, y0 = ty * pp;
        const v = map.variant[map.idx(tx, ty)] / 255;

        if (gt === GROUND.GRASS) {
          g.fillStyle = ((tx + ty) % 2 === 0) ? '#46943b' : '#3d8533';
          g.fillRect(x0, y0, pp + 1, pp + 1);
          // Spring moss & fallen pink sakura petals on the grass
          g.fillStyle = v > 0.5 ? 'rgba(110, 205, 85, 0.22)' : 'rgba(40, 95, 32, 0.18)';
          g.beginPath(); g.arc(x0 + pp * 0.5, y0 + pp * 0.5, pp * 0.35, 0, Math.PI * 2); g.fill();
          if (v > 0.62) {
            g.fillStyle = 'rgba(255, 182, 198, 0.72)';
            for (let p = 0; p < 4; p++) {
              g.beginPath();
              g.arc(x0 + ((p * 17 + tx * 7) % 42) + 4, y0 + ((p * 23 + ty * 11) % 42) + 4, 2.6, 0, Math.PI * 2);
              g.fill();
            }
          }
        } else if (gt === GROUND.WATER) {
          if (theme === 'japan') {
            // Clear alpha so alphaTest floor cuts an open recessed river channel
            g.clearRect(x0, y0, pp + 1, pp + 1);
          } else {
            // Deep flowing mountain stream with dark riverbed edges & turquoise center
            const grd = g.createLinearGradient(x0, y0, x0 + pp, y0 + pp);
            grd.addColorStop(0, '#134e63');
            grd.addColorStop(0.5, '#1e7894');
            grd.addColorStop(1, '#155970');
            g.fillStyle = grd;
            g.fillRect(x0, y0, pp + 1, pp + 1);
          }
        } else if (gt === GROUND.BRIDGE) {
          // Traditional lacquered / cedar wooden bridge planks
          g.fillStyle = '#8c4f2b';
          g.fillRect(x0, y0, pp + 1, pp + 1);
          g.strokeStyle = '#4a2511';
          g.lineWidth = 2.5;
          for (let i = 0; i < pp; i += 8) {
            g.beginPath(); g.moveTo(x0 + i, y0); g.lineTo(x0 + i, y0 + pp); g.stroke();
          }
          g.fillStyle = '#b82921';
          g.fillRect(x0, y0, pp + 1, 5);
          g.fillRect(x0, y0 + pp - 5, pp + 1, 5);
        } else if (gt === GROUND.DIRT) {
          // Pebbled stream bank
          g.fillStyle = '#7d7362';
          g.fillRect(x0, y0, pp + 1, pp + 1);
          g.fillStyle = 'rgba(55, 50, 42, 0.35)';
          g.beginPath(); g.arc(x0 + pp * 0.4, y0 + pp * 0.5, pp * 0.25, 0, Math.PI * 2); g.fill();
        } else if (gt === GROUND.PARKING) {
          // Raked Zen gravel garden (karesansui) — balanced tone so planning indicators stay crisp
          g.fillStyle = '#b5afa2';
          g.fillRect(x0, y0, pp + 1, pp + 1);
          g.strokeStyle = 'rgba(85, 80, 72, 0.55)';
          g.lineWidth = 2;
          for (let r = 6; r < pp; r += 8) {
            g.beginPath(); g.moveTo(x0, y0 + r); g.lineTo(x0 + pp, y0 + r); g.stroke();
          }
        } else if (gt === GROUND.ROAD || gt === GROUND.PLAZA || gt === GROUND.SIDEWALK) {
          // Traditional slate flagstone paving
          g.fillStyle = gt === GROUND.PLAZA ? '#7d7970' : '#68655d';
          g.fillRect(x0, y0, pp + 1, pp + 1);
          g.strokeStyle = 'rgba(38, 36, 32, 0.52)';
          g.lineWidth = 2.5;
          g.strokeRect(x0 + 2, y0 + 2, pp * 0.46, pp * 0.46);
          g.strokeRect(x0 + pp * 0.5, y0 + 2, pp * 0.46, pp * 0.46);
          g.strokeRect(x0 + 2, y0 + pp * 0.5, pp * 0.46, pp * 0.46);
          g.strokeRect(x0 + pp * 0.5, y0 + pp * 0.5, pp * 0.46, pp * 0.46);
        }

      }
    }

  } else if (theme === 'oilrig') {
    // THEME 3: FLAMING OIL RIG IN THE OCEAN (steel grating, hazard stripes, oil stains, helipad)
    g.fillStyle = '#2d343d';
    g.fillRect(0, 0, S, S);

    for (let ty = 0; ty < H; ty++) {
      for (let tx = 0; tx < W; tx++) {
        const gt = map.getGround(tx, ty);
        const x0 = tx * pp, y0 = ty * pp;
        const v = map.variant[map.idx(tx, ty)] / 255;

        if (gt === GROUND.GRASS || gt === GROUND.PLAZA) {
          // Heavy riveted steel deck plates
          g.fillStyle = gt === GROUND.PLAZA ? '#3a424d' : (((tx + ty) % 2 === 0) ? '#2e353e' : '#282f37');
          g.fillRect(x0, y0, pp + 1, pp + 1);
          g.strokeStyle = 'rgba(15, 18, 22, 0.65)';
          g.lineWidth = 2;
          g.strokeRect(x0, y0, pp, pp);
          // Rust & oil stains
          if (v > 0.68) {
            g.fillStyle = 'rgba(120, 52, 22, 0.32)';
            g.fillRect(x0 + 6, y0 + 6, pp - 12, pp - 12);
          }
        } else if (gt === GROUND.DIRT) {
          // Rusted lower pipe grating with dark crude oil slicks
          g.fillStyle = '#3d281e';
          g.fillRect(x0, y0, pp + 1, pp + 1);
          g.fillStyle = 'rgba(12, 12, 15, 0.65)';
          g.beginPath(); g.arc(x0 + pp * 0.5, y0 + pp * 0.5, pp * 0.36, 0, Math.PI * 2); g.fill();
        } else if (gt === GROUND.SIDEWALK) {
          // Yellow/black industrial safety border plate
          g.fillStyle = '#38404a';
          g.fillRect(x0, y0, pp + 1, pp + 1);
          g.strokeStyle = 'rgba(235, 185, 35, 0.55)';
          g.lineWidth = 2;
          g.strokeRect(x0 + 2, y0 + 2, pp - 4, pp - 4);
        } else if (gt === GROUND.ROAD || gt === GROUND.BRIDGE) {
          // Steel catwalk grating
          g.fillStyle = '#46505c';
          g.fillRect(x0, y0, pp + 1, pp + 1);
          g.strokeStyle = 'rgba(20, 24, 28, 0.55)';
          g.lineWidth = 1.5;
          for (let i = 0; i < pp; i += 10) {
            g.beginPath();
            g.moveTo(x0 + i, y0); g.lineTo(x0 + i, y0 + pp);
            g.moveTo(x0, y0 + i); g.lineTo(x0 + pp, y0 + i);
            g.stroke();
          }
        } else if (gt === GROUND.PARKING) {
          // Helipad non-slip deck
          g.fillStyle = '#273038';
          g.fillRect(x0, y0, pp + 1, pp + 1);
        } else if (gt === GROUND.OCEAN_HOLE) {
          // Open hole in the rig deck revealing the ocean waves below
          g.clearRect(x0, y0, pp + 1, pp + 1);
        }
      }
    }

    // Draw yellow/black hazard warning stripes on deck tiles immediately bordering an OCEAN_HOLE
    for (let ty = 1; ty < H - 1; ty++) {
      for (let tx = 1; tx < W - 1; tx++) {
        if (map.getGround(tx, ty) === GROUND.OCEAN_HOLE) continue;
        const x0 = tx * pp, y0 = ty * pp;
        if (map.getGround(tx, ty - 1) === GROUND.OCEAN_HOLE) {
          g.fillStyle = '#e6b022'; g.fillRect(x0, y0, pp, 6);
        }
        if (map.getGround(tx, ty + 1) === GROUND.OCEAN_HOLE) {
          g.fillStyle = '#e6b022'; g.fillRect(x0, y0 + pp - 6, pp, 6);
        }
        if (map.getGround(tx - 1, ty) === GROUND.OCEAN_HOLE) {
          g.fillStyle = '#e6b022'; g.fillRect(x0, y0, 6, pp);
        }
        if (map.getGround(tx + 1, ty) === GROUND.OCEAN_HOLE) {
          g.fillStyle = '#e6b022'; g.fillRect(x0 + pp - 6, y0, 6, pp);
        }
      }
    }

    // Draw Helipad yellow circles & 'H' markings on the two helipad zones
    const drawHelipad = (cxTile, cyTile, radTiles) => {
      const cx = cxTile * pp, cy = cyTile * pp, r = radTiles * pp;
      g.strokeStyle = '#f5c22b';
      g.lineWidth = 8;
      g.beginPath(); g.arc(cx, cy, r, 0, Math.PI * 2); g.stroke();
      g.fillStyle = '#f5c22b';
      g.font = `bold ${Math.round(r * 1.1)}px Arial`;
      g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText('H', cx, cy);
    };
    const off = Math.round((W - 40) / 2);
    drawHelipad(14.0 + off, 5.0 + off, 2.2);
    drawHelipad(26.0 + off, 35.0 + off, 2.2);

    // Yellow hazard guidelines along main catwalks
    g.strokeStyle = 'rgba(245, 194, 43, 0.82)';
    g.lineWidth = 3.5;
    g.setLineDash([16, 12]);
    for (let ty = 1; ty < H - 1; ty++) {
      for (let tx = 1; tx < W - 1; tx++) {
        if (map.getGround(tx, ty) === GROUND.ROAD && map.getGround(tx, ty + 1) === GROUND.ROAD &&
            map.getGround(tx, ty - 1) !== GROUND.ROAD && map.getGround(tx, ty + 2) !== GROUND.ROAD) {
          const y = (ty + 1) * pp;
          g.beginPath(); g.moveTo(tx * pp + 4, y); g.lineTo((tx + 1) * pp - 4, y); g.stroke();
        }
        if (map.getGround(tx, ty) === GROUND.ROAD && map.getGround(tx + 1, ty) === GROUND.ROAD &&
            map.getGround(tx - 1, ty) !== GROUND.ROAD && map.getGround(tx + 2, ty) !== GROUND.ROAD) {
          const x = (tx + 1) * pp;
          g.beginPath(); g.moveTo(x, ty * pp + 4); g.lineTo(x, (ty + 1) * pp - 4); g.stroke();
        }
      }
    }
    g.setLineDash([]);

  } else if (theme === 'office') {
    // THEME 4: CORPORATE PENTHOUSE OFFICE FLOOR
    // Commercial corporate carpet grid, hallway runner strips, executive suites, breakroom checkered tile & conference rug
    g.fillStyle = '#3c4b5e';
    g.fillRect(0, 0, S, S);

    for (let ty = 0; ty < H; ty++) {
      for (let tx = 0; tx < W; tx++) {
        const gt = map.getGround(tx, ty);
        const x0 = tx * pp, y0 = ty * pp;
        const v = map.variant[map.idx(tx, ty)] / 255;

        if (gt === GROUND.GRASS) {
          // Commercial corporate carpet tile grid (#3c4b5e / #47586e alternating micro-grid)
          const isAlt = (tx + ty) % 2 === 0;
          g.fillStyle = isAlt ? '#3c4b5e' : '#47586e';
          g.fillRect(x0, y0, pp + 1, pp + 1);

          // 2x2 sub-tile carpet micro-grid
          const half = pp * 0.5;
          g.fillStyle = isAlt ? '#47586e' : '#3c4b5e';
          g.fillRect(x0 + half, y0, half, half);
          g.fillRect(x0, y0 + half, half, half);

          // Subtle carpet tile seam grid
          g.strokeStyle = 'rgba(28, 36, 48, 0.45)';
          g.lineWidth = 1;
          g.strokeRect(x0, y0, pp, pp);
          g.beginPath();
          g.moveTo(x0 + half, y0); g.lineTo(x0 + half, y0 + pp);
          g.moveTo(x0, y0 + half); g.lineTo(x0 + pp, y0 + half);
          g.stroke();

          // Subtle fabric texture noise
          if (v > 0.6) {
            g.fillStyle = 'rgba(255, 255, 255, 0.04)';
            g.fillRect(x0 + 2, y0 + 2, pp - 4, pp - 4);
          }
        } else if (gt === GROUND.ROAD) {
          // Main 3-tile wide hallway carpet runner strips (#2d3847) with subtle trim border lines
          g.fillStyle = '#2d3847';
          g.fillRect(x0, y0, pp + 1, pp + 1);

          // Subtle carpet pile runner grain
          g.strokeStyle = 'rgba(56, 70, 88, 0.35)';
          g.lineWidth = 1;
          for (let s = 4; s < pp; s += 8) {
            g.beginPath();
            g.moveTo(x0, y0 + s); g.lineTo(x0 + pp, y0 + s);
            g.stroke();
          }

          // Subtle trim border lines along hallway edges where it meets non-road tiles
          g.strokeStyle = '#4e5f73';
          g.lineWidth = 2.5;
          if (map.getGround(tx, ty - 1) !== GROUND.ROAD) {
            g.beginPath(); g.moveTo(x0, y0 + 1); g.lineTo(x0 + pp, y0 + 1); g.stroke();
          }
          if (map.getGround(tx, ty + 1) !== GROUND.ROAD) {
            g.beginPath(); g.moveTo(x0, y0 + pp - 1); g.lineTo(x0 + pp, y0 + pp - 1); g.stroke();
          }
          if (map.getGround(tx - 1, ty) !== GROUND.ROAD) {
            g.beginPath(); g.moveTo(x0 + 1, y0); g.lineTo(x0 + 1, y0 + pp); g.stroke();
          }
          if (map.getGround(tx + 1, ty) !== GROUND.ROAD) {
            g.beginPath(); g.moveTo(x0 + pp - 1, y0); g.lineTo(x0 + pp - 1, y0 + pp); g.stroke();
          }
        } else if (gt === GROUND.SIDEWALK) {
          // Executive corner suites & lobby slate/navy accent carpet (#32445c)
          g.fillStyle = ((tx + ty) % 2 === 0) ? '#32445c' : '#2b3b50';
          g.fillRect(x0, y0, pp + 1, pp + 1);

          // Executive weave crosshatch pattern
          g.strokeStyle = 'rgba(20, 28, 40, 0.4)';
          g.lineWidth = 1.2;
          g.strokeRect(x0 + 1, y0 + 1, pp - 2, pp - 2);
          g.strokeRect(x0 + pp * 0.25, y0 + pp * 0.25, pp * 0.5, pp * 0.5);
        } else if (gt === GROUND.PARKING) {
          // Open breakroom checkered kitchen tile floor (#cfd6df / #b9c3d0)
          const q = pp * 0.25;
          for (let iy = 0; iy < 4; iy++) {
            for (let ix = 0; ix < 4; ix++) {
              g.fillStyle = ((ix + iy) % 2 === 0) ? '#cfd6df' : '#b9c3d0';
              g.fillRect(x0 + ix * q, y0 + iy * q, q + 0.5, q + 0.5);
            }
          }
          // Thin dark grout grid
          g.strokeStyle = 'rgba(120, 130, 145, 0.65)';
          g.lineWidth = 1;
          g.strokeRect(x0, y0, pp, pp);
          for (let i = 1; i < 4; i++) {
            g.beginPath();
            g.moveTo(x0 + i * q, y0); g.lineTo(x0 + i * q, y0 + pp);
            g.moveTo(x0, y0 + i * q); g.lineTo(x0 + pp, y0 + i * q);
            g.stroke();
          }
        } else if (gt === GROUND.PLAZA) {
          // Central conference/meeting room warm corporate rug (#5a4638 with border trim)
          g.fillStyle = '#5a4638';
          g.fillRect(x0, y0, pp + 1, pp + 1);

          // Rich woven carpet texture
          g.fillStyle = ((tx + ty) % 2 === 0) ? '#5f4b3d' : '#554234';
          g.fillRect(x0 + 3, y0 + 3, pp - 6, pp - 6);

          // Elegant gold/cream corporate rug border if adjacent to non-plaza
          g.strokeStyle = '#a88562';
          g.lineWidth = 2.5;
          if (map.getGround(tx, ty - 1) !== GROUND.PLAZA) {
            g.beginPath(); g.moveTo(x0, y0 + 2); g.lineTo(x0 + pp, y0 + 2); g.stroke();
          }
          if (map.getGround(tx, ty + 1) !== GROUND.PLAZA) {
            g.beginPath(); g.moveTo(x0, y0 + pp - 2); g.lineTo(x0 + pp, y0 + pp - 2); g.stroke();
          }
          if (map.getGround(tx - 1, ty) !== GROUND.PLAZA) {
            g.beginPath(); g.moveTo(x0 + 2, y0); g.lineTo(x0 + 2, y0 + pp); g.stroke();
          }
          if (map.getGround(tx + 1, ty) !== GROUND.PLAZA) {
            g.beginPath(); g.moveTo(x0 + pp - 2, y0); g.lineTo(x0 + pp - 2, y0 + pp); g.stroke();
          }
        } else if (gt === GROUND.DIRT) {
          // Copy/mail bay & utility linoleum tile (#8b95a3)
          g.fillStyle = ((tx + ty) % 2 === 0) ? '#8b95a3' : '#808a98';
          g.fillRect(x0, y0, pp + 1, pp + 1);

          // Subtle linoleum tile seams & flecks
          g.strokeStyle = 'rgba(80, 90, 105, 0.45)';
          g.lineWidth = 1;
          g.strokeRect(x0, y0, pp, pp);
          if (v > 0.5) {
            g.fillStyle = 'rgba(230, 240, 250, 0.3)';
            g.fillRect(x0 + pp * 0.3, y0 + pp * 0.4, 3, 3);
            g.fillRect(x0 + pp * 0.7, y0 + pp * 0.6, 2, 2);
          }
        }
      }
    }
  }

  // Baked Ground-Plane Contact AO & Soft Directional Sun Shadows (zero runtime shadow-map cost!)
  const sunOffX = 0.34 * pp;
  const sunOffY = 0.28 * pp;
  if (map.buildings) {
    for (const b of map.buildings) {
      if (b.kind === 'compound_wall') continue;
      const bx = b.x * pp, by = b.y * pp, bw = b.w * pp, bh = b.h * pp;
      // Directional shadow cast toward bottom-right
      g.fillStyle = 'rgba(8, 10, 16, 0.26)';
      g.fillRect(bx + sunOffX, by + sunOffY, bw, bh);
      // Soft ambient occlusion perimeter ring around structure base
      const pad = pp * 0.14;
      g.fillStyle = 'rgba(8, 10, 16, 0.22)';
      g.fillRect(bx - pad, by - pad, bw + pad * 2, bh + pad * 2);
    }
  }
  for (let ty = 1; ty < H - 1; ty++) {
    for (let tx = 1; tx < W - 1; tx++) {
      const t = map.get(tx, ty);
      const gt = map.getGround(tx, ty);
      if (gt === GROUND.OCEAN_HOLE || (theme === 'japan' && gt === GROUND.WATER)) continue;
      if (t === TILE.WALL || t === TILE.LOW || t === TILE.CRATE) {
        const x0 = tx * pp, y0 = ty * pp;
        const sh = t === TILE.WALL ? 0.28 : 0.18;
        g.fillStyle = `rgba(6, 9, 15, ${sh})`;
        g.fillRect(x0 + pp * 0.24, y0 + pp * 0.20, pp * 0.92, pp * 0.92);
        const halo = pp * 0.10;
        g.fillStyle = 'rgba(6, 9, 15, 0.18)';
        g.fillRect(x0 - halo, y0 - halo, pp + halo * 2, pp + halo * 2);
      }
      // Subtle recessed riverbank edge lip on Sakura Valley land bordering stream
      if (theme === 'japan') {
        const x0 = tx * pp, y0 = ty * pp;
        g.fillStyle = 'rgba(18, 28, 18, 0.34)';
        if (map.getGround(tx, ty - 1) === GROUND.WATER) g.fillRect(x0, y0, pp, 5);
        if (map.getGround(tx, ty + 1) === GROUND.WATER) g.fillRect(x0, y0 + pp - 5, pp, 5);
        if (map.getGround(tx - 1, ty) === GROUND.WATER) g.fillRect(x0, y0, 5, pp);
        if (map.getGround(tx + 1, ty) === GROUND.WATER) g.fillRect(x0 + pp - 5, y0, 5, pp);
      }
    }
  }

  // Re-clear recessed water/ocean cutouts so shadow/AO edges never spill across transparent holes
  for (let ty = 0; ty < H; ty++) {
    for (let tx = 0; tx < W; tx++) {
      const gt = map.getGround(tx, ty);
      if (gt === GROUND.OCEAN_HOLE || (theme === 'japan' && gt === GROUND.WATER)) {
        g.clearRect(tx * pp, ty * pp, pp + 1, pp + 1);
      }
    }
  }

  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  t._canvas = c;
  t._ctx = g;
  t._pp = pp;
  return t;
}

// ---------------------------------------------------------------------------
// Architectural Building & Prop Mesh Builders (All 3 Themes)
// ---------------------------------------------------------------------------
function buildGabledRoofGeometry(w, d, h) {
  const shape = new THREE.Shape();
  shape.moveTo(-w / 2, 0);
  shape.lineTo(w / 2, 0);
  shape.lineTo(0, h);
  shape.closePath();
  const geo = new THREE.ExtrudeGeometry(shape, { depth: d, bevelEnabled: false });
  geo.translate(0, 0, -d / 2);
  geo.computeVertexNormals();
  const pos = geo.attributes.position, uv = geo.attributes.uv;
  for (let i = 0; i < pos.count; i++) {
    uv.setXY(i, (pos.getZ(i) / d + 0.5) * 2, (pos.getX(i) / w + 0.5) * 2);
  }
  return geo;
}

// --- THEME 1: POOR AMERICAN SUBURBS BUILDERS ---
const SUBURB_SIDING_COLORS = [0x9e9585, 0x879184, 0xa68972, 0x7c8791, 0x998c6e, 0x8a6d5b];
const SUBURB_ROOF_COLORS = [0x4a433d, 0x5c4638, 0x3d4247, 0x634b3b];

function buildSuburbHouseMesh(b) {
  const group = new THREE.Group();
  const W = b.w - 0.16, D = b.h - 0.16;
  const wallH = 1.22;
  const roofH = 0.65;
  const wallCol = SUBURB_SIDING_COLORS[b.style % SUBURB_SIDING_COLORS.length];
  const roofCol = SUBURB_ROOF_COLORS[b.style % SUBURB_ROOF_COLORS.length];

  // Cracked cinderblock foundation
  const base = new THREE.Mesh(
    bevelBox(b.w - 0.06, 0.14, b.h - 0.06, 0.02),
    new THREE.MeshStandardMaterial({ color: 0x6b6862, roughness: 0.92 })
  );
  base.position.y = 0.07;
  group.add(base);

  // Weathered clapboard walls
  const body = new THREE.Mesh(
    bevelBox(W, wallH, D, 0.03),
    new THREE.MeshStandardMaterial({ color: wallCol, roughness: 0.85, metalness: 0.04 })
  );
  body.position.y = 0.14 + wallH / 2;
  group.add(body);

  // Windows (some dimly lit yellow, some boarded up with plywood)
  const woodBoardMat = new THREE.MeshStandardMaterial({ color: 0x8c6842, roughness: 0.9 });
  const winMat = new THREE.MeshStandardMaterial({ color: 0x2a3028, emissive: 0xd99b38, emissiveIntensity: 0.28, roughness: 0.4 });
  const nx = Math.max(1, Math.floor(b.w - 0.5));
  for (let i = 0; i < nx; i++) {
    const wx = -W / 2 + (i + 0.5) * (W / nx);
    for (const s of [-1, 1]) {
      const wPane = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.32, 0.04), winMat);
      wPane.position.set(wx, 0.78, s * (D / 2 + 0.01));
      group.add(wPane);
      if ((i + b.style + (s > 0 ? 1 : 0)) % 3 === 0) {
        // Plywood board over window
        const board = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.36, 0.05), woodBoardMat);
        board.position.set(wx, 0.78, s * (D / 2 + 0.015));
        board.rotation.z = 0.06;
        group.add(board);
      }
    }
  }

  // Patched shingle/tin roof
  const roofMat = new THREE.MeshStandardMaterial({
    color: roofCol,
    map: b.style % 2 === 0 ? shingleRoofTexture() : rustedTinTexture(),
    roughness: 0.78,
  });
  const alongX = b.w >= b.h;
  const roofGeo = alongX
    ? buildGabledRoofGeometry(D + 0.18, W + 0.18, roofH)
    : buildGabledRoofGeometry(W + 0.18, D + 0.18, roofH);
  const roof = new THREE.Mesh(roofGeo, roofMat);
  if (alongX) roof.rotation.y = Math.PI / 2;
  roof.position.y = 0.14 + wallH;
  group.add(roof);

  // Blue tarp patch or rusted chimney
  const chim = new THREE.Mesh(
    bevelBox(0.28, roofH + 0.25, 0.28, 0.02),
    new THREE.MeshStandardMaterial({ color: 0x7a3828, roughness: 0.9 })
  );
  chim.position.set(W * 0.25, 0.14 + wallH + roofH * 0.5, -D * 0.2);
  group.add(chim);

  group.position.set(b.x + b.w / 2, 0, b.y + b.h / 2);
  group.traverse(o => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
  return group;
}

function buildTrailerMesh(b) {
  const group = new THREE.Group();
  const W = b.w - 0.18, D = b.h - 0.18;
  const H = 1.05;
  const trailerCols = [0xc8c4b8, 0x9ab0a8, 0xc7b293, 0xa8b4c2];
  const stripeCols = [0x8c3b2b, 0x2e5f73, 0x6e552c, 0x4d5d6e];

  // Cinderblock jacks / dark underbelly
  const blocks = new THREE.Mesh(
    bevelBox(W - 0.1, 0.22, D - 0.1, 0.02),
    new THREE.MeshStandardMaterial({ color: 0x3a3835, roughness: 0.9 })
  );
  blocks.position.y = 0.11;
  group.add(blocks);

  // Corrugated metal mobile home body
  const body = new THREE.Mesh(
    bevelBox(W, H, D, 0.04),
    new THREE.MeshStandardMaterial({ color: trailerCols[b.style % trailerCols.length], roughness: 0.62, metalness: 0.25 })
  );
  body.position.y = 0.22 + H / 2;
  group.add(body);

  // Faded side stripe
  const stripe = new THREE.Mesh(
    bevelBox(W + 0.02, 0.18, D + 0.02, 0.01),
    new THREE.MeshStandardMaterial({ color: stripeCols[b.style % stripeCols.length], roughness: 0.7 })
  );
  stripe.position.y = 0.68;
  group.add(stripe);

  // Rusted slightly arched tin roof + AC box
  const roof = new THREE.Mesh(
    bevelBox(W + 0.06, 0.1, D + 0.06, 0.02),
    new THREE.MeshStandardMaterial({ map: rustedTinTexture(), roughness: 0.75, metalness: 0.3 })
  );
  roof.position.y = 0.22 + H + 0.04;
  group.add(roof);

  const ac = new THREE.Mesh(
    bevelBox(0.45, 0.22, 0.42, 0.02),
    new THREE.MeshStandardMaterial({ color: 0x827e75, roughness: 0.6, metalness: 0.4 })
  );
  ac.position.set(-W * 0.2, 0.22 + H + 0.18, 0);
  group.add(ac);

  group.position.set(b.x + b.w / 2, 0, b.y + b.h / 2);
  group.traverse(o => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
  return group;
}

function buildBodegaMesh(b) {
  const group = new THREE.Group();
  const W = b.w - 0.14, D = b.h - 0.14;
  const H = 1.65;
  const brickCols = [0x8c4635, 0x7a5c43, 0x6e6a63, 0x824f3e];

  const main = new THREE.Mesh(
    bevelBox(W, H, D, 0.04),
    new THREE.MeshStandardMaterial({ color: brickCols[b.style % brickCols.length], roughness: 0.85 })
  );
  main.position.y = H / 2;
  group.add(main);

  // Tar & gravel flat roof with parapet
  const parapet = new THREE.Mesh(
    bevelBox(W + 0.08, 0.18, D + 0.08, 0.02),
    new THREE.MeshStandardMaterial({ color: 0x45423e, roughness: 0.8 })
  );
  parapet.position.y = H + 0.06;
  group.add(parapet);

  const tarRoof = new THREE.Mesh(
    bevelBox(W - 0.18, 0.06, D - 0.18, 0.01),
    new THREE.MeshStandardMaterial({ color: 0x262523, roughness: 0.95 })
  );
  tarRoof.position.y = H + 0.12;
  group.add(tarRoof);

  // Storefront awning & glowing neon sign strip
  const awning = new THREE.Mesh(
    bevelBox(W * 0.85, 0.14, D + 0.28, 0.02),
    new THREE.MeshStandardMaterial({ color: b.style % 2 === 0 ? 0x9e2a22 : 0x265c42, roughness: 0.7 })
  );
  awning.position.y = 1.05;
  group.add(awning);

  const neon = new THREE.Mesh(
    new THREE.BoxGeometry(W * 0.6, 0.16, D + 0.12),
    new THREE.MeshStandardMaterial({ color: 0xffaa33, emissive: 0xff6611, emissiveIntensity: 1.5 })
  );
  neon.position.y = 1.38;
  group.add(neon);

  group.position.set(b.x + b.w / 2, 0, b.y + b.h / 2);
  group.traverse(o => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
  return group;
}

function buildDeadTreeMesh(x, y, style = 0) {
  const group = new THREE.Group();
  const trunkMat = new THREE.MeshStandardMaterial({ color: 0x523c2a, roughness: 0.92 });
  const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.15, 0.75, 7), trunkMat);
  trunk.position.y = 0.37;
  group.add(trunk);

  // Sparse autumn/scrub foliage
  const scrubCols = [0x6e6936, 0x7d6233, 0x566335, 0x85582e];
  const foliageMat = new THREE.MeshStandardMaterial({ color: scrubCols[style % scrubCols.length], roughness: 0.88 });
  const c1 = new THREE.Mesh(new THREE.DodecahedronGeometry(0.36, 0), foliageMat);
  c1.position.set(0.04, 0.88, 0);
  group.add(c1);
  const c2 = new THREE.Mesh(new THREE.DodecahedronGeometry(0.24, 0), foliageMat);
  c2.position.set(-0.16, 0.75, 0.12);
  group.add(c2);

  group.position.set(x + 0.5, 0, y + 0.5);
  group.traverse(o => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
  return group;
}

// --- THEME 2: RURAL JAPAN IN SPRING BUILDERS ---
function buildMinkaMesh(b) {
  const group = new THREE.Group();
  const W = b.w - 0.18, D = b.h - 0.18;
  const wallH = 1.18;
  const roofH = 0.82;

  // Stone foundation & dark cedar engawa veranda deck
  const stoneBase = new THREE.Mesh(
    bevelBox(b.w - 0.04, 0.14, b.h - 0.04, 0.02),
    new THREE.MeshStandardMaterial({ color: 0x6e6c66, roughness: 0.88 })
  );
  stoneBase.position.y = 0.07;
  group.add(stoneBase);

  const veranda = new THREE.Mesh(
    bevelBox(b.w, 0.08, b.h, 0.02),
    new THREE.MeshStandardMaterial({ color: 0x4d2e1b, roughness: 0.75 })
  );
  veranda.position.y = 0.16;
  group.add(veranda);

  // Shoji screen & white plaster timber-frame walls
  const body = new THREE.Mesh(
    bevelBox(W, wallH, D, 0.02),
    new THREE.MeshStandardMaterial({ map: shojiScreenTexture(), roughness: 0.65 })
  );
  body.position.y = 0.2 + wallH / 2;
  group.add(body);

  // Dark cedar corner posts & lintel beams
  const woodMat = new THREE.MeshStandardMaterial({ color: 0x382012, roughness: 0.78 });
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const post = new THREE.Mesh(new THREE.BoxGeometry(0.1, wallH, 0.1), woodMat);
      post.position.set(sx * (W / 2), 0.2 + wallH / 2, sz * (D / 2));
      group.add(post);
    }
  }

  // Broad dark ceramic Kawara tiled roof with overhanging eaves
  const roofMat = new THREE.MeshStandardMaterial({
    color: b.style % 3 === 0 ? 0x2b323b : 0x23272e,
    map: kawaraTileTexture(),
    roughness: 0.55,
    metalness: 0.2,
  });
  const eaveskirt = new THREE.Mesh(
    bevelBox(b.w + 0.28, 0.09, b.h + 0.28, 0.02),
    roofMat
  );
  eaveskirt.position.y = 0.2 + wallH;
  group.add(eaveskirt);

  const alongX = b.w >= b.h;
  const roofGeo = alongX
    ? buildGabledRoofGeometry(b.h + 0.24, b.w + 0.24, roofH)
    : buildGabledRoofGeometry(b.w + 0.24, b.h + 0.24, roofH);
  const roof = new THREE.Mesh(roofGeo, roofMat);
  if (alongX) roof.rotation.y = Math.PI / 2;
  roof.position.y = 0.24 + wallH;
  group.add(roof);

  // Ornamental white/gold ridge beam (shachihoko /棟)
  const ridge = new THREE.Mesh(
    bevelBox(alongX ? b.w + 0.3 : 0.14, 0.12, alongX ? 0.14 : b.h + 0.3, 0.02),
    new THREE.MeshStandardMaterial({ color: 0xd9d4c7, roughness: 0.5 })
  );
  ridge.position.y = 0.24 + wallH + roofH;
  group.add(ridge);

  group.position.set(b.x + b.w / 2, 0, b.y + b.h / 2);
  group.traverse(o => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
  return group;
}

function buildPagodaMesh(b) {
  const group = new THREE.Group();
  const W = b.w - 0.12, D = b.h - 0.12;
  const tiers = b.stories || 2;
  const vermilionMat = new THREE.MeshStandardMaterial({ color: 0xc8281e, roughness: 0.55 });
  const roofMat = new THREE.MeshStandardMaterial({ color: 0x22262e, map: kawaraTileTexture(), roughness: 0.5, metalness: 0.25 });
  const goldMat = new THREE.MeshStandardMaterial({ color: 0xf2c138, roughness: 0.3, metalness: 0.8 });

  // Stone podium
  const podium = new THREE.Mesh(
    bevelBox(b.w, 0.22, b.h, 0.03),
    new THREE.MeshStandardMaterial({ color: 0x7d7a72, roughness: 0.85 })
  );
  podium.position.y = 0.11;
  group.add(podium);

  let curY = 0.22;
  for (let t = 0; t < tiers; t++) {
    const scale = 1 - t * 0.22;
    const tw = W * scale, td = D * scale, th = 0.72;
    const core = new THREE.Mesh(bevelBox(tw, th, td, 0.02), vermilionMat);
    core.position.y = curY + th / 2;
    group.add(core);

    const eaveW = (b.w + 0.32) * scale, eaveD = (b.h + 0.32) * scale;
    const eave = new THREE.Mesh(bevelBox(eaveW, 0.12, eaveD, 0.03), roofMat);
    eave.position.y = curY + th + 0.04;
    group.add(eave);

    const cap = new THREE.Mesh(bevelBox(eaveW * 0.75, 0.18, eaveD * 0.75, 0.03), roofMat);
    cap.position.y = curY + th + 0.16;
    group.add(cap);

    curY += th + 0.22;
  }

  // Golden Sorin spire on top
  const spire = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.09, 0.65, 8), goldMat);
  spire.position.y = curY + 0.32;
  group.add(spire);

  group.position.set(b.x + b.w / 2, 0, b.y + b.h / 2);
  group.traverse(o => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
  return group;
}

function buildSakuraTreeMesh(x, y, style = 0) {
  const group = new THREE.Group();
  // Dark Horizontal-Banded Cherry Bark (Sakura-hada)
  const barkMat = new THREE.MeshStandardMaterial({ color: 0x3b2016, roughness: 0.88 });
  const rootFlare = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.24, 0.22, 8), barkMat);
  rootFlare.position.y = 0.11;
  group.add(rootFlare);

  const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.10, 0.15, 0.68, 8), barkMat);
  trunk.position.y = 0.42;
  trunk.rotation.z = ((style % 3) - 1) * 0.07;
  group.add(trunk);

  // Spreading gnarled cherry branches reaching up into the blossom canopy
  const branchConfigs = [
    { x: 0.16, y: 0.78, z: 0.10, rx: 0.35, rz: -0.58, len: 0.52 },
    { x: -0.17, y: 0.76, z: -0.10, rx: -0.32, rz: 0.55, len: 0.50 },
    { x: -0.08, y: 0.80, z: 0.16, rx: 0.55, rz: 0.25, len: 0.46 },
    { x: 0.10, y: 0.82, z: -0.15, rx: -0.52, rz: -0.30, len: 0.44 },
  ];
  for (const bc of branchConfigs) {
    const br = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.075, bc.len, 6), barkMat);
    br.position.set(bc.x, bc.y, bc.z);
    br.rotation.set(bc.rx, 0, bc.rz);
    group.add(br);
  }

  // Lush multi-tiered Japanese Somei-Yoshino & Yaezakura cherry blossom canopy
  // Uses rich cherry pinks with low emissive so blossoms retain crisp pink petal contrast under bloom
  const sakuraPalette = [0xff7da0, 0xf25c86, 0xff9eb8, 0xe86892];
  const mainMat = new THREE.MeshStandardMaterial({
    color: sakuraPalette[style % sakuraPalette.length],
    emissive: 0x380818,
    emissiveIntensity: 0.06,
    roughness: 0.78,
  });
  const blushMat = new THREE.MeshStandardMaterial({
    color: sakuraPalette[(style + 1) % sakuraPalette.length],
    emissive: 0x2e0612,
    emissiveIntensity: 0.05,
    roughness: 0.80,
  });
  const whitePinkMat = new THREE.MeshStandardMaterial({
    color: 0xffb8cc,
    emissive: 0x330815,
    emissiveIntensity: 0.05,
    roughness: 0.76,
  });

  // Wide umbrella-shaped cherry blossom clusters
  const clusters = [
    { x: 0.0, y: 1.18, z: 0.0, r: 0.50, sx: 1.32, sy: 0.72, sz: 1.32, mat: mainMat },
    { x: 0.34, y: 0.98, z: 0.20, r: 0.36, sx: 1.20, sy: 0.75, sz: 1.15, mat: blushMat },
    { x: -0.34, y: 0.96, z: -0.18, r: 0.36, sx: 1.18, sy: 0.75, sz: 1.20, mat: mainMat },
    { x: -0.20, y: 1.02, z: 0.32, r: 0.33, sx: 1.15, sy: 0.72, sz: 1.15, mat: whitePinkMat },
    { x: 0.22, y: 1.04, z: -0.30, r: 0.33, sx: 1.15, sy: 0.72, sz: 1.15, mat: blushMat },
    { x: 0.04, y: 1.40, z: 0.02, r: 0.35, sx: 1.18, sy: 0.68, sz: 1.18, mat: whitePinkMat },
    { x: 0.42, y: 0.84, z: -0.06, r: 0.24, sx: 1.10, sy: 0.70, sz: 1.10, mat: whitePinkMat },
    { x: -0.40, y: 0.85, z: 0.10, r: 0.24, sx: 1.10, sy: 0.70, sz: 1.10, mat: blushMat },
  ];
  for (const c of clusters) {
    const puff = new THREE.Mesh(new THREE.IcosahedronGeometry(c.r, 1), c.mat);
    puff.position.set(c.x, c.y, c.z);
    puff.scale.set(c.sx, c.sy, c.sz);
    group.add(puff);
  }

  // Fallen pink sakura blossom carpet around base of trunk
  const petalRing = new THREE.Mesh(
    new THREE.CircleGeometry(0.54, 20),
    new THREE.MeshBasicMaterial({ color: 0xffb7c5, transparent: true, opacity: 0.62, depthWrite: false })
  );
  petalRing.rotation.x = -Math.PI / 2;
  petalRing.position.y = 0.018;
  group.add(petalRing);

  group.position.set(x + 0.5, 0, y + 0.5);
  group.traverse(o => { if (o.isMesh && o !== petalRing) { o.castShadow = true; o.receiveShadow = true; } });
  return group;
}

function buildBambooGroveMesh(x, y, style = 0) {
  const group = new THREE.Group();
  const stalkMat = new THREE.MeshStandardMaterial({ color: 0x4e8c32, roughness: 0.45 });
  const leafMat = new THREE.MeshStandardMaterial({ color: 0x62ad3e, roughness: 0.75 });
  const offsets = [[-0.18, -0.15], [0.18, -0.12], [0, 0.16], [-0.14, 0.18], [0.16, 0.15]];
  for (let i = 0; i < offsets.length; i++) {
    const [ox, oz] = offsets[i];
    const h = 1.45 + ((i + style) % 3) * 0.25;
    const stalk = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.045, h, 6), stalkMat);
    stalk.position.set(ox, h / 2, oz);
    group.add(stalk);
    const crown = new THREE.Mesh(new THREE.DodecahedronGeometry(0.22, 0), leafMat);
    crown.position.set(ox, h, oz);
    group.add(crown);
  }
  group.position.set(x + 0.5, 0, y + 0.5);
  group.traverse(o => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
  return group;
}

function buildJapaneseRockMesh(b) {
  const group = new THREE.Group();
  const stoneMat = new THREE.MeshStandardMaterial({ color: 0x697075, roughness: 0.88 });
  const mossMat = new THREE.MeshStandardMaterial({ color: 0x3e7d34, roughness: 0.9 });
  for (let i = 0; i < 4; i++) {
    const rw = (b.w - 0.2) * (0.85 - i * 0.15);
    const rd = (b.h - 0.2) * (0.85 - i * 0.15);
    const rh = 0.48 + i * 0.34;
    const rock = new THREE.Mesh(bevelBox(rw, rh, rd, 0.09), i === 3 ? mossMat : stoneMat);
    rock.position.set((i % 2 ? 0.15 : -0.15), rh / 2, (i % 3 ? -0.12 : 0.12));
    rock.rotation.y = i * 0.3;
    group.add(rock);
  }
  group.position.set(b.x + b.w / 2, 0, b.y + b.h / 2);
  group.traverse(o => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
  return group;
}

// --- THEME 3: FLAMING OIL RIG IN THE OCEAN BUILDERS ---
function buildDerrickMesh(b) {
  const group = new THREE.Group();
  const W = b.w - 0.14, D = b.h - 0.14;
  const steelRed = new THREE.MeshStandardMaterial({ color: 0xc83228, roughness: 0.45, metalness: 0.65 });
  const steelWhite = new THREE.MeshStandardMaterial({ color: 0xe6e9ed, roughness: 0.45, metalness: 0.65 });
  const darkSteel = new THREE.MeshStandardMaterial({ color: 0x262c34, roughness: 0.5, metalness: 0.8 });
  const hazardMat = new THREE.MeshStandardMaterial({ map: hazardTexture(), roughness: 0.5 });

  // Heavy drill floor substructure
  const base = new THREE.Mesh(bevelBox(W, 0.65, D, 0.04), darkSteel);
  base.position.y = 0.325;
  group.add(base);

  const band = new THREE.Mesh(bevelBox(W + 0.04, 0.16, D + 0.04, 0.01), hazardMat);
  band.position.y = 0.58;
  group.add(band);

  // Towering 4-legged tapered red/white lattice derrick
  const towerH = 2.85;
  for (let tier = 0; tier < 4; tier++) {
    const t0 = tier / 4, t1 = (tier + 1) / 4;
    const w0 = W * (0.85 - t0 * 0.42), d0 = D * (0.85 - t0 * 0.42);
    const y0 = 0.65 + t0 * towerH, y1 = 0.65 + t1 * towerH;
    const mat = tier % 2 === 0 ? steelRed : steelWhite;
    const ring = new THREE.Mesh(bevelBox(w0, 0.12, d0, 0.02), mat);
    ring.position.y = y1;
    group.add(ring);

    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.08, (y1 - y0) + 0.08, 6), mat);
        leg.position.set(sx * (w0 * 0.44), (y0 + y1) / 2, sz * (d0 * 0.44));
        group.add(leg);
      }
    }
  }

  // Central drill pipe & travelling block
  const pipe = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.14, towerH, 10), darkSteel);
  pipe.position.y = 0.65 + towerH / 2;
  group.add(pipe);

  // Crown block & red aircraft warning beacon
  const beacon = new THREE.Mesh(
    new THREE.SphereGeometry(0.14, 10, 10),
    new THREE.MeshBasicMaterial({ color: 0xff3311 })
  );
  beacon.position.y = 0.65 + towerH + 0.22;
  group.add(beacon);

  group.position.set(b.x + b.w / 2, 0, b.y + b.h / 2);
  group.traverse(o => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
  return group;
}

function buildOilTankMesh(b) {
  const group = new THREE.Group();
  const radius = Math.min(b.w, b.h) * 0.44;
  const H = 1.95;
  const tankCols = [0xd99b26, 0xc84328, 0x3b6e9c, 0xc7ccd1];
  const tankMat = new THREE.MeshStandardMaterial({
    color: tankCols[b.style % tankCols.length],
    roughness: 0.38,
    metalness: 0.62,
  });
  const darkMetal = new THREE.MeshStandardMaterial({ color: 0x252b33, roughness: 0.5, metalness: 0.8 });
  const hazardMat = new THREE.MeshStandardMaterial({ map: hazardTexture(), roughness: 0.5 });

  // Containment bund base
  const pad = new THREE.Mesh(bevelBox(b.w - 0.1, 0.22, b.h - 0.1, 0.03), darkMetal);
  pad.position.y = 0.11;
  group.add(pad);

  // Main cylindrical storage tank
  const cyl = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, H, 24), tankMat);
  cyl.position.y = 0.22 + H / 2;
  group.add(cyl);

  // Hazard stripe band around middle
  const stripe = new THREE.Mesh(new THREE.CylinderGeometry(radius + 0.02, radius + 0.02, 0.24, 24), hazardMat);
  stripe.position.y = 0.22 + H * 0.55;
  group.add(stripe);

  // Domed cap & valve manifold
  const dome = new THREE.Mesh(new THREE.CylinderGeometry(radius * 0.7, radius, 0.2, 24), darkMetal);
  dome.position.y = 0.22 + H + 0.1;
  group.add(dome);

  group.position.set(b.x + b.w / 2, 0, b.y + b.h / 2);
  group.traverse(o => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
  return group;
}

function buildFlareStackMesh(b) {
  const group = new THREE.Group();
  const W = b.w - 0.14, D = b.h - 0.14;
  const darkMetal = new THREE.MeshStandardMaterial({ color: 0x262a30, roughness: 0.5, metalness: 0.8 });
  const rustMetal = new THREE.MeshStandardMaterial({ color: 0x6e3522, roughness: 0.7, metalness: 0.5 });
  const emberMat = new THREE.MeshStandardMaterial({
    color: 0xff7711,
    emissive: 0xff4400,
    emissiveIntensity: 3.2,
    roughness: 0.3,
  });

  // Ruptured wellhead / burner base
  const base = new THREE.Mesh(bevelBox(W, 0.85, D, 0.04), darkMetal);
  base.position.y = 0.425;
  group.add(base);

  // Glowing molten/burning wellhead core
  const fireCore = new THREE.Mesh(bevelBox(W * 0.75, 0.35, D * 0.75, 0.03), emberMat);
  fireCore.position.y = 0.92;
  group.add(fireCore);

  // Tall exhaust flare stack pipe
  const stackH = 2.45;
  const stack = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.26, stackH, 12), rustMetal);
  stack.position.y = 0.85 + stackH / 2;
  group.add(stack);

  // Glowing burner nozzle at top of flare stack
  const nozzle = new THREE.Mesh(new THREE.CylinderGeometry(0.26, 0.2, 0.28, 12), emberMat);
  nozzle.position.y = 0.85 + stackH;
  group.add(nozzle);

  group.position.set(b.x + b.w / 2, 0, b.y + b.h / 2);
  group.traverse(o => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
  return group;
}

function buildRigModuleMesh(b) {
  const group = new THREE.Group();
  const W = b.w - 0.14, D = b.h - 0.14;
  const H = 1.68;
  const modCols = [0xd96b27, 0x2b6ca3, 0xd4a024, 0x6c7a89];
  const bodyMat = new THREE.MeshStandardMaterial({
    color: modCols[b.style % modCols.length],
    roughness: 0.45,
    metalness: 0.55,
  });
  const frameMat = new THREE.MeshStandardMaterial({ color: 0x222830, roughness: 0.5, metalness: 0.75 });
  const winMat = new THREE.MeshStandardMaterial({ color: 0xffe088, emissive: 0xffaa22, emissiveIntensity: 0.9 });

  const main = new THREE.Mesh(bevelBox(W, H, D, 0.04), bodyMat);
  main.position.y = H / 2;
  group.add(main);

  const roof = new THREE.Mesh(bevelBox(W + 0.08, 0.16, D + 0.08, 0.02), frameMat);
  roof.position.y = H + 0.06;
  group.add(roof);

  // Porthole windows
  for (const s of [-1, 1]) {
    const port = new THREE.Mesh(new THREE.BoxGeometry(W * 0.65, 0.22, 0.05), winMat);
    port.position.set(0, 1.05, s * (D / 2 + 0.01));
    group.add(port);
  }

  // Rooftop radar dome / vents
  const dome = new THREE.Mesh(
    new THREE.SphereGeometry(0.32, 12, 10),
    new THREE.MeshStandardMaterial({ color: 0xebedf0, roughness: 0.3 })
  );
  dome.position.set(W * 0.22, H + 0.32, 0);
  group.add(dome);

  group.position.set(b.x + b.w / 2, 0, b.y + b.h / 2);
  group.traverse(o => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
  return group;
}

function buildPipeStackMesh(b) {
  const group = new THREE.Group();
  const W = b.w - 0.14, D = b.h - 0.14;
  const alongX = b.w >= b.h;
  const len = (alongX ? W : D);
  const span = (alongX ? D : W);
  const frameMat = new THREE.MeshStandardMaterial({ color: 0x262c34, roughness: 0.5, metalness: 0.8 });
  const pipeCols = [0xd99b26, 0xc83228, 0x8a95a1];

  const base = new THREE.Mesh(bevelBox(W, 0.25, D, 0.03), frameMat);
  base.position.y = 0.125;
  group.add(base);

  for (let row = 0; row < 2; row++) {
    for (let col = 0; col < 3; col++) {
      const pMat = new THREE.MeshStandardMaterial({ color: pipeCols[(row + col) % 3], roughness: 0.35, metalness: 0.7 });
      const pipe = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.14, len, 12), pMat);
      const offset = (col - 1) * (span * 0.28);
      const py = 0.45 + row * 0.34;
      if (alongX) {
        pipe.rotation.z = Math.PI / 2;
        pipe.position.set(0, py, offset);
      } else {
        pipe.rotation.x = Math.PI / 2;
        pipe.position.set(offset, py, 0);
      }
      group.add(pipe);
    }
  }

  group.position.set(b.x + b.w / 2, 0, b.y + b.h / 2);
  group.traverse(o => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
  return group;
}

// --- LOW COVER (CRATE_KIND) BUILDERS BY THEME ---
const RUST_CAR_COLORS = [0x8c3b2f, 0x4b6b73, 0x7a6a53, 0x5c6358, 0x8f5b38, 0x635d69];
const CONTAINER_COLORS = [0x2e608c, 0x8f3a2e, 0xc48b28, 0x2e7568, 0x4a5568];
const DUMPSTER_COLORS = [0x2f5e42, 0x385873, 0x6e4a32, 0x4b535c];
const DRUM_COLORS = [0x2f5f94, 0x9c3228, 0xc7891e, 0x3b6e4c];

const _propSharedMats = new Map();
const _propMainColorMats = new Map();
const _propVertexMats = new Map();
let _propHazardMat = null;

function getSharedPropMaterial(origMat, matName, mainColorHex) {
  if (matName.startsWith('PropVertexMat')) {
    const tint = mainColorHex != null ? mainColorHex : 0xffffff;
    if (!_propVertexMats.has(tint)) {
      _propVertexMats.set(tint, new THREE.MeshLambertMaterial({
        vertexColors: true,
        color: tint,
      }));
    }
    return _propVertexMats.get(tint);
  }
  if (matName.startsWith('PropHazard')) {
    if (!_propHazardMat) {
      _propHazardMat = new THREE.MeshLambertMaterial({ map: hazardTexture() });
    }
    return _propHazardMat;
  }
  if (matName.startsWith('PropMain') && mainColorHex != null) {
    const key = `${origMat.uuid}|${mainColorHex}`;
    if (!_propMainColorMats.has(key)) {
      const m = origMat.clone();
      m.color.setHex(mainColorHex);
      _propMainColorMats.set(key, m);
    }
    return _propMainColorMats.get(key);
  }
  if (!_propSharedMats.has(origMat.uuid)) {
    _propSharedMats.set(origMat.uuid, origMat);
  }
  return _propSharedMats.get(origMat.uuid);
}

function instantiatePropGlb(name, rot, mainColorHex = null) {
  const cached = propGlbCache.get(name);
  if (!cached) return null;
  const g = cached.clone(true);
  const mats = [];
  let mainMesh = null;

  g.traverse((o) => {
    if (!o.isMesh) return;
    o.castShadow = false;
    o.receiveShadow = false;
    if (Array.isArray(o.material)) {
      const mapped = o.material.map(mm => getSharedPropMaterial(mm, mm?.name || '', mainColorHex));
      o.material = mapped;
      mats.push(...mapped);
      if (!mainMesh) mainMesh = o;
    } else if (o.material) {
      const matName = o.material.name || '';
      const shared = getSharedPropMaterial(o.material, matName, mainColorHex);
      o.material = shared;
      mats.push(shared);
      if (!mainMesh || matName.startsWith('PropMain')) mainMesh = o;
    }
  });
  if (rot === 1) g.rotation.y = Math.PI / 2;
  return { g, m: mainMesh || g, mats };
}

// --- THEME 4: OFFICE FLOOR MATERIALS & BUILDERS ---
const _officeMats = {
  walnut: new THREE.MeshLambertMaterial({ color: 0x4a2e1b }),
  deskTop: new THREE.MeshLambertMaterial({ color: 0x3e4550 }),
  deskMetal: new THREE.MeshLambertMaterial({ color: 0x1f242b }),
  chairFabric: new THREE.MeshLambertMaterial({ color: 0x222831 }),
  chairFrame: new THREE.MeshLambertMaterial({ color: 0x111317 }),
  screenBezel: new THREE.MeshLambertMaterial({ color: 0x181c22 }),
  screenGlow: new THREE.MeshLambertMaterial({ color: 0x38bdf8, emissive: 0x0284c7, emissiveIntensity: 0.8 }),
  keyboard: new THREE.MeshLambertMaterial({ color: 0x2a3038 }),

  cubicleFabric: new THREE.MeshLambertMaterial({ color: 0x2e6575 }),
  cubicleFabricSlate: new THREE.MeshLambertMaterial({ color: 0x3e5265 }),
  cubicleFrame: new THREE.MeshLambertMaterial({ color: 0x828f9d }),
  cubicleFoot: new THREE.MeshLambertMaterial({ color: 0x2b323c }),

  filingBody: new THREE.MeshLambertMaterial({ color: 0x9ca3af }),
  filingDark: new THREE.MeshLambertMaterial({ color: 0x2e353f }),
  filingHandle: new THREE.MeshLambertMaterial({ color: 0xe5e7eb }),

  copierBody: new THREE.MeshLambertMaterial({ color: 0xe2e8f0 }),
  copierDark: new THREE.MeshLambertMaterial({ color: 0x1e242c }),
  copierScreen: new THREE.MeshLambertMaterial({ color: 0x34d399, emissive: 0x059669, emissiveIntensity: 0.6 }),

  coolerBase: new THREE.MeshLambertMaterial({ color: 0xf1f5f9 }),
  coolerAlcove: new THREE.MeshLambertMaterial({ color: 0x334155 }),
  coolerJug: new THREE.MeshLambertMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.65 }),
  tapRed: new THREE.MeshLambertMaterial({ color: 0xef4444 }),
  tapBlue: new THREE.MeshLambertMaterial({ color: 0x3b82f6 }),

  cafeTop: new THREE.MeshLambertMaterial({ color: 0xf8fafc }),
  cafeChrome: new THREE.MeshLambertMaterial({ color: 0x64748b }),

  vendingBody: new THREE.MeshLambertMaterial({ color: 0x1e242d }),
  vendingCyanGlow: new THREE.MeshLambertMaterial({ color: 0x38bdf8, emissive: 0x0284c7, emissiveIntensity: 0.9 }),
  vendingAmberGlow: new THREE.MeshLambertMaterial({ color: 0xf59e0b, emissive: 0xd97706, emissiveIntensity: 0.9 }),
  vendingTrim: new THREE.MeshLambertMaterial({ color: 0x0f1318 }),

  planterPot: new THREE.MeshLambertMaterial({ color: 0xd8dde4 }),
  planterDarkPot: new THREE.MeshLambertMaterial({ color: 0x242a33 }),
  planterSoil: new THREE.MeshLambertMaterial({ color: 0x231a14 }),
  plantLeafDark: new THREE.MeshLambertMaterial({ color: 0x236836 }),
  plantLeafLight: new THREE.MeshLambertMaterial({ color: 0x358d4a }),

  baseboard: new THREE.MeshLambertMaterial({ color: 0x2a323e }),
  topCap: new THREE.MeshLambertMaterial({ color: 0x384454 }),
};

const _officeDrywallMat = new THREE.MeshLambertMaterial({ color: 0xdce3ec });
const _officeBaseboardMat = _officeMats.baseboard;
const _officeTopCapMat = _officeMats.topCap;
const _officePerimeterGlassMat = new THREE.MeshLambertMaterial({
  color: 0x60a5fa,
  transparent: true,
  opacity: 0.38,
  depthWrite: false,
});

const _officeVertexMat = new THREE.MeshLambertMaterial({ vertexColors: true });
const _officeMergedGeoCache = new Map();

function buildMergedColoredGeometry(cacheKey, parts) {
  let cached = _officeMergedGeoCache.get(cacheKey);
  if (cached) return cached;

  const geometries = [];
  for (const p of parts) {
    let geo;
    if (p.kind === 'cyl') {
      geo = new THREE.CylinderGeometry(p.rTop ?? 0.5, p.rBot ?? 0.5, p.h ?? 1, p.seg ?? 12);
    } else if (p.kind === 'dodec') {
      geo = new THREE.DodecahedronGeometry(p.r ?? 0.2, 0);
    } else {
      geo = new THREE.BoxGeometry(p.w ?? 1, p.h ?? 1, p.d ?? 1);
    }

    const nonIndexed = geo.index ? geo.toNonIndexed() : geo;
    if (geo !== nonIndexed) geo.dispose();

    const m4 = new THREE.Matrix4();
    if (p.rx || p.ry || p.rz) {
      const euler = new THREE.Euler(p.rx || 0, p.ry || 0, p.rz || 0);
      m4.makeRotationFromEuler(euler);
    }
    m4.setPosition(p.x || 0, p.y || 0, p.z || 0);
    nonIndexed.applyMatrix4(m4);

    const col = new THREE.Color(p.color ?? 0xffffff);
    const vCount = nonIndexed.attributes.position.count;
    const colors = new Float32Array(vCount * 3);
    for (let i = 0; i < vCount; i++) {
      colors[i * 3] = col.r;
      colors[i * 3 + 1] = col.g;
      colors[i * 3 + 2] = col.b;
    }
    nonIndexed.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geometries.push(nonIndexed);
  }

  let totalVerts = 0;
  for (const g of geometries) totalVerts += g.attributes.position.count;

  const posArr = new Float32Array(totalVerts * 3);
  const normArr = new Float32Array(totalVerts * 3);
  const colArr = new Float32Array(totalVerts * 3);

  let offset = 0;
  for (const g of geometries) {
    posArr.set(g.attributes.position.array, offset * 3);
    normArr.set(g.attributes.normal.array, offset * 3);
    colArr.set(g.attributes.color.array, offset * 3);
    offset += g.attributes.position.count;
    g.dispose();
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(posArr, 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(normArr, 3));
  merged.setAttribute('color', new THREE.BufferAttribute(colArr, 3));

  _officeMergedGeoCache.set(cacheKey, merged);
  return merged;
}

function buildOfficeVendingMesh(b) {
  const style = b.style || 0;
  const isCyan = (style % 2 === 0);
  const glowCol = isCyan ? 0x38bdf8 : 0xf59e0b;
  const cacheKey = 'office_vending_' + (isCyan ? 0 : 1);
  const bodyH = 1.85, bodyW = 0.86, bodyD = 0.78;

  const parts = [
    { kind: 'box', w: bodyW, h: bodyH, d: bodyD, x: 0, y: bodyH / 2, z: 0, color: 0x1e242d },
    { kind: 'box', w: bodyW - 0.12, h: 1.10, d: 0.04, x: 0, y: 1.05, z: bodyD / 2 + 0.015, color: glowCol },
    { kind: 'box', w: bodyW - 0.12, h: 0.22, d: 0.03, x: 0, y: 1.68, z: bodyD / 2 + 0.012, color: glowCol },
    { kind: 'box', w: bodyW - 0.22, h: 0.26, d: 0.05, x: 0, y: 0.22, z: bodyD / 2 + 0.02, color: 0x0f1318 },
    { kind: 'box', w: 0.12, h: 0.32, d: 0.03, x: bodyW / 2 - 0.12, y: 1.05, z: bodyD / 2 + 0.025, color: 0x0f1318 },
  ];

  const geo = buildMergedColoredGeometry(cacheKey, parts);
  const mesh = new THREE.Mesh(geo, _officeVertexMat);
  mesh.position.set(b.x + b.w / 2, 0, b.y + b.h / 2);
  if (b.rot === 1) mesh.rotation.y = Math.PI / 2;
  return mesh;
}

function buildOfficePlantMesh(bOrX, maybeY, maybeStyle) {
  const isObj = typeof bOrX === 'object' && bOrX !== null;
  const x = isObj ? bOrX.x + (bOrX.w ? bOrX.w / 2 : 0.5) : bOrX + 0.5;
  const z = isObj ? bOrX.y + (bOrX.h ? bOrX.h / 2 : 0.5) : maybeY + 0.5;
  const style = isObj ? (bOrX.style || 0) : (maybeStyle || 0);

  const isLightPot = (style % 2 === 0);
  const potColor = isLightPot ? 0xd8dde4 : 0x242a33;
  const cacheKey = 'office_plant_' + (isLightPot ? 0 : 1);

  const parts = [
    { kind: 'cyl', rTop: 0.26, rBot: 0.20, h: 0.42, seg: 10, y: 0.21, color: potColor },
    { kind: 'cyl', rTop: 0.24, rBot: 0.24, h: 0.03, seg: 10, y: 0.40, color: 0x231a14 },
    { kind: 'cyl', rTop: 0.03, rBot: 0.045, h: 0.45, seg: 6, y: 0.58, color: 0x111317 },
    { kind: 'dodec', r: 0.28, x: 0, y: 0.96, z: 0, color: 0x358d4a },
    { kind: 'dodec', r: 0.22, x: 0.14, y: 0.78, z: 0.08, color: 0x236836 },
    { kind: 'dodec', r: 0.24, x: -0.12, y: 0.74, z: -0.10, color: 0x358d4a },
    { kind: 'dodec', r: 0.20, x: -0.10, y: 0.82, z: 0.12, color: 0x236836 },
    { kind: 'dodec', r: 0.19, x: 0.11, y: 0.68, z: -0.12, color: 0x358d4a },
  ];

  const geo = buildMergedColoredGeometry(cacheKey, parts);
  const mesh = new THREE.Mesh(geo, _officeVertexMat);
  mesh.position.set(x, 0, z);
  return mesh;
}

function getOfficeCrateInfo(map, x, y) {
  const idx = map.idx(x, y);
  const kind = map.crateKind ? map.crateKind[idx] : CRATE_KIND.CRATE;
  const rot = map.crateRot ? map.crateRot[idx] : 0;
  const variant = map.variant[idx];
  const groundType = map.getGround ? map.getGround(x, y) : -1;

  let cacheKey;
  if (kind === CRATE_KIND.CAR) {
    const isWalnut = (variant % 2 === 0);
    cacheKey = 'office_desk_' + (isWalnut ? 1 : 0);
  } else if (kind === CRATE_KIND.BARRIER) {
    if (groundType === GROUND.PLAZA) {
      cacheKey = 'office_conf_table';
    } else {
      const isSlate = (variant % 2 !== 0);
      cacheKey = 'office_cubicle_' + (isSlate ? 1 : 0);
    }
  } else {
    const crateType = variant % 4;
    if (crateType === 0) {
      const isCharcoal = (variant % 8 >= 4);
      cacheKey = 'office_filing_' + (isCharcoal ? 1 : 0);
    } else if (crateType === 1) {
      cacheKey = 'office_copier';
    } else if (crateType === 2) {
      cacheKey = 'office_cooler';
    } else {
      cacheKey = 'office_cafe_table';
    }
  }
  return { kind, variant, rot, groundType, cacheKey };
}

function buildLowCoverMesh(theme, kind, variant, rot, defaultCrateMat, groundType = -1) {
  if (theme === 'office') {
    if (kind === CRATE_KIND.CAR) {
      // Workstation / Executive Desk (~0.85 tall walnut/slate desk, flatscreen monitor with glowing cyan screen, keyboard, tucked swivel chair ~0.90 tall)
      const isWalnut = (variant % 2 === 0);
      const topColor = isWalnut ? 0x4a2e1b : 0x3e4550;
      const cacheKey = 'office_desk_' + (isWalnut ? 1 : 0);
      const parts = [
        { kind: 'box', w: 0.88, h: 0.05, d: 0.58, x: 0, y: 0.825, z: 0, color: topColor },
        { kind: 'box', w: 0.04, h: 0.80, d: 0.54, x: -0.41, y: 0.40, z: 0, color: 0x1f242b },
        { kind: 'box', w: 0.04, h: 0.80, d: 0.54, x: 0.41, y: 0.40, z: 0, color: 0x1f242b },
        { kind: 'box', w: 0.78, h: 0.45, d: 0.02, x: 0, y: 0.56, z: -0.25, color: 0x1f242b },
        { kind: 'box', w: 0.16, h: 0.015, d: 0.12, x: 0, y: 0.855, z: -0.14, color: 0x181c22 },
        { kind: 'box', w: 0.03, h: 0.15, d: 0.02, x: 0, y: 0.925, z: -0.15, color: 0x181c22 },
        { kind: 'box', w: 0.42, h: 0.25, d: 0.02, x: 0, y: 1.05, z: -0.14, color: 0x181c22 },
        { kind: 'box', w: 0.38, h: 0.21, d: 0.01, x: 0, y: 1.05, z: -0.128, color: 0x38bdf8 },
        { kind: 'box', w: 0.32, h: 0.015, d: 0.11, x: 0, y: 0.855, z: 0.08, color: 0x2a3038 },
        { kind: 'cyl', rTop: 0.03, rBot: 0.18, h: 0.14, seg: 6, x: 0, y: 0.07, z: 0.22, color: 0x111317 },
        { kind: 'cyl', rTop: 0.02, rBot: 0.02, h: 0.30, seg: 6, x: 0, y: 0.24, z: 0.22, color: 0x111317 },
        { kind: 'box', w: 0.34, h: 0.06, d: 0.32, x: 0, y: 0.44, z: 0.22, color: 0x222831 },
        { kind: 'box', w: 0.32, h: 0.42, d: 0.04, x: 0, y: 0.68, z: 0.37, rx: -0.05, color: 0x222831 },
      ];
      const geo = buildMergedColoredGeometry(cacheKey, parts);
      const mesh = new THREE.Mesh(geo, _officeVertexMat);
      if (rot === 1) mesh.rotation.y = Math.PI / 2;
      return { g: mesh, m: mesh, mats: [] };
    }

    if (kind === CRATE_KIND.BARRIER) {
      if (groundType === GROUND.PLAZA) {
        // Walnut conference table segment on GROUND.PLAZA (~0.85 tall)
        const cacheKey = 'office_conf_table';
        const parts = [
          { kind: 'box', w: 0.94, h: 0.06, d: 0.56, x: 0, y: 0.82, z: 0, color: 0x4a2e1b },
          { kind: 'box', w: 0.18, h: 0.79, d: 0.32, x: 0, y: 0.395, z: 0, color: 0x828f9d },
          { kind: 'box', w: 0.24, h: 0.015, d: 0.08, x: 0, y: 0.855, z: 0, color: 0x2a3038 },
        ];
        const geo = buildMergedColoredGeometry(cacheKey, parts);
        const mesh = new THREE.Mesh(geo, _officeVertexMat);
        if (rot === 1) mesh.rotation.y = Math.PI / 2;
        return { g: mesh, m: mesh, mats: [] };
      } else {
        // Fabric cubicle partition panel (~1.15 tall with aluminum frame)
        const isSlate = (variant % 2 !== 0);
        const fabricCol = isSlate ? 0x3e5265 : 0x2e6575;
        const cacheKey = 'office_cubicle_' + (isSlate ? 1 : 0);
        const parts = [
          { kind: 'box', w: 0.94, h: 1.15, d: 0.08, x: 0, y: 0.575, z: 0, color: 0x828f9d },
          { kind: 'box', w: 0.88, h: 1.05, d: 0.09, x: 0, y: 0.575, z: 0, color: fabricCol },
          { kind: 'box', w: 0.05, h: 0.035, d: 0.36, x: -0.36, y: 0.018, z: 0, color: 0x2b323c },
          { kind: 'box', w: 0.05, h: 0.035, d: 0.36, x: 0.36, y: 0.018, z: 0, color: 0x2b323c },
        ];
        const geo = buildMergedColoredGeometry(cacheKey, parts);
        const mesh = new THREE.Mesh(geo, _officeVertexMat);
        if (rot === 1) mesh.rotation.y = Math.PI / 2;
        return { g: mesh, m: mesh, mats: [] };
      }
    }

    // CRATE_KIND.CRATE: Variant mix
    const crateType = variant % 4;

    if (crateType === 0) {
      // Filing cabinet (~1.30 tall with drawer pulls)
      const isCharcoal = (variant % 8 >= 4);
      const cabCol = isCharcoal ? 0x2e353f : 0x9ca3af;
      const cacheKey = 'office_filing_' + (isCharcoal ? 1 : 0);
      const parts = [
        { kind: 'box', w: 0.54, h: 1.30, d: 0.62, x: 0, y: 0.65, z: 0, color: cabCol },
        { kind: 'box', w: 0.18, h: 0.025, d: 0.02, x: 0, y: 0.22, z: 0.315, color: 0xe5e7eb },
        { kind: 'box', w: 0.18, h: 0.025, d: 0.02, x: 0, y: 0.52, z: 0.315, color: 0xe5e7eb },
        { kind: 'box', w: 0.18, h: 0.025, d: 0.02, x: 0, y: 0.82, z: 0.315, color: 0xe5e7eb },
        { kind: 'box', w: 0.18, h: 0.025, d: 0.02, x: 0, y: 1.12, z: 0.315, color: 0xe5e7eb },
      ];
      const geo = buildMergedColoredGeometry(cacheKey, parts);
      const mesh = new THREE.Mesh(geo, _officeVertexMat);
      if (rot === 1) mesh.rotation.y = Math.PI / 2;
      return { g: mesh, m: mesh, mats: [] };
    } else if (crateType === 1) {
      // Office copier / printer (~1.15 tall)
      const cacheKey = 'office_copier';
      const parts = [
        { kind: 'box', w: 0.78, h: 0.52, d: 0.68, x: 0, y: 0.26, z: 0, color: 0x1e242c },
        { kind: 'box', w: 0.74, h: 0.38, d: 0.64, x: 0, y: 0.71, z: 0, color: 0xe2e8f0 },
        { kind: 'box', w: 0.68, h: 0.06, d: 0.58, x: 0, y: 0.92, z: 0, color: 0xe2e8f0 },
        { kind: 'box', w: 0.16, h: 0.12, d: 0.04, x: 0.24, y: 0.95, z: 0.28, rx: -0.3, color: 0x34d399 },
        { kind: 'box', w: 0.22, h: 0.03, d: 0.38, x: -0.46, y: 0.64, z: 0, color: 0x1e242c },
      ];
      const geo = buildMergedColoredGeometry(cacheKey, parts);
      const mesh = new THREE.Mesh(geo, _officeVertexMat);
      if (rot === 1) mesh.rotation.y = Math.PI / 2;
      return { g: mesh, m: mesh, mats: [] };
    } else if (crateType === 2) {
      // Water cooler (~1.15 tall with translucent blue jug)
      const cacheKey = 'office_cooler';
      const parts = [
        { kind: 'box', w: 0.38, h: 0.70, d: 0.38, x: 0, y: 0.35, z: 0, color: 0xf1f5f9 },
        { kind: 'box', w: 0.26, h: 0.22, d: 0.16, x: 0, y: 0.48, z: 0.12, color: 0x334155 },
        { kind: 'box', w: 0.025, h: 0.04, d: 0.04, x: -0.05, y: 0.53, z: 0.12, color: 0xef4444 },
        { kind: 'box', w: 0.025, h: 0.04, d: 0.04, x: 0.05, y: 0.53, z: 0.12, color: 0x3b82f6 },
        { kind: 'cyl', rTop: 0.07, rBot: 0.14, h: 0.08, seg: 10, x: 0, y: 0.74, z: 0, color: 0x38bdf8 },
        { kind: 'cyl', rTop: 0.16, rBot: 0.16, h: 0.35, seg: 10, x: 0, y: 0.95, z: 0, color: 0x38bdf8 },
      ];
      const geo = buildMergedColoredGeometry(cacheKey, parts);
      const mesh = new THREE.Mesh(geo, _officeVertexMat);
      if (rot === 1) mesh.rotation.y = Math.PI / 2;
      return { g: mesh, m: mesh, mats: [] };
    } else {
      // Breakroom round cafe table (~0.85 tall)
      const cacheKey = 'office_cafe_table';
      const parts = [
        { kind: 'cyl', rTop: 0.42, rBot: 0.42, h: 0.04, seg: 16, x: 0, y: 0.83, z: 0, color: 0xf8fafc },
        { kind: 'cyl', rTop: 0.03, rBot: 0.03, h: 0.80, seg: 8, x: 0, y: 0.40, z: 0, color: 0x64748b },
        { kind: 'cyl', rTop: 0.24, rBot: 0.24, h: 0.02, seg: 16, x: 0, y: 0.01, z: 0, color: 0x64748b },
        { kind: 'cyl', rTop: 0.035, rBot: 0.035, h: 0.07, seg: 8, x: 0.12, y: 0.885, z: 0.08, color: 0xf1f5f9 },
      ];
      const geo = buildMergedColoredGeometry(cacheKey, parts);
      const mesh = new THREE.Mesh(geo, _officeVertexMat);
      if (rot === 1) mesh.rotation.y = Math.PI / 2;
      return { g: mesh, m: mesh, mats: [] };
    }
  }
  if (theme === 'japan') {
    if (kind === CRATE_KIND.CAR) {
      const pick = (variant % 2 === 0) ? 'japan_lantern' : 'japan_cart';
      const prop = instantiatePropGlb(pick, rot, null);
      if (prop) return prop;
    } else if (kind === CRATE_KIND.BARRIER) {
      const prop = instantiatePropGlb('japan_bamboo_fence', rot, null);
      if (prop) return prop;
    } else {
      const prop = instantiatePropGlb('japan_sake_barrels', rot, null);
      if (prop) return prop;
    }
  } else if (theme === 'oilrig') {
    if (kind === CRATE_KIND.CAR) {
      const prop = instantiatePropGlb('oilrig_forklift', rot, 0xf0aa1c);
      if (prop) return prop;
    } else if (kind === CRATE_KIND.BARRIER) {
      const prop = instantiatePropGlb('oilrig_blastshield', rot, 0x5c6876);
      if (prop) return prop;
    } else {
      const isDrums = (variant % 3 === 1);
      const name = isDrums ? 'oilrig_drums' : 'oilrig_container';
      const col = isDrums
        ? DRUM_COLORS[variant % DRUM_COLORS.length]
        : CONTAINER_COLORS[variant % CONTAINER_COLORS.length];
      const prop = instantiatePropGlb(name, rot, col);
      if (prop) return prop;
    }
  } else {
    // Suburbs
    if (kind === CRATE_KIND.CAR) {
      const prop = instantiatePropGlb('suburb_car', rot, RUST_CAR_COLORS[variant % RUST_CAR_COLORS.length]);
      if (prop) return prop;
    } else if (kind === CRATE_KIND.BARRIER) {
      const isFence = (variant % 2 === 1);
      const prop = instantiatePropGlb(isFence ? 'suburb_fence' : 'suburb_tires', rot, null);
      if (prop) return prop;
    } else if (variant % 2 === 0) {
      const prop = instantiatePropGlb('suburb_dumpster', rot, DUMPSTER_COLORS[variant % DUMPSTER_COLORS.length]);
      if (prop) return prop;
    }
  }

  if (theme === 'japan') {
    if (kind === CRATE_KIND.CAR) {
      // Stone Ishidoro Garden Lantern + Mossy Boulder
      const g = new THREE.Group();
      const stoneMat = new THREE.MeshStandardMaterial({ color: 0x8a8780, roughness: 0.85 });
      const glowMat = new THREE.MeshStandardMaterial({ color: 0xffe6a3, emissive: 0xffaa33, emissiveIntensity: 1.2 });
      const ped = new THREE.Mesh(bevelBox(0.46, 0.22, 0.46, 0.03), stoneMat);
      ped.position.y = 0.11; g.add(ped);
      const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.15, 0.28, 6), stoneMat);
      shaft.position.y = 0.35; g.add(shaft);
      const lamp = new THREE.Mesh(bevelBox(0.28, 0.18, 0.28, 0.02), glowMat);
      lamp.position.y = 0.56; g.add(lamp);
      const cap = new THREE.Mesh(new THREE.ConeGeometry(0.32, 0.18, 6), stoneMat);
      cap.position.y = 0.72; g.add(cap);
      g.traverse(o => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
      return { g, m: ped, mats: [stoneMat] };
    }
    if (kind === CRATE_KIND.BARRIER) {
      // Woven Bamboo Fence & Stone Plinth
      const g = new THREE.Group();
      const stoneMat = new THREE.MeshStandardMaterial({ color: 0x73706a, roughness: 0.88 });
      const bambooMat = new THREE.MeshStandardMaterial({ color: 0x8c7847, roughness: 0.75 });
      const base = new THREE.Mesh(bevelBox(0.9, 0.26, 0.44, 0.03), stoneMat);
      base.position.y = 0.13; g.add(base);
      const wall = new THREE.Mesh(bevelBox(0.86, 0.48, 0.34, 0.03), bambooMat);
      wall.position.y = 0.50; g.add(wall);
      if (rot === 1) g.rotation.y = Math.PI / 2;
      g.traverse(o => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
      return { g, m: wall, mats: [stoneMat, bambooMat] };
    }
    // Wrapped Sake Barrel Pallet
    const g = new THREE.Group();
    const barrelMat = new THREE.MeshStandardMaterial({ color: 0xd9c79e, roughness: 0.8 });
    const m = new THREE.Mesh(bevelBox(0.84, LOW_H, 0.84, 0.06), barrelMat);
    m.position.y = LOW_H / 2; m.castShadow = true; m.receiveShadow = true;
    g.add(m);
    return { g, m, mats: [barrelMat] };
  }

  if (theme === 'oilrig') {
    if (kind === CRATE_KIND.CAR) {
      // Yellow Deck Forklift / Heavy Winch Tractor
      const g = new THREE.Group();
      const yellowMat = new THREE.MeshStandardMaterial({ color: 0xe6a117, roughness: 0.4, metalness: 0.5 });
      const darkMat = new THREE.MeshStandardMaterial({ color: 0x1e2228, roughness: 0.8 });
      const body = new THREE.Mesh(bevelBox(0.82, 0.42, 0.54, 0.04), yellowMat);
      body.position.y = 0.26; g.add(body);
      const cage = new THREE.Mesh(bevelBox(0.46, 0.32, 0.48, 0.02), darkMat);
      cage.position.set(-0.08, 0.60, 0); g.add(cage);
      if (rot === 1) g.rotation.y = Math.PI / 2;
      g.traverse(o => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
      return { g, m: body, mats: [yellowMat] };
    }
    if (kind === CRATE_KIND.BARRIER) {
      // Armored Steel Blast Shield with Hazard Stripe
      const g = new THREE.Group();
      const steelMat = new THREE.MeshStandardMaterial({ color: 0x454e59, roughness: 0.45, metalness: 0.7 });
      const stripeMat = new THREE.MeshStandardMaterial({ map: hazardTexture(), roughness: 0.5 });
      const base = new THREE.Mesh(bevelBox(0.92, LOW_H, 0.48, 0.04), steelMat);
      base.position.y = LOW_H / 2; g.add(base);
      const band = new THREE.Mesh(bevelBox(0.94, 0.16, 0.5, 0.01), stripeMat);
      band.position.y = LOW_H - 0.15; g.add(band);
      if (rot === 1) g.rotation.y = Math.PI / 2;
      g.traverse(o => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
      return { g, m: base, mats: [steelMat, stripeMat] };
    }
  }

  // Default / Suburbs: Rusted Junk Cars, Tire/Jersey Barriers, and Crates/Dumpsters
  if (kind === CRATE_KIND.CAR) {
    const g = new THREE.Group();
    const col = RUST_CAR_COLORS[variant % RUST_CAR_COLORS.length];
    const bodyMat = new THREE.MeshStandardMaterial({ color: col, roughness: 0.72, metalness: 0.25 });
    const glassMat = new THREE.MeshStandardMaterial({ color: 0x1d242b, roughness: 0.4, metalness: 0.5 });
    const tireMat = new THREE.MeshStandardMaterial({ color: 0x1a1a1d, roughness: 0.9 });

    const chassis = new THREE.Mesh(bevelBox(0.88, 0.34, 0.52, 0.04), bodyMat);
    chassis.position.y = 0.25; g.add(chassis);
    const cabin = new THREE.Mesh(bevelBox(0.50, 0.32, 0.46, 0.04), bodyMat);
    cabin.position.set(-0.05, 0.56, 0); g.add(cabin);
    const wind = new THREE.Mesh(bevelBox(0.52, 0.22, 0.47, 0.02), glassMat);
    wind.position.copy(cabin.position); g.add(wind);

    const wheelGeo = new THREE.CylinderGeometry(0.11, 0.11, 0.08, 12);
    wheelGeo.rotateX(Math.PI / 2);
    for (const wx of [-0.27, 0.27]) {
      for (const wz of [-0.25, 0.25]) {
        const w = new THREE.Mesh(wheelGeo, tireMat);
        w.position.set(wx, 0.11, wz);
        g.add(w);
      }
    }
    if (rot === 1) g.rotation.y = Math.PI / 2;
    g.traverse(o => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
    return { g, m: chassis, mats: [bodyMat] };
  }

  if (kind === CRATE_KIND.BARRIER) {
    const g = new THREE.Group();
    const concMat = new THREE.MeshStandardMaterial({ color: 0x9c988e, roughness: 0.88 });
    const stripeMat = new THREE.MeshStandardMaterial({ map: hazardTexture(), roughness: 0.65 });
    const base = new THREE.Mesh(bevelBox(0.9, LOW_H, 0.48, 0.04), concMat);
    base.position.y = LOW_H / 2; g.add(base);
    const band = new THREE.Mesh(bevelBox(0.92, 0.14, 0.5, 0.01), stripeMat);
    band.position.y = LOW_H - 0.14; g.add(band);
    if (rot === 1) g.rotation.y = Math.PI / 2;
    g.traverse(o => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
    return { g, m: base, mats: [concMat, stripeMat] };
  }

  const g = new THREE.Group();
  const mat = defaultCrateMat.clone();
  const m = new THREE.Mesh(bevelBox(0.88, LOW_H, 0.88, 0.04), mat);
  m.position.y = LOW_H / 2;
  m.castShadow = true; m.receiveShadow = true;
  m.rotation.y = ((variant % 7) - 3) * 0.04;
  g.add(m);
  return { g, m, mats: [mat] };
}

const _sharedCircleGeo = new THREE.CircleGeometry(1, 8);
_sharedCircleGeo.userData.shared = true;
const _waypointMatCache = new Map();

function getWaypointMaterial(color, opacity) {
  const key = `${color}_${opacity.toFixed(3)}`;
  let mat = _waypointMatCache.get(key);
  if (!mat) {
    mat = new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    mat.userData.shared = true;
    _waypointMatCache.set(key, mat);
  }
  return mat;
}

const _basicMatPool = new Map();
function _getBasicMat(color, opacity = 1.0, side = THREE.FrontSide, depthWrite = false) {
  const c = typeof color === 'number' ? color : (color?.getHex ? color.getHex() : 0xffffff);
  const op = typeof opacity === 'number' ? Number(opacity.toFixed(3)) : 1.0;
  const key = `${c}|${op}|${side}|${depthWrite ? 1 : 0}`;
  let m = _basicMatPool.get(key);
  if (!m) {
    m = new THREE.MeshBasicMaterial({
      color: c,
      transparent: op < 1.0,
      opacity: op,
      side,
      depthWrite,
    });
    m.userData.sharedMat = true;
    _basicMatPool.set(key, m);
  }
  return m;
}

const _lineMatPool = new Map();
function _getLineMat(color, opacity = 1.0) {
  const c = typeof color === 'number' ? color : (color?.getHex ? color.getHex() : 0xffffff);
  const op = typeof opacity === 'number' ? Number(opacity.toFixed(3)) : 1.0;
  const key = `${c}|${op}`;
  let m = _lineMatPool.get(key);
  if (!m) {
    m = new THREE.LineBasicMaterial({
      color: c,
      transparent: op < 1.0,
      opacity: op,
      depthWrite: false,
    });
    m.userData.sharedMat = true;
    _lineMatPool.set(key, m);
  }
  return m;
}

const _dashedMatPool = new Map();
function _getDashedMat(color, dash = 0.25, gap = 0.12, opacity = 1.0) {
  const c = typeof color === 'number' ? color : (color?.getHex ? color.getHex() : 0xffffff);
  const d = typeof dash === 'number' ? Number(dash.toFixed(2)) : 0.25;
  const g = typeof gap === 'number' ? Number(gap.toFixed(2)) : 0.12;
  const op = typeof opacity === 'number' ? Number(opacity.toFixed(3)) : 1.0;
  const key = `${c}|${d}|${g}|${op}`;
  let m = _dashedMatPool.get(key);
  if (!m) {
    m = new THREE.LineDashedMaterial({
      color: c,
      dashSize: d,
      gapSize: g,
      transparent: op < 1.0,
      opacity: op,
      depthWrite: false,
    });
    m.userData.sharedMat = true;
    _dashedMatPool.set(key, m);
  }
  return m;
}

const _ribbonMatPool = new Map();
function _getRibbonMat(opacity = 0.95) {
  const op = typeof opacity === 'number' ? Number(opacity.toFixed(3)) : 0.95;
  const key = String(op);
  let m = _ribbonMatPool.get(key);
  if (!m) {
    m = new THREE.MeshBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: op,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    m.userData.sharedMat = true;
    _ribbonMatPool.set(key, m);
  }
  return m;
}

let _sharedRobotRingGeo = null;
function getSharedRobotRingGeo() {
  if (!_sharedRobotRingGeo) {
    _sharedRobotRingGeo = new THREE.RingGeometry(0.42, 0.52, 14);
    _sharedRobotRingGeo.userData.shared = true;
  }
  return _sharedRobotRingGeo;
}

// ---------------------------------------------------------------------------
// World Class
// ---------------------------------------------------------------------------
export class World {
  constructor(canvas, audio, opts = {}) {
    this.canvas = canvas; this.audio = audio;
    this.mrMode = !!opts.mrMode;
    this.tableWidth = opts.tableWidth || 1.04;
    this.worldRoot = new THREE.Group();

    if (this.mrMode) {
      this.renderer = opts.renderer;
      this.scene = opts.scene;
      this.camera = opts.camera;
      this.arenaRoot = opts.arenaRoot;
      this.arenaRoot.add(this.worldRoot);

      this.hemiLight = opts.hemiLight || new THREE.HemisphereLight(0xbfe0ff, 0x483a2c, 0.75);
      if (!opts.hemiLight) this.scene.add(this.hemiLight);

      const sun = this.sun = new THREE.DirectionalLight(0xfff7e8, 1.85);
      sun.castShadow = false; // Disabled in MR for locked 72-90Hz mobile VR framerate
      this.arenaRoot.add(sun);
      this.arenaRoot.add(sun.target);

      this.fx = new Effects(this.worldRoot, audio);
    } else {
      const R = this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
      R.setPixelRatio(Math.min(window.devicePixelRatio, 2));
      R.shadowMap.enabled = true; R.shadowMap.type = THREE.PCFSoftShadowMap;
      R.toneMapping = THREE.ACESFilmicToneMapping; R.toneMappingExposure = 1.0;
      R.outputColorSpace = THREE.SRGBColorSpace;

      const S = this.scene = new THREE.Scene();
      S.background = new THREE.Color(0x281b16);
      S.fog = new THREE.Fog(0x281b16, 80, 175);
      const pm = new THREE.PMREMGenerator(R);
      S.environment = pm.fromScene(new RoomEnvironment(R), 0.04).texture;
      S.environmentIntensity = 0.55;
      S.add(this.worldRoot);

      this.camera = new THREE.PerspectiveCamera(38, 1, 0.1, 350);
      this.controls = new OrbitControls(this.camera, canvas);
      this.controls.enableDamping = true; this.controls.dampingFactor = 0.14;
      this.controls.maxPolarAngle = Math.PI * 0.488;
      this.controls.minPolarAngle = 0.12;
      this.controls.minDistance = 3.5; this.controls.maxDistance = 145;
      this.controls.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.PAN, RIGHT: THREE.MOUSE.ROTATE };
      this.controls.screenSpacePanning = false;

      this.hemiLight = new THREE.HemisphereLight(0xbfe0ff, 0x483a2c, 0.62);
      S.add(this.hemiLight);
      const sun = this.sun = new THREE.DirectionalLight(0xfff7e8, 1.85);
      sun.castShadow = true; sun.shadow.mapSize.set(4096, 4096);
      sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.03;
      S.add(sun); S.add(sun.target);

      this.composer = new EffectComposer(R);
      this.composer.addPass(new RenderPass(S, this.camera));
      this.bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.35, 0.45, 0.92);
      this.composer.addPass(this.bloom);
      this.composer.addPass(new OutputPass());

      this.fx = new Effects(this.worldRoot, audio);
    }

    this.robotViews = new Map(); this.hostageViews = new Map(); this.projViews = new Map();
    this.flagViews = []; this.coreViews = new Map();
    this.portalFields = [];
    this.flareEmitters = [];
    this.sakuraEmitters = [];
    this.oceanWaves = [];
    this.oceanFoamCrests = [];
    this.streamRipples = [];
    this.occluders = [];
    this.officeWallBatches = null;
    this.officeCrateBatches = null;
    this.officePropBatches = null;
    this.perimeterInstanced = null;
    const WRoot = this.worldRoot;
    this.footprintGroup = new THREE.Group(); WRoot.add(this.footprintGroup);
    this.mapGroup = new THREE.Group(); WRoot.add(this.mapGroup);
    this.overlay = new THREE.Group(); WRoot.add(this.overlay);
    this.targetGroup = new THREE.Group(); WRoot.add(this.targetGroup);
    this.scrubGroup = new THREE.Group(); WRoot.add(this.scrubGroup);
    this.tetherGroup = new THREE.Group(); WRoot.add(this.tetherGroup);
    this.healthKitViews = new Map();
    this.carePackageViews = new Map();
    this.stormWarningGroup = new THREE.Group(); WRoot.add(this.stormWarningGroup);
    this.pitGroup = new THREE.Group(); WRoot.add(this.pitGroup);
    this.airStrikeGroup = new THREE.Group(); WRoot.add(this.airStrikeGroup);
    this.airplanes = [];
    this.pitTiles = new Set();
    this.hud = typeof document !== 'undefined' ? document.getElementById('floaters') : null;
    this.floaters = [];
    this.raycaster = new THREE.Raycaster();
    this.keys = {};
    this.camMode = 'tactical';
    this.wallCutaway = 'full';
    this.fogEnabled = false;
    this.autoFollow = false;
    this.exploredByTeam = new Map();
    this.hoverPoint = null;
    this.selectedId = null;

    if (!this.mrMode) {
      addEventListener('keydown', e => { if (!e.target.closest('input,select,textarea')) this.keys[e.code] = true; });
      addEventListener('keyup', e => { this.keys[e.code] = false; });
      this.resize();
      addEventListener('resize', () => this.resize());
    }
  }

  applyTableTransform(W, H) {
    if (!this.mrMode) return;
    const s = this.tableWidth / W;
    this.worldRoot.scale.setScalar(s);
    this.worldRoot.position.set(-W * 0.5 * s, 0.004, -H * 0.5 * s);
    this.fx.setWorldScale(s);

    const tw = this.tableWidth;
    this.sun.position.set(-tw * 0.45, tw * 1.15, -tw * 0.35);
    this.sun.target.position.set(0, 0, 0);
    const sc = this.sun.shadow.camera;
    sc.left = -tw * 0.72;
    sc.right = tw * 0.72;
    sc.top = tw * 0.72;
    sc.bottom = -tw * 0.72;
    sc.near = 0.05;
    sc.far = tw * 3.5;
    sc.updateProjectionMatrix();
  }

  setTableWidth(widthMeters) {
    this.tableWidth = THREE.MathUtils.clamp(widthMeters, 0.55, 1.65);
    if (this.sim) {
      this.applyTableTransform(this.sim.map.w, this.sim.map.h);
    }
  }

  worldPointToSim(worldVec3) {
    const local = this.worldRoot.worldToLocal(worldVec3.clone());
    const W = this.sim ? this.sim.map.w : 40;
    const H = this.sim ? this.sim.map.h : 40;
    const tx = Math.floor(local.x);
    const ty = Math.floor(local.z);
    return {
      x: local.x,
      y: local.z,
      z: local.y,
      tx,
      ty,
      inBounds: tx >= 0 && ty >= 0 && tx < W && ty < H,
    };
  }

  simToArenaLocal(simX, simY, simZ = 0) {
    const s = this.worldRoot.scale.x;
    return new THREE.Vector3(
      this.worldRoot.position.x + simX * s,
      this.worldRoot.position.y + simZ * s,
      this.worldRoot.position.z + simY * s
    );
  }

  resize() {
    if (this.mrMode) return;
    const w = this.canvas.clientWidth || innerWidth, h = this.canvas.clientHeight || innerHeight;
    this.renderer.setSize(w, h, false);
    this.composer.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    if (this.sim && this.camMode === 'tactical') {
      this.frameStaticDiorama();
    }
  }

  // Positions the camera so the full 40x40 or 56x56 tactical arena is framed above the bottom #orderbar UI
  frameStaticDiorama() {
    if (this.mrMode || !this.sim) return;
    const W = this.sim.map.w, H = this.sim.map.h;
    const scale = W / 30; // 1.333x for 40x40, 1.867x for 56x56
    const aspect = this.camera.aspect || 1.6;
    const aspectScale = aspect < 1.35 ? (1.35 / Math.max(0.65, aspect)) * 0.92 : 1.0;
    const camY = 39.5 * scale * aspectScale;
    const camZOffset = 28.5 * scale * aspectScale;

    this.camera.up.set(0, 1, 0);
    // Offset target.z south (+6.5 * scale) so the southern edge of the map sits completely above the bottom #orderbar UI
    this.controls.target.set(W / 2, 0, H / 2 + 6.5 * scale);
    this.camera.position.set(W / 2, camY, H / 2 + camZOffset);
    this.controls.update();
    this.focusTarget = null;
  }

  // Clears all leftover combat tracers, explosions, projectiles & floating damage text between turns
  clearCombatFX() {
    this.fx.clearCombatFX();
    for (const m of this.projViews.values()) {
      this.worldRoot.remove(m);
    }
    this.projViews.clear();
    for (const f of this.floaters) {
      f.el.remove();
    }
    this.floaters.length = 0;
    this.airStrikeGroup.clear();
    for (const a of this.airplanes) this.worldRoot.remove(a.group);
    this.airplanes = [];
  }

  // -------------------------------------------------------------------------
  buildArena(sim) {
    this.sim = sim;
    const map = sim.map, W = map.w, H = map.h;
    const theme = map.theme || 'suburbs';

    // Complete cleanup of any lingering tracers, explosions, scorch decals, or projectiles from previous turns/games
    this.fx.clear();
    this.clearCombatFX();

    this.mapGroup.clear(); this.overlay.clear(); this.targetGroup.clear(); this.scrubGroup.clear(); this.tetherGroup.clear();
    for (const v of this.robotViews.values()) this.worldRoot.remove(v.root);
    for (const v of this.hostageViews.values()) this.worldRoot.remove(v.root);
    for (const f of this.flagViews) this.worldRoot.remove(f.group);
    for (const v of this.coreViews.values()) this.worldRoot.remove(v.group);
    this.robotViews.clear(); this.hostageViews.clear(); this.flagViews = []; this.coreViews.clear();
    for (const v of this.healthKitViews.values()) this.worldRoot.remove(v);
    this.healthKitViews.clear();
    for (const v of this.carePackageViews.values()) this.worldRoot.remove(v.group);
    this.carePackageViews.clear();
    this.stormWarningGroup.clear();
    this._stormWarnMesh = null;
    this._stormWarnCap = 0;
    this.pitGroup.clear();
    this._lavaPlane = null;
    this.airStrikeGroup.clear();
    for (const a of this.airplanes) this.worldRoot.remove(a.group);
    this.airplanes = [];
    this.pitTiles.clear();
    this.officeWallBatches = null;
    this.officeCrateBatches = null;
    this.officePropBatches = null;
    this.perimeterInstanced = null;
    this.portalFields = [];
    this.flareEmitters = [];
    this.sakuraEmitters = [];
    this.oceanWaves = [];
    this.oceanFoamCrests = [];
    this.streamRipples = [];
    this.occluders = [];
    this.footprintGroup.clear();
    this.exploredByTeam.clear();

    if (this.mrMode) {
      if (theme === 'japan') {
        this.sun.color.setHex(0xfff4ea);
        this.sun.intensity = 1.6;
        this.hemiLight.color.setHex(0xffd6e6);
        this.hemiLight.groundColor.setHex(0x344a2e);
      } else if (theme === 'oilrig') {
        this.sun.color.setHex(0xffdfba);
        this.sun.intensity = 1.75;
        this.hemiLight.color.setHex(0x8bc4f2);
        this.hemiLight.groundColor.setHex(0x162b3d);
      } else if (theme === 'office') {
        this.sun.color.setHex(0xffffff);
        this.sun.intensity = 1.85;
        this.hemiLight.color.setHex(0xeef6ff);
        this.hemiLight.groundColor.setHex(0x4e5968);
      } else {
        this.sun.color.setHex(0xffebd1);
        this.sun.intensity = 1.8;
        this.hemiLight.color.setHex(0xc9d9eb);
        this.hemiLight.groundColor.setHex(0x473d31);
      }
      this.applyTableTransform(W, H);
      this.buildTabletopPlinth(W, H, theme);
    } else {
      // Theme-specific sky, fog & sunlight mood
      if (theme === 'japan') {
        this.scene.background.setHex(0x1b2634);
        this.scene.fog.color.setHex(0x1b2634);
        this.sun.color.setHex(0xfff4ea);
        this.sun.intensity = 1.55;
        this.hemiLight.color.setHex(0xffd6e6);
        this.hemiLight.groundColor.setHex(0x344a2e);
      } else if (theme === 'oilrig') {
        this.scene.background.setHex(0x0b1929);
        this.scene.fog.color.setHex(0x0b1929);
        this.sun.color.setHex(0xffdfba);
        this.sun.intensity = 1.75;
        this.hemiLight.color.setHex(0x7ab8eb);
        this.hemiLight.groundColor.setHex(0x122638);
      } else if (theme === 'office') {
        this.scene.background.setHex(0x141b24);
        this.scene.fog.color.setHex(0x141b24);
        this.sun.color.setHex(0xffffff);
        this.sun.intensity = 1.85;
        this.hemiLight.color.setHex(0xeef6ff);
        this.hemiLight.groundColor.setHex(0x4e5968);
      } else {
        // suburbs
        this.scene.background.setHex(0x26201b);
        this.scene.fog.color.setHex(0x26201b);
        this.sun.color.setHex(0xffebd1);
        this.sun.intensity = 1.8;
        this.hemiLight.color.setHex(0xc9d9eb);
        this.hemiLight.groundColor.setHex(0x473d31);
      }
      this.scene.fog.near = W > 40 ? 110 : 80;
      this.scene.fog.far = W > 40 ? 245 : 175;

      // Sun & shadow frustum scaled for 40x40 or 56x56 arena
      this.sun.position.set(W / 2 - 18, 42 * (W / 40), H / 2 - 14);
      this.sun.target.position.set(W / 2, 0, H / 2);
      const sc = this.sun.shadow.camera;
      sc.left = -W * 0.85; sc.right = W * 0.85; sc.top = H * 0.85; sc.bottom = -H * 0.85;
      sc.near = 1; sc.far = 170;
      sc.updateProjectionMatrix();

      // 1. Exterior Surroundings (Suburban Wasteland, Japanese Mountain Valley, or Animated Ocean)
      this.buildThemeExterior(W, H, theme, map.seed || 1);
    }

    // 2. High-Resolution Theme Ground Floor (uses alphaTest: 0.5 in opaque pass so it never occludes transparent planning indicators)
    const groundTex = createThemeGroundTexture(map);
    this.groundTex = groundTex;
    this.groundCanvas = groundTex._canvas;
    this.groundCtx = groundTex._ctx;
    this.groundPp = groundTex._pp;
    const floorMat = this.mrMode
      ? new THREE.MeshLambertMaterial({ map: groundTex, alphaTest: 0.5 })
      : new THREE.MeshStandardMaterial({
          map: groundTex,
          roughness: theme === 'oilrig' ? 0.58 : (theme === 'office' ? 0.82 : 0.88),
          metalness: theme === 'oilrig' ? 0.42 : (theme === 'office' ? 0.08 : 0.04),
          alphaTest: 0.5,
        });
    const floor = new THREE.Mesh(
      new THREE.PlaneGeometry(W, H),
      floorMat
    );
    floor.rotation.x = -Math.PI / 2;
    floor.position.set(W / 2, 0, H / 2);
    floor.receiveShadow = true;
    this.mapGroup.add(floor);
    this.floor = floor;

    // 3. Subtle Fog of War overlay
    this.fogCanvas = document.createElement('canvas');
    this.fogCanvas.width = this.fogCanvas.height = 160;
    this.fogSmall = document.createElement('canvas');
    this.fogSmall.width = W; this.fogSmall.height = H;
    this.fogTex = new THREE.CanvasTexture(this.fogCanvas);
    this.fogTex.minFilter = THREE.LinearFilter;
    this.fogTex.magFilter = THREE.LinearFilter;
    this.fogMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(W, H),
      new THREE.MeshBasicMaterial({ map: this.fogTex, transparent: true, depthWrite: false })
    );
    this.fogMesh.rotation.x = -Math.PI / 2;
    this.fogMesh.position.set(W / 2, 0.022, H / 2);
    this.fogMesh.renderOrder = 1;
    this.fogMesh.visible = false;
    this.mapGroup.add(this.fogMesh);

    // 3b. Theme-specific 3D water / deck hole details
    if (theme === 'japan') {
      this.buildStreamWater(map);
    } else if (theme === 'oilrig') {
      this.buildOceanHoles(map);
    }

    // 4. Subtle tactical planning grid (skips ocean holes & Sakura Valley sunken river!)
    const isVoidGrid = (gx, gy) => {
      const gt = map.getGround(gx, gy);
      return gt === GROUND.OCEAN_HOLE || (theme === 'japan' && gt === GROUND.WATER);
    };
    const gp = [];
    for (let y = 1; y < H - 1; y++) {
      for (let x = 1; x < W - 1; x++) {
        if (isVoidGrid(x, y)) continue;
        gp.push(x, 0.016, y, x + 1, 0.016, y);
        gp.push(x, 0.016, y, x, 0.016, y + 1);
        if (x === W - 2 || isVoidGrid(x + 1, y)) {
          gp.push(x + 1, 0.016, y, x + 1, 0.016, y + 1);
        }
        if (y === H - 2 || isVoidGrid(x, y + 1)) {
          gp.push(x, 0.016, y + 1, x + 1, 0.016, y + 1);
        }
      }
    }
    const gg = new THREE.BufferGeometry();
    gg.setAttribute('position', new THREE.Float32BufferAttribute(gp, 3));
    this.grid = new THREE.LineSegments(
      gg,
      new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.08, depthWrite: false })
    );
    this.grid.renderOrder = 2;
    this.mapGroup.add(this.grid);


    // 5. Team Bases & Labels
    for (const b of map.bases) {
      const t = sim.teams[b.team];
      const w = b.x1 - b.x0 + 1, h = b.y1 - b.y0 + 1;
      const rect = { x0: b.x0, y0: b.y0, x1: b.x1, y1: b.y1 };
      const pad = new THREE.Mesh(
        new THREE.PlaneGeometry(w, h),
        new THREE.MeshBasicMaterial({ color: t.color, transparent: true, opacity: 0.16, depthWrite: false })
      );
      pad.rotation.x = -Math.PI / 2;
      pad.position.set(b.x0 + w / 2, 0.014, b.y0 + h / 2);
      pad.userData.tileRect = rect;
      this.mapGroup.add(pad);

      const edge = new THREE.LineSegments(
        new THREE.EdgesGeometry(new THREE.BoxGeometry(w, 0.001, h)),
        new THREE.LineBasicMaterial({ color: t.color, transparent: true, opacity: 0.9 })
      );
      edge.position.set(b.x0 + w / 2, 0.018, b.y0 + h / 2);
      edge.userData.tileRect = rect;
      this.mapGroup.add(edge);

      const lbl = new THREE.Sprite(
        new THREE.SpriteMaterial({
          map: labelTexture(t.name.toUpperCase() + ' BASE', t.css),
          transparent: true,
          depthWrite: false,
          opacity: 0.92,
        })
      );
      lbl.position.set(b.cx, 0.45, b.cy);
      lbl.scale.set(2.8, 0.68, 1);
      lbl.center.set(0.5, 0);
      lbl.userData.tileRect = { x0: Math.floor(b.cx), y0: Math.floor(b.cy), x1: Math.floor(b.cx), y1: Math.floor(b.cy) };
      this.mapGroup.add(lbl);
    }

    if (map.compound) {
      const c = map.compound, w = c.x1 - c.x0 + 1, h = c.y1 - c.y0 + 1;
      const rect = { x0: c.x0, y0: c.y0, x1: c.x1, y1: c.y1 };
      const pad = new THREE.Mesh(
        new THREE.PlaneGeometry(w, h),
        new THREE.MeshStandardMaterial({ color: 0xd49a35, roughness: 0.9, transparent: true, opacity: 0.25 })
      );
      pad.rotation.x = -Math.PI / 2;
      pad.position.set(c.x0 + w / 2, 0.011, c.y0 + h / 2);
      pad.userData.tileRect = rect;
      this.mapGroup.add(pad);
      const lbl = new THREE.Sprite(
        new THREE.SpriteMaterial({
          map: labelTexture('HOSTAGE COMPOUND', '#ffbe4f'),
          transparent: true,
          depthWrite: false,
          opacity: 0.9,
        })
      );
      lbl.position.set((c.x0 + c.x1 + 1) / 2, 0.45, (c.y0 + c.y1 + 1) / 2);
      lbl.scale.set(3.0, 0.7, 1);
      lbl.center.set(0.5, 0);
      lbl.userData.tileRect = rect;
      this.mapGroup.add(lbl);
    }

    // 6. Build Perimeter Walls, Corner Towers & Team Portals (adapted per theme)
    this.buildPerimeterAndPortals(map, sim);

    // 7. Build Theme-Specific Interior Buildings, Trees, Derricks & Flare Stacks
    this.buildCompoundBuildings(map);

    // 8. Build Low Cover (Cars/Lanterns/Forklifts, Barriers/Fences/Blast Shields, Crates/Barrels)
    this.crateMat = new THREE.MeshStandardMaterial({ map: crateTexture(), roughness: 0.65, metalness: 0.2 });
    this.crateViews = new Map();
    if (theme === 'office') {
      const crateGroups = new Map();
      for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
          if (map.get(x, y) === TILE.CRATE) {
            const info = getOfficeCrateInfo(map, x, y);
            const geo = _officeMergedGeoCache.get(info.cacheKey) || buildLowCoverMesh('office', info.kind, info.variant, 0, null, info.groundType).g.geometry;
            if (!crateGroups.has(info.cacheKey)) {
              crateGroups.set(info.cacheKey, { geo, list: [] });
            }
            crateGroups.get(info.cacheKey).list.push({ x, y, rot: info.rot });
          }
        }
      }
      this.officeCrateBatches = [];
      const tileToBatch = new Map();
      this.officeCrateBatches.tileToBatch = tileToBatch;
      const whiteCol = new THREE.Color(0xffffff);
      const m4 = new THREE.Matrix4();
      let batchIdx = 0;
      for (const { geo, list } of crateGroups.values()) {
        const count = list.length;
        const instMesh = new THREE.InstancedMesh(geo, _officeVertexMat, count);
        instMesh.castShadow = true;
        instMesh.receiveShadow = true;
        for (let i = 0; i < count; i++) {
          const item = list[i];
          m4.identity();
          if (item.rot === 1) m4.makeRotationY(Math.PI / 2);
          m4.setPosition(item.x + 0.5, 0, item.y + 0.5);
          instMesh.setMatrixAt(i, m4);
          instMesh.setColorAt(i, whiteCol);
          tileToBatch.set(`${item.x},${item.y}`, { batchIdx, instanceIdx: i, x: item.x, y: item.y });
        }
        instMesh.instanceMatrix.needsUpdate = true;
        if (instMesh.instanceColor) instMesh.instanceColor.needsUpdate = true;
        this.mapGroup.add(instMesh);
        this.officeCrateBatches.push(instMesh);
        batchIdx++;
      }
    }
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        if (map.get(x, y) === TILE.CRATE) this.addCrate(x, y);
      }
    }

    // 9. Entities (Robots, Hostages, Flags, Data Cores)
    for (const r of sim.robots) {
      this.ensureRobotView(r);
    }

    for (const h of sim.hostages) {
      const m = createHostageModel();
      const ring = new THREE.Mesh(
        new THREE.RingGeometry(0.28, 0.36, 28),
        new THREE.MeshBasicMaterial({ color: 0xff8c2a, transparent: true, opacity: 0.85, depthWrite: false })
      );
      ring.rotation.x = -Math.PI / 2; ring.position.y = 0.025;
      m.root.add(ring);
      const beacon = new THREE.Mesh(
        new THREE.OctahedronGeometry(0.1, 0),
        new THREE.MeshBasicMaterial({ color: 0xffa63a })
      );
      beacon.position.y = 1.32;
      m.root.add(beacon);
      m.beacon = beacon; m.ring = ring;
      this.worldRoot.add(m.root);
      this.hostageViews.set(h.id, m);
    }

    for (const f of sim.flags) {
      const col = sim.teams[f.team].color;
      const fv = createFlagModel(col);
      const beam = new THREE.Mesh(
        new THREE.CylinderGeometry(0.18, 0.35, 3.2, 16, 1, true),
        new THREE.MeshBasicMaterial({
          color: col, transparent: true, opacity: 0.2,
          blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide
        })
      );
      beam.position.y = 1.6;
      fv.group.add(beam);
      const baseRing = new THREE.Mesh(
        new THREE.RingGeometry(0.4, 0.52, 32),
        new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.8, depthWrite: false, side: THREE.DoubleSide })
      );
      baseRing.rotation.x = -Math.PI / 2; baseRing.position.y = 0.025;
      fv.group.add(baseRing);
      fv.beam = beam; fv.baseRing = baseRing;
      fv.f = f;
      this.worldRoot.add(fv.group);
      this.flagViews.push(fv);
    }

    for (const t of sim.treasures) {
      const cv = createCoreModel();
      const beam = new THREE.Mesh(
        new THREE.CylinderGeometry(0.08, 0.24, 2.2, 12, 1, true),
        new THREE.MeshBasicMaterial({
          color: 0x33ffdd, transparent: true, opacity: 0.18,
          blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide
        })
      );
      beam.position.y = 1.1;
      cv.group.add(beam);
      cv.group.position.set(t.x, 0, t.y);
      this.worldRoot.add(cv.group);
      this.coreViews.set(t.id, cv);
    }

    if (this.mrMode) {
      this.optimizeStaticMapGeometry(sim.mode);
    } else {
      this.initOccluders();
    }
    this.frameStaticDiorama();
    this.syncAll(0, null);
  }

  optimizeStaticMapGeometry(mode) {
    if (!this.mapGroup) return;
    this.mapGroup.updateMatrixWorld(true);

    const skipSet = new Set([this.floor, this.fogMesh, this.grid]);
    for (const pf of this.portalFields) { skipSet.add(pf.curtain); skipSet.add(pf.coreCurtain); }
    for (const ow of this.oceanWaves) skipSet.add(ow);
    for (const fc of this.oceanFoamCrests) skipSet.add(fc.mesh);
    for (const sr of this.streamRipples) skipSet.add(sr.mesh);
    if (this.crateViews) {
      for (const cv of this.crateViews.values()) {
        cv.g.traverse(o => skipSet.add(o));
      }
    }
    if (this.officeWallBatches) {
      skipSet.add(this.officeWallBatches.drywall);
      skipSet.add(this.officeWallBatches.baseboard);
      skipSet.add(this.officeWallBatches.topCap);
    }
    if (this.officeCrateBatches) {
      for (const m of this.officeCrateBatches) skipSet.add(m);
    }
    if (this.officePropBatches) {
      for (const m of this.officePropBatches) skipSet.add(m);
    }
    if (this.perimeterInstanced) {
      for (const m of this.perimeterInstanced.meshes) skipSet.add(m);
    }

    const normalizeGeo = (mesh, invTargetMatrix, keepColor = false) => {
      let g = mesh.geometry.index ? mesh.geometry.toNonIndexed() : mesh.geometry.clone();
      const rel = invTargetMatrix.clone().multiply(mesh.matrixWorld);
      g.applyMatrix4(rel);
      if (!g.attributes.normal) g.computeVertexNormals();
      const posCount = g.attributes.position.count;
      if (!g.attributes.uv) {
        g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(posCount * 2), 2));
      }
      if (keepColor && !g.attributes.color) {
        const cols = new Float32Array(posCount * 3);
        cols.fill(1);
        g.setAttribute('color', new THREE.BufferAttribute(cols, 3));
      }
      for (const attrName of Object.keys(g.attributes)) {
        if (
          attrName !== 'position' &&
          attrName !== 'normal' &&
          attrName !== 'uv' &&
          !(keepColor && attrName === 'color')
        ) {
          g.deleteAttribute(attrName);
        }
      }
      return g;
    };

    const lambertCache = new Map();
    const getSharedLambert = (mat) => {
      const sig = [
        mat.color ? mat.color.getHexString() : 'ffffff',
        mat.map ? mat.map.uuid : '',
        mat.emissive ? mat.emissive.getHexString() : '000000',
        mat.emissiveIntensity ?? 1,
        mat.vertexColors ? 1 : 0,
        mat.transparent ? 1 : 0,
        mat.opacity ?? 1,
        mat.side ?? 0,
      ].join('|');
      let lMat = lambertCache.get(sig);
      if (!lMat) {
        lMat = new THREE.MeshLambertMaterial({
          color: mat.color ? mat.color.clone() : new THREE.Color(0xffffff),
          map: mat.map || null,
          emissive: mat.emissive ? mat.emissive.clone() : new THREE.Color(0x000000),
          emissiveIntensity: mat.emissiveIntensity ?? 1,
          vertexColors: Boolean(mat.vertexColors),
          transparent: Boolean(mat.transparent),
          opacity: mat.opacity ?? 1,
          side: mat.side ?? THREE.FrontSide,
        });
        lambertCache.set(sig, lMat);
      }
      return { sig, lMat };
    };

    const mergeBucketList = (targetParent, invMatrix, meshes, copyTileRect = null) => {
      const buckets = new Map();
      for (const m of meshes) {
        if (!m.material || Array.isArray(m.material)) continue;
        const { sig, lMat } = getSharedLambert(m.material);
        if (!buckets.has(sig)) buckets.set(sig, { mat: lMat, list: [] });
        buckets.get(sig).list.push(m);
      }
      for (const { mat, list } of buckets.values()) {
        if (list.length < 2) {
          list[0].material = mat;
          list[0].castShadow = false;
          list[0].receiveShadow = false;
          continue;
        }
        const keepColor = Boolean(mat.vertexColors);
        const geos = [];
        for (const m of list) geos.push(normalizeGeo(m, invMatrix, keepColor));
        const merged = mergeGeometries(geos, false);
        for (const g of geos) g.dispose();
        if (!merged) continue;
        const mergedMesh = new THREE.Mesh(merged, mat);
        mergedMesh.castShadow = false;
        mergedMesh.receiveShadow = false;
        if (copyTileRect) mergedMesh.userData.tileRect = copyTileRect;
        targetParent.add(mergedMesh);
        for (const m of list) {
          if (m.parent) m.parent.remove(m);
        }
      }
    };

    if (mode !== 'storm') {
      const invMap = this.mapGroup.matrixWorld.clone().invert();
      const staticMeshes = [];
      this.mapGroup.traverse((o) => {
        if (o.isMesh && !skipSet.has(o) && !o.userData?.noMerge) {
          staticMeshes.push(o);
        }
      });
      mergeBucketList(this.mapGroup, invMap, staticMeshes);
    } else {
      // In Storm mode, merge within each direct building/structure child so tileRect collapse still removes them cleanly
      for (const child of [...this.mapGroup.children]) {
        if (skipSet.has(child) || !child.isGroup) continue;
        const invChild = child.matrixWorld.clone().invert();
        const subMeshes = [];
        child.traverse((o) => {
          if (o.isMesh && !skipSet.has(o)) subMeshes.push(o);
        });
        mergeBucketList(child, invChild, subMeshes, child.userData?.tileRect || null);
      }
    }
  }

  ensureRobotView(r) {
    let v = this.robotViews.get(r.id);
    if (v) { v.r = r; return v; }
    const sim = this.sim;
    const t = sim.teams[r.team];
    const rig = createRobotModel(r.cls, t.color, { theme: sim.map.theme || 'suburbs' });
    if (r.cls === 'electrobot') {
      rig.revealed = !!r.revealed;
      poseRobot(rig, 0, false, 0);
    }
    const ringMat = _getBasicMat(t.color, 0.85, THREE.FrontSide, false);
    const ring = new THREE.Mesh(getSharedRobotRingGeo(), ringMat);
    ring.userData.shared = true;
    ring.rotation.x = -Math.PI / 2; ring.position.y = 0.025;
    rig.root.add(ring);

    if (!this.mrMode) {
      const contactShadow = new THREE.Mesh(
        new THREE.CircleGeometry(0.46, 16),
        _getBasicMat(0x000000, 0.34, THREE.FrontSide, false)
      );
      contactShadow.rotation.x = -Math.PI / 2;
      contactShadow.position.y = 0.014;
      rig.root.add(contactShadow);
    }

    const dir = new THREE.Mesh(
      new THREE.CircleGeometry(0.14, 3),
      _getBasicMat(t.color, 0.95, THREE.FrontSide, false)
    );
    dir.rotation.x = -Math.PI / 2; dir.position.set(0.48, 0.028, 0);
    rig.body.add(dir);

    const sel = new THREE.Group();
    const selShadow = new THREE.Mesh(
      new THREE.RingGeometry(0.48, 0.96, 48),
      new THREE.MeshBasicMaterial({ color: 0x04070e, transparent: true, opacity: 0.78, depthWrite: false, side: THREE.DoubleSide })
    );
    selShadow.rotation.x = -Math.PI / 2;
    selShadow.position.y = 0.032;
    selShadow.renderOrder = 6;
    sel.add(selShadow);

    const selInner = new THREE.Mesh(
      new THREE.RingGeometry(0.54, 0.72, 48),
      new THREE.MeshBasicMaterial({ color: 0xffe600, transparent: true, opacity: 0.98, depthWrite: false, side: THREE.DoubleSide })
    );
    selInner.rotation.x = -Math.PI / 2;
    selInner.position.y = 0.038;
    selInner.renderOrder = 7;
    sel.add(selInner);

    const selOuter = new THREE.Mesh(
      new THREE.RingGeometry(0.78, 0.92, 4),
      new THREE.MeshBasicMaterial({ color: 0x44ffff, transparent: true, opacity: 0.95, depthWrite: false, side: THREE.DoubleSide })
    );
    selOuter.rotation.x = -Math.PI / 2;
    selOuter.position.y = 0.042;
    selOuter.renderOrder = 7;
    sel.add(selOuter);

    const selBeam = new THREE.Mesh(
      new THREE.CylinderGeometry(0.56, 0.68, 1.9, 24, 1, true),
      new THREE.MeshBasicMaterial({
        color: 0xffe600,
        transparent: true,
        opacity: 0.16,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
      })
    );
    selBeam.position.y = 0.95;
    selBeam.renderOrder = 6;
    sel.add(selBeam);

    const selArrow = new THREE.Mesh(
      new THREE.ConeGeometry(0.24, 0.48, 4),
      new THREE.MeshBasicMaterial({ color: 0xffe600 })
    );
    selArrow.rotation.x = Math.PI;
    selArrow.position.y = CLASSES[r.cls].height + 0.95;
    selArrow.renderOrder = 8;
    sel.add(selArrow);

    sel.visible = false;
    sel.traverse(c => { c.userData.isUiIndicator = true; });
    rig.root.add(sel);

    // Glowing energy shield surrounding the robot when in Shield ('wait') mode
    const shieldGroup = new THREE.Group();
    const shieldDome = new THREE.Mesh(
      new THREE.SphereGeometry(0.86, 28, 20),
      new THREE.MeshBasicMaterial({
        color: 0x00f0ff,
        transparent: true,
        opacity: 0.45,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
      })
    );
    shieldDome.position.y = 0.82;
    shieldDome.scale.set(1, 1.15, 1);
    shieldDome.renderOrder = 6;
    shieldGroup.add(shieldDome);

    const shieldLattice = new THREE.Mesh(
      new THREE.IcosahedronGeometry(0.88, 1),
      new THREE.MeshBasicMaterial({
        color: 0x99ffff,
        wireframe: true,
        transparent: true,
        opacity: 0.85,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      })
    );
    shieldLattice.position.y = 0.82;
    shieldLattice.scale.set(1, 1.15, 1);
    shieldLattice.renderOrder = 7;
    shieldGroup.add(shieldLattice);

    const shieldBaseRing = new THREE.Mesh(
      new THREE.RingGeometry(0.70, 0.90, 40),
      new THREE.MeshBasicMaterial({
        color: 0x00ffff,
        transparent: true,
        opacity: 0.92,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
      })
    );
    shieldBaseRing.rotation.x = -Math.PI / 2;
    shieldBaseRing.position.y = 0.05;
    shieldBaseRing.renderOrder = 7;
    shieldGroup.add(shieldBaseRing);

    shieldGroup.visible = false;
    shieldGroup.traverse(c => { c.userData.isUiIndicator = true; });
    rig.root.add(shieldGroup);

    // 3D Floating Health Bar (single opaque billboarded CanvasTexture in MR mode)
    const hpBarGroup = new THREE.Group();
    hpBarGroup.position.set(0, CLASSES[r.cls].height + 0.48, 0);
    hpBarGroup.userData.isUiIndicator = true;
    const hpCanvas = document.createElement('canvas');
    hpCanvas.width = 160;
    hpCanvas.height = 32;
    const hpCtx = hpCanvas.getContext('2d');
    const hpTex = new THREE.CanvasTexture(hpCanvas);
    hpTex.colorSpace = THREE.SRGBColorSpace;
    const hpPlane = new THREE.Mesh(
      new THREE.PlaneGeometry(0.96, 0.19),
      new THREE.MeshBasicMaterial({ map: hpTex, side: THREE.DoubleSide })
    );
    hpBarGroup.add(hpPlane);
    hpBarGroup.visible = this.mrMode;
    rig.root.add(hpBarGroup);

    v = { rig, root: rig.root, ring, dir, sel, selInner, selOuter, selArrow, shield: shieldGroup, shieldDome, shieldLattice, hpBarGroup, hpCanvas, hpCtx, hpTex, lastHpSig: '', r, wreck: false, lastHp: r.hp, stepPh: 0, flashPhase: Math.random() * Math.PI * 2, flashMats: null };
    this._paintRobotHpBar(v, r.hp, r.maxHp);
    this.worldRoot.add(rig.root);
    this.robotViews.set(r.id, v);
    return v;
  }

  _paintRobotHpBar(v, hp, maxHp) {
    const ctx = v.hpCtx;
    const W = v.hpCanvas.width;
    const H = v.hpCanvas.height;
    const frac = THREE.MathUtils.clamp(hp / Math.max(1, maxHp), 0, 1);

    ctx.fillStyle = '#0c1829';
    ctx.fillRect(0, 0, W, H);
    ctx.strokeStyle = '#b8e6ff';
    ctx.lineWidth = 3;
    ctx.strokeRect(1.5, 1.5, W - 3, H - 3);

    const pad = 4;
    const trackW = W - pad * 2;
    const trackH = H - pad * 2;
    if (frac > 0) {
      ctx.fillStyle = frac > 0.6 ? '#39ff88' : frac > 0.3 ? '#ffd233' : '#ff3b3b';
      ctx.fillRect(pad, pad, Math.max(4, Math.round(trackW * frac)), trackH);
    }

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = '900 18px Inter, system-ui, sans-serif';
    const hpStr = `${Math.max(0, Math.ceil(hp))}`;
    ctx.lineWidth = 4;
    ctx.strokeStyle = '#060c16';
    ctx.strokeText(hpStr, W / 2, H / 2 + 1);
    ctx.fillStyle = '#ffffff';
    ctx.fillText(hpStr, W / 2, H / 2 + 1);
    v.hpTex.needsUpdate = true;
  }

  // Contained miniature tabletop base slab for Mixed Reality (never spills past the board footprint)
  buildTabletopPlinth(W, H, theme) {
    const rimCol = theme === 'office' ? 0x1e293b : theme === 'japan' ? 0x243326 : theme === 'oilrig' ? 0x162230 : 0x252830;
    const frameMat = new THREE.MeshLambertMaterial({ color: rimCol });
    const slabH = 1.15;

    // 4 outer bezel walls framing [0..W, 0..H] without blocking Storm pits (y down to -1.45) or Ocean holes (y down to -2.15)
    for (const [bw, bd, bx, bz] of [
      [W + 0.9, 0.45, W / 2, -0.225],
      [W + 0.9, 0.45, W / 2, H + 0.225],
      [0.45, H, -0.225, H / 2],
      [0.45, H, W + 0.225, H / 2],
    ]) {
      const beam = new THREE.Mesh(new THREE.BoxGeometry(bw, slabH, bd), frameMat);
      beam.position.set(bx, -slabH * 0.5 + 0.02, bz);
      beam.receiveShadow = false;
      this.mapGroup.add(beam);
    }

    // Subtle glowing tactical trim around the diorama perimeter
    const trim = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(W + 0.92, 0.04, H + 0.92)),
      new THREE.LineBasicMaterial({ color: 0x3dd8ff, transparent: true, opacity: 0.75 })
    );
    trim.position.set(W / 2, 0.02, H / 2);
    this.mapGroup.add(trim);

    if (theme === 'oilrig') {
      // Contained animated ocean sheet directly underneath the rig deck & holes
      const oceanGeo = new THREE.PlaneGeometry(W, H, 36, 36);
      oceanGeo.rotateX(-Math.PI / 2);
      const posAttr = oceanGeo.attributes.position;
      const basePos = new Float32Array(posAttr.array.length);
      basePos.set(posAttr.array);
      oceanGeo.userData.basePos = basePos;

      const ocean = new THREE.Mesh(
        oceanGeo,
        new THREE.MeshStandardMaterial({ color: 0x05243b, emissive: 0x020f1c, emissiveIntensity: 0.4, roughness: 0.6, metalness: 0.12 })
      );
      ocean.position.set(W / 2, -1.98, H / 2);
      ocean.receiveShadow = true;
      this.mapGroup.add(ocean);
      this.oceanWaves.push(ocean);
    } else {
      // Dark sub-floor under pits so collapsed tiles show a deep recessed chasm
      const subFloor = new THREE.Mesh(
        new THREE.PlaneGeometry(W, H),
        new THREE.MeshLambertMaterial({ color: 0x0b0e14 })
      );
      subFloor.rotation.x = -Math.PI / 2;
      subFloor.position.set(W / 2, -1.55, H / 2);
      this.mapGroup.add(subFloor);
    }
  }

  // Surrounding landscape per theme (Wasteland vs. Sakura Mountains vs. Deep Ocean + Platform Legs)
  // Uses 4 outer border strips outside [0..W, 0..H] so Storm Pit of Spikes at y < 0 inside the arena is never occluded!
  buildOuterApron(W, H, color, roughness = 0.95) {
    const mat = new THREE.MeshStandardMaterial({ color, roughness });
    const pad = W * 1.5;
    const strips = [
      { w: W + pad * 2, h: pad, x: W / 2, z: -pad / 2 },
      { w: W + pad * 2, h: pad, x: W / 2, z: H + pad / 2 },
      { w: pad, h: H, x: -pad / 2, z: H / 2 },
      { w: pad, h: H, x: W + pad / 2, z: H / 2 },
    ];
    for (const s of strips) {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(s.w, s.h), mat);
      m.rotation.x = -Math.PI / 2;
      m.position.set(s.x, -0.03, s.z);
      m.receiveShadow = true;
      this.mapGroup.add(m);
    }
  }

  // Builds recessed riverbed, mossy stone banks, sunken turquoise water, and 3D bridges for Sakura Valley
  buildStreamWater(map) {
    const W = map.w, H = map.h;
    const riverbedMat = new THREE.MeshLambertMaterial({ color: 0x0f2d38 });
    const bankMat = new THREE.MeshLambertMaterial({ color: 0x455240 });
    const shimmerMat = new THREE.MeshLambertMaterial({
      color: 0x26a9cc,
      emissive: 0x0c4454,
      emissiveIntensity: 0.45,
      transparent: true,
      opacity: 0.82,
    });
    const bridgeDeckMat = new THREE.MeshLambertMaterial({ color: 0x7c4523 });
    const bridgeRailMat = new THREE.MeshLambertMaterial({ color: 0xb82921 });
    const pilingMat = new THREE.MeshLambertMaterial({ color: 0x351e10 });

    const bankGeo = new THREE.BoxGeometry(1.06, 0.62, 0.12);
    const bedGeo = new THREE.PlaneGeometry(1.04, 1.04);
    const bridgeDeckGeo = new THREE.BoxGeometry(1.02, 0.12, 1.02);
    const railGeo = new THREE.BoxGeometry(1.04, 0.22, 0.09);
    const pilingGeo = new THREE.CylinderGeometry(0.075, 0.085, 0.56, 6);

    const cardinals = [
      { dx: 0, dy: -1, rot: 0, ox: 0, oz: -0.48 },
      { dx: 0, dy: 1, rot: 0, ox: 0, oz: 0.48 },
      { dx: -1, dy: 0, rot: Math.PI / 2, ox: -0.48, oz: 0 },
      { dx: 1, dy: 0, rot: Math.PI / 2, ox: 0.48, oz: 0 },
    ];

    for (let y = 1; y < H - 1; y++) {
      for (let x = 1; x < W - 1; x++) {
        const gt = map.getGround(x, y);
        const rect = { x0: x, y0: y, x1: x, y1: y };

        if (gt === GROUND.WATER) {
          // Deep recessed riverbed & sunken water surface below terrain (y = 0)
          const bed = new THREE.Mesh(bedGeo, riverbedMat);
          bed.rotation.x = -Math.PI / 2;
          bed.position.set(x + 0.5, -0.58, y + 0.5);
          bed.userData.tileRect = rect;
          this.mapGroup.add(bed);

          const surf = new THREE.Mesh(bedGeo, shimmerMat);
          surf.rotation.x = -Math.PI / 2;
          surf.position.set(x + 0.5, -0.32, y + 0.5);
          surf.userData.tileRect = rect;
          this.mapGroup.add(surf);

          // Mossy stone vertical riverbank walls along non-water borders
          for (const d of cardinals) {
            if (map.getGround(x + d.dx, y + d.dy) !== GROUND.WATER) {
              const wall = new THREE.Mesh(bankGeo, bankMat);
              wall.rotation.y = d.rot;
              wall.position.set(x + 0.5 + d.ox, -0.30, y + 0.5 + d.oz);
              wall.userData.tileRect = rect;
              this.mapGroup.add(wall);
            }
          }
        } else if (gt === GROUND.BRIDGE) {
          // Slightly raised 3D cedar bridge deck spanning the sunken river
          const deck = new THREE.Mesh(bridgeDeckGeo, bridgeDeckMat);
          deck.position.set(x + 0.5, -0.04, y + 0.5);
          deck.userData.tileRect = rect;
          this.mapGroup.add(deck);

          for (const d of cardinals) {
            if (map.getGround(x + d.dx, y + d.dy) === GROUND.WATER) {
              const rail = new THREE.Mesh(railGeo, bridgeRailMat);
              rail.rotation.y = d.rot;
              rail.position.set(x + 0.5 + d.ox * 0.96, 0.12, y + 0.5 + d.oz * 0.96);
              rail.userData.tileRect = rect;
              this.mapGroup.add(rail);

              const piling = new THREE.Mesh(pilingGeo, pilingMat);
              piling.position.set(x + 0.5 + d.ox * 0.85, -0.32, y + 0.5 + d.oz * 0.85);
              piling.userData.tileRect = rect;
              this.mapGroup.add(piling);
            }
          }
        }
      }
    }
  }

  // Builds deep open structural holes in the Deepwater Rig floor dropping down to the dark ocean waves below
  buildOceanHoles(map) {
    const W = map.w, H = map.h;
    const shaftWallMat = new THREE.MeshLambertMaterial({ color: 0x090d13 });
    const curbMat = new THREE.MeshLambertMaterial({ color: 0x1b222a });
    const hazardMat = new THREE.MeshLambertMaterial({ map: hazardTexture() });
    const shadowRimMat = new THREE.MeshBasicMaterial({
      color: 0x02060b,
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const deepWaterPatchMat = new THREE.MeshBasicMaterial({
      color: 0x031626,
      transparent: true,
      opacity: 0.65,
      depthWrite: false,
    });

    for (let y = 1; y < H - 1; y++) {
      for (let x = 1; x < W - 1; x++) {
        if (map.getGround(x, y) !== GROUND.OCEAN_HOLE) continue;
        const rect = { x0: x, y0: y, x1: x, y1: y };
        map.getGround(x, y);

        // Deep dark sea floor patch at y = -1.95 so looking down into the hole shows a dark abyssal sea depth
        const seaPatch = new THREE.Mesh(new THREE.PlaneGeometry(1.04, 1.04), deepWaterPatchMat);
        seaPatch.rotation.x = -Math.PI / 2;
        seaPatch.position.set(x + 0.5, -1.95, y + 0.5);
        seaPatch.userData.tileRect = rect;
        seaPatch.userData.noOcclude = true;
        this.mapGroup.add(seaPatch);

        // Recessed dark steel drop-off walls only along the outer perimeter of the hole
        const edges = [
          { dx: 0, dy: -1, px: x + 0.5, pz: y + 0.03, sx: x + 0.5, sz: y + 0.22, w: 1.04, d: 0.08, sw: 1.02, sd: 0.42 },
          { dx: 0, dy: 1,  px: x + 0.5, pz: y + 0.97, sx: x + 0.5, sz: y + 0.78, w: 1.04, d: 0.08, sw: 1.02, sd: 0.42 },
          { dx: -1, dy: 0, px: x + 0.03, pz: y + 0.5, sx: x + 0.22, sz: y + 0.5, w: 0.08, d: 1.04, sw: 0.42, sd: 1.02 },
          { dx: 1, dy: 0,  px: x + 0.97, pz: y + 0.5, sx: x + 0.78, sz: y + 0.5, w: 0.08, d: 1.04, sw: 0.42, sd: 1.02 },
        ];
        for (const e of edges) {
          if (map.getGround(x + e.dx, y + e.dy) !== GROUND.OCEAN_HOLE) {
            // Deep shadowed structural steel wall extending all the way down to the ocean (-2.15m)
            const wall = new THREE.Mesh(new THREE.BoxGeometry(e.w, 2.15, e.d), shaftWallMat);
            wall.position.set(e.px, -1.075, e.pz);
            wall.userData.tileRect = rect;
            wall.userData.noOcclude = true;
            this.mapGroup.add(wall);

            // Overhang drop-shadow apron just inside the hole opening so it reads immediately as a void/pit
            const shadowApron = new THREE.Mesh(new THREE.PlaneGeometry(e.sw, e.sd), shadowRimMat);
            shadowApron.rotation.x = -Math.PI / 2;
            shadowApron.position.set(e.sx, -0.03, e.sz);
            shadowApron.userData.tileRect = rect;
            shadowApron.userData.noOcclude = true;
            this.mapGroup.add(shadowApron);

            // Low dark steel coaming curb + thin hazard strip on the deck rim
            const lip = new THREE.Mesh(new THREE.BoxGeometry(e.w, 0.06, e.d + 0.04), curbMat);
            lip.position.set(e.px, 0.03, e.pz);
            lip.userData.tileRect = rect;
            lip.userData.noOcclude = true;
            this.mapGroup.add(lip);

            const hStrip = new THREE.Mesh(new THREE.BoxGeometry(e.w, 0.02, e.d + 0.02), hazardMat);
            hStrip.position.set(e.px, 0.062, e.pz);
            hStrip.userData.tileRect = rect;
            hStrip.userData.noOcclude = true;
            this.mapGroup.add(hStrip);
          }
        }

        // Organic curved whitewater wave arcs & foam rings drifting on the dark sea at the bottom of the hole
        if ((x * 3 + y * 5) % 3 === 0) {
          const arcMat = new THREE.MeshBasicMaterial({
            color: 0xbbeeff,
            transparent: true,
            opacity: 0.58,
            depthWrite: false,
            side: THREE.DoubleSide,
          });
          const waveArc = new THREE.Mesh(
            new THREE.RingGeometry(0.28, 0.39, 18, 1, 0, Math.PI * 0.85),
            arcMat
          );
          waveArc.rotation.x = -Math.PI / 2;
          waveArc.rotation.z = (x + y) * 0.7;
          waveArc.position.set(x + 0.5, -1.78, y + 0.5);
          waveArc.userData.tileRect = rect;
          waveArc.userData.noOcclude = true;
          this.mapGroup.add(waveArc);
          this.oceanFoamCrests.push({
            mesh: waveArc,
            baseX: x + 0.5,
            baseZ: y + 0.5,
            phase: x * 0.8 + y * 1.1,
            holeLocal: true,
          });
        }
      }
    }
  }

  buildThemeExterior(W, H, theme, seed) {
    if (theme === 'office') {
      this.buildTabletopPlinth(W, H, theme);
      return;
    }
    if (theme === 'oilrig') {
      // Deep dark-marine animated ocean with rolling 3D waves & whitecaps surrounding and beneath the rig platform
      const oceanGeo = new THREE.PlaneGeometry(W * 5, H * 5, 96, 96);
      oceanGeo.rotateX(-Math.PI / 2);
      const posAttr = oceanGeo.attributes.position;
      const basePos = new Float32Array(posAttr.array.length);
      basePos.set(posAttr.array);
      oceanGeo.userData.basePos = basePos;

      const oceanMat = new THREE.MeshStandardMaterial({
        color: 0x051f33,
        emissive: 0x020d18,
        emissiveIntensity: 0.35,
        roughness: 0.62,
        metalness: 0.10,
      });
      const ocean = new THREE.Mesh(oceanGeo, oceanMat);
      ocean.position.set(W / 2, -2.0, H / 2);
      ocean.receiveShadow = true;
      this.mapGroup.add(ocean);
      this.oceanWaves.push(ocean);

      // Rolling 3D ocean wave whitecap crests (both around the rig and passing under the deck holes!)
      const crestMat = new THREE.MeshBasicMaterial({
        color: 0xdcf6ff,
        transparent: true,
        opacity: 0.62,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      for (let i = 0; i < 42; i++) {
        const cw = 3.2 + (i % 5) * 1.4;
        const crest = new THREE.Mesh(new THREE.PlaneGeometry(cw, 0.38), crestMat.clone());
        crest.rotation.x = -Math.PI / 2;
        crest.rotation.z = 0.18;
        // Distribute wave crests across the exterior ocean AND under the rig deck so holes show rolling whitecaps
        const rx = (i < 14)
          ? (4 + ((i * 11) % (W - 8)))
          : (-W * 0.9 + ((i * 29) % Math.round(W * 2.8)));
        const rz = (i < 14)
          ? (4 + ((i * 17) % (H - 8)))
          : (-H * 0.9 + ((i * 37) % Math.round(H * 2.8)));
        crest.position.set(rx, -1.82, rz);
        this.mapGroup.add(crest);
        this.oceanFoamCrests.push({
          mesh: crest,
          baseX: rx,
          baseZ: rz,
          phase: i * 0.75,
          span: W * 2.6,
        });
      }

      // Steel/concrete platform outer border rim (hollow inside so Storm Pit of Spikes is visible)
      const deckMat = new THREE.MeshStandardMaterial({ color: 0x262d36, roughness: 0.6, metalness: 0.7 });
      for (const [rw, rd, rx, rz] of [
        [W + 0.8, 0.5, W / 2, -0.25],
        [W + 0.8, 0.5, W / 2, H + 0.25],
        [0.5, H, -0.25, H / 2],
        [0.5, H, W + 0.25, H / 2],
      ]) {
        const rim = new THREE.Mesh(bevelBox(rw, 1.4, rd, 0.05), deckMat);
        rim.position.set(rx, -0.72, rz);
        this.mapGroup.add(rim);
      }

      const legMat = new THREE.MeshStandardMaterial({ color: 0xc84328, roughness: 0.55, metalness: 0.5 });
      const foamMat = new THREE.MeshBasicMaterial({ color: 0xd9f4ff, transparent: true, opacity: 0.55, depthWrite: false });
      const legCoords = [
        [1, 1], [W / 2, 1], [W - 1, 1],
        [1, H / 2], [W - 1, H / 2],
        [1, H - 1], [W / 2, H - 1], [W - 1, H - 1],
      ];
      for (const [lx, lz] of legCoords) {
        const leg = new THREE.Mesh(new THREE.CylinderGeometry(1.35, 1.6, 5.0, 16), legMat);
        leg.position.set(lx, -2.4, lz);
        this.mapGroup.add(leg);
        const foam = new THREE.Mesh(new THREE.RingGeometry(1.5, 2.5, 24), foamMat);
        foam.rotation.x = -Math.PI / 2;
        foam.position.set(lx, -2.12, lz);
        this.mapGroup.add(foam);
      }

      // External burning offshore flare boom on the North-West and North-East sea corners
      for (const [fx, fz] of [[-4, -4], [W + 4, -4]]) {
        const boom = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.35, 5.5, 10), legMat);
        boom.position.set(fx, 0.4, fz);
        this.mapGroup.add(boom);
        this.flareEmitters.push({ x: fx, y: fz, z: 3.2, intensity: 1.3 });
      }
      return;
    }

    if (theme === 'japan') {
      // Verdant spring valley floor & mossy mountain cliffs with exterior cherry blossom trees
      this.buildOuterApron(W, H, 0x325e2b, 0.95);

      const cliffCols = [0x4c5e48, 0x5c6e56, 0x3e4f3b];
      const mats = cliffCols.map(c => new THREE.MeshStandardMaterial({ color: c, roughness: 0.92 }));
      const addHill = (cx, cz, mw, mh, md, ci = 0) => {
        const m = new THREE.Mesh(bevelBox(mw, mh, md, 0.16), mats[ci % mats.length]);
        m.position.set(cx, mh / 2 - 0.02, cz);
        m.castShadow = true; m.receiveShadow = true;
        this.mapGroup.add(m);
      };
      for (let i = -6; i <= W + 6; i += 6) {
        addHill(i, -3.5, 5.5, 2.2 + ((i * 13 + seed) % 4) * 0.5, 4.5, i);
        if (i >= 0 && i <= W && i % 12 === 0) {
          this.mapGroup.add(buildSakuraTreeMesh(i, -2.5, i));
        }
      }
      for (let j = 10; j <= H - 10; j += 8) {
        addHill(-3.5, j, 4.2, 1.8, 5.2, j);
        addHill(W + 3.5, j, 4.2, 1.8, 5.2, j + 1);
        this.mapGroup.add(buildSakuraTreeMesh(-2.2, j, j));
        this.mapGroup.add(buildSakuraTreeMesh(W + 1.2, j, j + 1));
      }
      return;
    }

    // THEME 1: Poor American Suburbs — dusty gravel/mud wasteland & rusted industrial berm
    this.buildOuterApron(W, H, 0x594b3b, 0.96);

    const bermCols = [0x6e5c49, 0x5c4d3c, 0x786552];
    const mats = bermCols.map(c => new THREE.MeshStandardMaterial({ color: c, roughness: 0.94 }));
    for (let i = -6; i <= W + 6; i += 6) {
      const h = 1.2 + ((i * 17 + seed) % 4) * 0.35;
      const m = new THREE.Mesh(bevelBox(5.2, h, 4.0, 0.12), mats[Math.abs(i) % mats.length]);
      m.position.set(i, h / 2 - 0.02, -3.2);
      this.mapGroup.add(m);
    }
  }

  // Builds the perimeter security wall, corner watchtowers & team portal gates (styled per theme)
  buildPerimeterAndPortals(map, sim) {
    const W = map.w, H = map.h;
    const theme = map.theme || 'suburbs';

    const wallCol = theme === 'japan' ? 0xe6e1d6 : theme === 'oilrig' ? 0x3b434d : 0x8a8479;
    const capCol = theme === 'japan' ? 0x242830 : theme === 'oilrig' ? 0xd99b26 : 0x453f39;
    const wallMat = new THREE.MeshLambertMaterial({ color: wallCol });
    const capMat = new THREE.MeshLambertMaterial({ color: capCol });
    const darkMetal = new THREE.MeshLambertMaterial({
      color: theme === 'japan' ? 0xb8281e : (theme === 'office' ? 0x242d38 : 0x262b33),
    });
    const laserMat = new THREE.MeshBasicMaterial({ color: theme === 'japan' ? 0xffaa44 : 0xff2a2a });

    // Determine which perimeter tiles belong to a Portal Gate arch (centered on each base)
    const portalTileSet = new Set();
    for (const b of map.bases) {
      if (b.side === 'W') for (let y = b.y0 + 1; y <= b.y1 - 1; y++) portalTileSet.add(`0,${y}`);
      if (b.side === 'E') for (let y = b.y0 + 1; y <= b.y1 - 1; y++) portalTileSet.add(`${W - 1},${y}`);
      if (b.side === 'N') for (let x = b.x0 + 1; x <= b.x1 - 1; x++) portalTileSet.add(`${x},0`);
      if (b.side === 'S') for (let x = b.x0 + 1; x <= b.x1 - 1; x++) portalTileSet.add(`${x},${H - 1}`);
    }

    const borderTiles = [];
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const isBorder = (x === 0 || y === 0 || x === W - 1 || y === H - 1);
        if (!isBorder || portalTileSet.has(`${x},${y}`)) continue;
        const isCorner = (x === 0 || x === W - 1) && (y === 0 || y === H - 1);
        if (isCorner) continue;
        borderTiles.push({ x, y });
      }
    }

    const count = borderTiles.length;
    const tileToIdx = new Map();
    const dummy = new THREE.Object3D();

    if (theme === 'office' && count > 0) {
      const sillMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1.0, 0.20, 0.20), _officeMats.baseboard, count);
      const capMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1.02, 0.08, 0.22), _officeMats.topCap, count);
      const mullionMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(0.06, 1.0, 0.12), _officeMats.cubicleFrame, count);
      const glassMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(0.96, 1.0, 0.04), _officePerimeterGlassMat, count);

      for (let i = 0; i < count; i++) {
        const { x, y } = borderTiles[i];
        tileToIdx.set(`${x},${y}`, i);
        const wh = (y === H - 1) ? 1.45 : 1.85;
        const glassH = wh - 0.28;
        const rotY = (x === 0 || x === W - 1) ? Math.PI / 2 : 0;

        // Sill
        dummy.position.set(x + 0.5, 0.10, y + 0.5);
        dummy.rotation.set(0, rotY, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        sillMesh.setMatrixAt(i, dummy.matrix);

        // Cap
        dummy.position.set(x + 0.5, wh - 0.04, y + 0.5);
        dummy.rotation.set(0, rotY, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        capMesh.setMatrixAt(i, dummy.matrix);

        // Mullion
        dummy.position.set(x + 0.5, wh / 2, y + 0.5);
        dummy.rotation.set(0, rotY, 0);
        dummy.scale.set(1, wh, 1);
        dummy.updateMatrix();
        mullionMesh.setMatrixAt(i, dummy.matrix);

        // Glass
        dummy.position.set(x + 0.5, 0.20 + glassH / 2, y + 0.5);
        dummy.rotation.set(0, rotY, 0);
        dummy.scale.set(1, glassH, 1);
        dummy.updateMatrix();
        glassMesh.setMatrixAt(i, dummy.matrix);
      }

      sillMesh.instanceMatrix.needsUpdate = true;
      capMesh.instanceMatrix.needsUpdate = true;
      mullionMesh.instanceMatrix.needsUpdate = true;
      glassMesh.instanceMatrix.needsUpdate = true;

      const meshes = [sillMesh, capMesh, mullionMesh, glassMesh];
      for (const m of meshes) {
        m.castShadow = false;
        m.receiveShadow = false;
        m.userData.noMerge = true;
        this.mapGroup.add(m);
      }
      this.perimeterInstanced = { meshes, tileToIdx };
    } else if (count > 0) {
      const wallBlock = new THREE.InstancedMesh(new THREE.BoxGeometry(1.0, 1.0, 1.0), wallMat, count);
      const wallCap = new THREE.InstancedMesh(new THREE.BoxGeometry(1.06, 0.1, 1.06), capMat, count);

      for (let i = 0; i < count; i++) {
        const { x, y } = borderTiles[i];
        tileToIdx.set(`${x},${y}`, i);
        const wh = (y === H - 1) ? 1.05 : PERIMETER_WALL_H;

        // Wall Block
        dummy.position.set(x + 0.5, wh / 2, y + 0.5);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(1, wh, 1);
        dummy.updateMatrix();
        wallBlock.setMatrixAt(i, dummy.matrix);

        // Wall Cap
        dummy.position.set(x + 0.5, wh + 0.05, y + 0.5);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        wallCap.setMatrixAt(i, dummy.matrix);
      }

      wallBlock.instanceMatrix.needsUpdate = true;
      wallCap.instanceMatrix.needsUpdate = true;

      const meshes = [wallBlock, wallCap];
      for (const m of meshes) {
        m.castShadow = false;
        m.receiveShadow = false;
        m.userData.noMerge = true;
        this.mapGroup.add(m);
      }
      this.perimeterInstanced = { meshes, tileToIdx };
    }

    // 4 Corner Towers
    for (const [cx, cy] of [[0, 0], [W - 1, 0], [0, H - 1], [W - 1, H - 1]]) {
      const tg = new THREE.Group();
      if (theme === 'office') {
        const th = 2.45;
        const col = new THREE.Mesh(new THREE.BoxGeometry(1.15, th, 1.15), _officeMats.deskMetal);
        col.position.y = th / 2;
        tg.add(col);
        const glassWrap = new THREE.Mesh(new THREE.BoxGeometry(1.22, 1.5, 1.22), _officePerimeterGlassMat);
        glassWrap.position.y = th / 2;
        tg.add(glassWrap);
        const cap = new THREE.Mesh(new THREE.BoxGeometry(1.26, 0.14, 1.26), _officeMats.cubicleFrame);
        cap.position.y = th + 0.07;
        tg.add(cap);
        const beacon = new THREE.Mesh(new THREE.SphereGeometry(0.08, 8, 8), new THREE.MeshBasicMaterial({ color: 0x93c5fd }));
        beacon.position.y = th + 0.18;
        tg.add(beacon);
      } else {
        const th = 2.45;
        const base = new THREE.Mesh(new THREE.BoxGeometry(1.4, th, 1.4), wallMat);
        base.position.y = th / 2;
        tg.add(base);
        const cabin = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.55, 1.6), capMat);
        cabin.position.y = th + 0.25;
        tg.add(cabin);
        const beacon = new THREE.Mesh(new THREE.SphereGeometry(0.1, 8, 8), laserMat);
        beacon.position.y = th + 0.65;
        tg.add(beacon);
      }
      tg.position.set(cx + 0.5, 0, cy + 0.5);
      tg.userData.tileRect = { x0: cx, y0: cy, x1: cx, y1: cy };
      this.mapGroup.add(tg);
    }

    // Team Base Forcefield Portal Gates (Torii Gate in Japan, Airlock in Oilrig, Security Gate in Suburbs)
    for (const b of map.bases) {
      const team = sim.teams[b.team];
      const portalColor = new THREE.Color(team.color);
      const pg = new THREE.Group();
      const span = 4.0;
      const gateH = 2.75;

      for (const s of [-1, 1]) {
        const pylon = new THREE.Mesh(new THREE.BoxGeometry(1.15, gateH, 0.85), darkMetal);
        pylon.position.set(0, gateH / 2, s * (span / 2 + 0.35));
        pg.add(pylon);

        const coil = new THREE.Mesh(
          new THREE.BoxGeometry(0.35, gateH - 0.4, 0.12),
          new THREE.MeshLambertMaterial({ color: portalColor, emissive: portalColor, emissiveIntensity: 2.8 })
        );
        coil.position.set(0, gateH / 2, s * (span / 2 - 0.05));
        pg.add(coil);
      }

      // Lintel (double curved Kasagi crossbeam for Japanese Torii gate!)
      const lintelW = theme === 'japan' ? span + 2.4 : span + 1.4;
      const lintel = new THREE.Mesh(new THREE.BoxGeometry(1.25, 0.48, lintelW), darkMetal);
      lintel.position.set(0, gateH + 0.2, 0);
      pg.add(lintel);

      if (theme === 'japan') {
        const lowerBeam = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.22, span + 1.6), darkMetal);
        lowerBeam.position.set(0, gateH - 0.35, 0);
        pg.add(lowerBeam);
      }

      const topSign = new THREE.Mesh(
        new THREE.BoxGeometry(1.28, 0.14, span * 0.85),
        new THREE.MeshLambertMaterial({ color: portalColor, emissive: portalColor, emissiveIntensity: 3.0 })
      );
      topSign.position.set(0, gateH + 0.22, 0);
      pg.add(topSign);

      const curtain = new THREE.Mesh(
        new THREE.BoxGeometry(0.18, gateH - 0.1, span - 0.1),
        new THREE.MeshBasicMaterial({
          color: portalColor,
          transparent: true,
          opacity: 0.68,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        })
      );
      curtain.position.set(0, (gateH - 0.1) / 2, 0);
      pg.add(curtain);

      const coreCurtain = new THREE.Mesh(
        new THREE.BoxGeometry(0.06, gateH - 0.3, span - 0.3),
        new THREE.MeshBasicMaterial({
          color: 0xffffff,
          transparent: true,
          opacity: 0.45,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        })
      );
      coreCurtain.position.set(0, (gateH - 0.1) / 2, 0);
      pg.add(coreCurtain);

      this.portalFields.push({ curtain, coreCurtain, phase: b.team * 1.7 });

      if (b.side === 'W') {
        pg.position.set(0.5, 0, b.cy);
        pg.userData.tileRect = { x0: 0, y0: b.y0 + 1, x1: 0, y1: b.y1 - 1 };
      } else if (b.side === 'E') {
        pg.position.set(W - 0.5, 0, b.cy);
        pg.userData.tileRect = { x0: W - 1, y0: b.y0 + 1, x1: W - 1, y1: b.y1 - 1 };
      } else if (b.side === 'N') {
        pg.rotation.y = Math.PI / 2;
        pg.position.set(b.cx, 0, 0.5);
        pg.userData.tileRect = { x0: b.x0 + 1, y0: 0, x1: b.x1 - 1, y1: 0 };
      } else if (b.side === 'S') {
        pg.rotation.y = Math.PI / 2;
        pg.position.set(b.cx, 0, H - 0.5);
        pg.userData.tileRect = { x0: b.x0 + 1, y0: H - 1, x1: b.x1 - 1, y1: H - 1 };
      }

      this.mapGroup.add(pg);
    }
  }


  // Builds all interior buildings, Sakura trees, Derricks, Fuel Tanks, and Flaming Flare Stacks
  buildCompoundBuildings(map) {
    const W = map.w, H = map.h;
    const theme = map.theme || 'suburbs';
    const covered = new Uint8Array(W * H);
    const officeDrywallTiles = [];
    const officePropItems = [];

    for (const b of map.buildings) {
      if (b.kind === 'compound_wall') {
        if (theme === 'office') {
          for (let y = b.y; y < b.y + b.h; y++) {
            for (let x = b.x; x < b.x + b.w; x++) {
              if (map.get(x, y) !== TILE.WALL) continue;
              const idx = map.idx(x, y);
              if (!covered[idx]) {
                covered[idx] = 1;
                officeDrywallTiles.push({ x, y });
              }
            }
          }
          continue;
        }

        const bunkerMat = new THREE.MeshLambertMaterial({ color: 0x7c828c });
        const trimMat = new THREE.MeshLambertMaterial({ map: hazardTexture() });
        for (let y = b.y; y < b.y + b.h; y++) {
          for (let x = b.x; x < b.x + b.w; x++) {
            if (map.get(x, y) !== TILE.WALL) continue;
            covered[map.idx(x, y)] = 1;
            const rect = { x0: x, y0: y, x1: x, y1: y };
            const wMesh = new THREE.Mesh(bevelBox(0.98, 1.45, 0.98, 0.04), bunkerMat);
            wMesh.position.set(x + 0.5, 1.45 / 2, y + 0.5);
            wMesh.castShadow = true; wMesh.receiveShadow = true;
            wMesh.userData.tileRect = rect;
            this.mapGroup.add(wMesh);

            const stripe = new THREE.Mesh(bevelBox(1.0, 0.14, 1.0, 0.01), trimMat);
            stripe.position.set(x + 0.5, 1.38, y + 0.5);
            stripe.userData.tileRect = rect;
            this.mapGroup.add(stripe);
          }
        }
        continue;
      }

      for (let y = b.y; y < b.y + b.h; y++) {
        for (let x = b.x; x < b.x + b.w; x++) {
          if (map.inBounds(x, y)) covered[map.idx(x, y)] = 1;
        }
      }

      let meshGroup = null;
      switch (b.kind) {
        // Theme 1: Suburbs
        case 'suburb_house': meshGroup = buildSuburbHouseMesh(b); break;
        case 'trailer': meshGroup = buildTrailerMesh(b); break;
        case 'bodega': meshGroup = buildBodegaMesh(b); break;
        case 'dead_tree': meshGroup = buildDeadTreeMesh(b.x, b.y, b.style); break;

        // Theme 2: Rural Japan in Spring
        case 'minka': meshGroup = buildMinkaMesh(b); break;
        case 'pagoda': meshGroup = buildPagodaMesh(b); break;
        case 'sakura':
          meshGroup = buildSakuraTreeMesh(b.x, b.y, b.style);
          this.sakuraEmitters.push({ x: b.x + 0.5, y: b.y + 0.5, z: 1.15 });
          break;
        case 'bamboo': meshGroup = buildBambooGroveMesh(b.x, b.y, b.style); break;
        case 'rock_jp': meshGroup = buildJapaneseRockMesh(b); break;

        // Theme 3: Flaming Oil Rig
        case 'derrick': meshGroup = buildDerrickMesh(b); break;
        case 'oiltank': meshGroup = buildOilTankMesh(b); break;
        case 'flarestack':
          meshGroup = buildFlareStackMesh(b);
          this.flareEmitters.push({ x: b.x + b.w / 2, y: b.y + b.h / 2, z: 3.35, intensity: 1.0 });
          this.flareEmitters.push({ x: b.x + b.w / 2, y: b.y + b.h / 2, z: 1.05, intensity: 0.7 });
          break;
        case 'rigmodule': meshGroup = buildRigModuleMesh(b); break;
        case 'pipestack': meshGroup = buildPipeStackMesh(b); break;

        // Theme 4: Office Floor
        case 'office_vending':
        case 'office_plant':
          if (theme === 'office') {
            officePropItems.push(b);
            break;
          }
          meshGroup = (b.kind === 'office_vending') ? buildOfficeVendingMesh(b) : buildOfficePlantMesh(b);
          break;

        default: meshGroup = buildSuburbHouseMesh(b); break;
      }
      if (meshGroup) {
        meshGroup.userData.tileRect = { x0: b.x, y0: b.y, x1: b.x + b.w - 1, y1: b.y + b.h - 1 };
        this.mapGroup.add(meshGroup);
      }
    }

    if (theme === 'office' && officePropItems.length > 0) {
      const propGroups = new Map();
      for (const b of officePropItems) {
        let cacheKey, geo;
        if (b.kind === 'office_vending') {
          const style = b.style || 0;
          const isCyan = (style % 2 === 0);
          cacheKey = 'office_vending_' + (isCyan ? 0 : 1);
          geo = _officeMergedGeoCache.get(cacheKey) || buildOfficeVendingMesh(b).geometry;
        } else {
          const style = b.style || 0;
          const isLightPot = (style % 2 === 0);
          cacheKey = 'office_plant_' + (isLightPot ? 0 : 1);
          geo = _officeMergedGeoCache.get(cacheKey) || buildOfficePlantMesh(b).geometry;
        }
        if (!propGroups.has(cacheKey)) {
          propGroups.set(cacheKey, { geo, list: [] });
        }
        const px = b.x + (b.w ? b.w / 2 : 0.5);
        const pz = b.y + (b.h ? b.h / 2 : 0.5);
        const ry = (b.rot === 1) ? Math.PI / 2 : 0;
        propGroups.get(cacheKey).list.push({ b, px, pz, ry });
      }

      this.officePropBatches = [];
      const tileToBatch = new Map();
      this.officePropBatches.tileToBatch = tileToBatch;
      const m4 = new THREE.Matrix4();
      let batchIdx = 0;
      for (const { geo, list } of propGroups.values()) {
        const count = list.length;
        const instMesh = new THREE.InstancedMesh(geo, _officeVertexMat, count);
        instMesh.castShadow = true;
        instMesh.receiveShadow = true;
        for (let i = 0; i < count; i++) {
          const item = list[i];
          m4.identity();
          if (item.ry) m4.makeRotationY(item.ry);
          m4.setPosition(item.px, 0, item.pz);
          instMesh.setMatrixAt(i, m4);
          const b = item.b;
          for (let ty = b.y; ty < b.y + (b.h || 1); ty++) {
            for (let tx = b.x; tx < b.x + (b.w || 1); tx++) {
              tileToBatch.set(`${tx},${ty}`, { batchIdx, instanceIdx: i, x: tx, y: ty });
            }
          }
        }
        instMesh.instanceMatrix.needsUpdate = true;
        this.mapGroup.add(instMesh);
        this.officePropBatches.push(instMesh);
        batchIdx++;
      }
    }

    // Fallback for any standalone interior TILE.WALL cell not part of a building
    for (let y = 1; y < H - 1; y++) {
      for (let x = 1; x < W - 1; x++) {
        if (map.get(x, y) === TILE.WALL && !covered[map.idx(x, y)]) {
          covered[map.idx(x, y)] = 1;
          if (theme === 'office') {
            officeDrywallTiles.push({ x, y });
          } else {
            let m = null;
            if (theme === 'japan') {
              m = buildSakuraTreeMesh(x, y, (x + y) % 4);
            } else if (theme === 'oilrig') {
              m = buildPipeStackMesh({ x, y, w: 1, h: 1, style: 0 });
            } else {
              m = buildDeadTreeMesh(x, y, (x + y) % 4);
            }
            if (m) {
              m.userData.tileRect = { x0: x, y0: y, x1: x, y1: y };
              this.mapGroup.add(m);
            }
          }
        }
      }
    }

    if (theme === 'office' && officeDrywallTiles.length > 0) {
      const count = officeDrywallTiles.length;
      const drywallGeo = new THREE.BoxGeometry(0.98, 2.35, 0.98);
      const baseboardGeo = new THREE.BoxGeometry(1.0, 0.14, 1.0);
      const topCapGeo = new THREE.BoxGeometry(1.01, 0.08, 1.01);

      const drywall = new THREE.InstancedMesh(drywallGeo, _officeDrywallMat, count);
      const baseboard = new THREE.InstancedMesh(baseboardGeo, _officeBaseboardMat, count);
      const topCap = new THREE.InstancedMesh(topCapGeo, _officeTopCapMat, count);

      drywall.castShadow = false; drywall.receiveShadow = false;
      baseboard.castShadow = false; baseboard.receiveShadow = false;
      topCap.castShadow = false; topCap.receiveShadow = false;

      drywall.userData.noMerge = true;
      baseboard.userData.noMerge = true;
      topCap.userData.noMerge = true;

      const dummy = new THREE.Object3D();
      const tileToIdx = new Map();

      for (let i = 0; i < count; i++) {
        const { x, y } = officeDrywallTiles[i];
        tileToIdx.set(`${x},${y}`, i);

        // Drywall body: height 2.35, center y = 1.175
        dummy.position.set(x + 0.5, 2.35 / 2, y + 0.5);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        drywall.setMatrixAt(i, dummy.matrix);

        // Dark baseboard strip: height 0.14, center y = 0.07
        dummy.position.set(x + 0.5, 0.07, y + 0.5);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        baseboard.setMatrixAt(i, dummy.matrix);

        // Brushed-slate top trim cap: height 0.08 at y=2.31 (center y = 2.35)
        dummy.position.set(x + 0.5, 2.35, y + 0.5);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        topCap.setMatrixAt(i, dummy.matrix);
      }

      drywall.instanceMatrix.needsUpdate = true;
      baseboard.instanceMatrix.needsUpdate = true;
      topCap.instanceMatrix.needsUpdate = true;

      this.officeWallBatches = { drywall, baseboard, topCap, tileToIdx };
      this.mapGroup.add(drywall);
      this.mapGroup.add(baseboard);
      this.mapGroup.add(topCap);
    }
  }

  frameTeamStart(teamId) {
    void teamId;
    this.frameStaticDiorama();
  }

  setCamPreset(mode, focusEntity = null) {
    this.camMode = mode;
    if (this.mrMode || !this.sim) return;
    const W = this.sim.map.w, H = this.sim.map.h;
    const scale = W / 30;
    this.camera.up.set(0, 1, 0);
    if (mode === 'tactical') {
      this.frameStaticDiorama();
      return;
    }
    if (mode === 'overview') {
      this.focusTarget = null;
      this.controls.target.set(W / 2, 0, H / 2 + 4.2 * scale);
      this.camera.position.set(W / 2, 38 * scale, H / 2 + 20 * scale);
      this.controls.update();
      return;
    }
    const cx = focusEntity ? focusEntity.x : W / 2;
    const cy = focusEntity ? focusEntity.y : H / 2;
    this.controls.target.set(cx, 0, cy + 2.2 * scale);
    if (mode === 'topdown') {
      this.camera.position.set(cx, 35 * scale, cy + 2.2 * scale + 2.5);
    } else {
      this.frameStaticDiorama();
    }
    this.controls.update();
    this.focusTarget = null;
  }

  // Indexes all 3D walls, buildings, trees, towers & low-cover props so they can smoothly become
  // mostly transparent with a glowing ground footprint outline whenever they block the camera at low angles.
  initOccluders() {
    this.occluders = [];
    this.footprintGroup.clear();
    if (!this.sim) return;

    const registerObj = (obj, rect) => {
      if (!obj || obj.userData?.noOcclude || obj.isSprite || obj.isLineSegments || obj.isLine) return;
      const box = new THREE.Box3().setFromObject(obj);
      if (box.isEmpty()) return;
      const maxH = box.max.y;
      if (maxH < 0.32) return; // Skip flat ground pads / decals / water surfaces

      const mats = [];
      obj.traverse(m => {
        if (m.isMesh && m.material && !Array.isArray(m.material)) {
          // Skip additive forcefield curtains that are already transparent
          if (m.material.blending === THREE.AdditiveBlending) return;
          const cloned = m.material.clone();
          m.material = cloned;
          mats.push({
            mesh: m,
            mat: cloned,
            origOpacity: cloned.opacity ?? 1.0,
            origTransparent: !!cloned.transparent,
            origDepthWrite: cloned.depthWrite ?? true,
          });
        }
      });
      if (!mats.length) return;

      const cx = (box.min.x + box.max.x) * 0.5;
      const cz = (box.min.z + box.max.z) * 0.5;
      const w = Math.max(0.6, box.max.x - box.min.x);
      const d = Math.max(0.6, box.max.z - box.min.z);
      const rad = Math.hypot(w, d) * 0.5;

      // Ground footprint outline cue shown when the structure becomes transparent
      const outMat = new THREE.LineBasicMaterial({
        color: 0x48e0ff,
        transparent: true,
        opacity: 0,
        depthWrite: false,
      });
      const outGeo = new THREE.EdgesGeometry(new THREE.BoxGeometry(w * 0.96, 0.08, d * 0.96));
      const outline = new THREE.LineSegments(outGeo, outMat);
      outline.position.set(cx, 0.045, cz);
      outline.visible = false;
      outline.renderOrder = 4;
      this.footprintGroup.add(outline);

      this.occluders.push({
        obj,
        rect,
        box,
        cx,
        cz,
        w,
        d,
        rad,
        maxH,
        mats,
        outline,
        outMat,
        fade: 1.0,
      });
    };

    for (const child of this.mapGroup.children) {
      if (child.userData?.tileRect) {
        registerObj(child, child.userData.tileRect);
      }
    }
    if (this.crateViews) {
      for (const [key, cv] of this.crateViews.entries()) {
        const [tx, ty] = key.split(',').map(Number);
        registerObj(cv.g, { x0: tx, y0: ty, x1: tx, y1: ty });
      }
    }
  }

  updateWallInstances(dt) {
    if (this.mrMode || !this.sim || !this.occluders || !this.occluders.length) return;
    const cam = this.camera.position;
    const tgt = this.controls.target;
    const dxCam = cam.x - tgt.x, dyCam = cam.y - tgt.y, dzCam = cam.z - tgt.z;
    const distCam = Math.hypot(dxCam, dyCam, dzCam) || 1;
    const polarAngle = Math.acos(Math.max(-1, Math.min(1, dyCam / distCam)));
    const isLowView = polarAngle > 0.78 || cam.y < 18.0;

    // Collect key points (robots & camera target) that should never be hidden behind walls/objects
    const watchPoints = [];
    for (const r of this.sim.robots) {
      if (!r.alive) continue;
      const v = this.robotViews.get(r.id);
      if (!v || !v.root.visible) continue;
      const isSelected = r.id === this.selectedId;
      if (isSelected || isLowView) {
        watchPoints.push({
          x: r.x,
          y: 0.75,
          z: r.y,
          priority: isSelected ? 1.35 : 1.0,
        });
      }
    }
    if (isLowView) {
      watchPoints.push({ x: tgt.x, y: Math.max(0.6, tgt.y), z: tgt.z, priority: 1.15 });
    }

    const camFwdX = -dxCam / distCam;
    const camFwdZ = -dzCam / distCam;

    for (const oc of this.occluders) {
      if (!oc.obj.parent) {
        oc.outline.visible = false;
        continue;
      }
      let blocking = false;

      // 1. Check if object is very close in front of the camera lens in low perspective
      if (isLowView) {
        const toObjX = oc.cx - cam.x, toObjZ = oc.cz - cam.z;
        const dist2D = Math.hypot(toObjX, toObjZ);
        const dotFwd = (toObjX * camFwdX + toObjZ * camFwdZ) / (dist2D || 1);
        if (dist2D < oc.rad + 4.2 && dotFwd > 0.25 && cam.y < oc.maxH + 3.5) {
          blocking = true;
        }
      }

      // 2. Check if object intersects the 3D sight-cone between the camera and any watched robot/target
      if (!blocking && watchPoints.length) {
        for (const wp of watchPoints) {
          const vx = wp.x - cam.x, vy = wp.y - cam.y, vz = wp.z - cam.z;
          const segLen2D = Math.hypot(vx, vz);
          if (segLen2D < 0.2) continue;
          const ux = vx / segLen2D, uz = vz / segLen2D;
          const ox = oc.cx - cam.x, oz = oc.cz - cam.z;
          const proj = ox * ux + oz * uz;
          if (proj <= 0.1 || proj >= segLen2D + oc.rad * 0.35) continue;
          const perpDist = Math.abs(ox * uz - oz * ux);
          const margin = (isLowView ? 0.65 : 0.25) * wp.priority;
          if (perpDist > oc.rad + margin) continue;

          // Check ray height at the closest approach to the object
          const tRay = Math.max(0, Math.min(1, proj / segLen2D));
          const rayY = cam.y + vy * tRay;
          if (rayY <= oc.maxH + (isLowView ? 0.65 : 0.15)) {
            blocking = true;
            break;
          }
        }
      }

      const targetFade = blocking ? 0.18 : 1.0;
      if (Math.abs(oc.fade - targetFade) > 0.004) {
        oc.fade += (targetFade - oc.fade) * Math.min(1, dt * 12);
        const isFaded = oc.fade < 0.96;
        for (const m of oc.mats) {
          m.mat.transparent = isFaded || m.origTransparent;
          m.mat.opacity = m.origOpacity * oc.fade;
          m.mat.depthWrite = isFaded ? false : m.origDepthWrite;
        }
        oc.outline.visible = isFaded;
        oc.outMat.opacity = (1 - oc.fade) * 0.85;
      }
    }
  }

  updateFogOfWar(teams) {
    if (!this.fogMesh || !this.sim) return;
    if (!this.fogEnabled || teams == null) {
      this.fogMesh.visible = false;
      return;
    }
    this.fogMesh.visible = true;
    const W = this.sim.map.w, H = this.sim.map.h;
    const key = Array.isArray(teams) ? teams.join(',') : String(teams);
    if (!this.exploredByTeam.has(key)) this.exploredByTeam.set(key, new Uint8Array(W * H));
    const explored = this.exploredByTeam.get(key);
    const vis = this.sim.computeFovGrid(teams);
    for (let i = 0; i < vis.length; i++) if (vis[i]) explored[i] = 1;

    const sg = this.fogSmall.getContext('2d');
    const id = sg.createImageData(W, H);
    const d = id.data;
    for (let i = 0; i < W * H; i++) {
      const k = i * 4;
      d[k] = 10; d[k + 1] = 16; d[k + 2] = 28;
      d[k + 3] = vis[i] ? 0 : (explored[i] ? 22 : 48);
    }
    sg.putImageData(id, 0, 0);

    const g = this.fogCanvas.getContext('2d');
    g.clearRect(0, 0, 160, 160);
    g.filter = 'blur(3.5px)';
    g.drawImage(this.fogSmall, 0, 0, 160, 160);
    g.filter = 'none';
    this.fogTex.needsUpdate = true;
  }

  addCrate(x, y) {
    if (this.officeCrateBatches && this.officeCrateBatches.tileToBatch && this.officeCrateBatches.tileToBatch.has(x + ',' + y)) return;
    const map = this.sim.map;
    const idx = map.idx(x, y);
    const kind = map.crateKind ? map.crateKind[idx] : CRATE_KIND.CRATE;
    const rot = map.crateRot ? map.crateRot[idx] : 0;
    const variant = map.variant[idx];
    const groundType = map.getGround ? map.getGround(x, y) : -1;

    const view = buildLowCoverMesh(map.theme || 'suburbs', kind, variant, rot, this.crateMat, groundType);
    view.g.position.set(x + 0.5, 0, y + 0.5);
    this.mapGroup.add(view.g);
    this.crateViews.set(x + ',' + y, view);
  }

  rebuildCrates() {
    const map = this.sim.map;
    if (this.officeCrateBatches && this.officeCrateBatches.tileToBatch) {
      const zeroMat = new THREE.Matrix4().makeScale(0, 0, 0);
      const tmpColor = new THREE.Color();
      const updatedBatches = new Set();
      for (const [k, entry] of this.officeCrateBatches.tileToBatch) {
        const [x, y] = k.split(',').map(Number);
        const instMesh = this.officeCrateBatches[entry.batchIdx];
        if (!instMesh) continue;
        if (map.get(x, y) !== TILE.CRATE) {
          instMesh.setMatrixAt(entry.instanceIdx, zeroMat);
          instMesh.instanceMatrix.needsUpdate = true;
        } else {
          const f = Math.max(0, map.crateHp[map.idx(x, y)] / CRATE_HP);
          tmpColor.setScalar(0.45 + 0.55 * f);
          instMesh.setColorAt(entry.instanceIdx, tmpColor);
          updatedBatches.add(instMesh);
        }
      }
      for (const b of updatedBatches) {
        if (b.instanceColor) b.instanceColor.needsUpdate = true;
      }
    }

    for (const [k, v] of this.crateViews) {
      const [x, y] = k.split(',').map(Number);
      if (map.get(x, y) !== TILE.CRATE) {
        this.mapGroup.remove(v.g);
        this.crateViews.delete(k);
      }
    }
    for (let y = 0; y < map.h; y++) {
      for (let x = 0; x < map.w; x++) {
        if (map.get(x, y) === TILE.CRATE) {
          if (this.officeCrateBatches && this.officeCrateBatches.tileToBatch && this.officeCrateBatches.tileToBatch.has(x + ',' + y)) continue;
          if (!this.crateViews.has(x + ',' + y)) this.addCrate(x, y);
          const v = this.crateViews.get(x + ',' + y);
          if (!v) continue;
          const f = map.crateHp[map.idx(x, y)] / CRATE_HP;
          if (v.m && v.m.material && !Array.isArray(v.m.material)) {
            if (!v.m.userData.uniqueMat) {
              v.m.material = v.m.material.clone();
              v.m.userData.uniqueMat = true;
            }
            v.m.material.color.setScalar(0.45 + 0.55 * f);
          }
        }
      }
    }
  }

  focus(x, y, instant = false) {
    if (this.mrMode) return;
    const dist = this.camera.position.distanceTo(this.controls.target);
    if (dist > 28 && !instant) return;
    const t = new THREE.Vector3(x, 0, y);
    if (instant) {
      const d = t.clone().sub(this.controls.target);
      this.controls.target.copy(t);
      this.camera.position.add(d);
      this.controls.update();
      this.focusTarget = null;
    } else {
      this.focusTarget = t;
    }
  }

  // -------------------------------------------------------------------------
  syncAll(dt, visibleSet, viewerTeam = null) {
    const sim = this.sim;
    // Remove stale views if any snapshot restored fewer robots
    const validIds = new Set(sim.robots.map(r => r.id));
    for (const [id, v] of this.robotViews) {
      if (!validIds.has(id)) {
        this.worldRoot.remove(v.root);
        this.robotViews.delete(id);
      }
    }

    for (const r of sim.robots) {
      const v = this.ensureRobotView(r);
      const isCamoElectro = r.cls === 'electrobot' && !r.revealed;
      const isEnemyViewer = viewerTeam != null && r.team !== viewerTeam;
      const visible = r.alive
        ? (isCamoElectro ? true : (visibleSet == null || r.team === viewerTeam || visibleSet.has(r.id)))
        : true;
      v.root.visible = visible;
      if (isCamoElectro && isEnemyViewer) {
        v.ring.visible = false;
        if (v.dir) v.dir.visible = false;
      } else if (r.alive) {
        v.ring.visible = true;
        if (v.dir) v.dir.visible = true;
      }

      if (!r.alive) {
        if (v.shield) v.shield.visible = false;
        if (v.hpBarGroup) v.hpBarGroup.visible = false;
        if (sim.map.tileAtWorld(r.x, r.y) === TILE.PIT) {
          v.root.position.set(r.x, -12, r.y);
          v.root.visible = false;
          continue;
        }
        if (!v.wreck) this.makeWreck(v);
        if (dt > 0) {
          this.fx.smolder(r.x, r.y, 0.5, v.wreckT < 6);
          v.wreckT += dt;
        }
        continue;
      }
      v.root.position.set(r.x, 0, r.y);
      if (v.sel && v.sel.visible) {
        const now = performance.now();
        if (v.selOuter) v.selOuter.rotation.z = now * 0.0022;
        if (v.selInner) v.selInner.scale.setScalar(1 + Math.sin(now * 0.007) * 0.07);
        if (v.selArrow) {
          v.selArrow.rotation.y = now * 0.003;
          v.selArrow.position.y = CLASSES[r.cls].height + 0.92 + Math.sin(now * 0.008) * 0.12;
        }
      }
      if (v.shield) {
        const showShield = !!r.shielded || (this.overlay.visible && r.team === viewerTeam && r.orders?.some(o => o.type === 'wait'));
        v.shield.visible = showShield;
        if (showShield) {
          v.shieldLattice.rotation.y += dt * 1.4;
          v.shieldDome.material.opacity = 0.42 + 0.10 * Math.sin(performance.now() * 0.006);
        }
      }
      if (v.laughT > 0) {
        v.laughT -= dt;
        v.root.position.y = Math.abs(Math.sin(v.laughT * 18)) * 0.28;
      }
      v.rig.body.rotation.y = -r.heading;
      if (r.cls === 'electrobot') {
        v.rig.revealed = !!r.revealed;
      }
      const A = v.rig.anim;
      A.crouch += ((r.stance === 'crouch' ? 1 : 0) - A.crouch) * Math.min(1, dt * 7);
      poseRobot(v.rig, dt, r.moving, CLASSES[r.cls].speed * (r.stance === 'crouch' ? 0.6 : 1));
      const stride = r.cls === 'robohound' ? 0.38 : r.cls === 'scout' ? 0.52 : r.cls === 'rocketeer' ? 0.68 : 0.60;
      const distStep = Math.floor((r.dist || 0) / stride);
      const ph = Math.floor(A.phase / Math.PI);
      if (v.lastDistStep === undefined) v.lastDistStep = distStep;
      if (distStep !== v.lastDistStep || (r.moving && ph !== v.stepPh)) {
        v.lastDistStep = distStep;
        v.stepPh = ph;
        this.audio.step(r.x, r.y, r.cls);
      }
      A.aimPitch += (((r.os && r.orders[r.oi]?.type === 'fire' && CLASSES[r.cls].weapon === 'grenade') ? 0.6 : 0) - A.aimPitch) * Math.min(1, dt * 6);
      if (dt > 0 && r.hp < r.maxHp * 0.4) this.fx.smolder(r.x, r.y, bodyHeight(r), r.hp < r.maxHp * 0.2);

      // Low-Health Red Flashing: <=30% slow, <=20% faster, <=10% fastest
      this.updateLowHealthFlash(v, r, dt);

      if (v.hpBarGroup) {
        const showHp = this.mrMode && visible && !(isCamoElectro && isEnemyViewer);
        v.hpBarGroup.visible = showHp;
        if (showHp) {
          const hpSig = `${Math.ceil(r.hp)}/${Math.ceil(r.maxHp)}`;
          if (hpSig !== v.lastHpSig) {
            v.lastHpSig = hpSig;
            this._paintRobotHpBar(v, r.hp, r.maxHp);
          }
        }
      }
    }

    // Hostages & escort tethers
    for (const c of this.tetherGroup.children) if (c.geometry) c.geometry.dispose();
    this.tetherGroup.clear();
    for (const h of sim.hostages) {
      const m = this.hostageViews.get(h.id);
      if (h.state === 'rescued') { m.root.visible = false; continue; }
      m.root.visible = true;
      m.root.position.set(h.x, 0, h.y);
      m.body.rotation.y = -h.heading;
      if (h.state === 'dead') {
        m.beacon.visible = false; m.ring.visible = false;
        if (!m.dead) {
          m.dead = true;
          m.body.rotation.z = Math.PI / 2;
          m.body.position.y = 0.15;
          m.root.traverse(o => { if (o.isMesh) o.material = charredMaterial; });
        }
        continue;
      }
      m.beacon.visible = true;
      m.beacon.rotation.y += dt * 2.5;
      m.beacon.position.y = 1.28 + Math.sin(m.t * 4) * 0.06;
      const leader = h.state === 'following' ? sim.entity(h.leader) : null;
      const col = leader ? sim.teams[leader.team].color : 0xff9a2a;
      m.beacon.material.color.setHex(col);
      m.ring.material.color.setHex(col);
      if (leader && leader.alive) {
        const pts = [v3sim(h.x, h.y, 0.45), ...h.trail.map(p => v3sim(p.x, p.y, 0.45)), v3sim(leader.x, leader.y, 0.55)];
        const line = new THREE.Line(
          new THREE.BufferGeometry().setFromPoints(pts),
          new THREE.LineDashedMaterial({ color: col, dashSize: 0.18, gapSize: 0.1, transparent: true, opacity: 0.85 })
        );
        line.computeLineDistances();
        this.tetherGroup.add(line);
      }
      poseHostage(m, dt, h.moving, h.state === 'free');
    }

    for (const fv of this.flagViews) {
      const f = sim.flags.find(q => q.team === fv.f.team);
      fv.group.position.set(f.x, f.state === 'carried' ? 0.55 : 0, f.y);
      fv.group.scale.setScalar(f.state === 'carried' ? 0.72 : 1);
      if (fv.beam) {
        fv.beam.visible = f.state !== 'carried';
        fv.baseRing.visible = f.state !== 'carried';
        fv.beam.material.opacity = f.state === 'dropped' ? (0.28 + Math.sin(fv.t * 6) * 0.1) : 0.14;
      }
      if (f.state === 'carried') {
        const c = sim.entity(f.carrier);
        if (c) {
          fv.group.position.x -= Math.cos(c.heading) * 0.25;
          fv.group.position.z -= Math.sin(c.heading) * 0.25;
          fv.group.visible = this.robotViews.get(c.id).root.visible;
        }
      } else fv.group.visible = true;
      animateFlag(fv, dt);
    }

    for (const t of sim.treasures) {
      const cv = this.coreViews.get(t.id);
      if (t.taken) { cv.group.visible = false; continue; }
      cv.group.visible = true;
      cv.t += dt;
      cv.crystal.rotation.y += dt * 1.5; cv.crystal.position.y = 0.55 + Math.sin(cv.t * 2) * 0.06;
      cv.ring.rotation.x = Math.PI / 2 + Math.sin(cv.t) * 0.4; cv.ring.rotation.y += dt;
    }

    // Health Kits left by destroyed robots (floating above the destroyed robot wreck so they are easy to see!)
    const activeKits = new Set();
    if (sim.healthKits) {
      for (const k of sim.healthKits) {
        if (k.taken) continue;
        activeKits.add(k.id);
        let kv = this.healthKitViews.get(k.id);
        if (!kv) {
          kv = this.createHealthKitMesh();
          this.worldRoot.add(kv);
          this.healthKitViews.set(k.id, kv);
        }
        kv.position.set(k.x, 1.05 + Math.sin(performance.now() * 0.004 + k.id) * 0.10, k.y);
        kv.rotation.y += dt * 1.8;
      }
    }
    for (const [id, kv] of this.healthKitViews) {
      if (!activeKits.has(id)) {
        this.worldRoot.remove(kv);
        this.healthKitViews.delete(id);
      }
    }

    // Care Packages dropped by airplane
    const activeCPs = new Set();
    if (sim.carePackages) {
      for (const cp of sim.carePackages) {
        if (cp.taken) continue;
        activeCPs.add(cp.id);
        let cpv = this.carePackageViews.get(cp.id);
        if (!cpv) {
          cpv = this.createCarePackageMesh();
          this.worldRoot.add(cpv.group);
          this.carePackageViews.set(cp.id, cpv);
        }
        if (!cp.landed) {
          cpv.group.position.set(cp.x, cp.z, cp.y);
          cpv.parachute.visible = true;
          cpv.beam.visible = false;
          cpv.beacon.visible = false;
          cpv.parachute.rotation.z = Math.sin(performance.now() * 0.003 + cp.id) * 0.08;
        } else {
          cpv.group.position.set(cp.x, 0.22, cp.y);
          cpv.parachute.visible = false;
          cpv.beam.visible = true;
          cpv.beacon.visible = true;
          cpv.beam.material.opacity = 0.25 + Math.sin(performance.now() * 0.006) * 0.15;
          cpv.beacon.material.emissiveIntensity = 1.2 + Math.sin(performance.now() * 0.01) * 0.8;
        }
      }
    }
    for (const [id, cpv] of this.carePackageViews) {
      if (!activeCPs.has(id)) {
        this.worldRoot.remove(cpv.group);
        this.carePackageViews.delete(id);
      }
    }

    if (sim.mode === 'storm' && sim.time < 3.0) {
      for (const c of this.stormWarningGroup.children) {
        if (c.isMesh && c.material) {
          c.material.opacity = 0.32 + Math.sin(performance.now() * 0.007) * 0.18;
        }
      }
    }

    // Projectiles
    const alive = new Set();
    for (const p of sim.projectiles) {
      alive.add(p.id);
      let m = this.projViews.get(p.id);
      if (!m) {
        if (p.type === 'grenade' || p.type === 'airbomb') {
          m = new THREE.Mesh(
            new THREE.SphereGeometry(p.type === 'airbomb' ? 0.09 : 0.065, 10, 8),
            new THREE.MeshStandardMaterial({
              color: p.type === 'airbomb' ? 0x222222 : 0x5a6a3a,
              metalness: 0.7,
              roughness: 0.3,
              emissive: p.type === 'airbomb' ? 0xff3300 : 0xff5500,
              emissiveIntensity: 1.2
            })
          );
        } else {
          m = new THREE.Group();
          const b = new THREE.Mesh(
            new THREE.CylinderGeometry(0.035, 0.035, 0.3, 8),
            new THREE.MeshStandardMaterial({ color: 0xdddddd, metalness: 0.7, roughness: 0.3 })
          );
          b.rotation.z = Math.PI / 2; m.add(b);
          const tip = new THREE.Mesh(
            new THREE.ConeGeometry(0.035, 0.08, 8),
            new THREE.MeshStandardMaterial({ color: 0xcc2222 })
          );
          tip.rotation.z = -Math.PI / 2; tip.position.x = 0.19; m.add(tip);
          const fl = new THREE.Mesh(
            new THREE.SphereGeometry(0.06, 8, 6),
            new THREE.MeshBasicMaterial({ color: 0xffcc66 })
          );
          fl.position.x = -0.17; fl.scale.set(2, 1, 1); m.add(fl);
        }
        m.castShadow = true;
        this.worldRoot.add(m); this.projViews.set(p.id, m);
      }
      m.position.set(p.x, p.z, p.y);
      if (p.type === 'rocket') {
        m.rotation.set(0, -Math.atan2(p.vy, p.vx), Math.atan2(p.vz, Math.hypot(p.vx, p.vy)), 'YZX');
        this.fx.rocketTrail(p.x, p.y, p.z);
      } else { m.rotation.x += dt * 12; this.fx.grenadeTrail(p.x, p.y, p.z); }
    }
    for (const [id, m] of this.projViews) if (!alive.has(id)) { this.worldRoot.remove(m); this.projViews.delete(id); }

    // Update Fog of War
    if (viewerTeam != null) {
      this.updateFogOfWar(viewerTeam);
    } else if (sim.teams) {
      const humans = sim.teams.filter(t => t.control === 'human' && !t.eliminated).map(t => t.id);
      this.updateFogOfWar(humans.length === 1 ? humans[0] : null);
    }
  }

  // Low-Health Red Flashing:
  // <= 30% HP: slowly flashes red
  // <= 20% HP: flashes red faster
  // <= 10% HP: flashes red even faster
  updateLowHealthFlash(v, r, dt) {
    if (!r.alive || v.wreck) return;
    const ratio = r.hp / r.maxHp;
    if (ratio > 0.30) {
      if (v.flashMats) {
        for (const m of v.flashMats) {
          m.mat.emissive.copy(m.origEmissive);
          m.mat.emissiveIntensity = m.origIntensity;
        }
      }
      return;
    }

    if (!v.flashMats) {
      v.flashMats = [];
      v.root.traverse(o => {
        if (o.isMesh && !o.userData?.isUiIndicator && o !== v.ring && o !== v.sel && o !== v.dir && o.material && o.material.emissive) {
          const cloned = o.material.clone();
          o.material = cloned;
          v.flashMats.push({
            mat: cloned,
            origEmissive: cloned.emissive.clone(),
            origIntensity: cloned.emissiveIntensity ?? 1.0,
          });
        }
      });
    }

    // Determine flash frequency based on health tier
    const freq = ratio <= 0.10 ? 22.0 : (ratio <= 0.20 ? 12.0 : 5.0);
    v.flashPhase = (v.flashPhase || 0) + (dt > 0 ? dt : 0.016) * freq;
    const pulse = Math.pow(0.5 + 0.5 * Math.sin(v.flashPhase), 1.4);

    for (const m of v.flashMats) {
      m.mat.emissive.setRGB(1.0, 0.06, 0.04);
      m.mat.emissiveIntensity = pulse * (ratio <= 0.10 ? 2.4 : (ratio <= 0.20 ? 1.85 : 1.35));
    }
  }

  makeWreck(v) {
    v.wreck = true; v.wreckT = 0;
    v.ring.visible = false; v.sel.visible = false;
    if (v.dir) v.dir.visible = false;
    v.root.position.set(v.r.x, 0, v.r.y);
    v.root.traverse(o => { if (o.isMesh && !o.userData?.isUiIndicator && o !== v.ring && o !== v.sel && o !== v.dir) o.material = charredMaterial; });
    const rig = v.rig;
    rig.anim.crouch = 1; poseRobot(rig, 0, false);
    if (rig.isHound) {
      rig.hips.position.y = 0.18;
      rig.hips.rotation.z = 0.85;
      return;
    }
    if (rig.isElectro) {
      rig.revealed = true;
      poseRobot(rig, 0, false);
      if (rig.turret) rig.turret.rotation.z = 0.45;
      return;
    }
    rig.torso.rotation.z = -0.9 - Math.random() * 0.4; rig.torso.rotation.x = (Math.random() - 0.5) * 0.8;
    rig.head.rotation.x = 0.6;
    rig.hips.position.y *= 0.55;
    rig.weaponPivot.rotation.z = -1;
  }

  createHealthKitMesh() {
    const g = new THREE.Group();
    const crate = new THREE.Mesh(
      new THREE.BoxGeometry(0.50, 0.34, 0.50),
      new THREE.MeshStandardMaterial({ color: 0xf6faf7, emissive: 0x11331c, emissiveIntensity: 0.45, roughness: 0.25, metalness: 0.2 })
    );
    g.add(crate);
    const crossMat = new THREE.MeshBasicMaterial({ color: 0x18ff55, side: THREE.DoubleSide });
    for (const sy of [-0.175, 0.175]) {
      const crossBar1 = new THREE.Mesh(new THREE.PlaneGeometry(0.36, 0.11), crossMat);
      crossBar1.rotation.x = -Math.PI / 2; crossBar1.position.y = sy; g.add(crossBar1);
      const crossBar2 = new THREE.Mesh(new THREE.PlaneGeometry(0.11, 0.36), crossMat);
      crossBar2.rotation.x = -Math.PI / 2; crossBar2.position.y = sy; g.add(crossBar2);
    }
    for (let i = 0; i < 4; i++) {
      const side = new THREE.Group();
      side.rotation.y = (i * Math.PI) / 2;
      const s1 = new THREE.Mesh(new THREE.PlaneGeometry(0.28, 0.08), crossMat);
      s1.position.z = 0.255; side.add(s1);
      const s2 = new THREE.Mesh(new THREE.PlaneGeometry(0.08, 0.22), crossMat);
      s2.position.z = 0.255; side.add(s2);
      g.add(side);
    }
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(0.34, 0.46, 28),
      new THREE.MeshBasicMaterial({ color: 0x33ff77, transparent: true, opacity: 0.85, depthWrite: false, side: THREE.DoubleSide })
    );
    ring.rotation.x = -Math.PI / 2; ring.position.y = -0.18; g.add(ring);
    const beam = new THREE.Mesh(
      new THREE.CylinderGeometry(0.22, 0.34, 0.82, 16, 1, true),
      new THREE.MeshBasicMaterial({
        color: 0x22ff66, transparent: true, opacity: 0.22,
        blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide
      })
    );
    beam.position.y = -0.45;
    g.add(beam);
    return g;
  }

  createCarePackageMesh() {
    const group = new THREE.Group();
    const crate = new THREE.Mesh(
      new THREE.BoxGeometry(0.55, 0.45, 0.55),
      new THREE.MeshStandardMaterial({ color: 0x5a6344, roughness: 0.6, metalness: 0.3 })
    );
    group.add(crate);

    const beacon = new THREE.Mesh(
      new THREE.CylinderGeometry(0.06, 0.08, 0.16, 8),
      new THREE.MeshStandardMaterial({ color: 0xffaa00, emissive: 0xffaa00, emissiveIntensity: 2.0 })
    );
    beacon.position.y = 0.3;
    group.add(beacon);

    const beam = new THREE.Mesh(
      new THREE.CylinderGeometry(0.12, 0.12, 3.5, 12),
      new THREE.MeshBasicMaterial({ color: 0xffaa22, transparent: true, opacity: 0.35, depthWrite: false, side: THREE.DoubleSide })
    );
    beam.position.y = 1.75;
    group.add(beam);

    const parachute = new THREE.Group();
    const canopy = new THREE.Mesh(
      new THREE.SphereGeometry(0.85, 14, 10, 0, Math.PI * 2, 0, Math.PI * 0.46),
      new THREE.MeshStandardMaterial({ color: 0xdddfd8, roughness: 0.8, side: THREE.DoubleSide })
    );
    canopy.position.y = 1.35;
    canopy.rotation.x = Math.PI;
    parachute.add(canopy);

    for (let a = 0; a < Math.PI * 2; a += Math.PI / 2) {
      const cx = Math.cos(a) * 0.75, cz = Math.sin(a) * 0.75;
      const cord = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints([
          new THREE.Vector3(cx, 1.3, cz),
          new THREE.Vector3(Math.cos(a) * 0.25, 0.22, Math.sin(a) * 0.25)
        ]),
        new THREE.LineBasicMaterial({ color: 0x888888, transparent: true, opacity: 0.75 })
      );
      parachute.add(cord);
    }
    group.add(parachute);

    return { group, crate, beacon, beam, parachute };
  }

  spawnAirplane({ kind = 'cargo', x, y, angle, altitude = 14.5, speed = 18.0 }) {
    const group = new THREE.Group();
    const isJet = kind === 'jet';
    const bodyMat = new THREE.MeshStandardMaterial({
      color: isJet ? 0x3d434a : 0x4f5847,
      metalness: 0.6,
      roughness: 0.4,
    });
    const fuse = new THREE.Mesh(
      new THREE.BoxGeometry(0.65, 0.5, isJet ? 4.2 : 3.4),
      bodyMat
    );
    group.add(fuse);
    const wings = new THREE.Mesh(
      new THREE.BoxGeometry(isJet ? 4.6 : 5.8, 0.08, isJet ? 1.4 : 0.95),
      bodyMat
    );
    group.add(wings);
    const tail = new THREE.Mesh(
      new THREE.BoxGeometry(1.5, 0.06, 0.6),
      bodyMat
    );
    tail.position.z = isJet ? -1.8 : -1.4;
    group.add(tail);
    const fin = new THREE.Mesh(
      new THREE.BoxGeometry(0.08, 0.8, 0.75),
      bodyMat
    );
    fin.position.set(0, 0.4, isJet ? -1.7 : -1.3);
    group.add(fin);

    for (const s of [-1, 1]) {
      const light = new THREE.Mesh(
        new THREE.SphereGeometry(0.08, 8, 8),
        new THREE.MeshBasicMaterial({ color: s > 0 ? 0x00ff00 : 0xff0000 })
      );
      light.position.set(s * (isJet ? 2.3 : 2.9), 0, 0);
      group.add(light);
    }

    group.position.set(x - Math.cos(angle) * 35, altitude, y - Math.sin(angle) * 35);
    group.rotation.y = -angle + Math.PI / 2;

    this.worldRoot.add(group);
    this.airplanes.push({
      group,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed,
      x: x - Math.cos(angle) * 35,
      y: y - Math.sin(angle) * 35,
      altitude,
      age: 0,
      maxAge: 4.5,
    });
  }

  // -------------------------------------------------------------------------
  // Sim event -> visuals/audio
  handleEvent(e, trackAction = false) {
    const sim = this.sim;
    switch (e.type) {
      case 'shot': {
        const r = sim.entity(e.id), v = this.robotViews.get(e.id);
        const yaw = Math.atan2(e.to[1] - e.from[1], e.to[0] - e.from[0]);
        this.fx.muzzle(e.from, yaw, e.weapon);
        if (e.weapon === 'rifle') this.fx.rail(e.from, e.to);
        else this.fx.tracer(e.from, e.to, WEAPONS[e.weapon].tracer, e.weapon === 'mg' ? 0.028 : 0.02);
        if (e.hit !== 'air') setTimeout(() => this.fx.impact(e.to, e.hit, yaw), Math.min(250, Math.hypot(e.to[0] - e.from[0], e.to[1] - e.from[1]) / 90 * 1000));
        if (v) { v.rig.anim.recoil = e.weapon === 'rifle' ? 1 : 0.5; if (e.weapon === 'mg') v.rig.anim.spinV = 40; }
        this.audio.shot(e.weapon, e.from[0], e.from[1]);
        if (trackAction && this.autoFollow && r) this.focus((e.from[0] + e.to[0]) * 0.5, (e.from[1] + e.to[1]) * 0.5);
        break;
      }
      case 'launch': {
        const v = this.robotViews.get(e.id), r = sim.entity(e.id);
        this.fx.muzzle(e.from, r.heading, e.weapon);
        if (v) v.rig.anim.recoil = 1;
        this.audio.shot(e.weapon, e.from[0], e.from[1]);
        if (trackAction && this.autoFollow && r) this.focus(r.x, r.y);
        break;
      }
      case 'explosion':
        this.fx.explosion(e.x, e.y, e.z, e.radius);
        if (trackAction && this.autoFollow) this.focus(e.x, e.y);
        break;
      case 'damage':
        this.floater(
          e.x, e.y, e.z + 0.35,
          e.shielded ? `🛡️ -${e.amount}` : `-${e.amount}`,
          e.shielded ? '#44eeff' : (e.amount >= 40 ? '#ff5544' : '#ffcc66'),
          e.amount >= 40 ? 1.3 : 1
        );
        break;
      case 'death': {
        if (e.cls === 'hostage') { this.fx.explosion(e.x, e.y, 0.4, 0.6); this.floater(e.x, e.y, 1.3, 'HOSTAGE LOST', '#ff7a1a', 1.1); break; }
        const v = this.robotViews.get(e.id);
        this.fx.robotDeath(e.x, e.y, CLASSES[e.cls].height, sim.teams[e.team].color, e.cls);
        this.floater(e.x, e.y, 1.9, 'DESTROYED', sim.teams[e.team].css, 1.3);
        if (v) this.makeWreck(v);
        if (trackAction && this.autoFollow) this.focus(e.x, e.y);
        break;
      }
      case 'crateHit': {
        const v = this.crateViews.get(e.tx + ',' + e.ty);
        if (v && v.m && v.m.material && !Array.isArray(v.m.material)) {
          if (!v.m.userData.uniqueMat) {
            v.m.material = v.m.material.clone();
            v.m.userData.uniqueMat = true;
          }
          v.m.material.color.setScalar(0.45 + 0.55 * Math.max(0, e.hp));
        }
        break;
      }
      case 'crateDestroyed': {
        const v = this.crateViews.get(e.tx + ',' + e.ty);
        if (v) { this.mapGroup.remove(v.g); this.crateViews.delete(e.tx + ',' + e.ty); }
        this.fx.crateBurst(e.tx, e.ty);
        break;
      }
      case 'treasure': this.fx.pickup(e.x, e.y, [0.4, 1, 0.85]); this.audio.ui('score'); this.floater(e.x, e.y, 1, '+1 CORE', sim.teams[e.team].css, 1.2); break;
      case 'hostage': if (e.what === 'rescued') { this.fx.pickup(e.x, e.y, [1, 0.6, 0.2]); this.audio.ui('score'); this.floater(e.x, e.y, 1.3, 'RESCUED +1', sim.teams[e.team].css, 1.3); } else this.audio.ui('ok'); break;
      case 'flag': {
        if (e.what === 'capture') this.audio.ui('score'); else this.audio.ui('ok');
        const f = sim.flags.find(q => q.team === e.team);
        const label = { grab: 'FLAG TAKEN', drop: 'FLAG DROPPED', return: 'FLAG RETURNED', capture: 'CAPTURED!' }[e.what];
        if (f) { this.floater(f.x, f.y, 2.2, label, sim.teams[e.by ?? e.team].css, 1.3); if (e.what === 'capture') this.fx.pickup(f.x, f.y, [1, 1, 0.6]); }
        break;
      }
      case 'stance': this.audio.servo(sim.entity(e.id).x, sim.entity(e.id).y); break;
      case 'laugh': {
        this.audio.robotLaugh(e.x, e.y);
        this.floater(e.x, e.y, 2.3, 'HA-HA-HA!', sim.teams[e.team]?.css || '#fff', 1.4);
        const v = this.robotViews.get(e.id);
        if (v) v.laughT = 0.6;
        break;
      }
      case 'healthKitSpawn': {
        this.fx.pickup(e.x, e.y, [0.3, 1.0, 0.4]);
        break;
      }
      case 'healthKitPickup': {
        this.audio.heal(e.x, e.y);
        this.fx.pickup(e.x, e.y, [0.2, 1.0, 0.5]);
        this.floater(e.x, e.y, 2.0, '+100% HP & AMMO', '#44ff88', 1.3);
        break;
      }
      case 'carePackageDrop': {
        this.audio.airplaneFlyby(false);
        this.spawnAirplane({ kind: 'cargo', x: e.x, y: e.y, angle: e.angle || 0 });
        this.floater(e.x, e.y, 2.6, 'CARE PACKAGE INBOUND', '#ffdd44', 1.3);
        break;
      }
      case 'carePackageLanded': {
        this.fx.impact([e.x, e.y, 0], 'dirt', 0);
        break;
      }
      case 'carePackagePickup': {
        this.audio.ui('score');
        this.fx.pickup(e.x, e.y, [1.0, 0.85, 0.2]);
        this.floater(e.x, e.y, 2.2, 'CARE PACKAGE SECURED!', sim.teams[e.team]?.css || '#ffd700', 1.3);
        break;
      }
      case 'unitDeployed': {
        const r = sim.entity(e.id);
        if (r) this.ensureRobotView(r);
        if (e.cls === 'robohound') {
          this.audio.houndBark(e.x, e.y);
          this.fx.pickup(e.x, e.y, [1.0, 0.55, 0.2]);
          this.floater(e.x, e.y, 1.8, 'ROBOHOUND DEPLOYED!', sim.teams[e.team]?.css || '#ff9944', 1.25);
        } else if (e.cls === 'electrobot') {
          this.audio.servo(e.x, e.y);
          this.fx.pickup(e.x, e.y, [0.2, 0.88, 1.0]);
          this.floater(e.x, e.y, 1.8, 'ELECTROBOT CAMOUFLAGED!', sim.teams[e.team]?.css || '#33ddff', 1.25);
        }
        break;
      }
      case 'houndBark': {
        this.audio.houndBark(e.x, e.y);
        break;
      }
      case 'electroReveal': {
        const v = this.robotViews.get(e.id);
        if (v) { v.rig.revealed = true; poseRobot(v.rig, 0, false); }
        this.fx.pickup(e.x, e.y, [0.25, 0.9, 1.0]);
        this.floater(e.x, e.y, 2.1, '⚡ ELECTROBOT AMBUSH!', '#33eeff', 1.35);
        break;
      }
      case 'electroZap': {
        const v = this.robotViews.get(e.id);
        if (v) {
          v.rig.revealed = true;
          v.rig.anim.recoil = 1.0;
        }
        this.audio.teslaZap(e.from[0], e.from[1]);
        this.fx.lightningBolt(e.from, e.to, e.arcOver);
        if (trackAction && this.autoFollow) this.focus((e.from[0] + e.to[0]) * 0.5, (e.from[1] + e.to[1]) * 0.5);
        break;
      }
      case 'airStrikeStart': {
        this.audio.airplaneFlyby(true);
        this.spawnAirplane({ kind: 'jet', x: e.x, y: e.y, angle: e.angle || 0, speed: 28.0 });
        this.floater(e.x, e.y, 3.0, 'AIR STRIKE INBOUND!', sim.teams[e.team]?.css || '#ff4444', 1.5);
        break;
      }
      case 'stormCollapse': {
        this.audio.stormCrumble();
        const mid = sim.map.w / 2;
        this.floater(mid, mid, 3.2, 'SECTOR COLLAPSED!', '#ff3333', 1.8);
        this.updateStormVisuals(false);
        if (this.fx) this.fx.shake = 1.0;
        break;
      }
      case 'pitFall': {
        this.audio.robotScream(e.x, e.y, e.cls);
        this.floater(e.x, e.y, 0.5, 'IMPALED IN SPIKE PIT!', '#ff2222', 1.4);
        const v = this.robotViews.get(e.id);
        if (v) { v.root.position.y = -12; v.root.visible = false; }
        break;
      }
    }
  }

  floater(x, y, z, text, color, scale = 1) {
    if (this.mrMode || !this.hud) return;
    const el = document.createElement('div');
    el.className = 'floater'; el.textContent = text; el.style.color = color; el.style.fontSize = (15 * scale) + 'px';
    this.hud.appendChild(el);
    this.floaters.push({ el, p: v3(x, y, z), t: 0 });
  }

  // -------------------------------------------------------------------------
  // Planning visuals (Paths, Fire Lines, Overwatch Cones, Range Rings, Previews)
  // Rendered with elevated Y and explicit renderOrder > fogMesh so indicators are always visible above the ground layer!
  clearPlan() {
    for (const o of this.overlay.children) { o.traverse(c => { if (c.geometry && !c.userData.shared) c.geometry.dispose(); }); }
    this.overlay.clear();
  }

  clearTargeting() {
    for (const o of this.targetGroup.children) { o.traverse(c => { if (c.geometry && !c.userData.shared) c.geometry.dispose(); }); }
    this.targetGroup.clear();
  }

  clearScrub() {
    for (const o of this.scrubGroup.children) { o.traverse(c => { if (c.geometry && !c.userData.shared) c.geometry.dispose(); }); }
    this.scrubGroup.clear();
  }

  createPathRibbon(pts2d, coreColor, borderColor = 0x03060c, width = 0.16, y = 0.092, opacity = 0.95, showChevrons = true) {
    if (!pts2d || pts2d.length < 2) return new THREE.Group();

    const cBorder = new THREE.Color(borderColor);
    const cCore = new THREE.Color(coreColor);
    const cChev = new THREE.Color(0xfff59d);

    const positions = [];
    const colors = [];

    const pushV = (vx, vy, vz, cr, cg, cb) => {
      positions.push(vx, vy, vz);
      colors.push(cr, cg, cb);
    };

    const pushQuad = (p0, p1, p2, p3, cr, cg, cb) => {
      pushV(p0[0], p0[1], p0[2], cr, cg, cb);
      pushV(p1[0], p1[1], p1[2], cr, cg, cb);
      pushV(p2[0], p2[1], p2[2], cr, cg, cb);

      pushV(p0[0], p0[1], p0[2], cr, cg, cb);
      pushV(p2[0], p2[1], p2[2], cr, cg, cb);
      pushV(p3[0], p3[1], p3[2], cr, cg, cb);
    };

    // 1. Border quads at y
    for (let i = 0; i < pts2d.length - 1; i++) {
      const [x0, y0] = pts2d[i];
      const [x1, y1] = pts2d[i + 1];
      const dx = x1 - x0, dy = y1 - y0;
      const len = Math.hypot(dx, dy);
      if (len < 1e-3) continue;
      const ux = dx / len, uy = dy / len;
      const nx = -uy, ny = ux;
      const mx = (x0 + x1) * 0.5, my = (y0 + y1) * 0.5;

      const hl = (len + width * 0.85) * 0.5;
      const hw = (width * 1.9) * 0.5;

      const c0 = [mx - ux * hl - nx * hw, y, my - uy * hl - ny * hw];
      const c1 = [mx + ux * hl - nx * hw, y, my + uy * hl - ny * hw];
      const c2 = [mx + ux * hl + nx * hw, y, my + uy * hl + ny * hw];
      const c3 = [mx - ux * hl + nx * hw, y, my - uy * hl - ny * hw];

      pushQuad(c0, c1, c2, c3, cBorder.r, cBorder.g, cBorder.b);
    }

    // 2. Core quads at y + 0.002
    for (let i = 0; i < pts2d.length - 1; i++) {
      const [x0, y0] = pts2d[i];
      const [x1, y1] = pts2d[i + 1];
      const dx = x1 - x0, dy = y1 - y0;
      const len = Math.hypot(dx, dy);
      if (len < 1e-3) continue;
      const ux = dx / len, uy = dy / len;
      const nx = -uy, ny = ux;
      const mx = (x0 + x1) * 0.5, my = (y0 + y1) * 0.5;

      const hl = (len + width * 0.35) * 0.5;
      const hw = width * 0.5;
      const yCore = y + 0.002;

      const c0 = [mx - ux * hl - nx * hw, yCore, my - uy * hl - ny * hw];
      const c1 = [mx + ux * hl - nx * hw, yCore, my + uy * hl - ny * hw];
      const c2 = [mx + ux * hl + nx * hw, yCore, my + uy * hl + ny * hw];
      const c3 = [mx - ux * hl + nx * hw, yCore, my - uy * hl - ny * hw];

      pushQuad(c0, c1, c2, c3, cCore.r, cCore.g, cCore.b);
    }

    // 3. Chevron triangles at y + 0.004
    if (showChevrons) {
      for (let i = 0; i < pts2d.length - 1; i++) {
        const [x0, y0] = pts2d[i];
        const [x1, y1] = pts2d[i + 1];
        const dx = x1 - x0, dy = y1 - y0;
        const len = Math.hypot(dx, dy);
        if (len < 0.7 || (i % 2 !== 0)) continue;
        const ux = dx / len, uy = dy / len;
        const nx = -uy, ny = ux;
        const cx = x0 + dx * 0.55, cy = y0 + dy * 0.55;
        const r = width * 0.36;
        const yChev = y + 0.004;

        const t0 = [cx + ux * r, yChev, cy + uy * r];
        const t1 = [cx - ux * (r * 0.5) + nx * (r * 0.866), yChev, cy - uy * (r * 0.5) + ny * (r * 0.866)];
        const t2 = [cx - ux * (r * 0.5) - nx * (r * 0.866), yChev, cy - uy * (r * 0.5) - ny * (r * 0.866)];

        pushV(t0[0], t0[1], t0[2], cChev.r, cChev.g, cChev.b);
        pushV(t1[0], t1[1], t1[2], cChev.r, cChev.g, cChev.b);
        pushV(t2[0], t2[1], t2[2], cChev.r, cChev.g, cChev.b);
      }
    }

    if (positions.length === 0) return new THREE.Group();

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(positions), 3));
    geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(colors), 3));

    const mat = _getRibbonMat(opacity);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.renderOrder = 6;
    mesh.userData.sharedMat = true;
    return mesh;
  }

  drawPlans(robots, sim, selectedId, turnTime, pendingAirStrike = null) {
    this.clearPlan();
    for (const r of robots) {
      if (!r.alive) continue;
      if (r.cls === 'electrobot') {
        // Show expanded electric range indicator on friendly ElectroBots during planning
        const span = ELECTROBOT_RANGE * 2;
        const box = new THREE.LineSegments(
          new THREE.EdgesGeometry(new THREE.PlaneGeometry(span, span)),
          _getLineMat(0x33ddff, 0.65)
        );
        box.rotation.x = -Math.PI / 2;
        box.position.set(r.x, 0.08, r.y);
        box.renderOrder = 5;
        this.overlay.add(box);
        continue;
      }
      if (r.autonomous) continue;
      const team = sim.teams[r.team];
      const selected = r.id === selectedId;
      const tl = projectTimeline(r, r.orders, turnTime);
      let st = { x: r.x, y: r.y };
      const op = selected ? 1 : 0.78;

      for (const s of tl.segs) {
        const o = s.order;
        if (o.type === 'move') {
          const budget = Math.max(0, turnTime - s.start);
          const split = splitMovePathByTime(r, s.from, o.path, budget);
          const activeCore = 0xffe600;
          const grayCore = 0x6b727d;
          if (split.yellowPts.length >= 2) {
            const yellowRibbon = this.createPathRibbon(split.yellowPts, activeCore, 0x050810, selected ? 0.17 : 0.12, 0.094, op, true);
            this.overlay.add(yellowRibbon);
          }
          if (split.grayPts.length >= 2) {
            const grayRibbon = this.createPathRibbon(split.grayPts, grayCore, 0x161a20, selected ? 0.15 : 0.11, 0.090, op * 0.92, false);
            this.overlay.add(grayRibbon);
          }
          if (o.path.length > 0) {
            const lastIdx = o.path.length - 1;
            const p = o.path[lastIdx];
            const timedOut = split.waypointTimedOut[lastIdx];
            const rBorder = selected ? 0.18 : 0.14;
            const dotBorder = new THREE.Mesh(
              _sharedCircleGeo,
              getWaypointMaterial(0x050810, op * 0.95)
            );
            dotBorder.userData.shared = true;
            dotBorder.scale.set(rBorder, rBorder, 1);
            dotBorder.rotation.x = -Math.PI / 2;
            dotBorder.position.set(p.x + 0.5, 0.095, p.y + 0.5);
            dotBorder.renderOrder = 5;
            this.overlay.add(dotBorder);

            const rDot = selected ? 0.12 : 0.09;
            const dot = new THREE.Mesh(
              _sharedCircleGeo,
              getWaypointMaterial(timedOut ? grayCore : activeCore, op * 0.98)
            );
            dot.userData.shared = true;
            dot.scale.set(rDot, rDot, 1);
            dot.rotation.x = -Math.PI / 2;
            dot.position.set(p.x + 0.5, 0.099, p.y + 0.5);
            dot.renderOrder = 6;
            this.overlay.add(dot);
          }
          if (split.cutoffPoint && s.start < turnTime) {
            const ps = split.cutoffPoint;
            const stopRing = new THREE.Mesh(
              new THREE.RingGeometry(0.18, 0.28, 16),
              new THREE.MeshBasicMaterial({ color: 0xffe600, depthWrite: false, side: THREE.DoubleSide })
            );
            stopRing.rotation.x = -Math.PI / 2;
            stopRing.position.set(ps.x, 0.102, ps.y);
            stopRing.renderOrder = 6;
            this.overlay.add(stopRing);

            const x = new THREE.Mesh(
              new THREE.RingGeometry(0.10, 0.18, 4),
              new THREE.MeshBasicMaterial({ color: 0xff4444, depthWrite: false, side: THREE.DoubleSide })
            );
            x.rotation.x = -Math.PI / 2; x.rotation.z = Math.PI / 4; x.position.set(ps.x, 0.105, ps.y);
            x.renderOrder = 6;
            this.overlay.add(x);
          }
        } else if (o.type === 'fire') {
          const w = WEAPONS[CLASSES[r.cls].weapon];
          const mz = s.from.stance === 'crouch' ? CLASSES[r.cls].height * 0.6 : CLASSES[r.cls].height * 0.72;
          if (w.kind === 'grenade') {
            const arc = checkGrenadeArc(sim.map, s.from.x, s.from.y, muzzleZ(r), o.tx, o.ty);
            const pts = arc.points.map(p => v3(p[0], p[1], Math.max(0.10, p[2])));
            const arcLine = new THREE.Line(
              new THREE.BufferGeometry().setFromPoints(pts),
              new THREE.LineDashedMaterial({ color: 0xffaa33, dashSize: 0.18, gapSize: 0.1, transparent: true, opacity: op, depthWrite: false })
            );
            arcLine.computeLineDistances();
            arcLine.renderOrder = 5;
            this.overlay.add(arcLine);

            const rOuter = w.radius || 0.42;
            const rInner = w.radius ? w.radius * 0.92 : 0.30;
            const reticle = new THREE.Mesh(
              new THREE.RingGeometry(rInner, rOuter, 24),
              new THREE.MeshBasicMaterial({ color: 0xff3333, transparent: true, opacity: op * (w.radius ? 0.72 : 0.95), depthWrite: false, side: THREE.DoubleSide })
            );
            reticle.rotation.x = -Math.PI / 2;
            reticle.position.set(o.tx, 0.095, o.ty);
            reticle.renderOrder = 5;
            this.overlay.add(reticle);

            const fillDisc = new THREE.Mesh(
              new THREE.CircleGeometry(rInner, 24),
              new THREE.MeshBasicMaterial({ color: 0xff3333, transparent: true, opacity: op * 0.22, depthWrite: false, side: THREE.DoubleSide })
            );
            fillDisc.rotation.x = -Math.PI / 2;
            fillDisc.position.set(o.tx, 0.09, o.ty);
            fillDisc.renderOrder = 5;
            this.overlay.add(fillDisc);
          } else {
            const ang = Math.atan2(o.ty - s.from.y, o.tx - s.from.x);
            this._addFireCone(this.overlay, s.from.x, s.from.y, mz, ang, w, s.from.stance, selected ? 0.85 : 0.45, 5);
          }
        } else if (o.type === 'overwatch') {
          const w = WEAPONS[CLASSES[r.cls].weapon];
          const R = Math.min(w.range * 1.2, SIGHT_RANGE);
          const g = new THREE.CircleGeometry(R, 20, -0.75, 1.5);
          const m = new THREE.Mesh(
            g,
            new THREE.MeshBasicMaterial({ color: 0xffcc00, transparent: true, opacity: selected ? 0.30 : 0.16, depthWrite: false, side: THREE.DoubleSide })
          );
          m.rotation.z = -o.angle; m.rotation.x = -Math.PI / 2; m.scale.y = -1;
          m.position.set(s.from.x, 0.085, s.from.y);
          m.renderOrder = 5;
          this.overlay.add(m);

          // Crisp Watch cone outline (two side rays + arc) so Watch mode is clearly visible on all maps
          const edgePts = [v3(s.from.x, s.from.y, 0.095)];
          for (let i = 0; i <= 16; i++) {
            const a = o.angle - 0.75 + (1.5 * i) / 16;
            edgePts.push(v3(s.from.x + Math.cos(a) * R, s.from.y + Math.sin(a) * R, 0.095));
          }
          edgePts.push(v3(s.from.x, s.from.y, 0.095));
          const coneBorder = new THREE.Line(
            new THREE.BufferGeometry().setFromPoints(edgePts),
            new THREE.LineDashedMaterial({ color: 0xffe044, dashSize: 0.25, gapSize: 0.12, transparent: true, opacity: selected ? 0.92 : 0.55, depthWrite: false })
          );
          coneBorder.computeLineDistances();
          coneBorder.renderOrder = 5;
          this.overlay.add(coneBorder);
        }
        st = s.to;
      }

      if (!this.mrMode && r.orders.length && (tl.endState.x !== r.x || tl.endState.y !== r.y || tl.endState.stance !== r.stance)) {
        const ghost = createRobotModel(r.cls, team.color, { ghost: true });
        ghost.anim.crouch = tl.endState.stance === 'crouch' ? 1 : 0; poseRobot(ghost, 0, false);
        ghost.root.position.set(tl.endState.x, 0, tl.endState.y);
        ghost.body.rotation.y = -tl.endState.heading;
        this.overlay.add(ghost.root);
      }
    }

    const strikes = Array.isArray(pendingAirStrike)
      ? pendingAirStrike
      : (pendingAirStrike ? [pendingAirStrike] : []);
    for (const strike of strikes) {
      const asRing = new THREE.Mesh(
        new THREE.RingGeometry(AIRSTRIKE_RADIUS - 0.22, AIRSTRIKE_RADIUS, 28),
        new THREE.MeshBasicMaterial({ color: 0xff3333, transparent: true, opacity: 0.88, depthWrite: false, side: THREE.DoubleSide })
      );
      asRing.rotation.x = -Math.PI / 2;
      asRing.position.set(strike.x, 0.10, strike.y);
      asRing.renderOrder = 5;
      this.overlay.add(asRing);

      const asZone = new THREE.Mesh(
        new THREE.CircleGeometry(AIRSTRIKE_RADIUS, 28),
        new THREE.MeshBasicMaterial({ color: 0xff2222, transparent: true, opacity: 0.24, depthWrite: false, side: THREE.DoubleSide })
      );
      asZone.rotation.x = -Math.PI / 2;
      asZone.position.set(strike.x, 0.095, strike.y);
      asZone.renderOrder = 5;
      this.overlay.add(asZone);

      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const line = new THREE.Line(
          new THREE.BufferGeometry().setFromPoints([
            v3(strike.x + dx * 0.4, strike.y + dy * 0.4, 0.11),
            v3(strike.x + dx * (AIRSTRIKE_RADIUS + 0.8), strike.y + dy * (AIRSTRIKE_RADIUS + 0.8), 0.11)
          ]),
          new THREE.LineBasicMaterial({ color: 0xff4444, transparent: true, opacity: 0.92, depthWrite: false })
        );
        line.renderOrder = 5;
        this.overlay.add(line);
      }
    }
  }

  drawTimeScrub(robots, sim, time) {
    this.clearScrub();
    if (time == null) return;
    for (const r of robots) {
      if (!r.alive || r.autonomous) continue;
      const tl = projectTimeline(r, r.orders, sim.turnTime);
      const st = stateAtTime(r, tl.segs, time);
      if (!st) continue;
      const col = sim.teams[r.team].color;
      const ghost = createRobotModel(r.cls, col, { ghost: true });
      ghost.anim.crouch = st.stance === 'crouch' ? 1 : 0;
      poseRobot(ghost, 0, true);
      ghost.root.position.set(st.x, 0, st.y);
      ghost.body.rotation.y = -st.heading;
      const marker = new THREE.Mesh(
        new THREE.RingGeometry(0.36, 0.46, 28),
        new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.85, depthWrite: false })
      );
      marker.rotation.x = -Math.PI / 2; marker.position.y = 0.08;
      marker.renderOrder = 6;
      ghost.root.add(marker);
      this.scrubGroup.add(ghost.root);
    }
  }

  _addFireCone(parentGroup, sx, sy, mz, ang, w, stance, opacityScale = 1.0, renderOrder = 6) {
    if (!this.sim) return { hitDist: w.range, maxR: w.range };
    const maxR = w.kind === 'bullet' ? w.range * 1.6 : w.range;
    const spreadDeg = (w.spread || 1.2) * (stance === 'crouch' ? 0.65 : 1.0);
    const halfAngle = THREE.MathUtils.clamp((spreadDeg * 1.9) * Math.PI / 180, 0.045, 0.20);
    const steps = 10;
    const yFill = 0.095;
    const yLine = 0.11;

    const rimPts = [];
    for (let i = 0; i <= steps; i++) {
      const a = ang - halfAngle + (2 * halfAngle * i) / steps;
      const ex = sx + Math.cos(a) * maxR;
      const ey = sy + Math.sin(a) * maxR;
      const blk = this.sim.map.rayBlock(sx, sy, mz, ex, ey, mz, 0.05);
      const dist = blk ? blk.t * maxR : maxR;
      rimPts.push([sx + Math.cos(a) * dist, sy + Math.sin(a) * dist, dist]);
    }

    // Triangle fan geometry for raycast-clipped green cone fill
    const verts = new Float32Array(steps * 9);
    for (let i = 0; i < steps; i++) {
      const p0 = rimPts[i];
      const p1 = rimPts[i + 1];
      const off = i * 9;
      verts[off + 0] = sx;    verts[off + 1] = yFill; verts[off + 2] = sy;
      verts[off + 3] = p0[0]; verts[off + 4] = yFill; verts[off + 5] = p0[1];
      verts[off + 6] = p1[0]; verts[off + 7] = yFill; verts[off + 8] = p1[1];
    }
    const fanGeo = new THREE.BufferGeometry();
    fanGeo.setAttribute('position', new THREE.BufferAttribute(verts, 3));
    const fanMesh = new THREE.Mesh(
      fanGeo,
      new THREE.MeshBasicMaterial({
        color: 0x2dff7a,
        transparent: true,
        opacity: 0.34 * opacityScale,
        depthWrite: false,
        side: THREE.DoubleSide,
      })
    );
    fanMesh.renderOrder = renderOrder;
    parentGroup.add(fanMesh);

    // Crisp dashed green cone border
    const edgePts = [v3(sx, sy, yLine)];
    for (const p of rimPts) edgePts.push(v3(p[0], p[1], yLine));
    edgePts.push(v3(sx, sy, yLine));
    const border = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints(edgePts),
      new THREE.LineDashedMaterial({
        color: 0x5cff9a,
        dashSize: 0.25,
        gapSize: 0.12,
        transparent: true,
        opacity: 0.95 * opacityScale,
        depthWrite: false,
      })
    );
    border.computeLineDistances();
    border.renderOrder = renderOrder;
    parentGroup.add(border);

    // Center line along exact aim direction up to first blocker/max range
    const cEx = sx + Math.cos(ang) * maxR;
    const cEy = sy + Math.sin(ang) * maxR;
    const cBlk = this.sim.map.rayBlock(sx, sy, mz, cEx, cEy, mz, 0.05);
    const hitDist = cBlk ? cBlk.t * maxR : maxR;
    const centerLine = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints([
        v3(sx, sy, yLine + 0.005),
        v3(sx + Math.cos(ang) * hitDist, sy + Math.sin(ang) * hitDist, yLine + 0.005),
      ]),
      new THREE.LineBasicMaterial({
        color: 0xaaffcc,
        transparent: true,
        opacity: 0.70 * opacityScale,
        depthWrite: false,
      })
    );
    centerLine.renderOrder = renderOrder;
    parentGroup.add(centerLine);

    return { hitDist, maxR, halfAngle };
  }

  drawTargetingPreview(r, st, tx, ty, targetEnt, tool) {
    this.clearTargeting();
    if (!r || !this.sim) return null;
    const w = WEAPONS[CLASSES[r.cls].weapon];
    const mz = st.stance === 'crouch' ? CLASSES[r.cls].height * 0.6 : CLASSES[r.cls].height * 0.72;
    const tz = targetEnt ? centerZ(targetEnt) : 0.55;
    const d = Math.hypot(tx - st.x, ty - st.y);
    const inRange = d <= w.range;

    if (tool === 'overwatch') {
      const ang = Math.atan2(ty - st.y, tx - st.x);
      const R = Math.min(w.range * 1.2, SIGHT_RANGE);
      const g = new THREE.CircleGeometry(R, 20, -0.75, 1.5);
      const cone = new THREE.Mesh(
        g,
        new THREE.MeshBasicMaterial({ color: 0xffcc00, transparent: true, opacity: 0.32, depthWrite: false, side: THREE.DoubleSide })
      );
      cone.rotation.z = -ang; cone.rotation.x = -Math.PI / 2; cone.scale.y = -1;
      cone.position.set(st.x, 0.095, st.y);
      cone.renderOrder = 6;
      this.targetGroup.add(cone);

      const edgePts = [v3(st.x, st.y, 0.11)];
      for (let i = 0; i <= 16; i++) {
        const a = ang - 0.75 + (1.5 * i) / 16;
        edgePts.push(v3(st.x + Math.cos(a) * R, st.y + Math.sin(a) * R, 0.11));
      }
      edgePts.push(v3(st.x, st.y, 0.11));
      const line = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints(edgePts),
        new THREE.LineDashedMaterial({ color: 0xffe455, dashSize: 0.25, gapSize: 0.12, transparent: true, opacity: 0.95, depthWrite: false })
      );
      line.computeLineDistances();
      line.renderOrder = 6;
      this.targetGroup.add(line);
      return { clear: true, dist: d, range: R };
    }

    if (w.kind === 'grenade') {
      const arc = checkGrenadeArc(this.sim.map, st.x, st.y, mz, tx, ty);
      const pts = arc.points.map(p => v3(p[0], p[1], Math.max(0.10, p[2])));
      const col = (!arc.blocked && inRange) ? 0xffb547 : 0xff4444;
      const line = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints(pts),
        new THREE.LineDashedMaterial({ color: col, dashSize: 0.18, gapSize: 0.1, transparent: true, opacity: 0.98, depthWrite: false })
      );
      line.computeLineDistances();
      line.renderOrder = 6;
      this.targetGroup.add(line);
      const [hx, hy, hz] = arc.hitPoint;
      const blast = new THREE.Mesh(
        new THREE.RingGeometry(w.radius * 0.91, w.radius, 24),
        new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.85, depthWrite: false, side: THREE.DoubleSide })
      );
      blast.rotation.x = -Math.PI / 2; blast.position.set(hx, Math.max(0.10, hz), hy);
      blast.renderOrder = 6;
      this.targetGroup.add(blast);

      const blastFill = new THREE.Mesh(
        new THREE.CircleGeometry(w.radius * 0.91, 24),
        new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.22, depthWrite: false, side: THREE.DoubleSide })
      );
      blastFill.rotation.x = -Math.PI / 2; blastFill.position.set(hx, Math.max(0.095, hz), hy);
      blastFill.renderOrder = 6;
      this.targetGroup.add(blastFill);
      return {
        clear: !arc.blocked,
        blocker: arc.blocked ? (arc.blockerTile === TILE.WALL ? 'wall' : 'crate') : null,
        dist: d,
        range: w.range,
        inRange,
      };
    }

    const ang = Math.atan2(ty - st.y, tx - st.x);
    const coneInfo = this._addFireCone(this.targetGroup, st.x, st.y, mz, ang, w, st.stance, 1.0, 6);
    return {
      clear: true,
      blocker: null,
      dist: coneInfo.hitDist,
      range: coneInfo.maxR,
      inRange: true,
      angle: ang,
    };
  }

  drawAirStrikePreview(x, y, radius = AIRSTRIKE_RADIUS) {
    this.clearTargeting();
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(radius - 0.2, radius, 28),
      new THREE.MeshBasicMaterial({ color: 0xff2222, transparent: true, opacity: 0.92, depthWrite: false, side: THREE.DoubleSide })
    );
    ring.rotation.x = -Math.PI / 2;
    ring.position.set(x, 0.10, y);
    ring.renderOrder = 6;
    this.targetGroup.add(ring);

    const fill = new THREE.Mesh(
      new THREE.CircleGeometry(radius, 28),
      new THREE.MeshBasicMaterial({ color: 0xff2222, transparent: true, opacity: 0.24, depthWrite: false, side: THREE.DoubleSide })
    );
    fill.rotation.x = -Math.PI / 2;
    fill.position.set(x, 0.095, y);
    fill.renderOrder = 6;
    this.targetGroup.add(fill);

    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const line = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints([
          v3(x + dx * 0.3, y + dy * 0.3, 0.11),
          v3(x + dx * (radius + 0.6), y + dy * (radius + 0.6), 0.11)
        ]),
        new THREE.LineBasicMaterial({ color: 0xff5555, transparent: true, opacity: 0.95, depthWrite: false })
      );
      line.renderOrder = 6;
      this.targetGroup.add(line);
    }
  }

  drawDeployPreview(kind, tx, ty, valid) {
    this.clearTargeting();
    const col = valid ? (kind === 'electrobot' ? 0x33ddff : 0x4eff91) : 0xff3333;
    const x = tx + 0.5, y = ty + 0.5;
    const pad = new THREE.Mesh(
      new THREE.PlaneGeometry(0.95, 0.95),
      new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.42, depthWrite: false, side: THREE.DoubleSide })
    );
    pad.rotation.x = -Math.PI / 2;
    pad.position.set(x, 0.095, y);
    pad.renderOrder = 6;
    this.targetGroup.add(pad);

    if (kind === 'electrobot') {
      // Expanded square electric zap range preview (+30% range)
      const span = ELECTROBOT_RANGE * 2;
      const zone = new THREE.Mesh(
        new THREE.PlaneGeometry(span, span),
        new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.18, depthWrite: false, side: THREE.DoubleSide })
      );
      zone.rotation.x = -Math.PI / 2;
      zone.position.set(x, 0.085, y);
      zone.renderOrder = 6;
      this.targetGroup.add(zone);

      const border = new THREE.LineSegments(
        new THREE.EdgesGeometry(new THREE.PlaneGeometry(span, span)),
        new THREE.LineBasicMaterial({ color: col, transparent: true, opacity: 0.92, depthWrite: false })
      );
      border.rotation.x = -Math.PI / 2;
      border.position.set(x, 0.10, y);
      border.renderOrder = 6;
      this.targetGroup.add(border);
    } else {
      const ring = new THREE.Mesh(
        new THREE.RingGeometry(0.45, 0.58, 32),
        new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.92, depthWrite: false, side: THREE.DoubleSide })
      );
      ring.rotation.x = -Math.PI / 2;
      ring.position.set(x, 0.10, y);
      ring.renderOrder = 6;
      this.targetGroup.add(ring);
    }
  }

  updateStormVisuals(isPlanning = false) {
    if (!this.sim || this.sim.mode !== 'storm') {
      if (this._stormWarnMesh) this._stormWarnMesh.visible = false;
      this.stormWarningGroup.clear();
      this._stormWarnMesh = null;
      this._stormWarnCap = 0;
      return;
    }
    const map = this.sim.map;

    // 1. Single-Draw-Call InstancedMesh for Storm danger warning tiles
    if (this.sim.stormWarningTiles && (!this.sim.stormCollapsedThisTurn || isPlanning)) {
      const warnTiles = this.sim.stormWarningTiles.filter(([tx, ty]) => map.get(tx, ty) !== TILE.PIT);
      if (!this._stormWarnMesh || this._stormWarnCap < warnTiles.length) {
        this.stormWarningGroup.clear();
        const cap = Math.max(warnTiles.length, map.w * map.h);
        const geo = new THREE.PlaneGeometry(0.92, 0.92);
        geo.rotateX(-Math.PI / 2);
        const mat = new THREE.MeshBasicMaterial({
          color: 0xff2222,
          transparent: true,
          opacity: 0.44,
          depthWrite: false,
          side: THREE.DoubleSide,
        });
        this._stormWarnMesh = new THREE.InstancedMesh(geo, mat, cap);
        this._stormWarnMesh.frustumCulled = false;
        this._stormWarnMesh.renderOrder = 3;
        this._stormWarnCap = cap;
        this.stormWarningGroup.add(this._stormWarnMesh);
      }
      const dummy = new THREE.Object3D();
      for (let i = 0; i < warnTiles.length; i++) {
        const [tx, ty] = warnTiles[i];
        dummy.position.set(tx + 0.5, 0.048, ty + 0.5);
        dummy.updateMatrix();
        this._stormWarnMesh.setMatrixAt(i, dummy.matrix);
      }
      this._stormWarnMesh.count = warnTiles.length;
      this._stormWarnMesh.instanceMatrix.needsUpdate = true;
      this._stormWarnMesh.visible = warnTiles.length > 0;
    } else if (this._stormWarnMesh) {
      this._stormWarnMesh.visible = false;
    }

    let groundUpdated = false;
    for (let y = 0; y < map.h; y++) {
      for (let x = 0; x < map.w; x++) {
        if (map.get(x, y) === TILE.PIT && !this.pitTiles.has(x + ',' + y)) {
          this.pitTiles.add(x + ',' + y);

          // 1. Cut transparent hole in ground canvas to reveal recessed glowing lava abyss below
          if (this.groundCtx && this.groundPp) {
            const pp = this.groundPp;
            this.groundCtx.clearRect(x * pp, y * pp, pp + 0.8, pp + 0.8);
            groundUpdated = true;
          }

          // 2. Remove any map structures overlapping collapsed tile (x, y)
          for (let i = this.mapGroup.children.length - 1; i >= 0; i--) {
            const child = this.mapGroup.children[i];
            const r = child.userData?.tileRect;
            if (r && x >= r.x0 && x <= r.x1 && y >= r.y0 && y <= r.y1) {
              this.mapGroup.remove(child);
            }
          }

          // Hide collapsed office interior drywall instances
          if (this.officeWallBatches) {
            const idx = this.officeWallBatches.tileToIdx.get(x + ',' + y);
            if (idx !== undefined) {
              const zeroMat = new THREE.Matrix4().makeScale(0, 0, 0);
              this.officeWallBatches.drywall.setMatrixAt(idx, zeroMat);
              this.officeWallBatches.baseboard.setMatrixAt(idx, zeroMat);
              this.officeWallBatches.topCap.setMatrixAt(idx, zeroMat);
              this.officeWallBatches.drywall.instanceMatrix.needsUpdate = true;
              this.officeWallBatches.baseboard.instanceMatrix.needsUpdate = true;
              this.officeWallBatches.topCap.instanceMatrix.needsUpdate = true;
            }
          }

          // Hide collapsed perimeter wall instances
          if (this.perimeterInstanced) {
            const idx = this.perimeterInstanced.tileToIdx.get(x + ',' + y);
            if (idx !== undefined) {
              const zeroMat = new THREE.Matrix4().makeScale(0, 0, 0);
              for (const m of this.perimeterInstanced.meshes) {
                m.setMatrixAt(idx, zeroMat);
                m.instanceMatrix.needsUpdate = true;
              }
            }
          }

          // Hide collapsed office crates
          if (this.officeCrateBatches && this.officeCrateBatches.tileToBatch) {
            const entry = this.officeCrateBatches.tileToBatch.get(x + ',' + y);
            if (entry) {
              const zeroMat = new THREE.Matrix4().makeScale(0, 0, 0);
              const m = this.officeCrateBatches[entry.batchIdx];
              if (m) {
                m.setMatrixAt(entry.instanceIdx, zeroMat);
                m.instanceMatrix.needsUpdate = true;
              }
            }
          }

          // Hide collapsed office props (plants & vending machines)
          if (this.officePropBatches && this.officePropBatches.tileToBatch) {
            const entry = this.officePropBatches.tileToBatch.get(x + ',' + y);
            if (entry) {
              const zeroMat = new THREE.Matrix4().makeScale(0, 0, 0);
              const m = this.officePropBatches[entry.batchIdx];
              if (m) {
                m.setMatrixAt(entry.instanceIdx, zeroMat);
                m.instanceMatrix.needsUpdate = true;
              }
            }
          }

          // Remove any low cover (cars, barriers, crates) on (x, y)
          const cv = this.crateViews.get(x + ',' + y);
          if (cv) {
            this.mapGroup.remove(cv.g);
            this.crateViews.delete(x + ',' + y);
          }

          this.sakuraEmitters = this.sakuraEmitters.filter(s => Math.floor(s.x) !== x || Math.floor(s.y) !== y);
          this.flareEmitters = this.flareEmitters.filter(f => Math.floor(f.x) !== x || Math.floor(f.y) !== y);
        }
      }
    }

    // 3. Single shared glowing molten lava plane beneath all collapsed Storm tiles (1 draw call total!)
    if (this.pitTiles.size > 0 && !this._lavaPlane) {
      const lavaGeo = new THREE.PlaneGeometry(map.w, map.h);
      lavaGeo.rotateX(-Math.PI / 2);
      const lavaMat = new THREE.MeshBasicMaterial({
        map: lavaTexture(Math.max(4, map.w / 6), Math.max(4, map.h / 6)),
      });
      this._lavaPlane = new THREE.Mesh(lavaGeo, lavaMat);
      this._lavaPlane.position.set(map.w * 0.5, -0.52, map.h * 0.5);
      this.pitGroup.add(this._lavaPlane);
    }

    if (groundUpdated && this.groundTex) {
      this.groundTex.needsUpdate = true;
    }
  }

  drawPreview(pointsOrSplit, color = 0xffe600, ok = true) {
    if (this.preview) {
      this.worldRoot.remove(this.preview);
      this.preview.traverse(c => { if (c.geometry && !c.userData.shared) c.geometry.dispose(); });
      this.preview = null;
    }
    if (!pointsOrSplit) return;
    if (Array.isArray(pointsOrSplit)) {
      if (pointsOrSplit.length < 2) return;
      const coreCol = ok ? 0xffe600 : 0xff3333;
      this.preview = this.createPathRibbon(pointsOrSplit, coreCol, 0x03060c, 0.16, 0.11, 0.96, true);
      this.worldRoot.add(this.preview);
      return;
    }
    const { yellowPts = [], grayPts = [], cutoffPoint = null } = pointsOrSplit;
    if (yellowPts.length < 2 && grayPts.length < 2) return;
    const group = new THREE.Group();
    if (yellowPts.length >= 2) {
      group.add(this.createPathRibbon(yellowPts, ok ? 0xffe600 : 0xff3333, 0x050810, 0.16, 0.11, 0.96, true));
    }
    if (grayPts.length >= 2) {
      group.add(this.createPathRibbon(grayPts, 0x6b727d, 0x161a20, 0.15, 0.108, 0.92, false));
    }
    if (cutoffPoint && yellowPts.length >= 2 && grayPts.length >= 2) {
      const stopRing = new THREE.Mesh(
        new THREE.RingGeometry(0.18, 0.28, 24),
        new THREE.MeshBasicMaterial({ color: 0xffe600, depthWrite: false, side: THREE.DoubleSide })
      );
      stopRing.rotation.x = -Math.PI / 2;
      stopRing.position.set(cutoffPoint.x, 0.114, cutoffPoint.y);
      stopRing.renderOrder = 6;
      group.add(stopRing);

      const xMark = new THREE.Mesh(
        new THREE.RingGeometry(0.10, 0.18, 4),
        new THREE.MeshBasicMaterial({ color: 0xff4444, depthWrite: false, side: THREE.DoubleSide })
      );
      xMark.rotation.x = -Math.PI / 2;
      xMark.rotation.z = Math.PI / 4;
      xMark.position.set(cutoffPoint.x, 0.117, cutoffPoint.y);
      xMark.renderOrder = 6;
      group.add(xMark);
    }
    this.preview = group;
    this.worldRoot.add(this.preview);
  }

  setHoverTile(tx, ty, color = 0xffffff) {
    if (!this.hoverMesh) {
      this.hoverMesh = new THREE.Mesh(
        new THREE.PlaneGeometry(0.96, 0.96),
        new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.30, depthWrite: false, side: THREE.DoubleSide })
      );
      this.hoverMesh.rotation.x = -Math.PI / 2;
      this.hoverMesh.renderOrder = 4;
      this.worldRoot.add(this.hoverMesh);
    }
    if (tx == null) { this.hoverMesh.visible = false; this.hoverPoint = null; return; }
    this.hoverMesh.visible = true;
    this.hoverMesh.material.color.setHex(color);
    this.hoverMesh.position.set(tx + 0.5, 0.055, ty + 0.5);
    this.hoverPoint = { x: tx + 0.5, y: ty + 0.5 };
  }


  setSelected(id) {
    this.selectedId = id;
    for (const [rid, v] of this.robotViews) v.sel.visible = rid === id && !v.wreck;
  }

  // -------------------------------------------------------------------------
  pick(clientX, clientY) {
    const rect = this.canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.camera);
    const ray = this.raycaster.ray;
    let robot = null, bestD = Infinity;
    for (const [id, v] of this.robotViews) {
      if (!v.root.visible || v.wreck) continue;
      const c = v.root.position.clone(); c.y = 0.7;
      const d = ray.distanceToPoint(c);
      if (d < 0.55 && d < bestD) { bestD = d; robot = id; }
    }
    const t = ray.origin.y / -ray.direction.y;
    let ground = null;
    if (t > 0) { const p = ray.at(t, new THREE.Vector3()); ground = { x: p.x, y: p.z, tx: Math.floor(p.x), ty: Math.floor(p.z) }; }
    return { robot, ground };
  }

  update(dt) {
    const k = this.keys, c = this.controls;
    const shift = !!(k.ShiftLeft || k.ShiftRight);
    const pan = new THREE.Vector3();
    const fwd = new THREE.Vector3().subVectors(c.target, this.camera.position); fwd.y = 0;
    if (fwd.lengthSq() < 1e-4) fwd.set(0, 0, -1); else fwd.normalize();
    const right = new THREE.Vector3().crossVectors(fwd, new THREE.Vector3(0, 1, 0));

    if (!shift) {
      if (k.KeyW || k.ArrowUp) pan.add(fwd);
      if (k.KeyS || k.ArrowDown) pan.sub(fwd);
      if (k.KeyD || k.ArrowRight) pan.add(right);
      if (k.KeyA || k.ArrowLeft) pan.sub(right);
    }

    // Shift+Left / Shift+Right (or Q / E) rotates the camera around the target
    const rotLeft = k.KeyQ || (shift && k.ArrowLeft);
    const rotRight = k.KeyE || (shift && k.ArrowRight);
    if (rotLeft || rotRight) {
      const ang = (rotLeft ? 1 : -1) * dt * 1.8;
      const off = this.camera.position.clone().sub(c.target);
      off.applyAxisAngle(new THREE.Vector3(0, 1, 0), ang);
      this.camera.position.copy(c.target).add(off);
    }

    // Shift+Up / Shift+Down shifts perspective up and down (down to robot eye level, unless in Top view)
    if (shift && (k.ArrowUp || k.ArrowDown) && this.camMode !== 'topdown') {
      const tiltDir = k.ArrowDown ? 1 : -1;
      const off = this.camera.position.clone().sub(c.target);
      const sph = new THREE.Spherical().setFromVector3(off);
      const minPhi = 0.14;
      const maxPhi = Math.PI * 0.485; // ~87.3° — right at robot eye level!
      sph.phi = Math.max(minPhi, Math.min(maxPhi, sph.phi + tiltDir * dt * 1.15));

      const lowFactor = Math.max(0, Math.min(1, (sph.phi - 0.82) / (maxPhi - 0.82)));
      const wantTargetY = lowFactor * 0.95;
      c.target.y += (wantTargetY - c.target.y) * Math.min(1, dt * 8);

      // When shifting perspective down toward eye level, smoothly center toward the selected robot
      if (tiltDir > 0 && lowFactor > 0.12 && this.selectedId && this.sim) {
        const selR = this.sim.entity(this.selectedId);
        if (selR && selR.alive) {
          c.target.x += (selR.x - c.target.x) * Math.min(1, dt * 3.5);
          c.target.z += (selR.y - c.target.z) * Math.min(1, dt * 3.5);
        }
      }

      // Smoothly bring the camera closer when descending to eye level so you are inside the arena with the robots
      const maxDistForPhi = 48 - lowFactor * 36;
      if (tiltDir > 0 && sph.radius > maxDistForPhi) {
        sph.radius += (maxDistForPhi - sph.radius) * Math.min(1, dt * 4.5);
      } else if (tiltDir < 0 && sph.phi < 1.05 && sph.radius < 38) {
        sph.radius += (42 - sph.radius) * Math.min(1, dt * 3.0);
      }

      off.setFromSpherical(sph);
      this.camera.position.copy(c.target).add(off);
      this.focusTarget = null;
    }

    if (pan.lengthSq()) {
      pan.normalize().multiplyScalar(dt * 15);
      c.target.add(pan);
      this.camera.position.add(pan);
      this.focusTarget = null;
    }
    if (this.focusTarget) {
      const d = this.focusTarget.clone().sub(c.target).multiplyScalar(Math.min(1, dt * 6));
      c.target.add(d); this.camera.position.add(d);
      if (d.lengthSq() < 1e-5) this.focusTarget = null;
    }
    if (this.sim) {
      const W = this.sim.map.w, H = this.sim.map.h;
      const cx = Math.max(1, Math.min(W - 1, c.target.x));
      const cz = Math.max(1, Math.min(H - 1, c.target.z));
      this.camera.position.x += cx - c.target.x;
      this.camera.position.z += cz - c.target.z;
      c.target.x = cx; c.target.z = cz;
    }
    c.update();
    this.updateWallInstances(dt);

    // Animate glowing base portal forcefields
    const now = performance.now() * 0.004;
    for (const pf of this.portalFields) {
      pf.curtain.material.opacity = 0.58 + Math.sin(now + pf.phase) * 0.14;
      pf.coreCurtain.material.opacity = 0.35 + Math.cos(now * 1.5 + pf.phase) * 0.12;
    }

    // Animate theme features (3D rolling ocean waves, whitecaps, flowing Sakura stream ripples, flare stacks, petals)
    for (const ow of this.oceanWaves) {
      const geo = ow.geometry;
      const basePos = geo?.userData?.basePos;
      if (basePos) {
        const pos = geo.attributes.position;
        const arr = pos.array;
        const tWave = now * 0.85;
        for (let i = 0; i < arr.length; i += 3) {
          const bx = basePos[i], bz = basePos[i + 2];
          arr[i + 1] =
            Math.sin(bx * 0.24 + tWave) * 0.26 +
            Math.cos(bz * 0.28 - tWave * 0.8) * 0.22 +
            Math.sin((bx + bz) * 0.18 + tWave * 1.3) * 0.14;
        }
        pos.needsUpdate = true;
        geo.computeVertexNormals();
      } else {
        ow.position.y = -2.0 + Math.sin(now * 0.7) * 0.08;
      }
    }
    for (const fc of this.oceanFoamCrests) {
      if (fc.holeLocal) {
        const cycle = (now * 1.2 + fc.phase) % 1.0;
        const wx = fc.baseX + (cycle - 0.5) * 0.45;
        const wz = fc.baseZ + (cycle - 0.5) * 0.35;
        const waveY = -1.78 + Math.sin(wx * 0.24 + now * 0.85) * 0.18;
        fc.mesh.position.set(wx, waveY, wz);
        fc.mesh.material.opacity = Math.sin(cycle * Math.PI) * 0.82;
      } else {
        const drift = ((now * 1.15 + fc.phase) % 8.0) - 4.0;
        const wx = fc.baseX + drift * 0.75;
        const wz = fc.baseZ + drift * 0.35;
        const waveY = -1.78 + Math.sin(wx * 0.24 + now * 0.85) * 0.22 + Math.cos(wz * 0.28 - now * 0.68) * 0.16;
        fc.mesh.position.set(wx, waveY, wz);
        fc.mesh.material.opacity = Math.max(0.12, Math.sin(((drift + 4.0) / 8.0) * Math.PI) * 0.72);
      }
    }
    for (const sr of this.streamRipples) {
      const cycle = (now * sr.speed + sr.phase) % 1.0;
      sr.mesh.position.z = sr.baseZ - 0.35 + cycle * 0.70;
      sr.mesh.material.opacity = Math.sin(cycle * Math.PI) * 0.75;
    }
    for (const fl of this.flareEmitters) {
      this.fx.flarePlume(fl.x, fl.y, fl.z, fl.intensity || 1.0);
    }
    for (const sk of this.sakuraEmitters) {
      this.fx.sakuraPetal(sk.x, sk.y, sk.z);
    }

    for (let i = this.airplanes.length - 1; i >= 0; i--) {
      const ap = this.airplanes[i];
      ap.age += dt;
      ap.x += ap.vx * dt;
      ap.y += ap.vy * dt;
      ap.group.position.set(ap.x, ap.altitude, ap.y);
      if (ap.age >= ap.maxAge) {
        this.worldRoot.remove(ap.group);
        this.airplanes.splice(i, 1);
      }
    }

    this.audio.listener = { x: c.target.x, y: c.target.z };
    this.fx.update(dt);
    const base = this.camera.position.clone();
    if (this.fx.shake > 0) {
      const s = this.fx.shake * 0.1;
      this.camera.position.add(new THREE.Vector3((Math.random() - 0.5) * s, (Math.random() - 0.5) * s, (Math.random() - 0.5) * s));
    }
    if (this.hoverMesh && this.hoverMesh.visible) this.hoverMesh.material.opacity = 0.18 + Math.sin(performance.now() / 180) * 0.06;
    this.composer.render();
    this.camera.position.copy(base);

    // Floating combat text
    const rect = this.canvas.getBoundingClientRect();
    this.floaters = this.floaters.filter(f => {
      f.t += dt;
      const p = f.p.clone(); p.y += f.t * 0.8;
      p.project(this.camera);
      f.el.style.transform = `translate(${(p.x * 0.5 + 0.5) * rect.width}px, ${(-p.y * 0.5 + 0.5) * rect.height}px) translate(-50%,-50%)`;
      f.el.style.opacity = String(Math.min(1, 2.2 - f.t));
      if (f.t > 2.2 || p.z > 1) { f.el.remove(); return false; }
      return true;
    });
  }

  toScreen(x, y, z) {
    const p = v3(x, y, z).project(this.camera);
    const rect = this.canvas.getBoundingClientRect();
    return { x: (p.x * 0.5 + 0.5) * rect.width, y: (-p.y * 0.5 + 0.5) * rect.height, behind: p.z > 1 };
  }

  setPlanningVisuals(on) {
    this.grid.visible = on;
    this.overlay.visible = on;
    this.targetGroup.visible = on;
    this.scrubGroup.visible = on;
    if (!on) {
      this.drawPreview(null);
      this.clearTargeting();
      this.clearScrub();
      this.setHoverTile(null);
    }
  }

  updateMR(dt, activeCamera = this.camera) {
    // Skip ambient waves/foam/ripples/flares/sakura emitters in MR to keep GPU/CPU locked for smooth 72Hz stereo
    for (let i = this.airplanes.length - 1; i >= 0; i--) {
      const ap = this.airplanes[i];
      ap.age += dt;
      ap.x += ap.vx * dt;
      ap.y += ap.vy * dt;
      ap.group.position.set(ap.x, ap.altitude, ap.y);
      if (ap.age >= ap.maxAge) {
        this.worldRoot.remove(ap.group);
        this.airplanes.splice(i, 1);
      }
    }

    if (this.sim) {
      this.audio.listener = { x: this.sim.map.w * 0.5, y: this.sim.map.h * 0.5 };
    }
    this.fx.update(dt);
    if (this.hoverMesh && this.hoverMesh.visible) {
      this.hoverMesh.material.opacity = 0.18 + Math.sin(performance.now() / 180) * 0.06;
    }

    if (activeCamera) {
      const cam = activeCamera.cameras?.[0] || activeCamera;
      cam.getWorldPosition(_mrCamWorld);
      for (const v of this.robotViews.values()) {
        if (v.hpBarGroup && v.hpBarGroup.visible) {
          v.hpBarGroup.lookAt(_mrCamWorld);
        }
      }
    }
  }
}

