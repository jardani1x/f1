# Render preview images of car.glb: blender -b --factory-startup -P tools/blender/preview.py -- <root>
import bpy, sys, os, math
ROOT = sys.argv[sys.argv.index('--') + 1]
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=os.path.join(ROOT, 'public/assets/car.glb'))
scn = bpy.context.scene
try: scn.render.engine = 'BLENDER_EEVEE_NEXT'
except Exception: scn.render.engine = 'BLENDER_EEVEE'
scn.render.resolution_x, scn.render.resolution_y = 1280, 720
w = bpy.data.worlds.new('w'); scn.world = w; w.use_nodes = True
w.node_tree.nodes['Background'].inputs[0].default_value = (0.5, 0.55, 0.6, 1); w.node_tree.nodes['Background'].inputs[1].default_value = 1.0
sun = bpy.data.objects.new('sun', bpy.data.lights.new('sun', 'SUN')); scn.collection.objects.link(sun)
sun.data.energy = 4; sun.rotation_euler = (math.radians(50), 0, math.radians(30))
bpy.ops.mesh.primitive_plane_add(size=30); bpy.context.object.data.materials.append(bpy.data.materials.new('g'))
cam = bpy.data.objects.new('cam', bpy.data.cameras.new('cam')); scn.collection.objects.link(cam); scn.camera = cam
cam.data.lens = 40
for name, loc in (('front34', (4.5, -6.0, 2.2)), ('side', (7.5, 0.3, 1.0)), ('rear34', (-4.2, 5.5, 2.5)), ('top', (0.01, 0.0, 9.0))):
    cam.location = loc
    d = -__import__('mathutils').Vector(loc) + __import__('mathutils').Vector((0, 0, 0.4))
    cam.rotation_euler = d.to_track_quat('-Z', 'Y').to_euler()
    scn.render.filepath = os.path.join(ROOT, 'tools/out', f'car_{name}.png')
    bpy.ops.render.render(write_still=True)
print('PREVIEW DONE')
