// Computer opponent: plans one turn of orders for every robot on its team.
// Features personality traits ('sneaky', 'aggressive', 'patient', 'scavenger', 'tactical'),
// active Care Package & Health Kit hunting, Storm evacuation, multi-lane flanking,
// high-arc Grenadier lobs over buildings, 2s Watch cone chaining, and tactical Shielding.
import { WEAPONS, CLASSES, SIGHT_RANGE, TILE } from './config.js';
import { orderDuration, projectTimeline, angleDiff } from './sim.js';

export const AI_TRAITS = ['sneaky', 'aggressive', 'patient', 'scavenger', 'tactical'];

export class AIController {
  constructor(team, difficulty = 'normal') {
    this.team = team;
    this.difficulty = difficulty;
    this.memory = new Map(); // enemy id -> {x, y, vx, vy, turn}
    this.roles = new Map();
    this.traits = new Map();
    this.waypoints = new Map(); // robot id -> {x, y, expiresTurn}
  }

  ensureTrait(r) {
    if (r.trait) {
      this.traits.set(r.id, r.trait);
      return r.trait;
    }
    if (!this.traits.has(r.id)) {
      // Deterministic varied personality assignment by class & id
      let pool = AI_TRAITS;
      if (r.cls === 'scout') pool = ['scavenger', 'sneaky', 'aggressive', 'scavenger'];
      else if (r.cls === 'sniper') pool = ['patient', 'tactical', 'sneaky', 'patient'];
      else if (r.cls === 'grenadier') pool = ['tactical', 'aggressive', 'patient', 'scavenger'];
      else if (r.cls === 'rocketeer') pool = ['aggressive', 'tactical', 'patient', 'scavenger'];
      else pool = ['aggressive', 'tactical', 'sneaky', 'scavenger', 'patient'];
      const pick = pool[(r.id * 7 + this.team * 3) % pool.length];
      this.traits.set(r.id, pick);
    }
    return this.traits.get(r.id);
  }

  plan(sim) {
    const team = this.team;
    const rng = sim.rng; // private PRNG so AI never perturbs the simulation RNG stream
    this.rand = makeRand((sim.turn * 7919 + team * 104729 + 31) >>> 0);
    const mine = sim.robots.filter(r => r.team === team && r.alive && !r.autonomous);
    const omniscient = this.difficulty === 'hard';
    const vis = sim.teamVision(team);

    for (const r of mine) this.ensureTrait(r);

    // Update enemy memory with velocity estimation
    for (const e of sim.robots) {
      if (e.team === team) continue;
      if (!e.alive || (e.cls === 'electrobot' && !e.revealed)) {
        this.memory.delete(e.id);
        continue;
      }
      if (omniscient || vis.has(e.id)) {
        const prev = this.memory.get(e.id);
        const dt = prev ? Math.max(1, sim.turn - prev.turn) : 1;
        const vx = prev ? (e.x - prev.x) / dt : 0;
        const vy = prev ? (e.y - prev.y) / dt : 0;
        this.memory.set(e.id, { x: e.x, y: e.y, vx, vy, turn: sim.turn });
      } else if (this.difficulty !== 'easy' && sim.turn % 2 === 0) {
        // Normal AI has faint acoustic/radar awareness of moving enemies so teams don't wander aimlessly
        if (!this.memory.has(e.id)) {
          const jitterX = e.x + (this.rand() - 0.5) * 5;
          const jitterY = e.y + (this.rand() - 0.5) * 5;
          this.memory.set(e.id, { x: jitterX, y: jitterY, vx: 0, vy: 0, turn: sim.turn - 1 });
        }
      }
    }
    for (const [id, m] of this.memory) {
      if (sim.turn - m.turn > 5) this.memory.delete(id);
    }

    this.known = [...this.memory.entries()]
      .map(([id, m]) => ({
        e: sim.entity(id),
        x: m.x,
        y: m.y,
        vx: m.vx || 0,
        vy: m.vy || 0,
        age: sim.turn - m.turn,
        visible: omniscient || vis.has(id),
      }))
      .filter(k => k.e && k.e.alive && !(k.e.cls === 'electrobot' && !k.e.revealed));

    // Build storm hazard lookup so AI never walks into or stays inside collapsing sectors
    this.stormHazards = new Set();
    if (sim.stormWarningTiles && sim.stormWarningTiles.length) {
      for (const [tx, ty] of sim.stormWarningTiles) {
        this.stormHazards.add(tx + ',' + ty);
      }
    }

    this.assignRoles(sim, mine);
    this.reserved = new Set();     // end-of-turn destination tiles
    this.plannedPaths = new Map(); // tile key -> count of teammates walking through it
    this.claimed = new Set();      // claimed objectives (hostages, treasures)
    this.claimedPackages = new Set();
    this.claimedKits = new Set();

    // Pre-assign high-priority Care Package interceptors so at least 1-2 nearby/scavenger robots actively race for drops
    this.packageAssignees = new Map(); // robot.id -> carePackage
    const activePackages = (sim.carePackages || []).filter(cp => !cp.taken && !this.stormHazards.has(Math.floor(cp.x) + ',' + Math.floor(cp.y)));
    for (const cp of activePackages) {
      const candidates = mine
        .filter(r => r.carrying == null && !this.packageAssignees.has(r.id) &&
          !sim.hostages.some(h => h.leader === r.id && h.state === 'following'))
        .map(r => {
          const d = Math.hypot(cp.x - r.x, cp.y - r.y);
          const trait = this.ensureTrait(r);
          const speedBonus = CLASSES[r.cls].speed * 1.4;
          const traitBonus = trait === 'scavenger' ? 14 : (trait === 'sneaky' ? 6 : (trait === 'tactical' ? 4 : 0));
          return { r, score: d - speedBonus - traitBonus };
        })
        .sort((a, b) => a.score - b.score);

      if (candidates.length) {
        this.packageAssignees.set(candidates[0].r.id, cp);
        this.claimedPackages.add(cp.id);
        // If enemies are also close to this care package, send a second robot to contest/escort it
        const enemyNearCp = this.known.some(k => Math.hypot(k.x - cp.x, k.y - cp.y) < 12);
        if (enemyNearCp && candidates.length > 1 && candidates[1].score < 22) {
          this.packageAssignees.set(candidates[1].r.id, cp);
        }
      }
    }

    const out = new Map();
    // Order of planning: storm evacuees -> objective carriers -> care package hunters -> others
    const order = [...mine].sort((a, b) => {
      const aStorm = this.stormHazards.has(Math.floor(a.x) + ',' + Math.floor(a.y)) ? 1 : 0;
      const bStorm = this.stormHazards.has(Math.floor(b.x) + ',' + Math.floor(b.y)) ? 1 : 0;
      if (aStorm !== bStorm) return bStorm - aStorm;
      const aCarry = a.carrying != null ? 1 : 0;
      const bCarry = b.carrying != null ? 1 : 0;
      if (aCarry !== bCarry) return bCarry - aCarry;
      const aPkg = this.packageAssignees.has(a.id) ? 1 : 0;
      const bPkg = this.packageAssignees.has(b.id) ? 1 : 0;
      return bPkg - aPkg;
    });

    for (const r of order) out.set(r.id, this.planRobot(sim, r));
    void rng;
    return out;
  }

