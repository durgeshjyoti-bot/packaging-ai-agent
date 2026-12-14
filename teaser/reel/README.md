# PrepressMonk Instagram Reel (1080×1920, ~66 s)

A vertical reel that covers every TIFF Plate Checker feature and teases Proof Checker for Mac. It has a voice-over and word-timed captions.

Pipeline (each step is a script in this folder):

1. `vo_script.json` holds the voice-over lines.
2. `make_vo.py` synthesizes them with Kokoro-82M (voice `af_heart`, speed 1.08).
3. `align_vo.py` gets word timestamps with faster-whisper.
4. `make_timeline.py` builds `timeline.json`: scene lengths snapped to the 120 BPM beat, plus word timings for the captions.
5. `make_job.py` and `make_overlays.py` draw the demo pouch job: CMYK+White plates, the proof, the "changed" artwork, marching ants and the trap overlay.
6. `reel.html` is the whole reel as one stateless `window.seek(t)` page.
7. `reel_audio.html` is the music, composed in code with OfflineAudioContext.
8. `node render_reel.cjs out 4` renders everything:
   - music, then the VO track, then the mix (music ducked under VO, −14 LUFS)
   - 30 fps video with 3-subframe motion blur
   - output: `out/prepressmonk-reel.mp4`

To change the voice, rerun steps 2–4 with another Kokoro voice (e.g. `am_michael`), then render again.
