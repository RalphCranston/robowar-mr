import * as THREE from 'three';
import { BUDGET, MAX_ROBOTS, CLASSES, CLASS_ORDER, MODES, MAP_THEMES, TEAM_COLORS } from '../core/config.js';
import { createRobotModel, poseRobot } from '../core/models.js';

const SETUP_TILT = Math.PI * 0.21; // 38 deg comfortable tabletop console tilt

function drawRoundedRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function makeKeycap({ id, w, h, depth = 0.011, label = '', sub = '', accent = '#2e7bff', texW = 240, texH = 104 }) {
  const group = new THREE.Group();
  group.name = id;

  const baseMesh = new THREE.Mesh(
    new THREE.BoxGeometry(w, depth * 0.55, h),
    new THREE.MeshLambertMaterial({ color: 0x0a111d })
  );
  baseMesh.position.y = depth * 0.25;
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

  const capMesh = new THREE.Mesh(
    new THREE.BoxGeometry(w * 0.94, depth, h * 0.90),
    [bodyMat, bodyMat, faceMat, bodyMat, bodyMat, bodyMat]
  );
  capMesh.position.y = depth * 0.65;
  capMesh.userData.setupBtnId = id;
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

function paintKeycap(btn, force = false) {
  const sig = `${btn.label}|${btn.sub}|${btn.accent}|${btn.active}|${btn.disabled}|${btn.hovered}`;
  if (!force && sig === btn.lastSig) return;
  btn.lastSig = sig;

  const { ctx, canvas, tex, label, sub, accent, active, disabled, hovered } = btn;
  const W = canvas.width;
  const H = canvas.height;
  ctx.clearRect(0, 0, W, H);

  drawRoundedRect(ctx, 3, 3, W - 6, H - 6, 14);
  ctx.fillStyle = disabled ? '#0d1421' : active ? accent : hovered ? '#243a5a' : '#132036';
  ctx.fill();

  ctx.lineWidth = active || hovered ? 5 : 3;
  ctx.strokeStyle = disabled ? '#233249' : active ? '#ffffff' : hovered ? '#96dcff' : accent;
  ctx.stroke();

  btn.bodyMat.color.set(active && !disabled ? accent : hovered && !disabled ? '#284369' : '#142238');
  if (active && !disabled) btn.bodyMat.color.multiplyScalar(0.55);

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  let fs = Math.min(28, Math.round(H * (sub ? 0.30 : 0.35)));
  ctx.font = `900 ${fs}px Inter, system-ui, sans-serif`;
  while (ctx.measureText(label).width > W - 18 && fs > 13) {
    fs -= 2;
    ctx.font = `900 ${fs}px Inter, system-ui, sans-serif`;
  }
  ctx.fillStyle = disabled ? '#556782' : '#ffffff';
  ctx.fillText(label, W / 2, sub ? H * 0.38 : H * 0.52);

  if (sub) {
    let ss = Math.min(18, Math.round(H * 0.21));
    ctx.font = `700 ${ss}px Inter, system-ui, sans-serif`;
    while (ctx.measureText(sub).width > W - 16 && ss > 11) {
      ss -= 1;
      ctx.font = `700 ${ss}px Inter, system-ui, sans-serif`;
    }
    ctx.fillStyle = disabled ? '#3f4f66' : active ? '#e9f7ff' : '#96c2ec';
    ctx.fillText(sub, W / 2, H * 0.72);
  }
  tex.needsUpdate = true;
}

/**
 * Step 3: Compact, Seamless Single-Piece Tabbed Setup Menu & 3D Miniature Squad Builder.
 * Fits every control inside one sleek 58cm x 44cm board angled 38 deg toward the player so everything
 * is reachable by direct bare-hand pinch (no pointer needed). Two fists move, rotate, and scale it.
 */
export class SetupMenu {
  constructor(arenaRoot, matchCfg) {
    this.arenaRoot = arenaRoot;
    this.matchCfg = matchCfg;
    this.root = new THREE.Group();
    this.root.visible = false;
    this.root.rotation.x = SETUP_TILT;
    this.root.position.y = 0.15;
    arenaRoot.add(this.root);

    this.tab = 'squad'; // 'squad' | 'opponents' | 'settings' | 'multi'
    this.roster = ['scout', 'gunner', 'sniper', 'grenadier', 'scout'];
    this.buttons = [];
    this.btnMap = new Map();
    this.pads = [];
    this.slots = [];
    this.oppBadges = [];
    this.hoverBtnId = null;
    this.dragState = null;
    this.lastHeaderSig = '';
    this.lastMpSig = '';
    this.joinCodeInput = '';
    this.netState = {
      role: 'offline',
      state: 'idle',
      roomCode: '',
      localTeam: 0,
      statusText: 'OFFLINE (SOLO / PASS & PLAY)',
      connected: false,
      playerCount: 1,
      connectedTeams: [0],
      guestRosters: {},
    };

    this.squadGroup = new THREE.Group();
    this.opponentsGroup = new THREE.Group();
    this.settingsGroup = new THREE.Group();
    this.multiplayerGroup = new THREE.Group();
    this.root.add(this.squadGroup);
    this.root.add(this.opponentsGroup);
    this.root.add(this.settingsGroup);
    this.root.add(this.multiplayerGroup);

    this._buildBoard();
  }

  setNetState(netState) {
    if (netState) this.netState = { ...this.netState, ...netState };
    this.syncUI();
  }

  setTab(tab) {
    this.tab = (tab === 'settings' || tab === 'opponents' || tab === 'multi') ? tab : 'squad';
    this.hoverBtnId = null;
    this.syncUI();
  }

  getSpent() {
    return this.roster.reduce((sum, c) => sum + (CLASSES[c]?.cost || 0), 0);
  }

  getRemaining() {
    return BUDGET - this.getSpent();
  }

  canAdd(cls) {
    const c = CLASSES[cls];
    return Boolean(c && this.roster.length < MAX_ROBOTS && this.getRemaining() >= c.cost);
  }

  addClass(cls) {
    if (!this.canAdd(cls)) return false;
    this.roster.push(cls);
    this._rebuildSlotModels();
    this.syncUI();
    return true;
  }

  removeSlot(index) {
    if (index < 0 || index >= this.roster.length) return false;
    this.roster.splice(index, 1);
    this._rebuildSlotModels();
    this.syncUI();
    return true;
  }

  autoFill() {
    const affordable = CLASS_ORDER.slice().sort((a, b) => CLASSES[b].cost - CLASSES[a].cost);
    let added = false;
    while (this.roster.length < MAX_ROBOTS) {
      const pick = affordable.find(c => this.getRemaining() >= CLASSES[c].cost);
      if (!pick) break;
      this.roster.push(pick);
      added = true;
    }
    if (added) {
      this._rebuildSlotModels();
      this.syncUI();
    }
    return added;
  }

  setTableWidth(w) {
    const s = THREE.MathUtils.clamp(w / 0.94, 0.75, 1.48);
    this.root.scale.setScalar(s);
    this.root.position.y = 0.15 * s;
  }

  getBoardPlane(yOffset = 0.04) {
    this.root.updateMatrixWorld(true);
    const pt = new THREE.Vector3(0, yOffset, 0).applyMatrix4(this.root.matrixWorld);
    const quat = new THREE.Quaternion();
    this.root.getWorldQuaternion(quat);
    const normal = new THREE.Vector3(0, 1, 0).applyQuaternion(quat).normalize();
    return new THREE.Plane().setFromNormalAndCoplanarPoint(normal, pt);
  }

  setVisible(on) {
    this.root.visible = on;
    if (on) this.syncUI();
    if (!on) this._clearDragGhost();
  }

  _addBtn(cfg, x, z, parent = this.root) {
    const btn = makeKeycap(cfg);
    btn.group.position.set(x, 0.011, z);
    parent.add(btn.group);
    this.buttons.push(btn);
    this.btnMap.set(cfg.id, btn);
    return btn;
  }

  _buildBoard() {
    const boardW = 0.58;
    const boardD = 0.44;

    // Seamless single beveled slate chassis + glowing rim
    const board = new THREE.Mesh(
      new THREE.BoxGeometry(boardW, 0.014, boardD),
      new THREE.MeshLambertMaterial({ color: 0x09111e })
    );
    board.position.set(0, 0.005, 0);
    this.root.add(board);

    const rim = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(boardW + 0.004, 0.016, boardD + 0.004)),
      new THREE.LineBasicMaterial({ color: 0x38b6ff, transparent: true, opacity: 0.85 })
    );
    rim.position.copy(board.position);
    this.root.add(rim);

    // Compact Header Plaque (z = -0.175)
    this.headerCanvas = document.createElement('canvas');
    this.headerCanvas.width = 920;
    this.headerCanvas.height = 112;
    this.headerCtx = this.headerCanvas.getContext('2d');
    this.headerTex = new THREE.CanvasTexture(this.headerCanvas);
    this.headerTex.colorSpace = THREE.SRGBColorSpace;
    this.headerTex.anisotropy = 4;

    const headerMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(0.54, 0.062),
      new THREE.MeshBasicMaterial({ map: this.headerTex, transparent: true })
    );
    headerMesh.rotation.x = -Math.PI / 2;
    headerMesh.position.set(0, 0.014, -0.175);
    this.root.add(headerMesh);

    // 4-Tab Switcher (z = -0.118)
    this._addBtn({ id: 'setup_tab_squad', w: 0.128, h: 0.036, label: 'SQUAD', accent: '#35d0ff', texW: 200, texH: 96 }, -0.204, -0.118, this.root);
    this._addBtn({ id: 'setup_tab_opponents', w: 0.128, h: 0.036, label: 'FOES (1)', accent: '#ff5252', texW: 210, texH: 96 }, -0.068, -0.118, this.root);
    this._addBtn({ id: 'setup_tab_settings', w: 0.128, h: 0.036, label: 'MATCH', accent: '#ffb74d', texW: 200, texH: 96 }, 0.068, -0.118, this.root);
    this._addBtn({ id: 'setup_tab_multi', w: 0.128, h: 0.036, label: 'WIFI MP', accent: '#28d17c', texW: 200, texH: 96 }, 0.204, -0.118, this.root);

    // --- TAB 1: SQUAD BUILDER ---
    const padXs = [-0.216, -0.108, 0.0, 0.108, 0.216];
    CLASS_ORDER.forEach((cls, idx) => {
      const px = padXs[idx];
      const pz = -0.032;
      const cDef = CLASSES[cls];
      const padGroup = new THREE.Group();
      padGroup.position.set(px, 0.012, pz);
      this.squadGroup.add(padGroup);

      const disc = new THREE.Mesh(
        new THREE.CylinderGeometry(0.045, 0.048, 0.010, 22),
        new THREE.MeshLambertMaterial({ color: 0x102036 })
      );
      disc.position.y = 0.005;
      disc.userData.setupPadCls = cls;
      padGroup.add(disc);

      const glowRing = new THREE.Mesh(
        new THREE.TorusGeometry(0.044, 0.0030, 8, 24),
        new THREE.MeshBasicMaterial({ color: cDef.color || 0x4fc3ff })
      );
      glowRing.rotation.x = Math.PI / 2;
      glowRing.position.y = 0.011;
      padGroup.add(glowRing);

      const uprightPivot = new THREE.Group();
      uprightPivot.position.set(0, 0.011, 0);
      uprightPivot.rotation.x = -SETUP_TILT;
      padGroup.add(uprightPivot);

      const rig = createRobotModel(cls, TEAM_COLORS[1].hex, { maxShadows: 0 });
      rig.root.scale.setScalar(0.048);
      uprightPivot.add(rig.root);

      const plaqueCanvas = document.createElement('canvas');
      plaqueCanvas.width = 224;
      plaqueCanvas.height = 108;
      const pCtx = plaqueCanvas.getContext('2d');
      const pTex = new THREE.CanvasTexture(plaqueCanvas);
      pTex.colorSpace = THREE.SRGBColorSpace;
      const plaque = new THREE.Mesh(
        new THREE.PlaneGeometry(0.102, 0.048),
        new THREE.MeshBasicMaterial({ map: pTex, transparent: true })
      );
      plaque.rotation.x = -Math.PI * 0.42;
      plaque.position.set(0, 0.013, 0.064);
      padGroup.add(plaque);

      this.pads.push({
        cls,
        x: px,
        z: pz,
        group: padGroup,
        disc,
        glowRing,
        rig,
        plaqueCanvas,
        pCtx,
        pTex,
        hovered: false,
        lastSig: '',
      });
    });

    // 6-Slot Squad Roster Tray (left-center at z = +0.145)
    const trayBg = new THREE.Mesh(
      new THREE.BoxGeometry(0.362, 0.008, 0.096),
      new THREE.MeshLambertMaterial({ color: 0x0b1628 })
    );
    trayBg.position.set(-0.088, 0.012, 0.145);
    this.squadGroup.add(trayBg);

    this.trayBorder = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(0.366, 0.010, 0.100)),
      new THREE.LineBasicMaterial({ color: 0x2e7bff, transparent: true, opacity: 0.78 })
    );
    this.trayBorder.position.copy(trayBg.position);
    this.squadGroup.add(this.trayBorder);

    for (let i = 0; i < MAX_ROBOTS; i++) {
      const sx = -0.233 + i * 0.058;
      const sz = 0.145;
      const slotGroup = new THREE.Group();
      slotGroup.position.set(sx, 0.017, sz);
      this.squadGroup.add(slotGroup);

      const canvas = document.createElement('canvas');
      canvas.width = 140;
      canvas.height = 170;
      const ctx = canvas.getContext('2d');
      const tex = new THREE.CanvasTexture(canvas);
      tex.colorSpace = THREE.SRGBColorSpace;

      const tile = new THREE.Mesh(
        new THREE.PlaneGeometry(0.052, 0.082),
        new THREE.MeshBasicMaterial({ map: tex, transparent: true })
      );
      tile.rotation.x = -Math.PI / 2;
      tile.userData.setupSlotIdx = i;
      slotGroup.add(tile);

      this.slots.push({
        index: i,
        x: sx,
        z: sz,
        group: slotGroup,
        tile,
        canvas,
        ctx,
        tex,
        upright: null,
        rig: null,
        cls: null,
        hovered: false,
        lastSig: '',
      });
    }

    this._addBtn({ id: 'setup_autofill', w: 0.156, h: 0.038, label: 'AUTO-FILL', sub: 'FILL BUDGET', accent: '#4fc3ff', texW: 240 }, 0.186, 0.116, this.squadGroup);

    // --- TAB 2: OPPONENTS (1-3 Foes: Control CPU / AI / HUMAN, Difficulty, Squad Preset) ---
    this._addBtn({ id: 'setup_aicount_1', w: 0.168, h: 0.036, label: '1 FOE · 1v1', accent: '#ff5252', texW: 220, texH: 96 }, -0.178, -0.050, this.opponentsGroup);
    this._addBtn({ id: 'setup_aicount_2', w: 0.168, h: 0.036, label: '2 FOES · 3-WAY', accent: '#3ad17a', texW: 220, texH: 96 }, 0.000, -0.050, this.opponentsGroup);
    this._addBtn({ id: 'setup_aicount_3', w: 0.168, h: 0.036, label: '3 FOES · 4-WAY', accent: '#f2b134', texW: 220, texH: 96 }, 0.178, -0.050, this.opponentsGroup);

    const oppRowsY = [0.002, 0.050, 0.098];
    const oppColorIndices = [0, 2, 3];
    for (let idx = 0; idx < 3; idx++) {
      const rz = oppRowsY[idx];
      const badgeCanvas = document.createElement('canvas');
      badgeCanvas.width = 200;
      badgeCanvas.height = 72;
      const bCtx = badgeCanvas.getContext('2d');
      const bTex = new THREE.CanvasTexture(badgeCanvas);
      bTex.colorSpace = THREE.SRGBColorSpace;
      const badgeMesh = new THREE.Mesh(
        new THREE.PlaneGeometry(0.096, 0.036),
        new THREE.MeshBasicMaterial({ map: bTex, transparent: true })
      );
      badgeMesh.rotation.x = -Math.PI / 2;
      badgeMesh.position.set(-0.222, 0.015, rz);
      this.opponentsGroup.add(badgeMesh);
      this.oppBadges.push({ idx, colorIdx: oppColorIndices[idx], canvas: badgeCanvas, ctx: bCtx, tex: bTex, lastSig: '' });

      this._addBtn({
        id: `setup_opp_ctrl_${idx}`,
        w: 0.086,
        h: 0.038,
        label: 'CPU',
        sub: 'CONTROL',
        accent: '#35d0ff',
        texW: 168,
        texH: 96,
      }, -0.128, rz, this.opponentsGroup);

      this._addBtn({
        id: `setup_opp_ai_${idx}`,
        w: 0.064,
        h: 0.038,
        label: 'AI',
        sub: 'OFF',
        accent: '#546e7a',
        texW: 140,
        texH: 96,
      }, -0.048, rz, this.opponentsGroup);

      this._addBtn({
        id: `setup_opp_diff_${idx}`,
        w: 0.094,
        h: 0.038,
        label: 'NORMAL',
        sub: 'SKILL',
        accent: '#ffb74d',
        texW: 180,
        texH: 96,
      }, 0.036, rz, this.opponentsGroup);

      this._addBtn({
        id: `setup_opp_style_${idx}`,
        w: 0.148,
        h: 0.038,
        label: 'BALANCED',
        sub: 'SQUAD',
        accent: '#4fc3ff',
        texW: 220,
        texH: 96,
      }, 0.166, rz, this.opponentsGroup);
    }

    // --- TAB 3: MATCH SETTINGS ---
    const modeOrder = ['survival', 'storm', 'ctf', 'hostage', 'treasure'];
    modeOrder.forEach((m, idx) => {
      const x = -0.216 + idx * 0.108;
      this._addBtn({
        id: `setup_mode_${m}`,
        w: 0.100,
        h: 0.044,
        label: MODES[m].name.toUpperCase(),
        accent: '#4fc3ff',
        texW: 220,
        texH: 96,
      }, x, -0.036, this.settingsGroup);
    });

    const themes = ['suburbs', 'japan', 'oilrig', 'office'];
    themes.forEach((t, idx) => {
      const x = -0.204 + idx * 0.136;
      this._addBtn({
        id: `setup_theme_${t}`,
        w: 0.128,
        h: 0.044,
        label: MAP_THEMES[t].name.toUpperCase(),
        accent: '#3dd598',
        texW: 220,
        texH: 96,
      }, x, 0.026, this.settingsGroup);
    });

    this._addBtn({ id: 'setup_size', w: 0.176, h: 0.046, label: 'MAP 40×40', sub: 'TOGGLE SIZE', accent: '#64b5f6' }, -0.145, 0.098, this.settingsGroup);
    this._addBtn({ id: 'setup_turn', w: 0.176, h: 0.046, label: '6s TURN', sub: 'TURN LENGTH', accent: '#ffb74d' }, 0.055, 0.098, this.settingsGroup);

    // --- TAB 4: 2P WIFI MULTIPLAYER ---
    this.mpCanvas = document.createElement('canvas');
    this.mpCanvas.width = 900;
    this.mpCanvas.height = 104;
    this.mpCtx = this.mpCanvas.getContext('2d');
    this.mpTex = new THREE.CanvasTexture(this.mpCanvas);
    this.mpTex.colorSpace = THREE.SRGBColorSpace;
    this.mpTex.anisotropy = 4;
    const mpPlaque = new THREE.Mesh(
      new THREE.PlaneGeometry(0.52, 0.056),
      new THREE.MeshBasicMaterial({ map: this.mpTex, transparent: true })
    );
    mpPlaque.rotation.x = -Math.PI / 2;
    mpPlaque.position.set(0, 0.015, -0.052);
    this.multiplayerGroup.add(mpPlaque);

    this._addBtn({ id: 'setup_mp_host', w: 0.168, h: 0.044, label: 'HOST ROOM', sub: 'GET 4-DIGIT CODE', accent: '#28d17c', texW: 256, texH: 104 }, -0.172, 0.018, this.multiplayerGroup);
    this._addBtn({ id: 'setup_mp_leave', w: 0.168, h: 0.038, label: 'LEAVE ROOM', sub: 'GO OFFLINE', accent: '#ef5350', texW: 256, texH: 96 }, -0.172, 0.074, this.multiplayerGroup);

    const padCols = [0.018, 0.094, 0.170];
    const padRows = [0.004, 0.040, 0.076, 0.112];
    const keys = [
      ['1', '2', '3'],
      ['4', '5', '6'],
      ['7', '8', '9'],
      ['CLR', '0', 'JOIN'],
    ];
    for (let r = 0; r < keys.length; r++) {
      for (let c = 0; c < 3; c++) {
        const k = keys[r][c];
        const id = k === 'CLR' ? 'setup_mp_clr' : k === 'JOIN' ? 'setup_mp_join' : `setup_mp_key_${k}`;
        const accent = k === 'JOIN' ? '#35d0ff' : k === 'CLR' ? '#ffb74d' : '#4fc3ff';
        this._addBtn({ id, w: 0.068, h: 0.032, label: k, accent, texW: 128, texH: 80 }, padCols[c], padRows[r], this.multiplayerGroup);
      }
    }

    // Shared DEPLOY button (always accessible at bottom right on all tabs)
    this._addBtn({ id: 'setup_deploy', w: 0.156, h: 0.052, label: 'DEPLOY ▸', sub: 'START MATCH', accent: '#28d17c', texW: 280, texH: 108 }, 0.186, 0.168, this.root);

    this._rebuildSlotModels();
    this.syncUI();
  }

  _rebuildSlotModels() {
    for (let i = 0; i < MAX_ROBOTS; i++) {
      const slot = this.slots[i];
      const cls = this.roster[i] || null;
      if (slot.cls === cls) continue;
      if (slot.upright) {
        slot.group.remove(slot.upright);
        slot.upright = null;
        slot.rig = null;
      }
      slot.cls = cls;
      if (cls) {
        const upright = new THREE.Group();
        upright.position.set(0, 0.004, -0.008);
        upright.rotation.x = -SETUP_TILT;
        slot.group.add(upright);

        const rig = createRobotModel(cls, TEAM_COLORS[1].hex, { maxShadows: 0 });
        rig.root.scale.setScalar(0.034);
        upright.add(rig.root);
        slot.upright = upright;
        slot.rig = rig;
      }
    }
  }

  syncUI() {
    const spent = this.getSpent();
    const rem = this.getRemaining();
    const isSquad = this.tab === 'squad';
    const isOpps = this.tab === 'opponents';
    const isSettings = this.tab === 'settings';
    const isMulti = this.tab === 'multi';
    const aiCount = this.matchCfg.aiCount || 1;
    const ns = this.netState || {};

    this.squadGroup.visible = isSquad;
    this.opponentsGroup.visible = isOpps;
    this.settingsGroup.visible = isSettings;
    this.multiplayerGroup.visible = isMulti;

    const sqTab = this.btnMap.get('setup_tab_squad');
    const opTab = this.btnMap.get('setup_tab_opponents');
    const stTab = this.btnMap.get('setup_tab_settings');
    const mpTab = this.btnMap.get('setup_tab_multi');
    if (sqTab) { sqTab.active = isSquad; sqTab.hovered = this.hoverBtnId === sqTab.id; paintKeycap(sqTab); }
    if (opTab) { opTab.active = isOpps; opTab.label = `FOES (${aiCount})`; opTab.hovered = this.hoverBtnId === opTab.id; paintKeycap(opTab); }
    if (stTab) { stTab.active = isSettings; stTab.hovered = this.hoverBtnId === stTab.id; paintKeycap(stTab); }
    if (mpTab) {
      mpTab.active = isMulti || ns.connected;
      mpTab.label = ns.connected ? `${ns.playerCount || 2}P · ${ns.roomCode}` : 'WIFI MP';
      mpTab.hovered = this.hoverBtnId === mpTab.id;
      paintKeycap(mpTab);
    }

    const fillBtn = this.btnMap.get('setup_autofill');
    if (fillBtn) {
      fillBtn.visible = isSquad;
      fillBtn.disabled = this.roster.length >= MAX_ROBOTS || rem < 120;
      fillBtn.hovered = this.hoverBtnId === fillBtn.id;
      paintKeycap(fillBtn);
    }

    // Sync Opponents Tab
    for (let c = 1; c <= 3; c++) {
      const cb = this.btnMap.get(`setup_aicount_${c}`);
      if (cb) { cb.visible = isOpps; cb.active = aiCount === c; cb.hovered = this.hoverBtnId === cb.id; paintKeycap(cb); }
    }
    const opps = this.matchCfg.opponents || [];
    for (let idx = 0; idx < 3; idx++) {
      const activeSlot = idx < aiCount;
      const opp = opps[idx] || { colorIdx: idx === 0 ? 0 : idx + 1, control: 'cpu', difficulty: 'normal', style: 'balanced' };
      const tc = TEAM_COLORS[opp.colorIdx] || TEAM_COLORS[0];
      const ctrl = opp.control || 'cpu';

      const cBtn = this.btnMap.get(`setup_opp_ctrl_${idx}`);
      if (cBtn) {
        cBtn.visible = isOpps;
        cBtn.disabled = !activeSlot;
        cBtn.label = ctrl === 'human' ? 'HUMAN' : 'CPU';
        cBtn.accent = ctrl === 'human' ? '#3ad17a' : '#35d0ff';
        cBtn.hovered = this.hoverBtnId === cBtn.id;
        paintKeycap(cBtn);
      }

      const aiBtn = this.btnMap.get(`setup_opp_ai_${idx}`);
      if (aiBtn) {
        aiBtn.visible = isOpps;
        aiBtn.disabled = true;
        aiBtn.hovered = false;
        paintKeycap(aiBtn);
      }

      const dBtn = this.btnMap.get(`setup_opp_diff_${idx}`);
      if (dBtn) {
        const dl = ctrl === 'human' ? 'HOTSEAT' : (opp.difficulty || 'normal').toUpperCase();
        dBtn.visible = isOpps;
        dBtn.disabled = !activeSlot || ctrl !== 'cpu';
        dBtn.label = dl;
        dBtn.accent = ctrl === 'human' ? '#3ad17a' : (dl === 'HARD' ? '#ff5252' : dl === 'EASY' ? '#3dd598' : '#ffb74d');
        dBtn.hovered = this.hoverBtnId === dBtn.id;
        paintKeycap(dBtn);
      }

      const sBtn = this.btnMap.get(`setup_opp_style_${idx}`);
      if (sBtn) {
        sBtn.visible = isOpps;
        sBtn.disabled = !activeSlot;
        sBtn.label = (opp.style || 'balanced').toUpperCase();
        sBtn.accent = tc.css;
        sBtn.hovered = this.hoverBtnId === sBtn.id;
        paintKeycap(sBtn);
      }

      const badge = this.oppBadges[idx];
      if (badge) {
        const bSig = `${activeSlot}|${tc.name}|${tc.css}`;
        if (bSig !== badge.lastSig) {
          badge.lastSig = bSig;
          const { ctx, canvas, tex } = badge;
          ctx.clearRect(0, 0, canvas.width, canvas.height);
          drawRoundedRect(ctx, 2, 2, canvas.width - 4, canvas.height - 4, 10);
          ctx.fillStyle = activeSlot ? '#101d32' : '#0a101b';
          ctx.fill();
          ctx.strokeStyle = activeSlot ? tc.css : '#243145';
          ctx.lineWidth = 3;
          ctx.stroke();
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.font = '900 24px Inter, system-ui, sans-serif';
          ctx.fillStyle = activeSlot ? tc.css : '#415066';
          ctx.fillText(`P${idx + 2} ${tc.name.slice(0, 4).toUpperCase()}`, canvas.width / 2, canvas.height / 2);
          tex.needsUpdate = true;
        }
      }
    }

    for (const m of ['survival', 'storm', 'ctf', 'hostage', 'treasure']) {
      const b = this.btnMap.get(`setup_mode_${m}`);
      if (b) { b.visible = isSettings; b.active = this.matchCfg.mode === m; b.hovered = this.hoverBtnId === b.id; paintKeycap(b); }
    }
    for (const t of ['suburbs', 'japan', 'oilrig', 'office']) {
      const b = this.btnMap.get(`setup_theme_${t}`);
      if (b) { b.visible = isSettings; b.active = this.matchCfg.theme === t; b.hovered = this.hoverBtnId === b.id; paintKeycap(b); }
    }
    const szBtn = this.btnMap.get('setup_size');
    if (szBtn) {
      szBtn.visible = isSettings;
      szBtn.label = this.matchCfg.mapSize === 'large' ? 'MAP 56×56' : 'MAP 40×40';
      szBtn.active = this.matchCfg.mapSize === 'large';
      szBtn.hovered = this.hoverBtnId === szBtn.id;
      paintKeycap(szBtn);
    }
    const tnBtn = this.btnMap.get('setup_turn');
    if (tnBtn) {
      tnBtn.visible = isSettings;
      tnBtn.label = `${this.matchCfg.turnTime}s TURN`;
      tnBtn.active = this.matchCfg.turnTime === 10;
      tnBtn.hovered = this.hoverBtnId === tnBtn.id;
      paintKeycap(tnBtn);
    }

    // Sync 2P WiFi Tab
    const mpBtnIds = ['setup_mp_host', 'setup_mp_leave', 'setup_mp_clr', 'setup_mp_join'];
    for (let d = 0; d <= 9; d++) mpBtnIds.push(`setup_mp_key_${d}`);
    for (const id of mpBtnIds) {
      const b = this.btnMap.get(id);
      if (!b) continue;
      b.visible = isMulti;
      b.hovered = this.hoverBtnId === id;
      if (id === 'setup_mp_host') {
        b.active = ns.role === 'host' && (ns.state === 'hosting' || ns.connected);
        b.disabled = ns.connected && ns.role === 'guest';
        b.label = ns.role === 'host' && ns.roomCode ? `ROOM ${ns.roomCode}` : 'HOST ROOM';
      } else if (id === 'setup_mp_leave') {
        b.disabled = ns.role === 'offline';
      } else if (id === 'setup_mp_join') {
        b.disabled = this.joinCodeInput.length !== 4 || ns.connected;
      } else {
        b.disabled = ns.connected;
      }
      paintKeycap(b);
    }

    const rosterCountSig = Object.entries(ns.guestRosters || {}).map(([k, v]) => `${k}:${v.length}`).join(',');
    const mpSig = `${isMulti}|${ns.role}|${ns.state}|${ns.roomCode}|${ns.localTeam}|${ns.playerCount}|${(ns.connectedTeams || []).join(',')}|${ns.statusText}|${this.joinCodeInput}|${rosterCountSig}`;
    if (mpSig !== this.lastMpSig && this.mpCtx) {
      this.lastMpSig = mpSig;
      const ctx = this.mpCtx;
      const W = this.mpCanvas.width;
      const H = this.mpCanvas.height;
      ctx.clearRect(0, 0, W, H);
      drawRoundedRect(ctx, 2, 2, W - 4, H - 4, 12);
      ctx.fillStyle = '#0c192c';
      ctx.fill();
      ctx.strokeStyle = ns.connected ? '#28d17c' : ns.state === 'error' ? '#ff5252' : '#38b6ff';
      ctx.lineWidth = 3;
      ctx.stroke();

      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.font = '900 26px Inter, system-ui, sans-serif';
      ctx.fillStyle = ns.connected ? '#73f5b2' : ns.state === 'error' ? '#ff8a80' : '#ffffff';
      ctx.fillText(ns.statusText || 'OFFLINE', 22, 34);

      ctx.font = '700 19px Inter, system-ui, sans-serif';
      ctx.fillStyle = '#92c7f9';
      const joinedSet = new Set(ns.connectedTeams || [0]);
      const p2Tag = joinedSet.has(1) ? `P2:${ns.guestRosters?.[1]?.length || 5}` : 'P2:OPEN';
      const p3Tag = joinedSet.has(2) ? `P3:${ns.guestRosters?.[2]?.length || 5}` : 'P3:OPEN';
      const subText = ns.connected
        ? (ns.role === 'host'
          ? `P1:${this.roster.length} · ${p2Tag} · ${p3Tag} · PICK SETTINGS & START`
          : `P1:HOST · ${p2Tag} · ${p3Tag} · BUILD SQUAD & WAIT HOST`)
        : '2 OR 3 HEADSETS ON WIFI: HOST SHARES 4-DIGIT CODE TO JOIN';
      ctx.fillText(subText, 22, 74);

      const padded = (this.joinCodeInput + '____').slice(0, 4).split('').join(' ');
      ctx.textAlign = 'right';
      ctx.font = '900 28px monospace';
      ctx.fillStyle = ns.role === 'host' && ns.roomCode ? '#73f5b2' : '#ffd166';
      const rightStr = ns.role === 'host' && ns.roomCode ? `CODE: ${ns.roomCode}` : `JOIN: ${padded}`;
      ctx.fillText(rightStr, W - 22, 38);
      this.mpTex.needsUpdate = true;
    }

    const depBtn = this.btnMap.get('setup_deploy');
    if (depBtn) {
      depBtn.visible = true;
      if (ns.connected && ns.role === 'guest') {
        depBtn.disabled = true;
        depBtn.label = 'WAIT HOST';
        depBtn.sub = `P${(ns.localTeam || 1) + 1} READY`;
      } else if (ns.connected && ns.role === 'host') {
        depBtn.disabled = this.roster.length === 0;
        depBtn.label = `START ${ns.playerCount || 2}P ▸`;
        depBtn.sub = `${ns.playerCount || 2}P WIFI`;
      } else {
        depBtn.disabled = this.roster.length === 0;
        depBtn.label = 'DEPLOY ▸';
        depBtn.sub = this.roster.length ? `${this.roster.length}v${aiCount} TEAM${aiCount > 1 ? 'S' : ''}` : 'ADD A ROBOT';
      }
      depBtn.hovered = this.hoverBtnId === depBtn.id;
      paintKeycap(depBtn);
    }

    const oppSig = opps.slice(0, aiCount).map(o => `${o.control}:${o.difficulty}:${o.style}`).join('|');
    const hSig = `${this.tab}|${spent}|${this.roster.length}|${this.matchCfg.mode}|${this.matchCfg.theme}|${this.matchCfg.mapSize}|${this.matchCfg.turnTime}|${aiCount}|${oppSig}`;
    if (hSig !== this.lastHeaderSig) {
      this.lastHeaderSig = hSig;
      const ctx = this.headerCtx;
      const W = this.headerCanvas.width;
      const H = this.headerCanvas.height;
      ctx.clearRect(0, 0, W, H);
      drawRoundedRect(ctx, 2, 2, W - 4, H - 4, 12);
      ctx.fillStyle = '#0d1b30';
      ctx.fill();
      ctx.strokeStyle = '#38b6ff';
      ctx.lineWidth = 3;
      ctx.stroke();

      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.font = '900 32px Inter, system-ui, sans-serif';
      ctx.fillStyle = '#ffffff';
      ctx.fillText('ROBOWAR // SETUP', 22, 36);

      ctx.font = '700 20px Inter, system-ui, sans-serif';
      ctx.fillStyle = '#92c7f9';
      const themeName = (MAP_THEMES[this.matchCfg.theme]?.name || this.matchCfg.theme).toUpperCase();
      const modeName = (MODES[this.matchCfg.mode]?.name || this.matchCfg.mode).toUpperCase();
      const opp1Ctrl = (opps[0]?.control || 'cpu').toUpperCase();
      const oppLabel = aiCount === 1 ? `1v1 ${opp1Ctrl}` : `${aiCount} OPPONENTS`;
      ctx.fillText(`${modeName} · ${themeName} · ${oppLabel}`, 22, 80);

      ctx.textAlign = 'right';
      ctx.font = '900 30px Inter, system-ui, sans-serif';
      ctx.fillStyle = rem >= 120 ? '#58f2ff' : '#ffd166';
      ctx.fillText(`${spent} / ${BUDGET} CR`, W - 22, 36);

      ctx.font = '800 22px Inter, system-ui, sans-serif';
      ctx.fillStyle = this.roster.length === MAX_ROBOTS ? '#ffd166' : '#73f5b2';
      ctx.fillText(`SQUAD: ${this.roster.length} / ${MAX_ROBOTS}`, W - 22, 80);
      this.headerTex.needsUpdate = true;
    }

    for (const pad of this.pads) {
      const cDef = CLASSES[pad.cls];
      const afford = this.canAdd(pad.cls);
      const pSig = `${pad.cls}|${afford}|${pad.hovered}`;
      if (pSig === pad.lastSig) continue;
      pad.lastSig = pSig;

      const { pCtx: ctx, plaqueCanvas: canvas, pTex } = pad;
      const W = canvas.width;
      const H = canvas.height;
      ctx.clearRect(0, 0, W, H);
      drawRoundedRect(ctx, 3, 3, W - 6, H - 6, 12);
      ctx.fillStyle = afford ? (pad.hovered ? '#1e3556' : '#0f1d33') : '#0c111b';
      ctx.fill();
      ctx.lineWidth = pad.hovered && afford ? 4 : 2.5;
      ctx.strokeStyle = afford ? (pad.hovered ? '#ffffff' : '#4fc3ff') : '#29374d';
      ctx.stroke();

      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = '900 26px Inter, system-ui, sans-serif';
      ctx.fillStyle = afford ? '#ffffff' : '#58677f';
      ctx.fillText(cDef.name.toUpperCase(), W / 2, 30);

      ctx.font = '800 22px Inter, system-ui, sans-serif';
      ctx.fillStyle = afford ? '#58f2ff' : '#ff6b6b';
      ctx.fillText(`${cDef.cost} CR`, W / 2, 62);

      ctx.font = '700 17px Inter, system-ui, sans-serif';
      ctx.fillStyle = afford ? '#a5c8eb' : '#46546a';
      ctx.fillText(`HP ${cDef.hp} · SPD ${cDef.speed}`, W / 2, 92);
      pTex.needsUpdate = true;
    }

    for (const slot of this.slots) {
      const sSig = `${slot.cls || ''}|${slot.hovered}`;
      if (sSig === slot.lastSig) continue;
      slot.lastSig = sSig;

      const { ctx, canvas, tex, cls, index, hovered } = slot;
      const W = canvas.width;
      const H = canvas.height;
      ctx.clearRect(0, 0, W, H);
      drawRoundedRect(ctx, 3, 3, W - 6, H - 6, 12);
      ctx.fillStyle = cls ? (hovered ? '#332028' : '#132847') : '#0b1424';
      ctx.fill();
      ctx.lineWidth = hovered ? 4 : 2.5;
      ctx.strokeStyle = cls ? (hovered ? '#ff7b7b' : '#4fc3ff') : '#243a5a';
      ctx.stroke();

      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      if (cls) {
        const name = (CLASSES[cls]?.name || cls).slice(0, 5).toUpperCase();
        ctx.font = '900 20px Inter, system-ui, sans-serif';
        ctx.fillStyle = hovered ? '#ff9e9e' : '#ffffff';
        ctx.fillText(hovered ? 'REMOVE' : `${index + 1}.${name}`, W / 2, H - 22);
      } else {
        ctx.font = '800 20px Inter, system-ui, sans-serif';
        ctx.fillStyle = '#47658d';
        ctx.fillText(`+${index + 1}`, W / 2, H / 2);
      }
      tex.needsUpdate = true;
    }
  }

  animate(dt, elapsed) {
    if (!this.root.visible) return;
    for (const btn of this.buttons) {
      if (!btn.visible) continue;
      if (btn.pressAnim > 0) btn.pressAnim = Math.max(0, btn.pressAnim - dt * 6.5);
      const lift = btn.hovered && !btn.disabled ? 0.0025 : 0;
      btn.capMesh.position.y = btn.depth * 0.65 - btn.pressAnim * 0.007 + lift;
    }
    if (this.tab === 'squad') {
      this.pads.forEach((pad, idx) => {
        pad.rig.root.rotation.y = elapsed * 0.9 + idx * 0.7;
        const s = this.canAdd(pad.cls) ? (pad.hovered ? 0.055 : 0.048) : 0.042;
        pad.rig.root.scale.setScalar(s);
      });
      this.slots.forEach((slot, idx) => {
        if (slot.rig) {
          slot.rig.root.rotation.y = elapsed * 0.7 + idx;
          poseRobot(slot.rig, dt, false, 0);
        }
      });
      if (this.dragState?.ghostRig) {
        this.dragState.ghostRig.root.rotation.y += dt * 2.5;
      }
    }
  }

  triggerPress(id) {
    const b = this.btnMap.get(id);
    if (b) b.pressAnim = 1;
  }

  beginDragAtPoint(worldPoint) {
    if (!this.root.visible || this.tab !== 'squad' || !worldPoint) return false;
    const local = this.root.worldToLocal(worldPoint.clone());
    if (local.y < -0.05 || local.y > 0.14) return false;

    for (const pad of this.pads) {
      if (Math.hypot(local.x - pad.x, local.z - pad.z) <= 0.058) {
        if (!this.canAdd(pad.cls)) return false;
        this._clearDragGhost();
        const ghostHolder = new THREE.Group();
        ghostHolder.position.set(local.x, Math.max(0.03, local.y), local.z);
        ghostHolder.rotation.x = -SETUP_TILT;
        this.root.add(ghostHolder);

        const ghostRig = createRobotModel(pad.cls, TEAM_COLORS[1].hex, { maxShadows: 0 });
        ghostRig.root.scale.setScalar(0.050);
        ghostHolder.add(ghostRig.root);
        this.dragState = {
          cls: pad.cls,
          startLocal: local.clone(),
          lastLocal: local.clone(),
          ghostHolder,
          ghostRig,
        };
        return true;
      }
    }
    return false;
  }

  updateDrag(worldPoint) {
    if (!this.dragState || !worldPoint) return;
    const local = this.root.worldToLocal(worldPoint.clone());
    this.dragState.lastLocal.copy(local);
    this.dragState.ghostHolder.position.set(local.x, Math.max(0.03, local.y), local.z);
    const overTray = local.z >= 0.08 && local.x >= -0.28 && local.x <= 0.10;
    this.trayBorder.material.color.setHex(overTray ? 0x28d17c : 0x2e7bff);
  }

  endDrag(worldPoint) {
    if (!this.dragState) return { handled: false, added: false };
    const local = worldPoint ? this.root.worldToLocal(worldPoint.clone()) : this.dragState.lastLocal;
    const dragDist = Math.hypot(local.x - this.dragState.startLocal.x, local.z - this.dragState.startLocal.z);
    const overTray = local.z >= 0.08 && local.x >= -0.28 && local.x <= 0.10;
    const cls = this.dragState.cls;
    this._clearDragGhost();
    this.trayBorder.material.color.setHex(0x2e7bff);

    if (dragDist < 0.04 || overTray) {
      const added = this.addClass(cls);
      return { handled: true, added, cls };
    }
    return { handled: true, added: false };
  }

  _clearDragGhost() {
    if (this.dragState?.ghostHolder) {
      this.root.remove(this.dragState.ghostHolder);
    }
    this.dragState = null;
  }

  hitTestPoint(worldPoint) {
    if (!this.root.visible || !worldPoint) return null;
    const local = this.root.worldToLocal(worldPoint.clone());
    if (local.y < -0.05 || local.y > 0.12) return null;

    for (const btn of this.buttons) {
      if (!btn.visible || btn.disabled) continue;
      const dx = Math.abs(local.x - btn.group.position.x);
      const dz = Math.abs(local.z - btn.group.position.z);
      if (dx <= btn.w * 0.56 && dz <= btn.h * 0.62) {
        return { kind: 'button', id: btn.id };
      }
    }

    if (this.tab === 'squad') {
      for (const slot of this.slots) {
        if (!slot.cls) continue;
        const dx = Math.abs(local.x - slot.x);
        const dz = Math.abs(local.z - slot.z);
        if (dx <= 0.032 && dz <= 0.048) {
          return { kind: 'slot', index: slot.index };
        }
      }
    }

    return null;
  }

  hitTestRay(raycaster) {
    if (!this.root.visible) return null;
    const targets = [];
    for (const btn of this.buttons) if (btn.visible && !btn.disabled) targets.push(btn.capMesh);
    if (this.tab === 'squad') {
      for (const pad of this.pads) targets.push(pad.disc);
      for (const slot of this.slots) if (slot.cls) targets.push(slot.tile);
    }

    const hits = raycaster.intersectObjects(targets, false);
    if (!hits.length) return null;
    const obj = hits[0].object;
    if (obj.userData.setupBtnId) return { kind: 'button', id: obj.userData.setupBtnId, distance: hits[0].distance, point: hits[0].point };
    if (obj.userData.setupPadCls) return { kind: 'pad', cls: obj.userData.setupPadCls, distance: hits[0].distance, point: hits[0].point };
    if (obj.userData.setupSlotIdx !== undefined) return { kind: 'slot', index: obj.userData.setupSlotIdx, distance: hits[0].distance, point: hits[0].point };
    return null;
  }
}
