/*!
 * NEON CITY RUN — game.js
 * 렌더링(캔버스), 카메라, Web Audio 합성음, 키보드/마우스/터치 입력, HUD, 미니맵, 게임 루프
 */
(function () {
  'use strict';
  const G = window.GTA;
  const { PI, TAU, clamp, lerp, dist, dist2, angleTo, rand, pick, ROAD_W, BLOCK, GRID, SIDEWALK, LANE, WORLD_SIZE, axis, VEHICLE_TYPES, WEAPONS, PICKUP_TYPES } = G;

  const canvas = document.getElementById('game');
  let ctx = canvas.getContext('2d', { alpha: false });
  const miniCanvas = document.getElementById('minimap');
  const mctx = miniCanvas.getContext('2d');

  // 반해상도 라이트 레이어 — 지면에 번지는 빛을 여기에 모아 한 번만 합성한다(픽셀 비용 1/4)
  const lightCanvas = document.createElement('canvas');
  const lctx = lightCanvas.getContext('2d');
  const LIGHT_SCALE = 0.5;
  let lightOn = true;

  let W = window.innerWidth, H = window.innerHeight, DPR = Math.min(2, window.devicePixelRatio || 1);
  // 적응형 해상도: 프레임이 밀리면 백킹 스토어를 살짝 줄여 60fps를 지킨다 (CSS 크기는 그대로)
  let renderScale = 1, CS = DPR, scaleFrozen = false;
  let state = null;
  let started = false;
  let paused = false;
  let showTouch = false;
  let mouse = { x: 0, y: 0, down: false, inside: true, moved: 0 };

  /* ───────────────────────── 사전 렌더 스프라이트 ───────────────────────── */
  function makeGlow(color, size) {
    const c = document.createElement('canvas');
    c.width = c.height = size;
    const g = c.getContext('2d');
    const grd = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    grd.addColorStop(0, color);
    grd.addColorStop(0.4, color.replace(/,[^,]+\)$/, ',0.45)'));
    grd.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = grd;
    g.fillRect(0, 0, size, size);
    return c;
  }
  const glowWhite = makeGlow('rgba(255,255,255,1)', 128);
  const glowCyan = makeGlow('rgba(57,245,255,1)', 128);
  const glowRed = makeGlow('rgba(255,60,80,1)', 96);
  const glowBlue = makeGlow('rgba(70,120,255,1)', 96);
  const glowAmber = makeGlow('rgba(255,200,70,1)', 96);
  const glowGreen = makeGlow('rgba(140,245,138,1)', 96);

  /* ── 색상별 네온 글로우/반사 캐시 ── */
  const glowCache = new Map();
  function glowHex(hex, size) {
    const key = hex + '|' + size;
    let g = glowCache.get(key);
    if (!g) { g = makeGlow(rgba(hex, 1), size); glowCache.set(key, g); }
    return g;
  }
  // 지정 크기의 타원형 빛 웅덩이 (아스팔트에 번지는 빛)
  function lightPool(hex, x, y, r, alpha, sx, sy) {
    ctx.globalAlpha = alpha;
    ctx.drawImage(glowHex(hex, 128), x - r, y - r * (sy || 1), r * 2, r * 2 * (sy || 1));
    ctx.globalAlpha = 1;
  }

  // 습한 아스팔트에 세로로 늘어지는 네온 반사
  const streakCache = new Map();
  function streakTex(hex) {
    let c = streakCache.get(hex);
    if (c) return c;
    c = document.createElement('canvas');
    c.width = 64; c.height = 256;
    const g = c.getContext('2d');
    const v = g.createLinearGradient(0, 0, 0, 256);
    v.addColorStop(0, rgba(hex, 0.55));
    v.addColorStop(0.22, rgba(hex, 0.28));
    v.addColorStop(0.62, rgba(hex, 0.07));
    v.addColorStop(1, rgba(hex, 0));
    g.fillStyle = v;
    g.fillRect(0, 0, 64, 256);
    g.globalCompositeOperation = 'destination-in';
    const h = g.createLinearGradient(0, 0, 64, 0);
    h.addColorStop(0, 'rgba(0,0,0,0)');
    h.addColorStop(0.5, 'rgba(0,0,0,1)');
    h.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = h;
    g.fillRect(0, 0, 64, 256);
    streakCache.set(hex, c);
    return c;
  }
  function drawStreak(hex, x, y, w, len, alpha) {
    ctx.globalAlpha = alpha;
    ctx.drawImage(streakTex(hex), x - w / 2, y - len * 0.12, w, len);
    ctx.globalAlpha = 1;
  }

  // 헤드라이트 콘 (정면 +x 로 열리는 부채꼴)
  const coneTex = (function () {
    const c = document.createElement('canvas');
    c.width = c.height = 128;
    const g = c.getContext('2d');
    const grd = g.createRadialGradient(64, 64, 2, 64, 64, 63);
    grd.addColorStop(0, 'rgba(255,246,214,0.95)');
    grd.addColorStop(0.35, 'rgba(255,236,180,0.40)');
    grd.addColorStop(0.72, 'rgba(255,226,160,0.13)');
    grd.addColorStop(1, 'rgba(255,220,150,0)');
    g.fillStyle = grd;
    g.beginPath();
    g.moveTo(64, 64);
    g.arc(64, 64, 62, -0.44, 0.44);
    g.closePath();
    g.fill();
    return c;
  })();
  function drawHeadlightCone(x, y, angle, len, alpha, wide) {
    // 텍스처 중심(꼭짓점)이 차 앞코에 오도록 배치 — 부채꼴이 정면으로 뻗는다
    const w = wide || 0.8;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle);
    ctx.globalAlpha = alpha;
    ctx.drawImage(coneTex, -len * 0.5, -len * w * 0.5, len, len * w);
    ctx.restore();
    ctx.globalAlpha = 1;
  }

  /* ── 네온 간판 스프라이트 (단어 · 색상별 1회 생성) ── */
  const SIGN_WORDS = ['ARCADE', 'CYBER', '24H', 'TURBO', 'NEON', 'HOTEL', 'RAMEN', 'DATA', 'SYNTH', 'CLUB', 'MOTEL', 'BAR', 'NOODLE', 'PACHINKO', 'GARAGE', 'LOVE'];
  const signCache = new Map();
  const vsignCache = new Map();
  function vsignSprite(word, color) {
    const key = word + '|' + color;
    let sp = vsignCache.get(key);
    if (sp) return sp;
    const fs = 30;
    const cw = 58, ch = word.length * (fs + 8) + 26;
    const c = document.createElement('canvas');
    c.width = cw; c.height = ch;
    const g = c.getContext('2d');
    g.font = '900 ' + fs + 'px "Segoe UI", Arial, sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.shadowColor = color;
    for (let i = 0; i < 3; i++) {
      g.shadowBlur = 22 - i * 7;
      g.fillStyle = color;
      for (let k = 0; k < word.length; k++) g.fillText(word[k], cw / 2, 16 + k * (fs + 8) + fs / 2);
    }
    g.shadowBlur = 0;
    g.fillStyle = 'rgba(255,255,255,0.95)';
    for (let k = 0; k < word.length; k++) g.fillText(word[k], cw / 2, 16 + k * (fs + 8) + fs / 2);
    sp = { canvas: c, w: cw, h: ch };
    vsignCache.set(key, sp);
    return sp;
  }
  function signSprite(word, color) {
    const key = word + '|' + color;
    let sp = signCache.get(key);
    if (sp) return sp;
    const fs = 40;
    const font = '900 ' + fs + 'px "Segoe UI", Impact, Arial, sans-serif';
    const meas = document.createElement('canvas').getContext('2d');
    meas.font = font;
    const tw = Math.ceil(meas.measureText(word).width);
    const cw = tw + 56, ch = 76;
    const c = document.createElement('canvas');
    c.width = cw; c.height = ch;
    const g = c.getContext('2d');
    g.font = font; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.shadowColor = color;
    for (let i = 0; i < 3; i++) {
      g.shadowBlur = 28 - i * 8;
      g.fillStyle = color;
      g.fillText(word, cw / 2, ch / 2);
    }
    g.shadowBlur = 0;
    g.fillStyle = 'rgba(255,255,255,0.94)';
    g.fillText(word, cw / 2, ch / 2);
    sp = { canvas: c, w: cw, h: ch };
    signCache.set(key, sp);
    return sp;
  }

  /* ── 비 (화면 좌표 스트라이크 + 월드 좌표 물방울 파문) ── */
  const rain = { drops: [], buckets: [[], [], []], ripples: [], wind: 0.22 };
  function initRain() {
    rain.drops.length = 0;
    for (let i = 0; i < 96; i++) {
      rain.drops.push({
        x: Math.random() * (W + 200) - 100, y: Math.random() * H - H,
        len: 12 + Math.random() * 26, spd: 760 + Math.random() * 620,
        a: 0.10 + Math.random() * 0.26, b: i % 3
      });
    }
    rain.ripples.length = 0;
    for (let i = 0; i < 18; i++) rain.ripples.push(newRipple(null, true));
  }
  function newRipple(cam, immediate) {
    const c = cam || { x: 0, y: 0, zoom: 1 };
    const rad = (Math.max(W, H) / 2 / (c.zoom || 1)) * 1.05;
    return {
      x: c.x + rand(-rad, rad), y: c.y + rand(-rad, rad),
      life: immediate ? Math.random() * 1.1 : rand(0.6, 1.2),
      max: 1.1, r: rand(4, 15)
    };
  }

  function drawGlow(img, x, y, radius, alpha) {
    ctx.globalAlpha = alpha;
    ctx.drawImage(img, x - radius, y - radius, radius * 2, radius * 2);
    ctx.globalAlpha = 1;
  }

  // '#rgb' / 'rgb(...)' / 'rgba(...)' 모두 받아 성분을 돌려준다 (NaN 방지)
  function parseColor(col) {
    if (!col) return { r: 200, g: 210, b: 230 };
    if (col[0] === '#') {
      let h = col.slice(1);
      if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
      const n = (i) => { const v = parseInt(h.substr(i, 2), 16); return isNaN(v) ? 0 : v; };
      return { r: n(0), g: n(2), b: n(4) };
    }
    const m = /rgba?\(([^)]+)\)/.exec(col);
    if (m) {
      const p = m[1].split(',').map((v) => parseFloat(v));
      return {
        r: isNaN(p[0]) ? 0 : p[0], g: isNaN(p[1]) ? 0 : p[1], b: isNaN(p[2]) ? 0 : p[2]
      };
    }
    return { r: 200, g: 210, b: 230 };
  }
  function hexToRgb(hex) { return parseColor(hex); }
  function shade(hex, f) {
    const c = parseColor(hex);
    const cl = (v) => Math.max(0, Math.min(255, Math.round((isNaN(v) ? 0 : v) * f)));
    return 'rgb(' + cl(c.r) + ',' + cl(c.g) + ',' + cl(c.b) + ')';
  }
  function rgba(hex, a) {
    const c = parseColor(hex);
    const cl = (v) => Math.max(0, Math.min(255, Math.round(isNaN(v) ? 0 : v)));
    return 'rgba(' + cl(c.r) + ',' + cl(c.g) + ',' + cl(c.b) + ',' + a + ')';
  }

  // 아스팔트 노이즈 텍스처
  const asphaltTex = (function () {
    const c = document.createElement('canvas');
    c.width = c.height = 128;
    const g = c.getContext('2d');
    g.fillStyle = '#1b1d24';
    g.fillRect(0, 0, 128, 128);
    for (let i = 0; i < 900; i++) {
      const v = Math.random();
      g.fillStyle = v > 0.5 ? 'rgba(255,255,255,' + (0.02 + Math.random() * 0.04) + ')' : 'rgba(0,0,0,' + (0.05 + Math.random() * 0.08) + ')';
      g.fillRect(Math.random() * 128, Math.random() * 128, 1 + Math.random() * 2, 1 + Math.random() * 2);
    }
    return ctx.createPattern(c, 'repeat');
  })();

  /* ───────────────────────── 화면 변환 ───────────────────────── */
  function resize() {
    W = window.innerWidth; H = window.innerHeight;
    if (state) state.viewBias = Math.min(W, H) < 760 ? 0.8 : 1;
    DPR = Math.min(2, window.devicePixelRatio || 1);
    CS = DPR * renderScale;
    canvas.width = Math.max(1, Math.floor(W * CS));
    canvas.height = Math.max(1, Math.floor(H * CS));
    canvas.style.width = W + 'px';
    canvas.style.height = H + 'px';
    const ms = Math.min(190, Math.max(120, Math.round(Math.min(W, H) * 0.22)));
    lightCanvas.width = Math.max(1, Math.round(W * LIGHT_SCALE));
    lightCanvas.height = Math.max(1, Math.round(H * LIGHT_SCALE));
    miniCanvas.width = ms * DPR; miniCanvas.height = ms * DPR;
    miniCanvas.style.width = ms + 'px'; miniCanvas.style.height = ms + 'px';
    miniSize = ms;
    if (rain.drops.length === 0 || Math.abs(W - rain.w0) > 120 || Math.abs(H - rain.h0) > 120) {
      rain.w0 = W; rain.h0 = H;
      initRain();
    }
  }
  let miniSize = 170;

  function screenToWorld(sx, sy) {
    const z = state.camera.zoom;
    return { x: (sx - W / 2) / z + state.camera.x, y: (sy - H / 2) / z + state.camera.y };
  }

  function applyCamera() {
    const cam = state.camera;
    const shake = cam.shake;
    const sx = shake ? rand(-shake, shake) : 0;
    const sy = shake ? rand(-shake, shake) : 0;
    ctx.setTransform(CS, 0, 0, CS, 0, 0);
    ctx.translate(W / 2 + sx, H / 2 + sy);
    // 폭발 등 큰 흔들림에는 아주 미세한 회전까지 준다
    if (shake > 3) ctx.rotate(rand(-1, 1) * shake * 0.0009);
    ctx.scale(cam.zoom, cam.zoom);
    ctx.translate(-cam.x, -cam.y);
  }

  function viewRect() {
    const cam = state.camera;
    const hw = W / 2 / cam.zoom + 120, hh = H / 2 / cam.zoom + 120;
    return { x0: cam.x - hw, y0: cam.y - hh, x1: cam.x + hw, y1: cam.y + hh };
  }

  /* ───────────────────────── 지면 렌더 ───────────────────────── */
  // 정적 지면(아스팔트·인도·차선·데칼)을 청크 단위로 한 번만 굽고 매 프레임 블릿한다.
  const CHUNK = 640;
  const CHUNK_MAX = 18;
  const groundChunks = new Map();
  const chunkQueue = [];
  const chunkPool = [];

  function bakeGroundChunk(key, cx, cy) {
    const tBake = performance.now();
    const c = chunkPool.pop() || document.createElement('canvas');
    c.width = CHUNK; c.height = CHUNK;
    const g = c.getContext('2d');
    const main = ctx;
    ctx = g;
    g.translate(-cx, -cy);
    drawGroundStatic({ x0: cx, y0: cy, x1: cx + CHUNK, y1: cy + CHUNK });
    ctx = main;
    const ch = { canvas: c };
    if (window.__CHUNK_MS && window.__CHUNK_MS.length < 200) window.__CHUNK_MS.push(+(performance.now() - tBake).toFixed(2));
    groundChunks.set(key, ch);
    if (groundChunks.size > CHUNK_MAX) {
      const oldestKey = groundChunks.keys().next().value;
      const old = groundChunks.get(oldestKey);
      groundChunks.delete(oldestKey);
      if (old && chunkPool.length < 6) chunkPool.push(old.canvas);
    }
    return ch;
  }

  function groundChunk(cx, cy) {
    const key = cx + ':' + cy;
    let ch = groundChunks.get(key);
    if (ch) {
      // LRU 갱신
      groundChunks.delete(key);
      groundChunks.set(key, ch);
      return ch;
    }
    return null;
  }

  // 프레임 밖에서 한 장씩 굽는다 (끊김 없이)
  function processChunkQueue(max) {
    let n = 0;
    while (chunkQueue.length && n < max) {
      const job = chunkQueue.shift();
      if (!groundChunks.has(job.key)) bakeGroundChunk(job.key, job.cx, job.cy);
      n++;
    }
  }

  function requestChunk(cx, cy) {
    const key = cx + ':' + cy;
    if (!groundChunks.has(key) && !chunkQueue.some((j) => j.key === key)) {
      chunkQueue.push({ key, cx, cy });
    }
  }

  // 진행 방향 바로 앞 청크만 미리 굽는다
  function prefetchChunks(view) {
    const cam = state.camera;
    const veh = G.playerVehicle(state);
    let dx = veh ? veh.vx : 0, dy = veh ? veh.vy : 0;
    const spd = Math.hypot(dx, dy);
    if (spd < 20) return;
    dx /= spd; dy /= spd;
    for (let k = 1; k <= 3; k++) {
      const cx = Math.floor((cam.x + dx * CHUNK * k) / CHUNK) * CHUNK;
      const cy = Math.floor((cam.y + dy * CHUNK * k) / CHUNK) * CHUNK;
      if (cx < 0 || cy < 0 || cx >= WORLD_SIZE || cy >= WORLD_SIZE) continue;
      requestChunk(cx, cy);
    }
  }

  function drawGround(view, dt) {
    const x0 = Math.floor(view.x0 / CHUNK) * CHUNK;
    const y0 = Math.floor(view.y0 / CHUNK) * CHUNK;
    let bakedThisFrame = 0;
    for (let cy = y0; cy < view.y1; cy += CHUNK) {
      for (let cx = x0; cx < view.x1; cx += CHUNK) {
        let ch = groundChunk(cx, cy);
        if (!ch) {
          // 보이는 청크는 바로 한 장만 굽고, 나머지는 다음 프레임으로 미룬다
          if (bakedThisFrame < 1) {
            ch = bakeGroundChunk(cx + ':' + cy, cx, cy);
            bakedThisFrame++;
          } else {
            ctx.fillStyle = '#1a1c23';
            ctx.fillRect(cx, cy, CHUNK, CHUNK);
            requestChunk(cx, cy);
            continue;
          }
        }
        // 화면에 걸치는 부분만 잘라서 블릿 (픽셀 낭비 제거)
        const sx = Math.max(0, view.x0 - cx), sy = Math.max(0, view.y0 - cy);
        const ex = Math.min(CHUNK, view.x1 - cx), ey = Math.min(CHUNK, view.y1 - cy);
        const w = ex - sx, h = ey - sy;
        if (w <= 0 || h <= 0) continue;
        ctx.drawImage(ch.canvas, sx, sy, w, h, cx + sx, cy + sy, w, h);
      }
    }
    if (GFX.ripples) drawRipples(view, dt);
  }

  function drawGroundStatic(view) {
    // 아스팔트 전체
    if (GFX.bg) {
      ctx.fillStyle = asphaltTex;
      ctx.fillRect(view.x0, view.y0, view.x1 - view.x0, view.y1 - view.y0);
    }
    // 젖은 아스팔트 음영
    if (GFX.bands) drawRoadSheen(view);

    // 블록(인도 + 내부)
    const b0 = clamp(Math.floor((view.x0 - ROAD_W) / (BLOCK + ROAD_W)), 0, GRID - 1);
    const b1 = clamp(Math.ceil((view.x1 - ROAD_W) / (BLOCK + ROAD_W)), 0, GRID - 1);
    const bj0 = clamp(Math.floor((view.y0 - ROAD_W) / (BLOCK + ROAD_W)), 0, GRID - 1);
    const bj1 = clamp(Math.ceil((view.y1 - ROAD_W) / (BLOCK + ROAD_W)), 0, GRID - 1);
    if (GFX.blocks) {
      for (let by = bj0; by <= bj1; by++) {
        for (let bx = b0; bx <= b1; bx++) {
          const b = state.city.blocks[by * GRID + bx];
          if (b) drawBlock(b, view);
        }
      }
    }
    if (GFX.markings) { drawRoadMarkings(view); drawStopLines(view); }
    if (GFX.decals) drawDecals(view);
  }

  // 도로 가장자리 그늘 (연석 밑 어두운 띠) — 화면 전체 그라디언트 대신 얇은 띠만
  function drawRoadSheen(view) {
    const half = ROAD_W / 2;
    ctx.fillStyle = 'rgba(0,0,0,0.30)';
    for (let i = 0; i <= GRID; i++) {
      const a = axis(i);
      if (a > view.y0 - ROAD_W && a < view.y1 + ROAD_W) {
        ctx.fillRect(view.x0, a - half, view.x1 - view.x0, 22);
        ctx.fillRect(view.x0, a + half - 22, view.x1 - view.x0, 22);
      }
      if (a > view.x0 - ROAD_W && a < view.x1 + ROAD_W) {
        ctx.fillRect(a - half, view.y0, 22, view.y1 - view.y0);
        ctx.fillRect(a + half - 22, view.y0, 22, view.y1 - view.y0);
      }
    }
  }

  // 교차로 진입 정지선
  function drawStopLines(view) {
    const half = ROAD_W / 2;
    ctx.fillStyle = 'rgba(240,248,255,0.20)';
    for (let i = 0; i <= GRID; i++) {
      for (let j = 0; j <= GRID; j++) {
        const x = axis(i), y = axis(j);
        if (x < view.x0 - 120 || x > view.x1 + 120 || y < view.y0 - 120 || y > view.y1 + 120) continue;
        // 가로 도로 좌/우 진입
        ctx.fillRect(x - half - 6, y - half + 12, 5, half - 22);
        ctx.fillRect(x + half + 1, y + 10, 5, half - 20);
        // 세로 도로 상/하 진입
        ctx.fillRect(x + 10, y - half - 6, half - 20, 5);
        ctx.fillRect(x - half + 12, y + half + 1, half - 22, 5);
      }
    }
  }

  // 빗방울 파문 (지면)
  function drawRipples(view, dt) {
    const cam = state.camera;
    ctx.lineWidth = 1;
    for (let i = 0; i < rain.ripples.length; i++) {
      const r = rain.ripples[i];
      r.life += dt;
      if (r.life >= r.max) { rain.ripples[i] = newRipple(cam, false); continue; }
      if (r.x < view.x0 || r.x > view.x1 || r.y < view.y0 || r.y > view.y1) continue;
      const p = r.life / r.max;
      const rad = r.r * (0.35 + p * 1.5);
      ctx.strokeStyle = 'rgba(150,210,255,' + (1 - p) * 0.30 + ')';
      ctx.beginPath();
      ctx.ellipse(r.x, r.y, rad, rad * 0.62, 0, 0, TAU);
      ctx.stroke();
      ctx.strokeStyle = 'rgba(200,235,255,' + (1 - p) * 0.14 + ')';
      ctx.beginPath();
      ctx.ellipse(r.x, r.y, rad * 0.6, rad * 0.38, 0, 0, TAU);
      ctx.stroke();
    }
  }

  function drawDecals(view) {
    for (const d of state.city.decals || []) {
      if (d.x < view.x0 || d.x > view.x1 || d.y < view.y0 || d.y > view.y1) continue;
      if (d.kind === 'manhole') {
        ctx.fillStyle = 'rgba(12,13,17,0.6)';
        ctx.beginPath(); ctx.arc(d.x, d.y, d.r, 0, TAU); ctx.fill();
        ctx.strokeStyle = 'rgba(150,175,200,0.22)';
        ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(d.x, d.y, d.r - 2, 0, TAU); ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(d.x - d.r + 4, d.y); ctx.lineTo(d.x + d.r - 4, d.y);
        ctx.moveTo(d.x, d.y - d.r + 4); ctx.lineTo(d.x, d.y + d.r - 4);
        ctx.stroke();
      } else if (d.kind === 'patch') {
        ctx.fillStyle = 'rgba(8,9,12,0.45)';
        ctx.beginPath();
        ctx.ellipse(d.x, d.y, d.r * 1.7, d.r * 1.1, d.r, 0, TAU);
        ctx.fill();
      } else {
        ctx.fillStyle = 'rgba(40,60,90,0.25)';
        ctx.beginPath();
        ctx.ellipse(d.x, d.y, d.r * 2.1, d.r * 1.2, 0.7, 0, TAU);
        ctx.fill();
      }
    }
  }

  function drawBlock(b, view) {
    // 인도 바깥 드롭섀도 (연석이 도로 위에 떠 보이게)
    ctx.fillStyle = 'rgba(0,0,0,0.30)';
    ctx.fillRect(b.x - 8, b.y - 8, b.w + 16, b.h + 16);
    // 인도
    ctx.fillStyle = '#252a35';
    ctx.fillRect(b.x, b.y, b.w, b.h);
    // 인도 타일 격자
    ctx.strokeStyle = 'rgba(190,215,255,0.045)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let i = 1; i < 19; i++) {
      const t = b.x + (b.w / 19) * i;
      if (t > view.x0 && t < view.x1) { ctx.moveTo(t, b.y); ctx.lineTo(t, b.y + b.h); }
      const u = b.y + (b.h / 19) * i;
      if (u > view.y0 && u < view.y1) { ctx.moveTo(b.x, u); ctx.lineTo(b.x + b.w, u); }
    }
    ctx.stroke();
    // 연석(커브) — 위/왼쪽은 밝게, 아래/오른쪽은 어둡게
    ctx.strokeStyle = 'rgba(190,215,245,0.22)';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(b.x + 1.5, b.y + b.h); ctx.lineTo(b.x + 1.5, b.y + 1.5); ctx.lineTo(b.x + b.w, b.y + 1.5);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(0,0,0,0.45)';
    ctx.beginPath();
    ctx.moveTo(b.x + b.w - 1.5, b.y); ctx.lineTo(b.x + b.w - 1.5, b.y + b.h - 1.5); ctx.lineTo(b.x, b.y + b.h - 1.5);
    ctx.stroke();
    // 인도 안쪽 어두운 띠 (가장자리 그늘)
    ctx.strokeStyle = 'rgba(0,0,0,0.16)';
    ctx.lineWidth = 10;
    ctx.strokeRect(b.x + 7, b.y + 7, b.w - 14, b.h - 14);

    const ix = b.x + SIDEWALK, iy = b.y + SIDEWALK, iw = b.w - SIDEWALK * 2, ih = b.h - SIDEWALK * 2;
    if (b.kind === 'park') {
      // 잔디 — 어둡고 얼룩진 톤
      const gg = ctx.createLinearGradient(ix, iy, ix + iw, iy + ih);
      gg.addColorStop(0, '#1a3d24');
      gg.addColorStop(0.55, '#15331e');
      gg.addColorStop(1, '#112b19');
      ctx.fillStyle = gg;
      ctx.fillRect(ix, iy, iw, ih);
      // 안쪽 그늘 테두리
      ctx.strokeStyle = 'rgba(4,12,8,0.55)';
      ctx.lineWidth = 14;
      ctx.strokeRect(ix + 7, iy + 7, iw - 14, ih - 14);
      // 잔디 얼룩
      const sd = b.x * 0.013 + b.y * 0.017;
      for (let i = 0; i < 16; i++) {
        const px = ix + ((i * 97 + sd * 31) % 100) / 100 * iw;
        const py = iy + ((i * 53 + sd * 17) % 100) / 100 * ih;
        ctx.fillStyle = i % 3 ? 'rgba(60,140,80,0.10)' : 'rgba(6,20,10,0.22)';
        ctx.beginPath();
        ctx.ellipse(px, py, 26 + (i % 4) * 12, 16 + (i % 3) * 9, i * 0.7, 0, TAU);
        ctx.fill();
      }
      // 산책로 (십자 + 둘레)
      ctx.strokeStyle = '#39423a';
      ctx.lineWidth = 17;
      ctx.beginPath();
      ctx.moveTo(ix, iy + ih / 2); ctx.lineTo(ix + iw, iy + ih / 2);
      ctx.moveTo(ix + iw / 2, iy); ctx.lineTo(ix + iw / 2, iy + ih);
      ctx.stroke();
      ctx.strokeStyle = 'rgba(200,225,190,0.10)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(ix, iy + ih / 2 - 7); ctx.lineTo(ix + iw, iy + ih / 2 - 7);
      ctx.moveTo(ix + iw / 2 - 7, iy); ctx.lineTo(ix + iw / 2 - 7, iy + ih);
      ctx.stroke();
      // 연못
      ctx.fillStyle = 'rgba(20,60,90,0.55)';
      ctx.beginPath();
      ctx.ellipse(ix + iw * 0.72, iy + ih * 0.28, iw * 0.14, ih * 0.1, 0.3, 0, TAU);
      ctx.fill();
      ctx.strokeStyle = 'rgba(120,220,255,0.18)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.ellipse(ix + iw * 0.72, iy + ih * 0.28, iw * 0.14, ih * 0.1, 0.3, 0, TAU);
      ctx.stroke();
      // 나무
      for (const t of b.trees || []) {
        ctx.fillStyle = 'rgba(0,0,0,0.4)';
        ctx.beginPath(); ctx.arc(t.x + 6, t.y + 7, t.r, 0, TAU); ctx.fill();
        ctx.fillStyle = t.tint > 0.6 ? '#235f39' : '#1b4c2c';
        ctx.beginPath(); ctx.arc(t.x, t.y, t.r, 0, TAU); ctx.fill();
        ctx.fillStyle = 'rgba(150,255,180,0.22)';
        ctx.beginPath(); ctx.arc(t.x - t.r * 0.3, t.y - t.r * 0.35, t.r * 0.45, 0, TAU); ctx.fill();
        ctx.fillStyle = 'rgba(10,20,14,0.5)';
        ctx.beginPath(); ctx.arc(t.x + t.r * 0.35, t.y + t.r * 0.3, t.r * 0.5, 0, TAU); ctx.fill();
      }
      // 경계 관목
      for (let i = 0; i < 14; i++) {
        const side = i % 4;
        const u = ((i * 37 + sd * 11) % 100) / 100;
        const sx2 = side < 2 ? ix + u * iw : (side === 2 ? ix + 10 : ix + iw - 10);
        const sy2 = side < 2 ? (side === 0 ? iy + 10 : iy + ih - 10) : iy + u * ih;
        const rr = 7 + (i % 3) * 3;
        ctx.fillStyle = 'rgba(0,0,0,0.35)';
        ctx.beginPath(); ctx.arc(sx2 + 2, sy2 + 2, rr, 0, TAU); ctx.fill();
        ctx.fillStyle = i % 2 ? '#1d5230' : '#163f26';
        ctx.beginPath(); ctx.arc(sx2, sy2, rr, 0, TAU); ctx.fill();
      }
      // 공원 램프 (네 모서리)
      for (let k = 0; k < 4; k++) {
        const lx = ix + (k % 2 ? iw - 18 : 18);
        const ly = iy + (k < 2 ? 18 : ih - 18);
        ctx.fillStyle = 'rgba(255,232,170,0.75)';
        ctx.beginPath(); ctx.arc(lx, ly, 3, 0, TAU); ctx.fill();
        ctx.fillStyle = 'rgba(255,210,120,0.10)';
        ctx.beginPath(); ctx.arc(lx, ly, 9, 0, TAU); ctx.fill();
      }
      // 벤치
      for (let k = 0; k < 3; k++) {
        const bx2 = ix + iw * (0.2 + k * 0.24), by2 = iy + ih * 0.5 + (k % 2 ? 12 : -12);
        ctx.fillStyle = 'rgba(0,0,0,0.35)';
        ctx.fillRect(bx2 + 2, by2 + 2, 30, 8);
        ctx.fillStyle = '#6b5237';
        ctx.fillRect(bx2, by2, 30, 7);
        ctx.fillStyle = 'rgba(255,255,255,0.12)';
        ctx.fillRect(bx2, by2, 30, 2);
      }
    } else if (b.kind === 'parking') {
      ctx.fillStyle = '#1c1f27';
      ctx.fillRect(ix, iy, iw, ih);
      // 주차 구획
      ctx.strokeStyle = 'rgba(210,230,255,0.22)';
      ctx.lineWidth = 2;
      for (let i = 0; i <= 4; i++) {
        const x = ix + 26 + i * ((iw - 52) / 4);
        ctx.beginPath(); ctx.moveTo(x, iy + 26); ctx.lineTo(x, iy + ih / 2 - 14); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(x, iy + ih / 2 + 14); ctx.lineTo(x, iy + ih - 26); ctx.stroke();
      }
      ctx.strokeStyle = 'rgba(255,210,80,0.30)';
      ctx.setLineDash([9, 11]);
      ctx.beginPath(); ctx.moveTo(ix + 12, iy + ih / 2); ctx.lineTo(ix + iw - 12, iy + ih / 2); ctx.stroke();
      ctx.setLineDash([]);
      // 콘크리트 이음매
      ctx.strokeStyle = 'rgba(0,0,0,0.35)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let i = 1; i < 4; i++) { ctx.moveTo(ix, iy + (ih / 4) * i); ctx.lineTo(ix + iw, iy + (ih / 4) * i); }
      ctx.stroke();
      // 바닥 화살표
      ctx.fillStyle = 'rgba(230,240,255,0.16)';
      for (let k = 0; k < 2; k++) {
        const ax2 = ix + iw * (0.25 + k * 0.5), ay2 = iy + ih - 44;
        ctx.beginPath();
        ctx.moveTo(ax2, ay2 - 12); ctx.lineTo(ax2 + 9, ay2); ctx.lineTo(ax2 - 9, ay2);
        ctx.closePath(); ctx.fill();
      }
      // 관리 부스 (불 켜진 창)
      const bxx = ix + iw - 54, byy = iy + 16;
      ctx.fillStyle = 'rgba(0,0,0,0.45)';
      ctx.fillRect(bxx + 3, byy + 3, 40, 26);
      ctx.fillStyle = '#2b303c';
      ctx.fillRect(bxx, byy, 40, 26);
      ctx.fillStyle = 'rgba(255,226,150,0.65)';
      ctx.fillRect(bxx + 6, byy + 5, 28, 10);
      // 주차장 램프
      for (let k = 0; k < 2; k++) {
        ctx.fillStyle = 'rgba(190,240,255,0.12)';
        ctx.beginPath();
        ctx.ellipse(ix + iw * (0.3 + k * 0.4), iy + ih * 0.2, iw * 0.11, ih * 0.07, 0, 0, TAU);
        ctx.fill();
        ctx.fillStyle = 'rgba(230,250,255,0.75)';
        ctx.fillRect(ix + iw * (0.3 + k * 0.4) - 2, iy + ih * 0.2 - 2, 4, 4);
      }
    } else if (b.kind === 'plaza') {
      ctx.fillStyle = '#1e222b';
      ctx.fillRect(ix, iy, iw, ih);
      // 바닥 타일
      ctx.strokeStyle = 'rgba(255,255,255,0.045)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let i = 1; i < 12; i++) {
        ctx.moveTo(ix + (iw / 12) * i, iy); ctx.lineTo(ix + (iw / 12) * i, iy + ih);
        ctx.moveTo(ix, iy + (ih / 12) * i); ctx.lineTo(ix + iw, iy + (ih / 12) * i);
      }
      ctx.stroke();
      // 중앙 네온 원형 무대
      const cx2 = ix + iw / 2, cy2 = iy + ih / 2;
      ctx.fillStyle = 'rgba(57,245,255,0.10)';
      ctx.beginPath(); ctx.arc(cx2, cy2, 74, 0, TAU); ctx.fill();
      ctx.strokeStyle = 'rgba(57,245,255,0.35)';
      ctx.lineWidth = 2.5;
      ctx.beginPath(); ctx.arc(cx2, cy2, 62, 0, TAU); ctx.stroke();
      ctx.strokeStyle = 'rgba(255,62,165,0.30)';
      ctx.beginPath(); ctx.arc(cx2, cy2, 40, 0, TAU); ctx.stroke();
      ctx.fillStyle = 'rgba(255,255,255,0.10)';
      ctx.beginPath(); ctx.arc(cx2, cy2, 14, 0, TAU); ctx.fill();
      // 조명 기둥
      for (let k = 0; k < 4; k++) {
        const a = k * PI / 2 + PI / 4;
        const lx = cx2 + Math.cos(a) * 96, ly = cy2 + Math.sin(a) * 96;
        ctx.fillStyle = 'rgba(255,225,150,0.2)';
        ctx.beginPath(); ctx.arc(lx, ly, 18, 0, TAU); ctx.fill();
        ctx.fillStyle = 'rgba(255,240,200,0.85)';
        ctx.beginPath(); ctx.arc(lx, ly, 2.6, 0, TAU); ctx.fill();
      }
    } else {
      ctx.fillStyle = '#171a21';
      ctx.fillRect(ix, iy, iw, ih);
      // 골목 자투리: 덤프스터·상자·물웅덩이
      const seed2 = (b.x * 7 + b.y * 13) | 0;
      const dx2 = ix + 30 + (seed2 % 40), dy2 = iy + ih - 46;
      ctx.fillStyle = 'rgba(0,0,0,0.4)';
      ctx.fillRect(dx2 + 3, dy2 + 3, 26, 18);
      ctx.fillStyle = '#2f4a3a';
      ctx.fillRect(dx2, dy2, 26, 18);
      ctx.fillStyle = 'rgba(120,255,180,0.18)';
      ctx.fillRect(dx2, dy2, 26, 3);
      if (seed2 % 3 === 0) {
        ctx.fillStyle = 'rgba(40,70,110,0.35)';
        ctx.beginPath();
        ctx.ellipse(ix + iw - 60, iy + 60, 26, 14, 0.4, 0, TAU);
        ctx.fill();
        ctx.strokeStyle = 'rgba(140,210,255,0.18)';
        ctx.stroke();
      }
    }
    // 공중전화 박스
    for (const pb of state.city.phoneBooths) {
      if (pb.x < b.x || pb.x > b.x + b.w || pb.y < b.y || pb.y > b.y + b.h) continue;
      ctx.fillStyle = 'rgba(0,0,0,0.4)';
      ctx.fillRect(pb.x + 4, pb.y + 4, pb.w, pb.h);
      ctx.fillStyle = '#2b5f8f';
      ctx.fillRect(pb.x, pb.y, pb.w, pb.h);
      ctx.fillStyle = 'rgba(160,230,255,0.8)';
      ctx.fillRect(pb.x + 3, pb.y + 3, pb.w - 6, pb.h - 8);
    }
  }

  function drawRoadMarkings(view) {
    ctx.lineCap = 'butt';
    for (let i = 0; i <= GRID; i++) {
      const a = axis(i);
      // 가로 도로 (y = a)
      if (a > view.y0 - 60 && a < view.y1 + 60) {
        drawLaneMarks(a, view.x0, view.x1, true);
        for (let j = 0; j <= GRID; j++) {
          const x = axis(j);
          if (x < view.x0 - 200 || x > view.x1 + 200) continue;
          drawCrosswalk(x, a);
        }
      }
      // 세로 도로 (x = a)
      if (a > view.x0 - 60 && a < view.x1 + 60) {
        drawLaneMarks(a, view.y0, view.y1, false);
      }
    }
  }

  function drawLaneMarks(c, s0, s1, horizontal) {
    const len = s1 - s0;
    const start = Math.floor(s0 / 52) * 52;
    ctx.strokeStyle = 'rgba(255,214,92,0.55)';
    ctx.lineWidth = 2.5;
    ctx.setLineDash([26, 26]);
    ctx.beginPath();
    if (horizontal) { ctx.moveTo(start, c); ctx.lineTo(s1, c); }
    else { ctx.moveTo(c, start); ctx.lineTo(c, s1); }
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.strokeStyle = 'rgba(220,235,255,0.16)';
    ctx.lineWidth = 3;
    if (horizontal) {
      ctx.beginPath(); ctx.moveTo(s0, c - LANE); ctx.lineTo(s1, c - LANE); ctx.moveTo(s0, c + LANE); ctx.lineTo(s1, c + LANE); ctx.stroke();
    } else {
      ctx.beginPath(); ctx.moveTo(c - LANE, s0); ctx.lineTo(c - LANE, s1); ctx.moveTo(c + LANE, s0); ctx.lineTo(c + LANE, s1); ctx.stroke();
    }
  }

  function drawCrosswalk(x, y) {
    const half = ROAD_W / 2;
    ctx.fillStyle = 'rgba(235,245,255,0.30)';
    const bands = [
      { x: x - LANE, y: y - half, w: LANE * 2, h: 26, vert: true },
      { x: x - LANE, y: y + half - 26, w: LANE * 2, h: 26, vert: true },
      { x: x - half, y: y - LANE, w: 26, h: LANE * 2, vert: false },
      { x: x + half - 26, y: y - LANE, w: 26, h: LANE * 2, vert: false }
    ];
    for (const bd of bands) {
      for (let k = 0; k < 6; k++) {
        if (bd.vert) ctx.fillRect(bd.x + k * 17 + 2, bd.y, 10, bd.h);
        else ctx.fillRect(bd.x, bd.y + k * 17 + 2, bd.w, 10);
      }
    }
  }

  /* ───────────────────────── 건물 렌더 ───────────────────────── */
  // 위에서 비스듬히 내려본 느낌: 지붕을 좌상단으로 밀어 올리고 오른쪽/아래 벽면에 창문을 그린다.
  // 건물 본체는 최초 1회 오프스크린 캔버스에 구워 두고(정적), 간판·안테나만 매 프레임 그린다.
  const buildingSpriteCache = new Map();
  const BUILDING_CACHE_MAX = 56;

  function buildingDecor(b) {
    if (b._decor) return b._decor;
    let s = ((b.seed || 1) * 2654435761 + Math.round(b.w) * 31 + Math.round(b.h) * 17) >>> 0;
    const rnd = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
    const d = {
      tiers: b.height > 62 ? 3 : b.height > 40 ? 2 : 1,
      helipad: !b.garage && rnd() < 0.24,
      garden: !b.garage && rnd() < 0.22,
      antenna: rnd() < 0.66,
      dish: rnd() < 0.32,
      tank: rnd() < 0.36,
      vents: 1 + Math.floor(rnd() * 3),
      ac: rnd() < 0.75,
      pipes: rnd() < 0.5,
      number: !b.garage && rnd() < 0.3 ? String(1 + Math.floor(rnd() * 40)) : null,
      sign: null,
      flickWin: rnd() < 0.5 ? { i: Math.floor(rnd() * 6), p: rnd() * TAU } : null
    };
    if (b.neon) {
      const roll = rnd();
      d.sign = {
        word: SIGN_WORDS[Math.floor(rnd() * SIGN_WORDS.length)],
        color: b.neon,
        style: roll < 0.40 ? 'roof' : roll < 0.74 ? 'blade' : 'wall',
        phase: rnd() * TAU,
        speed: 0.7 + rnd() * 1.9,
        chase: rnd() < 0.62,
        off: rnd() < 0.07
      };
    }
    b._decor = d;
    return d;
  }

  // 발자국(x,y,w,h) 위에 높이 e 만큼 쌓은 입체. 지붕은 좌상단으로 밀린다.
  function drawVolume(g, x, y, w, h, e, wallHex, roofHex, b, withWindows) {
    const s = Math.max(4, e * 0.52);
    // 오른쪽 벽
    const grad = g.createLinearGradient(x + w - s, y - s, x + w, y + h);
    grad.addColorStop(0, shade(wallHex, 0.92));
    grad.addColorStop(0.55, shade(wallHex, 0.7));
    grad.addColorStop(1, shade(wallHex, 0.42));
    g.fillStyle = grad;
    g.beginPath();
    g.moveTo(x + w, y); g.lineTo(x + w, y + h);
    g.lineTo(x + w - s, y + h - s); g.lineTo(x + w - s, y - s);
    g.closePath(); g.fill();
    // 아래 벽 (가장 어둡다)
    const g2 = g.createLinearGradient(x, y + h - s, x, y + h);
    g2.addColorStop(0, shade(wallHex, 0.42));
    g2.addColorStop(1, shade(wallHex, 0.24));
    g.fillStyle = g2;
    g.beginPath();
    g.moveTo(x, y + h); g.lineTo(x + w, y + h);
    g.lineTo(x + w - s, y + h - s); g.lineTo(x - s, y + h - s);
    g.closePath(); g.fill();
    // 벽 모서리 하이라이트
    g.strokeStyle = 'rgba(170,205,255,0.18)';
    g.lineWidth = 1;
    g.beginPath();
    g.moveTo(x + w - s + 0.5, y - s); g.lineTo(x + w - s + 0.5, y + h - s);
    g.stroke();
    if (withWindows && b && b.windows) drawWallWindows(g, x, y, w, h, s, b);

    // 지붕판
    g.fillStyle = roofHex;
    g.fillRect(x - s, y - s, w, h);
    // 지붕 위쪽에서 떨어지는 빛 (좌상단 밝고 우하단 어둡게)
    const rg = g.createLinearGradient(x - s, y - s, x - s + w, y - s + h);
    rg.addColorStop(0, 'rgba(190,220,255,0.10)');
    rg.addColorStop(0.5, 'rgba(180,210,255,0.02)');
    rg.addColorStop(1, 'rgba(0,0,0,0.30)');
    g.fillStyle = rg;
    g.fillRect(x - s, y - s, w, h);
    // 지붕 파라펫 (테두리 벽)
    g.strokeStyle = 'rgba(210,230,255,0.16)';
    g.lineWidth = 3;
    g.strokeRect(x - s + 1.5, y - s + 1.5, w - 3, h - 3);
    g.strokeStyle = 'rgba(0,0,0,0.42)';
    g.lineWidth = 1;
    g.strokeRect(x - s + 4, y - s + 4, w - 8, h - 8);
    // 지붕 위·왼쪽 림 라이트 / 아래·오른쪽 어두운 테두리
    g.strokeStyle = 'rgba(150,200,255,0.30)';
    g.lineWidth = 1.6;
    g.beginPath();
    g.moveTo(x - s, y + h - s); g.lineTo(x - s, y - s); g.lineTo(x + w - s, y - s);
    g.stroke();
    g.strokeStyle = 'rgba(0,0,0,0.6)';
    g.beginPath();
    g.moveTo(x + w - s, y - s); g.lineTo(x + w - s, y + h - s); g.lineTo(x - s, y + h - s);
    g.stroke();
    return { x: x - s, y: y - s, w: w, h: h, s: s };
  }

  function drawWallWindows(g, x, y, w, h, s, b) {
    const seed = b.seed || 0;
    const lit = ['#a8e4ff', '#ffe2b4', '#d6f1ff', '#ffc2e2', '#c6ffe0'];
    const rows = s > 17 ? 2 : 1;
    const winH = 5;
    // ── 오른쪽 벽 (세로 면) ──
    g.save();
    g.beginPath();
    g.moveTo(x + w, y); g.lineTo(x + w, y + h);
    g.lineTo(x + w - s, y + h - s); g.lineTo(x + w - s, y - s);
    g.closePath(); g.clip();
    // 층 슬래브
    g.strokeStyle = 'rgba(0,0,0,0.45)';
    g.lineWidth = 1;
    g.beginPath();
    for (let yy = y + 2; yy < y + h - s; yy += 12) {
      g.moveTo(x + w - s, yy); g.lineTo(x + w, yy);
    }
    g.stroke();
    for (let yy = y + 4; yy < y + h - s - 6; yy += 12) {
      for (let r = 0; r < rows; r++) {
        const wy = yy + r * 8;
        if (wy > y + h - s - 6) break;
        const on = ((yy * 3 + seed + r * 5) % 9) < 4;
        const col = lit[(Math.floor(yy / 6) + seed + r) % lit.length];
        g.globalAlpha = on ? 0.58 : 1;
        g.fillStyle = on ? col : 'rgba(120,160,210,0.10)';
        g.fillRect(x + w - s + 3, wy, Math.max(3, s - 7), winH);
        if (on) {
          g.globalAlpha = 0.10;
          g.fillStyle = col;
          g.fillRect(x + w - s + 2, wy - 1.5, Math.max(4, s - 5), winH + 3);
        }
      }
    }
    g.globalAlpha = 1;
    g.restore();
    // ── 아래 벽 (가로 면) ──
    g.save();
    g.beginPath();
    g.moveTo(x, y + h); g.lineTo(x + w, y + h);
    g.lineTo(x + w - s, y + h - s); g.lineTo(x - s, y + h - s);
    g.closePath(); g.clip();
    g.strokeStyle = 'rgba(0,0,0,0.4)';
    g.lineWidth = 1;
    g.beginPath();
    for (let xx = x + 6; xx < x + w - s; xx += 30) {
      g.moveTo(xx, y + h - s); g.lineTo(xx, y + h);
    }
    g.stroke();
    const stepX = 11;
    for (let xx = x + 4; xx < x + w - s - 6; xx += stepX) {
      for (let r = 0; r < rows; r++) {
        const wy = y + h - s + 4 + r * 9;
        if (wy > y + h - 7) break;
        const on = ((Math.floor(xx) * 2 + seed + r * 7) % 11) < 5;
        const col = lit[(Math.floor(xx / 3) + seed + r) % lit.length];
        g.globalAlpha = on ? 0.55 : 1;
        g.fillStyle = on ? col : 'rgba(120,160,210,0.09)';
        g.fillRect(xx, wy, 7, winH);
      }
    }
    g.globalAlpha = 1;
    g.restore();
    // 창문 빛 번짐
    g.save();
    g.globalCompositeOperation = 'lighter';
    for (let k = 0; k < 3; k++) {
      const wy = y + 8 + ((seed * 37 + k * 53) % Math.max(16, h - s - 16));
      g.fillStyle = 'rgba(150,235,255,0.10)';
      g.beginPath();
      g.ellipse(x + w - s + s * 0.45, wy + 2, Math.max(5, s * 0.75), 5, 0, 0, TAU);
      g.fill();
    }
    g.restore();
  }

  function drawRoofProps(g, r, b, d) {
    const x = r.x + 9, y = r.y + 8, w = r.w - 18, h = r.h - 16;
    const seed = b.seed || 0;
    // 옥상 포장 결
    g.strokeStyle = 'rgba(255,255,255,0.03)';
    g.lineWidth = 1;
    g.beginPath();
    for (let i = x + 24; i < x + w; i += 24) { g.moveTo(i, y); g.lineTo(i, y + h); }
    for (let j = y + 22; j < y + h; j += 22) { g.moveTo(x, j); g.lineTo(x + w, j); }
    g.stroke();
    // 넓은 옥상 패널 (미세한 톤 차)
    for (let k = 0; k < 2; k++) {
      const px = x + w * (0.05 + 0.45 * k), py = y + h * (0.1 + 0.3 * k);
      g.fillStyle = k ? 'rgba(255,255,255,0.022)' : 'rgba(0,0,0,0.10)';
      g.fillRect(px, py, w * 0.42, h * 0.36);
    }
    // 계단실 (옥상 출입구)
    const hx = x + w * 0.05, hy = y + h * 0.58, hw = w * 0.22, hh = h * 0.26;
    g.fillStyle = 'rgba(0,0,0,0.5)';
    g.fillRect(hx + 4, hy + 4, hw, hh);
    const hg = g.createLinearGradient(hx, hy, hx + hw, hy + hh);
    hg.addColorStop(0, 'rgba(200,225,255,0.20)');
    hg.addColorStop(1, 'rgba(120,150,190,0.10)');
    g.fillStyle = hg;
    g.fillRect(hx, hy, hw, hh);
    g.strokeStyle = 'rgba(220,240,255,0.22)';
    g.strokeRect(hx + 0.5, hy + 0.5, hw - 1, hh - 1);
    // 계단실 문 (빛이 새는)
    g.fillStyle = 'rgba(255,210,140,0.55)';
    g.fillRect(hx + hw * 0.36, hy + hh - 5, hw * 0.28, 4);

    if (d.garden) {
      g.fillStyle = '#14311c';
      g.fillRect(x + w * 0.42, y + h * 0.42, w * 0.5, h * 0.5);
      g.strokeStyle = 'rgba(120,255,170,0.18)';
      g.strokeRect(x + w * 0.42, y + h * 0.42, w * 0.5, h * 0.5);
      for (let k = 0; k < 4; k++) {
        const tx = x + w * (0.47 + 0.16 * (k % 2)), ty = y + h * (0.5 + 0.16 * Math.floor(k / 2));
        const tr = 9 + (seed + k * 7) % 6;
        g.fillStyle = 'rgba(0,0,0,0.4)';
        g.beginPath(); g.arc(tx + 3, ty + 4, tr, 0, TAU); g.fill();
        g.fillStyle = k % 2 ? '#1f5c34' : '#174a2a';
        g.beginPath(); g.arc(tx, ty, tr, 0, TAU); g.fill();
        g.fillStyle = 'rgba(150,255,180,0.28)';
        g.beginPath(); g.arc(tx - tr * 0.3, ty - tr * 0.35, tr * 0.4, 0, TAU); g.fill();
      }
    }
    if (d.helipad) {
      const hpx = x + w * 0.34, hpy = y + h * 0.34, hr = Math.min(w, h) * 0.22;
      g.fillStyle = 'rgba(10,15,22,0.85)';
      g.beginPath(); g.arc(hpx, hpy, hr, 0, TAU); g.fill();
      g.strokeStyle = 'rgba(255,214,92,0.5)';
      g.lineWidth = 2;
      g.setLineDash([5, 4]);
      g.beginPath(); g.arc(hpx, hpy, hr, 0, TAU); g.stroke();
      g.setLineDash([]);
      g.strokeStyle = 'rgba(225,242,255,0.75)';
      g.lineWidth = 2.2;
      g.beginPath(); g.arc(hpx, hpy, hr * 0.74, 0, TAU); g.stroke();
      g.fillStyle = 'rgba(235,248,255,0.92)';
      g.font = 'bold ' + Math.round(hr * 0.95) + 'px Arial';
      g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText('H', hpx, hpy + 1);
      // 착륙 유도등
      for (let k = 0; k < 4; k++) {
        const a = k * PI / 2 + 0.78;
        g.fillStyle = 'rgba(255,225,120,0.8)';
        g.beginPath();
        g.arc(hpx + Math.cos(a) * hr * 0.9, hpy + Math.sin(a) * hr * 0.9, 2.2, 0, TAU);
        g.fill();
      }
      g.textAlign = 'left'; g.textBaseline = 'alphabetic';
    }
    if (d.tank) {
      const tx = x + w * 0.74, ty = y + h * 0.18, tr = Math.min(w, h) * 0.115;
      g.fillStyle = 'rgba(0,0,0,0.5)';
      g.beginPath(); g.arc(tx + 3, ty + 4, tr, 0, TAU); g.fill();
      g.fillStyle = '#454a5b';
      g.beginPath(); g.arc(tx, ty, tr, 0, TAU); g.fill();
      g.fillStyle = '#585f75';
      g.beginPath(); g.arc(tx - tr * 0.2, ty - tr * 0.22, tr * 0.7, 0, TAU); g.fill();
      g.strokeStyle = 'rgba(190,215,255,0.26)';
      g.lineWidth = 1;
      g.beginPath(); g.arc(tx, ty, tr * 0.45, 0, TAU); g.stroke();
      // 지지대 그림자
      g.strokeStyle = 'rgba(0,0,0,0.45)';
      g.beginPath();
      g.moveTo(tx - tr * 0.6, ty + tr * 0.7); g.lineTo(tx - tr * 1.1, ty + tr * 1.5);
      g.moveTo(tx + tr * 0.6, ty + tr * 0.7); g.lineTo(tx + tr * 1.1, ty + tr * 1.5);
      g.stroke();
    }
    if (d.ac) {
      for (let k = 0; k < 2; k++) {
        const ax = x + w * (0.1 + 0.17 * k), ay = y + h * 0.13;
        const aw = Math.max(13, w * 0.14), ah = Math.max(11, h * 0.1);
        g.fillStyle = 'rgba(0,0,0,0.45)';
        g.fillRect(ax + 2, ay + 3, aw, ah);
        g.fillStyle = '#6e7688';
        g.fillRect(ax, ay, aw, ah);
        g.strokeStyle = 'rgba(255,255,255,0.18)';
        g.strokeRect(ax + 0.5, ay + 0.5, aw - 1, ah - 1);
        g.strokeStyle = 'rgba(18,22,30,0.6)';
        g.beginPath();
        for (let i = 1; i < 4; i++) { g.moveTo(ax + 2, ay + (ah / 4) * i); g.lineTo(ax + aw - 2, ay + (ah / 4) * i); }
        g.stroke();
      }
    }
    for (let k = 0; k < d.vents; k++) {
      const vx = x + w * (0.3 + 0.15 * k), vy = y + h * 0.8;
      g.fillStyle = 'rgba(0,0,0,0.42)';
      g.beginPath(); g.ellipse(vx + 2, vy + 2, 6, 4, 0, 0, TAU); g.fill();
      g.fillStyle = '#565c6d';
      g.beginPath(); g.ellipse(vx, vy, 6, 4, 0, 0, TAU); g.fill();
      g.strokeStyle = 'rgba(0,0,0,0.55)';
      g.beginPath(); g.moveTo(vx - 4, vy); g.lineTo(vx + 4, vy); g.stroke();
    }
    if (d.pipes) {
      g.strokeStyle = 'rgba(150,170,200,0.25)';
      g.lineWidth = 2;
      g.beginPath();
      g.moveTo(x + w * 0.82, y + h * 0.62);
      g.lineTo(x + w * 0.82, y + h * 0.9);
      g.lineTo(x + w * 0.95, y + h * 0.9);
      g.stroke();
    }
    // 천창 (빛나는 유리)
    if (seed % 3 !== 0) {
      const sw = w * 0.2, sh = h * 0.1;
      const skx = x + w * 0.62, sky = y + h * 0.62;
      g.fillStyle = 'rgba(0,0,0,0.4)';
      g.fillRect(skx + 2, sky + 2, sw, sh);
      const sg2 = g.createLinearGradient(skx, sky, skx + sw, sky + sh);
      sg2.addColorStop(0, 'rgba(150,235,255,0.55)');
      sg2.addColorStop(1, 'rgba(40,90,140,0.5)');
      g.fillStyle = sg2;
      g.fillRect(skx, sky, sw, sh);
      g.strokeStyle = 'rgba(200,245,255,0.55)';
      g.lineWidth = 1.4;
      g.strokeRect(skx + 0.5, sky + 0.5, sw - 1, sh - 1);
      g.beginPath();
      g.moveTo(skx + sw / 2, sky); g.lineTo(skx + sw / 2, sky + sh);
      g.stroke();
    }
    // 덕트
    if (seed % 4 < 2) {
      g.fillStyle = 'rgba(0,0,0,0.35)';
      g.fillRect(x + w * 0.3 + 2, y + h * 0.44 + 2, w * 0.36, 7);
      g.fillStyle = '#5a6070';
      g.fillRect(x + w * 0.3, y + h * 0.44, w * 0.36, 6);
      g.fillStyle = 'rgba(255,255,255,0.14)';
      g.fillRect(x + w * 0.3, y + h * 0.44, w * 0.36, 1.5);
    }
    // 옥상 물웅덩이
    if (seed % 5 === 0) {
      g.fillStyle = 'rgba(40,90,150,0.20)';
      g.beginPath();
      g.ellipse(x + w * 0.42, y + h * 0.72, w * 0.12, h * 0.06, 0.3, 0, TAU);
      g.fill();
      g.strokeStyle = 'rgba(160,220,255,0.20)';
      g.lineWidth = 1;
      g.beginPath();
      g.ellipse(x + w * 0.42, y + h * 0.72, w * 0.12, h * 0.06, 0.3, 0, TAU);
      g.stroke();
    }
    // 지붕 주차 표시
    if (seed % 6 < 2 && w > 120) {
      g.strokeStyle = 'rgba(255,210,90,0.20)';
      g.lineWidth = 2;
      g.setLineDash([10, 8]);
      g.beginPath();
      g.moveTo(x + w * 0.08, y + h * 0.86); g.lineTo(x + w * 0.92, y + h * 0.86);
      g.stroke();
      g.setLineDash([]);
    }
    if (d.dish) {
      const dx = x + w * 0.6, dy = y + h * 0.72;
      g.fillStyle = 'rgba(0,0,0,0.45)';
      g.beginPath(); g.ellipse(dx + 2, dy + 3, 8, 5, 0.5, 0, TAU); g.fill();
      g.fillStyle = '#7c8698';
      g.beginPath(); g.ellipse(dx, dy, 8, 5, 0.5, 0, TAU); g.fill();
      g.strokeStyle = 'rgba(220,240,255,0.35)';
      g.beginPath(); g.ellipse(dx, dy, 5, 3, 0.5, 0, TAU); g.stroke();
    }
    // 옥상 번호 표기
    if (d.number) {
      g.fillStyle = 'rgba(230,245,255,0.10)';
      g.font = 'bold ' + Math.round(Math.min(w, h) * 0.16) + 'px Arial';
      g.textAlign = 'center';
      g.fillText(d.number, x + w * 0.72, y + h * 0.55);
      g.textAlign = 'left';
    }
  }

  // 1층 상점가: 거리 쪽 벽면에 네온 쇼윈도 띠
  function drawStorefront(g, b, d, s0) {
    if (!b.neon || b.garage) return;
    const col = b.neon;
    const bx = b.w * 0.08, bw = b.w * 0.84;
    const by = b.h - s0 * 0.9;
    // 쇼윈도 빛
    g.fillStyle = rgba(col, 0.16);
    g.fillRect(bx, by - 2, bw, s0 * 0.72);
    // 유리 칸
    const n = Math.max(3, Math.round(bw / 34));
    for (let i = 0; i < n; i++) {
      const x = bx + (bw / n) * i + 1.5;
      const ww = bw / n - 3;
      g.fillStyle = i % 2 ? rgba(col, 0.38) : 'rgba(255,236,190,0.28)';
      g.fillRect(x, by, ww, s0 * 0.55);
      g.fillStyle = 'rgba(255,255,255,0.22)';
      g.fillRect(x, by, ww, 1.4);
    }
    // 차양
    g.fillStyle = 'rgba(10,14,20,0.75)';
    g.fillRect(bx, by - 3.5, bw, 2.5);
  }

  function buildBuildingSprite(b) {
    const d = buildingDecor(b);
    const H = clamp(b.height, 22, 80);
    const e0 = clamp(H * 0.72, 20, 58);
    const s0 = e0 * 0.52;
    const pad = 40;
    const cw = Math.ceil(b.w + s0 + pad * 2);
    const ch = Math.ceil(b.h + s0 + pad * 2);
    const c = document.createElement('canvas');
    c.width = cw; c.height = ch;
    const g = c.getContext('2d');
    g.translate(s0 + pad, s0 + pad);      // (0,0) = 발자국 좌상단

    // 바닥 그림자 (아래·오른쪽, 부드럽게)
    if ('filter' in g) g.filter = 'blur(8px)';
    g.fillStyle = 'rgba(0,0,0,0.62)';
    g.fillRect(11, 14, b.w, b.h);
    g.fillStyle = 'rgba(0,0,0,0.34)';
    g.fillRect(26, 34, b.w, b.h);
    if ('filter' in g) g.filter = 'none';

    // 1층 몸체
    let roof = drawVolume(g, 0, 0, b.w, b.h, e0, b.color, b.roof, b, true);
    // 상점가
    drawStorefront(g, b, d, s0);

    // 2·3층 (옥상 위에 다시 쌓는다)
    if (d.tiers >= 2) {
      const ix = b.w * 0.1, iy = b.h * 0.12;
      const iw = b.w * 0.66, ih = b.h * 0.6;
      const e1 = clamp(H * 0.6, 16, 44);
      roof = drawVolume(g, roof.x + ix, roof.y + iy, iw, ih, e1,
        shade(b.color, 1.1), shade(b.roof, 1.22), null, false);
      if (d.tiers >= 3) {
        const jx = iw * 0.22, jy = ih * 0.2;
        const e2 = clamp(H * 0.5, 14, 36);
        roof = drawVolume(g, roof.x + jx, roof.y + jy, iw * 0.66, ih * 0.62, e2,
          shade(b.color, 1.18), shade(b.roof, 1.34), null, false);
      }
    }

    drawRoofProps(g, roof, b, d);
    // 네온 건물: 지붕 파라펫 네온 띠 + 번짐
    if (b.neon) {
      g.save();
      g.globalCompositeOperation = 'lighter';
      const rx = roof.x + 2, ry = roof.y + 2, rw = roof.w - 4, rh = roof.h - 4;
      g.strokeStyle = rgba(b.neon, 0.07);
      g.lineWidth = 16;
      g.strokeRect(rx, ry, rw, rh);
      g.strokeStyle = rgba(b.neon, 0.20);
      g.lineWidth = 7;
      g.strokeRect(rx, ry, rw, rh);
      g.strokeStyle = rgba(b.neon, 0.55);
      g.lineWidth = 2.4;
      g.strokeRect(rx, ry, rw, rh);
      g.strokeStyle = 'rgba(255,255,255,0.30)';
      g.lineWidth = 1;
      g.strokeRect(rx, ry, rw, rh);
      g.restore();
    }
    // 거리 쪽 건물 밑 네온 언더글로우
    if (b.neon && !b.garage) {
      g.save();
      g.globalCompositeOperation = 'lighter';
      g.fillStyle = rgba(b.neon, 0.10);
      g.fillRect(b.w * 0.08, b.h - 2, b.w * 0.84, 14);
      g.fillStyle = rgba(b.neon, 0.5);
      g.fillRect(b.w * 0.12, b.h - 1.5, b.w * 0.76, 2.2);
      g.restore();
    }

    // 간판 / 안테나 위치 계산 (건물 로컬 좌표)
    d.ant = null;
    if (d.antenna) {
      d.ant = { x: roof.x + roof.w * (0.16 + ((b.seed || 3) % 50) / 100), y: roof.y + roof.h * 0.1 };
    }
    d.signRect = null;
    if (d.sign) {
      if (d.sign.style === 'roof') {
        const sw = Math.min(roof.w * 0.9, 188);
        d.signRect = { x: roof.x + (roof.w - sw) / 2, y: roof.y - 17, w: sw, h: 23, vertical: false };
      } else if (d.sign.style === 'blade') {
        const sh = Math.min(b.h * 0.62, 150);
        d.signRect = { x: b.w - s0 - 3, y: b.h * 0.14, w: 18, h: sh, vertical: true };
      } else {
        const sw = Math.min(b.w * 0.62, 140);
        d.signRect = { x: (b.w - sw) / 2, y: b.h - s0 * 0.72, w: sw, h: 17, vertical: false };
      }
    }

    return { canvas: c, x0: -(s0 + pad), y0: -(s0 + pad) };
  }

  function buildingSprite(b) {
    let sp = buildingSpriteCache.get(b);
    if (!sp) {
      sp = buildBuildingSprite(b);
      buildingSpriteCache.set(b, sp);
      if (buildingSpriteCache.size > BUILDING_CACHE_MAX) {
        const oldest = buildingSpriteCache.keys().next().value;
        buildingSpriteCache.delete(oldest);
      }
    }
    return sp;
  }

  // 네온 빌보드 — 프레임/텍스트/추격 점멸
  function drawBillboard(b, d) {
    const r = d.signRect;
    if (!r) return;
    const x = b.x + r.x, y = b.y + r.y, w = r.w, h = r.h;
    const t = state.time;
    const sg = d.sign;
    let a = 0.62 + 0.38 * Math.sin(t * sg.speed + sg.phase) * Math.sin(t * 2.7 + sg.phase * 1.9);
    a = clamp(a, 0.22, 1);
    if (sg.off) a *= 0.18;

    // 간판 뒤 빛무리 (지붕에 번지는 빛)
    drawGlow(glowHex(sg.color, 128), x + w / 2, y + h / 2, Math.max(w, h) * 0.9, 0.16 * a);

    // 지지대 · 뒷판 (입체감)
    ctx.fillStyle = 'rgba(8,11,18,0.95)';
    if (r.vertical) {
      ctx.fillRect(x - 2, y + 4, 3, 6);
      ctx.fillRect(x - 2, y + h - 10, 3, 6);
      ctx.fillRect(x - 4, y - 2, w + 8, h + 4);
    } else {
      ctx.fillRect(x + w * 0.2, y + h + 1, 4, 8);
      ctx.fillRect(x + w * 0.8 - 4, y + h + 1, 4, 8);
      ctx.fillRect(x - 4, y - 4, w + 8, h + 8);
    }
    // 패널
    ctx.fillStyle = 'rgba(10,14,24,0.96)';
    ctx.fillRect(x, y, w, h);
    // 네온 튜브 테두리
    ctx.globalAlpha = a * 0.95;
    ctx.strokeStyle = sg.color;
    ctx.lineWidth = 2;
    ctx.strokeRect(x + 1, y + 1, w - 2, h - 2);
    ctx.globalAlpha = 1;
    ctx.strokeStyle = rgba(sg.color, 0.3);
    ctx.lineWidth = 1;
    ctx.strokeRect(x - 3.5, y - 3.5, w + 7, h + 7);

    if (r.vertical) {
      const sp = vsignSprite(sg.word.slice(0, 8), sg.color);
      const dw = Math.min(w * 1.5, (h / sp.h) * sp.w);
      const dh = h;
      ctx.globalAlpha = a;
      ctx.drawImage(sp.canvas, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
      ctx.globalAlpha = 1;
    } else {
      const sp = signSprite(sg.word, sg.color);
      const dh = h * 0.92;
      const dw = Math.min(w * 0.96, dh * (sp.w / sp.h));
      ctx.globalAlpha = Math.min(1, a * 1.05);
      ctx.drawImage(sp.canvas, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
      ctx.globalAlpha = 1;
    }

    // 테두리를 도는 추격 점멸
    if (sg.chase && a > 0.2) {
      const per = 2 * (w + h);
      const n = 5;
      for (let i = 0; i < n; i++) {
        const u = ((t * 0.55 + i / n) % 1) * per;
        let px, py;
        if (u < w) { px = x + u; py = y; }
        else if (u < w + h) { px = x + w; py = y + (u - w); }
        else if (u < 2 * w + h) { px = x + w - (u - w - h); py = y + h; }
        else { px = x; py = y + h - (u - 2 * w - h); }
        ctx.fillStyle = 'rgba(255,255,255,' + (0.3 + a * 0.55) + ')';
        ctx.fillRect(px - 1.3, py - 1.3, 2.6, 2.6);
      }
    }
  }

  function drawBuilding(b) {
    const sp = buildingSprite(b);
    ctx.drawImage(sp.canvas, b.x + sp.x0, b.y + sp.y0);
    const d = buildingDecor(b);
    // 지붕 위 깜빡이는 안테나 등
    if (d.ant) {
      const ax = b.x + d.ant.x, ay = b.y + d.ant.y;
      const blink = (Math.sin(state.time * 2.2 + (b.seed || 0)) > 0.35) ? 1 : 0.12;
      ctx.strokeStyle = 'rgba(190,215,245,0.35)';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(ax, ay + 6); ctx.lineTo(ax, ay - 5);
      ctx.stroke();
      drawGlow(glowRed, ax, ay - 5, 12, 0.4 * blink);
      ctx.fillStyle = 'rgba(255,80,80,' + (0.35 + blink * 0.65) + ')';
      ctx.fillRect(ax - 1.4, ay - 6.4, 2.8, 2.8);
    }
    // 간판
    if (d.sign && GFX.billboards) drawBillboard(b, d);
    // 살아 있는 창문 하나 (깜빡임)
    if (d.flickWin) {
      const wx = b.x + b.w - 26 + (d.flickWin.i % 4) * 8;
      const wy = b.y + 18 + (d.flickWin.i * 37) % Math.max(24, b.h - 70);
      const on = Math.sin(state.time * (1.4 + d.flickWin.i * 0.3) + d.flickWin.p) > 0.2;
      if (on) {
        ctx.fillStyle = 'rgba(190,240,255,0.7)';
        ctx.fillRect(wx, wy, 4, 5);
      }
    }
    if (b.garage) {
      ctx.font = 'bold 20px sans-serif';
      ctx.textAlign = 'center';
      const cx = b.x + b.w / 2, cy = b.y + b.h * 0.4;
      ctx.lineWidth = 4;
      ctx.strokeStyle = 'rgba(57,245,255,0.35)';
      ctx.strokeText('PAY', cx, cy);
      ctx.strokeText("N'SPRAY", cx, cy + 22);
      ctx.fillStyle = 'rgba(225,255,255,0.95)';
      ctx.fillText('PAY', cx, cy);
      ctx.fillText("N'SPRAY", cx, cy + 22);
      ctx.textAlign = 'left';
    }
  }

  /* ───────────────────────── 차량 렌더 ───────────────────────── */
  function roundRect(x, y, w, h, r) {
    roundRectPath(ctx, x, y, w, h, r);
  }
  function roundRectPath(g, x, y, w, h, r) {
    r = Math.min(r, w / 2, h / 2);
    g.beginPath();
    g.moveTo(x + r, y);
    g.lineTo(x + w - r, y);
    g.quadraticCurveTo(x + w, y, x + w, y + r);
    g.lineTo(x + w, y + h - r);
    g.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    g.lineTo(x + r, y + h);
    g.quadraticCurveTo(x, y + h, x, y + h - r);
    g.lineTo(x, y + r);
    g.quadraticCurveTo(x, y, x + r, y);
    g.closePath();
  }

  // 차종×도색 스프라이트 (정면 = -y) — 1회 생성 후 회전해서 그린다
  const vehicleSpriteCache = new Map();
  function vehicleSprite(v) {
    const body = v.kind === 'police'
      ? (v.type === 'interceptor' ? '#141c2e' : v.type === 'swat' ? '#38473c' : '#eef4ff')
      : v.color;
    const key = v.type + '|' + body;
    let sp = vehicleSpriteCache.get(key);
    if (!sp) { sp = buildVehicleSprite(v.type, body); vehicleSpriteCache.set(key, sp); }
    return sp;
  }

  function buildVehicleSprite(type, bodyColor) {
    const spec = VEHICLE_TYPES[type] || VEHICLE_TYPES.sedan;
    const w = spec.w, h = spec.h;
    const pad = 12;
    const cw = w + pad * 2, ch = h + pad * 2 + (type === 'sports' ? 6 : 0);
    const c = document.createElement('canvas');
    c.width = cw; c.height = ch;
    const g = c.getContext('2d');
    g.translate(cw / 2, ch / 2);

    const wheelY = h * 0.30, wheelX = w / 2 - 3.5;
    // 타이어 (차체 밖으로 살짝 튀어나오게)
    g.fillStyle = '#08090c';
    g.fillRect(-wheelX - 7, -wheelY - 9, 8, 18);
    g.fillRect(wheelX - 1, -wheelY - 9, 8, 18);
    g.fillRect(-wheelX - 7, wheelY - 9, 8, 18);
    g.fillRect(wheelX - 1, wheelY - 9, 8, 18);
    g.fillStyle = 'rgba(120,140,165,0.22)';
    g.fillRect(-wheelX - 3.5, -wheelY - 5, 1.4, 10);
    g.fillRect(wheelX + 2.5, -wheelY - 5, 1.4, 10);
    g.fillRect(-wheelX - 3.5, wheelY + 3, 1.4, 5);
    g.fillRect(wheelX + 2.5, wheelY + 3, 1.4, 5);

    // ── 차체 ──
    const r = type === 'truck' ? 4 : type === 'swat' ? 6 : 9;
    const grad = g.createLinearGradient(-w * 0.3, -h / 2, w * 0.4, h / 2);
    grad.addColorStop(0, shade(bodyColor, 1.22));
    grad.addColorStop(0.42, bodyColor);
    grad.addColorStop(1, shade(bodyColor, 0.66));
    g.fillStyle = grad;
    roundRectPath(g, -w / 2, -h / 2, w, h, r);
    g.fill();
    g.strokeStyle = 'rgba(0,0,0,0.62)';
    g.lineWidth = 2;
    g.stroke();
    // 금속 하이라이트 (좌상단 모서리)
    g.strokeStyle = 'rgba(255,255,255,0.22)';
    g.lineWidth = 1.4;
    g.beginPath();
    g.moveTo(-w / 2 + 4, h / 2 - 6);
    g.lineTo(-w / 2 + 4, -h / 2 + 6);
    g.lineTo(w / 2 - 6, -h / 2 + 4);
    g.stroke();

    if (type === 'truck') {
      // 적재함
      g.fillStyle = shade(bodyColor, 0.52);
      g.fillRect(-w / 2 + 2, -h / 2 + 2, w - 4, h * 0.56);
      g.strokeStyle = 'rgba(255,255,255,0.10)';
      g.lineWidth = 1;
      for (let i = 1; i < 7; i++) {
        const y = -h / 2 + 4 + (h * 0.54 / 7) * i;
        g.beginPath(); g.moveTo(-w / 2 + 4, y); g.lineTo(w / 2 - 4, y); g.stroke();
      }
      g.strokeStyle = 'rgba(0,0,0,0.5)';
      g.strokeRect(-w / 2 + 2.5, -h / 2 + 2.5, w - 5, h * 0.56);
      // 뒷문 손잡이
      g.fillStyle = 'rgba(210,230,255,0.5)';
      g.fillRect(-4, h * 0.02, 8, 3);
      // 캡과 적재함 경계
      g.fillStyle = 'rgba(0,0,0,0.55)';
      g.fillRect(-w / 2 + 2, h * 0.055, w - 4, 2);
    }

    // ── 유리 ──
    const glassTop = -h * 0.30, glassBot = -h * 0.10;
    if (type === 'truck') {
      g.fillStyle = 'rgba(120,190,255,0.72)';
      g.fillRect(-w / 2 + 5, -h / 2 + 5, w - 10, h * 0.13);
    } else {
      // 앞유리
      const gg = g.createLinearGradient(0, glassTop, 0, glassBot);
      gg.addColorStop(0, 'rgba(150,215,255,0.88)');
      gg.addColorStop(0.55, 'rgba(60,110,170,0.82)');
      gg.addColorStop(1, 'rgba(20,40,70,0.9)');
      g.fillStyle = gg;
      g.beginPath();
      g.moveTo(-w / 2 + 6, glassBot);
      g.lineTo(-w / 2 + 5.5, glassTop + 2);
      g.lineTo(w / 2 - 5.5, glassTop + 2);
      g.lineTo(w / 2 - 6, glassBot);
      g.closePath();
      g.fill();
      // 유리 반사광
      g.save();
      g.beginPath();
      g.moveTo(-w / 2 + 6, glassBot); g.lineTo(-w / 2 + 5.5, glassTop + 2);
      g.lineTo(w / 2 - 5.5, glassTop + 2); g.lineTo(w / 2 - 6, glassBot);
      g.closePath(); g.clip();
      g.fillStyle = 'rgba(255,255,255,0.30)';
      g.beginPath();
      g.moveTo(-w * 0.42, glassBot);
      g.lineTo(-w * 0.18, glassTop + 2);
      g.lineTo(-w * 0.02, glassTop + 2);
      g.lineTo(-w * 0.28, glassBot);
      g.closePath(); g.fill();
      g.restore();
      // 뒷유리
      g.fillStyle = 'rgba(90,150,220,0.45)';
      g.beginPath();
      g.moveTo(-w / 2 + 7, h * 0.2);
      g.lineTo(w / 2 - 7, h * 0.2);
      g.lineTo(w / 2 - 9, h * 0.32);
      g.lineTo(-w / 2 + 9, h * 0.32);
      g.closePath(); g.fill();
      // 측면 유리
      g.fillStyle = 'rgba(70,120,180,0.5)';
      g.fillRect(-w / 2 + 2.5, -h * 0.08, 3.5, h * 0.24);
      g.fillRect(w / 2 - 6, -h * 0.08, 3.5, h * 0.24);
      // 지붕
      g.fillStyle = 'rgba(255,255,255,0.10)';
      roundRectPath(g, -w / 2 + 6, -h * 0.09, w - 12, h * 0.26, 4);
      g.fill();
    }
    // 사이드 미러
    g.fillStyle = shade(bodyColor, 0.8);
    g.fillRect(-w / 2 - 3, -h * 0.26, 4, 3);
    g.fillRect(w / 2 - 1, -h * 0.26, 4, 3);

    // ── 차종별 개성 ──
    if (type === 'sports') {
      // 레이싱 스트라이프
      g.fillStyle = 'rgba(250,252,255,0.88)';
      g.fillRect(-w * 0.2, -h / 2 + 4, w * 0.09, h - 8);
      g.fillRect(w * 0.11, -h / 2 + 4, w * 0.09, h - 8);
      // 리어 스포일러
      g.fillStyle = 'rgba(16,20,28,0.95)';
      g.fillRect(-w / 2 - 2, h / 2 - 3, w + 4, 5);
      g.fillStyle = 'rgba(255,255,255,0.18)';
      g.fillRect(-w / 2 - 2, h / 2 - 3, w + 4, 1.5);
      g.fillStyle = 'rgba(10,12,16,0.9)';
      g.fillRect(-w * 0.3, h / 2 - 8, 4, 6);
      g.fillRect(w * 0.3 - 4, h / 2 - 8, 4, 6);
      // 보닛 벤트
      g.strokeStyle = 'rgba(0,0,0,0.35)';
      g.beginPath();
      g.moveTo(-w * 0.28, -h * 0.38); g.lineTo(w * 0.28, -h * 0.38);
      g.stroke();
    } else if (type === 'taxi') {
      // 체커 띠
      for (let i = 0; i < 7; i++) {
        g.fillStyle = i % 2 ? '#111318' : '#f4f7ff';
        g.fillRect(-w / 2 + 1, -h * 0.2 + i * (h * 0.12), 5, h * 0.12);
        g.fillRect(w / 2 - 6, -h * 0.2 + i * (h * 0.12), 5, h * 0.12);
      }
      // 루프 사인
      g.fillStyle = 'rgba(8,10,14,0.9)';
      g.fillRect(-9, -h * 0.02, 18, 7);
      g.fillStyle = '#ffd23f';
      g.fillRect(-7.5, -h * 0.02 + 1, 15, 5);
      g.fillStyle = 'rgba(0,0,0,0.8)';
      g.font = 'bold 4px Arial';
      g.fillText('TAXI', -6.5, -h * 0.02 + 4.6);
    } else if (type === 'police' || type === 'interceptor') {
      // 투톤
      if (type === 'police') {
        g.fillStyle = 'rgba(28,84,180,0.92)';
        g.fillRect(-w / 2, -h * 0.02, w, h * 0.18);
        g.fillStyle = 'rgba(12,26,54,0.85)';
        g.fillRect(-w / 2, h * 0.24, w, h * 0.09);
      } else {
        g.fillStyle = 'rgba(255,70,90,0.75)';
        g.fillRect(-w / 2 + 1, h * 0.06, w - 2, 2.5);
      }
      // 푸시바
      g.fillStyle = 'rgba(180,195,215,0.75)';
      g.fillRect(-w / 2 + 3, -h / 2 + 1, w - 6, 3.5);
      // 경광등 바 (실제 점등은 매 프레임)
      g.fillStyle = '#0b0e14';
      g.fillRect(-w / 2 + 5, -h * 0.44, w - 10, 6);
      g.fillStyle = '#241726';
      g.fillRect(-w / 2 + 6, -h * 0.44 + 1.5, (w - 12) / 2, 3);
      g.fillStyle = '#131f38';
      g.fillRect(0, -h * 0.44 + 1.5, (w - 12) / 2, 3);
    } else if (type === 'swat') {
      // 장갑 패널
      g.strokeStyle = 'rgba(0,0,0,0.45)';
      g.lineWidth = 1.2;
      g.beginPath();
      for (let i = 1; i < 4; i++) {
        const y = -h / 2 + (h / 4) * i;
        g.moveTo(-w / 2 + 3, y); g.lineTo(w / 2 - 3, y);
      }
      g.stroke();
      // 램 바
      g.fillStyle = 'rgba(20,26,24,0.95)';
      g.fillRect(-w / 2 - 2, -h / 2 - 2, w + 4, 6);
      g.strokeStyle = 'rgba(150,255,190,0.35)';
      g.strokeRect(-w / 2 - 2, -h / 2 - 2, w + 4, 6);
      // 해치
      g.fillStyle = 'rgba(20,30,24,0.9)';
      g.fillRect(-7, -h * 0.02, 14, 15);
      g.fillStyle = 'rgba(140,255,170,0.85)';
      g.fillRect(-3, h * 0.0, 6, 3);
      g.fillStyle = '#0b0e14';
      g.fillRect(-w / 2 + 5, -h * 0.44, w - 10, 5);
    }

    // 헤드/테일 램프 (기본 상태)
    g.fillStyle = 'rgba(255,250,220,0.95)';
    g.fillRect(-w / 2 + 5, -h / 2 + 2, 8, 4);
    g.fillRect(w / 2 - 13, -h / 2 + 2, 8, 4);
    g.fillStyle = 'rgba(255,70,70,0.85)';
    g.fillRect(-w / 2 + 5, h / 2 - 6, 8, 4);
    g.fillRect(w / 2 - 13, h / 2 - 6, 8, 4);
    // 범퍼 그림자
    g.fillStyle = 'rgba(0,0,0,0.28)';
    g.fillRect(-w / 2 + 2, h / 2 - 2, w - 4, 2);

    return { canvas: c, w: cw, h: ch };
  }

  function drawVehicle(v) {
    // 바닥 그림자
    ctx.fillStyle = 'rgba(0,0,0,0.42)';
    ctx.beginPath();
    ctx.ellipse(v.x + 4, v.y + 6, v.w * 0.56, v.h * 0.5, v.angle + PI / 2, 0, TAU);
    ctx.fill();

    const sp = vehicleSprite(v);
    ctx.save();
    ctx.translate(v.x, v.y);
    ctx.rotate(v.angle + PI / 2);
    ctx.drawImage(sp.canvas, -sp.w / 2, -sp.h / 2);
    const w = v.w, h = v.h;

    // 손상 — 그을린 자국
    if (v.hp < v.maxHp * 0.6) {
      ctx.globalAlpha = clamp((1 - v.hp / v.maxHp) * 0.8, 0, 0.8);
      ctx.fillStyle = '#0d0f13';
      roundRectPath(ctx, -w / 2 + 2, -h / 2 + 2, w - 4, h - 4, 8);
      ctx.fill();
      ctx.globalAlpha = 1;
    }

    // 경광등 점등 (빨강/파랑 교차)
    if (v.kind === 'police') {
      const on = v.siren ? true : false;
      const phase = Math.floor(state.time * 7) % 2;
      const onRed = phase === 0;
      ctx.fillStyle = on && onRed ? '#ff2b3d' : '#5a0a12';
      ctx.fillRect(-w / 2 + (v.type === 'swat' ? 6 : 6), -h * 0.44 + 1, (w - 12) / 2, 3.6);
      ctx.fillStyle = on && !onRed ? '#2b6bff' : '#0a1a5a';
      ctx.fillRect(0, -h * 0.44 + 1, (w - 12) / 2, 3.6);
      if (on) {
        if (onRed) drawGlowL(glowRed, -w * 0.2, -h * 0.42, 32, 0.75);
        else drawGlowL(glowBlue, w * 0.2, -h * 0.42, 32, 0.75);
      }
    }

    // 브레이크 · 후진등
    if (v.brakeVis > 0.5) {
      drawGlowL(glowRed, -w / 2 + 8, h / 2 - 4, 18, 0.6);
      drawGlowL(glowRed, w / 2 - 8, h / 2 - 4, 18, 0.6);
      ctx.fillStyle = '#ff6a6a';
      ctx.fillRect(-w / 2 + 5, h / 2 - 6, 8, 4);
      ctx.fillRect(w / 2 - 13, h / 2 - 6, 8, 4);
    }
    if (v.revVis > 0.5) {
      ctx.fillStyle = 'rgba(255,255,255,0.95)';
      ctx.fillRect(-w / 2 + 5, h / 2 - 6, 8, 4);
      ctx.fillRect(w / 2 - 13, h / 2 - 6, 8, 4);
      drawGlowL(glowWhite, 0, h / 2 + 4, 24, 0.4);
    }

    // 플레이어 차량 표식
    if (v.driver === 'player') {
      drawGlowL(glowCyan, 0, 0, w * 1.7, 0.12);
    }
    ctx.restore();

    // 불타는 차
    if (v.burning) {
      drawGlow(glowAmber, v.x, v.y, 44 + Math.sin(state.time * 20) * 9, 0.6);
      drawGlow(glowRed, v.x - 8, v.y + 6, 28, 0.45);
    }

    // (헤드라이트 콘은 지면 라이트 패스에서 그린다 — 건물 위로 번지지 않게)
  }

  function drawGlowL(img, x, y, r, a) {
    // 차량 로컬 좌표용 (회전된 상태에서 그린다)
    ctx.globalAlpha = a;
    ctx.drawImage(img, x - r, y - r, r * 2, r * 2);
    ctx.globalAlpha = 1;
  }

  /* ───────────────────────── 보행자 렌더 ───────────────────────── */
  function drawPed(p) {
    if (p.dead) {
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.angle);
      ctx.fillStyle = 'rgba(80,20,28,0.5)';
      ctx.beginPath(); ctx.ellipse(0, 0, 14, 9, 0, 0, TAU); ctx.fill();
      ctx.fillStyle = p.type === 'cop' ? '#9fb3cc' : p.shirt;
      ctx.globalAlpha = 0.85;
      ctx.beginPath(); ctx.ellipse(0, 0, 11, 7, 0, 0, TAU); ctx.fill();
      ctx.globalAlpha = 1;
      ctx.restore();
      return;
    }
    ctx.save();
    ctx.translate(p.x, p.y);
    // 그림자
    ctx.fillStyle = 'rgba(0,0,0,0.4)';
    ctx.beginPath(); ctx.ellipse(2, 3, p.radius * 1.05, p.radius * 0.8, 0, 0, TAU); ctx.fill();
    ctx.rotate(p.angle);
    const walk = Math.sin((state.time * 9) + p.id) * 3;
    // 팔/다리
    ctx.fillStyle = '#20232b';
    ctx.fillRect(-2, -2 + walk, 4, 10);
    ctx.fillRect(-2, -2 - walk, 4, 10);
    // 몸통
    ctx.fillStyle = p.type === 'cop' ? '#243a5c' : p.shirt;
    ctx.beginPath(); ctx.arc(0, 0, p.radius * 0.72, 0, TAU); ctx.fill();
    // 머리
    ctx.fillStyle = p.color || '#e8c39e';
    ctx.beginPath(); ctx.arc(2, 0, p.radius * 0.45, 0, TAU); ctx.fill();
    if (p.type === 'cop') {
      ctx.fillStyle = '#0f1c33';
      ctx.beginPath(); ctx.arc(2, 0, p.radius * 0.5, -PI * 0.9, PI * 0.9); ctx.fill();
      if (p.weapon) {
        ctx.fillStyle = '#f2f4f8';
        ctx.fillRect(8, 2, 8, 2);
      }
    }
    if (p.panic > 0 && p.type !== 'cop') {
      ctx.fillStyle = '#ffd23f';
      ctx.font = 'bold 12px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('!', 0, -16);
      ctx.textAlign = 'left';
    }
    ctx.restore();
  }

  /* ───────────────────────── 오브젝트(픽업/스파이크/정비소) ───────────────────────── */
  function drawPickups() {
    for (const pk of state.pickups) {
      if (!pk.alive) continue;
      const info = PICKUP_TYPES[pk.kind] || { color: '#fff' };
      const bob = Math.sin(pk.bob) * 3;
      drawGlow(pk.kind === 'armor' ? glowCyan : pk.kind === 'repair' ? glowGreen : pk.kind === 'rocket' ? glowRed : glowAmber, pk.x, pk.y + bob, 26, 0.5);
      ctx.save();
      ctx.translate(pk.x, pk.y + bob);
      ctx.rotate(pk.bob * 0.3);
      ctx.fillStyle = info.color;
      ctx.fillRect(-7, -7, 14, 14);
      ctx.strokeStyle = 'rgba(0,0,0,0.6)';
      ctx.lineWidth = 2;
      ctx.strokeRect(-7, -7, 14, 14);
      ctx.fillStyle = 'rgba(10,14,22,0.85)';
      ctx.fillRect(-3, -6, 6, 12);
      ctx.restore();
    }
  }

  function drawSpikes() {
    for (const sp of state.spikes) {
      ctx.save();
      ctx.translate(sp.x, sp.y);
      ctx.rotate(sp.angle);
      ctx.fillStyle = 'rgba(20,20,26,0.9)';
      ctx.fillRect(-sp.w / 2, -sp.h / 2, sp.w, sp.h);
      ctx.fillStyle = '#c8f7ff';
      const n = Math.floor(sp.h / 10);
      for (let i = 0; i < n; i++) {
        for (let j = 0; j < 3; j++) {
          ctx.beginPath();
          ctx.moveTo(-sp.w / 2 + 4 + j * (sp.w - 8) / 3, -sp.h / 2 + i * 10);
          ctx.lineTo(-sp.w / 2 + 9 + j * (sp.w - 8) / 3, -sp.h / 2 + i * 10);
          ctx.lineTo(-sp.w / 2 + 6.5 + j * (sp.w - 8) / 3, -sp.h / 2 + i * 10 + 6);
          ctx.closePath();
          ctx.fill();
        }
      }
      ctx.restore();
    }
  }

  function drawPaynSpray() {
    const ps = state.city.paynspray;
    if (!ps) return;
    const m = ps.marker;
    const pulse = 0.35 + Math.sin(state.time * 3) * 0.15;
    ctx.fillStyle = 'rgba(57,245,255,' + (ps.active ? 0.16 : 0.06) + ')';
    ctx.fillRect(m.x, m.y, m.w, m.h);
    ctx.strokeStyle = 'rgba(57,245,255,' + (0.5 + pulse) + ')';
    ctx.lineWidth = 4;
    ctx.setLineDash([14, 10]);
    ctx.strokeRect(m.x, m.y, m.w, m.h);
    ctx.setLineDash([]);
    drawGlow(glowCyan, m.x + m.w / 2, m.y + m.h / 2, 64, 0.14);
    ctx.fillStyle = 'rgba(200,255,255,0.85)';
    ctx.font = 'bold 16px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText("PAY'N'SPRAY", m.x + m.w / 2, m.y - 10);
    ctx.textAlign = 'left';
  }

  /* ───────────────────────── 스키드 마크 ───────────────────────── */
  function drawMarks() {
    // 알파 구간별로 한 번에 그린다 (개별 스트로크 수백 개 → 3번)
    const buckets = [[], [], []];
    for (let i = 0; i < state.marks.length; i++) {
      const m = state.marks[i];
      const a = clamp(m.life / m.maxLife, 0, 1) * 0.5 * m.a;
      buckets[a < 0.16 ? 0 : a < 0.32 ? 1 : 2].push(m);
    }
    ctx.lineWidth = 4;
    ctx.lineCap = 'round';
    for (let b = 0; b < 3; b++) {
      const arr = buckets[b];
      if (!arr.length) continue;
      ctx.strokeStyle = 'rgba(8,8,10,' + (b === 0 ? 0.10 : b === 1 ? 0.24 : 0.42) + ')';
      ctx.beginPath();
      for (let i = 0; i < arr.length; i++) {
        const m = arr[i];
        const nx = Math.cos(m.angle + PI / 2) * 5, ny = Math.sin(m.angle + PI / 2) * 5;
        ctx.moveTo(m.x - nx, m.y - ny);
        ctx.lineTo(m.x + nx, m.y + ny);
      }
      ctx.stroke();
    }
    ctx.lineCap = 'butt';
  }

  /* ───────────────────────── 총알 / 파티클 ───────────────────────── */
  function drawBullets() {
    ctx.globalCompositeOperation = 'lighter';
    for (const b of state.bullets) {
      if (b.explosive) {
        drawGlow(glowAmber, b.x, b.y, 24, 0.7);
        ctx.strokeStyle = 'rgba(255,150,80,0.45)';
        ctx.lineWidth = 4;
        ctx.beginPath();
        ctx.moveTo(b.x, b.y);
        ctx.lineTo(b.x - b.vx * 0.035, b.y - b.vy * 0.035);
        ctx.stroke();
        ctx.fillStyle = '#ffd9a0';
        ctx.beginPath(); ctx.arc(b.x, b.y, 4.2, 0, TAU); ctx.fill();
      } else {
        const len = b.weapon === 'smg' ? 15 : 24;
        const tx = b.x - b.vx * len / 900;
        const ty = b.y - b.vy * len / 900;
        // 빛나는 탄환 궤적 (넓은 잔광 + 밝은 심)
        ctx.strokeStyle = 'rgba(255,196,90,0.30)';
        ctx.lineWidth = 4.5;
        ctx.beginPath(); ctx.moveTo(b.x, b.y); ctx.lineTo(tx, ty); ctx.stroke();
        ctx.strokeStyle = b.weapon === 'smg' ? 'rgba(200,240,255,0.95)' : 'rgba(255,246,205,0.98)';
        ctx.lineWidth = 1.7;
        ctx.beginPath(); ctx.moveTo(b.x, b.y); ctx.lineTo(tx, ty); ctx.stroke();
        ctx.fillStyle = '#ffffff';
        ctx.beginPath(); ctx.arc(b.x, b.y, 1.7, 0, TAU); ctx.fill();
      }
    }
    ctx.globalCompositeOperation = 'source-over';
  }

  const ADDITIVE_FX = { ring: 1, flash: 1, fire: 1, spark: 1, muzzle: 1, exhaust: 1 };
  function drawFx() {
    // 1패스: 빛을 더하는 계열 (합성 모드 전환은 한 번만)
    ctx.globalCompositeOperation = 'lighter';
    for (const f of state.fx) {
      const t = clamp(f.life / f.maxLife, 0, 1);
      if (f.type === 'ring') {
        ctx.strokeStyle = f.color;
        ctx.globalAlpha = t * 0.9;
        ctx.lineWidth = (f.thick || 3) * (0.4 + t * 0.6) + 1;
        ctx.beginPath(); ctx.arc(f.x, f.y, Math.max(1, f.size), 0, TAU); ctx.stroke();
        ctx.globalAlpha = t * 0.3;
        ctx.lineWidth = (f.thick || 3) * 2.2 * t + 2;
        ctx.beginPath(); ctx.arc(f.x, f.y, Math.max(1, f.size), 0, TAU); ctx.stroke();
        ctx.globalAlpha = 1;
      } else if (f.type === 'flash') {
        drawGlow(glowWhite, f.x, f.y, f.size * (1.15 - t * 0.3), t * 0.85);
        drawGlow(glowAmber, f.x, f.y, f.size * 0.7, t * 0.5);
      } else if (f.type === 'fire') {
        drawGlow(glowAmber, f.x, f.y, f.size * 1.7, t * 0.7);
        ctx.globalAlpha = t * 0.5;
        ctx.fillStyle = 'rgba(255,120,50,1)';
        ctx.beginPath(); ctx.arc(f.x, f.y, f.size * 0.55, 0, TAU); ctx.fill();
        ctx.globalAlpha = 1;
      } else if (f.type === 'spark') {
        ctx.globalAlpha = t;
        ctx.fillStyle = f.color;
        ctx.fillRect(f.x - f.size / 2, f.y - f.size / 2, f.size, f.size);
        ctx.globalAlpha = 1;
      } else if (f.type === 'muzzle') {
        ctx.save();
        ctx.translate(f.x, f.y);
        ctx.rotate(f.rot || 0);
        const sz = f.size * (0.6 + t * 0.8);
        drawGlowL(glowAmber, 0, 0, sz * 1.9, t * 0.85);
        ctx.fillStyle = 'rgba(255,250,220,' + t + ')';
        ctx.beginPath();
        ctx.moveTo(sz, 0);
        ctx.lineTo(-sz * 0.35, sz * 0.5);
        ctx.lineTo(-sz * 0.15, 0);
        ctx.lineTo(-sz * 0.35, -sz * 0.5);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      } else if (f.type === 'exhaust') {
        drawGlow(f.color === '#8fd8ff' ? glowBlue : glowAmber, f.x, f.y, f.size * 2.4, t * 0.5);
        ctx.globalAlpha = t * 0.75;
        ctx.fillStyle = f.color;
        ctx.beginPath(); ctx.arc(f.x, f.y, f.size * 0.55, 0, TAU); ctx.fill();
        ctx.globalAlpha = 1;
      }
    }
    // 2패스: 일반 합성
    ctx.globalCompositeOperation = 'source-over';
    for (const f of state.fx) {
      const t = clamp(f.life / f.maxLife, 0, 1);
      if (ADDITIVE_FX[f.type]) continue;
      if (f.type === 'float') {
        // 네온 플로팅 텍스트 — 그림자 블러 대신 이중 스트로크로 발광
        const pop = t > 0.88 ? 1 + (t - 0.88) * 1.8 : 1;
        ctx.save();
        ctx.globalAlpha = Math.min(1, t * 1.7);
        ctx.translate(f.x, f.y - (1 - t) * 32);
        ctx.scale(pop, pop);
        ctx.font = 'italic 900 ' + f.size + 'px "Segoe UI", Impact, Arial, sans-serif';
        ctx.textAlign = 'center';
        ctx.lineJoin = 'round';
        ctx.lineWidth = 5;
        ctx.strokeStyle = rgba(f.color, 0.5);
        ctx.strokeText(f.text, 0, 0);
        ctx.lineWidth = 2;
        ctx.strokeStyle = rgba(f.color, 0.9);
        ctx.strokeText(f.text, 0, 0);
        ctx.fillStyle = 'rgba(255,255,255,0.95)';
        ctx.fillText(f.text, 0, 0);
        ctx.textAlign = 'left';
        ctx.restore();
      } else if (f.type === 'smoke') {
        ctx.fillStyle = f.color;
        ctx.globalAlpha = t * (f.color[0] === 'r' ? 0.8 : 0.7);
        ctx.beginPath(); ctx.arc(f.x, f.y, f.size, 0, TAU); ctx.fill();
        ctx.globalAlpha = 1;
      } else if (f.type === 'blood') {
        ctx.fillStyle = f.color;
        ctx.globalAlpha = t * 0.9;
        ctx.beginPath(); ctx.arc(f.x, f.y, f.size, 0, TAU); ctx.fill();
        ctx.globalAlpha = 1;
      } else if (f.type === 'debris') {
        ctx.save();
        ctx.translate(f.x, f.y);
        ctx.rotate(f.rot);
        ctx.fillStyle = f.color;
        ctx.globalAlpha = t;
        ctx.fillRect(-f.size / 2, -f.size / 2, f.size, f.size * 1.6);
        ctx.restore();
        ctx.globalAlpha = 1;
      } else if (f.type === 'casing') {
        ctx.save();
        ctx.translate(f.x, f.y);
        ctx.rotate(f.rot);
        ctx.fillStyle = f.color;
        ctx.globalAlpha = t;
        ctx.fillRect(-f.size / 2, -f.size / 4, f.size, f.size / 2);
        ctx.restore();
        ctx.globalAlpha = 1;
      } else if (f.type === 'corpse') {
        ctx.save();
        ctx.translate(f.x, f.y);
        ctx.rotate(0.4);
        ctx.fillStyle = 'rgba(80,20,26,0.45)';
        ctx.beginPath(); ctx.ellipse(0, 0, 15, 9, 0, 0, TAU); ctx.fill();
        ctx.fillStyle = f.color;
        ctx.globalAlpha = 0.7;
        ctx.beginPath(); ctx.ellipse(0, 0, 11, 6.5, 0, 0, TAU); ctx.fill();
        ctx.restore();
        ctx.globalAlpha = 1;
      }
    }
  }

  /* ───────────────────────── 플레이어 렌더 ───────────────────────── */
  function drawPlayer() {
    const p = state.player;
    if (p.dead) return;
    if (p.vehicleId) return;
    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.fillStyle = 'rgba(0,0,0,0.45)';
    ctx.beginPath(); ctx.ellipse(2, 4, 13, 10, 0, 0, TAU); ctx.fill();
    ctx.rotate(p.aimAngle);
    const walk = Math.sin(p.walkPhase || 0) * 4;
    ctx.fillStyle = '#151a24';
    ctx.fillRect(-3.5, -3 + walk, 7, 14);
    ctx.fillRect(-3.5, -3 - walk, 7, 14);
    // 몸통 (네온 재킷)
    ctx.fillStyle = '#2be1c8';
    ctx.beginPath(); ctx.arc(0, 0, 12, 0, TAU); ctx.fill();
    ctx.strokeStyle = 'rgba(220,255,255,0.85)';
    ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(0, 0, 12, 0, TAU); ctx.stroke();
    ctx.fillStyle = '#0d2b2b';
    ctx.beginPath(); ctx.arc(0, 1.5, 7.5, 0, TAU); ctx.fill();
    // 머리
    ctx.fillStyle = '#f0c9a0';
    ctx.beginPath(); ctx.arc(4, 0, 5.5, 0, TAU); ctx.fill();
    // 무기
    const w = WEAPONS[p.weapon] && p.weapon !== 'fist';
    if (w) {
      ctx.fillStyle = p.weapon === 'rocket' ? '#8a8f96' : '#e8edf5';
      ctx.fillRect(9, -1.5, p.weapon === 'rocket' ? 16 : 11, 3.5);
      if (p.muzzle > 0) {
        drawGlowL(glowAmber, 22, 0, 18, 0.9, p);
      }
    }
    ctx.restore();
    // 플레이어 표식
    ctx.strokeStyle = 'rgba(43,225,200,0.35)';
    ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(p.x, p.y, 18, 0, TAU); ctx.stroke();
  }

  /* ───────────────────────── 도로 위 라이트 / 신호등 / 잔해 ───────────────────────── */
  const SIGNAL_COLORS = ['#37ff92', '#ffc23d', '#ff3b52'];
  // 0=초록 1=노랑 2=빨강 — 교차로마다 위상이 조금씩 어긋난다
  function signalAt(i, j, t) {
    const off = ((i * 7 + j * 13) % 6) * 0.33;
    const p = (t + off) % 11.6;
    if (p < 4.6) return { ns: 0, ew: 2 };
    if (p < 5.6) return { ns: 1, ew: 2 };
    if (p < 5.95) return { ns: 2, ew: 2 };
    if (p < 10.5) return { ns: 2, ew: 0 };
    if (p < 11.5) return { ns: 2, ew: 1 };
    return { ns: 2, ew: 2 };
  }

  function drawSignalHead(x, y, active, horizontal) {
    const w = horizontal ? 27 : 10, h = horizontal ? 10 : 27;
    // 폴 받침
    ctx.fillStyle = 'rgba(10,13,19,0.9)';
    ctx.beginPath(); ctx.arc(x, y, 3.4, 0, TAU); ctx.fill();
    ctx.fillStyle = '#0b0e15';
    ctx.fillRect(x - w / 2, y - h / 2, w, h);
    ctx.strokeStyle = 'rgba(150,180,220,0.40)';
    ctx.lineWidth = 1;
    ctx.strokeRect(x - w / 2 + 0.5, y - h / 2 + 0.5, w - 1, h - 1);
    for (let k = 0; k < 3; k++) {
      const idx = 2 - k;                       // 위에서부터 빨강·노랑·초록
      const on = idx === active;
      const col = SIGNAL_COLORS[idx];
      const lx = horizontal ? x - w / 2 + 5.5 + k * 8 : x;
      const ly = horizontal ? y : y - h / 2 + 5.5 + k * 8;
      ctx.fillStyle = on ? col : rgba(col, 0.16);
      ctx.beginPath(); ctx.arc(lx, ly, 3.1, 0, TAU); ctx.fill();
      if (on) {
        ctx.globalCompositeOperation = 'lighter';
        drawGlow(glowHex(col, 64), lx, ly, 17, 0.55);
        ctx.globalCompositeOperation = 'source-over';
      }
    }
  }

  function drawTrafficLights(view) {
    const half = ROAD_W / 2;
    for (let i = 0; i <= GRID; i++) {
      for (let j = 0; j <= GRID; j++) {
        const x = axis(i), y = axis(j);
        if (x < view.x0 - 160 || x > view.x1 + 160 || y < view.y0 - 160 || y > view.y1 + 160) continue;
        const sig = signalAt(i, j, state.time);
        drawSignalHead(x - half - 13, y - half - 13, sig.ns, false);
        drawSignalHead(x + half + 13, y + half + 13, sig.ew, true);
      }
    }
  }

  // 라이트 레이어에 그린 뒤 메인 캔버스에 한 번만 더한다
  function drawLightPass(view) {
    const main = ctx;
    if (!lightOn) { drawGroundLights(view); return; }
    ctx = lctx;
    const cam = state.camera;
    lctx.setTransform(1, 0, 0, 1, 0, 0);
    lctx.clearRect(0, 0, lightCanvas.width, lightCanvas.height);
    lctx.setTransform(LIGHT_SCALE, 0, 0, LIGHT_SCALE, 0, 0);
    lctx.translate(W / 2, H / 2);
    lctx.scale(cam.zoom, cam.zoom);
    lctx.translate(-cam.x, -cam.y);
    drawGroundLights(view);
    ctx = main;
    ctx.save();
    ctx.setTransform(CS, 0, 0, CS, 0, 0);
    ctx.globalCompositeOperation = 'lighter';
    ctx.drawImage(lightCanvas, 0, 0, W, H);
    ctx.restore();
  }

  // 지면에 번지는 빛 (가로등 · 간판 · 신호등 · 경광등 · 브레이크등)
  function drawGroundLights(view) {
    const t = state.time;
    ctx.globalCompositeOperation = 'lighter';

    // 가로등 불빛 웅덩이 + 젖은 노면 반사
    for (const l of state.city.lamps) {
      if (l.lx < view.x0 - 120 || l.lx > view.x1 + 120 || l.ly < view.y0 - 120 || l.ly > view.y1 + 120) continue;
      const f = 0.92 + Math.sin(t * 2.1 + l.lx * 0.013) * 0.07;
      lightPool('#ffcf7a', l.lx, l.ly, 124, 0.24 * f, 1.2, 0.9);
      if (Math.abs(l.lx - state.camera.x) < 760 && Math.abs(l.ly - state.camera.y) < 620) {
        drawStreak('#ffcf7a', l.lx, l.ly + 2, 42, 180, 0.26 * f);
      }
    }

    // 네온 간판이 아스팔트에 떨어뜨리는 색
    for (const b of state.city.buildings) {
      if (!b.neon) continue;
      if (b.x + b.w < view.x0 - 60 || b.x > view.x1 + 60 || b.y + b.h < view.y0 - 60 || b.y > view.y1 + 60) continue;
      const d = buildingDecor(b);
      if (!d.signRect) buildingSprite(b);
      const r = d.signRect;
      if (!r) continue;
      const flick = 0.68 + 0.32 * Math.sin(t * d.sign.speed + d.sign.phase) * Math.sin(t * 2.7 + d.sign.phase * 1.9);
      const a = (d.sign.off ? 0.2 : 0.9) * clamp(flick, 0.25, 1);
      // 간판 빛은 건물 아래 거리로 떨어진다
      const gx = b.x + b.w * 0.5;
      const edge = b.y + b.h;
      lightPool(d.sign.color, gx, edge + 26, 168, 0.20 * a, 1.25, 1.0);
      drawStreak(d.sign.color, gx, edge - 4, Math.max(70, b.w * 0.55), 300, 0.22 * a);
      // 쇼윈도 불빛도 거리로
      lightPool(d.sign.color, gx, edge + 6, 96, 0.10 * a, 1.6, 0.6);
    }

    // 신호등 색이 교차로 바닥에
    const half = ROAD_W / 2;
    for (let i = 0; i <= GRID; i++) {
      for (let j = 0; j <= GRID; j++) {
        const x = axis(i), y = axis(j);
        if (x < view.x0 - 160 || x > view.x1 + 160 || y < view.y0 - 160 || y > view.y1 + 160) continue;
        const sig = signalAt(i, j, t);
        const nsOn = sig.ns === 0;
        lightPool(SIGNAL_COLORS[sig.ns], x - half - 14, y - half - 14, 96, nsOn ? 0.22 : 0.12, 1, 1);
        lightPool(SIGNAL_COLORS[sig.ew], x + half + 14, y + half + 14, 96, sig.ew === 0 ? 0.22 : 0.12, 1, 1);
      }
    }

    // 차량 라이트 (경광등 · 브레이크등 · 헤드라이트 웅덩이)
    const camX = state.camera.x, camY = state.camera.y;
    let conesLeft = 3;
    for (const v of state.vehicles) {
      if (v.dead) continue;
      if (v.x < view.x0 - 220 || v.x > view.x1 + 220 || v.y < view.y0 - 220 || v.y > view.y1 + 220) continue;
      if (v.kind === 'police' && v.siren) {
        const onRed = Math.floor(t * 7) % 2 === 0;
        lightPool(onRed ? '#ff2b3d' : '#2b6bff', v.x - Math.cos(v.angle) * 8, v.y - Math.sin(v.angle) * 8, 205, 0.30, 1.25, 0.9);
      }
      if (v.brakeVis > 0.5) {
        const bx = v.x - Math.cos(v.angle) * (v.h / 2 + 10);
        const by = v.y - Math.sin(v.angle) * (v.h / 2 + 10);
        lightPool('#ff2b3d', bx, by, 88, 0.30, 1.1, 0.8);
      }
      if (v.revVis > 0.5) {
        const bx = v.x - Math.cos(v.angle) * (v.h / 2 + 8);
        const by = v.y - Math.sin(v.angle) * (v.h / 2 + 8);
        lightPool('#ffffff', bx, by, 58, 0.18, 1, 0.7);
      }
      const spd = Math.abs(v.speed || 0);
      const near = Math.abs(v.x - camX) < 700 && Math.abs(v.y - camY) < 560;
      const useCone = v.driver === 'player' || (near && conesLeft > 0);
      if (near && v.driver !== 'player') conesLeft--;
      if (useCone && (v.driver === 'player' || spd > 25)) {
        // 지면에 비스듬히 번지는 헤드라이트 콘 + 웅덩이
        const len = 330 + Math.min(420, spd * 0.7);
        const nose = v.h / 2 + 3;
        if (GFX.cones) {
          drawHeadlightCone(v.x + Math.cos(v.angle) * nose, v.y + Math.sin(v.angle) * nose,
            v.angle, len, v.driver === 'player' ? 0.58 : 0.34, 0.9);
        }
        const hx = v.x + Math.cos(v.angle) * (v.h / 2 + 80);
        const hy = v.y + Math.sin(v.angle) * (v.h / 2 + 80);
        lightPool('#ffe6a8', hx, hy, 120, v.driver === 'player' ? 0.18 : 0.10, 1.5, 0.85);
      }
    }
    ctx.globalCompositeOperation = 'source-over';
  }

  // 폭발 그을린 자국
  function drawScorches(view) {
    for (const s of state.scorches || []) {
      if (s.x < view.x0 - 100 || s.x > view.x1 + 100 || s.y < view.y0 - 100 || s.y > view.y1 + 100) continue;
      const a = clamp(s.life / s.maxLife, 0, 1);
      const k = 0.45 + a * 0.55;
      ctx.fillStyle = 'rgba(9,9,12,' + 0.5 * k + ')';
      ctx.beginPath();
      ctx.ellipse(s.x, s.y, s.r, s.r * 0.74, s.rot, 0, TAU);
      ctx.fill();
      ctx.fillStyle = 'rgba(6,6,8,' + 0.32 * k + ')';
      ctx.beginPath();
      ctx.ellipse(s.x + s.r * 0.16, s.y - s.r * 0.12, s.r * 0.62, s.r * 0.46, -s.rot, 0, TAU);
      ctx.fill();
      // 균열/재
      ctx.strokeStyle = 'rgba(150,150,160,' + 0.12 * k + ')';
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let i = 0; i < 5; i++) {
        const ang = s.rot + i * 1.27 + (s.seed % 7) * 0.4;
        ctx.moveTo(s.x + Math.cos(ang) * s.r * 0.3, s.y + Math.sin(ang) * s.r * 0.3);
        ctx.lineTo(s.x + Math.cos(ang) * s.r * 1.02, s.y + Math.sin(ang) * s.r * 0.75);
      }
      ctx.stroke();
    }
  }

  // 가로등 기둥과 전구
  function drawLampHeads(view) {
    for (const l of state.city.lamps) {
      if (l.lx < view.x0 || l.lx > view.x1 || l.ly < view.y0 || l.ly > view.y1) continue;
      const ax = l.x + (l.lx - l.x) * 0.34;
      const ay = l.y + (l.ly - l.y) * 0.34;
      ctx.strokeStyle = 'rgba(130,150,185,0.55)';
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.moveTo(l.x, l.y);
      ctx.lineTo(ax, ay);
      ctx.stroke();
      ctx.fillStyle = 'rgba(14,18,26,0.95)';
      ctx.beginPath(); ctx.arc(l.x, l.y, 3, 0, TAU); ctx.fill();
      ctx.globalCompositeOperation = 'lighter';
      drawGlow(glowAmber, l.lx, l.ly, 30, 0.42);
      ctx.globalCompositeOperation = 'source-over';
      ctx.fillStyle = 'rgba(255,246,205,1)';
      ctx.beginPath(); ctx.arc(l.lx, l.ly, 2.6, 0, TAU); ctx.fill();
    }
  }

  // 화면 좌표 빗줄기
  let rainOn = true;
  function drawRain(dt) {
    if (!rainOn) return;
    // 이동
    for (const d of rain.drops) {
      d.y += d.spd * dt;
      d.x += d.spd * 0.16 * dt;
      if (d.y > H + 70) { d.y = -70 - Math.random() * 140; d.x = Math.random() * (W + 320) - 160; }
      else if (d.x > W + 70) d.x -= W + 140;
    }
    ctx.setTransform(CS, 0, 0, CS, 0, 0);
    ctx.globalCompositeOperation = 'lighter';
    const styles = ['rgba(150,200,255,0.16)', 'rgba(180,220,255,0.28)', 'rgba(225,245,255,0.40)'];
    for (let b = 0; b < 3; b++) {
      ctx.beginPath();
      for (const d of rain.drops) {
        if (d.b !== b) continue;
        ctx.moveTo(d.x, d.y);
        ctx.lineTo(d.x - d.len * 0.2, d.y - d.len);
      }
      ctx.strokeStyle = styles[b];
      ctx.lineWidth = 1.25;
      ctx.stroke();
    }
    ctx.globalCompositeOperation = 'source-over';
  }

  /* ───────────────────────── 정렬 렌더 패스 ───────────────────────── */
  const GFX = { rain: true, lights: true, traffic: true, scorch: true, lamps: true, ripples: true, billboards: true, cones: true, buildings: true, vehicles: true, peds: true, ground: true, overlay: true, bg: true, blocks: true, markings: true, decals: true, bands: true };
  window.__GFX = GFX;
  window.__GFXAPI = {
    buildingSprite: (b) => buildingSprite(b),
    warmAll: () => { for (const b of state.city.buildings) buildingSprite(b); },
    cone: () => coneTex.toDataURL(),
    lights: () => lightCanvas.toDataURL(),
    signal: (i, j) => signalAt(i, j, state.time)
  };
  function drawWorld(dt) {
    const view = viewRect();
    if (GFX.ground) drawGround(view, dt);
    if (GFX.lights) drawLightPass(view);
    if (GFX.scorch) drawScorches(view);
    drawMarks();
    drawPaynSpray();
    drawSpikes();
    drawPickups();
    if (GFX.traffic) drawTrafficLights(view);

    const list = [];
    for (const b of state.city.blocks) {
      for (const bl of b.buildings) {
        if (bl.x + bl.w < view.x0 - 130 || bl.x > view.x1 + 130 || bl.y + bl.h < view.y0 - 60 || bl.y > view.y1 + 130) continue;
        list.push({ y: bl.y + bl.h, kind: 'b', o: bl });
      }
    }
    for (const v of state.vehicles) {
      if (v.x < view.x0 - 140 || v.x > view.x1 + 140 || v.y < view.y0 - 140 || v.y > view.y1 + 140) continue;
      list.push({ y: v.y + 6, kind: 'v', o: v });
    }
    for (const p of state.peds) {
      if (p.x < view.x0 - 60 || p.x > view.x1 + 60 || p.y < view.y0 - 60 || p.y > view.y1 + 60) continue;
      list.push({ y: p.y + 4, kind: 'p', o: p });
    }
    list.sort((a, b) => a.y - b.y);
    for (const it of list) {
      if (it.kind === 'b') { if (GFX.buildings) drawBuilding(it.o); }
      else if (it.kind === 'v') { if (GFX.vehicles) drawVehicle(it.o); }
      else if (GFX.peds) drawPed(it.o);
    }
    drawPlayer();
    drawBullets();
    drawFx();
    if (GFX.lamps) drawLampHeads(view);
    if (GFX.rain) drawRain(dt);
  }

  /* ───────────────────────── 미니맵 ───────────────────────── */
  let miniTick = 0;
  function drawMinimap() {
    const s = miniSize;
    const sc = s / WORLD_SIZE;
    mctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    mctx.clearRect(0, 0, s, s);
    mctx.fillStyle = 'rgba(8,12,20,0.85)';
    mctx.fillRect(0, 0, s, s);
    // 도로
    mctx.strokeStyle = 'rgba(120,170,220,0.35)';
    mctx.lineWidth = Math.max(1.5, ROAD_W * sc);
    mctx.beginPath();
    for (let i = 0; i <= GRID; i++) {
      const a = axis(i) * sc;
      mctx.moveTo(0, a); mctx.lineTo(s, a);
      mctx.moveTo(a, 0); mctx.lineTo(a, s);
    }
    mctx.stroke();
    // 건물
    mctx.fillStyle = 'rgba(30,40,60,0.5)';
    for (const b of state.city.buildings) {
      mctx.fillRect(b.x * sc, b.y * sc, Math.max(1, b.w * sc), Math.max(1, b.h * sc));
    }
    // 정비소
    if (state.city.paynspray) {
      const m = state.city.paynspray.marker;
      mctx.fillStyle = 'rgba(57,245,255,0.85)';
      mctx.fillRect(m.x * sc, m.y * sc, Math.max(3, m.w * sc), Math.max(3, m.h * sc));
    }
    // 민간 차량
    mctx.fillStyle = 'rgba(255,190,90,0.8)';
    for (const v of state.vehicles) {
      if (v.kind === 'police' || v.driver === 'player') continue;
      if (dist2(v.x, v.y, state.player.x, state.player.y) > 1500 * 1500) continue;
      mctx.fillRect(v.x * sc - 1, v.y * sc - 1, 2, 2);
    }
    // 경찰
    mctx.fillStyle = '#ff3b4e';
    for (const v of state.vehicles) {
      if (v.kind !== 'police') continue;
      mctx.fillRect(v.x * sc - 1.5, v.y * sc - 1.5, 3.5, 3.5);
    }
    for (const p of state.peds) {
      if (p.type === 'cop' && !p.dead) mctx.fillRect(p.x * sc - 1.5, p.y * sc - 1.5, 3, 3);
    }
    // 뷰포트 표시
    mctx.strokeStyle = 'rgba(255,255,255,0.25)';
    mctx.lineWidth = 1;
    const vw = (W / state.camera.zoom) * sc, vh = (H / state.camera.zoom) * sc;
    mctx.strokeRect(state.camera.x * sc - vw / 2, state.camera.y * sc - vh / 2, vw, vh);
    // 플레이어
    const px = state.player.x * sc, py = state.player.y * sc;
    mctx.save();
    mctx.translate(px, py);
    mctx.rotate(state.player.angle);
    mctx.fillStyle = '#2be1c8';
    mctx.beginPath();
    mctx.moveTo(5, 0); mctx.lineTo(-4, 3.4); mctx.lineTo(-4, -3.4);
    mctx.closePath(); mctx.fill();
    mctx.restore();
    mctx.strokeStyle = 'rgba(255,60,80,' + (state.wanted.level > 0 ? 0.5 + Math.sin(state.time * 8) * 0.3 : 0) + ')';
    mctx.lineWidth = 3;
    mctx.strokeRect(1.5, 1.5, s - 3, s - 3);
  }

  /* ───────────────────────── HUD ───────────────────────── */
  const el = {
    money: document.getElementById('hud-money'),
    stars: document.getElementById('hud-stars'),
    combo: document.getElementById('hud-combo'),
    hp: document.getElementById('bar-hp'),
    ap: document.getElementById('bar-ap'),
    weapon: document.getElementById('hud-weapon'),
    speed: document.getElementById('hud-speed'),
    district: document.getElementById('hud-district'),
    log: document.getElementById('log'),
    fps: document.getElementById('hud-fps'),
    start: document.getElementById('start'),
    touch: document.getElementById('touch'),
    mute: document.getElementById('btn-mute'),
    touchToggle: document.getElementById('btn-touch'),
    pause: document.getElementById('pause')
  };
  const cache = {};

  function setText(node, key, val) {
    if (!node) return;
    if (cache[key] === val) return;
    cache[key] = val;
    node.textContent = val;
  }

  function updateHud() {
    const p = state.player;
    setText(el.money, 'money', '$' + state.money.toLocaleString('en-US'));
    const lvl = state.wanted.level;
    let stars = '';
    for (let i = 0; i < 4; i++) stars += i < lvl ? '★' : '☆';
    if (el.stars) {
      setText(el.stars, 'stars', stars);
      el.stars.className = 'stars stars-' + lvl + (state.wanted.starFlash > 0.1 ? ' flash' : '');
    }
    if (el.combo) {
      const show = state.combo.mult > 1;
      el.combo.style.opacity = show ? '1' : '0';
      if (show) setText(el.combo, 'combo', 'COMBO x' + state.combo.mult);
    }
    if (el.hp) {
      const hp = clamp(p.health / p.maxHealth, 0, 1);
      if (cache.hp !== hp) { cache.hp = hp; el.hp.style.width = (hp * 100).toFixed(1) + '%'; }
      el.hp.style.background = hp > 0.5 ? 'linear-gradient(90deg,#2be1c8,#7cf7ff)' : hp > 0.25 ? 'linear-gradient(90deg,#ffb03a,#ffd166)' : 'linear-gradient(90deg,#ff3b4e,#ff7a7a)';
    }
    if (el.ap) {
      const ap = clamp(p.armor / 100, 0, 1);
      if (cache.ap !== ap) { cache.ap = ap; el.ap.style.width = (ap * 100).toFixed(1) + '%'; }
    }
    const veh = G.playerVehicle(state);
    const wpn = WEAPONS[p.weapon];
    const ammo = p.weapon === 'fist' ? '∞' : (p.ammo[p.weapon] || 0);
    setText(el.weapon, 'weapon', (p.weapon === 'fist' ? '주먹' : wpn.name) + ' · ' + ammo);
    const kmh = veh ? Math.round(Math.abs(veh.speed || 0) * 0.22) : 0;
    setText(el.speed, 'speed', veh ? kmh + ' km/h' : '도보');
    const blk = Math.floor((p.x - ROAD_W) / (BLOCK + ROAD_W));
    const bly = Math.floor((p.y - ROAD_W) / (BLOCK + ROAD_W));
    const names = ['네온 하버', '블루 애비뉴', '코어', '스틸 워크', '차이나타운', '올드 독', '사우스 도크'];
    const name = names[clamp(bly, 0, 6)] + ' ' + (clamp(blk, 0, 6) + 1);
    setText(el.district, 'district', name);
    if (el.fps) setText(el.fps, 'fps', Math.round(fps) + ' FPS');

    // 이벤트 로그
    if (el.log) {
      const evs = state.events.slice(-3);
      const key = evs.map((e) => e.text + Math.round(e.t * 10)).join('|');
      if (cache.log !== key) {
        cache.log = key;
        el.log.innerHTML = evs.map((e) => '<div class="ev ev-' + e.kind + '">' + e.text + '</div>').join('');
      }
    }
  }

  /* ───────────────────────── Web Audio ───────────────────────── */
  const Audio2 = {
    ctx: null,
    muted: false,
    init() {
      if (this.ctx) return;
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      const ac = new AC();
      this.ac = ac;
      this.master = ac.createGain();
      this.master.gain.value = 0.5;
      this.master.connect(ac.destination);

      // 엔진
      this.engGain = ac.createGain(); this.engGain.gain.value = 0;
      this.engFilter = ac.createBiquadFilter(); this.engFilter.type = 'lowpass'; this.engFilter.frequency.value = 460;
      this.engOsc = ac.createOscillator(); this.engOsc.type = 'sawtooth'; this.engOsc.frequency.value = 60;
      this.engOsc2 = ac.createOscillator(); this.engOsc2.type = 'square'; this.engOsc2.frequency.value = 30;
      const g2 = ac.createGain(); g2.gain.value = 0.45;
      this.engOsc.connect(this.engFilter);
      this.engOsc2.connect(g2); g2.connect(this.engFilter);
      this.engFilter.connect(this.engGain); this.engGain.connect(this.master);
      this.engOsc.start(); this.engOsc2.start();

      // 타이어
      const noiseBuf = this.makeNoise(1.2);
      this.noiseBuf = noiseBuf;
      this.skidSrc = ac.createBufferSource(); this.skidSrc.buffer = noiseBuf; this.skidSrc.loop = true;
      this.skidFilter = ac.createBiquadFilter(); this.skidFilter.type = 'bandpass'; this.skidFilter.frequency.value = 1400; this.skidFilter.Q.value = 1.2;
      this.skidGain = ac.createGain(); this.skidGain.gain.value = 0;
      this.skidSrc.connect(this.skidFilter); this.skidFilter.connect(this.skidGain); this.skidGain.connect(this.master);
      this.skidSrc.start();

      // 바람
      this.windSrc = ac.createBufferSource(); this.windSrc.buffer = noiseBuf; this.windSrc.loop = true;
      this.windFilter = ac.createBiquadFilter(); this.windFilter.type = 'highpass'; this.windFilter.frequency.value = 900;
      this.windGain = ac.createGain(); this.windGain.gain.value = 0;
      this.windSrc.connect(this.windFilter); this.windFilter.connect(this.windGain); this.windGain.connect(this.master);
      this.windSrc.start();

      // 사이렌
      this.sirenOsc = ac.createOscillator(); this.sirenOsc.type = 'triangle'; this.sirenOsc.frequency.value = 700;
      this.sirenLfo = ac.createOscillator(); this.sirenLfo.type = 'sine'; this.sirenLfo.frequency.value = 2.2;
      const lfoGain = ac.createGain(); lfoGain.gain.value = 190;
      this.sirenLfo.connect(lfoGain); lfoGain.connect(this.sirenOsc.frequency);
      this.sirenGain = ac.createGain(); this.sirenGain.gain.value = 0;
      this.sirenOsc.connect(this.sirenGain); this.sirenGain.connect(this.master);
      this.sirenOsc.start(); this.sirenLfo.start();

      this.ctx = ac;
    },
    makeNoise(seconds) {
      const ac = this.ac;
      const len = Math.floor(ac.sampleRate * seconds);
      const buf = ac.createBuffer(1, len, ac.sampleRate);
      const d = buf.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
      return buf;
    },
    setMuted(m) {
      this.muted = m;
      if (this.master) this.master.gain.value = m ? 0 : 0.5;
    },
    blast(opts) {
      if (!this.ctx || this.muted) return;
      const ac = this.ac;
      const src = ac.createBufferSource();
      src.buffer = this.noiseBuf;
      src.playbackRate.value = opts.rate || 1;
      const f = ac.createBiquadFilter();
      f.type = opts.filter || 'lowpass';
      f.frequency.value = opts.freq || 1200;
      if (opts.sweep) {
        f.frequency.setValueAtTime(opts.freq || 1200, ac.currentTime);
        f.frequency.exponentialRampToValueAtTime(Math.max(60, opts.sweep), ac.currentTime + opts.dur);
      }
      const g = ac.createGain();
      g.gain.setValueAtTime(opts.gain || 0.3, ac.currentTime);
      g.gain.exponentialRampToValueAtTime(0.001, ac.currentTime + (opts.dur || 0.2));
      src.connect(f); f.connect(g); g.connect(this.master);
      src.start();
      src.stop(ac.currentTime + (opts.dur || 0.2) + 0.05);
      if (opts.tone) {
        const o = ac.createOscillator();
        o.type = 'square';
        o.frequency.setValueAtTime(opts.tone, ac.currentTime);
        if (opts.toneEnd) o.frequency.exponentialRampToValueAtTime(opts.toneEnd, ac.currentTime + (opts.dur || 0.2));
        const og = ac.createGain();
        og.gain.setValueAtTime(opts.toneGain || 0.18, ac.currentTime);
        og.gain.exponentialRampToValueAtTime(0.001, ac.currentTime + (opts.dur || 0.2));
        o.connect(og); og.connect(this.master);
        o.start(); o.stop(ac.currentTime + (opts.dur || 0.2) + 0.05);
      }
    },
    update(state, dt) {
      if (!this.ctx) return;
      const ac = this.ac;
      const veh = G.playerVehicle(state);
      const speed = veh ? Math.abs(veh.speed || 0) : 0;
      const maxS = veh ? (VEHICLE_TYPES[veh.type] || {}).maxSpeed || 300 : 300;
      const ratio = clamp(speed / maxS, 0, 1);
      const now = ac.currentTime;
      if (this.engGain) {
        const target = veh ? 0.05 + ratio * 0.09 : 0;
        this.engGain.gain.setTargetAtTime(target, now, 0.08);
        this.engOsc.frequency.setTargetAtTime(52 + ratio * 210 + (veh && veh.burning ? 20 * Math.random() : 0), now, 0.06);
        this.engOsc2.frequency.setTargetAtTime(26 + ratio * 105, now, 0.06);
        this.engFilter.frequency.setTargetAtTime(300 + ratio * 1400, now, 0.1);
      }
      const skid = veh ? clamp((veh.skid || 0), 0, 1) : 0;
      if (this.skidGain) this.skidGain.gain.setTargetAtTime(skid * 0.12, now, 0.05);
      if (this.windGain) this.windGain.gain.setTargetAtTime(veh ? ratio * 0.05 : 0, now, 0.12);

      // 사이렌: 수배 레벨 + 가장 가까운 경찰
      let nearest = 1e9;
      for (const v of state.vehicles) {
        if (v.kind === 'police' && v.siren) {
          nearest = Math.min(nearest, dist(v.x, v.y, state.player.x, state.player.y));
        }
      }
      const lvl = state.wanted.level;
      let sirenTarget = 0;
      if (lvl > 0 && nearest < 2200) sirenTarget = clamp(1 - nearest / 2200, 0.12, 1) * 0.075;
      if (this.sirenGain) {
        this.sirenGain.gain.setTargetAtTime(sirenTarget, now, 0.25);
        this.sirenOsc.frequency.setTargetAtTime(560 + lvl * 70, now, 0.3);
        this.sirenLfo.frequency.setTargetAtTime(1.5 + lvl * 0.55, now, 0.3);
      }
    }
  };

  function playMessages() {
    const msgs = state.messages;
    for (let i = 0; i < msgs.length; i++) {
      const m = msgs[i];
      if (m.type === 'shot') {
        Audio2.blast({ gain: 0.22, dur: 0.13, freq: 2400, sweep: 300, filter: 'bandpass', tone: 190, toneEnd: 70, toneGain: 0.12, rate: 1.4 });
      } else if (m.type === 'copShot') {
        Audio2.blast({ gain: 0.13, dur: 0.1, freq: 1800, sweep: 400, filter: 'bandpass', rate: 1.2 });
      } else if (m.type === 'explosion') {
        Audio2.blast({ gain: 0.42, dur: 0.9, freq: 900, sweep: 50, tone: 90, toneEnd: 30, toneGain: 0.25, rate: 0.7 });
      } else if (m.type === 'crash') {
        Audio2.blast({ gain: 0.22, dur: 0.28, freq: 1600, sweep: 240, rate: 1.6 });
      } else if (m.type === 'pickup') {
        beep(880, 0.09, 0.12); setTimeout(() => beep(1320, 0.1, 0.1), 80);
      } else if (m.type === 'spray') {
        sweep(300, 1200, 0.6, 0.1);
      } else if (m.type === 'siren') {
        beep(720, 0.16, 0.08); setTimeout(() => beep(560, 0.16, 0.08), 140);
      } else if (m.type === 'invalid') {
        beep(180, 0.09, 0.05);
      }
    }
    msgs.length = 0;
  }

  function beep(freq, dur, gain) {
    if (!Audio2.ctx || Audio2.muted) return;
    const ac = Audio2.ac;
    const o = ac.createOscillator(); o.type = 'square'; o.frequency.value = freq;
    const g = ac.createGain();
    g.gain.setValueAtTime(gain, ac.currentTime);
    g.gain.exponentialRampToValueAtTime(0.001, ac.currentTime + dur);
    o.connect(g); g.connect(Audio2.master);
    o.start(); o.stop(ac.currentTime + dur + 0.02);
  }

  function sweep(f0, f1, dur, gain) {
    if (!Audio2.ctx || Audio2.muted) return;
    const ac = Audio2.ac;
    const o = ac.createOscillator(); o.type = 'sawtooth';
    o.frequency.setValueAtTime(f0, ac.currentTime);
    o.frequency.exponentialRampToValueAtTime(f1, ac.currentTime + dur);
    const g = ac.createGain();
    g.gain.setValueAtTime(gain, ac.currentTime);
    g.gain.exponentialRampToValueAtTime(0.001, ac.currentTime + dur);
    o.connect(g); g.connect(Audio2.master);
    o.start(); o.stop(ac.currentTime + dur + 0.02);
  }

  // 폭발/충돌 등 오디오 큐는 sim이 state.messages 로 직접 남긴다.
  function detectAudioEvents() {}

  /* ───────────────────────── 입력 ───────────────────────── */
  function startGame() {
    if (started) return;
    started = true;
    Audio2.init();
    if (Audio2.ac && Audio2.ac.state === 'suspended') Audio2.ac.resume();
    el.start.classList.add('hidden');
    state.messages.push({ type: 'siren', level: 0 });
  }

  window.addEventListener('keydown', (e) => {
    if (e.repeat) {
      if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].indexOf(e.code) >= 0) e.preventDefault();
      return;
    }
    if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Tab'].indexOf(e.code) >= 0) e.preventDefault();
    if (!started) { startGame(); }
    if (e.code === 'KeyM') {
      Audio2.setMuted(!Audio2.muted);
      updateMuteButton();
      return;
    }
    if (e.code === 'KeyP' || e.code === 'Escape') {
      togglePause();
      return;
    }
    // 탑승/하차는 래치만 세우고 시뮬레이션 틱에서 한 번만 소비한다
    G.setKey(state, e.code, true);
  }, { passive: false });

  window.addEventListener('keyup', (e) => {
    G.setKey(state, e.code, false);
  });

  canvas.addEventListener('mousemove', (e) => {
    mouse.x = e.clientX; mouse.y = e.clientY; mouse.inside = true; mouse.moved = state ? state.time : 0;
    if (!state) return;
    const w = screenToWorld(e.clientX, e.clientY);
    const p = state.player;
    state.input.aimAngle = angleTo(p.x, p.y, w.x, w.y);
  });
  canvas.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    if (!started) startGame();
    mouse.down = true;
    state.input.mouseFire = true;
    const w = screenToWorld(e.clientX, e.clientY);
    state.input.aimAngle = angleTo(state.player.x, state.player.y, w.x, w.y);
  });
  window.addEventListener('mouseup', () => { mouse.down = false; if (state) state.input.mouseFire = false; });
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());

  /* ── 터치 ── */
  const stick = document.getElementById('stick');
  const knob = document.getElementById('knob');
  let stickId = null;
  function stickStart(e) {
    if (!started) startGame();
    stickId = e.pointerId;
    stick.setPointerCapture(pointerId(e));
    stickMove(e);
  }
  function pointerId(e) { return e.pointerId; }
  function stickMove(e) {
    if (stickId == null || e.pointerId !== stickId) return;
    const r = stick.getBoundingClientRect();
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    let dx = (e.clientX - cx) / (r.width / 2), dy = (e.clientY - cy) / (r.height / 2);
    const len = Math.hypot(dx, dy);
    if (len > 1) { dx /= len; dy /= len; }
    knob.style.transform = 'translate(' + dx * 34 + 'px,' + dy * 34 + 'px)';
    const t = 0.28;
    G.setButton(state, 'left', dx < -t);
    G.setButton(state, 'right', dx > t);
    G.setButton(state, 'up', dy < -t);
    G.setButton(state, 'down', dy > t);
  }
  function stickEnd(e) {
    if (e.pointerId !== stickId) return;
    stickId = null;
    knob.style.transform = 'translate(0,0)';
    ['left', 'right', 'up', 'down'].forEach((k) => G.setButton(state, k, false));
  }
  if (stick) {
    stick.addEventListener('pointerdown', stickStart);
    stick.addEventListener('pointermove', stickMove);
    stick.addEventListener('pointerup', stickEnd);
    stick.addEventListener('pointercancel', stickEnd);
    stick.addEventListener('pointerleave', stickEnd);
  }

  function bindButton(id, name) {
    const btn = document.getElementById(id);
    if (!btn) return;
    btn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      if (!started) startGame();
      btn.classList.add('active');
      if (name === 'enter') {
        const res = G.toggleVehicle(state);
        if (res.action === 'none') state.messages.push({ type: 'invalid' });
      } else G.setButton(state, name, true);
    });
    const up = (e) => { btn.classList.remove('active'); if (name !== 'enter') G.setButton(state, name, false); };
    btn.addEventListener('pointerup', up);
    btn.addEventListener('pointercancel', up);
    btn.addEventListener('pointerleave', up);
  }
  bindButton('btn-fire', 'fire');
  bindButton('btn-enter', 'enter');
  bindButton('btn-brake', 'brake');

  function updateMuteButton() {
    if (!el.mute) return;
    el.mute.textContent = Audio2.muted ? '🔇' : '🔊';
    el.mute.classList.toggle('off', Audio2.muted);
  }
  if (el.mute) el.mute.addEventListener('click', () => { startGame(); Audio2.setMuted(!Audio2.muted); updateMuteButton(); });

  function setTouch(on) {
    showTouch = on;
    document.body.classList.toggle('touch-on', on);
    if (el.touchToggle) el.touchToggle.classList.toggle('on', on);
  }
  if (el.touchToggle) el.touchToggle.addEventListener('click', () => { startGame(); setTouch(!showTouch); });

  function togglePause() {
    if (!started) return;
    paused = !paused;
    state.paused = paused;
    if (el.pause) el.pause.classList.toggle('hidden', !paused);
  }
  if (el.pause) el.pause.addEventListener('click', togglePause);

  if (el.start) el.start.addEventListener('click', startGame);
  const playBtn = document.getElementById('btn-play');
  if (playBtn) playBtn.addEventListener('click', (e) => { e.stopPropagation(); startGame(); });

  /* ───────────────────────── 루프 ───────────────────────── */
  let last = performance.now();
  let lastScaleCheck = 0;
  let goodChecks = 0;
  let acc = 0;
  let fps = 60, fpsAcc = 0, fpsFrames = 0;
  const STEP = 1 / 60;

  function frame(now) {
    const raw = (now - last) / 1000;
    last = now;
    if (window.__REC) {
      (window.__FRAMES || (window.__FRAMES = [])).push(raw * 1000);
      if (window.__FRAMES.length > 900) window.__FRAMES.shift();
    }
    const dt = Math.min(0.1, raw);
    fpsAcc += raw; fpsFrames++;
    if (fpsAcc > 0.5) { fps = fpsFrames / fpsAcc; fpsAcc = 0; fpsFrames = 0; }

    if (!paused) {
      acc += dt;
      let steps = 0;
      while (acc >= STEP && steps < 4) { G.tick(state, STEP); acc -= STEP; steps++; }
      if (steps === 4) acc = 0;
    }

    // 마우스 조준 갱신 (움직였을 때만)
    if (state.input.aimAngle == null && !state.player.vehicleId) {
      state.input.aimAngle = state.player.aimAngle;
    }
    if (mouse.down && state) state.input.mouseFire = true;

    detectAudioEvents();
    playMessages();
    Audio2.update(state, dt);

    applyCamera();
    drawWorld(dt);
    ctx.setTransform(CS, 0, 0, CS, 0, 0);
    // 비네트 & 스캔라인
    drawOverlayFx();
    if (++miniTick % 3 === 0) drawMinimap();
    updateHud();
    // 지면 청크 미리 굽기 (프레임당 1장)
    prefetchChunks(viewRect());
    processChunkQueue(1);
    // 적응형 해상도 (2초에 한 번만 조정)
    if (!scaleFrozen && now - lastScaleCheck > 3500) {
      lastScaleCheck = now;
      if (fps < 55 && renderScale > 0.72) {
        renderScale = Math.max(0.72, renderScale - 0.08);
        goodChecks = 0;
        resize();
      } else if (fps > 59.4 && renderScale < 1) {
        if (++goodChecks >= 3) {
          renderScale = Math.min(1, renderScale + 0.04);
          goodChecks = 0;
          resize();
        }
      } else {
        goodChecks = 0;
      }
    }

    requestAnimationFrame(frame);
  }

  function drawOverlayFx() {
    const g = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.35, W / 2, H / 2, Math.max(W, H) * 0.75);
    g.addColorStop(0, 'rgba(0,0,0,0)');
    g.addColorStop(1, 'rgba(0,0,0,0.55)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
    // 네온 밤비의 푸른 김
    if (rainOn) {
      // 화면 전체를 덮지 않고 위쪽에만 옅은 김을 남긴다 (소프트웨어 래스터 비용 절감)
      const hz = ctx.createLinearGradient(0, 0, 0, H * 0.55);
      hz.addColorStop(0, 'rgba(40,80,150,0.07)');
      hz.addColorStop(1, 'rgba(40,80,150,0)');
      ctx.fillStyle = hz;
      ctx.fillRect(0, 0, W, H * 0.55);
    }
    // 피격 붉은 플래시
    if (state.player.hitFlash > 0) {
      ctx.fillStyle = 'rgba(255,40,60,' + state.player.hitFlash * 0.5 + ')';
      ctx.fillRect(0, 0, W, H);
    }
    // 수배 경광등 색조
    if (state.wanted.level > 0) {
      const t = state.time * 5;
      const c = Math.sin(t) > 0 ? 'rgba(255,40,60,' : 'rgba(50,90,255,';
      ctx.fillStyle = c + (0.05 + Math.sin(t * 2) * 0.02) + ')';
      const band = 26;
      ctx.fillRect(0, 0, W, band);
      ctx.fillRect(0, H - band, W, band);
    }
    // 데미지 시 붉은 테두리
    const hp = state.player.health / state.player.maxHealth;
    if (hp < 0.4) {
      const a = (0.4 - hp) * 0.9;
      const g2 = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.2, W / 2, H / 2, Math.max(W, H) * 0.6);
      g2.addColorStop(0, 'rgba(255,0,0,0)');
      g2.addColorStop(1, 'rgba(200,0,20,' + a + ')');
      ctx.fillStyle = g2;
      ctx.fillRect(0, 0, W, H);
    }
    // 사망 화면
    if (state.player.dead) {
      ctx.fillStyle = 'rgba(10,0,4,' + clamp(1 - state.player.deadTimer / 2.6, 0, 0.75) + ')';
      ctx.fillRect(0, 0, W, H);
      ctx.fillStyle = '#ff5a6a';
      ctx.font = 'bold 46px "Segoe UI", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('WASTED', W / 2, H / 2);
      ctx.font = '16px sans-serif';
      ctx.fillStyle = 'rgba(255,255,255,0.7)';
      ctx.fillText('병원으로 이송 중…', W / 2, H / 2 + 34);
      ctx.textAlign = 'left';
    }
  }

  /* ───────────────────────── 부트 ───────────────────────── */
  function boot() {
    resize();
    state = G.createGame({ seed: 20261201 });
    state.viewBias = Math.min(W, H) < 760 ? 0.8 : 1;
    window.__GTA = {
      state, engine: G, audio: Audio2, screenToWorld,
      setScale: (v) => { renderScale = clamp(v, 0.5, 1); resize(); },
      freezeScale: (v) => { scaleFrozen = !!v; if (v) { renderScale = 1; resize(); } },
      getScale: () => renderScale
    };
    // 시작 지점 주변 건물 스프라이트만 미리 굽는다(나머지는 보이는 순간 캐시)
    const t0 = performance.now();
    const px = state.player.x, py = state.player.y;
    for (const b of state.city.buildings) {
      if (dist(b.x + b.w / 2, b.y + b.h / 2, px, py) < 2200) {
        buildingDecor(b);
        buildingSprite(b);
      }
    }
    window.__GTA_WARMUP_MS = Math.round(performance.now() - t0);
    window.addEventListener('resize', resize);
    setTouch(G.isMobileUA(navigator.userAgent) || (('ontouchstart' in window) && Math.min(W, H) < 820));
    updateMuteButton();
    requestAnimationFrame(frame);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
