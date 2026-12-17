// Arena generation (40x40 Standard & 56x56 Large tactical grids, 3 distinct themes), pathfinding and line-of-sight utilities.
import { TILE, WALL_H, LOW_H, CRATE_HP, MAP_SIZE, MAP_SIZES } from './config.js';

export const GROUND = {
  GRASS: 0,     // Suburbs: patchy dead grass | Japan: lush spring grass | Oilrig: painted steel deck
  ROAD: 1,      // Suburbs: cracked asphalt   | Japan: flagstone lane    | Oilrig: main grated walkway
  SIDEWALK: 2,  // Suburbs: concrete walk     | Japan: gravel border     | Oilrig: hazard deck plate
  PARKING: 3,   // Suburbs: cracked lot       | Japan: raked zen garden  | Oilrig: helipad / cargo deck
  DIRT: 4,      // Suburbs: mud/dirt alley    | Japan: earthy bank       | Oilrig: oil-stained lower grate
  PLAZA: 5,     // Suburbs: concrete pad      | Japan: shrine courtyard  | Oilrig: central drill floor
  WATER: 6,      // Japan: shallow stream bed (only Scouts can cross without a bridge)
  BRIDGE: 7,     // Japan: wooden footbridge   | Oilrig: reinforced catwalk bridge
  OCEAN_HOLE: 8, // Oilrig: open hole in the steel deck revealing the ocean below (impassable)
};

export const CRATE_KIND = {
  CRATE: 0,     // Suburbs: dumpster/pallet   | Japan: sake barrels/crate | Oilrig: cargo container/drums
  CAR: 1,       // Suburbs: rusted junk car   | Japan: cart/stone lantern | Oilrig: deck forklift/winch
  BARRIER: 2,   // Suburbs: tires/jersey wall | Japan: bamboo/stone fence | Oilrig: blast shield bulkhead
};

export const THEME_LIST = ['suburbs', 'japan', 'oilrig', 'office'];

export function mulberry32(seed) {
  let a = seed >>> 0;
  const fn = () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  fn.getState = () => a;
  fn.setState = (s) => { a = s; };
  return fn;
}

export class GameMap {
  constructor(w, h, theme = 'suburbs') {
    this.w = w; this.h = h;
    this.theme = theme;
    this.grid = new Uint8Array(w * h);
    this.crateHp = new Float32Array(w * h);
    this.variant = new Uint8Array(w * h);     // cosmetic variation per tile
    this.ground = new Uint8Array(w * h);      // GROUND.* terrain surface type
    this.crateKind = new Uint8Array(w * h);   // CRATE_KIND.* for low-cover visuals
    this.crateRot = new Uint8Array(w * h);    // 0: E-W, 1: N-S
    this.buildings = [];                      // [{kind, x, y, w, h, rot, style, ...}]
    this.bases = [];                          // [{team, x0,y0,x1,y1, cx,cy, flagX,flagY, side}]
    this.spawns = [];                         // per team: array of tiles
    this.compound = null;                     // hostage compound rect
  }
  idx(x, y) { return y * this.w + x; }
  inBounds(x, y) { return x >= 0 && y >= 0 && x < this.w && y < this.h; }
  get(x, y) { return this.inBounds(x, y) ? this.grid[y * this.w + x] : TILE.WALL; }
  set(x, y, v) {
    if (!this.inBounds(x, y)) return;
    const i = this.idx(x, y);
    this.grid[i] = v;
    this.crateHp[i] = v === TILE.CRATE ? CRATE_HP : 0;
  }
  setGround(x, y, g) {
    if (!this.inBounds(x, y)) return;
    this.ground[this.idx(x, y)] = g;
  }
  getGround(x, y) {
    return this.inBounds(x, y) ? this.ground[this.idx(x, y)] : GROUND.DIRT;
  }
  setCover(x, y, kind = CRATE_KIND.CRATE, rot = 0) {
    if (!this.inBounds(x, y)) return;
    const i = this.idx(x, y);
    this.grid[i] = TILE.CRATE;
    this.crateHp[i] = CRATE_HP;
    this.crateKind[i] = kind;
    this.crateRot[i] = rot;
  }
  walkable(x, y, canCrossWater = false) {
    if (this.get(x, y) !== TILE.FLOOR) return false;
    const gt = this.getGround(x, y);
    if (gt === GROUND.OCEAN_HOLE) return false;
    if (gt === GROUND.WATER && !canCrossWater) return false;
    return true;
  }
  tileAtWorld(wx, wy) { return this.get(Math.floor(wx), Math.floor(wy)); }

  baseOfTeam(team) { return this.bases.find(b => b.team === team); }
  inBase(team, wx, wy) {
    const b = this.baseOfTeam(team);
    if (!b) return false;
    return wx >= b.x0 && wx < b.x1 + 1 && wy >= b.y0 && wy < b.y1 + 1;
  }

  serialize() {
    return { grid: Array.from(this.grid), crateHp: Array.from(this.crateHp) };
  }
  restore(s) {
    this.grid.set(s.grid);
    this.crateHp.set(s.crateHp);
  }

  // ---------- line of sight / ray marching ----------
  // Note: TILE.PIT is an open chasm (not a wall), so bullets and LOS pass freely over pits.
  rayBlock(x0, y0, z0, x1, y1, z1, step = 0.08) {
    const dx = x1 - x0, dy = y1 - y0, dz = z1 - z0;
    const len = Math.hypot(dx, dy);
    const n = Math.max(1, Math.ceil(len / step));
    let lastTx = -1, lastTy = -1;
    for (let i = 1; i <= n; i++) {
      const t = i / n;
      const x = x0 + dx * t, y = y0 + dy * t, z = z0 + dz * t;
      const tx = Math.floor(x), ty = Math.floor(y);
      if (tx === lastTx && ty === lastTy && z >= LOW_H) {
        const tt = this.get(tx, ty);
        if (tt !== TILE.WALL) continue;
      }
      lastTx = tx; lastTy = ty;
      const tile = this.get(tx, ty);
      if (tile === TILE.WALL && z < WALL_H) return { x, y, z, tx, ty, tile, t };
      if (tile === TILE.CRATE && z < LOW_H) return { x, y, z, tx, ty, tile, t };
    }
    return null;
  }

  // ---------- pathfinding (A*, 8-way, no corner cutting) ----------
  findPath(sx, sy, gx, gy, opts = {}) {
    const { w, h } = this;
    const canCrossWater = !!opts.canCrossWater;
    if (!this.inBounds(gx, gy) || !this.walkable(gx, gy, canCrossWater)) return null;
    if (sx === gx && sy === gy) return [];
    const extraCost = opts.extraCost || null;
    const maxNodes = opts.maxNodes || 12000;
    const N = w * h;
    const g = new Float32Array(N).fill(Infinity);
    const came = new Int32Array(N).fill(-1);
    const closed = new Uint8Array(N);
    const heap = new MinHeap();
    const start = sy * w + sx, goal = gy * w + gx;
    const hfn = (x, y) => {
      const ax = Math.abs(x - gx), ay = Math.abs(y - gy);
      return Math.max(ax, ay) + 0.4142 * Math.min(ax, ay);
    };
    g[start] = 0;
    heap.push(start, hfn(sx, sy));
    let expanded = 0;
    while (heap.size) {
      const cur = heap.pop();
      if (cur === goal) break;
      if (closed[cur]) continue;
      closed[cur] = 1;
      if (++expanded > maxNodes) break;
      const cx = cur % w, cy = (cur / w) | 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dy) continue;
          const nx = cx + dx, ny = cy + dy;
          if (!this.walkable(nx, ny, canCrossWater)) continue;
          if (dx && dy && (!this.walkable(cx + dx, cy, canCrossWater) || !this.walkable(cx, cy + dy, canCrossWater))) continue;
          const ni = ny * w + nx;
          if (closed[ni]) continue;
          let cost = (dx && dy) ? 1.4142 : 1;
          if (extraCost) cost += extraCost(nx, ny);
          const ng = g[cur] + cost;
          if (ng < g[ni]) {
            g[ni] = ng; came[ni] = cur;
            heap.push(ni, ng + hfn(nx, ny));
          }
        }
      }
    }
    if (came[goal] === -1) return null;
    const path = [];
    let c = goal;
    while (c !== start) { path.push({ x: c % w, y: (c / w) | 0 }); c = came[c]; }
    path.reverse();
    return path;
  }

  // flood fill distances (BFS, 4-way) used by AI and generation
  distanceField(sx, sy) {
    const { w, h } = this;
    const d = new Int32Array(w * h).fill(-1);
    const q = [sy * w + sx];
    d[q[0]] = 0;
    for (let qi = 0; qi < q.length; qi++) {
      const c = q[qi];
      const cx = c % w, cy = (c / w) | 0;
      for (const [dx, dy] of DIRS4) {
        const nx = cx + dx, ny = cy + dy;
        if (!this.walkable(nx, ny)) continue;
        const ni = ny * w + nx;
        if (d[ni] !== -1) continue;
        d[ni] = d[c] + 1;
        q.push(ni);
      }
    }
    return d;
  }

  // Number of adjacent blocking tiles: a cheap "cover score".
  coverScore(x, y) {
    let s = 0;
    for (const [dx, dy] of DIRS4) {
      const t = this.get(x + dx, y + dy);
      if (t === TILE.WALL) s += 1;
      else if (t === TILE.CRATE) s += 1.2;
    }
    return s;
  }
}