  assignRoles(sim, mine) {
    for (const r of mine) {
      if (this.roles.has(r.id)) continue;
      const trait = this.ensureTrait(r);
      let role = 'attack';
      if (sim.mode === 'ctf' || sim.mode === 'hostage') {
        const defenders = [...this.roles.values()].filter(v => v === 'defend').length;
        const maxDef = Math.max(1, Math.floor(mine.length / 3));
        if ((trait === 'patient' || r.cls === 'sniper' || r.cls === 'rocketeer') && defenders < maxDef) {
          role = 'defend';
        }
      }
      this.roles.set(r.id, role);
    }
    if (mine.length && !mine.some(r => this.roles.get(r.id) === 'attack')) {
      this.roles.set(mine[0].id, 'attack');
    }
  }

  // ---------------------------------------------------------------------------
  planRobot(sim, r) {
    const T = sim.turnTime;
    const w = WEAPONS[CLASSES[r.cls].weapon];
    const trait = this.ensureTrait(r);
    const orders = [];
    const st = () => projectTimeline(r, orders).final;
    const used = () => projectTimeline(r, orders).total;
    const easy = this.difficulty === 'easy';

    const inStorm = this.stormHazards.has(Math.floor(r.x) + ',' + Math.floor(r.y));
    const critical = r.carrying != null || sim.hostages.some(h => h.leader === r.id && h.state === 'following');
    const goal = this.chooseGoal(sim, r, inStorm);

    // 0. Emergency Storm Evacuation: move out of collapsing red zone immediately!
    if (inStorm && goal) {
      if (r.stance === 'crouch') orders.push({ type: 'stance', stance: 'stand' });
      this.addMove(sim, r, orders, goal, T * 0.75, false);
    }

    // 1. Evaluate Care Package urgency: if this robot is assigned a Care Package and can reach it,
    //    scavengers & scouts sprint for it first unless an enemy is point-blank (< 5.5m).
    const assignedCp = this.packageAssignees.get(r.id);
    const cpDist = assignedCp ? Math.hypot(assignedCp.x - r.x, assignedCp.y - r.y) : Infinity;
    const prioritizeCpSprint = assignedCp && !inStorm && (
      trait === 'scavenger' || r.cls === 'scout' || cpDist < 9.5
    );

    // 2. Combat assessment from current state
    const cur = st();
    const targets = this.findTargetsFrom(sim, r, cur.x, cur.y, w);
    let target = targets[0] || null;
    if (easy && this.rand() < 0.35) target = null;
    if (target && w.ammo !== undefined && cur.ammo <= 0) target = null;

    // If sprinting for a Care Package, only stop to fight if the enemy is blocking close-range
    const wantsToFightNow = target && (
      !critical || target.d < 5.0
    ) && (
      !prioritizeCpSprint || target.d < 5.5 || (trait === 'aggressive' && target.d < 9.0)
    );

    if (wantsToFightNow) {
      const holdCover = (
        trait === 'patient' ||
        r.cls === 'sniper' ||
        this.roles.get(r.id) === 'defend' ||
        (trait === 'tactical' && sim.map.coverScore(Math.floor(cur.x), Math.floor(cur.y)) >= 2)
      );

      // Crouch in cover before firing if patient/tactical/sniper
      if (holdCover && cur.stance === 'stand' && (r.cls === 'sniper' || sim.map.coverScore(Math.floor(cur.x), Math.floor(cur.y)) > 0) && !easy) {
        orders.push({ type: 'stance', stance: 'crouch' });
      }

      // Predict slight lead on moving visible enemies
      const aimX = target.x + (target.vx || 0) * 0.35;
      const aimY = target.y + (target.vy || 0) * 0.35;
      const shots = w.kind === 'bullet' ? w.shots : Math.min(cur.ammo, target.d > 7.5 && cur.ammo >= 2 ? 2 : 1);
      orders.push({ type: 'fire', tx: aimX, ty: aimY, targetId: target.e.id, shots });

      // Aggressive or high-ROF classes may fire a follow-up burst or advance-and-fire
      if (w.kind === 'bullet' && used() < T - 2.8 && r.cls !== 'sniper' && (trait === 'aggressive' || target.e.hp <= 45)) {
        orders.push({ type: 'fire', tx: aimX, ty: aimY, targetId: target.e.id, shots: Math.max(3, Math.floor(w.shots / 2)) });
      }

      // Reposition after shooting:
      // - Sneaky/Tactical robots duck into nearby cover or flank after firing
      // - Scavengers resume moving toward their Care Package / Health Kit
      // - Aggressive robots push closer if enemy is retreating, or strafe
      const rem = T - used();
      if (!holdCover && rem > 2.2 && goal) {
        const postFireSt = st();
        if (postFireSt.stance === 'crouch' && cpDist < 14) {
          orders.push({ type: 'stance', stance: 'stand' });
        }
        this.addMove(sim, r, orders, goal, T - used() - 1.8, trait !== 'aggressive');
      } else if (holdCover && rem > 2.4 && r.hp < r.maxHp * 0.55) {
        // Injured defender/patient robot activates Shield after firing!
        orders.push({ type: 'wait', dur: Math.min(3.0, rem - 0.5) });
      }

      this.finishTurnSmartly(sim, r, orders, T, target);
      return orders;
    }

    // 3. Movement toward objective / Care Package / flank lane
    if (goal && T - used() > 0.8) {
      const curSt = st();
      if (curSt.stance === 'crouch' && (Math.hypot(goal.x + 0.5 - curSt.x, goal.y + 0.5 - curSt.y) > 3.5 || prioritizeCpSprint)) {
        orders.push({ type: 'stance', stance: 'stand' });
      }
      // Reserve time at the end of the turn for post-move attack, Watch cones, or Shield
      let reserveTime = 1.8;
      if (critical || prioritizeCpSprint) reserveTime = 0.4;
      else if (trait === 'patient') reserveTime = 3.6; // moves cautiously, spends more time watching/shielding
      else if (trait === 'aggressive') reserveTime = 2.0;
      else if (r.cls === 'scout') reserveTime = 1.0;

      const preferCover = !critical && !prioritizeCpSprint && !easy && trait !== 'aggressive';
      this.addMove(sim, r, orders, goal, T - used() - reserveTime, preferCover);
    }

    // 4. Post-movement combat check: can we fire or lob a grenade from our new position?
    const afterMove = st();
    if (!critical && T - used() > 1.3 && (w.ammo === undefined || afterMove.ammo > 0)) {
      const postTargets = this.findTargetsFrom(sim, r, afterMove.x, afterMove.y, w);
      if (postTargets.length) {
        const pt = postTargets[0];
        const shots = w.kind === 'bullet' ? Math.max(2, Math.floor(w.shots * 0.75)) : 1;
        orders.push({ type: 'fire', tx: pt.x, ty: pt.y, targetId: pt.e.id, shots });
      } else if (w.kind === 'grenade' && afterMove.ammo > 0) {
        // Grenadiers can lob high-arc mortar grenades over buildings at known enemy positions!
        const lob = this.known.find(k => {
          const d = Math.hypot(k.x - afterMove.x, k.y - afterMove.y);
          return d <= w.range && d > w.radius + 1.0 &&
            sim.map.get(Math.floor(k.x), Math.floor(k.y)) !== TILE.WALL &&
            !this.friendlyNear(sim, r, k.x, k.y, w.radius + 0.6);
        });
        if (lob && (trait !== 'patient' || this.rand() < 0.85)) {
          orders.push({ type: 'fire', tx: lob.x, ty: lob.y, targetId: lob.e.id, shots: 1 });
        }
      }
    }

    this.finishTurnSmartly(sim, r, orders, T, target);
    return orders;
  }

