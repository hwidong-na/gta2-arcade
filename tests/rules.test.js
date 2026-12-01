/*!
 * NEON CITY RUN — 규칙/시뮬레이션 자동 테스트
 * 실행: node tests/rules.test.js
 */
'use strict';
const path = require('path');
const assert = require('assert');
const G = require(path.join(__dirname, '..', 'core.js'));
require(path.join(__dirname, '..', 'sim.js'));

let passed = 0, failed = 0;
const fails = [];

function test(name, fn) {
  try { fn(); passed++; console.log('  ✅ ' + name); }
  catch (err) { failed++; fails.push(name); console.log('  ❌ ' + name + '\n     ' + (err && err.message ? err.message : err)); }
}
function section(t) { console.log('\n▶ ' + t); }
function near(a, b, tol, msg) { assert.ok(Math.abs(a - b) <= tol, (msg || '') + ` (${a} vs ${b}, tol ${tol})`); }

// 깨끗한 상태: 교통/보행자 제거, 플레이어만 남긴다
function cleanGame(seed) {
  const st = G.createGame({ seed: seed || 4242 });
  st.vehicles.length = 0;
  st.peds.length = 0;
  return st;
}
function addCar(st, type, x, y, angle) {
  const v = G.makeVehicle(type, x, y, angle || 0, 'civil');
  v.ai = 'parked';
  st.vehicles.push(v);
  return v;
}
function putPlayerIn(st, v) {
  st.player.x = v.x; st.player.y = v.y;
  G.enterVehicle(st, v);
  return v;
}
function run(st, seconds) {
  const steps = Math.round(seconds * 60);
  for (let i = 0; i < steps; i++) G.tick(st, 1 / 60);
}

/* ─────────────────────────────────────────────────────────── */
console.log('NEON CITY RUN — 규칙 테스트');

section('1. 도시 생성');
const city = G.createCity(20261201);
test('도시 크기 = 7블록 + 8도로 (5520px)', () => {
  assert.strictEqual(city.size, 5520);
  assert.strictEqual(city.blocks.length, 49);
  assert.strictEqual(city.axisRoads.length, 8);
});
test('건물이 생성되고 충돌 그리드에 등록된다', () => {
  assert.ok(city.buildings.length > 40, '건물 수 ' + city.buildings.length);
  const b = city.buildings[0];
  const hits = city.solids.query(b.x + b.w / 2, b.y + b.h / 2, 10);
  assert.ok(hits.indexOf(b) >= 0, '건물이 solids 쿼리에 나온다');
});
test('공원·주차장·정비소 같은 특수 블록이 있다', () => {
  const kinds = city.blocks.map((b) => b.kind);
  assert.ok(kinds.indexOf('park') >= 0, '공원');
  assert.ok(kinds.indexOf('parking') >= 0, '주차장');
  assert.ok(city.paynspray && city.paynspray.marker, '정비소 마커');
});
test('도로 판정 / 가장 가까운 도로 스냅', () => {
  assert.ok(G.onRoad(city, G.axis(2), 300), '도로 위');
  const rp = G.nearestRoadPoint(city, 900, 1000);
  assert.ok(G.onRoad(city, rp.x, rp.y), '스냅 결과는 도로 위');
});
test('공중전화 박스/가로등 장식이 배치된다', () => {
  assert.ok(city.phoneBooths.length > 0, '전화박스 ' + city.phoneBooths.length);
  assert.ok(city.lamps.length > 0, '가로등 ' + city.lamps.length);
});

section('2. 차량 스펙 · 물리');
test('차종별 속도/핸들링/내구도가 다르다', () => {
  const V = G.VEHICLE_TYPES;
  assert.ok(V.sports.maxSpeed > V.sedan.maxSpeed, '스포츠 > 세단');
  assert.ok(V.sedan.maxSpeed > V.truck.maxSpeed, '세단 > 트럭');
  assert.ok(V.truck.hp > V.sedan.hp, '트럭 내구도 > 세단');
  assert.ok(V.sports.handling > V.truck.handling, '스포츠 핸들링 > 트럭');
});

