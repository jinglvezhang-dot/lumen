#!/usr/bin/env python3
"""Build a portable Windows release of Lumen from an official Electron zip.

Usage:
    python build/package.py [--electron-zip PATH] [--out DIR] [--work DIR] [--no-zip]

Steps: extract Electron -> rename electron.exe to Lumen.exe -> drop in app/ as
resources/app (removing default_app.asar) -> embed lumen.ico into the exe's
resource table -> add 使用说明.txt -> zip everything under a top-level Lumen/.
"""
import argparse
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
import zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--electron-zip", default=os.path.join(ROOT, "build", "electron-v28.3.3-win32-x64.zip"))
    ap.add_argument("--out", default=os.path.join(ROOT, "dist"))
    ap.add_argument("--work", default=None, help="staging directory (default: a fresh temp dir)")
    ap.add_argument("--no-zip", action="store_true", help="only assemble the folder, skip creating the .zip")
    args = ap.parse_args()

    pkg = json.load(open(os.path.join(ROOT, "app", "package.json"), encoding="utf-8"))
    name = "%s-%s-win32-x64" % (pkg.get("productName", "Lumen"), pkg.get("version", "0.0.0"))
    work = args.work or tempfile.mkdtemp(prefix="lumen-build-")
    stage_root = os.path.join(work, name)
    stage = os.path.join(stage_root, "Lumen")
    if os.path.exists(stage_root):
        shutil.rmtree(stage_root)
    os.makedirs(stage)

    print("[1/5] extracting", os.path.basename(args.electron_zip))
    with zipfile.ZipFile(args.electron_zip) as z:
        z.extractall(stage)

    default_asar = os.path.join(stage, "resources", "default_app.asar")
    if os.path.exists(default_asar):
        os.remove(default_asar)

    print("[2/5] copying app/ -> resources/app")
    shutil.copytree(os.path.join(ROOT, "app"), os.path.join(stage, "resources", "app"))

    print("[3/5] renaming electron.exe -> Lumen.exe")
    os.rename(os.path.join(stage, "electron.exe"), os.path.join(stage, "Lumen.exe"))

    print("[4/5] embedding lumen.ico into Lumen.exe")
    subprocess.check_call([
        sys.executable, os.path.join(ROOT, "build", "patch-exe-icon.py"),
        os.path.join(stage, "Lumen.exe"),
        os.path.join(ROOT, "app", "assets", "icons", "lumen.ico"),
    ])

    usage = os.path.join(ROOT, "使用说明.txt")
    if os.path.exists(usage):
        shutil.copy2(usage, os.path.join(stage, "使用说明.txt"))

    os.makedirs(args.out, exist_ok=True)
    target_dir = os.path.join(args.out, name)
    if os.path.exists(target_dir):
        shutil.rmtree(target_dir)
    shutil.copytree(stage_root, target_dir)
    print("      assembled ->", target_dir)

    if not args.no_zip:
        print("[5/5] zipping")
        t0 = time.time()
        zip_path = os.path.join(args.out, name + ".zip")
        if os.path.exists(zip_path):
            os.remove(zip_path)
        count = 0
        with zipfile.ZipFile(zip_path, "w", zipfile.ZIP_DEFLATED, compresslevel=6) as z:
            for base, dirs, files in os.walk(stage):
                dirs.sort()
                files.sort()
                for f in files:
                    full = os.path.join(base, f)
                    rel = os.path.relpath(full, stage_root).replace("\\", "/")
                    z.write(full, "Lumen/" + rel)
                    count += 1
        print("      %s (%d files, %.1f MB, %.1fs)" % (zip_path, count, os.path.getsize(zip_path) / 1048576.0, time.time() - t0))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
