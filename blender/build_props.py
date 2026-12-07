import math
import os
import bpy
import bmesh
from mathutils import Euler

OUT_DIR = "/Users/christopherkeating/Documents/Gemini Project 2/RoboWarMR/public/assets/props"
os.makedirs(OUT_DIR, exist_ok=True)

PART_COLORS = {
    "PropMain": (0.95, 0.95, 0.95, 1.0),
    "PropAccent": (0.76, 0.76, 0.78, 1.0),
    "PropDark": (0.16, 0.17, 0.20, 1.0),
    "PropGlass": (0.14, 0.20, 0.28, 1.0),
    "PropGlow": (1.00, 0.84, 0.42, 1.0),
    "PropHazard": (0.95, 0.74, 0.10, 1.0),
    "PropWood": (0.62, 0.45, 0.26, 1.0),
}


def clear_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def make_vertex_material():
    mat = bpy.data.materials.new(name="PropVertexMat")
    mat.use_nodes = True
    nt = mat.node_tree
    bsdf = nt.nodes.get("Principled BSDF")
    bsdf.inputs["Metallic"].default_value = 0.25
    bsdf.inputs["Roughness"].default_value = 0.65

    vc = nt.nodes.new("ShaderNodeVertexColor")
    vc.layer_name = "Color"
    nt.links.new(vc.outputs["Color"], bsdf.inputs["Base Color"])
    return mat


def make_materials():
    # Return color keys so each sub-part stamps vertex colors directly
    return {k: k for k in PART_COLORS}


def stamp_vertex_color(mesh, color_rgba):
    col_attr = mesh.color_attributes.get("Color")
    if col_attr is None:
        col_attr = mesh.color_attributes.new(name="Color", type="BYTE_COLOR", domain="CORNER")
    r, g, b, a = color_rgba
    for loop_idx in range(len(mesh.loops)):
        col_attr.data[loop_idx].color = (r, g, b, a)


def attach(obj, mat_key=None):
    color_rgba = PART_COLORS.get(mat_key, PART_COLORS["PropMain"])
    stamp_vertex_color(obj.data, color_rgba)
    if obj.type == "MESH":
        for p in obj.data.polygons:
            p.use_smooth = True
    return obj


def add_box(name, size, loc=(0, 0, 0), rot=(0, 0, 0), mat=None, bevel=0.0, taper_top=1.0):
    mesh = bpy.data.meshes.new(name)
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    sx, sy, sz = size
    for v in bm.verts:
        v.co.x *= sx
        v.co.y *= sy
        v.co.z *= sz
        if taper_top != 1.0 and v.co.z > 0:
            v.co.x *= taper_top
            v.co.y *= taper_top
    if bevel > 0.018:
        b = min(bevel, sx * 0.25, sy * 0.25, sz * 0.25)
        bmesh.ops.bevel(bm, geom=list(bm.edges), offset=b, segments=1, affect="EDGES", clamp_overlap=True)
    bm.to_mesh(mesh)
    bm.free()

    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    obj.location = loc
    obj.rotation_euler = Euler(rot, "XYZ")
    return attach(obj, mat)


def add_cyl(name, r1, r2, depth, loc=(0, 0, 0), rot=(0, 0, 0), seg=8, mat=None, bevel=0.0):
    mesh = bpy.data.meshes.new(name)
    bm = bmesh.new()
    bmesh.ops.create_cone(
        bm,
        cap_ends=True,
        cap_tris=False,
        segments=min(seg, 10),
        radius1=r1,
        radius2=r2,
        depth=depth,
    )
    bm.to_mesh(mesh)
    bm.free()

    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    obj.location = loc
    obj.rotation_euler = Euler(rot, "XYZ")
    return attach(obj, mat)


