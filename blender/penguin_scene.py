# blender/penguin_scene.py
# Builds the Moon Penguin workshop scene (low-poly penguin mascot behind a
# workbench, night window with a moon, product photo on an easel), animates
# the beak from a loudness curve, cuts between camera shots and renders a PNG
# frame sequence. Driven by studio/penguin.js, which writes the config.
#
#   Blender -b -P blender/penguin_scene.py -- config.json
#
# config.json:
#   product   path to the product photo
#   amp       list of 0..1 loudness values, one per frame at 30fps (sets length)
#   shots     [{"start": frame, "cam": "wide"|"face"|"product"|"side"}], first at 1
#   wave      frame where the closing wave starts (optional)
#   out       folder for the frames (f_0001.png ...)
#   font      font for the wall sign (optional)
#   width, height, samples   render size and quality
#   still     render only this frame (optional, for look checks)
#   blend     save the built scene here (optional)

import bpy, json, math, sys, os

CFG = json.load(open(sys.argv[sys.argv.index('--') + 1]))
PRODUCT, OUT = CFG['product'], CFG['out']
STILL = CFG.get('still')
amp = CFG['amp']
FPS = 30
N = len(amp)

# ---------- reset ----------
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
col = scene.collection


def hexc(h, a=1.0):
    h = h.lstrip('#')
    srgb = [int(h[i:i + 2], 16) / 255 for i in (0, 2, 4)]
    lin = [c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4 for c in srgb]
    return (*lin, a)


MATS = {}


def mat(name, color, rough=0.85, emit=0.0, metal=0.0):
    if name in MATS:
        return MATS[name]
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    p = m.node_tree.nodes['Principled BSDF']
    p.inputs['Base Color'].default_value = hexc(color)
    p.inputs['Roughness'].default_value = rough
    p.inputs['Metallic'].default_value = metal
    if emit:
        p.inputs['Emission Color'].default_value = hexc(color)
        p.inputs['Emission Strength'].default_value = emit
    MATS[name] = m
    return m


def obj_from(op, name, loc, scale=(1, 1, 1), rot=(0, 0, 0), material=None, parent=None, **kw):
    op(location=(0, 0, 0), **kw)
    o = bpy.context.active_object
    o.name = name
    o.scale = scale
    o.rotation_euler = [math.radians(r) for r in rot]
    if material:
        o.data.materials.append(material)
    if parent:
        o.parent = parent
    o.location = loc
    return o


def sphere(name, loc, scale, material, seg=12, rings=8, parent=None, rot=(0, 0, 0)):
    return obj_from(bpy.ops.mesh.primitive_uv_sphere_add, name, loc, scale, rot, material, parent,
                    segments=seg, ring_count=rings, radius=1)


def box(name, loc, size, material, parent=None, rot=(0, 0, 0)):
    return obj_from(bpy.ops.mesh.primitive_cube_add, name, loc, [s / 2 for s in size], rot, material, parent, size=1 * 2)


def cyl(name, loc, r, depth, material, verts=12, rot=(0, 0, 0), parent=None):
    return obj_from(bpy.ops.mesh.primitive_cylinder_add, name, loc, (1, 1, 1), rot, material, parent,
                    vertices=verts, radius=r, depth=depth)


def cone(name, loc, r1, depth, material, rot=(0, 0, 0), parent=None, verts=8):
    return obj_from(bpy.ops.mesh.primitive_cone_add, name, loc, (1, 1, 1), rot, material, parent,
                    vertices=verts, radius1=r1, radius2=0, depth=depth)


def empty(name, loc, parent=None):
    o = bpy.data.objects.new(name, None)
    col.objects.link(o)
    o.parent = parent
    o.location = loc
    return o


# ---------- look (varies per video) ----------
# sky: night | sunset | day | rain;  hat: beanie | beret | none;  neck: scarf | bowtie | none
# glasses: bool;  accent: outfit color;  wall/floor: room colors;  props: parcels | craft | cozy
LOOK = {'sky': 'night', 'wall': '#28304d', 'floor': '#3a3f55', 'hat': 'beanie', 'neck': 'none',
        'glasses': False, 'accent': '#3f8f8a', 'props': 'parcels', 'seed': 1}
