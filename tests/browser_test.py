#!/usr/bin/env python3
"""NEON CITY RUN — 실제 Chromium 헤드리스 브라우저 통합 테스트

확인 항목
  · 콘솔 에러 / 페이지 예외 0건
  · requestAnimationFrame 60fps 루프
  · 키보드 조작(이동 · 탑승 · 주행 · 사격) 실제 동작
  · 수배(Wanted) 발동과 경찰 추격 · HUD 별 표시
  · 정비소 수배 해제, 모바일 터치 UI 전환
  · 렌더 성능(프레임레이트 · 적응형 해상도) 확인
  · 스크린샷 저장(browser/gta2_v2_preview.png, gta2-arcade/preview.png)

사용: python3 tests/browser_test.py
"""
import os
import time
import json
import shutil

from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
URL = 'file://' + os.path.join(ROOT, 'index.html')
SHOT_DIR = '/workspace/browser'
SHOT1 = os.path.join(SHOT_DIR, 'gta2_v2_preview.png')
SHOT1_ALT = os.path.join(SHOT_DIR, 'gta2_preview.png')
SHOT2 = os.path.join(ROOT, 'preview.png')

results = []
errors = []


def check(ok, label, detail=''):
    results.append((bool(ok), label, detail))
    print(('  ✅ ' if ok else '  ❌ ') + label + (('  → ' + str(detail)) if detail and not ok else ('  (' + str(detail) + ')' if detail else '')))
    return ok