def export_glb(filename):
    out_path = os.path.join(OUT_DIR, filename)
    meshes = [o for o in bpy.context.scene.objects if o.type == "MESH"]
    if len(meshes) > 1:
        bpy.ops.object.select_all(action="DESELECT")
        for o in meshes:
            o.select_set(True)
        bpy.context.view_layer.objects.active = meshes[0]
        bpy.ops.object.join()
    joined = meshes[0]
    joined.name = os.path.splitext(filename)[0]

    # Bake smooth height + upward-normal Ambient Occlusion into vertex Color
    mesh_data = joined.data
    col_attr = mesh_data.color_attributes.get("Color")
    if col_attr is not None and len(mesh_data.vertices) > 0:
        max_z = max((v.co.z for v in mesh_data.vertices), default=1.0)
        if max_z < 0.05:
            max_z = 1.0
        for loop_idx, loop in enumerate(mesh_data.loops):
            vert = mesh_data.vertices[loop.vertex_index]
            h_frac = max(0.0, min(1.0, vert.co.z / max_z))
            up_dot = max(0.0, vert.normal.z)
            ao = max(0.56, min(1.06, 0.64 + 0.28 * h_frac + 0.14 * up_dot))
            r, g, b, a = col_attr.data[loop_idx].color
            col_attr.data[loop_idx].color = (
                min(1.0, r * ao),
                min(1.0, g * ao),
                min(1.0, b * ao),
                a,
            )

    vmat = make_vertex_material()
    joined.data.materials.clear()
    joined.data.materials.append(vmat)

    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.export_scene.gltf(
        filepath=out_path,
        export_format="GLB",
        export_yup=True,
        export_materials="EXPORT",
        use_selection=True,
    )
    print(f"Exported {out_path}")


# ---------------------------------------------------------------------------
# Rust Belt Suburb (4 props)
# ---------------------------------------------------------------------------
def build_suburb_car():
    clear_scene()
    m = make_materials()
    add_box("Chassis", (0.86, 0.50, 0.28), (0, 0, 0.24), mat=m["PropMain"], bevel=0.03, taper_top=0.94)
    add_box("Cabin", (0.48, 0.44, 0.26), (-0.05, 0, 0.50), mat=m["PropMain"], bevel=0.03, taper_top=0.84)
    add_box("Windshield", (0.50, 0.45, 0.16), (-0.05, 0, 0.50), mat=m["PropGlass"], taper_top=0.86)
    add_box("BumperF", (0.06, 0.52, 0.08), (0.44, 0, 0.16), mat=m["PropDark"])
    add_box("BumperR", (0.06, 0.52, 0.08), (-0.44, 0, 0.16), mat=m["PropDark"])
    for wx in (-0.26, 0.26):
        for wy in (-0.25, 0.25):
            add_cyl(f"Wheel_{wx}_{wy}", 0.115, 0.115, 0.08, (wx, wy, 0.115), (math.pi / 2, 0, 0), seg=10, mat=m["PropDark"])
    export_glb("suburb_car.glb")


def build_suburb_dumpster():
    clear_scene()
    m = make_materials()
    add_box("Body", (0.84, 0.64, 0.62), (0, 0, 0.34), mat=m["PropMain"], bevel=0.025, taper_top=1.06)
    add_box("Skid", (0.80, 0.58, 0.06), (0, 0, 0.03), mat=m["PropDark"])
    for x in (-0.26, 0.0, 0.26):
        add_box(f"Rib_{x}", (0.04, 0.68, 0.50), (x, 0, 0.34), mat=m["PropAccent"])
    for side in (-1, 1):
        add_box(f"Lid_{side}", (0.40, 0.68, 0.045), (side * 0.21, 0, 0.68), (0, side * 0.08, 0), mat=m["PropDark"])
    export_glb("suburb_dumpster.glb")


def build_suburb_tires():
    clear_scene()
    m = make_materials()
    add_box("JerseyBase", (0.88, 0.44, 0.42), (0, 0, 0.21), mat=m["PropAccent"], bevel=0.03, taper_top=0.78)
    add_box("HazardStrip", (0.90, 0.38, 0.10), (0, 0, 0.32), mat=m["PropHazard"])
    for tx, tz in ((-0.20, 0.50), (0.20, 0.50), (0.0, 0.63)):
        add_cyl(f"Tire_{tx}_{tz}", 0.18, 0.18, 0.12, (tx, 0, tz), (0, 0, 0), seg=10, mat=m["PropDark"])
    export_glb("suburb_tires.glb")


