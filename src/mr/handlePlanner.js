import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { CLASSES, WEAPONS, SIGHT_RANGE, TILE, AIRSTRIKE_RADIUS } from '../core/config.js';
import { createRobotModel, poseRobot } from '../core/models.js';
import { projectTimeline, orderDuration, splitMovePathByTime } from '../core/sim.js';

function drawRoundedRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function paintButton(ctx, bx, by, bw, bh, btn, isHovered, isPressed) {
  const r = 10;
  // Subtle bottom drop-shadow
  drawRoundedRect(ctx, bx, by + 3, bw, bh - 3, r);
  ctx.fillStyle = '#050a12';
  ctx.fill();

  // Button face
  const faceY = isPressed ? by + 2 : by;
  const faceH = bh - 3;
  drawRoundedRect(ctx, bx, faceY, bw, faceH, r);
  if (btn.disabled) {
    ctx.fillStyle = '#0d1421';
  } else if (isPressed) {
    ctx.fillStyle = '#ffffff';
  } else if (btn.active) {
    ctx.fillStyle = btn.accent;
  } else if (isHovered) {
    ctx.fillStyle = '#243a5a';
  } else {
    ctx.fillStyle = '#132036';
  }
  ctx.fill();

  ctx.lineWidth = isPressed || btn.active || isHovered ? 3.5 : 2;
  if (btn.disabled) {
    ctx.strokeStyle = '#233249';
  } else if (isPressed || btn.active) {
    ctx.strokeStyle = '#ffffff';
  } else if (isHovered) {
    ctx.strokeStyle = '#96dcff';
  } else {
    ctx.strokeStyle = btn.accent;
  }
  ctx.stroke();

  // Text
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const hasSub = Boolean(btn.sub);
  const mainY = hasSub ? faceY + faceH * 0.38 : faceY + faceH * 0.50;
  const subY = faceY + faceH * 0.72;

  let fontSize = bw > 200 ? 25 : bw > 140 ? 22 : 18;
  ctx.font = `900 ${fontSize}px Inter, system-ui, sans-serif`;
  while (ctx.measureText(btn.label).width > bw - 14 && fontSize > 12) {
    fontSize -= 2;
    ctx.font = `900 ${fontSize}px Inter, system-ui, sans-serif`;
  }
  ctx.fillStyle = btn.disabled
    ? '#556782'
    : isPressed
    ? '#050a12'
    : '#ffffff';
  ctx.fillText(btn.label, bx + bw * 0.5, mainY);

  if (hasSub) {
    let subSize = bw > 200 ? 16 : 14;
    ctx.font = `700 ${subSize}px Inter, system-ui, sans-serif`;
    while (ctx.measureText(btn.sub).width > bw - 14 && subSize > 10) {
      subSize -= 1;
      ctx.font = `700 ${subSize}px Inter, system-ui, sans-serif`;
    }
    ctx.fillStyle = btn.disabled
      ? '#3b4b61'
      : isPressed
      ? '#050a12'
      : (btn.active ? 'rgba(255, 255, 255, 0.92)' : isHovered ? '#cbe7ff' : btn.accent);
    ctx.fillText(btn.sub, bx + bw * 0.5, subY);
  }
}

