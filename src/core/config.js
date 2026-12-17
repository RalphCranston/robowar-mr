// Global game configuration: robot chassis, weapons, modes, map themes and tuning constants.

export const TICK = 1 / 60;            // fixed simulation step (seconds)
export const WALL_H = 2.4;             // full wall height (world units)
export const LOW_H = 0.75;             // low cover (crate / barrier) height
export const ROBOT_RADIUS = 0.32;
export const SIGHT_RANGE = 18;         // tuned for 40x40 tactical arenas
export const GRAVITY = 9.8;
export const TURN_RATE = Math.PI * 2.2; // rad/s body turn speed
export const BUDGET = 1000;
export const MAX_ROBOTS = 6;
export const MAP_SIZE = 40;            // 40x40 Standard tactical arena
export const MAP_SIZES = {
  standard: { size: 40, name: 'Standard (40×40)', desc: 'Classic 2-team tactical arena.' },
  large:    { size: 56, name: 'Large (56×56)',    desc: 'Expansive 4-team battlefield (+96% area).' },
};

export const TILE = { FLOOR: 0, WALL: 1, CRATE: 2, PIT: 3 };
export const CRATE_HP = 70;

export const STORM_DIRECTIONS = [
  'Top', 'TopLeft', 'Left', 'BottomLeft', 'Bottom', 'BottomRight', 'Right', 'TopRight'
];
export const STORM_COLLAPSE_TIME = 3.0; // seconds into execution before red zone collapses into a pit of spikes
export const AIRSTRIKE_RADIUS = 7.1;    // ~10% of 40x40 map area (pi * 7.1^2 ~= 158.4 tiles / 1600)
export const ELECTROBOT_RANGE = 3.45;   // Expanded by 30% (2.65 * 1.3 ~= 3.45 tiles half-extent)
export const ELECTROBOT_COOLDOWN = 2.1; // Reduced by 30% (3.0s * 0.7 = 2.1s between electric bolt zaps)
export const ELECTROBOT_DMG_FRAC = 0.20; // 20% of target maxHp per zap

export const MAP_THEMES = {
  suburbs: {
    name: 'Rust Belt Suburb',
    desc: 'Run-down American suburbs, trailer park, cracked streets & junk cars.',
  },
  japan: {
    name: 'Sakura Valley',
    desc: 'Rural Japanese village in Spring with blooming cherry trees & wooden bridges.',
  },
  oilrig: {
    name: 'Deepwater Rig-09',
    desc: 'Flaming offshore oil rig in the ocean with derricks, fuel tanks & steel catwalks.',
  },
  office: {
    name: 'Office Floor',
    desc: 'Ceiling-less corporate skyscraper floor with offices, hallways, conference room & breakroom.',
  },
  random: {
    name: 'Random Theater',
    desc: 'Selects one of the four arenas at random based on the match seed.',
  },
};

export const WEAPONS = {
  smg: {
    name: 'Pulse SMG', kind: 'bullet', damage: 6, interval: 0.11, shots: 8,
    spread: 4.5, range: 12, aimTime: 0.15, tracer: 0xffd27a, sound: 'smg',
  },
  mg: {
    name: 'Rotary MG', kind: 'bullet', damage: 7, interval: 0.085, shots: 12,
    spread: 3.2, range: 16, aimTime: 0.35, tracer: 0xffb347, sound: 'mg',
  },
  rifle: {
    name: 'Rail Rifle', kind: 'bullet', damage: 52, interval: 1.25, shots: 2,
    spread: 0.35, range: 32, aimTime: 0.7, tracer: 0x8fd8ff, sound: 'rifle',
  },
  grenade: {
    name: 'Grenade Launcher', kind: 'grenade', damage: 48, radius: 2.0, interval: 1.0,
    shots: 1, range: 15, aimTime: 0.45, ammo: 10, scatter: 0.06, sound: 'thump',
  },
  rocket: {
    name: 'Rocket Pod', kind: 'rocket', damage: 64, radius: 1.6, interval: 1.12,
    shots: 1, range: 22, aimTime: 0.36, ammo: 6, spread: 1.1, speed: 28.0, sound: 'rocket',
  },
  hound_bomb: {
    name: 'Contact Detonator', kind: 'melee', damage: 48, radius: 2.0, interval: 0.1,
    shots: 1, range: 1.0, aimTime: 0, sound: 'explosion',
  },
  tesla: {
    name: 'Tesla Arc', kind: 'tesla', damage: 28, interval: 2.1, shots: 1,
    spread: 0, range: 3.45, aimTime: 0.05, tracer: 0x55ddff, sound: 'zap',
  },
};

