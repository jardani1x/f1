# Blender asset pipeline (run headless):
#   blender -b --factory-startup -P tools/blender/build_assets.py -- <project_root>
# Reads public/assets/track_data.json and writes:
#   public/assets/track.glb  (road, kerbs, run-off, barriers, fences, banners, grid, gantry, pits, grandstands, terrain)
#   public/assets/car.glb    (original open-wheel car, named parts + 4 wheel nodes)
#   public/assets/props.glb  (tree variants, tyre stack)
# All geometry is authored in three.js coordinates (y up, +z forward) and converted with B().
import bpy, bmesh, json, math, os, sys, random
from mathutils import Vector

ROOT = sys.argv[sys.argv.index('--') + 1] if '--' in sys.argv else os.getcwd()
ASSETS = os.path.join(ROOT, 'public', 'assets')
T = json.load(open(os.path.join(ASSETS, 'track_data.json')))
random.seed(7)

def B(x, y, z):
    return (x, -z, y)

# ---------------------------------------------------------------- utilities
def reset_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)

MATS = {}
def mat(name, color=(0.8, 0.8, 0.8), metallic=0.0, rough=0.5, coat=0.0, coat_rough=0.05,
        emit=None, emit_strength=1.0, alpha=1.0, double=False):
    if name in MATS:
        return MATS[name]
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    bsdf = m.node_tree.nodes.get('Principled BSDF')
    def setin(key, val):
        if key in bsdf.inputs:
            bsdf.inputs[key].default_value = val
    setin('Base Color', (*color, 1.0))
    setin('Metallic', metallic)
    setin('Roughness', rough)
    if coat > 0:
        setin('Coat Weight', coat)
        setin('Coat Roughness', coat_rough)
    if emit:
        setin('Emission Color', (*emit, 1.0))
        setin('Emission Strength', emit_strength)
    if alpha < 1.0:
        setin('Alpha', alpha)
        for attr, val in (('surface_render_method', 'BLENDED'), ('blend_method', 'BLEND')):
            try: setattr(m, attr, val)
            except Exception: pass
    m.use_backface_culling = not double
    MATS[name] = m
    return m

def make_mesh(name, verts, faces, uvs=None, mats=None, face_mats=None, smooth=False, parent=None, loc=(0, 0, 0)):
    me = bpy.data.meshes.new(name)
    me.from_pydata([B(*v) for v in verts], [], faces)
    me.update()
    if uvs is not None:
        uvl = me.uv_layers.new(name='UVMap')
        for poly in me.polygons:
            for li in poly.loop_indices:
                uvl.data[li].uv = uvs[me.loops[li].vertex_index]
    if mats:
        for m in mats: me.materials.append(m)
        if face_mats:
            for i, p in enumerate(me.polygons): p.material_index = face_mats[i]
    for p in me.polygons: p.use_smooth = smooth
    ob = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(ob)
    ob.location = B(*loc)
    if parent: ob.parent = parent
    return ob

def add_subsurf(ob, levels=1):
    mod = ob.modifiers.new('sub', 'SUBSURF'); mod.levels = levels; mod.render_levels = levels
    return ob

def fix_normals(ob):
    bm = bmesh.new(); bm.from_mesh(ob.data)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(ob.data); bm.free()

def loft(name, sections, mat_, smooth=True, cap=True, sub=0):
    """sections: list of rings (lists of (x,y,z)) with equal length -> closed tube surface."""
    verts, faces = [], []
    n = len(sections[0])
    for ring in sections: verts.extend(ring)
    for s in range(len(sections) - 1):
        for i in range(n):
            a = s * n + i; b = s * n + (i + 1) % n; c = (s + 1) * n + (i + 1) % n; d = (s + 1) * n + i
            faces.append((a, d, c, b))
    if cap:
        faces.append(tuple(range(n)))
        last = (len(sections) - 1) * n
        faces.append(tuple(last + i for i in reversed(range(n))))
    ob = make_mesh(name, verts, faces, mats=[mat_], smooth=smooth)
    fix_normals(ob)
    if sub: add_subsurf(ob, sub)
    return ob

def superellipse_ring(cx, cy, z, w, h, n=16, p=2.6):
    ring = []
    for i in range(n):
        a = 2 * math.pi * i / n
        c, s = math.cos(a), math.sin(a)
        ring.append((cx + (w / 2) * math.copysign(abs(c) ** (2 / p), c),
                     cy + (h / 2) * math.copysign(abs(s) ** (2 / p), s), z))
    return ring

def circle_ring(y, r, n, cx=0.0, cz=0.0):
    return [(cx + math.cos(2 * math.pi * k / n) * r, y, cz + math.sin(2 * math.pi * k / n) * r) for k in range(n)]

def box(name, cx, cy, cz, sx, sy, sz, mat_):
    hx, hy, hz = sx / 2, sy / 2, sz / 2
    v = [(cx - hx, cy - hy, cz - hz), (cx + hx, cy - hy, cz - hz), (cx + hx, cy + hy, cz - hz), (cx - hx, cy + hy, cz - hz),
         (cx - hx, cy - hy, cz + hz), (cx + hx, cy - hy, cz + hz), (cx + hx, cy + hy, cz + hz), (cx - hx, cy + hy, cz + hz)]
    f = [(0, 3, 2, 1), (4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)]
    ob = make_mesh(name, v, f, mats=[mat_])
    fix_normals(ob)
    return ob

