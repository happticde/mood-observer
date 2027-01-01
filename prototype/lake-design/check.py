"""Reproduce the six standalone pages reviewed for UI1."""

import argparse
import hashlib
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile


HERE = Path(__file__).resolve().parent
# SHA256SUMS in the 2027-01-01 design bundle.
PAGES = {
    "desktop.html": "61955aaf4fdfbc34217f569fa05c1b730d058ef84cdca899afc59537c7b5b173",
    "desktop-dark.html": "834f73144be3f3178e153fe0bcd52cf9c625add3d0748eeca77d9feb0f6616e0",
    "phone.html": "d3851e83ff6deaefc87753aab076a2b2ce2445869fad793e8847fc048a3e9f2c",
    "phone-dark.html": "c381af829384c1bde4a6c332ff6b3122e2f46ff388aa85884478fa5fb2526185",
    "setup.html": "75adfe215dbcc8391865568e3ea4f11f3c26e730fd4f8509fa7a2aecd7e4c57e",
    "setup-dark.html": "8c1c9119094cbf5519a08d7a053eec6cf515d600c33631feb4a8e94ada7347be",
}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, help="copy verified pages to an empty directory")
    output = parser.parse_args().output
    if output and (not output.is_dir() or any(output.iterdir())):
        parser.error("--output must be an existing empty directory")

    # The original generator writes next to its templates and reads prototype/ from the root.
    with tempfile.TemporaryDirectory() as directory:
        work = Path(directory)
        for name in ("appearance.js", "build.py", "interactions.js", "night.css", "style.css", "view.template"):
            shutil.copyfile(HERE / "source" / name, work / name)
        subprocess.run([sys.executable, "-B", "-X", "utf8", work / "build.py"], cwd=HERE.parents[1], check=True)
        for name, digest in PAGES.items():
            if hashlib.sha256((work / name).read_bytes()).hexdigest() != digest:
                raise SystemExit(f"{name} differs from the reviewed lake design")
        if output:
            for name in PAGES:
                shutil.copyfile(work / name, output / name)
        print(f"Verified {len(PAGES)} lake design pages against the 2027-01-01 bundle.")


if __name__ == "__main__":
    main()
