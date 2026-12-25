#!/usr/bin/env python3
"""Render the videos. python3 render.py --out DIR [state|product|engineering ...]
   One preview frame: python3 render.py --out DIR --frame 12.5 state"""
import argparse
import importlib
import subprocess
from pathlib import Path

from PIL import Image

from kit import H, W, Clock, paint, timeline

FPS = 30
FADE = 0.3
VIDEOS = ("state", "product", "engineering")
HERE = Path(__file__).resolve().parent


def scenes_of(name):
    return importlib.import_module(name).SCENES


def stamp(t):
    ms = round(t * 1000)
    return f"{ms // 3600000:02}:{ms // 60000 % 60:02}:{ms // 1000 % 60:02}.{ms % 1000:03}"


def vtt(name):
    cues = timeline(scenes_of(name))
    blocks = [f"{i}\n{stamp(a)} --> {stamp(b)}\n{text}" for i, (a, b, text) in enumerate(cues, 1)]
    return "WEBVTT\n\n" + "\n\n".join(blocks) + "\n"


def frames(name):
    """Yield RGB frames; repaint only when an animated value or the caption changes."""
    previous = None
    for scene in scenes_of(name):
        log = caption = image = None
        for i in range(round(scene.seconds * FPS)):
            t = i / FPS
            now = Clock(t)
            stale = log is None or caption != scene.caption(t)
            if stale or any(now.p(*key) != value for key, value in log.items()):
                stage, clock, _ = paint(scene, t)
                image, log, caption = stage.finish(), clock.log, scene.caption(t)
            if previous is not None and t < FADE:
                yield Image.blend(previous, image, t / FADE)
            else:
                yield image
        previous = image


def encode(name, out):
    path = out / f"tevm-bundler-{name}.mp4"
    captions = HERE / "captions" / f"{name}.vtt"
    command = [
        "ffmpeg", "-y", "-loglevel", "error", "-threads", "1",
        "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{W}x{H}", "-r", str(FPS), "-i", "-",
        "-i", str(captions), "-map", "0:v", "-map", "1:s", "-an",
        "-c:v", "libx264", "-preset", "medium", "-crf", "18", "-pix_fmt", "yuv420p",
        "-threads", "1", "-c:s", "mov_text", "-metadata:s:s:0", "language=eng",
        "-disposition:s:0", "0", "-movflags", "+faststart", str(path),
    ]
    with subprocess.Popen(command, stdin=subprocess.PIPE) as process:
        for frame in frames(name):
            process.stdin.write(frame.tobytes())
        process.stdin.close()
        if process.wait():
            raise SystemExit(f"ffmpeg failed for {name}")
    print(path, path.stat().st_size, "bytes")


def frame_at(name, t):
    for scene in scenes_of(name):
        if t < scene.seconds:
            return paint(scene, t)[0].finish()
        t -= scene.seconds
    raise SystemExit("time is past the end")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("names", nargs="*", default=list(VIDEOS))
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--frame", type=float)
    parser.add_argument("--captions-only", action="store_true")
    args = parser.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)
    for name in args.names or VIDEOS:
        if args.frame is not None:
            frame_at(name, args.frame).save(args.out / f"{name}-{args.frame:g}.png")
            continue
        (HERE / "captions").mkdir(exist_ok=True)
        (HERE / "captions" / f"{name}.vtt").write_text(vtt(name))
        if not args.captions_only:
            encode(name, args.out)


if __name__ == "__main__":
    main()
