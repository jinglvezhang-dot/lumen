"""Replace the executable's icon group with lumen.ico (pure stdlib ctypes, no rcedit).

Usage: python patch-exe-icon.py <exe> <ico>
"""
import ctypes
import ctypes.wintypes as wt
import struct
import sys

k32 = ctypes.WinDLL("kernel32", use_last_error=True)

k32.LoadLibraryExW.restype = wt.HMODULE
k32.LoadLibraryExW.argtypes = [wt.LPCWSTR, wt.HANDLE, wt.DWORD]
k32.FreeLibrary.argtypes = [wt.HMODULE]
k32.FindResourceExW.restype = wt.HANDLE
k32.FindResourceExW.argtypes = [wt.HMODULE, ctypes.c_void_p, ctypes.c_void_p, wt.WORD]
k32.LoadResource.restype = wt.HANDLE
k32.LoadResource.argtypes = [wt.HMODULE, wt.HANDLE]
k32.LockResource.restype = ctypes.c_void_p
k32.LockResource.argtypes = [wt.HANDLE]
k32.SizeofResource.restype = wt.DWORD
k32.SizeofResource.argtypes = [wt.HMODULE, wt.HANDLE]

ENUM_PROC = ctypes.WINFUNCTYPE(wt.BOOL, wt.HMODULE, ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p)
ENUM_LANG_PROC = ctypes.WINFUNCTYPE(wt.BOOL, wt.HMODULE, ctypes.c_void_p, ctypes.c_void_p, wt.WORD, ctypes.c_void_p)
k32.EnumResourceNamesW.argtypes = [wt.HMODULE, ctypes.c_void_p, ENUM_PROC, ctypes.c_void_p]
k32.EnumResourceNamesW.restype = wt.BOOL
k32.EnumResourceLanguagesW.argtypes = [wt.HMODULE, ctypes.c_void_p, ctypes.c_void_p, ENUM_LANG_PROC, ctypes.c_void_p]
k32.EnumResourceLanguagesW.restype = wt.BOOL

k32.BeginUpdateResourceW.restype = wt.HANDLE
k32.BeginUpdateResourceW.argtypes = [wt.LPCWSTR, wt.BOOL]
k32.UpdateResourceW.restype = wt.BOOL
k32.UpdateResourceW.argtypes = [wt.HANDLE, ctypes.c_void_p, ctypes.c_void_p, wt.WORD, ctypes.c_void_p, wt.DWORD]
k32.EndUpdateResourceW.restype = wt.BOOL
k32.EndUpdateResourceW.argtypes = [wt.HANDLE, wt.BOOL]

RT_ICON = 3
RT_GROUP_ICON = 14
LOAD_LIBRARY_AS_DATAFILE = 0x00000002
ID = lambda value: ctypes.c_void_p(value & 0xFFFF if value < 0x10000 else value)


def read_ico(path):
    data = open(path, "rb").read()
    reserved, typ, count = struct.unpack_from("<HHH", data, 0)
    assert reserved == 0 and typ == 1, "not an ICO file"
    images = []
    for i in range(count):
        w, h, colors, _res, planes, bpp, size, offset = struct.unpack_from("<BBBBHHII", data, 6 + i * 16)
        images.append({"w": w, "h": h, "colors": colors, "planes": planes, "bpp": bpp, "data": data[offset:offset + size]})
    return images


def collect_ids(hmod, rtype):
    out = []

    def cb(h, t, name, _lp):
        out.append(name if name is not None else 0)
        return True

    fn = ENUM_PROC(cb)
    if not k32.EnumResourceNamesW(hmod, rtype, fn, None):
        raise OSError("EnumResourceNames failed: %d" % ctypes.get_last_error())
    return out


def collect_langs(hmod, rtype, rname):
    out = []

    def cb(h, t, name, lang, _lp):
        out.append(lang)
        return True

    fn = ENUM_LANG_PROC(cb)
    if not k32.EnumResourceLanguagesW(hmod, rtype, rname, fn, None):
        raise OSError("EnumResourceLanguages failed: %d" % ctypes.get_last_error())
    return out


