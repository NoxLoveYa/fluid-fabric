# Makes the model files of the import tests, all of the same model, with Blender 5:
#   blender --background --factory-startup --python make.py
# and then `node meshopt.mjs` for the Meshopt file, which Blender cannot write.
#
# The model has no symmetry, so a file that is read turned or mirrored shows. Blender has Z up: the STL and PLY files keep
# that, as is usual for 3D printing, and the other formats are written with Y up.

import math
from pathlib import Path

import bpy

here = Path(__file__).parent
bpy.ops.wm.read_factory_settings(use_empty=True)


def add(operator, location, **options):
    operator(location=location, **options)
    return bpy.context.object


# A slab, a post near one end of it, a ball on the post and a ring that stands at the other end.
slab = add(bpy.ops.mesh.primitive_cube_add, (0, 0, 0.15), size=1)
slab.scale = (2.4, 1.2, 0.3)
add(bpy.ops.mesh.primitive_cylinder_add, (-0.75, 0.15, 1.0), radius=0.22, depth=1.6, vertices=24)
add(bpy.ops.mesh.primitive_uv_sphere_add, (-0.75, 0.15, 1.95), radius=0.42, segments=24, ring_count=12)
add(bpy.ops.mesh.primitive_torus_add, (0.6, -0.2, 0.68), major_radius=0.45, minor_radius=0.14,
    major_segments=32, minor_segments=12, rotation=(math.pi / 2, 0, 0))

bpy.ops.object.select_all(action='SELECT')
bpy.ops.object.join()


def path(name):
    return str(here / name)


bare = dict(export_normals=False, export_texcoords=False, export_materials='NONE')
bpy.ops.export_scene.gltf(filepath=path('model.glb'), **bare)
bpy.ops.export_scene.gltf(filepath=path('model-draco.glb'), export_draco_mesh_compression_enable=True, **bare)
bpy.ops.export_scene.fbx(filepath=path('model.fbx'), object_types={'MESH'})
bpy.ops.wm.obj_export(filepath=path('model.obj'), export_uv=False, export_normals=False, export_materials=False)
bpy.ops.wm.stl_export(filepath=path('model.stl'))
bpy.ops.wm.ply_export(filepath=path('model.ply'), export_uv=False, export_normals=False, export_colors='NONE',
                      export_triangulated_mesh=True)
