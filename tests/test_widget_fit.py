"""Widget Fit toggle ([data-wga="zfit"]): fits a tall SVG+controls widget or pure-HTML widget to its pane/container.
  - Tall portrait SVG + HTML controls overflows .pb at 100%; clicking Fit scales --wz <= 100% so the whole .wg-box
    fits vertically with no horizontal overflow, while keeping SVG drags accurate.
  - Sticky section outline bar (.sec-bar) is subtracted from available height and scrollIntoView so Fit never
    tucks the top of a diagram underneath the section bar on phones or narrow panes.
  - Open large and Beside auto-enable Fit for SVG widgets with zero internal scrollbars (even for tall widgets
    with controls), let Fit be toggled off/on freely, and restore prior inline zoom/fit state when closed.
  - Live-refits when viewport/pane size changes, when moved Beside, and when Opened large.
  - Manual zoom (- / +) exits Fit; clicking Fit again resets to 100%.
  - Pure-HTML tall widget (no SVG) stays scrollable in Open large and Beside until Fit is clicked, then falls
    back to stage CSS zoom (--wfs / data-zhtml) and resets cleanly.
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

STEP_SVG_WIDGET = """```widget
function init() { return { i: 0 }; }
function step(s) { if (s.i >= 3) return false; s.i++; }
function view(s) {
  const note = s.i === 1
    ? 'Step 1 adds a slightly longer caption below the SVG.<br>Second line of explanation so height increases.'
    : 'Short caption for step ' + s.i + '.';
  return `<svg viewBox="0 0 360 700">
    <rect x="4" y="4" width="352" height="692" rx="12" fill="none" stroke="var(--line2)" stroke-width="2"/>
    <text id="stepn" x="180" y="60" text-anchor="middle">step ${s.i}</text>
  </svg>
  <div class="w-note">${note}</div>`;
}
```"""

SECTIONED_SVG_REPLY = (
    "## First section\n\n"
    + "\n\n".join(f"Introductory paragraph {i + 1} with enough vertical length so the sticky section bar activates while scrolling down to the diagram." for i in range(6))
    + "\n\n## Interactive diagram\n\n"
    + TALL_SVG_WIDGET
    + "\n\n## Follow-up notes\n\n"
    + "\n\n".join(f"Closing paragraph {i + 1} below the interactive diagram so the pane has room to scroll past it." for i in range(6))
)

FAKE_LLM = f"""window.fakeLLM = {{
  use: async (name) => name === 'sample' ? async (messages, opts) => {{
    const last = messages[messages.length - 1];
    const txt = typeof last.content === 'string' ? last.content : last.content.filter(p => p.type === 'text').map(p => p.text).join(' ');
    const reply = txt.includes('HTML_ONLY') ? {json.dumps(TALL_HTML_WIDGET)}
      : txt.includes('SEC_SVG') ? {json.dumps(SECTIONED_SVG_REPLY)}
      : txt.includes('STEP_SVG') ? {json.dumps(STEP_SVG_WIDGET)}
      : {json.dumps(TALL_SVG_WIDGET)};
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
      const br = box.getBoundingClientRect(), hr = host.getBoundingClientRect(), sr = stage.getBoundingClientRect();
      const fitBtn = box.querySelector('[data-wga="zfit"]');
      const playBtn = box.querySelector('[data-wga="play"]');
      const bar = !box.classList.contains('wg-full') && !box.classList.contains('wg-beside')
        ? box.closest('.msg')?.querySelector(':scope > .sec-bar') : null;
      const barR = bar ? bar.getBoundingClientRect() : null;
      return {
        boxH: Math.round(br.height),
        boxTop: Math.round(br.top),
        boxBot: Math.round(br.bottom),
        stageH: Math.round(sr.height),
        stageMinH: stage.style.minHeight || '',
        boxScrollOverflow: Math.round(Math.max(box.scrollHeight - box.clientHeight, stage.scrollHeight - stage.clientHeight)),
        hostH: Math.round(hr.height),
        hostTop: Math.round(hr.top),
        hostBot: Math.round(hr.bottom),
        hostScrollOverflow: Math.round(host.scrollHeight - host.clientHeight),
        barH: barR && barR.height > 0 ? Math.round(barR.height) : 0,
        barBot: barR && barR.height > 0 ? Math.round(barR.bottom) : 0,
        playW: playBtn ? Math.round(playBtn.getBoundingClientRect().width) : 0,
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

        # 1a. Open large from inline 100% auto-enables Fit with no internal scrollbar, toggles cleanly, and restores inline 100%
        await box.locator('[data-wga="full"]').click()
        await soon(pg, "() => !!document.querySelector('.wg-over .wg-box.wg-full')")
        await frames(pg, 4)
        mf_auto = await box_metrics(pg, '.wg-over .wg-box.wg-full')
        check('Open large auto-fits tall SVG+controls widget with zero internal scroll',
              mf_auto['zfit'] == '1' and mf_auto['pressed'] == 'true' and mf_auto['on'] and 0.1 <= mf_auto['z'] < 1
              and mf_auto['boxScrollOverflow'] <= 1 and mf_auto['hOverflow'] <= 1, mf_auto)
        await pg.locator('.wg-over [data-wga="zfit"]').click()
        await frames(pg, 3)
        mf_off = await box_metrics(pg, '.wg-over .wg-box.wg-full')
        check('Fit can be toggled off inside Open large',
              not mf_off['zfit'] and mf_off['z'] == 1 and mf_off['pressed'] == 'false' and not mf_off['on'] and mf_off['pct'] == '100%', mf_off)
        await pg.locator('.wg-over [data-wga="zfit"]').click()
        await frames(pg, 3)
        mf_on = await box_metrics(pg, '.wg-over .wg-box.wg-full')
        check('Fit can be toggled back on inside Open large',
              mf_on['zfit'] == '1' and mf_on['boxScrollOverflow'] <= 1, mf_on)
        await pg.keyboard.press('Escape')
        await soon(pg, "() => !document.querySelector('.wg-over')")
        await frames(pg, 3)
        m_after_full = await box_metrics(pg)
        check('closing Open large restores prior inline 100% (Fit off)',
              not m_after_full['zfit'] and m_after_full['z'] == 1 and m_after_full['pressed'] == 'false', m_after_full)

        # 1b. Beside from inline 100% auto-enables Fit with no scrollbar, toggles cleanly, and restores inline 100%
        await box.hover()
        await box.locator('[data-wga="side"]').click()
        await soon(pg, "() => !!document.querySelector('.dg-side .wg-box.wg-beside')")
        await frames(pg, 4)
        ms_auto = await box_metrics(pg, '.dg-side .wg-box.wg-beside')
        check('Beside auto-fits tall SVG+controls widget with zero panel scroll',
              ms_auto['zfit'] == '1' and ms_auto['pressed'] == 'true' and ms_auto['on'] and 0.1 <= ms_auto['z'] < 1
              and ms_auto['hostScrollOverflow'] <= 1 and ms_auto['hOverflow'] <= 1, ms_auto)
        await pg.locator('.dg-side [data-wga="zfit"]').click()
        await frames(pg, 3)
        ms_off = await box_metrics(pg, '.dg-side .wg-box.wg-beside')
        check('Fit can be toggled off inside Beside',
              not ms_off['zfit'] and ms_off['z'] == 1 and ms_off['pressed'] == 'false', ms_off)
        await pg.locator('.dg-side [data-wga="zfit"]').click()
        await frames(pg, 3)
        ms_on = await box_metrics(pg, '.dg-side .wg-box.wg-beside')
        check('Fit can be toggled back on inside Beside',
              ms_on['zfit'] == '1' and ms_on['hostScrollOverflow'] <= 1, ms_on)
        await pg.locator('.dg-side [data-dg="x"]').click()
        await soon(pg, "() => !document.querySelector('.dg-side')")
        await frames(pg, 3)
        m_after_side = await box_metrics(pg)
        check('closing Beside restores prior inline 100% (Fit off)',
              not m_after_side['zfit'] and m_after_side['z'] == 1 and m_after_side['pressed'] == 'false', m_after_side)

        # 1c. Inline Fit + drag + live resize + Open large preserves Fit on exit
        await box.hover()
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

        # Open large while Fit is active live-refits to overlay, then Esc restores Fit back in pane
        await pg.set_viewport_size({'width': 1100, 'height': 760})
        await frames(pg, 4)
        await box.locator('[data-wga="full"]').click()
        await soon(pg, "() => !!document.querySelector('.wg-over .wg-box.wg-full')")
        await frames(pg, 4)
        m_full = await box_metrics(pg, '.wg-over .wg-box.wg-full')
        check('Open large while Fit is active fits inside overlay with zero scroll',
              m_full['zfit'] == '1' and m_full['boxH'] <= m_full['hostH'] and m_full['boxScrollOverflow'] <= 1, m_full)
        await pg.keyboard.press('Escape')
        await soon(pg, "() => !document.querySelector('.wg-over')")
        await frames(pg, 4)
        m_back_fit = await box_metrics(pg)
        check('Esc from Open large keeps inline Fit active when it was on before',
              m_back_fit['zfit'] == '1' and m_back_fit['boxH'] <= m_back_fit['hostH'], m_back_fit)

        # Manual zoom (+) exits Fit cleanly and is preserved across Open large
        await box.hover()
        await box.locator('[data-wga="zin"]').click()
        await frames(pg, 2)
        m_man = await box_metrics(pg)
        check('manual zoom exits Fit mode', not m_man['zfit'] and m_man['pressed'] == 'false' and not m_man['on'], m_man)
        z_before = m_man['z']
        await box.locator('[data-wga="full"]').click()
        await soon(pg, "() => !!document.querySelector('.wg-over .wg-box.wg-full')")
        await frames(pg, 3)
        await pg.keyboard.press('Escape')
        await soon(pg, "() => !document.querySelector('.wg-over')")
        await frames(pg, 3)
        m_man_back = await box_metrics(pg)
        check('closing Open large restores prior manual inline zoom',
              not m_man_back['zfit'] and abs(m_man_back['z'] - z_before) < 0.01, (z_before, m_man_back))

        # Toggling Fit on then off resets back to 100%
        await box.locator('[data-wga="zfit"]').click()
        await frames(pg, 2)
        await box.locator('[data-wga="zfit"]').click()
        await frames(pg, 2)
        m_reset = await box_metrics(pg)
        check('clicking Fit again toggles off and resets to 100%',
              not m_reset['zfit'] and m_reset['z'] == 1 and m_reset['pct'] == '100%', m_reset)

        # 2. Pure-HTML tall widget: stays scrollable in Open large & Beside until Fit is clicked
        await ta.click()
        await ta.fill('HTML_ONLY')
        await ta.press('Enter')
        await soon(pg, "() => document.querySelectorAll('.pane[data-tid=\"main\"] .wg-box:not(.wg-wait)').length === 2")
        await widgets_idle(pg)
        hbox = pg.locator('.pane[data-tid="main"] .wg-box').nth(1)
        await hbox.scroll_into_view_if_needed()
        await hbox.hover()

        await hbox.locator('[data-wga="full"]').click()
        await soon(pg, "() => !!document.querySelector('.wg-over .wg-box.wg-full')")
        await frames(pg, 3)
        hf0 = await box_metrics(pg, '.wg-over .wg-box.wg-full')
        check('pure-HTML widget does not auto-fit in Open large (stays scrollable at 100%)',
              not hf0['zfit'] and not hf0['zhtml'] and hf0['pct'] == '100%' and hf0['boxScrollOverflow'] > 20, hf0)
        await pg.locator('.wg-over [data-wga="zfit"]').click()
        await frames(pg, 3)
        hf1 = await box_metrics(pg, '.wg-over .wg-box.wg-full')
        check('clicking Fit on pure-HTML widget inside Open large scales it via CSS zoom',
              hf1['zfit'] == '1' and hf1['zhtml'] == '1' and float(hf1['wfs'] or '1') < 1, hf1)
        await pg.keyboard.press('Escape')
        await soon(pg, "() => !document.querySelector('.wg-over')")
        await frames(pg, 3)
        h_restored = await pg.evaluate("""() => {
          const b = document.querySelectorAll('.pane[data-tid="main"] .wg-box')[1];
          return { zfit: b.dataset.zfit || '', zhtml: b.dataset.zhtml || '', pct: b.querySelector('.wg-zpct')?.textContent?.trim() || '' };
        }""")
        check('exiting Open large restores pure-HTML widget back to inline 100%',
              not h_restored['zfit'] and not h_restored['zhtml'] and h_restored['pct'] == '100%', h_restored)

        await hbox.hover()
        await hbox.locator('[data-wga="side"]').click()
        await soon(pg, "() => !!document.querySelector('.dg-side .wg-box.wg-beside')")
        await frames(pg, 3)
        hs0 = await box_metrics(pg, '.dg-side .wg-box.wg-beside')
        check('pure-HTML widget does not auto-fit in Beside (stays scrollable at 100%)',
              not hs0['zfit'] and not hs0['zhtml'] and hs0['pct'] == '100%', hs0)
        await pg.locator('.dg-side [data-dg="x"]').click()
        await soon(pg, "() => !document.querySelector('.dg-side')")
        await frames(pg, 3)

        hm0 = await pg.evaluate("""() => {
          const b = document.querySelectorAll('.pane[data-tid="main"] .wg-box')[1];
          const h = b.closest('.pb');
          return { boxH: Math.round(b.getBoundingClientRect().height), hostH: Math.round(h.getBoundingClientRect().height) };
        }""")
        await hbox.hover()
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
        check('pure-HTML tall widget fits inline via stage CSS zoom fallback',
              hm0['boxH'] > hm0['hostH'] and hm1['zfit'] == '1' and hm1['zhtml'] == '1' and hm1['wfs'] < 1 and hm1['boxH'] < hm0['boxH'], (hm0, hm1))
        await hbox.locator('[data-wga="zfit"]').click()
        await frames(pg, 2)
        hm2 = await pg.evaluate("""() => {
          const b = document.querySelectorAll('.pane[data-tid="main"] .wg-box')[1];
          return { zfit: b.dataset.zfit || '', zhtml: b.dataset.zhtml || '', pct: b.querySelector('.wg-zpct')?.textContent?.trim() || '' };
        }""")
        check('toggling Fit off on pure-HTML widget clears zhtml and restores 100%',
              not hm2['zfit'] and not hm2['zhtml'] and hm2['pct'] == '100%', hm2)

        # 3. Mobile viewport with sticky section bar (.sec-bar): Fit leaves room below .sec-bar and does not tuck under it
        await pg.set_viewport_size({'width': 390, 'height': 740})
        await frames(pg, 4)
        await ta.click()
        await ta.fill('SEC_SVG')
        await ta.press('Enter')
        await soon(pg, "() => document.querySelectorAll('.pane[data-tid=\"main\"] .wg-box:not(.wg-wait)').length === 3")
        await widgets_idle(pg)
        sbox_sel = '.pane[data-tid="main"] .msg.has-sec .wg-box'
        # Scroll so the top of the widget is tucked behind the sticky .sec-bar before clicking Fit
        await pg.evaluate("""(sel) => {
          const b = document.querySelector(sel), pb = b.closest('.pb');
          const br = b.getBoundingClientRect(), hr = pb.getBoundingClientRect();
          pb.scrollTop += (br.top - hr.top) + 12;
        }""", sbox_sel)
        await frames(pg, 3)
        await pg.locator(f'{sbox_sel} [data-wga="zfit"]').click()
        await settle(pg)
        ms_bar = await box_metrics(pg, sbox_sel)
        check('mobile Fit accounts for sticky .sec-bar height and clears bar bottom',
              ms_bar['barH'] >= 20 and ms_bar['zfit'] == '1'
              and ms_bar['boxH'] <= ms_bar['hostH'] - ms_bar['barH']
              and ms_bar['boxTop'] >= ms_bar['barBot'] - 1
              and ms_bar['boxBot'] <= ms_bar['hostBot'] + 1, ms_bar)

        # 4. Stepped SVG widget: stepping / playing does not rescale SVG or bounce Play/Step buttons
        await pg.set_viewport_size({'width': 1100, 'height': 760})
        await frames(pg, 4)
        await ta.click()
        await ta.fill('STEP_SVG')
        await ta.press('Enter')
        await soon(pg, "() => document.querySelectorAll('.pane[data-tid=\"main\"] .wg-box:not(.wg-wait)').length === 4")
        await widgets_idle(pg)
        stbox = pg.locator('.pane[data-tid="main"] .wg-box').nth(3)
        await stbox.scroll_into_view_if_needed()
        await stbox.hover()

        await stbox.locator('[data-wga="full"]').click()
        await soon(pg, "() => !!document.querySelector('.wg-over .wg-box.wg-full')")
        await frames(pg, 4)
        sf0 = await box_metrics(pg, '.wg-over .wg-box.wg-full')
        await pg.locator('.wg-over [data-wga="next"]').click()
        await widgets_idle(pg)
        await frames(pg, 4)
        sf1 = await box_metrics(pg, '.wg-over .wg-box.wg-full')
        check('stepping to a taller caption in Open large keeps Fit zoom steady and scrollbar-free',
              sf0['zfit'] == '1' and sf1['z'] == sf0['z'] and sf1['boxScrollOverflow'] <= 1, (sf0, sf1))
        await pg.locator('.wg-over [data-wga="next"]').click()
        await widgets_idle(pg)
        await frames(pg, 4)
        sf2 = await box_metrics(pg, '.wg-over .wg-box.wg-full')
        check('stepping back to a shorter caption keeps high-water-mark height (no button bounce)',
              sf2['z'] == sf0['z'] and sf2['stageH'] >= sf1['stageH'] - 1 and sf2['stageMinH'] != '', (sf1, sf2))
        await pg.locator('.wg-over [data-wga="play"]').click()
        await frames(pg, 2)
        sf_play = await box_metrics(pg, '.wg-over .wg-box.wg-full')
        await pg.locator('.wg-over [data-wga="play"]').click()
        await widgets_idle(pg)
        check('Play and Pause buttons share the same width (no toolbar shift/wrap)',
              sf_play['playW'] == sf0['playW'] and sf0['playW'] >= 80, (sf0['playW'], sf_play['playW']))
        await pg.locator('.wg-over [data-wga="reset"]').click()
        await widgets_idle(pg)
        await frames(pg, 3)
        sf_rst = await box_metrics(pg, '.wg-over .wg-box.wg-full')
        check('Reset clears the stepped stage min-height lock', sf_rst['stageMinH'] == '', sf_rst)
        await pg.keyboard.press('Escape')
        await soon(pg, "() => !document.querySelector('.wg-over')")
        await frames(pg, 3)

        # Beside: stepping does not trigger scrollbar -> ResizeObserver refit loop or height bounce
        await stbox.hover()
        await stbox.locator('[data-wga="side"]').click()
        await soon(pg, "() => !!document.querySelector('.dg-side .wg-box.wg-beside')")
        await frames(pg, 4)
        ss0 = await box_metrics(pg, '.dg-side .wg-box.wg-beside')
        await pg.locator('.dg-side [data-wga="next"]').click()
        await widgets_idle(pg)
        await frames(pg, 4)
        ss1 = await box_metrics(pg, '.dg-side .wg-box.wg-beside')
        await pg.locator('.dg-side [data-wga="next"]').click()
        await widgets_idle(pg)
        await frames(pg, 4)
        ss2 = await box_metrics(pg, '.dg-side .wg-box.wg-beside')
        check('stepping in Beside keeps SVG scale steady without scrollbar refit loop or bounce',
              ss0['zfit'] == '1' and ss1['z'] == ss0['z'] and ss2['z'] == ss0['z']
              and ss1['hostScrollOverflow'] <= 1 and ss2['stageH'] >= ss1['stageH'] - 1, (ss0, ss1, ss2))
        await pg.locator('.dg-side [data-dg="x"]').click()
        await soon(pg, "() => !document.querySelector('.dg-side')")
        await frames(pg, 3)

        check('no page errors', not errs, errs[:3])
        await b.close()

    print('\nall passed' if not fails else f'\n{len(fails)} failed: {fails}')
    sys.exit(1 if fails else 0)

asyncio.run(main())
