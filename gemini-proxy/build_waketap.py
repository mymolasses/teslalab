#!/usr/bin/env python3
"""Build x86_64 Linux ELF64 shared library libwaketap.so on macOS using Apple clang."""
import os
import struct
import subprocess

ROOT = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.join(ROOT, "libwaketap.c")
OBJ = os.path.join(ROOT, "libwaketap.o")
OUT = os.path.abspath(os.path.join(ROOT, "..", "deploy", "gemini-proxy", "libwaketap.so"))


def align_up(v, a):
    return (v + a - 1) & ~(a - 1)


def elf_hash(name_bytes):
    h = 0
    for b in name_bytes:
        h = ((h << 4) + b) & 0xFFFFFFFF
        g = h & 0xF0000000
        if g:
            h ^= g >> 24
        h &= ~g
    return h


def compile_obj():
    subprocess.check_call([
        "clang",
        "-target", "x86_64-unknown-linux-gnu",
        "-fPIC", "-O2", "-fno-plt", "-fno-stack-protector",
        "-fno-asynchronous-unwind-tables", "-fno-unwind-tables",
        "-fvisibility=hidden",
        "-c", SRC, "-o", OBJ,
    ])


def parse_obj(path):
    data = open(path, "rb").read()
    e_shoff = struct.unpack_from("<Q", data, 40)[0]
    e_shentsize, e_shnum, e_shstrndx = struct.unpack_from("<HHH", data, 58)
    shstr_off = struct.unpack_from("<Q", data, e_shoff + e_shstrndx * e_shentsize + 24)[0]
    secs = []
    sec_by_name = {}
    for i in range(e_shnum):
        off = e_shoff + i * e_shentsize
        fields = struct.unpack_from("<IIQQQQIIQQ", data, off)
        sh_name, sh_type, sh_flags, sh_addr, sh_offset, sh_size, sh_link, sh_info, sh_addralign, sh_entsize = fields
        end = data.index(b"\x00", shstr_off + sh_name)
        name = data[shstr_off + sh_name:end].decode("utf-8", "ignore")
        s = {
            "idx": i, "name": name, "type": sh_type, "flags": sh_flags,
            "offset": sh_offset, "size": sh_size, "link": sh_link,
            "info": sh_info, "align": max(1, sh_addralign), "entsize": sh_entsize,
            "data": data[sh_offset:sh_offset + sh_size] if sh_type != 8 else b"\x00" * sh_size,
        }
        secs.append(s)
        sec_by_name[name] = s
    symtab = sec_by_name[".symtab"]
    strtab = secs[symtab["link"]]["data"]
    syms = []
    for p in range(0, symtab["size"], symtab["entsize"]):
        st_name, st_info, st_other, st_shndx, st_value, st_size = struct.unpack_from("<IBBHQQ", symtab["data"], p)
        end = strtab.index(b"\x00", st_name)
        sname = strtab[st_name:end].decode("utf-8", "ignore")
        syms.append({
            "name": sname, "bind": st_info >> 4, "type": st_info & 0xF,
            "vis": st_other & 3, "shndx": st_shndx, "value": st_value, "size": st_size,
        })
    return secs, sec_by_name, syms


