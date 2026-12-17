import * as THREE from 'three';
import { createKeycap3D, paintKeycap } from './palmHud.js';

const _tmpLocal = new THREE.Vector3();
const _headPos = new THREE.Vector3();
const _forward = new THREE.Vector3();

/**
 * Floating 3D confirmation modal shown when pressing Execute:
 * "Ready to execute?" with clear YES / NO 3D raised keycaps.
 */
export class ExecuteConfirmDialog {
  constructor(scene) {
    this.root = new THREE.Group();
    this.root.visible = false;
    scene.add(this.root);

    this.isOpen = false;
    this.openedAt = 0;
    this.hoverId = null;

    const panelW = 0.270;
    const panelH = 0.138;

    const backPlate = new THREE.Mesh(
      new THREE.BoxGeometry(panelW, panelH, 0.008),
      new THREE.MeshLambertMaterial({
        color: 0x091221,
        transparent: true,
        opacity: 0.96,
      })
    );
    backPlate.position.set(0, 0, -0.002);
    this.root.add(backPlate);

    const border = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(panelW + 0.004, panelH + 0.004, 0.010)),
      new THREE.LineBasicMaterial({ color: 0x38d0ff, transparent: true, opacity: 0.85 })
    );
    border.position.copy(backPlate.position);
    this.root.add(border);

    this.headerCanvas = document.createElement('canvas');
    this.headerCanvas.width = 512;
    this.headerCanvas.height = 112;
    this.headerCtx = this.headerCanvas.getContext('2d');
    this.headerTex = new THREE.CanvasTexture(this.headerCanvas);
    this.headerTex.colorSpace = THREE.SRGBColorSpace;
    this.headerTex.anisotropy = 4;

    const headerMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(0.246, 0.054),
      new THREE.MeshBasicMaterial({ map: this.headerTex, transparent: true })
    );
    headerMesh.position.set(0, 0.032, 0.004);
    this.root.add(headerMesh);

    this.yesBtn = createKeycap3D({
      id: 'confirm_exec_yes',
      w: 0.108,
      h: 0.048,
      depth: 0.013,
      label: 'YES',
      sub: 'RUN TURN',
      accent: '#28d17c',
    });
    this.yesBtn.group.position.set(-0.062, -0.028, 0.004);
    this.root.add(this.yesBtn.group);

    this.noBtn = createKeycap3D({
      id: 'confirm_exec_no',
      w: 0.108,
      h: 0.048,
      depth: 0.013,
      label: 'NO',
      sub: 'KEEP PLANNING',
      accent: '#ef5350',
    });
    this.noBtn.group.position.set(0.062, -0.028, 0.004);
    this.root.add(this.noBtn.group);

    this.buttons = [this.yesBtn, this.noBtn];
  }

  _paintHeader(subtitle, warn) {
    const ctx = this.headerCtx;
    const W = this.headerCanvas.width;
    const H = this.headerCanvas.height;
    ctx.clearRect(0, 0, W, H);

    ctx.fillStyle = '#0e1d34';
    ctx.fillRect(0, 0, W, H);
    ctx.strokeStyle = warn ? '#f59e0b' : '#2f5485';
    ctx.lineWidth = 3;
    ctx.strokeRect(1.5, 1.5, W - 3, H - 3);

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = '900 36px Inter, system-ui, sans-serif';
    ctx.fillStyle = '#ffffff';
    ctx.fillText('Ready to execute?', W / 2, 38);

    ctx.font = '700 22px Inter, system-ui, sans-serif';
    ctx.fillStyle = warn ? '#ffd166' : '#73f5b2';
    ctx.fillText(subtitle || 'CONFIRM TURN ORDERS', W / 2, 82);

    this.headerTex.needsUpdate = true;
  }

  open(activeCam, isXrPresenting, subtitle = '', warn = false) {
    this._paintHeader(subtitle, warn);
    const cam = activeCam?.cameras?.[0] || activeCam;
    if (cam) {
      cam.getWorldPosition(_headPos);
      cam.getWorldDirection(_forward);
    } else {
      _headPos.set(0, 1.45, 0.9);
      _forward.set(0, 0, -1);
    }

    if (isXrPresenting) {
      _forward.y = 0;
      if (_forward.lengthSq() < 0.001) _forward.set(0, 0, -1);
      _forward.normalize();
      this.root.scale.setScalar(1.0);
      this.root.position.set(
        _headPos.x + _forward.x * 0.40,
        THREE.MathUtils.clamp(_headPos.y - 0.10, 0.65, 1.55),
        _headPos.z + _forward.z * 0.40
      );
      this.root.lookAt(_headPos.x, _headPos.y - 0.03, _headPos.z);
    } else {
      _forward.normalize();
      this.root.scale.setScalar(1.25);
      this.root.position.copy(_headPos).addScaledVector(_forward, 0.62);
      this.root.lookAt(_headPos);
    }

    this.isOpen = true;
    this.root.visible = true;
    this.openedAt = performance.now();
    this.setHoverId(null);
  }

  close() {
    this.isOpen = false;
    this.root.visible = false;
    this.setHoverId(null);
  }

  canAcceptInput() {
    return this.isOpen && (performance.now() - this.openedAt > 300);
  }

  triggerPress(id) {
    for (const btn of this.buttons) {
      if (btn.id === id) btn.pressAnim = 1;
    }
  }

  setHoverId(id) {
    if (this.hoverId === id) return;
    this.hoverId = id;
    for (const btn of this.buttons) {
      btn.hovered = btn.id === id;
      paintKeycap(btn);
    }
  }

  stepAnimations(dt) {
    if (!this.isOpen) return;
    for (const btn of this.buttons) {
      if (btn.pressAnim > 0) {
        btn.pressAnim = Math.max(0, btn.pressAnim - dt * 6.5);
      }
      const pressDepth = btn.pressAnim * 0.0075;
      const hoverLift = btn.hovered ? 0.0028 : 0;
      btn.capMesh.position.z = btn.depth * 0.65 - pressDepth + hoverLift;
    }
  }

  hitTestRay(raycaster) {
    if (!this.isOpen) return null;
    const hits = raycaster.intersectObjects([this.yesBtn.capMesh, this.noBtn.capMesh], false);
    if (!hits.length) return null;
    const hit = hits[0];
    return { id: hit.object.userData.hudBtnId, distance: hit.distance, point: hit.point };
  }

  hitTestPoint(worldPoint) {
    if (!this.isOpen || !worldPoint) return null;
    this.root.updateMatrixWorld(true);
    let best = null;
    let bestD = Infinity;
    for (const btn of this.buttons) {
      _tmpLocal.copy(worldPoint);
      btn.group.worldToLocal(_tmpLocal);
      if (Math.abs(_tmpLocal.z) > 0.062) continue;
      const dx = Math.abs(_tmpLocal.x);
      const dy = Math.abs(_tmpLocal.y);
      if (dx <= btn.w * 0.60 && dy <= btn.h * 0.72) {
        const d = dx + dy * 1.3 + Math.abs(_tmpLocal.z) * 0.5;
        if (d < bestD) {
          bestD = d;
          best = btn.id;
        }
      }
    }
    return best;
  }

  checkFingerPush(hands) {
    if (!this.isOpen || !hands?.length) return null;
    this.root.updateMatrixWorld(true);
    for (const h of hands) {
      const idxTip = h?.joints?.['index-finger-tip'];
      if (!idxTip || !idxTip.visible) continue;
      for (const btn of this.buttons) {
        _tmpLocal.copy(idxTip.position);
        btn.group.worldToLocal(_tmpLocal);
        const nearBtn =
          Math.abs(_tmpLocal.x) <= btn.w * 0.72 &&
          Math.abs(_tmpLocal.y) <= btn.h * 0.85 &&
          _tmpLocal.z >= -0.03 &&
          _tmpLocal.z <= 0.075;
        if (nearBtn && this.hoverId !== btn.id) {
          this.setHoverId(btn.id);
        }
        const pushed =
          this.canAcceptInput() &&
          Math.abs(_tmpLocal.x) <= btn.w * 0.60 &&
          Math.abs(_tmpLocal.y) <= btn.h * 0.75 &&
          _tmpLocal.z >= -0.025 &&
          _tmpLocal.z <= 0.044;
        if (pushed) return btn.id;
      }
    }
    return null;
  }
}