test('가속하면 최고속도 근처까지 올라간다', () => {
  const st = cleanGame();
  const v = addCar(st, 'sedan', 600, G.axis(1), 0);
  putPlayerIn(st, v);
  st.input.up = true;
  run(st, 4);
  assert.ok(v.speed > G.VEHICLE_TYPES.sedan.maxSpeed * 0.85, '속도 ' + v.speed.toFixed(1));
  assert.ok(v.speed <= G.VEHICLE_TYPES.sedan.maxSpeed * 1.02, '최고속도 초과 없음');
});

test('조향하면 진행 방향이 바뀐다', () => {
  const st = cleanGame();
  const v = addCar(st, 'sports', 600, G.axis(1), 0);
  putPlayerIn(st, v);
  st.input.up = true;
  run(st, 1.2);
  const a0 = v.angle;
  st.input.right = true;
  run(st, 1.0);
  assert.ok(Math.abs(G.norm(v.angle - a0)) > 0.3, '각도 변화 ' + (v.angle - a0).toFixed(2));
});

test('핸드브레이크 선회 시 횡슬립 + 스키드 마크 + 연기가 생긴다', () => {
  const st = cleanGame();
  // 건물이 없는 가로 도로 한가운데에서 속도를 준 뒤 핸드브레이크 선회
  const v = addCar(st, 'sports', G.axis(1), G.axis(1), 0);
  putPlayerIn(st, v);
  v.vx = 340; v.vy = 0;
  st.input.up = true;
  run(st, 0.4);
  st.input.right = true; st.input.space = true;
  run(st, 0.55);
  assert.ok(Math.abs(v.lateral) > 30, '횡방향 속도 ' + (v.lateral || 0).toFixed(1));
  assert.ok(st.marks.length > 0, '스키드 마크 ' + st.marks.length);
  const smoke = st.fx.filter((f) => f.type === 'smoke').length;
  assert.ok(smoke > 0, '연기 파티클 ' + smoke);
});

test('건물에 부딪히면 감속 + 차체 손상 + 스파크', () => {
  const st = cleanGame();
  // 아래쪽이 뚫린(주변에 다른 건물이 없는) 건물을 고른다
  const b = st.city.buildings.find((x) =>
    st.city.solids.query(x.x + x.w / 2, x.y + x.h + 46, 46).length === 1);
  assert.ok(b, '충돌 테스트용 건물');
  const v = addCar(st, 'sports', b.x + b.w / 2, b.y + b.h + 46, -Math.PI / 2);
  putPlayerIn(st, v);
  v.vy = -320;
  run(st, 0.1);
  assert.ok(v.hp < v.maxHp, `HP ${v.hp.toFixed(1)} / ${v.maxHp}`);
  assert.ok(Math.abs(v.speed) < 160, '충돌 후 속도 ' + v.speed.toFixed(1));
  assert.ok(st.fx.some((f) => f.type === 'spark'), '스파크 파티클');
  assert.ok(st.camera.shake > 0, '화면 흔들림');
});

section('3. 탑승 / 하차 / 차 뺏기');
test('근처 차량에서 E → 탑승, 다시 E → 하차', () => {
  const st = cleanGame();
  const v = addCar(st, 'sedan', st.player.x + 40, st.player.y, 0);
  const near = G.nearestVehicle(st, st.player.x, st.player.y, 96);
  assert.strictEqual(near, v, '가까운 차량 탐지');
  const r1 = G.toggleVehicle(st);
  assert.strictEqual(r1.action, 'enter');
  assert.strictEqual(st.player.vehicleId, v.id);
  assert.strictEqual(v.driver, 'player');
  const r2 = G.toggleVehicle(st);
  assert.strictEqual(r2.action, 'exit');
  assert.strictEqual(st.player.vehicleId, null);
  assert.strictEqual(v.driver, 'none');
  assert.ok(G.dist(st.player.x, st.player.y, v.x, v.y) > 20, '차 밖으로 나온다');
});

