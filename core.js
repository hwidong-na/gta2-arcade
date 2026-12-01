/*!
 * NEON CITY RUN — GTA2 감성 탑다운 아케이드
 * core.js — 상수/수학/도시 생성/차량 스펙/게임 상태 생성/입력 API
 * 외부 의존성 0. 브라우저에서는 window.GTA, Node에서는 module.exports 로 노출.
 */
(function (global) {
  'use strict';

  const G = global.GTA || (global.GTA = {});

  /* ───────────────────────── 수학 유틸 ───────────────────────── */
  const PI = Math.PI;
  const TAU = PI * 2;

  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const lerp = (a, b, t) => a + (b - a) * t;
  const dist2 = (ax, ay, bx, by) => {
    const dx = ax - bx, dy = ay - by;
    return dx * dx + dy * dy;
  };
  const dist = (ax, ay, bx, by) => Math.sqrt(dist2(ax, ay, bx, by));
  const norm = (a) => {
    a = (a + PI) % TAU;
    if (a < 0) a += TAU;
    return a - PI;
  };
  const angleTo = (ax, ay, bx, by) => Math.atan2(by - ay, bx - ax);
  const lerpAngle = (a, b, t) => a + norm(b - a) * t;
  const rand = (a, b) => a + Math.random() * (b - a);
  const randInt = (a, b) => Math.floor(rand(a, b + 1));
  const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];

  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  /* ───────────────────────── 도시 상수 ───────────────────────── */
  // 도로 중심선 간격 = BLOCK + ROAD_W, 도시 = GRID x GRID 블록
  const ROAD_W = 200;
  const BLOCK = 560;
  const GRID = 7;
  const SIDEWALK = 44;
  const LANE = 50;                    // 도로 중심선에서 차선까지
  const WORLD_SIZE = GRID * BLOCK + (GRID + 1) * ROAD_W; // 5520
  const axis = (i) => ROAD_W / 2 + i * (BLOCK + ROAD_W);
  const blockX = (b) => ROAD_W + b * (BLOCK + ROAD_W);
  const blockY = (b) => ROAD_W + b * (BLOCK + ROAD_W);

  /* ───────────────────────── 차량 스펙 ───────────────────────── */
  // accel/drag 는 최고속도에 수렴하도록 drag = accel / maxSpeed
  const VEHICLE_TYPES = {
    sedan: { name: '세단', maxSpeed: 300, accel: 660, handling: 2.55, grip: 9.0, hp: 100, mass: 1.0, w: 44, h: 82, weight: 30, palette: ['#4fb8e8', '#dfe6ee', '#5b7ea8', '#8fd3a8', '#c9d3dd'] },
    sports: { name: '스포츠카', maxSpeed: 430, accel: 980, handling: 3.05, grip: 7.4, hp: 78, mass: 0.92, w: 44, h: 84, weight: 12, palette: ['#ff3ea5', '#ffb23e', '#7cf7ff', '#b06bff'] },
    taxi: { name: '택시', maxSpeed: 292, accel: 640, handling: 2.35, grip: 9.2, hp: 104, mass: 1.05, w: 46, h: 84, weight: 16, palette: ['#ffd23f'] },
    truck: { name: '트럭', maxSpeed: 240, accel: 430, handling: 1.95, grip: 8.2, hp: 185, mass: 2.3, w: 58, h: 112, weight: 10, palette: ['#d8d2c4', '#9aa3ad', '#c98b5a'] },
    police: { name: '경찰차', maxSpeed: 352, accel: 800, handling: 2.85, grip: 8.6, hp: 132, mass: 1.15, w: 48, h: 90, weight: 0, palette: ['#eaf3ff'] },
    interceptor: { name: '고속 인터셉터', maxSpeed: 412, accel: 1060, handling: 3.0, grip: 8.8, hp: 120, mass: 1.05, w: 46, h: 92, weight: 0, palette: ['#1d2b45'] },
    swat: { name: 'SWAT 장갑차', maxSpeed: 320, accel: 590, handling: 2.15, grip: 9.6, hp: 340, mass: 3.0, w: 62, h: 118, weight: 0, palette: ['#3a4a3f'] }
  };
  const CIVILIAN_TYPES = ['sedan', 'sports', 'taxi', 'truck'];

  /* ───────────────────────── 무기 스펙 ───────────────────────── */
  const WEAPONS = {
    fist: { name: '주먹', dmg: 8, rate: 0.42, ammo: Infinity, speed: 0, range: 34, auto: false },
    pistol: { name: '권총', dmg: 15, rate: 0.22, ammo: 60, speed: 880, spray: 0.035, auto: true },
    smg: { name: '기관단총', dmg: 9, rate: 0.085, ammo: 140, speed: 940, spray: 0.075, auto: true },
    rocket: { name: '로켓', dmg: 70, rate: 0.95, ammo: 3, speed: 520, spray: 0.01, auto: false, explosive: true }
  };

  const PICKUP_TYPES = {
    pistol: { label: '권총', color: '#9fe8ff' },
    smg: { label: '기관단총', color: '#ffd166' },
    rocket: { label: '로켓', color: '#ff5a4d' },
    armor: { label: '방탄복', color: '#7cf7ff' },
    repair: { label: '수리 키트', color: '#8ef58a' }
  };

  /* ───────────────────────── 고체(건물) 공간 해시 ───────────────────────── */
  const CELL = 300;
  function SolidGrid() {
    this.map = new Map();
  }
  SolidGrid.prototype.key = function (cx, cy) { return cx + ':' + cy; };
  SolidGrid.prototype.add = function (r) {
    const x0 = Math.floor(r.x / CELL), x1 = Math.floor((r.x + r.w) / CELL);
    const y0 = Math.floor(r.y / CELL), y1 = Math.floor((r.y + r.h) / CELL);
    for (let cx = x0; cx <= x1; cx++) {
      for (let cy = y0; cy <= y1; cy++) {
        const k = this.key(cx, cy);
        let arr = this.map.get(k);
        if (!arr) this.map.set(k, (arr = []));
        arr.push(r);
      }
    }
  };
  SolidGrid.prototype.query = function (x, y, radius, out) {
    out = out || [];
    out.length = 0;
    const cx = Math.floor(x / CELL), cy = Math.floor(y / CELL);
    const span = Math.max(1, Math.ceil(radius / CELL));
    const r2 = radius * radius;
    for (let i = cx - span; i <= cx + span; i++) {
      for (let j = cy - span; j <= cy + span; j++) {
        const arr = this.map.get(this.key(i, j));
        if (!arr) continue;
        for (let n = 0; n < arr.length; n++) {
          const r = arr[n];
          // 셀 근사가 아니라 실제 거리로 걸러낸다
          const dx = Math.max(r.x - x, 0, x - (r.x + r.w));
          const dy = Math.max(r.y - y, 0, y - (r.y + r.h));
          if (dx * dx + dy * dy <= r2 && out.indexOf(r) < 0) out.push(r);
        }
      }
    }
    return out;
  };

  /* ───────────────────────── 도시 생성 ───────────────────────── */
  function rect(x, y, w, h) { return { x, y, w, h }; }

  function createCity(seed) {
    const rng = mulberry32(seed || 1337);
    const R = (a, b) => a + rng() * (b - a);
    const RI = (a, b) => Math.floor(R(a, b + 1));
    const city = {
      size: WORLD_SIZE,
      grid: GRID,
      roadW: ROAD_W,
      block: BLOCK,
      sidewalk: SIDEWALK,
      axisRoads: [],
      blocks: [],
      buildings: [],
      trees: [],
      lamps: [],
      neon: [],
      phoneBooths: [],
      parkedCars: [],
      solids: new SolidGrid(),
      paynspray: null,
      pickups: []
    };
    for (let i = 0; i <= GRID; i++) city.axisRoads.push(axis(i));

    const SPECIAL = {};
    SPECIAL[[1, 5]] = 'paynspray';
    SPECIAL[[5, 2]] = 'park';
    SPECIAL[[3, 3]] = 'park';
    SPECIAL[[0, 6]] = 'parking';
    SPECIAL[[6, 1]] = 'parking';
    SPECIAL[[4, 6]] = 'parking';
    SPECIAL[[2, 0]] = 'plaza';

    for (let by = 0; by < GRID; by++) {
      for (let bx = 0; bx < GRID; bx++) {
        const x = blockX(bx), y = blockY(by);
        const special = SPECIAL[[bx, by]] || null;
        let kind = special;
        if (!kind) {
          const r = rng();
          kind = r < 0.12 ? 'park' : r < 0.22 ? 'parking' : r < 0.26 ? 'plaza' : 'city';
        }
        const b = { bx, by, x, y, w: BLOCK, h: BLOCK, kind, buildings: [], trees: [] };
        city.blocks.push(b);

        const inner = {
          x: x + SIDEWALK, y: y + SIDEWALK,
          w: BLOCK - SIDEWALK * 2, h: BLOCK - SIDEWALK * 2
        };

        if (kind === 'city') {
          // 1~3개 건물로 분할
          const rows = rng() < 0.25 ? 1 : 2;
          const cols = rng() < 0.3 ? 1 : 2;
          const gap = 18;
          const cw = (inner.w - gap * (cols - 1)) / cols;
          const ch = (inner.h - gap * (rows - 1)) / rows;
          for (let r = 0; r < rows; r++) {
            for (let c = 0; c < cols; c++) {
              if (rng() < 0.07 && (rows > 1 || cols > 1)) continue; // 가끔 빈 터
              const shrink = R(0, 10);
              const bl = rect(
                Math.round(inner.x + c * (cw + gap) + shrink),
                Math.round(inner.y + r * (ch + gap) + shrink),
                Math.round(cw - shrink * 2),
                Math.round(ch - shrink * 2)
              );
              bl.height = Math.round(R(24, 78));
              bl.color = pickRng(rng, ['#3a4266', '#434b73', '#353e5e', '#4a416e', '#333f5c', '#4b5079', '#3f4760']);
              bl.roof = pickRng(rng, ['#252b45', '#2c3450', '#20263c', '#2e2748']);
              bl.neon = rng() < 0.6 ? pickRng(rng, ['#ff3ea5', '#39f5ff', '#b06bff', '#ffd23f', '#5cff9d', '#ff8a3d']) : null;
              bl.windows = rng() < 0.8;
              bl.seed = Math.floor(rng() * 1000);
              bl.roofTint = pickRng(rng, ['#2b3350', '#333b5c', '#2a2f4a', '#3a3157']);
              addBuilding(city, bl);
              b.buildings.push(bl);
            }
          }
        } else if (kind === 'park') {
          b.trees = [];
          const n = RI(4, 8);
          for (let i = 0; i < n; i++) {
            const t = { x: inner.x + R(30, inner.w - 30), y: inner.y + R(30, inner.h - 30), r: R(16, 30), tint: rng() };
            b.trees.push(t);
            city.trees.push(t);
          }
        } else if (kind === 'parking') {
          const n = RI(3, 6);
          for (let i = 0; i < n; i++) {
            city.parkedCars.push({
              x: inner.x + 40 + (i % 3) * 150,
              y: inner.y + 60 + Math.floor(i / 3) * 190,
              angle: PI / 2,
              type: pickRng(rng, CIVILIAN_TYPES)
            });
          }
        } else if (kind === 'paynspray') {
          const bl = rect(inner.x + 40, inner.y + 40, inner.w - 80, inner.h - 80);
          bl.height = 40;
          bl.color = '#1f2a3d';
          bl.roof = '#2f8fbf';
          bl.neon = '#39f5ff';
          bl.garage = true;
          addBuilding(city, bl);
          b.buildings.push(bl);
          // 정비소 마커: 건물 앞 인도 쪽
          const marker = rect(b.x + BLOCK / 2 - 78, b.y + BLOCK - SIDEWALK - 96, 156, 132);
          city.paynspray = { block: b, building: bl, marker, cooldown: 0 };
        }

        // 길가에 세워둔 차 (인도 가장자리, 도로 방향 주차)
        if (rng() < 0.4) {
          const side = RI(0, 3);
          const cx = side === 0 ? b.x + rng() * BLOCK
            : side === 1 ? b.x + BLOCK - rng() * BLOCK
              : b.x + BLOCK / 2 + (rng() - 0.5) * BLOCK * 0.5;
          const cy = side === 0 ? b.y + 16
            : side === 1 ? b.y + 16
              : side === 2 ? b.y + 16 : b.y + BLOCK - 16;
          const angle = side === 3 ? -PI / 2 : PI / 2;
          city.parkedCars.push({ x: cx, y: cy, angle, type: pickRng(rng, CIVILIAN_TYPES) });
        }

        // 공중전화 박스 (블록 네 모서리에 가끔)
        for (let k = 0; k < 4; k++) {
          if (rng() < 0.18) {
            const px = b.x + (k % 2 ? BLOCK - 18 : 18);
            const py = b.y + (k < 2 ? 18 : BLOCK - 18);
            city.phoneBooths.push({ x: px, y: py, w: 20, h: 26 });
          }
        }
      }
    }

    // 가로등 & 네온 (도로변)
    for (let i = 0; i <= GRID; i++) {
      for (let j = 0; j < GRID; j++) {
        city.lamps.push({ x: axis(i) + 118, y: blockY(j) + 30, lx: axis(i), ly: blockY(j) + 30 });
        city.lamps.push({ x: blockX(j) + 30, y: axis(i) + 118, lx: blockX(j) + 30, ly: axis(i) });
      }
    }

    // 도로 데칼(맨홀/아스팔트 패치/물웅덩이)
    city.decals = [];
    for (let i = 0; i <= GRID; i++) {
      for (let j = 0; j <= GRID; j++) {
        for (let k = 0; k < 2; k++) {
          const horiz = rng() < 0.5;
          const off = (rng() < 0.5 ? -1 : 1) * (20 + rng() * 60);
          const along = rng() * 300 - 150;
          city.decals.push({
            x: axis(i) + (horiz ? along : off),
            y: axis(j) + (horiz ? off : along),
            r: 6 + rng() * 5,
            kind: rng() < 0.55 ? 'manhole' : rng() < 0.6 ? 'patch' : 'puddle'
          });
        }
      }
    }

    // 무기/아이템 픽업 (인도 위 고정 위치 + 약간의 랜덤)
    const spots = [];
    for (let i = 0; i < 7; i++) {
      const b = city.blocks[Math.floor(rng() * city.blocks.length)];
      spots.push({ x: b.x + R(20, BLOCK - 20), y: b.y + (rng() < 0.5 ? 20 : BLOCK - 20) });
    }
    const kinds = ['pistol', 'smg', 'rocket', 'armor', 'repair', 'smg', 'armor'];
    spots.forEach((s, i) => {
      city.pickups.push({ x: s.x, y: s.y, kind: kinds[i], alive: true, timer: 0, bob: rng() * TAU });
    });

    return city;
  }

  function pickRng(rng, arr) { return arr[Math.floor(rng() * arr.length)]; }

  function addBuilding(city, b) {
    city.buildings.push(b);
    city.solids.add(b);
  }

  /* ───────────────────────── 도로 질의 ───────────────────────── */
  // 위치가 도로 위인지
  function onRoad(city, x, y) {
    const near = (v) => {
      const i = Math.round((v - ROAD_W / 2) / (BLOCK + ROAD_W));
      return Math.abs(v - axis(clamp(i, 0, GRID))) <= ROAD_W / 2;
    };
    return near(x) || near(y);
  }

  function nearestRoadPoint(city, x, y) {
    // 가로 도로(축 y) / 세로 도로(축 x) 중 더 가까운 도로에 점을 투영한다.
    const bi = clamp(Math.round((x - ROAD_W / 2) / (BLOCK + ROAD_W)), 0, GRID);
    const bj = clamp(Math.round((y - ROAD_W / 2) / (BLOCK + ROAD_W)), 0, GRID);
    const dx = Math.abs(x - axis(bi)), dy = Math.abs(y - axis(bj));
    if (dy <= dx) return { x, y: axis(bj) };   // 가로 도로 위
    return { x: axis(bi), y };                 // 세로 도로 위
  }

  /* ───────────────────────── 차량 생성 ───────────────────────── */
  let idSeq = 1;
  function makeVehicle(type, x, y, angle, kind) {
    const t = VEHICLE_TYPES[type] || VEHICLE_TYPES.sedan;
    return {
      id: idSeq++,
      type,
      kind: kind || (type === 'police' ? 'police' : type === 'interceptor' ? 'police' : type === 'swat' ? 'police' : 'civil'),
      name: t.name,
      x, y, angle: angle || 0,
      vx: 0, vy: 0,
      w: t.w, h: t.h,
      hp: t.hp, maxHp: t.hp,
      color: t.palette[Math.floor(Math.random() * t.palette.length)],
      driver: 'none',          // 'npc' | 'player' | 'none'
      ai: 'idle',              // 'idle' | 'traffic' | 'chase' | 'ram' | 'parked'
      throttle: 0, steer: 0, handbrake: false,
      skid: 0,
      dead: false,
      burning: 0,
      explodeTimer: 0,
      siren: 0,
      light: 0,
      // 렌더용 상태 (game.js 가 읽는다)
      brakeVis: 0, revVis: 0, throttleVis: 0, drift: 0, exTimer: 0,
      lastImpact: -1,
      aiState: null,
      armorTires: 0
    };
  }

  /* ───────────────────────── 게임 상태 생성 ───────────────────────── */
  function createGame(opts) {
    opts = opts || {};
    const seed = opts.seed || 20261201;
    idSeq = 1;
    const city = createCity(seed);
    const startBlock = city.blocks[3 * GRID + 3];
    const startX = startBlock.x + BLOCK / 2;
    const startY = startBlock.y + BLOCK - SIDEWALK / 2;

    const state = {
      version: 1,
      seed,
      city,
      time: 0,
      paused: false,
      over: false,
      player: {
        x: startX, y: startY, angle: -PI / 2, vx: 0, vy: 0,
        speed: 168, radius: 12,
        health: 100, armor: 0, maxHealth: 100,
        vehicleId: null, weapon: 'pistol', ammo: { pistol: 60, smg: 0, rocket: 0 },
        fireTimer: 0, aimAngle: -PI / 2, aiming: false,
        dead: false, deadTimer: 0, muzzle: 0, hitFlash: 0
      },
      vehicles: [],
      peds: [],
      bullets: [],
      fx: [],
      marks: [],
      scorches: [],
      spikes: [],
      pickups: city.pickups.map((p) => Object.assign({}, p)),
      events: [],
      wanted: { level: 0, heat: 0, evadeTimer: 0, seenTimer: 0, spawnTimer: 0, starFlash: 0 },
      money: 0,
      score: 0,
      kills: 0,
      combo: { mult: 1, timer: 0 },
      camera: { x: startX, y: startY, zoom: 1, shake: 0 },
      input: {
        up: false, down: false, left: false, right: false,
        fire: false, space: false, enterLatch: false, aimAngle: null,
        mouseFire: false
      },
      stats: { frames: 0, lastDt: 0, fps: 60, driveTime: 0, distance: 0, jailbreaks: 0, explosions: 0 },
      messages: []
    };

    // 시작 차량 (플레이어 옆 세단)
    const starter = makeVehicle('sports', startX + 70, startY - 30, -PI / 2, 'civil');
    starter.color = '#ff3ea5';
    starter.ai = 'parked';
    state.vehicles.push(starter);

    // 주차장에 세워둔 차량
    city.parkedCars.forEach((p) => {
      const v = makeVehicle(p.type, p.x, p.y, p.angle, 'civil');
      v.ai = 'parked';
      state.vehicles.push(v);
    });

    // 교통 차량
    for (let i = 0; i < 26; i++) spawnTraffic(state, true);
    // 보행자
    for (let i = 0; i < 46; i++) spawnPed(state, true);

    return state;
  }

  /* ───────────────────────── NPC 스폰 ───────────────────────── */
  function randomRoadPose(state, awayFrom, minD, maxD) {
    const city = state.city;
    for (let tries = 0; tries < 40; tries++) {
      const horiz = Math.random() < 0.5;
      const i = Math.floor(Math.random() * (GRID + 1));
      const along = Math.random() * WORLD_SIZE;
      const x = horiz ? along : axis(i);
      const y = horiz ? axis(i) : along;
      if (awayFrom) {
        const d = dist(x, y, awayFrom.x, awayFrom.y);
        if (d < (minD || 0) || d > (maxD || 1e9)) continue;
      }
      if (city.solids.query(x, y, 40).length) continue;
      return { x, y, angle: horiz ? (Math.random() < 0.5 ? 0 : PI) : (Math.random() < 0.5 ? PI / 2 : -PI / 2) };
    }
    return { x: axis(1), y: axis(1), angle: 0 };
  }

  function spawnTraffic(state, anywhere) {
    const p = anywhere
      ? randomRoadPose(state)
      : randomRoadPose(state, state.player, 900, 2200);
    const type = pick(CIVILIAN_TYPES);
    const v = makeVehicle(type, p.x, p.y, p.angle, 'civil');
    v.ai = 'traffic';
    v.driver = 'npc';
    v.vx = Math.cos(p.angle) * 90;
    v.vy = Math.sin(p.angle) * 90;
    v.aiState = { node: null, waypoint: null, cruise: rand(110, 175), patience: 0 };
    state.vehicles.push(v);
    return v;
  }

  function spawnPed(state, anywhere) {
    const city = state.city;
    let x, y;
    if (anywhere) {
      const b = city.blocks[Math.floor(Math.random() * city.blocks.length)];
      x = b.x + (Math.random() < 0.5 ? rand(10, SIDEWALK - 8) : BLOCK - rand(10, SIDEWALK - 8));
      y = b.y + rand(20, BLOCK - 20);
      if (Math.random() < 0.5) { const t = x; x = b.x + rand(20, BLOCK - 20); y = b.y + (t < b.x + BLOCK / 2 ? rand(10, SIDEWALK - 8) : BLOCK - rand(10, SIDEWALK - 8)); }
    } else {
      const p = randomRoadPose(state, state.player, 700, 1800);
      x = p.x; y = p.y;
    }
    const ped = {
      id: idSeq++,
      x, y, angle: rand(0, TAU),
      speed: rand(52, 84),
      baseSpeed: 0,
      radius: 9,
      type: 'ped',
      health: 26,
      state: 'walk',
      target: null,
      weapon: null,
      fireTimer: 0,
      cool: rand(0, 0.6),
      dead: false,
      panic: 0,
      knocked: 0,
      color: pick(['#f2c7a0', '#d9a066', '#ffd9b3', '#b07b5a']),
      shirt: pick(['#ff6b6b', '#6bd3ff', '#ffd166', '#9b8cff', '#8ef58a', '#ff8ad1', '#e8e8e8']),
      strength: 1
    };
    ped.baseSpeed = ped.speed;
    state.peds.push(ped);
    return ped;
  }

  function spawnCop(state, x, y, opts) {
    opts = opts || {};
    const ped = spawnPed(state, false);
    ped.x = x; ped.y = y;
    ped.type = 'cop';
    ped.health = opts.swat ? 90 : 55;
    ped.speed = opts.swat ? 118 : 104;
    ped.baseSpeed = ped.speed;
    ped.weapon = opts.swat ? 'smg' : 'pistol';
    ped.shirt = opts.swat ? '#1b2a22' : '#dfe9ff';
    ped.state = 'hunt';
    ped.losTimer = 0;
    return ped;
  }

  function spawnPoliceCars(state, level) {
    const n = level >= 4 ? 3 : level >= 3 ? 2 : level >= 2 ? 2 : 1;
    const created = [];
    for (let i = 0; i < n; i++) {
      const p = randomRoadPose(state, state.player, 750, 1400);
      const roll = Math.random();
      let type = 'police';
      if (level >= 4 && roll < 0.35) type = 'swat';
      else if (level >= 3 && roll < 0.4) type = 'interceptor';
      const v = makeVehicle(type, p.x, p.y, p.angle, 'police');
      v.ai = 'chase';
      v.driver = 'npc';
      v.siren = 1;
      v.vx = Math.cos(p.angle) * 150;
      v.vy = Math.sin(p.angle) * 150;
      v.aiState = { stuck: 0, aiming: 0, dismounted: false };
      state.vehicles.push(v);
      created.push(v);
    }
    return created;
  }

  // ★3+: 길목에 스파이크/바리케이드
  function spawnBarricade(state) {
    const p = state.player;
    const veh = getVehicle(state, p.vehicleId);
    const heading = veh ? veh.angle : p.angle;
    const ahead = 620;
    const tx = p.x + Math.cos(heading) * ahead;
    const ty = p.y + Math.sin(heading) * ahead;
    const rp = nearestRoadPoint(state.city, tx, ty);
    const along = Math.abs(Math.cos(heading)) > 0.5 ? 0 : 1;
    const spikes = {
      x: rp.x + (along ? 0 : -LANE),
      y: rp.y + (along ? -LANE : 0),
      angle: heading,
      w: along ? 46 : 150,
      h: along ? 150 : 46,
      life: 26
    };
    // 플레이어 바로 위에 깔지 않도록
    if (dist(spikes.x, spikes.y, p.x, p.y) < 180) return null;
    if (state.city.solids.query(spikes.x, spikes.y, 30).length) return null;
    state.spikes.push(spikes);
    return spikes;
  }

  /* ───────────────────────── 조회 헬퍼 ───────────────────────── */
  function getVehicle(state, id) {
    if (id == null) return null;
    for (let i = 0; i < state.vehicles.length; i++) if (state.vehicles[i].id === id) return state.vehicles[i];
    return null;
  }

  function playerVehicle(state) { return getVehicle(state, state.player.vehicleId); }

  function nearestVehicle(state, x, y, maxD) {
    let best = null, bestD = (maxD || 70) * (maxD || 70);
    for (let i = 0; i < state.vehicles.length; i++) {
      const v = state.vehicles[i];
      if (v.dead) continue;
      const d = dist2(x, y, v.x, v.y) - Math.max(v.w, v.h) * 0.15;
      if (d < bestD) { bestD = d; best = v; }
    }
    return best;
  }

  function addEvent(state, text, kind) {
    state.events.push({ text, kind: kind || 'info', t: state.time });
    if (state.events.length > 8) state.events.shift();
  }

  /* ───────────────────────── 입력 매핑 ───────────────────────── */
  const KEYMAP = {
    ArrowUp: 'up', KeyW: 'up',
    ArrowDown: 'down', KeyS: 'down',
    ArrowLeft: 'left', KeyA: 'left',
    ArrowRight: 'right', KeyD: 'right',
    KeyE: 'enter', KeyF: 'enter',
    KeyQ: 'weapon',
    Space: 'space',
    ShiftLeft: 'fire', ShiftRight: 'fire',
    KeyM: 'mute',
    KeyC: 'zoom',
    KeyP: 'pause'
  };

  function setKey(state, code, down) {
    const action = KEYMAP[code];
    if (!action) return null;
    const inp = state.input;
    switch (action) {
      case 'up': inp.up = down; break;
      case 'down': inp.down = down; break;
      case 'left': inp.left = down; break;
      case 'right': inp.right = down; break;
      case 'fire': inp.fire = down; break;
      case 'space': inp.space = down; if (down) inp.fire = true; break;
      case 'enter': if (down) inp.enterLatch = true; break;
      default: break;
    }
    return action;
  }

  // 터치 버튼도 같은 경로를 쓴다
  function setButton(state, name, down) {
    const inp = state.input;
    switch (name) {
      case 'up': case 'down': case 'left': case 'right': inp[name] = down; break;
      case 'fire': inp.fire = down; break;
      case 'brake': inp.space = down; break;
      case 'enter': if (down) inp.enterLatch = true; break;
      case 'weapon': if (down) inp.enterLatch = false; state.input.switchWeaponLatch = true; break;
      default: break;
    }
    return name;
  }

  function isMobileUA(ua) {
    if (!ua) return false;
    return /Android|iPhone|iPad|iPod|Mobile|Silk|Kindle|BlackBerry|Opera Mini|IEMobile/i.test(ua);
  }

  /* ───────────────────────── 내보내기 ───────────────────────── */
  Object.assign(G, {
    PI, TAU, clamp, lerp, dist, dist2, angleTo, norm, lerpAngle, rand, randInt, pick, mulberry32,
    ROAD_W, BLOCK, GRID, SIDEWALK, LANE, WORLD_SIZE, axis, blockX, blockY,
    VEHICLE_TYPES, CIVILIAN_TYPES, WEAPONS, PICKUP_TYPES, KEYMAP,
    SolidGrid, createCity, onRoad, nearestRoadPoint, addBuilding,
    makeVehicle, createGame, spawnTraffic, spawnPed, spawnCop, spawnPoliceCars,
    spawnBarricade, randomRoadPose, getVehicle, playerVehicle, nearestVehicle, addEvent,
    setKey, setButton, isMobileUA,
    rect
  });
  if (typeof module === 'object' && module.exports) module.exports = G;
})(typeof globalThis !== 'undefined' ? globalThis : this);