LOOK.update(CFG.get('look', {}))
import random
rng = random.Random(LOOK['seed'])

# ---------- palette ----------
NAVY = mat('wall', LOOK['wall'])
FLOOR = mat('floor', LOOK['floor'])
WOOD = mat('wood', '#9c6b45')
WOOD_D = mat('wood_dark', '#6e4a31')
INK = mat('penguin', '#1c2133', rough=0.7)
WHITE = mat('belly', '#f3efe6')
ORANGE = mat('beak', '#f29a2e', rough=0.6)
BLUSH = mat('blush', '#e9a0a8')
EYE = mat('eye', '#0c0c10', rough=0.3)
SHINE = mat('shine', '#ffffff', emit=2.0)
KRAFT = mat('kraft', '#c49a6c')
SKY_COLOR = {'night': '#16204a', 'sunset': '#f08a5d', 'day': '#8cc8f0', 'rain': '#2e3a48'}[LOOK['sky']]
SKY = mat('sky', SKY_COLOR, emit={'night': 0.6, 'sunset': 1.6, 'day': 1.8, 'rain': 0.5}[LOOK['sky']])
MOON = mat('moon', '#fff3c4', emit=6.0)
STAR = mat('star', '#fff8dc', emit=8.0)
FRAME = mat('frame', '#efe6d6')
LAMP = mat('lamp', '#d9b45a', rough=0.4, metal=0.6)
BULB = mat('bulb', '#ffe2a8', emit=12.0)
MUG = mat('mug', '#d96b5a')
TEAL = mat('teal', '#3f8f8a')
ACCENT = mat('accent', LOOK['accent'])
GOLD = mat('gold', '#e8c15a', rough=0.35, metal=0.8)

# ---------- room ----------
box('Floor', (0, 1, -0.05), (12, 10, 0.1), FLOOR)
box('BackWall', (0, 3.2, 2.5), (12, 0.2, 5), NAVY)
box('SideWallL', (-3.6, 0.5, 2.5), (0.2, 6, 5), NAVY)
box('Ceiling', (0, 0.5, 4.2), (12, 7, 0.1), mat('ceil', '#1d2236'))
box('CeilLight', (0, 0.6, 4.12), (1.6, 0.6, 0.06), mat('ceil_light', '#fff6e8', emit=4.0))

# window with night sky + moon
WX, WZ = -0.2, 2.75
box('WinSky', (WX, 3.08, WZ), (2.4, 0.02, 1.5), SKY)
for i, (x, w) in enumerate([(-1.25, 0.1), (1.25, 0.1), (0, 0.06)]):
    box(f'WinV{i}', (WX + x, 3.04, WZ), (w, 0.08, 1.6), FRAME)
for i, (z, h) in enumerate([(-0.78, 0.1), (0.78, 0.1)]):
    box(f'WinH{i}', (WX, 3.04, WZ + z), (2.6, 0.08, h), FRAME)
box('WinSill', (WX, 2.98, WZ - 0.84), (2.8, 0.25, 0.06), FRAME)
if LOOK['sky'] == 'night':
    cyl('Moon', (WX + 0.65, 3.06, WZ + 0.3), 0.26, 0.02, MOON, verts=24, rot=(90, 0, 0))
    cyl('MoonBite', (WX + 0.77, 3.055, WZ + 0.36), 0.24, 0.02, SKY, verts=24, rot=(90, 0, 0))
    for i, (x, z, r) in enumerate([(-0.85, 0.45, .025), (-0.4, 0.15, .018), (-0.75, -0.3, .02), (0.3, 0.55, .016),
                                   (0.95, -0.25, .02), (-0.15, -0.45, .015), (0.55, -0.5, .018)]):
        sphere(f'Star{i}', (WX + x, 3.06, WZ + z), (r, r, r), STAR, seg=6, rings=4)