test('차가 없으면 탑승 실패(none)', () => {
  const st = cleanGame();
  const r = G.toggleVehicle(st);
  assert.strictEqual(r.action, 'none');
});

test('주행 중인 NPC 차를 뺏으면 운전자가 끌려나오고 수배가 오른다', () => {
  const st = cleanGame();
  const v = addCar(st, 'taxi', st.player.x + 40, st.player.y, 0);
  v.driver = 'npc'; v.ai = 'traffic';
  const heat0 = st.wanted.heat;
  G.enterVehicle(st, v);
  assert.strictEqual(v.driver, 'player');
  assert.ok(st.wanted.heat > heat0, 'heat ' + st.wanted.heat);
  const driver = st.peds.find((p) => p.type === 'ped' && p.state === 'flee');
  assert.ok(driver, '운전자가 보행자로 튕겨나온다');
});

test('경찰차를 뺏으면 수배가 크게 오른다', () => {
  const st = cleanGame();
  const v = G.makeVehicle('police', st.player.x + 40, st.player.y, 0, 'police');
  v.driver = 'npc'; v.ai = 'chase';
  st.vehicles.push(v);
  G.enterVehicle(st, v);
  assert.ok(st.wanted.heat >= 55, 'heat ' + st.wanted.heat);
  assert.ok(st.wanted.level >= 1, '별 ' + st.wanted.level);
});

test('탑승 중에는 차량 위치를 따라가고 드라이브바이 사격이 된다', () => {
  const st = cleanGame();
  const v = addCar(st, 'sports', 700, G.axis(2), 0);
  putPlayerIn(st, v);
  st.input.up = true; run(st, 1.0);
  assert.ok(G.dist(st.player.x, st.player.y, v.x, v.y) < 1, '플레이어가 차량과 동기화');
  st.input.fire = true; run(st, 0.05); st.input.fire = false;
  assert.ok(st.bullets.length > 0, '드라이브바이 총알 ' + st.bullets.length);
});

section('4. 전투 · 폭발');
test('권총 사격으로 차량 HP가 줄고 0이 되면 불이 붙는다', () => {
  const st = cleanGame();
  const target = addCar(st, 'sedan', 800, G.axis(2), 0);
  st.player.x = 800; st.player.y = G.axis(2) + 120;
  st.player.aimAngle = -Math.PI / 2;
  st.input.aimAngle = -Math.PI / 2;
  st.player.ammo.pistol = 60;
  const hp0 = target.hp;
  st.input.fire = true;
  run(st, 1.6);
  st.input.fire = false;
  assert.ok(target.hp < hp0, `HP ${target.hp.toFixed(1)}`);
  target.hp = 1;
  G.damageVehicle(st, target, 50, 'test');
  assert.ok(target.burning > 0, '불붙음');
  assert.ok(target.explodeTimer > 0, '폭발 타이머');
});

test('폭발하면 주변 차량/보행자가 피해를 입고 파티클이 터진다', () => {
  const st = cleanGame();
  const a = addCar(st, 'sedan', 1000, G.axis(2), 0);
  const b = addCar(st, 'sedan', 1070, G.axis(2), 0);
  const ped = G.spawnPed(st, false);
  ped.x = 1010; ped.y = G.axis(2) + 40; ped.target = { x: ped.x + 5, y: ped.y };
  G.damageVehicle(st, a, 999, 'test');
  a.explodeTimer = 0.01;
  const fx0 = st.fx.length;
  run(st, 0.2);
  assert.ok(st.stats.explosions >= 1, '폭발 발생');
  assert.ok(b.hp < b.maxHp, `주변 차량 피해 ${b.hp.toFixed(1)}`);
  assert.ok(st.fx.length > fx0, '파티클 생성');
  assert.ok(a.dead === true || st.vehicles.indexOf(a) < 0, '폭발한 차량 제거');
});

