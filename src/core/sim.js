// Deterministic simultaneous-turn simulation. No rendering code lives here: the renderer
// reads state and drains `events` every frame. Everything is plain data so a turn can be
// snapshotted and replayed exactly.
import {
  TICK, WALL_H, LOW_H, ROBOT_RADIUS, SIGHT_RANGE, GRAVITY, TURN_RATE, TILE, CRATE_HP,
  WEAPONS, CLASSES, STANCE_TIME, CROUCH_SPEED, FLAG_SPEED, HOSTAGE_SPEED, HOSTAGE_HP,
  STORM_DIRECTIONS, STORM_COLLAPSE_TIME, AIRSTRIKE_RADIUS,
  ELECTROBOT_RANGE, ELECTROBOT_COOLDOWN, ELECTROBOT_DMG_FRAC,
} from './config.js';
import { mulberry32 } from './map.js';

const TAU = Math.PI * 2;
export const angleDiff = (a, b) => {
  let d = (b - a) % TAU;
  if (d > Math.PI) d -= TAU;
  if (d < -Math.PI) d += TAU;
  return d;
};

export const HOSTAGE_H = 1.0;
export function bodyHeight(e) {
  if (e.kind === 'hostage') return HOSTAGE_H;
  const h = CLASSES[e.cls].height;
  return e.stance === 'crouch' ? h * 0.68 : h;
}
export const centerZ = (e) => bodyHeight(e) * 0.6;
export function muzzleZ(r) {
  const h = CLASSES[r.cls].height;
  return r.stance === 'crouch' ? h * 0.6 : h * 0.72;
}
export function eyeZ(r) {
  const h = CLASSES[r.cls].height;
  return r.stance === 'crouch' ? h * 0.64 : h * 0.9;
}
export function speedOf(r, stance = r.stance, carrying = r.carrying) {
  let s = CLASSES[r.cls].speed;
  if (stance === 'crouch') s *= CROUCH_SPEED;
  if (carrying != null) s *= FLAG_SPEED;
  return s;
}

export const GRENADE_GRAVITY = GRAVITY * 2.4;

// Fast high-arc mortar lob so Grenadiers lob grenades quickly over any building or wall.
export function grenadeLaunch(mx, my, mz, tx, ty) {
  const d = Math.hypot(tx - mx, ty - my);
  const T = Math.max(1.05, 0.86 + d * 0.025);
  return { vx: (tx - mx) / T, vy: (ty - my) / T, vz: (0.05 - mz + 0.5 * GRENADE_GRAVITY * T * T) / T, T };
}

// Evaluates a high-arc grenade lob trajectory against 3D map geometry.
// High-arc grenades lob cleanly over intervening houses, trailers, walls and crates,
// only blocked if the target tile itself is inside a solid wall/building.
export function checkGrenadeArc(map, mx, my, mz, tx, ty, steps = 32) {
  const v = grenadeLaunch(mx, my, mz, tx, ty);
  const points = [[mx, my, mz]];
  for (let i = 1; i <= steps; i++) {
    const t = (v.T * i) / steps;
    const nx = mx + v.vx * t;
    const ny = my + v.vy * t;
    const nz = Math.max(0.04, mz + v.vz * t - 0.5 * GRENADE_GRAVITY * t * t);
    points.push([nx, ny, nz]);
  }
  const destTile = map.get(Math.floor(tx), Math.floor(ty));
  if (destTile === TILE.WALL) {
    return { points, blocked: true, hitPoint: [tx, ty, WALL_H], blockerTile: TILE.WALL, ...v };
  }
  return { points, blocked: false, hitPoint: [tx, ty, 0.05], blockerTile: null, ...v };
}

// Splits a movement path into the reachable portion within `budget` seconds (yellowPts)
// and the overflow portion beyond `budget` seconds (grayPts).
export function splitMovePathByTime(r, fromSt, path, budget) {
  const startPt = [fromSt.x, fromSt.y];
  if (!path || !path.length) {
    return { yellowPts: [], grayPts: [], waypointTimedOut: [], cutoffPoint: null };
  }
  if (budget <= 1e-4) {
    const grayPts = [startPt, ...path.map(p => [p.x + 0.5, p.y + 0.5])];
    return {
      yellowPts: [],
      grayPts,
      waypointTimedOut: path.map(() => true),
      cutoffPoint: { x: fromSt.x, y: fromSt.y, heading: fromSt.heading },
    };
  }
  const sp = speedOf(r, fromSt.stance, fromSt.carrying);
  let x = fromSt.x, y = fromSt.y, h = fromSt.heading;
  let rem = budget;
  const yellowPts = [startPt];
  const grayPts = [];
  const waypointTimedOut = [];
  let cutoffPoint = null;
  let timedOut = false;

  for (const p of path) {
    const tx = p.x + 0.5, ty = p.y + 0.5;
    if (timedOut) {
      grayPts.push([tx, ty]);
      waypointTimedOut.push(true);
      continue;
    }
    const d = Math.hypot(tx - x, ty - y);
    if (d < 1e-4) {
      yellowPts.push([tx, ty]);
      waypointTimedOut.push(false);
      continue;
    }
    const a = Math.atan2(ty - y, tx - x);
    const diff = angleDiff(h, a);
    const ad = Math.abs(diff);
    const turnT = Math.max(0, ad - 1.2) / TURN_RATE;
    const moveT = d / sp;
    if (rem >= turnT + moveT - 1e-5) {
      rem -= (turnT + moveT);
      yellowPts.push([tx, ty]);
      waypointTimedOut.push(false);
      const turned = Math.min(ad, Math.max(0, ad - 1.2) + TURN_RATE * moveT);
      h = h + Math.sign(diff) * turned;
      x = tx; y = ty;
    } else {
      const moveRem = Math.max(0, rem - turnT);
      const distMoved = Math.min(d, moveRem * sp);
      const cx = x + (tx - x) / d * distMoved;
      const cy = y + (ty - y) / d * distMoved;
      if (distMoved > 1e-4) yellowPts.push([cx, cy]);
      grayPts.push([cx, cy], [tx, ty]);
      waypointTimedOut.push(true);
      const turned = Math.min(ad, TURN_RATE * Math.max(0, rem));
      cutoffPoint = { x: cx, y: cy, heading: h + Math.sign(diff) * turned };
      timedOut = true;
      rem = 0;
    }
  }
  return {
    yellowPts: yellowPts.length >= 2 ? yellowPts : [],
    grayPts: grayPts.length >= 2 ? grayPts : [],
    waypointTimedOut,
    cutoffPoint,
  };
}

// ---------------------------------------------------------------------------
// Planning helpers (shared by UI and AI)
// ---------------------------------------------------------------------------
export function orderDuration(r, o, st) {
  const cls = CLASSES[r.cls];
  const w = WEAPONS[cls.weapon];
  switch (o.type) {
    case 'move': {
      let x = st.x, y = st.y, h = st.heading, dur = 0;
      const sp = speedOf(r, st.stance, st.carrying);
      for (const p of o.path) {
        const tx = p.x + 0.5, ty = p.y + 0.5;
        const d = Math.hypot(tx - x, ty - y);
        if (d < 1e-4) continue;
        const a = Math.atan2(ty - y, tx - x);
        const diff = angleDiff(h, a);
        const ad = Math.abs(diff);
        const turnT = Math.max(0, ad - 1.2) / TURN_RATE;
        const moveT = d / sp;
        dur += turnT + moveT;
        const turned = Math.min(ad, Math.max(0, ad - 1.2) + TURN_RATE * moveT);
        h = h + Math.sign(diff) * turned;
        x = tx; y = ty;
      }
      return { dur, end: { ...st, x, y, heading: h } };
    }
    case 'fire': {
      const a = Math.atan2(o.ty - st.y, o.tx - st.x);
      const shots = o.shots ?? w.shots;
      const dur = Math.abs(angleDiff(st.heading, a)) / TURN_RATE + w.aimTime + (shots - 1) * w.interval + 0.2;
      return { dur, end: { ...st, heading: a, ammo: st.ammo - (w.ammo !== undefined ? shots : 0) } };
    }
    case 'wait': return { dur: o.dur, end: { ...st } };
    case 'stance': return { dur: STANCE_TIME, end: { ...st, stance: o.stance } };
    case 'overwatch': return { dur: o.dur, end: { ...st, heading: o.angle } };
  }
  return { dur: 0, end: st };
}

export function projectTimeline(r, orders, turnTime = Infinity) {
  let st = { x: r.x, y: r.y, heading: r.heading, stance: r.stance, carrying: r.carrying, ammo: r.ammo };
  let t = 0;
  const segs = [];
  for (const o of orders) {
    const { dur, end } = orderDuration(r, o, st);
    segs.push({ order: o, start: t, end: t + dur, from: st, to: end });
    t += dur; st = end;
  }
  let endState = st;
  if (t > turnTime) endState = stateAtTime(r, segs, turnTime);
  return { segs, total: t, final: st, endState };
}

