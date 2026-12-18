import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

import {
  TICK, CLASSES, TEAM_COLORS, ROBOT_NAMES, AIRSTRIKE_RADIUS,
} from './core/config.js';
import { generateMap } from './core/map.js';
import { Sim, projectTimeline, splitMovePathByTime, orderDuration } from './core/sim.js';
import { AIController } from './core/ai.js';
import { World, preloadPropModels } from './core/world.js';
import { Audio, MusicPlayer } from './core/effects.js';
import { preloadRobotModels } from './core/models.js';

import { HandlePlanner } from './mr/handlePlanner.js';
import { SetupMenu } from './mr/setupMenu.js';
import { PalmHud } from './mr/palmHud.js';
import { NetplayManager } from './mr/netplay.js';
import { ExecuteConfirmDialog } from './mr/confirmDialog.js';

// ============================================================================
// Renderer, Scene, Environment & Desktop Orbit Camera
// ============================================================================
const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.25));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.xr.enabled = true;
renderer.xr.setReferenceSpaceType('local-floor');
renderer.shadowMap.enabled = false;
renderer.toneMapping = THREE.NoToneMapping;
renderer.outputColorSpace = THREE.SRGBColorSpace;
document.body.appendChild(renderer.domElement);

const scene = new THREE.Scene();

const hemiLight = new THREE.HemisphereLight(0xcfe8ff, 0x52463a, 1.15);
scene.add(hemiLight);

const camera = new THREE.PerspectiveCamera(48, window.innerWidth / window.innerHeight, 0.02, 40);
camera.position.set(0, 1.52, 0.98);

const controls = new OrbitControls(camera, renderer.domElement);
controls.target.set(0, 0.78, 0.06);
controls.enableDamping = true;
controls.dampingFactor = 0.14;
controls.minDistance = 0.35;
controls.maxDistance = 3.2;
controls.mouseButtons = {
  LEFT: null, // reserved for handles, HUD buttons, and map targeting
  MIDDLE: THREE.MOUSE.DOLLY,
  RIGHT: THREE.MOUSE.ROTATE,
};
controls.update();

// Desktop-only physical table visual (hidden automatically during Quest 3S passthrough)
const desktopTable = new THREE.Mesh(
  new THREE.BoxGeometry(1.75, 0.04, 1.45),
  new THREE.MeshLambertMaterial({ color: 0x86613e })
);
desktopTable.position.set(0, 0.74, 0.10);
desktopTable.receiveShadow = true;
scene.add(desktopTable);

// ============================================================================
// Table-Local Root & Core Subsystems
// ============================================================================
const arenaRoot = new THREE.Group();
arenaRoot.position.set(0, 0.76, 0);
scene.add(arenaRoot);

const audio = new Audio();
const music = new MusicPlayer();
let tableWidth = 1.04;

const world = new World(renderer.domElement, audio, {
  mrMode: true,
  renderer,
  scene,
  camera,
  arenaRoot,
  hemiLight,
  tableWidth,
});

const planner = new HandlePlanner(arenaRoot, world);
const palmHud = new PalmHud(scene);
const confirmDialog = new ExecuteConfirmDialog(scene);

// Unlock audio on first gesture
let audioUnlocked = false;
function unlockAudio() {
  audio.init();
  if (!audioUnlocked) {
    audioUnlocked = true;
    music.play(matchCfg.theme);
  }
}
window.addEventListener('pointerdown', unlockAudio);
window.addEventListener('keydown', unlockAudio);

// ============================================================================
// RoboWar Match State & Lifecycle
// ============================================================================
const THEME_CYCLE = ['suburbs', 'japan', 'oilrig', 'office'];
const MODE_CYCLE = ['survival', 'storm', 'ctf', 'hostage', 'treasure'];
const DIFF_CYCLE = ['easy', 'normal', 'hard'];
const CTRL_CYCLE = ['cpu', 'human'];
const STYLE_CYCLE = ['balanced', 'rush', 'sniper', 'siege', 'random'];

const STYLE_ROSTERS = {
  balanced: ['scout', 'gunner', 'sniper', 'grenadier', 'scout'],
  rush: ['scout', 'scout', 'scout', 'gunner', 'gunner', 'scout'],
  sniper: ['sniper', 'sniper', 'sniper', 'scout', 'scout'],
  siege: ['rocketeer', 'grenadier', 'grenadier', 'gunner'],
};

const matchCfg = {
  theme: 'suburbs',
  mode: 'survival',
  mapSize: 'standard',
  turnTime: 6,
  turnLimit: 25,
  capLimit: 2,
  friendlyFire: true,
  carePackages: 'random',
  difficulty: 'normal',
  aiCount: 1,
  opponents: [
    { colorIdx: 0, control: 'cpu', difficulty: 'normal', style: 'balanced' },
    { colorIdx: 2, control: 'cpu', difficulty: 'normal', style: 'rush' },
    { colorIdx: 3, control: 'cpu', difficulty: 'hard', style: 'siege' },
  ],
  seed: Math.floor(Math.random() * 1e6),
};

function updateDesktopTableVisibility() {
  desktopTable.visible = !renderer.xr.isPresenting;
}
updateDesktopTableVisibility();

let viewerTeam = 0;
let sim = null;
let aiControllers = [];
let phase = 'setup'; // 'setup' | 'handoff' | 'plan' | 'exec' | 'review'
let selectedId = null;
let tool = 'move';
let execSpeed = 1;
let execPaused = false;
let execAcc = 0;
let preExecSnap = null;
let prePlanSnap = null;
let isReplay = false;
let hintText = '';
let pullTelemetry = null;
let planSyncDirty = true;

let netLocalTeam = 0;
let netWaitProgress = '';
let localTurnDeploys = [];
const netPendingTurns = new Map();
const netReadyNext = new Map();

const setupMenu = new SetupMenu(arenaRoot, matchCfg);

function getAliveNetTeams() {
  if (!sim) return [];
  const res = [];
  for (let i = 0; i < sim.teams.length; i++) {
    if (!sim.teams[i].eliminated) res.push(i);
  }
  return res;
}

function syncGuestSquadIfNeeded() {
  if (netplay.isConnected() && netplay.role === 'guest') {
    netplay.send({ type: 'guest_squad', roster: [...setupMenu.roster] });
  }
}

function checkHostTurnReady(turn) {
  if (!sim || netplay.role !== 'host') return;
  const pkt = netPendingTurns.get(turn);
  if (!pkt) return;
  const needed = getAliveNetTeams();
  const readyCount = needed.filter(t => Boolean(pkt[t])).length;
  netWaitProgress = `${readyCount}/${needed.length} READY`;

  if (readyCount >= needed.length) {
    const packets = needed.map(t => pkt[t]);
    netPendingTurns.delete(turn);
    netplay.send({ type: 'turn_bundle', turn, packets });
    launchNetTurnBundle(packets);
  } else {
    netplay.send({ type: 'turn_progress', turn, readyCount, neededCount: needed.length });
    if (phase === 'waiting') {
      hintText = `WAITING FOR PLAYERS (${readyCount}/${needed.length} READY)...`;
      updateArenaBanner();
    } else if (phase === 'plan') {
      hintText = `${readyCount}/${needed.length} PLAYERS READY`;
    }
  }
}

function checkHostNextTurnReady(turn) {
  if (!sim || netplay.role !== 'host') return;
  const readySet = netReadyNext.get(turn);
  if (!readySet) return;
  const needed = getAliveNetTeams();
  const readyCount = needed.filter(t => readySet.has(t)).length;
  if (readyCount >= needed.length) {
    netReadyNext.delete(turn);
    netplay.send({ type: 'start_next_turn', turn });
    beginPlanning();
  } else {
    netWaitProgress = `${readyCount}/${needed.length} READY`;
    if (phase === 'waiting_next') {
      hintText = `WAITING FOR PLAYERS (${readyCount}/${needed.length} NEXT)...`;
      updateArenaBanner();
    } else if (phase === 'review') {
      hintText = `${readyCount}/${needed.length} PLAYERS READY FOR NEXT TURN`;
    }
  }
}

function handleNetMessage(msg) {
  if (!msg || typeof msg !== 'object') return;
  switch (msg.type) {
    case 'guest_squad':
    case 'lobby_update':
    case 'welcome':
      setupMenu.setNetState(netplay.getSnapshot());
      break;
    case 'match_start':
      if (netplay.role === 'guest') {
        initNetMatchFromPayload(msg);
      }
      break;
    case 'turn_orders': {
      if (!sim || netplay.role !== 'host' || typeof msg.turn !== 'number') break;
      const pkt = netPendingTurns.get(msg.turn) || {};
      pkt[msg.team] = msg;
      netPendingTurns.set(msg.turn, pkt);
      if (msg.turn === sim.turn) {
        checkHostTurnReady(msg.turn);
      }
      break;
    }
    case 'turn_progress':
      if (sim && msg.turn === sim.turn) {
        netWaitProgress = `${msg.readyCount}/${msg.neededCount} READY`;
        if (phase === 'waiting') {
          hintText = `WAITING FOR PLAYERS (${netWaitProgress})...`;
          updateArenaBanner();
        } else if (phase === 'plan') {
          hintText = `PLAYER ORDERS LOCKED (${netWaitProgress})`;
        }
      }
      break;
    case 'turn_bundle':
      if (netplay.role === 'guest' && sim && msg.turn === sim.turn && Array.isArray(msg.packets)) {
        launchNetTurnBundle(msg.packets);
      }
      break;
    case 'next_turn': {
      if (!sim || netplay.role !== 'host' || typeof msg.turn !== 'number') break;
      const ready = netReadyNext.get(msg.turn) || new Set();
      ready.add(msg.team);
      netReadyNext.set(msg.turn, ready);
      if (msg.turn === sim.turn) {
        checkHostNextTurnReady(msg.turn);
      }
      break;
    }
    case 'start_next_turn':
      if (netplay.role === 'guest' && sim && msg.turn === sim.turn) {
        netReadyNext.delete(msg.turn);
        beginPlanning();
      }
      break;
    case 'rematch_request':
      if (netplay.isConnected() && netplay.role === 'host' && sim?.over) {
        startNewNetMatch(true);
      } else {
        hintText = 'A PLAYER WANTS A REMATCH';
      }
      break;
    case 'return_setup':
      openSetupMenu(true);
      break;
    case 'peer_disconnected':
      hintText = msg.team != null ? `P${msg.team + 1} DISCONNECTED` : 'OPPONENT DISCONNECTED';
      if (phase === 'waiting') {
        if (netplay.role === 'host' && netplay.isConnected() && sim) {
          const teamIdx = sim.teams.findIndex((t, idx) => idx === msg.team);
          if (teamIdx >= 0) sim.teams[teamIdx].eliminated = true;
          checkHostTurnReady(sim.turn);
        } else {
          openSetupMenu(true);
        }
      } else if (phase === 'waiting_next') {
        if (netplay.role === 'host' && netplay.isConnected() && sim) {
          checkHostNextTurnReady(sim.turn);
        } else {
          openSetupMenu(true);
        }
      } else if (!netplay.isConnected() && phase !== 'setup') {
        openSetupMenu(true);
      } else {
        updateArenaBanner();
      }
      break;
  }
}

const netplay = new NetplayManager({
  onStateChange: (ns) => {
    setupMenu.setNetState(ns);
    if (ns.connected && ns.role === 'guest') {
      syncGuestSquadIfNeeded();
    }
  },
  onMessage: handleNetMessage,
});
setupMenu.setNetState(netplay.getSnapshot());

// Floating 3D Match-Over Result Banner (shown above arena when sim.over is true)
const matchOverGroup = new THREE.Group();
matchOverGroup.visible = false;
matchOverGroup.position.set(0, 0.28, 0);
arenaRoot.add(matchOverGroup);

const moCanvas = document.createElement('canvas');
moCanvas.width = 768;
moCanvas.height = 240;
const moCtx = moCanvas.getContext('2d');
const moTex = new THREE.CanvasTexture(moCanvas);
moTex.colorSpace = THREE.SRGBColorSpace;
const moPlane = new THREE.Mesh(
  new THREE.PlaneGeometry(0.56, 0.175),
  new THREE.MeshBasicMaterial({ map: moTex, transparent: true, side: THREE.DoubleSide })
);
matchOverGroup.add(moPlane);
const moFrame = new THREE.LineSegments(
  new THREE.EdgesGeometry(new THREE.BoxGeometry(0.57, 0.185, 0.008)),
  new THREE.LineBasicMaterial({ color: 0xffd54f })
);
matchOverGroup.add(moFrame);

