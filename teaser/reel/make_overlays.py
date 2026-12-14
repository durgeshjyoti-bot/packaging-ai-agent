# Marching-ants outline of the Black plate's ink (two phases, like the app's overlay) + trap-risk band.
import numpy as np
from PIL import Image
k = np.asarray(Image.open("job/MASALA-CRUNCH_Black.png")) < 128
edge = np.zeros_like(k)
edge[1:-1, 1:-1] = k[1:-1, 1:-1] & ~(k[:-2, 1:-1] & k[2:, 1:-1] & k[1:-1, :-2] & k[1:-1, 2:])
# thicken to 3 px so it survives scaling
e = edge.copy()
for dy in (-1, 0, 1):
    for dx in (-1, 0, 1): e |= np.roll(np.roll(edge, dy, 0), dx, 1)
yy, xx = np.mgrid[0:k.shape[0], 0:k.shape[1]]
for ph in (0, 1):
    on = ((xx + yy) // 10 + ph) % 2 == 0
    rgba = np.zeros(k.shape + (4,), np.uint8)
    rgba[e & on] = (255, 255, 255, 255); rgba[e & ~on] = (0, 0, 0, 255)
    Image.fromarray(rgba).save(f"job/ants{ph}.png")
# trap band: rows 1269-1270 (the gap), drawn as a red risk highlight a few px tall
rgba = np.zeros(k.shape + (4,), np.uint8); rgba[1262:1278, :] = (226, 87, 76, 200)
Image.fromarray(rgba).save("job/trap.png")
print("ok", int(edge.sum()))
