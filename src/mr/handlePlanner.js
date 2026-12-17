import * as THREE from 'three';
import { CLASSES, WEAPONS, SIGHT_RANGE, TILE, AIRSTRIKE_RADIUS } from '../core/config.js';
import { createRobotModel, poseRobot } from '../core/models.js';
import { projectTimeline, orderDuration, splitMovePathByTime } from '../core/sim.js';
import { createKeycap3D, paintKeycap } from './palmHud.js';

const HANDLE_HEIGHT = 0.115; // 11.5cm above tabletop (cleanly clears miniature houses/trees)
const AIM_HANDLE_HEIGHT = 0.130; // 13cm above tabletop for Watch/Fire/Grenade/Deploy handle
const RING_RADIUS = 0.020;   // 2.0cm pinch ring radius
const GRAB_RADIUS = 0.068;   // 6.8cm comfortable hand/controller grab radius

const _qTmpPos = new THREE.Vector3();
const _qCamPos = new THREE.Vector3();
const _qToCam = new THREE.Vector3();
const _qRight = new THREE.Vector3();
const _qUp = new THREE.Vector3(0, 1, 0);
const _tmpV1 = new THREE.Vector3();
const _tmpV2 = new THREE.Vector3();
const _tmpDelta = new THREE.Vector3();
const _tmpQuat = new THREE.Quaternion();
const _tmpUp = new THREE.Vector3(0, 1, 0);

function isDeployTool(tool) {
  return tool === 'airstrike' || tool === 'robohound' || tool === 'electrobot';
}

export class HandlePlanner {
  constructor(arenaRoot, world) {
    this.arenaRoot = arenaRoot;
    this.world = world;

    this.group = new THREE.Group();
    this.arenaRoot.add(this.group);

    this.handles = new Map(); // robotId -> { id, root, ring, orb, stem, ringMat, stemMat, anchorLocal, grabTarget }
    this.waypointGhosts = new Map(); // robotId -> { cls, team, rig }

    // Shared low-poly handle geometries tuned for smooth 72Hz Quest stereo
    this._ringGeo = new THREE.TorusGeometry(RING_RADIUS, 0.0042, 5, 12);
    this._selRingGeo = new THREE.TorusGeometry(0.026, 0.0028, 4, 12);
    this._orbGeo = new THREE.OctahedronGeometry(0.010, 0);
    this._stemGeo = new THREE.CylinderGeometry(0.0024, 0.0024, 1, 5);
    this._hitGeo = new THREE.SphereGeometry(0.034, 8, 8);
    this._hitMat = new THREE.MeshBasicMaterial({ visible: false });

    // Elastic string mesh (stretches in arenaRoot space during a pull)
    this.stringMat = new THREE.MeshBasicMaterial({
      color: 0x52ebff,
      transparent: true,
      opacity: 0.95,
    });
    this.elasticString = new THREE.Mesh(
      new THREE.CylinderGeometry(0.0030, 0.0030, 1, 6),
      this.stringMat
    );
    this.elasticString.visible = false;
    this.arenaRoot.add(this.elasticString);

    this.activePull = null;
    this._dragGhost = null;
    this._tlCache = new Map();
    this.lastQuickBtnSig = '';

    // Secondary 3D grab handle at end of Watch / Fire / Grenade or Loot-Box deploy target
    this.aimState = null;
    this.activeAimPull = null;
    this.lastAimPreviewSig = '';
    this.aimHandle = this._buildAimHandle();

    // Floating non-Move quick-action cluster beside the selected robot's handle (billboarded in scene space)
    this.quickGroup = new THREE.Group();
    this.quickGroup.visible = false;
    (this.arenaRoot.parent || this.arenaRoot).add(this.quickGroup);
    this.quickButtons = [];
    this.quickBtnMap = new Map();
    this.quickHoverId = null;
    this._buildQuickActions();
  }

