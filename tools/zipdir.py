"""zip a folder for Windows: UTF-8 file names flagged (bit 11) so Chinese names survive extraction."""
import os
import sys
import zipfile

src, dst = sys.argv[1], sys.argv[2]
base = os.path.dirname(os.path.abspath(src))
with zipfile.ZipFile(dst, 'w', zipfile.ZIP_DEFLATED, compresslevel=6) as zf:
    for folder, dirs, files in os.walk(src):
        dirs.sort()
        rel = os.path.relpath(folder, base)
        zf.write(folder, rel + '/')
        for f in sorted(files):
            if f == '.DS_Store':
                continue
            zf.write(os.path.join(folder, f), os.path.join(rel, f))
