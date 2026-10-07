"""Independent Gerber check: parses every Gerber in a folder with pygerber and renders
each layer to a PNG next to it. Use it on an unzipped export before ordering a board.

    python3 -m venv .venv && .venv/bin/pip install "pygerber[pygments]"
    .venv/bin/python scripts/render_gerbers.py path/to/unzipped-gerbers
"""
import glob
import os
import sys

from pygerber.gerberx3.api.v2 import ColorScheme, GerberFile

folder = sys.argv[1] if len(sys.argv) > 1 else '.'
ok = True
for path in sorted(glob.glob(os.path.join(folder, '*.g*'))):
    name = os.path.basename(path)
    if 'Silk' in name:
        scheme = ColorScheme.SILK
    elif 'Mask' in name:
        scheme = ColorScheme.SOLDER_MASK
    elif 'Cu' in name or 'Paste' in name:
        scheme = ColorScheme.COPPER
    else:
        scheme = ColorScheme.DEBUG_1
    try:
        parsed = GerberFile.from_file(path).parse()
        parsed.render_raster(path + '.png', dpmm=12, color_scheme=scheme)
        info = parsed.get_info()
        print(f'OK   {name:32s} {info.width_mm:7.2f} x {info.height_mm:7.2f} mm')
    except Exception as err:  # report every layer, not just the first failure
        ok = False
        print(f'FAIL {name}: {type(err).__name__}: {err}')
print('All layers parsed.' if ok else 'Some layers failed.')
sys.exit(0 if ok else 1)