def tube(name, pts, r, mat_, seg=8):
    rings = []
    for i, p in enumerate(pts):
        p = Vector(p)
        t = (Vector(pts[min(i + 1, len(pts) - 1)]) - Vector(pts[max(i - 1, 0)])).normalized()
        up = Vector((0, 1, 0)) if abs(t.y) < 0.9 else Vector((1, 0, 0))
        n1 = t.cross(up).normalized(); n2 = t.cross(n1).normalized()
        rings.append([tuple(p + (n1 * math.cos(a) + n2 * math.sin(a)) * r) for a in [2 * math.pi * k / seg for k in range(seg)]])
    return loft(name, rings, mat_, smooth=True, cap=True)

def airfoil_plate(name, x0, x1, z_le, chord, y, thick, mat_, twist=0.0, camber=0.0):
    """Spanwise wing element x0..x1, leading edge at z_le, trailing edge rearwards (-z)."""
    N = 8
    def surf(sign):
        pts = []
        rng = range(N + 1) if sign > 0 else range(N, -1, -1)
        for i in rng:
            t = i / N
            zz = z_le - chord * t
            yc = camber * math.sin(math.pi * t) + math.sin(twist) * chord * t
            th = thick * (0.3 + 0.7 * math.sin(math.pi * min(1, t * 1.2 + 0.05)))
            pts.append((zz, y + yc + sign * th / 2))
        return pts
    prof = surf(1) + surf(-1)
    rings = [[(x0, yy, zz) for (zz, yy) in prof], [(x1, yy, zz) for (zz, yy) in prof]]
    return loft(name, rings, mat_, smooth=False, cap=True)

def select_only(objs):
    bpy.ops.object.select_all(action='DESELECT')
    for o in objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]

def export(objs, path):
    select_only(objs)
    bpy.ops.export_scene.gltf(filepath=path, export_format='GLB', use_selection=True,
                              export_apply=True, export_yup=True)
    print('exported', path, len(objs), 'objects')

# ---------------------------------------------------------------- track
def track_point(i, d, y=0.0):
    n = T['count']; i %= n
    return (T['x'][i] + T['tz'][i] * d, y, T['z'][i] - T['tx'][i] * d)

def ribbon(name, d_in_fn, d_out_fn, y_in, y_out, mats, face_mat_fn=None, v_scale=8.0, u_span=1.0, mask_fn=None):
    """Strip along the track between lateral offsets. d_in is the left edge (higher d) for +y winding."""
    n = T['count']
    verts, uvs, faces, fm = [], [], [], []
    idx = {}
    def vid(i, side):
        key = (i, side)
        if key not in idx:
            ii = i % n
            if side == 0:
                verts.append(track_point(ii, d_in_fn(ii), y_in)); uvs.append((0.0, i * T['ds'] / v_scale))
            else:
                verts.append(track_point(ii, d_out_fn(ii), y_out)); uvs.append((u_span, i * T['ds'] / v_scale))
            idx[key] = len(verts) - 1
        return idx[key]
    for i in range(n):
        if mask_fn and not mask_fn(i % n):
            continue
        faces.append((vid(i, 0), vid(i, 1), vid(i + 1, 1), vid(i + 1, 0)))
        fm.append(face_mat_fn(i % n) if face_mat_fn else 0)
    return make_mesh(name, verts, faces, uvs=uvs, mats=mats, face_mats=fm)

def along_block(name, i0, i1, d0, d1, y0, y1, material, step=4):
    """Extruded block following the track between samples i0..i1 and offsets d0..d1."""
    v, f = [], []
    idxs = list(range(i0, i1 + 1, step))
    for i in idxs:
        for (dd, yy) in ((d0, y0), (d0, y1), (d1, y1), (d1, y0)):
            v.append(track_point(i, dd, yy))
    m = len(idxs)
    for s in range(m - 1):
        for k in range(4):
            a = s * 4 + k; b = s * 4 + (k + 1) % 4; c = (s + 1) * 4 + (k + 1) % 4; d = (s + 1) * 4 + k
            f.append((a, d, c, b))
    f.append((0, 1, 2, 3)); L = (m - 1) * 4; f.append((L + 3, L + 2, L + 1, L))
    o = make_mesh(name, v, f, mats=[material]); fix_normals(o); return o