elif LOOK['sky'] == 'sunset':
    cyl('Sun', (WX + 0.5, 3.06, WZ - 0.55), 0.34, 0.02, mat('sun', '#ffd27a', emit=5.0), verts=24, rot=(90, 0, 0))
    box('SunsetBand', (WX, 3.065, WZ - 0.25), (2.4, 0.01, 0.35), mat('band', '#f6b26b', emit=1.8))
    for i, (x, z, w) in enumerate([(-0.7, 0.4, 0.5), (0.2, 0.5, 0.4), (-0.2, 0.15, 0.35)]):
        sphere(f'Cloud{i}', (WX + x, 3.06, WZ + z), (w, 0.01, 0.07), mat('cloud_s', '#f7c3b5', emit=1.5), seg=10, rings=6)
elif LOOK['sky'] == 'day':
    cyl('Sun', (WX + 0.75, 3.06, WZ + 0.4), 0.18, 0.02, mat('sun', '#fff1a8', emit=6.0), verts=20, rot=(90, 0, 0))
    for i, (x, z, w) in enumerate([(-0.65, 0.35, 0.3), (-0.45, 0.4, 0.22), (0.15, -0.1, 0.32), (0.35, -0.05, 0.2)]):
        sphere(f'Cloud{i}', (WX + x, 3.06, WZ + z), (w, 0.01, w * 0.45), mat('cloud', '#ffffff', emit=2.0), seg=10, rings=6)
else:  # rain
    RAIN = mat('rain', '#b8c7d8', emit=1.2)
    for i in range(38):
        x, z = rng.uniform(-1.15, 1.15), rng.uniform(-0.62, 0.62)
        box(f'Rain{i}', (WX + x, 3.065, WZ + z), (0.008, 0.004, 0.14), RAIN, rot=(0, 12, 0))
    box('Droplets', (WX, 3.06, WZ - 0.7), (2.4, 0.01, 0.05), RAIN)

# wall sign
sign = box('SignBoard', (-2.2, 3.06, 2.85), (1.2, 0.06, 0.5), WOOD_D)
try:
    font = bpy.data.fonts.load(CFG['font']) if CFG.get('font') else None
except Exception:
    font = None
bpy.ops.object.text_add(location=(-2.2, 3.02, 2.85), rotation=(math.radians(90), 0, 0))
t = bpy.context.active_object
t.data.body = 'MOON\nPENGUIN'
t.data.align_x = 'CENTER'
t.data.align_y = 'CENTER'
t.data.size = 0.17
t.data.extrude = 0.005
if font:
    t.data.font = font
t.data.materials.append(mat('sign_text', '#ffe9b0', emit=1.5))

# shelf with boxes on the left wall
box('Shelf', (-2.3, 2.95, 1.9), (1.6, 0.4, 0.06), WOOD)
for i, (x, s) in enumerate([(-2.8, 0.32), (-2.4, 0.26), (-2.05, 0.3), (-1.7, 0.22)]):
    box(f'ShelfBox{i}', (x, 2.95, 1.93 + s / 2), (s, s, s), KRAFT, rot=(0, 0, (i * 13) % 20 - 10))

# plant
cyl('Pot', (2.4, 2.7, 0.25), 0.22, 0.5, MUG, verts=10)
for i in range(5):
    sphere(f'Leaf{i}', (2.4 + math.cos(i * 1.3) * 0.15, 2.7 + math.sin(i * 1.3) * 0.1, 0.75 + i * 0.12),
           (0.16, 0.16, 0.28), TEAL, seg=6, rings=4, rot=(i * 12 - 20, i * 8, i * 40))

# ---------- workbench ----------
BENCH_Z = 0.95
box('BenchTop', (0, 0.2, BENCH_Z), (3.2, 1.1, 0.1), WOOD)
for i, (x, y) in enumerate([(-1.5, -0.25), (1.5, -0.25), (-1.5, 0.65), (1.5, 0.65)]):
    box(f'BenchLeg{i}', (x, y, BENCH_Z / 2), (0.1, 0.1, BENCH_Z), WOOD_D)
box('BenchFront', (0, -0.3, BENCH_Z - 0.2), (3.0, 0.04, 0.3), WOOD_D)

