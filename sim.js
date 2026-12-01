/*!
 * NEON CITY RUN — sim.js
 * 시뮬레이션: 차량 물리, 탑승/하차, 교통·보행자·경찰 AI, 전투, Wanted 별, 정비소, 픽업
 */
(function (global) {
  'use strict';
  const G = global.GTA || (global.GTA = {});
  const {
    PI, TAU, clamp, lerp, dist, dist2, angleTo, norm, lerpAngle, rand, randInt, pick,
    ROAD_W, BLOCK, GRID, SIDEWALK, LANE, WORLD_SIZE, axis,
    VEHICLE_TYPES, WEAPONS, addEvent, spawnCop, spawnPoliceCars, spawnBarricade,
    randomRoadPose, getVehicle, playerVehicle
  } = G;

  const MAX_FX = 720;
  const MAX_MARKS = 1100;

  /* ───────────────────────── 파티클 ───────────────────────── */
  function fx(state, type, x, y, opts) {
    opts = opts || {};
    if (state.fx.length > MAX_FX) state.fx.splice(0, 60);
    state.fx.push({
      type, x, y,
      vx: opts.vx || 0, vy: opts.vy || 0,
      life: opts.life || 0.5, maxLife: opts.life || 0.5,
      size: opts.size || 4, color: opts.color || '#fff',
      rot: opts.rot || 0, spin: opts.spin || 0, grow: opts.grow || 0,
      drag: opts.drag == null ? 2.4 : opts.drag,
      text: opts.text || '', thick: opts.thick || 0
    });
  }

  function burst(state, x, y, n, type, opts) {
    for (let i = 0; i < n; i++) {
      const a = rand(0, TAU), sp = rand(opts.spdMin || 20, opts.spdMax || 160);
      fx(state, type, x, y, Object.assign({}, opts, {
        vx: Math.cos(a) * sp, vy: Math.sin(a) * sp,
        life: rand(opts.lifeMin || 0.25, opts.lifeMax || 0.7),
        size: rand(opts.sizeMin || 2, opts.sizeMax || 5)
      }));
    }
  }

  function skidMark(state, x, y, angle, strength) {
    if (state.marks.length > MAX_MARKS) state.marks.splice(0, 80);
    state.marks.push({ x, y, angle, life: 7, maxLife: 7, a: clamp(strength || 1, 0.2, 1) });
  }

  /* ───────────────────────── 차량 기하 ───────────────────────── */
  function corners(v) {
    const c = Math.cos(v.angle), s = Math.sin(v.angle);
    const hw = v.w / 2, hh = v.h / 2;
    return [
      { x: v.x + c * hh - s * hw, y: v.y + s * hh + c * hw },
      { x: v.x + c * hh + s * hw, y: v.y + s * hh - c * hw },
      { x: v.x - c * hh + s * hw, y: v.y - s * hh - c * hw },
      { x: v.x - c * hh - s * hw, y: v.y - s * hh + c * hw }
    ];
  }

  function pointInRect(r, x, y) {
    return x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h;
  }

  // 점이 (반지름만큼 부풀린) 사각형 안에 있으면 가장 가까운 면 밖으로 밀어낸다.
  function pushFromRect(r, x, y, radius) {
    radius = radius || 0;
    const dl = x - (r.x - radius);
    const dr = (r.x + r.w + radius) - x;
    const dt = y - (r.y - radius);
    const db = (r.y + r.h + radius) - y;
    if (dl <= 0 || dr <= 0 || dt <= 0 || db <= 0) return null;
    const m = Math.min(dl, dr, dt, db);
    if (m === dl) return { x: -dl, y: 0 };
    if (m === dr) return { x: dr, y: 0 };
    if (m === dt) return { x: 0, y: -dt };
    return { x: 0, y: db };
  }

  function vehicleSolidPush(state, v) {
    const cs = corners(v);
    let best = null, bestLen = 0;
    for (let i = 0; i < cs.length; i++) {
      const rects = state.city.solids.query(cs[i].x, cs[i].y, 3);
      for (let k = 0; k < rects.length; k++) {
        const p = pushFromRect(rects[k], cs[i].x, cs[i].y, 2);
        if (p) {
          const len = Math.abs(p.x) + Math.abs(p.y);
          if (len > bestLen) { bestLen = len; best = p; }
        }
      }
    }
    return best;
  }

  /* ───────────────────────── 차량 물리 ───────────────────────── */
  function driveVehicle(state, v, dt, controls) {
    const spec = VEHICLE_TYPES[v.type] || VEHICLE_TYPES.sedan;
    const c = Math.cos(v.angle), s = Math.sin(v.angle);
    const fwdX = c, fwdY = s;
    const rightX = -s, rightY = c;
    let vf = v.vx * fwdX + v.vy * fwdY;
    let vs = v.vx * rightX + v.vy * rightY;

    const burnFactor = v.burning ? 0.55 : 1;
    const healthFactor = v.hp < v.maxHp * 0.3 ? 0.82 : 1;
    const throttle = clamp(controls.throttle || 0, -1, 1);

    if (throttle > 0) vf += throttle * spec.accel * burnFactor * healthFactor * dt;
    else if (throttle < 0) vf += throttle * spec.accel * 1.25 * dt;

    // 항력 (최고속도 수렴)
    const drag = (spec.accel / spec.maxSpeed) * 0.9;
    vf *= Math.exp(-drag * dt);

    const brake = !!controls.brake || (!!controls.handbrake && Math.abs(controls.steer) < 0.2);
    if (brake) vf *= Math.exp(-5.2 * dt);

    const handbrake = !!controls.handbrake;
    const grip = handbrake ? 2.0 : spec.grip;
    if (handbrake && Math.abs(vf) > 30) vs *= Math.exp(-0.6 * dt);
    else vs *= Math.exp(-grip * dt);

    const top = spec.maxSpeed * healthFactor * (v.burning ? 0.8 : 1);
    vf = clamp(vf, -top * 0.42, top);

    // 조향
    const steerGain = spec.handling * clamp(Math.abs(vf) / 150, 0, 1.3) * (vf < 0 ? -1 : 1);
    const steerIn = clamp(controls.steer || 0, -1, 1);
    v.angle += steerIn * steerGain * dt;
    v.steer = lerp(v.steer || 0, steerIn, clamp(dt * 12, 0, 1));

    // 재구성 — 속도 벡터는 '이전' 차체 기준으로 되돌린다.
    // 차체만 회전하므로 다음 틱에 횡성분이 생겨 드리프트가 발생한다.
    v.vx = fwdX * vf + rightX * vs;
    v.vy = fwdY * vf + rightY * vs;
    const c2 = Math.cos(v.angle), s2 = Math.sin(v.angle);

    v.x += v.vx * dt;
    v.y += v.vy * dt;


    v.speed = vf;
    v.lateral = vs;

    // ── 렌더용 차량 상태 (브레이크등 · 후진등 · 가속 배기)
    v.brakeVis = brake ? 1 : 0;
    v.revVis = throttle < -0.05 ? 1 : 0;
    v.throttleVis = throttle;
    if (throttle > 0.25 && Math.abs(vf) > 40 && !v.burning) {
      v.exTimer = (v.exTimer || 0) - dt;
      if (v.exTimer <= 0) {
        v.exTimer = v.driver === 'player' ? 0.05 : 0.13;
        const hh = v.h / 2, hw = v.w / 2;
        const backX = v.x - c2 * (hh + 1), backY = v.y - s2 * (hh + 1);
        const side = (Math.random() < 0.5 ? -1 : 1) * hw * 0.55;
        fx(state, 'exhaust', backX - s2 * side, backY + c2 * side, {
          vx: -c2 * rand(50, 140) + rand(-24, 24), vy: -s2 * rand(50, 140) + rand(-24, 24),
          life: rand(0.12, 0.32), size: rand(2.2, 5), grow: 16,
          color: Math.random() < 0.32 ? '#8fd8ff' : '#ffb45a'
        });
      }
    }

    // 스키드 마크 / 연기
    const slipping = Math.abs(vs) > 46 && Math.abs(vf) > 46;
    if (slipping || (handbrake && Math.abs(vf) > 60)) {
      v.skid = Math.min(1, (v.skid || 0) + dt * 3);
      const hh = v.h / 2, hw = v.w / 2;
      const rearX = v.x - c2 * hh * 0.62, rearY = v.y - s2 * hh * 0.62;
      const markA = Math.atan2(v.vy, v.vx);
      skidMark(state, rearX + -s2 * hw * 0.82, rearY + c2 * hw * 0.82, markA, (Math.abs(vs) / 120 + 0.4));
      skidMark(state, rearX - -s2 * hw * 0.82, rearY - c2 * hw * 0.82, markA, (Math.abs(vs) / 120 + 0.4));
      if (Math.random() < 0.7) {
        fx(state, 'smoke', rearX + rand(-6, 6), rearY + rand(-6, 6), {
          vx: rand(-18, 18) - v.vx * 0.05, vy: rand(-18, 18) - v.vy * 0.05,
          life: rand(0.5, 1.0), size: rand(6, 12), color: 'rgba(220,220,230,0.5)', grow: 22
        });
      }
      // 드리프트 네온 텍스트 (플레이어 · 끊지 않고 한 번)
      v.drift = (v.drift || 0) + dt;
      if (v.driver === 'player' && v.drift > 0.55 && state.time - (v.lastDriftText || -9) > 2.4) {
        v.lastDriftText = state.time;
        fx(state, 'float', v.x, v.y - 40, { life: 1.1, size: 16, color: '#ffd166', text: 'DRIFT!', kind: 'combo' });
      }
    } else {
      v.skid = Math.max(0, (v.skid || 0) - dt * 1.6);
      v.drift = 0;
    }

    // 건물 충돌
    const push = vehicleSolidPush(state, v);
    if (push) {
      v.x += push.x; v.y += push.y;
      const nx = Math.hypot(push.x, push.y) || 1;
      const nxn = push.x / nx, nyn = push.y / nx;
      const vn = v.vx * nxn + v.vy * nyn;
      if (vn < 0) {
        v.vx -= vn * nxn * 1.35;
        v.vy -= vn * nyn * 1.35;
      }
      v.vx *= 0.52; v.vy *= 0.52;
      const impact = Math.abs(vf);
      if (impact > 90 && state.time - (v.lastImpact || 0) > 0.15) {
        v.lastImpact = state.time;
        burst(state, v.x + nxn * v.w * 0.4, v.y + nyn * v.w * 0.4, 8, 'spark', {
          color: '#ffe28a', spdMin: 40, spdMax: 190, lifeMin: 0.15, lifeMax: 0.4, sizeMin: 1.5, sizeMax: 3
        });
        damageVehicle(state, v, impact * 0.055, 'crash');
        state.camera.shake = Math.min(14, state.camera.shake + impact * 0.02);
        if (v.driver === 'player') v.hp -= 0; // 플레이어 차량도 동일 규칙
      }
    }

    // 월드 경계
    v.x = clamp(v.x, 12, WORLD_SIZE - 12);
    v.y = clamp(v.y, 12, WORLD_SIZE - 12);

    // 과열 차량 연기
    if (v.hp < v.maxHp * 0.45) {
      v.smokeTimer = (v.smokeTimer || 0) + dt;
      while (v.smokeTimer > 0.07) {
        v.smokeTimer -= 0.07;
        fx(state, 'smoke', v.x + rand(-8, 8), v.y + rand(-8, 8), {
          vx: rand(-14, 14), vy: rand(-30, -6), life: rand(0.6, 1.3),
          size: rand(5, 10), color: v.hp < v.maxHp * 0.25 ? 'rgba(60,60,66,0.7)' : 'rgba(150,150,160,0.45)', grow: 20
        });
      }
    }
  }

  /* ───────────────────────── 피해 / 폭발 ───────────────────────── */
  function damageVehicle(state, v, amount, source) {
    if (v.dead) return;
    v.hp -= amount;
    if (v.hp <= 0 && !v.burning) {
      v.hp = 0;
      v.burning = 1;
      v.explodeTimer = rand(0.9, 1.6);
      addEvent(state, v.kind === 'police' ? '경찰차에 불이 붙었다!' : '차량이 불타고 있다!', 'danger');
      if (v.driver === 'player') {
        addEvent(state, '차에서 뛰어내려!', 'danger');
      }
    }
  }

  function explode(state, x, y, radius, power, byPlayer) {
    state.stats.explosions++;
    state.messages.push({ type: 'explosion' });
    state.camera.shake = Math.min(30, state.camera.shake + 22);
    burst(state, x, y, 30, 'fire', { color: '#ffb03a', spdMin: 40, spdMax: 320, lifeMin: 0.3, lifeMax: 0.9, sizeMin: 8, sizeMax: 24 });
    burst(state, x, y, 18, 'spark', { color: '#fff3a0', spdMin: 80, spdMax: 420, lifeMin: 0.2, lifeMax: 0.6, sizeMin: 2, sizeMax: 4 });
    burst(state, x, y, 16, 'smoke', { color: 'rgba(112,116,132,0.5)', spdMin: 20, spdMax: 130, lifeMin: 0.8, lifeMax: 1.6, sizeMin: 10, sizeMax: 22 });
    // 다단계 화염 + 충격파 링 + 섬광
    burst(state, x, y, 14, 'fire', { color: '#ff5a2d', spdMin: 10, spdMax: 90, lifeMin: 0.5, lifeMax: 1.2, sizeMin: 12, sizeMax: 26 });
    fx(state, 'flash', x, y, { life: 0.2, size: radius * 1.7, color: '#fff4d6' });
    fx(state, 'ring', x, y, { life: 0.22, size: radius * 0.25, color: '#ffffff', grow: radius * 1.5, thick: 9 });
    fx(state, 'ring', x, y, { life: 0.4, size: radius * 0.7, color: '#ffd08a', grow: radius * 0.4, thick: 5 });
    fx(state, 'ring', x, y, { life: 0.62, size: radius * 0.35, color: '#ff7a3d', grow: radius * 0.7, thick: 3 });
    // 아스팔트 그을린 자국
    state.scorches.push({
      x, y, r: radius * 0.48 + rand(0, 14), seed: Math.floor(rand(0, 9999)),
      life: 30, maxLife: 30, rot: rand(0, TAU)
    });
    if (state.scorches.length > 28) state.scorches.shift();

    for (let i = 0; i < state.vehicles.length; i++) {
      const v = state.vehicles[i];
      if (v.dead) continue;
      const d = dist(x, y, v.x, v.y);
      if (d < radius + Math.max(v.w, v.h) * 0.4) {
        const falloff = 1 - clamp(d / radius, 0, 1);
        damageVehicle(state, v, power * (0.45 + falloff), 'explosion');
        if (v.driver === 'player' && v.hp <= 0) { /* 탑승자 피해는 아래에서 */ }
        if (v.hp <= 0 && !v.burning) { v.burning = 1; v.explodeTimer = rand(0.4, 0.9); }
      }
    }
    for (let i = 0; i < state.peds.length; i++) {
      const p = state.peds[i];
      if (p.dead) continue;
      const d = dist(x, y, p.x, p.y);
      if (d < radius) {
        const falloff = 1 - clamp(d / radius, 0, 1);
        damagePed(state, p, power * (0.6 + falloff * 0.8), byPlayer, x, y);
      }
    }
    const pl = state.player;
    const dPl = dist(x, y, pl.x, pl.y);
    if (dPl < radius) {
      const falloff = 1 - clamp(dPl / radius, 0, 1);
      damagePlayer(state, power * (0.35 + falloff * 0.85));
      const a = angleTo(x, y, pl.x, pl.y);
      pl.vx += Math.cos(a) * 180 * falloff;
      pl.vy += Math.sin(a) * 180 * falloff;
    }
  }

  function damagePed(state, ped, amount, byPlayer, fromX, fromY) {
    if (ped.dead) return;
    ped.health -= amount;
    ped.hitTimer = 0.15;
    if (fromX != null) {
      const a = angleTo(fromX, fromY, ped.x, ped.y);
      ped.x += Math.cos(a) * 4;
      ped.y += Math.sin(a) * 4;
    }
    burst(state, ped.x, ped.y, 4, 'blood', {
      color: ped.type === 'cop' ? '#bfe3ff' : '#c9303f', spdMin: 20, spdMax: 90, lifeMin: 0.2, lifeMax: 0.5, sizeMin: 1.5, sizeMax: 3
    });
    if (ped.health <= 0) {
      ped.dead = true;
      ped.deathAt = state.time;
      fx(state, 'corpse', ped.x, ped.y, { life: 1e9, size: ped.radius, color: ped.type === 'cop' ? '#dfe9ff' : ped.shirt });
      if (byPlayer) {
        state.kills++;
        if (ped.type === 'cop') {
          addMoney(state, 70);
          addHeat(state, 46);
          addEvent(state, '경찰을 처치했다 (+$70)', 'crime');
        } else {
          addMoney(state, 25);
          addHeat(state, 32);
        }
      }
    }
  }

  function damagePlayer(state, amount) {
    const p = state.player;
    if (p.dead) return;
    if (p.armor > 0) {
      const absorb = Math.min(p.armor, amount * 0.7);
      p.armor -= absorb;
      amount -= absorb;
    }
    p.health -= amount;
    p.hitFlash = 0.25;
    state.camera.shake = Math.min(20, state.camera.shake + amount * 0.5);
    if (p.health <= 0) {
      p.health = 0;
      killPlayer(state);
    }
  }

  function killPlayer(state) {
    const p = state.player;
    if (p.dead) return;
    p.dead = true;
    p.deadTimer = 2.6;
    const v = playerVehicle(state);
    if (v) { v.driver = 'none'; v.ai = 'parked'; v.throttle = 0; p.vehicleId = null; }
    state.wanted.heat = 0;
    state.wanted.level = 0;
    addEvent(state, '쓰러졌다… 병원에서 깨어난다', 'danger');
    burst(state, p.x, p.y, 12, 'blood', { color: '#c9303f', spdMin: 30, spdMax: 150, lifeMin: 0.3, lifeMax: 0.8, sizeMin: 2, sizeMax: 5 });
  }

  function respawnPlayer(state) {
    const p = state.player;
    const b = state.city.blocks[3 * GRID + 3];
    p.x = b.x + BLOCK / 2;
    p.y = b.y + BLOCK - SIDEWALK / 2;
    p.vx = p.vy = 0;
    p.health = p.maxHealth;
    p.armor = 0;
    p.dead = false;
    p.weapon = 'pistol';
    p.ammo.pistol = Math.max(p.ammo.pistol, 40);
    state.money = Math.floor(state.money * 0.9);
    state.wanted.heat = 0;
    state.wanted.level = 0;
    state.combo.mult = 1;
    state.combo.timer = 0;
    addEvent(state, '수배 해제 — 병원비로 현금 10% 차감', 'info');
    fx(state, 'ring', p.x, p.y, { life: 0.6, size: 70, color: '#7cf7ff', grow: 40 });
  }

  /* ───────────────────────── 돈 / 콤보 ───────────────────────── */
  function addMoney(state, base) {
    state.combo.mult = clamp(state.combo.mult + (state.combo.timer > 0 ? 1 : 0), 1, 8);
    state.combo.timer = 3.6;
    const gain = Math.round(base * state.combo.mult);
    state.money += gain;
    state.score += base;
    fx(state, 'float', state.player.x, state.player.y - 22, {
      life: 1.0, size: 15, color: '#8ef58a', text: '+$' + gain
    });
    if (state.combo.mult > 1) {
      fx(state, 'float', state.player.x + rand(-8, 8), state.player.y - 44, {
        life: 1.15, size: 17, color: '#ff3ea5', text: 'x' + state.combo.mult + ' COMBO!'
      });
    }
  }

  /* ───────────────────────── 수배(WANTED) ───────────────────────── */
  const STAR_THRESHOLDS = [30, 100, 200, 340];
  function levelForHeat(heat) {
    if (heat >= 340) return 4;
    if (heat >= 200) return 3;
    if (heat >= 100) return 2;
    if (heat >= 30) return 1;
    return 0;
  }

  function addHeat(state, amount) {
    const w = state.wanted;
    w.heat = clamp(w.heat + amount, 0, 420);
    w.evadeTimer = 0;
    w.lastCrime = state.time;
    syncLevel(state);
  }

  function syncLevel(state) {
    const w = state.wanted;
    const lv = levelForHeat(w.heat);
    if (lv !== w.level) {
      w.level = lv;
      w.starFlash = 1;
      w.spawnTimer = 0;
      if (lv > 0) {
        addEvent(state, '★'.repeat(lv) + ' 수배 레벨 ' + lv, 'police');
        playSirenHint(state, lv);
      } else {
        addEvent(state, '수배 해제', 'info');
      }
    }
  }

  function playSirenHint(state, lv) {
    state.messages.push({ type: 'siren', level: lv });
  }

  // 시야 확인 (건물에 가려지는지)
  function hasLineOfSight(state, ax, ay, bx, by) {
    const d = dist(ax, ay, bx, by);
    const steps = Math.min(26, Math.max(4, Math.floor(d / 60)));
    for (let i = 1; i < steps; i++) {
      const t = i / steps;
      const x = lerp(ax, bx, t), y = lerp(ay, by, t);
      const rects = state.city.solids.query(x, y, 2);
      for (let k = 0; k < rects.length; k++) if (pointInRect(rects[k], x, y)) return false;
    }
    return true;
  }

  function policeSees(state) {
    const p = state.player;
    if (p.dead) return false;
    for (let i = 0; i < state.vehicles.length; i++) {
      const v = state.vehicles[i];
      if (v.dead || v.kind !== 'police' || v.driver !== 'npc') continue;
      const d = dist(v.x, v.y, p.x, p.y);
      const range = v.type === 'swat' ? 640 : 700;
      if (d < range && hasLineOfSight(state, v.x, v.y, p.x, p.y)) return true;
    }
    for (let i = 0; i < state.peds.length; i++) {
      const c = state.peds[i];
      if (c.dead || c.type !== 'cop') continue;
      const d = dist(c.x, c.y, p.x, p.y);
      if (d < 620 && hasLineOfSight(state, c.x, c.y, p.x, p.y)) return true;
    }
    return false;
  }

  function updateWanted(state, dt) {
    const w = state.wanted;
    w.starFlash = Math.max(0, w.starFlash - dt * 2);
    if (w.level <= 0) {
      // 범죄 직후 2초는 열이 쌓이도록 유지하고, 그 뒤에 천천히 식는다
      if (state.time - (w.lastCrime == null ? -99 : w.lastCrime) > 2) {
        w.heat = Math.max(0, w.heat - 14 * dt);
      }
      return;
    }
    const seen = policeSees(state);
    if (seen) {
      w.seenTimer = 0.35;
      w.evadeTimer = 0;
    } else {
      w.seenTimer = Math.max(0, w.seenTimer - dt);
      w.evadeTimer += dt;
      if (w.evadeTimer > 4.5) {
        w.heat = Math.max(0, w.heat - 52 * dt);
        syncLevel(state);
      }
    }

    // 경찰 증원
    const targetCars = w.level === 0 ? 0 : w.level + 1;
    let policeCount = 0;
    for (let i = 0; i < state.vehicles.length; i++) {
      const v = state.vehicles[i];
      if (!v.dead && v.kind === 'police' && v.driver === 'npc') policeCount++;
    }
    w.spawnTimer -= dt;
    if (!w.noReinforcements && policeCount < targetCars && w.spawnTimer <= 0) {
      spawnPoliceCars(state, w.level);
      w.spawnTimer = 1.8;
    }
    // ★3+: 바리케이드
    if (w.level >= 3) {
      w.barricadeTimer = (w.barricadeTimer || 0) - dt;
      if (w.barricadeTimer <= 0) {
        spawnBarricade(state);
        w.barricadeTimer = 7.5;
      }
    }
  }

  /* ───────────────────────── 탑승 / 하차 ───────────────────────── */
  function targetVehicleForPlayer(state) {
    const p = state.player;
    return G.nearestVehicle(state, p.x, p.y, 96);
  }

  function enterVehicle(state, v) {
    const p = state.player;
    if (p.dead || !v || v.dead) return false;
    if (p.vehicleId) return false;
    let carjack = false;
    if (v.driver === 'npc') {
      carjack = true;
      // 운전자 끌어내리기
      const driver = spawnCop(state, v.x + Math.cos(v.angle + PI / 2) * 26, v.y + Math.sin(v.angle + PI / 2) * 26);
      driver.type = 'ped';
      driver.health = 22;
      driver.weapon = null;
      driver.state = 'flee';
      driver.panic = 3;
      driver.shirt = '#d8d8e2';
      if (v.kind === 'police') {
        addHeat(state, 55);
        addEvent(state, '경찰차를 뺏었다! ★수배 상승', 'crime');
      } else {
        addHeat(state, 12);
        addEvent(state, '차를 뺏었다 — 운전자가 도망친다', 'crime');
      }
    }
    p.vehicleId = v.id;
    p.x = v.x; p.y = v.y;
    v.driver = 'player';
    v.ai = 'player';
    v.throttle = 0;
    if (carjack) burst(state, v.x, v.y, 6, 'spark', { color: '#ffe28a', spdMin: 30, spdMax: 120 });
    fx(state, 'ring', v.x, v.y, { life: 0.35, size: 40, color: '#39f5ff', grow: 30 });
    return true;
  }

  function exitVehicle(state) {
    const p = state.player;
    const v = playerVehicle(state);
    if (!v) return false;
    const side = v.angle + PI / 2;
    let nx = v.x + Math.cos(side) * (v.w / 2 + 18);
    let ny = v.y + Math.sin(side) * (v.w / 2 + 18);
    // 인도/건물 안으로 나가지 않게 보정
    const rects = state.city.solids.query(nx, ny, p.radius);
    for (let i = 0; i < rects.length; i++) {
      if (pointInRect(rects[i], nx, ny)) {
        nx = v.x - Math.cos(side) * (v.w / 2 + 18);
        ny = v.y - Math.sin(side) * (v.w / 2 + 18);
        break;
      }
    }
    p.x = nx; p.y = ny;
    p.angle = v.angle;
    p.vx = 0; p.vy = 0;
    p.vehicleId = null;
    v.driver = 'none';
    v.ai = Math.abs(v.speed || 0) > 40 ? 'idle' : 'parked';
    v.throttle = 0;
    fx(state, 'ring', nx, ny, { life: 0.3, size: 30, color: '#9fe8ff', grow: 20 });
    return true;
  }

  function toggleVehicle(state) {
    if (state.player.dead) return { action: 'fail' };
    if (state.player.vehicleId) {
      exitVehicle(state);
      return { action: 'exit' };
    }
    const v = targetVehicleForPlayer(state);
    if (!v) return { action: 'none' };
    enterVehicle(state, v);
    return { action: 'enter', vehicle: v };
  }

  /* ───────────────────────── 사격 ───────────────────────── */
  function currentWeapon(state) {
    const p = state.player;
    const w = WEAPONS[p.weapon];
    if (w.ammo === Infinity) return w;
    if ((p.ammo[p.weapon] || 0) > 0) return w;
    return null;
  }

  function fireBullet(state, x, y, angle, weapon, owner, speedBonus) {
    const w = WEAPONS[weapon];
    const spread = (w.spray || 0) * rand(-1, 1);
    const a = angle + spread;
    const sp = (w.speed || 800) + (speedBonus || 0);
    state.bullets.push({
      x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp,
      life: w.explosive ? 1.6 : 1.1, dmg: w.dmg, owner, explosive: !!w.explosive, weapon, angle: a
    });
    // 총구 화염 · 탄피
    fx(state, 'muzzle', x, y, {
      life: weapon === 'smg' ? 0.05 : 0.08, size: weapon === 'rocket' ? 26 : weapon === 'smg' ? 13 : 18,
      color: weapon === 'rocket' ? '#ffb26a' : '#fff0b0', rot: a
    });
    if (owner === 'player') {
      fx(state, 'casing', x, y, {
        vx: Math.cos(a + 2.1) * rand(70, 130), vy: Math.sin(a + 2.1) * rand(70, 130),
        life: rand(0.45, 0.75), size: 2.6, color: '#ffcf7a', rot: a, spin: rand(-16, 16)
      });
    }
    // 탄환 궤적용 짧은 잔상
    fx(state, 'spark', x, y, { vx: Math.cos(a) * 120, vy: Math.sin(a) * 120, life: 0.08, size: 5, color: '#ffe9a0' });
    state.messages.push({ type: 'shot', weapon });
  }

  function playerFire(state) {
    const p = state.player;
    if (p.dead || p.fireTimer > 0) return false;
    const veh = playerVehicle(state);
    let weapon = p.weapon;
    if (weapon === 'rocket' && veh) weapon = 'pistol';
    const w = WEAPONS[weapon];
    if (!w) return false;
    if (w.ammo !== Infinity) {
      if ((p.ammo[weapon] || 0) <= 0) {
        if (weapon !== 'pistol') { p.weapon = 'pistol'; return playerFire(state); }
        p.weapon = 'fist';
        return false;
      }
      p.ammo[weapon]--;
    }
    p.fireTimer = w.rate;
    p.muzzle = 0.08;
    const aim = (state.input.aimAngle != null && !veh) ? state.input.aimAngle : (veh ? veh.angle : p.aimAngle);
    const baseAngle = aim;
    if (veh) {
      // 창문 쪽에서 나가되 차체 중심선에 가깝게 — 근거리 표적도 맞도록
      const off = veh.w * 0.16 + 3;
      fireBullet(state, veh.x + Math.cos(baseAngle) * (veh.h / 2 + 6) + Math.cos(baseAngle + PI / 2) * off,
        veh.y + Math.sin(baseAngle) * (veh.h / 2 + 6) + Math.sin(baseAngle + PI / 2) * off,
        baseAngle, weapon, 'player', Math.abs(veh.speed || 0) * 0.4);
    } else {
      const ox = Math.cos(baseAngle) * p.radius, oy = Math.sin(baseAngle) * p.radius;
      fireBullet(state, p.x + ox, p.y + oy, baseAngle, weapon, 'player', 0);
      p.vx -= Math.cos(baseAngle) * 18;
      p.vy -= Math.sin(baseAngle) * 18;
    }
    // 발포 소음으로 수배 상승
    if (state.wanted.level > 0) addHeat(state, 2.5);
    // 근처 경찰이 있으면 소음 신고
    for (let i = 0; i < state.peds.length; i++) {
      const c = state.peds[i];
      if (!c.dead && c.type === 'cop' && dist(c.x, c.y, p.x, p.y) < 520) { addHeat(state, 3); break; }
    }
    return true;
  }

  /* ───────────────────────── 플레이어 업데이트 ───────────────────────── */
  function updatePlayer(state, dt) {
    const p = state.player;
    const inp = state.input;
    p.fireTimer = Math.max(0, p.fireTimer - dt);
    p.muzzle = Math.max(0, p.muzzle - dt);
    p.hitFlash = Math.max(0, p.hitFlash - dt);

    if (p.dead) {
      p.deadTimer -= dt;
      if (p.deadTimer <= 0) respawnPlayer(state);
      return;
    }

    if (inp.enterLatch) {
      inp.enterLatch = false;
      const res = toggleVehicle(state);
      if (res.action === 'none') state.messages.push({ type: 'invalid' });
    }
    if (inp.switchWeaponLatch) {
      inp.switchWeaponLatch = false;
      const order = ['pistol', 'smg', 'rocket'];
      let idx = order.indexOf(p.weapon);
      for (let i = 0; i < 3; i++) {
        idx = (idx + 1) % 3;
        if ((p.ammo[order[idx]] || 0) > 0) { p.weapon = order[idx]; break; }
      }
      addEvent(state, WEAPONS[p.weapon].name + ' 장착', 'info');
    }

    const veh = playerVehicle(state);
    if (veh) {
      veh.driver = 'player';
      veh.x = veh.x; // 유지
      const steer = (inp.right ? 1 : 0) - (inp.left ? 1 : 0);
      const throttle = (inp.up ? 1 : 0) - (inp.down ? 1 : 0);
      driveVehicle(state, veh, dt, {
        throttle,
        steer,
        brake: inp.down && throttle <= 0 ? false : false,
        handbrake: inp.space
      });
      p.x = veh.x; p.y = veh.y;
      p.angle = veh.angle;
      state.stats.driveTime += dt;
      state.stats.distance += Math.abs(veh.speed) * dt / 100;
      if (veh.burning && veh.explodeTimer < 0.45) {
        // 곧 폭발 — 자동 하차 유도는 하지 않고 경고만
      }
      if (inp.fire || inp.mouseFire) playerFire(state);
    } else {
      const mx = (inp.right ? 1 : 0) - (inp.left ? 1 : 0);
      const my = (inp.down ? 1 : 0) - (inp.up ? 1 : 0);
      let len = Math.hypot(mx, my);
      if (len > 0) {
        const ax = mx / len, ay = my / len;
        const spd = p.speed * (inp.fire ? 0.86 : 1);
        p.vx = lerp(p.vx, ax * spd, clamp(dt * 14, 0, 1));
        p.vy = lerp(p.vy, ay * spd, clamp(dt * 14, 0, 1));
        p.aimAngle = Math.atan2(ay, ax);
        p.walkPhase = (p.walkPhase || 0) + dt * 12;
      } else {
        p.vx *= Math.exp(-10 * dt);
        p.vy *= Math.exp(-10 * dt);
      }
      if (inp.aimAngle != null) p.aimAngle = inp.aimAngle;
      p.x += p.vx * dt;
      p.y += p.vy * dt;

      // 건물 충돌
      const rects = state.city.solids.query(p.x, p.y, p.radius + 2);
      for (let i = 0; i < rects.length; i++) {
        const push = pushFromRect(rects[i], p.x, p.y, p.radius);
        if (push) { p.x += push.x; p.y += push.y; }
      }
      p.x = clamp(p.x, 14, WORLD_SIZE - 14);
      p.y = clamp(p.y, 14, WORLD_SIZE - 14);

      if (inp.fire || inp.mouseFire) playerFire(state);
    }
  }

  /* ───────────────────────── 교통 AI ───────────────────────── */
  function nodePos(i, j) { return { x: axis(i), y: axis(j) }; }

  function chooseNextNode(state, v, cur, prev) {
    const opts = [];
    const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];
    for (let k = 0; k < 4; k++) {
      const ni = cur.i + dirs[k][0], nj = cur.j + dirs[k][1];
      if (ni < 0 || nj < 0 || ni > GRID || nj > GRID) continue;
      if (prev && ni === prev.i && nj === prev.j) continue;
      opts.push({ i: ni, j: nj });
    }
    if (!opts.length) return prev || cur;
    const straight = prev ? opts.filter((o) => (o.i - cur.i) === (cur.i - prev.i) && (o.j - cur.j) === (cur.j - prev.j)) : [];
    if (straight.length && Math.random() < 0.62) return straight[0];
    return pick(opts);
  }

  function nearestNode(x, y) {
    return {
      i: clamp(Math.round((x - ROAD_W / 2) / (BLOCK + ROAD_W)), 0, GRID),
      j: clamp(Math.round((y - ROAD_W / 2) / (BLOCK + ROAD_W)), 0, GRID)
    };
  }

  function aiTraffic(state, v, dt) {
    const st = v.aiState || (v.aiState = { node: null, prev: null, waypoint: null, cruise: rand(110, 175) });
    if (!st.node) {
      const n = nearestNode(v.x, v.y);
      st.node = n;
      st.prev = null;
    }
    if (!st.waypoint) {
      const next = chooseNextNode(state, v, st.node, st.prev);
      const target = nodePos(next.i, next.j);
      const dirX = Math.sign(target.x - nodePos(st.node.i, st.node.j).x);
      const dirY = Math.sign(target.y - nodePos(st.node.i, st.node.j).y);
      const rx = -dirY, ry = dirX; // 진행 방향 오른쪽
      st.waypoint = { x: target.x + rx * LANE, y: target.y + ry * LANE, next, i: next.i, j: next.j };
    }
    const wp = st.waypoint;
    const dNode = dist(v.x, v.y, nodePos(st.node.i, st.node.j).x, nodePos(st.node.i, st.node.j).y);
    if (dNode < 150) {
      st.prev = st.node;
      st.node = { i: wp.i, j: wp.j };
      const next = chooseNextNode(state, v, st.node, st.prev);
      const t2 = nodePos(next.i, next.j);
      const dirX = Math.sign(t2.x - nodePos(st.node.i, st.node.j).x);
      const dirY = Math.sign(t2.y - nodePos(st.node.i, st.node.j).y);
      st.waypoint = { x: t2.x + (-dirY) * LANE, y: t2.y + dirX * LANE, next, i: next.i, j: next.j };
      st.cruise = rand(105, 180);
    }
    const desired = angleTo(v.x, v.y, wp.x, wp.y);
    const diff = norm(desired - v.angle);
    let steer = clamp(diff * 2.4, -1, 1);
    const speed = Math.abs(v.speed || 0);
    let throttle = 1;
    const wpD = dist(v.x, v.y, wp.x, wp.y);
    if (Math.abs(diff) > 0.5 && wpD < 340) throttle = 0.15;   // 곧 꺾는다 → 감속
    if (speed > st.cruise) throttle = 0;
    if (Math.abs(diff) > 0.9 && speed > 150) throttle = -0.5;

    // 차선 유지 보조: 진행 방향 180px 앞의 차선 중앙을 향해 살짝 조향
    const fpX = v.x + Math.cos(v.angle) * 180, fpY = v.y + Math.sin(v.angle) * 180;
    const bi = clamp(Math.round((v.x - ROAD_W / 2) / (BLOCK + ROAD_W)), 0, GRID);
    const bj = clamp(Math.round((v.y - ROAD_W / 2) / (BLOCK + ROAD_W)), 0, GRID);
    const ddx = Math.abs(v.x - axis(bi)), ddy = Math.abs(v.y - axis(bj));
    let lanePt;
    if (ddy <= ddx) lanePt = { x: fpX, y: axis(bj) + (Math.cos(v.angle) >= 0 ? LANE : -LANE) };
    else lanePt = { x: axis(bi) + (Math.sin(v.angle) >= 0 ? -LANE : LANE), y: fpY };
    const laneA = angleTo(v.x, v.y, lanePt.x, lanePt.y);
    const laneSteer = clamp(norm(laneA - v.angle) * 1.8, -0.85, 0.85);
    steer = clamp(steer * 0.7 + laneSteer * 0.5, -1, 1);

    // 차선 이탈 보정 (인도/블록으로 새지 않게)
    if (!G.onRoad(state.city, v.x, v.y)) {
      const rp = G.nearestRoadPoint(state.city, v.x, v.y);
      const fixA = angleTo(v.x, v.y, rp.x, rp.y);
      steer = clamp(norm(fixA - v.angle) * 3, -1, 1);
      throttle = Math.min(throttle, 0.45);
    }

    // 앞차 회피(정체 방지): 진행 방향 120px 안에 다른 차가 있으면 감속
    for (let i = 0; i < state.vehicles.length; i++) {
      const o = state.vehicles[i];
      if (o === v || o.dead) continue;
      if (dist2(v.x, v.y, o.x, o.y) > 120 * 120) continue;
      const a = angleTo(v.x, v.y, o.x, o.y);
      if (Math.abs(norm(a - v.angle)) < 0.8) {
        throttle = Math.min(throttle, 0);
        steer = clamp(steer + (norm(a - v.angle) > 0 ? 0.35 : -0.35), -1, 1);
        break;
      }
    }

    // 끼임 탈출
    if (speed < 12) {
      st.stuck = (st.stuck || 0) + dt;
      if (st.stuck > 2.5) {
        st.stuck = 0;
        const rp = G.nearestRoadPoint(state.city, v.x, v.y);
        v.x = rp.x; v.y = rp.y;
        v.vx = 0; v.vy = 0;
        v.angle = Math.random() < 0.5 ? (Math.random() < 0.5 ? 0 : PI) : (Math.random() < 0.5 ? PI / 2 : -PI / 2);
        st.node = null; st.waypoint = null;
      }
    } else st.stuck = 0;

    driveVehicle(state, v, dt, { throttle, steer, handbrake: false });
  }

  /* ───────────────────────── 경찰 AI ───────────────────────── */
  function nearestPlayerTarget(state) {
    const p = state.player;
    const v = playerVehicle(state);
    return v ? { x: v.x, y: v.y, isCar: true, ref: v } : { x: p.x, y: p.y, isCar: false, ref: p };
  }

  function aiPoliceCar(state, v, dt) {
    const w = state.wanted;
    const st = v.aiState || (v.aiState = { stuck: 0, lastDist: 1e9, dismounted: false, aimTimer: 0 });
    v.siren = w.level > 0 ? 1 : 0;

    if (w.level === 0) {
      // 수배 해제 → 유유히 사라진다
      v.ai = 'leave';
      const n = nearestNode(v.x, v.y);
      const wp = nodePos(n.i, n.j);
      const desired = angleTo(v.x, v.y, wp.x, wp.y);
      driveVehicle(state, v, dt, { throttle: 0.6, steer: clamp(norm(desired - v.angle) * 2, -1, 1) });
      v.despawn = (v.despawn || 0) + dt;
      if (v.despawn > 8 || dist(v.x, v.y, state.player.x, state.player.y) > 2000) v.removeMe = true;
      return;
    }

    const tgt = nearestPlayerTarget(state);
    const d = dist(v.x, v.y, tgt.x, tgt.y);
    const lead = clamp(d / 400, 0, 1.2);
    const predX = tgt.x + (tgt.ref.vx || 0) * lead * 0.5;
    const predY = tgt.y + (tgt.ref.vy || 0) * lead * 0.5;
    const desired = angleTo(v.x, v.y, predX, predY);
    const diff = norm(desired - v.angle);
    const steer = clamp(diff * 2.8, -1, 1);
    const speed = Math.abs(v.speed || 0);

    let throttle = 1;
    if (d < 190 && speed > 220) throttle = 0.2;
    if (Math.abs(diff) > 1.6 && speed > 150) throttle = -0.4;

    // 막혔을 때
    if (speed < 46) {
      st.stuck += dt;
      if (st.stuck > 1.6) { throttle = -1 * (Math.random() < 0.7 ? 1 : -1); st.stuck = 0; }
    } else st.stuck = 0;

    // ★2+ : 하차 사격
    const wantDismount = (w.level >= 2 && d < 320 && !st.dismounted && Math.random() < dt * 1.1) ||
                        (st.stuck > 3 && d < 420 && !st.dismounted);
    if (wantDismount) {
      st.dismounted = true;
      v.ai = 'parked';
      v.driver = 'none';
      v.throttle = 0;
      const swat = v.type === 'swat';
      const n = swat ? 2 : 1;
      for (let i = 0; i < n; i++) {
        const a = v.angle + PI / 2 + (i ? PI : 0);
        const cop = spawnCop(state, v.x + Math.cos(a) * 30, v.y + Math.sin(a) * 30, { swat });
        cop.state = 'hunt';
      }
      addEvent(state, swat ? 'SWAT 요원이 내린다!' : '경찰이 차에서 내려 사격한다', 'police');
      return;
    }

    driveVehicle(state, v, dt, { throttle, steer, handbrake: d < 120 && speed > 260 });

    // 차량 저격(★3+ 경찰은 달리는 차에서 사격)
    if (w.level >= 3 && d < 380 && Math.abs(diff) < 0.7) {
      st.aimTimer -= dt;
      if (st.aimTimer <= 0) {
        st.aimTimer = rand(0.8, 1.6);
        const origin = { x: v.x, y: v.y };
        if (hasLineOfSight(state, origin.x, origin.y, tgt.x, tgt.y)) {
          fireBullet(state, origin.x + Math.cos(desired) * 26, origin.y + Math.sin(desired) * 26, desired + rand(-0.08, 0.08), 'pistol', 'cop', 0);
          state.messages.push({ type: 'copShot' });
        }
      }
    }

    // 플레이어 차량에 충돌하면 heat 유지
    if (d < 60) w.evadeTimer = 0;
  }

  function aiPed(state, ped, dt) {
    if (ped.dead || ped.type === 'cop') return;
    let threat = null;
    if (ped.panic > 0) {
      ped.panic -= dt;
      // 가장 가까운 차나 플레이어 반대로 도망
      const p = state.player;
      let bestD = 620, tx = p.x, ty = p.y;
      for (let i = 0; i < state.vehicles.length; i++) {
        const v = state.vehicles[i];
        if (v.dead) continue;
        const d = dist(v.x, v.y, ped.x, ped.y);
        if (d < bestD && Math.abs(v.speed || 0) > 80) { bestD = d; tx = v.x; ty = v.y; }
      }
      threat = { x: tx, y: ty };
    }
    // 차량에 치일 뻔하면 회피
    for (let i = 0; i < state.vehicles.length; i++) {
      const v = state.vehicles[i];
      if (v.dead) continue;
      const d = dist(v.x, v.y, ped.x, ped.y);
      if (d < 110 && Math.abs(v.speed || 0) > 70) {
        threat = { x: v.x, y: v.y };
        ped.panic = Math.max(ped.panic, 1.2);
      }
    }

    if (!ped.target || dist(ped.x, ped.y, ped.target.x, ped.target.y) < 16 || (ped.repath = (ped.repath || 0) - dt) <= 0) {
      const b = state.city.blocks[clamp(Math.floor((ped.y - ROAD_W) / (BLOCK + ROAD_W)), 0, GRID - 1) * GRID +
        clamp(Math.floor((ped.x - ROAD_W) / (BLOCK + ROAD_W)), 0, GRID - 1)] || state.city.blocks[0];
      const side = randInt(0, 3);
      const pad = rand(8, SIDEWALK - 8);
      const t = side === 0 ? { x: b.x + pad, y: b.y + rand(0, BLOCK) }
        : side === 1 ? { x: b.x + BLOCK - pad, y: b.y + rand(0, BLOCK) }
          : side === 2 ? { x: b.x + rand(0, BLOCK), y: b.y + pad }
            : { x: b.x + rand(0, BLOCK), y: b.y + BLOCK - pad };
      ped.target = t;
      ped.repath = rand(6, 12);
    }

    let angle;
    let spd = ped.baseSpeed;
    if (threat) {
      angle = angleTo(threat.x, threat.y, ped.x, ped.y);
      spd = ped.baseSpeed * 1.7;
    } else {
      angle = angleTo(ped.x, ped.y, ped.target.x, ped.target.y);
    }
    ped.angle = lerpAngle(ped.angle, angle, clamp(dt * 7, 0, 1));
    ped.x += Math.cos(ped.angle) * spd * dt;
    ped.y += Math.sin(ped.angle) * spd * dt;

    const pr = state.city.solids.query(ped.x, ped.y, ped.radius + 2);
    for (let i = 0; i < pr.length; i++) {
      const push = pushFromRect(pr[i], ped.x, ped.y, ped.radius);
      if (push) {
        ped.x += push.x; ped.y += push.y;
        ped.target = null;
        ped.repath = 0;
      }
    }

    // 차에 치임
    for (let i = 0; i < state.vehicles.length; i++) {
      const v = state.vehicles[i];
      if (v.dead) continue;
      const d = dist(v.x, v.y, ped.x, ped.y);
      if (d < (Math.max(v.w, v.h) / 2 + ped.radius) && Math.abs(v.speed || 0) > 90) {
        const dmg = Math.abs(v.speed) * 0.16;
        damagePed(state, ped, dmg, v.driver === 'player', v.x, v.y);
        if (v.driver === 'player') addHeat(state, 18);
        ped.panic = 3;
        break;
      }
    }
  }

  function aiCop(state, cop, dt) {
    if (cop.dead) return;
    const p = state.player;
    const veh = playerVehicle(state);
    const tgt = veh ? { x: veh.x, y: veh.y } : { x: p.x, y: p.y };
    const d = dist(cop.x, cop.y, tgt.x, tgt.y);
    const st = cop.aiState || (cop.aiState = { strafe: Math.random() < 0.5 ? 1 : -1, timer: 0 });

    let desired;
    if (d > 240) desired = angleTo(cop.x, cop.y, tgt.x, tgt.y);
    else {
      // 측면으로 돌며 사격
      const base = angleTo(tgt.x, tgt.y, cop.x, cop.y);
      desired = base + st.strafe * 0.9;
      st.timer -= dt;
      if (st.timer <= 0) { st.strafe *= -1; st.timer = rand(0.8, 1.8); }
    }
    cop.angle = lerpAngle(cop.angle, desired, clamp(dt * 6, 0, 1));
    const spd = d > 240 ? cop.speed : cop.speed * 0.7;
    cop.x += Math.cos(cop.angle) * spd * dt;
    cop.y += Math.sin(cop.angle) * spd * dt;

    const rects = state.city.solids.query(cop.x, cop.y, cop.radius + 2);
    for (let i = 0; i < rects.length; i++) {
      const push = pushFromRect(rects[i], cop.x, cop.y, cop.radius);
      if (push) { cop.x += push.x; cop.y += push.y; }
    }

    cop.cool -= dt;
    const range = cop.weapon === 'smg' ? 420 : 360;
    if (d < range && cop.cool <= 0 && hasLineOfSight(state, cop.x, cop.y, tgt.x, tgt.y)) {
      cop.cool = cop.weapon === 'smg' ? rand(0.12, 0.24) : rand(0.55, 0.95);
      const a = angleTo(cop.x, cop.y, tgt.x, tgt.y) + rand(-0.09, 0.09);
      fireBullet(state, cop.x + Math.cos(a) * 12, cop.y + Math.sin(a) * 12, a, cop.weapon || 'pistol', 'cop', 0);
      state.messages.push({ type: 'copShot' });
    }
  }

  /* ───────────────────────── 차량끼리 충돌 ───────────────────────── */
  function vehicleCollisions(state, dt) {
    const vs = state.vehicles;
    for (let i = 0; i < vs.length; i++) {
      const a = vs[i];
      if (a.dead) continue;
      for (let j = i + 1; j < vs.length; j++) {
        const b = vs[j];
        if (b.dead) continue;
        const ra = Math.max(a.w, a.h) * 0.5, rb = Math.max(b.w, b.h) * 0.5;
        const dx = b.x - a.x, dy = b.y - a.y;
        const d = Math.hypot(dx, dy);
        const minD = ra + rb;
        if (d >= minD || d < 0.001) continue;
        const nx = dx / d, ny = dy / d;
        const overlap = minD - d;
        const ma = (VEHICLE_TYPES[a.type] || {}).mass || 1;
        const mb = (VEHICLE_TYPES[b.type] || {}).mass || 1;
        const total = ma + mb;
        a.x -= nx * overlap * (mb / total);
        a.y -= ny * overlap * (mb / total);
        b.x += nx * overlap * (ma / total);
        b.y += ny * overlap * (ma / total);

        const relVx = b.vx - a.vx, relVy = b.vy - a.vy;
        const closing = relVx * nx + relVy * ny;
        if (closing < -20) {
          const imp = -closing;
          const jImp = imp * 0.5;
          a.vx -= nx * jImp * (mb / total) * 1.4;
          a.vy -= ny * jImp * (mb / total) * 1.4;
          b.vx += nx * jImp * (ma / total) * 1.4;
          b.vy += ny * jImp * (ma / total) * 1.4;
          if (imp > 70) {
            const dmg = (imp - 60) * 0.09;
            damageVehicle(state, a, dmg, 'crash');
            damageVehicle(state, b, dmg, 'crash');
            burst(state, (a.x + b.x) / 2, (a.y + b.y) / 2, 7, 'spark', {
              color: '#ffe28a', spdMin: 40, spdMax: 200, lifeMin: 0.15, lifeMax: 0.4
            });
            state.camera.shake = Math.min(16, state.camera.shake + imp * 0.03);
            state.messages.push({ type: 'crash' });
            if (a.driver === 'player' || b.driver === 'player') {
              // 경찰차를 들이받으면 수배 유지
              const other = a.driver === 'player' ? b : a;
              if (other.kind === 'police') addHeat(state, 6);
            }
          }
        }
      }
    }
  }

  /* ───────────────────────── 총알 ───────────────────────── */
  function updateBullets(state, dt) {
    const bs = state.bullets;
    for (let i = bs.length - 1; i >= 0; i--) {
      const b = bs[i];
      b.life -= dt;
      const steps = b.explosive ? 1 : 2;
      let hit = false;
      for (let s = 0; s < steps && !hit; s++) {
        b.x += b.vx * dt / steps;
        b.y += b.vy * dt / steps;
        // 건물
        const rects = state.city.solids.query(b.x, b.y, 2);
        for (let k = 0; k < rects.length; k++) {
          if (pointInRect(rects[k], b.x, b.y)) { hit = true; break; }
        }
        if (hit) {
          if (b.explosive) explode(state, b.x, b.y, 150, 85, b.owner === 'player');
          else burst(state, b.x, b.y, 4, 'spark', { color: '#ffd08a', spdMin: 20, spdMax: 110, lifeMin: 0.1, lifeMax: 0.3 });
          break;
        }
        // 보행자
        for (let k = 0; k < state.peds.length; k++) {
          const ped = state.peds[k];
          if (ped.dead) continue;
          if (b.owner === 'cop' && ped.type === 'cop') continue;
          if (b.owner === 'player' && ped.type === 'cop' && false) continue;
          if (dist2(b.x, b.y, ped.x, ped.y) < (ped.radius + 5) * (ped.radius + 5)) {
            if (b.explosive) { explode(state, b.x, b.y, 150, 85, b.owner === 'player'); }
            else damagePed(state, ped, b.dmg, b.owner === 'player', b.x, b.y);
            hit = true;
            break;
          }
        }
        if (hit) break;
        // 차량
        for (let k = 0; k < state.vehicles.length; k++) {
          const v = state.vehicles[k];
          if (v.dead) continue;
          if (b.owner === 'player' && v.driver === 'player') continue;
          if (b.owner === 'cop' && v.kind === 'police') continue;
          const hw = v.w / 2 + 4, hh = v.h / 2 + 4;
          const c = Math.cos(v.angle), sn = Math.sin(v.angle);
          const dx = b.x - v.x, dy = b.y - v.y;
          const lx = dx * c + dy * sn;
          const ly = -dx * sn + dy * c;
          if (Math.abs(lx) < hh && Math.abs(ly) < hw) {
            if (b.explosive) explode(state, b.x, b.y, 150, 85, b.owner === 'player');
            else {
              damageVehicle(state, v, b.dmg, 'shot');
              burst(state, b.x, b.y, 3, 'spark', { color: '#fff0b0', spdMin: 20, spdMax: 90, lifeMin: 0.1, lifeMax: 0.25 });
              if (b.owner === 'player' && v.kind === 'police') addHeat(state, 9);
              if (b.owner === 'player' && v.driver === 'npc' && Math.abs(v.speed || 0) < 30) {
                // 세워진 민간 차량을 쏘면 운전자 도주
                if (Math.random() < 0.3) v.driver = 'none';
              }
            }
            hit = true;
            break;
          }
        }
        // 플레이어
        if (!hit && b.owner === 'cop') {
          const p = state.player;
          if (!p.dead) {
            const veh = playerVehicle(state);
            if (veh) {
              // 탑승 중이면 차량이 맞는다(위에서 처리), 빗나가면 통과
            } else if (dist2(b.x, b.y, p.x, p.y) < (p.radius + 4) * (p.radius + 4)) {
              damagePlayer(state, b.dmg);
              hit = true;
            }
          }
        }
      }
      if (hit || b.life <= 0) bs.splice(i, 1);
    }
  }

  /* ───────────────────────── 픽업 / 스파이크 / 정비소 ───────────────────────── */
  function updatePickups(state, dt) {
    const p = state.player;
    for (let i = 0; i < state.pickups.length; i++) {
      const pk = state.pickups[i];
      pk.bob = (pk.bob || 0) + dt * 3;
      if (!pk.alive) {
        pk.timer -= dt;
        if (pk.timer <= 0) pk.alive = true;
        continue;
      }
      if (dist2(p.x, p.y, pk.x, pk.y) < 30 * 30) {
        pk.alive = false;
        pk.timer = 26;
        const w = WEAPONS[pk.kind];
        if (w && w.ammo !== Infinity) {
          p.ammo[pk.kind] = (p.ammo[pk.kind] || 0) + (pk.kind === 'rocket' ? 3 : pk.kind === 'smg' ? 90 : 45);
          p.weapon = pk.kind;
          addEvent(state, G.PICKUP_TYPES[pk.kind].label + ' 획득', 'pickup');
        } else if (pk.kind === 'armor') {
          p.armor = Math.min(100, p.armor + 60);
          addEvent(state, '방탄복 +60', 'pickup');
        } else if (pk.kind === 'repair') {
          const v = playerVehicle(state);
          if (v) { v.hp = Math.min(v.maxHp, v.hp + 70); v.burning = 0; v.explodeTimer = 0; }
          p.health = Math.min(p.maxHealth, p.health + 35);
          addEvent(state, '수리 완료', 'pickup');
        }
        fx(state, 'ring', pk.x, pk.y, { life: 0.4, size: 26, color: '#8ef58a', grow: 30 });
        state.messages.push({ type: 'pickup' });
      }
    }
  }

  function updateSpikes(state, dt) {
    for (let i = state.spikes.length - 1; i >= 0; i--) {
      const sp = state.spikes[i];
      sp.life -= dt;
      if (sp.life <= 0) { state.spikes.splice(i, 1); continue; }
      for (let k = 0; k < state.vehicles.length; k++) {
        const v = state.vehicles[k];
        if (v.dead) continue;
        if (v.armorTires > 0) { v.armorTires -= dt; continue; }
        if (Math.abs(v.x - sp.x) < sp.w / 2 + v.w / 2 && Math.abs(v.y - sp.y) < sp.h / 2 + v.h / 2) {
          v.armorTires = 1.2;
          v.vx *= 0.45; v.vy *= 0.45;
          damageVehicle(state, v, 26, 'spike');
          burst(state, v.x, v.y, 8, 'spark', { color: '#c8f7ff', spdMin: 30, spdMax: 160 });
          v.puncture = 2.2;
          if (v.driver === 'player') addEvent(state, '스파이크! 타이어가 터졌다', 'danger');
          state.spikes.splice(i, 1);
          break;
        }
      }
    }
  }

  function updatePaynSpray(state, dt) {
    const ps = state.city.paynspray;
    if (!ps) return;
    ps.cooldown = Math.max(0, ps.cooldown - dt);
    const p = state.player;
    const veh = playerVehicle(state);
    const inside = veh
      ? pointInRect(ps.marker, veh.x, veh.y)
      : pointInRect(ps.marker, p.x, p.y);
    ps.active = inside;
    if (inside && state.wanted.heat > 0 && ps.cooldown <= 0) {
      ps.cooldown = 4;
      state.wanted.heat = 0;
      state.wanted.level = 0;
      state.wanted.evadeTimer = 0;
      state.stats.sprays = (state.stats.sprays || 0) + 1;
      if (veh) {
        veh.hp = veh.maxHp;
        veh.burning = 0;
        veh.explodeTimer = 0;
        const pal = VEHICLE_TYPES[veh.type].palette;
        veh.color = pal[Math.floor(Math.random() * pal.length)];
        veh.vx *= 0.2; veh.vy *= 0.2;
      }
      addEvent(state, '정비소 — 수배 해제 & 차량 수리 완료', 'info');
      for (let i = 0; i < 3; i++) fx(state, 'ring', veh ? veh.x : p.x, veh ? veh.y : p.y, { life: 0.5 + i * 0.15, size: 40 + i * 22, color: '#39f5ff', grow: 40 });
      fx(state, 'float', (veh ? veh.x : p.x), (veh ? veh.y : p.y) - 46, { life: 1.4, size: 20, color: '#39f5ff', text: 'SPRAYED!' });
      state.messages.push({ type: 'spray' });
      // 주변 경찰 해산
      for (let i = 0; i < state.vehicles.length; i++) {
        const v = state.vehicles[i];
        if (v.kind === 'police' && v.driver === 'npc') v.ai = 'leave';
      }
    }
  }

  /* ───────────────────────── 파티클 / 마크 업데이트 ───────────────────────── */
  function updateFx(state, dt) {
    const arr = state.fx;
    for (let i = arr.length - 1; i >= 0; i--) {
      const f = arr[i];
      f.life -= dt;
      if (f.life <= 0) { arr.splice(i, 1); continue; }
      f.x += f.vx * dt;
      f.y += f.vy * dt;
      const damp = Math.exp(-f.drag * dt);
      f.vx *= damp; f.vy *= damp;
      if (f.grow) f.size += f.grow * dt;
      if (f.type === 'smoke') f.vy -= 12 * dt;
      if (f.type === 'debris') f.life -= dt * 0.4;
    }
    const marks = state.marks;
    for (let i = marks.length - 1; i >= 0; i--) {
      marks[i].life -= dt;
      if (marks[i].life <= 0) marks.splice(i, 1);
    }
    const scorches = state.scorches;
    if (scorches) {
      for (let i = scorches.length - 1; i >= 0; i--) {
        scorches[i].life -= dt;
        if (scorches[i].life <= 0) scorches.splice(i, 1);
      }
    }
  }

  /* ───────────────────────── 차량 폭발 타이머 / 정리 ───────────────────────── */
  function updateVehicleStates(state, dt) {
    for (let i = state.vehicles.length - 1; i >= 0; i--) {
      const v = state.vehicles[i];
      if (v.burning) {
        v.explodeTimer -= dt;
        if (Math.random() < dt * 12) {
          fx(state, 'fire', v.x + rand(-12, 12), v.y + rand(-16, 16), {
            vx: rand(-20, 20), vy: rand(-40, -10), life: rand(0.25, 0.6), size: rand(5, 12), color: Math.random() < 0.5 ? '#ffb03a' : '#ff5a2d'
          });
        }
        if (v.explodeTimer <= 0) {
          v.dead = true;
          const wasPlayer = v.driver === 'player';
          if (wasPlayer) {
            state.player.vehicleId = null;
            state.player.x = v.x; state.player.y = v.y;
            addEvent(state, '차가 폭발했다!', 'danger');
          }
          if (v.kind === 'police') { addMoney(state, 120); addHeat(state, 60); }
          else if (v.driver === 'player') { /* 내 차 폭발은 보상 없음 */ }
          else addMoney(state, 40);
          explode(state, v.x, v.y, 165, 95, true);
          // 잔해
          for (let k = 0; k < 6; k++) {
            fx(state, 'debris', v.x + rand(-14, 14), v.y + rand(-20, 20), {
              vx: rand(-90, 90), vy: rand(-90, 90), life: rand(0.6, 1.4), size: rand(3, 7), color: v.color, rot: rand(0, TAU), spin: rand(-8, 8)
            });
          }
          state.vehicles.splice(i, 1);
          continue;
        }
      }
      if (v.removeMe) { state.vehicles.splice(i, 1); continue; }
    }
    // 보행자 시체 정리
    for (let i = state.peds.length - 1; i >= 0; i--) {
      const ped = state.peds[i];
      if (ped.dead && state.time - (ped.deathAt || 0) > 24) state.peds.splice(i, 1);
      if (!ped.dead && (Math.abs(ped.x) > WORLD_SIZE + 300 || Math.abs(ped.y) > WORLD_SIZE + 300)) state.peds.splice(i, 1);
    }
    // 교통/보행자 보충
    let traffic = 0, peds = 0;
    for (let i = 0; i < state.vehicles.length; i++) if (state.vehicles[i].ai === 'traffic' && !state.vehicles[i].dead) traffic++;
    for (let i = 0; i < state.peds.length; i++) if (state.peds[i].type === 'ped' && !state.peds[i].dead) peds++;
    if (traffic < 20 && Math.random() < dt * 0.8) G.spawnTraffic(state);
    if (peds < 34 && Math.random() < dt * 1.2) G.spawnPed(state);
  }

  /* ───────────────────────── 카메라 ───────────────────────── */
  function updateCamera(state, dt) {
    const cam = state.camera;
    const p = state.player;
    const veh = playerVehicle(state);
    const tx = p.x, ty = p.y;
    const speed = veh ? Math.abs(veh.speed || 0) : Math.hypot(p.vx, p.vy);
    const maxS = veh ? (VEHICLE_TYPES[veh.type] || {}).maxSpeed || 300 : 190;
    // 작은 화면(모바일)에서는 더 넓게 보이도록 기본 줌을 낮춘다
    const bias = state.viewBias || 1;
    const targetZoom = (1 - clamp(speed / maxS, 0, 1) * 0.2) * bias;
    cam.x = lerp(cam.x, tx + (veh ? (veh.vx || 0) * 0.12 : 0), clamp(dt * 7, 0, 1));
    cam.y = lerp(cam.y, ty + (veh ? (veh.vy || 0) * 0.12 : 0), clamp(dt * 7, 0, 1));
    cam.zoom = lerp(cam.zoom, targetZoom, clamp(dt * 2.4, 0, 1));
    cam.shake = Math.max(0, cam.shake - dt * 26);
    cam.speed = speed;
  }

  /* ───────────────────────── 메인 틱 ───────────────────────── */
  function tick(state, dt) {
    if (!state || state.paused) return state;
    dt = Math.min(Math.max(dt || 0.016, 0.001), 0.05);
    state.time += dt;
    state.stats.frames++;
    state.stats.lastDt = dt;

    const inp = state.input;
    if (state.messages.length > 40) state.messages.length = 0;

    updatePlayer(state, dt);

    // 차량
    const veh = playerVehicle(state);
    for (let i = 0; i < state.vehicles.length; i++) {
      const v = state.vehicles[i];
      if (v.dead) continue;
      if (v === veh) continue; // 플레이어 차량은 updatePlayer에서 처리
      if (v.ai === 'traffic') aiTraffic(state, v, dt);
      else if (v.ai === 'chase') aiPoliceCar(state, v, dt);
      else if (v.ai === 'leave') {
        v.despawn = (v.despawn || 0) + dt;
        driveVehicle(state, v, dt, { throttle: 0.4, steer: Math.sin(state.time + v.id) * 0.3 });
        if (v.despawn > 6) v.removeMe = true;
      } else if (v.ai === 'idle') {
        // 세워진 차: 서서히 멈춘다
        driveVehicle(state, v, dt, { throttle: 0, steer: 0, handbrake: true });
        if (Math.abs(v.speed) < 4 && Math.abs(v.vx) + Math.abs(v.vy) < 6) v.ai = 'parked';
      }
      // 타이어 펑크 감속
      if (v.puncture > 0) {
        v.puncture -= dt;
        v.vx *= Math.exp(-0.9 * dt);
        v.vy *= Math.exp(-0.9 * dt);
      }
    }

    vehicleCollisions(state, dt);
    vehicleCollisions(state, dt);   // 두 번째 패스로 겹침(주행 중 밀집) 완화

    // 보행자 / 경찰
    for (let i = 0; i < state.peds.length; i++) {
      const ped = state.peds[i];
      if (ped.dead) continue;
      if (ped.type === 'cop' && state.wanted.level > 0) aiCop(state, ped, dt);
      else if (ped.type === 'cop') {
        // 수배 없으면 순찰
        ped.angle += Math.sin(state.time * 0.7 + ped.id) * dt * 0.8;
        ped.x += Math.cos(ped.angle) * ped.speed * 0.4 * dt;
        ped.y += Math.sin(ped.angle) * ped.speed * 0.4 * dt;
      } else aiPed(state, ped, dt);
    }

    updateBullets(state, dt);
    updateSpikes(state, dt);
    updatePickups(state, dt);
    updateVehicleStates(state, dt);
    updateWanted(state, dt);
    updatePaynSpray(state, dt);
    updateFx(state, dt);
    updateCamera(state, dt);

    if (state.combo.timer > 0) {
      state.combo.timer -= dt;
      if (state.combo.timer <= 0) { state.combo.timer = 0; state.combo.mult = 1; }
    }
    // 이벤트 만료
    while (state.events.length && state.time - state.events[0].t > 4.5) state.events.shift();
    return state;
  }

  Object.assign(G, {
    tick, fx, burst, skidMark, damageVehicle, damagePed, damagePlayer, explode,
    addMoney, addHeat, syncLevel, levelForHeat, hasLineOfSight, policeSees,
    enterVehicle, exitVehicle, toggleVehicle, targetVehicleForPlayer,
    playerFire, fireBullet, updateWanted, corners, pushFromRect, pointInRect,
    driveVehicle, STAR_THRESHOLDS, respawnPlayer
  });
  if (typeof module === 'object' && module.exports) module.exports = G;
})(typeof globalThis !== 'undefined' ? globalThis : this);
