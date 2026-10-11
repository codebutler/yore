#!/usr/bin/env python3
"""Pack simple licensed SVGs as individual Pro draw-command files."""

import base64
from pathlib import Path
import re
import sys
import xml.etree.ElementTree as ET

for filename in sys.argv[1:]:
    file = Path(filename)
    if file.suffix != '.svg':
        raise ValueError(f'Expected SVG: {file}')
    source = file.read_text()
    license_comment = re.search(r'<!--\s*([\s\S]*?)\s*-->', source)
    if not license_comment or 'Licensed Pro artwork' not in license_comment[1]:
        raise ValueError(f'Missing Pro license: {file}')
    root = ET.fromstring(source)
    if root.tag != '{http://www.w3.org/2000/svg}svg':
        raise ValueError(f'Invalid SVG: {file}')
    view_box = root.attrib.get('viewBox')
    if not view_box or len(view_box.split()) != 4:
        raise ValueError(f'Missing SVG viewBox: {file}')
    if root.attrib.get('fill') != 'currentColor':
        raise ValueError(f'Unsupported SVG fill: {file}')
    data = bytearray()
    for child in root:
        if child.tag != '{http://www.w3.org/2000/svg}path' or set(child.attrib) != {'d'}:
            raise ValueError(f'Unsupported SVG command: {file}')
        path = child.attrib['d'].encode()
        if not path or len(path) > 65535:
            raise ValueError(f'Invalid SVG path length: {file}')
        data.extend((1, len(path) >> 8, len(path) & 255))
        data.extend(path)
    if not data:
        raise ValueError(f'Empty SVG: {file}')
    license_text = license_comment[1].strip().replace('.svg', '.picon').replace('\n', '\n# ')
    output = file.with_suffix('.picon')
    output.write_text(
        f'YORE-ICON/1\n# {license_text}\nviewBox: {view_box}\n'
        f'data: {base64.b64encode(data).decode()}\n'
    )
    print(output)
