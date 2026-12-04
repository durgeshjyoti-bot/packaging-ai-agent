# Color management

Covers: auditing the file's actual separations against what the job is
supposed to print with, and fixing the mismatch. Do this after file check
and cleanup, before trapping.

## Why check this at all

Designers often state the job's real spot colors only in the slug (e.g.
"COLOUR: 5" with named swatches) but build the artwork itself in process
color — simulating a spot ink with a CMYK overprint instead of giving it
its own separation. If this goes uncaught, the file will separate and
output the wrong set of plates (process CMYK) instead of the actual inks
the press will run. Getting this right also depends on the printing
method noted during file check (Reverse vs. Surface), since that governs
the ink sequence the separations need to respect.

**Worked example (real job, `JE32333 Gold Palak Paneer Snack.ap`):**
Slug stated 5 colors. The color bar swatches read, at a glance, like
Black / Green / **Blue** / Magenta / Yellow — but there is no "Blue" ink
in this job. That swatch is **Cyan**, which can visually read as blue in
a small on-screen color chip. The real 5 are the 4 process inks (Cyan,
Magenta, Yellow, Black) plus one spot: Green. Lesson: don't name a color
off how a small swatch looks on screen — confirm the actual separation
names in the Separations panel instead.

Opening the **Separations** panel (toolbar icon) on this job showed only
4 separations already present — Cyan, Magenta, Yellow, Black — confirming
the file had been built in straight process color, with no spot ink for
the 5th slug color at all yet.

## Finding the hidden process-built color

1. Open the **Separations** panel and compare its list against the
   slug's stated color count/names.
2. Use the **Densitometer** tool: click/hover on the suspect area of the
   artwork (e.g. where the slug says it should be a solid spot color) and
   read the per-channel tint breakdown it reports.
   - Example reading from the job above: Black 0%, Magenta 0%, Cyan 60%,
     Yellow 100% (total 160%) — i.e. the "green" the slug calls for is
     actually being simulated as a Cyan+Yellow process overprint, not
     built as its own ink.

## Adding the missing separation

1. In the Separations panel, click **+** to add a new separation.
2. Set its type to **Standard** (a spot ink, not a process channel).
3. **Naming convention:**
   - If this new ink **is the job's overall background/base coat** — the
     color underlying the whole piece — name the separation **"Ground"**.
     This is a functional name describing its role on press, not a hue
     name.
   - If instead this color only appears as one specific, localized
     element elsewhere in the artwork (not the overall base), name the
     separation after its actual color instead (e.g. "Green").
   - In practice: start by naming it for its color (e.g. "Green"), then
     rename it to "Ground" once you've confirmed it is in fact the
     job's full background, not just a local accent.

## Still to document

The recording this was captured from ends here — before the actual
repaint step. Still needs a walkthrough and writeup for:

- Selecting every object built with the identified process tint
  combination (e.g. C60/Y100) and reassigning/repainting it onto the new
  spot separation.
- Trapping.
- Export.
