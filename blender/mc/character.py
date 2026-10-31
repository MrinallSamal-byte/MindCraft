"""
Player: a blocky character that walks, jumps, looks around, breaks and places blocks.
PLAYER["pos"] is the feet position in Minecraft coordinates (x, y=up, z). Shared-namespace module.

Controls in play mode (run the mc.play operator from the Text Editor or F3 search):
  W A S D walk, Space jump, Shift sprint, mouse look, LMB break, RMB place, 1-9 hotbar, Esc quit.
Physics and interaction are plain functions (player_update, act_break, act_place), so they can
be driven and tested without a window.
"""

import math
import time

import bmesh
import bpy
from mathutils import Vector

PLAYER = dict(pos=[0.0, 0.0, 0.0], vy=0.0, yaw=0.0, pitch=0.0, on_ground=False,
              walk=0.0, swing=0.0, cam=None, prev_cam=None)
HALF, HEIGHT, EYE = 0.3, 1.8, 1.62          # hitbox half-width, height, eye height (m)
WALK, SPRINT, JUMP_V, GRAVITY, REACH = 4.3, 5.6, 8.4, 32.0, 5.0
SWING_T = 0.3                               # seconds for an arm swing after breaking or placing
PARTS = {}                                  # character part name -> Object


# ----------------------------------------------------------------- collision and movement
def _feet_blocked(px, y, pz):
    cy = math.floor(y)
    for ox in (-HALF, HALF):
        for oz in (-HALF, HALF):
            if solid_at((math.floor(px + ox), cy, math.floor(pz + oz))):
                return True
    return False


def _collides(px, py, pz):
    lo, hi = math.floor(py), math.floor(py + HEIGHT - 0.01)
    for ox in (-HALF, HALF):
        for oz in (-HALF, HALF):
            cx, cz = math.floor(px + ox), math.floor(pz + oz)
            for cy in range(lo, hi + 1):
                if solid_at((cx, cy, cz)):
                    return True
    return False


def _move(dx, dz):
    px, py, pz = PLAYER["pos"]
    for axis, delta in ((0, dx), (2, dz)):
        if delta == 0.0:
            continue
        nx = px + delta if axis == 0 else px
        nz = pz + delta if axis == 2 else pz
        if not _collides(nx, py, nz):
            px, pz = nx, nz
        elif PLAYER["on_ground"] and not _collides(nx, py + 1.0, nz):
            px, py, pz = nx, py + 1.0, nz              # step up one block
    PLAYER["pos"] = [px, py, pz]


def _vertical(dt):
    p = PLAYER
    px, py, pz = p["pos"]
    p["vy"] -= GRAVITY * dt
    ny = py + p["vy"] * dt
    if p["vy"] > 0:                                    # rising: stop at a ceiling
        if _collides(px, ny, pz):
            p["vy"], ny = 0.0, py
        p["on_ground"] = False
    elif _feet_blocked(px, ny, pz):                    # falling onto a block top
        ny = math.floor(ny) + 1.0
        p["vy"], p["on_ground"] = 0.0, True
    else:
        p["on_ground"] = False
    p["pos"] = [px, ny, pz]


def player_update(dt, fwd=0.0, strafe=0.0, jump=False, sprint=False):
    """Advance the player by dt seconds. fwd and strafe are -1, 0 or 1 (W/S and D/A)."""
    p = PLAYER
    dt = min(dt, 0.05)
    yaw = p["yaw"]
    fx, fz = math.sin(yaw), math.cos(yaw)              # forward on the ground
    rx, rz = math.cos(yaw), -math.sin(yaw)             # right
    speed = SPRINT if sprint else WALK
    dx, dz = fx * fwd + rx * strafe, fz * fwd + rz * strafe
    n = math.hypot(dx, dz)
    if n > 1e-6:
        dx, dz = dx / n * speed * dt, dz / n * speed * dt
    else:
        dx = dz = 0.0
    if jump and p["on_ground"]:
        p["vy"] = JUMP_V
    _move(dx, dz)
    _vertical(dt)
    if n > 1e-6 and p["on_ground"]:
        p["walk"] += speed * dt * 2.4                  # leg swing phase
    p["swing"] = max(0.0, p["swing"] - dt)
    if p["pos"][1] < -20.0:                            # fell out of the world
        spawn_player()
    sync_character()


def look(dyaw, dpitch):
    p = PLAYER
    p["yaw"] = (p["yaw"] + dyaw) % math.tau
    p["pitch"] = max(-1.45, min(1.45, p["pitch"] + dpitch))


def spawn_player():
    """Stand on the first grass column nearest the world centre that has two free blocks above."""
    cx, cz = CFG["size_x"] // 2, CFG["size_z"] // 2
    for (x, z) in sorted(COLS, key=lambda c: (c[0] - cx) ** 2 + (c[1] - cz) ** 2):
        h, _, top = COLS[(x, z)]
        if top == "grass" and GRID.get((x, h + 1, z)) is None and GRID.get((x, h + 2, z)) is None:
            PLAYER.update(pos=[x + 0.5, float(h + 1), z + 0.5], vy=0.0, on_ground=True,
                          yaw=0.0, pitch=0.0, swing=0.0)
            return
    raise RuntimeError("no grass column with room to stand")


