"""Archive this project without dependencies, browser data or local recordings."""
from pathlib import Path
import json
import os
import zipfile

root = Path(__file__).resolve().parents[1]
output = root.parent / 'LambdaPro-V1.0.zip'
excluded = {'.git', 'node_modules', '.app-profile', 'artifacts', 'logs', '.ble-venv', '__pycache__', '.gradle', 'build', 'Pods', 'test-results', 'playwright-report', 'android-sdk', 'android-downloads', 'android-user-home', 'gradle-cache', 'output'}
count = 0
with zipfile.ZipFile(output, 'w', compression=zipfile.ZIP_DEFLATED) as archive:
    for directory, children, files in os.walk(root, followlinks=False):
        children[:] = [name for name in children if name not in excluded and not (Path(directory) / name).is_symlink()]
        for name in sorted(files):
            source = Path(directory) / name
            if source.is_symlink() or name == 'local.properties' or name.endswith('.log'):
                continue
            archive.write(source, 'LambdaPro/' + source.relative_to(root).as_posix())
            count += 1
print(json.dumps({'archive': str(output), 'files': count, 'bytes': output.stat().st_size}))
