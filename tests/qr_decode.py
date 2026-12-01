"""Lit des matrices QR (JSON : [{t, rows}]) et vérifie qu'OpenCV les décode exactement. Code retour 0 = tout décodé."""
import json, sys
import numpy as np, cv2
bad = 0
data = json.load(open(sys.argv[1]))
for e in data:
    m = np.array([[int(c) for c in r] for r in e['rows']], dtype=np.uint8)
    img = cv2.resize((np.pad(1 - m, 4, constant_values=1) * 255).astype(np.uint8), None, fx=8, fy=8, interpolation=cv2.INTER_NEAREST)
    try: txt = cv2.QRCodeDetector().detectAndDecode(img)[0]
    except Exception: txt = 'ERR'
    if txt != e['t']: bad += 1; print('ÉCHEC', e['t'][:60])
print(f'{len(data) - bad}/{len(data)} décodés')
sys.exit(1 if bad else 0)