  findTargetsFrom(sim, r, rx, ry, w) {
    const trait = this.ensureTrait(r);
    const fakeViewer = { ...r, x: rx, y: ry };
    const hostageNear = (k) => sim.hostages.some(h => h.alive && Math.hypot(h.x - k.x, h.y - k.y) < (w.kind === 'bullet' ? 1.8 : w.radius + 1));

    const candidates = this.known.filter(k => {
      const d = Math.hypot(k.x - rx, k.y - ry);
      if (d > w.range * 1.04) return false;
      if (w.kind === 'grenade') {
        // High-arc grenades can lob over houses/walls onto any non-wall tile!
        return d > w.radius + 0.7 && (k.visible || k.age <= 2) &&
          sim.map.get(Math.floor(k.x), Math.floor(k.y)) !== TILE.WALL;
      }
      if (!k.visible) return false;
      return sim.canSee(fakeViewer, k.e);
    }).map(k => ({ ...k, d: Math.hypot(k.x - rx, k.y - ry) }));

    const safe = candidates.filter(k => !this.friendlyInWayFrom(sim, r, rx, ry, k, w) && !hostageNear(k));
    safe.sort((a, b) => {
      const score = (t) => {
        let s = (t.e.hp / t.e.maxHp) * 1.2 + t.d / 18;
        if (t.e.carrying != null) s -= 1.4;
        if (trait === 'sneaky' && (t.e.cls === 'sniper' || t.e.cls === 'grenadier')) s -= 0.6;
        if (trait === 'aggressive') s = t.d / 10 + (t.e.hp / t.e.maxHp) * 0.5;
        return s;
      };
      return score(a) - score(b);
    });
    return safe;
  }