function updateArenaBanner() {
  if (!sim) {
    matchOverGroup.visible = false;
    return;
  }
  if (phase === 'handoff' || phase === 'waiting' || phase === 'waiting_next') {
    matchOverGroup.visible = true;
    const isWaitOrders = phase === 'waiting';
    const isWaitNext = phase === 'waiting_next';
    const t = sim.teams[viewerTeam];
    const accent = isWaitOrders || isWaitNext ? '#35d0ff' : (t?.css || '#58d5ff');
    moFrame.material.color.set(accent);

    moCtx.clearRect(0, 0, 768, 240);
    moCtx.fillStyle = 'rgba(8, 16, 30, 0.94)';
    moCtx.fillRect(0, 0, 768, 240);
    moCtx.strokeStyle = accent;
    moCtx.lineWidth = 6;
    moCtx.strokeRect(4, 4, 760, 232);

    moCtx.textAlign = 'center';
    moCtx.textBaseline = 'middle';
    moCtx.font = '900 48px Inter, system-ui, sans-serif';
    moCtx.fillStyle = accent;
    const headline = isWaitOrders
      ? 'ORDERS LOCKED'
      : isWaitNext
        ? 'READY FOR NEXT TURN'
        : `PASS HEADSET TO ${t?.name?.toUpperCase() || 'PLAYER'}`;
    moCtx.fillText(headline, 384, 72);

    moCtx.font = '800 30px Inter, system-ui, sans-serif';
    moCtx.fillStyle = '#e8f4ff';
    const progSuffix = netWaitProgress ? ` (${netWaitProgress})` : '';
    const subline = isWaitOrders
      ? (sim.teams[viewerTeam]?.eliminated
        ? `ELIMINATED · SPECTATING TURN ${sim.turn}`
        : `TURN ${sim.turn} · WAITING FOR PLAYERS${progSuffix}`)
      : isWaitNext
        ? `WAITING FOR PLAYERS TO PRESS NEXT${progSuffix}`
        : `TURN ${sim.turn} · PREVIOUS ORDERS HIDDEN`;
    moCtx.fillText(subline, 384, 142);

    moCtx.font = '700 24px Inter, system-ui, sans-serif';
    moCtx.fillStyle = '#73f5b2';
    const footline = isWaitOrders || isWaitNext
      ? `ROOM ${netplay.roomCode || 'WIFI'} · ALL HEADSETS SYNC AUTOMATICALLY`
      : 'OPEN PALM MENU & TAP START TURN ▸';
    moCtx.fillText(footline, 384, 198);
    moTex.needsUpdate = true;
    return;
  }

  if (!sim.over || phase !== 'review') {
    matchOverGroup.visible = false;
    return;
  }
  matchOverGroup.visible = true;
  const humanAliveWin = sim.winner != null && sim.teams[sim.winner]?.control === 'human';
  const multiHuman = sim.teams.filter(t => t.control === 'human').length > 1;
  const winName = sim.winner != null ? (sim.teams[sim.winner]?.name?.toUpperCase() || 'CPU') : '';
  const draw = sim.winner === null;
  const title = draw
    ? 'MATCH DRAW'
    : (multiHuman ? `${winName} WINS!` : (humanAliveWin ? 'VICTORY!' : (sim.teams.length > 2 ? `${winName} WINS!` : 'DEFEAT')));
  const accent = draw ? '#ffd54f' : (sim.teams[sim.winner]?.css || (humanAliveWin ? '#28d17c' : '#ff5252'));
  moFrame.material.color.set(accent);

  moCtx.clearRect(0, 0, 768, 240);
  moCtx.fillStyle = 'rgba(8, 16, 30, 0.94)';
  moCtx.fillRect(0, 0, 768, 240);
  moCtx.strokeStyle = accent;
  moCtx.lineWidth = 6;
  moCtx.strokeRect(4, 4, 760, 232);

  moCtx.textAlign = 'center';
  moCtx.textBaseline = 'middle';
  moCtx.font = '900 64px Inter, system-ui, sans-serif';
  moCtx.fillStyle = accent;
  moCtx.fillText(title, 384, 72);

  const u0 = sim.teams[viewerTeam];
  const aliveEnemy = sim.teams.filter((_, idx) => idx !== viewerTeam).reduce((s, t) => s + t.aliveCount, 0);
  moCtx.font = '800 30px Inter, system-ui, sans-serif';
  moCtx.fillStyle = '#e8f4ff';
  moCtx.fillText(`${u0.name.toUpperCase()} ${u0.aliveCount} (${u0.kills} KO)  ·  FOES ${aliveEnemy}  ·  TURN ${sim.turn}`, 384, 144);

  moCtx.font = '700 24px Inter, system-ui, sans-serif';
  moCtx.fillStyle = '#8ad8ff';
  moCtx.fillText('OPEN PALM MENU FOR REMATCH OR SETUP', 384, 198);
  moTex.needsUpdate = true;
}

function makeOpponentRoster(style, prefixIdx) {
  let classes = STYLE_ROSTERS[style];
  if (!classes) {
    // Random valid squad within 1000 credits (max 6 units)
    const pool = ['scout', 'gunner', 'sniper', 'grenadier', 'rocketeer'];
    let budget = 1000;
    classes = [];
    while (classes.length < 6) {
      const affordable = pool.filter(c => CLASSES[c].cost <= budget);
      if (!affordable.length) break;
      const pick = affordable[Math.floor(Math.random() * affordable.length)];
      classes.push(pick);
      budget -= CLASSES[pick].cost;
    }
  }
  return classes.map((cls, i) => ({
    cls,
    name: ROBOT_NAMES[(prefixIdx * 7 + i) % ROBOT_NAMES.length],
  }));
}

function openSetupMenu(fromRemote = false) {
  confirmDialog.close();
  if (!fromRemote && netplay.isConnected()) {
    netplay.send({ type: 'return_setup' });
  }
  planner.cancelAimPull();
  planner.cancelPull();
  planner.setVisible(false);
  world.clearCombatFX();
  world.clearTargeting();
  world.drawPreview(null);
  world.setHoverTile(null);
  world.worldRoot.visible = false;
  phase = 'setup';
  hintText = '';
  pullTelemetry = null;
  matchOverGroup.visible = false;
  setupMenu.setTableWidth(tableWidth);
  setupMenu.setVisible(true);
  if (renderer.xr.isPresenting) {
    placeArenaInFrontOfUser(renderer.xr.getCamera());
  }
}

function startNewMatch(reseed = true, customClasses = null) {
  confirmDialog.close();
  const wasSetup = phase === 'setup';
  if (reseed) matchCfg.seed = Math.floor(Math.random() * 1e6);
  const chosen = (customClasses && customClasses.length) ? customClasses : setupMenu.roster;
  const playerRoster = chosen.map((cls, i) => ({
    cls,
    name: ROBOT_NAMES[i % ROBOT_NAMES.length],
  }));
  const teams = [
    {
      name: TEAM_COLORS[1].name, // Cobalt Blue for player
      color: TEAM_COLORS[1].hex,
      css: TEAM_COLORS[1].css,
      control: 'human',
      difficulty: 'normal',
      robots: playerRoster,
    },
  ];
  const aiN = THREE.MathUtils.clamp(matchCfg.aiCount || 1, 1, 3);
  for (let i = 0; i < aiN; i++) {
    const opp = matchCfg.opponents[i] || { colorIdx: i === 0 ? 0 : i + 1, control: 'cpu', difficulty: 'normal', style: 'balanced' };
    const tc = TEAM_COLORS[opp.colorIdx] || TEAM_COLORS[0];
    const ctrl = opp.control || 'cpu';
    const isHuman = ctrl === 'human';
    teams.push({
      name: tc.name,
      color: tc.hex,
      css: tc.css,
      control: isHuman ? 'human' : 'ai',
      botType: ctrl,
      difficulty: ctrl === 'ai' ? 'hard' : (opp.difficulty || 'normal'),
      robots: makeOpponentRoster(opp.style, i + 2),
    });
  }

  setupMenu.setVisible(false);
  world.worldRoot.visible = true;
  updateDesktopTableVisibility();

  const map = generateMap(matchCfg.seed, teams.length, matchCfg.mode, matchCfg.theme, matchCfg.mapSize);
  sim = new Sim({
    map,
    mode: matchCfg.mode,
    turnTime: matchCfg.turnTime,
    turnLimit: matchCfg.turnLimit,
    capLimit: matchCfg.capLimit,
    friendlyFire: matchCfg.friendlyFire,
    carePackages: matchCfg.carePackages,
    seed: matchCfg.seed,
    teams,
  });
  aiControllers = [];
  for (let i = 1; i < teams.length; i++) {
    if (teams[i].control === 'ai') {
      aiControllers.push(new AIController(i, teams[i].difficulty));
    }
  }
  preExecSnap = null;
  isReplay = false;
  execPaused = false;
  world.buildArena(sim);
  if (audioUnlocked) music.play(matchCfg.theme);
  beginPlanning();
  if (wasSetup && renderer.xr.isPresenting) {
    placeArenaInFrontOfUser(renderer.xr.getCamera());
  }
}

function startNewNetMatch(reseed = true) {
  if (!netplay.isConnected() || netplay.role !== 'host') return;
  if (reseed) matchCfg.seed = Math.floor(Math.random() * 1e6);
  const ns = netplay.getSnapshot();
  const slots = (ns.connectedTeams && ns.connectedTeams.length >= 2) ? ns.connectedTeams : [0, 1];
  const colorCycle = [1, 0, 2, 3];
  const defaultRoster = ['scout', 'gunner', 'sniper', 'grenadier', 'scout'];
  const slotToMatchTeam = {};
  const netTeams = slots.map((slot, matchIdx) => {
    slotToMatchTeam[slot] = matchIdx;
    const roster = slot === 0
      ? [...setupMenu.roster]
      : [...(ns.guestRosters?.[slot] || defaultRoster)];
    return {
      slot,
      colorIdx: colorCycle[matchIdx % colorCycle.length],
      roster,
    };
  });

  const payload = {
    type: 'match_start',
    matchCfg: {
      theme: matchCfg.theme,
      mode: matchCfg.mode,
      mapSize: matchCfg.mapSize,
      turnTime: matchCfg.turnTime,
      turnLimit: matchCfg.turnLimit,
      capLimit: matchCfg.capLimit,
      friendlyFire: matchCfg.friendlyFire,
      carePackages: matchCfg.carePackages,
      seed: matchCfg.seed,
    },
    netTeams,
    slotToMatchTeam,
  };
  netplay.send(payload);
  initNetMatchFromPayload(payload);
}

function initNetMatchFromPayload(payload) {
  confirmDialog.close();
  const wasSetup = phase === 'setup';
  Object.assign(matchCfg, payload.matchCfg || {});
  updateDesktopTableVisibility();
  const toRoster = (list, teamNum) => list.map((cls, i) => ({
    cls,
    name: ROBOT_NAMES[((teamNum * 7) + i) % ROBOT_NAMES.length],
  }));

  netLocalTeam = payload.slotToMatchTeam?.[netplay.localTeam] ?? netplay.localTeam ?? 0;
  const specs = payload.netTeams || [];
  const teams = specs.map((spec, idx) => {
    const tc = TEAM_COLORS[spec.colorIdx] || TEAM_COLORS[idx % TEAM_COLORS.length];
    return {
      name: `${tc.name} (P${idx + 1})`,
      color: tc.hex,
      css: tc.css,
      control: 'human',
      difficulty: 'normal',
      robots: toRoster(spec.roster || ['scout', 'gunner', 'sniper', 'grenadier', 'scout'], idx * 2),
    };
  });

  setupMenu.setVisible(false);
  world.worldRoot.visible = true;

  const map = generateMap(matchCfg.seed, teams.length, matchCfg.mode, matchCfg.theme, matchCfg.mapSize);
  sim = new Sim({
    map,
    mode: matchCfg.mode,
    turnTime: matchCfg.turnTime,
    turnLimit: matchCfg.turnLimit,
    capLimit: matchCfg.capLimit,
    friendlyFire: matchCfg.friendlyFire,
    carePackages: matchCfg.carePackages,
    seed: matchCfg.seed,
    teams,
  });
  aiControllers = [];
  preExecSnap = null;
  prePlanSnap = null;
  netWaitProgress = '';
  localTurnDeploys = [];
  netPendingTurns.clear();
  netReadyNext.clear();
  isReplay = false;
  execPaused = false;
  world.buildArena(sim);
  if (audioUnlocked) music.play(matchCfg.theme);
  beginPlanning();
  if (wasSetup && renderer.xr.isPresenting) {
    placeArenaInFrontOfUser(renderer.xr.getCamera());
  }
}

function enterPlanningForTeam(teamIdx) {
  viewerTeam = teamIdx;
  planSyncDirty = true;
  matchOverGroup.visible = false;
  world.clearCombatFX();
  phase = 'plan';
  tool = 'move';
  hintText = '';
  pullTelemetry = null;

  world.setPlanningVisuals(true);
  world.updateStormVisuals(true);
  world.visibleSet = sim.teamVision(viewerTeam);
  planner.setVisible(true);

  const mine = sim.robots.filter(r => r.team === viewerTeam && r.alive && !r.autonomous);
  selectedId = mine[0]?.id ?? null;
  refreshPlan();
}

