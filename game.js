/*!
 * NEON CITY RUN — game.js
 * 렌더링(캔버스), 카메라, Web Audio 합성음, 키보드/마우스/터치 입력, HUD, 미니맵, 게임 루프
 */
(function () {
  'use strict';
  const G = window.GTA;
  const { PI, TAU, clamp, lerp, dist, dist2, angleTo, rand, pick, ROAD_W, BLOCK, GRID, SIDEWALK, LANE, WORLD_SIZE, axis, VEHICLE_TYPES, WEAPONS, PICKUP_TYPES } = G;

  const canvas = document.getElementById('game');
  const ctx = canvas.getContext('2d', { alpha: false });
  const miniCanvas = document.getElementById('minimap');
  const mctx = miniCanvas.getContext('2d');

  let W = window.innerWidth, H = window.innerHeight, DPR = Math.min(2, window.devicePixelRatio || 1);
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

  function drawGlow(img, x, y, radius, alpha) {
    ctx.globalAlpha = alpha;
    ctx.drawImage(img, x - radius, y - radius, radius * 2, radius * 2);
    ctx.globalAlpha = 1;
  }

  function hexToRgb(hex) {
    const h = hex.replace('#', '');
    return { r: parseInt(h.substr(0, 2), 16), g: parseInt(h.substr(2, 2), 16), b: parseInt(h.substr(4, 2), 16) };
  }
  function shade(hex, f) {
    const c = hexToRgb(hex);
    const cl = (v) => Math.max(0, Math.min(255, Math.round(v)));
    return 'rgb(' + cl(c.r * f) + ',' + cl(c.g * f) + ',' + cl(c.b * f) + ')';
  }
  function rgba(hex, a) {
    const c = hexToRgb(hex);
    return 'rgba(' + c.r + ',' + c.g + ',' + c.b + ',' + a + ')';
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
    canvas.width = Math.floor(W * DPR);
    canvas.height = Math.floor(H * DPR);
    canvas.style.width = W + 'px';
    canvas.style.height = H + 'px';
    const ms = Math.min(190, Math.max(120, Math.round(Math.min(W, H) * 0.22)));
    miniCanvas.width = ms * DPR; miniCanvas.height = ms * DPR;
    miniCanvas.style.width = ms + 'px'; miniCanvas.style.height = ms + 'px';
    miniSize = ms;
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
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    ctx.translate(W / 2 + sx, H / 2 + sy);
    ctx.scale(cam.zoom, cam.zoom);
    ctx.translate(-cam.x, -cam.y);
  }

  function viewRect() {
    const cam = state.camera;
    const hw = W / 2 / cam.zoom + 120, hh = H / 2 / cam.zoom + 120;
    return { x0: cam.x - hw, y0: cam.y - hh, x1: cam.x + hw, y1: cam.y + hh };
  }

  /* ───────────────────────── 지면 렌더 ───────────────────────── */
  function drawGround(view) {
    // 아스팔트 전체
    ctx.fillStyle = asphaltTex;
    ctx.fillRect(view.x0, view.y0, view.x1 - view.x0, view.y1 - view.y0);

    // 블록(인도 + 내부)
    const b0 = clamp(Math.floor((view.x0 - ROAD_W) / (BLOCK + ROAD_W)), 0, GRID - 1);
    const b1 = clamp(Math.ceil((view.x1 - ROAD_W) / (BLOCK + ROAD_W)), 0, GRID - 1);
    const bj0 = clamp(Math.floor((view.y0 - ROAD_W) / (BLOCK + ROAD_W)), 0, GRID - 1);
    const bj1 = clamp(Math.ceil((view.y1 - ROAD_W) / (BLOCK + ROAD_W)), 0, GRID - 1);
    for (let by = bj0; by <= bj1; by++) {
      for (let bx = b0; bx <= b1; bx++) {
        const b = state.city.blocks[by * GRID + bx];
        if (b) drawBlock(b, view);
      }
    }
    drawRoadMarkings(view);
    drawDecals(view);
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
    // 인도
    ctx.fillStyle = '#262a34';
    ctx.fillRect(b.x, b.y, b.w, b.h);
    // 인도 타일 겹선
    ctx.strokeStyle = 'rgba(255,255,255,0.045)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let i = 1; i < 15; i++) {
      const t = b.x + (b.w / 15) * i;
      if (t > view.x0 && t < view.x1) { ctx.moveTo(t, b.y); ctx.lineTo(t, b.y + b.h); }
      const u = b.y + (b.h / 15) * i;
      if (u > view.y0 && u < view.y1) { ctx.moveTo(b.x, u); ctx.lineTo(b.x + b.w, u); }
    }
    ctx.stroke();
    // 연석(커브)
    ctx.strokeStyle = 'rgba(180,200,230,0.16)';
    ctx.lineWidth = 3;
    ctx.strokeRect(b.x + 1.5, b.y + 1.5, b.w - 3, b.h - 3);

    const ix = b.x + SIDEWALK, iy = b.y + SIDEWALK, iw = b.w - SIDEWALK * 2, ih = b.h - SIDEWALK * 2;
    if (b.kind === 'park') {
      ctx.fillStyle = '#16341f';
      ctx.fillRect(ix, iy, iw, ih);
      // 산책로
      ctx.strokeStyle = '#2c3a30';
      ctx.lineWidth = 16;
      ctx.beginPath();
      ctx.moveTo(ix, iy + ih / 2); ctx.lineTo(ix + iw, iy + ih / 2);
      ctx.moveTo(ix + iw / 2, iy); ctx.lineTo(ix + iw / 2, iy + ih);
      ctx.stroke();
      for (const t of b.trees || []) {
        ctx.fillStyle = 'rgba(0,0,0,0.35)';
        ctx.beginPath(); ctx.arc(t.x + 5, t.y + 6, t.r, 0, TAU); ctx.fill();
        ctx.fillStyle = t.tint > 0.6 ? '#225c37' : '#1b4c2c';
        ctx.beginPath(); ctx.arc(t.x, t.y, t.r, 0, TAU); ctx.fill();
        ctx.fillStyle = 'rgba(140,255,170,0.22)';
        ctx.beginPath(); ctx.arc(t.x - t.r * 0.3, t.y - t.r * 0.35, t.r * 0.45, 0, TAU); ctx.fill();
      }
    } else if (b.kind === 'parking') {
      ctx.fillStyle = '#1d2029';
      ctx.fillRect(ix, iy, iw, ih);
      ctx.strokeStyle = 'rgba(200,220,255,0.20)';
      ctx.lineWidth = 2;
      for (let i = 0; i <= 4; i++) {
        const x = ix + 26 + i * ((iw - 52) / 4);
        ctx.beginPath(); ctx.moveTo(x, iy + 30); ctx.lineTo(x, iy + ih / 2 - 12); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(x, iy + ih / 2 + 12); ctx.lineTo(x, iy + ih - 30); ctx.stroke();
      }
      ctx.strokeStyle = 'rgba(255,210,80,0.35)';
      ctx.setLineDash([8, 10]);
      ctx.beginPath(); ctx.moveTo(ix + 10, iy + ih / 2); ctx.lineTo(ix + iw - 10, iy + ih / 2); ctx.stroke();
      ctx.setLineDash([]);
    } else if (b.kind === 'plaza') {
      ctx.fillStyle = '#1f232c';
      ctx.fillRect(ix, iy, iw, ih);
      ctx.fillStyle = 'rgba(57,245,255,0.08)';
      ctx.fillRect(ix + iw / 2 - 60, iy + ih / 2 - 60, 120, 120);
      ctx.strokeStyle = 'rgba(57,245,255,0.35)';
      ctx.lineWidth = 2;
      ctx.strokeRect(ix + iw / 2 - 60, iy + ih / 2 - 60, 120, 120);
    } else {
      ctx.fillStyle = '#171a21';
      ctx.fillRect(ix, iy, iw, ih);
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
  // 위에서 비스듬히 내려본 느낌: 지붕을 좌상단으로 밀고, 오른쪽/아래 벽면에 창문을 그린다.
  function drawBuilding(b) {
    const h = clamp(b.height, 20, 80);
    const ox = h * 0.34, oy = h * 0.34;
    const rx = b.x - ox, ry = b.y - oy;

    // 바닥 그림자 (아래·오른쪽으로)
    ctx.fillStyle = 'rgba(0,0,0,0.5)';
    ctx.fillRect(b.x + 7, b.y + 9, b.w, b.h);

    // 벽체
    ctx.fillStyle = shade(b.color, 0.82);
    ctx.fillRect(b.x, b.y, b.w, b.h);

    // 오른쪽 / 아래 벽면 (그늘)
    ctx.fillStyle = shade(b.color, 0.56);
    ctx.fillRect(b.x + b.w - ox, b.y, ox, b.h);
    ctx.fillRect(b.x, b.y + b.h - oy, b.w, oy);

    // 벽면 창문 (오른쪽 벽)
    if (b.windows) {
      const lit = ['#7fe8ff', '#ffd98a', '#c9f2ff', '#ffb3d9'];
      const seed = b.seed || 0;
      for (let y = b.y + 10; y < b.y + b.h - oy - 6; y += 13) {
        const on = ((y + seed) % 7) < 4;
        ctx.fillStyle = on ? lit[(y + seed) % lit.length] : 'rgba(180,220,255,0.10)';
        ctx.globalAlpha = on ? 0.5 : 1;
        ctx.fillRect(b.x + b.w - ox + 4, y, Math.max(4, ox - 9), 6);
        ctx.globalAlpha = 1;
      }
      // 아래 벽면 창문
      for (let x = b.x + 10; x < b.x + b.w - ox - 6; x += 15) {
        const on = ((x + seed) % 9) < 5;
        ctx.fillStyle = on ? lit[(x + seed) % lit.length] : 'rgba(180,220,255,0.08)';
        ctx.globalAlpha = on ? 0.45 : 1;
        ctx.fillRect(x, b.y + b.h - oy + 5, 7, Math.max(4, oy - 10));
        ctx.globalAlpha = 1;
      }
    }

    // 지붕
    ctx.fillStyle = b.roof;
    ctx.fillRect(rx, ry, b.w, b.h);
    // 지붕 타일 결
    ctx.strokeStyle = 'rgba(255,255,255,0.045)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = rx + 24; x < rx + b.w; x += 24) { ctx.moveTo(x, ry); ctx.lineTo(x, ry + b.h); }
    for (let y = ry + 24; y < ry + b.h; y += 24) { ctx.moveTo(rx, y); ctx.lineTo(rx + b.w, y); }
    ctx.stroke();
    // 지붕 테두리(위·왼쪽 밝게 = 도시 불빛 반사)
    ctx.strokeStyle = rgba(b.neon || '#8fb6ff', 0.45);
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(rx, ry + b.h); ctx.lineTo(rx, ry); ctx.lineTo(rx + b.w, ry);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(0,0,0,0.55)';
    ctx.beginPath();
    ctx.moveTo(rx + b.w, ry); ctx.lineTo(rx + b.w, ry + b.h); ctx.lineTo(rx, ry + b.h);
    ctx.stroke();

    // 옥상 설비 (에어컨 박스 · 배관 · 안테나)
    const seed = b.seed || 0;
    const acW = Math.max(14, b.w * 0.16), acH = Math.max(12, b.h * 0.1);
    ctx.fillStyle = 'rgba(255,255,255,0.10)';
    ctx.fillRect(rx + b.w * 0.14 + (seed % 20), ry + b.h * 0.2, acW, acH);
    ctx.fillRect(rx + b.w * 0.6, ry + b.h * 0.62, acW * 0.8, acH * 0.8);
    ctx.fillStyle = 'rgba(0,0,0,0.35)';
    ctx.fillRect(rx + b.w * 0.14 + (seed % 20) + 2, ry + b.h * 0.2 + 2, acW - 4, acH - 4);
    ctx.fillStyle = 'rgba(255,255,255,0.18)';
    ctx.beginPath();
    ctx.arc(rx + b.w * 0.78, ry + b.h * 0.3, 3, 0, TAU);
    ctx.fill();
    if (h > 55) {
      ctx.strokeStyle = 'rgba(200,225,255,0.25)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(rx + b.w * 0.3, ry + b.h * 0.5);
      ctx.lineTo(rx + b.w * 0.3, ry + b.h * 0.5 - 14);
      ctx.stroke();
      ctx.fillStyle = 'rgba(255,80,80,0.9)';
      ctx.fillRect(rx + b.w * 0.3 - 2, ry + b.h * 0.5 - 16, 3, 3);
    }

    // 네온 사인
    if (b.neon) {
      const nw = Math.min(b.w * 0.66, 160);
      const nx = rx + (b.w - nw) / 2, ny = ry + 7;
      drawGlow(glowWhite, nx + nw / 2, ny + 8, nw * 0.85, 0.22);
      ctx.fillStyle = b.neon;
      ctx.shadowColor = b.neon;
      ctx.shadowBlur = 10;
      ctx.fillRect(nx, ny, nw, 6);
      ctx.fillRect(nx, ny + 13, nw * 0.6, 4);
      ctx.shadowBlur = 0;
      // 지붕 위 반사
      ctx.fillStyle = rgba(b.neon, 0.12);
      ctx.fillRect(nx, ny + 20, nw, 18);
    }

    // 거리 쪽 상점 네온 (건물 하단 벽면)
    if (b.neon) {
      const sw = Math.min(b.w * 0.55, 120);
      const sx = b.x + (b.w - sw) / 2;
      const sy = b.y + b.h - 4;
      drawGlow(glowWhite, sx + sw / 2, sy, sw * 0.7, 0.15);
      ctx.fillStyle = rgba(b.neon, 0.85);
      ctx.fillRect(sx, sy, sw, 5);
      ctx.fillStyle = rgba(b.neon, 0.28);
      ctx.fillRect(sx, sy + 5, sw, 7);
    }

    if (b.garage) {
      ctx.fillStyle = 'rgba(57,245,255,0.9)';
      ctx.font = 'bold 22px sans-serif';
      ctx.textAlign = 'center';
      ctx.shadowColor = '#39f5ff';
      ctx.shadowBlur = 12;
      ctx.fillText('PAY', rx + b.w / 2, ry + b.h * 0.52);
      ctx.fillText("N'SPRAY", rx + b.w / 2, ry + b.h * 0.52 + 24);
      ctx.shadowBlur = 0;
      ctx.textAlign = 'left';
    }
  }

  /* ───────────────────────── 차량 렌더 ───────────────────────── */
  function roundRect(x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
  }

  function drawVehicle(v) {
    const t = VEHICLE_TYPES[v.type] || VEHICLE_TYPES.sedan;
    ctx.save();
    ctx.translate(v.x, v.y);
    ctx.rotate(v.angle + PI / 2); // 차체는 위쪽이 정면
    const w = v.w, h = v.h;
    // 그림자
    ctx.fillStyle = 'rgba(0,0,0,0.45)';
    roundRect(-w / 2 + 4, -h / 2 + 6, w, h, 9);
    ctx.fill();

    // 바퀴
    ctx.fillStyle = '#0c0d11';
    const wy = h * 0.30, wx = w / 2 - 4;
    ctx.fillRect(-wx - 3, -wy - 9, 7, 18);
    ctx.fillRect(wx - 4, -wy - 9, 7, 18);
    ctx.fillRect(-wx - 3, wy - 9, 7, 18);
    ctx.fillRect(wx - 4, wy - 9, 7, 18);

    // 차체
    const bodyColor = v.kind === 'police' ? (v.type === 'interceptor' ? '#141c2e' : v.type === 'swat' ? '#38473c' : '#eef4ff') : v.color;
    ctx.fillStyle = bodyColor;
    roundRect(-w / 2, -h / 2, w, h, v.type === 'truck' ? 5 : 9);
    ctx.fill();
    ctx.strokeStyle = 'rgba(0,0,0,0.55)';
    ctx.lineWidth = 2;
    ctx.stroke();

    // 손상 표현
    if (v.hp < v.maxHp * 0.6) {
      ctx.globalAlpha = clamp((1 - v.hp / v.maxHp) * 0.75, 0, 0.75);
      ctx.fillStyle = '#15161a';
      roundRect(-w / 2 + 2, -h / 2 + 2, w - 4, h - 4, 8);
      ctx.fill();
      ctx.globalAlpha = 1;
    }

    // 트럭 적재함
    if (v.type === 'truck') {
      ctx.fillStyle = 'rgba(0,0,0,0.35)';
      ctx.fillRect(-w / 2 + 3, -h / 2 + 4, w - 6, h * 0.52);
      ctx.strokeStyle = 'rgba(255,255,255,0.12)';
      ctx.strokeRect(-w / 2 + 3, -h / 2 + 4, w - 6, h * 0.52);
    }

    // 지붕/캐빈
    ctx.fillStyle = 'rgba(255,255,255,0.14)';
    roundRect(-w / 2 + 5, -h * 0.16, w - 10, h * 0.34, 5);
    ctx.fill();
    // 앞유리 (정면 = -y)
    ctx.fillStyle = 'rgba(120,190,255,0.72)';
    roundRect(-w / 2 + 6, -h * 0.34, w - 12, h * 0.15, 4);
    ctx.fill();
    // 뒷유리
    ctx.fillStyle = 'rgba(90,150,220,0.4)';
    roundRect(-w / 2 + 7, h * 0.2, w - 14, h * 0.12, 4);
    ctx.fill();

    // 택시 표시
    if (v.type === 'taxi') {
      ctx.fillStyle = '#1b1b1f';
      ctx.fillRect(-9, -h * 0.06, 18, 7);
      ctx.fillStyle = '#ffd23f';
      ctx.fillRect(-7, -h * 0.06 + 1, 14, 5);
      ctx.fillStyle = 'rgba(0,0,0,0.85)';
      for (let i = 0; i < 4; i++) ctx.fillRect(-w / 2 + 2, -h / 2 + 6 + i * 6, w - 4, 3);
    }

    // 경찰 무늬 & 경광등
    if (v.kind === 'police') {
      ctx.fillStyle = v.type === 'swat' ? 'rgba(120,220,150,0.25)' : 'rgba(30,90,190,0.9)';
      if (v.type !== 'swat') {
        ctx.fillRect(-w / 2, -h * 0.1, w, h * 0.14);
        ctx.fillStyle = '#1b3f8f';
        ctx.fillRect(-w / 2, h * 0.24, w, h * 0.1);
      }
      // 경광등 바
      ctx.fillStyle = '#101318';
      ctx.fillRect(-w / 2 + 6, -h * 0.46, w - 12, 6);
      const phase = Math.floor((state.time * 6) % 2);
      if (v.siren) {
        const onRed = phase === 0;
        ctx.fillStyle = onRed ? '#ff2b3d' : '#5a0a12';
        ctx.fillRect(-w / 2 + 7, -h * 0.46 + 1, w / 2 - 8, 4);
        ctx.fillStyle = !onRed ? '#2b6bff' : '#0a1a5a';
        ctx.fillRect(0, -h * 0.46 + 1, w / 2 - 7, 4);
        if (onRed) drawGlowL(glowRed, -w * 0.2, -h * 0.44, 34, 0.55, v);
        else drawGlowL(glowBlue, w * 0.2, -h * 0.44, 34, 0.55, v);
      } else {
        ctx.fillStyle = '#3a2530';
        ctx.fillRect(-w / 2 + 7, -h * 0.46 + 1, w / 2 - 8, 4);
        ctx.fillStyle = '#1d2a45';
        ctx.fillRect(0, -h * 0.46 + 1, w / 2 - 7, 4);
      }
      if (v.type === 'swat') {
        ctx.fillStyle = '#2b3a30';
        ctx.fillRect(-6, -h * 0.02, 12, 14);
        ctx.fillStyle = '#8bffb0';
        ctx.fillRect(-3, -h * 0.02 + 3, 6, 3);
      }
    }

    // 헤드라이트
    ctx.fillStyle = 'rgba(255,245,200,0.9)';
    ctx.fillRect(-w / 2 + 5, -h / 2 + 2, 8, 4);
    ctx.fillRect(w / 2 - 13, -h / 2 + 2, 8, 4);
    ctx.fillStyle = 'rgba(255,70,70,0.85)';
    ctx.fillRect(-w / 2 + 5, h / 2 - 6, 8, 4);
    ctx.fillRect(w / 2 - 13, h / 2 - 6, 8, 4);

    // 운전자
    if (v.driver === 'npc' && v.kind !== 'police') {
      ctx.fillStyle = 'rgba(30,35,45,0.75)';
      ctx.beginPath(); ctx.arc(0, -h * 0.02, 6, 0, TAU); ctx.fill();
    }
    if (v.driver === 'player') {
      drawGlowL(glowCyan, 0, 0, w * 1.5, 0.1, v);
    }
    ctx.restore();

    // 불타는 차
    if (v.burning) {
      drawGlow(glowAmber, v.x, v.y, 40 + Math.sin(state.time * 20) * 8, 0.5);
    }
    // 차량 헤드라이트 빛
    if (Math.abs(v.speed || 0) > 40 || v.driver === 'player') {
      const hx = v.x + Math.cos(v.angle) * (v.h / 2 + 16);
      const hy = v.y + Math.sin(v.angle) * (v.h / 2 + 16);
      ctx.save();
      ctx.globalAlpha = 0.11;
      ctx.fillStyle = '#ffeaa8';
      ctx.beginPath();
      ctx.moveTo(hx, hy);
      ctx.arc(v.x, v.y, v.h / 2 + 74, v.angle - 0.42, v.angle + 0.42);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }
  }

  function drawGlowL(img, x, y, r, a, v) {
    // 차량 로컬 좌표용 (회전된 상태에서 그림)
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
    ctx.fillStyle = 'rgba(57,245,255,' + (ps.active ? 0.22 : 0.08) + ')';
    ctx.fillRect(m.x, m.y, m.w, m.h);
    ctx.strokeStyle = 'rgba(57,245,255,' + (0.5 + pulse) + ')';
    ctx.lineWidth = 4;
    ctx.setLineDash([14, 10]);
    ctx.strokeRect(m.x, m.y, m.w, m.h);
    ctx.setLineDash([]);
    drawGlow(glowCyan, m.x + m.w / 2, m.y + m.h / 2, 90, 0.25);
    ctx.fillStyle = 'rgba(200,255,255,0.85)';
    ctx.font = 'bold 16px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText("PAY'N'SPRAY", m.x + m.w / 2, m.y - 10);
    ctx.textAlign = 'left';
  }

  /* ───────────────────────── 스키드 마크 ───────────────────────── */
  function drawMarks() {
    for (let i = 0; i < state.marks.length; i++) {
      const m = state.marks[i];
      const a = clamp(m.life / m.maxLife, 0, 1) * 0.5 * m.a;
      ctx.strokeStyle = 'rgba(8,8,10,' + a + ')';
      ctx.lineWidth = 4;
      ctx.beginPath();
      const nx = Math.cos(m.angle + PI / 2) * 5, ny = Math.sin(m.angle + PI / 2) * 5;
      ctx.moveTo(m.x - nx, m.y - ny);
      ctx.lineTo(m.x + nx, m.y + ny);
      ctx.stroke();
    }
  }

  /* ───────────────────────── 총알 / 파티클 ───────────────────────── */
  function drawBullets() {
    for (const b of state.bullets) {
      if (b.explosive) {
        drawGlow(glowAmber, b.x, b.y, 18, 0.7);
        ctx.fillStyle = '#ff6a4d';
        ctx.beginPath(); ctx.arc(b.x, b.y, 4.5, 0, TAU); ctx.fill();
      } else {
        const len = b.weapon === 'smg' ? 9 : 13;
        ctx.strokeStyle = 'rgba(255,240,170,0.95)';
        ctx.lineWidth = 2.4;
        ctx.beginPath();
        ctx.moveTo(b.x, b.y);
        ctx.lineTo(b.x - b.vx * len / 900, b.y - b.vy * len / 900);
        ctx.stroke();
      }
    }
  }

  function drawFx() {
    for (const f of state.fx) {
      const t = clamp(f.life / f.maxLife, 0, 1);
      if (f.type === 'ring') {
        ctx.strokeStyle = f.color;
        ctx.globalAlpha = t * 0.8;
        ctx.lineWidth = 3 + t * 3;
        ctx.beginPath(); ctx.arc(f.x, f.y, f.size, 0, TAU); ctx.stroke();
        ctx.globalAlpha = 1;
      } else if (f.type === 'float') {
        ctx.globalAlpha = t;
        ctx.fillStyle = f.color;
        ctx.font = 'bold ' + f.size + 'px sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(f.text, f.x, f.y - (1 - t) * 26);
        ctx.textAlign = 'left';
        ctx.globalAlpha = 1;
      } else if (f.type === 'smoke') {
        if (f.color[4] === 'r') {
          ctx.fillStyle = f.color;
          ctx.globalAlpha = t * 0.85;
        } else {
          ctx.fillStyle = f.color;
          ctx.globalAlpha = t * 0.75;
        }
        ctx.beginPath(); ctx.arc(f.x, f.y, f.size, 0, TAU); ctx.fill();
        ctx.globalAlpha = 1;
      } else if (f.type === 'fire') {
        drawGlow(glowAmber, f.x, f.y, f.size * 1.6, t * 0.75);
      } else if (f.type === 'spark') {
        ctx.fillStyle = f.color;
        ctx.globalAlpha = t;
        ctx.fillRect(f.x - f.size / 2, f.y - f.size / 2, f.size, f.size);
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

  /* ───────────────────────── 정렬 렌더 패스 ───────────────────────── */
  function drawWorld() {
    const view = viewRect();
    drawGround(view);
    drawMarks();
    drawPaynSpray();
    drawSpikes();
    drawPickups();

    const list = [];
    for (const b of state.city.blocks) {
      for (const bl of b.buildings) {
        if (bl.x + bl.w < view.x0 || bl.x > view.x1 || bl.y + bl.h < view.y0 || bl.y > view.y1) continue;
        list.push({ y: bl.y + bl.h, kind: 'b', o: bl });
      }
    }
    for (const v of state.vehicles) {
      if (v.x < view.x0 - 120 || v.x > view.x1 + 120 || v.y < view.y0 - 120 || v.y > view.y1 + 120) continue;
      list.push({ y: v.y + 6, kind: 'v', o: v });
    }
    for (const p of state.peds) {
      if (p.x < view.x0 - 60 || p.x > view.x1 + 60 || p.y < view.y0 - 60 || p.y > view.y1 + 60) continue;
      list.push({ y: p.y + 4, kind: 'p', o: p });
    }
    list.sort((a, b) => a.y - b.y);
    for (const it of list) {
      if (it.kind === 'b') drawBuilding(it.o);
      else if (it.kind === 'v') drawVehicle(it.o);
      else drawPed(it.o);
    }
    drawPlayer();
    drawBullets();
    drawFx();

    // 가로등 (작은 빛무리 + 전구)
    for (const l of state.city.lamps) {
      if (l.x < view.x0 || l.x > view.x1 || l.y < view.y0 || l.y > view.y1) continue;
      drawGlow(glowAmber, l.lx, l.ly, 34, 0.28);
      ctx.fillStyle = '#2a2f3a';
      ctx.fillRect(l.x - 3, l.y - 3, 6, 6);
      ctx.fillStyle = 'rgba(255,238,190,0.95)';
      ctx.fillRect(l.lx - 2, l.ly - 2, 4, 4);
    }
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
  let acc = 0;
  let fps = 60, fpsAcc = 0, fpsFrames = 0;
  const STEP = 1 / 60;

  function frame(now) {
    const raw = (now - last) / 1000;
    last = now;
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
    drawWorld();
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    // 비네트 & 스캔라인
    drawOverlayFx();
    if (++miniTick % 3 === 0) drawMinimap();
    updateHud();

    requestAnimationFrame(frame);
  }

  function drawOverlayFx() {
    const g = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.35, W / 2, H / 2, Math.max(W, H) * 0.75);
    g.addColorStop(0, 'rgba(0,0,0,0)');
    g.addColorStop(1, 'rgba(0,0,0,0.55)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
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
    window.__GTA = { state, engine: G, audio: Audio2, screenToWorld };
    window.addEventListener('resize', resize);
    setTouch(G.isMobileUA(navigator.userAgent) || (('ontouchstart' in window) && Math.min(W, H) < 820));
    updateMuteButton();
    requestAnimationFrame(frame);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