def build_suburb_fence():
    clear_scene()
    m = make_materials()
    for px in (-0.38, 0.0, 0.38):
        add_box(f"Post_{px}", (0.09, 0.09, 0.76), (px, 0, 0.38), mat=m["PropDark"])
    for pz in (0.20, 0.56):
        add_box(f"Rail_{pz}", (0.88, 0.05, 0.07), (0, 0.03, pz), mat=m["PropWood"])
    for i in range(6):
        px = -0.35 + i * 0.14
        add_box(f"Plank_{i}", (0.115, 0.035, 0.72), (px, -0.02, 0.36), (0, (i % 3 - 1) * 0.02, 0), mat=m["PropWood"])
    export_glb("suburb_fence.glb")


# ---------------------------------------------------------------------------
# Sakura Valley (4 props)
# ---------------------------------------------------------------------------
def build_japan_lantern():
    clear_scene()
    m = make_materials()
    add_cyl("BaseHex", 0.28, 0.24, 0.16, (0, 0, 0.08), seg=6, mat=m["PropMain"])
    add_cyl("Pillar", 0.12, 0.14, 0.30, (0, 0, 0.31), seg=6, mat=m["PropMain"])
    add_box("Shelf", (0.36, 0.36, 0.07), (0, 0, 0.48), mat=m["PropAccent"])
    add_box("Firebox", (0.24, 0.24, 0.18), (0, 0, 0.58), mat=m["PropGlow"])
    add_cyl("PagodaRoof", 0.34, 0.08, 0.18, (0, 0, 0.74), seg=6, mat=m["PropMain"])
    add_cyl("Finial", 0.06, 0.02, 0.08, (0, 0, 0.85), seg=6, mat=m["PropAccent"])
    export_glb("japan_lantern.glb")


def build_japan_sake_barrels():
    clear_scene()
    m = make_materials()
    add_box("Pallet", (0.82, 0.78, 0.08), (0, 0, 0.04), mat=m["PropWood"])
    coords = [(-0.20, -0.17, 0.30), (0.20, -0.17, 0.30), (0.0, 0.18, 0.30), (0.0, -0.02, 0.62)]
    for i, (bx, by, bz) in enumerate(coords):
        add_cyl(f"Barrel_{i}", 0.18, 0.18, 0.42, (bx, by, bz), seg=10, mat=m["PropAccent"])
        for rz in (-0.12, 0.12):
            add_cyl(f"Band_{i}_{rz}", 0.188, 0.188, 0.035, (bx, by, bz + rz), seg=10, mat=m["PropDark"])
    export_glb("japan_sake_barrels.glb")


def build_japan_bamboo_fence():
    clear_scene()
    m = make_materials()
    add_box("StonePlinth", (0.88, 0.42, 0.24), (0, 0, 0.12), mat=m["PropAccent"], bevel=0.025)
    for i in range(7):
        bx = -0.36 + i * 0.12
        add_cyl(f"Bamboo_{i}", 0.048, 0.045, 0.52, (bx, 0, 0.48), seg=6, mat=m["PropWood"])
    for rz in (0.34, 0.62):
        add_box(f"Lashing_{rz}", (0.86, 0.13, 0.045), (0, 0, rz), mat=m["PropDark"])
    export_glb("japan_bamboo_fence.glb")


def build_japan_cart():
    clear_scene()
    m = make_materials()
    add_box("Bed", (0.76, 0.50, 0.08), (-0.02, 0, 0.28), mat=m["PropWood"])
    add_box("SideL", (0.72, 0.04, 0.16), (-0.02, 0.23, 0.38), mat=m["PropWood"])
    add_box("SideR", (0.72, 0.04, 0.16), (-0.02, -0.23, 0.38), mat=m["PropWood"])
    add_box("CargoA", (0.30, 0.30, 0.28), (-0.16, 0.02, 0.46), mat=m["PropAccent"])
    add_box("CargoB", (0.24, 0.26, 0.20), (0.16, -0.02, 0.42), mat=m["PropMain"])
    for wy in (-0.28, 0.28):
        add_cyl(f"Wheel_{wy}", 0.20, 0.20, 0.06, (-0.04, wy, 0.20), (math.pi / 2, 0, 0), seg=10, mat=m["PropDark"])
    export_glb("japan_cart.glb")


