import argparse
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import time
import xml.etree.ElementTree as xml


def test_restart(executable, fixture, workspace, output_parent):
    with tempfile.TemporaryDirectory(dir=output_parent, prefix="svgx-output-") as folder:
        output = Path(folder)
        image_dir = workspace / "input"
        image_dir.mkdir()
        state = workspace / "state"
        # A large explicit resize uses one worker so the files settle in order.
        for name in ("01-first.png", "02-bicycle.png", "03-retry.png"):
            shutil.copyfile(fixture, image_dir / name)
        (image_dir / "03-retry.png").write_bytes(b"damaged image data")
        (output / "01-first.svg").write_text("pre-existing export", encoding="ascii")
        command = [str(executable)]
        environment = os.environ.copy()
        for key in ("QT_PLUGIN_PATH", "QML2_IMPORT_PATH", "QML_IMPORT_PATH", "DYLD_LIBRARY_PATH", "DYLD_FRAMEWORK_PATH"):
            environment.pop(key, None)
        if os.name == "nt":
            windows = Path(environment["SystemRoot"])
            environment["PATH"] = os.pathsep.join((str(windows / "System32"), str(windows)))
        environment["QT_QPA_PLATFORMTHEME"] = "gtk3"
        environment["QT_QPA_PLATFORM"] = "wayland;xcb"
        state_option = ["--state-dir", str(state)]
        with (workspace / "interrupted.log").open("wb") as log:
            process = subprocess.Popen(
                command + ["--batch"] + state_option
                + [str(image_dir), str(output), "color", "svg", "1100", "1100"],
                env=environment, stdout=log, stderr=subprocess.STDOUT,
            )
            try:
                deadline = time.monotonic() + 150
                while not (output / "01-first-1.svg").exists():
                    if process.poll() is not None or time.monotonic() >= deadline:
                        raise AssertionError((workspace / "interrupted.log").read_text())
                    time.sleep(0.005)
            finally:
                if process.poll() is None:
                    process.kill()
                process.wait(timeout=30)

        assert (output / "01-first.svg").read_text() == "pre-existing export"
        first_output = (output / "01-first-1.svg").read_bytes()
        assert xml.fromstring(first_output).tag.endswith("svg")
        resumed = subprocess.run(
            command + ["--resume-batch"] + state_option, env=environment,
            text=True, capture_output=True, timeout=150,
        )
        assert resumed.returncode == 1 and not (output / "03-retry.svg").exists(), resumed
        assert (output / "01-first-1.svg").read_bytes() == first_output
        assert not (output / "01-first-2.svg").exists()
        assert xml.parse(output / "02-bicycle.svg").getroot().tag.endswith("svg")
        shutil.copyfile(fixture, image_dir / "03-retry.png")
        retry = subprocess.run(
            command + ["--retry-batch"] + state_option, env=environment,
            text=True, capture_output=True, timeout=150,
        )
        assert retry.returncode == 0, retry
        assert xml.parse(output / "03-retry.svg").getroot().tag.endswith("svg")
        assert sorted(path.name for path in output.iterdir()) == [
            "01-first-1.svg", "01-first.svg", "02-bicycle.svg", "03-retry.svg",
        ]
        empty = subprocess.run(
            command + ["--resume-batch"] + state_option, env=environment,
            text=True, capture_output=True, timeout=30,
        )
        assert empty.returncode == 1, empty


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("executable", type=Path)
    parser.add_argument("fixture", type=Path)
    parser.add_argument("--output-parent", type=Path)
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="svgx-restart-") as folder:
        workspace = Path(folder).resolve()
        test_restart(args.executable.resolve(), args.fixture.resolve(), workspace, args.output_parent or workspace)
    print("Hard process termination, collision preservation, restart, and retry passed.")


if __name__ == "__main__":
    main()