export const CLASSES = {
  scout: {
    name: 'Scout', hp: 80, speed: 2.9, cost: 120, weapon: 'smg', height: 1.35,
    desc: 'Fast, lightly armored skirmisher. Ideal for grabbing flags and hostages.',
  },
  gunner: {
    name: 'Gunner', hp: 140, speed: 2.0, cost: 200, weapon: 'mg', height: 1.55,
    desc: 'Heavy chassis with a rotary machine gun. Suppresses everything in front of it.',
  },
  sniper: {
    name: 'Sniper', hp: 90, speed: 1.85, cost: 220, weapon: 'rifle', height: 1.5,
    desc: 'Long-range rail rifle. Devastating when crouched and still.',
  },
  grenadier: {
    name: 'Grenadier', hp: 115, speed: 1.9, cost: 220, weapon: 'grenade', height: 1.5,
    desc: 'Lobs high-arc impact grenades over buildings & walls. Limited ammunition.',
  },
  rocketeer: {
    name: 'Rocketeer', hp: 125, speed: 1.75, cost: 260, weapon: 'rocket', height: 1.6,
    desc: 'Shoulder rocket pod (+20% faster fire rate). High explosive, direct fire, scarce ammo.',
  },
  robohound: {
    name: 'RoboHound', hp: 75, speed: 1.75, cost: 0, weapon: 'hound_bomb', height: 0.95,
    desc: 'Autonomous 4-legged hunter-killer dog (Rocketeer speed, ~30% less armor). Hunts nearest enemy and explodes for 1 direct grenade hit.',
  },
  electrobot: {
    name: 'ElectroBot', hp: 145, speed: 0, cost: 0, weapon: 'tesla', height: 1.15,
    desc: 'Camouflaged stationary Tesla sentry (~30% more armor). Reveals itself and arcs electric zaps over obstacles (20% HP every 2.1s).',
  },
};

export const CLASS_ORDER = ['scout', 'gunner', 'sniper', 'grenadier', 'rocketeer'];

export const MODES = {
  survival: { name: 'Survival', desc: 'Destroy every enemy robot. Last team standing wins.' },
  storm: { name: 'Storm', desc: 'The arena collapses into a bottomless pit from a random direction each round. Evacuate the red zone and be the last team standing!' },
  ctf: { name: 'Capture the Flag', desc: 'Steal enemy flags and return them to your base while your own flag is home.' },
  hostage: { name: 'Hostage Rescue', desc: 'Civilian droids are held in the central compound. Reach them, then escort them back to your base.' },
  treasure: { name: 'Treasure Hunt', desc: 'Data cores are scattered around the arena. Collect the most.' },
};

export const TEAM_COLORS = [
  { name: 'Crimson', hex: 0xe8433a, css: '#e8433a' },
  { name: 'Cobalt', hex: 0x3a8ee8, css: '#3a8ee8' },
  { name: 'Viridian', hex: 0x3ad17a, css: '#3ad17a' },
  { name: 'Amber', hex: 0xf2b134, css: '#f2b134' },
  { name: 'Violet', hex: 0xa45cf0, css: '#a45cf0' },
  { name: 'Cyan', hex: 0x2fd6d6, css: '#2fd6d6' },
];

export const ROBOT_NAMES = [
  'Axle', 'Bolt', 'Cog', 'Dynamo', 'Ember', 'Flux', 'Gauge', 'Helix', 'Ion', 'Jolt',
  'Kilo', 'Lathe', 'Mosfet', 'Nitro', 'Ohm', 'Piston', 'Quark', 'Rivet', 'Servo', 'Torque',
  'Unit', 'Vector', 'Watt', 'Xenon', 'Yaw', 'Zener', 'Arc', 'Brick', 'Crank', 'Diode',
  'Echo', 'Fuse', 'Grit', 'Hex', 'Knurl', 'Lug', 'Mag', 'Nut', 'Oxide', 'Pulse',
];

export const STANCE_TIME = 0.4;
export const CROUCH_SPEED = 0.5;
export const FLAG_SPEED = 0.85;
export const HOSTAGE_SPEED = 2.6;
export const HOSTAGE_HP = 40;
