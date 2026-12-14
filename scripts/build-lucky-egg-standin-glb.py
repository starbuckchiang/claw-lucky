#!/usr/bin/env python3
"""Build a stand-in lucky-egg.glb for the support demo.

This is used only when Blender and/or lucky-egg.blend are unavailable.
It matches the described look (yellow hat, purple bow, green clover, stand)
so 3D rotation can be tested. Replace with a Blender CLI export when the
source blend file is present. See scripts/export-lucky-egg-glb.py.
"""

from __future__ import annotations

import json
import math
import os
import struct

OUT = os.path.join(
    os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
    "assets",
    "models",
    "lucky-egg.glb",
)


def vec_add(a, b):
    return (a[0] + b[0], a[1] + b[1], a[2] + b[2])


def vec_sub(a, b):
    return (a[0] - b[0], a[1] - b[1], a[2] - b[2])


def vec_mul(a, s):
    return (a[0] * s, a[1] * s, a[2] * s)


def vec_dot(a, b):
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]


def vec_cross(a, b):
    return (
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    )


def vec_len(a):
    return math.sqrt(vec_dot(a, a))


def vec_norm(a):
    length = vec_len(a)
    if length < 1e-12:
        return (0.0, 1.0, 0.0)
    return vec_mul(a, 1.0 / length)


def transform_points(points, scale=(1, 1, 1), translate=(0, 0, 0)):
    sx, sy, sz = scale
    tx, ty, tz = translate
    return [(p[0] * sx + tx, p[1] * sy + ty, p[2] * sz + tz) for p in points]


class Mesh:
    def __init__(self):
        self.positions = []
        self.normals = []
        self.indices = []

    def add_tri(self, a, b, c):
        n = vec_norm(vec_cross(vec_sub(b, a), vec_sub(c, a)))
        base = len(self.positions)
        self.positions.extend((a, b, c))
        self.normals.extend((n, n, n))
        self.indices.extend((base, base + 1, base + 2))

    def add_quad(self, a, b, c, d):
        self.add_tri(a, b, c)
        self.add_tri(a, c, d)


def lat_lon_sphere(seg_u=28, seg_v=20):
    mesh = Mesh()
    rings = []
    for v in range(seg_v + 1):
        phi = math.pi * v / seg_v
        y = math.cos(phi)
        r = math.sin(phi)
        ring = []
        for u in range(seg_u):
            theta = 2 * math.pi * u / seg_u
            ring.append((r * math.cos(theta), y, r * math.sin(theta)))
        rings.append(ring)
    for v in range(seg_v):
        for u in range(seg_u):
            u2 = (u + 1) % seg_u
            a = rings[v][u]
            b = rings[v][u2]
            c = rings[v + 1][u2]
            d = rings[v + 1][u]
            if v == 0:
                mesh.add_tri(a, c, d)
            elif v == seg_v - 1:
                mesh.add_tri(a, b, c)
            else:
                mesh.add_quad(a, b, c, d)
    return mesh


def cylinder(radius, height, seg=28, y0=0.0, caps=True):
    mesh = Mesh()
    y1 = y0 + height
    top = []
    bot = []
    for i in range(seg):
        t = 2 * math.pi * i / seg
        x = math.cos(t) * radius
        z = math.sin(t) * radius
        top.append((x, y1, z))
        bot.append((x, y0, z))
    for i in range(seg):
        j = (i + 1) % seg
        mesh.add_quad(bot[i], bot[j], top[j], top[i])
    if caps:
        tc = (0.0, y1, 0.0)
        bc = (0.0, y0, 0.0)
        for i in range(seg):
            j = (i + 1) % seg
            mesh.add_tri(tc, top[i], top[j])
            mesh.add_tri(bc, bot[j], bot[i])
    return mesh


def torus(major, minor, seg_u=28, seg_v=14, translate=(0, 0, 0), rotate_x=0.0):
    mesh = Mesh()
    cx, cy, cz = translate
    crx, srx = math.cos(rotate_x), math.sin(rotate_x)

    def rot(p):
        x, y, z = p
        y2 = y * crx - z * srx
        z2 = y * srx + z * crx
        return (x + cx, y2 + cy, z2 + cz)

    grid = []
    for u in range(seg_u):
        tu = 2 * math.pi * u / seg_u
        ring = []
        for v in range(seg_v):
            tv = 2 * math.pi * v / seg_v
            r = major + minor * math.cos(tv)
            p = (r * math.cos(tu), minor * math.sin(tv), r * math.sin(tu))
            ring.append(rot(p))
        grid.append(ring)
    for u in range(seg_u):
        u2 = (u + 1) % seg_u
        for v in range(seg_v):
            v2 = (v + 1) % seg_v
            mesh.add_quad(grid[u][v], grid[u2][v], grid[u2][v2], grid[u][v2])
    return mesh