function beginPlanning() {
  confirmDialog.close();
  for (const r of sim.robots) r.orders = [];
  localTurnDeploys = [];
  netWaitProgress = '';
  netReadyNext.delete(sim.turn);
  prePlanSnap = sim.snapshot();

  if (netplay.isConnected()) {
    const myTeam = netLocalTeam;
    netPendingTurns.delete(sim.turn);
    if (sim.teams[myTeam]?.eliminated) {
      viewerTeam = myTeam;
      phase = 'waiting';
      selectedId = null;
      planner.cancelAimPull();
      planner.cancelPull();
      planner.setVisible(false);
      world.setPlanningVisuals(false);
      world.setSelected(null);
      world.visibleSet = null;
      hintText = 'TEAM ELIMINATED · SPECTATING REMAINING PLAYERS';
      planSyncDirty = true;
      updateArenaBanner();
      return;
    }
    enterPlanningForTeam(myTeam);
    return;
  }

  const firstHuman = sim.teams.findIndex(t => t.control === 'human' && !t.eliminated);
  if (firstHuman === -1) {
    viewerTeam = 0;
    runAIAndExecute();
    return;
  }
  enterPlanningForTeam(firstHuman);
}

function selRobot() {
  return selectedId ? sim?.entity(selectedId) : null;
}

function remainingTime(r) {
  if (!r || !sim) return 0;
  return sim.turnTime - projectTimeline(r, r.orders, sim.turnTime).total;
}

function endState(r) {
  return projectTimeline(r, r.orders, sim.turnTime).final;
}

function isHandleAimTool(t) {
  return t === 'fire' || t === 'overwatch' || t === 'airstrike' || t === 'robohound' || t === 'electrobot';
}

function refreshPlan() {
  if (!sim) return;
  planSyncDirty = true;
  const team = sim.teams[viewerTeam];
  const myUnits = sim.robots.filter(r => r.team === viewerTeam);
  world.setSelected(selectedId);
  world.drawPreview(null);
  world.drawPlans(myUnits, sim, selectedId, sim.turnTime, team.pendingAirStrikes);
  world.clearTargeting();
  planner.invalidatePlanCache();
  planner.invalidateAimPreview();
}

function addOrder(order) {
  const r = selRobot();
  if (!r || !r.alive) return false;
  if (remainingTime(r) <= 0.05) {
    audio.ui('bad');
    hintText = `${r.name}: TURN CLOCK FULL — UNDO OR CLEAR`;
    return false;
  }
  r.orders.push(order);
  audio.ui();
  hintText = '';
  refreshPlan();
  return true;
}

function selectRobot(id) {
  const r = sim?.entity(id);
  if (!r || !r.alive || r.team !== viewerTeam || r.autonomous) return false;
  selectedId = id;
  audio.ui();
  hintText = '';
  refreshPlan();
  return true;
}

function drainEvents() {
  if (!sim) return;
  for (const e of sim.events) {
    if (e.type === 'log') continue;
    if (e.type === 'carePackagePickup' && e.team === viewerTeam) {
      const labels = {
        airstrike: 'CARE PACKAGE: AIR STRIKE READY!',
        robohound: 'CARE PACKAGE: ROBOHOUND READY!',
        electrobot: 'CARE PACKAGE: ELECTROBOT READY!',
      };
      hintText = labels[e.kind] || 'CARE PACKAGE SECURED!';
    }
    world.handleEvent(e, phase === 'exec', viewerTeam);
  }
  sim.events = [];
}

function serializeLocalTurn() {
  const myTeam = netLocalTeam;
  const team = sim.teams[myTeam];
  const mine = sim.robots.filter(r => r.team === myTeam && !r.autonomous);
  return {
    type: 'turn_orders',
    turn: sim.turn,
    team: myTeam,
    ordersByIdx: mine.map(r => (r.alive ? structuredClone(r.orders || []) : [])),
    airStrikes: structuredClone(team?.pendingAirStrikes || []),
    deploys: structuredClone(localTurnDeploys),
  };
}

function launchNetTurnBundle(packets) {
  if (!sim || !Array.isArray(packets)) return false;
  const sorted = [...packets].filter(Boolean).sort((a, b) => a.team - b.team);
  const hadDeploys = sorted.some(p => (p.deploys?.length || 0) > 0);
  if (prePlanSnap) sim.restore(prePlanSnap);

  for (const p of sorted) {
    const teamIdx = p.team;
    const tm = sim.teams[teamIdx];
    if (!tm) continue;
    for (const dep of (p.deploys || [])) {
      if (dep.kind === 'robohound') sim.deployRoboHound(teamIdx, dep.tx, dep.ty);
      else if (dep.kind === 'electrobot') sim.deployElectroBot(teamIdx, dep.tx, dep.ty);
    }
    tm.pendingAirStrikes = structuredClone(p.airStrikes || []);
    tm.airStrikes = Math.max(0, (tm.airStrikes || 0) - tm.pendingAirStrikes.length);
    const mine = sim.robots.filter(r => r.team === teamIdx && !r.autonomous);
    mine.forEach((r, idx) => {
      r.orders = (r.alive && p.ordersByIdx[idx]) ? structuredClone(p.ordersByIdx[idx]) : [];
    });
  }

  netPendingTurns.delete(sim.turn);
  netWaitProgress = '';
  drainEvents();
  if (hadDeploys) world.buildArena(sim);
  viewerTeam = netLocalTeam;
  world.visibleSet = sim.teams[viewerTeam]?.eliminated ? null : sim.teamVision(viewerTeam);
  startExecution(false);
  return true;
}

function advanceHumanOrExecute() {
  if (!sim || phase !== 'plan') return;
  if (netplay.isConnected()) {
    audio.ui('ok');
    const pkg = serializeLocalTurn();
    planner.cancelAimPull();
    planner.cancelPull();
    planner.setVisible(false);
    world.setPlanningVisuals(false);
    world.setSelected(null);
    world.drawPreview(null);
    world.drawPlans([], sim, null, sim.turnTime, []);
    world.clearTargeting();
    phase = 'waiting';
    hintText = 'WAITING FOR OTHER PLAYERS...';
    planSyncDirty = true;

    if (netplay.role === 'host') {
      const pkt = netPendingTurns.get(sim.turn) || {};
      pkt[pkg.team] = pkg;
      netPendingTurns.set(sim.turn, pkt);
      updateArenaBanner();
      checkHostTurnReady(sim.turn);
    } else {
      netplay.send(pkg);
      updateArenaBanner();
    }
    return;
  }

  const nextHuman = sim.teams.findIndex((t, idx) => idx > viewerTeam && t.control === 'human' && !t.eliminated);
  if (nextHuman !== -1) {
    audio.ui('ok');
    planner.cancelPull();
    planner.setVisible(false);
    world.setPlanningVisuals(false);
    world.setSelected(null);
    world.drawPreview(null);
    world.drawPlans([], sim, null, sim.turnTime, []);
    world.clearTargeting();
    viewerTeam = nextHuman;
    selectedId = null;
    hintText = '';
    pullTelemetry = null;
    phase = 'handoff';
    planSyncDirty = true;
    updateArenaBanner();
    return;
  }
  runAIAndExecute();
}

function runAIAndExecute() {
  if (!sim || (phase !== 'plan' && phase !== 'handoff')) return;
  audio.ui('ok');
  planner.cancelPull();
  planner.setVisible(false);

  for (const ctrl of aiControllers) {
    const aiTeam = sim.teams[ctrl.team];
    if (!aiTeam || aiTeam.eliminated) continue;
    const planned = ctrl.plan(sim);
    if (planned && typeof planned.entries === 'function') {
      for (const [rid, orders] of planned.entries()) {
        const bot = sim.entity(rid);
        if (bot && bot.alive) bot.orders = orders;
      }
    }
    while (aiTeam.airStrikes > 0) {
      const enemies = sim.robots.filter(r => r.alive && r.team !== ctrl.team && !(r.cls === 'electrobot' && !r.revealed));
      if (!enemies.length) break;
      let bestTarget = enemies[0];
      let bestScore = -Infinity;
      for (const cand of enemies) {
        const hits = enemies.filter(o => Math.hypot(o.x - cand.x, o.y - cand.y) <= AIRSTRIKE_RADIUS).length;
        const friendlyHits = sim.friendlyFire
          ? sim.robots.filter(o => o.alive && o.team === ctrl.team && Math.hypot(o.x - cand.x, o.y - cand.y) <= AIRSTRIKE_RADIUS).length
          : 0;
        const s = hits * 2 - friendlyHits * 3 + (cand.carrying != null ? 1.5 : 0);
        if (s > bestScore) { bestScore = s; bestTarget = cand; }
      }
      aiTeam.airStrikes--;
      aiTeam.pendingAirStrikes.push({ x: bestTarget.x, y: bestTarget.y });
    }
  }
  drainEvents();
  startExecution(false);
}

function startExecution(replay) {
  confirmDialog.close();
  matchOverGroup.visible = false;
  phase = 'exec';
  isReplay = replay;
  execPaused = false;
  execAcc = 0;
  hintText = '';
  pullTelemetry = null;
  world.setPlanningVisuals(false);
  world.setSelected(null);
  planner.setVisible(false);
  if (!replay) preExecSnap = sim.snapshot();
  sim.beginExecution();
}

function finishExecution() {
  sim.endTurn();
  drainEvents();
  phase = 'review';
  planSyncDirty = true;
  world.clearCombatFX();
  updateArenaBanner();
}

function replayLastTurn() {
  if (!preExecSnap || !sim) return;
  audio.ui();
  world.clearCombatFX();
  sim.restore(preExecSnap);
  world.buildArena(sim);
  startExecution(true);
}

// ============================================================================
// Setup Board & Pop-Up HUD Action Handlers
// ============================================================================
function handleSetupAction(hit) {
  if (!hit || phase !== 'setup') return false;
  if (hit.kind === 'pad') {
    const ok = setupMenu.addClass(hit.cls);
    audio.ui(ok ? 'ok' : 'bad');
    if (ok) syncGuestSquadIfNeeded();
    return true;
  }
  if (hit.kind === 'slot') {
    const ok = setupMenu.removeSlot(hit.index);
    if (ok) {
      audio.ui();
      syncGuestSquadIfNeeded();
    }
    return ok;
  }
  if (hit.kind === 'button') {
    const id = hit.id;
    setupMenu.triggerPress(id);
    if (id === 'setup_tab_squad') {
      setupMenu.setTab('squad');
      audio.ui();
      return true;
    }
    if (id === 'setup_tab_opponents') {
      setupMenu.setTab('opponents');
      audio.ui();
      return true;
    }
    if (id === 'setup_tab_settings') {
      setupMenu.setTab('settings');
      audio.ui();
      return true;
    }
    if (id === 'setup_tab_multi') {
      setupMenu.setTab('multi');
      audio.ui();
      return true;
    }
    if (id === 'setup_mp_host') {
      netplay.hostRoom();
      audio.ui('ok');
      return true;
    }
    if (id === 'setup_mp_leave') {
      netplay.disconnect();
      audio.ui();
      return true;
    }
    if (id === 'setup_mp_clr') {
      setupMenu.joinCodeInput = '';
      setupMenu.syncUI();
      audio.ui();
      return true;
    }
    if (id === 'setup_mp_join') {
      if (setupMenu.joinCodeInput.length === 4) {
        netplay.joinRoom(setupMenu.joinCodeInput);
        audio.ui('ok');
      } else {
        audio.ui('bad');
      }
      return true;
    }
    if (id.startsWith('setup_mp_key_')) {
      const digit = id.slice(13);
      if (setupMenu.joinCodeInput.length < 4) {
        setupMenu.joinCodeInput += digit;
        setupMenu.syncUI();
        audio.ui();
      } else {
        audio.ui('bad');
      }
      return true;
    }
    if (id.startsWith('setup_aicount_')) {
      matchCfg.aiCount = THREE.MathUtils.clamp(Number(id.slice(14)) || 1, 1, 3);
      audio.ui();
      setupMenu.syncUI();
      return true;
    }
    if (id.startsWith('setup_opp_ctrl_')) {
      const idx = Number(id.slice(15));
      const opp = matchCfg.opponents[idx];
      if (opp) {
        opp.control = CTRL_CYCLE[(CTRL_CYCLE.indexOf(opp.control || 'cpu') + 1) % CTRL_CYCLE.length];
        audio.ui();
        setupMenu.syncUI();
      }
      return true;
    }
    if (id.startsWith('setup_opp_diff_')) {
      const idx = Number(id.slice(15));
      const opp = matchCfg.opponents[idx];
      if (opp) {
        opp.difficulty = DIFF_CYCLE[(DIFF_CYCLE.indexOf(opp.difficulty) + 1) % DIFF_CYCLE.length];
        audio.ui();
        setupMenu.syncUI();
      }
      return true;
    }
    if (id.startsWith('setup_opp_style_')) {
      const idx = Number(id.slice(16));
      const opp = matchCfg.opponents[idx];
      if (opp) {
        opp.style = STYLE_CYCLE[(STYLE_CYCLE.indexOf(opp.style) + 1) % STYLE_CYCLE.length];
        audio.ui();
        setupMenu.syncUI();
      }
      return true;
    }
    if (id.startsWith('setup_mode_')) {
      matchCfg.mode = id.slice(11);
      audio.ui();
      setupMenu.syncUI();
      return true;
    }
    if (id.startsWith('setup_theme_')) {
      matchCfg.theme = id.slice(12);
      updateDesktopTableVisibility();
      audio.ui();
      setupMenu.syncUI();
      if (audioUnlocked) music.play(matchCfg.theme);
      return true;
    }
    if (id === 'setup_size') {
      matchCfg.mapSize = matchCfg.mapSize === 'standard' ? 'large' : 'standard';
      audio.ui();
      setupMenu.syncUI();
      return true;
    }
    if (id === 'setup_turn') {
      matchCfg.turnTime = matchCfg.turnTime === 6 ? 10 : 6;
      audio.ui();
      setupMenu.syncUI();
      return true;
    }
    if (id === 'setup_diff') {
      const idx = (DIFF_CYCLE.indexOf(matchCfg.difficulty) + 1) % DIFF_CYCLE.length;
      matchCfg.difficulty = DIFF_CYCLE[idx];
      audio.ui();
      setupMenu.syncUI();
      return true;
    }
    if (id === 'setup_autofill') {
      const ok = setupMenu.autoFill();
      audio.ui(ok ? 'ok' : 'bad');
      if (ok) syncGuestSquadIfNeeded();
      return true;
    }
    if (id === 'setup_deploy') {
      if (setupMenu.roster.length === 0) {
        audio.ui('bad');
        return false;
      }
      if (netplay.isConnected()) {
        if (netplay.role === 'host') {
          audio.ui('ok');
          startNewNetMatch(true);
          return true;
        }
        audio.ui('bad');
        return false;
      }
      audio.ui('ok');
      startNewMatch(true, setupMenu.roster);
      return true;
    }
  }
  return false;
}

