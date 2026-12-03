#!/usr/bin/env python3
"""Exploratory warm-cache mapped-window and idle PSS comparison on Hyprland."""
import json
import os
from pathlib import Path
import signal
import statistics
import subprocess
import sys
import tempfile
import time

root = Path(__file__).resolve().parents[2]
apps = {
    "native": ([str(root / "experiments/native-prototype/build/svgx-native-prototype")], "SVG-X Native Prototype"),
    "tauri": ([str(root / "src-tauri/target/release/svg-x-desktop")], "SVG-X"),
    "electron": ([str(root / "release/linux-unpacked/svg-x"), "--no-sandbox"], "SVG-X - Image to SVG Converter"),
}

def process_tree(parent):
    children = {}
    for p in Path("/proc").iterdir():
        if not p.name.isdigit():
            continue
        try:
            lines = (p / "status").read_text().splitlines()
            ppid = int(next(x.split()[1] for x in lines if x.startswith("PPid:")))
            children.setdefault(ppid, []).append(int(p.name))
        except (OSError, StopIteration, ValueError):
            pass
    found, queue = set(), [parent]
    while queue:
        pid = queue.pop()
        if pid in found:
            continue
        found.add(pid)
        queue.extend(children.get(pid, []))
    return found

def pss(pids):
    result = 0
    for pid in pids:
        try:
            for line in (Path("/proc") / str(pid) / "smaps_rollup").read_text().splitlines():
                if line.startswith("Pss:"):
                    result += int(line.split()[1]); break
        except (OSError, ValueError):
            pass
    return result / 1024

def stop_trial_process(proc):
    """Stop the browser first so Chromium can shut down its own GPU process."""
    try:
        if proc.poll() is None:
            proc.terminate()
    except ProcessLookupError:
        pass  # It exited between poll() and terminate().
    try:
        proc.wait(timeout=5)
    except subprocess.TimeoutExpired:
        proc.kill()
        proc.wait()
    # The parent is gone; clean up any remaining children in its group.
    try:
        os.killpg(proc.pid, signal.SIGTERM)
    except ProcessLookupError:
        pass

def trial(command, title):
    with tempfile.TemporaryDirectory(prefix="svgx-compare-") as profile, tempfile.TemporaryFile(mode="w+t") as stderr_log:
        args = list(command)
        if "electron" in command[0] or command[0].endswith("/svg-x"):
            args.append("--user-data-dir=" + profile)
        env = os.environ.copy()
        env.update({"SVGX_PORT": "35471", "SVGX_LAN": "0"})
        start = time.monotonic()
        proc = subprocess.Popen(args, cwd=root, env=env, stdout=subprocess.DEVNULL, stderr=stderr_log, start_new_session=True)
        try:
            mapped = None
            while time.monotonic() - start < 30:
                if proc.poll() is not None:
                    stderr_log.seek(0)
                    detail = stderr_log.read()[-4000:]
                    raise RuntimeError(f"{args[0]} exited {proc.returncode}: {detail}")
                windows = json.loads(subprocess.check_output(["hyprctl", "clients", "-j"], text=True))
                if any(w.get("mapped") and w.get("title") == title and w.get("pid") in process_tree(proc.pid) for w in windows):
                    mapped = (time.monotonic() - start) * 1000
                    break
                time.sleep(0.025)
            if mapped is None: raise RuntimeError(f"window timeout: {title}")
            time.sleep(3)
            if proc.poll() is not None:
                stderr_log.seek(0)
                raise RuntimeError(f"{args[0]} exited {proc.returncode} after mapping: {stderr_log.read()[-4000:]}")
            pids = process_tree(proc.pid)
            return {"mapped_ms": round(mapped, 1), "idle_pss_mib": round(pss(pids), 1), "processes": len(pids)}
        finally:
            stop_trial_process(proc)
            time.sleep(0.5)

if __name__ == "__main__":
    results = {}
    for name, (command, title) in apps.items():
        results[name] = [trial(command, title) for _ in range(3)]
        print(name, json.dumps(results[name]), flush=True)
    print(json.dumps({name: {key: statistics.median(item[key] for item in samples) for key in samples[0]} for name, samples in results.items()}, indent=2))