  // Chains 2-second Watch cones across likely threat angles and uses Shield ('wait') when injured or holding an objective
  finishTurnSmartly(sim, r, orders, T, primaryTarget) {
    const trait = this.ensureTrait(r);
    let tl = projectTimeline(r, orders);
    let rem = T - tl.total;
    if (rem < 0.45) return;

    const end = tl.final;
    const cover = sim.map.coverScore(Math.floor(end.x), Math.floor(end.y));
    const injured = r.hp < r.maxHp * 0.55;
    const enemyClose = this.known.some(k => Math.hypot(k.x - end.x, k.y - end.y) < 13);

    // Crouch if ending on a cover tile and we have time
    if (end.stance === 'stand' && cover > 0 && rem > 1.8 && (trait === 'patient' || trait === 'tactical' || trait === 'sneaky')) {
      orders.push({ type: 'stance', stance: 'crouch' });
      tl = projectTimeline(r, orders);
      rem = T - tl.total;
    }

    // If injured or out of ammo while enemies are nearby, use Shield ('wait') to cut incoming damage by 50%!
    if ((injured || end.ammo <= 0) && enemyClose && rem >= 1.2 && (trait !== 'aggressive' || r.hp < r.maxHp * 0.35)) {
      const shieldDur = Math.min(rem, trait === 'patient' ? rem : Math.max(2.0, rem * 0.65));
      orders.push({ type: 'wait', dur: shieldDur });
      tl = projectTimeline(r, orders);
      rem = T - tl.total;
    }

    // Fill remaining time with 2-second Watch ('overwatch') cones scanning primary & secondary threat vectors
    let watchStep = 0;
    while (rem >= 0.45) {
      const dur = Math.min(2.0, rem);
      let ang;
      const ref = primaryTarget || this.nearestKnown(end.x, end.y);
      if (ref) {
        const baseAng = Math.atan2(ref.y - end.y, ref.x - end.x);
        // Alternate slightly between primary direction and flank direction on multi-watch chains
        const offset = watchStep === 0 ? 0 : (watchStep % 2 === 1 ? 0.42 : -0.42);
        ang = baseAng + offset;
      } else {
        // Face toward the nearest enemy base or open avenue rather than always staring at map center
        const foes = sim.teams.filter(t => t.id !== r.team && sim.teamAlive(t.id));
        if (foes.length) {
          const fb = sim.map.baseOfTeam(foes[(r.id + watchStep) % foes.length].id);
          ang = Math.atan2(fb.cy - end.y, fb.cx - end.x);
        } else {
          ang = Math.atan2(sim.map.h / 2 - end.y, sim.map.w / 2 - end.x);
        }
      }
      orders.push({ type: 'overwatch', angle: ang, dur });
      rem -= dur;
      watchStep++;
      if (watchStep >= 4) break;
    }
  }

  nearestKnown(x, y) {
    let best = null, bd = Infinity;
    for (const k of this.known) {
      const d = Math.hypot(k.x - x, k.y - y);
      if (d < bd) { bd = d; best = k; }
    }
    return best;
  }

  friendlyNear(sim, r, x, y, rad) {
    return sim.robots.some(o => o.alive && o.team === r.team && Math.hypot(o.x - x, o.y - y) < rad) ||
      sim.hostages.some(h => h.alive && Math.hypot(h.x - x, h.y - y) < rad);
  }

  friendlyInWayFrom(sim, r, rx, ry, k, w) {
    if (w.kind === 'grenade') return this.friendlyNear(sim, r, k.x, k.y, w.radius + 0.5);
    const dx = k.x - rx, dy = k.y - ry, L = Math.hypot(dx, dy);
    if (L < 1e-4) return false;
    for (const o of [...sim.robots, ...sim.hostages]) {
      if (!o.alive || o.id === r.id || (o.kind === 'robot' && o.team !== r.team)) continue;
      const ox = o.x - rx, oy = o.y - ry;
      const t = (ox * dx + oy * dy) / (L * L);
      if (t < 0 || t > 1.05) continue;
      const px = ox - dx * t, py = oy - dy * t;
      if (Math.hypot(px, py) < 0.75) return true;
    }
    if (w.kind === 'rocket') return this.friendlyNear(sim, r, k.x, k.y, w.radius + 0.4);
    return false;
  }

