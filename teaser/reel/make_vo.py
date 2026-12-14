# Generates one WAV per voice-over line with Kokoro (local, Apache-2.0 model).
# usage: python3 make_vo.py <kokoro_dir> <voice> <speed> <out_dir>
import sys, json, soundfile as sf, numpy as np
from kokoro_onnx import Kokoro
kdir, voice, speed, out = sys.argv[1], sys.argv[2], float(sys.argv[3]), sys.argv[4]
k = Kokoro(kdir + "/model.onnx", kdir + "/voices.npz")
meta = []
for sid, text in json.load(open("vo_script.json")):
    s, sr = k.create(text, voice=voice, speed=speed, lang="en-us")
    # trim leading/trailing near-silence so lines sit tight on the beat
    a = np.abs(s); thr = a.max() * 0.02; nz = np.where(a > thr)[0]
    s = s[max(0, nz[0] - int(0.03 * sr)): nz[-1] + int(0.08 * sr)]
    sf.write(f"{out}/{sid}.wav", s, sr); meta.append({"id": sid, "text": text, "dur": round(len(s) / sr, 3)})
    print(sid, round(len(s) / sr, 2))
json.dump(meta, open(f"{out}/vo_meta.json", "w"), indent=1)
print("total", round(sum(m["dur"] for m in meta), 1))
