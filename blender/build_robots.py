import math
import os
import bpy
import bmesh
from mathutils import Euler, Vector

OUT_DIR = "/Users/christopherkeating/Documents/Gemini Project 2/RoboWarMR/public/assets/models"
os.makedirs(OUT_DIR, exist_ok=True)


def clear_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def make_materials():
    specs = {
        "TeamArmor": ((0.22, 0.52, 0.88, 1.0), 0.55, 0.38, (0, 0, 0, 1), 0.0),
        "TeamGlow": ((0.30, 0.90, 1.00, 1.0), 0.10, 0.20, (0.20, 0.85, 1.00, 1.0), 3.0),
        "DarkSteel": ((0.16, 0.18, 0.21, 1.0), 0.78, 0.44, (0, 0, 0, 1), 0.0),
        "LightPlate": ((0.76, 0.78, 0.82, 1.0), 0.62, 0.34, (0, 0, 0, 1), 0.0),
        "Hazard": ((0.92, 0.72, 0.10, 1.0), 0.30, 0.55, (0, 0, 0, 1), 0.0),
        "Brass": ((0.80, 0.60, 0.22, 1.0), 0.95, 0.28, (0, 0, 0, 1), 0.0),
        "OpticRed": ((0.95, 0.15, 0.10, 1.0), 0.20, 0.12, (1.00, 0.18, 0.08, 1.0), 2.5),
    }
    mats = {}
    for name, (base, met, rough, em_col, em_str) in specs.items():
        mat = bpy.data.materials.new(name=name)
        mat.use_nodes = True
        bsdf = mat.node_tree.nodes.get("Principled BSDF")
        bsdf.inputs["Base Color"].default_value = base
        bsdf.inputs["Metallic"].default_value = met
        bsdf.inputs["Roughness"].default_value = rough
        if "Emission Color" in bsdf.inputs:
            bsdf.inputs["Emission Color"].default_value = em_col
            bsdf.inputs["Emission Strength"].default_value = em_str
        mats[name] = mat
    return mats


def make_empty(name, location=(0, 0, 0), parent=None):
    obj = bpy.data.objects.new(name, None)
    obj.empty_display_type = "PLAIN_AXES"
    obj.empty_display_size = 0.08
    bpy.context.collection.objects.link(obj)
    obj.location = location
    if parent is not None:
        obj.parent = parent
    return obj


def attach_obj(obj, parent=None, mat=None, smooth=True):
    if parent is not None:
        obj.parent = parent
    if mat is not None:
        if len(obj.data.materials) == 0:
            obj.data.materials.append(mat)
        else:
            obj.data.materials[0] = mat
    if smooth and obj.type == "MESH":
        for poly in obj.data.polygons:
            poly.use_smooth = True
    return obj


def add_box(name, size, loc=(0, 0, 0), rot=(0, 0, 0), parent=None, mat=None, bevel=0.014, taper_top=1.0):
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
    if bevel > 0.015:
        b = min(bevel, sx * 0.25, sy * 0.25, sz * 0.25)
        bmesh.ops.bevel(bm, geom=list(bm.edges), offset=b, segments=1, affect="EDGES", clamp_overlap=True)
    bm.to_mesh(mesh)
    bm.free()

    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    obj.location = loc
    obj.rotation_euler = Euler(rot, "XYZ")
    return attach_obj(obj, parent, mat, smooth=True)


def add_cyl(name, r1, r2, depth, loc=(0, 0, 0), rot=(0, 0, 0), seg=8, parent=None, mat=None, bevel=0.0):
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
    if bevel > 0:
        bmesh.ops.bevel(bm, geom=list(bm.edges), offset=bevel, segments=1, affect="EDGES", clamp_overlap=True)
    bm.to_mesh(mesh)
    bm.free()

    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    obj.location = loc
    obj.rotation_euler = Euler(rot, "XYZ")
    return attach_obj(obj, parent, mat, smooth=True)


