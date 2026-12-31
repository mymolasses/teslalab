#!/usr/bin/env python3
"""
build_teslahook.py — 在 macOS 上零外部链接器依赖构建标准 x86_64 Linux ELF64 ET_DYN (.so)
流程：
  1. 调用 Apple clang (`-target x86_64-unknown-linux-gnu -fPIC -O2 -fno-plt -c`) 编译 libteslahook.c -> .o
  2. 解析 ELF64 .o 的 .text / .rodata* / .symtab / .rela.text
  3. 封装为带标准 PT_LOAD (RX + RW) + PT_DYNAMIC + .dynsym + .dynstr + .hash + .rela.dyn + .got 的 ELF64 .so
     （依赖 libdl.so.2，仅 1 个 R_X86_64_GLOB_DAT 重定位指向 dlsym）
"""
import os
import struct
import subprocess
import sys

ROOT = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.join(ROOT, "libteslahook.c")
OBJ = os.path.join(ROOT, "libteslahook.o")
OUT = os.path.abspath(os.path.join(ROOT, "..", "..", "deploy", "lib", "libteslahook.so"))

def align_up(v, a):
    return (v + a - 1) & ~(a - 1)

def elf_hash(name_bytes):
    h = 0
    for b in name_bytes:
        h = ((h << 4) + b) & 0xffffffff
        g = h & 0xf0000000
        if g:
            h ^= (g >> 24)
        h &= ~g
    return h

def compile_obj():
    cmd = [
        "clang",
        "-target", "x86_64-unknown-linux-gnu",
        "-fPIC", "-O2", "-fno-plt", "-fno-stack-protector",
        "-fno-asynchronous-unwind-tables", "-fno-unwind-tables",
        "-fvisibility=hidden",
        "-c", SRC, "-o", OBJ,
    ]
    subprocess.check_call(cmd)

def parse_obj(path):
    with open(path, "rb") as f:
        data = f.read()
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

    # Parse symtab
    symtab = sec_by_name[".symtab"]
    strtab = secs[symtab["link"]]["data"]
    syms = []
    for p in range(0, symtab["size"], symtab["entsize"]):
        st_name, st_info, st_other, st_shndx, st_value, st_size = struct.unpack_from("<IBBHQQ", symtab["data"], p)
        end = strtab.index(b"\x00", st_name)
        sname = strtab[st_name:end].decode("utf-8", "ignore")
        syms.append({
            "name": sname,
            "bind": st_info >> 4,
            "type": st_info & 0xf,
            "vis": st_other & 3,
            "shndx": st_shndx,
            "value": st_value,
            "size": st_size,
        })

    return secs, sec_by_name, syms