# ----------------------------------------------------------------- looking and interacting
def eye_pos():
    px, py, pz = PLAYER["pos"]
    return (px, py + EYE, pz)


def look_dir():
    yaw, pitch = PLAYER["yaw"], PLAYER["pitch"]
    return (math.sin(yaw) * math.cos(pitch), math.sin(pitch), math.cos(yaw) * math.cos(pitch))


def target():
    return raycast(eye_pos(), look_dir(), REACH)


def _player_overlaps(c):
    px, py, pz = PLAYER["pos"]
    return (c[0] + 1 > px - HALF and c[0] < px + HALF and
            c[1] + 1 > py and c[1] < py + HEIGHT and
            c[2] + 1 > pz - HALF and c[2] < pz + HALF)


def act_break():
    hit = target()
    if hit is None:
        return None
    broken = break_block(hit[0])
    if broken:
        PLAYER["swing"] = SWING_T
    return broken


def act_place():
    hit = target()
    if hit is None or hit[1] == (0, 0, 0):
        return None
    cell, normal, _ = hit
    c = (cell[0] + normal[0], cell[1] + normal[1], cell[2] + normal[2])
    if _player_overlaps(c):
        return None
    name = HOTBAR[SELECTED]
    if place_block(c, name):
        PLAYER["swing"] = SWING_T
        return c, name
    return None


def select_slot(i):
    global SELECTED
    SELECTED = max(0, min(len(HOTBAR) - 1, i))
    return HOTBAR[SELECTED]


HOTBAR = ["stone", "dirt", "grass", "oak_log", "oak_leaves", "sand", "sandstone", "gravel", "snow"]


# ----------------------------------------------------------------- the character model
def build_character():
    """Blocky player, 1.8 m tall: head, body, two arms and two legs. Limbs pivot at the shoulder
    and hip, so their object origin is the pivot."""
    global PARTS
    for ob in list(PARTS.values()):          # parts from an earlier build
        try:
            if ob.name in bpy.data.objects:
                bpy.data.objects.remove(ob, do_unlink=True)
        except ReferenceError:              # already removed by the world rebuild
            pass
    PARTS = {}
    char = {}
    for name, color, rough in (("skin", (0.55, 0.36, 0.24), 0.6), ("shirt", (0.05, 0.35, 0.45), 0.7),
                               ("pants", (0.08, 0.10, 0.30), 0.7), ("hair", (0.12, 0.07, 0.03), 0.6),
                               ("eye", (0.01, 0.01, 0.01), 0.3)):
        char[name] = make_material("char_" + name, color=color, rough=rough, uv=False, bevel=0.0)

    root = bpy.data.objects.new("MC_player", None)
    root.empty_display_type = "PLAIN_AXES"
    root.empty_display_size = 0.4
    COL.objects.link(root)
    PARTS = {"root": root}

    def part(name, size, offset, mat, pivot=(0.0, 0.0, 0.0)):
        bm = bmesh.new()
        _box(bm, size, offset)
        me = bpy.data.meshes.new(f"MC_{name}_mesh")
        bm.to_mesh(me)
        bm.free()
        me.materials.append(mat)
        ob = bpy.data.objects.new(f"MC_{name}", me)
        ob.location = pivot
        ob.parent = root
        COL.objects.link(ob)
        PARTS[name] = ob
        return ob

    part("body", (0.45, 0.225, 0.675), (0, 0, 1.0125), char["shirt"])
    part("head", (0.45, 0.45, 0.45), (0, 0, 1.575), char["skin"])
    part("hair", (0.47, 0.47, 0.14), (0, 0, 1.73), char["hair"])
    part("eye_L", (0.09, 0.02, 0.09), (-0.1125, 0.2275, 1.60), char["eye"])
    part("eye_R", (0.09, 0.02, 0.09), (0.1125, 0.2275, 1.60), char["eye"])
    part("arm_L", (0.225, 0.225, 0.675), (0, 0, -0.3375), char["shirt"], pivot=(-0.3375, 0.0, 1.35))
    part("arm_R", (0.225, 0.225, 0.675), (0, 0, -0.3375), char["shirt"], pivot=(0.3375, 0.0, 1.35))
    part("leg_L", (0.225, 0.225, 0.675), (0, 0, -0.3375), char["pants"], pivot=(-0.1125, 0.0, 0.675))
    part("leg_R", (0.225, 0.225, 0.675), (0, 0, -0.3375), char["pants"], pivot=(0.1125, 0.0, 0.675))
    sync_character()