function openExecuteConfirm() {
  if (!sim || phase !== 'plan') return;
  planner.cancelAimPull();
  planner.cancelPull();
  if (activeGrab?.kind === 'handle' || activeGrab?.kind === 'aim_handle') {
    activeGrab = null;
    pullTelemetry = null;
  }
  const activeCam = renderer.xr.isPresenting ? renderer.xr.getCamera() : camera;
  const mine = sim.robots.filter(u => u.team === viewerTeam && u.alive && !u.autonomous);
  const queued = mine.filter(u => u.orders.length > 0).length;
  const hasNextHuman = sim.teams.some((t, idx) => idx > viewerTeam && t.control === 'human' && !t.eliminated);
  const sub = queued === 0
    ? 'NO ORDERS QUEUED YET'
    : hasNextHuman
      ? `${queued} / ${mine.length} ORDERED · NEXT PLAYER`
      : `${queued} / ${mine.length} ROBOTS ORDERED`;
  confirmDialog.open(activeCam, renderer.xr.isPresenting, sub, queued === 0);
  audio.ui();
}

function handleConfirmExecute(id) {
  if (!confirmDialog.canAcceptInput()) return;
  confirmDialog.triggerPress(id);
  confirmDialog.close();
  if (id === 'confirm_exec_yes') {
    advanceHumanOrExecute();
  } else {
    audio.ui();
    hintText = 'BACK TO PLANNING';
  }
}

function handleNextTurnAction() {
  if (phase === 'exec' && sim) {
    let guard = 0;
    while (guard++ < 4000) {
      const running = sim.step(TICK);
      drainEvents();
      if (!running) break;
    }
    finishExecution();
  }
  if (phase !== 'review' || !sim) return;
  audio.ui('ok');
  if (netplay.isConnected()) {
    if (sim.over) {
      if (netplay.role === 'host') {
        startNewNetMatch(true);
      } else {
        hintText = 'WAITING FOR HOST TO START REMATCH';
        netplay.send({ type: 'rematch_request' });
      }
      return;
    }
    const myTeam = netLocalTeam;
    if (netplay.role === 'host') {
      const ready = netReadyNext.get(sim.turn) || new Set();
      ready.add(myTeam);
      netReadyNext.set(sim.turn, ready);
      phase = 'waiting_next';
      hintText = 'WAITING FOR OTHER PLAYERS...';
      updateArenaBanner();
      checkHostNextTurnReady(sim.turn);
    } else {
      netplay.send({ type: 'next_turn', turn: sim.turn, team: myTeam });
      phase = 'waiting_next';
      hintText = 'WAITING FOR OTHER PLAYERS...';
      updateArenaBanner();
    }
    return;
  }
  if (sim.over) startNewMatch(true);
  else beginPlanning();
}

function handleHudButton(id) {
  if (!sim) return;
  palmHud.triggerPress(id);
  const r = selRobot();
  const team = sim.teams[viewerTeam];

  if (id.startsWith('select_')) {
    const idx = Number(id.slice(7));
    const myBots = sim.robots.filter(u => u.team === viewerTeam && !u.autonomous);
    const bot = myBots[idx];
    if (bot && bot.alive) {
      selectRobot(bot.id);
      hintText = `SELECTED ${bot.name.toUpperCase()} — PULL HANDLE OR GUN-POINT MAP TO MOVE`;
    }
    return;
  }

  switch (id) {
    case 'open_menu':
      palmHud.openFullMenu();
      audio.ui('ok');
      break;
    case 'move':
      if (phase === 'plan') { planner.cancelAimPull(); tool = 'move'; hintText = ''; audio.ui(); refreshPlan(); }
      break;
    case 'fire':
      if (phase === 'plan' && r) {
        planner.cancelAimPull();
        tool = 'fire';
        planner.invalidateAimPreview();
        hintText = r.cls === 'grenadier' ? 'DRAG ORANGE HANDLE TO AIM GRENADE' : 'DRAG GREEN HANDLE TO AIM FIRE';
        audio.ui();
        refreshPlan();
      }
      break;
    case 'stance':
      if (phase === 'plan' && r) {
        const cur = endState(r).stance;
        addOrder({ type: 'stance', stance: cur === 'crouch' ? 'stand' : 'crouch' });
      }
      break;
    case 'shield':
      if (phase === 'plan' && r) {
        const rem = remainingTime(r);
        if (rem <= 0.05) { audio.ui('bad'); hintText = 'TURN CLOCK FULL'; break; }
        addOrder({ type: 'wait', dur: +Math.min(2.0, rem).toFixed(2) });
      }
      break;
    case 'watch':
      if (phase === 'plan' && r) {
        const rem = remainingTime(r);
        if (rem <= 0.05) { audio.ui('bad'); hintText = 'TURN CLOCK FULL'; break; }
        planner.cancelAimPull();
        tool = 'overwatch';
        planner.invalidateAimPreview();
        hintText = 'DRAG YELLOW HANDLE TO AIM WATCH (2.0s)';
        audio.ui();
        refreshPlan();
      }
      break;
    case 'undo':
      if (phase === 'plan' && r && r.orders.length) {
        r.orders.pop();
        audio.ui();
        hintText = '';
        refreshPlan();
      }
      break;
    case 'clear':
      if (phase === 'plan' && r && r.orders.length) {
        r.orders = [];
        audio.ui();
        hintText = '';
        refreshPlan();
      }
      break;
    case 'ready_handoff':
      if (phase === 'handoff') { audio.ui('ok'); enterPlanningForTeam(viewerTeam); }
      break;
    case 'execute':
      if (phase === 'plan') openExecuteConfirm();
      break;

    case 'airstrike':
      if (phase === 'plan' && ((team.airStrikes || 0) > 0 || (team.pendingAirStrikes?.length || 0) > 0)) {
        planner.cancelAimPull();
        tool = 'airstrike';
        planner.invalidateAimPreview();
        hintText = 'DRAG RED HANDLE TO PLACE CLUSTER AIR STRIKE';
        audio.ui();
        refreshPlan();
      }
      break;
    case 'robohound':
      if (phase === 'plan' && (team.roboHounds || 0) > 0) {
        planner.cancelAimPull();
        tool = 'robohound';
        planner.invalidateAimPreview();
        hintText = 'DRAG GREEN HANDLE INSIDE HOME BASE FOR ROBOHOUND';
        audio.ui();
        refreshPlan();
      }
      break;
    case 'electrobot':
      if (phase === 'plan' && (team.electroBots || 0) > 0) {
        planner.cancelAimPull();
        tool = 'electrobot';
        planner.invalidateAimPreview();
        hintText = 'DRAG CYAN HANDLE TO DEPLOY ELECTROBOT';
        audio.ui();
        refreshPlan();
      }
      break;

    case 'pause':
      if (phase === 'exec') { execPaused = !execPaused; audio.ui(); }
      break;
    case 'step':
      if (phase === 'exec' && execPaused) {
        audio.ui();
        let running = true;
        for (let i = 0; i < 12; i++) {
          running = sim.step(TICK);
          drainEvents();
          if (!running) break;
        }
        world.syncAll(0.2, null);
        if (!running) finishExecution();
      }
      break;
    case 'spd05': execSpeed = 0.5; audio.ui(); break;
    case 'spd1': execSpeed = 1; audio.ui(); break;
    case 'spd2': execSpeed = 2; audio.ui(); break;
    case 'replay':
    case 'pill_replay':
      if (phase === 'exec' || phase === 'review') replayLastTurn();
      break;
    case 'next':
    case 'pill_next':
      handleNextTurnAction();
      break;

    case 'theme': {
      if (netplay.isConnected() && netplay.role === 'guest') {
        audio.ui('bad');
        hintText = 'HOST SETS THEME · RETURN TO SETUP TO CHANGE';
        break;
      }
      const idx = (THEME_CYCLE.indexOf(matchCfg.theme) + 1) % THEME_CYCLE.length;
      matchCfg.theme = THEME_CYCLE[idx];
      updateDesktopTableVisibility();
      audio.ui('ok');
      if (netplay.isConnected()) startNewNetMatch(true);
      else startNewMatch(true);
      break;
    }
    case 'mode': {
      if (netplay.isConnected() && netplay.role === 'guest') {
        audio.ui('bad');
        hintText = 'HOST SETS MODE · RETURN TO SETUP TO CHANGE';
        break;
      }
      const idx = (MODE_CYCLE.indexOf(matchCfg.mode) + 1) % MODE_CYCLE.length;
      matchCfg.mode = MODE_CYCLE[idx];
      audio.ui('ok');
      if (netplay.isConnected()) startNewNetMatch(true);
      else startNewMatch(true);
      break;
    }
    case 'setup':
    case 'new_match':
      audio.ui('ok');
      openSetupMenu();
      break;
    case 'recenter':
      audio.ui('ok');
      if (renderer.xr.isPresenting) {
        placeArenaInFrontOfUser(renderer.xr.getCamera());
      } else {
        arenaRoot.position.set(0, 0.76, 0);
        arenaRoot.rotation.set(0, 0, 0);
      }
      hintText = 'TABLE BROUGHT IN FRONT OF YOU';
      break;
    case 'music':
      music.setMode(music.enabled ? 'off' : 'normal');
      audio.ui();
      hintText = `MUSIC ${music.enabled ? 'ON' : 'OFF'}`;
      break;
    case 'more_options':
      palmHud.setPage('more');
      audio.ui();
      break;
    case 'back_main':
      palmHud.setPage('main');
      audio.ui();
      break;
      break;
  }
}

// ============================================================================
// Arena Map Spatial Targeting & Clicking (Fire, Watch, Specials, Unit Select)
// ============================================================================
function pickRobotNearWorldPoint(worldPoint) {
  if (!sim) return null;
  const simPt = world.worldPointToSim(worldPoint);
  if (!simPt.inBounds) return null;
  let best = null;
  let bestD = 1.35;
  for (const r of sim.robots) {
    if (!r.alive) continue;
    const isCamo = r.cls === 'electrobot' && !r.revealed && r.team !== viewerTeam;
    if (isCamo) continue;
    if (r.team !== viewerTeam && !world.visibleSet?.has(r.id)) continue;
    const d = Math.hypot(r.x - simPt.x, r.y - simPt.y);
    if (d < bestD) { bestD = d; best = r; }
  }
  return best;
}

