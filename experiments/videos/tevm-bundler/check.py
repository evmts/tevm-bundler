#!/usr/bin/env python3
"""Checks for the bundle.

python3 check.py                                     captions and layout
python3 check.py --source CHECKOUT                   also compare quoted code with the project
python3 check.py --videos DIR [--sheets DIR]         also probe and decode the rendered MP4s
"""
import argparse
import json
import re
import subprocess
from pathlib import Path

from PIL import Image, ImageChops, ImageStat

import engineering
import product
from kit import BAND, H, W, Clock, Stage, paint, timeline, wrap
from render import FPS, HERE, VIDEOS, frame_at, scenes_of, vtt

FAILURES = []


def expect(ok, message):
    if not ok:
        FAILURES.append(message)
        print("FAIL", message)


def check_captions(name):
    cues = timeline(scenes_of(name))
    total = sum(scene.seconds for scene in scenes_of(name))
    expect(45 <= total <= 90, f"{name}: duration {total}s is outside 45-90s")
    expect(cues[0][0] == 0 and abs(cues[-1][1] - total) < 1e-6, f"{name}: captions do not span the video")
    for (_, end, _), (start, _, _) in zip(cues, cues[1:]):
        expect(abs(end - start) < 1e-6, f"{name}: caption gap at {end}")
    rates = [len(text) / (end - start) for start, end, text in cues]
    for rate, (start, end, text) in zip(rates, cues):
        expect(rate <= 20, f"{name}: {rate:.1f} characters/s at {start}")
        wrap(text)
    path = HERE / "captions" / f"{name}.vtt"
    expect(path.exists() and path.read_text() == vtt(name), f"{name}: {path.name} is out of date")
    print(f"{name}: {total}s, {len(cues)} cues, full coverage, fastest {max(rates):.1f} characters/s")


def check_layout(name):
    """Paint every scene twice a second and test every text box."""
    sampled = 0
    for index, scene in enumerate(scenes_of(name)):
        for tick in range(int(scene.seconds * 2) + 1):
            t = min(tick / 2, scene.seconds - 1 / FPS)
            stage, _, content = paint(scene, t)
            sampled += 1
            where = f"{name} scene {index + 1} at {t:.1f}s"
            for i, (box, text) in enumerate(stage.boxes):
                bottom = BAND if i < content else H
                top = 0 if i < content else BAND
                expect(box[0] >= 20 and box[2] <= W - 20 and box[1] >= top and box[3] <= bottom,
                       f"{where}: clipped {text!r}")
            boxes = stage.boxes[:content]
            for i, (a, text) in enumerate(boxes):
                for b, other in boxes[i + 1:]:
                    overlap = min(a[2], b[2]) - max(a[0], b[0]) > 1 and min(a[3], b[3]) - max(a[1], b[1]) > 1
                    expect(not overlap, f"{where}: {text!r} overlaps {other!r}")
    print(f"{name}: layout sampled at {sampled} times")


def squash(text):
    return re.sub(r"\s+", " ", text).strip()


def check_excerpts(source):
    count = 0
    for file, rows in engineering.EXCERPTS.items():
        lines = {squash(line) for line in (source / file).read_text().splitlines()}
        text = squash((source / file).read_text())
        for row in filter(None, map(squash, rows)):
            if row != "…":
                count += 1
                expect(row in lines or row in text, f"{file}: not in source: {row}")
    spec = squash((source / "packages/unplugin/src/e2e.spec.ts").read_text())
    stage = Stage()
    product.inputs(stage, Clock(9))
    shown = [text for _, text in stage.boxes]
    rows = shown[shown.index("contracts/Counter.s.sol") + 1:-1]
    code = squash(" ".join(rows))
    for part in re.split(r"(?<=[;{}]) ", code):
        count += 1
        expect(part in spec, f"e2e.spec.ts: not in source: {part}")
    data = json.loads((source / "bench/results/latest.json").read_text())
    ours = engineering.EV["benchmark"]
    bench = next(b for b in data["benchmarks"] if b["name"] == ours["name"])
    for variant in bench["variants"]:
        expect(round(variant["median"] / 1000, 2) == ours["median_ms"][variant["name"]], f"benchmark {variant['name']}")
    print(f"quoted code: {count} fragments and 3 benchmark medians match the source")


