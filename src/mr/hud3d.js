import * as THREE from 'three';
import { CLASSES, MODES, MAP_THEMES, WEAPONS } from '../core/config.js';
import { projectTimeline } from '../core/sim.js';

const ORDER_COLORS = {
  move: '#2ca9e8',
  fire: '#e85a3a',
  wait: '#2fd6d6',
  stance: '#9c6ae8',
  overwatch: '#f2b134',
};

const SHORT_CLS = {
  scout: 'SCT',
  gunner: 'GUN',
  sniper: 'SNP',
  grenadier: 'GRN',
  rocketeer: 'RKT',
};

export class TabletopHud3D {
  constructor(scene, arenaRoot, tableWidth = 1.04) {
    this.scene = scene;
    this.arenaRoot = arenaRoot;
    this.tableWidth = tableWidth;

    // 1. Keep a compact Front Table Rim Bar on arenaRoot for single-hand table nudging
    this.tableHandleGroup = new THREE.Group();
    this.arenaRoot.add(this.tableHandleGroup);

    this.tableHandleMat = new THREE.MeshStandardMaterial({
      color: 0x26c6da,
      emissive: 0x0d7a8c,
      emissiveIntensity: 0.9,
      roughness: 0.3,
      metalness: 0.4,
    });
    this.tableHandleBar = new THREE.Mesh(
      new THREE.CapsuleGeometry(0.011, 0.16, 8, 16),
      this.tableHandleMat
    );
    this.tableHandleBar.rotation.z = Math.PI / 2;
    this.tableHandleGroup.add(this.tableHandleBar);

    const rimLabel = this._makeTextStrip('↕ NUDGE TABLE', 512, 64, '#8ff2ff', 0.22, 0.028);
    rimLabel.rotation.x = -Math.PI / 2;
    rimLabel.position.set(0, 0.002, 0.025);
    this.tableHandleGroup.add(rimLabel);

    // 2. Detached Vertical Floating 3D Command Console (lives in world space!)
    this.group = new THREE.Group();
    this.scene.add(this.group);

    // Dark beveled 3D backing slab
    const back = new THREE.Mesh(
      new THREE.BoxGeometry(0.84, 0.43, 0.008),
      new THREE.MeshStandardMaterial({
        color: 0x08111b,
        roughness: 0.62,
        metalness: 0.28,
        transparent: true,
        opacity: 0.90,
      })
    );
    back.position.z = -0.005;
    this.group.add(back);

    const border = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(0.844, 0.434, 0.009)),
      new THREE.LineBasicMaterial({ color: 0x45e3ff, transparent: true, opacity: 0.85 })
    );
    border.position.z = -0.005;
    this.group.add(border);

    // Grabbable Menu Handle Bar below the vertical console
    this.menuHandleGroup = new THREE.Group();
    this.menuHandleGroup.position.set(0, -0.246, 0.012);
    this.group.add(this.menuHandleGroup);

    this.menuHandleMat = new THREE.MeshStandardMaterial({
      color: 0x35d6f0,
      emissive: 0x1389a3,
      emissiveIntensity: 0.95,
      roughness: 0.28,
      metalness: 0.4,
    });
    this.menuHandleBar = new THREE.Mesh(
      new THREE.CapsuleGeometry(0.014, 0.24, 8, 16),
      this.menuHandleMat
    );
    this.menuHandleBar.rotation.z = Math.PI / 2;
    this.menuHandleGroup.add(this.menuHandleBar);

    const menuHandleLbl = this._makeTextStrip('↕ GRAB TO MOVE MENU', 512, 64, '#9ff4ff', 0.26, 0.030);
    menuHandleLbl.position.set(0, -0.024, 0.004);
    this.menuHandleGroup.add(menuHandleLbl);

    // 3. Top Status & Segmented Timeline Plaque (vertical upright)
    this.statusCanvas = document.createElement('canvas');
    this.statusCanvas.width = 1280;
    this.statusCanvas.height = 240;
    this.statusCtx = this.statusCanvas.getContext('2d');
    this.statusTex = new THREE.CanvasTexture(this.statusCanvas);
    this.statusTex.colorSpace = THREE.SRGBColorSpace;
    this.statusTex.anisotropy = 4;

    this.statusMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(0.79, 0.148),
      new THREE.MeshBasicMaterial({ map: this.statusTex, transparent: true })
    );
    this.statusMesh.position.set(0, 0.132, 0.002);
    this.group.add(this.statusMesh);

    // 4. Button Rows (vertical XZ -> XY)
    this.buttons = new Map();
    this.squadRow = new THREE.Group();
    this.planRow = new THREE.Group();
    this.specialRow = new THREE.Group();
    this.execRow = new THREE.Group();
    this.utilRow = new THREE.Group();
    this.group.add(this.squadRow, this.planRow, this.specialRow, this.execRow, this.utilRow);

    this._buildButtons();
    this.setTableWidth(tableWidth);
    this.placeDefaultDesktop();
    this._lastStatusKey = '';
    this._hoveredId = null;
  }

  _makeTextStrip(text, cw, ch, color, pw = 0.24, ph = 0.03) {
    const c = document.createElement('canvas');
    c.width = cw;
    c.height = ch;
    const ctx = c.getContext('2d');
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = '700 28px -apple-system, BlinkMacSystemFont, sans-serif';
    ctx.fillStyle = color;
    ctx.fillText(text, cw / 2, ch / 2);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    return new THREE.Mesh(
      new THREE.PlaneGeometry(pw, ph),
      new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false })
    );
  }

  _createButton(id, label, w, h, parent, x, y, accent = '#52ebff') {
    const btnGroup = new THREE.Group();
    btnGroup.position.set(x, y, 0.008);
    parent.add(btnGroup);

    const sideMat = new THREE.MeshStandardMaterial({
      color: 0x162433,
      emissive: new THREE.Color(accent),
      emissiveIntensity: 0.20,
      roughness: 0.42,
      metalness: 0.35,
    });
    const capMesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, 0.015), sideMat);
    capMesh.userData.buttonId = id;
    btnGroup.add(capMesh);

    const canvas = document.createElement('canvas');
    canvas.width = Math.max(160, Math.round(w * 2000));
    canvas.height = Math.max(88, Math.round(h * 2000));
    const ctx = canvas.getContext('2d');
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;

    const mat = new THREE.MeshBasicMaterial({ map: tex, transparent: true });
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w * 0.96, h * 0.92), mat);
    mesh.position.z = 0.0082;
    mesh.userData.buttonId = id;
    btnGroup.add(mesh);

    const btn = {
      id,
      label,
      w,
      h,
      group: btnGroup,
      capMesh,
      sideMat,
      mesh,
      mat,
      canvas,
      ctx,
      tex,
      accent,
      active: false,
      disabled: false,
      hovered: false,
      pressT: 0,
      lastKey: '',
    };
    this.buttons.set(id, btn);
    this._redrawButton(btn);
    return btn;
  }

  triggerPress(buttonId) {
    const btn = this.buttons.get(buttonId);
    if (btn) btn.pressT = 0.15;
  }

  stepAnimations(dt) {
    for (const btn of this.buttons.values()) {
      if (btn.pressT > 0) btn.pressT = Math.max(0, btn.pressT - dt);
      const targetZ = btn.pressT > 0 ? 0.0025 : btn.hovered ? 0.0135 : btn.active ? 0.0105 : 0.008;
      btn.group.position.z += (targetZ - btn.group.position.z) * Math.min(1, dt * 22);
    }
  }

  _redrawButton(btn) {
    const key = `${btn.label}|${btn.accent}|${btn.active}|${btn.disabled}|${btn.hovered}`;
    if (btn.lastKey === key) return;
    btn.lastKey = key;

    const { ctx, canvas, label, accent, active, disabled, hovered } = btn;
    const cw = canvas.width;
    const ch = canvas.height;
    ctx.clearRect(0, 0, cw, ch);

    const bg = disabled
      ? 'rgba(14, 20, 28, 0.55)'
      : active
      ? 'rgba(20, 114, 146, 0.96)'
      : hovered
      ? 'rgba(28, 56, 80, 0.95)'
      : 'rgba(11, 22, 34, 0.92)';
    const border = disabled ? 'rgba(95, 120, 140, 0.45)' : active ? '#ffffff' : accent;

    ctx.fillStyle = bg;
    ctx.strokeStyle = border;
    ctx.lineWidth = active || hovered ? 8 : 5;
    ctx.beginPath();
    ctx.roundRect(5, 5, cw - 10, ch - 10, 16);
    ctx.fill();
    ctx.stroke();

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = disabled ? '#6c7e8c' : active ? '#ffffff' : '#e6f7ff';
    const fontSize = label.length > 13 ? 27 : label.length > 9 ? 31 : 36;
    ctx.font = `700 ${fontSize}px -apple-system, BlinkMacSystemFont, sans-serif`;
    ctx.fillText(label, cw / 2, ch / 2 + 1);

    if (btn.sideMat) {
      btn.sideMat.emissive.set(disabled ? '#22303c' : accent);
      btn.sideMat.emissiveIntensity = disabled ? 0.05 : active ? 0.68 : hovered ? 0.48 : 0.20;
      btn.sideMat.opacity = disabled ? 0.5 : 1.0;
      btn.sideMat.transparent = disabled;
    }

    btn.tex.needsUpdate = true;
  }

  _buildButtons() {
    // Squad Robot Selector Row (select_0 .. select_4)
    const squadSpecs = [];
    for (let i = 0; i < 5; i++) {
      squadSpecs.push([`select_${i}`, `${i + 1}`, 0.144, '#52ebff']);
    }
    this._layoutRow(this.squadRow, squadSpecs, 0.044, 0.012);
    this.squadRow.position.set(0, 0.032, 0);

    // Planning Orders Row
    const planSpecs = [
      ['move', 'MOVE', 0.086, '#52ebff'],
      ['fire', 'FIRE', 0.086, '#ff7355'],
      ['stance', 'CROUCH', 0.098, '#b68aff'],
      ['shield', 'SHIELD', 0.090, '#3cf0e0'],
      ['watch', 'WATCH', 0.088, '#ffd15c'],
      ['undo', 'UNDO', 0.078, '#9ab2c2'],
      ['clear', 'CLEAR', 0.082, '#9ab2c2'],
      ['execute', 'EXECUTE ▸', 0.132, '#4eff91'],
    ];
    this._layoutRow(this.planRow, planSpecs, 0.052, 0.008);
    this.planRow.position.set(0, -0.024, 0);

    // Execution / Review Row
    const execSpecs = [
      ['pause', 'PAUSE', 0.102, '#ffd15c'],
      ['step', '+0.2s', 0.084, '#9ab2c2'],
      ['spd05', '0.5×', 0.074, '#52ebff'],
      ['spd1', '1×', 0.070, '#52ebff'],
      ['spd2', '2×', 0.074, '#52ebff'],
      ['replay', 'REPLAY', 0.106, '#9ab2c2'],
      ['next', 'NEXT TURN ▸', 0.155, '#4eff91'],
    ];
    this._layoutRow(this.execRow, execSpecs, 0.052, 0.008);
    this.execRow.position.set(0, -0.024, 0);

    // Care-Package Specials Row
    const specSpecs = [
      ['airstrike', 'AIR STRIKE', 0.165, '#ff5b40'],
      ['robohound', 'ROBOHOUND', 0.175, '#4eff91'],
      ['electrobot', 'ELECTROBOT', 0.175, '#52ebff'],
    ];
    this._layoutRow(this.specialRow, specSpecs, 0.044, 0.012);
    this.specialRow.position.set(0, -0.082, 0);

    // Utility Row
    const utilSpecs = [
      ['theme', 'MAP: SUBURBS', 0.165, '#6ec5ff'],
      ['mode', 'MODE: SURVIVAL', 0.180, '#6ec5ff'],
      ['size_down', 'SIZE −', 0.078, '#9ab2c2'],
      ['size_up', 'SIZE +', 0.078, '#9ab2c2'],
      ['recenter', '⌖ TABLE', 0.108, '#ffd15c'],
      ['new_match', 'NEW MATCH', 0.130, '#ffb74d'],
    ];
    this._layoutRow(this.utilRow, utilSpecs, 0.042, 0.008);
    this.utilRow.position.set(0, -0.146, 0);
  }

  _layoutRow(parent, specs, height, gap) {
    const totalW = specs.reduce((s, x) => s + x[2], 0) + gap * (specs.length - 1);
    let cursor = -totalW / 2;
    for (const [id, label, w, accent] of specs) {
      const cx = cursor + w / 2;
      this._createButton(id, label, w, height, parent, cx, 0, accent);
      cursor += w + gap;
    }
  }

  setTableWidth(widthMeters) {
    this.tableWidth = widthMeters;
    const half = widthMeters * 0.5;
    this.tableHandleGroup.position.set(0, 0.012, half + 0.036);
  }

  placeDefaultDesktop() {
    this.group.position.set(0, 1.12, -0.62);
    this.group.lookAt(0, 1.48, 0.98);
  }

  placeDefaultInXR(headPos, forward) {
    const right = new THREE.Vector3(-forward.z, 0, forward.x).normalize();
    const pos = headPos
      .clone()
      .addScaledVector(forward, 0.66)
      .addScaledVector(right, 0.36);
    pos.y = THREE.MathUtils.clamp(headPos.y - 0.14, 0.72, 1.38);
    this.group.position.copy(pos);
    this.group.lookAt(headPos.x, headPos.y - 0.02, headPos.z);
  }

  setTableHandleHighlighted(on) {
    this.tableHandleMat.emissive.setHex(on ? 0xff9800 : 0x0d7a8c);
  }

  setMenuHandleHighlighted(on) {
    this.menuHandleMat.emissive.setHex(on ? 0xff9800 : 0x1389a3);
  }

  setHovered(buttonId) {
    if (this._hoveredId === buttonId) return;
    this._hoveredId = buttonId;
    for (const btn of this.buttons.values()) {
      btn.hovered = btn.id === buttonId;
      this._redrawButton(btn);
    }
  }

  _setBtn(id, opts) {
    const btn = this.buttons.get(id);
    if (!btn) return;
    if (opts.label !== undefined) btn.label = opts.label;
    if (opts.active !== undefined) btn.active = opts.active;
    if (opts.disabled !== undefined) btn.disabled = opts.disabled;
    if (opts.accent !== undefined) btn.accent = opts.accent;
    if (opts.visible !== undefined) btn.group.visible = opts.visible;
    this._redrawButton(btn);
  }

  updateState({
    phase,
    sim,
    viewerTeam,
    selectedId,
    tool,
    execPaused,
    execSpeed,
    pullTelemetry = null,
    hintText = '',
    perfText = '',
  }) {
    if (!sim) return;

    const isPlan = phase === 'plan';
    const isExec = phase === 'exec';
    const isReview = phase === 'review';

    this.squadRow.visible = isPlan;
    this.planRow.visible = isPlan;
    this.execRow.visible = isExec || isReview;

    // Update squad selector row
    const myBots = sim.robots.filter(u => u.team === viewerTeam && !u.autonomous);
    for (let i = 0; i < 5; i++) {
      const u = myBots[i];
      if (!u) {
        this._setBtn(`select_${i}`, { visible: false });
        continue;
      }
      const isSel = u.id === selectedId;
      const hpFrac = u.hp / Math.max(1, u.maxHp);
      const accent = !u.alive ? '#555555' : isSel ? '#ffe600' : hpFrac > 0.5 ? '#52ebff' : '#ff7355';
      this._setBtn(`select_${i}`, {
        visible: true,
        label: u.alive ? `${i + 1} ${SHORT_CLS[u.cls] || 'BOT'} ${u.hp}` : `${i + 1} OUT`,
        active: isSel,
        disabled: !u.alive,
        accent,
      });
    }

    const team = sim.teams[viewerTeam];
    const r = selectedId ? sim.entity(selectedId) : null;
    const tl = r ? projectTimeline(r, r.orders, sim.turnTime) : null;

    // Special Care Package row
    const hasAir = team && ((team.airStrikes || 0) > 0 || (team.pendingAirStrikes?.length || 0) > 0);
    const hasHound = team && (team.roboHounds || 0) > 0;
    const hasElectro = team && (team.electroBots || 0) > 0;
    this.specialRow.visible = isPlan && !!(hasAir || hasHound || hasElectro);
    this._setBtn('airstrike', {
      visible: !!hasAir,
      active: tool === 'airstrike',
      label: team?.airStrikes > 0 ? `AIR STRIKE (${team.airStrikes})` : `STRIKE ARMED`,
    });
    this._setBtn('robohound', {
      visible: !!hasHound,
      active: tool === 'robohound',
      label: `ROBOHOUND (${team?.roboHounds || 0})`,
    });
    this._setBtn('electrobot', {
      visible: !!hasElectro,
      active: tool === 'electrobot',
      label: `ELECTROBOT (${team?.electroBots || 0})`,
    });

    // Plan buttons
    const finalStance = tl?.final?.stance || r?.stance || 'stand';
    const remTime = tl ? Math.max(0, sim.turnTime - tl.total) : 0;
    this._setBtn('move', { active: tool === 'move', disabled: !r });
    this._setBtn('fire', { active: tool === 'fire', disabled: !r || remTime <= 0.05 });
    this._setBtn('stance', {
      label: finalStance === 'crouch' ? 'STAND' : 'CROUCH',
      active: false,
      disabled: !r || remTime <= 0.05,
    });
    this._setBtn('shield', { active: false, disabled: !r || remTime <= 0.05 });
    this._setBtn('watch', { active: tool === 'overwatch', disabled: !r || remTime <= 0.05 });
    this._setBtn('undo', { disabled: !r || !r.orders.length });
    this._setBtn('clear', { disabled: !r || !r.orders.length });
    this._setBtn('execute', { disabled: false, label: 'EXECUTE ▸' });

    // Exec/Review buttons
    this._setBtn('pause', { label: execPaused ? '▶ PLAY' : '⏸ PAUSE', disabled: !isExec, active: execPaused });
    this._setBtn('step', { disabled: !isExec || !execPaused });
    this._setBtn('spd05', { active: execSpeed === 0.5, disabled: !isExec });
    this._setBtn('spd1', { active: execSpeed === 1, disabled: !isExec });
    this._setBtn('spd2', { active: execSpeed === 2, disabled: !isExec });
    this._setBtn('replay', { disabled: !isReview });
    this._setBtn('next', {
      disabled: !isReview,
      label: sim.over ? 'NEW MATCH ▸' : 'NEXT TURN ▸',
    });

    // Utility strip labels
    const themeShort = { suburbs: 'SUBURBS', japan: 'SAKURA', oilrig: 'OIL RIG', office: 'OFFICE' }[sim.map.theme] || 'SUBURBS';
    const modeShort = { survival: 'SURVIVAL', storm: 'STORM', ctf: 'CTF', hostage: 'HOSTAGE', treasure: 'TREASURE' }[sim.mode] || 'SURVIVAL';
    this._setBtn('theme', { label: `MAP: ${themeShort}` });
    this._setBtn('mode', { label: `MODE: ${modeShort}` });

    // Build Status & Timeline Canvas
    const t0 = sim.teams[0], t1 = sim.teams[1];
    const alive0 = sim.robots.filter(u => u.team === 0 && u.alive && !u.autonomous).length;
    const alive1 = sim.robots.filter(u => u.team === 1 && u.alive && !u.autonomous).length;
    const modeName = MODES[sim.mode]?.name?.toUpperCase() || 'SURVIVAL';
    const themeName = MAP_THEMES[sim.map.theme]?.name?.toUpperCase() || '';

    const line1 = `TURN ${sim.turn}/${sim.turnLimit} · ${modeName} · ${themeName}  |  ${t0.name.toUpperCase()} ${alive0} (${t0.score}) vs ${t1.name.toUpperCase()} ${alive1} (${t1.score})`;

    let line2 = hintText;
    let accent = '#52ebff';
    if (pullTelemetry) {
      accent = pullTelemetry.invalid ? '#ff5555' : pullTelemetry.clamped ? '#ffb74d' : '#52ebff';
      line2 = pullTelemetry.invalid
        ? `${pullTelemetry.robotName}: BLOCKED DESTINATION`
        : pullTelemetry.clamped
        ? `${pullTelemetry.robotName}: CLAMPED AT ${pullTelemetry.rem.toFixed(1)}s MAX REACH (PULL ${pullTelemetry.dur.toFixed(1)}s)`
        : `${pullTelemetry.robotName}: MOVE ${pullTelemetry.dur.toFixed(1)}s / ${pullTelemetry.rem.toFixed(1)}s LEFT`;
    } else if (isExec) {
      accent = '#4eff91';
      const t = Math.min(sim.time, sim.turnTime);
      line2 = `EXECUTING SIMULTANEOUS TURN · ${t.toFixed(1)}s / ${sim.turnTime}.0s`;
    } else if (isReview) {
      accent = sim.over ? '#ffd15c' : '#4eff91';
      if (sim.over) {
        const w = sim.winner != null ? sim.teams[sim.winner] : null;
        line2 = w ? `MATCH OVER — ${w.name.toUpperCase()} WINS!` : 'MATCH OVER — STALEMATE';
      } else {
        line2 = `TURN ${sim.turn} COMPLETE — TAP REPLAY OR NEXT TURN`;
      }
    } else if (!line2 && r) {
      const w = WEAPONS[CLASSES[r.cls].weapon];
      line2 = `${r.name.toUpperCase()} (${CLASSES[r.cls].name}) · HP ${r.hp}/${r.maxHp} · ${w.name} · ${tl.total.toFixed(1)}s / ${sim.turnTime}s`;
    }

    const segKey = tl ? tl.segs.map(s => `${s.order.type}:${(s.end - s.start).toFixed(2)}`).join(',') : '';
    const execPct = isExec ? Math.min(1, sim.time / Math.max(0.1, sim.turnTime)).toFixed(2) : '';
    const statusKey = `${line1}|${line2}|${accent}|${segKey}|${execPct}|${perfText}`;
    if (statusKey === this._lastStatusKey) return;
    this._lastStatusKey = statusKey;

    const ctx = this.statusCtx;
    const cw = this.statusCanvas.width;
    const ch = this.statusCanvas.height;
    ctx.clearRect(0, 0, cw, ch);

    ctx.fillStyle = 'rgba(10, 18, 28, 0.92)';
    ctx.strokeStyle = accent;
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.roundRect(6, 6, cw - 12, ch - 12, 24);
    ctx.fill();
    ctx.stroke();

    ctx.textAlign = 'center';
    ctx.fillStyle = '#9cd7ec';
    ctx.font = '700 26px -apple-system, BlinkMacSystemFont, sans-serif';
    ctx.fillText(line1, cw / 2, 48);

    if (perfText) {
      ctx.textAlign = 'right';
      ctx.fillStyle = '#7cdba8';
      ctx.font = '700 21px -apple-system, BlinkMacSystemFont, sans-serif';
      ctx.fillText(perfText, cw - 28, 44);
      ctx.textAlign = 'center';
    }

    ctx.fillStyle = accent;
    ctx.font = '700 33px -apple-system, BlinkMacSystemFont, sans-serif';
    ctx.fillText(line2 || 'POINT FINGER-GUN + CLICK THUMB TO MOVE OR SELECT', cw / 2, 100);

    // Segmented timeline bar
    const bx = 48, by = 148, bw = cw - 96, bh = 54;
    ctx.fillStyle = 'rgba(255, 255, 255, 0.08)';
    ctx.beginPath();
    ctx.roundRect(bx, by, bw, bh, 12);
    ctx.fill();

    if (isExec || isReview) {
      const frac = isReview ? 1 : Math.min(1, sim.time / Math.max(0.1, sim.turnTime));
      ctx.fillStyle = '#4eff91';
      ctx.beginPath();
      ctx.roundRect(bx, by, Math.max(12, bw * frac), bh, 12);
      ctx.fill();
    } else if (tl && tl.segs.length > 0) {
      const span = Math.max(sim.turnTime, tl.total);
      let cx = bx;
      for (const s of tl.segs) {
        const sw = ((s.end - s.start) / span) * bw;
        if (sw < 3) continue;
        const lbl = { move: 'MOVE', fire: 'FIRE', wait: 'SHIELD', stance: s.order.stance === 'crouch' ? 'CROUCH' : 'STAND', overwatch: 'WATCH' }[s.order.type] || s.order.type.toUpperCase();
        ctx.fillStyle = ORDER_COLORS[s.order.type] || '#52ebff';
        ctx.fillRect(cx + 2, by + 4, Math.max(4, sw - 4), bh - 8);
        if (sw > 65) {
          ctx.fillStyle = '#071018';
          ctx.font = '800 24px -apple-system, BlinkMacSystemFont, sans-serif';
          ctx.fillText(lbl, cx + sw / 2, by + bh / 2 + 8);
        }
        cx += sw;
      }
      const limX = bx + (sim.turnTime / span) * bw;
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.moveTo(limX, by - 4);
      ctx.lineTo(limX, by + bh + 4);
      ctx.stroke();
    } else {
      ctx.fillStyle = '#7395a8';
      ctx.font = '600 24px -apple-system, BlinkMacSystemFont, sans-serif';
      ctx.fillText(`0.0s / ${sim.turnTime}.0s TURN CLOCK`, cw / 2, by + bh / 2 + 8);
    }

    this.statusTex.needsUpdate = true;
  }

  _collectVisibleButtonMeshes() {
    const meshes = [];
    for (const btn of this.buttons.values()) {
      if (!btn.group.visible || btn.disabled) continue;
      let p = btn.group.parent;
      let vis = true;
      while (p) {
        if (!p.visible) { vis = false; break; }
        p = p.parent;
      }
      if (vis) meshes.push(btn.capMesh);
    }
    return meshes;
  }

  hitTestRay(raycaster) {
    const meshes = this._collectVisibleButtonMeshes();
    if (!meshes.length) return null;
    const hits = raycaster.intersectObjects(meshes, false);
    if (hits.length > 0) {
      return { buttonId: hits[0].object.userData.buttonId, hit: hits[0] };
    }
    return null;
  }

  hitTestPoint(worldPoint) {
    for (const btn of this.buttons.values()) {
      if (!btn.group.visible || btn.disabled) continue;
      let p = btn.group.parent;
      let vis = true;
      while (p) {
        if (!p.visible) { vis = false; break; }
        p = p.parent;
      }
      if (!vis) continue;

      const local = btn.capMesh.worldToLocal(worldPoint.clone());
      if (
        Math.abs(local.x) <= btn.w * 0.56 &&
        Math.abs(local.y) <= btn.h * 0.60 &&
        local.z >= -0.015 &&
        local.z <= 0.045
      ) {
        return { buttonId: btn.id, mesh: btn.capMesh };
      }
    }
    return null;
  }
}