const DIRS4 = [[1, 0], [-1, 0], [0, 1], [0, -1]];

class MinHeap {
  constructor() { this.k = []; this.p = []; }
  get size() { return this.k.length; }
  push(k, p) {
    const K = this.k, P = this.p;
    K.push(k); P.push(p);
    let i = K.length - 1;
    while (i > 0) {
      const pi = (i - 1) >> 1;
      if (P[pi] <= P[i]) break;
      [K[pi], K[i]] = [K[i], K[pi]]; [P[pi], P[i]] = [P[i], P[pi]];
      i = pi;
    }
  }
  pop() {
    const K = this.k, P = this.p;
    const top = K[0];
    const lk = K.pop(), lp = P.pop();
    if (K.length) {
      K[0] = lk; P[0] = lp;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1, r = l + 1;
        let m = i;
        if (l < K.length && P[l] < P[m]) m = l;
        if (r < K.length && P[r] < P[m]) m = r;
        if (m === i) break;
        [K[m], K[i]] = [K[i], K[m]]; [P[m], P[i]] = [P[i], P[m]];
        i = m;
      }
    }
    return top;
  }
}

// ---------------------------------------------------------------------------
// 40x40 Multi-Theme Tactical Arena Generator
// Supports: 'suburbs' (Poor American Suburb), 'japan' (Rural Japan in Spring), 'oilrig' (Flaming Oil Rig)
// ---------------------------------------------------------------------------
export function resolveTheme(theme, seed = 1) {
  if (theme && THEME_LIST.includes(theme)) return theme;
  return THEME_LIST[Math.abs(seed | 0) % THEME_LIST.length];
}

export function generateMap(seed, numTeams, mode, requestedTheme = 'suburbs', mapSize = 'standard') {
  const theme = resolveTheme(requestedTheme, seed);
  const S = MAP_SIZES[mapSize]?.size || (typeof mapSize === 'number' ? mapSize : MAP_SIZE);
  for (let attempt = 0; attempt < 40; attempt++) {
    const m = tryGenerate(seed + attempt * 7919, numTeams, mode, theme, S);
    if (m) return m;
  }
  throw new Error('Map generation failed');
}