def read_group(hmod, gid):
    hres = k32.FindResourceExW(hmod, RT_GROUP_ICON, ID(gid), 0)
    if not hres:
        return []
    size = k32.SizeofResource(hmod, hres)
    ptr = k32.LockResource(k32.LoadResource(hmod, hres))
    blob = ctypes.string_at(ptr, size)
    _, _, count = struct.unpack_from("<HHH", blob, 0)
    icon_ids = []
    for i in range(count):
        _, _, _, _, _, _, _, icon_id = struct.unpack_from("<BBBBHHIH", blob, 6 + i * 14)
        icon_ids.append(icon_id)
    return icon_ids


def main():
    exe, ico_path = sys.argv[1], sys.argv[2]
    images = read_ico(ico_path)

    hmod = k32.LoadLibraryExW(exe, None, LOAD_LIBRARY_AS_DATAFILE)
    if not hmod:
        raise OSError("LoadLibraryEx failed: %d" % ctypes.get_last_error())
    try:
        group_ids = collect_ids(hmod, RT_GROUP_ICON)
        tree = []  # (gid, [langs], [icon ids], [icon langs per id])
        for gid in group_ids:
            langs = collect_langs(hmod, RT_GROUP_ICON, ID(gid))
            icon_ids = read_group(hmod, gid)
            icon_langs = {iid: collect_langs(hmod, RT_ICON, ID(iid)) for iid in icon_ids}
            tree.append((gid, langs, icon_ids, icon_langs))
    finally:
        k32.FreeLibrary(hmod)
    if not tree:
        raise RuntimeError("no RT_GROUP_ICON resources found in exe")
    for gid, langs, icon_ids, icon_langs in tree:
        print("group", gid, "langs", langs, "icons", icon_ids, {k: v for k, v in icon_langs.items()})

    hupd = k32.BeginUpdateResourceW(exe, False)
    if not hupd:
        raise OSError("BeginUpdateResource failed: %d" % ctypes.get_last_error())

    failures = []

    def upd(rtype, rid, lang, data):
        if data is None:
            r = k32.UpdateResourceW(hupd, rtype, ID(rid), lang, None, 0)
        else:
            buf = ctypes.create_string_buffer(data, len(data))
            r = k32.UpdateResourceW(hupd, rtype, ID(rid), lang, buf, len(data))
        if not r:
            print("  UpdateResource failed type=%s id=%s lang=%s err=%d" % (rtype, rid, lang, ctypes.get_last_error()))
            failures.append((rtype, rid, lang))
        return bool(r)

    try:
        # 1) remove old icon images + groups in every language variant
        for gid, langs, icon_ids, icon_langs in tree:
            for lang in langs or [0]:
                upd(RT_GROUP_ICON, gid, lang, None)
            for iid in icon_ids:
                for lang in icon_langs.get(iid) or [0]:
                    upd(RT_ICON, iid, lang, None)

        # 2) add new images (ids 1000..) in the group's primary language
        primary_lang = None
        for gid, langs, _icon_ids, _il in tree:
            primary_lang = (langs[0] if langs else 1033)
            break
        new_ids = []
        next_id = 1000
        for img in images:
            if upd(RT_ICON, next_id, primary_lang, img["data"]):
                new_ids.append(next_id)
                next_id += 1

        # 3) write the group directory
        grp = bytearray(struct.pack("<HHH", 0, 1, len(new_ids)))
        for img, iid in zip(images, new_ids):
            grp += struct.pack(
                "<BBBBHHIH",
                img["w"] if img["w"] < 256 else 0,
                img["h"] if img["h"] < 256 else 0,
                img["colors"], 0, img["planes"] or 1, img["bpp"] or 32, len(img["data"]), iid,
            )
        for gid, langs, _icon_ids, _il in tree:
            upd(RT_GROUP_ICON, gid, primary_lang, bytes(grp))
        if failures:
            raise OSError("one or more UpdateResource calls failed")
        if not k32.EndUpdateResourceW(hupd, False):
            raise OSError("EndUpdateResource failed: %d" % ctypes.get_last_error())
    except Exception:
        k32.EndUpdateResourceW(hupd, True)
        raise
    print("icon group replaced in", exe, "with", len(images), "sizes, lang", primary_lang)


if __name__ == "__main__":
    main()
