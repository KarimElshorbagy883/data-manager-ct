import sys, pathlib
src = pathlib.Path(__file__).parent / 'src'
html = (src/'index.html').read_text()
css = (src/'app.css').read_text()
js = '\n'.join((src/f).read_text() for f in ['tdms.js','sha256.js','chart.js','pdf.js','edit.js','app.js'])
assert '</script' not in js.lower().replace('<\\/script','')
out = html.replace('/*CSS*/', css, 1).replace('/*JS*/', js, 1)
dst = pathlib.Path(sys.argv[1])
dst.parent.mkdir(parents=True, exist_ok=True)
dst.write_text(out)
print(dst, len(out))