# ---------------------------------------------------------------------------
# Deepwater Rig-09 (4 props)
# ---------------------------------------------------------------------------
def build_oilrig_container():
    clear_scene()
    m = make_materials()
    add_box("Container", (0.88, 0.64, 0.74), (0, 0, 0.37), mat=m["PropMain"])
    for x in (-0.30, -0.10, 0.10, 0.30):
        add_box(f"Rib_{x}", (0.045, 0.67, 0.64), (x, 0, 0.37), mat=m["PropAccent"])
    add_box("HazardStripe", (0.89, 0.65, 0.09), (0, 0, 0.68), mat=m["PropHazard"])
    export_glb("oilrig_container.glb")


def build_oilrig_drums():
    clear_scene()
    m = make_materials()
    add_box("Pallet", (0.84, 0.80, 0.07), (0, 0, 0.035), mat=m["PropDark"])
    add_box("PalletBand", (0.85, 0.81, 0.03), (0, 0, 0.055), mat=m["PropHazard"])
    for i, (dx, dy) in enumerate(((-0.20, -0.18), (0.20, -0.16), (-0.02, 0.19))):
        add_cyl(f"Drum_{i}", 0.185, 0.185, 0.64, (dx, dy, 0.39), seg=10, mat=m["PropMain"])
        for rz in (0.24, 0.54):
            add_cyl(f"DrumRib_{i}_{rz}", 0.194, 0.194, 0.03, (dx, dy, rz), seg=10, mat=m["PropDark"])
    export_glb("oilrig_drums.glb")


def build_oilrig_forklift():
    clear_scene()
    m = make_materials()
    add_box("Body", (0.64, 0.50, 0.34), (-0.08, 0, 0.28), mat=m["PropMain"], bevel=0.025)
    add_box("Counterweight", (0.20, 0.48, 0.36), (-0.34, 0, 0.29), mat=m["PropDark"], bevel=0.025)
    add_box("RollCage", (0.40, 0.44, 0.32), (-0.06, 0, 0.58), mat=m["PropDark"])
    add_box("Roof", (0.44, 0.46, 0.045), (-0.06, 0, 0.74), mat=m["PropMain"])
    for fy in (-0.14, 0.14):
        add_box(f"Mast_{fy}", (0.05, 0.05, 0.68), (0.26, fy, 0.38), mat=m["PropDark"])
        add_box(f"Fork_{fy}", (0.34, 0.06, 0.035), (0.43, fy, 0.11), mat=m["PropAccent"])
    for wx in (-0.28, 0.16):
        for wy in (-0.25, 0.25):
            add_cyl(f"Wheel_{wx}_{wy}", 0.11, 0.11, 0.08, (wx, wy, 0.11), (math.pi / 2, 0, 0), seg=10, mat=m["PropDark"])
    export_glb("oilrig_forklift.glb")


def build_oilrig_blastshield():
    clear_scene()
    m = make_materials()
    add_box("BasePlate", (0.90, 0.50, 0.09), (0, 0, 0.045), mat=m["PropDark"])
    add_box("ShieldWall", (0.88, 0.14, 0.68), (0, 0.04, 0.40), (-0.22, 0, 0), mat=m["PropMain"], bevel=0.02)
    add_box("HazardBar", (0.90, 0.16, 0.12), (0, 0.02, 0.62), (-0.22, 0, 0), mat=m["PropHazard"])
    for gx in (-0.30, 0.0, 0.30):
        add_box(f"Gusset_{gx}", (0.07, 0.26, 0.46), (gx, -0.10, 0.28), (0.25, 0, 0), mat=m["PropDark"])
    export_glb("oilrig_blastshield.glb")


if __name__ == "__main__":
    build_suburb_car()
    build_suburb_dumpster()
    build_suburb_tires()
    build_suburb_fence()
    build_japan_lantern()
    build_japan_sake_barrels()
    build_japan_bamboo_fence()
    build_japan_cart()
    build_oilrig_container()
    build_oilrig_drums()
    build_oilrig_forklift()
    build_oilrig_blastshield()
    print("All 12 single-draw-call vertex-colored RoboWarMR prop GLBs generated!")