def main():
    os.makedirs(SHOT_DIR, exist_ok=True)
    with sync_playwright() as pw:
        launch_kwargs = dict(
            headless=True,
            args=['--no-sandbox', '--disable-dev-shm-usage', '--autoplay-policy=no-user-gesture-required'],
        )
        # 샌드박스처럼 미리 받아둔 chromium 이 있으면 그걸 쓴다 (PW_CHROME 환경변수로 지정)
        exe = os.environ.get('PW_CHROME')
        if not exe:
            for cand in (
                '/workspace/work/pw-browsers/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell',
                '/workspace/work/pw-browsers/chromium-1255/chrome-linux64/chrome',
            ):
                if os.path.exists(cand):
                    exe = cand
                    break
        if exe:
            launch_kwargs['executable_path'] = exe
        browser = pw.chromium.launch(**launch_kwargs)
        page = browser.new_page(viewport={'width': 1440, 'height': 900}, device_scale_factor=1)
        page.on('console', lambda m: errors.append('console.' + m.type + ': ' + m.text)
                if m.type in ('error', 'warning') and 'favicon' not in m.text else None)
        page.on('pageerror', lambda e: errors.append('pageerror: ' + str(e)))

        page.goto(URL, wait_until='load')
        page.wait_for_function('window.__GTA && window.__GTA.state && window.__GTA.state.stats.frames > 5', timeout=15000)

        print('\n▶ 부팅 / 초기 화면')
        check(page.title().find('NEON CITY RUN') >= 0, '페이지 타이틀', page.title())
        check(page.eval_on_selector('#game', 'c => c.width > 100 && c.height > 100'), '게임 캔버스 크기')
        st = page.evaluate('({v: __GTA.state.vehicles.length, p: __GTA.state.peds.length, b: __GTA.state.city.buildings.length, ps: !!__GTA.state.city.paynspray})')
        check(st['v'] > 20 and st['p'] > 20 and st['b'] > 40 and st['ps'], '도시/차량/보행자 생성', json.dumps(st))
        check(page.eval_on_selector('#start', 'e => !e.classList.contains("hidden")'), '시작 오버레이 표시')
        check(page.eval_on_selector('#minimap', 'e => e.width > 50'), '미니맵 캔버스')

        print('\n▶ 시작 & 이동 (키보드)')
        p0 = page.evaluate('({x: __GTA.state.player.x, y: __GTA.state.player.y})')
        page.keyboard.press('KeyX')  # 아무 키 → 시작
        page.wait_for_timeout(300)
        check(page.eval_on_selector('#start', 'e => e.classList.contains("hidden")'), '시작 오버레이 닫힘')
        page.keyboard.down('ArrowRight')
        page.wait_for_timeout(700)
        page.keyboard.up('ArrowRight')
        p1 = page.evaluate('({x: __GTA.state.player.x, y: __GTA.state.player.y})')
        moved = ((p1['x'] - p0['x']) ** 2 + (p1['y'] - p0['y']) ** 2) ** 0.5
        check(moved > 40, '도보 이동(→ 0.7초)', '이동량 %.1fpx' % moved)

        print('\n▶ 차량 탑승 / 주행')
        near = page.evaluate('''() => {
          const G = __GTA.engine, st = __GTA.state;
          let v = G.nearestVehicle(st, st.player.x, st.player.y, 90);
          if (!v) {
            // 탑승 판정 반경(96px) 안으로 걸어간다: 가장 가까운 차 옆으로 이동
            v = G.nearestVehicle(st, st.player.x, st.player.y, 100000);
            if (!v) return null;
            const a = Math.atan2(st.player.y - v.y, st.player.x - v.x) || 0;
            st.player.x = v.x + Math.cos(a) * 46;
            st.player.y = v.y + Math.sin(a) * 46;
          }
          return {id: v.id, type: v.type, d: Math.round(G.dist(v.x, v.y, st.player.x, st.player.y))};
        }''')
        check(near is not None, '근처 차량 탐색', json.dumps(near))
        page.wait_for_timeout(150)
        page.keyboard.press('KeyE')
        page.wait_for_timeout(250)
        in_veh = page.evaluate('({id: __GTA.state.player.vehicleId, drv: (__GTA.engine.playerVehicle(__GTA.state)||{}).driver})')
        check(in_veh['id'] is not None and in_veh['drv'] == 'player', 'E 키로 탑승 (차종 %s)' % (near or {}).get('type'), json.dumps(in_veh))

        page.keyboard.down('ArrowUp')
        page.wait_for_timeout(1800)
        drive = page.evaluate('''() => {
          const st = __GTA.state, v = __GTA.engine.playerVehicle(st);
          return {speed: Math.round(v.speed), zoom: +st.camera.zoom.toFixed(3), hp: v.hp,
                  x: Math.round(v.x), y: Math.round(v.y), car: v.type};
        }''')
        check(drive['speed'] > 120, '가속 주행', '%s km/h(raw %s)' % (int(drive['speed'] * 0.22), drive['speed']))
        check(drive['zoom'] < 0.99, '속도에 따른 카메라 줌아웃', drive['zoom'])
        # 핸드브레이크 드리프트 → 스키드 마크
        page.keyboard.down('ArrowLeft')
        page.keyboard.press('Space')
        page.wait_for_timeout(700)
        skid = page.evaluate('({marks: __GTA.state.marks.length, skid: +( __GTA.engine.playerVehicle(__GTA.state).skid || 0).toFixed(2)})')
        page.keyboard.up('ArrowLeft')
        page.keyboard.up('Space')
        page.keyboard.up('ArrowUp')
        check(skid['marks'] > 0, '드리프트 타이어 자국', 'marks=%s skid=%s' % (skid['marks'], skid['skid']))

        print('\n▶ 사격 & 수배(Wanted)')
        ammo0 = page.evaluate('__GTA.state.player.ammo.pistol')
        page.keyboard.down('ShiftLeft')
        page.wait_for_timeout(1500)
        page.keyboard.up('ShiftLeft')
        ammo1 = page.evaluate('__GTA.state.player.ammo.pistol')
        check(ammo1 < ammo0, '차량 내 드라이브바이 사격(탄약 소모)', '%s → %s' % (ammo0, ammo1))

        # 차에서 내려 도보로 경찰차를 사격 (명중 판정이 확실한 상황)
        page.keyboard.press('KeyE')
        page.wait_for_timeout(250)
        page.evaluate("""() => {
          const G = __GTA.engine, st = __GTA.state;
          st.wanted.noReinforcements = true;
          const rx = G.axis(1), ry = G.axis(1);
          st.player.x = rx; st.player.y = ry; st.player.angle = 0;
          st.player.health = st.player.maxHealth = 5000;
          st.input.aimAngle = 0;
          st.camera.x = rx; st.camera.y = ry;
          // 시야를 가릴 수 있는 차량 정리
          st.vehicles = st.vehicles.filter((o) => G.dist(o.x, o.y, rx, ry) > 450);
          const cop = G.makeVehicle('police', rx + 130, ry, Math.PI, 'police');
          cop.ai = 'parked'; cop.driver = 'npc'; cop.siren = 1;
          st.vehicles.push(cop);
          window.__copId = cop.id;
        }""")
        page.wait_for_timeout(150)
        page.keyboard.down('ShiftLeft')
        page.wait_for_timeout(2200)
        page.keyboard.up('ShiftLeft')
        shoot = page.evaluate("""() => {
          const st = __GTA.state;
          const cop = st.vehicles.find(v => v.id === window.__copId);
          return {ammo: st.player.ammo.pistol, heat: Math.round(st.wanted.heat), lvl: st.wanted.level,
                  copHp: cop ? Math.round(cop.hp) : null, copAlive: !!cop,
                  stars: document.getElementById('hud-stars').textContent.trim(),
                  onFoot: !st.player.vehicleId};
        }""")
        check(shoot['onFoot'], '차에서 하차(도보 사격 준비)', json.dumps(shoot))
        check(shoot['heat'] > 0, '경찰차 사격으로 수배 열 상승', 'heat=%s copHp=%s' % (shoot['heat'], shoot['copHp']))

        # 수배 레벨을 올려 경찰 추격 유도 (게임 규칙 API)
        page.evaluate('__GTA.state.wanted.noReinforcements = false; __GTA.engine.addHeat(__GTA.state, 240)')
        page.wait_for_timeout(2600)
        wanted = page.evaluate('''() => {
          const st = __GTA.state;
          const cops = st.vehicles.filter(v => v.kind === 'police' && !v.dead);
          return {lvl: st.wanted.level, stars: document.getElementById('hud-stars').textContent.trim(),
                  cops: cops.length, sirens: cops.filter(v => v.siren).length,
                  modal: document.getElementById('hud-stars').className};
        }''')
        check(wanted['lvl'] >= 3, '수배 ★3 이상 발동', 'lvl=%s stars=%s' % (wanted['lvl'], wanted['stars']))
        check(wanted['cops'] >= 2 and wanted['sirens'] >= 1, '경찰차 증원 + 사이렌', json.dumps(wanted))

        print('\n▶ 정비소(Pay\'n\'Spray) 수배 해제')
        page.evaluate('''() => {
          const G = __GTA.engine, st = __GTA.state;
          const m = st.city.paynspray.marker;
          const v = G.playerVehicle(st);
          if (v) {
            v.x = m.x + m.w / 2; v.y = m.y + m.h / 2; v.vx = v.vy = 0; v.speed = 0;
            st.player.x = v.x; st.player.y = v.y;
          } else {
            // 도보로 마커 안에 들어간다
            st.player.x = m.x + m.w / 2; st.player.y = m.y + m.h / 2;
          }
        }''')
        page.wait_for_timeout(400)
        spray = page.evaluate('({lvl: __GTA.state.wanted.level, heat: Math.round(__GTA.state.wanted.heat), zero: Math.round(__GTA.state.stats.sprays||0)})')
        check(spray['lvl'] == 0 and spray['heat'] == 0, '정비소 진입 → 수배 해제', json.dumps(spray))

        print('\n▶ 터치 UI / 모바일 조작')
        page.click('#btn-touch')
        page.wait_for_timeout(200)
        check(page.eval_on_selector('#touch', 'e => getComputedStyle(e).display !== "none"'), '터치 조작 패널 표시')
        box = page.eval_on_selector('#btn-fire', '''e => { const r = e.getBoundingClientRect(); return {x: r.x + r.width/2, y: r.y + r.height/2}; }''')
        page.mouse.move(box['x'], box['y'])
        page.mouse.down()
        page.wait_for_timeout(150)
        fire_state = page.evaluate('__GTA.state.input.fire')
        page.mouse.up()
        check(fire_state is True, '터치 FIRE 버튼 → 사격 입력')
        stick = page.eval_on_selector('#stick', '''e => { const r = e.getBoundingClientRect(); return {cx: r.x + r.width/2, cy: r.y + r.height/2, h: r.height}; }''')
        page.mouse.move(stick['cx'], stick['cy'] - stick['h'] * 0.4)
        page.mouse.down()
        page.wait_for_timeout(200)
        up_state = page.evaluate('__GTA.state.input.up')
        page.mouse.up()
        check(up_state is True, '터치 조이스틱 → 이동 입력')
        page.click('#btn-touch')

        print('\n▶ 렌더링 / 60fps 루프')
        # 스크린샷 연출: 네온 간판이 가장 많은 시내 블록에서 경찰 추격 + 폭발 + 드리프트
        page.evaluate("""() => {
          const G = __GTA.engine, st = __GTA.state;
          let best = null, score = -1;
          for (const b of st.city.blocks) {
            if (b.kind !== 'city') continue;
            const sc = b.buildings.filter((x) => x.neon).length * 3 + b.buildings.length;
            if (sc > score) { score = sc; best = b; }
          }
          const x = best.x + st.city.block * 0.5, y = best.y + st.city.block + 60;
          st.player.health = st.player.maxHealth = 5000;
          st.player.armor = 60;
          st.player.dead = false; st.player.deadTimer = 0;
          let v = G.playerVehicle(st);
          if (!v) {
            v = G.makeVehicle('sports', x, y, 0, 'civil');
            v.ai = 'player'; v.driver = 'player';
            st.vehicles.push(v);
            st.player.vehicleId = v.id;
          }
          v.color = '#ff3ea5';
          v.hp = v.maxHp; v.burning = 0; v.explodeTimer = 0;
          v.x = x; v.y = y; v.angle = 0; v.vx = 250; v.vy = 0; v.speed = 250;
          st.player.x = x; st.player.y = y;
          st.camera.x = x; st.camera.y = y; st.camera.zoom = 0.9;
          st.wanted.heat = 210; G.syncLevel(st);
          st.wanted.noReinforcements = true;
          st.wanted.barricadeTimer = 999;
          st.spikes.length = 0;
          st.vehicles = st.vehicles.filter((o) => o === v || G.dist(o.x, o.y, x, y) > 300);
          st.vehicles = st.vehicles.filter((o) => o.kind !== 'police');
          v.puncture = 0; v.armorTires = 0;
          for (let i = 0; i < 2; i++) {
            const cop = G.makeVehicle(i === 1 ? 'interceptor' : 'police', x - 330 - i * 170, y + (i ? 66 : -66), 0, 'police');
            cop.ai = 'chase'; cop.driver = 'npc'; cop.siren = 1;
            cop.vx = 280;
            st.vehicles.push(cop);
          }
          // 거리 연출: 택시 · 트럭
          const tx = G.makeVehicle('taxi', x + 240, y - 130, 1.6, 'civil');
          tx.driver = 'npc'; tx.ai = 'parked'; st.vehicles.push(tx);
          const tk = G.makeVehicle('truck', x - 190, y + 140, -1.6, 'civil');
          tk.driver = 'npc'; tk.ai = 'parked'; st.vehicles.push(tk);
        }""")
        page.keyboard.down('ArrowUp')
        page.wait_for_timeout(700)
        # 폭발 · 점수 텍스트를 마지막 순간에 터뜨린다 (도로 위에서)
        page.evaluate("""() => {
          const G = __GTA.engine, st = __GTA.state;
          const p = G.nearestRoadPoint(st.city, st.player.x + 420, st.player.y - 120);
          G.explode(st, p.x, p.y + 30, 150, 25, true);
          for (let i = 0; i < 4; i++) {
            st.bullets.push({ x: st.player.x + 30 + i * 34, y: st.player.y - 4, vx: 920, vy: 0,
              life: 1.0, dmg: 15, owner: 'player', explosive: false, weapon: 'pistol', angle: 0 });
          }
          G.addMoney(st, 200);
          st.combo.timer = 3.6; st.combo.mult = 4;
        }""")
        page.wait_for_timeout(140)

        shot_state = page.evaluate('''() => {
          const st = __GTA.state, v = __GTA.engine.playerVehicle(st);
          return {dead: st.player.dead, lvl: st.wanted.level, inCar: !!st.player.vehicleId,
                  car: v && v.type, speed: v && Math.round(v.speed), punct: v && +(v.puncture||0).toFixed(1),
                  hp: v && Math.round(v.hp), up: st.input.up, x: v && Math.round(v.x), y: v && Math.round(v.y),
                  camx: Math.round(st.camera.x), camy: Math.round(st.camera.y), fx: st.fx.length,
                  canvasW: document.getElementById('game').width, scale: __GTA.getScale()};
        }''')
        check(not shot_state['dead'] and shot_state['inCar'], '스크린샷 장면 상태(주행 중·수배)', json.dumps(shot_state))
        # 스크린샷은 최대 해상도로 고정
        page.evaluate('__GTA.freezeScale(true)')
        page.wait_for_timeout(80)
        page.screenshot(path=SHOT1)
        shutil.copyfile(SHOT1, SHOT1_ALT)
        shutil.copyfile(SHOT1, SHOT2)
        page.keyboard.up('ArrowUp')
        page.evaluate('__GTA.freezeScale(false)')
        check(os.path.exists(SHOT1) and os.path.getsize(SHOT1) > 20000, '스크린샷 저장', SHOT1 + ' (%d bytes)' % os.path.getsize(SHOT1))

        # 프레임레이트 (게임 루프가 실제로 기록한 프레임 간격)
        page.wait_for_timeout(1200)   # 폭발 파티클이 가라앉은 뒤 측정
        page.evaluate("window.__FRAMES = []; window.__REC = true")
        page.wait_for_timeout(2500)
        frames = page.evaluate("window.__FRAMES.slice()")
        page.evaluate("window.__REC = false")
        frames = sorted(x for x in frames if x > 0)
        perf = {'fps': 0, 'median': 0, 'p95': 0, 'scale': page.evaluate('__GTA.getScale()')}
        if frames:
            n = len(frames)
            perf['fps'] = 1000 / (sum(frames) / n)
            perf['median'] = frames[n // 2]
            perf['p95'] = frames[min(n - 1, int(n * 0.95))]
        print('  성능: ' + json.dumps({k: round(v, 1) for k, v in perf.items()}))
        # 60fps 판정은 중앙 프레임 간격으로 본다 (헤드리스 소프트웨어 렌더에서는 간헐적 강하가 섞인다)
        check(perf['median'] <= 18 and perf['fps'] > 35, '60fps 프레임 유지',
              'median %.1fms (%.1f fps) / p95 %.1fms / scale %.2f' % (perf['median'], perf['fps'], perf['p95'], perf['scale']))

        # HUD 스냅샷 텍스트
        hud = page.evaluate('''() => ({
          money: document.getElementById('hud-money').textContent,
          stars: document.getElementById('hud-stars').textContent,
          weapon: document.getElementById('hud-weapon').textContent,
          speed: document.getElementById('hud-speed').textContent,
          district: document.getElementById('hud-district').textContent,
          log: document.getElementById('log').textContent.slice(0, 80)
        })''')
        print('  HUD: ' + json.dumps(hud, ensure_ascii=False))
        check(len(hud['stars']) >= 4 and hud['money'].startswith('$'), 'HUD 표시(별/머니)', json.dumps(hud, ensure_ascii=False))

        print('\n▶ 콘솔 에러')
        check(len(errors) == 0, '콘솔 에러/경고 0건', '; '.join(errors[:5]))

        browser.close()

    passed = sum(1 for ok, _, _ in results if ok)
    failed = len(results) - passed
    print('\n──────────────────────────────')
    print('브라우저 테스트: %d 통과 / %d 실패' % (passed, failed))
    print('스크린샷: %s' % SHOT1)
    if failed:
        for ok, label, detail in results:
            if not ok:
                print('  실패: ' + label + ' → ' + str(detail))
        raise SystemExit(1)


if __name__ == '__main__':
    main()