  // Adds a move order toward goal limited to `budget` seconds, with personality-based path costs.
  addMove(sim, r, orders, goal, budget, preferCover) {
    if (budget < 0.4 || !goal) return;
    const canCrossWater = r.cls === 'scout';
    const trait = this.ensureTrait(r);
    const st = projectTimeline(r, orders).final;
    const sx = Math.floor(st.x), sy = Math.floor(st.y);
    let gx = Math.floor(goal.x), gy = Math.floor(goal.y);
    if (!sim.map.walkable(gx, gy, canCrossWater)) {
      const alt = nearestWalkable(sim.map, gx, gy, canCrossWater);
      if (!alt) return;
      gx = alt.x; gy = alt.y;
    }
    if (sx === gx && sy === gy) return;

    const S = sim.map.w;
    const occupied = new Set(sim.robots.filter(o => o.alive && o.id !== r.id).map(o => Math.floor(o.x) + ',' + Math.floor(o.y)));
    const path = sim.map.findPath(sx, sy, gx, gy, {
      canCrossWater,
      extraCost: (x, y) => {
        const key = x + ',' + y;
        let cost = 0;
        if (this.stormHazards.has(key)) cost += 45;
        if (this.reserved.has(key)) cost += 4;
        if (occupied.has(key)) cost += 2.5;
        // Penalize walking along exact same tiles as teammates so robots fan out across multiple lanes
        const sharedCount = this.plannedPaths.get(key) || 0;
        if (sharedCount > 0) cost += sharedCount * 1.6;

        // Personality pathing preferences:
        const distCenter = Math.hypot(x + 0.5 - S / 2, y + 0.5 - S / 2);
        if (trait === 'sneaky') {
          // Sneaky robots strongly avoid the open center of the map and hug perimeter / cover
          if (distCenter < S * 0.24) cost += (S * 0.24 - distCenter) * 0.55;
          if (sim.map.coverScore(x, y) > 0) cost -= 0.25;
        } else if (trait === 'patient' || trait === 'tactical') {
          // Prefer cover-rich routes and avoid exposed center tiles
          if (distCenter < S * 0.18) cost += 0.8;
          if (sim.map.coverScore(x, y) > 0) cost -= 0.2;
        }
        return Math.max(0, cost);
      },
    });
    if (!path || !path.length) return;

    let k = 0;
    for (let i = 1; i <= path.length; i++) {
      const { dur } = orderDuration(r, { type: 'move', path: path.slice(0, i) }, st);
      if (dur > budget) break;
      k = i;
    }
    if (!k) return;

    if (preferCover && k < path.length) {
      let bestK = k, bestS = -Infinity;
      for (let i = Math.max(1, k - 3); i <= k; i++) {
        const p = path[i - 1];
        const key = p.x + ',' + p.y;
        if (this.stormHazards.has(key)) continue;
        const coverWeight = (trait === 'patient' || trait === 'tactical') ? 1.45 : 1.0;
        const s = sim.map.coverScore(p.x, p.y) * coverWeight + i * 0.25 - (this.reserved.has(key) ? 5 : 0);
        if (s > bestS) { bestS = s; bestK = i; }
      }
      k = bestK;
    }

    while (k > 1 && this.reserved.has(path[k - 1].x + ',' + path[k - 1].y)) k--;
    const pp = path.slice(0, k);
    const end = pp[pp.length - 1];
    this.reserved.add(end.x + ',' + end.y);
    for (const step of pp) {
      const sk = step.x + ',' + step.y;
      this.plannedPaths.set(sk, (this.plannedPaths.get(sk) || 0) + 1);
    }
    orders.push({ type: 'move', path: pp });
  }

