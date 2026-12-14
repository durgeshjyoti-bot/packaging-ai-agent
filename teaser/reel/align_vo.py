# Word timings for captions + an intelligibility check of the synthetic voice.
import json, sys, subprocess, numpy as np
def load16k(path):
    raw = subprocess.run(["ffmpeg","-loglevel","error","-i",path,"-ac","1","-ar","16000","-f","f32le","-"],capture_output=True,check=True).stdout
    return np.frombuffer(raw, np.float32)
from faster_whisper import WhisperModel
m = WhisperModel("small.en", device="cpu", compute_type="int8")
meta = json.load(open("vo/vo_meta.json"))
for line in meta:
    segs, _ = m.transcribe(load16k(f"vo/{line['id']}.wav"), word_timestamps=True, beam_size=5, initial_prompt="Prepress, TIFF, PSD, PDF, QC, Photoshop, engraver.")
    words = [w for s in segs for w in s.words]
    line["words"] = [{"w": w.word.strip(), "s": round(w.start, 3), "e": round(w.end, 3)} for w in words]
    print(f"{line['id']:8} | {line['text']}\n{'':8} > {' '.join(x['w'] for x in line['words'])}")
json.dump(meta, open("vo/vo_meta.json", "w"), indent=1)
