import * as THREE from 'three';
import { CLASSES, MAP_THEMES, MODES } from '../core/config.js';
import { projectTimeline } from '../core/sim.js';

function drawRoundedRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

export function createKeycap3D({ id, w, h, depth = 0.011, label = '', sub = '', accent = '#2e7bff', texW = 256, texH = 112 }) {
  const group = new THREE.Group();
  group.name = id;

  const baseGeo = new THREE.BoxGeometry(w, h, depth * 0.6);
  const baseMat = new THREE.MeshLambertMaterial({ color: 0x0a111d });
  const baseMesh = new THREE.Mesh(baseGeo, baseMat);
  baseMesh.position.z = depth * 0.3;
  group.add(baseMesh);

  const canvas = document.createElement('canvas');
  canvas.width = texW;
  canvas.height = texH;
  const ctx = canvas.getContext('2d');
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;

  const bodyMat = new THREE.MeshLambertMaterial({ color: 0x16253c });
  const faceMat = new THREE.MeshBasicMaterial({ map: tex });

  const capGeo = new THREE.BoxGeometry(w * 0.94, h * 0.90, depth);
  const capMesh = new THREE.Mesh(capGeo, [bodyMat, bodyMat, bodyMat, bodyMat, faceMat, bodyMat]);
  capMesh.position.z = depth * 0.62;
  capMesh.userData.hudBtnId = id;
  group.add(capMesh);

  const btn = {
    id,
    group,
    capMesh,
    bodyMat,
    canvas,
    ctx,
    tex,
    w,
    h,
    depth,
    label,
    sub,
    accent,
    active: false,
    disabled: false,
    hovered: false,
    visible: true,
    pressAnim: 0,
    lastSig: '',
  };

  paintKeycap(btn, true);
  return btn;
}

export function paintKeycap(btn, force = false) {
  const sig = `${btn.label}|${btn.sub}|${btn.accent}|${btn.active}|${btn.disabled}|${btn.hovered}`;
  if (!force && sig === btn.lastSig) return;
  btn.lastSig = sig;

  const { ctx, canvas, tex, label, sub, accent, active, disabled, hovered } = btn;
  const W = canvas.width;
  const H = canvas.height;
  ctx.clearRect(0, 0, W, H);

  drawRoundedRect(ctx, 3, 3, W - 6, H - 6, 14);
  if (disabled) {
    ctx.fillStyle = '#0d1421';
  } else if (active) {
    ctx.fillStyle = accent;
  } else if (hovered) {
    ctx.fillStyle = '#243a5a';
  } else {
    ctx.fillStyle = '#132036';
  }
  ctx.fill();

  ctx.lineWidth = active || hovered ? 5 : 3;
  ctx.strokeStyle = disabled ? '#233249' : active ? '#ffffff' : hovered ? '#96dcff' : accent;
  ctx.stroke();

  if (active && !disabled) {
    btn.bodyMat.color.set(accent).multiplyScalar(0.55);
  } else if (hovered && !disabled) {
    btn.bodyMat.color.setHex(0x284369);
  } else {
    btn.bodyMat.color.setHex(0x142238);
  }

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const mainY = sub ? H * 0.37 : H * 0.52;
  const maxMainSize = Math.round(H * (sub ? 0.30 : 0.34));
  let fontSize = Math.min(28, maxMainSize);
  ctx.font = `900 ${fontSize}px Inter, system-ui, sans-serif`;
  while (ctx.measureText(label).width > W - 18 && fontSize > 13) {
    fontSize -= 2;
    ctx.font = `900 ${fontSize}px Inter, system-ui, sans-serif`;
  }
  ctx.fillStyle = disabled ? '#556782' : '#ffffff';
  ctx.fillText(label, W / 2, mainY);

  if (sub) {
    let subSize = Math.min(18, Math.round(H * 0.21));
    ctx.font = `700 ${subSize}px Inter, system-ui, sans-serif`;
    while (ctx.measureText(sub).width > W - 16 && subSize > 11) {
      subSize -= 1;
      ctx.font = `700 ${subSize}px Inter, system-ui, sans-serif`;
    }
    ctx.fillStyle = disabled ? '#3f4f66' : active ? '#e9f7ff' : '#96c2ec';
    ctx.fillText(sub, W / 2, H * 0.72);
  }

  tex.needsUpdate = true;
}

const _tmpLocal = new THREE.Vector3();
const _vHeadPos = new THREE.Vector3();
const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _vNorm = new THREE.Vector3();
const _vFinger = new THREE.Vector3();
const _vWp = new THREE.Vector3();
const _vDesktopPos = new THREE.Vector3(-0.62, 1.06, 0.08);
const _dummyObj = new THREE.Object3D();

/**
 * Laptop-Style Outstretched Palm-Up 3D Pop-Up Menu:
 * - Upper upright `screenGroup` for timeline & turn actions
 * - Lower hinged flat-angled `keyboardGroup` (-65 deg toward user) holding the 2x3 robot selector keys
 */
