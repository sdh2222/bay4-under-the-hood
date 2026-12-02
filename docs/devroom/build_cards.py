"""Data room card images in the eta data room's format (1200x630, dark ground, one label bottom-left), BAY palette and Paperlogy."""
import os
from playwright.sync_api import sync_playwright
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'figures')
CARDS = {'dr_A': '검증자 등급', 'dr_B': '손실 상한 Snap', 'dr_C': '봇 자가 점검', 'dr_D': '시연 사이트'}
CSS = """*{margin:0;padding:0;box-sizing:border-box}
body{background:#121212}
section{width:1200px;height:630px;position:relative;background:#121212;font-family:'Paperlogy',sans-serif;-webkit-font-smoothing:antialiased}
.l{position:absolute;left:76px;bottom:78px;font-size:92px;font-weight:400;letter-spacing:-1.5px;color:#E6F1FD;line-height:1}"""
with sync_playwright() as p:
    b = p.chromium.launch(); pg = b.new_page(viewport={'width': 1200, 'height': 630})
    for name, label in CARDS.items():
        pg.set_content(f'<!doctype html><html lang="ko"><head><meta charset="utf-8"><style>{CSS}</style></head><body><section><div class="l">{label}</div></section></body></html>')
        pg.evaluate('document.fonts.ready'); pg.wait_for_timeout(200)
        pg.query_selector('section').screenshot(path=os.path.join(OUT, f'{name}.png'))
        print(name, pg.evaluate("getComputedStyle(document.querySelector('.l')).fontFamily"))
    b.close()