let lastHoverMoveKey = '';
function previewTargetingAtWorldPoint(worldPoint) {
  if (!sim || phase !== 'plan') return;

  const simPt = world.worldPointToSim(worldPoint);
  if (!simPt.inBounds) {
    world.clearTargeting();
    world.drawPreview(null);
    world.setHoverTile(null);
    lastHoverMoveKey = '';
    return;
  }

  const tx = THREE.MathUtils.clamp(simPt.tx, 1, sim.map.w - 2);
  const ty = THREE.MathUtils.clamp(simPt.ty, 1, sim.map.h - 2);
  const gx = tx + 0.5;
  const gy = ty + 0.5;

  if (tool === 'move') {
    world.clearTargeting();
    world.drawPreview(null);
    world.setHoverTile(null);
    lastHoverMoveKey = '';
    return;
  }

  lastHoverMoveKey = '';

  if (tool === 'airstrike') {
    world.setHoverTile(tx, ty, 0xff5522);
    world.drawAirStrikePreview(gx, gy, AIRSTRIKE_RADIUS);
    return;
  }
  if (tool === 'robohound') {
    const inBase = sim.map.inBase(viewerTeam, gx, gy);
    const free = sim.map.walkable(tx, ty) && !sim.robots.some(o => o.alive && Math.hypot(o.x - gx, o.y - gy) < 0.55);
    const valid = inBase && free;
    world.setHoverTile(tx, ty, valid ? 0x4eff91 : 0xff3333);
    world.drawDeployPreview('robohound', tx, ty, valid);
    return;
  }
  if (tool === 'electrobot') {
    const valid = sim.map.walkable(tx, ty) && !sim.robots.some(o => o.alive && Math.hypot(o.x - gx, o.y - gy) < 0.55);
    world.setHoverTile(tx, ty, valid ? 0x33ddff : 0xff3333);
    world.drawDeployPreview('electrobot', tx, ty, valid);
    return;
  }

  const r = selRobot();
  if (!r) return;
  const st = endState(r);
  const isGrenadeFire = tool === 'fire' && r.cls === 'grenadier';
  const targetEnt = isGrenadeFire ? pickRobotNearWorldPoint(worldPoint) : null;
  const enemy = targetEnt && targetEnt.team !== viewerTeam ? targetEnt : null;
  const fx = enemy ? enemy.x : simPt.x;
  const fy = enemy ? enemy.y : simPt.y;
  world.setHoverTile(tx, ty, tool === 'fire' ? (isGrenadeFire ? 0xff9933 : 0x33ff77) : 0xffd84a);
  world.drawTargetingPreview(r, st, fx, fy, enemy, tool);
}

function commitMapPointAction(worldPoint) {
  if (!sim || phase !== 'plan') return false;
  const simPt = world.worldPointToSim(worldPoint);
  if (!simPt.inBounds) return false;

  const tx = THREE.MathUtils.clamp(simPt.tx, 1, sim.map.w - 2);
  const ty = THREE.MathUtils.clamp(simPt.ty, 1, sim.map.h - 2);
  const gx = tx + 0.5;
  const gy = ty + 0.5;
  const team = sim.teams[viewerTeam];

  if (tool === 'airstrike') {
    if (team.airStrikes > 0) {
      team.airStrikes--;
      team.pendingAirStrikes.push({ x: gx, y: gy });
    } else if (team.pendingAirStrikes.length > 0) {
      team.pendingAirStrikes[team.pendingAirStrikes.length - 1] = { x: gx, y: gy };
    }
    tool = 'move';
    audio.ui('ok');
    hintText = `AIR STRIKE ARMED AT (${tx}, ${ty})`;
    refreshPlan();
    return true;
  }

  if (tool === 'robohound') {
    const hound = sim.deployRoboHound(viewerTeam, tx, ty);
    if (!hound) {
      audio.ui('bad');
      hintText = `ROBOHOUND MUST DEPLOY INSIDE ${team.name.toUpperCase()} HOME BASE`;
      return true;
    }
    localTurnDeploys.push({ kind: 'robohound', tx, ty });
    drainEvents();
    world.visibleSet = sim.teamVision(viewerTeam);
    tool = 'move';
    audio.ui('ok');
    hintText = `ROBOHOUND DEPLOYED!`;
    refreshPlan();
    return true;
  }

  if (tool === 'electrobot') {
    const sentry = sim.deployElectroBot(viewerTeam, tx, ty);
    if (!sentry) {
      audio.ui('bad');
      hintText = 'ELECTROBOT NEEDS AN OPEN WALKABLE TILE';
      return true;
    }
    localTurnDeploys.push({ kind: 'electrobot', tx, ty });
    drainEvents();
    world.visibleSet = sim.teamVision(viewerTeam);
    tool = 'move';
    audio.ui('ok');
    hintText = `CAMO ELECTROBOT DEPLOYED!`;
    refreshPlan();
    return true;
  }

  const nearBot = pickRobotNearWorldPoint(worldPoint);
  if (tool === 'move' && nearBot && nearBot.team === viewerTeam && !nearBot.autonomous && nearBot.id !== selectedId) {
    selectRobot(nearBot.id);
    return true;
  }

  const r = selRobot();
  if (!r) return false;
  const st = endState(r);

  if (tool === 'move') return false;

  if (tool === 'fire') {
    if (r.cls === 'grenadier') {
      const enemy = nearBot && nearBot.team !== viewerTeam ? nearBot : null;
      const fx = enemy ? enemy.x : simPt.x;
      const fy = enemy ? enemy.y : simPt.y;
      const check = world.drawTargetingPreview(r, st, fx, fy, enemy, 'fire');
      if (!check || !check.clear || !check.inRange) {
        audio.ui('bad');
        hintText = !check?.inRange ? 'GRENADE OUT OF RANGE' : 'GRENADE ARC BLOCKED';
        return true;
      }
      const ok = enemy
        ? addOrder({ type: 'fire', tx: enemy.x, ty: enemy.y, targetId: enemy.id })
        : addOrder({ type: 'fire', tx: simPt.x, ty: simPt.y });
      if (ok && remainingTime(r) > 0.05) {
        tool = 'fire';
        hintText = 'FIRE QUEUED — AIM AGAIN OR PICK MOVE';
      } else {
        tool = 'move';
      }
      refreshPlan();
      return true;
    }

    // All non-grenade weapons use directional cone aiming (like Watch): project target along aim angle
    const ang = Math.atan2(simPt.y - st.y, simPt.x - st.x);
    const check = world.drawTargetingPreview(r, st, simPt.x, simPt.y, null, 'fire');
    const aimDist = Math.max(4.0, check?.dist || 12.0);
    const txAim = st.x + Math.cos(ang) * aimDist;
    const tyAim = st.y + Math.sin(ang) * aimDist;
    const ok = addOrder({ type: 'fire', tx: txAim, ty: tyAim });
    if (ok && remainingTime(r) > 0.05) {
      tool = 'fire';
      hintText = 'FIRE QUEUED — AIM AGAIN OR PICK MOVE';
    } else {
      tool = 'move';
    }
    refreshPlan();
    return true;
  }

  if (tool === 'overwatch') {
    const rem = remainingTime(r);
    if (rem <= 0.05) {
      audio.ui('bad');
      hintText = 'TURN CLOCK FULL';
      return true;
    }
    const ok = addOrder({
      type: 'overwatch',
      angle: Math.atan2(simPt.y - st.y, simPt.x - st.x),
      dur: +Math.min(2.0, rem).toFixed(2),
    });
    if (ok && remainingTime(r) > 0.05) {
      tool = 'overwatch';
      hintText = 'WATCH QUEUED — AIM AGAIN OR PICK MOVE';
    } else {
      tool = 'move';
    }
    refreshPlan();
    return true;
  }

  return false;
}

// ============================================================================
// Unified Input Router: Bare Hands + Quest Controllers + Desktop Mouse
// ============================================================================
const controllers = [];
const hands = [];
const pinchVisuals = [];
const gunVisuals = [];
const handPinching = [false, false];
const handGrabHistory = [[], []];
const handFist = [false, false];
const handGunActive = [false, false];
const handGunCocked = [false, false];
const handGunCooldown = [0, 0];
const handGunFlash = [0, 0];
const handGunDir = [new THREE.Vector3(0, 0, -1), new THREE.Vector3(0, 0, -1)];
const handGunOrigin = [new THREE.Vector3(), new THREE.Vector3()];
const handGunHasPose = [false, false];
const handGunFrozenHit = [null, null];
const handGunLastTile = [null, null];
const ctrlSqueezing = [false, false];

let activeGrab = null; // { kind: 'handle' | 'setup_drag', source, robotId?, rayMode? }
let lastPalmBtnAt = 0;
let twoHandGrab = null; // { mid0, prevMid, prevAng, accumAng, dist0, initPos, initRotY, initWidth }
let twoFistHoldTime = 0;
const UP_AXIS = new THREE.Vector3(0, 1, 0);

function detectFingerGunPose(hand, idx) {
  const wrist = hand.joints?.['wrist'];
  const palm = hand.joints?.['middle-finger-metacarpal'] || wrist;
  const idxProx = hand.joints?.['index-finger-phalanx-proximal'];
  const idxMid = hand.joints?.['index-finger-phalanx-intermediate'];
  const idxTip = hand.joints?.['index-finger-tip'];
  const thumbTip = hand.joints?.['thumb-tip'];
  const midTip = hand.joints?.['middle-finger-tip'];
  const ringTip = hand.joints?.['ring-finger-tip'];
  const pinkyTip = hand.joints?.['pinky-finger-tip'];

  if (!wrist || !palm || !idxProx || !idxTip || !thumbTip || !wrist.visible || !idxTip.visible || !idxProx.visible) {
    handGunActive[idx] = false;
    return null;
  }

  // Index finger extended
  const idxReach = wrist.position.distanceTo(idxTip.position);
  const idxSeg = idxProx.position.distanceTo(idxTip.position);
  if (idxReach < 0.125 || idxSeg < 0.048) {
    handGunActive[idx] = false;
    return null;
  }

  // Middle, ring, pinky curled toward palm
  let sumCurl = 0, curlCount = 0;
  for (const t of [midTip, ringTip, pinkyTip]) {
    if (t && t.visible) {
      sumCurl += palm.position.distanceTo(t.position);
      curlCount++;
    }
  }
  if (curlCount < 2) {
    handGunActive[idx] = false;
    return null;
  }
  const avgCurl = sumCurl / curlCount;
  if (!handGunActive[idx] && avgCurl < 0.086) handGunActive[idx] = true;
  else if (handGunActive[idx] && avgCurl > 0.105) handGunActive[idx] = false;

  if (!handGunActive[idx]) return null;

  // Compute thumb-hammer distance to index knuckle/middle segment
  let thumbDist = thumbTip.position.distanceTo(idxProx.position);
  if (idxMid && idxMid.visible) {
    thumbDist = Math.min(thumbDist, thumbTip.position.distanceTo(idxMid.position));
  }

  const dir = idxTip.position.clone().sub(idxProx.position).normalize();
  return { origin: idxTip.position, dir, thumbDist };
}

function updateHandFistState(hand, idx) {
  const palm = hand.joints?.['middle-finger-metacarpal'] || hand.joints?.['wrist'];
  const tips = [
    hand.joints?.['index-finger-tip'],
    hand.joints?.['middle-finger-tip'],
    hand.joints?.['ring-finger-tip'],
    hand.joints?.['pinky-finger-tip'],
  ];
  if (!palm || !palm.visible) { handFist[idx] = false; return null; }
  let sumD = 0, maxD = 0, count = 0;
  for (const t of tips) {
    if (t && t.visible) {
      const d = palm.position.distanceTo(t.position);
      sumD += d;
      if (d > maxD) maxD = d;
      count++;
    }
  }
  if (count < 4) { handFist[idx] = false; return null; }
  const avgD = sumD / count;
  if (!handFist[idx] && maxD < 0.068 && avgD < 0.058) handFist[idx] = true;
  else if (handFist[idx] && avgD > 0.088) handFist[idx] = false;
  return palm.position;
}

const _worldPos = new THREE.Vector3();
const _worldTarget = new THREE.Vector3();
const _tempMatrix = new THREE.Matrix4();
const _raycaster = new THREE.Raycaster();
const _tablePlane = new THREE.Plane();
const _hitPoint = new THREE.Vector3();

function getTablePlane(yOffset = 0) {
  const normal = new THREE.Vector3(0, 1, 0).applyQuaternion(arenaRoot.quaternion);
  const point = arenaRoot.position.clone().addScaledVector(normal, yOffset);
  _tablePlane.setFromNormalAndCoplanarPoint(normal, point);
  return _tablePlane;
}

function tryStartPointInteraction(worldPoint, sourceId) {
  if (activeGrab) return true;

  if (confirmDialog.isOpen) {
    const cBtn = confirmDialog.hitTestPoint(worldPoint);
    if (cBtn) handleConfirmExecute(cBtn);
    return true;
  }

  // 1. Step 3 Setup Tabletop Builder (pinch-drag 3D miniatures or pinch buttons/slots; two fists to move/scale)
  if (phase === 'setup') {
    if (setupMenu.beginDragAtPoint(worldPoint)) {
      audio.ui();
      activeGrab = { kind: 'setup_drag', source: sourceId };
      return true;
    }
    const sHit = setupMenu.hitTestPoint(worldPoint);
    if (sHit) {
      handleSetupAction(sHit);
      return true;
    }
    return false;
  }

  // 2. Pop-Up Menu pinch interaction (2x3 unit grid + all command/utility keycaps)
  if (phase !== 'setup') {
    const pBtn = palmHud.hitTestPoint(worldPoint);
    if (pBtn) {
      const now = performance.now();
      if (now - lastPalmBtnAt > 360) {
        lastPalmBtnAt = now;
        handleHudButton(pBtn);
      }
      return true;
    }
  }

  // 3. Selected robot quick-action buttons, secondary aim handle & vertical move handles
  if (phase === 'plan') {
    const qBtn = planner.hitTestQuickActionPoint(worldPoint);
    if (qBtn) {
      const now = performance.now();
      if (now - lastPalmBtnAt > 360) {
        lastPalmBtnAt = now;
        planner.triggerQuickPress(qBtn);
        handleHudButton(qBtn);
      }
      return true;
    }
    if (planner.findAimHandleAtPoint(worldPoint) && planner.beginAimPull(sim, viewerTeam, tool)) {
      activeGrab = { kind: 'aim_handle', source: sourceId, robotId: selectedId };
      return true;
    }
    const rid = planner.findHandleAtPoint(worldPoint);
    if (rid != null) {
      if (tool !== 'move') {
        planner.cancelAimPull();
        tool = 'move';
      }
      selectRobot(rid);
      if (planner.beginPull(rid, sim, viewerTeam)) {
        activeGrab = { kind: 'handle', source: sourceId, robotId: rid };
        return true;
      }
    }
  }
  return false;
}