export function stateAtTime(r, segs, time) {
  let base = { x: r.x, y: r.y, heading: r.heading, stance: r.stance, carrying: r.carrying, ammo: r.ammo };
  if (!segs.length) return base;
  for (const s of segs) {
    if (time > s.end) continue;
    if (time <= s.start) return s.from;
    if (s.order.type !== 'move') return s.from;
    const split = splitMovePathByTime(r, s.from, s.order.path, time - s.start);
    if (split.cutoffPoint) {
      return { ...s.from, x: split.cutoffPoint.x, y: split.cutoffPoint.y, heading: split.cutoffPoint.heading };
    }
    return s.to;
  }
  return segs[segs.length - 1].to;
}

// ---------------------------------------------------------------------------
export class Sim {
  constructor(opts) {
    this.map = opts.map;
    this.mode = opts.mode;
    this.turnTime = opts.turnTime;
    this.turnLimit = opts.turnLimit;
    this.capLimit = opts.capLimit || 2;
    this.friendlyFire = opts.friendlyFire !== undefined ? !!opts.friendlyFire : true;
    this.carePackageMode = opts.carePackages || 'random';
    this.rng = mulberry32((opts.seed ^ 0x9e3779b9) >>> 0);
    this.teams = opts.teams.map((t, i) => ({
      id: i, name: t.name, color: t.color, css: t.css, control: t.control,
      difficulty: t.difficulty || 'normal', score: 0, kills: 0, losses: 0, eliminated: false,
      airStrikes: 0, pendingAirStrikes: [], roboHounds: 0, electroBots: 0,
    }));
    this.robots = []; this.projectiles = []; this.flags = []; this.hostages = []; this.treasures = [];
    this.healthKits = [];
    this.carePackages = [];
    this.scheduledPackage = null;
    this.activeAirStrikes = [];
    this.stormDir = null;
    this.stormWarningTiles = [];
    this.stormCollapsedThisTurn = false;
    this.events = [];
    this.turn = 1; this.time = 0; this.nextId = 1; this.over = false; this.winner = null;

    const S = this.map.w;
    const TRAITS = ['sneaky', 'aggressive', 'patient', 'scavenger', 'tactical'];
    opts.teams.forEach((t, ti) => {
      t.robots.forEach((rd, k) => {
        const sp = this.map.spawns[ti][k];
        const cls = CLASSES[rd.cls];
        const w = WEAPONS[cls.weapon];
        const x = sp.x + 0.5, y = sp.y + 0.5;
        const trait = t.control === 'ai'
          ? (rd.trait || TRAITS[(k + ti * 2 + Math.floor(this.rng() * TRAITS.length)) % TRAITS.length])
          : null;
        this.robots.push({
          kind: 'robot', id: this.nextId++, team: ti, cls: rd.cls, name: rd.name, trait,
          x, y, heading: Math.atan2(S / 2 - y, S / 2 - x), hp: cls.hp, maxHp: cls.hp,
          stance: 'stand', alive: true, ammo: w.ammo ?? Infinity, maxAmmo: w.ammo ?? Infinity, carrying: null,
          orders: [], oi: 0, os: null, moving: false, shielded: false, dist: 0, kills: 0, dmgDealt: 0,
        });

      });
    });
    this.setupMode();
  }

  // ---- symmetric helpers for objective placement
  symPoints(x, y) {
    const S = this.map.w;
    if (this.teams.length === 2) return [[x, y], [S - 1 - x, S - 1 - y]];
    const out = [[x, y]]; let cx = x, cy = y;
    for (let i = 0; i < 3; i++) { const nx = S - 1 - cy, ny = cx; cx = nx; cy = ny; out.push([cx, cy]); }
    return out;
  }

  setupMode() {
    const map = this.map, S = map.w;
    if (this.mode === 'ctf') {
      for (const b of map.bases) this.flags.push({ team: b.team, x: b.flagX, y: b.flagY, state: 'home', carrier: null });
    } else if (this.mode === 'hostage') {
      const n = this.teams.length === 2 ? 4 : 6;
      for (let k = 0; k < n; k++) {
        const a = (k / n) * TAU;
        let x = S / 2 + Math.cos(a) * 1.8, y = S / 2 + Math.sin(a) * 1.8;
        if (!map.walkable(Math.floor(x), Math.floor(y))) { x = S / 2; y = S / 2; }
        this.hostages.push({
          kind: 'hostage', id: 1000 + k, x, y, heading: a + Math.PI, hp: HOSTAGE_HP, maxHp: HOSTAGE_HP,
          alive: true, state: 'free', leader: null, trail: [], moving: false,
        });
      }
    } else if (this.mode === 'treasure') {
      const target = this.teams.length === 2 ? 10 : 12;
      const used = new Set();
      let guard = 0;
      while (this.treasures.length < target && guard++ < 2000) {
        const x = 2 + Math.floor(this.rng() * (S - 4)), y = 2 + Math.floor(this.rng() * (S - 4));
        const pts = this.symPoints(x, y);
        if (!pts.every(([a, b]) => map.walkable(a, b) && !used.has(a + ',' + b))) continue;
        if (map.bases.some(b => Math.hypot(b.cx - x, b.cy - y) < 8)) continue;
        for (const [a, b] of pts) { used.add(a + ',' + b); this.treasures.push({ id: 2000 + this.treasures.length, x: a + 0.5, y: b + 0.5, taken: false }); }
      }
    } else if (this.mode === 'storm') {
      this.stormDir = STORM_DIRECTIONS[Math.floor(this.rng() * STORM_DIRECTIONS.length)];
      this.computeStormWarningTiles();
      this.log(`⚡ STORM WARNING: Arena collapsing from ${this.stormDir}! Evacuate red sectors!`);
    }
  }

