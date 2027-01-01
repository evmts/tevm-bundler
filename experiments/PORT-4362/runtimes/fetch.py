#!/usr/bin/env python3
"""Fetches the four Node runtimes that the experiment is tested on, without a container engine.

    python3 fetch.py <directory>

Node comes from the `nodejs-wheel-binaries` wheels on PyPI. musl, glibc, and qemu-user come from the
Ubuntu archive. Every download is pinned by SHA-256. Needs `dpkg-deb`. Installs nothing.
"""

import hashlib
import pathlib
import shutil
import subprocess
import sys
import urllib.request
import zipfile

UBUNTU = "http://archive.ubuntu.com/ubuntu/pool/"
PORTS = "http://ports.ubuntu.com/ubuntu-ports/pool/"
NODE = "24.19.0"
WHEELS = {
    "arm64-musl": ("musllinux_1_2_aarch64", "352e048ab4dd35e7de5f338d1cc4fcbf77a0e93da30bf7336a8217ee246b31d7"),
    "x64-musl": ("musllinux_1_2_x86_64", "28d078b2ced9e2069516e652dc4b1380e7a1a7f2d3934eccd1611586d283ba4c"),
    "arm64-gnu": ("manylinux_2_28_aarch64", "4e029dadfae1295876063c96b236f673487e8c27379fe146c1e2250283520227"),
    "x64-gnu": ("manylinux_2_28_x86_64", "4196a947bcc883f2003ab101762d729f3e99b5e86b75bd09151563403e2eceb8"),
}
DEBS = {
    "musl-x64": (UBUNTU + "universe/m/musl/musl_1.2.4-2_amd64.deb", "9f0883c20b4b746e05e947bafd99cb933f5494ffaaa6fcd360cbe1fbcf264883"),
    "musl-arm64": (PORTS + "universe/m/musl/musl_1.2.4-2_arm64.deb", "79a04df7e8f54c74720ad474c04966204c03370654f4a43bec2968e80821e39f"),
    "qemu": (UBUNTU + "universe/q/qemu/qemu-user-static_8.2.2+ds-0ubuntu1_amd64.deb", "83ad62bfe0e28a5645cb6a40d8b99e7a629fdac9e1a9cea9949d1c59a01322c7"),
    "libc6": (PORTS + "main/g/glibc/libc6_2.39-0ubuntu8_arm64.deb", "04d7cb73e608b41713b63ef915577f7f5d75e95b1b33174e82e05687fdb6cfaf"),
    "libgcc": (PORTS + "main/g/gcc-14/libgcc-s1_14-20240412-0ubuntu1_arm64.deb", "bb1c262f2ac9aeb357d3344a06f22f1057306694f6200896775a03ecced08b13"),
    "libstdcxx": (PORTS + "main/g/gcc-14/libstdc++6_14-20240412-0ubuntu1_arm64.deb", "cd9ad360c8eee25e1fd9869303f4782eeaa47723594e85631c3def7ec42c3b08"),
}


def download(url: str, target: pathlib.Path, digest: str) -> pathlib.Path:
    if not target.exists():
        with urllib.request.urlopen(url, timeout=300) as response:
            target.write_bytes(response.read())
    actual = hashlib.sha256(target.read_bytes()).hexdigest()
    if actual != digest:
        raise SystemExit(f"{target} has SHA-256 {actual}, expected {digest}")
    return target


def wheel_url(name: str) -> str:
    with urllib.request.urlopen("https://pypi.org/simple/nodejs-wheel-binaries/", timeout=60) as response:
        page = response.read().decode()
    link = next(part for part in page.split('href="')[1:] if f"/{name}#" in part)
    return link.split("#")[0]


def main(root: pathlib.Path) -> None:
    cache = root / "downloads"
    cache.mkdir(parents=True, exist_ok=True)
    unpacked = {}
    for name, (url, digest) in DEBS.items():
        archive = download(url, cache / url.rsplit("/", 1)[1], digest)
        unpacked[name] = root / "unpacked" / name
        if not unpacked[name].exists():
            unpacked[name].mkdir(parents=True)
            subprocess.run(["dpkg-deb", "-x", archive, unpacked[name]], check=True)
    for runtime, (tag, digest) in WHEELS.items():
        system = root / runtime
        if system.exists():
            continue
        name = f"nodejs_wheel_binaries-{NODE}-py2.py3-none-{tag}.whl"
        wheel = download(wheel_url(name), cache / name, digest)
        for directory in ("w", "proc", "dev", "tmp", "etc", "lib", "usr/bin", "usr/local"):
            (system / directory).mkdir(parents=True, exist_ok=True)
        with zipfile.ZipFile(wheel) as archive:
            for member in archive.namelist():
                if member.startswith("nodejs_wheel/bin/node"):
                    (system / "usr/local/bin").mkdir(exist_ok=True)
                    (system / "usr/local/bin/node").write_bytes(archive.read(member))
                elif member.startswith("nodejs_wheel_binaries.libs/") and not member.endswith("/"):
                    # The wheel's run path is $ORIGIN/../../nodejs_wheel_binaries.libs.
                    (system / "usr/nodejs_wheel_binaries.libs").mkdir(exist_ok=True)
                    (system / "usr" / member).write_bytes(archive.read(member))
        shutil.copy(unpacked["qemu"] / "usr/bin/qemu-aarch64-static", system / "usr/bin")
        if runtime.endswith("musl"):
            deb, triple, loader = {
                "x64-musl": ("musl-x64", "x86_64-linux-musl", "ld-musl-x86_64.so.1"),
                "arm64-musl": ("musl-arm64", "aarch64-linux-musl", "ld-musl-aarch64.so.1"),
            }[runtime]
            shutil.copy(unpacked[deb] / "lib" / triple / "libc.so", system / "lib" / loader)
            # napi-rs loaders look for the word "musl" in this file. Alpine ships the same script.
            (system / "usr/bin/ldd").write_text(f'#!/bin/sh\nexec /lib/{loader} --list "$@"\n')
        elif runtime == "arm64-gnu":
            libraries = system / "lib/aarch64-linux-gnu"
            libraries.mkdir()
            for deb in ("libc6", "libgcc", "libstdcxx"):
                for library in (unpacked[deb] / "usr/lib/aarch64-linux-gnu").glob("*.so.[0-9]*"):
                    shutil.copy(library, libraries / library.name)
            shutil.copy(libraries / "ld-linux-aarch64.so.1", system / "lib")
        print(system)


if __name__ == "__main__":
    main(pathlib.Path(sys.argv[1]).resolve())
