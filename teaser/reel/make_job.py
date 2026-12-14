# Sample job for the reel: a portrait snack pouch separated into grayscale TIFF-style plates
# (0 = full ink), a JPEG proof, and an "ours" variant with a typo for the Mac proof-checker scene.
import math, sys, numpy as np
from PIL import Image, ImageDraw, ImageFont
OUT = sys.argv[1]; W, H = 1200, 1600
FD = "/usr/share/fonts/opentype/inter/"
def F(size, w="Black"): return ImageFont.truetype(FD + f"InterDisplay-{w}.otf", size)
P = {k: Image.new("L", (W, H), 255) for k in ["Cyan", "Magenta", "Yellow", "Black", "White"]}
D = {k: ImageDraw.Draw(v) for k, v in P.items()}
def on(names, fn, v=0):
    for n in names: fn(D[n], v if not isinstance(v, dict) else v.get(n, 255))
# red ground (M+Y), with a hairline gap above the green base band -> trapping risk
on(["Magenta", "Yellow"], lambda d, v: d.rectangle([0, 0, W, 1268], fill=v))
# sunburst rays (Y only, lighter)
for i in range(16):
    a0, a1 = i * math.pi / 8, i * math.pi / 8 + math.pi / 16
    cx, cy, r = 600, 560, 1400
    D["Magenta"].polygon([(cx, cy), (cx + r * math.cos(a0), cy + r * math.sin(a0)), (cx + r * math.cos(a1), cy + r * math.sin(a1))], fill=70)
D["Magenta"].rectangle([0, 1269, W, H], fill=255)  # rays stop at the red ground's edge
# yellow disc behind the name
D["Magenta"].ellipse([170, 200, 1030, 1060], fill=255); D["Yellow"].ellipse([170, 200, 1030, 1060], fill=0)
D["Magenta"].ellipse([170, 200, 1030, 1060], fill=200)  # warm it slightly
# product name: black drop shadow + white knockout letters (no ink on any plate)
def name(d, v, dx=0, dy=0, font=F(210)):
    d.text((600 + dx, 470 + dy), "MASALA", font=font, fill=v, anchor="mm")
    d.text((600 + dx, 680 + dy), "CRUNCH", font=font, fill=v, anchor="mm")
name(D["Black"], 0, 10, 12)
for n in ["Magenta", "Yellow", "Black"]: name(D[n], 255)
D["Black"].text((600, 860), "PERI PERI  ·  EXTRA HOT", font=F(46, "ExtraBold"), fill=0, anchor="mm")
# chips (orange: M40 Y100) in a clear window: white underlay plate there
D["White"].rounded_rectangle([250, 930, 950, 1210], 60, fill=0)
for n in ["Magenta", "Yellow", "Black"]: D[n].rounded_rectangle([250, 930, 950, 1210], 60, fill=255)
for i, (x, y, r, rot) in enumerate([(380, 1060, 120, 10), (600, 1080, 140, -15), (820, 1050, 120, 25), (480, 1150, 90, 40), (720, 1160, 95, -30)]):
    pts = [(x + r * math.cos(math.radians(rot + k * 120)), y + r * math.sin(math.radians(rot + k * 120))) for k in range(3)]
    D["Yellow"].polygon(pts, fill=0); D["Magenta"].polygon(pts, fill=150)
# green base band (C+Y) starting 2px below the red: a gap with no trap
on(["Cyan", "Yellow"], lambda d, v: d.rectangle([0, 1271, W, H], fill=v))
# veg logo: green square outline + dot (C+Y) on a white panel (white ink)
D["White"].rectangle([90, 1350, 210, 1470], fill=0)
for n in ["Cyan", "Yellow"]: D[n].rectangle([90, 1350, 210, 1470], fill=255)
for n in ["Cyan", "Yellow"]:
    D[n].rectangle([100, 1360, 200, 1460], outline=0, width=9); D[n].ellipse([128, 1388, 172, 1432], fill=0)