  // Computes the next slice of non-pit tiles from `this.stormDir` slated to collapse this round.
  computeStormWarningTiles() {
    this.stormWarningTiles = [];
    this.stormCollapsedThisTurn = false;
    if (this.mode !== 'storm' || !this.stormDir) return;
    const W = this.map.w, H = this.map.h;
    const dirVecMap = {
      Top: [0, 1],
      Bottom: [0, -1],
      Left: [1, 0],
      Right: [-1, 0],
      TopLeft: [0.7071, 0.7071],
      TopRight: [-0.7071, 0.7071],
      BottomLeft: [0.7071, -0.7071],
      BottomRight: [-0.7071, -0.7071],
    };
    const [vx, vy] = dirVecMap[this.stormDir] || [0, 1];
    const candidates = [];
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        if (this.map.get(x, y) === TILE.PIT) continue;
        const proj = (x + 0.5) * vx + (y + 0.5) * vy;
        candidates.push({ x, y, proj });
      }
    }
    if (!candidates.length) return;
    candidates.sort((a, b) => a.proj - b.proj);
    // Advance ~3.2m along the storm front per round (approx 110-140 tiles per round)
    const minProj = candidates[0].proj;
    const bandWidth = (this.stormDir.length > 6) ? 3.8 : 3.0;
    for (const c of candidates) {
      if (c.proj <= minProj + bandWidth) {
        this.stormWarningTiles.push([c.x, c.y]);
      } else {
        break;
      }
    }
  }

  collapseStormZone() {
    if (this.stormCollapsedThisTurn || !this.stormWarningTiles.length) return;
    this.stormCollapsedThisTurn = true;
    const collapsed = [];
    for (const [tx, ty] of this.stormWarningTiles) {
      this.map.set(tx, ty, TILE.PIT);
      collapsed.push([tx, ty]);
    }
    // Demolish any multi-tile building/house/structure whose footprint overlaps a collapsed pit tile
    // so that when the 3D building mesh disappears, no invisible wall tiles remain on adjacent squares.
    if (this.map.buildings) {
      for (const b of this.map.buildings) {
        if (b.demolished || b.kind === 'compound_wall') continue;
        let touchesPit = false;
        for (let by = b.y; by < b.y + b.h && !touchesPit; by++) {
          for (let bx = b.x; bx < b.x + b.w; bx++) {
            if (this.map.get(bx, by) === TILE.PIT) { touchesPit = true; break; }
          }
        }
        if (touchesPit) {
          b.demolished = true;
          for (let by = b.y; by < b.y + b.h; by++) {
            for (let bx = b.x; bx < b.x + b.w; bx++) {
              if (this.map.get(bx, by) === TILE.WALL) {
                this.map.set(bx, by, TILE.FLOOR);
              }
            }
          }
        }
      }
    }
    this.emit({ type: 'stormCollapse', tiles: collapsed, dir: this.stormDir });
    this.log(`🌋 SECTOR COLLAPSED (${this.stormDir})! ${collapsed.length} tiles fell into the spike pit!`);
    // Any robot or hostage currently standing on a pit tile falls onto the spikes immediately
    for (const r of this.robots) {
      if (r.alive && this.map.tileAtWorld(r.x, r.y) === TILE.PIT) {
        this.killInPit(r);
      }
    }
    for (const h of this.hostages) {
      if (h.alive && this.map.tileAtWorld(h.x, h.y) === TILE.PIT) {
        h.hp = 0; h.alive = false; h.state = 'dead'; h.leader = null;
        this.emit({ type: 'death', id: h.id, x: h.x, y: h.y, team: -1, cls: 'hostage', weapon: 'pit' });
      }
    }
    // Remove any health kits or care packages that fell into the pit
    this.healthKits = this.healthKits.filter(k => !k.taken && this.map.tileAtWorld(k.x, k.y) !== TILE.PIT);
    for (const cp of this.carePackages) {
      if (!cp.taken && this.map.tileAtWorld(cp.x, cp.y) === TILE.PIT) cp.taken = true;
    }
  }

  killInPit(r) {
    if (!r.alive) return;
    r.hp = 0; r.alive = false;
    r.orders = []; r.oi = 0; r.os = null; r.moving = false;
    this.teams[r.team].losses++;
    this.emit({ type: 'pitFall', id: r.id, x: r.x, y: r.y, team: r.team, cls: r.cls });
    this.emit({ type: 'death', id: r.id, x: r.x, y: r.y, team: r.team, cls: r.cls, weapon: 'pit', pit: true });
    this.log(`${r.name} (${this.teams[r.team].name}) plunged into the pit of spikes!`, r.team);
    if (r.carrying != null) {
      const f = this.flags.find(fl => fl.team === r.carrying);
      if (f) {
        const b = this.map.baseOfTeam(f.team);
        f.state = 'home'; f.carrier = null; f.x = b.flagX; f.y = b.flagY;
        this.emit({ type: 'flag', what: 'return', team: f.team });
      }
      r.carrying = null;
    }
    for (const h of this.hostages) if (h.leader === r.id) { h.leader = null; h.state = 'free'; h.trail = []; }
  }

  // Deploy an autonomous RoboHound from the team's home base during planning
  deployRoboHound(teamId, tx, ty) {
    const team = this.teams[teamId];
    if (!team || !(team.roboHounds > 0)) return null;
    if (!this.map.walkable(tx, ty)) return null;
    const x = tx + 0.5, y = ty + 0.5;
    if (!this.map.inBase(teamId, x, y)) return null;
    if (this.robots.some(r => r.alive && Math.hypot(r.x - x, r.y - y) < 0.65)) return null;
    team.roboHounds--;
    const S = this.map.w;
    const cls = CLASSES.robohound;
    const idx = this.robots.filter(u => u.team === teamId && u.cls === 'robohound').length + 1;
    const unit = {
      kind: 'robot', id: this.nextId++, team: teamId, cls: 'robohound',
      name: `RoboHound-${idx}`,
      x, y, heading: Math.atan2(S / 2 - y, S / 2 - x),
      hp: cls.hp, maxHp: cls.hp, stance: 'stand', alive: true,
      ammo: Infinity, carrying: null, orders: [], oi: 0, os: null,
      moving: false, dist: 0, kills: 0, dmgDealt: 0,
      autonomous: true,
    };
    this.robots.push(unit);
    this.emit({ type: 'unitDeployed', unit });
    this.log(`🐕 ${team.name} deployed ${unit.name} at base!`, teamId);
    return unit;
  }

  // Deploy a camouflaged stationary ElectroBot sentry anywhere walkable on the map during planning
  deployElectroBot(teamId, tx, ty) {
    const team = this.teams[teamId];
    if (!team || !(team.electroBots > 0)) return null;
    if (!this.map.walkable(tx, ty)) return null;
    const x = tx + 0.5, y = ty + 0.5;
    if (this.robots.some(r => r.alive && Math.hypot(r.x - x, r.y - y) < 0.65)) return null;
    team.electroBots--;
    const S = this.map.w;
    const cls = CLASSES.electrobot;
    const idx = this.robots.filter(u => u.team === teamId && u.cls === 'electrobot').length + 1;
    const unit = {
      kind: 'robot', id: this.nextId++, team: teamId, cls: 'electrobot',
      name: `ElectroBot-${idx}`,
      x, y, heading: Math.atan2(S / 2 - y, S / 2 - x),
      hp: cls.hp, maxHp: cls.hp, stance: 'stand', alive: true,
      ammo: Infinity, carrying: null, orders: [], oi: 0, os: null,
      moving: false, dist: 0, kills: 0, dmgDealt: 0,
      autonomous: true, revealed: false, zapCd: 0,
    };
    this.robots.push(unit);
    this.emit({ type: 'unitDeployed', unit });
    this.log(`⚡ ${team.name} deployed a camouflaged ${unit.name}!`, teamId);
    return unit;
  }

  entity(id) {
    if (id >= 1000) return this.hostages.find(h => h.id === id);
    return this.robots.find(r => r.id === id);
  }
  emit(e) { this.events.push(e); }
  log(text, team = null) { this.emit({ type: 'log', text, team, turn: this.turn }); }

  // ---------------------------------------------------------------------------
  // Visibility & Tile Fog-of-War
  canSee(a, b) {
    if (!a.alive || !b.alive) return false;
    // Unrevealed enemy ElectroBot is camouflaged as a map prop and cannot be spotted as an enemy
    if (b.kind === 'robot' && b.cls === 'electrobot' && !b.revealed && b.team !== a.team) return false;
    const d = Math.hypot(b.x - a.x, b.y - a.y);
    if (d > SIGHT_RANGE) return false;
    const ez = eyeZ(a);
    if (!this.map.rayBlock(a.x, a.y, ez, b.x, b.y, centerZ(b))) return true;
    return !this.map.rayBlock(a.x, a.y, ez, b.x, b.y, bodyHeight(b) * 0.92);
  }

  teamVision(team) {
    const seen = new Set();
    const mine = this.robots.filter(r => r.team === team && r.alive);
    for (const e of [...this.robots, ...this.hostages]) {
      if (!e.alive || (e.kind === 'robot' && e.team === team)) continue;
      if (e.kind === 'robot' && e.cls === 'electrobot') {
        // Once ElectroBot reveals itself, it remains permanently visible and targetable until the end of the game!
        if (e.revealed) seen.add(e.id);
        continue;
      }
      if (mine.some(m => this.canSee(m, e))) seen.add(e.id);
    }
    return seen;
  }

  // Returns a Uint8Array(w * h) where 1 = currently visible to `team` (or array of teams).
  computeFovGrid(teams) {
    const teamList = Array.isArray(teams) ? teams : [teams];
    const { w, h } = this.map;
    const vis = new Uint8Array(w * h);
    const observers = this.robots.filter(r => r.alive && teamList.includes(r.team));
    for (const t of teamList) {
      const b = this.map.baseOfTeam(t);
      if (!b) continue;
      for (let y = Math.max(0, b.y0 - 1); y <= Math.min(h - 1, b.y1 + 1); y++) {
        for (let x = Math.max(0, b.x0 - 1); x <= Math.min(w - 1, b.x1 + 1); x++) {
          vis[y * w + x] = 1;
        }
      }
    }
    const R = Math.ceil(SIGHT_RANGE);
    for (const r of observers) {
      const ez = eyeZ(r);
      const rx = Math.floor(r.x), ry = Math.floor(r.y);
      const x0 = Math.max(0, rx - R), x1 = Math.min(w - 1, rx + R);
      const y0 = Math.max(0, ry - R), y1 = Math.min(h - 1, ry + R);
      for (let ty = y0; ty <= y1; ty++) {
        for (let tx = x0; tx <= x1; tx++) {
          const idx = ty * w + tx;
          if (vis[idx]) continue;
          const cx = tx + 0.5, cy = ty + 0.5;
          const dist = Math.hypot(cx - r.x, cy - r.y);
          if (dist > SIGHT_RANGE + 0.5) continue;
          if (dist < 1.5) { vis[idx] = 1; continue; }
          const blk = this.map.rayBlock(r.x, r.y, ez, cx, cy, 1.15, 0.22);
          if (!blk || (blk.tx === tx && blk.ty === ty)) {
            vis[idx] = 1;
          }
        }
      }
    }
    return vis;
  }

  // ---------------------------------------------------------------------------
  // Turn execution
  beginExecution() {
    this.time = 0;
    this.stormCollapsedThisTurn = false;
    for (const r of this.robots) { r.oi = 0; r.os = null; r.shielded = false; }
    this.emit({ type: 'turnStart', turn: this.turn });

    // Schedule Care Package airplane flyover based on Match Rules ('off', 'random' ~33%, or 'every')
    this.scheduledPackage = null;
    const shouldDropPackage = this.carePackageMode === 'every'
      ? true
      : this.carePackageMode === 'off'
        ? false
        : (this.rng() < 0.33);
    if (shouldDropPackage) {
      const candidates = [];
      const warnSet = new Set(this.stormWarningTiles.map(([x, y]) => `${x},${y}`));
      for (let y = 3; y < this.map.h - 3; y++) {
        for (let x = 3; x < this.map.w - 3; x++) {
          if (!this.map.walkable(x, y, false)) continue;
          if (warnSet.has(`${x},${y}`)) continue;
          if (this.map.bases.some(b => x >= b.x0 && x <= b.x1 && y >= b.y0 && y <= b.y1)) continue;
          candidates.push([x, y]);
        }
      }
      if (candidates.length) {
        const [tx, ty] = candidates[Math.floor(this.rng() * candidates.length)];
        const kinds = ['airstrike', 'robohound', 'electrobot'];
        const kind = kinds[Math.floor(this.rng() * kinds.length)];
        const spawnTime = 1.2 + this.rng() * 2.0; // between 1.2s and 3.2s into battle
        const angle = this.rng() * TAU;
        this.scheduledPackage = {
          id: 5000 + this.nextId++,
          x: tx + 0.5,
          y: ty + 0.5,
          kind,
          spawnTime,
          angle,
          spawned: false,
        };
      }
    }

    // Queue all pending Air Strikes ordered during planning (supports multiple per turn)
    this.activeAirStrikes = [];
    for (const t of this.teams) {
      const strikes = Array.isArray(t.pendingAirStrikes) ? [...t.pendingAirStrikes] : [];
      if (t.pendingAirStrike) { strikes.push(t.pendingAirStrike); t.pendingAirStrike = null; }
      t.pendingAirStrikes = [];
      strikes.forEach((strike, sIdx) => {
        const { x, y } = strike;
        const angle = this.rng() * TAU;
        const bombs = [];
        const numBombs = 14;
        const baseDelay = sIdx * 0.45;
        for (let i = 0; i < numBombs; i++) {
          const r = Math.sqrt(this.rng()) * (AIRSTRIKE_RADIUS - 0.8);
          const a = this.rng() * TAU;
          const bx = Math.max(1.5, Math.min(this.map.w - 1.5, x + Math.cos(a) * r));
          const by = Math.max(1.5, Math.min(this.map.h - 1.5, y + Math.sin(a) * r));
          const dropT = baseDelay + 0.8 + (i / numBombs) * 1.4 + this.rng() * 0.15;
          bombs.push({ bx, by, dropT, dropped: false });
        }
        this.activeAirStrikes.push({ team: t.id, x, y, radius: AIRSTRIKE_RADIUS, angle, bombs, startDelay: 0.25 + baseDelay, started: false });
      });
    }
  }

  // returns true while there is still something to simulate this turn
  step(dt = TICK) {
    const acting = this.time < this.turnTime;

    // Storm mode: collapse red warning sector at STORM_COLLAPSE_TIME (3.0s into battle)
    if (this.mode === 'storm' && !this.stormCollapsedThisTurn && this.time >= STORM_COLLAPSE_TIME) {
      this.collapseStormZone();
    }

    // Care Package airplane drop
    if (this.scheduledPackage && !this.scheduledPackage.spawned && this.time >= this.scheduledPackage.spawnTime) {
      this.scheduledPackage.spawned = true;
      const cp = {
        id: this.scheduledPackage.id,
        x: this.scheduledPackage.x,
        y: this.scheduledPackage.y,
        z: 14.0,
        kind: this.scheduledPackage.kind,
        angle: this.scheduledPackage.angle,
        landed: false,
        taken: false,
      };
      this.carePackages.push(cp);
      this.emit({ type: 'carePackageDrop', id: cp.id, x: cp.x, y: cp.y, angle: cp.angle });
      this.log(`✈ Supply aircraft inbound! Care Package descending at (${Math.floor(cp.x)}, ${Math.floor(cp.y)})!`);
    }

    // Update descending Care Packages
    for (const cp of this.carePackages) {
      if (cp.taken) continue;
      if (!cp.landed) {
        cp.z = Math.max(0, cp.z - 5.2 * dt);
        if (cp.z <= 0) {
          cp.z = 0;
          cp.landed = true;
          this.emit({ type: 'carePackageLanded', id: cp.id, x: cp.x, y: cp.y });
        }
      }
    }

    // Update active Air Strikes
    for (const as of this.activeAirStrikes) {
      if (!as.started && this.time >= (as.startDelay ?? 0.25)) {
        as.started = true;
        this.emit({ type: 'airStrikeStart', team: as.team, x: as.x, y: as.y, radius: as.radius, angle: as.angle });
        this.log(`🛩 ${this.teams[as.team].name} called in a Cluster Air Strike!`, as.team);
      }
      for (const b of as.bombs) {
        if (!b.dropped && this.time >= b.dropT) {
          b.dropped = true;
          this.projectiles.push({
            id: this.nextId++,
            type: 'airbomb',
            owner: -1,
            team: as.team,
            weapon: 'grenade',
            x: b.bx - Math.cos(as.angle) * 2.5,
            y: b.by - Math.sin(as.angle) * 2.5,
            z: 13.0,
            vx: Math.cos(as.angle) * 3.1,
            vy: Math.sin(as.angle) * 3.1,
            vz: -21.0,
            age: 0,
            enemyOnly: !this.friendlyFire,
          });
        }
      }
    }

    if (acting) {
      for (const r of this.robots) {
        const ox = r.x, oy = r.y;
        r.moving = false;
        if (r.alive) this.updateRobot(r, dt);
        else r.shielded = false;
        r.vx = dt > 0 ? (r.x - ox) / dt : 0;
        r.vy = dt > 0 ? (r.y - oy) / dt : 0;
      }
    } else {
      for (const r of this.robots) { r.moving = false; r.shielded = false; r.vx = 0; r.vy = 0; }
    }
    this.updateProjectiles(dt);
    this.updateHostages(dt);
    this.updatePickups();
    this.updateObjectives();
    this.time += dt;
    return this.time < this.turnTime || this.projectiles.length > 0;
  }

  endTurn() {
    for (const r of this.robots) { r.orders = []; r.oi = 0; r.os = null; r.moving = false; r.shielded = false; }
    for (const h of this.hostages) h.moving = false;
    this.checkVictory();
    if (!this.over) {
      this.turn++;
      if (this.mode === 'storm') {
        this.computeStormWarningTiles();
      }
    }
    this.time = 0;
  }

  turnToward(r, want, dt) {
    const d = angleDiff(r.heading, want);
    const m = TURN_RATE * dt;
    r.heading += Math.max(-m, Math.min(m, d));
    return Math.abs(d) - m;
  }

  updateRobot(r, dt) {
    r.shielded = false;
    if (r.cls === 'robohound') {
      this.updateRoboHound(r, dt);
      return;
    }
    if (r.cls === 'electrobot') {
      this.updateElectroBot(r, dt);
      return;
    }
    if (r.oi >= r.orders.length) return;
    const o = r.orders[r.oi];
    if (!r.os) r.os = { t: 0 };
    if (o.type === 'wait') r.shielded = true;
    const done = this.execOrder(r, o, dt);
    r.os.t += dt;
    if (done) { r.oi++; r.os = null; }
  }

  // Autonomous four-legged hunter-killer dog: hunts nearest enemy, barks periodically, explodes on contact
  updateRoboHound(r, dt) {
    if (r.barkCd === undefined) r.barkCd = 1.1 + this.rng() * 1.8;
    r.barkCd -= dt;
    if (r.barkCd <= 0) {
      r.barkCd = 2.6 + this.rng() * 2.2;
      this.emit({ type: 'houndBark', id: r.id, x: r.x, y: r.y });
    }

    const enemies = this.robots.filter(e => e.alive && e.team !== r.team && !(e.cls === 'electrobot' && !e.revealed));
    if (!enemies.length) return;
    enemies.sort((a, b) => Math.hypot(a.x - r.x, a.y - r.y) - Math.hypot(b.x - r.x, b.y - r.y));
    const target = enemies[0];

    // Check immediate contact detonation with any enemy robot
    const contact = this.robots.find(e => e.alive && e.team !== r.team && Math.hypot(e.x - r.x, e.y - r.y) <= 0.78);
    if (contact) {
      this.detonateRoboHound(r, contact);
      return;
    }

    if (!r.os) r.os = { repathT: 0, path: null, wp: 0, tgtTile: '' };
    r.os.repathT -= dt;
    const gx = Math.floor(target.x), gy = Math.floor(target.y);
    const tgtKey = `${gx},${gy}`;
    if (r.os.repathT <= 0 || !r.os.path || r.os.tgtTile !== tgtKey) {
      r.os.repathT = 0.25;
      r.os.tgtTile = tgtKey;
      const sx = Math.floor(r.x), sy = Math.floor(r.y);
      r.os.path = this.map.findPath(sx, sy, gx, gy, { canCrossWater: false }) || [{ x: gx, y: gy }];
      r.os.wp = 0;
    }

    let budget = speedOf(r) * dt;
    while ( budget > 1e-6 ) {
      const nextPt = (r.os.path && r.os.wp < r.os.path.length)
        ? { x: r.os.path[r.os.wp].x + 0.5, y: r.os.path[r.os.wp].y + 0.5 }
        : { x: target.x, y: target.y };
      const dx = nextPt.x - r.x, dy = nextPt.y - r.y, d = Math.hypot(dx, dy);
      if (d < 1e-4) {
        if (r.os.path && r.os.wp < r.os.path.length) { r.os.wp++; continue; }
        break;
      }
      const want = Math.atan2(dy, dx);
      const ad = angleDiff(r.heading, want);
      const maxTurn = TURN_RATE * 2.2 * dt;
      r.heading += Math.max(-maxTurn, Math.min(maxTurn, ad));
      const step = Math.min(budget, d);
      r.x += (dx / d) * step;
      r.y += (dy / d) * step;
      r.moving = true;
      r.dist += step;
      budget -= step;

      if (this.map.tileAtWorld(r.x, r.y) === TILE.PIT) {
        this.killInPit(r);
        return;
      }
      const hitEnemy = this.robots.find(e => e.alive && e.team !== r.team && Math.hypot(e.x - r.x, e.y - r.y) <= 0.78);
      if (hitEnemy) {
        this.detonateRoboHound(r, hitEnemy);
        return;
      }
      if (step >= d - 1e-6 && r.os.path && r.os.wp < r.os.path.length) r.os.wp++;
    }
  }

  detonateRoboHound(hound, enemy) {
    if (!hound.alive) return;
    const bx = (hound.x + enemy.x) * 0.5, by = (hound.y + enemy.y) * 0.5;
    const grenadeDmg = WEAPONS.grenade.damage; // 48 damage (1 direct grenade hit)
    this.emit({ type: 'explosion', x: bx, y: by, z: 0.45, radius: WEAPONS.grenade.radius, weapon: 'hound_bomb' });
    this.log(`💥 ${hound.name} (${this.teams[hound.team].name}) detonated on ${enemy.name} (-${grenadeDmg} HP)!`, hound.team);
    // Deal damage equivalent to one direct grenade hit to the contacted enemy, then destroy the RoboHound itself
    if (enemy.alive) this.damage(enemy, grenadeDmg, hound, 'hound_bomb');
    if (hound.alive) this.damage(hound, hound.hp + 999, hound, 'hound_bomb');
  }

  // Stationary camouflaged Tesla sentry: 30% expanded range, 30% faster cooldown, zaps reach over obstacles!
  updateElectroBot(r, dt) {
    r.moving = false;
    r.zapCd = Math.max(0, (r.zapCd || 0) - dt);
    // Find living enemy robots within ELECTROBOT_RANGE squares centered on the ElectroBot (reaches over obstacles!)
    const inRange = this.robots.filter(e =>
      e.alive && e.team !== r.team &&
      Math.abs(e.x - r.x) <= ELECTROBOT_RANGE &&
      Math.abs(e.y - r.y) <= ELECTROBOT_RANGE
    );
    if (!inRange.length) return;
    inRange.sort((a, b) => Math.hypot(a.x - r.x, a.y - r.y) - Math.hypot(b.x - r.x, b.y - r.y));
    const target = inRange[0];

    // Reveal permanently once an enemy enters its range!
    if (!r.revealed) {
      r.revealed = true;
      this.emit({ type: 'electroReveal', id: r.id, x: r.x, y: r.y, team: r.team });
      this.log(`⚡ ${r.name} (${this.teams[r.team].name}) shed its camouflage and revealed itself!`, r.team);
    }

    const want = Math.atan2(target.y - r.y, target.x - r.x);
    this.turnToward(r, want, dt * 2.0);

    if (r.zapCd <= 0) {
      r.zapCd = ELECTROBOT_COOLDOWN; // 2.1s cooldown between zaps (-30%)
      const zapDmg = Math.max(1, Math.round(target.maxHp * ELECTROBOT_DMG_FRAC)); // 20% damage
      const arcOver = !!this.map.rayBlock(r.x, r.y, 0.68, target.x, target.y, centerZ(target));
      this.emit({
        type: 'electroZap',
        id: r.id,
        targetId: target.id,
        from: [r.x + Math.cos(r.heading) * 0.35, r.y + Math.sin(r.heading) * 0.35, 0.68],
        to: [target.x, target.y, centerZ(target)],
        arcOver,
        team: r.team,
      });
      this.log(`⚡ ${r.name} zapped ${target.name} with a bolt of electricity (-${zapDmg} HP)!`, r.team);
      this.damage(target, zapDmg, r, 'tesla');
    }
  }

  execOrder(r, o, dt) {
    const os = r.os;
    switch (o.type) {
      case 'wait': {
        r.shielded = true;
        r.moving = false;
        r.shieldZapCd = Math.max(0, (r.shieldZapCd || 0) - dt);
        if (r.shieldZapCd <= 0) {
          const closeEnemies = this.robots
            .filter(e => e.alive && e.team !== r.team && !(e.cls === 'electrobot' && !e.revealed) && Math.hypot(e.x - r.x, e.y - r.y) <= 1.85)
            .sort((a, b) => Math.hypot(a.x - r.x, a.y - r.y) - Math.hypot(b.x - r.x, b.y - r.y));
          if (closeEnemies.length) {
            const target = closeEnemies[0];
            r.shieldZapCd = 0.85;
            const zapDmg = Math.max(18, Math.round(target.maxHp * 0.22));
            this.emit({
              type: 'electroZap',
              id: r.id,
              targetId: target.id,
              from: [r.x, r.y, centerZ(r)],
              to: [target.x, target.y, centerZ(target)],
              arcOver: false,
              team: r.team,
            });
            this.log(`⚡ ${r.name}'s Shield zapped ${target.name} at close range (-${zapDmg} HP)!`, r.team);
            this.damage(target, zapDmg, r, 'tesla');
          }
        }
        return os.t + dt >= o.dur;
      }
      case 'stance': {
        if (os.t === 0) { r.stance = o.stance; this.emit({ type: 'stance', id: r.id, stance: o.stance }); }
        return os.t + dt >= STANCE_TIME;
      }
      case 'move': return this.execMove(r, o, dt);
      case 'fire': return this.execFire(r, o, dt);
      case 'overwatch': return this.execOverwatch(r, o, dt);
    }
    return true;
  }

  execMove(r, o, dt) {
    const os = r.os;
    if (os.wp === undefined) { os.wp = 0; os.blocked = 0; }
    let budget = speedOf(r) * dt;
    while (os.wp < o.path.length && budget > 1e-6) {
      const tx = o.path[os.wp].x + 0.5, ty = o.path[os.wp].y + 0.5;
      const dx = tx - r.x, dy = ty - r.y, d = Math.hypot(dx, dy);
      if (d < 1e-4) { os.wp++; continue; }
      const want = Math.atan2(dy, dx);
      this.turnToward(r, want, dt);
      if (Math.abs(angleDiff(r.heading, want)) > 1.2) return false;
      const step = Math.min(budget, d);
      const nx = r.x + dx / d * step, ny = r.y + dy / d * step;
      const blocker = this.robots.find(b => b !== r && b.alive &&
        Math.hypot(b.x - nx, b.y - ny) < ROBOT_RADIUS * 2 &&
        Math.hypot(b.x - nx, b.y - ny) < Math.hypot(b.x - r.x, b.y - r.y));
      if (blocker && os.blocked < 0.8) { os.blocked += dt; return false; }
      r.x = nx; r.y = ny; r.moving = true; r.dist += step;
      budget -= step;
      // Check if robot stepped onto a collapsed pit tile
      if (this.map.tileAtWorld(r.x, r.y) === TILE.PIT) {
        this.killInPit(r);
        return true;
      }
      if (step >= d - 1e-6) os.wp++;
    }
    return os.wp >= o.path.length;
  }

  leadTarget(r, w, tx, ty, target) {
    if (!target || (!target.vx && !target.vy)) return [tx, ty];
    const d = Math.hypot(target.x - r.x, target.y - r.y);
    let leadT = 0;
    if (w.kind === 'bullet') {
      leadT = 0.08;
    } else if (w.kind === 'rocket') {
      leadT = (d / (w.speed || 28.0)) * 0.92;
    } else if (w.kind === 'grenade') {
      leadT = Math.max(1.05, 0.86 + d * 0.025) * 0.82;
    }
    return [target.x + (target.vx || 0) * leadT, target.y + (target.vy || 0) * leadT];
  }

  execFire(r, o, dt) {
    const os = r.os;
    const w = WEAPONS[CLASSES[r.cls].weapon];
    if (os.shots === undefined) { os.shots = o.shots ?? w.shots; os.aim = 0; os.cd = 0; os.post = 0; os.fired = 0; }
    if (os.shots <= 0) { os.post += dt; return os.post >= 0.2; }
    if (r.ammo <= 0) { if (!os.empty) { os.empty = true; this.emit({ type: 'empty', id: r.id }); } return true; }
    let ax = o.tx, ay = o.ty, target = null;
    if (o.targetId != null) {
      const t = this.entity(o.targetId);
      if (t && !t.alive) return true;
      // Grenadiers using the 'Fire' command can lob over buildings/walls to hit a target on the other side,
      // or track it if visible / revealed ElectroBot.
      if (t && (this.canSeeThrottled(r, t) || (t.cls === 'electrobot' && t.revealed) || w.kind === 'grenade')) {
        target = t;
        [ax, ay] = this.leadTarget(r, w, t.x, t.y, t);
      }
    }
    const want = Math.atan2(ay - r.y, ax - r.x);
    this.turnToward(r, want, dt * 1.45);
    if (Math.abs(angleDiff(r.heading, want)) > 0.08) return false;
    os.aim += dt;
    if (os.aim < w.aimTime) return false;
    os.cd -= dt;
    if (os.cd > 0) return false;
    this.fireWeapon(r, w, ax, ay, target);
    os.shots--; os.fired++; os.cd = w.interval;
    return false;
  }

  canSeeThrottled(r, t) {
    const os = r.os;
    if (os.losT === undefined || os.losFor !== t.id || os.t - os.losT >= 0.05) {
      os.losT = os.t; os.losFor = t.id; os.los = this.canSee(r, t);
    }
    return os.los;
  }

  execOverwatch(r, o, dt) {
    const os = r.os;
    const w = WEAPONS[CLASSES[r.cls].weapon];
    if (os.cd === undefined) { os.cd = 0; os.target = null; os.react = 0; os.scanT = -1; }
    if (os.t + dt >= o.dur) return true;
    os.cd -= dt;
    // Scan for intruders in the arc every 0.03s.
    // IMPORTANT: Overwatch ('Watch') requires direct horizontal line-of-sight (`this.canSee(r, e)`),
    // so Grenadiers cannot lob over buildings in Watch mode because they cannot see through obstacles!
    if (os.t - os.scanT >= 0.03) {
      os.scanT = os.t;
      let best = null, bd = Infinity;
      for (const e of this.robots) {
        if (!e.alive || e.team === r.team) continue;
        if (e.cls === 'electrobot' && !e.revealed) continue;
        const d = Math.hypot(e.x - r.x, e.y - r.y);
        if (d > Math.min(w.range * 1.2, SIGHT_RANGE) || d >= bd) continue;
        if (w.kind !== 'bullet' && d < w.radius + 0.8) continue;
        const a = Math.atan2(e.y - r.y, e.x - r.x);
        if (Math.abs(angleDiff(o.angle, a)) > 0.75) continue;
        if (this.hostageAtRisk(r, e, w)) continue;
        if (!this.canSee(r, e)) continue;
        best = e; bd = d;
      }
      if (best && (!os.target || os.target !== best.id)) { os.target = best.id; os.react = 0.08; }
      if (!best) os.target = null;
    }
    const t = os.target != null ? this.entity(os.target) : null;
    let aimX = t ? t.x : r.x + Math.cos(o.angle);
    let aimY = t ? t.y : r.y + Math.sin(o.angle);
    if (t) [aimX, aimY] = this.leadTarget(r, w, t.x, t.y, t);
    const want = t ? Math.atan2(aimY - r.y, aimX - r.x) : o.angle;
    this.turnToward(r, want, dt * 1.85);
    if (!t) return false;
    if (os.react > 0) { os.react -= dt; return false; }
    if (Math.abs(angleDiff(r.heading, want)) > 0.10 || os.cd > 0 || r.ammo <= 0) return false;
    this.fireWeapon(r, w, aimX, aimY, t);
    os.cd = w.interval;
    return false;
  }

  hostageAtRisk(r, e, w) {
    const dx = e.x - r.x, dy = e.y - r.y, L = Math.hypot(dx, dy) || 1;
    for (const h of this.hostages) {
      if (!h.alive) continue;
      if (Math.hypot(h.x - e.x, h.y - e.y) < (w.kind === 'bullet' ? 1.5 : w.radius + 0.8)) return true;
      const ox = h.x - r.x, oy = h.y - r.y;
      const t = (ox * dx + oy * dy) / (L * L);
      if (t > 0 && t < 1.3 && Math.abs(ox * dy - oy * dx) / L < 0.7) return true;
    }
    return false;
  }

  gauss() { return (this.rng() + this.rng() + this.rng()) / 1.5 - 1; }

  fireWeapon(r, w, ax, ay, target) {
    const mx = r.x + Math.cos(r.heading) * 0.45, my = r.y + Math.sin(r.heading) * 0.45, mz = muzzleZ(r);
    const az = target ? centerZ(target) : 0.55;
    const wkey = CLASSES[r.cls].weapon;
    if (w.kind === 'bullet') {
      let spread = w.spread * Math.PI / 180;
      if (r.stance === 'crouch') spread *= 0.6;
      if (r.hp < r.maxHp * 0.35) spread *= 1.35;
      const yaw = Math.atan2(ay - my, ax - mx) + this.gauss() * spread;
      const d2 = Math.max(0.5, Math.hypot(ax - mx, ay - my));
      const pitch = Math.atan2(az - mz, d2) + this.gauss() * spread * 0.6;
      const slope = Math.tan(pitch);
      let maxS = w.range * 1.6;
      let hit = 'air', hitId = null;
      if (slope < -1e-4) { const g = -mz / slope; if (g < maxS) { maxS = g; hit = 'ground'; } }
      const ex = mx + Math.cos(yaw) * maxS, ey = my + Math.sin(yaw) * maxS, ez = mz + slope * maxS;
      let bestS = maxS;
      const blk = this.map.rayBlock(mx, my, mz, ex, ey, ez, 0.05);
      let blkTile = null;
      if (blk) { bestS = blk.t * maxS; hit = blk.tile === TILE.WALL ? 'wall' : 'crate'; blkTile = blk; }
      const cx = Math.cos(yaw), cy = Math.sin(yaw);
      let hitEnt = null;
      for (const e of [...this.robots, ...this.hostages]) {
        if (!e.alive || e === r) continue;
        if (!this.friendlyFire && e.kind === 'robot' && e.team === r.team) continue;
        if (e.kind === 'robot' && e.cls === 'electrobot' && !e.revealed && e.team !== r.team) continue;
        const R = e.kind === 'hostage' ? 0.25 : ROBOT_RADIUS;
        const ox = e.x - mx, oy = e.y - my;
        const proj = ox * cx + oy * cy;
        if (proj < 0 || proj - R > bestS) continue;
        const perp2 = ox * ox + oy * oy - proj * proj;
        if (perp2 > R * R) continue;
        const s = proj - Math.sqrt(R * R - perp2);
        const z = mz + slope * s;
        if (z < 0 || z > bodyHeight(e)) continue;
        if (s < bestS) { bestS = s; hitEnt = e; }
      }
      const hx = mx + cx * bestS, hy = my + cy * bestS, hz = mz + slope * bestS;
      if (hitEnt) { hit = hitEnt.kind; hitId = hitEnt.id; }
      this.emit({ type: 'shot', id: r.id, weapon: wkey, from: [mx, my, mz], to: [hx, hy, hz], hit, hitId });
      const dmg = w.damage * (bestS > w.range ? 0.5 : 1) * (0.85 + this.rng() * 0.3);
      if (hitEnt) this.damage(hitEnt, dmg, r, wkey);
      else if (hit === 'crate' && blkTile) this.damageCrate(blkTile.tx, blkTile.ty, dmg * 0.4);
    } else if (w.kind === 'grenade') {
      r.ammo--;
      const d = Math.hypot(ax - mx, ay - my);
      const tx = ax + this.gauss() * d * w.scatter, ty = ay + this.gauss() * d * w.scatter;
      const v = grenadeLaunch(mx, my, mz, tx, ty);
      this.projectiles.push({ id: this.nextId++, type: 'grenade', owner: r.id, team: r.team, weapon: wkey, x: mx, y: my, z: mz, vx: v.vx, vy: v.vy, vz: v.vz, T: v.T, age: 0 });
      this.emit({ type: 'launch', id: r.id, weapon: wkey, from: [mx, my, mz] });
    } else if (w.kind === 'rocket') {
      r.ammo--;
      const spread = w.spread * Math.PI / 180 * (r.stance === 'crouch' ? 0.7 : 1);
      const yaw = Math.atan2(ay - my, ax - mx) + this.gauss() * spread;
      const d2 = Math.max(0.5, Math.hypot(ax - mx, ay - my));
      const pitch = Math.atan2(az - mz, d2) + this.gauss() * spread * 0.5;
      const sp = w.speed;
      this.projectiles.push({
        id: this.nextId++, type: 'rocket', owner: r.id, team: r.team, weapon: wkey, x: mx, y: my, z: mz,
        vx: Math.cos(yaw) * Math.cos(pitch) * sp, vy: Math.sin(yaw) * Math.cos(pitch) * sp, vz: Math.sin(pitch) * sp, age: 0,
      });
      this.emit({ type: 'launch', id: r.id, weapon: wkey, from: [mx, my, mz] });
    }
  }

  updateProjectiles(dt) {
    const keep = [];
    for (const p of this.projectiles) {
      const ox = p.x, oy = p.y, oz = p.z;
      if (p.type === 'grenade') p.vz -= GRENADE_GRAVITY * dt;
      else if (p.type === 'airbomb') p.vz -= GRAVITY * dt;
      p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt; p.age += dt;
      let boom = null;
      // High-arc grenades lob cleanly over intervening houses/walls, only checking wall/crate collision near landing
      const checkMapCollision = (p.type === 'rocket') || (p.type === 'grenade' && p.vz < 0 && p.z < 0.7);
      if (checkMapCollision) {
        const blk = this.map.rayBlock(ox, oy, oz, p.x, p.y, p.z, 0.04);
        if (blk) {
          const bt = Math.max(0, blk.t - 0.15);
          boom = [ox + (p.x - ox) * bt, oy + (p.y - oy) * bt, Math.max(0.05, oz + (p.z - oz) * bt)];
          if (blk.tile === TILE.CRATE) boom.crate = [blk.tx, blk.ty];
        }
      }
      if (!boom) {
        for (const e of [...this.robots, ...this.hostages]) {
          if (!e.alive || (e.id === p.owner && p.age < 0.25)) continue;
          if (e.kind === 'robot' && e.cls === 'electrobot' && !e.revealed && e.team !== p.team) continue;
          if ((!this.friendlyFire || p.enemyOnly) && e.kind === 'robot' && e.team === p.team) continue;
          const R = (e.kind === 'hostage' ? 0.25 : ROBOT_RADIUS) + 0.08;
          if (Math.hypot(e.x - p.x, e.y - p.y) < R && p.z < bodyHeight(e) + 0.05) { boom = [p.x, p.y, p.z]; break; }
        }
      }
      if (!boom && p.z <= 0.04) boom = [p.x, p.y, 0.05];
      if (boom) { this.explode(boom[0], boom[1], boom[2], p, boom.crate); continue; }
      if (p.age > 6 || p.x < 0 || p.y < 0 || p.x > this.map.w || p.y > this.map.h) continue;
      keep.push(p);
    }
    this.projectiles = keep;
  }

  explode(x, y, z, p, crateHit) {
    const w = WEAPONS[p.weapon];
    const owner = this.entity(p.owner);
    this.emit({ type: 'explosion', x, y, z, radius: w.radius, weapon: p.weapon });
    for (const e of [...this.robots, ...this.hostages]) {
      if (!e.alive) continue;
      if (e.kind === 'robot' && e.cls === 'electrobot' && !e.revealed && e.team !== p.team) continue;
      // When Friendly Fire is off (or p.enemyOnly is set), explosions do not harm friendly robots
      if ((!this.friendlyFire || p.enemyOnly) && e.kind === 'robot' && e.team === p.team) continue;
      if (p.type === 'airbomb' && e.kind !== 'robot') continue;
      const d = Math.max(0, Math.hypot(e.x - x, e.y - y) - 0.3);
      if (d >= w.radius) continue;
      if (this.map.rayBlock(x, y, z + 0.15, e.x, e.y, centerZ(e))) {
        if (this.map.rayBlock(x, y, z + 0.15, e.x, e.y, bodyHeight(e) * 0.95)) continue;
      }
      const f = Math.pow(1 - d / w.radius, 0.8);
      this.damage(e, w.damage * f, owner || { kind: 'airstrike', team: p.team, name: 'Air Strike' }, p.weapon);
    }
    const r = Math.ceil(w.radius);
    for (let ty = Math.floor(y) - r; ty <= Math.floor(y) + r; ty++) {
      for (let tx = Math.floor(x) - r; tx <= Math.floor(x) + r; tx++) {
        if (this.map.get(tx, ty) !== TILE.CRATE) continue;
        const d = Math.max(0, Math.hypot(tx + 0.5 - x, ty + 0.5 - y) - 0.5);
        if (d >= w.radius) continue;
        const direct = crateHit && crateHit[0] === tx && crateHit[1] === ty;
        this.damageCrate(tx, ty, w.damage * (direct ? 1.6 : 1.2) * (1 - d / w.radius));
      }
    }
  }

  damageCrate(tx, ty, amt) {
    const i = this.map.idx(tx, ty);
    if (this.map.grid[i] !== TILE.CRATE) return;
    this.map.crateHp[i] -= amt;
    this.emit({ type: 'crateHit', tx, ty, hp: this.map.crateHp[i] / CRATE_HP });
    if (this.map.crateHp[i] <= 0) {
      this.map.set(tx, ty, TILE.FLOOR);
      this.emit({ type: 'crateDestroyed', tx, ty });
    }
  }

  damage(e, amt, src, weapon) {
    if (!e.alive) return;
    // When Friendly Fire is off, robots cannot take damage from teammates or their own team's weapons
    if (!this.friendlyFire && e.kind === 'robot' && src && src.team !== undefined && src.team === e.team && !(weapon === 'hound_bomb' && src === e)) {
      return;
    }
    // Shield mode ('wait') reduces incoming damage by 70% (20% better protection than before)!
    if (e.kind === 'robot' && e.shielded && weapon !== 'pit' && src !== e) {
      amt *= 0.30;
    }
    amt = Math.round(amt);
    if (amt <= 0) return;
    e.hp -= amt;
    if (src && src.kind === 'robot') src.dmgDealt += amt;
    this.emit({ type: 'damage', id: e.id, amount: amt, hp: Math.max(0, e.hp), shielded: !!e.shielded, x: e.x, y: e.y, z: bodyHeight(e) });
    if (e.hp > 0) return;
    e.hp = 0; e.alive = false;
    const srcName = src ? `${src.name}` : 'debris';
    if (e.kind === 'robot') {
      e.orders = []; e.oi = 0; e.os = null; e.moving = false; e.shielded = false;
      this.teams[e.team].losses++;
      this.emit({ type: 'death', id: e.id, x: e.x, y: e.y, team: e.team, cls: e.cls, weapon });

      // Dead robots leave behind a Health Kit at their death coordinates (unless on a pit)
      if (this.map.tileAtWorld(e.x, e.y) !== TILE.PIT && !e.autonomous) {
        const kit = { id: 3000 + this.nextId++, x: e.x, y: e.y, taken: false };
        this.healthKits.push(kit);
        this.emit({ type: 'healthKitSpawn', id: kit.id, x: kit.x, y: kit.y });
      }

      if (src && src.team !== undefined && src.team !== e.team) {
        if (src.kind === 'robot') src.kills++;
        this.teams[src.team].kills++;
        if (this.mode === 'survival' || this.mode === 'storm') this.teams[src.team].score++;
        this.log(`${src.name} (${this.teams[src.team].name}) destroyed ${e.name} (${this.teams[e.team].name})`, src.team);
        // Killer robot laughs when it kills an enemy robot!
        if (src.kind === 'robot' && src.alive) {
          this.emit({ type: 'laugh', id: src.id, x: src.x, y: src.y, team: src.team });
        }
      } else {
        this.log(`${e.name} (${this.teams[e.team].name}) was destroyed by ${src === e ? 'its own blast' : 'friendly fire'}`, e.team);
      }
      if (e.carrying != null) {
        const f = this.flags.find(f => f.team === e.carrying);
        if (f) { f.state = 'dropped'; f.carrier = null; f.x = e.x; f.y = e.y; this.log(`${this.teams[f.team].name} flag dropped!`); this.emit({ type: 'flag', what: 'drop', team: f.team }); }
        e.carrying = null;
      }
      for (const h of this.hostages) if (h.leader === e.id) { h.leader = null; h.state = 'free'; h.trail = []; }
    } else {
      e.state = 'dead'; e.leader = null;
      this.emit({ type: 'death', id: e.id, x: e.x, y: e.y, team: -1, cls: 'hostage', weapon });
      if (src && src.kind === 'robot') {
        this.teams[src.team].score -= 1;
        this.log(`${srcName} (${this.teams[src.team].name}) killed a hostage! (-1)`, src.team);
      } else this.log('A hostage was killed.');
    }
  }

  // Handles Health Kit pickups and Care Package pickups
  updatePickups() {
    // 1. Health Kits left behind by dead robots (restore 100% HP and replenish ammo)
    for (const k of this.healthKits) {
      if (k.taken) continue;
      for (const r of this.robots) {
        if (!r.alive || r.autonomous || Math.hypot(r.x - k.x, r.y - k.y) > 0.65) continue;
        k.taken = true;
        r.hp = r.maxHp;
        const maxAmmo = r.maxAmmo ?? WEAPONS[CLASSES[r.cls]?.weapon]?.ammo ?? Infinity;
        r.ammo = maxAmmo;
        this.log(`${r.name} (${this.teams[r.team].name}) picked up a Health Kit (100% HP & Ammo replenished)!`, r.team);
        this.emit({ type: 'healthKitPickup', kitId: k.id, robotId: r.id, team: r.team, x: r.x, y: r.y });
        break;
      }
    }


    // 2. Care Packages dropped by airplane ('airstrike', 'robohound', 'electrobot')
    for (const cp of this.carePackages) {
      if (cp.taken || !cp.landed) continue;
      for (const r of this.robots) {
        if (!r.alive || r.autonomous || Math.hypot(r.x - cp.x, r.y - cp.y) > 0.75) continue;
        cp.taken = true;
        const team = this.teams[r.team];
        if (cp.kind === 'airstrike') {
          team.airStrikes = (team.airStrikes || 0) + 1;
        } else if (cp.kind === 'robohound') {
          team.roboHounds = (team.roboHounds || 0) + 1;
        } else if (cp.kind === 'electrobot') {
          team.electroBots = (team.electroBots || 0) + 1;
        }
        // Opponents do NOT find out what type of care package was picked up!
        this.log(`${r.name} (${team.name}) secured a Care Package!`, r.team);
        this.emit({ type: 'carePackagePickup', id: cp.id, robotId: r.id, team: r.team, kind: cp.kind, x: cp.x, y: cp.y });
        break;
      }
    }
  }

  updateHostages(dt) {
    for (const h of this.hostages) {
      h.moving = false;
      if (!h.alive || h.state === 'rescued') continue;
      if (h.state === 'free') {
        if (this.time >= this.turnTime) continue;
        let best = null, bd = 1.05;
        for (const r of this.robots) {
          if (!r.alive || r.autonomous) continue;
          const d = Math.hypot(r.x - h.x, r.y - h.y);
          if (d < bd) { bd = d; best = r; }
        }
        if (best) {
          h.state = 'following'; h.leader = best.id; h.trail = [{ x: best.x, y: best.y }];
          this.log(`${best.name} (${this.teams[best.team].name}) is escorting a hostage`, best.team);
          this.emit({ type: 'hostage', what: 'pickup', id: h.id, team: best.team });
        }
        continue;
      }
      const L = this.entity(h.leader);
      if (!L || !L.alive) { h.state = 'free'; h.leader = null; h.trail = []; continue; }
      const last = h.trail[h.trail.length - 1];
      if (!last || Math.hypot(last.x - L.x, last.y - L.y) > 0.25) h.trail.push({ x: L.x, y: L.y });
      const followers = this.hostages.filter(o => o.alive && o.state === 'following' && o.leader === L.id);
      const k = followers.indexOf(h);
      const stop = 0.85 + k * 0.6;
      if (Math.hypot(L.x - h.x, L.y - h.y) > stop) {
        let budget = HOSTAGE_SPEED * dt;
        while (budget > 1e-6 && h.trail.length) {
          const p = h.trail[0];
          const d = Math.hypot(p.x - h.x, p.y - h.y);
          if (d < 0.05) { h.trail.shift(); continue; }
          const s = Math.min(budget, d);
          h.heading = Math.atan2(p.y - h.y, p.x - h.x);
          h.x += (p.x - h.x) / d * s; h.y += (p.y - h.y) / d * s;
          budget -= s; h.moving = true;
          if (s >= d - 1e-6) h.trail.shift();
        }
      }
      if (this.map.inBase(L.team, h.x, h.y)) {
        h.state = 'rescued'; h.alive = false; h.leader = null;
        this.teams[L.team].score++;
        this.log(`${this.teams[L.team].name} rescued a hostage! (+1)`, L.team);
        this.emit({ type: 'hostage', what: 'rescued', id: h.id, team: L.team, x: h.x, y: h.y });
      }
    }
  }

  updateObjectives() {
    if (this.mode === 'ctf') {
      for (const f of this.flags) {
        if (f.state === 'carried') {
          const c = this.entity(f.carrier);
          if (c) { f.x = c.x; f.y = c.y; }
          continue;
        }
        for (const r of this.robots) {
          if (!r.alive || r.autonomous || Math.hypot(r.x - f.x, r.y - f.y) > 0.7) continue;
          if (f.team === r.team) {
            if (f.state === 'dropped') {
              const b = this.map.baseOfTeam(f.team);
              f.state = 'home'; f.x = b.flagX; f.y = b.flagY;
              this.log(`${r.name} returned the ${this.teams[f.team].name} flag`, r.team);
              this.emit({ type: 'flag', what: 'return', team: f.team });
            }
          } else if (r.carrying == null) {
            f.state = 'carried'; f.carrier = r.id; r.carrying = f.team;
            this.log(`${r.name} (${this.teams[r.team].name}) grabbed the ${this.teams[f.team].name} flag!`, r.team);
            this.emit({ type: 'flag', what: 'grab', team: f.team, by: r.team });
            break;
          }
        }
      }
      for (const r of this.robots) {
        if (!r.alive || r.autonomous || r.carrying == null) continue;
        const own = this.flags.find(f => f.team === r.team);
        if (own && own.state === 'home' && this.map.inBase(r.team, r.x, r.y)) {
          const f = this.flags.find(f => f.team === r.carrying);
          const b = this.map.baseOfTeam(f.team);
          f.state = 'home'; f.carrier = null; f.x = b.flagX; f.y = b.flagY;
          r.carrying = null;
          this.teams[r.team].score++;
          this.log(`${r.name} CAPTURED the ${this.teams[f.team].name} flag! (+1)`, r.team);
          this.emit({ type: 'flag', what: 'capture', team: f.team, by: r.team });
        }
      }
    } else if (this.mode === 'treasure') {
      for (const t of this.treasures) {
        if (t.taken) continue;
        for (const r of this.robots) {
          if (!r.alive || r.autonomous || Math.hypot(r.x - t.x, r.y - t.y) > 0.6) continue;
          t.taken = true;
          this.teams[r.team].score++;
          this.log(`${r.name} (${this.teams[r.team].name}) recovered a data core (+1)`, r.team);
          this.emit({ type: 'treasure', id: t.id, team: r.team, x: t.x, y: t.y });
          break;
        }
      }
    }
  }

  // ---------------------------------------------------------------------------
  teamAlive(t) { return this.robots.some(r => r.team === t && r.alive && !r.autonomous); }

  ranking() {
    return [...this.teams].map(t => ({
      t, alive: this.teamAlive(t.id),
      hp: this.robots.filter(r => r.team === t.id && r.alive && !r.autonomous).reduce((s, r) => s + r.hp, 0),
    })).sort((a, b) => (b.alive - a.alive) || (b.t.score - a.t.score) || (b.hp - a.hp));
  }

  checkVictory() {
    const alive = this.teams.filter(t => this.teamAlive(t.id));
    for (const t of this.teams) {
      const was = t.eliminated;
      t.eliminated = !alive.includes(t);
      if (t.eliminated && !was) this.log(`${t.name} has been eliminated!`, t.id);
    }
    let over = false, winner = null;
    const best = () => {
      const rk = this.ranking().filter(x => x.alive);
      if (!rk.length) return null;
      if (rk.length > 1 && rk[0].t.score === rk[1].t.score && rk[0].hp === rk[1].hp) return null;
      return rk[0].t.id;
    };
    if (alive.length <= 1) { over = true; winner = alive.length ? alive[0].id : null; }
    else if (this.mode === 'ctf') {
      const w = alive.find(t => t.score >= this.capLimit);
      if (w) { over = true; winner = w.id; }
    } else if (this.mode === 'hostage') {
      if (this.hostages.every(h => h.state === 'rescued' || h.state === 'dead')) { over = true; winner = best(); }
    } else if (this.mode === 'treasure') {
      if (this.treasures.every(t => t.taken)) { over = true; winner = best(); }
    }
    if (!over && this.turn >= this.turnLimit) { over = true; winner = best(); }
    this.over = over; this.winner = winner;
  }

  // ---------------------------------------------------------------------------
  snapshot() {
    return JSON.parse(JSON.stringify({
      robots: this.robots, projectiles: this.projectiles, flags: this.flags, hostages: this.hostages,
      treasures: this.treasures, healthKits: this.healthKits, carePackages: this.carePackages,
      scheduledPackage: this.scheduledPackage, activeAirStrikes: this.activeAirStrikes,
      stormDir: this.stormDir, stormWarningTiles: this.stormWarningTiles, stormCollapsedThisTurn: this.stormCollapsedThisTurn,
      teams: this.teams, turn: this.turn, time: this.time, nextId: this.nextId,
      over: this.over, winner: this.winner, rng: this.rng.getState(), map: this.map.serialize(),
    }, (k, v) => (v === Infinity ? 'Infinity' : v)), (k, v) => (v === 'Infinity' ? Infinity : v));
  }
  restore(s) {
    const c = JSON.parse(JSON.stringify(s, (k, v) => (v === Infinity ? 'Infinity' : v)), (k, v) => (v === 'Infinity' ? Infinity : v));
    this.robots = c.robots; this.projectiles = c.projectiles; this.flags = c.flags; this.hostages = c.hostages;
    this.treasures = c.treasures; this.healthKits = c.healthKits || []; this.carePackages = c.carePackages || [];
    this.scheduledPackage = c.scheduledPackage || null; this.activeAirStrikes = c.activeAirStrikes || [];
    this.stormDir = c.stormDir || null; this.stormWarningTiles = c.stormWarningTiles || [];
    this.stormCollapsedThisTurn = !!c.stormCollapsedThisTurn;
    this.teams = c.teams; this.turn = c.turn; this.time = c.time; this.nextId = c.nextId;
    this.over = c.over; this.winner = c.winner; this.rng.setState(c.rng); this.map.restore(c.map);
    this.events = [];
  }
}
