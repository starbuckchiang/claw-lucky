# Blender CLI export for the support-demo character.
# Usage (when lucky-egg.blend is present and Blender is installed):
#   blender --background /path/to/lucky-egg.blend --python scripts/export-lucky-egg-glb.py
#
# Exports only the character and display stand. Cameras, lights, and
# background objects are excluded.

import os
import sys

import bpy

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(REPO_ROOT, "assets", "models", "lucky-egg.glb")

EXCLUDE_TYPES = {"CAMERA", "LIGHT", "SPEAKER"}
BACKGROUND_NAME_HINTS = (
    "camera",
    "light",
    "lamp",
    "sun",
    "area",
    "background",
    "backdrop",
    "world",
    "env",
    "sky",
    "floor_bg",
    "bg_",
    "_bg",
)


def is_background(obj):
    name = (obj.name or "").lower()
    if obj.type in EXCLUDE_TYPES:
        return True
    if obj.type == "EMPTY" and not obj.children:
        return True
    return any(hint in name for hint in BACKGROUND_NAME_HINTS)


def main():
    bpy.ops.object.select_all(action="DESELECT")
    kept = []
    for obj in bpy.data.objects:
        hide = is_background(obj)
        obj.hide_set(hide)
        obj.hide_render = hide
        obj.hide_viewport = hide
        if hide:
            continue
        obj.select_set(True)
        kept.append(obj.name)

    if not kept:
        print("export-lucky-egg-glb: no character/stand objects found", file=sys.stderr)
        sys.exit(1)

    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    bpy.ops.export_scene.gltf(
        filepath=OUT,
        export_format="GLB",
        use_selection=True,
        export_cameras=False,
        export_lights=False,
        export_extras=False,
        export_apply=True,
    )
    print("exported", OUT, "objects=", ",".join(kept))


if __name__ == "__main__":
    main()