  // Selects a strategic goal tile based on hazards, Care Packages, Health Kits, game mode, and personality trait
  chooseGoal(sim, r, inStorm = false) {
    const map = sim.map;
    const S = map.w;
    const canCrossWater = r.cls === 'scout';
    const trait = this.ensureTrait(r);
    const tile = (x, y) => ({ x: Math.max(1, Math.min(S - 2, Math.floor(x))), y: Math.max(1, Math.min(S - 2, Math.floor(y))) });
    const myBase = map.baseOfTeam(r.team);
    const role = this.roles.get(r.id) || 'attack';

    // 1. Storm Evacuation Goal: find nearest safe walkable tile away from the collapsing wall
    if (inStorm) {
      let best = null, bestScore = Infinity;
      for (let y = 2; y < S - 2; y += 2) {
        for (let x = 2; x < S - 2; x += 2) {
          if (!map.walkable(x, y, canCrossWater) || this.stormHazards.has(x + ',' + y)) continue;
          const d = Math.hypot(x + 0.5 - r.x, y + 0.5 - r.y);
          if (d < bestScore) { bestScore = d; best = { x, y }; }
        }
      }
      if (best) return best;
    }

    // 2. Active Care Package Acquisition!
    //    - Assigned interceptors always go for their Care Package.
    //    - Unassigned robots also grab any unclaimed Care Package within range (especially scavengers/scouts).
    if (this.packageAssignees.has(r.id)) {
      const cp = this.packageAssignees.get(r.id);
      return tile(cp.x, cp.y);
    }
    const maxCpDist = trait === 'scavenger' ? S * 0.85 : (r.cls === 'scout' ? S * 0.65 : S * 0.42);
    const freePackages = (sim.carePackages || [])
      .filter(cp => !cp.taken && !this.stormHazards.has(Math.floor(cp.x) + ',' + Math.floor(cp.y)))
      .map(cp => ({ cp, d: Math.hypot(cp.x - r.x, cp.y - r.y) }))
      .filter(item => item.d <= maxCpDist && (!this.claimedPackages.has(item.cp.id) || item.d < 10))
      .sort((a, b) => a.d - b.d);

    if (freePackages.length && r.carrying == null) {
      const chosen = freePackages[0].cp;
      this.claimedPackages.add(chosen.id);
      return tile(chosen.x, chosen.y);
    }

    // 3. Health & Ammo Kit Acquisition when damaged or low on ammo!
    const w = WEAPONS[CLASSES[r.cls].weapon];
    const needsHealth = r.hp < r.maxHp * (trait === 'scavenger' ? 0.85 : 0.68);
    const needsAmmo = w.ammo !== undefined && r.ammo <= Math.ceil(w.ammo * 0.35);
    if ((needsHealth || needsAmmo) && r.carrying == null) {
      const maxKitDist = (r.hp < r.maxHp * 0.4 || r.ammo === 0 || trait === 'scavenger') ? S * 0.75 : 16;
      const kits = (sim.healthKits || [])
        .filter(hk => !hk.taken && !this.claimedKits.has(hk) && !this.stormHazards.has(Math.floor(hk.x) + ',' + Math.floor(hk.y)))
        .map(hk => ({ hk, d: Math.hypot(hk.x - r.x, hk.y - r.y) }))
        .filter(item => item.d <= maxKitDist)
        .sort((a, b) => a.d - b.d);
      if (kits.length) {
        this.claimedKits.add(kits[0].hk);
        return tile(kits[0].hk.x, kits[0].hk.y);
      }
    }

    // Helper: personality-driven tactical positioning or multi-lane exploration (never congregating in map center!)
    const strategicEnemyOrFlankGoal = () => {
      const k = this.selectEnemyTargetForTrait(sim, r, trait);
      if (k) {
        return this.computeEngagementPosition(sim, r, k, trait);
      }
      return this.chooseFlankOrPatrolWaypoint(sim, r, trait);
    };

    const defendSpot = () => {
      const key = 'def' + r.id;
      const curDef = this[key];
      if (!curDef || this.stormHazards.has(curDef.x + ',' + curDef.y)) {
        const fx = myBase.flagX, fy = myBase.flagY;
        let best = null, bs = -Infinity;
        for (let y = Math.floor(fy) - 6; y <= Math.floor(fy) + 6; y++) {
          for (let x = Math.floor(fx) - 6; x <= Math.floor(fx) + 6; x++) {
            if (!map.walkable(x, y, canCrossWater) || this.stormHazards.has(x + ',' + y)) continue;
            const d = Math.hypot(x + 0.5 - fx, y + 0.5 - fy);
            if (d > 6 || d < 1.8) continue;
            const s = map.coverScore(x, y) * 1.4 + this.rand() * 0.6 - (this.reserved.has(x + ',' + y) ? 4 : 0);
            if (s > bs) { bs = s; best = { x, y }; }
          }
        }
        this[key] = best || tile(fx, fy);
      }
      return this[key];
    };

    // 4. Mode-specific objectives
    if (sim.mode === 'ctf') {
      if (r.carrying != null) return tile(myBase.cx, myBase.cy);
      const own = sim.flags.find(f => f.team === r.team);
      if (own && own.state !== 'home') {
        const d = Math.hypot(own.x - r.x, own.y - r.y);
        if (role === 'defend' || d < 12) return tile(own.x, own.y);
      }
      if (role === 'defend') return defendSpot();
      const flags = sim.flags.filter(f => f.team !== r.team && sim.teamAlive(f.team) &&
        !(f.state === 'carried' && sim.entity(f.carrier)?.team === r.team));
      if (flags.length) {
        flags.sort((a, b) => Math.hypot(a.x - r.x, a.y - r.y) - Math.hypot(b.x - r.x, b.y - r.y));
        return tile(flags[0].x, flags[0].y);
      }
      const carrier = sim.robots.find(o => o.alive && o.team === r.team && o.carrying != null);
      if (carrier) return tile(carrier.x, carrier.y);
      return strategicEnemyOrFlankGoal();
    }

    if (sim.mode === 'hostage') {
      if (sim.hostages.some(h => h.leader === r.id && h.state === 'following')) return tile(myBase.cx, myBase.cy);
      if (role === 'defend') {
        const esc = sim.robots.find(o => o.alive && o.team !== r.team && sim.hostages.some(h => h.leader === o.id) && this.memory.has(o.id));
        if (esc) { const m = this.memory.get(esc.id); return tile(m.x, m.y); }
      }
      const free = sim.hostages.filter(h => h.alive && h.state === 'free' && !this.claimed.has(h.id));
      if (free.length) {
        free.sort((a, b) => Math.hypot(a.x - r.x, a.y - r.y) - Math.hypot(b.x - r.x, b.y - r.y));
        this.claimed.add(free[0].id);
        return tile(free[0].x, free[0].y);
      }
      const esc = sim.robots.find(o => o.alive && o.team !== r.team && sim.hostages.some(h => h.leader === o.id));
      if (esc && this.memory.has(esc.id)) { const m = this.memory.get(esc.id); return tile(m.x, m.y); }
      return role === 'defend' ? defendSpot() : strategicEnemyOrFlankGoal();
    }

    if (sim.mode === 'treasure') {
      const left = sim.treasures.filter(t => !t.taken && !this.claimed.has(t.id) && !this.stormHazards.has(Math.floor(t.x) + ',' + Math.floor(t.y)));
      if (left.length && (r.cls !== 'sniper' || trait === 'scavenger' || this.rand() < 0.6)) {
        left.sort((a, b) => Math.hypot(a.x - r.x, a.y - r.y) - Math.hypot(b.x - r.x, b.y - r.y));
        this.claimed.add(left[0].id);
        return tile(left[0].x, left[0].y);
      }
      return strategicEnemyOrFlankGoal();
    }

    return strategicEnemyOrFlankGoal();
  }

