"""Packs PNG images into one Windows .ico (PNG-compressed entries, Windows Vista and later).
Usage: python3 make_ico.py out.ico a.png b.png ..."""
import struct, sys

out, pngs = sys.argv[1], sys.argv[2:]
imgs = []
for p in pngs:
    data = open(p, 'rb').read()
    w, h = struct.unpack('>II', data[16:24])   # PNG IHDR width/height
    imgs.append((w, h, data))
imgs.sort(key=lambda x: x[0])
head = struct.pack('<HHH', 0, 1, len(imgs))
offset = 6 + 16 * len(imgs)
dirs, blobs = b'', b''
for w, h, data in imgs:
    dirs += struct.pack('<BBBBHHII', w % 256, h % 256, 0, 0, 1, 32, len(data), offset)
    offset += len(data); blobs += data
open(out, 'wb').write(head + dirs + blobs)
print(f'{out}: {len(imgs)} sizes ({", ".join(str(i[0]) for i in imgs)})')
