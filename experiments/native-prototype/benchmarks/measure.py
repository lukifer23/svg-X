#!/usr/bin/env python3
"""Measure real native CLI conversions; outputs machine-readable, reproducible observations."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import platform
import statistics
import struct
import subprocess
import tempfile
import time
import xml.etree.ElementTree as ET

ROOT = Path(__file__).resolve().parents[3]
BINARY = ROOT / 'experiments/native-prototype/build/svgx-native-prototype'
FIXTURES = [
    ('line-art', ROOT / 'tests/fixtures/review/velocipede-patent-scan.png'),
    ('illustration', ROOT / 'tests/fixtures/review/color-bicycle.png'),
    ('photograph', ROOT / 'tests/fixtures/review/usfws-rufous-hummingbird.jpg'),
]

def simple_bmp(path):
    width = height = 256
    pixels = bytearray()
    for y in range(height):
        for x in range(width):
            rgb = (18, 27, 38) if 25 < x < 110 and 25 < y < 220 else (244, 110, 35) if (x-175)**2 + (y-125)**2 < 60**2 else (255, 255, 255)
            pixels.extend(reversed(rgb))
    header = struct.pack('<2sIHHI', b'BM', 54 + len(pixels), 0, 0, 54)
    dib = struct.pack('<IiiHHIIiiII', 40, width, height, 1, 24, 0, len(pixels), 2835, 2835, 0, 0)
    path.write_bytes(header + dib + pixels)

def peak_rss(pid):
    try:
        for line in Path(f'/proc/{pid}/status').read_text().splitlines():
            if line.startswith('VmHWM:'):
                return int(line.split()[1])
    except (OSError, ValueError):
        pass
    return 0

def run_case(source, mode, output, reference=False):
    start = time.perf_counter()
    command = [str(BINARY), '--convert', str(source), mode, str(output)]
    if reference: command.append('--reference')
    proc = subprocess.Popen(command, cwd=ROOT, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    peak = 0
    while proc.poll() is None:
        peak = max(peak, peak_rss(proc.pid))
        if time.perf_counter() - start > 180:
            proc.kill(); proc.communicate()
            raise RuntimeError(f'timeout: {source.name} {mode}')
        time.sleep(0.02)
    stdout, stderr = proc.communicate()
    elapsed = (time.perf_counter() - start) * 1000
    if proc.returncode:
        raise RuntimeError(f'conversion failed: {source.name} {mode}: {stderr}')
    data = output.read_bytes()
    if ET.fromstring(data).tag != '{http://www.w3.org/2000/svg}svg':
        raise RuntimeError('conversion did not produce SVG')
    return {'wall_ms': round(elapsed, 1), 'peak_rss_kib': peak, 'svg_sha256': hashlib.sha256(data).hexdigest(), 'svg_bytes': len(data), 'native': json.loads(stdout)}

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--runs', type=int, default=3)
    parser.add_argument('--warmups', type=int, default=1)
    parser.add_argument('--compare-reference', action='store_true', help='Also run the original shared JS algorithms in Qt')
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    if not 1 <= args.runs <= 20 or not 0 <= args.warmups <= 5:
        parser.error('runs must be 1–20 and warmups 0–5')
    if not Path('/proc/self/status').exists():
        parser.error('peak RSS measurement requires Linux /proc')
    cases = []
    with tempfile.TemporaryDirectory(prefix='svgx-benchmark-') as scratch:
        scratch = Path(scratch)
        simple = scratch / 'simple.bmp'; simple_bmp(simple)
        for name, source in [('simple', simple), *FIXTURES]:
            for mode in ('bw', 'color'):
                output = scratch / 'output.svg'
                for _ in range(args.warmups): run_case(source, mode, output)
                samples = [run_case(source, mode, output) for _ in range(args.runs)]
                if len({s['svg_sha256'] for s in samples}) != 1:
                    raise RuntimeError(f'nondeterministic SVG output: {name} {mode}')
                case = {'fixture': name, 'fixture_sha256': hashlib.sha256(source.read_bytes()).hexdigest(), 'mode': mode,
                        'median_wall_ms': round(statistics.median(s['wall_ms'] for s in samples), 1),
                        'median_peak_rss_kib': round(statistics.median(s['peak_rss_kib'] for s in samples)), 'samples': samples}
                if args.compare_reference:
                    for _ in range(args.warmups): run_case(source, mode, output, True)
                    reference_samples = [run_case(source, mode, output, True) for _ in range(args.runs)]
                    if any(s['svg_sha256'] != samples[0]['svg_sha256'] for s in reference_samples):
                        raise RuntimeError(f'native and reference SVG differ: {name} {mode}')
                    case['reference'] = {'median_wall_ms': round(statistics.median(s['wall_ms'] for s in reference_samples), 1),
                                         'median_peak_rss_kib': round(statistics.median(s['peak_rss_kib'] for s in reference_samples)),
                                         'samples': reference_samples}
                cases.append(case)
                print(f"{name} {mode}: {case['median_wall_ms']} ms; peak RSS {case['median_peak_rss_kib']} KiB", flush=True)
    metadata = {'platform': platform.platform(), 'machine': platform.machine(), 'processor': platform.processor(),
                'qt_version': subprocess.check_output(['qmake6', '-query', 'QT_VERSION'], text=True).strip(),
                'binary_sha256': hashlib.sha256(BINARY.read_bytes()).hexdigest(), 'runs': args.runs, 'warmups': args.warmups}
    args.output.write_text(json.dumps({'metadata': metadata, 'cases': cases}, indent=2) + '\n')

if __name__ == '__main__': main()
