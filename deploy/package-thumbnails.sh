#!/bin/bash
set -eu
# Only ship the private helper with the Linux cPanel build, never in public assets.
if [[ "${GITHUB_ACTIONS:-}" != true || "${NITRO_PRESET:-}" != node-server ]]; then exit 0; fi
mkdir -p .output/tools
bun build deploy/check-editor-images.ts --target=node --format=cjs --outfile=.output/tools/check-editor-images.cjs
bun build deploy/check-premium.ts --target=node --format=cjs --outfile=.output/tools/check-premium.cjs
bun build deploy/backfill-thumbnails.ts --target=node --format=cjs --outfile=.output/tools/backfill.cjs
python3 - <<'PY'
from hashlib import sha256
from io import BytesIO
from pathlib import Path
from urllib.request import urlopen
from zipfile import ZipFile
import subprocess

url = "https://files.pythonhosted.org/packages/a0/2d/43c8522a2038e9d0e7dbdf3a61195ecc31ca576fb1527a528c877e87d973/imageio_ffmpeg-0.6.0-py3-none-manylinux2014_x86_64.whl"
data = urlopen(url, timeout=90).read()
if sha256(data).hexdigest() != "c7e46fcec401dd990405049d2e2f475e2b397779df2519b544b8aab515195282":
    raise SystemExit("FFmpeg wheel integrity check failed")
binary = Path(".output/tools/ffmpeg")
with ZipFile(BytesIO(data)) as wheel:
    [member] = [n for n in wheel.namelist() if n.startswith("imageio_ffmpeg/binaries/ffmpeg-linux-")]
    binary.write_bytes(wheel.read(member))
binary.chmod(0o755)
subprocess.run([binary, "-version"], check=True, stdout=subprocess.DEVNULL)
PY