def hemisphere_hat(radius, brim_r, brim_h, seg=28):
    mesh = Mesh()
    rings = []
    seg_v = 10
    for v in range(seg_v + 1):
        phi = (math.pi / 2) * v / seg_v
        y = math.cos(phi) * radius
        r = math.sin(phi) * radius
        ring = []
        for u in range(seg):
            theta = 2 * math.pi * u / seg
            ring.append((r * math.cos(theta), y, r * math.sin(theta)))
        rings.append(ring)
    for v in range(seg_v):
        for u in range(seg):
            u2 = (u + 1) % seg
            a, b = rings[v][u], rings[v][u2]
            c, d = rings[v + 1][u2], rings[v + 1][u]
            if v == 0:
                mesh.add_tri(a, c, d)
            else:
                mesh.add_quad(a, b, c, d)
    brim = cylinder(brim_r, brim_h, seg=seg, y0=-brim_h * 0.5, caps=True)
    mesh.positions.extend(brim.positions)
    mesh.normals.extend(brim.normals)
    base = len(mesh.positions) - len(brim.positions)
    mesh.indices.extend(i + base for i in brim.indices)
    return mesh


def apply_mesh(mesh, scale=(1, 1, 1), translate=(0, 0, 0)):
    mesh.positions = transform_points(mesh.positions, scale, translate)
    inv = (1.0 / scale[0], 1.0 / scale[1], 1.0 / scale[2])
    mesh.normals = [vec_norm((n[0] * inv[0], n[1] * inv[1], n[2] * inv[2])) for n in mesh.normals]
    return mesh


def hex_rgb(hex_color):
    hex_color = hex_color.lstrip("#")
    return (
        int(hex_color[0:2], 16) / 255.0,
        int(hex_color[2:4], 16) / 255.0,
        int(hex_color[4:6], 16) / 255.0,
        1.0,
    )


def pad4(n):
    return (4 - (n % 4)) % 4


def build_glb(parts):
    bin_chunks = bytearray()
    buffer_views = []
    accessors = []
    meshes = []
    materials = []
    nodes = [{"name": "LuckyEggRoot", "children": list(range(1, len(parts) + 1))}]

    def add_view(blob, target):
        pad = pad4(len(bin_chunks))
        if pad:
            bin_chunks.extend(b"\x00" * pad)
        offset = len(bin_chunks)
        bin_chunks.extend(blob)
        buffer_views.append(
            {
                "buffer": 0,
                "byteOffset": offset,
                "byteLength": len(blob),
                "target": target,
            }
        )
        return len(buffer_views) - 1

    for part in parts:
        mesh = part["mesh"]
        pos = mesh.positions
        nrm = mesh.normals
        idx = mesh.indices
        pos_blob = b"".join(struct.pack("<3f", *p) for p in pos)
        nrm_blob = b"".join(struct.pack("<3f", *n) for n in nrm)
        idx_blob = b"".join(struct.pack("<H", i) for i in idx)
        if len(idx_blob) % 4:
            idx_blob += b"\x00" * pad4(len(idx_blob))

        pos_view = add_view(pos_blob, 34962)
        nrm_view = add_view(nrm_blob, 34962)
        idx_view = add_view(idx_blob, 34963)

        min_p = [min(p[i] for p in pos) for i in range(3)]
        max_p = [max(p[i] for p in pos) for i in range(3)]
        pos_acc = len(accessors)
        accessors.append(
            {
                "bufferView": pos_view,
                "componentType": 5126,
                "count": len(pos),
                "type": "VEC3",
                "min": min_p,
                "max": max_p,
            }
        )
        nrm_acc = len(accessors)
        accessors.append(
            {
                "bufferView": nrm_view,
                "componentType": 5126,
                "count": len(nrm),
                "type": "VEC3",
            }
        )
        idx_acc = len(accessors)
        accessors.append(
            {
                "bufferView": idx_view,
                "componentType": 5123,
                "count": len(idx),
                "type": "SCALAR",
            }
        )
        mat_i = len(materials)
        materials.append(
            {
                "name": part["name"] + "Mat",
                "pbrMetallicRoughness": {
                    "baseColorFactor": part["color"],
                    "metallicFactor": part.get("metal", 0.05),
                    "roughnessFactor": part.get("rough", 0.55),
                },
            }
        )
        mesh_i = len(meshes)
        meshes.append(
            {
                "name": part["name"],
                "primitives": [
                    {
                        "attributes": {"POSITION": pos_acc, "NORMAL": nrm_acc},
                        "indices": idx_acc,
                        "material": mat_i,
                    }
                ],
            }
        )
        nodes.append({"name": part["name"], "mesh": mesh_i})

    gltf = {
        "asset": {
            "version": "2.0",
            "generator": "claw-lucky stand-in (not a Blender export)",
        },
        "scene": 0,
        "scenes": [{"name": "LuckyEgg", "nodes": [0]}],
        "nodes": nodes,
        "meshes": meshes,
        "materials": materials,
        "accessors": accessors,
        "bufferViews": buffer_views,
        "buffers": [{"byteLength": len(bin_chunks)}],
    }
    json_bytes = json.dumps(gltf, separators=(",", ":")).encode("utf-8")
    json_pad = pad4(len(json_bytes))
    json_bytes += b" " * json_pad
    bin_pad = pad4(len(bin_chunks))
    if bin_pad:
        bin_chunks.extend(b"\x00" * bin_pad)
        gltf["buffers"][0]["byteLength"] = len(bin_chunks)
        json_bytes = json.dumps(gltf, separators=(",", ":")).encode("utf-8")
        json_bytes += b" " * pad4(len(json_bytes))

    total = 12 + 8 + len(json_bytes) + 8 + len(bin_chunks)
    header = struct.pack("<4sII", b"glTF", 2, total)
    json_chunk = struct.pack("<I4s", len(json_bytes), b"JSON") + json_bytes
    bin_chunk = struct.pack("<I4s", len(bin_chunks), b"BIN\x00") + bytes(bin_chunks)
    return header + json_chunk + bin_chunk