TOP = BENCH_Z + 0.05
if LOOK['props'] == 'parcels':
    # packing station: stacked parcels, a tape roll and a roll of tissue
    for i, (x, y, z, s, r) in enumerate([(-1.15, 0.25, 0, 0.42, 5), (-1.1, 0.25, 0.42, 0.34, -8),
                                         (-0.7, 0.35, 0, 0.3, 12), (-1.35, 0.5, 0, 0.26, -15)]):
        box(f'Parcel{i}', (x, y, TOP + z + s / 2), (s, s * 0.8, s), KRAFT, rot=(0, 0, r))
        box(f'Tape{i}', (x, y, TOP + z + s + 0.002), (s * 1.01, 0.06, 0.006), mat('tape', '#e3d9c4'), rot=(0, 0, r))
    cyl('TapeRoll', (0.15, -0.1, TOP + 0.03), 0.08, 0.06, mat('taperoll', '#d8cbb0'), verts=12)
    cyl('Tissue', (-0.75, -0.1, TOP + 0.06), 0.06, 0.4, ACCENT, verts=10, rot=(0, 90, 15))
elif LOOK['props'] == 'craft':
    # making station: little resin cups, a jar of brushes, a tray of brass charms
    for i, (x, c) in enumerate([(-1.2, '#e57a8a'), (-1.0, '#6fb6c9'), (-0.8, '#f0c75e'), (-1.1, '#8e7cc3')]):
        cyl(f'ResinCup{i}', (x, 0.15 + (i == 3) * 0.2, TOP + 0.06), 0.07, 0.12, mat(f'resin{i}', c, rough=0.2), verts=10)
    cyl('BrushJar', (-1.35, 0.45, TOP + 0.12), 0.09, 0.24, mat('jar', '#cfe3e6', rough=0.15), verts=10)
    for i in range(4):
        box(f'Brush{i}', (-1.35 + (i - 1.5) * 0.03, 0.45, TOP + 0.32), (0.015, 0.015, 0.3), WOOD_D, rot=(0, (i - 1.5) * 8, 0))
    box('Tray', (-0.6, 0.3, TOP + 0.02), (0.4, 0.3, 0.04), WOOD_D)
    for i in range(5):
        sphere(f'Charm{i}', (-0.75 + i * 0.075, 0.3 + (i % 2) * 0.06, TOP + 0.06), (0.025, 0.025, 0.012), GOLD, seg=8, rings=4)
else:  # cozy
    for i, (c, h) in enumerate([('#7d4f50', 0.07), ('#3f6b5e', 0.06), ('#c9a86a', 0.08)]):
        box(f'Book{i}', (-1.1, 0.3, TOP + 0.035 + sum(x[1] for x in [('', 0.07), ('', 0.06), ('', 0.08)][:i])), (0.5, 0.36, h),
            mat(f'book{i}', c), rot=(0, 0, i * 7 - 6))
    cyl('Candle', (-1.0, 0.3, TOP + 0.33), 0.05, 0.14, mat('candle', '#f3ead8'), verts=10)
    sphere('Flame', (-1.0, 0.3, TOP + 0.43), (0.018, 0.018, 0.035), mat('flame', '#ffcf6b', emit=15.0), seg=6, rings=4)
    cyl('BenchPot', (-0.6, 0.4, TOP + 0.09), 0.1, 0.18, MUG, verts=10)
    for i in range(4):
        sphere(f'BenchLeaf{i}', (-0.6 + math.cos(i * 1.6) * 0.07, 0.4 + math.sin(i * 1.6) * 0.05, TOP + 0.24 + i * 0.04),
               (0.07, 0.07, 0.13), TEAL, seg=6, rings=4, rot=(i * 15 - 20, 0, i * 50))

# mug
cyl('Mug', (-0.45, -0.05, BENCH_Z + 0.15), 0.08, 0.2, MUG, verts=10)

