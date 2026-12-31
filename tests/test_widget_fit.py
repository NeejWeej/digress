"""Widget Fit toggle ([data-wga="zfit"]): fits a tall SVG+controls widget or pure-HTML widget to its pane/container.
  - Tall portrait SVG + HTML controls overflows .pb at 100%; clicking Fit scales --wz <= 100% so the whole .wg-box
    fits vertically with no horizontal overflow, while keeping SVG drags accurate.
  - Live-refits when viewport/pane size changes, when moved Beside, and when Opened large.
  - Manual zoom (- / +) exits Fit; clicking Fit again resets to 100%.
  - Pure-HTML tall widget (no SVG) falls back to stage CSS zoom (--wfs / data-zhtml) and resets cleanly.
Asserts and exits non-zero."""
import asyncio, json, sys
from playwright.async_api import async_playwright
from common import launch_args, goto_app, booted, soon, frames, settle, widgets_idle, BROWSER

fails = []
def check(name, ok, detail=''):
    print(('ok   ' if ok else 'FAIL ') + name, '' if ok else str(detail)[:320])
    if not ok:
        fails.append(name)

TALL_SVG_WIDGET = """```widget
function init() { return { x: 180 }; }
function update(s, e) {
  if (e.type === 'drag' && e.id === 'knob') s.x = Math.max(20, Math.min(340, Math.round(e.x)));
}
function view(s) {
  return `<svg viewBox="0 0 360 720">
    <rect x="4" y="4" width="352" height="712" rx="12" fill="none" stroke="var(--line2)" stroke-width="2"/>
    <circle data-drag="knob" cx="${s.x}" cy="360" r="24" fill="var(--c1)"/>
    <text id="pos" x="180" y="60" text-anchor="middle">x=${s.x}</text>
  </svg>
  <div class="w-row"><button data-click="noop">Control A</button><button data-click="noop">Control B</button></div>
  <div class="w-note">Tall portrait SVG with controls below.</div>`;
}
```"""

TALL_HTML_WIDGET = """```widget
function init() { return {}; }
function view() {
  return '<div class="w-col">'
    + Array.from({ length: 18 }, (_, i) => `<div class="w-stat"><b>Card ${i + 1}</b><span>Pure HTML row ${i + 1} without any SVG element</span></div>`).join('')
    + '</div>';
}
```"""

FAKE_LLM = f"""window.fakeLLM = {{
  use: async (name) => name === 'sample' ? async (messages, opts) => {{
    const last = messages[messages.length - 1];
    const txt = typeof last.content === 'string' ? last.content : last.content.filter(p => p.type === 'text').map(p => p.text).join(' ');
    const reply = txt.includes('HTML_ONLY') ? {json.dumps(TALL_HTML_WIDGET)} : {json.dumps(TALL_SVG_WIDGET)};
    if (opts && opts.onToken) opts.onToken(reply);
    return {{ text: reply }};
  }} : null
}};"""

async def box_metrics(pg, sel='.pane[data-tid="main"] .wg-box'):
    return await pg.evaluate("""(sel) => {
      const box = document.querySelector(sel);
      if (!box) return null;
      const stage = box.querySelector('.wg-stage');
      const host = box.classList.contains('wg-full') ? box.closest('.wg-over') : box.closest('.dg-sbody, .pb, .cfull');
      const br = box.getBoundingClientRect(), hr = host.getBoundingClientRect();
      const fitBtn = box.querySelector('[data-wga="zfit"]');
      return {
        boxH: Math.round(br.height),
        hostH: Math.round(hr.height),
        z: box.dataset.z ? +box.dataset.z : 1,
        zfit: box.dataset.zfit || '',
        zhtml: box.dataset.zhtml || '',
        wfs: box.style.getPropertyValue('--wfs') || '',
        pct: box.querySelector('.wg-zpct')?.textContent?.trim() || '',
        pressed: fitBtn?.getAttribute('aria-pressed') || '',
        on: !!fitBtn?.classList.contains('on'),
        hOverflow: stage.scrollWidth - stage.clientWidth,
      };
    }""", sel)