  _buildQuickActions() {
    const pw = 0.132;
    const ph = 0.172;
    const plate = new THREE.Mesh(
      new THREE.BoxGeometry(pw, ph, 0.006),
      new THREE.MeshLambertMaterial({ color: 0x09111f, transparent: false })
    );
    plate.position.set(0, 0, -0.002);
    this.quickGroup.add(plate);

    const border = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(pw + 0.003, ph + 0.003, 0.008)),
      new THREE.LineBasicMaterial({ color: 0x00e5a8, transparent: true, opacity: 0.78 })
    );
    border.position.copy(plate.position);
    this.quickGroup.add(border);

    // Compact Turn Timeline Bar at top of floating robot mini menu
    this.quickTlCanvas = document.createElement('canvas');
    this.quickTlCanvas.width = 384;
    this.quickTlCanvas.height = 100;
    this.quickTlCtx = this.quickTlCanvas.getContext('2d');
    this.quickTlTex = new THREE.CanvasTexture(this.quickTlCanvas);
    this.quickTlTex.colorSpace = THREE.SRGBColorSpace;
    this.quickTlTex.anisotropy = 4;
    this.lastQuickTlSig = '';
    const tlMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(0.120, 0.032),
      new THREE.MeshBasicMaterial({ map: this.quickTlTex })
    );
    tlMesh.position.set(0, 0.066, 0.003);
    this.quickGroup.add(tlMesh);

    const defs = [
      { id: 'fire', label: 'FIRE', sub: 'TARGET', accent: '#ff7043', x: -0.031, y: 0.030, w: 0.056, h: 0.028, texW: 192, texH: 96 },
      { id: 'stance', label: 'CROUCH', sub: 'STANCE', accent: '#ffa726', x: 0.031, y: 0.030, w: 0.056, h: 0.028, texW: 192, texH: 96 },
      { id: 'shield', label: 'WAIT', sub: '+2.0s', accent: '#42a5f5', x: -0.031, y: -0.001, w: 0.056, h: 0.028, texW: 192, texH: 96 },
      { id: 'watch', label: 'WATCH', sub: 'GUARD', accent: '#ba68c8', x: 0.031, y: -0.001, w: 0.056, h: 0.028, texW: 192, texH: 96 },
      { id: 'undo', label: 'UNDO', sub: 'LAST', accent: '#ffb300', x: -0.031, y: -0.032, w: 0.056, h: 0.028, texW: 192, texH: 96 },
      { id: 'clear', label: 'CLEAR', sub: 'ALL', accent: '#ef5350', x: 0.031, y: -0.032, w: 0.056, h: 0.028, texW: 192, texH: 96 },
      { id: 'execute', label: 'EXECUTE ▸', sub: 'RUN TURN', accent: '#28d17c', x: 0, y: -0.066, w: 0.118, h: 0.030, texW: 256, texH: 96 },
    ];
    for (const d of defs) {
      const btn = createKeycap3D({
        id: d.id,
        w: d.w,
        h: d.h,
        depth: 0.009,
        label: d.label,
        sub: d.sub,
        accent: d.accent,
        texW: d.texW,
        texH: d.texH,
      });
      btn.group.position.set(d.x, d.y, 0.003);
      this.quickGroup.add(btn.group);
      this.quickButtons.push(btn);
      this.quickBtnMap.set(d.id, btn);
    }

    // Collapsible Care-Package Deploy Row below Execute (y = -0.104), only visible when team holds drops
    this.quickCarePlate = new THREE.Mesh(
      new THREE.BoxGeometry(pw, 0.036, 0.006),
      new THREE.MeshLambertMaterial({ color: 0x101829, transparent: false })
    );
    this.quickCarePlate.position.set(0, -0.104, -0.002);
    this.quickCarePlate.visible = false;
    this.quickGroup.add(this.quickCarePlate);

    this.quickCareBorder = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(pw + 0.003, 0.039, 0.008)),
      new THREE.LineBasicMaterial({ color: 0xffd54f, transparent: true, opacity: 0.85 })
    );
    this.quickCareBorder.position.copy(this.quickCarePlate.position);
    this.quickCareBorder.visible = false;
    this.quickGroup.add(this.quickCareBorder);

    this.quickCareIds = ['airstrike', 'robohound', 'electrobot'];
    const careDefs = [
      { id: 'airstrike', label: 'AIR', sub: '×1', accent: '#ff5252' },
      { id: 'robohound', label: 'HOUND', sub: '×1', accent: '#3dd598' },
      { id: 'electrobot', label: 'ELECTRO', sub: '×1', accent: '#33ddff' },
    ];
    for (const d of careDefs) {
      const btn = createKeycap3D({
        id: d.id,
        w: 0.040,
        h: 0.028,
        depth: 0.009,
        label: d.label,
        sub: d.sub,
        accent: d.accent,
        texW: 144,
        texH: 96,
      });
      btn.visible = false;
      btn.group.visible = false;
      btn.group.position.set(0, -0.104, 0.003);
      this.quickGroup.add(btn.group);
      this.quickButtons.push(btn);
      this.quickBtnMap.set(d.id, btn);
    }
  }

  _paintQuickTimeline(bot, tl, turnTime) {
    const ctx = this.quickTlCtx;
    const W = this.quickTlCanvas.width;
    const H = this.quickTlCanvas.height;
    const rem = Math.max(0, turnTime - (tl?.total || 0));
    const isFull = rem <= 0.12;

    ctx.fillStyle = '#0c182b';
    ctx.fillRect(0, 0, W, H);
    ctx.strokeStyle = isFull ? '#f59e0b' : '#2e507d';
    ctx.lineWidth = 3;
    ctx.strokeRect(1.5, 1.5, W - 3, H - 3);

    // Top line: unit name + remaining turn seconds
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.font = '800 22px Inter, system-ui, sans-serif';
    ctx.fillStyle = '#e6f3ff';
    ctx.fillText(bot.name.toUpperCase(), 12, 22);

    ctx.textAlign = 'right';
    ctx.font = '800 21px Inter, system-ui, sans-serif';
    ctx.fillStyle = isFull ? '#ffb74d' : '#58f2ff';
    ctx.fillText(isFull ? `FULL (${turnTime}s)` : `${rem.toFixed(1)}s / ${turnTime}s`, W - 12, 22);

    // Timeline bar
    const barX = 10;
    const barY = 42;
    const barW = W - 20;
    const barH = 44;
    ctx.fillStyle = '#060c17';
    ctx.fillRect(barX, barY, barW, barH);
    ctx.strokeStyle = isFull ? '#f59e0b' : '#243a5a';
    ctx.lineWidth = 2;
    ctx.strokeRect(barX, barY, barW, barH);

    const usableW = barW - 4;
    if (turnTime > 0) {
      const segColors = {
        move: '#00c8ff',
        fire: '#ff4d2e',
        stance: '#f59e0b',
        wait: '#3b82f6',
        overwatch: '#c044ff',
      };
      const segShort = {
        move: 'MV',
        fire: 'FIRE',
        stance: 'STN',
        wait: 'WAIT',
        overwatch: 'WCH',
      };
      for (const seg of (tl?.segs || [])) {
        const type = seg.order?.type;
        const dur = Math.max(0, seg.end - seg.start);
        const startRatio = THREE.MathUtils.clamp(seg.start / turnTime, 0, 1);
        const endRatio = THREE.MathUtils.clamp(seg.end / turnTime, 0, 1);
        const sx = barX + 2 + startRatio * usableW;
        const sw = Math.max(4, (endRatio - startRatio) * usableW - 2);
        if (sx < barX + usableW && sw > 1) {
          ctx.fillStyle = segColors[type] || '#64b5f6';
          ctx.fillRect(sx, barY + 3, Math.min(sw, barX + usableW - sx), barH - 6);
          const lbl = segShort[type] || '';
          if (lbl && sw >= 30) {
            ctx.textAlign = 'center';
            ctx.font = '900 17px Inter, system-ui, sans-serif';
            ctx.fillStyle = '#06101c';
            const textStr = sw >= 78 ? `${lbl} ${dur.toFixed(1)}s` : lbl;
            ctx.fillText(textStr, sx + Math.min(sw, barX + usableW - sx) * 0.5, barY + barH * 0.44);
          }
        }
      }

      const stepSec = turnTime <= 6 ? 1 : 2;
      ctx.font = '700 13px monospace';
      ctx.textAlign = 'center';
      for (let s = stepSec; s < turnTime; s += stepSec) {
        const tx = barX + 2 + (s / turnTime) * usableW;
        ctx.fillStyle = 'rgba(255,255,255,0.45)';
        ctx.fillRect(tx, barY + 2, 1.5, 10);
        ctx.fillStyle = 'rgba(220,238,255,0.78)';
        ctx.fillText(`${s}s`, tx, barY + barH - 8);
      }
    }
    this.quickTlTex.needsUpdate = true;
  }

  _updateQuickBtn(id, patch) {
    const btn = this.quickBtnMap.get(id);
    if (!btn) return;
    Object.assign(btn, patch);
    btn.hovered = this.quickHoverId === id;
    paintKeycap(btn);
  }

  setVisible(on) {
    this.group.visible = on;
    if (!on) {
      this.quickGroup.visible = false;
      this.elasticString.visible = false;
      this.aimHandle.root.visible = false;
      this.aimState = null;
      this.activeAimPull = null;
      this.lastAimPreviewSig = '';
      this._hideDragGhost();
      for (const g of this.waypointGhosts.values()) g.rig.root.visible = false;
    }
  }

  _buildAimHandle() {
    const root = new THREE.Group();
    root.visible = false;
    const ringMat = new THREE.MeshLambertMaterial({
      color: 0xffd84a,
      emissive: 0xc49000,
      emissiveIntensity: 0.85,
      transparent: false,
    });
    const orbMat = new THREE.MeshBasicMaterial({ color: 0xfff3b0, transparent: false });
    const stemMat = new THREE.MeshBasicMaterial({ color: 0xffd84a, transparent: false });
    const baseMat = new THREE.MeshBasicMaterial({ color: 0xffd84a, transparent: false, side: THREE.DoubleSide });

    const ring = new THREE.Mesh(this._ringGeo, ringMat);
    ring.scale.setScalar(1.22);
    const orb = new THREE.Mesh(this._orbGeo, orbMat);
    orb.scale.setScalar(1.18);
    const hitSphere = new THREE.Mesh(new THREE.SphereGeometry(0.038, 8, 8), this._hitMat);
    hitSphere.userData.isAimHandle = true;

    const headGroup = new THREE.Group();
    headGroup.add(ring, orb, hitSphere);
    root.add(headGroup);

    const stem = new THREE.Mesh(this._stemGeo, stemMat);
    root.add(stem);

    const baseRing = new THREE.Mesh(new THREE.RingGeometry(0.014, 0.022, 16), baseMat);
    baseRing.rotation.x = -Math.PI / 2;
    root.add(baseRing);

    this.group.add(root);
    return { root, headGroup, ring, orb, hitSphere, stem, baseRing, ringMat, orbMat, stemMat, baseMat };
  }

  _applyAimHandlePalette(kind) {
    const ah = this.aimHandle;
    if (kind === 'overwatch') {
      ah.ringMat.color.setHex(0xffd84a);
      ah.ringMat.emissive.setHex(0xc49000);
      ah.orbMat.color.setHex(0xfff3b0);
      ah.stemMat.color.setHex(0xffd84a);
      ah.baseMat.color.setHex(0xffd84a);
    } else if (kind === 'grenade') {
      ah.ringMat.color.setHex(0xffaa33);
      ah.ringMat.emissive.setHex(0xcc6600);
      ah.orbMat.color.setHex(0xffe2a8);
      ah.stemMat.color.setHex(0xffaa33);
      ah.baseMat.color.setHex(0xffaa33);
    } else if (kind === 'airstrike') {
      ah.ringMat.color.setHex(0xff3b3b);
      ah.ringMat.emissive.setHex(0xb71c1c);
      ah.orbMat.color.setHex(0xffcdd2);
      ah.stemMat.color.setHex(0xff3b3b);
      ah.baseMat.color.setHex(0xff3b3b);
    } else if (kind === 'robohound') {
      ah.ringMat.color.setHex(0x4eff91);
      ah.ringMat.emissive.setHex(0x00a152);
      ah.orbMat.color.setHex(0xc8ffe0);
      ah.stemMat.color.setHex(0x4eff91);
      ah.baseMat.color.setHex(0x4eff91);
    } else if (kind === 'electrobot') {
      ah.ringMat.color.setHex(0x33ddff);
      ah.ringMat.emissive.setHex(0x008ba3);
      ah.orbMat.color.setHex(0xd4f7ff);
      ah.stemMat.color.setHex(0x33ddff);
      ah.baseMat.color.setHex(0x33ddff);
    } else {
      ah.ringMat.color.setHex(0x33ff77);
      ah.ringMat.emissive.setHex(0x00b85c);
      ah.orbMat.color.setHex(0xc8ffdc);
      ah.stemMat.color.setHex(0x33ff77);
      ah.baseMat.color.setHex(0x33ff77);
    }
  }

  invalidatePlanCache() {
    this._tlCache.clear();
    this.lastQuickBtnSig = '';
    this.lastQuickTlSig = '';
    for (const h of this.handles.values()) {
      h.lastStateSig = '';
    }
  }

  getProjectedTimeline(r, sim) {
    const n = r.orders?.length || 0;
    const last = n > 0 ? r.orders[n - 1] : null;
    const lastKey = last ? `${last.type}:${last.tx ?? ''},${last.ty ?? ''},${last.angle ?? ''},${last.stance ?? ''},${last.path?.length ?? ''}` : '';
    const sig = `${sim.turn}|${r.x.toFixed(2)},${r.y.toFixed(2)}|${n}|${lastKey}|${sim.turnTime}`;
    const cached = this._tlCache.get(r.id);
    if (cached && cached.sig === sig) return cached.tl;
    const tl = projectTimeline(r, r.orders, sim.turnTime);
    this._tlCache.set(r.id, { sig, tl });
    return tl;
  }

  _clampDeployTarget(sim, viewerTeam, kind, rawX, rawY) {
    const W = sim.map.w, H = sim.map.h;
    if (kind === 'airstrike') {
      const x = THREE.MathUtils.clamp(rawX, 1.5, W - 1.5);
      const y = THREE.MathUtils.clamp(rawY, 1.5, H - 1.5);
      const clamped = Math.abs(x - rawX) > 0.05 || Math.abs(y - rawY) > 0.05;
      return { tx: Math.floor(x), ty: Math.floor(y), x, y, valid: true, clamped };
    }

    const needBase = kind === 'robohound';
    const rawTx = THREE.MathUtils.clamp(Math.floor(rawX), 1, W - 2);
    const rawTy = THREE.MathUtils.clamp(Math.floor(rawY), 1, H - 2);
    const isFree = (tx, ty) => {
      if (!sim.map.walkable(tx, ty)) return false;
      const cx = tx + 0.5, cy = ty + 0.5;
      if (needBase && !sim.map.inBase(viewerTeam, cx, cy)) return false;
      return !sim.robots.some(o => o.alive && Math.hypot(o.x - cx, o.y - cy) < 0.55);
    };

    if (isFree(rawTx, rawTy)) {
      return { tx: rawTx, ty: rawTy, x: rawTx + 0.5, y: rawTy + 0.5, valid: true, clamped: false };
    }

    let best = null;
    let bestD = Infinity;
    const maxRad = needBase ? Math.max(W, H) : 6;
    for (let rad = 1; rad <= maxRad; rad++) {
      for (let dx = -rad; dx <= rad; dx++) {
        for (let dy = -rad; dy <= rad; dy++) {
          if (Math.abs(dx) !== rad && Math.abs(dy) !== rad) continue;
          const tx = THREE.MathUtils.clamp(rawTx + dx, 1, W - 2);
          const ty = THREE.MathUtils.clamp(rawTy + dy, 1, H - 2);
          if (!isFree(tx, ty)) continue;
          const cx = tx + 0.5, cy = ty + 0.5;
          const d = (cx - rawX) ** 2 + (cy - rawY) ** 2;
          if (d < bestD) { bestD = d; best = { tx, ty, x: cx, y: cy }; }
        }
      }
      if (best) break;
    }

    if (best) {
      return { tx: best.tx, ty: best.ty, x: best.x, y: best.y, valid: true, clamped: true };
    }
    return { tx: rawTx, ty: rawTy, x: rawTx + 0.5, y: rawTy + 0.5, valid: false, clamped: true };
  }

  _clampRayToMap(sim, sx, sy, ang, dist) {
    const minX = 1.1, maxX = sim.map.w - 1.1;
    const minY = 1.1, maxY = sim.map.h - 1.1;
    const cx = Math.cos(ang), cy = Math.sin(ang);
    let maxT = dist;
    if (cx > 1e-5) maxT = Math.min(maxT, (maxX - sx) / cx);
    else if (cx < -1e-5) maxT = Math.min(maxT, (minX - sx) / cx);
    if (cy > 1e-5) maxT = Math.min(maxT, (maxY - sy) / cy);
    else if (cy < -1e-5) maxT = Math.min(maxT, (minY - sy) / cy);
    const t = THREE.MathUtils.clamp(maxT, 0.8, dist);
    return {
      x: THREE.MathUtils.clamp(sx + cx * t, minX, maxX),
      y: THREE.MathUtils.clamp(sy + cy * t, minY, maxY),
    };
  }

  _clampGrenadeTarget(sim, sx, sy, rawX, rawY, maxRange) {
    const W = sim.map.w, H = sim.map.h;
    const ix = THREE.MathUtils.clamp(rawX, 1.2, W - 1.2);
    const iy = THREE.MathUtils.clamp(rawY, 1.2, H - 1.2);
    const dx = ix - sx, dy = iy - sy;
    const rawDist = Math.hypot(dx, dy);
    const overRange = rawDist > maxRange;
    let x = ix, y = iy;
    if (overRange && rawDist > 1e-5) {
      const s = maxRange / rawDist;
      x = THREE.MathUtils.clamp(sx + dx * s, 1.2, W - 1.2);
      y = THREE.MathUtils.clamp(sy + dy * s, 1.2, H - 1.2);
    }

    let snappedWall = false;
    if (sim.map.get(Math.floor(x), Math.floor(y)) === TILE.WALL) {
      const gx = Math.floor(x), gy = Math.floor(y);
      let best = null;
      let bestD = Infinity;
      for (let rad = 1; rad <= 4; rad++) {
        for (let ox = -rad; ox <= rad; ox++) {
          for (let oy = -rad; oy <= rad; oy++) {
            if (Math.abs(ox) !== rad && Math.abs(oy) !== rad) continue;
            const tx = THREE.MathUtils.clamp(gx + ox, 1, W - 2);
            const ty = THREE.MathUtils.clamp(gy + oy, 1, H - 2);
            if (sim.map.get(tx, ty) === TILE.WALL) continue;
            const cx = tx + 0.5, cy = ty + 0.5;
            if (Math.hypot(cx - sx, cy - sy) > maxRange + 0.25) continue;
            const d = (cx - x) ** 2 + (cy - y) ** 2;
            if (d < bestD) { bestD = d; best = { x: cx, y: cy }; }
          }
        }
        if (best) break;
      }
      if (best) {
        x = best.x;
        y = best.y;
        snappedWall = true;
      }
    }

    return {
      x,
      y,
      clamped: overRange || snappedWall,
      valid: sim.map.get(Math.floor(x), Math.floor(y)) !== TILE.WALL,
    };
  }

  _pickDefaultAimEnemy(sim, viewerTeam, sx, sy, maxRange = Infinity) {
    let best = null;
    let bestD = maxRange;
    for (const u of sim.robots) {
      if (!u.alive || u.team === viewerTeam) continue;
      if (u.cls === 'electrobot' && !u.revealed) continue;
      if (this.world.visibleSet && !this.world.visibleSet.has(u.id)) continue;
      const d = Math.hypot(u.x - sx, u.y - sy);
      if (d < bestD) {
        bestD = d;
        best = u;
      }
    }
    return best;
  }

  isAimHandleVisible() {
    return Boolean(this.group.visible && this.aimHandle.root.visible);
  }

  invalidateAimPreview() {
    this.lastAimPreviewSig = '';
  }

  _ensureHandle(r) {
    let h = this.handles.get(r.id);
    if (h) return h;

    const root = new THREE.Group();
    const ringMat = new THREE.MeshLambertMaterial({
      color: 0x52ebff,
      emissive: 0x1aa4bd,
      emissiveIntensity: 0.85,
      transparent: false,
    });
    const stemMat = new THREE.MeshBasicMaterial({
      color: 0x52ebff,
      transparent: false,
    });

    const ring = new THREE.Mesh(this._ringGeo, ringMat);
    const orbMat = new THREE.MeshBasicMaterial({ color: 0xc8fbff, transparent: false });
    const orb = new THREE.Mesh(this._orbGeo, orbMat);
    const hitSphere = new THREE.Mesh(this._hitGeo, this._hitMat);
    hitSphere.userData.robotId = r.id;

    const headGroup = new THREE.Group();
    headGroup.add(ring, orb, hitSphere);
    root.add(headGroup);

    const stem = new THREE.Mesh(this._stemGeo, stemMat);
    root.add(stem);

    const selRingMat = new THREE.MeshBasicMaterial({ color: 0x00ffaa, transparent: true, opacity: 0.92 });
    const selRing = new THREE.Mesh(this._selRingGeo, selRingMat);
    selRing.rotation.x = Math.PI / 2;
    selRing.visible = false;
    root.add(selRing);

    this.group.add(root);
    h = {
      id: r.id,
      root,
      headGroup,
      ring,
      orb,
      orbMat,
      hitSphere,
      stem,
      selRing,
      selRingMat,
      ringMat,
      stemMat,
      anchorLocal: new THREE.Vector3(),
      baseY: 0.02,
      fullClock: false,
      lastStateSig: '',
    };
    this.handles.set(r.id, h);
    return h;
  }

  _ensureWaypointGhost(r, teamColor) {
    let g = this.waypointGhosts.get(r.id);
    if (g && g.cls === r.cls) return g;
    if (g) {
      this.world.worldRoot.remove(g.rig.root);
    }
    const rig = createRobotModel(r.cls, teamColor, { ghost: true });
    rig.root.visible = false;
    this.world.worldRoot.add(rig.root);
    g = { cls: r.cls, rig };
    this.waypointGhosts.set(r.id, g);
    return g;
  }

  syncHandles(sim, viewerTeam, selectedId, activeGrabRobotId = null, time = 0, activeCam = null, tool = 'move') {
    if (!sim || !this.group.visible) {
      this.quickGroup.visible = false;
      return;
    }
    const mine = sim.robots.filter(r => r.alive && r.team === viewerTeam && !r.autonomous);
    const validIds = new Set(mine.map(r => r.id));

    for (const [id, h] of this.handles) {
      if (!validIds.has(id)) {
        this.group.remove(h.root);
        this.handles.delete(id);
      }
    }
    for (const [id, g] of this.waypointGhosts) {
      if (!validIds.has(id)) {
        this.world.worldRoot.remove(g.rig.root);
        this.waypointGhosts.delete(id);
      }
    }

    const s = this.world.worldRoot.scale.x;
    const teamColor = sim.teams[viewerTeam]?.color ?? 0x3a8ee8;

    for (const r of mine) {
      const h = this._ensureHandle(r);
      const tl = this.getProjectedTimeline(r, sim);
      const endSt = tl.endState;
      const rem = sim.turnTime - tl.total;
      const fullClock = rem <= 0.12;
      h.fullClock = fullClock;

      // Anchor handle at the robot's projected end-of-orders location so chaining is intuitive
      const baseZ = CLASSES[r.cls].height * (endSt.stance === 'crouch' ? 0.68 : 1.0);
      const baseLocal = this.world.simToArenaLocal(endSt.x, endSt.y, baseZ);
      h.anchorLocal.copy(baseLocal);
      h.baseY = baseLocal.y;

      const isSelected = r.id === selectedId;
      const isPulling = r.id === activeGrabRobotId && !this.activeAimPull;

      const colorHex = fullClock
        ? (isSelected ? 0xffca28 : 0xff9100)
        : (isSelected ? 0x00ffaa : 0x3b82f6);
      const emissiveHex = fullClock
        ? (isSelected ? 0xf57c00 : 0xd84315)
        : (isSelected ? 0x00c888 : 0x1d4ed8);
      const orbHex = fullClock
        ? (isSelected ? 0xfff3b0 : 0xffcc80)
        : (isSelected ? 0xc8fff0 : 0x93c5fd);

      // Selected robot gets an unmistakable glowing ground halo around its live position on the map
      h.selRing.visible = isSelected;
      if (isSelected) {
        const liveBase = this.world.simToArenaLocal(r.x, r.y, 0.02);
        h.selRing.position.set(liveBase.x, liveBase.y + 0.004, liveBase.z);
        h.selRing.scale.setScalar(1.0 + 0.12 * Math.sin(time * 5.0));
        h.selRingMat.color.setHex(fullClock ? 0xffca28 : 0x00ffaa);
      }

      if (isPulling) {
        h.stem.visible = false;
        h.lastStateSig = 'pull';
      } else if (isSelected) {
        h.lastStateSig = 'sel';
        h.ringMat.color.setHex(colorHex);
        h.ringMat.emissive.setHex(emissiveHex);
        h.stemMat.color.setHex(colorHex);
        h.orbMat.color.setHex(orbHex);

        const bob = Math.sin(time * 3.6) * 0.004;
        const topY = HANDLE_HEIGHT + 0.055 + bob;
        h.headGroup.position.set(baseLocal.x, topY, baseLocal.z);
        h.ring.rotation.y = time * 1.8;
        h.ring.scale.setScalar(1.38);
        h.orb.scale.setScalar(1.25);

        const stemLen = Math.max(0.015, topY - baseLocal.y);
        h.stem.visible = true;
        h.stem.position.set(baseLocal.x, baseLocal.y + stemLen * 0.5, baseLocal.z);
        h.stem.scale.set(1.35, stemLen, 1.35);
      } else {
        const stateSig = `${fullClock ? 1 : 0}|${baseLocal.x.toFixed(3)},${baseLocal.y.toFixed(3)},${baseLocal.z.toFixed(3)}`;
        if (h.lastStateSig !== stateSig) {
          h.lastStateSig = stateSig;
          h.ringMat.color.setHex(colorHex);
          h.ringMat.emissive.setHex(emissiveHex);
          h.stemMat.color.setHex(fullClock ? 0xa65e00 : 0x255db0);
          h.orbMat.color.setHex(orbHex);

          const topY = HANDLE_HEIGHT;
          h.headGroup.position.set(baseLocal.x, topY, baseLocal.z);
          h.ring.rotation.y = 0;
          h.ring.scale.setScalar(0.84);
          h.orb.scale.setScalar(0.9);

          const stemLen = Math.max(0.015, topY - baseLocal.y);
          h.stem.visible = true;
          h.stem.position.set(baseLocal.x, baseLocal.y + stemLen * 0.5, baseLocal.z);
          h.stem.scale.set(0.85, stemLen, 0.85);
        }
      }

      // Show translucent destination ghost ONLY for selected robot to minimize alpha GLB overdraw in planning
      const wg = isSelected ? this._ensureWaypointGhost(r, teamColor) : this.waypointGhosts.get(r.id);
      if (wg) {
        const movedAway = Math.hypot(endSt.x - r.x, endSt.y - r.y) > 0.18 || r.orders.length > 0;
        const showWg = isSelected && movedAway && !isPulling;
        wg.rig.root.visible = showWg;
        if (showWg) {
          const poseSig = `${endSt.x.toFixed(2)},${endSt.y.toFixed(2)},${endSt.heading.toFixed(2)},${endSt.stance}`;
          if (wg.lastSig !== poseSig) {
            wg.lastSig = poseSig;
            wg.rig.root.position.set(endSt.x, 0, endSt.y);
            wg.rig.body.rotation.y = -endSt.heading;
            wg.rig.anim.crouch = endSt.stance === 'crouch' ? 1 : 0;
            poseRobot(wg.rig, 0, false, 0);
          }
        }
      }

      void s;
    }

    // Floating quick-action buttons beside the selected robot's vertical handle (hidden while pulling)
    const selBot = selectedId != null ? sim.entity(selectedId) : null;
    const selHandle = selectedId != null ? this.handles.get(selectedId) : null;
    if (selBot && selBot.alive && selBot.team === viewerTeam && selHandle && !activeGrabRobotId) {
      const tl = this.getProjectedTimeline(selBot, sim);
      const remTime = Math.max(0, sim.turnTime - tl.total);
      const canAct = remTime > 0.12;
      const hasOrders = (selBot.orders?.length || 0) > 0;
      const stanceLabel = tl.final?.stance === 'crouch' ? 'STAND' : 'CROUCH';
      const hasNextHuman = sim.teams.some((t, idx) => idx > viewerTeam && t.control === 'human' && !t.eliminated);
      const queuedOrders = sim.robots.filter(u => u.team === viewerTeam && u.alive && u.orders.length > 0).length;
      const viewerTm = sim.teams[viewerTeam];
      const airCount = (viewerTm?.airStrikes || 0) + (viewerTm?.pendingAirStrikes?.length || 0);
      const houndCount = viewerTm?.roboHounds || 0;
      const electroCount = viewerTm?.electroBots || 0;

      const btnSig = `${selBot.id}|${tool}|${canAct}|${hasOrders}|${stanceLabel}|${hasNextHuman}|${queuedOrders}|${airCount}|${houndCount}|${electroCount}`;
      if (btnSig !== this.lastQuickBtnSig) {
        this.lastQuickBtnSig = btnSig;
        this._updateQuickBtn('fire', { active: tool === 'fire', disabled: !canAct });
        this._updateQuickBtn('stance', { label: stanceLabel, disabled: !canAct });
        this._updateQuickBtn('shield', { disabled: !canAct });
        this._updateQuickBtn('watch', { active: tool === 'overwatch', disabled: !canAct });
        this._updateQuickBtn('undo', { disabled: !hasOrders });
        this._updateQuickBtn('clear', { disabled: !hasOrders });
        this._updateQuickBtn('execute', {
          label: 'EXECUTE ▸',
          sub: hasNextHuman ? 'NEXT PLAYER' : (queuedOrders > 0 ? `${queuedOrders} READY` : 'RUN TURN'),
          disabled: false,
        });

        const counts = { airstrike: airCount, robohound: houndCount, electrobot: electroCount };
        const visIds = this.quickCareIds.filter(id => counts[id] > 0);
        const showCare = visIds.length > 0;
        this.quickCarePlate.visible = showCare;
        this.quickCareBorder.visible = showCare;

        const xsByLen = {
          1: [0],
          2: [-0.028, 0.028],
          3: [-0.042, 0, 0.042],
        };
        const xs = xsByLen[visIds.length] || [];
        let vi = 0;
        for (const id of this.quickCareIds) {
          const btn = this.quickBtnMap.get(id);
          if (!btn) continue;
          const cnt = counts[id];
          const vis = cnt > 0;
          btn.visible = vis;
          btn.group.visible = vis;
          if (vis) {
            btn.group.position.set(xs[vi++], -0.104, 0.003);
            this._updateQuickBtn(id, { sub: `×${cnt}`, active: tool === id, disabled: false });
          }
        }
      }

      const tlSig = `${selBot.id}|${Math.ceil(selBot.hp)}|${sim.turnTime}|${tl.total.toFixed(2)}|${(selBot.orders || []).map(o => o.type).join(',')}`;
      if (tlSig !== this.lastQuickTlSig) {
        this.lastQuickTlSig = tlSig;
        this._paintQuickTimeline(selBot, tl, sim.turnTime);
      }

      this.arenaRoot.updateMatrixWorld();
      this.arenaRoot.localToWorld(_qTmpPos.copy(selHandle.headGroup.position));

      const cam = activeCam?.cameras?.[0] || activeCam;
      if (cam) {
        cam.getWorldPosition(_qCamPos);
      } else {
        _qCamPos.set(0, 1.45, 0.9);
      }

      _qToCam.subVectors(_qCamPos, _qTmpPos);
      _qToCam.y = 0;
      if (_qToCam.lengthSq() < 0.0001) _qToCam.set(0, 0, 1);
      _qToCam.normalize();
      _qRight.crossVectors(_qUp, _qToCam).normalize();

      this.quickGroup.position.copy(_qTmpPos).addScaledVector(_qRight, 0.135);
      this.quickGroup.position.y += 0.015;
      this.quickGroup.lookAt(_qCamPos.x, _qCamPos.y - 0.02, _qCamPos.z);
      this.quickGroup.updateMatrixWorld(true);
      this.quickGroup.visible = true;
    } else {
      this.quickGroup.visible = false;
    }

    // Secondary 3D grab handle for Loot-Box Deployables (Air Strike / RoboHound / ElectroBot) OR Watch / Fire / Grenade aiming
    const team = sim.teams[viewerTeam];
    const deploying = isDeployTool(tool) && !this.activePull;
    if (deploying) {
      const hasItem =
        (tool === 'airstrike' && ((team?.airStrikes || 0) > 0 || (team?.pendingAirStrikes?.length || 0) > 0)) ||
        (tool === 'robohound' && (team?.roboHounds || 0) > 0) ||
        (tool === 'electrobot' && (team?.electroBots || 0) > 0);
      if (!hasItem) {
        this.aimHandle.root.visible = false;
        this.aimState = null;
        if (this.lastAimPreviewSig) {
          this.lastAimPreviewSig = '';
          this.world.clearTargeting();
        }
      } else {
        if (!this.aimState || !this.aimState.isDeploy || this.aimState.tool !== tool || this.aimState.team !== viewerTeam) {
          let defX = sim.map.w * 0.5;
          let defY = sim.map.h * 0.5;
          if (tool === 'airstrike') {
            if (team?.pendingAirStrikes?.length > 0) {
              const lastStrike = team.pendingAirStrikes[team.pendingAirStrikes.length - 1];
              defX = lastStrike.x;
              defY = lastStrike.y;
            } else {
              const enemy = this._pickDefaultAimEnemy(sim, viewerTeam, defX, defY);
              if (enemy) { defX = enemy.x; defY = enemy.y; }
            }
          } else if (tool === 'robohound') {
            const firstBot = sim.robots.find(u => u.team === viewerTeam && u.alive);
            defX = firstBot ? firstBot.x : (viewerTeam === 0 ? 3 : sim.map.w - 3);
            defY = firstBot ? firstBot.y : (viewerTeam === 0 ? sim.map.h * 0.5 : sim.map.h * 0.5);
          } else if (tool === 'electrobot') {
            if (selBot && selBot.alive) {
              defX = selBot.x + 1.5;
              defY = selBot.y;
            }
          }
          const clamped = this._clampDeployTarget(sim, viewerTeam, tool, defX, defY);
          this.aimState = {
            robotId: null,
            team: viewerTeam,
            tool,
            isDeploy: true,
            isGrenade: false,
            angle: 0,
            tx: clamped.x,
            ty: clamped.y,
            tileX: clamped.tx,
            tileY: clamped.ty,
            valid: clamped.valid,
            clamped: clamped.clamped,
          };
          this.lastAimPreviewSig = '';
        }

        if (!this.activeAimPull) {
          this._applyAimHandlePalette(tool);
          const tipLocal = this.world.simToArenaLocal(this.aimState.tx, this.aimState.ty, 0.02);
          const bob = Math.sin(time * 3.8) * 0.004;
          const topY = AIM_HANDLE_HEIGHT + bob;
          this.aimHandle.root.visible = true;
          this.aimHandle.headGroup.position.set(tipLocal.x, topY, tipLocal.z);
          this.aimHandle.ring.rotation.y = time * 1.9;

          const stemLen = Math.max(0.015, topY - tipLocal.y);
          this.aimHandle.stem.visible = true;
          this.aimHandle.stem.position.set(tipLocal.x, tipLocal.y + stemLen * 0.5, tipLocal.z);
          this.aimHandle.stem.scale.set(1.25, stemLen, 1.25);

          this.aimHandle.baseRing.visible = true;
          this.aimHandle.baseRing.position.set(tipLocal.x, tipLocal.y + 0.003, tipLocal.z);

          const previewSig = `deploy|${tool}|${viewerTeam}|${this.aimState.tx.toFixed(2)},${this.aimState.ty.toFixed(2)}`;
          if (previewSig !== this.lastAimPreviewSig) {
            this.lastAimPreviewSig = previewSig;
            if (tool === 'airstrike') {
              this.world.drawAirStrikePreview(this.aimState.tx, this.aimState.ty, AIRSTRIKE_RADIUS);
            } else {
              this.world.drawDeployPreview(tool, this.aimState.tileX, this.aimState.tileY, this.aimState.valid);
            }
          }
        }
      }
    } else if (selBot && selBot.alive && selBot.team === viewerTeam && !this.activePull && (tool === 'overwatch' || tool === 'fire')) {
      const tl = this.getProjectedTimeline(selBot, sim);
      const remTime = Math.max(0, sim.turnTime - tl.total);
      const st = tl.endState;
      const w = WEAPONS[CLASSES[selBot.cls].weapon];
      const isGrenade = tool === 'fire' && w.kind === 'grenade';
      const queuedFires = selBot.orders.filter(o => o.type === 'fire').length;
      const hasAmmo = !isGrenade || w.ammo == null || queuedFires < selBot.ammo;

      if (remTime <= 0.10 || !hasAmmo) {
        this.aimHandle.root.visible = false;
        this.aimState = null;
        if (this.lastAimPreviewSig) {
          this.lastAimPreviewSig = '';
          this.world.clearTargeting();
        }
      } else {
        const coneDist = Math.min(w.range * 1.2, SIGHT_RANGE);
        if (!this.aimState || this.aimState.isDeploy || this.aimState.robotId !== selBot.id || this.aimState.tool !== tool || this.aimState.isGrenade !== isGrenade) {
          let initAng = st.heading;
          const enemy = this._pickDefaultAimEnemy(
            sim,
            viewerTeam,
            st.x,
            st.y,
            isGrenade ? w.range : Infinity
          );
          if (enemy && (tool === 'fire' || isGrenade)) {
            initAng = Math.atan2(enemy.y - st.y, enemy.x - st.x);
          }
          if (isGrenade) {
            const rawTx = enemy ? enemy.x : (st.x + Math.cos(initAng) * 5.5);
            const rawTy = enemy ? enemy.y : (st.y + Math.sin(initAng) * 5.5);
            const clamped = this._clampGrenadeTarget(sim, st.x, st.y, rawTx, rawTy, w.range);
            this.aimState = {
              robotId: selBot.id,
              team: viewerTeam,
              tool,
              isDeploy: false,
              isGrenade: true,
              angle: initAng,
              tx: clamped.x,
              ty: clamped.y,
              clamped: clamped.clamped,
            };
          } else {
            const tip = this._clampRayToMap(sim, st.x, st.y, initAng, coneDist);
            this.aimState = {
              robotId: selBot.id,
              team: viewerTeam,
              tool,
              isDeploy: false,
              isGrenade: false,
              angle: initAng,
              tx: tip.x,
              ty: tip.y,
              clamped: false,
            };
          }
          this.lastAimPreviewSig = '';
        }

        if (!this.activeAimPull) {
          if (isGrenade) {
            const clamped = this._clampGrenadeTarget(sim, st.x, st.y, this.aimState.tx, this.aimState.ty, w.range);
            this.aimState.tx = clamped.x;
            this.aimState.ty = clamped.y;
            this.aimState.clamped = clamped.clamped;
          } else {
            const tip = this._clampRayToMap(sim, st.x, st.y, this.aimState.angle, coneDist);
            this.aimState.tx = tip.x;
            this.aimState.ty = tip.y;
          }

          this._applyAimHandlePalette(isGrenade ? 'grenade' : tool);
          const tipLocal = this.world.simToArenaLocal(this.aimState.tx, this.aimState.ty, 0.02);
          const bob = Math.sin(time * 3.8) * 0.004;
          const topY = AIM_HANDLE_HEIGHT + bob;
          this.aimHandle.root.visible = true;
          this.aimHandle.headGroup.position.set(tipLocal.x, topY, tipLocal.z);
          this.aimHandle.ring.rotation.y = time * 1.9;

          const stemLen = Math.max(0.015, topY - tipLocal.y);
          this.aimHandle.stem.visible = true;
          this.aimHandle.stem.position.set(tipLocal.x, tipLocal.y + stemLen * 0.5, tipLocal.z);
          this.aimHandle.stem.scale.set(1.25, stemLen, 1.25);

          this.aimHandle.baseRing.visible = true;
          this.aimHandle.baseRing.position.set(tipLocal.x, tipLocal.y + 0.003, tipLocal.z);

          const previewSig = `${selBot.id}|${tool}|${st.x.toFixed(2)},${st.y.toFixed(2)}|${this.aimState.tx.toFixed(2)},${this.aimState.ty.toFixed(2)}`;
          if (previewSig !== this.lastAimPreviewSig) {
            this.lastAimPreviewSig = previewSig;
            this.world.drawTargetingPreview(selBot, st, this.aimState.tx, this.aimState.ty, null, tool);
          }
        }
      }
    } else {
      this.aimHandle.root.visible = false;
      if (!this.activeAimPull) this.aimState = null;
      if (this.lastAimPreviewSig) {
        this.lastAimPreviewSig = '';
        this.world.clearTargeting();
      }
    }
  }

  triggerQuickPress(id) {
    const btn = this.quickBtnMap.get(id);
    if (btn) btn.pressAnim = 1;
  }

  setQuickHoverId(id) {
    if (this.quickHoverId === id) return;
    this.quickHoverId = id;
    for (const btn of this.quickButtons) {
      btn.hovered = btn.id === id;
      paintKeycap(btn);
    }
  }

  stepAnimations(dt) {
    for (const btn of this.quickButtons) {
      if (btn.pressAnim > 0) {
        btn.pressAnim = Math.max(0, btn.pressAnim - dt * 6.5);
      }
      const pressDepth = btn.pressAnim * 0.0065;
      const hoverLift = btn.hovered && !btn.disabled ? 0.0024 : 0;
      btn.capMesh.position.z = btn.depth * 0.65 - pressDepth + hoverLift;
    }
  }

  hitTestQuickActionPoint(worldPoint) {
    if (!this.group.visible || !this.quickGroup.visible || !worldPoint) return null;
    let best = null;
    let bestD = Infinity;
    for (const btn of this.quickButtons) {
      if (!btn.visible || btn.disabled) continue;
      _qTmpPos.copy(worldPoint);
      btn.group.worldToLocal(_qTmpPos);
      if (Math.abs(_qTmpPos.z) > 0.055) continue;
      const dx = Math.abs(_qTmpPos.x);
      const dy = Math.abs(_qTmpPos.y);
      if (dx <= btn.w * 0.60 && dy <= btn.h * 0.70) {
        const d = dx + dy * 1.3 + Math.abs(_qTmpPos.z) * 0.5;
        if (d < bestD) {
          bestD = d;
          best = btn.id;
        }
      }
    }
    return best;
  }

  hitTestQuickActionRay(raycaster) {
    if (!this.group.visible || !this.quickGroup.visible) return null;
    const targets = [];
    for (const btn of this.quickButtons) {
      if (btn.visible && !btn.disabled) targets.push(btn.capMesh);
    }
    if (!targets.length) return null;
    const hits = raycaster.intersectObjects(targets, false);
    if (!hits.length) return null;
    return { id: hits[0].object.userData.hudBtnId, distance: hits[0].distance, point: hits[0].point };
  }

  findHandleAtPoint(worldPoint) {
    if (!this.group.visible) return null;
    let bestId = null;
    let bestD = GRAB_RADIUS;
    for (const [id, h] of this.handles) {
      this.arenaRoot.localToWorld(_tmpV1.copy(h.headGroup.position));
      const d = worldPoint.distanceTo(_tmpV1);
      if (d < bestD) {
        bestD = d;
        bestId = id;
      }
    }
    return bestId;
  }

  raycastHandles(raycaster) {
    if (!this.group.visible) return null;
    const targets = [];
    for (const h of this.handles.values()) targets.push(h.hitSphere);
    const hits = raycaster.intersectObjects(targets, false);
    if (hits.length > 0) {
      return hits[0].object.userData.robotId ?? null;
    }
    return null;
  }

  findAimHandleAtPoint(worldPoint) {
    if (!this.isAimHandleVisible() || !worldPoint) return false;
    this.aimHandle.headGroup.getWorldPosition(_tmpV1);
    return worldPoint.distanceTo(_tmpV1) < 0.078;
  }

  raycastAimHandle(raycaster) {
    if (!this.isAimHandleVisible()) return false;
    const hits = raycaster.intersectObject(this.aimHandle.hitSphere, false);
    return hits.length > 0;
  }

  beginAimPull(sim, viewerTeam, tool) {
    if (!sim || !this.aimState || !this.isAimHandleVisible()) return false;
    if (this.aimState.isDeploy) {
      this.activeAimPull = {
        robotId: null,
        team: viewerTeam,
        tool,
        isDeploy: true,
        isGrenade: false,
      };
      return true;
    }
    const r = sim.entity(this.aimState.robotId);
    if (!r || !r.alive || r.team !== viewerTeam || r.autonomous) return false;
    const tl = this.getProjectedTimeline(r, sim);
    const remTime = Math.max(0, sim.turnTime - tl.total);
    if (remTime <= 0.10) return false;
    const w = WEAPONS[CLASSES[r.cls].weapon];
    this.activeAimPull = {
      robotId: r.id,
      team: viewerTeam,
      tool,
      isDeploy: false,
      isGrenade: tool === 'fire' && w.kind === 'grenade',
      fromSt: tl.final,
      w,
      remTime,
    };
    return true;
  }

  updateAimPull(worldPoint, sim) {
    const pull = this.activeAimPull;
    if (!pull || !this.aimState || !sim) return null;

    _tmpV1.copy(worldPoint);
    this.arenaRoot.worldToLocal(_tmpV1);
    _tmpV1.y = Math.max(0.045, _tmpV1.y);
    this.aimHandle.headGroup.position.copy(_tmpV1);
    this.aimHandle.stem.visible = false;

    const simPt = this.world.worldPointToSim(worldPoint);
    let clamped = false;
    let robotName = pull.tool.toUpperCase();
    let dur = 0;

    if (pull.isDeploy) {
      const res = this._clampDeployTarget(sim, pull.team, pull.tool, simPt.x, simPt.y);
      this.aimState.tx = res.x;
      this.aimState.ty = res.y;
      this.aimState.tileX = res.tx;
      this.aimState.tileY = res.ty;
      this.aimState.valid = res.valid;
      this.aimState.clamped = res.clamped;
      clamped = res.clamped;
      if (pull.tool === 'airstrike') {
        this.world.drawAirStrikePreview(res.x, res.y, AIRSTRIKE_RADIUS);
      } else {
        this.world.drawDeployPreview(pull.tool, res.tx, res.ty, res.valid);
      }
    } else {
      const r = sim.entity(pull.robotId);
      if (!r) return null;
      robotName = r.name;
      const st = pull.fromSt;
      const w = pull.w;

      if (pull.isGrenade) {
        const res = this._clampGrenadeTarget(sim, st.x, st.y, simPt.x, simPt.y, w.range);
        this.aimState.tx = res.x;
        this.aimState.ty = res.y;
        this.aimState.clamped = res.clamped;
        clamped = res.clamped;
        this.aimState.angle = Math.atan2(res.y - st.y, res.x - st.x);
        this.world.drawTargetingPreview(r, st, res.x, res.y, null, 'fire');
      } else {
        const dx = simPt.x - st.x;
        const dy = simPt.y - st.y;
        if (Math.hypot(dx, dy) > 0.25) {
          this.aimState.angle = Math.atan2(dy, dx);
        }
        const coneDist = Math.min(w.range * 1.2, SIGHT_RANGE);
        const tip = this._clampRayToMap(sim, st.x, st.y, this.aimState.angle, coneDist);
        this.aimState.tx = tip.x;
        this.aimState.ty = tip.y;
        this.aimState.clamped = false;
        this.world.drawTargetingPreview(r, st, tip.x, tip.y, null, pull.tool);
      }

      const estOrder = pull.tool === 'overwatch'
        ? { type: 'overwatch', angle: this.aimState.angle, dur: Math.min(2.0, pull.remTime) }
        : { type: 'fire', tx: this.aimState.tx, ty: this.aimState.ty };
      dur = orderDuration(r, estOrder, st).dur;
    }

    const baseLocal = this.world.simToArenaLocal(this.aimState.tx, this.aimState.ty, 0.02);
    this.aimHandle.baseRing.position.set(baseLocal.x, baseLocal.y + 0.003, baseLocal.z);

    const anchorLocal = this.world.simToArenaLocal(this.aimState.tx, this.aimState.ty, 0.06);
    _tmpDelta.subVectors(_tmpV1, anchorLocal);
    const len = Math.max(0.002, _tmpDelta.length());
    this.elasticString.visible = true;
    this.elasticString.position.copy(anchorLocal).addScaledVector(_tmpDelta, 0.5);
    _tmpV2.copy(_tmpDelta).divideScalar(len);
    this.elasticString.quaternion.setFromUnitVectors(_tmpUp, _tmpV2);

    const stretchFactor = clamped ? Math.min(2.4, 1 + len * 3.0) : 1.0;
    const thickness = THREE.MathUtils.clamp(1.15 / Math.sqrt(stretchFactor), 0.55, 1.15);
    this.elasticString.scale.set(thickness, len, thickness);

    const defaultHex = pull.isDeploy
      ? (pull.tool === 'airstrike' ? 0xff3b3b : pull.tool === 'robohound' ? 0x4eff91 : 0x33ddff)
      : (pull.isGrenade ? 0xffaa33 : (pull.tool === 'overwatch' ? 0xffd84a : 0x33ff77));
    const colHex = clamped ? 0xffd54f : defaultHex;
    this.stringMat.color.setHex(colHex);
    this.aimHandle.ringMat.color.setHex(colHex);

    return {
      clamped,
      dur,
      rem: pull.remTime || 0,
      valid: pull.isDeploy ? this.aimState.valid : true,
      invalid: false,
      robotName,
    };
  }

  commitAimPull(sim) {
    const pull = this.activeAimPull;
    const state = this.aimState;
    this.activeAimPull = null;
    this.elasticString.visible = false;
    this.lastAimPreviewSig = '';

    if (!pull || !state || !sim) return null;
    if (pull.isDeploy) {
      if (!state.valid) return null;
      return {
        deployKind: pull.tool,
        tx: state.tileX,
        ty: state.tileY,
        x: state.tx,
        y: state.ty,
        tool: pull.tool,
      };
    }

    const r = sim.entity(pull.robotId);
    if (!r || !r.alive) return null;

    if (pull.tool === 'overwatch') {
      const dur = +Math.min(2.0, pull.remTime).toFixed(2);
      if (dur <= 0.05) return null;
      return {
        order: { type: 'overwatch', angle: state.angle, dur },
        tool: 'overwatch',
        isGrenade: false,
      };
    }

    if (pull.isGrenade) {
      const res = this._clampGrenadeTarget(sim, pull.fromSt.x, pull.fromSt.y, state.tx, state.ty, pull.w.range);
      if (!res.valid) return null;
      return {
        order: { type: 'fire', tx: res.x, ty: res.y },
        tool: 'fire',
        isGrenade: true,
      };
    }

    // Non-grenade fire: project target cleanly along the cone direction
    const st = pull.fromSt;
    const preview = this.world.drawTargetingPreview(r, st, state.tx, state.ty, null, 'fire');
    const aimDist = Math.max(4.0, preview?.dist || 12.0);
    return {
      order: {
        type: 'fire',
        tx: st.x + Math.cos(state.angle) * aimDist,
        ty: st.y + Math.sin(state.angle) * aimDist,
      },
      tool: 'fire',
      isGrenade: false,
    };
  }

  cancelAimPull() {
    this.activeAimPull = null;
    this.elasticString.visible = false;
    this.lastAimPreviewSig = '';
  }

  _showDragGhost(r, teamColor) {
    if (this._dragGhost && this._dragGhost.cls !== r.cls) {
      this.world.worldRoot.remove(this._dragGhost.rig.root);
      this._dragGhost = null;
    }
    if (!this._dragGhost) {
      const rig = createRobotModel(r.cls, teamColor, { ghost: true });
      this.world.worldRoot.add(rig.root);
      this._dragGhost = { cls: r.cls, rig };
    }
    this._dragGhost.rig.root.visible = true;
  }

  _hideDragGhost() {
    if (this._dragGhost) {
      this._dragGhost.rig.root.visible = false;
    }
  }

  beginPull(robotId, sim, viewerTeam) {
    const r = sim?.entity(robotId);
    if (!r || !r.alive || r.team !== viewerTeam || r.autonomous) return false;

    const tl = projectTimeline(r, r.orders, sim.turnTime);
    const rem = sim.turnTime - tl.total;

    let replaceLastMove = false;
    let legFromSt = tl.final;
    let legBudget = Math.max(0, rem);

    // If clock is full and last order was a move, redirect that final move leg cleanly
    if (rem <= 0.12 && r.orders.length > 0 && r.orders[r.orders.length - 1].type === 'move') {
      const prevTl = projectTimeline(r, r.orders.slice(0, -1), sim.turnTime);
      if (sim.turnTime - prevTl.total > 0.08) {
        replaceLastMove = true;
        legFromSt = prevTl.final;
        legBudget = sim.turnTime - prevTl.total;
      }
    }

    const teamColor = sim.teams[viewerTeam]?.color ?? 0x3a8ee8;
    this._showDragGhost(r, teamColor);

    this.activePull = {
      robotId,
      replaceLastMove,
      legFromSt,
      legBudget,
      lastGx: null,
      lastGy: null,
      path: null,
      split: null,
      dur: 0,
      clamped: false,
      ghostSimX: legFromSt.x,
      ghostSimY: legFromSt.y,
      ghostHeading: legFromSt.heading,
    };
    return true;
  }

  _findNearestWalkable(sim, gx, gy, canCrossWater, simX, simY) {
    const W = sim.map.w, H = sim.map.h;
    if (sim.map.walkable(gx, gy, canCrossWater)) return { tx: gx, ty: gy };
    let best = null;
    let bestD = Infinity;
    for (let rad = 1; rad <= 4; rad++) {
      for (let dx = -rad; dx <= rad; dx++) {
        for (let dy = -rad; dy <= rad; dy++) {
          if (Math.abs(dx) !== rad && Math.abs(dy) !== rad) continue;
          const tx = THREE.MathUtils.clamp(gx + dx, 1, W - 2);
          const ty = THREE.MathUtils.clamp(gy + dy, 1, H - 2);
          if (!sim.map.walkable(tx, ty, canCrossWater)) continue;
          const d = (tx + 0.5 - simX) ** 2 + (ty + 0.5 - simY) ** 2;
          if (d < bestD) { bestD = d; best = { tx, ty }; }
        }
      }
      if (best) return best;
    }
    return null;
  }

  updatePull(worldPoint, sim) {
    const pull = this.activePull;
    if (!pull || !sim) return null;
    const r = sim.entity(pull.robotId);
    if (!r) return null;

    // Position pulled handle orb in arenaRoot local space
    const localPt = this.arenaRoot.worldToLocal(worldPoint.clone());
    localPt.y = Math.max(0.045, localPt.y);
    const h = this.handles.get(pull.robotId);
    if (h) {
      h.headGroup.position.copy(localPt);
      h.stem.visible = false;
    }

    // Convert worldPoint to clamped interior sim tile, snapping onto nearest walkable tile if aimed at wall/cover
    const simPt = this.world.worldPointToSim(worldPoint);
    const W = sim.map.w, H = sim.map.h;
    const rawGx = THREE.MathUtils.clamp(simPt.tx, 1, W - 2);
    const rawGy = THREE.MathUtils.clamp(simPt.ty, 1, H - 2);
    const canCrossWater = r.cls === 'scout';
    const snapped = this._findNearestWalkable(sim, rawGx, rawGy, canCrossWater, simPt.x, simPt.y);
    const gx = snapped ? snapped.tx : rawGx;
    const gy = snapped ? snapped.ty : rawGy;

    // Only recompute A* when resolved tile changes
    if (gx !== pull.lastGx || gy !== pull.lastGy) {
      pull.lastGx = gx;
      pull.lastGy = gy;
      const startTx = Math.floor(pull.legFromSt.x);
      const startTy = Math.floor(pull.legFromSt.y);

      if (startTx === gx && startTy === gy) {
        pull.path = [];
        pull.split = null;
        pull.dur = 0;
        pull.clamped = false;
        pull.ghostSimX = pull.legFromSt.x;
        pull.ghostSimY = pull.legFromSt.y;
        pull.ghostHeading = pull.legFromSt.heading;
      } else {
        const path = sim.map.findPath(startTx, startTy, gx, gy, { canCrossWater });
        if (path && path.length) {
          pull.path = path;
          const split = splitMovePathByTime(r, pull.legFromSt, path, pull.legBudget);
          const { dur, end } = orderDuration(r, { type: 'move', path }, pull.legFromSt);
          pull.split = split;
          pull.dur = dur;
          pull.clamped = dur > pull.legBudget + 0.02;
          if (split.cutoffPoint) {
            pull.ghostSimX = split.cutoffPoint.x;
            pull.ghostSimY = split.cutoffPoint.y;
            pull.ghostHeading = split.cutoffPoint.heading;
          } else {
            pull.ghostSimX = end.x;
            pull.ghostSimY = end.y;
            pull.ghostHeading = end.heading;
          }
        }
        // If findPath failed (isolated tile), preserve the last valid path/ghost so the elastic line doesn't snap/turn red
      }

      const pathColor = pull.clamped ? 0xffd54f : 0x45e3ff;
      if (pull.split) {
        this.world.drawPreview(pull.split, pathColor, true);
      } else {
        this.world.drawPreview(null);
      }
      this.world.setHoverTile(gx, gy, pathColor);
    }

    // Update drag ghost pose at the clamped destination
    if (this._dragGhost) {
      const rig = this._dragGhost.rig;
      rig.root.visible = true;
      rig.root.position.set(pull.ghostSimX, 0, pull.ghostSimY);
      rig.body.rotation.y = -pull.ghostHeading;
      rig.anim.crouch = pull.legFromSt.stance === 'crouch' ? 1 : 0;
      poseRobot(rig, 0, false, 0);
    }

    // Stretch glowing elastic string from clamped ghost to pulled handle orb
    const ghostTopZ = CLASSES[r.cls].height * (pull.legFromSt.stance === 'crouch' ? 0.55 : 0.8);
    const anchorLocal = this.world.simToArenaLocal(pull.ghostSimX, pull.ghostSimY, ghostTopZ);
    const delta = new THREE.Vector3().subVectors(localPt, anchorLocal);
    const len = Math.max(0.002, delta.length());

    this.elasticString.visible = true;
    this.elasticString.position.copy(anchorLocal).addScaledVector(delta, 0.5);
    this.elasticString.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), delta.clone().normalize());

    // Thin slightly under tension when over-pulled
    const stretchFactor = pull.clamped ? Math.min(2.4, 1 + len * 3.0) : 1.0;
    const thickness = THREE.MathUtils.clamp(1.15 / Math.sqrt(stretchFactor), 0.55, 1.15);
    this.elasticString.scale.set(thickness, len, thickness);

    const colHex = pull.clamped ? 0xffd54f : 0x52ebff;
    this.stringMat.color.setHex(colHex);
    if (h) {
      h.ringMat.color.setHex(colHex);
      h.ringMat.emissive.setHex(pull.clamped ? 0xd99b00 : 0x20c4e0);
    }

    return {
      clamped: pull.clamped,
      dur: pull.dur,
      rem: pull.legBudget,
      valid: !!(pull.path && pull.path.length),
      invalid: false,
      robotName: r.name,
    };
  }

  commitPull(sim) {
    const pull = this.activePull;
    this.activePull = null;
    this.elasticString.visible = false;
    this._hideDragGhost();
    this.world.drawPreview(null);
    this.world.setHoverTile(null);

    if (!pull || !sim) return false;
    const r = sim.entity(pull.robotId);
    if (!r || !pull.path || !pull.path.length) return false;
    if (pull.legBudget <= 0.05 && !pull.replaceLastMove) return false;

    if (pull.replaceLastMove) {
      r.orders[r.orders.length - 1] = { type: 'move', path: pull.path };
    } else {
      r.orders.push({ type: 'move', path: pull.path });
    }
    return true;
  }

  cancelPull() {
    this.activePull = null;
    this.activeAimPull = null;
    this.elasticString.visible = false;
    this._hideDragGhost();
    this.world.drawPreview(null);
    this.world.setHoverTile(null);
  }
}