# desk lamp (warm)
cyl('LampBase', (1.3, 0.45, BENCH_Z + 0.07), 0.14, 0.04, LAMP, verts=10)
box('LampArm', (1.3, 0.45, BENCH_Z + 0.4), (0.04, 0.04, 0.65), LAMP, rot=(0, -15, 0))
cone('LampShade', (1.18, 0.4, BENCH_Z + 0.72), 0.16, 0.22, LAMP, rot=(0, 140, 20), verts=10)
sphere('LampBulb', (1.12, 0.38, BENCH_Z + 0.66), (0.05, 0.05, 0.05), BULB, seg=8, rings=6)

# ---------- product on an easel ----------
img = bpy.data.images.load(PRODUCT)
aspect = img.size[0] / img.size[1]
PH = 0.62
PW = PH * aspect
EX, EY = 0.62, -0.05
easel = empty('Easel', (EX, EY, BENCH_Z + 0.05))
easel.rotation_euler = (math.radians(-12), 0, math.radians(-14))
box('EaselBack', (0, 0.03, PH / 2 + 0.06), (PW + 0.08, 0.03, PH + 0.08), WOOD_D, parent=easel)
box('EaselLip', (0, -0.04, 0.04), (PW + 0.1, 0.1, 0.04), WOOD_D, parent=easel)
bpy.ops.mesh.primitive_plane_add(size=1)
photo = bpy.context.active_object
photo.name = 'ProductPhoto'
photo.scale = (PW, PH, 1)
photo.rotation_euler = (math.radians(90), 0, 0)
photo.parent = easel
photo.location = (0, 0.01, PH / 2 + 0.06)
pm = bpy.data.materials.new('product')
pm.use_nodes = True
nt = pm.node_tree
tex = nt.nodes.new('ShaderNodeTexImage')
tex.image = img
p = nt.nodes['Principled BSDF']
nt.links.new(tex.outputs['Color'], p.inputs['Base Color'])
nt.links.new(tex.outputs['Color'], p.inputs['Emission Color'])
p.inputs['Emission Strength'].default_value = 0.45
p.inputs['Roughness'].default_value = 0.5
photo.data.materials.append(pm)

# ---------- penguin ----------
PX, PY = -0.25, 0.55
rig = empty('Penguin', (PX, PY, 0))
body = sphere('Body', (0, 0, 1.05), (0.5, 0.42, 0.62), INK, parent=rig, seg=14, rings=9)
sphere('Belly', (0, -0.2, 1.0), (0.38, 0.26, 0.5), WHITE, parent=rig, seg=14, rings=9)
for s in (-1, 1):
    sphere(f'Foot{s}', (0.18 * s, -0.25, 0.45), (0.14, 0.2, 0.06), ORANGE, parent=rig, seg=8, rings=5)

head = empty('Head', (0, 0, 1.6), parent=rig)
sphere('Skull', (0, 0, 0.18), (0.4, 0.37, 0.36), INK, parent=head, seg=14, rings=9)
sphere('Face', (0, -0.2, 0.14), (0.3, 0.2, 0.25), WHITE, parent=head, seg=14, rings=9)
EYES = []
for s in (-1, 1):
    e = sphere(f'Eye{s}', (0.12 * s, -0.37, 0.2), (0.055, 0.03, 0.07), EYE, parent=head, seg=10, rings=6)
    sphere(f'EyeShine{s}', (0.12 * s + 0.018, -0.4, 0.225), (0.016, 0.01, 0.016), SHINE, parent=head, seg=6, rings=4)
    EYES.append(e)
    sphere(f'Blush{s}', (0.21 * s, -0.33, 0.07), (0.06, 0.02, 0.035), BLUSH, parent=head, seg=8, rings=5,
           rot=(0, 0, 25 * s))
# beak: upper fixed, lower hinged
cone('BeakTop', (0, -0.43, 0.09), 0.085, 0.2, ORANGE, rot=(95, 0, 0), parent=head)
jaw = empty('Jaw', (0, -0.36, 0.06), parent=head)
cone('BeakBottom', (0, -0.07, -0.01), 0.065, 0.15, ORANGE, rot=(85, 0, 0), parent=jaw)
# beanie with a little gold moon pin (brand touch)
if LOOK['hat'] == 'beanie':
    cyl('Beanie', (0, 0.02, 0.46), 0.33, 0.2, ACCENT, verts=14, parent=head, rot=(-8, 0, 0))
    sphere('Pompom', (0, 0.04, 0.6), (0.09, 0.09, 0.09), mat('pom', '#f3efe6'), seg=8, rings=6, parent=head)
    cyl('MoonPin', (0.17, -0.27, 0.45), 0.05, 0.02, GOLD, verts=12, parent=head, rot=(80, 0, 20))