function finishActiveGrab(sourceId, endWorldPoint = null) {
  if (!activeGrab || activeGrab.source !== sourceId) return;
  if (activeGrab.kind === 'handle') {
    if (planner.commitPull(sim)) {
      audio.ui();
      refreshPlan();
    }
    pullTelemetry = null;
  } else if (activeGrab.kind === 'aim_handle') {
    const res = planner.commitAimPull(sim);
    pullTelemetry = null;
    if (res?.deployKind) {
      const team = sim.teams[viewerTeam];
      if (res.deployKind === 'airstrike') {
        if (team.airStrikes > 0) {
          team.airStrikes--;
          team.pendingAirStrikes.push({ x: res.x, y: res.y });
        } else if (team.pendingAirStrikes.length > 0) {
          team.pendingAirStrikes[team.pendingAirStrikes.length - 1] = { x: res.x, y: res.y };
        }
        tool = 'move';
        audio.ui('ok');
        hintText = `AIR STRIKE ARMED AT (${res.tx}, ${res.ty})`;
      } else if (res.deployKind === 'robohound') {
        const hound = sim.deployRoboHound(viewerTeam, res.tx, res.ty);
        if (hound) {
          localTurnDeploys.push({ kind: 'robohound', tx: res.tx, ty: res.ty });
          drainEvents();
          world.visibleSet = sim.teamVision(viewerTeam);
          tool = 'move';
          audio.ui('ok');
          hintText = 'ROBOHOUND DEPLOYED!';
        } else {
          audio.ui('bad');
          hintText = `ROBOHOUND MUST DEPLOY INSIDE ${team.name.toUpperCase()} HOME BASE`;
        }
      } else if (res.deployKind === 'electrobot') {
        const sentry = sim.deployElectroBot(viewerTeam, res.tx, res.ty);
        if (sentry) {
          localTurnDeploys.push({ kind: 'electrobot', tx: res.tx, ty: res.ty });
          drainEvents();
          world.visibleSet = sim.teamVision(viewerTeam);
          tool = 'move';
          audio.ui('ok');
          hintText = 'CAMO ELECTROBOT DEPLOYED!';
        } else {
          audio.ui('bad');
          hintText = 'ELECTROBOT NEEDS AN OPEN WALKABLE TILE';
        }
      }
      refreshPlan();
    } else if (res?.order) {
      const ok = addOrder(res.order);
      const r = selRobot();
      const rem = r ? remainingTime(r) : 0;
      const queuedFires = r ? r.orders.filter(o => o.type === 'fire').length : 0;
      const hasAmmo = !res.isGrenade || !r || queuedFires < r.ammo;
      if (ok && rem > 0.10 && hasAmmo) {
        tool = res.tool;
        planner.invalidateAimPreview();
        hintText = res.tool === 'overwatch'
          ? 'WATCH QUEUED — DRAG HANDLE FOR ANOTHER OR PICK MOVE'
          : (res.isGrenade ? 'GRENADE QUEUED — DRAG HANDLE FOR ANOTHER OR PICK MOVE' : 'FIRE QUEUED — DRAG HANDLE FOR ANOTHER OR PICK MOVE');
      } else {
        tool = 'move';
      }
      refreshPlan();
    } else {
      planner.invalidateAimPreview();
      refreshPlan();
    }
  } else if (activeGrab.kind === 'setup_drag') {
    const res = setupMenu.endDrag(endWorldPoint);
    if (res.handled) audio.ui(res.added ? 'ok' : undefined);
    if (res.added) syncGuestSquadIfNeeded();
  }
  activeGrab = null;
}

function applyGrabWorldPoint(worldPoint) {
  if (!activeGrab) return;
  if (activeGrab.kind === 'handle') {
    pullTelemetry = planner.updatePull(worldPoint, sim);
  } else if (activeGrab.kind === 'aim_handle') {
    pullTelemetry = planner.updateAimPull(worldPoint, sim);
  } else if (activeGrab.kind === 'setup_drag') {
    setupMenu.updateDrag(worldPoint);
  }
}

for (let i = 0; i < 2; i++) {
  const ctrl = renderer.xr.getController(i);
  const rayGeo = new THREE.BufferGeometry().setFromPoints([
    new THREE.Vector3(0, 0, 0),
    new THREE.Vector3(0, 0, -0.85),
  ]);
  ctrl.add(new THREE.Line(rayGeo, new THREE.LineBasicMaterial({ color: 0x52ebff, transparent: true, opacity: 0.65 })));
  ctrl.add(new THREE.Mesh(new THREE.SphereGeometry(0.009, 10, 10), new THREE.MeshBasicMaterial({ color: 0x8ef7ff })));
  scene.add(ctrl);
  controllers.push(ctrl);

  ctrl.addEventListener('connected', (e) => {
    ctrl.userData.inputSource = e.data;
    ctrl.userData.handedness = e.data.handedness || (i === 0 ? 'left' : 'right');
  });
  ctrl.addEventListener('disconnected', () => {
    ctrl.userData.inputSource = null;
    ctrlSqueezing[i] = false;
  });
  ctrl.addEventListener('squeezestart', () => { ctrlSqueezing[i] = true; });
  ctrl.addEventListener('squeezeend', () => { ctrlSqueezing[i] = false; });

  ctrl.addEventListener('selectstart', () => {
    if (handPinching[i] || twoHandGrab) return;
    ctrl.getWorldPosition(_worldPos);

    _tempMatrix.identity().extractRotation(ctrl.matrixWorld);
    _raycaster.ray.origin.setFromMatrixPosition(ctrl.matrixWorld);
    _raycaster.ray.direction.set(0, 0, -1).applyMatrix4(_tempMatrix);

    if (confirmDialog.isOpen) {
      const cRay = confirmDialog.hitTestRay(_raycaster);
      if (cRay) {
        handleConfirmExecute(cRay.id);
        return;
      }
      const cPt = confirmDialog.hitTestPoint(_worldPos);
      if (cPt) handleConfirmExecute(cPt);
      return;
    }

    if (phase === 'setup') {
      const sRay = setupMenu.hitTestRay(_raycaster);
      if (sRay) {
        if (sRay.kind === 'pad' && setupMenu.beginDragAtPoint(sRay.point)) {
          audio.ui();
          activeGrab = { kind: 'setup_drag', source: `ctrl${i}`, rayMode: true };
          return;
        }
        handleSetupAction(sRay);
        return;
      }
    }

    const palmRay = palmHud.hitTestRay(_raycaster);
    if (palmRay) {
      handleHudButton(palmRay.id);
      return;
    }

    // Direct proximity check
    if (tryStartPointInteraction(_worldPos, `ctrl${i}`)) return;

    if (phase === 'plan') {
      const qRay = planner.hitTestQuickActionRay(_raycaster);
      if (qRay) {
        planner.triggerQuickPress(qRay.id);
        handleHudButton(qRay.id);
        return;
      }

      if (planner.raycastAimHandle(_raycaster) && planner.beginAimPull(sim, viewerTeam, tool)) {
        activeGrab = { kind: 'aim_handle', source: `ctrl${i}`, robotId: selectedId, rayMode: true };
        return;
      }

      const rid = planner.raycastHandles(_raycaster);
      if (rid != null) {
        if (tool !== 'move') {
          planner.cancelAimPull();
          tool = 'move';
        }
        selectRobot(rid);
        if (planner.beginPull(rid, sim, viewerTeam)) {
          activeGrab = { kind: 'handle', source: `ctrl${i}`, robotId: rid, rayMode: true };
          return;
        }
      }

      if (!isHandleAimTool(tool) && _raycaster.ray.intersectPlane(getTablePlane(0.004), _hitPoint)) {
        commitMapPointAction(_hitPoint);
      }
    }
  });

  ctrl.addEventListener('selectend', () => finishActiveGrab(`ctrl${i}`));

  const hand = renderer.xr.getHand(i);
  hand.addEventListener('connected', (e) => {
    hand.userData.handedness = e.data.handedness || (i === 0 ? 'left' : 'right');
  });
  scene.add(hand);
  hands.push(hand);

  const dot = new THREE.Mesh(
    new THREE.SphereGeometry(0.0085, 12, 12),
    new THREE.MeshBasicMaterial({ color: 0x62f2ff, transparent: true, opacity: 0.85 })
  );
  dot.visible = false;
  scene.add(dot);
  pinchVisuals.push(dot);

  // Finger-gun laser line + ground/menu reticle
  const gunLineMat = new THREE.LineBasicMaterial({ color: 0x52ebff, transparent: true, opacity: 0.88 });
  const gunLineGeo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3(0, 0, -1)]);
  const gunLine = new THREE.Line(gunLineGeo, gunLineMat);
  gunLine.visible = false;
  gunLine.frustumCulled = false;
  scene.add(gunLine);

  const gunReticleMat = new THREE.MeshBasicMaterial({ color: 0x62f2ff, transparent: true, opacity: 0.92 });
  const gunReticle = new THREE.Mesh(new THREE.SphereGeometry(0.011, 10, 10), gunReticleMat);
  gunReticle.visible = false;
  scene.add(gunReticle);

  gunVisuals.push({ line: gunLine, lineMat: gunLineMat, reticle: gunReticle, retMat: gunReticleMat });
}