def add_sphere(name, r, loc=(0, 0, 0), scale=(1, 1, 1), seg=8, parent=None, mat=None):
    mesh = bpy.data.meshes.new(name)
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=seg, v_segments=max(5, seg // 2), radius=r)
    for v in bm.verts:
        v.co.x *= scale[0]
        v.co.y *= scale[1]
        v.co.z *= scale[2]
    bm.to_mesh(mesh)
    bm.free()

    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    obj.location = loc
    return attach_obj(obj, parent, mat, smooth=True)


def join_children_meshes(parent_obj, mesh_name):
    """Join all direct MESH children under parent_obj into 1 mesh while keeping parent_obj's pivot."""
    if parent_obj is None:
        return
    meshes = [o for o in parent_obj.children if o.type == "MESH"]
    if len(meshes) <= 1:
        return
    bpy.context.view_layer.update()
    bpy.ops.object.select_all(action="DESELECT")
    for m in meshes:
        m.select_set(True)
    bpy.context.view_layer.objects.active = meshes[0]
    bpy.ops.object.join()
    meshes[0].name = mesh_name


def join_robot_rig_parts(names):
    for n in names:
        obj = bpy.data.objects.get(n)
        if obj is not None:
            join_children_meshes(obj, f"{n}_Mesh")


def add_torus(name, major_r, minor_r, loc=(0, 0, 0), rot=(0, 0, 0), parent=None, mat=None):
    bpy.ops.mesh.primitive_torus_add(
        major_segments=12,
        minor_segments=6,
        major_radius=major_r,
        minor_radius=minor_r,
        location=loc,
        rotation=rot,
    )
    obj = bpy.context.active_object
    obj.name = name
    return attach_obj(obj, parent, mat, smooth=True)


def build_biped_leg(prefix, side, hip_y, hip_z, thigh_len, shin_len, leg_w, reverse_knee, mats, parent):
    """Build articulated leg with origin at hip joint (0, side*hip_y, 0) under Hips, foot bottom at world Z=0."""
    leg = make_empty(prefix, (0, side * hip_y, 0), parent)

    # Hip ball joint
    add_sphere(f"{prefix}_HipJoint", leg_w * 0.72, (0, 0, 0), parent=leg, mat=mats["DarkSteel"])

    # Thigh & Knee placement (slight athletic bend)
    knee_x = -0.05 if reverse_knee else 0.05
    knee_z = -thigh_len * 0.92
    thigh_mid_x = knee_x * 0.5
    thigh_mid_z = knee_z * 0.5
    thigh_tilt = math.atan2(knee_x, -knee_z)

    add_box(
        f"{prefix}_Thigh",
        (leg_w * 1.15, leg_w * 1.15, thigh_len),
        loc=(thigh_mid_x, 0, thigh_mid_z),
        rot=(0, -thigh_tilt, 0),
        parent=leg,
        mat=mats["TeamArmor"],
        bevel=0.015,
        taper_top=1.12,
    )
    add_box(
        f"{prefix}_ThighPlate",
        (leg_w * 0.45, leg_w * 1.25, thigh_len * 0.58),
        loc=(thigh_mid_x + leg_w * 0.48, 0, thigh_mid_z),
        rot=(0, -thigh_tilt, 0),
        parent=leg,
        mat=mats["LightPlate"],
        bevel=0.01,
    )
    # Rear hydraulic piston
    add_cyl(
        f"{prefix}_Piston",
        0.014,
        0.014,
        thigh_len * 0.75,
        loc=(thigh_mid_x - leg_w * 0.58, side * leg_w * 0.2, thigh_mid_z),
        rot=(0, -thigh_tilt, 0),
        seg=8,
        parent=leg,
        mat=mats["LightPlate"],
    )

    # Knee drum
    add_cyl(
        f"{prefix}_Knee",
        leg_w * 0.56,
        leg_w * 0.56,
        leg_w * 1.28,
        loc=(knee_x, 0, knee_z),
        rot=(math.pi / 2, 0, 0),
        seg=12,
        parent=leg,
        mat=mats["DarkSteel"],
    )

    # Shin down to ankle at Z = -hip_z + 0.055
    ankle_x = 0.0
    ankle_z = -hip_z + 0.055
    shin_mid_x = (knee_x + ankle_x) * 0.5
    shin_mid_z = (knee_z + ankle_z) * 0.5
    shin_actual = math.hypot(ankle_x - knee_x, ankle_z - knee_z)
    shin_tilt = math.atan2(ankle_x - knee_x, -(ankle_z - knee_z))

    add_box(
        f"{prefix}_Shin",
        (leg_w * 0.95, leg_w * 0.95, shin_actual),
        loc=(shin_mid_x, 0, shin_mid_z),
        rot=(0, -shin_tilt, 0),
        parent=leg,
        mat=mats["DarkSteel"],
        bevel=0.012,
    )
    add_box(
        f"{prefix}_ShinGuard",
        (leg_w * 0.45, leg_w * 1.08, shin_actual * 0.65),
        loc=(shin_mid_x + leg_w * 0.42, 0, shin_mid_z + 0.01),
        rot=(0, -shin_tilt, 0),
        parent=leg,
        mat=mats["TeamArmor"],
        bevel=0.012,
    )

    # Foot resting cleanly at Z = 0 in world (local Z = -hip_z)
    foot_l = leg_w * 2.55
    add_box(
        f"{prefix}_Foot",
        (foot_l, leg_w * 1.55, 0.055),
        loc=(foot_l * 0.16, 0, -hip_z + 0.0275),
        parent=leg,
        mat=mats["DarkSteel"],
        bevel=0.012,
        taper_top=0.88,
    )
    add_box(
        f"{prefix}_ToeArmor",
        (foot_l * 0.42, leg_w * 1.32, 0.036),
        loc=(foot_l * 0.30, 0, -hip_z + 0.052),
        parent=leg,
        mat=mats["TeamArmor"],
        bevel=0.008,
    )
    return leg


def build_arm(prefix, side, shoulder_loc, arm_w, upper_len, fore_len, reach_fwd, reach_in, mats, parent):
    arm = make_empty(prefix, shoulder_loc, parent)
    add_sphere(f"{prefix}_ShoulderJoint", arm_w * 0.85, (0, 0, 0), parent=arm, mat=mats["DarkSteel"])
    add_box(
        f"{prefix}_Pauldron",
        (arm_w * 2.1, arm_w * 1.85, arm_w * 1.05),
        loc=(0, side * arm_w * 0.25, arm_w * 0.65),
        parent=arm,
        mat=mats["TeamArmor"],
        bevel=0.02,
        taper_top=0.82,
    )
    elbow = (0.04, side * -reach_in * 0.3, -upper_len * 0.85)
    add_box(
        f"{prefix}_Upper",
        (arm_w * 0.95, arm_w * 0.95, upper_len),
        loc=(elbow[0] * 0.5, elbow[1] * 0.5, elbow[2] * 0.5),
        rot=(0, -0.22, 0),
        parent=arm,
        mat=mats["DarkSteel"],
        bevel=0.012,
    )
    add_sphere(f"{prefix}_Elbow", arm_w * 0.55, elbow, parent=arm, mat=mats["LightPlate"])
    hand = (elbow[0] + reach_fwd, elbow[1] - side * reach_in, elbow[2] + 0.04)
    add_box(
        f"{prefix}_Forearm",
        (fore_len, arm_w * 1.02, arm_w * 1.02),
        loc=((elbow[0] + hand[0]) * 0.5, (elbow[1] + hand[1]) * 0.5, (elbow[2] + hand[2]) * 0.5),
        rot=(0, -0.15, side * (-0.25 if reach_in > 0 else 0)),
        parent=arm,
        mat=mats["TeamArmor"],
        bevel=0.012,
    )
    add_box(f"{prefix}_Hand", (0.065, 0.065, 0.065), loc=hand, parent=arm, mat=mats["DarkSteel"], bevel=0.01)
    return arm


def build_biped(cls_name, cfg, mats):
    clear_scene()
    mats = make_materials()

    hip_z = cfg["hip_z"]
    hips = make_empty("Hips", (0, 0, hip_z))

    # Pelvis block
    add_box("Pelvis", (0.20, cfg["hip_y"] * 2 + 0.06, 0.12), (0, 0, 0.01), parent=hips, mat=mats["DarkSteel"], bevel=0.02)
    add_cyl("WaistColumn", 0.06, 0.08, 0.10, (0, 0, 0.09), seg=12, parent=hips, mat=mats["LightPlate"])

    # Legs (Note: in Blender Y is left/right, so side +1 = -Z in Three, -1 = +Z in Three)
    build_biped_leg("LegL", 1, cfg["hip_y"], hip_z, cfg["thigh"], cfg["shin"], cfg["leg_w"], cfg["rev_knee"], mats, hips)
    build_biped_leg("LegR", -1, cfg["hip_y"], hip_z, cfg["thigh"], cfg["shin"], cfg["leg_w"], cfg["rev_knee"], mats, hips)

    # Torso
    torso = make_empty("Torso", (0, 0, 0.12), hips)
    tw, td, th = cfg["tw"], cfg["td"], cfg["th"]
    add_box("ChestCore", (td, tw, th), (0, 0, th * 0.5), parent=torso, mat=mats["TeamArmor"], bevel=0.035, taper_top=cfg["chest_taper"])
    add_box("ChestFrontPlate", (td * 0.45, tw * 0.72, th * 0.65), (td * 0.36, 0, th * 0.54), parent=torso, mat=mats["LightPlate"], bevel=0.018)
    add_box("ChestGlowCore", (0.025, tw * 0.42, 0.035), (td * 0.58, 0, th * 0.34), parent=torso, mat=mats["TeamGlow"], bevel=0.005)
    add_box("Backpack", (td * 0.46, tw * 0.72, th * 0.78), (-td * 0.62, 0, th * 0.52), parent=torso, mat=mats["DarkSteel"], bevel=0.025)

    # Head
    head_z = th + 0.03
    head = make_empty("Head", (td * 0.08, 0, head_z), torso)
    hs = cfg["head_scale"]
    add_cyl("Neck", 0.042, 0.052, 0.06, (0, 0, 0.025), seg=10, parent=head, mat=mats["DarkSteel"])
    add_box("Helmet", (0.20 * hs, 0.17 * hs, 0.14 * hs), (0, 0, 0.10 * hs + 0.02), parent=head, mat=mats["TeamArmor"], bevel=0.025, taper_top=0.86)
    add_box("HelmCrest", (0.14 * hs, 0.055 * hs, 0.035 * hs), (-0.01 * hs, 0, 0.17 * hs + 0.02), parent=head, mat=mats["LightPlate"], bevel=0.008)
    add_box("Visor", (0.04, 0.14 * hs, 0.04 * hs), (0.095 * hs, 0, 0.105 * hs + 0.02), parent=head, mat=mats["TeamGlow"], bevel=0.006)

    # Arms (parent directly to Torso meshes before joining so biped has only 5-6 animated nodes)
    sh_z = th * 0.80
    sh_y = tw * 0.5 + 0.055
    build_arm("ArmR", -1, (0, -sh_y, sh_z), cfg["arm_w"], 0.19, 0.21, 0.22, 0.02, mats, torso)
    build_arm("ArmL", 1, (0, sh_y, sh_z), cfg["arm_w"], 0.19, 0.21, 0.24, 0.14, mats, torso)

    # Weapon Pivot on right shoulder/hand side (-Y in Blender -> +Z in Three)
    wp = make_empty("WeaponPivot", (0.10, -(tw * 0.5 + 0.04), sh_z - 0.18), torso)

    # Class-specific silhouette sculpting & weapons
    if cls_name == "scout":
        # Tall comms antenna + compact Pulse SMG
        add_cyl("AntennaMast", 0.006, 0.009, 0.34, (-0.05, 0.06, 0.28), seg=8, parent=head, mat=mats["LightPlate"])
        add_sphere("AntennaTip", 0.016, (-0.05, 0.06, 0.45), parent=head, mat=mats["TeamGlow"])
        add_box("SMG_Body", (0.34, 0.075, 0.10), (0.14, 0, 0), parent=wp, mat=mats["DarkSteel"], bevel=0.012)
        add_cyl("SMG_Barrel", 0.022, 0.022, 0.20, (0.38, 0, 0.01), (0, math.pi / 2, 0), seg=10, parent=wp, mat=mats["LightPlate"])
        add_box("SMG_Mag", (0.055, 0.045, 0.14), (0.10, 0, -0.09), (0, 0.18, 0), parent=wp, mat=mats["DarkSteel"], bevel=0.008)
        add_box("SMG_RailGlow", (0.22, 0.08, 0.018), (0.15, 0, 0.048), parent=wp, mat=mats["TeamGlow"], bevel=0.003)

    elif cls_name == "gunner":
        # Heavy oversized curved pauldrons + chest collar + 6-barrel Rotary Minigun + Hazard ammo box
        for s in (-1, 1):
            add_box(f"HeavyPauldron_{s}", (0.28, 0.22, 0.13), (0, s * (sh_y + 0.04), sh_z + 0.09), parent=torso, mat=mats["LightPlate"], bevel=0.025, taper_top=0.8)
            add_box(f"PauldronTrim_{s}", (0.29, 0.23, 0.025), (0, s * (sh_y + 0.04), sh_z + 0.04), parent=torso, mat=mats["Hazard"], bevel=0.004)
        add_box("BlastCollar", (0.18, 0.30, 0.08), (0.04, 0, th + 0.03), parent=torso, mat=mats["TeamArmor"], bevel=0.015)

        add_cyl("MG_Housing", 0.095, 0.095, 0.28, (0.12, 0, 0), (0, math.pi / 2, 0), seg=16, parent=wp, mat=mats["DarkSteel"])
        add_box("MG_AmmoBox", (0.22, 0.13, 0.18), (0.04, 0.14, -0.04), parent=wp, mat=mats["Hazard"], bevel=0.015)
        for i in range(5):
            add_box(f"MG_Belt_{i}", (0.028, 0.042, 0.024), (0.14 + i * 0.012, 0.06 - i * 0.012, -0.09 + i * 0.018), parent=wp, mat=mats["Brass"], bevel=0.003)
        barrels = make_empty("Barrels", (0.26, 0, 0), wp)
        for i in range(6):
            a = (i / 6.0) * math.pi * 2.0
            add_cyl(f"MG_Brl_{i}", 0.016, 0.016, 0.54, (0.27, math.sin(a) * 0.048, math.cos(a) * 0.048), (0, math.pi / 2, 0), seg=8, parent=barrels, mat=mats["DarkSteel"])
        add_cyl("MG_ClampA", 0.075, 0.075, 0.032, (0.14, 0, 0), (0, math.pi / 2, 0), seg=16, parent=barrels, mat=mats["LightPlate"])
        add_cyl("MG_ClampB", 0.075, 0.075, 0.032, (0.44, 0, 0), (0, math.pi / 2, 0), seg=16, parent=barrels, mat=mats["LightPlate"])

    elif cls_name == "sniper":
        # Recon antenna + glowing red monocle + extra-long glowing-coil Rail Rifle
        add_cyl("ReconAntenna", 0.005, 0.008, 0.32, (-0.05, 0.06, 0.27), seg=8, parent=head, mat=mats["LightPlate"])
        add_cyl("OpticMount", 0.032, 0.036, 0.09, (0.11, -0.055, 0.11), (0, math.pi / 2, 0), seg=12, parent=head, mat=mats["DarkSteel"])
        add_cyl("OpticLens", 0.026, 0.026, 0.02, (0.155, -0.055, 0.11), (0, math.pi / 2, 0), seg=12, parent=head, mat=mats["OpticRed"])

        add_box("Rail_Receiver", (0.42, 0.065, 0.09), (0.10, 0, 0), parent=wp, mat=mats["DarkSteel"], bevel=0.012)
        add_cyl("Rail_Barrel", 0.020, 0.025, 0.78, (0.68, 0, 0.01), (0, math.pi / 2, 0), seg=12, parent=wp, mat=mats["DarkSteel"])
        add_box("Rail_MuzzleBrake", (0.10, 0.055, 0.048), (1.06, 0, 0.01), parent=wp, mat=mats["LightPlate"], bevel=0.008)
        add_box("Rail_GlowCoil", (0.58, 0.022, 0.022), (0.58, 0, 0.038), parent=wp, mat=mats["TeamGlow"], bevel=0.004)
        add_cyl("Rail_Scope", 0.030, 0.030, 0.28, (0.14, 0, 0.092), (0, math.pi / 2, 0), seg=12, parent=wp, mat=mats["DarkSteel"])
        add_cyl("Rail_ScopeLens", 0.028, 0.028, 0.02, (0.285, 0, 0.092), (0, math.pi / 2, 0), seg=12, parent=wp, mat=mats["OpticRed"])

    elif cls_name == "grenadier":
        # Brass grenade bandolier across chest + 6-chamber drum Grenade Launcher
        for i in range(5):
            t = (i - 2) * 0.075
            add_sphere(f"Bandolier_{i}", 0.036, (td * 0.56, t, th * (0.52 + (i - 2) * 0.08)), parent=torso, mat=mats["Brass"], seg=10)
        add_box("GL_Receiver", (0.28, 0.085, 0.11), (0.06, 0, 0), parent=wp, mat=mats["DarkSteel"], bevel=0.014)
        add_cyl("GL_Drum", 0.115, 0.115, 0.14, (0.12, 0, -0.02), (0, math.pi / 2, 0), seg=14, parent=wp, mat=mats["DarkSteel"])
        for i in range(6):
            a = (i / 6.0) * math.pi * 2.0
            add_cyl(f"GL_Shell_{i}", 0.024, 0.024, 0.148, (0.12, math.sin(a) * 0.072, -0.02 + math.cos(a) * 0.072), (0, math.pi / 2, 0), seg=8, parent=wp, mat=mats["Brass"])
        add_cyl("GL_Barrel", 0.052, 0.058, 0.34, (0.37, 0, 0.01), (0, math.pi / 2, 0), seg=14, parent=wp, mat=mats["LightPlate"])
        add_torus("GL_MuzzleHazard", 0.058, 0.014, (0.53, 0, 0.01), (0, math.pi / 2, 0), parent=wp, mat=mats["Hazard"])

    elif cls_name == "rocketeer":
        # Handheld laser target designator + twin shoulder-mounted 4-tube Rocket Pods
        add_box("Designator", (0.20, 0.065, 0.075), (0.10, 0, 0), parent=wp, mat=mats["DarkSteel"], bevel=0.01)
        add_cyl("DesignatorLens", 0.022, 0.022, 0.04, (0.21, 0, 0), (0, math.pi / 2, 0), seg=10, parent=wp, mat=mats["OpticRed"])
        for side in (-1, 1):
            pod_y = side * (tw * 0.5 + 0.04)
            pod_z = th + 0.15
            add_cyl(f"PodPylon_{side}", 0.038, 0.045, 0.14, (-0.04, pod_y, th + 0.04), seg=10, parent=torso, mat=mats["DarkSteel"])
            add_box(f"RocketPod_{side}", (0.52, 0.24, 0.24), (0.04, pod_y, pod_z), parent=torso, mat=mats["TeamArmor"], bevel=0.025)
            add_box(f"PodStripe_{side}", (0.44, 0.248, 0.03), (0.04, pod_y, pod_z + 0.08), parent=torso, mat=mats["Hazard"], bevel=0.004)
            for dz in (-0.055, 0.055):
                for dy in (-0.055, 0.055):
                    add_cyl(f"Tube_{side}_{dy}_{dz}", 0.040, 0.040, 0.04, (0.31, pod_y + dy, pod_z + dz), (0, math.pi / 2, 0), seg=10, parent=torso, mat=mats["DarkSteel"])
                    add_sphere(f"Warhead_{side}_{dy}_{dz}", 0.026, (0.30, pod_y + dy, pod_z + dz), parent=torso, mat=mats["OpticRed"], seg=8)

    # Reparent static ArmL / ArmR meshes directly into Torso so each biped has minimal draw calls
    bpy.context.view_layer.update()
    for arm_name in ("ArmL", "ArmR"):
        arm_obj = bpy.data.objects.get(arm_name)
        if arm_obj is not None:
            for child in list(arm_obj.children):
                mw = child.matrix_world.copy()
                child.parent = torso
                child.matrix_world = mw
            bpy.data.objects.remove(arm_obj, do_unlink=True)
    join_robot_rig_parts(["Hips", "LegL", "LegR", "Torso", "Head", "WeaponPivot", "Barrels"])
    out_path = os.path.join(OUT_DIR, f"{cls_name}.glb")
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.export_scene.gltf(
        filepath=out_path,
        export_format="GLB",
        export_yup=True,
        export_materials="EXPORT",
        use_selection=True,
    )
    print(f"Exported {out_path}")


def build_robohound():
    clear_scene()
    mats = make_materials()

    hips = make_empty("Hips", (0, 0, 0.45))
    torso = make_empty("Torso", (0, 0, 0), hips)

    # Armored quadrupedal chassis
    add_box("HoundSpine", (0.76, 0.32, 0.21), (0.02, 0, 0.04), parent=torso, mat=mats["TeamArmor"], bevel=0.03, taper_top=0.92)
    add_box("HoundUnder", (0.64, 0.26, 0.13), (-0.02, 0, -0.07), parent=torso, mat=mats["DarkSteel"], bevel=0.02)
    add_box("HoundTopDeck", (0.34, 0.24, 0.05), (0.22, 0, 0.155), parent=torso, mat=mats["LightPlate"], bevel=0.015)
    for s in (-1, 1):
        add_box(f"SaddlePod_{s}", (0.24, 0.07, 0.12), (-0.02, s * 0.19, 0.02), parent=torso, mat=mats["DarkSteel"], bevel=0.015)
        add_box(f"Stripe_{s}", (0.50, 0.016, 0.024), (0.04, s * 0.165, 0.10), parent=torso, mat=mats["TeamGlow"], bevel=0.003)

    # Head
    head = make_empty("Head", (0.41, 0, 0.04), torso)
    add_box("HoundSkull", (0.28, 0.26, 0.15), (0.08, 0, 0.01), parent=head, mat=mats["TeamArmor"], bevel=0.025, taper_top=0.86)
    add_cyl("NoseCam", 0.044, 0.044, 0.06, (0.22, 0, -0.005), (0, math.pi / 2, 0), seg=12, parent=head, mat=mats["DarkSteel"])
    add_cyl("NoseLens", 0.032, 0.032, 0.065, (0.225, 0, -0.005), (0, math.pi / 2, 0), seg=12, parent=head, mat=mats["TeamGlow"])
    for s in (-1, 1):
        add_box(f"Eye_{s}", (0.03, 0.07, 0.026), (0.215, s * 0.075, 0.025), parent=head, mat=mats["TeamGlow"], bevel=0.004)
        add_cyl(f"ChinGun_{s}", 0.014, 0.014, 0.24, (0.25, s * 0.055, -0.065), (0, math.pi / 2, 0), seg=8, parent=head, mat=mats["DarkSteel"])

    # Dorsal dual-autocannon turret + missile pod
    wp = make_empty("WeaponPivot", (-0.08, 0, 0.19), torso)
    add_cyl("TurretRing", 0.12, 0.14, 0.06, (0, 0, 0.01), seg=14, parent=wp, mat=mats["DarkSteel"])
    add_box("TurretBody", (0.28, 0.22, 0.13), (0, 0, 0.09), parent=wp, mat=mats["TeamArmor"], bevel=0.02)
    for s in (-1, 1):
        add_cyl(f"DorsalGun_{s}", 0.020, 0.020, 0.36, (0.28, s * 0.045, 0.095), (0, math.pi / 2, 0), seg=10, parent=wp, mat=mats["DarkSteel"])
    add_box("MissilePod", (0.16, 0.10, 0.11), (-0.01, -0.155, 0.095), parent=wp, mat=mats["DarkSteel"], bevel=0.015)
    for dy in (-0.025, 0.025):
        for dz in (-0.025, 0.025):
            add_sphere(f"PodTip_{dy}_{dz}", 0.016, (0.068, -0.155 + dy, 0.095 + dz), parent=wp, mat=mats["OpticRed"], seg=8)

    # 4 Quadruped legs resting on Z = 0
    for name, fx, fy in [("LegFL", 0.25, 0.19), ("LegFR", 0.25, -0.19), ("LegBL", -0.25, 0.19), ("LegBR", -0.25, -0.19)]:
        leg = make_empty(name, (fx, fy, -0.02), hips)
        add_cyl(f"{name}_Drum", 0.070, 0.070, 0.09, (0, 0, 0), (math.pi / 2, 0, 0), seg=12, parent=leg, mat=mats["DarkSteel"])
        add_box(f"{name}_Thigh", (0.10, 0.085, 0.23), (-0.02, 0, -0.11), (0, -0.2, 0), parent=leg, mat=mats["TeamArmor"], bevel=0.015)
        add_cyl(f"{name}_Knee", 0.045, 0.045, 0.095, (-0.04, 0, -0.22), (math.pi / 2, 0, 0), seg=10, parent=leg, mat=mats["Hazard"])
        add_box(f"{name}_Shin", (0.075, 0.072, 0.22), (0.0, 0, -0.32), (0, 0.22, 0), parent=leg, mat=mats["DarkSteel"], bevel=0.012)
        add_box(f"{name}_Paw", (0.15, 0.105, 0.045), (0.04, 0, -0.408), parent=leg, mat=mats["DarkSteel"], bevel=0.01)

    join_robot_rig_parts(["Hips", "Torso", "Head", "WeaponPivot", "LegFL", "LegFR", "LegBL", "LegBR"])
    out_path = os.path.join(OUT_DIR, "robohound.glb")
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.export_scene.gltf(
        filepath=out_path,
        export_format="GLB",
        export_yup=True,
        export_materials="EXPORT",
        use_selection=True,
    )
    print(f"Exported {out_path}")


def build_electrobot():
    clear_scene()
    mats = make_materials()

    base = make_empty("Base", (0, 0, 0))
    add_cyl("OctBase", 0.36, 0.44, 0.22, (0, 0, 0.18), seg=8, parent=base, mat=mats["TeamArmor"])
    add_cyl("DeckRing", 0.31, 0.36, 0.08, (0, 0, 0.32), seg=16, parent=base, mat=mats["DarkSteel"])

    # 4 splayed stabilizer legs
    for i in range(4):
        a = (i / 4.0) * math.pi * 2.0 + math.pi / 4.0
        leg = make_empty(f"StabLeg_{i}", (0, 0, 0), base)
        leg.rotation_euler = Euler((0, 0, a), "XYZ")
        add_box(f"StabUpper_{i}", (0.18, 0.15, 0.13), (0.33, 0, 0.20), parent=leg, mat=mats["TeamArmor"], bevel=0.018)
        add_box(f"StabHazard_{i}", (0.08, 0.16, 0.08), (0.35, 0, 0.20), parent=leg, mat=mats["Hazard"], bevel=0.006)
        add_box(f"StabStrut_{i}", (0.24, 0.12, 0.09), (0.46, 0, 0.12), (0, 0.50, 0), parent=leg, mat=mats["DarkSteel"], bevel=0.014)
        add_box(f"StabPad_{i}", (0.20, 0.18, 0.045), (0.56, 0, 0.0225), parent=leg, mat=mats["DarkSteel"], bevel=0.01)

    coil = make_empty("CoilTower", (0, 0, 0.36), base)
    add_cyl("TowerShaft", 0.13, 0.16, 0.42, (0, 0, 0.22), seg=14, parent=coil, mat=mats["DarkSteel"])
    add_cyl("GlowCore", 0.09, 0.09, 0.46, (0, 0, 0.28), seg=14, parent=coil, mat=mats["TeamGlow"])
    for idx, z in enumerate((0.20, 0.32, 0.44)):
        add_torus(f"CoilRing_{idx}", 0.18 - idx * 0.02, 0.022, (0, 0, z), parent=coil, mat=mats["Brass"])
    add_sphere("PlasmaOrb", 0.13, (0, 0, 0.62), parent=coil, mat=mats["TeamGlow"], seg=16)

    for i in range(4):
        leg = bpy.data.objects.get(f"StabLeg_{i}")
        if leg:
            join_children_meshes(leg, f"StabLeg_{i}_Mesh")
    join_robot_rig_parts(["Base", "CoilTower"])
    out_path = os.path.join(OUT_DIR, "electrobot.glb")
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.export_scene.gltf(
        filepath=out_path,
        export_format="GLB",
        export_yup=True,
        export_materials="EXPORT",
        use_selection=True,
    )
    print(f"Exported {out_path}")


BIPED_SPECS = {
    "scout":     {"hip_z": 0.66, "hip_y": 0.12, "thigh": 0.33, "shin": 0.36, "leg_w": 0.085, "rev_knee": True,  "tw": 0.36, "td": 0.28, "th": 0.32, "chest_taper": 0.90, "head_scale": 0.85, "arm_w": 0.065},
    "gunner":    {"hip_z": 0.63, "hip_y": 0.21, "thigh": 0.32, "shin": 0.33, "leg_w": 0.135, "rev_knee": False, "tw": 0.58, "td": 0.44, "th": 0.46, "chest_taper": 1.08, "head_scale": 0.92, "arm_w": 0.095},
    "sniper":    {"hip_z": 0.74, "hip_y": 0.13, "thigh": 0.38, "shin": 0.39, "leg_w": 0.088, "rev_knee": False, "tw": 0.38, "td": 0.30, "th": 0.38, "chest_taper": 0.92, "head_scale": 0.90, "arm_w": 0.068},
    "grenadier": {"hip_z": 0.64, "hip_y": 0.18, "thigh": 0.33, "shin": 0.34, "leg_w": 0.115, "rev_knee": False, "tw": 0.48, "td": 0.38, "th": 0.42, "chest_taper": 0.96, "head_scale": 0.92, "arm_w": 0.082},
    "rocketeer": {"hip_z": 0.66, "hip_y": 0.20, "thigh": 0.34, "shin": 0.35, "leg_w": 0.125, "rev_knee": False, "tw": 0.52, "td": 0.42, "th": 0.44, "chest_taper": 1.04, "head_scale": 0.96, "arm_w": 0.088},
}

if __name__ == "__main__":
    for cls_name, spec in BIPED_SPECS.items():
        build_biped(cls_name, spec, None)
    build_robohound()
    build_electrobot()
    print("All 7 RoboWarMR robot GLBs generated cleanly!")