export class PalmHud {
  constructor(scene) {
    this.root = new THREE.Group();
    this.root.visible = false;
    scene.add(this.root);

    this.screenGroup = new THREE.Group();
    this.screenGroup.position.set(0, 0.028, 0);
    this.root.add(this.screenGroup);

    this.keyboardGroup = new THREE.Group();
    this.keyboardGroup.position.set(0, -0.130, 0.024);
    this.keyboardGroup.rotation.x = -Math.PI * 0.36;
    this.root.add(this.keyboardGroup);

    // Slim hinge arms connecting bottom of upright screenGroup to lowered keyboard deck (3.8cm finger clearance)
    const armMat = new THREE.MeshLambertMaterial({ color: 0x2e7bff });
    const pTop = new THREE.Vector3(0, -0.088, 0.004);
    const pBot = new THREE.Vector3(0, -0.130, 0.024);
    const armDelta = new THREE.Vector3().subVectors(pBot, pTop);
    const armLen = armDelta.length();
    const armQuat = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), armDelta.clone().normalize());
    for (const ax of [-0.105, 0.105]) {
      const arm = new THREE.Mesh(new THREE.CylinderGeometry(0.004, 0.004, armLen, 8), armMat);
      arm.position.set(ax, (pTop.y + pBot.y) * 0.5, (pTop.z + pBot.z) * 0.5);
      arm.quaternion.copy(armQuat);
      this.root.add(arm);
    }

    this.pillGroup = new THREE.Group();
    this.pillGroup.visible = false;
    scene.add(this.pillGroup);
    this.openMenuBtn = createKeycap3D({
      id: 'open_menu',
      w: 0.106,
      h: 0.048,
      depth: 0.013,
      label: 'MENU',
      sub: 'PUSH TO OPEN',
      accent: '#35d0ff',
    });
    this.openMenuBtn.group.position.set(0, 0, 0.004);
    this.pillGroup.add(this.openMenuBtn.group);

    this.pillReplayBtn = createKeycap3D({
      id: 'pill_replay',
      w: 0.092,
      h: 0.048,
      depth: 0.013,
      label: 'REPLAY',
      sub: 'BATTLE',
      accent: '#ffb74d',
    });
    this.pillReplayBtn.group.position.set(-0.104, 0, 0.004);
    this.pillReplayBtn.visible = false;
    this.pillReplayBtn.group.visible = false;
    this.pillGroup.add(this.pillReplayBtn.group);

    this.pillNextBtn = createKeycap3D({
      id: 'pill_next',
      w: 0.096,
      h: 0.048,
      depth: 0.013,
      label: 'NEXT ▸',
      sub: 'NEXT TURN',
      accent: '#28d17c',
    });
    this.pillNextBtn.group.position.set(0.106, 0, 0.004);
    this.pillNextBtn.visible = false;
    this.pillNextBtn.group.visible = false;
    this.pillGroup.add(this.pillNextBtn.group);

    this.pillButtons = [this.openMenuBtn, this.pillReplayBtn, this.pillNextBtn];
    this.lastPillPushAt = 0;

    this.buttons = [];
    this.btnMap = new Map();
    this.page = 'main';
    this.desktopMode = false;
    this.hoverId = null;
    this.lastMatchSig = '';

    /** @type {'hidden' | 'pill' | 'open'} */
    this.menuMode = 'hidden';
    this.pillHandSide = null;
    this.pillShownAt = 0;
    this.pillHoldTimer = 0;
    this.hasPillAnchor = false;
    this.pillPos = new THREE.Vector3();
    this.pillQuat = new THREE.Quaternion();
    this.handGestures = {
      left: { wasClosed: false },
      right: { wasClosed: false },
    };
    this.hasAnchor = false;
    this.anchorPos = new THREE.Vector3();
    this.anchorQuat = new THREE.Quaternion();
    this.openHoldTimer = 0;

    this._buildGeometry();
  }

  setPage(page) {
    this.page = page === 'more' ? 'more' : 'main';
    this.hoverId = null;
  }

  _addBtn(cfg, x, y, parent = this.screenGroup) {
    const btn = createKeycap3D(cfg);
    btn.group.position.set(x, y, 0.004);
    parent.add(btn.group);
    this.buttons.push(btn);
    this.btnMap.set(cfg.id, btn);
    return btn;
  }

  _buildGeometry() {
    // 1. Upper Screen Panel (Main Command Console)
    const panelW = 0.344;
    const panelH = 0.236;

    const backPlate = new THREE.Mesh(
      new THREE.BoxGeometry(panelW, panelH, 0.008),
      new THREE.MeshLambertMaterial({
        color: 0x09111f,
        transparent: true,
        opacity: 0.95,
      })
    );
    backPlate.position.set(0, 0, -0.002);
    this.screenGroup.add(backPlate);

    const border = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(panelW + 0.004, panelH + 0.004, 0.010)),
      new THREE.LineBasicMaterial({ color: 0x38b6ff, transparent: true, opacity: 0.78 })
    );
    border.position.copy(backPlate.position);
    this.screenGroup.add(border);

    // Header + Prominent Timeline + Perf Strip
    this.headerCanvas = document.createElement('canvas');
    this.headerCanvas.width = 768;
    this.headerCanvas.height = 148;
    this.headerCtx = this.headerCanvas.getContext('2d');
    this.headerTex = new THREE.CanvasTexture(this.headerCanvas);
    this.headerTex.colorSpace = THREE.SRGBColorSpace;
    this.headerTex.anisotropy = 4;
    const headerMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(0.324, 0.056),
      new THREE.MeshBasicMaterial({ map: this.headerTex, transparent: true })
    );
    headerMesh.position.set(0, 0.084, 0.004);
    this.screenGroup.add(headerMesh);

    // Plan Row 1 (y = +0.032): MOVE, FIRE, WAIT, EXECUTE ▸
    this._addBtn({ id: 'move', w: 0.070, h: 0.036, label: 'MOVE', accent: '#35d0ff' }, -0.123, 0.032);
    this._addBtn({ id: 'fire', w: 0.070, h: 0.036, label: 'FIRE', accent: '#ff7043' }, -0.048, 0.032);
    this._addBtn({ id: 'shield', w: 0.078, h: 0.036, label: 'WAIT', sub: '+2.0s', accent: '#42a5f5' }, 0.031, 0.032);
    this._addBtn({ id: 'execute', w: 0.094, h: 0.038, label: 'EXECUTE', sub: 'RUN TURN', accent: '#28d17c', texW: 280 }, 0.119, 0.032);

    // Plan Row 2 (y = -0.009): CROUCH/STAND, WATCH, UNDO, CLEAR
    this._addBtn({ id: 'stance', w: 0.076, h: 0.034, label: 'CROUCH', accent: '#ffb74d' }, -0.120, -0.009);
    this._addBtn({ id: 'watch', w: 0.076, h: 0.034, label: 'WATCH', sub: 'CONE', accent: '#ab47bc' }, -0.040, -0.009);
    this._addBtn({ id: 'undo', w: 0.076, h: 0.034, label: 'UNDO', accent: '#647d9b' }, 0.040, -0.009);
    this._addBtn({ id: 'clear', w: 0.076, h: 0.034, label: 'CLEAR', accent: '#e55353' }, 0.120, -0.009);

    // Special Care-Package Row (y = -0.049)
    this._addBtn({ id: 'airstrike', w: 0.100, h: 0.032, label: 'AIR STRIKE', accent: '#ff5252' }, -0.105, -0.049);
    this._addBtn({ id: 'robohound', w: 0.100, h: 0.032, label: 'ROBOHOUND', accent: '#3dd598' }, 0, -0.049);
    this._addBtn({ id: 'electrobot', w: 0.100, h: 0.032, label: 'ELECTRO', accent: '#33ddff' }, 0.105, -0.049);

    // Exec Controls
    this._addBtn({ id: 'pause', w: 0.136, h: 0.038, label: 'PAUSE', accent: '#ffb74d' }, -0.072, 0.032);
    this._addBtn({ id: 'step', w: 0.136, h: 0.038, label: '+0.2s', sub: 'STEP', accent: '#4fc3ff' }, 0.072, 0.032);
    this._addBtn({ id: 'spd05', w: 0.100, h: 0.034, label: '0.5×', accent: '#4fc3ff' }, -0.105, -0.009);
    this._addBtn({ id: 'spd1', w: 0.100, h: 0.034, label: '1×', accent: '#4fc3ff' }, 0, -0.009);
    this._addBtn({ id: 'spd2', w: 0.100, h: 0.034, label: '2×', accent: '#4fc3ff' }, 0.105, -0.009);

    // Review & Handoff Controls
    this._addBtn({ id: 'next', w: 0.162, h: 0.042, label: 'NEXT TURN', sub: 'PLANNING', accent: '#28d17c', texW: 320 }, -0.074, 0.018);
    this._addBtn({ id: 'replay', w: 0.134, h: 0.042, label: 'REPLAY', sub: 'WATCH AGAIN', accent: '#4fc3ff', texW: 280 }, 0.082, 0.018);
    this._addBtn({ id: 'ready_handoff', w: 0.270, h: 0.056, label: 'START TURN ▸', sub: 'READY TO PLAN', accent: '#28d17c', texW: 380, texH: 112 }, 0, 0.008);

    // Bottom Screen Bar
    this._addBtn({ id: 'music', w: 0.100, h: 0.036, label: 'MUSIC', sub: 'ON', accent: '#3dd598', texW: 220, texH: 100 }, -0.105, -0.090);
    this._addBtn({ id: 'point_move', w: 0.102, h: 0.036, label: 'PT MOVE', sub: 'OFF', accent: '#35d0ff', texW: 220, texH: 100 }, 0, -0.090);
    this._addBtn({ id: 'more_options', w: 0.100, h: 0.036, label: 'MORE ▸', sub: 'OPTIONS', accent: '#647d9b', texW: 220, texH: 100 }, 0.105, -0.090);

    // More Options Page Controls
    this._addBtn({ id: 'recenter', w: 0.100, h: 0.038, label: 'RESET VIEW', sub: 'TABLE', accent: '#3dd598', texW: 240, texH: 100 }, 0.105, 0.028);
    this._addBtn({ id: 'theme', w: 0.100, h: 0.038, label: 'MAP', sub: 'SUBURBS', accent: '#4fc3ff', texW: 240, texH: 100 }, -0.105, -0.020);
    this._addBtn({ id: 'mode', w: 0.100, h: 0.038, label: 'MODE', sub: 'SURVIVAL', accent: '#5c9cff', texW: 240, texH: 100 }, 0, -0.020);
    this._addBtn({ id: 'setup', w: 0.100, h: 0.038, label: 'QUIT GAME', sub: 'TO SETUP', accent: '#ffb74d', texW: 240, texH: 100 }, 0.105, -0.020);
    this._addBtn({ id: 'back_main', w: 0.240, h: 0.042, label: '◂ BACK TO MENU', sub: 'TURN CONTROLS', accent: '#28d17c', texW: 380, texH: 104 }, 0, -0.084);

    // 2. Lower Hinged Keyboard Deck (2-row x 3-col Robot Selector Grid with clear spacing below screen)
    const deckW = 0.360;
    const deckH = 0.124;

    const hinge = new THREE.Mesh(
      new THREE.CylinderGeometry(0.0055, 0.0055, 0.26, 10),
      new THREE.MeshLambertMaterial({ color: 0x2e7bff })
    );
    hinge.rotation.z = Math.PI / 2;
    this.keyboardGroup.add(hinge);

    const deckPlate = new THREE.Mesh(
      new THREE.BoxGeometry(deckW, deckH, 0.008),
      new THREE.MeshLambertMaterial({
        color: 0x09111f,
        transparent: true,
        opacity: 0.95,
      })
    );
    deckPlate.position.set(0, -deckH * 0.5 - 0.006, -0.002);
    this.keyboardGroup.add(deckPlate);

    const deckBorder = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(deckW + 0.004, deckH + 0.004, 0.010)),
      new THREE.LineBasicMaterial({ color: 0x4fc3ff, transparent: true, opacity: 0.78 })
    );
    deckBorder.position.copy(deckPlate.position);
    this.keyboardGroup.add(deckBorder);

    const keyCols = [-0.114, 0, 0.114];
    const keyRows = [-0.036, -0.092];
    for (let i = 0; i < 6; i++) {
      const col = i % 3;
      const row = Math.floor(i / 3);
      this._addBtn({
        id: `select_${i}`,
        w: 0.104,
        h: 0.046,
        depth: 0.011,
        label: `UNIT ${i + 1}`,
        sub: '--',
        accent: '#4fc3ff',
        texW: 240,
        texH: 108,
      }, keyCols[col], keyRows[row], this.keyboardGroup);
    }
  }

  _setVisible(ids, visible) {
    for (const id of ids) {
      const btn = this.btnMap.get(id);
      if (!btn) continue;
      btn.visible = visible;
      btn.group.visible = visible;
    }
  }

  _updateBtn(id, patch) {
    const btn = this.btnMap.get(id);
    if (!btn) return;
    Object.assign(btn, patch);
    btn.hovered = (this.hoverId === id);
    paintKeycap(btn);
  }

  openFullMenu() {
    this.menuMode = 'open';
    this.pillGroup.visible = false;
    this.hasPillAnchor = false;
    this.pillHoldTimer = 0;
    this.openHoldTimer = 0.75;
    if (!this.hasAnchor && this.pillPos.lengthSq() > 0.01) {
      this.anchorPos.copy(this.pillPos).add(new THREE.Vector3(0, 0.04, 0));
      this.anchorQuat.copy(this.pillQuat);
      this.hasAnchor = true;
    }
    this.openMenuBtn.pressAnim = 1;
  }

  triggerPress(id) {
    for (const pb of this.pillButtons) {
      if (pb.id === id) {
        pb.pressAnim = 1;
        return;
      }
    }
    const btn = this.btnMap.get(id);
    if (btn) btn.pressAnim = 1;
  }

  stepAnimations(dt) {
    for (const btn of this.buttons) {
      if (btn.pressAnim > 0) {
        btn.pressAnim = Math.max(0, btn.pressAnim - dt * 6.5);
      }
      const pressDepth = btn.pressAnim * 0.0075;
      const hoverLift = btn.hovered && !btn.disabled ? 0.0028 : 0;
      btn.capMesh.position.z = btn.depth * 0.62 - pressDepth + hoverLift;
    }
    for (const pb of this.pillButtons) {
      if (pb.pressAnim > 0) {
        pb.pressAnim = Math.max(0, pb.pressAnim - dt * 6.5);
      }
      const pressDepth = pb.pressAnim * 0.0075;
      const hoverLift = pb.hovered && !pb.disabled ? 0.0028 : 0;
      pb.capMesh.position.z = pb.depth * 0.62 - pressDepth + hoverLift;
    }
  }

  hitTestRay(raycaster) {
    const targets = [];
    if (this.pillGroup.visible) {
      for (const pb of this.pillButtons) {
        if (pb.visible && !pb.disabled) targets.push(pb.capMesh);
      }
    }
    if (this.root.visible) {
      for (const btn of this.buttons) {
        if (btn.visible && !btn.disabled) targets.push(btn.capMesh);
      }
    }
    if (!targets.length) return null;
    const hits = raycaster.intersectObjects(targets, false);
    if (!hits.length) return null;
    const hit = hits[0];
    return { id: hit.object.userData.hudBtnId, distance: hit.distance, point: hit.point };
  }

  /**
   * Tests worldPoint directly in each button's own local coordinate frame so both the upright screen
   * and the angled laptop keyboard deck respond accurately to pinching.
   */
  hitTestPoint(worldPoint) {
    if (!worldPoint) return null;
    if (this.pillGroup.visible) {
      this.pillGroup.updateMatrixWorld(true);
      let bestPill = null;
      let bestPillD = Infinity;
      for (const pb of this.pillButtons) {
        if (!pb.visible || pb.disabled) continue;
        _tmpLocal.copy(worldPoint);
        pb.group.worldToLocal(_tmpLocal);
        if (Math.abs(_tmpLocal.z) > 0.062) continue;
        const dx = Math.abs(_tmpLocal.x);
        const dy = Math.abs(_tmpLocal.y);
        if (dx <= pb.w * 0.60 && dy <= pb.h * 0.72) {
          const d = dx + dy * 1.3 + Math.abs(_tmpLocal.z) * 0.5;
          if (d < bestPillD) {
            bestPillD = d;
            bestPill = pb.id;
          }
        }
      }
      if (bestPill) return bestPill;
    }
    if (!this.root.visible) return null;
    this.root.updateMatrixWorld(true);

    let best = null;
    let bestD = Infinity;
    for (const btn of this.buttons) {
      if (!btn.visible || btn.disabled) continue;
      _tmpLocal.copy(worldPoint);
      btn.group.worldToLocal(_tmpLocal);
      if (Math.abs(_tmpLocal.z) > 0.062) continue;
      const dx = Math.abs(_tmpLocal.x);
      const dy = Math.abs(_tmpLocal.y);
      if (dx <= btn.w * 0.58 && dy <= btn.h * 0.65) {
        const d = dx + dy * 1.3 + Math.abs(_tmpLocal.z) * 0.5;
        if (d < bestD) {
          bestD = d;
          best = btn.id;
        }
      }
    }
    return best;
  }

  setHoverId(id) {
    if (this.hoverId === id) return;
    this.hoverId = id;
    for (const pb of this.pillButtons) {
      pb.hovered = id === pb.id;
      paintKeycap(pb);
    }
    for (const btn of this.buttons) {
      if (!btn.visible) continue;
      btn.hovered = btn.id === id;
      paintKeycap(btn);
    }
  }

  updateState({ phase, sim, viewerTeam, selectedId, tool, execPaused, execSpeed, pullTelemetry = null, hintText = '', perfText = '', matchCfg = null, musicEnabled = true, pointToMoveEnabled = false }) {
    if (!sim || phase === 'setup') {
      this.root.visible = false;
      this.page = 'main';
      return;
    }

    if (this.pillNextBtn && this.pillGroup.visible) {
      const nextLabel = sim.over ? 'REMATCH ▸' : 'NEXT ▸';
      const nextSub = sim.over ? 'PLAY AGAIN' : 'NEXT TURN';
      if (this.pillNextBtn.label !== nextLabel || this.pillNextBtn.sub !== nextSub) {
        this.pillNextBtn.label = nextLabel;
        this.pillNextBtn.sub = nextSub;
        paintKeycap(this.pillNextBtn);
      }
    }

    if (!this.root.visible) {
      return;
    }

    const r = selectedId ? sim.entity(selectedId) : null;
    const team = sim.teams[viewerTeam];
    const tl = r ? projectTimeline(r, r.orders, sim.turnTime) : { total: 0, final: null };
    const remTime = r ? Math.max(0, sim.turnTime - tl.total) : 0;

    // 1. Update Hinged Laptop Keyboard Robot Grid (hidden during handoff so teammate orders stay private)
    const hideDeck = phase === 'handoff';
    this.keyboardGroup.visible = !hideDeck;
    const myUnits = sim.robots.filter(u => u.team === viewerTeam && !u.autonomous);
    for (let i = 0; i < 6; i++) {
      const unit = myUnits[i];
      const id = `select_${i}`;
      if (hideDeck || !unit) {
        this._setVisible([id], false);
        continue;
      }
      this._setVisible([id], true);
      const cls = CLASSES[unit.cls];
      const isSel = unit.id === selectedId;
      const shortCls = (cls?.name || unit.cls).slice(0, 4).toUpperCase();
      const unitTl = unit.alive ? projectTimeline(unit, unit.orders, sim.turnTime) : { total: 0 };
      const unitRem = unit.alive ? Math.max(0, sim.turnTime - unitTl.total) : 0;
      const fullClock = unit.alive && unitRem <= 0.12;

      this._updateBtn(id, {
        label: `${i + 1} ${shortCls}`,
        sub: !unit.alive ? 'KO' : fullClock ? `${Math.ceil(unit.hp)}·DONE` : `${Math.ceil(unit.hp)} HP`,
        accent: !unit.alive ? '#55333a' : fullClock ? (isSel ? '#ffd54f' : '#f59e0b') : (isSel ? '#00e5a8' : '#4fc3ff'),
        active: (isSel || fullClock) && unit.alive,
        disabled: !unit.alive,
      });
    }

    // 2. Toggle Main vs More Options controls
    const isMain = this.page === 'main';
    const isPlan = isMain && phase === 'plan';
    const isHandoff = isMain && phase === 'handoff';
    const isExec = isMain && phase === 'exec';
    const isRev = isMain && phase === 'review';

    this._setVisible(['move', 'fire', 'stance', 'shield', 'watch', 'undo', 'clear', 'execute'], isPlan);
    this._setVisible(['pause', 'step', 'spd05', 'spd1', 'spd2'], isExec);
    this._setVisible(['next', 'replay'], isRev);
    this._setVisible(['ready_handoff'], isHandoff);

    const hasAir = (team.airStrikes || 0) > 0 || (team.pendingAirStrikes?.length || 0) > 0;
    const hasHound = (team.roboHounds || 0) > 0;
    const hasElectro = (team.electroBots || 0) > 0;
    this._setVisible(['airstrike'], isPlan && hasAir);
    this._setVisible(['robohound'], isPlan && hasHound);
    this._setVisible(['electrobot'], isPlan && hasElectro);

    this._setVisible(['more_options'], isMain);
    this._setVisible(['recenter', 'theme', 'mode', 'setup', 'back_main'], !isMain);
    this._setVisible(['music', 'point_move'], true);

    const musicBtn = this.btnMap.get('music');
    const ptBtn = this.btnMap.get('point_move');
    if (isMain) {
      musicBtn.group.position.set(-0.105, -0.090, 0.004);
      ptBtn.group.position.set(0, -0.090, 0.004);
    } else {
      musicBtn.group.position.set(-0.105, 0.028, 0.004);
      ptBtn.group.position.set(0, 0.028, 0.004);
    }

    this._updateBtn('music', {
      label: 'MUSIC',
      sub: musicEnabled ? 'ON' : 'OFF',
      active: musicEnabled,
      accent: musicEnabled ? '#28d17c' : '#647d9b',
    });
    this._updateBtn('point_move', {
      label: 'PT MOVE',
      sub: pointToMoveEnabled ? 'ON' : 'OFF',
      active: pointToMoveEnabled,
      accent: pointToMoveEnabled ? '#35d0ff' : '#647d9b',
    });

    if (isPlan) {
      const hasBot = Boolean(r && r.alive);
      const canAct = hasBot && remTime > 0.12;
      const stanceLabel = tl.final?.stance === 'crouch' ? 'STAND' : 'CROUCH';
      const queuedOrders = team ? sim.robots.filter(u => u.team === viewerTeam && u.alive && u.orders.length > 0).length : 0;

      this._updateBtn('move', { active: tool === 'move', disabled: !hasBot });
      this._updateBtn('fire', { active: tool === 'fire', disabled: !canAct });
      this._updateBtn('stance', { label: stanceLabel, disabled: !canAct });
      this._updateBtn('shield', { disabled: !canAct });
      this._updateBtn('watch', { active: tool === 'overwatch', disabled: !canAct });
      this._updateBtn('undo', { disabled: !hasBot || !r?.orders?.length });
      this._updateBtn('clear', { disabled: !hasBot || !r?.orders?.length });
      const hasNextHuman = sim.teams.some((t, idx) => idx > viewerTeam && t.control === 'human' && !t.eliminated);
      this._updateBtn('execute', {
        label: 'EXECUTE ▸',
        sub: hasNextHuman ? 'NEXT PLAYER' : (queuedOrders > 0 ? `${queuedOrders} READY` : 'RUN TURN'),
      });
      if (hasAir) {
        this._updateBtn('airstrike', {
          label: 'AIR STRIKE',
          sub: `${(team.airStrikes || 0) + (team.pendingAirStrikes?.length || 0)} READY`,
          active: tool === 'airstrike',
        });
      }
      if (hasHound) {
        this._updateBtn('robohound', { label: 'ROBOHOUND', sub: `${team.roboHounds} READY`, active: tool === 'robohound' });
      }
      if (hasElectro) {
        this._updateBtn('electrobot', { label: 'ELECTRO', sub: `${team.electroBots} READY`, active: tool === 'electrobot' });
      }
    } else if (isExec) {
      this._updateBtn('pause', { label: execPaused ? 'RESUME ▸' : 'PAUSE ❚❚', active: execPaused });
      this._updateBtn('step', { disabled: !execPaused });
      this._updateBtn('spd05', { active: Math.abs(execSpeed - 0.5) < 0.05 });
      this._updateBtn('spd1', { active: Math.abs(execSpeed - 1) < 0.05 });
      this._updateBtn('spd2', { active: Math.abs(execSpeed - 2) < 0.05 });
    } else if (isRev) {
      this._updateBtn('next', {
        label: sim.over ? 'REMATCH ▸' : 'NEXT TURN ▸',
        sub: sim.over ? 'PLAY AGAIN' : 'PLAN ORDERS',
      });
    }

    if (!isMain) {
      const themeShort = (MAP_THEMES[matchCfg?.theme]?.name || matchCfg?.theme || 'SUBURBS').toUpperCase();
      const modeShort = (MODES[matchCfg?.mode]?.name || matchCfg?.mode || 'SURVIVAL').toUpperCase();
      this._updateBtn('theme', { sub: themeShort, disabled: false });
      this._updateBtn('mode', { sub: modeShort, disabled: false });
    }

    const pendingN = team.pendingAirStrikes?.length || 0;
    const ordSig = r?.orders?.map(o => `${o.type}:${o.stance || ''}`).join(',') || '';
    const scoreSig = sim.teams.map(t => `${t.aliveCount}:${t.score}`).join(',');
    const hSig = `${this.page}|${phase}|${sim.turn}|${r?.id}|${r?.hp}|${ordSig}|${tl.total.toFixed(2)}|${tool}|${sim.over}|${pendingN}|${pullTelemetry?.dur?.toFixed(2)}|${hintText}|${perfText}|${scoreSig}`;
    if (hSig !== this.lastMatchSig) {
      this.lastMatchSig = hSig;
      this._paintHeader({ phase, sim, viewerTeam, r, tl, remTime, pullTelemetry, hintText, perfText });
    }
  }

  _paintHeader({ phase, sim, viewerTeam, r, tl, remTime, pullTelemetry, hintText, perfText }) {
    const ctx = this.headerCtx;
    const W = this.headerCanvas.width;
    const H = this.headerCanvas.height;
    ctx.clearRect(0, 0, W, H);

    drawRoundedRect(ctx, 2, 2, W - 4, H - 4, 12);
    ctx.fillStyle = '#0e1b30';
    ctx.fill();
    ctx.strokeStyle = this.page === 'more' ? '#ffb74d' : '#2d4b75';
    ctx.lineWidth = 2;
    ctx.stroke();

    const alive0 = sim.teams[viewerTeam].aliveCount;
    const aliveEnemy = sim.teams.filter((_, idx) => idx !== viewerTeam).reduce((s, t) => s + t.aliveCount, 0);
    const sc0 = sim.teams[viewerTeam].score || 0;
    const scEnemy = sim.teams.filter((_, idx) => idx !== viewerTeam).reduce((m, t) => Math.max(m, t.score || 0), 0);
    const hasObjScore = sim.mode === 'ctf' || sim.mode === 'hostage' || sim.mode === 'treasure';
    const enemyTag = sim.teams.length > 2 ? `FOES ${aliveEnemy} (${sim.teams.length - 1} AI)` : `CPU ${aliveEnemy}`;
    const teamName = (sim.teams[viewerTeam]?.name || 'YOU').toUpperCase();
    const scoreStr = hasObjScore ? `PTS ${sc0}-${scEnemy} · ${alive0}v${aliveEnemy}` : `${teamName} ${alive0} vs ${enemyTag}`;

    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.font = '800 22px Inter, system-ui, sans-serif';
    ctx.fillStyle = this.page === 'more' ? '#ffd166' : phase === 'handoff' ? '#28d17c' : '#58d5ff';
    const winName = sim.winner != null ? (sim.teams[sim.winner]?.name?.toUpperCase() || 'CPU') : '';
    const statusStr = this.page === 'more'
      ? `MORE OPTIONS · TURN ${sim.turn}`
      : phase === 'handoff'
        ? `PASS HEADSET → ${teamName} (TURN ${sim.turn})`
        : sim.over
          ? (sim.winner === viewerTeam ? 'VICTORY!' : sim.winner === null ? 'DRAW' : `${winName} WINS`)
          : `T${sim.turn} · ${phase.toUpperCase()}   ${scoreStr}`;
    ctx.fillText(statusStr, 16, 26);

    if (perfText) {
      ctx.textAlign = 'right';
      ctx.font = '700 18px monospace';
      ctx.fillStyle = '#73f5b2';
      ctx.fillText(perfText, W - 16, 26);
    }

    ctx.textAlign = 'left';
    ctx.font = '700 21px Inter, system-ui, sans-serif';
    let infoLine = phase === 'handoff' ? `PUT HEADSET ON & PRESS START TURN` : 'SELECT A ROBOT ON DECK';
    let infoColor = '#b9d6f4';
    const isFull = Boolean(r && remTime <= 0.12);
    if (phase === 'handoff') {
      infoColor = '#73f5b2';
    } else if (pullTelemetry) {
      infoLine = `PULL: ${pullTelemetry.robotName} → ${pullTelemetry.dur.toFixed(1)}s (${pullTelemetry.clamped ? 'CLAMPED' : 'OK'})`;
      infoColor = pullTelemetry.clamped ? '#ffd54f' : '#58f2ff';
    } else if (hintText) {
      infoLine = hintText;
      infoColor = '#ffd166';
    } else if (r) {
      const used = Math.max(0, sim.turnTime - remTime).toFixed(1);
      infoLine = isFull
        ? `${r.name} · ${Math.ceil(r.hp)} HP · TURN FULL (${sim.turnTime}.0s)`
        : `${r.name} · ${Math.ceil(r.hp)} HP · ${used} / ${sim.turnTime}.0s (${remTime.toFixed(1)}s LEFT)`;
      infoColor = isFull ? '#ffb74d' : '#e6f3ff';
    }
    ctx.fillStyle = infoColor;
    ctx.fillText(infoLine, 16, 62);

    const barX = 16;
    const barY = 88;
    const barW = W - 32;
    const barH = 38;
    drawRoundedRect(ctx, barX, barY, barW, barH, 8);
    ctx.fillStyle = '#070d18';
    ctx.fill();
    ctx.strokeStyle = isFull ? '#f59e0b' : '#243a5a';
    ctx.lineWidth = 2;
    ctx.stroke();

    const usableW = barW - 4;
    if (r && sim.turnTime > 0) {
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
      for (const seg of (tl.segs || [])) {
        const type = seg.order?.type;
        const dur = Math.max(0, seg.end - seg.start);
        const startRatio = THREE.MathUtils.clamp(seg.start / sim.turnTime, 0, 1);
        const endRatio = THREE.MathUtils.clamp(seg.end / sim.turnTime, 0, 1);
        const sx = barX + 2 + startRatio * usableW;
        const sw = Math.max(4, (endRatio - startRatio) * usableW - 2);
        if (sx < barX + usableW && sw > 1) {
          ctx.fillStyle = segColors[type] || '#64b5f6';
          ctx.fillRect(sx, barY + 3, Math.min(sw, barX + usableW - sx), barH - 6);
          const lbl = segShort[type] || '';
          if (lbl && sw >= 34) {
            ctx.textAlign = 'center';
            ctx.font = '900 14px Inter, system-ui, sans-serif';
            ctx.fillStyle = '#07101c';
            const textStr = sw >= 74 ? `${lbl} ${dur.toFixed(1)}s` : lbl;
            ctx.fillText(textStr, sx + Math.min(sw, barX + usableW - sx) * 0.5, barY + barH * 0.48);
          }
        }
      }

      const stepSec = sim.turnTime <= 6 ? 1 : 2;
      ctx.font = '700 12px monospace';
      ctx.textAlign = 'center';
      for (let s = stepSec; s < sim.turnTime; s += stepSec) {
        const tx = barX + 2 + (s / sim.turnTime) * usableW;
        ctx.fillStyle = 'rgba(255,255,255,0.45)';
        ctx.fillRect(tx, barY + 2, 1.5, 10);
        ctx.fillStyle = 'rgba(220,238,255,0.78)';
        ctx.fillText(`${s}s`, tx, barY + barH - 8);
      }
    }
    this.headerTex.needsUpdate = true;
  }

  updateAnchor(hands, controllers, activeCam, isBusyGrabbing, dt, isXrPresenting, phase) {
    if (phase === 'setup') {
      this.root.visible = false;
      this.pillGroup.visible = false;
      this.menuMode = 'hidden';
      this.pillHandSide = null;
      this.hasAnchor = false;
      this.hasPillAnchor = false;
      this.openHoldTimer = 0;
      this.pillHoldTimer = 0;
      return null;
    }

    if (!isXrPresenting) {
      this.desktopMode = true;
      this.pillGroup.visible = false;
      this.menuMode = 'open';
      this.root.visible = true;
      this.root.scale.setScalar(1.36);
      this.root.position.lerp(_vDesktopPos, Math.min(1, dt * 10));
      const camPos = activeCam.position;
      if (camPos) this.root.lookAt(camPos.x, camPos.y - 0.04, camPos.z);
      else this.root.lookAt(0, 1.41, 0.9);
      return null;
    }

    this.desktopMode = false;
    this.root.scale.setScalar(1.0);

    if (isBusyGrabbing) {
      this.root.visible = false;
      this.pillGroup.visible = false;
      this.menuMode = 'hidden';
      this.pillHandSide = null;
      this.openHoldTimer = 0;
      this.pillHoldTimer = 0;
      return null;
    }

    const cam = activeCam.cameras?.[0] || activeCam;
    cam.getWorldPosition(_vHeadPos);
    const now = performance.now();

    let openTarget = null;
    let pillTarget = null;

    for (const h of hands) {
      const jointMap = h?.joints;
      if (!jointMap) continue;
      const wrist = jointMap['wrist'];
      const midMcp = jointMap['middle-finger-metacarpal'];
      const pinkyMcp = jointMap['pinky-finger-metacarpal'];
      const indexMcp = jointMap['index-finger-metacarpal'];
      const idxTip = jointMap['index-finger-tip'];
      const midTip = jointMap['middle-finger-tip'];
      const ringTip = jointMap['ring-finger-tip'];
      if (!wrist || !midMcp || !pinkyMcp || !indexMcp || !idxTip || !midTip || !ringTip) continue;

      const side = h.userData.handedness || 'left';
      const pWrist = wrist.position;
      const pMid = midMcp.position;
      _v1.subVectors(indexMcp.position, pWrist);
      _v2.subVectors(pinkyMcp.position, pWrist);
      _vNorm.crossVectors(_v1, _v2).normalize();
      if (side === 'left') _vNorm.negate();

      const palmToIdx = idxTip.position.distanceTo(pWrist);
      const palmToMid = midTip.position.distanceTo(pWrist);
      const palmToRing = ringTip.position.distanceTo(pWrist);
      const avgReach = (palmToIdx + palmToMid + palmToRing) / 3;
      const isOpenHand = palmToIdx > 0.115 && palmToRing > 0.105;
      const isClosedHand = avgReach < 0.095;
      const palmUp = _vNorm.y > 0.36;

      const st = this.handGestures[side] || (this.handGestures[side] = { wasClosed: false });

      if (this.menuMode === 'hidden') {
        if (_vNorm.y < 0.05) {
          st.wasClosed = false;
        } else if (isClosedHand) {
          st.wasClosed = true;
        } else if (isOpenHand && palmUp && st.wasClosed) {
          st.wasClosed = false;
          this.menuMode = 'pill';
          this.pillHandSide = side;
          this.pillShownAt = now;
          this.pillHoldTimer = 0.55;
        }
      }

      _vFinger.subVectors(midTip.position, pWrist);
      if (_vFinger.lengthSq() < 0.0001) _vFinger.set(0, 0, -1);
      _vFinger.normalize();

      if (this.menuMode === 'pill' && side === this.pillHandSide && _vNorm.y > 0.32 && isOpenHand) {
        const pos = pMid.clone().addScaledVector(_vFinger, 0.05);
        pos.y += 0.105;
        pillTarget = { pos };
      } else if (this.menuMode === 'open' && _vNorm.y > 0.38 && isOpenHand) {
        const pos = pMid.clone().addScaledVector(_vFinger, 0.17);
        pos.y += 0.11;
        openTarget = { pos };
        break;
      }
    }

    if (this.menuMode !== 'open' && !pillTarget && !openTarget && controllers?.length) {
      for (const c of controllers) {
        if (!c?.visible) continue;
        if ((c.userData?.handedness || 'left') === 'left') {
          c.getWorldPosition(_vWp);
          if (_vWp.lengthSq() > 0.01) {
            this.menuMode = 'open';
            const pos = _vWp.clone();
            pos.y += 0.19;
            pos.z -= 0.04;
            openTarget = { pos };
            break;
          }
        }
      }
    }

    // Handle 'MENU' + battle pill buttons hovering above the palm-up hand + other-hand physical push check
    const showBattlePills = phase === 'exec' || phase === 'review';
    this.pillReplayBtn.visible = showBattlePills;
    this.pillReplayBtn.group.visible = showBattlePills;
    this.pillNextBtn.visible = showBattlePills;
    this.pillNextBtn.group.visible = showBattlePills;

    let pushedPillAction = null;
    if (this.menuMode === 'pill') {
      let otherNearPill = false;
      if (this.hasPillAnchor) {
        for (const h of hands) {
          const side = h.userData?.handedness || 'left';
          if (side === this.pillHandSide) continue;
          const idxTip = h?.joints?.['index-finger-tip'];
          if (!idxTip) continue;
          if (idxTip.position.distanceTo(this.pillPos) < 0.22) {
            otherNearPill = true;
          }
          if (this.pillGroup.visible) {
            this.pillGroup.updateMatrixWorld(true);
            for (const pb of this.pillButtons) {
              if (!pb.visible || pb.disabled) continue;
              _tmpLocal.copy(idxTip.position);
              pb.group.worldToLocal(_tmpLocal);
              const nearBtn =
                Math.abs(_tmpLocal.x) <= pb.w * 0.72 &&
                Math.abs(_tmpLocal.y) <= pb.h * 0.85 &&
                _tmpLocal.z >= -0.03 &&
                _tmpLocal.z <= 0.075;
              if (nearBtn !== pb.hovered) {
                pb.hovered = nearBtn;
                paintKeycap(pb);
              }
              const pushedBtn =
                now - this.pillShownAt > 200 &&
                now - this.lastPillPushAt > 420 &&
                Math.abs(_tmpLocal.x) <= pb.w * 0.62 &&
                Math.abs(_tmpLocal.y) <= pb.h * 0.75 &&
                _tmpLocal.z >= -0.025 &&
                _tmpLocal.z <= 0.044;
              if (pushedBtn) {
                this.lastPillPushAt = now;
                pb.pressAnim = 1;
                if (pb.id === 'open_menu') {
                  this.openFullMenu();
                  if (pillTarget) {
                    openTarget = { pos: pillTarget.pos.clone().add(new THREE.Vector3(0, 0.04, 0)) };
                  }
                }
                pushedPillAction = pb.id;
                break;
              }
            }
            if (pushedPillAction) break;
          }
        }
      }

      if (pushedPillAction !== 'open_menu') {
        if (pillTarget) {
          this.pillHoldTimer = otherNearPill ? 0.65 : 0.38;
          _dummyObj.position.copy(this.pillPos);
          _dummyObj.lookAt(_vHeadPos.x, _vHeadPos.y - 0.04, _vHeadPos.z);
          if (!this.hasPillAnchor) {
            this.pillPos.copy(pillTarget.pos);
            _dummyObj.position.copy(this.pillPos);
            _dummyObj.lookAt(_vHeadPos.x, _vHeadPos.y - 0.04, _vHeadPos.z);
            this.pillQuat.copy(_dummyObj.quaternion);
            this.hasPillAnchor = true;
          } else {
            const moveDist = this.pillPos.distanceTo(pillTarget.pos);
            if (moveDist > 0.010) {
              const alpha = Math.min(1, dt * (otherNearPill ? 2.8 : 9.0));
              this.pillPos.lerp(pillTarget.pos, alpha);
            }
            _dummyObj.position.copy(this.pillPos);
            _dummyObj.lookAt(_vHeadPos.x, _vHeadPos.y - 0.04, _vHeadPos.z);
            this.pillQuat.slerp(_dummyObj.quaternion, Math.min(1, dt * (otherNearPill ? 3.5 : 10.0)));
          }
        } else {
          this.pillHoldTimer = Math.max(0, this.pillHoldTimer - dt);
        }

        if (this.pillHoldTimer > 0 && this.hasPillAnchor) {
          this.pillGroup.visible = true;
          this.pillGroup.position.copy(this.pillPos);
          this.pillGroup.quaternion.copy(this.pillQuat);
        } else {
          this.pillGroup.visible = false;
          this.hasPillAnchor = false;
          this.pillHandSide = null;
          this.menuMode = 'hidden';
        }
      }
    } else {
      this.pillGroup.visible = false;
      this.hasPillAnchor = false;
    }

    let otherHandNear = false;
    if (this.hasAnchor) {
      for (const h of hands) {
        const idxTip = h?.joints?.['index-finger-tip'];
        if (idxTip && idxTip.position.distanceTo(this.anchorPos) < 0.24) {
          otherHandNear = true;
          break;
        }
      }
    }

    if (this.menuMode === 'open' && openTarget) {
      this.openHoldTimer = otherHandNear ? 0.65 : 0.40;
      if (!this.hasAnchor) {
        this.anchorPos.copy(openTarget.pos);
        _dummyObj.position.copy(this.anchorPos);
        _dummyObj.lookAt(_vHeadPos.x, _vHeadPos.y - 0.04, _vHeadPos.z);
        this.anchorQuat.copy(_dummyObj.quaternion);
        this.hasAnchor = true;
      } else {
        const moveDist = this.anchorPos.distanceTo(openTarget.pos);
        if (moveDist > 0.015) {
          const alpha = Math.min(1, dt * (otherHandNear ? 3.2 : 9.0));
          this.anchorPos.lerp(openTarget.pos, alpha);
        }
        _dummyObj.position.copy(this.anchorPos);
        _dummyObj.lookAt(_vHeadPos.x, _vHeadPos.y - 0.04, _vHeadPos.z);
        this.anchorQuat.slerp(_dummyObj.quaternion, Math.min(1, dt * (otherHandNear ? 4.0 : 10.0)));
      }
    } else if (this.menuMode === 'open') {
      this.openHoldTimer = Math.max(0, this.openHoldTimer - dt);
    } else {
      this.openHoldTimer = 0;
    }

    if (this.menuMode === 'open' && this.openHoldTimer > 0 && this.hasAnchor) {
      this.root.visible = true;
      this.root.position.copy(this.anchorPos);
      this.root.quaternion.copy(this.anchorQuat);
    } else {
      this.root.visible = false;
      this.hasAnchor = false;
      if (this.menuMode === 'open') {
        this.menuMode = 'hidden';
        this.pillHandSide = null;
      }
    }
    return pushedPillAction;
  }
}