function tryGenerate(seed, numTeams, mode, theme, S = MAP_SIZE) {
  const rng = mulberry32(seed);
  const off = (S - 40) >> 1; // 0 for Standard (40x40), 8 for Large (56x56)
  const map = new GameMap(S, S, theme);

  map.ground.fill(GROUND.GRASS);

  // Outer perimeter security wall
  for (let i = 0; i < S; i++) {
    map.set(i, 0, TILE.WALL);
    map.set(i, S - 1, TILE.WALL);
    map.set(0, i, TILE.WALL);
    map.set(S - 1, i, TILE.WALL);
    map.setGround(i, 0, GROUND.SIDEWALK);
    map.setGround(i, S - 1, GROUND.SIDEWALK);
    map.setGround(0, i, GROUND.SIDEWALK);
    map.setGround(S - 1, i, GROUND.SIDEWALK);
  }

  const fillGroundRect = (x0, y0, x1, y1, g) => {
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        if (x > 0 && y > 0 && x < S - 1 && y < S - 1) map.setGround(x, y, g);
      }
    }
  };

  // Team Base Portals placed towards the corners:
  // Team 0: Bottom of the Left side (West wall, near bottom-left corner)
  // Team 1: Top of the Right side (East wall, near top-right corner)
  // Team 2: Left side of the Top (North wall, near top-left corner)
  // Team 3: Right side of the Bottom (South wall, near bottom-right corner)
  const mid = (S >> 1) - 1; // 19..20 on 40x40, 27..28 on 56x56
  const baseDefs = [
    // Team 0: Bottom of the Left side (West Portal Gate)
    { team: 0, side: 'W', x0: 1, y0: S - 9, x1: 5, y1: S - 4, fx: 2, fy: S - 6 },
    // Team 1: Top of the Right side (East Portal Gate)
    { team: 1, side: 'E', x0: S - 6, y0: 3, x1: S - 2, y1: 8, fx: S - 3, fy: 5 },
    // Team 2: Left side of the Top (North Portal Gate)
    { team: 2, side: 'N', x0: 3, y0: 1, x1: 8, y1: 5, fx: 5, fy: 2 },
    // Team 3: Right side of the Bottom (South Portal Gate)
    { team: 3, side: 'S', x0: S - 9, y0: S - 6, x1: S - 4, y1: S - 2, fx: S - 6, fy: S - 3 },
  ];

  // Setup theme-specific ground road/path/catwalk networks before bases
  if (theme === 'suburbs') {
    const paintCorridor = (x0, y0, x1, y1) => fillGroundRect(x0 - 1, y0 - 1, x1 + 1, y1 + 1, GROUND.SIDEWALK);
    paintCorridor(1, mid, S - 2, mid + 1);
    paintCorridor(mid, 2, mid + 1, S - 3);
    paintCorridor(9 + off, 2, 10 + off, S - 3);
    paintCorridor(29 + off, 2, 30 + off, S - 3);
    paintCorridor(2, 9 + off, S - 3, 10 + off);
    paintCorridor(2, 29 + off, S - 3, 30 + off);
    if (off > 0) {
      paintCorridor(8, 2, 9, S - 3);
      paintCorridor(S - 10, 2, S - 9, S - 3);
      paintCorridor(2, 8, S - 3, 9);
      paintCorridor(2, S - 10, S - 3, S - 9);
    }

    fillGroundRect(1, mid, S - 2, mid + 1, GROUND.ROAD);
    fillGroundRect(mid, 2, mid + 1, S - 3, GROUND.ROAD);
    fillGroundRect(9 + off, 2, 10 + off, S - 3, GROUND.ROAD);
    fillGroundRect(29 + off, 2, 30 + off, S - 3, GROUND.ROAD);
    fillGroundRect(2, 9 + off, S - 3, 10 + off, GROUND.ROAD);
    fillGroundRect(2, 29 + off, S - 3, 30 + off, GROUND.ROAD);
    if (off > 0) {
      fillGroundRect(8, 2, 9, S - 3, GROUND.ROAD);
      fillGroundRect(S - 10, 2, S - 9, S - 3, GROUND.ROAD);
      fillGroundRect(2, 8, S - 3, 9, GROUND.ROAD);
      fillGroundRect(2, S - 10, S - 3, S - 9, GROUND.ROAD);
    }

    fillGroundRect(1 + off, 1 + off, 8 + off, 8 + off, GROUND.DIRT);
    fillGroundRect(31 + off, 31 + off, 38 + off, 38 + off, GROUND.DIRT);
    fillGroundRect(11 + off, 2 + off, 18 + off, 8 + off, GROUND.DIRT);
    fillGroundRect(21 + off, 31 + off, 28 + off, 37 + off, GROUND.DIRT);

    fillGroundRect(31 + off, 1 + off, 38 + off, 8 + off, GROUND.PARKING);
    fillGroundRect(1 + off, 31 + off, 8 + off, 38 + off, GROUND.PARKING);
    fillGroundRect(11 + off, 31 + off, 16 + off, 37 + off, GROUND.PARKING);
  } else if (theme === 'japan') {
    for (let y = 1; y < S - 1; y++) {
      const wx = 10 + off + Math.round(Math.sin(y * 0.25) * 1.2);
      const ex = 29 + off + Math.round(Math.cos(y * 0.25) * 1.2);
      fillGroundRect(wx - 1, y, wx + 1, y, GROUND.DIRT);
      fillGroundRect(ex - 1, y, ex + 1, y, GROUND.DIRT);
      map.setGround(wx, y, GROUND.WATER);
      map.setGround(ex, y, GROUND.WATER);
    }
    fillGroundRect(1, mid, S - 2, mid + 1, GROUND.ROAD);
    fillGroundRect(mid, 2, mid + 1, S - 3, GROUND.ROAD);
    fillGroundRect(2, 9 + off, S - 3, 10 + off, GROUND.ROAD);
    fillGroundRect(2, 29 + off, S - 3, 30 + off, GROUND.ROAD);
    if (off > 0) {
      fillGroundRect(2, 8, S - 3, 9, GROUND.ROAD);
      fillGroundRect(2, S - 10, S - 3, S - 9, GROUND.ROAD);
      fillGroundRect(8, 2, 9, S - 3, GROUND.ROAD);
      fillGroundRect(S - 10, 2, S - 9, S - 3, GROUND.ROAD);
    }

    const bridgeYs = [5, 6, 9 + off, 10 + off, mid, mid + 1, 29 + off, 30 + off, S - 7, S - 6];
    if (off > 0) bridgeYs.push(8, 9, S - 10, S - 9);
    for (const by of bridgeYs) {
      for (let x = 8 + off; x <= 12 + off; x++) if (map.getGround(x, by) === GROUND.WATER || map.getGround(x, by) === GROUND.DIRT) map.setGround(x, by, GROUND.BRIDGE);
      for (let x = 27 + off; x <= 31 + off; x++) if (map.getGround(x, by) === GROUND.WATER || map.getGround(x, by) === GROUND.DIRT) map.setGround(x, by, GROUND.BRIDGE);
    }

    fillGroundRect(12 + off, 11 + off, 18 + off, 17 + off, GROUND.PARKING);
    fillGroundRect(21 + off, 22 + off, 27 + off, 28 + off, GROUND.PARKING);
    fillGroundRect(2 + off, 2 + off, 7 + off, 7 + off, GROUND.PARKING);
    fillGroundRect(32 + off, 32 + off, 37 + off, 37 + off, GROUND.PARKING);
  } else if (theme === 'oilrig') {
    fillGroundRect(1, 1, S - 2, S - 2, GROUND.GRASS);
    fillGroundRect(2 + off, 2 + off, 8 + off, 8 + off, GROUND.DIRT);
    fillGroundRect(31 + off, 2 + off, 37 + off, 8 + off, GROUND.DIRT);
    fillGroundRect(2 + off, 31 + off, 8 + off, 37 + off, GROUND.DIRT);
    fillGroundRect(31 + off, 31 + off, 37 + off, 37 + off, GROUND.DIRT);

    const paintDeckCorridor = (x0, y0, x1, y1) => fillGroundRect(x0 - 1, y0 - 1, x1 + 1, y1 + 1, GROUND.SIDEWALK);
    paintDeckCorridor(1, mid, S - 2, mid + 1);
    paintDeckCorridor(mid, 1, mid + 1, S - 2);
    paintDeckCorridor(9 + off, 2, 10 + off, S - 3);
    paintDeckCorridor(29 + off, 2, 30 + off, S - 3);
    paintDeckCorridor(2, 9 + off, S - 3, 10 + off);
    paintDeckCorridor(2, 29 + off, S - 3, 30 + off);
    if (off > 0) {
      paintDeckCorridor(8, 2, 9, S - 3);
      paintDeckCorridor(S - 10, 2, S - 9, S - 3);
      paintDeckCorridor(2, 8, S - 3, 9);
      paintDeckCorridor(2, S - 10, S - 3, S - 9);
    }

    fillGroundRect(1, mid, S - 2, mid + 1, GROUND.ROAD);
    fillGroundRect(mid, 1, mid + 1, S - 2, GROUND.ROAD);
    fillGroundRect(9 + off, 2, 10 + off, S - 3, GROUND.ROAD);
    fillGroundRect(29 + off, 2, 30 + off, S - 3, GROUND.ROAD);
    fillGroundRect(2, 9 + off, S - 3, 10 + off, GROUND.ROAD);
    fillGroundRect(2, 29 + off, S - 3, 30 + off, GROUND.ROAD);
    if (off > 0) {
      fillGroundRect(8, 2, 9, S - 3, GROUND.ROAD);
      fillGroundRect(S - 10, 2, S - 9, S - 3, GROUND.ROAD);
      fillGroundRect(2, 8, S - 3, 9, GROUND.ROAD);
      fillGroundRect(2, S - 10, S - 3, S - 9, GROUND.ROAD);
    }

    fillGroundRect(11 + off, 2 + off, 16 + off, 7 + off, GROUND.PARKING);
    fillGroundRect(23 + off, 32 + off, 28 + off, 37 + off, GROUND.PARKING);

    // Open holes in the Deepwater Rig floor where players see the ocean below (larger & more common, impassable)
    const oceanHoles = [
      [11 + off, 11 + off, 3, 3],
      [26 + off, 26 + off, 3, 3],
      [26 + off, 11 + off, 3, 3],
      [11 + off, 26 + off, 3, 3],
      [2 + off,  15 + off, 3, 3],
      [35 + off, 22 + off, 3, 3],
      [15 + off, 2 + off,  3, 3],
      [22 + off, 35 + off, 3, 3],
    ];
    if (off > 0) {
      oceanHoles.push(
        [4, 12, 3, 4],
        [S - 7, S - 16, 3, 4],
        [12, S - 7, 4, 3],
        [S - 16, 4, 4, 3]
      );
    }
    for (const [hx, hy, hw, hh] of oceanHoles) {
      fillGroundRect(hx, hy, hx + hw - 1, hy + hh - 1, GROUND.OCEAN_HOLE);
    }
  } else if (theme === 'office') {
    // Office Floor Ground Zones:
    // GROUND.GRASS: Commercial office carpet grid (private offices & cubicle bullpen - base fill)
    // GROUND.ROAD: Main 3-tile wide north-south & east-west hallway carpet runners
    fillGroundRect(1, mid - 1, S - 2, mid + 1, GROUND.ROAD);
    fillGroundRect(mid - 1, 1, mid + 1, S - 2, GROUND.ROAD);
    if (off > 0) {
      fillGroundRect(8, 2, 10, S - 3, GROUND.ROAD);
      fillGroundRect(S - 11, 2, S - 9, S - 3, GROUND.ROAD);
      fillGroundRect(2, 8, S - 3, 10, GROUND.ROAD);
      fillGroundRect(2, S - 11, S - 3, S - 9, GROUND.ROAD);
    }

    // GROUND.SIDEWALK: Executive corner suites & reception/lobby carpet accents
    fillGroundRect(2 + off, 8 + off, 10 + off, 17 + off, GROUND.SIDEWALK);
    fillGroundRect(8 + off, 2 + off, 17 + off, 7 + off, GROUND.SIDEWALK);
    fillGroundRect(2 + off, 21 + off, 10 + off, 30 + off, GROUND.SIDEWALK);
    fillGroundRect(21 + off, 2 + off, 31 + off, 7 + off, GROUND.SIDEWALK);
    fillGroundRect(21 + off, 33 + off, 30 + off, 37 + off, GROUND.SIDEWALK);
    if (off > 0) {
      fillGroundRect(2, 2, 7, 7, GROUND.SIDEWALK);
      fillGroundRect(S - 8, 2, S - 3, 7, GROUND.SIDEWALK);
      fillGroundRect(2, S - 8, 7, S - 3, GROUND.SIDEWALK);
      fillGroundRect(S - 8, S - 8, S - 3, S - 3, GROUND.SIDEWALK);
    }

    // GROUND.PARKING: Open breakroom & vending lounge checkered tile floor
    fillGroundRect(21 + off, 8 + off, 31 + off, 17 + off, GROUND.PARKING);
    if (off > 0) {
      fillGroundRect(S - 20, S - 20, S - 12, S - 12, GROUND.PARKING);
    }

    // GROUND.PLAZA: Central meeting / conference room walnut/slate rug zone
    fillGroundRect(15 + off, 15 + off, 24 + off, 24 + off, GROUND.PLAZA);

    // GROUND.DIRT: Copy/mail bay & utility alcove tile
    fillGroundRect(11 + off, 8 + off, 17 + off, 17 + off, GROUND.DIRT);
    fillGroundRect(11 + off, 21 + off, 17 + off, 30 + off, GROUND.DIRT);
    if (off > 0) {
      fillGroundRect(12, S - 20, 18, S - 12, GROUND.DIRT);
      fillGroundRect(S - 20, 12, S - 12, 18, GROUND.DIRT);
    }
  }

  // Stamp Team Bases & connecting road spurs
  // In a 2-team match, always place home bases at opposite sides from one another
  // (either Left-Bottom vs Right-Top, or Top-Left vs Bottom-Right, with randomized team assignment).
  let selectedBases;
  if (numTeams === 2) {
    const pair = rng() < 0.5 ? [baseDefs[0], baseDefs[1]] : [baseDefs[2], baseDefs[3]];
    selectedBases = rng() < 0.5 ? [pair[0], pair[1]] : [pair[1], pair[0]];
  } else if (numTeams === 3) {
    const third = rng() < 0.5 ? baseDefs[2] : baseDefs[3];
    selectedBases = [baseDefs[0], baseDefs[1], third];
    for (let i = selectedBases.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [selectedBases[i], selectedBases[j]] = [selectedBases[j], selectedBases[i]];
    }
  } else {
    const shuffledBases = [...baseDefs];
    for (let i = shuffledBases.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [shuffledBases[i], shuffledBases[j]] = [shuffledBases[j], shuffledBases[i]];
    }
    selectedBases = shuffledBases.slice(0, numTeams);
  }
  for (let t = 0; t < numTeams; t++) {
    const bd = selectedBases[t];
    if (bd.side === 'W') {
      const ry = Math.floor((bd.y0 + bd.y1) / 2);
      for (let x = bd.x0; x <= Math.min(S - 2, bd.x1 + 8); x++) {
        for (let y = ry; y <= ry + 1; y++) {
          const gt = map.getGround(x, y);
          if (gt !== GROUND.BRIDGE && gt !== GROUND.WATER && gt !== GROUND.OCEAN_HOLE) map.setGround(x, y, GROUND.ROAD);
        }
      }
    } else if (bd.side === 'E') {
      const ry = Math.floor((bd.y0 + bd.y1) / 2);
      for (let x = Math.max(1, bd.x0 - 8); x <= bd.x1; x++) {
        for (let y = ry; y <= ry + 1; y++) {
          const gt = map.getGround(x, y);
          if (gt !== GROUND.BRIDGE && gt !== GROUND.WATER && gt !== GROUND.OCEAN_HOLE) map.setGround(x, y, GROUND.ROAD);
        }
      }
    } else if (bd.side === 'N') {
      const rx = Math.floor((bd.x0 + bd.x1) / 2);
      for (let y = bd.y0; y <= Math.min(S - 2, bd.y1 + 5); y++) {
        for (let x = rx; x <= rx + 1; x++) {
          if (map.getGround(x, y) !== GROUND.OCEAN_HOLE) map.setGround(x, y, GROUND.ROAD);
        }
      }
    } else if (bd.side === 'S') {
      const rx = Math.floor((bd.x0 + bd.x1) / 2);
      for (let y = Math.max(1, bd.y0 - 5); y <= bd.y1; y++) {
        for (let x = rx; x <= rx + 1; x++) {
          if (map.getGround(x, y) !== GROUND.OCEAN_HOLE) map.setGround(x, y, GROUND.ROAD);
        }
      }
    }
    fillGroundRect(bd.x0, bd.y0, bd.x1, bd.y1, GROUND.PLAZA);
    const base = {
      team: t,
      side: bd.side,
      x0: bd.x0, y0: bd.y0, x1: bd.x1, y1: bd.y1,
      cx: (bd.x0 + bd.x1 + 1) / 2,
      cy: (bd.y0 + bd.y1 + 1) / 2,
      flagX: bd.fx + 0.5,
      flagY: bd.fy + 0.5,
    };
    map.bases.push(base);

    const sp = [];
    for (let y = bd.y0; y <= bd.y1; y++) {
      for (let x = bd.x0; x <= bd.x1; x++) {
        if (x === bd.fx && y === bd.fy) continue;
        sp.push([x, y]);
      }
    }
    sp.sort((a, b) =>
      Math.hypot(a[0] + 0.5 - base.flagX, a[1] + 0.5 - base.flagY) -
      Math.hypot(b[0] + 0.5 - base.flagX, b[1] + 0.5 - base.flagY)
    );
    map.spawns.push(sp.map(([x, y]) => ({ x, y })));
  }

  const isReservedForBase = (x, y) => {
    for (const b of map.bases) {
      if (x >= b.x0 - 2 && x <= b.x1 + 2 && y >= b.y0 - 2 && y <= b.y1 + 2) return true;
    }
    return false;
  };


  const canPlaceRect = (bx, by, bw, bh, allowRoad = false) => {
    for (let y = by; y < by + bh; y++) {
      for (let x = bx; x < bx + bw; x++) {
        if (x <= 0 || y <= 0 || x >= S - 1 || y >= S - 1) return false;
        if (isReservedForBase(x, y)) return false;
        if (map.get(x, y) !== TILE.FLOOR) return false;
        const gt = map.getGround(x, y);
        if (gt === GROUND.WATER || gt === GROUND.OCEAN_HOLE) return false;
        if (!allowRoad && (gt === GROUND.ROAD || gt === GROUND.BRIDGE)) return false;
      }
    }
    return true;
  };

  const addBuilding = (kind, bx, by, bw, bh, opts = {}) => {
    if (!canPlaceRect(bx, by, bw, bh, opts.allowRoad)) return false;
    for (let y = by; y < by + bh; y++) {
      for (let x = bx; x < bx + bw; x++) {
        map.set(x, y, TILE.WALL);
      }
    }
    map.buildings.push({
      kind,
      x: bx,
      y: by,
      w: bw,
      h: bh,
      rot: opts.rot ?? (bw >= bh ? 0 : 1),
      style: opts.style ?? Math.floor(rng() * 6),
      stories: opts.stories ?? 1,
      solar: opts.solar ?? false,
    });
    return true;
  };

  const tryPlaceCover = (x, y, kind, rot = 0) => {
    if (!map.inBounds(x, y) || map.get(x, y) !== TILE.FLOOR) return false;
    const gt = map.getGround(x, y);
    if (gt === GROUND.WATER || gt === GROUND.OCEAN_HOLE) return false;
    if (isReservedForBase(x, y)) return false;
    if (map.compound && x >= map.compound.x0 && x <= map.compound.x1 && y >= map.compound.y0 && y <= map.compound.y1) return false;
    map.setCover(x, y, kind, rot);
    return true;
  };

  // -------------------------------------------------------------------------
  // Central Arena Feature (Hostage Compound or Central Tactical Objective)
  // -------------------------------------------------------------------------
  const c0 = 15 + off, c1 = 24 + off;
  if (mode === 'hostage') {
    fillGroundRect(c0, c0, c1, c1, GROUND.PLAZA);
    for (let i = c0; i <= c1; i++) {
      const gate = (i === mid || i === mid + 1);
      if (!gate) {
        map.set(i, c0, TILE.WALL);
        map.set(i, c1, TILE.WALL);
        map.set(c0, i, TILE.WALL);
        map.set(c1, i, TILE.WALL);
      }
    }
    map.buildings.push({ kind: 'compound_wall', x: c0, y: c0, w: c1 - c0 + 1, h: c1 - c0 + 1, rot: 0, style: 0 });
    map.setCover(17 + off, 17 + off, CRATE_KIND.CRATE, 0);
    map.setCover(22 + off, 22 + off, CRATE_KIND.CRATE, 0);
    map.setCover(22 + off, 17 + off, CRATE_KIND.BARRIER, 0);
    map.setCover(17 + off, 22 + off, CRATE_KIND.BARRIER, 1);
    map.compound = { x0: c0 + 1, y0: c0 + 1, x1: c1 - 1, y1: c1 - 1 };
  } else {
    fillGroundRect(15 + off, 15 + off, 24 + off, 24 + off, GROUND.PLAZA);
    fillGroundRect(14 + off, mid, 25 + off, mid + 1, GROUND.ROAD);
    fillGroundRect(mid, 14 + off, mid + 1, 25 + off, GROUND.ROAD);

    if (theme === 'suburbs') {
      addBuilding('suburb_house', 15 + off, 15 + off, 3, 3, { style: 0 });
      addBuilding('bodega', 22 + off, 15 + off, 3, 3, { style: 1 });
      addBuilding('bodega', 15 + off, 22 + off, 3, 3, { style: 2 });
      addBuilding('suburb_house', 22 + off, 22 + off, 3, 3, { style: 3 });
    } else if (theme === 'japan') {
      addBuilding('pagoda', 15 + off, 15 + off, 3, 3, { style: 0, stories: 3 });
      addBuilding('minka', 22 + off, 15 + off, 3, 3, { style: 1 });
      addBuilding('minka', 15 + off, 22 + off, 3, 3, { style: 2 });
      addBuilding('pagoda', 22 + off, 22 + off, 3, 3, { style: 1, stories: 2 });
    } else if (theme === 'oilrig') {
      addBuilding('derrick', 15 + off, 15 + off, 3, 3, { style: 0 });
      addBuilding('flarestack', 22 + off, 15 + off, 3, 3, { style: 1 });
      addBuilding('flarestack', 15 + off, 22 + off, 3, 3, { style: 2 });
      addBuilding('derrick', 22 + off, 22 + off, 3, 3, { style: 1 });
    } else if (theme === 'office') {
      // Central Meeting / Conference Room walnut/slate rug zone:
      // Thin 1-tile TILE.WALL interior drywall partitions with guaranteed 2-tile wide open doorways into main hallways
      for (let i = c0; i <= c1; i++) {
        const isDoor = (i === mid || i === mid + 1);
        if (!isDoor) {
          map.set(i, c0, TILE.WALL);
          map.set(i, c1, TILE.WALL);
          map.set(c0, i, TILE.WALL);
          map.set(c1, i, TILE.WALL);
        }
      }
      map.buildings.push({ kind: 'compound_wall', x: c0, y: c0, w: c1 - c0 + 1, h: c1 - c0 + 1, rot: 0, style: 0 });
      // Conference table segments (CRATE_KIND.BARRIER) and chairs / corner plants
      tryPlaceCover(17 + off, 17 + off, CRATE_KIND.BARRIER, 0);
      tryPlaceCover(22 + off, 17 + off, CRATE_KIND.BARRIER, 0);
      tryPlaceCover(17 + off, 22 + off, CRATE_KIND.BARRIER, 1);
      tryPlaceCover(22 + off, 22 + off, CRATE_KIND.BARRIER, 1);
      map.buildings.push({ kind: 'office_plant', x: 16 + off, y: 16 + off, w: 1, h: 1, rot: 0, style: 0 });
      map.buildings.push({ kind: 'office_plant', x: 23 + off, y: 16 + off, w: 1, h: 1, rot: 0, style: 1 });
      map.buildings.push({ kind: 'office_plant', x: 16 + off, y: 23 + off, w: 1, h: 1, rot: 0, style: 2 });
      map.buildings.push({ kind: 'office_plant', x: 23 + off, y: 23 + off, w: 1, h: 1, rot: 0, style: 3 });
    }

    tryPlaceCover(18 + off, 18 + off, CRATE_KIND.BARRIER, 0);
    tryPlaceCover(21 + off, 21 + off, CRATE_KIND.BARRIER, 0);
    tryPlaceCover(21 + off, 18 + off, CRATE_KIND.CAR, 1);
    tryPlaceCover(18 + off, 21 + off, CRATE_KIND.CAR, 0);
  }

  // -------------------------------------------------------------------------
  // Theme-Specific Neighborhoods, Complexes & Strategic Cover
  // -------------------------------------------------------------------------
  if (theme === 'suburbs') {
    const trailers = [
      [2, 2, 5, 2, 0], [2, 6, 5, 2, 1], [12, 2, 4, 2, 2], [12, 6, 4, 2, 3],
      [33, 32, 5, 2, 0], [33, 36, 5, 2, 1], [24, 32, 4, 2, 2], [24, 36, 4, 2, 3],
    ];
    for (const [x, y, w, h, st] of trailers) addBuilding('trailer', x + off, y + off, w, h, { style: st });

    addBuilding('bodega', 32 + off, 2 + off, 5, 3, { style: 0 });
    addBuilding('bodega', 33 + off, 6 + off, 4, 2, { style: 1 });
    addBuilding('bodega', 2 + off, 32 + off, 5, 3, { style: 2 });
    addBuilding('bodega', 2 + off, 36 + off, 4, 2, { style: 3 });

    const houses = [
      [2, 11, 4, 3, 0], [2, 25, 4, 3, 1],
      [34, 11, 4, 3, 2], [34, 25, 4, 3, 3],
      [11, 11, 3, 3, 4], [11, 25, 3, 3, 5],
      [25, 11, 3, 3, 0], [25, 25, 3, 3, 1],
      [23, 3, 4, 2, 2], [23, 6, 4, 2, 3],
      [12, 32, 4, 2, 4], [12, 36, 4, 2, 5],
      [6, 15, 2, 3, 1], [6, 22, 2, 3, 2],
      [31, 15, 2, 3, 3], [31, 22, 2, 3, 4],
    ];
    for (const [x, y, w, h, st] of houses) {
      if (rng() < 0.92) addBuilding('suburb_house', x + off, y + off, w, h, { style: st });
    }

    const trees = [
      [7, 4], [17, 4], [28, 4], [31, 12], [8, 12], [8, 27], [31, 27],
      [16, 12], [23, 12], [16, 27], [23, 27], [17, 35], [29, 35], [7, 35],
    ];
    for (const [tx, ty] of trees) {
      if (canPlaceRect(tx + off, ty + off, 1, 1) && rng() < 0.85) {
        addBuilding('dead_tree', tx + off, ty + off, 1, 1, { style: Math.floor(rng() * 4) });
      }
    }

    const cars = [
      [31, 5, 0], [36, 8, 1], [3, 30, 0], [7, 34, 1],
      [9, 6, 1], [10, 14, 1], [9, 24, 1], [10, 33, 1],
      [29, 6, 1], [30, 14, 1], [29, 24, 1], [30, 33, 1],
      [14, 9, 0], [25, 10, 0], [14, 29, 0], [25, 30, 0],
    ];
    for (const [cx, cy, r] of cars) if (rng() < 0.85) tryPlaceCover(cx + off, cy + off, CRATE_KIND.CAR, r);

    // Extra outer-ring neighborhoods on Large (56x56) map
    if (off > 0) {
      const outerStructures = [
        ['trailer', 2, 2, 5, 2, 0], ['trailer', 2, 5, 5, 2, 1],
        ['bodega', S - 7, 2, 5, 3, 2], ['suburb_house', S - 6, 6, 4, 2, 3],
        ['bodega', 2, S - 5, 5, 3, 1], ['trailer', S - 7, S - 4, 5, 2, 2],
        ['suburb_house', 11, 2, 4, 3, 0], ['suburb_house', 18, 2, 4, 3, 2],
        ['suburb_house', S - 15, 2, 4, 3, 4], ['suburb_house', S - 22, 2, 4, 3, 1],
        ['suburb_house', 11, S - 5, 4, 3, 3], ['suburb_house', 18, S - 5, 4, 3, 5],
        ['suburb_house', S - 15, S - 5, 4, 3, 0], ['suburb_house', S - 22, S - 5, 4, 3, 2],
        ['suburb_house', 2, 11, 4, 3, 1], ['suburb_house', 2, 18, 4, 3, 4],
        ['suburb_house', 2, S - 14, 4, 3, 2], ['suburb_house', 2, S - 21, 4, 3, 5],
        ['suburb_house', S - 6, 11, 4, 3, 3], ['suburb_house', S - 6, 18, 4, 3, 0],
        ['suburb_house', S - 6, S - 14, 4, 3, 4], ['suburb_house', S - 6, S - 21, 4, 3, 1],
      ];
      for (const [k, x, y, w, h, st] of outerStructures) addBuilding(k, x, y, w, h, { style: st });
      for (const [tx, ty] of [[6, 15], [6, 39], [S - 7, 15], [S - 7, 39], [16, 6], [39, 6], [16, S - 7], [39, S - 7]]) {
        addBuilding('dead_tree', tx, ty, 1, 1, { style: (tx + ty) % 4 });
      }
      for (const [cx, cy, r] of [[8, 14, 1], [9, 38, 1], [S - 9, 14, 1], [S - 10, 38, 1], [14, 8, 0], [38, 9, 0], [14, S - 9, 0], [38, S - 10, 0]]) {
        tryPlaceCover(cx, cy, CRATE_KIND.CAR, r);
      }
    }

  } else if (theme === 'japan') {
    const minkas = [
      [2, 3, 4, 3, 0], [2, 11, 4, 3, 1], [2, 25, 4, 3, 2], [2, 32, 4, 3, 3],
      [34, 3, 4, 3, 1], [34, 11, 4, 3, 2], [34, 25, 4, 3, 3], [34, 32, 4, 3, 0],
      [12, 3, 4, 3, 2], [24, 3, 4, 3, 3],
      [12, 33, 4, 3, 0], [24, 33, 4, 3, 1],
      [12, 11, 3, 2, 1], [25, 11, 3, 2, 2],
      [12, 26, 3, 2, 3], [25, 26, 3, 2, 0],
    ];
    for (const [x, y, w, h, st] of minkas) {
      if (rng() < 0.92) addBuilding('minka', x + off, y + off, w, h, { style: st });
    }

    addBuilding('pagoda', 6 + off, 6 + off, 2, 2, { style: 0, stories: 2 });
    addBuilding('pagoda', 32 + off, 6 + off, 2, 2, { style: 1, stories: 2 });
    addBuilding('pagoda', 6 + off, 32 + off, 2, 2, { style: 1, stories: 2 });
    addBuilding('pagoda', 32 + off, 32 + off, 2, 2, { style: 0, stories: 2 });

    addBuilding('rock_jp', 16 + off, 11 + off, 2, 2, { style: 0 });
    addBuilding('rock_jp', 22 + off, 26 + off, 2, 2, { style: 1 });

    const sakuraSpots = [
      [7, 2], [8, 8], [7, 14], [7, 24], [8, 31], [7, 37],
      [31, 2], [31, 8], [32, 14], [32, 24], [31, 31], [32, 37],
      [11, 7], [17, 7], [22, 7], [28, 7],
      [11, 31], [17, 31], [22, 31], [28, 31],
      [13, 14], [17, 14], [22, 14], [26, 14],
      [13, 24], [17, 24], [22, 24], [26, 24],
    ];
    for (const [sx, sy] of sakuraSpots) {
      if (canPlaceRect(sx + off, sy + off, 1, 1)) {
        addBuilding('sakura', sx + off, sy + off, 1, 1, { style: (sx + sy) % 4 });
      }
    }

    const bambooSpots = [
      [9, 4], [10, 16], [10, 23], [9, 35],
      [29, 4], [29, 16], [29, 23], [30, 35],
    ];
    for (const [bx, by] of bambooSpots) {
      if (canPlaceRect(bx + off, by + off, 1, 1)) {
        addBuilding('bamboo', bx + off, by + off, 1, 1, { style: (bx + by) % 3 });
      }
    }

    const lanterns = [
      [11, 9, 0], [28, 9, 0], [11, 30, 0], [28, 30, 0],
      [9, 19, 1], [30, 20, 1], [19, 9, 0], [20, 30, 0],
      [15, 13, 0], [24, 13, 0], [15, 26, 0], [24, 26, 0],
    ];
    for (const [lx, ly, r] of lanterns) tryPlaceCover(lx + off, ly + off, CRATE_KIND.CAR, r);

    if (off > 0) {
      const outerMinkas = [
        [2, 2, 4, 3, 0], [S - 6, 2, 4, 3, 1], [2, S - 5, 4, 3, 2], [S - 6, S - 5, 4, 3, 3],
        [12, 2, 4, 3, 1], [20, 2, 4, 3, 2], [S - 16, 2, 4, 3, 0], [S - 24, 2, 4, 3, 3],
        [12, S - 5, 4, 3, 2], [20, S - 5, 4, 3, 0], [S - 16, S - 5, 4, 3, 1], [S - 24, S - 5, 4, 3, 3],
        [2, 12, 4, 3, 1], [2, 19, 4, 3, 3], [2, S - 15, 4, 3, 0], [2, S - 22, 4, 3, 2],
        [S - 6, 12, 4, 3, 2], [S - 6, 19, 4, 3, 0], [S - 6, S - 15, 4, 3, 3], [S - 6, S - 22, 4, 3, 1],
      ];
      for (const [x, y, w, h, st] of outerMinkas) addBuilding('minka', x, y, w, h, { style: st });
      for (const [sx, sy] of [[6, 6], [6, 16], [6, 38], [6, S - 7], [S - 7, 6], [S - 7, 16], [S - 7, 38], [S - 7, S - 7], [16, 6], [38, 6], [16, S - 7], [38, S - 7]]) {
        addBuilding('sakura', sx, sy, 1, 1, { style: (sx + sy) % 4 });
      }
    }

  } else if (theme === 'oilrig') {
    const tanks = [
      [2, 2, 4, 4, 0], [34, 2, 4, 4, 1],
      [2, 34, 4, 4, 2], [34, 34, 4, 4, 3],
      [11, 2, 3, 3, 0], [26, 35, 3, 3, 1],
      [21, 2, 3, 3, 2], [16, 35, 3, 3, 3],
      [2, 21, 3, 3, 1], [35, 16, 3, 3, 2],
    ];
    for (const [x, y, w, h, st] of tanks) addBuilding('oiltank', x + off, y + off, w, h, { style: st });

    const derricks = [
      [6, 6, 3, 3, 0], [31, 6, 3, 3, 1],
      [6, 31, 3, 3, 1], [31, 31, 3, 3, 0],
      [25, 2, 3, 3, 0], [12, 35, 3, 3, 1],
    ];
    for (const [x, y, w, h, st] of derricks) addBuilding('derrick', x + off, y + off, w, h, { style: st });

    const flares = [
      [7, 2, 2, 2, 0], [31, 2, 2, 2, 1],
      [7, 36, 2, 2, 2], [31, 36, 2, 2, 0],
      [15, 6, 2, 2, 1], [23, 32, 2, 2, 2],
      [11, 6, 2, 2, 0], [27, 6, 2, 2, 1],
      [11, 32, 2, 2, 2], [27, 32, 2, 2, 0],
      [6, 11, 2, 2, 1], [32, 27, 2, 2, 2],
    ];
    for (const [x, y, w, h, st] of flares) addBuilding('flarestack', x + off, y + off, w, h, { style: st });

    const modules = [
      [2, 11, 4, 3, 0], [2, 25, 4, 3, 1],
      [34, 11, 4, 3, 2], [34, 25, 4, 3, 3],
      [21, 6, 4, 3, 0], [15, 31, 4, 3, 1],
      [6, 21, 3, 3, 2], [31, 16, 3, 3, 3],
      [6, 26, 3, 2, 0], [31, 12, 3, 2, 1],
    ];
    for (const [x, y, w, h, st] of modules) addBuilding('rigmodule', x + off, y + off, w, h, { style: st });

    const pipes = [
      [6, 15, 2, 3, 0], [32, 22, 2, 3, 1],
      [31, 15, 2, 3, 0], [6, 22, 2, 3, 1],
      [15, 11, 3, 2, 0], [22, 11, 3, 2, 1],
      [15, 27, 3, 2, 1], [22, 27, 3, 2, 0],
      [11, 15, 2, 3, 1], [27, 15, 2, 3, 0],
      [11, 22, 2, 3, 0], [27, 22, 2, 3, 1],
      [18, 6, 2, 2, 0], [20, 32, 2, 2, 1],
    ];
    for (const [x, y, w, h, st] of pipes) addBuilding('pipestack', x + off, y + off, w, h, { style: st });

    const rigCover = [
      [13, 5, CRATE_KIND.CAR, 0], [26, 34, CRATE_KIND.CAR, 0],
      [5, 14, CRATE_KIND.CAR, 1], [34, 25, CRATE_KIND.CAR, 1],
      [14, 14, CRATE_KIND.CAR, 0], [25, 25, CRATE_KIND.CAR, 0],
      [14, 25, CRATE_KIND.CAR, 1], [25, 14, CRATE_KIND.CAR, 1],
      [9, 13, CRATE_KIND.BARRIER, 1], [10, 26, CRATE_KIND.BARRIER, 1],
      [29, 13, CRATE_KIND.BARRIER, 1], [30, 26, CRATE_KIND.BARRIER, 1],
      [13, 9, CRATE_KIND.BARRIER, 0], [26, 10, CRATE_KIND.BARRIER, 0],
      [13, 29, CRATE_KIND.BARRIER, 0], [26, 30, CRATE_KIND.BARRIER, 0],
      [8, 18, CRATE_KIND.BARRIER, 1], [31, 21, CRATE_KIND.BARRIER, 1],
      [18, 8, CRATE_KIND.BARRIER, 0], [21, 31, CRATE_KIND.BARRIER, 0],
      [14, 18, CRATE_KIND.CRATE, 0], [25, 18, CRATE_KIND.CRATE, 0],
      [14, 21, CRATE_KIND.CRATE, 0], [25, 21, CRATE_KIND.CRATE, 0],
      [18, 14, CRATE_KIND.CRATE, 0], [21, 14, CRATE_KIND.CRATE, 0],
      [18, 25, CRATE_KIND.CRATE, 0], [21, 25, CRATE_KIND.CRATE, 0],
      [8, 8, CRATE_KIND.CRATE, 0], [31, 8, CRATE_KIND.CRATE, 0],
      [8, 31, CRATE_KIND.CRATE, 0], [31, 31, CRATE_KIND.CRATE, 0],
      [12, 8, CRATE_KIND.CRATE, 0], [27, 8, CRATE_KIND.CRATE, 0],
      [12, 31, CRATE_KIND.CRATE, 0], [27, 31, CRATE_KIND.CRATE, 0],
    ];
    for (const [cx, cy, k, r] of rigCover) tryPlaceCover(cx + off, cy + off, k, r);

    if (off > 0) {
      const outerTanks = [
        [2, 2, 4, 4, 0], [S - 6, 2, 4, 4, 1], [2, S - 6, 4, 4, 2], [S - 6, S - 6, 4, 4, 3],
      ];
      for (const [x, y, w, h, st] of outerTanks) addBuilding('oiltank', x, y, w, h, { style: st });
      const outerMods = [
        [12, 2, 4, 3, 0], [S - 16, 2, 4, 3, 1], [12, S - 5, 4, 3, 2], [S - 16, S - 5, 4, 3, 3],
        [2, 12, 4, 3, 1], [2, S - 15, 4, 3, 2], [S - 6, 12, 4, 3, 3], [S - 6, S - 15, 4, 3, 0],
      ];
      for (const [x, y, w, h, st] of outerMods) addBuilding('rigmodule', x, y, w, h, { style: st });
      for (const [x, y, w, h, st] of [[20, 3, 2, 2, 0], [S - 22, S - 5, 2, 2, 1], [3, 20, 2, 2, 2], [S - 5, S - 22, 2, 2, 0]]) {
        addBuilding('flarestack', x, y, w, h, { style: st });
      }
    }

  } else if (theme === 'office') {
    // -----------------------------------------------------------------------
    // Theme 4: Office Floor — Ceiling-less Walkable Rooms & Thin Drywall Partitions
    // Guaranteed 2-tile wide open doorways connecting rooms into 3-tile main hallways
    // -----------------------------------------------------------------------
    const addDrywallSegment = (x0, y0, x1, y1, door0, door1) => {
      const isHoriz = y0 === y1;
      if (isHoriz) {
        const y = y0;
        for (let x = x0; x <= x1; x++) {
          if (isReservedForBase(x, y)) continue;
          if (x >= door0 && x <= door1) continue; // Guaranteed 2-tile wide open doorway
          map.set(x, y, TILE.WALL);
        }
        map.buildings.push({ kind: 'compound_wall', x: x0, y, w: x1 - x0 + 1, h: 1, rot: 0, style: 0 });
      } else {
        const x = x0;
        for (let y = y0; y <= y1; y++) {
          if (isReservedForBase(x, y)) continue;
          if (y >= door0 && y <= door1) continue; // Guaranteed 2-tile wide open doorway
          map.set(x, y, TILE.WALL);
        }
        map.buildings.push({ kind: 'compound_wall', x, y: y0, w: 1, h: y1 - y0 + 1, rot: 1, style: 0 });
      }
    };

    // 1. Breakroom & Vending Lounge (Top-Right: 21+off..31+off, 8+off..17+off)
    addDrywallSegment(21 + off, 8 + off, 31 + off, 8 + off, 28 + off, 29 + off);
    addDrywallSegment(21 + off, 8 + off, 21 + off, 17 + off, 12 + off, 13 + off);
    addDrywallSegment(21 + off, 17 + off, 31 + off, 17 + off, 25 + off, 26 + off);

    // Vending machines along breakroom north wall tiles, backed by/marked as TILE.WALL
    map.set(24 + off, 8 + off, TILE.WALL);
    map.set(25 + off, 8 + off, TILE.WALL);
    map.buildings.push({ kind: 'office_vending', x: 24 + off, y: 8 + off, w: 1, h: 1, rot: 0, style: 0 });
    map.buildings.push({ kind: 'office_vending', x: 25 + off, y: 8 + off, w: 1, h: 1, rot: 0, style: 1 });

    // Breakroom cafe tables, coffee counter, water cooler
    tryPlaceCover(24 + off, 12 + off, CRATE_KIND.CRATE, 0);
    tryPlaceCover(28 + off, 12 + off, CRATE_KIND.CRATE, 0);
    tryPlaceCover(30 + off, 10 + off, CRATE_KIND.CRATE, 1);
    tryPlaceCover(28 + off, 15 + off, CRATE_KIND.CRATE, 0);
    map.buildings.push({ kind: 'office_plant', x: 30 + off, y: 15 + off, w: 1, h: 1, rot: 0, style: 0 });

    // 2. Top-Right Executive Corner Suite & Private Office (21+off..31+off, 2+off..7+off)
    addDrywallSegment(21 + off, 2 + off, 21 + off, 8 + off, 4 + off, 5 + off);
    addDrywallSegment(26 + off, 2 + off, 26 + off, 7 + off, 4 + off, 5 + off);
    tryPlaceCover(24 + off, 4 + off, CRATE_KIND.CAR, 0);
    tryPlaceCover(29 + off, 4 + off, CRATE_KIND.CAR, 0);
    tryPlaceCover(29 + off, 2 + off, CRATE_KIND.CRATE, 1);
    map.buildings.push({ kind: 'office_plant', x: 22 + off, y: 3 + off, w: 1, h: 1, rot: 0, style: 1 });

    // 3. Top-Left Reception Lobby & Executive Suite (2+off..10+off, 8+off..17+off)
    addDrywallSegment(2 + off, 8 + off, 10 + off, 8 + off, 5 + off, 6 + off);
    addDrywallSegment(10 + off, 8 + off, 10 + off, 17 + off, 12 + off, 13 + off);
    addDrywallSegment(2 + off, 17 + off, 10 + off, 17 + off, 5 + off, 6 + off);
    tryPlaceCover(6 + off, 12 + off, CRATE_KIND.CAR, 0);
    tryPlaceCover(3 + off, 10 + off, CRATE_KIND.CRATE, 1);
    tryPlaceCover(8 + off, 15 + off, CRATE_KIND.CRATE, 0);
    map.buildings.push({ kind: 'office_plant', x: 3 + off, y: 15 + off, w: 1, h: 1, rot: 0, style: 2 });

    // 4. Top-Left Copy/Mail Bay & North Office (11+off..17+off, 8+off..17+off)
    addDrywallSegment(11 + off, 17 + off, 17 + off, 17 + off, 13 + off, 14 + off);
    addDrywallSegment(17 + off, 8 + off, 17 + off, 17 + off, 12 + off, 13 + off);
    addDrywallSegment(11 + off, 8 + off, 17 + off, 8 + off, 13 + off, 14 + off);
    addDrywallSegment(17 + off, 2 + off, 17 + off, 8 + off, 4 + off, 5 + off);
    tryPlaceCover(14 + off, 11 + off, CRATE_KIND.CRATE, 0);
    tryPlaceCover(14 + off, 14 + off, CRATE_KIND.CRATE, 0);
    tryPlaceCover(12 + off, 12 + off, CRATE_KIND.BARRIER, 1);
    tryPlaceCover(14 + off, 4 + off, CRATE_KIND.CAR, 0);
    tryPlaceCover(12 + off, 3 + off, CRATE_KIND.CRATE, 1);

    // 5. Bottom-Left Executive Suite & Utility / IT Server Bay (2+off..17+off, 21+off..30+off)
    addDrywallSegment(2 + off, 21 + off, 10 + off, 21 + off, 5 + off, 6 + off);
    addDrywallSegment(11 + off, 21 + off, 17 + off, 21 + off, 13 + off, 14 + off);
    addDrywallSegment(10 + off, 21 + off, 10 + off, 30 + off, 25 + off, 26 + off);
    addDrywallSegment(17 + off, 21 + off, 17 + off, 30 + off, 25 + off, 26 + off);
    addDrywallSegment(10 + off, 30 + off, 17 + off, 30 + off, 13 + off, 14 + off);
    tryPlaceCover(6 + off, 25 + off, CRATE_KIND.CAR, 0);
    tryPlaceCover(3 + off, 23 + off, CRATE_KIND.CRATE, 1);
    tryPlaceCover(14 + off, 24 + off, CRATE_KIND.CRATE, 0);
    tryPlaceCover(14 + off, 27 + off, CRATE_KIND.CRATE, 0);
    tryPlaceCover(12 + off, 25 + off, CRATE_KIND.BARRIER, 1);
    map.buildings.push({ kind: 'office_plant', x: 3 + off, y: 28 + off, w: 1, h: 1, rot: 0, style: 3 });

    // 6. Bottom-Right Cubicle Bullpen (21+off..31+off, 21+off..32+off)
    addDrywallSegment(21 + off, 21 + off, 31 + off, 21 + off, 25 + off, 26 + off);
    addDrywallSegment(21 + off, 21 + off, 21 + off, 31 + off, 25 + off, 26 + off);
    addDrywallSegment(31 + off, 21 + off, 31 + off, 32 + off, 26 + off, 27 + off);
    addDrywallSegment(21 + off, 32 + off, 31 + off, 32 + off, 25 + off, 26 + off);

    // Bullpen workstation pods: dividers (BARRIER), desks (CAR), filing cabinets (CRATE)
    tryPlaceCover(24 + off, 24 + off, CRATE_KIND.BARRIER, 0);
    tryPlaceCover(25 + off, 24 + off, CRATE_KIND.CAR, 0);
    tryPlaceCover(24 + off, 25 + off, CRATE_KIND.CRATE, 1);

    tryPlaceCover(28 + off, 24 + off, CRATE_KIND.BARRIER, 0);
    tryPlaceCover(29 + off, 24 + off, CRATE_KIND.CAR, 0);
    tryPlaceCover(28 + off, 25 + off, CRATE_KIND.CRATE, 1);

    tryPlaceCover(24 + off, 28 + off, CRATE_KIND.BARRIER, 0);
    tryPlaceCover(25 + off, 28 + off, CRATE_KIND.CAR, 0);
    tryPlaceCover(24 + off, 29 + off, CRATE_KIND.CRATE, 1);

    tryPlaceCover(28 + off, 28 + off, CRATE_KIND.BARRIER, 0);
    tryPlaceCover(29 + off, 28 + off, CRATE_KIND.CAR, 0);
    tryPlaceCover(28 + off, 29 + off, CRATE_KIND.CRATE, 1);
    tryPlaceCover(26 + off, 26 + off, CRATE_KIND.CRATE, 0);
    map.buildings.push({ kind: 'office_plant', x: 22 + off, y: 22 + off, w: 1, h: 1, rot: 0, style: 0 });

    // 7. Hallway tactical cover & crossroad corner plant accents
    tryPlaceCover(14 + off, mid - 1, CRATE_KIND.BARRIER, 0);
    tryPlaceCover(25 + off, mid + 1, CRATE_KIND.BARRIER, 0);
    tryPlaceCover(mid - 1, 14 + off, CRATE_KIND.CRATE, 1);
    tryPlaceCover(mid + 1, 25 + off, CRATE_KIND.CRATE, 1);
    map.buildings.push({ kind: 'office_plant', x: mid - 2, y: mid - 2, w: 1, h: 1, rot: 0, style: 1 });
    map.buildings.push({ kind: 'office_plant', x: mid + 2, y: mid - 2, w: 1, h: 1, rot: 0, style: 2 });
    map.buildings.push({ kind: 'office_plant', x: mid - 2, y: mid + 2, w: 1, h: 1, rot: 0, style: 3 });
    map.buildings.push({ kind: 'office_plant', x: mid + 2, y: mid + 2, w: 1, h: 1, rot: 0, style: 0 });

    // 8. Large (56x56) Outer Ring Offices & Accents
    if (off > 0) {
      addDrywallSegment(12, 5, 22, 5, 16, 17);
      addDrywallSegment(S - 23, 5, S - 13, 5, S - 18, S - 17);
      tryPlaceCover(14, 3, CRATE_KIND.CAR, 0);
      tryPlaceCover(18, 3, CRATE_KIND.CRATE, 0);
      tryPlaceCover(S - 20, 3, CRATE_KIND.CAR, 0);
      tryPlaceCover(S - 16, 3, CRATE_KIND.CRATE, 0);

      addDrywallSegment(12, S - 6, 22, S - 6, 16, 17);
      addDrywallSegment(S - 23, S - 6, S - 13, S - 6, S - 18, S - 17);
      tryPlaceCover(14, S - 4, CRATE_KIND.CAR, 0);
      tryPlaceCover(18, S - 4, CRATE_KIND.CRATE, 0);
      tryPlaceCover(S - 20, S - 4, CRATE_KIND.CAR, 0);
      tryPlaceCover(S - 16, S - 4, CRATE_KIND.CRATE, 0);

      addDrywallSegment(5, 12, 5, 22, 16, 17);
      addDrywallSegment(5, S - 23, 5, S - 13, S - 18, S - 17);
      tryPlaceCover(3, 14, CRATE_KIND.CAR, 1);
      tryPlaceCover(3, 18, CRATE_KIND.CRATE, 1);
      tryPlaceCover(3, S - 20, CRATE_KIND.CAR, 1);
      tryPlaceCover(3, S - 16, CRATE_KIND.CRATE, 1);

      addDrywallSegment(S - 6, 12, S - 6, 22, 16, 17);
      addDrywallSegment(S - 6, S - 23, S - 6, S - 13, S - 18, S - 17);
      tryPlaceCover(S - 4, 14, CRATE_KIND.CAR, 1);
      tryPlaceCover(S - 4, 18, CRATE_KIND.CRATE, 1);
      tryPlaceCover(S - 4, S - 20, CRATE_KIND.CAR, 1);
      tryPlaceCover(S - 4, S - 16, CRATE_KIND.CRATE, 1);

      map.buildings.push({ kind: 'office_plant', x: 6, y: 6, w: 1, h: 1, rot: 0, style: 1 });
      map.buildings.push({ kind: 'office_plant', x: S - 7, y: 6, w: 1, h: 1, rot: 0, style: 2 });
      map.buildings.push({ kind: 'office_plant', x: 6, y: S - 7, w: 1, h: 1, rot: 0, style: 3 });
      map.buildings.push({ kind: 'office_plant', x: S - 7, y: S - 7, w: 1, h: 1, rot: 0, style: 0 });
    }
  }

  // Symmetric tactical barricades outside all base portals & along avenues
  const portalCover = [
    [13 + off, mid - 1, CRATE_KIND.CRATE, 0], [13 + off, mid + 2, CRATE_KIND.CRATE, 0],
    [26 + off, mid - 1, CRATE_KIND.CRATE, 0], [26 + off, mid + 2, CRATE_KIND.CRATE, 0],
    [mid - 1, 13 + off, CRATE_KIND.BARRIER, 0], [mid + 2, 26 + off, CRATE_KIND.BARRIER, 0],
  ];
  for (const b of map.bases) {
    if (b.side === 'W') {
      portalCover.push([b.x1 + 3, b.y0 + 1, CRATE_KIND.BARRIER, 1], [b.x1 + 3, b.y1 - 1, CRATE_KIND.BARRIER, 1]);
    } else if (b.side === 'E') {
      portalCover.push([b.x0 - 3, b.y0 + 1, CRATE_KIND.BARRIER, 1], [b.x0 - 3, b.y1 - 1, CRATE_KIND.BARRIER, 1]);
    } else if (b.side === 'N') {
      portalCover.push([b.x0 + 1, b.y1 + 3, CRATE_KIND.BARRIER, 0], [b.x1 - 1, b.y1 + 3, CRATE_KIND.BARRIER, 0]);
    } else if (b.side === 'S') {
      portalCover.push([b.x0 + 1, b.y0 - 3, CRATE_KIND.BARRIER, 0], [b.x1 - 1, b.y0 - 3, CRATE_KIND.BARRIER, 0]);
    }
  }
  for (const [cx, cy, kind, rot] of portalCover) {
    tryPlaceCover(cx, cy, kind, rot);
  }


  // -------------------------------------------------------------------------
  // Connectivity & Reachability Verification
  // -------------------------------------------------------------------------
  const startBase = map.bases[0];
  const df = map.distanceField(Math.floor(startBase.flagX), Math.floor(startBase.flagY));
  const centerReach = [[S / 2, S / 2], [S / 2 - 1, S / 2 - 1], [S / 2 - 1, S / 2], [S / 2, S / 2 - 1]]
    .some(([x, y]) => df[map.idx(x, y)] >= 0);
  if (!centerReach) return null;

  for (const b of map.bases) {
    if (df[map.idx(Math.floor(b.flagX), Math.floor(b.flagY))] < 0) return null;
  }

  const fallbackKind = theme === 'japan' ? 'sakura' : theme === 'oilrig' ? 'pipestack' : (theme === 'office' ? 'office_plant' : 'dead_tree');
  for (let y = 1; y < S - 1; y++) {
    for (let x = 1; x < S - 1; x++) {
      const gt = map.getGround(x, y);
      if (gt === GROUND.WATER || gt === GROUND.OCEAN_HOLE) continue;
      if (map.get(x, y) === TILE.FLOOR && df[map.idx(x, y)] < 0) {
        map.set(x, y, TILE.WALL);
        map.buildings.push({ kind: fallbackKind, x, y, w: 1, h: 1, rot: 0, style: 0 });
      }
    }
  }

  for (let i = 0; i < map.variant.length; i++) map.variant[i] = Math.floor(rng() * 256);
  map.seed = seed;
  return map;
}