def output(*command):
    return subprocess.run(command, check=True, capture_output=True).stdout


def check_video(name, videos, sheets):
    path = videos / f"tevm-bundler-{name}.mp4"
    info = json.loads(output("ffprobe", "-v", "error", "-count_packets", "-show_streams", "-show_format", "-of", "json", path))
    streams = {kind: [s for s in info["streams"] if s["codec_type"] == kind] for kind in ("video", "audio", "subtitle")}
    total = sum(scene.seconds for scene in scenes_of(name))
    video = streams["video"][0]
    expect(not streams["audio"], f"{name}: has audio")
    expect(len(streams["subtitle"]) == 1, f"{name}: caption track missing")
    expect((video["width"], video["height"]) == (W, H), f"{name}: wrong size")
    expect(video["avg_frame_rate"] == f"{FPS}/1", f"{name}: wrong frame rate")
    expect(int(video["nb_read_packets"]) == round(total * FPS), f"{name}: wrong frame count")
    expect(abs(float(info["format"]["duration"]) - total) < 0.1, f"{name}: wrong duration")
    subtitles = output("ffmpeg", "-v", "error", "-i", path, "-map", "0:s", "-f", "webvtt", "-").decode()
    for _, _, text in timeline(scenes_of(name)):
        expect(text in subtitles, f"{name}: embedded track lacks {text!r}")
    errors = subprocess.run(["ffmpeg", "-v", "error", "-threads", "1", "-i", path, "-map", "0:v", "-f", "null", "-"],
                            capture_output=True).stderr
    expect(not errors, f"{name}: decode errors")

    pictures, worst, base = [], 0.0, 0.0
    for scene in scenes_of(name):
        t = base + round((scene.seconds - 0.5) * FPS) / FPS
        raw = output("ffmpeg", "-v", "error", "-ss", f"{t:.4f}", "-i", path, "-frames:v", "1",
                     "-f", "rawvideo", "-pix_fmt", "rgb24", "-")
        picture = Image.frombytes("RGB", (W, H), raw)
        difference = ImageStat.Stat(ImageChops.difference(picture, frame_at(name, t))).mean
        worst = max(worst, max(difference))
        pictures.append(picture)
        base += scene.seconds
    expect(worst < 3, f"{name}: decoded frames differ from the scenes by {worst:.2f}")
    if sheets:
        sheets.mkdir(parents=True, exist_ok=True)
        sheet = Image.new("RGB", (1920, 360 * ((len(pictures) + 2) // 3)), "white")
        for i, picture in enumerate(pictures):
            sheet.paste(picture.resize((640, 360)), (640 * (i % 3), 360 * (i // 3)))
        sheet.save(sheets / f"{name}-decoded.png")
    print(f"{name}: {info['format']['duration']}s, {video['nb_read_packets']} frames, {FPS} fps, no audio, "
          f"1 caption track, {len(pictures)} decoded frames within {worst:.2f}/255 of the scenes")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--source", type=Path)
    parser.add_argument("--videos", type=Path)
    parser.add_argument("--sheets", type=Path)
    args = parser.parse_args()
    for name in VIDEOS:
        check_captions(name)
        check_layout(name)
    if args.source:
        check_excerpts(args.source)
    if args.videos:
        for name in VIDEOS:
            check_video(name, args.videos, args.sheets)
    if FAILURES:
        raise SystemExit(f"{len(FAILURES)} failed")
    print("ALL CHECKS PASSED")


if __name__ == "__main__":
    main()