def build_track():
    hw = T['halfWidth']; kw = T['kerbWidth']; n = T['count']
    objs = []
    asphalt = mat('Asphalt', (0.11, 0.11, 0.115), rough=0.82)
    runoff = mat('Runoff', (0.2, 0.2, 0.21), rough=0.9)
    grass = mat('Grass', (0.16, 0.32, 0.09), rough=0.95)
    white = mat('LineWhite', (0.92, 0.92, 0.9), rough=0.6)
    kerb_r = mat('KerbRed', (0.75, 0.05, 0.04), rough=0.55)
    kerb_w = mat('KerbWhite', (0.9, 0.9, 0.88), rough=0.55)
    concrete = mat('Concrete', (0.55, 0.55, 0.53), rough=0.85, double=True)
    armco = mat('Armco', (0.75, 0.77, 0.8), metallic=0.9, rough=0.35, double=True)
    fence = mat('Fence', (0.25, 0.27, 0.3), metallic=0.6, rough=0.5, alpha=0.35, double=True)
    pole = mat('Pole', (0.3, 0.3, 0.32), metallic=0.7, rough=0.4)
    banner = mat('Banner', (1, 1, 1), rough=0.5, double=True)

    objs.append(ribbon('Road', lambda i: hw, lambda i: -hw, 0.0, 0.0, [asphalt], v_scale=hw * 2))
    objs.append(ribbon('LineL', lambda i: hw - 0.05, lambda i: hw - 0.35, 0.012, 0.012, [white]))
    objs.append(ribbon('LineR', lambda i: -hw + 0.35, lambda i: -hw + 0.05, 0.012, 0.012, [white]))
    objs.append(ribbon('KerbL', lambda i: hw + kw, lambda i: hw, 0.06, 0.02, [kerb_r, kerb_w],
                       face_mat_fn=lambda i: (i // 2) % 2, mask_fn=lambda i: T['kerbL'][i] == 1))
    objs.append(ribbon('KerbR', lambda i: -hw, lambda i: -hw - kw, 0.02, 0.06, [kerb_r, kerb_w],
                       face_mat_fn=lambda i: (i // 2) % 2, mask_fn=lambda i: T['kerbR'][i] == 1))
    objs.append(ribbon('VergeL', lambda i: T['wallL'][i] + 0.3, lambda i: hw + (kw if T['kerbL'][i] else 0) - 0.05, -0.01, -0.01,
                       [grass, runoff], face_mat_fn=lambda i: T['runoffL'][i], u_span=2))
    objs.append(ribbon('VergeR', lambda i: -hw - (kw if T['kerbR'][i] else 0) + 0.05, lambda i: -T['wallR'][i] - 0.3, -0.01, -0.01,
                       [grass, runoff], face_mat_fn=lambda i: T['runoffR'][i], u_span=2))

    for side in (1, -1):
        sname = 'L' if side == 1 else 'R'
        wl = (lambda i: T['wallL'][i]) if side == 1 else (lambda i: -T['wallR'][i])
        verts, faces, uvs = [], [], []
        for i in range(n + 1):
            ii = i % n; d = wl(ii)
            for (dd, yy) in ((d, 0.0), (d, 0.9), (d + 0.45 * side, 0.9), (d + 0.45 * side, 0.0)):
                verts.append(track_point(ii, dd, yy)); uvs.append((yy, i * T['ds'] / 4))
        for i in range(n):
            for k in range(3):
                faces.append((i * 4 + k, i * 4 + k + 1, (i + 1) * 4 + k + 1, (i + 1) * 4 + k))
        objs.append(make_mesh('Wall' + sname, verts, faces, uvs=uvs, mats=[concrete]))
        objs.append(ribbon('Armco' + sname, lambda i, wl=wl: wl(i) - 0.02 * side, lambda i, wl=wl: wl(i) - 0.02 * side, 0.9, 1.25, [armco]))
        objs.append(ribbon('Fence' + sname, lambda i, wl=wl: wl(i) + 0.2 * side, lambda i, wl=wl: wl(i) + 0.2 * side, 1.25, 3.8, [fence], v_scale=3))
        pv, pf = [], []
        for i in range(0, n, 5):
            cx, _, cz = track_point(i, wl(i) + 0.2 * side)
            base = len(pv); r = 0.06
            for (ox, oz) in ((-r, -r), (r, -r), (r, r), (-r, r)):
                pv.append((cx + ox, 0.9, cz + oz)); pv.append((cx + ox, 3.9, cz + oz))
            for k in range(4):
                a = base + k * 2; b = base + ((k + 1) % 4) * 2
                pf.append((a, b, b + 1, a + 1))
        po = make_mesh('Poles' + sname, pv, pf, mats=[pole]); fix_normals(po); objs.append(po)

    # sponsor banners on the wall faces along straights (4 fictional brands stacked in the texture atlas)
    bv, bf, buv = [], [], []
    for side in (1, -1):
        i = 0
        while i < n:
            straight = all(abs(T['k'][(i + k) % n]) < 1 / 700 for k in range(7))
            if straight and (i // 7) % 2 == 0:
                brand = random.randint(0, 3)
                base = len(bv)
                for (k, yy) in ((0, 0.08), (0, 0.85), (6, 0.85), (6, 0.08)):
                    ii = (i + k) % n
                    d = (T['wallL'][ii] - 0.03) if side == 1 else (-T['wallR'][ii] + 0.03)
                    bv.append(track_point(ii, d, yy))
                    buv.append(((k / 6.0) if side == 1 else (1 - k / 6.0), (brand + (yy - 0.08) / 0.77) / 4.0))
                bf.append((base, base + 1, base + 2, base + 3))
                i += 7
            else:
                i += 1
    objs.append(make_mesh('Banners', bv, bf, uvs=buv, mats=[banner]))

    # start/finish line + grid boxes
    gv, gf = [], []
    def quad_at(s_a, s_b, d_a, d_b, y=0.013):
        def p(sv, dv):
            fi = sv / T['ds']; i = int(math.floor(fi)); fr = fi - i
            pa = track_point(i, dv, y); pb = track_point(i + 1, dv, y)
            return tuple(pa[k] * (1 - fr) + pb[k] * fr for k in range(3))
        base = len(gv)
        gv.extend([p(s_a, d_a), p(s_a, d_b), p(s_b, d_b), p(s_b, d_a)])
        gf.append((base, base + 1, base + 2, base + 3))
    quad_at(0.0, 1.0, hw, -hw)
    for g in T['grid'][:10]:
        s = g['s']; d = g['d']
        quad_at(s + 2.2, s + 2.5, d + 1.1, d - 1.1)
        quad_at(s - 1.5, s + 2.5, d + 1.1, d + 0.85)
        quad_at(s - 1.5, s + 2.5, d - 0.85, d - 1.1)
    gp = make_mesh('GridPaint', gv, gf, mats=[white]); objs.append(gp)

    objs += build_gantry()
    objs += build_pits_and_stands()
    objs += build_terrain()
    return objs

def build_gantry():
    objs = []
    steel = mat('GantrySteel', (0.12, 0.13, 0.15), metallic=0.8, rough=0.4)
    lens_off = mat('StartLightOff', (0.05, 0.02, 0.02), rough=0.3)
    i = int(8 / T['ds'])
    tx, tz = T['tx'][i], T['tz'][i]
    wl, wr = T['wallL'][i], T['wallR'][i]
    span = wl + wr + 1.0
    c = track_point(i, (wl - wr) / 2)
    nx, nz = tz, -tx
    def local(lat, y, fwd):
        return (c[0] + nx * lat + tx * fwd, y, c[2] + nz * lat + tz * fwd)
    v, f = [], []
    def lbox(lat0, lat1, y0, y1, f0, f1):
        base = len(v)
        for (la, yy, ff) in ((lat0, y0, f0), (lat1, y0, f0), (lat1, y1, f0), (lat0, y1, f0),
                             (lat0, y0, f1), (lat1, y0, f1), (lat1, y1, f1), (lat0, y1, f1)):
            v.append(local(la, yy, ff))
        for q in ((0, 3, 2, 1), (4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)):
            f.append(tuple(base + k for k in q))
    lbox(span / 2 - 0.5, span / 2 + 0.3, 0, 7.6, -0.4, 0.4)
    lbox(-span / 2 - 0.3, -span / 2 + 0.5, 0, 7.6, -0.4, 0.4)
    lbox(-span / 2, span / 2, 6.6, 7.4, -0.35, 0.35)
    lbox(-2.6, 2.6, 5.4, 6.6, -0.25, 0.25)
    g = make_mesh('Gantry', v, f, mats=[steel]); fix_normals(g); objs.append(g)
    for k in range(5):
        lat = -2.0 + k * 1.0
        for row, yy in enumerate((6.3, 5.75)):
            ring = [local(lat + math.cos(2 * math.pi * a / 12) * 0.2, yy + math.sin(2 * math.pi * a / 12) * 0.2, -0.27) for a in range(12)]
            lv = [local(lat, yy, -0.27)] + ring
            lf = [(0, 1 + (a + 1) % 12, 1 + a) for a in range(12)]
            o = make_mesh(f'StartLight_{k}_{row}', lv, lf, mats=[lens_off]); fix_normals(o)
            objs.append(o)
    return objs

def build_pits_and_stands():
    objs = []
    glass = mat('Glass', (0.08, 0.12, 0.16), metallic=0.3, rough=0.08, coat=1.0)
    building = mat('BuildingWhite', (0.85, 0.86, 0.88), rough=0.6)
    garage = mat('GarageDark', (0.03, 0.03, 0.035), rough=0.7)
    roofm = mat('RoofMetal', (0.5, 0.52, 0.55), metallic=0.8, rough=0.35)
    seat_a = mat('SeatsA', (0.08, 0.25, 0.55), rough=0.7)
    seat_b = mat('SeatsB', (0.7, 0.72, 0.75), rough=0.7)
    pitlane = mat('PitLane', (0.16, 0.16, 0.17), rough=0.85)
    crowd = mat('Crowd', (1, 1, 1), rough=0.9, double=True)
    n = T['count']

    i0 = n - 55; i1 = n + 95
    wr = T['wallR'][0]
    objs.append(ribbon('PitLane', lambda i: -wr - 0.4, lambda i: -wr - 13, -0.005, -0.005, [pitlane],
                       mask_fn=lambda i: (i >= n - 55) or (i <= 95)))
    objs.append(along_block('PitWallInner', i0, i1, -wr - 13.0, -wr - 13.6, 0, 1.1, building))
    objs.append(along_block('PitGarages', i0, i1, -wr - 14.5, -wr - 30, 0, 5.0, building))
    objs.append(along_block('PitGarageDoors', i0 + 2, i1 - 2, -wr - 14.45, -wr - 14.55, 0.2, 4.2, garage))
    objs.append(along_block('PitUpper', i0, i1, -wr - 16, -wr - 30, 5.0, 9.5, building))
    objs.append(along_block('PitGlass', i0 + 1, i1 - 1, -wr - 15.9, -wr - 16.1, 5.6, 9.0, glass))
    objs.append(along_block('PitRoof', i0 - 2, i1 + 2, -wr - 13.5, -wr - 31, 9.5, 10.1, roofm))

    wl = T['wallL'][0]
    gi0, gi1 = n - 70, n + 80
    for tier in range(10):
        d0 = wl + 6 + tier * 1.4
        objs.append(along_block(f'StandTier{tier}', gi0, gi1, d0, d0 + 1.4, 0, 0.6 + tier * 0.75, seat_a if tier % 3 else seat_b, step=6))
    cv, cf, cuv = [], [], []
    steps = list(range(gi0, gi1 + 1, 6))
    for tier in range(10):
        d0 = wl + 6 + tier * 1.4 + 0.5
        base = len(cv)
        y = 0.6 + tier * 0.75
        for k, i in enumerate(steps):
            cv.append(track_point(i, d0, y)); cuv.append((k * 0.5, tier / 10))
            cv.append(track_point(i, d0, y + 0.75)); cuv.append((k * 0.5, (tier + 1) / 10))
        for k in range(len(steps) - 1):
            a = base + k * 2
            cf.append((a, a + 2, a + 3, a + 1))
    objs.append(make_mesh('CrowdMain', cv, cf, uvs=cuv, mats=[crowd]))
    objs.append(along_block('StandRoof', gi0, gi1, wl + 5, wl + 22, 9.0, 9.4, roofm, step=6))
    for i in range(gi0, gi1 + 1, 18):
        p = track_point(i, wl + 21)
        objs.append(box(f'StandPillar{i}', p[0], 4.6, p[2], 0.4, 9.2, 0.4, roofm))

    for (sname, s_m) in (('T1', 590), ('Hairpin', 2235), ('Final', 3150)):
        ii = int(s_m / T['ds'])
        w = T['wallR'][ii]
        for tier in range(7):
            d0 = -(w + 5 + tier * 1.4)
            objs.append(along_block(f'Stand{sname}{tier}', ii - 40, ii + 40, d0 - 1.4, d0, 0, 0.6 + tier * 0.7, seat_a if tier % 2 else seat_b, step=4))
    return objs

def noise2(x, z):
    return (math.sin(x * 0.0041 + 1.3) * math.cos(z * 0.0033 + 0.4) * 0.6 +
            math.sin(x * 0.011 + z * 0.007) * 0.25 + math.sin(x * 0.027 - z * 0.031 + 2.0) * 0.12)

def build_terrain():
    objs = []
    ground = mat('Ground', (0.17, 0.3, 0.1), rough=0.95)
    hill = mat('Hills', (0.2, 0.3, 0.14), rough=0.95)
    rock = mat('Mountains', (0.35, 0.37, 0.4), rough=0.9)
    xs = T['x']; zs = T['z']
    cx = (min(xs) + max(xs)) / 2; cz = (min(zs) + max(zs)) / 2
    size = 3400; N = 24
    v, f, uv = [], [], []
    for j in range(N + 1):
        for i in range(N + 1):
            x = cx - size / 2 + size * i / N; z = cz - size / 2 + size * j / N
            v.append((x, -0.03, z)); uv.append((x / 6.0, z / 6.0))
    for j in range(N):
        for i in range(N):
            a = j * (N + 1) + i
            f.append((a, a + N + 1, a + N + 2, a + 1))
    g = make_mesh('Ground', v, f, uvs=uv, mats=[ground])
    if g.data.polygons[0].normal.z < 0:
        for p in g.data.polygons: p.flip()
    objs.append(g)
    for (name, r0, r1, hmax, material, seg_r) in (('Hills', 1150, 1900, 90, hill, 6), ('Mountains', 2100, 3600, 520, rock, 6)):
        A = 160
        v, f = [], []
        for ri in range(seg_r + 1):
            r = r0 + (r1 - r0) * ri / seg_r
            prof = math.sin(math.pi * ri / seg_r) ** 0.8
            for ai in range(A):
                a = 2 * math.pi * ai / A
                x = cx + math.cos(a) * r; z = cz + math.sin(a) * r
                h = hmax * prof * (0.55 + 0.45 * noise2(x * 1.7, z * 1.7)) * (0.7 + 0.3 * math.sin(a * 3 + ri))
                v.append((x, max(-0.5, h), z))
        for ri in range(seg_r):
            for ai in range(A):
                a = ri * A + ai; b = ri * A + (ai + 1) % A
                f.append((a, b, b + A, a + A))
        o = make_mesh(name, v, f, mats=[material], smooth=True)
        fix_normals(o)
        objs.append(o)
    return objs

# ---------------------------------------------------------------- car
def build_car():
    objs = []
    paint = mat('Paint', (0.75, 0.05, 0.05), metallic=0.4, rough=0.32, coat=1.0, coat_rough=0.04)
    accent = mat('Accent', (0.95, 0.95, 0.95), metallic=0.3, rough=0.35, coat=1.0, coat_rough=0.05)
    carbon = mat('Carbon', (0.035, 0.035, 0.04), metallic=0.2, rough=0.38, coat=0.6, coat_rough=0.1)
    carbon_m = mat('CarbonMatte', (0.03, 0.03, 0.032), rough=0.7)
    tyre = mat('Tyre', (0.035, 0.035, 0.035), rough=0.88)
    stripe = mat('TyreStripe', (0.9, 0.1, 0.08), rough=0.6)
    rim = mat('Rim', (0.08, 0.08, 0.09), metallic=0.85, rough=0.3)
    helmet = mat('Helmet', (0.95, 0.85, 0.1), metallic=0.3, rough=0.25, coat=1.0)
    visor = mat('Visor', (0.02, 0.02, 0.03), metallic=0.9, rough=0.05)
    cockpit = mat('Cockpit', (0.02, 0.02, 0.022), rough=0.8)
    intake = mat('Intake', (0.0, 0.0, 0.0), rough=1.0)
    metal = mat('Titanium', (0.5, 0.5, 0.52), metallic=1.0, rough=0.25)
    rlight = mat('RainLight', (0.3, 0.0, 0.0), emit=(1.0, 0.05, 0.02), emit_strength=0.0)

    # monocoque / nose / engine cover loft: z, width, ybot, ytop, superellipse power
    st = [
        (3.02, 0.10, 0.11, 0.19, 2.2), (2.85, 0.18, 0.11, 0.25, 2.3), (2.55, 0.28, 0.12, 0.33, 2.4),
        (2.15, 0.38, 0.14, 0.43, 2.6), (1.75, 0.48, 0.13, 0.53, 2.8), (1.30, 0.62, 0.09, 0.61, 3.0),
        (0.90, 0.74, 0.07, 0.65, 3.2), (0.50, 0.80, 0.07, 0.64, 3.4), (0.10, 0.82, 0.07, 0.63, 3.4),
        (-0.20, 0.80, 0.07, 0.82, 3.0), (-0.45, 0.70, 0.08, 0.96, 2.8), (-0.80, 0.58, 0.08, 0.86, 2.6),
        (-1.20, 0.46, 0.09, 0.70, 2.5), (-1.60, 0.34, 0.12, 0.56, 2.4), (-1.95, 0.26, 0.17, 0.46, 2.3),
        (-2.25, 0.18, 0.24, 0.40, 2.2),
    ]
    rings = [superellipse_ring(0, (yb + yt) / 2, z, w, yt - yb, n=20, p=pw) for (z, w, yb, yt, pw) in st]
    objs.append(loft('Chassis', rings, paint, sub=2))

    # cockpit opening, helmet + visor
    cv = [(0, 0.645, 0.42)] + [(math.cos(2 * math.pi * i / 24) * 0.27, 0.645, 0.42 + math.sin(2 * math.pi * i / 24) * 0.48) for i in range(24)]
    cf = [(0, 1 + (i + 1) % 24, 1 + i) for i in range(24)]
    co = make_mesh('CockpitOpening', cv, cf, mats=[cockpit]); fix_normals(co); objs.append(co)
    hel = []
    for k in range(1, 8):
        ph = -math.pi / 2 + math.pi * k / 8
        rr = 0.14 * math.cos(ph); yy = 0.70 + 0.14 * math.sin(ph)
        hel.append([(math.cos(2 * math.pi * j / 16) * rr, yy, 0.12 + math.sin(2 * math.pi * j / 16) * rr * 1.1) for j in range(16)])
    objs.append(loft('Helmet', hel, helmet, cap=True))
    vv, vf = [], []
    for k in range(5):
        ph = -0.15 + 0.5 * k / 4
        rr = 0.143 * math.cos(ph); yy = 0.70 + 0.143 * math.sin(ph)
        vv.extend([(math.cos(a) * rr, yy, 0.12 + math.sin(a) * rr * 1.1) for a in [math.pi * 0.18 + math.pi * 0.64 * j / 10 for j in range(11)]])
    for k in range(4):
        for j in range(10):
            a = k * 11 + j; vf.append((a, a + 1, a + 12, a + 11))
    vo = make_mesh('Visor', vv, vf, mats=[visor], smooth=True); fix_normals(vo); objs.append(vo)

    ai = superellipse_ring(0, 0.88, -0.22, 0.22, 0.16, n=12, p=2.2)
    objs.append(make_mesh('AirboxIntake', ai, [tuple(range(11, -1, -1))], mats=[intake]))
    fv = [(0, 0.95, -0.45), (0, 0.95, -0.9), (0, 0.62, -1.9), (0, 0.5, -1.9), (0, 0.82, -0.45)]
    fvv = [(x + 0.008, y, z) for (x, y, z) in fv] + [(x - 0.008, y, z) for (x, y, z) in fv]
    ff = [(0, 1, 2, 3, 4), (9, 8, 7, 6, 5), (0, 5, 6, 1), (1, 6, 7, 2), (2, 7, 8, 3), (3, 8, 9, 4), (4, 9, 5, 0)]
    fo = make_mesh('SharkFin', fvv, ff, mats=[paint]); fix_normals(fo); objs.append(fo)

    for sgn, nm in ((1, 'L'), (-1, 'R')):
        sp = [  # z, x-centre, width, ybot, ytop
            (0.78, 0.60, 0.36, 0.18, 0.55), (0.55, 0.64, 0.46, 0.12, 0.60), (0.15, 0.64, 0.48, 0.10, 0.60),
            (-0.35, 0.60, 0.42, 0.10, 0.56), (-0.85, 0.50, 0.32, 0.10, 0.48), (-1.30, 0.38, 0.22, 0.12, 0.38),
            (-1.65, 0.28, 0.12, 0.14, 0.28),
        ]
        rings = [superellipse_ring(sgn * xc, (yb + yt) / 2, z, w, yt - yb, n=16, p=3.2) for (z, xc, w, yb, yt) in sp]
        objs.append(loft('Sidepod' + nm, rings, paint, sub=1))
        inlet = superellipse_ring(sgn * 0.62, 0.40, 0.785, 0.30, 0.22, n=12, p=3.0)
        io = make_mesh('SidepodInlet' + nm, inlet, [tuple(range(12))], mats=[intake]); objs.append(io)
        objs.append(box('Mirror' + nm, sgn * 0.52, 0.70, 0.72, 0.16, 0.07, 0.05, carbon))
        objs.append(tube('MirrorStalk' + nm, [(sgn * 0.30, 0.62, 0.72), (sgn * 0.45, 0.69, 0.72)], 0.012, carbon, seg=6))
        objs.append(box('FloorEdgeWing' + nm, sgn * 0.88, 0.09, -0.2, 0.02, 0.10, 1.9, carbon))

    fl = [(-0.55, 1.25), (-0.88, 0.75), (-0.88, -1.75), (-0.55, -2.2), (0.55, -2.2), (0.88, -1.75), (0.88, 0.75), (0.55, 1.25)]
    fvv = [(x, 0.045, z) for (x, z) in fl] + [(x, 0.07, z) for (x, z) in fl]
    nfl = len(fl)
    ff = [tuple(range(nfl - 1, -1, -1)), tuple(range(nfl, 2 * nfl))] + [(i, (i + 1) % nfl, nfl + (i + 1) % nfl, nfl + i) for i in range(nfl)]
    fo = make_mesh('Floor', fvv, ff, mats=[carbon]); fix_normals(fo); objs.append(fo)
    objs.append(box('Plank', 0, 0.035, -0.3, 0.3, 0.02, 2.6, mat('Plank', (0.45, 0.33, 0.18), rough=0.8)))
    do = make_mesh('Diffuser', [(-0.5, 0.07, -2.2), (0.5, 0.07, -2.2), (0.5, 0.32, -2.62), (-0.5, 0.32, -2.62)], [(0, 1, 2, 3)], mats=[carbon])
    objs.append(do)
    for k, x in enumerate((-0.5, -0.25, 0.0, 0.25, 0.5)):
        objs.append(box(f'DiffuserFence{k}', x, 0.19, -2.42, 0.012, 0.26, 0.42, carbon))

    objs.append(airfoil_plate('FWMain', -0.98, 0.98, 3.30, 0.30, 0.085, 0.03, carbon, camber=0.01))
    objs.append(airfoil_plate('FWFlap1', -0.98, 0.98, 3.05, 0.20, 0.125, 0.018, paint, twist=0.35, camber=0.008))
    objs.append(airfoil_plate('FWFlap2', -0.98, 0.98, 2.90, 0.16, 0.19, 0.014, accent, twist=0.6, camber=0.006))
    for sgn in (1, -1):
        ev = [(sgn * 0.99, 0.05, 3.32), (sgn * 0.99, 0.05, 2.72), (sgn * 0.99, 0.30, 2.74), (sgn * 0.99, 0.20, 3.22)]
        evv = ev + [(x - sgn * 0.012, y, z) for (x, y, z) in ev]
        ef = [(0, 1, 2, 3), (7, 6, 5, 4), (0, 4, 5, 1), (1, 5, 6, 2), (2, 6, 7, 3), (3, 7, 4, 0)]
        eo = make_mesh(f'FWEndplate{"L" if sgn > 0 else "R"}', evv, ef, mats=[paint]); fix_normals(eo); objs.append(eo)
    objs.append(box('NosePylon', 0, 0.12, 2.95, 0.12, 0.06, 0.25, carbon))

    objs.append(airfoil_plate('RWMain', -0.52, 0.52, -2.30, 0.32, 0.86, 0.035, carbon, camber=-0.02))
    flap = airfoil_plate('RWFlap', -0.52, 0.52, 0.0, 0.22, 0.0, 0.02, paint, twist=0.5, camber=-0.01)
    flap.location = B(0, 0.95, -2.56)   # pivot at leading edge: game rotates about X to open DRS
    objs.append(flap)
    for sgn in (1, -1):
        ev = [(sgn * 0.53, 0.40, -2.18), (sgn * 0.53, 0.40, -2.80), (sgn * 0.53, 1.06, -2.82), (sgn * 0.53, 1.06, -2.24)]
        evv = ev + [(x + sgn * 0.014, y, z) for (x, y, z) in ev]
        ef = [(0, 1, 2, 3), (7, 6, 5, 4), (0, 4, 5, 1), (1, 5, 6, 2), (2, 6, 7, 3), (3, 7, 4, 0)]
        eo = make_mesh(f'RWEndplate{"L" if sgn > 0 else "R"}', evv, ef, mats=[paint]); fix_normals(eo); objs.append(eo)
    objs.append(airfoil_plate('BeamWing', -0.45, 0.45, -2.25, 0.22, 0.42, 0.025, carbon, camber=-0.01))
    objs.append(box('RWPylon', 0, 0.62, -2.35, 0.04, 0.5, 0.18, carbon))
    objs.append(box('RainLight', 0, 0.27, -2.42, 0.18, 0.06, 0.04, rlight))
    objs.append(box('Crash', 0, 0.32, -2.32, 0.16, 0.12, 0.25, carbon_m))

    hp = [(math.cos(math.pi * k / 16) * 0.34, 0.86 - 0.02 * math.sin(math.pi * k / 16), 0.22 + math.sin(math.pi * k / 16) * 0.40) for k in range(17)]
    objs.append(tube('HaloHoop', hp, 0.022, carbon))
    objs.append(tube('HaloPillar', [(0, 0.64, 0.95), (0, 0.78, 0.80), (0, 0.85, 0.63)], 0.026, carbon))
    for sgn in (1, -1):
        objs.append(tube(f'HaloLeg{"L" if sgn > 0 else "R"}', [(sgn * 0.34, 0.86, 0.22), (sgn * 0.36, 0.74, 0.10), (sgn * 0.37, 0.63, 0.05)], 0.022, carbon))
    objs.append(box('TCam', 0, 0.995, -0.55, 0.16, 0.05, 0.08, accent))

    for (zA, wx, nm) in ((1.95, 0.80, 'F'), (-1.65, 0.78, 'R')):
        for sgn in (1, -1):
            sd = 'L' if sgn > 0 else 'R'
            hubx = sgn * (wx - 0.17)
            chx = 0.25 if nm == 'F' else 0.22
            for (lvl, yy_c, yy_h) in (('U', 0.46, 0.50), ('L', 0.20, 0.22)):
                objs.append(tube(f'Wish{nm}{sd}{lvl}a', [(sgn * chx, yy_c, zA + 0.25), (hubx, yy_h, zA)], 0.017, carbon, seg=6))
                objs.append(tube(f'Wish{nm}{sd}{lvl}b', [(sgn * chx, yy_c, zA - 0.25), (hubx, yy_h, zA)], 0.017, carbon, seg=6))
            objs.append(tube(f'Push{nm}{sd}', [(sgn * chx, 0.55, zA - 0.05), (hubx, 0.22, zA)], 0.014, metal, seg=6))
            objs.append(tube(f'Track{nm}{sd}', [(sgn * chx, 0.33, zA + 0.1), (hubx, 0.34, zA + 0.1)], 0.012, carbon, seg=6))

    for (name, x, z, w) in (('wheel_FL', 0.80, 1.95, 0.30), ('wheel_FR', -0.80, 1.95, 0.30),
                            ('wheel_RL', 0.78, -1.65, 0.40), ('wheel_RR', -0.78, -1.65, 0.40)):
        objs += build_wheel(name, x, z, w, tyre, stripe, rim)
    return objs

def build_wheel(name, x, z, width, tyre, stripe, rim):
    R, r_in = 0.36, 0.235
    sgn = 1 if x > 0 else -1
    hw = width / 2
    prof = [(hw, r_in), (hw, 0.30), (hw * 0.96, 0.335), (hw * 0.85, 0.355), (hw * 0.6, R), (-hw * 0.6, R),
            (-hw * 0.85, 0.355), (-hw * 0.96, 0.335), (-hw, 0.30), (-hw, r_in)]
    S = 36
    v, f = [], []
    for k in range(S):
        a = 2 * math.pi * k / S
        for (px, pr) in prof:
            v.append((px, math.cos(a) * pr, math.sin(a) * pr))
    P = len(prof)
    for k in range(S):
        for j in range(P - 1):
            a = k * P + j; b = ((k + 1) % S) * P + j
            f.append((a, b, b + 1, a + 1))
    t = make_mesh(name, v, f, mats=[tyre], smooth=True, loc=(x, 0.36, z)); fix_normals(t)
    parts = [t]
    sv, sf = [], []
    ox = sgn * (hw + 0.002)
    for k in range(S):
        a = 2 * math.pi * k / S
        for rr in (0.285, 0.30):
            sv.append((ox, math.cos(a) * rr, math.sin(a) * rr))
    for k in range(S):
        a = k * 2; b = ((k + 1) % S) * 2
        sf.append((a, b, b + 1, a + 1))
    so = make_mesh(name + '_stripe', sv, sf, mats=[stripe], parent=t); fix_normals(so)
    parts.append(so)
    for side in (1, -1):
        rv = [(side * (hw - 0.03), 0, 0)] + [(side * (hw - 0.01), math.cos(2 * math.pi * k / S) * r_in, math.sin(2 * math.pi * k / S) * r_in) for k in range(S)]
        rf = [(0, 1 + (k + 1) % S, 1 + k) for k in range(S)]
        ro = make_mesh(name + ('_rimO' if side == sgn else '_rimI'), rv, rf, mats=[rim], parent=t); fix_normals(ro)
        parts.append(ro)
    return parts

# ---------------------------------------------------------------- props
def build_props():
    objs = []
    bark = mat('Bark', (0.22, 0.15, 0.09), rough=0.95)
    leaf = mat('Leaves', (0.12, 0.28, 0.08), rough=0.9)
    pine = mat('PineLeaves', (0.07, 0.2, 0.08), rough=0.9)
    rubber = mat('TyreWall', (0.04, 0.04, 0.04), rough=0.9)
    objs.append(loft('tree_broad_trunk', [circle_ring(0, 0.35, 8), circle_ring(3.5, 0.22, 8), circle_ring(5.5, 0.15, 8)], bark))
    for bi, (cx, cy, cz, rr) in enumerate(((0, 7, 0, 3.2), (1.6, 6.0, 0.8, 2.4), (-1.5, 6.2, -0.6, 2.5), (0.3, 8.8, -0.4, 2.2))):
        rings = []
        for k in range(1, 5):
            ph = -math.pi / 2 + math.pi * k / 5
            r = rr * math.cos(ph) * (0.9 + 0.2 * random.random())
            rings.append(circle_ring(cy + rr * math.sin(ph), r, 7, cx, cz))
        objs.append(loft(f'tree_broad_leaf{bi}', rings, leaf))
    objs.append(loft('tree_pine_trunk', [circle_ring(0, 0.28, 7), circle_ring(2.0, 0.2, 7), circle_ring(12, 0.08, 7)], bark))
    for i, (y0, r0) in enumerate(((2.5, 3.0), (5.0, 2.4), (7.5, 1.8), (9.8, 1.2))):
        objs.append(loft(f'tree_pine_cone{i}', [circle_ring(y0, r0, 7), circle_ring(y0 + 3.2, 0.05, 7)], pine))
    for k in range(3):
        objs.append(loft(f'tyrestack_{k}', [circle_ring(k * 0.26, 0.3, 12), circle_ring(k * 0.26 + 0.24, 0.3, 12)], rubber))
    return objs

# ---------------------------------------------------------------- main
reset_scene(); MATS.clear()
export(build_track(), os.path.join(ASSETS, 'track.glb'))
reset_scene(); MATS.clear()
export(build_car(), os.path.join(ASSETS, 'car.glb'))
reset_scene(); MATS.clear()
export(build_props(), os.path.join(ASSETS, 'props.glb'))
print('DONE')
