# Builds timeline.json: every scene starts on a 120 BPM beat; VO starts just after the cut.
import json, math
B = 0.5
meta = {m["id"]: m for m in json.load(open("vo/vo_meta.json"))}
MIN = {"hook": 3.0, "intro": 2.0, "blink": 2.5, "mac": 2.5, "ocr": 2.5, "phone": 3.0, "offline": 2.5}
TAIL = {"end": 1.6, "macfeat": 0.4, "stack": 0.4}
FIX = {"color": "colour", "millimeters.": "millimetres.", "reorder": "re-order", "proof": "Proof", "checker": "Checker",
       "PrepressMonk.": "PrepressMonk."}
LEAD = 0.12
t, scenes, words = 0.0, [], []
for sid in [x[0] for x in json.load(open("vo_script.json"))]:
    m = meta[sid]
    need = LEAD + m["dur"] + 0.3 + TAIL.get(sid, 0)
    dur = max(MIN.get(sid, 0), math.ceil(need / B) * B)
    scenes.append({"id": sid, "start": t, "dur": dur, "vo": round(t + LEAD, 3), "vodur": m["dur"], "text": m["text"]})
    for w in m["words"]:
        ww = w["w"]
        if sid == "mac": ww = FIX.get(ww.rstrip(".,").lower(), ww) + ww[len(ww.rstrip(".,")):]
        ww = FIX.get(ww, ww)
        words.append({"w": ww, "s": round(t + LEAD + w["s"], 3), "e": round(t + LEAD + w["e"], 3), "scene": sid})
    t += dur
json.dump({"bpm": 120, "duration": t, "scenes": scenes, "words": words}, open("timeline.json", "w"), indent=1)
for s in scenes: print(f"{s['id']:8} {s['start']:5.1f}  +{s['dur']:.1f}  beat {int(s['start']/B)}")
print("total", t)