test('플레이어가 폭발에 휘말리면 피해를 입는다', () => {
  const st = cleanGame();
  st.player.x = 1200; st.player.y = G.axis(3);
  const hp0 = st.player.health;
  G.explode(st, st.player.x + 20, st.player.y + 10, 160, 90, true);
  assert.ok(st.player.health < hp0, `HP ${st.player.health.toFixed(1)}`);
});

test('보행자 사살 시 머니가 오르고 연속 처치로 콤보가 쌓인다', () => {
  const st = cleanGame();
  const p1 = G.spawnPed(st, false); p1.x = 1400; p1.y = G.axis(3);
  const money0 = st.money;
  G.damagePed(st, p1, 999, true, p1.x + 10, p1.y);
  assert.ok(st.money > money0, '머니 ' + st.money);
  const p2 = G.spawnPed(st, false); p2.x = 1420; p2.y = G.axis(3);
  G.damagePed(st, p2, 999, true, p2.x + 10, p2.y);
  assert.ok(st.combo.mult >= 2, '콤보 ' + st.combo.mult);
  assert.ok(st.money > money0 + 25, '콤보 배수로 더 많은 머니 ' + st.money);
  assert.ok(st.wanted.heat > 0, '살해로 수배 열 상승');
});

test('무기 픽업을 밟으면 탄약이 늘고 무기가 바뀐다', () => {
  const st = cleanGame();
  st.pickups.length = 0;
  st.pickups.push({ x: st.player.x, y: st.player.y, kind: 'smg', alive: true, timer: 0, bob: 0 });
  st.player.ammo.smg = 0;
  run(st, 0.1);
  assert.ok(st.player.ammo.smg >= 90, 'SMG 탄약 ' + st.player.ammo.smg);
  assert.strictEqual(st.player.weapon, 'smg');
  assert.strictEqual(st.pickups[0].alive, false, '획득 후 사라짐');
});

section('5. Wanted 별 1~4단계');
test('열(heat)에 따라 별 0→4단계로 오른다', () => {
  assert.strictEqual(G.levelForHeat(0), 0);
  assert.strictEqual(G.levelForHeat(30), 1);
  assert.strictEqual(G.levelForHeat(100), 2);
  assert.strictEqual(G.levelForHeat(200), 3);
  assert.strictEqual(G.levelForHeat(340), 4);
});

test('경찰 사살/경찰차 파괴로 별이 오르고 경찰차가 증원된다', () => {
  const st = cleanGame();
  const cop = G.spawnCop(st, 2000, G.axis(2));
  st.player.x = 1800; st.player.y = G.axis(2);
  G.damagePed(st, cop, 999, true, 1900, G.axis(2));
  assert.ok(st.wanted.heat >= 46, 'heat ' + st.wanted.heat);
  assert.ok(st.wanted.level >= 1, '별 ' + st.wanted.level);
  st.wanted.heat = 210; G.syncLevel(st);
  assert.strictEqual(st.wanted.level, 3);
  run(st, 4.5);
  const police = st.vehicles.filter((v) => v.kind === 'police');
  assert.ok(police.length >= 1, '경찰차 증원 ' + police.length);
  assert.ok(police.every((v) => v.siren === 1), '사이렌 점등');
});

test('★3 이상에서 바리케이드(스파이크)가 깔리고 밟은 차량이 손상된다', () => {
  const st = cleanGame();
  st.player.x = G.axis(2); st.player.y = 2200;
  st.player.angle = Math.PI / 2;
  st.wanted.heat = 260; G.syncLevel(st);
  run(st, 1);
  assert.ok(st.spikes.length > 0, '스파이크 ' + st.spikes.length);
  const sp = st.spikes[0];
  const car = addCar(st, 'sedan', sp.x, sp.y, 0);
  const hp0 = car.hp;
  run(st, 0.2);
  assert.ok(car.hp < hp0, `스파이크 피해 ${car.hp.toFixed(1)} < ${hp0}`);
});