def build_so():
    compile_obj()
    secs, sec_by_name, syms = parse_obj(OBJ)

    # Collect allocatable RX sections (.text + .rodata*)
    rx_secs = []
    for s in secs:
        if s["name"] == ".text" or s["name"].startswith(".rodata"):
            if s["size"] > 0:
                rx_secs.append(s)

    # Identify exported global functions and undefined externs (dlsym)
    exported = []
    externs = []
    for i, sym in enumerate(syms):
        if sym["bind"] == 1 and sym["shndx"] != 0 and sym["vis"] == 0 and sym["type"] == 2:
            exported.append((i, sym))
        elif sym["bind"] == 1 and sym["shndx"] == 0 and sym["name"]:
            externs.append((i, sym))

    assert len(exported) == 33, f"Expected 33 exported hooks, got {len(exported)}: {[s['name'] for _, s in exported]}"
    assert [s["name"] for _, s in externs] == ["dlsym"], f"Unexpected externs: {[s['name'] for _, s in externs]}"

    # Build .dynstr
    dynstr = bytearray(b"\x00")
    def add_str(s):
        off = len(dynstr)
        dynstr.extend(s.encode("ascii") + b"\x00")
        return off

    soname_off = add_str("libteslahook.so")
    needed_off = add_str("libdl.so.2")

    # dynsym: [0]=NULL, [1]=dlsym (UND), [2..11]=exported funcs
    dynsym_entries = [(0, 0, 0, 0, 0, 0)]  # NULL
    dlsym_str_off = add_str("dlsym")
    dynsym_entries.append((dlsym_str_off, (1 << 4) | 2, 0, 0, 0, 0))  # STB_GLOBAL, STT_FUNC, SHN_UNDEF

    exp_str_offs = {}
    for _, sym in exported:
        exp_str_offs[sym["name"]] = add_str(sym["name"])

    # Layout RX segment (page 0, vaddr = file_off = 0)
    # ELF header (64) + 4 PHDRs (4 * 56 = 224) -> offset 288 -> align 16 = 0x120
    cur = 0x120

    # .hash (SysV hash table: nbucket, nchain, buckets[], chains[])
    nsyms = 2 + len(exported)
    nbucket = 11
    buckets = [0] * nbucket
    chains = [0] * nsyms
    # Insert symbols 1..nsyms-1
    sym_names_for_hash = [None, b"dlsym"] + [s["name"].encode("ascii") for _, s in exported]
    for idx in range(1, nsyms):
        b = elf_hash(sym_names_for_hash[idx]) % nbucket
        chains[idx] = buckets[b]
        buckets[b] = idx
    hash_bytes = struct.pack("<II", nbucket, nsyms) + struct.pack(f"<{nbucket}I", *buckets) + struct.pack(f"<{nsyms}I", *chains)
    hash_va = cur
    cur = align_up(cur + len(hash_bytes), 8)

    # .dynsym placeholder (filled after .text VA known)
    dynsym_va = cur
    dynsym_sz = nsyms * 24
    cur = align_up(cur + dynsym_sz, 8)

    # .dynstr
    dynstr_va = cur
    cur = align_up(cur + len(dynstr), 8)

    # .rela.dyn (1 entry: R_X86_64_GLOB_DAT for dlsym GOT slot)
    rela_va = cur
    rela_sz = 24
    cur = align_up(cur + rela_sz, 16)

    # Place RX sections (.text, .rodata*)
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

    # Layout RW segment on next page (0x1000 boundary)
    rw_off = align_up(rx_end, 0x1000)
    rw_va = rw_off  # 1:1 file_off == vaddr

    # .got (1 qword for dlsym)
    got_va = rw_va
    got_sz = 8
    rw_cur = align_up(rw_va + got_sz, 16)

    # .dynamic
    dyn_va = rw_cur
    dyn_entries = [
        (1, needed_off),      # DT_NEEDED (libdl.so.2)
        (14, soname_off),     # DT_SONAME
        (4, hash_va),         # DT_HASH
        (5, dynstr_va),       # DT_STRTAB
        (6, dynsym_va),       # DT_SYMTAB
        (10, len(dynstr)),    # DT_STRSZ
        (11, 24),             # DT_SYMENT
        (7, rela_va),         # DT_RELA
        (8, rela_sz),         # DT_RELASZ
        (9, 24),              # DT_RELAENT
        (0, 0),               # DT_NULL
    ]
    dyn_bytes = b"".join(struct.pack("<qQ", t, v) for t, v in dyn_entries)
    rw_cur += len(dyn_bytes)
    rw_end = rw_cur

    # Apply relocations inside .text (.rela.text)
    if ".rela.text" in sec_by_name:
        rela_text = sec_by_name[".rela.text"]
        text_sec = sec_by_name[".text"]
        text_base_va = sec_va[text_sec["idx"]]
        text_in_blob = text_base_va - rx_blob_start
        for p in range(0, rela_text["size"], rela_text["entsize"]):
            r_offset, r_info, r_addend = struct.unpack_from("<QQq", rela_text["data"], p)
            sym_idx = r_info >> 32
            rtype = r_info & 0xffffffff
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

    # Fill .dynsym with real VAs
    for _, sym in exported:
        va = sec_va[sym["shndx"]] + sym["value"]
        dynsym_entries.append((exp_str_offs[sym["name"]], (1 << 4) | 2, 0, 1, va, sym["size"]))
    dynsym_bytes = b"".join(struct.pack("<IBBHQQ", *e) for e in dynsym_entries)

    # .rela.dyn: R_X86_64_GLOB_DAT (6) for dynsym index 1 (dlsym) at got_va
    rela_bytes = struct.pack("<QQq", got_va, (1 << 32) | 6, 0)

    # Assemble ELF64 file
    out = bytearray(rw_end)

    # ELF64 header
    e_ident = b"\x7fELF\x02\x01\x01\x00" + b"\x00" * 8
    struct.pack_into(
        "<16sHHIQQQIHHHHHH", out, 0,
        e_ident,
        3,       # ET_DYN
        62,      # EM_X86_64
        1,       # EV_CURRENT
        0,       # e_entry
        64,      # e_phoff
        0,       # e_shoff (no section headers needed by ld.so)
        0,       # e_flags
        64,      # e_ehsize
        56,      # e_phentsize
        4,       # e_phnum (LOAD RX, LOAD RW, DYNAMIC, GNU_STACK)
        64,      # e_shentsize
        0,       # e_shnum
        0,       # e_shstrndx
    )

    # PHDR 0: PT_LOAD RX
    struct.pack_into("<IIQQQQQQ", out, 64, 1, 5, 0, 0, 0, rx_end, rx_end, 0x1000)
    # PHDR 1: PT_LOAD RW
    struct.pack_into("<IIQQQQQQ", out, 64 + 56, 1, 6, rw_off, rw_va, rw_va, rw_end - rw_off, rw_end - rw_off, 0x1000)
    # PHDR 2: PT_DYNAMIC
    struct.pack_into("<IIQQQQQQ", out, 64 + 112, 2, 6, dyn_va, dyn_va, dyn_va, len(dyn_bytes), len(dyn_bytes), 8)
    # PHDR 3: PT_GNU_STACK (RW, non-executable stack)
    struct.pack_into("<IIQQQQQQ", out, 64 + 168, 0x6474e551, 6, 0, 0, 0, 0, 0, 16)

    out[hash_va:hash_va + len(hash_bytes)] = hash_bytes
    out[dynsym_va:dynsym_va + len(dynsym_bytes)] = dynsym_bytes
    out[dynstr_va:dynstr_va + len(dynstr)] = dynstr
    out[rela_va:rela_va + len(rela_bytes)] = rela_bytes
    out[rx_blob_start:rx_blob_start + len(rx_blob)] = rx_blob
    out[dyn_va:dyn_va + len(dyn_bytes)] = dyn_bytes

    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, "wb") as f:
        f.write(out)
    os.chmod(OUT, 0o755)
    print(f"Built {OUT} ({len(out)} bytes, {len(exported)} exported hooks)")

if __name__ == "__main__":
    build_so()
