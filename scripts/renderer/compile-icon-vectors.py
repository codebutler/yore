#!/usr/bin/env python3
"""Compile the checked-in SVG subset; reject unimplemented constructs."""
import json
import math
import re
import sys
import xml.etree.ElementTree as ET
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
ALLOWED = {
    'svg': {'width', 'height', 'viewBox', 'fill', 'version', 'id', 'shape-rendering', 'fill-rule', 'stroke', 'stroke-width', 'stroke-linecap', 'stroke-linejoin'},
    'g': {'fill', 'clip-path'},
    'path': {'d', 'fill', 'stroke', 'stroke-width', 'fill-rule', 'clip-rule', 'id'},
    'polygon': {'points', 'fill', 'id'},
    'rect': {'x', 'y', 'width', 'height', 'rx', 'fill', 'stroke', 'stroke-width', 'opacity', 'shape-rendering'},
    'line': {'x1', 'y1', 'x2', 'y2', 'stroke', 'stroke-width', 'stroke-linejoin', 'stroke-linecap'},
    'defs': set(), 'clipPath': {'id'},
}

def number(value):
    result = float(value)
    if not math.isfinite(result): raise ValueError('Non-finite SVG coordinate')
    return result

def tag(node):
    return node.tag.rsplit('}', 1)[-1]

def geometry(node):
    a = node.attrib
    n = lambda key, default='0': number(a.get(key, default))
    kind = tag(node)
    if kind == 'path': return a['d']
    if kind == 'polygon':
        points = [number(v) for v in re.split(r'[\s,]+', a['points'].strip())]
        if len(points) < 6 or len(points) % 2: raise ValueError('Invalid polygon')
        return 'M' + ' '.join(map(str, points)) + 'Z'
    if kind == 'line': return f'M{n("x1")} {n("y1")}L{n("x2")} {n("y2")}'
    if kind == 'rect':
        x, y, w, h = n('x'), n('y'), n('width'), n('height')
        if w < 0 or h < 0: raise ValueError('Negative rectangle')
        rx, ry = min(n('rx'), w / 2), min(n('rx'), h / 2)
        if rx < 0: raise ValueError('Negative radius')
        if not rx or not ry: return f'M{x} {y}h{w}v{h}h{-w}Z'
        return (f'M{x+rx} {y}H{x+w-rx}A{rx} {ry} 0 0 1 {x+w} {y+ry}'
                f'V{y+h-ry}A{rx} {ry} 0 0 1 {x+w-rx} {y+h}'
                f'H{x+rx}A{rx} {ry} 0 0 1 {x} {y+h-ry}'
                f'V{y+ry}A{rx} {ry} 0 0 1 {x+rx} {y}Z')
    raise ValueError(f'Unsupported geometry: {kind}')

def compile_svg(path):
    source = (ROOT / path).read_text()
    if '<!DOCTYPE' in source or '<!ENTITY' in source: raise ValueError('SVG entities are not supported')
    root = ET.fromstring(source)
    for node in root.iter():
        kind = tag(node)
        if kind not in ALLOWED: raise ValueError(f'Unsupported SVG element {kind}: {path}')
        extra = set(node.attrib) - ALLOWED[kind]
        if extra: raise ValueError(f'Unsupported SVG attributes {extra}: {path}')
    view = [number(v) for v in re.split(r'[\s,]+', root.attrib['viewBox'].strip())]
    if len(view) != 4 or min(view[2:]) <= 0: raise ValueError('Invalid viewBox')
    definitions = {}
    for node in root.iter():
        if tag(node) == 'clipPath':
            if len(node) != 1 or tag(node[0]) != 'path': raise ValueError('Unsupported clip geometry')
            definitions[node.attrib['id']] = geometry(node[0])
    shapes = []
    def visit(node, inherited, clips):
        kind = tag(node)
        if kind in ('defs', 'clipPath'): return
        style = dict(inherited)
        for key in ('fill', 'stroke', 'stroke-width', 'fill-rule', 'stroke-linecap', 'stroke-linejoin', 'shape-rendering'):
            if key in node.attrib: style[key] = node.attrib[key]
        if 'clip-path' in node.attrib:
            match = re.fullmatch(r'url\(#([^\)]+)\)', node.attrib['clip-path'])
            if not match or match[1] not in definitions: raise ValueError('Unresolved clip')
            clips = clips + [definitions[match[1]]]
        if kind in ('svg', 'g'):
            for child in node: visit(child, style, clips)
            return
        for field in ('fill', 'stroke'):
            value = style[field]
            if value not in ('none', 'black', 'white', 'currentColor') and not re.fullmatch(r'#[a-fA-F0-9]{3}(?:[a-fA-F0-9]{3})?', value):
                raise ValueError(f'Unsupported SVG color: {value}')
        if style['fill-rule'] not in ('nonzero', 'evenodd'): raise ValueError('Unsupported fill rule')
        if style['stroke-linecap'] not in ('butt', 'round', 'square'): raise ValueError('Unsupported line cap')
        if style['stroke-linejoin'] not in ('miter', 'round', 'bevel'): raise ValueError('Unsupported line join')
        if style.get('shape-rendering', 'auto') not in ('auto', 'crispEdges'): raise ValueError('Unsupported shape rendering')
        opacity = number(node.attrib.get('opacity', '1'))
        if not 0 <= opacity <= 1: raise ValueError('Invalid opacity')
        shapes.append(dict(path=geometry(node), fill=style['fill'], stroke=style['stroke'],
                           strokeWidth=number(style['stroke-width']), fillRule=style['fill-rule'],
                           lineCap=style['stroke-linecap'], lineJoin=style['stroke-linejoin'],
                           opacity=opacity, antialias=style.get('shape-rendering') != 'crispEdges', clips=clips))
    visit(root, {'fill': 'black', 'stroke': 'none', 'stroke-width': '1', 'fill-rule': 'nonzero',
                 'stroke-linecap': 'butt', 'stroke-linejoin': 'miter'}, [])
    return dict(viewBox=view, shapes=shapes)

paths = json.load(sys.stdin)
print(json.dumps({path: compile_svg(path) for path in sorted(set(paths))}, separators=(',', ':')))