def build_so():
    compile_obj()
    secs, sec_by_name, syms = parse_obj(OBJ)

    rx_secs = [s for s in secs if (s["name"] == ".text" or s["name"].startswith(".rodata")) and s["size"] > 0]
    rw_secs = [s for s in secs if (s["name"].startswith(".data") or s["name"] == ".bss") and s["size"] > 0]

    exported = []
    externs = []
    for i, sym in enumerate(syms):
        if sym["bind"] == 1 and sym["shndx"] != 0 and sym["vis"] == 0 and sym["type"] == 2:
            exported.append((i, sym))
        elif sym["bind"] == 1 and sym["shndx"] == 0 and sym["name"]:
            externs.append((i, sym))

    assert [s["name"] for _, s in exported] == ["snd_pcm_readi"], f"Unexpected exports: {[s['name'] for _, s in exported]}"
    assert [s["name"] for _, s in externs] == ["dlsym"], f"Unexpected externs: {[s['name'] for _, s in externs]}"

    dynstr = bytearray(b"\x00")
    def add_str(s):
        off = len(dynstr)
        dynstr.extend(s.encode("ascii") + b"\x00")
        return off

    soname_off = add_str("libwaketap.so")
    needed_off = add_str("libdl.so.2")
    dlsym_str_off = add_str("dlsym")
    exp_str_offs = {sym["name"]: add_str(sym["name"]) for _, sym in exported}

    cur = 0x120
    nsyms = 2 + len(exported)
    nbucket = 3
    buckets = [0] * nbucket
    chains = [0] * nsyms
    sym_names_for_hash = [None, b"dlsym"] + [s["name"].encode("ascii") for _, s in exported]
    for idx in range(1, nsyms):
        b = elf_hash(sym_names_for_hash[idx]) % nbucket
        chains[idx] = buckets[b]
        buckets[b] = idx
    hash_bytes = struct.pack("<II", nbucket, nsyms) + struct.pack(f"<{nbucket}I", *buckets) + struct.pack(f"<{nsyms}I", *chains)
    hash_va = cur
    cur = align_up(cur + len(hash_bytes), 8)

    dynsym_va = cur
    dynsym_sz = nsyms * 24
    cur = align_up(cur + dynsym_sz, 8)

    dynstr_va = cur
    cur = align_up(cur + len(dynstr), 8)

    rela_va = cur
    rela_sz = 24
    cur = align_up(cur + rela_sz, 16)

    sec_va = {}
    rx_blob_start = cur
    rx_blob = bytearray()
    for s in rx_secs:
        pad = align_up(cur, s["align"]) - cur
        rx_blob.extend(b"\x00" * pad)
        cur += pad
        sec_va[s["idx"]] = cur
        rx_blob.extend(s["data"])
        cur += len(s["data"])
    rx_end = cur

    rw_off = align_up(rx_end, 0x1000)
    rw_va = rw_off
    got_va = rw_va
    got_sz = 8
    rw_cur = align_up(rw_va + got_sz, 16)

    dyn_va = rw_cur
    dyn_entries = [
        (1, needed_off), (14, soname_off),
        (4, hash_va), (5, dynstr_va), (6, dynsym_va),
        (10, len(dynstr)), (11, 24),
        (7, rela_va), (8, rela_sz), (9, 24),
        (0, 0),
    ]
    dyn_bytes = b"".join(struct.pack("<qQ", t, v) for t, v in dyn_entries)
    rw_cur += len(dyn_bytes)

    rw_extra = bytearray()
    rw_extra_start = rw_cur
    for s in rw_secs:
        pad = align_up(rw_cur, s["align"]) - rw_cur
        rw_extra.extend(b"\x00" * pad)
        rw_cur += pad
        sec_va[s["idx"]] = rw_cur
        rw_extra.extend(s["data"])
        rw_cur += len(s["data"])
    rw_end = rw_cur

    if ".rela.text" in sec_by_name:
        rela_text = sec_by_name[".rela.text"]
        text_sec = sec_by_name[".text"]
        text_base_va = sec_va[text_sec["idx"]]
        text_in_blob = text_base_va - rx_blob_start
        for p in range(0, rela_text["size"], rela_text["entsize"]):
            r_offset, r_info, r_addend = struct.unpack_from("<QQq", rela_text["data"], p)
            sym_idx = r_info >> 32
            rtype = r_info & 0xFFFFFFFF
            sym = syms[sym_idx]
            patch_pos = text_in_blob + r_offset
            pc_va = text_base_va + r_offset
            if rtype in (2, 4):  # R_X86_64_PC32 / R_X86_64_PLT32
                assert sym["shndx"] in sec_va, f"Unresolved PC32 sym: {sym}"
                target_va = sec_va[sym["shndx"]] + sym["value"]
                rel = target_va + r_addend - pc_va
                struct.pack_into("<i", rx_blob, patch_pos, rel)
            elif rtype in (9, 41, 42):  # GOTPCREL / GOTPCRELX / REX_GOTPCRELX
                assert sym["name"] == "dlsym", f"Unexpected GOT sym: {sym}"
                rel = got_va + r_addend - pc_va
                struct.pack_into("<i", rx_blob, patch_pos, rel)
            else:
                raise RuntimeError(f"Unsupported relocation type {rtype} for sym {sym}")

    dynsym_bytes = bytearray()
    dynsym_bytes.extend(struct.pack("<IBBHQQ", 0, 0, 0, 0, 0, 0))
    dynsym_bytes.extend(struct.pack("<IBBHQQ", dlsym_str_off, (1 << 4) | 2, 0, 0, 0, 0))
    for _, sym in exported:
        va = sec_va[sym["shndx"]] + sym["value"]
        dynsym_bytes.extend(struct.pack("<IBBHQQ", exp_str_offs[sym["name"]], (1 << 4) | 2, 0, 1, va, sym["size"]))

    rela_bytes = struct.pack("<QQq", got_va, (1 << 32) | 6, 0)  # R_X86_64_GLOB_DAT

    ehdr = struct.pack(
        "<16sHHIQQQIHHHHHH",
        b"\x7fELF\x02\x01\x01\x00" + b"\x00" * 8,
        3, 62, 1, 0, 64, 0, 0, 64, 56, 4, 0, 0, 0,
    )
    phdrs = b"".join([
        struct.pack("<IIQQQQQQ", 1, 5, 0, 0, 0, rx_end, rx_end, 0x1000),
        struct.pack("<IIQQQQQQ", 1, 6, rw_off, rw_va, rw_va, rw_end - rw_va, rw_end - rw_va, 0x1000),
        struct.pack("<IIQQQQQQ", 2, 6, dyn_va, dyn_va, dyn_va, len(dyn_bytes), len(dyn_bytes), 8),
        struct.pack("<IIQQQQQQ", 0x6474E551, 6, 0, 0, 0, 0, 0, 16),  # PT_GNU_STACK RW
    ])

    img = bytearray(rw_end)
    img[0:64] = ehdr
    img[64:64 + len(phdrs)] = phdrs
    img[hash_va:hash_va + len(hash_bytes)] = hash_bytes
    img[dynsym_va:dynsym_va + len(dynsym_bytes)] = dynsym_bytes
    img[dynstr_va:dynstr_va + len(dynstr)] = dynstr
    img[rela_va:rela_va + len(rela_bytes)] = rela_bytes
    img[rx_blob_start:rx_blob_start + len(rx_blob)] = rx_blob
    img[dyn_va:dyn_va + len(dyn_bytes)] = dyn_bytes
    img[rw_extra_start:rw_extra_start + len(rw_extra)] = rw_extra

    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, "wb") as f:
        f.write(img)
    os.chmod(OUT, 0o755)
    if os.path.exists(OBJ):
        os.remove(OBJ)
    print("BUILT:", OUT, len(img), "bytes")


if __name__ == "__main__":
    build_so()
