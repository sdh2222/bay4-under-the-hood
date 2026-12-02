"""Dev data room figures in the article's look: the dev plan (Dec 1-3) and the demo site layout (area D).
Helpers come from the article's figures/build_fig2.py; that folder is only read, never written."""
import os, sys
FIGDIR = os.path.expanduser('~/bay2027-1/bay4-under-the-hood/figures')
sys.path.insert(0, FIGDIR)
from build_fig2 import *  # noqa: F401,F403  (CSS, txt, lbl, card, svg, head, src, arrow_h, path3, ledger, server, PK, TX, SO, MU, LN, G2, BAY)
from playwright.sync_api import sync_playwright

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'figures')


def box(x, y, w, h_, fill='#161C28', stroke=G2, sw=2, dash=False):
    d = 'dashed' if dash else 'solid'
    return f'<div class="a" style="left:{x}px;top:{y}px;width:{w}px;height:{h_}px;border:{sw}px {d} {stroke};background:{fill}"></div>'


def fig_plan():
    h = head('개발 플랜', '12월 2일 회의에서 담당을 정하고, <b>12월 3일 낮</b>에 개발을 마무리한다')
    g = ''
    XS = [96, 696, 1296]; W = 528; AY = 330
    days = [('12/1 화', '오늘'), ('12/2 수', '회의와 개발'), ('12/3 목', '마무리와 발표')]
    g += f'<line x1="96" y1="{AY}" x2="1824" y2="{AY}" stroke="{G2}" stroke-width="3"/>'
    for i, (x, (d, s)) in enumerate(zip(XS, days)):
        fill = BAY['highlight'] if i == 0 else '#121212'
        g += f'<circle cx="{x + 14}" cy="{AY}" r="12" fill="{fill}" stroke="{PK}" stroke-width="3"/>'
        h += lbl(x, AY - 76, d, TX, 34, 400, 'left', 500) + lbl(x + 150, AY - 70, s, SO, 26, 300, 'left', 400)
    rows = [
        [('done', '개발 페이지와 스펙 정리'), ('done', 'A 자료 조사: 온체인, 운영자 공개'), ('done', 'B 손실 상한 계산 코어, 테스트 20개')],
        [('gate', '팀 회의: 담당 확정 (낮이나 오후)'), ('todo', 'A 수집, 대조, 등급 규칙'), ('todo', 'B Snap 본체, 시연용 스왑 페이지'), ('todo', 'C 점검 도구, D 사이트 골격')],
        [('todo', '오전: 결과 연결, 사이트 배포'), ('gate', '낮: 개발 마무리, 링크를 슬라이드에'), ('todo', '발표: 링크로 시연')],
    ]
    for x, col in zip(XS, rows):
        y = AY + 56
        for kind, t in col:
            if kind == 'done':
                h += box(x, y, W, 84, fill=BAY['highlight'], stroke=BAY['highlight']) + lbl(x + 28, y + 24, t, '#FFFFFF', 27, W - 50, 'left', 500)
            elif kind == 'gate':
                h += box(x, y, W, 84, stroke=PK, sw=3) + lbl(x + 28, y + 24, t, TX, 27, W - 50, 'left', 500)
            else:
                h += box(x, y, W, 84) + lbl(x + 28, y + 24, t, SO, 27, W - 50, 'left', 400)
            y += 104
    for a, b in [(XS[0] + W, XS[1]), (XS[1] + W, XS[2])]:
        g += arrow_h(a + 8, AY + 98, b - 8)
    # legend
    LY = 900
    h += box(96, LY, 34, 34, fill=BAY['highlight'], stroke=BAY['highlight']) + lbl(144, LY + 2, '끝남', MU, 24, None, 'left', 400)
    h += box(256, LY, 34, 34, stroke=PK, sw=3) + lbl(304, LY + 2, '정해진 시점', MU, 24, None, 'left', 400)
    h += box(476, LY, 34, 34) + lbl(524, LY + 2, '남은 일', MU, 24, None, 'left', 400)
    h += svg(g) + src('2026년 12월 1일 기준. 회의 시간은 조율 중')
    return '<section>' + h + '</section>'


