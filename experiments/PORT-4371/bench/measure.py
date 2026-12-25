#!/usr/bin/env python3
"""Compare commands by time, peak memory and disk writes.

measure.py --input FILE [--copies N] [-n RUNS] [--floor] NAME=COMMAND...

In a command, {in} is the input and {out} a directory of its own. With --copies, the input is
a project of N renamed copies of FILE's sources, held in memory and passed by descriptor. Runs are interleaved. The first run of
each command fills an empty directory and is reported apart as "cold"; later runs are
rebuilds of unchanged input. With --floor, the smallest RLIMIT_DATA under which each command
still succeeds is found by bisection. That limit covers private writable memory, which is
what a board without swap runs out of; file pages can be dropped and are not covered.
"""

import argparse
import json
import os
import re
import resource
import shlex
import signal
import statistics
import tempfile
import time

MIB = 1 << 20


def enlarge(file, copies):
    """Repeat the sources of a compiler output under different names, without using the disk."""
    with open(file, encoding="utf-8") as stream:
        document = json.load(stream)
    document = document.get("output", document)
    parts = {name: json.dumps(document[name], separators=(",", ":"))[1:-1] for name in ("contracts", "sources")}
    memory = os.memfd_create("input")
    os.set_inheritable(memory, True)
    with os.fdopen(os.dup(memory), "w", encoding="utf-8") as stream:
        for index, (name, text) in enumerate(parts.items()):
            stream.write(("," if index else "{") + json.dumps(name) + ":{")
            for copy in range(copies):
                stream.write("," if copy else "")
                # Source names are the only strings with this prefix that are object keys.
                stream.write(text.replace('"@openzeppelin/contracts/', f'"copy{copy}/'))
            stream.write("}")
        stream.write("}")
    return f"/proc/self/fd/{memory}", os.fstat(memory).st_size


def run(command, out, limit=None):
    argv = [part.replace("{out}", out) for part in command]
    reader, writer = os.pipe()
    start = time.monotonic()
    pid = os.fork()
    if pid == 0:
        try:
            resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
            if limit:
                resource.setrlimit(resource.RLIMIT_DATA, (limit, limit))
            null = os.open(os.devnull, os.O_WRONLY)
            os.dup2(writer, 1)
            if limit is not None:
                os.dup2(null, 2)
                # Node can hang instead of failing when a thread cannot get memory.
                signal.alarm(20)
            os.execvp(argv[0], argv)
        finally:
            os._exit(127)
    os.close(writer)
    with os.fdopen(reader) as stream:
        printed = re.search(r'"peakKiB":(\d+)', stream.read())
    _, status, usage = os.wait4(pid, 0)
    wall = (time.monotonic() - start) * 1000
    # ru_maxrss starts at the size of this interpreter, which hides programs smaller than it.
    # Those have to print their own VmHWM.
    peak = int(printed[1]) if printed else usage.ru_maxrss
    return {
        "ok": status == 0,
        "wall_ms": wall,
        "cpu_ms": (usage.ru_utime + usage.ru_stime) * 1000,
        "peak_mib": peak / 1024,
        "written_mib": usage.ru_oublock * 512 / MIB,
    }


def floor(command, out):
    low, high = 0, 64 * MIB
    while not run(command, out, high)["ok"]:
        low, high = high, high * 2
        if high > 16384 * MIB:
            return None
    while high - low > max(64 * 1024, high // 64):
        middle = (low + high) // 2
        if run(command, out, middle)["ok"]:
            high = middle
        else:
            low = middle
    return high / MIB


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--input", required=True)
    parser.add_argument("--copies", type=int, default=0)
    parser.add_argument("-n", type=int, default=7)
    parser.add_argument("--floor", action="store_true")
    parser.add_argument("commands", nargs="+", metavar="NAME=COMMAND")
    options = parser.parse_args()
    source, size = options.input, os.path.getsize(options.input)
    if options.copies:
        source, size = enlarge(options.input, options.copies)
    print("input MiB:", round(size / MIB, 1))
    commands = {}
    for text in options.commands:
        name, _, command = text.partition("=")
        commands[name] = shlex.split(command.replace("{in}", source))
    root = tempfile.mkdtemp(prefix="measure-")
    outs = {name: os.path.join(root, name) for name in commands}
    samples = {name: [] for name in commands}
    for _ in range(options.n + 1):
        for name, command in commands.items():
            os.makedirs(outs[name], exist_ok=True)
            sample = run(command, outs[name])
            samples[name].append(sample)
    print("load average:", os.getloadavg())
    for name, (cold, *warm) in samples.items():
        if not all(sample["ok"] for sample in samples[name]):
            print(json.dumps({"name": name, "failed": True, "peak_mib": round(cold["peak_mib"], 1)}))
            continue
        row = {"name": name, "n": len(warm)}
        for key in ("wall_ms", "cpu_ms", "peak_mib"):
            values = [sample[key] for sample in warm]
            row[key] = [round(value, 2) for value in (statistics.median(values), min(values), max(values))]
        row["cold_written_mib"] = round(cold["written_mib"], 2)
        row["rebuild_written_mib"] = round(statistics.median(sample["written_mib"] for sample in warm), 2)
        if options.floor:
            row["floor_mib"] = floor(commands[name], outs[name])
        print(json.dumps(row))


if __name__ == "__main__":
    main()
