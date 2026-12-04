# Recordings

Drop screen recordings of real ArtPro sessions here (QuickTime screen
recording with microphone narration works well). These files are
gitignored — they never get committed, only read locally.

## Naming convention

`YYYY-MM-DD-<task>.mov`, e.g. `2026-12-04-color-management.mp4`

Matching the task name used in `playbooks/` (`file-check`, `cleanup`,
`color-management`, `trapping`) makes it easy for the session to connect a
recording to the playbook it should update.

## What to do with a recording

Tell your local `claude` session the file path and ask it to:

1. Extract key frames (scene changes, or every N seconds) with `ffmpeg`
   to see what was on screen at each step.
2. Pull out the narration — transcribe the audio track if a local
   transcription tool is available, or use spoken description if you
   dictated as you went.
3. Ask you follow-up questions about anything unclear or any judgment call
   it can't explain from the recording alone.
4. Write/update the relevant file in `playbooks/` and delete the
   recording once it's been incorporated (no need to keep the raw video
   around after the playbook captures what matters).