D["Black"].text((250, 1360), "Net Wt. 150 g", font=F(54, "ExtraBold"), fill=0)
for n in ["Cyan", "Yellow"]: D[n].text((250, 1360), "Net Wt. 150 g", font=F(54, "ExtraBold"), fill=255)
D["Black"].text((250, 1432), "PrepressMonk Snacks Pvt. Ltd.", font=F(30, "SemiBold"), fill=0)
for n in ["Cyan", "Yellow"]: D[n].text((250, 1432), "PrepressMonk Snacks Pvt. Ltd.", font=F(30, "SemiBold"), fill=255)
# barcode on a white panel
D["White"].rectangle([830, 1330, 1120, 1540], fill=0)
for n in ["Cyan", "Yellow"]: D[n].rectangle([830, 1330, 1120, 1540], fill=255)
x = 855
for i, w in enumerate([3,1,2,1,1,3,2,1,1,2,3,1,1,2,1,3,1,1,2,2,1,3,1,2,1,1,3,1,2,1,1,2]):
    if i % 2 == 0: D["Black"].rectangle([x, 1350, x + w * 3 - 1, 1490], fill=0)
    x += w * 3
D["Black"].text((975, 1515), "8 901234 567890", font=F(22, "SemiBold"), fill=0, anchor="mm")
for k, im in P.items():
    im.save(f"{OUT}/MASALA-CRUNCH_{k}.png")
def composite(plates, extra=None):
    c, m, y, k = [1 - np.asarray(plates[n], np.float32) / 255 for n in ["Cyan", "Magenta", "Yellow", "Black"]]
    r = (1 - 0.93 * c) * (1 - 0.06 * m) * (1 - 0.04 * y)
    g = (1 - 0.38 * c) * (1 - 0.88 * m) * (1 - 0.06 * y)
    b = (1 - 0.08 * c) * (1 - 0.32 * m) * (1 - 0.9 * y)
    rgb = np.stack([r, g, b], -1) * (1 - 0.9 * k[..., None])
    return Image.fromarray((np.clip(rgb, 0, 1) * 255).astype(np.uint8))
# proof = approved art, which also carries a "20% EXTRA" flash that never made it onto the plates
proof_plates = {k: v.copy() for k, v in P.items()}
PD = {k: ImageDraw.Draw(v) for k, v in proof_plates.items()}
star = [(1010 + (150 if i % 2 == 0 else 112) * math.cos(i * math.pi / 14), 190 + (150 if i % 2 == 0 else 112) * math.sin(i * math.pi / 14)) for i in range(28)]
for n in ["Cyan", "Yellow"]: PD[n].polygon(star, fill=0)
PD["Magenta"].polygon(star, fill=255)
for n in ["Cyan", "Yellow"]:
    PD[n].text((1010, 160), "20%", font=F(70), fill=255, anchor="mm"); PD[n].text((1010, 228), "EXTRA", font=F(40), fill=255, anchor="mm")
composite(proof_plates).save(f"{OUT}/proof.jpg", quality=93)
composite(P).save(f"{OUT}/composite.png")
# "ours" for the Mac scene: same as proof but with 150 g -> 105 g
ours = {k: v.copy() for k, v in proof_plates.items()}
OD = {k: ImageDraw.Draw(v) for k, v in ours.items()}
OD["Black"].rectangle([250, 1355, 800, 1425], fill=255)
for n in ["Cyan", "Yellow"]: OD[n].rectangle([250, 1355, 800, 1425], fill=0)
OD["Black"].text((250, 1360), "Net Wt. 105 g", font=F(54, "ExtraBold"), fill=0)
for n in ["Cyan", "Yellow"]: OD[n].text((250, 1360), "Net Wt. 105 g", font=F(54, "ExtraBold"), fill=255)
composite(ours).save(f"{OUT}/ours.png")
# text box of the weight line, for the boxes in the Mac scene
bb = ImageDraw.Draw(Image.new("L", (W, H))).textbbox((250, 1360), "Net Wt. 105 g", font=F(54, "ExtraBold"))
print("weight bbox", bb)
