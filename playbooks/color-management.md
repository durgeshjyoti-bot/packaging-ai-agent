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

**This generalizes — confirmed on a second, different job**
(`JE32307 Mayuri Henna Mehandi Cone.ap`, party MK POLYTECH): slug stated
"COLOUR: 7" against a file that only had 6 separations defined (Cyan,
Magenta, Yellow, Black, plus two customer-specified Pantones — PANTONE
2449 C and PANTONE 3515 C, given actual Pantone codes rather than
functional names since these came with known specs from the brand,
unlike the invented "Ground"/"Green" case above). Here it wasn't just one
hidden color but **two**: a gold tone built as C20/M30/Y100, and a navy
blue tone built as roughly C100/M98 — both got promoted to their own
spot separations ("Gold" and "Blue"). Lesson confirmed: don't assume only
one color is hiding in the process build — check every slug-named color
against the Separations panel, and expect to add more than one new
separation when the job calls for it.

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

## Verifying mandatory/regulatory icons

Packs carry a handful of mandatory regulatory marks — on the real job
these were "Make In India," "Keep Your City Clean & Green," and "Swachh
Bharat" (एक कदम स्वच्छता की ओर). These are typically placed-in stock
graphics pulled from a shared **Logo** library folder (outside the job
folder), often supplied as scaled-up TIFFs (e.g. `Make In India Logo
400%.tif`, `SWACHH BHARAT LOGO 400%.tif`).

Check each one individually (zoom in one at a time):

1. **Ink build** — confirm the colored areas carry the ink percentages
   they should.
2. **Cutouts** — any white negative-space shape inside the icon (e.g. the
   person silhouette or trash-can stripes inside a recycling mark) should
   read as genuine **0% on every channel** in Paint Style — real printed
   white, not the "Trans" non-printing state from `cleanup.md`. Checking
   this matters because these icons are small and dense, so a
   mis-painted cutout is easy to miss at normal zoom.
3. **Quality** — general check that the linked artwork is sharp/clean at
   the size it's placed, not a blurry low-res source.

## Repainting onto the new separation

Once the new spot separation exists, select the process-built object(s)
and open **Paint Style**: zero out the old process channels that were
simulating the color (Cyan/Magenta/Yellow as applicable) and set the new
spot separation to 100% by hand. Confirmed on the second job above — no
shortcut/batch command, it's a manual repaint per object (or selection of
objects sharing that exact build).