async def main():
    async with async_playwright() as p:
        launcher = getattr(p, BROWSER)
        b = await launcher.launch(**launch_args())
        pg = await b.new_page(viewport={'width': 1100, 'height': 760})
        errs = []
        pg.on('pageerror', lambda e: errs.append(str(e)))
        await pg.add_init_script(FAKE_LLM)
        await goto_app(pg)
        await booted(pg)

        # 1. Tall portrait SVG + controls widget
        ta = pg.locator('.pane[data-tid="main"] textarea')
        await ta.fill('SVG_TALL')
        await ta.press('Enter')
        await soon(pg, "() => { const b = document.querySelector('.pane[data-tid=\"main\"] .wg-box'); return b && !b.classList.contains('wg-wait') && !!b.querySelector('svg'); }")
        await widgets_idle(pg)

        box = pg.locator('.pane[data-tid="main"] .wg-box')
        await box.hover()
        m0 = await box_metrics(pg)
        check('before Fit, tall SVG+controls widget overflows pane height', m0['boxH'] > m0['hostH'] - 20, m0)

        await box.locator('[data-wga="zfit"]').click()
        await settle(pg)
        m1 = await box_metrics(pg)
        check('clicking Fit shrinks SVG so entire widget fits pane height with no horizontal overflow',
              m1['zfit'] == '1' and m1['pressed'] == 'true' and m1['on'] and 0.25 <= m1['z'] < 1
              and m1['boxH'] <= m1['hostH'] and m1['hOverflow'] <= 1 and not m1['zhtml'], m1)

        # Dragging a [data-drag] knob while fitted still tracks accurately
        knob = box.locator('circle[data-drag="knob"]')
        kr = await knob.bounding_box()
        await pg.mouse.move(kr['x'] + kr['width'] / 2, kr['y'] + kr['height'] / 2)
        await pg.mouse.down()
        await pg.mouse.move(kr['x'] + kr['width'] / 2 + 40, kr['y'] + kr['height'] / 2, steps=4)
        await pg.mouse.up()
        await widgets_idle(pg)
        pos_txt = await box.locator('[id$="-pos"]').text_content()
        x_val = int(pos_txt.split('=')[1])
        check('SVG drag works accurately while Fit is active', x_val > 200, pos_txt)

        # Live-refit on viewport shrink & expand
        await pg.set_viewport_size({'width': 1100, 'height': 580})
        await frames(pg, 4)
        m_small = await box_metrics(pg)
        check('shrinking viewport live-refits widget smaller to stay within pane height',
              m_small['zfit'] == '1' and m_small['z'] < m1['z'] and m_small['boxH'] <= m_small['hostH'], (m1, m_small))

        await pg.set_viewport_size({'width': 1100, 'height': 980})
        await frames(pg, 4)
        m_tall = await box_metrics(pg)
        check('growing viewport live-refits widget larger (capped at 100%)',
              m_tall['zfit'] == '1' and m_tall['z'] > m_small['z'] and m_tall['z'] <= 1 and m_tall['boxH'] <= m_tall['hostH'], (m_small, m_tall))

        # Open large while Fit is active live-refits to overlay, then Esc refits back to pane
        await pg.set_viewport_size({'width': 1100, 'height': 760})
        await frames(pg, 4)
        await box.locator('[data-wga="full"]').click()
        await soon(pg, "() => !!document.querySelector('.wg-over .wg-box.wg-full')")
        await frames(pg, 4)
        m_full = await box_metrics(pg, '.wg-over .wg-box.wg-full')
        check('Open large while Fit is active fits inside overlay',
              m_full['zfit'] == '1' and m_full['boxH'] <= m_full['hostH'], m_full)
        await pg.keyboard.press('Escape')
        await soon(pg, "() => !document.querySelector('.wg-over')")
        await frames(pg, 4)

        # Manual zoom (+) exits Fit cleanly
        await box.hover()
        await box.locator('[data-wga="zin"]').click()
        await frames(pg, 2)
        m_man = await box_metrics(pg)
        check('manual zoom exits Fit mode', not m_man['zfit'] and m_man['pressed'] == 'false' and not m_man['on'], m_man)

        # Toggling Fit on then off resets back to 100%
        await box.locator('[data-wga="zfit"]').click()
        await frames(pg, 2)
        await box.locator('[data-wga="zfit"]').click()
        await frames(pg, 2)
        m_reset = await box_metrics(pg)
        check('clicking Fit again toggles off and resets to 100%',
              not m_reset['zfit'] and m_reset['z'] == 1 and m_reset['pct'] == '100%', m_reset)

        # 2. Pure-HTML tall widget fallback (no SVG)
        await ta.click()
        await ta.fill('HTML_ONLY')
        await ta.press('Enter')
        await soon(pg, "() => document.querySelectorAll('.pane[data-tid=\"main\"] .wg-box:not(.wg-wait)').length === 2")
        await widgets_idle(pg)
        hbox = pg.locator('.pane[data-tid="main"] .wg-box').nth(1)
        await hbox.scroll_into_view_if_needed()
        await hbox.hover()
        hm0 = await pg.evaluate("""() => {
          const b = document.querySelectorAll('.pane[data-tid="main"] .wg-box')[1];
          const h = b.closest('.pb');
          return { boxH: Math.round(b.getBoundingClientRect().height), hostH: Math.round(h.getBoundingClientRect().height) };
        }""")
        await hbox.locator('[data-wga="zfit"]').click()
        await settle(pg)
        hm1 = await pg.evaluate("""() => {
          const b = document.querySelectorAll('.pane[data-tid="main"] .wg-box')[1];
          const h = b.closest('.pb');
          return {
            boxH: Math.round(b.getBoundingClientRect().height),
            hostH: Math.round(h.getBoundingClientRect().height),
            zfit: b.dataset.zfit || '',
            zhtml: b.dataset.zhtml || '',
            wfs: parseFloat(b.style.getPropertyValue('--wfs') || '1'),
            pct: b.querySelector('.wg-zpct')?.textContent?.trim() || '',
          };
        }""")
        check('pure-HTML tall widget fits via stage CSS zoom fallback',
              hm0['boxH'] > hm0['hostH'] and hm1['zfit'] == '1' and hm1['zhtml'] == '1' and hm1['wfs'] < 1 and hm1['boxH'] < hm0['boxH'], (hm0, hm1))
        await hbox.locator('[data-wga="zfit"]').click()
        await frames(pg, 2)
        hm2 = await pg.evaluate("""() => {
          const b = document.querySelectorAll('.pane[data-tid="main"] .wg-box')[1];
          return { zfit: b.dataset.zfit || '', zhtml: b.dataset.zhtml || '', pct: b.querySelector('.wg-zpct')?.textContent?.trim() || '' };
        }""")
        check('toggling Fit off on pure-HTML widget clears zhtml and restores 100%',
              not hm2['zfit'] and not hm2['zhtml'] and hm2['pct'] == '100%', hm2)

        check('no page errors', not errs, errs[:3])
        await b.close()

    print('\nall passed' if not fails else f'\n{len(fails)} failed: {fails}')
    sys.exit(1 if fails else 0)

asyncio.run(main())