test('시야에서 벗어나면 시간이 지나 별이 줄어든다', () => {
  const st = cleanGame();
  st.player.x = G.axis(1); st.player.y = G.axis(1);
  G.addHeat(st, 120);
  assert.ok(st.wanted.level >= 2);
  st.wanted.noReinforcements = true;   // 증원 스폰을 막아 '경찰이 없는 상황'을 만든다
  // 경찰 없음 → 4.5초 유예 후 감소
  run(st, 9);
  assert.ok(st.wanted.level < 2, '감소한 별 ' + st.wanted.level + ' heat ' + st.wanted.heat.toFixed(1));
  run(st, 14);
  assert.strictEqual(st.wanted.level, 0, '최종 수배 해제 heat ' + st.wanted.heat.toFixed(1));
});

test('경찰 시야에 있으면 별이 줄지 않는다', () => {
  const st = cleanGame();
  st.player.x = G.axis(2); st.player.y = 1200;
  G.addHeat(st, 120);
  const pv = G.makeVehicle('police', G.axis(2), 1340, Math.PI / 2, 'police');
  pv.ai = 'parked'; pv.driver = 'npc'; pv.siren = 1;
  st.vehicles.push(pv);
  // 사격에 죽지 않도록 체력을 크게, 증원은 막는다
  st.player.health = st.player.maxHealth = 5000;
  st.wanted.noReinforcements = true;
  run(st, 2);
  const heat0 = st.wanted.heat;
  run(st, 6);
  assert.ok(st.wanted.heat >= heat0 - 25, `heat ${st.wanted.heat.toFixed(1)} (${heat0.toFixed(1)})`);
  assert.ok(st.wanted.level >= 2, '별 유지 ' + st.wanted.level);
});

test('건물 뒤에 있으면 시야가 차단된다', () => {
  const st = cleanGame();
  const b = st.city.buildings.find((x) => x.w > 180 && x.h > 180);
  assert.ok(b, '큰 건물');
  const ax = b.x + b.w / 2, ay = b.y - 40, bx = b.x + b.w / 2, by = b.y + b.h + 40;
  assert.strictEqual(G.hasLineOfSight(st, ax, ay, bx, by), false, '건물 너머는 시야 차단');
  assert.strictEqual(G.hasLineOfSight(st, ax, b.x + b.w + 300, ay), true, '건물 없는 방향은 시야 확보');
});

test('정비소 마커에 들어가면 수배 즉시 해제 + 차량 수리', () => {
  const st = cleanGame();
  const ps = st.city.paynspray;
  const v = addCar(st, 'sedan', ps.marker.x + ps.marker.w / 2, ps.marker.y + ps.marker.h / 2, 0);
  v.hp = 40;
  putPlayerIn(st, v);
  G.addHeat(st, 220);
  assert.strictEqual(st.wanted.level, 3);
  run(st, 0.2);
  assert.strictEqual(st.wanted.level, 0, '수배 해제');
  assert.strictEqual(v.hp, v.maxHp, '차량 수리');
});

section('6. 입력 처리 (PC · 모바일)');
test('WASD/방향키가 이동 입력으로 매핑된다', () => {
  const st = cleanGame();
  G.setKey(st, 'KeyW', true);
  assert.strictEqual(st.input.up, true);
  G.setKey(st, 'ArrowDown', true);
  assert.strictEqual(st.input.down, true);
  G.setKey(st, 'KeyA', true); G.setKey(st, 'KeyD', true);
  assert.ok(st.input.left && st.input.right);
  G.setKey(st, 'KeyW', false);
  assert.strictEqual(st.input.up, false);
});