  // Chooses which known enemy this robot should focus on based on its personality trait
  selectEnemyTargetForTrait(sim, r, trait) {
    if (!this.known.length) return null;
    const scored = this.known.map(k => {
      const d = Math.hypot(k.x - r.x, k.y - r.y);
      let s = d;
      if (trait === 'sneaky') {
        // Prefer isolated backline targets (snipers/grenadiers) or targets away from other enemies
        const nearbyAlliesOfEnemy = this.known.filter(o => o.e.id !== k.e.id && Math.hypot(o.x - k.x, o.y - k.y) < 6).length;
        s += nearbyAlliesOfEnemy * 4.5;
        if (k.e.cls === 'sniper' || k.e.cls === 'grenadier') s -= 6;
      } else if (trait === 'aggressive') {
        // Prefer closest or damaged enemy
        s = d * 0.85 + (k.e.hp / k.e.maxHp) * 5;
      } else if (trait === 'tactical') {
        // Prefer enemies already engaged by a teammate so we can create a crossfire
        const teammateClose = sim.robots.some(m => m.alive && m.team === r.team && m.id !== r.id && Math.hypot(m.x - k.x, m.y - k.y) < 12);
        if (teammateClose) s -= 4.5;
      }
      return { k, s };
    });
    scored.sort((a, b) => a.s - b.s);
    return scored[0].k;
  }

  // Computes an engagement tile relative to target `k` instead of walking blindly onto `k`'s exact tile
  computeEngagementPosition(sim, r, k, trait) {
    const map = sim.map;
    const S = map.w;
    const w = WEAPONS[CLASSES[r.cls].weapon];
    const canCrossWater = r.cls === 'scout';
    const tile = (x, y) => ({ x: Math.max(1, Math.min(S - 2, Math.floor(x))), y: Math.max(1, Math.min(S - 2, Math.floor(y))) });
    const dist = Math.hypot(k.x - r.x, k.y - r.y);

    // Desired standoff distance by personality and weapon
    let idealDist = w.range * 0.62;
    if (trait === 'aggressive') idealDist = Math.min(w.range * 0.45, 6.5);
    else if (trait === 'patient' || r.cls === 'sniper') idealDist = w.range * 0.78;
    else if (trait === 'sneaky') idealDist = Math.min(w.range * 0.55, 7.5);
    else if (w.kind === 'grenade') idealDist = Math.min(w.range * 0.72, 11.5);

    // If sniper/patient is already within comfortable range and in cover, hold position
    if ((trait === 'patient' || r.cls === 'sniper') && dist <= w.range * 0.92 && dist >= 7 && map.coverScore(Math.floor(r.x), Math.floor(r.y)) > 0) {
      return null;
    }

    // Search candidate tiles around the enemy at the desired flanking angle and standoff range
    const baseAngle = Math.atan2(r.y - k.y, r.x - k.x);
    // Sneaky and tactical robots offset their approach angle by 50°-95° to flank from the side!
    const flankSign = (r.id % 2 === 0) ? 1 : -1;
    let angleOffset = 0;
    if (trait === 'sneaky') angleOffset = flankSign * 1.35;
    else if (trait === 'tactical') angleOffset = flankSign * 0.85;
    else if (trait === 'scavenger') angleOffset = flankSign * 0.55;

    let bestTile = null, bestScore = -Infinity;
    for (let aStep = -2; aStep <= 2; aStep++) {
      const ang = baseAngle + angleOffset + aStep * 0.35;
      for (const rMult of [0.85, 1.0, 1.15]) {
        const d = Math.max(3.0, idealDist * rMult);
        const cx = Math.floor(k.x + Math.cos(ang) * d);
        const cy = Math.floor(k.y + Math.sin(ang) * d);
        if (cx < 1 || cy < 1 || cx >= S - 1 || cy >= S - 1) continue;
        if (!map.walkable(cx, cy, canCrossWater) || this.stormHazards.has(cx + ',' + cy)) continue;
        if (this.reserved.has(cx + ',' + cy)) continue;

        const cover = map.coverScore(cx, cy);
        const travel = Math.hypot(cx + 0.5 - r.x, cy + 0.5 - r.y);
        // Penalize clustering near teammates
        const allyCrowd = sim.robots.some(m => m.alive && m.team === r.team && m.id !== r.id && Math.hypot(m.x - (cx + 0.5), m.y - (cy + 0.5)) < 4.0) ? 3.5 : 0;
        const score = cover * 1.8 - travel * 0.18 - Math.abs(aStep) * 0.4 - allyCrowd;
        if (score > bestScore) {
          bestScore = score;
          bestTile = { x: cx, y: cy };
        }
      }
    }

    return bestTile || tile(k.x, k.y);
  }