function updateHandsAndControllers(activeCam, dt) {
  let palmHovered = null;
  let quickHovered = null;
  let confirmHovered = null;
  let anyMapPreviewed = false;

  // 1. Check Two-Fist (hands with 0.22s hold gate) or Two-Grip (controllers) map move/rotate/resize
  const palm0 = updateHandFistState(hands[0], 0);
  const palm1 = updateHandFistState(hands[1], 1);
  const bothFists = !!(palm0 && palm1 && handFist[0] && handFist[1] && (!activeGrab || activeGrab.kind !== 'handle'));
  const bothGrips = !!(ctrlSqueezing[0] && ctrlSqueezing[1] && controllers[0].visible && controllers[1].visible);

  if (bothFists) {
    twoFistHoldTime += dt;
  } else {
    twoFistHoldTime = 0;
  }

  const confirmedGrab = bothGrips || (bothFists && twoFistHoldTime >= 0.22);
  if (confirmedGrab) {
    const p0 = new THREE.Vector3();
    const p1 = new THREE.Vector3();
    if (bothFists) {
      p0.copy(palm0);
      p1.copy(palm1);
    } else {
      controllers[0].getWorldPosition(p0);
      controllers[1].getWorldPosition(p1);
    }

    const mid = p0.clone().add(p1).multiplyScalar(0.5);
    const rawAng = Math.atan2(p1.z - p0.z, p1.x - p0.x);
    const dist = Math.hypot(p1.x - p0.x, p1.z - p0.z);

    if (!twoHandGrab && dist >= 0.16) {
      if (activeGrab) {
        if (activeGrab.kind === 'handle') planner.cancelPull();
        if (activeGrab.kind === 'setup_drag') setupMenu.endDrag(null);
        activeGrab = null;
      }
      twoHandGrab = {
        mid0: mid.clone(),
        prevMid: mid.clone(),
        prevAng: rawAng,
        accumAng: 0,
        dist0: Math.max(0.16, dist),
        initPos: arenaRoot.position.clone(),
        initRotY: arenaRoot.rotation.y,
        initWidth: tableWidth,
      };
    } else if (twoHandGrab) {
      // Reject extreme single-frame tracking glitch spikes (>25cm jump)
      if (mid.distanceTo(twoHandGrab.prevMid) < 0.25) {
        twoHandGrab.prevMid.copy(mid);
        const rawStep = Math.atan2(Math.sin(rawAng - twoHandGrab.prevAng), Math.cos(rawAng - twoHandGrab.prevAng));
        const step = THREE.MathUtils.clamp(rawStep, -0.25, 0.25);
        twoHandGrab.accumAng += step;
        twoHandGrab.prevAng = rawAng;

        const targetRotY = twoHandGrab.initRotY - twoHandGrab.accumAng;
        const offset = twoHandGrab.initPos.clone().sub(twoHandGrab.mid0);
        offset.applyAxisAngle(UP_AXIS, -twoHandGrab.accumAng);
        const targetPos = mid.clone().add(offset);
        targetPos.y = Math.max(0.25, targetPos.y);

        const alpha = Math.min(1, dt * 14);
        arenaRoot.position.lerp(targetPos, alpha);
        const rotDelta = Math.atan2(Math.sin(targetRotY - arenaRoot.rotation.y), Math.cos(targetRotY - arenaRoot.rotation.y));
        arenaRoot.rotation.y += rotDelta * alpha;

        // Apply 4cm scale deadzone so casual moving/rotating doesn't resize the map
        const distDelta = dist - twoHandGrab.dist0;
        if (Math.abs(distDelta) > 0.04) {
          const effectiveDist = twoHandGrab.dist0 + (distDelta - Math.sign(distDelta) * 0.04);
          const nextW = THREE.MathUtils.clamp(twoHandGrab.initWidth * (effectiveDist / twoHandGrab.dist0), 0.64, 1.48);
          if (Math.abs(nextW - tableWidth) > 0.01) {
            tableWidth = nextW;
            world.setTableWidth(tableWidth);
            setupMenu.setTableWidth(tableWidth);
          }
        }
      }
    }
  } else if (twoHandGrab) {
    twoHandGrab = null;
  }

  for (let i = 0; i < 2; i++) {
    const hand = hands[i];
    const dot = pinchVisuals[i];
    const gv = gunVisuals[i];
    const thumb = hand.joints?.['thumb-tip'];
    const indexTip = hand.joints?.['index-finger-tip'];

    if (handGunCooldown[i] > 0) handGunCooldown[i] = Math.max(0, handGunCooldown[i] - dt);
    if (handGunFlash[i] > 0) handGunFlash[i] = Math.max(0, handGunFlash[i] - dt);

    if (thumb && indexTip && thumb.visible && indexTip.visible) {
      const pinchDist = thumb.position.distanceTo(indexTip.position);
      const mid = _worldPos.copy(thumb.position).add(indexTip.position).multiplyScalar(0.5);
      controllers[i].visible = false;

      if (twoHandGrab) {
        dot.visible = true;
        dot.position.copy(mid);
        dot.material.color.setHex(0xffb74d);
        dot.scale.setScalar(1.3);
        gv.line.visible = false;
        gv.reticle.visible = false;
        handGunActive[i] = false;
        continue;
      }

      // All planning (Move, Watch, Fire, Grenade, Care Packages) uses direct 3D grab handles
      const isDraggingThisHand = !!(activeGrab && activeGrab.source === `hand${i}`);
      const allowGunInPhase = false;
      const gun = (!isDraggingThisHand && allowGunInPhase) ? detectFingerGunPose(hand, i) : null;

      if (gun) {
        dot.visible = false;
        handPinching[i] = false;

        if (!handGunHasPose[i]) {
          handGunDir[i].copy(gun.dir);
          handGunOrigin[i].copy(gun.origin);
          handGunHasPose[i] = true;
        } else {
          const angDelta = handGunDir[i].angleTo(gun.dir);
          const dirAlpha = Math.min(1, dt * (angDelta < 0.04 ? 4.5 : 16.0));
          handGunDir[i].lerp(gun.dir, dirAlpha).normalize();
          handGunOrigin[i].lerp(gun.origin, Math.min(1, dt * 12.0));
        }

        if (gun.thumbDist > 0.046) {
          handGunCocked[i] = true;
          handGunFrozenHit[i] = null;
        }
        const fired = handGunCocked[i] && gun.thumbDist < 0.036 && handGunCooldown[i] <= 0;
        if (fired) {
          handGunCocked[i] = false;
          handGunCooldown[i] = 0.28;
          handGunFlash[i] = 0.14;
        }

        _raycaster.ray.origin.copy(handGunOrigin[i]);
        _raycaster.ray.direction.copy(handGunDir[i]);

        const isTriggerLocking = handGunCocked[i] && gun.thumbDist < 0.044;
        let hitWorldPt = null;

        if ((isTriggerLocking || fired) && handGunFrozenHit[i]) {
          hitWorldPt = handGunFrozenHit[i].clone();
        } else if (_raycaster.ray.intersectPlane(getTablePlane(0.004), _hitPoint)) {
          hitWorldPt = _hitPoint.clone();

          if (tool === 'fire' && sim && selRobot()?.cls === 'grenadier') {
            const near = pickRobotNearWorldPoint(hitWorldPt);
            if (near && near.team !== viewerTeam) {
              const localEnemy = world.simToArenaLocal(near.x, near.y, 0.2);
              hitWorldPt.copy(arenaRoot.localToWorld(localEnemy));
            }
          } else if (tool === 'move' && sim) {
            const sPt = world.worldPointToSim(hitWorldPt);
            if (sPt.inBounds) {
              const prev = handGunLastTile[i];
              if (prev && Math.hypot(sPt.x - (prev.tx + 0.5), sPt.y - (prev.ty + 0.5)) < 0.72) {
                const lockedLocal = world.simToArenaLocal(prev.tx + 0.5, prev.ty + 0.5, 0.02);
                hitWorldPt.copy(arenaRoot.localToWorld(lockedLocal));
              } else {
                handGunLastTile[i] = {
                  tx: THREE.MathUtils.clamp(sPt.tx, 1, sim.map.w - 2),
                  ty: THREE.MathUtils.clamp(sPt.ty, 1, sim.map.h - 2),
                };
              }
            }
          }

          if (isTriggerLocking && !handGunFrozenHit[i]) {
            handGunFrozenHit[i] = hitWorldPt.clone();
          }
        }

        if (hitWorldPt) {
          anyMapPreviewed = true;
          previewTargetingAtWorldPoint(hitWorldPt);
          if (fired) {
            commitMapPointAction(hitWorldPt);
            handGunFrozenHit[i] = null;
          }
        }

        const originPt = handGunOrigin[i];
        const endPt = hitWorldPt || originPt.clone().addScaledVector(handGunDir[i], 1.3);
        const posArr = gv.line.geometry.attributes.position.array;
        posArr[0] = originPt.x; posArr[1] = originPt.y; posArr[2] = originPt.z;
        posArr[3] = endPt.x; posArr[4] = endPt.y; posArr[5] = endPt.z;
        gv.line.geometry.attributes.position.needsUpdate = true;
        gv.line.visible = true;

        const isFlash = handGunFlash[i] > 0;
        const aimLocked = !!handGunFrozenHit[i];
        gv.lineMat.color.setHex(isFlash ? 0xffb74d : (aimLocked ? 0x00ffaa : 0x52ebff));
        gv.retMat.color.setHex(isFlash ? 0xffb74d : (aimLocked ? 0x00ffaa : 0x8ef7ff));
        gv.reticle.visible = !!hitWorldPt;
        if (hitWorldPt) {
          gv.reticle.position.copy(hitWorldPt);
          gv.reticle.scale.setScalar(isFlash ? 1.55 : 1.0);
        }
        continue;
      }

      handGunHasPose[i] = false;
      handGunFrozenHit[i] = null;
      handGunLastTile[i] = null;

      // Normal Bare-Hand Pinch Mode (Pop-Up Menu buttons, Setup Builder, Table Bar, Robot Handles ONLY)
      gv.line.visible = false;
      gv.reticle.visible = false;
      dot.visible = true;
      dot.position.copy(mid);

      if (confirmDialog.isOpen) {
        const cHover = confirmDialog.hitTestPoint(mid);
        if (cHover) confirmHovered = cHover;
      } else {
        const pHover = palmHud.hitTestPoint(mid);
        if (pHover) palmHovered = pHover;
        else if (phase === 'plan') {
          const qHover = planner.hitTestQuickActionPoint(mid);
          if (qHover) quickHovered = qHover;
        }
      }

      const pinchNow = performance.now();
      const hist = handGrabHistory[i];

      if (!handPinching[i] && pinchDist < 0.028) {
        handPinching[i] = true;
        hist.length = 0;
        hist.push({ t: pinchNow, x: mid.x, y: mid.y, z: mid.z });
        dot.material.color.setHex(0xffb74d);
        dot.scale.setScalar(1.35);
        tryStartPointInteraction(mid, `hand${i}`);
      } else if (handPinching[i] && pinchDist > 0.045) {
        handPinching[i] = false;
        dot.material.color.setHex(0x62f2ff);
        dot.scale.setScalar(1.0);
        if (
          activeGrab &&
          activeGrab.source === `hand${i}` &&
          (activeGrab.kind === 'handle' || activeGrab.kind === 'aim_handle') &&
          hist.length > 0
        ) {
          const cutoff = pinchNow - 115;
          let stable = hist[0];
          for (let hi = hist.length - 1; hi >= 0; hi--) {
            if (hist[hi].t <= cutoff) {
              stable = hist[hi];
              break;
            }
          }
          _worldTarget.set(stable.x, stable.y, stable.z);
          applyGrabWorldPoint(_worldTarget);
        }
        finishActiveGrab(`hand${i}`, mid);
        hist.length = 0;
      }

      if (handPinching[i] && activeGrab && activeGrab.source === `hand${i}`) {
        // Pre-release freeze: once fingers start opening past 0.032, hold handle steady so release never drifts
        if (pinchDist <= 0.032) {
          hist.push({ t: pinchNow, x: mid.x, y: mid.y, z: mid.z });
          while (hist.length > 1 && pinchNow - hist[0].t > 260) hist.shift();
          applyGrabWorldPoint(mid);
        }
      }
    } else {
      dot.visible = false;
      gv.line.visible = false;
      gv.reticle.visible = false;
      handGunActive[i] = false;
      handGunHasPose[i] = false;
      handGunFrozenHit[i] = null;
      handGunLastTile[i] = null;
      controllers[i].visible = renderer.xr.isPresenting;

      if (renderer.xr.isPresenting && controllers[i].visible && !twoHandGrab) {
        _tempMatrix.identity().extractRotation(controllers[i].matrixWorld);
        _raycaster.ray.origin.setFromMatrixPosition(controllers[i].matrixWorld);
        _raycaster.ray.direction.set(0, 0, -1).applyMatrix4(_tempMatrix);

        if (confirmDialog.isOpen) {
          const cRay = confirmDialog.hitTestRay(_raycaster);
          if (cRay) confirmHovered = cRay.id;
        } else {
          const pRay = palmHud.hitTestRay(_raycaster);
          if (pRay) palmHovered = pRay.id;
          const qRay = (!pRay && phase === 'plan') ? planner.hitTestQuickActionRay(_raycaster) : null;
          if (qRay) quickHovered = qRay.id;

          if (!activeGrab && phase === 'plan' && !pRay && !qRay && !isHandleAimTool(tool)) {
            if (_raycaster.ray.intersectPlane(getTablePlane(0.004), _hitPoint)) {
              anyMapPreviewed = true;
              previewTargetingAtWorldPoint(_hitPoint);
            }
          }
        }
      }
    }
  }

  if (phase === 'plan' && !anyMapPreviewed && (!activeGrab || (activeGrab.kind !== 'handle' && activeGrab.kind !== 'aim_handle'))) {
    if (!planner.isAimHandleVisible()) {
      world.clearTargeting();
    }
    world.drawPreview(null);
    world.setHoverTile(null);
  }

  if (activeGrab && activeGrab.source.startsWith('ctrl') && !twoHandGrab) {
    const idx = Number(activeGrab.source.slice(4));
    const ctrl = controllers[idx];
    if (activeGrab.rayMode) {
      _tempMatrix.identity().extractRotation(ctrl.matrixWorld);
      _raycaster.ray.origin.setFromMatrixPosition(ctrl.matrixWorld);
      _raycaster.ray.direction.set(0, 0, -1).applyMatrix4(_tempMatrix);

      if (activeGrab.kind === 'handle' || activeGrab.kind === 'aim_handle' || activeGrab.kind === 'setup_drag') {
        const plane = activeGrab.kind === 'setup_drag' ? setupMenu.getBoardPlane(0.04) : getTablePlane(0.115);
        if (_raycaster.ray.intersectPlane(plane, _hitPoint)) {
          applyGrabWorldPoint(_hitPoint);
        }
      }
    } else {
      ctrl.getWorldPosition(_worldPos);
      applyGrabWorldPoint(_worldPos);
    }
  }

  // Check physical fingertip push on 'Ready to execute?' YES/NO buttons
  if (confirmDialog.isOpen) {
    if (confirmHovered) confirmDialog.setHoverId(confirmHovered);
    const pushedConfirm = confirmDialog.checkFingerPush(hands);
    if (pushedConfirm) handleConfirmExecute(pushedConfirm);
  } else {
    confirmDialog.setHoverId(null);
  }

  // Update Pop-Up HUD & Handle Quick-Action hover state
  palmHud.setHoverId(palmHovered);
  planner.setQuickHoverId(quickHovered);
}