def main():
    parts = []

    stand = apply_mesh(cylinder(0.95, 0.16, seg=36, y0=0.0), (1, 1, 1), (0, 0, 0))
    parts.append({"name": "Stand", "mesh": stand, "color": hex_rgb("#B6834A"), "rough": 0.7})

    body = apply_mesh(lat_lon_sphere(32, 24), (0.78, 0.98, 0.78), (0.0, 1.14, 0.0))
    parts.append({"name": "Body", "mesh": body, "color": hex_rgb("#F3E3C4"), "rough": 0.45})

    hat = apply_mesh(hemisphere_hat(0.62, 0.78, 0.09, seg=32), (1, 1, 1), (0.0, 2.18, 0.0))
    parts.append({"name": "Hat", "mesh": hat, "color": hex_rgb("#F2C94C"), "rough": 0.62})

    bow_left = apply_mesh(lat_lon_sphere(16, 12), (0.16, 0.10, 0.07), (-0.14, 1.12, 0.68))
    bow_right = apply_mesh(lat_lon_sphere(16, 12), (0.16, 0.10, 0.07), (0.14, 1.12, 0.68))
    bow_knot = apply_mesh(lat_lon_sphere(12, 10), (0.07, 0.07, 0.06), (0.0, 1.12, 0.74))
    parts.append({"name": "BowL", "mesh": bow_left, "color": hex_rgb("#7B4BB0")})
    parts.append({"name": "BowR", "mesh": bow_right, "color": hex_rgb("#7B4BB0")})
    parts.append({"name": "BowKnot", "mesh": bow_knot, "color": hex_rgb("#5E2E8C")})

    clover_offsets = [(0.42, 0.18), (0.58, 0.18), (0.50, 0.28), (0.50, 0.08)]
    for i, (x, y) in enumerate(clover_offsets):
        leaf = apply_mesh(lat_lon_sphere(12, 10), (0.10, 0.10, 0.05), (x, 0.95 + y, 0.62))
        parts.append({"name": f"Clover{i}", "mesh": leaf, "color": hex_rgb("#3E9A4A")})

    eye_l = apply_mesh(lat_lon_sphere(10, 8), (0.07, 0.09, 0.04), (-0.22, 1.38, 0.68))
    eye_r = apply_mesh(lat_lon_sphere(10, 8), (0.07, 0.09, 0.04), (0.22, 1.38, 0.68))
    parts.append({"name": "EyeL", "mesh": eye_l, "color": hex_rgb("#1B1B1B"), "rough": 0.3})
    parts.append({"name": "EyeR", "mesh": eye_r, "color": hex_rgb("#1B1B1B"), "rough": 0.3})

    cheek_l = apply_mesh(lat_lon_sphere(10, 8), (0.09, 0.06, 0.03), (-0.38, 1.18, 0.58))
    cheek_r = apply_mesh(lat_lon_sphere(10, 8), (0.09, 0.06, 0.03), (0.38, 1.18, 0.58))
    parts.append({"name": "CheekL", "mesh": cheek_l, "color": hex_rgb("#F4B6B0")})
    parts.append({"name": "CheekR", "mesh": cheek_r, "color": hex_rgb("#F4B6B0")})

    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    data = build_glb(parts)
    with open(OUT, "wb") as handle:
        handle.write(data)
    print(f"wrote {OUT} ({len(data)} bytes)")


if __name__ == "__main__":
    main()