  // Assigns diverse flanking corridors, perimeter routes, and vantage points when no enemy is currently spotted
  // so robots NEVER all march to (S/2, S/2)!
  chooseFlankOrPatrolWaypoint(sim, r, trait) {
    const map = sim.map;
    const S = map.w;
    const canCrossWater = r.cls === 'scout';
    const curWp = this.waypoints.get(r.id);
    if (curWp && sim.turn < curWp.expiresTurn &&
        Math.hypot(curWp.x + 0.5 - r.x, curWp.y + 0.5 - r.y) > 3.2 &&
        !this.stormHazards.has(curWp.x + ',' + curWp.y)) {
      return { x: curWp.x, y: curWp.y };
    }

    const foes = sim.teams.filter(t => t.id !== r.team && sim.teamAlive(t.id));
    const foeBase = foes.length
      ? map.baseOfTeam(foes[(r.id + sim.turn) % foes.length].id)
      : { cx: S / 2, cy: S / 2 };
    const myBase = map.baseOfTeam(r.team);

    // Vector from our base to enemy base, plus perpendicular flank vector
    const dx = foeBase.cx - myBase.cx;
    const dy = foeBase.cy - myBase.cy;
    const len = Math.max(1, Math.hypot(dx, dy));
    const ux = dx / len, uy = dy / len;
    const px = -uy, py = ux; // perpendicular vector for left/right flanking lanes

    let targetX, targetY;
    const laneSign = (r.id % 2 === 0) ? 1 : -1;

    if (trait === 'sneaky') {
      // Wide perimeter flank along map edges toward enemy side
      const progress = 0.55 + this.rand() * 0.35;
      const flankWidth = S * (0.32 + this.rand() * 0.1);
      targetX = myBase.cx + dx * progress + px * laneSign * flankWidth;
      targetY = myBase.cy + dy * progress + py * laneSign * flankWidth;
    } else if (trait === 'patient') {
      // Hold a high-cover ridge or bridge overlook 35%-55% of the way across the map, off-center
      const progress = 0.36 + this.rand() * 0.2;
      const flankWidth = S * (0.16 + this.rand() * 0.14) * laneSign;
      targetX = myBase.cx + dx * progress + px * flankWidth;
      targetY = myBase.cy + dy * progress + py * flankWidth;
    } else if (trait === 'scavenger') {
      // Patrol supply drop rings (mid-outer quadrants where Care Packages frequently land)
      const angle = ((r.id * 2.1 + sim.turn * 1.1) % (Math.PI * 2));
      const rad = S * (0.26 + this.rand() * 0.14);
      targetX = S / 2 + Math.cos(angle) * rad;
      targetY = S / 2 + Math.sin(angle) * rad;
    } else if (trait === 'tactical') {
      // Mid-flank cover corridor
      const progress = 0.5 + this.rand() * 0.25;
      const flankWidth = S * 0.22 * laneSign;
      targetX = myBase.cx + dx * progress + px * flankWidth;
      targetY = myBase.cy + dy * progress + py * flankWidth;
    } else {
      // Aggressive: push toward enemy base along a slightly offset attack lane
      const progress = 0.68 + this.rand() * 0.25;
      const flankWidth = S * 0.12 * laneSign;
      targetX = myBase.cx + dx * progress + px * flankWidth;
      targetY = myBase.cy + dy * progress + py * flankWidth;
    }

    const tx = Math.max(2, Math.min(S - 3, Math.floor(targetX)));
    const ty = Math.max(2, Math.min(S - 3, Math.floor(targetY)));

    // Snap to a nearby walkable tile with good cover and outside storm warning zones
    let best = null, bestScore = -Infinity;
    for (let oy = -4; oy <= 4; oy++) {
      for (let ox = -4; ox <= 4; ox++) {
        const cx = tx + ox, cy = ty + oy;
        if (cx < 2 || cy < 2 || cx >= S - 2 || cy >= S - 2) continue;
        if (!map.walkable(cx, cy, canCrossWater) || this.stormHazards.has(cx + ',' + cy)) continue;
        const cover = map.coverScore(cx, cy);
        const distPenalty = Math.hypot(ox, oy) * 0.25;
        const s = cover * (trait === 'patient' || trait === 'tactical' ? 1.8 : 0.9) - distPenalty + this.rand() * 0.4;
        if (s > bestScore) {
          bestScore = s;
          best = { x: cx, y: cy };
        }
      }
    }

    const chosen = best || nearestWalkable(map, tx, ty, canCrossWater) || { x: Math.floor(foeBase.cx), y: Math.floor(foeBase.cy) };
    this.waypoints.set(r.id, { x: chosen.x, y: chosen.y, expiresTurn: sim.turn + 2 });
    return chosen;
  }
}

function nearestWalkable(map, x, y, canCrossWater = false) {
  for (let rad = 1; rad < 8; rad++) {
    for (let dy = -rad; dy <= rad; dy++) for (let dx = -rad; dx <= rad; dx++) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) !== rad) continue;
      if (map.walkable(x + dx, y + dy, canCrossWater)) return { x: x + dx, y: y + dy };
    }
  }
  return null;
}

function makeRand(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// unused imports guard for bundlers
void SIGHT_RANGE; void TILE; void angleDiff;
