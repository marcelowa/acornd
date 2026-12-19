"""Rebuilds E, G and H from d-console.html, so the console stays one source."""
import pathlib, re

here = pathlib.Path(__file__).parent
d = (here / 'd-console.html').read_text()

def wrap(html, title, extra):
    out = html.replace('<title>D — console, rail with age</title>', f'<title>{title}</title>')
    return out.replace('\t\t</div>\n\t</body>', extra + '\t\t</div>\n\t</body>')

# --- E: keep the existing popover block ---
e_old = (here / 'e-switcher.html').read_text()
start = e_old.index('\t\t\t<div class="pop" ')
end = e_old.index('\t\t</div>\n\t</body>')
pop = e_old[start:end]
e = wrap(d, 'E — workspace switcher', pop).replace('<div class="wsbar">', '<div class="wsbar" style="background: var(--raised);">')
(here / 'e-switcher.html').write_text(e)

# --- H: keep the existing compact sheet ---
h_old = (here / 'h-compact.html').read_text()
start = h_old.index('\t\t\t<div class="sheet">')
end = h_old.index('\t\t</div>\n\t</body>')
sheet = h_old[start:end]
(here / 'h-compact.html').write_text(wrap(d, 'H — compact', sheet))

# --- G: menu, rename first, stop last ---
g = d.replace('<title>D — console, rail with age</title>', '<title>G — session menu</title>')
g = g.replace('<div class="m"><span class="l"><span class="dot run"></span>4m</span><span>$0.19</span></div>',
              '<div class="m"><span class="l"><span class="dot run"></span>4m</span><span class="kebab" style="color: var(--fg-dim)"><i></i><i></i><i></i></span></div>')
g = g.replace('<div class="chip">Inspector</div>',
              '<div class="chip">Inspector</div>\n\t\t\t\t\t\t\t<div class="kebab" style="color: var(--fg-dim); border: 1px solid var(--line); border-radius: 5px; width: 22px; height: 22px"><i></i><i></i><i></i></div>')
menu = '''
			<div class="menu" style="left: 252px; top: 396px">
				<div class="mhead">Budget page: images</div>
				<div class="mitem on"><span>Rename&hellip;</span><span class="k">&#8984;R</span></div>
				<div class="mitem"><span>Compact&hellip;</span><span class="k">41 entries</span></div>
				<div class="mitem" style="color: var(--fg-dim)"><span>Hide</span><span class="k">&#8679;&#8984;H</span></div>
				<div class="msep"></div>
				<div class="mitem"><span class="dot run"></span>Stop run<span class="k">&#8984;.</span></div>
			</div>
'''
(here / 'g-menu.html').write_text(wrap(g, 'G — session menu', menu))
print('composed e, g, h')