def sync_character():
    if not PARTS:
        return
    px, py, pz = PLAYER["pos"]
    PARTS["root"].location = (px, pz, py)              # Blender (x, z, y)
    PARTS["root"].rotation_euler = (0.0, 0.0, -PLAYER["yaw"])
    sw = math.sin(PLAYER["walk"]) * 0.7
    PARTS["leg_L"].rotation_euler = (sw, 0.0, 0.0)
    PARTS["leg_R"].rotation_euler = (-sw, 0.0, 0.0)
    arm_l, arm_r = -sw * 0.6, sw * 0.6
    if PLAYER["swing"] > 0.0:
        progress = 1.0 - PLAYER["swing"] / SWING_T
        arm_r = -1.3 * math.sin(math.pi * progress)
    PARTS["arm_L"].rotation_euler = (arm_l, 0.0, 0.0)
    PARTS["arm_R"].rotation_euler = (arm_r, 0.0, 0.0)


# ----------------------------------------------------------------- first-person camera
def setup_player_camera():
    cd = bpy.data.cameras.new("MC_player_cam")
    cd.lens = 28.0
    cd.clip_start = 0.05
    cam = bpy.data.objects.new("MC_player_cam", cd)
    COL.objects.link(cam)
    PLAYER["cam"] = cam


def play_camera_update():
    cam = PLAYER.get("cam")
    if cam is None:
        return
    px, py, pz = eye_pos()
    cam.location = (px, pz, py)                        # Blender (x, z, y)
    d = look_dir()
    cam.rotation_euler = Vector((d[0], d[2], d[1])).to_track_quat("-Z", "Y").to_euler()


def play_start():
    """Switch to the first-person camera. The character's own body is hidden from that camera."""
    PLAYER["prev_cam"] = bpy.context.scene.camera
    bpy.context.scene.camera = PLAYER["cam"]
    for name, ob in PARTS.items():
        if name != "root":
            ob.visible_camera = False
    play_camera_update()


def play_stop():
    if PLAYER.get("prev_cam") is not None:
        bpy.context.scene.camera = PLAYER["prev_cam"]
    for name, ob in PARTS.items():
        if name != "root":
            ob.visible_camera = True


# ----------------------------------------------------------------- live play operator
KEY_ROLES = {"W": "fwd", "S": "back", "A": "left", "D": "right", "SPACE": "jump", "LEFT_SHIFT": "sprint"}
NUM_KEYS = {"ONE": 0, "TWO": 1, "THREE": 2, "FOUR": 3, "FIVE": 4, "SIX": 5, "SEVEN": 6, "EIGHT": 7, "NINE": 8}


class MC_OT_play(bpy.types.Operator):
    bl_idname = "mc.play"
    bl_label = "Play Minecraft World"
    bl_description = "WASD move, Space jump, Shift sprint, mouse look, LMB break, RMB place, 1-9 slots, Esc quit"

    def invoke(self, context, event):
        st = bpy.app.driver_namespace.get("mc_state")
        if st is None or not st["PARTS"]:
            self.report({'ERROR'}, "Build the world first (build_world)")
            return {'CANCELLED'}
        self.st = st
        self.keys = set()
        self.last_mouse = None
        self.last_time = time.perf_counter()
        self.timer = context.window_manager.event_timer_add(1.0 / 60.0, window=context.window)
        context.window_manager.modal_handler_add(self)
        st["play_start"]()
        self.report({'INFO'}, "Play started. Esc to quit.")
        return {'RUNNING_MODAL'}

    def modal(self, context, event):
        st = self.st
        if event.type == 'ESC' and event.value == 'PRESS':
            st["play_stop"]()
            context.window_manager.event_timer_remove(self.timer)
            return {'FINISHED'}
        if event.type == 'TIMER':
            now = time.perf_counter()
            dt, self.last_time = now - self.last_time, now
            k = self.keys
            st["player_update"](dt,
                                fwd=('W' in k) - ('S' in k),
                                strafe=('D' in k) - ('A' in k),
                                jump='SPACE' in k,
                                sprint='LEFT_SHIFT' in k)
            st["play_camera_update"]()
        elif event.type in KEY_ROLES:
            if event.value == 'PRESS':
                self.keys.add(event.type)
            elif event.value == 'RELEASE':
                self.keys.discard(event.type)
        elif event.type == 'MOUSEMOVE':
            if self.last_mouse is not None:
                dx = event.mouse_x - self.last_mouse[0]
                dy = event.mouse_y - self.last_mouse[1]
                st["look"](dx * 0.003, dy * 0.003)
            self.last_mouse = (event.mouse_x, event.mouse_y)
        elif event.type == 'LEFTMOUSE' and event.value == 'PRESS':
            st["act_break"]()
        elif event.type == 'RIGHTMOUSE' and event.value == 'PRESS':
            st["act_place"]()
        elif event.type in NUM_KEYS and event.value == 'PRESS':
            st["select_slot"](NUM_KEYS[event.type])
        return {'RUNNING_MODAL'}


def register_play_operator():
    """Replace any operator registered by an earlier run of this module."""
    previous = bpy.app.driver_namespace.get("mc_op_class")
    if previous is not None:
        try:
            bpy.utils.unregister_class(previous)
        except RuntimeError:
            pass
    bpy.utils.register_class(MC_OT_play)
    bpy.app.driver_namespace["mc_op_class"] = MC_OT_play


register_play_operator()