test('E/F 는 탑승 래치, Space 는 사격(도보)/핸드브레이크(운전)', () => {
  const st = cleanGame();
  G.setKey(st, 'KeyE', true);
  assert.strictEqual(st.input.enterLatch, true);
  G.setKey(st, 'KeyF', true);
  assert.strictEqual(st.input.enterLatch, true);
  G.setKey(st, 'Space', true);
  assert.strictEqual(st.input.fire, true);
  assert.strictEqual(st.input.space, true);
  const v = addCar(st, 'sedan', st.player.x + 40, st.player.y, 0);
  st.input.enterLatch = true;
  run(st, 0.05);
  assert.ok(st.player.vehicleId, '래치 소비 후 탑승');
  assert.strictEqual(st.input.enterLatch, false, '래치 1회 소비');
});

test('터치 버튼도 같은 입력 경로를 쓴다', () => {
  const st = cleanGame();
  G.setButton(st, 'up', true);
  assert.strictEqual(st.input.up, true);
  G.setButton(st, 'brake', true);
  assert.strictEqual(st.input.space, true);
  G.setButton(st, 'enter', true);
  assert.strictEqual(st.input.enterLatch, true);
  G.setButton(st, 'up', false);
  assert.strictEqual(st.input.up, false);
});

test('모바일 UA 감지', () => {
  assert.strictEqual(G.isMobileUA('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)'), true);
  assert.strictEqual(G.isMobileUA('Mozilla/5.0 (Linux; Android 14; Pixel 8)'), true);
  assert.strictEqual(G.isMobileUA('Mozilla/5.0 (X11; Linux x86_64) Chrome/120'), false);
});

section('7. 캐릭터 · 카메라 · 월드');
test('플레이어가 건물을 통과하지 못한다', () => {
  const st = cleanGame();
  const b = st.city.buildings.find((x) => x.w > 200 && x.h > 200);
  st.player.x = b.x + b.w / 2;
  st.player.y = b.y + b.h + 70;
  st.player.aimAngle = -Math.PI / 2;
  st.input.aimAngle = -Math.PI / 2;
  st.input.up = true;
  run(st, 2);
  assert.ok(st.player.y > b.y + b.h - 2, '건물 앞에서 막힘 y=' + st.player.y.toFixed(1));
});

test('속도가 높으면 카메라 줌이 축소된다', () => {
  const st = cleanGame();
  const v = addCar(st, 'sports', 900, G.axis(2), 0);
  putPlayerIn(st, v);
  run(st, 1.0);
  const z0 = st.camera.zoom;
  st.input.up = true; run(st, 2.5);
  assert.ok(st.camera.zoom < z0 - 0.03, `줌 ${st.camera.zoom.toFixed(3)} < ${z0.toFixed(3)}`);
  assert.ok(st.camera.zoom >= 0.79, '줌 하한');
});

test('플레이어 사망 → 잠시 후 부활, 수배 해제', () => {
  const st = cleanGame();
  G.addHeat(st, 220);
  G.damagePlayer(st, 999);
  assert.strictEqual(st.player.dead, true);
  run(st, 3);
  assert.strictEqual(st.player.dead, false, '부활');
  assert.strictEqual(st.player.health, st.player.maxHealth);
  assert.strictEqual(st.wanted.level, 0, '수배 해제');
});

test('교통 차량이 실제로 도로를 달린다', () => {
  const st = G.createGame({ seed: 7 });
  const traffic = st.vehicles.filter((v) => v.ai === 'traffic');
  assert.ok(traffic.length > 10, '교통 차량 ' + traffic.length);
  const p0 = traffic.map((v) => ({ x: v.x, y: v.y }));
  run(st, 4);
  let moved = 0;
  traffic.forEach((v, i) => { if (G.dist(v.x, v.y, p0[i].x, p0[i].y) > 60) moved++; });
  assert.ok(moved > traffic.length * 0.5, `움직인 교통 차량 ${moved}/${traffic.length}`);
  // 여러 시점을 샘플링해 도로 유지율(차선 유지)과 주행률을 본다
  let onRoadSum = 0, movingSum = 0, samples = 0;
  for (let k = 0; k < 5; k++) {
    run(st, 1);
    for (const v of traffic) {
      if (G.onRoad(st.city, v.x, v.y)) onRoadSum++;
      if (Math.abs(v.speed) > 20) movingSum++;
    }
    samples += traffic.length;
  }
  assert.ok(onRoadSum / samples > 0.7, `도로 위 비율 ${(onRoadSum / samples * 100).toFixed(0)}%`);
  assert.ok(movingSum / samples > 0.7, `주행 비율 ${(movingSum / samples * 100).toFixed(0)}%`);
  // 건물 안으로 들어가지 않는다
  const inside = traffic.filter((v) => st.city.solids.query(v.x, v.y, 0).length > 0);
  assert.strictEqual(inside.length, 0, '건물 내부 교통 차량 ' + inside.length);
});