const MAIN_BUTTON_DEFS = [
  { id: 'fire', bx: 14, by: 114, bw: 172, bh: 82, label: 'FIRE', sub: 'TARGET', accent: '#ff7043' },
  { id: 'stance', bx: 198, by: 114, bw: 172, bh: 82, label: 'CROUCH', sub: 'STANCE', accent: '#ffa726' },
  { id: 'shield', bx: 14, by: 204, bw: 172, bh: 82, label: 'WAIT', sub: '+2.0s', accent: '#42a5f5' },
  { id: 'watch', bx: 198, by: 204, bw: 172, bh: 82, label: 'WATCH', sub: 'GUARD', accent: '#ba68c8' },
  { id: 'undo', bx: 14, by: 294, bw: 172, bh: 82, label: 'UNDO', sub: 'LAST', accent: '#ffb300' },
  { id: 'clear', bx: 198, by: 294, bw: 172, bh: 82, label: 'CLEAR', sub: 'ALL', accent: '#ef5350' },
  { id: 'execute', bx: 14, by: 384, bw: 356, bh: 80, label: 'EXECUTE ▸', sub: 'RUN TURN', accent: '#28d17c' },
];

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

    this.handles = new Map(); // robotId -> { id, root, headGroup, ring, hitSphere, stem, selRing, selRingMat, ringMat, stemMat, anchorLocal, baseY, fullClock, lastStateSig }
    this.waypointGhosts = new Map(); // robotId -> { cls, team, rig }

    // Shared low-poly handle geometries tuned for smooth 72Hz Quest stereo
    this._ringGeo = new THREE.TorusGeometry(RING_RADIUS, 0.0042, 5, 12);
    this._selRingGeo = new THREE.TorusGeometry(0.026, 0.0028, 4, 12);
    const tGeo = this._ringGeo.clone().toNonIndexed();
    const oGeo = new THREE.OctahedronGeometry(0.009, 0);
    this._headGeo = mergeGeometries([tGeo, oGeo]);
    tGeo.dispose();
    oGeo.dispose();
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

    // Secondary 3D grab handle at end of Watch / Fire / Grenade or Loot-Box deploy target
    this.aimState = null;
    this.activeAimPull = null;
    this.lastAimPreviewSig = '';
    this.aimHandle = this._buildAimHandle();

    // Floating non-Move quick-action cluster beside the selected robot's handle (billboarded in scene space)
    this.quickGroup = new THREE.Group();
    this.quickGroup.visible = false;
    (this.arenaRoot.parent || this.arenaRoot).add(this.quickGroup);

    this.quickHoverId = null;
    this.quickPressId = null;
    this.quickPressTimer = 0;
    this.lastQuickMainSig = '';
    this.lastQuickCareSig = '';
    this.quickMainRects = [];
    this.quickCareRects = [];
    this.quickCareIds = ['airstrike', 'robohound', 'electrobot'];

    this._lastSelBot = null;
    this._lastTl = null;
    this._lastTurnTime = 0;
    this._lastBtnState = null;
    this._lastVisCareIds = null;
    this._lastCareCounts = null;
    this._lastCareTool = null;
    this._lastPerfText = '';

    this._buildQuickActions();
  }

  _buildQuickActions() {
    // 1. Unified Main Panel: 384x496 canvas on PlaneGeometry(0.136, 0.176)
    this.quickMainCanvas = document.createElement('canvas');
    this.quickMainCanvas.width = 384;
    this.quickMainCanvas.height = 496;
    this.quickMainCtx = this.quickMainCanvas.getContext('2d');
    this.quickMainTex = new THREE.CanvasTexture(this.quickMainCanvas);
    this.quickMainTex.colorSpace = THREE.SRGBColorSpace;
    this.quickMainTex.anisotropy = 1;
    this.quickMainMat = new THREE.MeshBasicMaterial({
      map: this.quickMainTex,
      transparent: false,
      side: THREE.DoubleSide,
    });
    this.quickMainMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(0.136, 0.176),
      this.quickMainMat
    );
    this.quickMainMesh.position.set(0, 0, 0);
    this.quickMainMesh.userData.isQuickMenu = true;
    this.quickGroup.add(this.quickMainMesh);

    // Precompute main button hit rectangles in quickGroup local space
    const MW = 0.136, MH = 0.176;
    const CW = 384, CH = 496;
    this.quickMainRects = MAIN_BUTTON_DEFS.map(d => {
      const cx = d.bx + d.bw * 0.5;
      const cy = d.by + d.bh * 0.5;
      return {
        id: d.id,
        bx: d.bx,
        by: d.by,
        bw: d.bw,
        bh: d.bh,
        x: (cx / CW - 0.5) * MW,
        y: (0.5 - cy / CH) * MH,
        hw: (d.bw / CW * MW) * 0.5,
        hh: (d.bh / CH * MH) * 0.5,
        label: d.label,
        sub: d.sub,
        accent: d.accent,
        active: false,
        disabled: false,
      };
    });

    // 2. Conditional Care Package Row: 384x108 canvas on PlaneGeometry(0.136, 0.038) at y = -0.109
    this.quickCareCanvas = document.createElement('canvas');
    this.quickCareCanvas.width = 384;
    this.quickCareCanvas.height = 108;
    this.quickCareCtx = this.quickCareCanvas.getContext('2d');
    this.quickCareTex = new THREE.CanvasTexture(this.quickCareCanvas);
    this.quickCareTex.colorSpace = THREE.SRGBColorSpace;
    this.quickCareTex.anisotropy = 1;
    this.quickCareMat = new THREE.MeshBasicMaterial({
      map: this.quickCareTex,
      transparent: false,
      side: THREE.DoubleSide,
    });
    this.quickCareMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(0.136, 0.038),
      this.quickCareMat
    );
    this.quickCareMesh.position.set(0, -0.109, 0);
    this.quickCareMesh.visible = false;
    this.quickCareMesh.userData.isQuickCare = true;
    this.quickGroup.add(this.quickCareMesh);
  }

  _paintQuickMain(bot, tl, turnTime, btnState) {
    const ctx = this.quickMainCtx;
    const W = this.quickMainCanvas.width;
    const H = this.quickMainCanvas.height;

    // Background and border
    ctx.fillStyle = '#09111f';
    ctx.fillRect(0, 0, W, H);

    drawRoundedRect(ctx, 1.5, 1.5, W - 3, H - 3, 16);
    ctx.lineWidth = 3;
    ctx.strokeStyle = '#00e5a8';
    ctx.stroke();

    // Top Turn Timeline bar
    const rem = Math.max(0, turnTime - (tl?.total || 0));
    const isFull = rem <= 0.12;

    const barBoxX = 12;
    const barBoxY = 12;
    const barBoxW = W - 24;
    const barBoxH = 94;
    drawRoundedRect(ctx, barBoxX, barBoxY, barBoxW, barBoxH, 10);
    ctx.fillStyle = '#0c182b';
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = isFull ? '#f59e0b' : '#2e507d';
    ctx.stroke();

    // Unit Name
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.font = '800 20px Inter, system-ui, sans-serif';
    ctx.fillStyle = '#e6f3ff';
    const nameStr = (bot.name || CLASSES[bot.cls]?.name || 'UNIT').toUpperCase();
    ctx.fillText(nameStr, barBoxX + 10, barBoxY + 19);
    const nameW = ctx.measureText(nameStr).width;

    // HP pill
    const maxHp = bot.maxHp || CLASSES[bot.cls]?.hp || 100;
    const hpFrac = bot.hp / maxHp;
    const pillX = barBoxX + 10 + nameW + 10;
    const pillY = barBoxY + 9;
    const pillW = 68;
    const pillH = 20;
    drawRoundedRect(ctx, pillX, pillY, pillW, pillH, 10);
    ctx.fillStyle = hpFrac <= 0.35 ? '#281114' : '#07241c';
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = hpFrac <= 0.35 ? '#ff5252' : '#00e5a8';
    ctx.stroke();

    ctx.textAlign = 'center';
    ctx.font = '800 12px Inter, monospace';
    ctx.fillStyle = hpFrac <= 0.35 ? '#ff7373' : '#3df2ba';
    ctx.fillText(`${Math.ceil(bot.hp)} HP`, pillX + pillW * 0.5, pillY + pillH * 0.5 + 1);

    // Remaining seconds
    ctx.textAlign = 'right';
    ctx.font = '800 17px Inter, system-ui, sans-serif';
    ctx.fillStyle = isFull ? '#ffb74d' : '#58f2ff';
    ctx.fillText(isFull ? `FULL (${turnTime}s)` : `${rem.toFixed(1)}s / ${turnTime}s`, barBoxX + barBoxW - 10, barBoxY + 19);

    // Timeline action segments
    const barX = barBoxX + 8;
    const barY = barBoxY + 38;
    const barW = barBoxW - 16;
    const barH = 46;
    drawRoundedRect(ctx, barX, barY, barW, barH, 6);
    ctx.fillStyle = '#060c17';
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = isFull ? '#f59e0b' : '#243a5a';
    ctx.stroke();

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
          const segW = Math.min(sw, barX + usableW - sx);
          drawRoundedRect(ctx, sx, barY + 3, segW, barH - 6, 3);
          ctx.fill();
          const lbl = segShort[type] || '';
          if (lbl && sw >= 26) {
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.font = '900 15px Inter, system-ui, sans-serif';
            ctx.fillStyle = '#06101c';
            const textStr = sw >= 64 ? `${lbl} ${dur.toFixed(1)}s` : lbl;
            ctx.fillText(textStr, sx + segW * 0.5, barY + barH * 0.46);
          }
        }
      }

      const stepSec = turnTime <= 6 ? 1 : 2;
      ctx.font = '700 12px monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      for (let s = stepSec; s < turnTime; s += stepSec) {
        const tx = barX + 2 + (s / turnTime) * usableW;
        ctx.fillStyle = 'rgba(255,255,255,0.35)';
        ctx.fillRect(tx, barY + 2, 1, 8);
        ctx.fillStyle = 'rgba(220,238,255,0.72)';
        ctx.fillText(`${s}s`, tx, barY + barH - 8);
      }
    }

    // Update rect dynamic properties & draw action buttons
    for (const r of this.quickMainRects) {
      if (r.id === 'fire') {
        r.active = btnState.tool === 'fire';
        r.disabled = !btnState.canAct;
      } else if (r.id === 'stance') {
        r.label = btnState.stanceLabel;
        r.disabled = !btnState.canAct;
      } else if (r.id === 'shield') {
        r.disabled = !btnState.canAct;
      } else if (r.id === 'watch') {
        r.active = btnState.tool === 'overwatch';
        r.disabled = !btnState.canAct;
      } else if (r.id === 'undo') {
        r.disabled = !btnState.hasOrders;
      } else if (r.id === 'clear') {
        r.disabled = !btnState.hasOrders;
      } else if (r.id === 'execute') {
        r.sub = btnState.execSub;
        r.disabled = false;
      }

      paintButton(
        ctx,
        r.bx,
        r.by,
        r.bw,
        r.bh,
        r,
        this.quickHoverId === r.id,
        this.quickPressId === r.id
      );
    }

    if (this._lastPerfText) {
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = '700 13px Inter, monospace';
      ctx.fillStyle = '#64b5f6';
      ctx.fillText(this._lastPerfText, W * 0.5, 479);
    }
  }

  _paintQuickCare(visIds, counts, tool) {
    const ctx = this.quickCareCtx;
    const W = this.quickCareCanvas.width;
    const H = this.quickCareCanvas.height;

    ctx.fillStyle = '#101829';
    ctx.fillRect(0, 0, W, H);

    drawRoundedRect(ctx, 1.5, 1.5, W - 3, H - 3, 12);
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = '#ffd54f';
    ctx.stroke();

    const N = visIds.length;
    const careMeta = {
      airstrike: { label: 'AIR', accent: '#ff5252' },
      robohound: { label: 'HOUND', accent: '#3dd598' },
      electrobot: { label: 'ELECTRO', accent: '#33ddff' },
    };

    const bh = 78;
    const by = 15;
    const bw = N === 1 ? 160 : N === 2 ? 150 : 110;
    const gap = N === 1 ? 0 : N === 2 ? 16 : 12;
    const totalW = N * bw + (N - 1) * gap;
    const startX = (W - totalW) / 2;

    this.quickCareRects = [];
    for (let i = 0; i < N; i++) {
      const id = visIds[i];
      const meta = careMeta[id] || { label: id.toUpperCase(), accent: '#ffd54f' };
      const bx = startX + i * (bw + gap);
      const sub = `×${counts[id] || 1}`;
      const active = tool === id;
      const disabled = false;

      const cx = bx + bw * 0.5;
      const cy = by + bh * 0.5;
      const localX = (cx / W - 0.5) * 0.136;
      const localY = -0.109 + (0.5 - cy / H) * 0.038;
      const hw = (bw / W * 0.136) * 0.5;
      const hh = (bh / H * 0.038) * 0.5;

      const btnData = {
        id,
        x: localX,
        y: localY,
        hw,
        hh,
        bx,
        by,
        bw,
        bh,
        label: meta.label,
        sub,
        accent: meta.accent,
        active,
        disabled,
      };
      this.quickCareRects.push(btnData);

      paintButton(
        ctx,
        bx,
        by,
        bw,
        bh,
        btnData,
        this.quickHoverId === id,
        this.quickPressId === id
      );
    }
  }

  _repaintMain() {
    if (!this._lastSelBot) return;
    this._paintQuickMain(this._lastSelBot, this._lastTl, this._lastTurnTime, this._lastBtnState);
    this.quickMainTex.needsUpdate = true;
    const bs = this._lastBtnState;
    const tl = this._lastTl;
    const bSig = `${this._lastSelBot.id}|${bs.tool}|${bs.canAct}|${bs.hasOrders}|${bs.stanceLabel}|${bs.execSub}`;
    const tSig = `${this._lastSelBot.id}|${Math.ceil(this._lastSelBot.hp)}|${this._lastTurnTime}|${tl.total.toFixed(2)}|${(this._lastSelBot.orders || []).map(o => o.type).join(',')}`;
    this.lastQuickMainSig = `${bSig}|${tSig}|${this.quickHoverId}|${this.quickPressId}|${this._lastPerfText || ''}`;
  }

  _repaintCare() {
    if (!this._lastVisCareIds || !this.quickCareMesh.visible) return;
    this._paintQuickCare(this._lastVisCareIds, this._lastCareCounts, this._lastCareTool);
    this.quickCareTex.needsUpdate = true;
    const c = this._lastCareCounts || {};
    this.lastQuickCareSig = `${c.airstrike || 0}|${c.robohound || 0}|${c.electrobot || 0}|${this._lastCareTool}|${this.quickHoverId}|${this.quickPressId}`;
  }

  setVisible(on) {
    this.group.visible = on;
    if (!on) {
      this.quickGroup.visible = false;
      this._lastSelBot = null;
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
    const stemMat = new THREE.MeshBasicMaterial({ color: 0xffd84a, transparent: false });
    const baseMat = new THREE.MeshBasicMaterial({ color: 0xffd84a, transparent: false, side: THREE.DoubleSide });

    const ring = new THREE.Mesh(this._headGeo, ringMat);
    ring.scale.setScalar(1.22);
    const hitSphere = new THREE.Mesh(new THREE.SphereGeometry(0.038, 8, 8), this._hitMat);
    hitSphere.userData.isAimHandle = true;

    const headGroup = new THREE.Group();
    headGroup.add(ring, hitSphere);
    root.add(headGroup);

    const stem = new THREE.Mesh(this._stemGeo, stemMat);
    root.add(stem);

    const baseRing = new THREE.Mesh(new THREE.RingGeometry(0.014, 0.022, 16), baseMat);
    baseRing.rotation.x = -Math.PI / 2;
    root.add(baseRing);

    this.group.add(root);
    return { root, headGroup, ring, hitSphere, stem, baseRing, ringMat, stemMat, baseMat };
  }

  _applyAimHandlePalette(kind) {
    const ah = this.aimHandle;
    if (kind === 'overwatch') {
      ah.ringMat.color.setHex(0xffd84a);
      ah.ringMat.emissive.setHex(0xc49000);
      ah.stemMat.color.setHex(0xffd84a);
      ah.baseMat.color.setHex(0xffd84a);
    } else if (kind === 'grenade') {
      ah.ringMat.color.setHex(0xffaa33);
      ah.ringMat.emissive.setHex(0xcc6600);
      ah.stemMat.color.setHex(0xffaa33);
      ah.baseMat.color.setHex(0xffaa33);
    } else if (kind === 'airstrike') {
      ah.ringMat.color.setHex(0xff3b3b);
      ah.ringMat.emissive.setHex(0xb71c1c);
      ah.stemMat.color.setHex(0xff3b3b);
      ah.baseMat.color.setHex(0xff3b3b);
    } else if (kind === 'robohound') {
      ah.ringMat.color.setHex(0x4eff91);
      ah.ringMat.emissive.setHex(0x00a152);
      ah.stemMat.color.setHex(0x4eff91);
      ah.baseMat.color.setHex(0x4eff91);
    } else if (kind === 'electrobot') {
      ah.ringMat.color.setHex(0x33ddff);
      ah.ringMat.emissive.setHex(0x008ba3);
      ah.stemMat.color.setHex(0x33ddff);
      ah.baseMat.color.setHex(0x33ddff);
    } else {
      ah.ringMat.color.setHex(0x33ff77);
      ah.ringMat.emissive.setHex(0x00b85c);
      ah.stemMat.color.setHex(0x33ff77);
      ah.baseMat.color.setHex(0x33ff77);
    }
  }

  invalidatePlanCache() {
    this._tlCache.clear();
    this.lastQuickMainSig = '';
    this.lastQuickCareSig = '';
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

    const ring = new THREE.Mesh(this._headGeo, ringMat);
    const hitSphere = new THREE.Mesh(this._hitGeo, this._hitMat);
    hitSphere.userData.robotId = r.id;

    const headGroup = new THREE.Group();
    headGroup.add(ring, hitSphere);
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

  syncHandles(sim, viewerTeam, selectedId, activeGrabRobotId = null, time = 0, activeCam = null, tool = 'move', perfText = '') {
    this._lastPerfText = perfText;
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

        const bob = Math.sin(time * 3.6) * 0.004;
        const topY = HANDLE_HEIGHT + 0.055 + bob;
        h.headGroup.position.set(baseLocal.x, topY, baseLocal.z);
        h.ring.rotation.y = time * 1.8;
        h.ring.scale.setScalar(1.38);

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

          const topY = HANDLE_HEIGHT;
          h.headGroup.position.set(baseLocal.x, topY, baseLocal.z);
          h.ring.rotation.y = 0;
          h.ring.scale.setScalar(0.84);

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

      const btnSig = `${selBot.id}|${tool}|${canAct}|${hasOrders}|${stanceLabel}|${hasNextHuman}|${queuedOrders}`;
      const tlSig = `${selBot.id}|${Math.ceil(selBot.hp)}|${sim.turnTime}|${tl.total.toFixed(2)}|${(selBot.orders || []).map(o => o.type).join(',')}`;
      const mainSig = `${btnSig}|${tlSig}|${this.quickHoverId}|${this.quickPressId}|${perfText}`;

      this._lastSelBot = selBot;
      this._lastTl = tl;
      this._lastTurnTime = sim.turnTime;
      this._lastBtnState = {
        canAct,
        hasOrders,
        stanceLabel,
        execLabel: 'EXECUTE ▸',
        execSub: hasNextHuman ? 'NEXT PLAYER' : (queuedOrders > 0 ? `${queuedOrders} READY` : 'RUN TURN'),
        tool,
      };

      if (mainSig !== this.lastQuickMainSig) {
        this.lastQuickMainSig = mainSig;
        this._repaintMain();
      }

      const counts = { airstrike: airCount, robohound: houndCount, electrobot: electroCount };
      const visIds = this.quickCareIds.filter(id => counts[id] > 0);
      const showCare = visIds.length > 0;
      this.quickCareMesh.visible = showCare;

      if (showCare) {
        this._lastVisCareIds = visIds;
        this._lastCareCounts = counts;
        this._lastCareTool = tool;
        const careSig = `${airCount}|${houndCount}|${electroCount}|${tool}|${this.quickHoverId}|${this.quickPressId}`;
        if (careSig !== this.lastQuickCareSig) {
          this.lastQuickCareSig = careSig;
          this._repaintCare();
        }
      } else {
        this.quickCareRects = [];
        this.lastQuickCareSig = '';
      }

      this.arenaRoot.updateWorldMatrix(true, false);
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
      this._lastSelBot = null;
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
    this.quickPressId = id;
    this.quickPressTimer = 0.12; // ~120ms visual press flash
    if (!this.quickGroup.visible) return;
    const affectsMain = this.quickMainRects.some(r => r.id === id);
    const affectsCare = this.quickCareMesh.visible && this.quickCareRects.some(r => r.id === id);
    if (affectsMain) this._repaintMain();
    if (affectsCare) this._repaintCare();
  }

  setQuickHoverId(id) {
    if (this.quickHoverId === id) return;
    const oldId = this.quickHoverId;
    this.quickHoverId = id;
    if (!this.quickGroup.visible) return;
    const affectsMain = this.quickMainRects.some(r => r.id === oldId || r.id === id);
    const affectsCare = this.quickCareMesh.visible && this.quickCareRects.some(r => r.id === oldId || r.id === id);
    if (affectsMain) this._repaintMain();
    if (affectsCare) this._repaintCare();
  }

  stepAnimations(dt) {
    if (this.quickPressTimer > 0) {
      this.quickPressTimer = Math.max(0, this.quickPressTimer - dt);
      if (this.quickPressTimer === 0 && this.quickPressId != null) {
        const id = this.quickPressId;
        this.quickPressId = null;
        if (this.quickGroup.visible) {
          const affectsMain = this.quickMainRects.some(r => r.id === id);
          const affectsCare = this.quickCareMesh.visible && this.quickCareRects.some(r => r.id === id);
          if (affectsMain) this._repaintMain();
          if (affectsCare) this._repaintCare();
        }
      }
    }
  }

  hitTestQuickActionPoint(worldPoint) {
    if (!this.group.visible || !this.quickGroup.visible || !worldPoint) return null;
    _qTmpPos.copy(worldPoint);
    this.quickGroup.worldToLocal(_qTmpPos);
    if (Math.abs(_qTmpPos.z) > 0.055) return null;

    let bestId = null;
    let bestD = Infinity;

    for (const r of this.quickMainRects) {
      if (r.disabled) continue;
      const dx = Math.abs(_qTmpPos.x - r.x);
      const dy = Math.abs(_qTmpPos.y - r.y);
      if (dx <= r.hw * 1.15 && dy <= r.hh * 1.25) {
        const d = dx + dy * 1.3 + Math.abs(_qTmpPos.z) * 0.5;
        if (d < bestD) {
          bestD = d;
          bestId = r.id;
        }
      }
    }

    if (this.quickCareMesh.visible) {
      for (const r of this.quickCareRects) {
        if (r.disabled) continue;
        const dx = Math.abs(_qTmpPos.x - r.x);
        const dy = Math.abs(_qTmpPos.y - r.y);
        if (dx <= r.hw * 1.15 && dy <= r.hh * 1.25) {
          const d = dx + dy * 1.3 + Math.abs(_qTmpPos.z) * 0.5;
          if (d < bestD) {
            bestD = d;
            bestId = r.id;
          }
        }
      }
    }

    return bestId;
  }

  hitTestQuickActionRay(raycaster) {
    if (!this.group.visible || !this.quickGroup.visible) return null;

    const targets = [this.quickMainMesh];
    if (this.quickCareMesh.visible) targets.push(this.quickCareMesh);

    const hits = raycaster.intersectObjects(targets, false);
    if (!hits.length) return null;

    for (const hit of hits) {
      _qTmpPos.copy(hit.point);
      this.quickGroup.worldToLocal(_qTmpPos);

      const isMain = hit.object === this.quickMainMesh;
      const rects = isMain ? this.quickMainRects : this.quickCareRects;

      for (const r of rects) {
        if (r.disabled) continue;
        if (Math.abs(_qTmpPos.x - r.x) <= r.hw && Math.abs(_qTmpPos.y - r.y) <= r.hh) {
          return { id: r.id, distance: hit.distance, dist: hit.distance, point: hit.point };
        }
      }
    }
    return null;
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
        _lastPreviewAt: 0,
        _lastPreviewKey: '',
        _lastPreviewAng: null,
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
      _lastPreviewAt: 0,
      _lastPreviewKey: '',
      _lastPreviewAng: null,
    };
    return true;
  }

  updateAimPull(worldPoint, sim) {
    const pull = this.activeAimPull;
    if (!pull || !this.aimState || !sim) return null;

    const now = performance.now();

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
      const key = pull.tool === 'airstrike'
        ? `${Math.round(res.x * 5)},${Math.round(res.y * 5)}`
        : `${res.tx},${res.ty}`;
      if (key !== pull._lastPreviewKey && now - (pull._lastPreviewAt || 0) >= 33) {
        pull._lastPreviewKey = key;
        pull._lastPreviewAt = now;
        if (pull.tool === 'airstrike') {
          this.world.drawAirStrikePreview(res.x, res.y, AIRSTRIKE_RADIUS);
        } else {
          this.world.drawDeployPreview(pull.tool, res.tx, res.ty, res.valid);
        }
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
        const key = `${Math.round(res.x * 8)},${Math.round(res.y * 8)}`;
        if (key !== pull._lastPreviewKey && now - (pull._lastPreviewAt || 0) >= 33) {
          pull._lastPreviewKey = key;
          pull._lastPreviewAt = now;
          this.world.drawTargetingPreview(r, st, res.x, res.y, null, 'fire');
        }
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
        if (Math.abs(this.aimState.angle - (pull._lastPreviewAng ?? 999)) >= 0.018 && now - (pull._lastPreviewAt || 0) >= 33) {
          pull._lastPreviewAng = this.aimState.angle;
          pull._lastPreviewAt = now;
          this.world.drawTargetingPreview(r, st, tip.x, tip.y, null, pull.tool);
        }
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

    // Convert worldPoint to clamped interior sim tile with sticky tile hysteresis (0.18-tile detent)
    const simPt = this.world.worldPointToSim(worldPoint);
    const W = sim.map.w, H = sim.map.h;
    const canCrossWater = r.cls === 'scout';
    let gx, gy;
    if (
      pull.lastGx != null &&
      pull.lastGy != null &&
      Math.abs(simPt.x - (pull.lastGx + 0.5)) < 0.68 &&
      Math.abs(simPt.y - (pull.lastGy + 0.5)) < 0.68
    ) {
      gx = pull.lastGx;
      gy = pull.lastGy;
    } else {
      const rawGx = THREE.MathUtils.clamp(simPt.tx, 1, W - 2);
      const rawGy = THREE.MathUtils.clamp(simPt.ty, 1, H - 2);
      const snapped = this._findNearestWalkable(sim, rawGx, rawGy, canCrossWater, simPt.x, simPt.y);
      gx = snapped ? snapped.tx : rawGx;
      gy = snapped ? snapped.ty : rawGy;
    }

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