elif LOOK['hat'] == 'beret':
    sphere('Beret', (0.05, 0.02, 0.5), (0.36, 0.34, 0.09), ACCENT, seg=14, rings=6, parent=head, rot=(-6, 10, 0))
    cyl('BeretStem', (0.05, 0.02, 0.6), 0.02, 0.06, ACCENT, verts=6, parent=head)
    cyl('MoonPin', (0.2, -0.26, 0.5), 0.045, 0.02, GOLD, verts=12, parent=head, rot=(70, 0, 20))
if LOOK['glasses']:
    RIM = mat('rim', '#2a2320', rough=0.4)
    for s in (-1, 1):
        bpy.ops.mesh.primitive_torus_add(major_radius=0.075, minor_radius=0.012, major_segments=16, minor_segments=6)
        g = bpy.context.active_object
        g.name = f'Lens{s}'
        g.data.materials.append(RIM)
        g.parent = head
        g.rotation_euler = (math.radians(90), 0, 0)
        g.location = (0.12 * s, -0.41, 0.2)
    box('Bridge', (0, -0.42, 0.22), (0.09, 0.015, 0.015), RIM, parent=head)
if LOOK['neck'] == 'scarf':
    bpy.ops.mesh.primitive_torus_add(major_radius=0.36, minor_radius=0.09, major_segments=14, minor_segments=6)
    sc = bpy.context.active_object
    sc.name = 'Scarf'
    sc.data.materials.append(ACCENT)
    sc.parent = rig
    sc.scale = (1, 0.9, 1)
    sc.location = (0, 0, 1.56)
    box('ScarfTail', (0.18, -0.36, 1.35), (0.14, 0.05, 0.36), ACCENT, parent=rig, rot=(8, 0, -8))
elif LOOK['neck'] == 'bowtie':
    for s in (-1, 1):
        cone(f'Bow{s}', (0.07 * s, -0.4, 1.53), 0.07, 0.13, ACCENT, rot=(0, -90 * s, 0), parent=rig, verts=6)
    sphere('BowKnot', (0, -0.41, 1.53), (0.035, 0.03, 0.035), ACCENT, seg=8, rings=5, parent=rig)

FLIP = {}
for s in (-1, 1):
    sh = empty(f'Shoulder{s}', (0.43 * s, -0.02, 1.32), parent=rig)
    sphere(f'Flipper{s}', (0.05 * s, 0, -0.3), (0.09, 0.16, 0.36), INK, parent=sh, seg=8, rings=6, rot=(0, -12 * s, 0))
    sh.rotation_euler = (0, math.radians(-14 * s), 0)
    FLIP[s] = sh

# ---------- animation ----------
scene.render.fps = FPS
scene.frame_start = 1
scene.frame_end = N


def smooth(vals, k=2):
    return [sum(vals[max(0, i - k):i + k + 1]) / len(vals[max(0, i - k):i + k + 1]) for i in range(len(vals))]


open_ = smooth([min(1.0, a * 1.6) for a in amp], 1)
for f, v in enumerate(open_, start=1):
    jaw.rotation_euler = (math.radians(-28 * v), 0, 0)
    jaw.keyframe_insert('rotation_euler', index=0, frame=f)
    # head bobs a little with speech, plus a slow idle sway
    head.rotation_euler = (math.radians(4 * v - 2), math.radians(3 * math.sin(f / 23)), math.radians(4 * math.sin(f / 37)))
    head.keyframe_insert('rotation_euler', frame=f)
    body.scale = (0.5, 0.42, 0.62 * (1 + 0.012 * math.sin(f / 9)))
    body.keyframe_insert('scale', frame=f)