def fig_site():
    h = head('시연 사이트 구성', '슬라이드의 링크 하나로 <b>세 도구의 화면</b>을 차례로 연다')
    g = ''
    # slide
    h += box(96, 470, 250, 130) + lbl(96, 498, '발표 슬라이드', TX, 30, 250, 'center') + lbl(96, 544, '링크를 미리 달아 둠', SO, 22, 250, 'center', 400)
    g += arrow_h(346, 535, 446)
    h += lbl(360, 494, '연다', MU, 22, None, 'left', 400)
    # site
    h += box(450, 300, 270, 470, fill=BAY['highlight'], stroke=BAY['highlight'])
    h += lbl(450, 500, '시연 사이트', '#FFFFFF', 34, 270, 'center') + lbl(450, 552, '정적 페이지, 배포', '#FFFFFF', 22, 270, 'center', 400)
    # pages
    PY = [330, 495, 660]
    pages = [('A 등급 화면', '사고 전후 비교, 조합 점검'), ('B 손실 상한 계산기', '브라우저에서 같은 계산'), ('C 점검 결과', '저장된 결과만, 실행 없음')]
    for y, (t, s) in zip(PY, pages):
        g += arrow_h(720, y + 50, 816)
        h += box(820, y, 420, 100, stroke=PK, sw=3) + lbl(848, y + 16, t, TX, 28, 380) + lbl(848, y + 58, s, SO, 22, 380, 'left', 400)
    # sources
    srcs = [('수집기와 등급 규칙', '앱 주소 조회는 브라우저 RPC'), ('packages/losscap', 'Snap과 같은 계산 코어'), ('로컬 점검 도구', '운영자 환경에서만 실행')]
    tags = ['결과 JSON', '코드 공유', '결과 JSON']
    for y, (t, s), tg in zip(PY, srcs, tags):
        g += f'<line x1="1440" y1="{y + 50}" x2="1258" y2="{y + 50}" stroke="{RET}" stroke-width="3"/><path d="M1262,{y + 40} L1244,{y + 50} L1262,{y + 60} z" fill="{RET}"/>'
        h += lbl(1290, y + 12, tg, MU, 20, None, 'left', 400)
        h += box(1444, y, 380, 100, fill='#121212') + lbl(1470, y + 16, t, TX, 26, 340) + lbl(1470, y + 58, s, MU, 21, 340, 'left', 400)
    # laptop demo
    h += box(820, 820, 1004, 80, fill='#121212', dash=True)
    h += lbl(848, 842, '발표 노트북: MetaMask Flask, 로컬 Snap, anvil 포크로 실제 서명 화면을 따로 시연', SO, 24, 960, 'left', 400)
    h += svg(g) + src('개발 데이터룸 영역 D. 각 페이지는 해당 도구가 만든 결과만 읽는다')
    return '<section>' + h + '</section>'


if __name__ == '__main__':
    os.makedirs(OUT, exist_ok=True)
    pages = {'dev-plan': fig_plan(), 'dev-site': fig_site()}
    with sync_playwright() as p:
        b = p.chromium.launch(); pg = b.new_page(viewport={'width': 1920, 'height': 1080})
        for name, sec in pages.items():
            pg.set_content(f'<!doctype html><html lang="ko"><head><meta charset="utf-8"><style>{CSS} svg.a{{z-index:1}} div.a{{z-index:2}}</style></head><body>{sec}</body></html>')
            pg.evaluate('document.fonts.ready'); pg.wait_for_timeout(300)
            over = pg.evaluate("[...document.querySelectorAll('section div')].filter(d => { const r = d.getBoundingClientRect(); return r.width && (r.right > 1830 || r.bottom > 1062); }).map(d => d.innerText.slice(0, 30))")
            pg.query_selector('section').screenshot(path=os.path.join(OUT, f'{name}.png'))
            print(name, 'overflow:', over)
        b.close()