test('보행자가 인도 근처를 걷는다', () => {
  const st = G.createGame({ seed: 11 });
  const peds = st.peds.filter((p) => p.type === 'ped');
  const p0 = peds.map((p) => ({ x: p.x, y: p.y }));
  run(st, 2);
  let moved = 0;
  peds.forEach((p, i) => { if (G.dist(p.x, p.y, p0[i].x, p0[i].y) > 20) moved++; });
  assert.ok(moved > peds.length * 0.7, `움직인 보행자 ${moved}/${peds.length}`);
});

section('8. 성능');
test('10초 시뮬레이션(600틱)이 1.5초 안에 끝난다', () => {
  const st = G.createGame({ seed: 20261201 });
  const t0 = Date.now();
  for (let i = 0; i < 600; i++) G.tick(st, 1 / 60);
  const ms = Date.now() - t0;
  assert.ok(ms < 1500, `소요 ${ms}ms`);
  console.log('     (10초 시뮬레이션: ' + ms + 'ms, 차량 ' + st.vehicles.length + ', 보행자 ' + st.peds.length + ')');
});
test('60초 랜덤 입력 시뮬레이션이 예외 없이 끝난다(안정성)', () => {
  const st = G.createGame({ seed: 99 });
  const keys = ['up', 'down', 'left', 'right'];
  let seed = 12345;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  for (let i = 0; i < 3600; i++) {
    if (i % 20 === 0) {
      keys.forEach((k) => { st.input[k] = rnd() < 0.35; });
      st.input.fire = rnd() < 0.3;
      st.input.space = rnd() < 0.2;
      st.input.enterLatch = rnd() < 0.25;
      st.input.aimAngle = rnd() * Math.PI * 2;
    }
    G.tick(st, 1 / 60);
    assert.ok(Number.isFinite(st.player.x) && Number.isFinite(st.player.y), '플레이어 좌표 NaN (tick ' + i + ')');
  }
  assert.ok(st.time > 59, '시간 진행 ' + st.time.toFixed(1));
  assert.ok(st.vehicles.length < 200 && st.peds.length < 200, `엔티티 폭증 없음 (${st.vehicles.length}/${st.peds.length})`);
  assert.ok(st.money >= 0, '머니 ' + st.money);
  console.log('     (60초 플레이: 머니 $' + st.money + ', 수배 ★' + st.wanted.level + ', 차량 ' + st.vehicles.length + ', 보행자 ' + st.peds.length + ', 파티클 ' + st.fx.length + ')');
});

test('파티클/스키드 마크가 상한을 넘지 않는다', () => {
  const st = G.createGame({ seed: 3 });
  for (let i = 0; i < 1200; i++) {
    G.burst(st, 500, 500, 6, 'smoke', {});
    G.skidMark(st, 500, 500, 0, 1);
  }
  for (let i = 0; i < 5; i++) G.tick(st, 1 / 60);
  assert.ok(st.fx.length <= 800, 'fx ' + st.fx.length);
  assert.ok(st.marks.length <= 1200, 'marks ' + st.marks.length);
});

/* ─────────────────────────────────────────────────────────── */
console.log('\n──────────────────────────────');
console.log(`결과: ${passed} 통과 / ${failed} 실패`);
if (failed) { console.log('실패 항목: ' + fails.join(', ')); process.exitCode = 1; }