# blinks
for f0 in range(40, N, 95):
    for e in EYES:
        for f, z in ((f0 - 1, 0.07), (f0 + 1, 0.008), (f0 + 3, 0.07)):
            e.scale = (0.055, 0.03, z)
            e.keyframe_insert('scale', frame=f)

# flipper gestures: point at the easel during each product shot, wave at the end.
SHOTS = sorted(CFG['shots'], key=lambda x: x['start'])
ends = [x['start'] - 1 for x in SHOTS[1:]] + [N]
REST_R, REST_L = (0, -14, 0), (0, 14, 0)
right = [(1, REST_R)]
for sh, e in zip(SHOTS, ends):
    if sh['cam'] == 'product':
        f0 = max(2, sh['start'] - 12)
        right += [(f0, REST_R), (f0 + 10, (-40, -75, 20)), (e - 4, (-40, -75, 20)), (min(N, e + 8), REST_R)]
w = CFG.get('wave')
if w and w > right[-1][0] + 4:
    right += [(w, REST_R)]
    for i, f in enumerate(range(w + 8, min(N, w + 48), 8)):
        right.append((f, (0, -120, 0) if i % 2 == 0 else (0, -95, 0)))
    right.append((min(N, right[-1][0] + 12), REST_R))
right.sort(key=lambda k: k[0])
for f, rot in right:
    FLIP[1].rotation_euler = [math.radians(v) for v in rot]
    FLIP[1].keyframe_insert('rotation_euler', frame=f)
# the other flipper does a small "explaining" lift on each face shot
for sh, e in zip(SHOTS, ends):
    if sh['cam'] == 'face' and e - sh['start'] > 30:
        m = sh['start'] + 6
        for f, rot in ((sh['start'], REST_L), (m + 8, (-20, 40, 0)), (m + 26, (-20, 40, 0)), (m + 36, REST_L)):
            FLIP[-1].rotation_euler = [math.radians(v) for v in rot]
            FLIP[-1].keyframe_insert('rotation_euler', frame=f)

# ---------- lights ----------
world = bpy.data.worlds.new('World')
scene.world = world
world.use_nodes = True
# ambient, window light and lamp per time of day
LIGHTING = {
    'night':  dict(world='#2a3358', ws=0.6, win='#8fa8ff', we=120, lamp=60, key=520),
    'sunset': dict(world='#5a3f4a', ws=0.7, win='#ffad73', we=260, lamp=35, key=480),
    'day':    dict(world='#a9c4dc', ws=0.9, win='#fff4df', we=320, lamp=12, key=560),
    'rain':   dict(world='#2c3644', ws=0.55, win='#9fb3c8', we=90, lamp=75, key=460),
}[LOOK['sky']]
world.node_tree.nodes['Background'].inputs['Color'].default_value = hexc(LIGHTING['world'])
world.node_tree.nodes['Background'].inputs['Strength'].default_value = LIGHTING['ws']


def light(name, kind, loc, energy, color, rot=(0, 0, 0), size=None):
    d = bpy.data.lights.new(name, kind)
    d.energy = energy
    d.color = hexc(color)[:3]
    if size and kind == 'AREA':
        d.size = size
    o = bpy.data.objects.new(name, d)
    col.objects.link(o)
    o.location = loc
    o.rotation_euler = [math.radians(r) for r in rot]
    return o

light('Key', 'AREA', (0.6, -2.4, 3.6), LIGHTING['key'], '#fff1de', rot=(40, 0, 8), size=2.5)
light('Ceiling', 'AREA', (0, 0.6, 4.0), 260, '#fff6e8', size=1.6)
light('LampGlow', 'POINT', (1.1, 0.3, BENCH_Z + 0.6), LIGHTING['lamp'], '#ffb86b')
light('WindowFill', 'AREA', (WX, 2.6, WZ), LIGHTING['we'], LIGHTING['win'], rot=(-90, 0, 0), size=2.0)
light('Rim', 'AREA', (-1.8, 2.0, 2.6), 150, '#9db4ff', rot=(-60, -40, 0), size=1.0)

