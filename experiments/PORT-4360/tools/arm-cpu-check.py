"""Runs the first instructions of an ARM addon on emulated CPUs, to see which ones can execute it at all.

    python3 -m pip download --no-deps unicorn==2.1.4      # then unzip the wheel into <dir>
    python3 tools/arm-cpu-check.py <dir> <addon.node>

The addon is entered at `napi_register_module_v1` with a dummy environment. A run ends at the first call
into libc or Node, which is not emulated, or at an instruction that the CPU does not have. This checks the
instruction set only. It does not show that the addon works, and it says nothing about speed.
"""
import struct
import sys

sys.path.insert(0, sys.argv[1])
from unicorn import UC_ARCH_ARM, UC_HOOK_CODE, UC_MODE_ARM, Uc, UcError  # noqa: E402
from unicorn import arm_const as arm  # noqa: E402

BASE, STACK, IMPORTS, PAGE = 0x10000000, 0x70000000, 0x60000000, 0x1000
CPUS = [
    ("ARM1176 (ARMv6: Raspberry Pi 1, Zero)", arm.UC_CPU_ARM_1176),
    ("Cortex-A7 (ARMv7: Raspberry Pi 2)", arm.UC_CPU_ARM_CORTEX_A7),
    ("Cortex-A15 (ARMv7)", arm.UC_CPU_ARM_CORTEX_A15),
]


def text(data, at):
    return data[at:data.index(b"\0", at)].decode()


def load(data):
    """Returns the memory image, the entry address and the imported function names by slot address."""
    offset, = struct.unpack_from("<I", data, 28)
    size, count = struct.unpack_from("<HH", data, 42)
    segments = [struct.unpack_from("<8I", data, offset + i * size) for i in range(count)]
    loads = [s for s in segments if s[0] == 1]
    image = bytearray((max(s[2] + s[5] for s in loads) + PAGE) & -PAGE)
    for _, start, address, _, length, *_ in loads:
        image[address:address + length] = data[start:start + length]
    dynamic = next(s for s in segments if s[0] == 2)
    tags = dict(struct.iter_unpack("<II", data[dynamic[1]:dynamic[1] + dynamic[4]]))
    names, symbols = tags[5], tags[6]
    imports, entry = {}, None

    def symbol(index):
        name, value, _, _, _, section = struct.unpack_from("<IIIBBH", image, symbols + 16 * index)
        return text(image, names + name), value, section

    for table, length in ((tags.get(17), tags.get(18)), (tags.get(23), tags.get(2))):
        for at in range(table or 0, (table or 0) + (length or 0), 8):
            slot, info = struct.unpack_from("<II", image, at)
            kind = info & 0xFF
            addend, = struct.unpack_from("<I", image, slot)
            if kind == 23:  # R_ARM_RELATIVE
                struct.pack_into("<I", image, slot, BASE + addend)
            elif kind in (2, 21, 22):  # R_ARM_ABS32, GLOB_DAT, JUMP_SLOT
                name, value, section = symbol(info >> 8)
                target = BASE + value if section else IMPORTS + 4 * len(imports)
                if not section:
                    imports[target] = name
                struct.pack_into("<I", image, slot, target)
    index = 0
    while entry is None:
        name, value, section = symbol(index)
        if section and name == "napi_register_module_v1":
            entry = BASE + value
        index += 1
    return image, entry, imports


def run(cpu, image, entry, imports):
    machine = Uc(UC_ARCH_ARM, UC_MODE_ARM)
    machine.ctl_set_cpu_model(cpu)
    machine.mem_map(BASE, len(image))
    machine.mem_write(BASE, bytes(image))
    machine.mem_map(STACK, 0x100000)
    machine.mem_map(IMPORTS, 0x10000)
    machine.reg_write(arm.UC_ARM_REG_SP, STACK + 0xF0000)
    machine.reg_write(arm.UC_ARM_REG_C1_C0_2, 0xF << 20)  # allow VFP, as Linux does
    machine.reg_write(arm.UC_ARM_REG_FPEXC, 1 << 30)
    state = {"count": 0, "at": 0, "size": 0, "import": None}

    def step(emulator, address, size, _):
        if address >= IMPORTS and address < IMPORTS + 0x10000:
            state["import"] = imports.get(address & ~1, "?")
            emulator.emu_stop()
            return
        state["count"] += 1
        state["at"], state["size"] = address, size

    machine.hook_add(UC_HOOK_CODE, step)
    try:
        machine.emu_start(entry, 0, count=1_000_000)
    except UcError as error:
        code = bytes(machine.mem_read(state["at"], 4)).hex()
        return False, f"{error} at +{state['at'] - BASE:#x} (bytes {code}) after {state['count'] - 1} instructions"
    return True, f"ran {state['count']} instructions, then called {state['import']}"


def main():
    with open(sys.argv[2], "rb") as file:
        data = file.read()
    if data[:5] != b"\x7fELF\x01" or struct.unpack_from("<H", data, 18)[0] != 40:
        sys.exit("not a 32-bit ARM ELF file")
    image, entry, imports = load(data)
    for name, cpu in CPUS:
        runs, detail = run(cpu, image, entry, imports)
        print(f"{'executes' if runs else 'STOPS   '}  {name}: {detail}")


main()