// ============================================================================
// Desktop Mouse & Keyboard Controls
// ============================================================================
const mouseNdc = new THREE.Vector2();
function setRayFromMouse(e) {
  mouseNdc.x = (e.clientX / window.innerWidth) * 2 - 1;
  mouseNdc.y = -(e.clientY / window.innerHeight) * 2 + 1;
  _raycaster.setFromCamera(mouseNdc, camera);
}

renderer.domElement.addEventListener('pointerdown', (e) => {
  if (e.button !== 0 || renderer.xr.isPresenting) return;
  setRayFromMouse(e);

  if (confirmDialog.isOpen) {
    const cHit = confirmDialog.hitTestRay(_raycaster);
    if (cHit) handleConfirmExecute(cHit.id);
    return;
  }

  if (phase === 'setup') {
    const sHit = setupMenu.hitTestRay(_raycaster);
    if (sHit) {
      if (sHit.kind === 'pad' && setupMenu.beginDragAtPoint(sHit.point)) {
        audio.ui();
        activeGrab = { kind: 'setup_drag', source: 'mouse' };
        return;
      }
      handleSetupAction(sHit);
    }
    return;
  }

  const palmHit = palmHud.hitTestRay(_raycaster);
  if (palmHit) {
    handleHudButton(palmHit.id);
    return;
  }

  if (phase === 'plan') {
    const qHit = planner.hitTestQuickActionRay(_raycaster);
    if (qHit) {
      planner.triggerQuickPress(qHit.id);
      handleHudButton(qHit.id);
      return;
    }

    if (planner.raycastAimHandle(_raycaster) && planner.beginAimPull(sim, viewerTeam, tool)) {
      activeGrab = { kind: 'aim_handle', source: 'mouse', robotId: selectedId };
      return;
    }

    const rid = planner.raycastHandles(_raycaster);
    if (rid != null) {
      if (tool !== 'move') {
        planner.cancelAimPull();
        tool = 'move';
      }
      selectRobot(rid);
      if (planner.beginPull(rid, sim, viewerTeam)) {
        activeGrab = { kind: 'handle', source: 'mouse', robotId: rid };
        return;
      }
    }

    if (!isHandleAimTool(tool) && _raycaster.ray.intersectPlane(getTablePlane(0.004), _hitPoint)) {
      commitMapPointAction(_hitPoint);
    }
  }
});

renderer.domElement.addEventListener('pointermove', (e) => {
  if (renderer.xr.isPresenting) return;
  setRayFromMouse(e);

  if (activeGrab && activeGrab.source === 'mouse') {
    const plane = activeGrab.kind === 'setup_drag' ? setupMenu.getBoardPlane(0.04) : getTablePlane(0.115);
    if (_raycaster.ray.intersectPlane(plane, _hitPoint)) {
      applyGrabWorldPoint(_hitPoint);
    }
    return;
  }

  if (confirmDialog.isOpen) {
    const cHit = confirmDialog.hitTestRay(_raycaster);
    confirmDialog.setHoverId(cHit ? cHit.id : null);
    renderer.domElement.style.cursor = cHit ? 'pointer' : 'default';
    return;
  }

  if (phase === 'setup') {
    const sHit = setupMenu.hitTestRay(_raycaster);
    setupMenu.hoverBtnId = sHit?.kind === 'button' ? sHit.id : null;
    for (const p of setupMenu.pads) p.hovered = sHit?.kind === 'pad' && sHit.cls === p.cls;
    for (const sl of setupMenu.slots) sl.hovered = sHit?.kind === 'slot' && sHit.index === sl.index;
    setupMenu.syncUI();
    renderer.domElement.style.cursor = sHit ? 'pointer' : 'default';
    return;
  }

  const palmHit = palmHud.hitTestRay(_raycaster);
  palmHud.setHoverId(palmHit ? palmHit.id : null);
  const qHit = (!palmHit && phase === 'plan') ? planner.hitTestQuickActionRay(_raycaster) : null;
  planner.setQuickHoverId(qHit ? qHit.id : null);
  const aimHover = (!palmHit && !qHit && phase === 'plan') ? planner.raycastAimHandle(_raycaster) : false;
  const moveHover = (!palmHit && !qHit && !aimHover && phase === 'plan') ? planner.raycastHandles(_raycaster) != null : false;
  renderer.domElement.style.cursor = (palmHit || qHit) ? 'pointer' : (aimHover || moveHover) ? 'grab' : 'default';

  if (phase === 'plan' && !palmHit && !qHit && !aimHover && !isHandleAimTool(tool)) {
    if (_raycaster.ray.intersectPlane(getTablePlane(0.004), _hitPoint)) {
      previewTargetingAtWorldPoint(_hitPoint);
    }
  }
});

window.addEventListener('pointerup', (e) => {
  if (activeGrab && activeGrab.source === 'mouse') {
    setRayFromMouse(e);
    const plane = activeGrab.kind === 'setup_drag' ? setupMenu.getBoardPlane(0.04) : getTablePlane(0.045);
    const endPt = _raycaster.ray.intersectPlane(plane, _hitPoint) ? _hitPoint.clone() : null;
    finishActiveGrab('mouse', endPt);
  }
});

window.addEventListener('keydown', (e) => {
  if (renderer.xr.isPresenting) return;
  if (confirmDialog.isOpen) {
    if (e.code === 'Escape') handleConfirmExecute('confirm_exec_no');
    return;
  }
  if (e.code === 'KeyM') handleHudButton('move');
  else if (e.code === 'KeyF') handleHudButton('fire');
  else if (e.code === 'KeyC') handleHudButton('stance');
  else if (e.code === 'KeyT') handleHudButton('shield');
  else if (e.code === 'KeyO') handleHudButton('watch');
  else if (e.code === 'KeyZ') handleHudButton('undo');
  else if (e.code === 'KeyX') handleHudButton('clear');
  else if (e.code === 'Enter') {
    if (phase === 'plan') handleHudButton('execute');
    else if (phase === 'review') handleHudButton('next');
  } else if (e.code === 'Space' && phase === 'exec') {
    e.preventDefault();
    handleHudButton('pause');
  }
});

// ============================================================================
// WebXR Mixed Reality Session Setup
// ============================================================================
const btnEnter = document.getElementById('btn-enter-mr');
const statusEl = document.getElementById('xr-status');
const errorBox = document.getElementById('error-box');

let currentSession = null;
let placementCountdown = 0;

function placeArenaInFrontOfUser(xrCam, placeMenuToo = false) {
  const cam = xrCam.cameras?.[0] || xrCam;
  cam.updateMatrixWorld(true);
  const headPos = new THREE.Vector3();
  const forward = new THREE.Vector3();
  cam.getWorldPosition(headPos);
  cam.getWorldDirection(forward);
  forward.y = 0;
  if (forward.lengthSq() < 0.001) forward.set(0, 0, -1);
  forward.normalize();

  // Setup menu sits right within comfortable seated pinch reach (34cm); battle table sits further out
  const isSetup = phase === 'setup';
  const dist = isSetup ? 0.34 : (tableWidth * 0.5 + 0.22);
  const tableY = isSetup
    ? THREE.MathUtils.clamp(headPos.y - 0.31, 0.55, 1.08)
    : THREE.MathUtils.clamp(headPos.y - 0.38, 0.55, 0.95);
  arenaRoot.position.set(
    headPos.x + forward.x * dist,
    tableY,
    headPos.z + forward.z * dist
  );
  arenaRoot.rotation.set(0, Math.atan2(-forward.x, -forward.z), 0);
}

function showError(msg) {
  errorBox.style.display = 'block';
  errorBox.textContent = msg;
}

async function checkXR() {
  if (!navigator.xr) {
    statusEl.textContent = 'WebXR not detected (Desktop mouse preview active)';
    btnEnter.disabled = true;
    return;
  }
  try {
    const arOk = await navigator.xr.isSessionSupported('immersive-ar');
    if (arOk) {
      statusEl.textContent = 'Mixed Reality (Passthrough) Ready!';
      btnEnter.disabled = false;
    } else {
      statusEl.textContent = 'AR not supported on this browser (Desktop preview active)';
      btnEnter.disabled = true;
    }
  } catch (err) {
    statusEl.textContent = 'WebXR check error';
    showError(String(err));
  }
}
checkXR();

btnEnter.addEventListener('click', async () => {
  unlockAudio();
  if (currentSession) {
    await currentSession.end();
    return;
  }
  try {
    const session = await navigator.xr.requestSession('immersive-ar', {
      requiredFeatures: ['local-floor'],
      optionalFeatures: ['hand-tracking'],
    });
    currentSession = session;
    session.addEventListener('end', () => {
      currentSession = null;
      updateDesktopTableVisibility();
      document.getElementById('overlay').style.display = 'flex';
      btnEnter.textContent = 'Enter Mixed Reality';
    });

    try { renderer.xr.setFramebufferScaleFactor(0.80); } catch {}
    await renderer.xr.setSession(session);
    try { renderer.xr.setFoveation(1.0); } catch {}
    renderer.setClearColor(0x000000, 0);
    updateDesktopTableVisibility();
    document.getElementById('overlay').style.display = 'none';
    placementCountdown = 8;
  } catch (err) {
    showError(`Could not start Mixed Reality session:\n${err.message || err}`);
  }
});

// ============================================================================
// Boot Match & Main Animation Loop
// ============================================================================
Promise.all([preloadRobotModels(), preloadPropModels()]).then(() => {
  openSetupMenu();
});

const clock = new THREE.Clock();
let perfAccum = 0;
let perfFrames = 0;
let perfJsAccum = 0;
let perfText = '';

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

renderer.setAnimationLoop(() => {
  const frameT0 = performance.now();
  const rawDt = clock.getDelta();
  const dt = Math.min(rawDt, 0.05);
  const elapsed = clock.elapsedTime;

  perfAccum += rawDt;
  perfFrames++;
  if (perfAccum >= 1.0) {
    const fps = Math.round(perfFrames / perfAccum);
    const jsMs = (perfJsAccum / Math.max(1, perfFrames)).toFixed(1);
    const dc = renderer.info.render.calls;
    const kTris = (renderer.info.render.triangles / 1000).toFixed(1);
    perfText = `${fps} FPS · ${jsMs}ms · ${dc} DC · ${kTris}kΔ`;
    perfAccum = 0;
    perfFrames = 0;
    perfJsAccum = 0;
  }

  if (renderer.xr.isPresenting) {
    if (placementCountdown > 0) {
      placementCountdown--;
      if (placementCountdown === 0) {
        placeArenaInFrontOfUser(renderer.xr.getCamera(), true);
      }
    }
    updateHandsAndControllers(renderer.xr.getCamera(), dt);
  } else {
    controls.update();
  }

  const activeCam = renderer.xr.isPresenting ? renderer.xr.getCamera() : camera;
  if (phase === 'exec' && sim) {
    if (!execPaused) {
      execAcc += dt * execSpeed;
      let steps = 0;
      let running = true;
      while (execAcc >= TICK && steps < 40) {
        running = sim.step(TICK);
        execAcc -= TICK;
        steps++;
        drainEvents();
        if (!running) break;
      }
      if (!running) finishExecution();
      world.syncAll(dt * execSpeed, null);
    } else {
      world.syncAll(0, null);
    }
  } else if (phase === 'setup') {
    setupMenu.animate(dt, elapsed);
  } else if (sim) {
    if (phase === 'plan') {
      planner.syncHandles(sim, viewerTeam, selectedId, activeGrab?.robotId ?? null, elapsed, activeCam, tool, perfText);
      if (planSyncDirty) {
        world.syncAll(0, world.visibleSet, viewerTeam);
        planSyncDirty = false;
      }
    } else if (planSyncDirty) {
      world.syncAll(0, null);
      planSyncDirty = false;
    }
  }
  if (matchOverGroup.visible) {
    const c = activeCam.cameras?.[0] || activeCam;
    const wp = new THREE.Vector3();
    c.getWorldPosition(wp);
    matchOverGroup.lookAt(wp.x, wp.y - 0.04, wp.z);
  }
  if (phase !== 'setup') {
    world.updateMR(phase === 'exec' && !execPaused ? dt * Math.min(execSpeed, 2) : dt, activeCam);
  }
  const pillRes = palmHud.updateAnchor(
    hands,
    controllers,
    activeCam,
    !!((activeGrab && activeGrab.kind !== 'setup_drag') || twoHandGrab),
    dt,
    renderer.xr.isPresenting,
    phase
  );
  if (pillRes === 'open_menu') {
    audio.ui('ok');
  } else if (pillRes) {
    handleHudButton(pillRes);
  }
  palmHud.stepAnimations(dt);
  planner.stepAnimations(dt);
  confirmDialog.stepAnimations(dt);
  palmHud.updateState({
    phase,
    sim,
    viewerTeam: viewerTeam,
    selectedId,
    tool,
    execPaused,
    execSpeed,
    pullTelemetry,
    hintText,
    perfText,
    matchCfg,
    musicEnabled: music.enabled,
  });

  renderer.render(scene, camera);
  perfJsAccum += performance.now() - frameT0;
});