# ---------- cameras (cut between shots with markers) ----------
def camera(name, lens, keys):
    cd = bpy.data.cameras.new(name)
    cd.lens = lens
    cam = bpy.data.objects.new(name, cd)
    col.objects.link(cam)
    tgt = empty(name + '_tgt', (0, 0, 0))
    c = cam.constraints.new('TRACK_TO')
    c.target = tgt
    for f, loc, look in keys:
        cam.location = loc
        cam.keyframe_insert('location', frame=f)
        tgt.location = look
        tgt.keyframe_insert('location', frame=f)
    return cam

prod_world = (EX, EY, BENCH_Z + 0.4)
# each kind of shot: lens, (start position, look-at), (end position, look-at); the camera
# glides from start to end over the shot, so every shot has a slow push.
KINDS = {
    'wide':    (32, ((0.15, -4.9, 2.0), (0.0, 0.6, 1.6)), ((0.12, -4.1, 1.95), (0.0, 0.6, 1.6))),
    'face':    (45, ((-0.15, -3.0, 1.9), (PX, PY, 1.6)), ((-0.2, -2.55, 1.85), (PX, PY, 1.62))),
    'product': (50, ((1.05, -2.2, 1.55), prod_world), ((0.95, -1.75, 1.5), prod_world)),
    'side':    (35, ((-1.7, -3.5, 2.0), (0.15, 0.4, 1.45)), ((-1.4, -3.0, 1.95), (0.15, 0.4, 1.45))),
    'right':   (38, ((2.0, -3.2, 1.9), (-0.1, 0.4, 1.45)), ((1.7, -2.7, 1.85), (-0.1, 0.4, 1.45))),
    'top':     (30, ((0.3, -2.4, 3.6), (0.0, 0.3, 1.1)), ((0.25, -2.0, 3.3), (0.0, 0.3, 1.1))),
}
# small per-video differences in every camera, so the same shot isn't identical twice
def jitter(v, a):
    return tuple(c + rng.uniform(-a, a) for c in v)
KINDS = {k: (lens + rng.choice([-4, 0, 0, 4]), (jitter(l0, 0.15), t0), (jitter(l1, 0.15), t1))
         for k, (lens, (l0, t0), (l1, t1)) in KINDS.items()}
shots = []
for i, (sh, e) in enumerate(zip(SHOTS, ends)):
    lens, (l0, t0), (l1, t1) = KINDS[sh['cam']]
    # long shots move the full distance, short ones only part of it
    k = min(1.0, (e - sh['start']) / 90)
    l1 = tuple(a + (b - a) * k for a, b in zip(l0, l1))
    t1 = tuple(a + (b - a) * k for a, b in zip(t0, t1))
    cam = camera(f"Cam{i:02d}_{sh['cam']}", lens, [(sh['start'], l0, t0), (max(sh['start'] + 1, e), l1, t1)])
    shots.append((sh['start'], cam))
for f, cam in shots:
    m = scene.timeline_markers.new(cam.name, frame=f)
    m.camera = cam
scene.camera = shots[0][1]

# ---------- render settings ----------
r = scene.render
for eng in ('BLENDER_EEVEE', 'BLENDER_EEVEE_NEXT'):
    try:
        r.engine = eng
        break
    except TypeError:
        pass
r.resolution_x, r.resolution_y, r.resolution_percentage = CFG.get('width', 1080), CFG.get('height', 1920), 100
scene.eevee.taa_render_samples = CFG.get('samples', 16)
try:
    scene.view_settings.view_transform = 'AgX'
    scene.view_settings.look = 'AgX - Medium High Contrast'
except TypeError:
    pass
r.image_settings.file_format = 'PNG'
os.makedirs(OUT, exist_ok=True)
if CFG.get('blend'):
    bpy.ops.wm.save_as_mainfile(filepath=CFG['blend'])

if STILL is not None:
    scene.frame_set(STILL)
    for f, cam in shots:
        if f <= STILL:
            scene.camera = cam
    r.filepath = os.path.join(OUT, f'still_{STILL:04d}.png')
    bpy.ops.render.render(write_still=True)
else:
    r.filepath = os.path.join(OUT, 'f_')
    bpy.ops.render.render(animation=True)
