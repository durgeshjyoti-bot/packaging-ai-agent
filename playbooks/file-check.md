# File check

Covers: importing a file into ArtPro, confirming its identity against the
job's own paperwork (the slug/KLD), and locking in the correct job size.
This is always the first pass before any cleanup or color work.

## 1. Import, rename, save

Incoming files are imported from PDF and land in a staging ("mat") folder
with `...imported` appended to the filename.

Once the file is open in ArtPro and you've started working it:

1. Rename it by stripping the `imported` suffix only — keep everything else
   in the name the same.
2. Save as native ArtPro (`.ap`) into the main job folder (not the staging
   folder).

**Why:** the suffix is a visual marker for "still raw, not yet checked."
Removing it on save is how the team tells at a glance, from the filename
alone, which files in the main folder are confirmed-good vs. still pending.

## 2. Read the slug and KLD before touching anything

Every job file carries two blocks of reference info that are *not* part of
the printed artwork:

- **Slug** — an info block (seen bottom of the page in practice) with party
  name, job name, job date, printing method (Reverse Job vs. Surface),
  cylinder type (Electronic, etc.), poly/layer type (e.g. "4 LAYER"), job
  size, pet size, circumference size, cylinder size, marketing person,
  designer name, and the job's color count + swatches (e.g. "COLOUR: 5").
  The exact fields present vary a bit job to job (e.g. poly/layer type
  options seen so far: 2 LAYER, 2 LAYER (MILKY), 2.5 LAYER, 3 LAYER, 4
  LAYER) — read what's actually on the slug rather than assuming a fixed
  field set.
- **KLD** — the same category of reference info, positioned to the side of
  the artwork.

Check:

1. **Size** — the slug/KLD state the job size, pet size, and cylinder size.
   This is your ground truth for what the final job size must be (see
   Job Size workflow below).
2. **Printing method** — Reverse vs. Surface is checked here. This matters
   immediately, before you've removed anything: it determines the color
   **sequence** you need to maintain (reverse print lays ink down in a
   different order than surface print, since it's viewed through the
   film). Note it now so later color/trap decisions respect it.
3. **Color count** — note how many colors/separations the slug claims
   (e.g. "COLOUR: 5") and what they're named. You'll check this against
   what's actually built in the file during color management — see
   `color-management.md`. A "blue"-looking swatch in the color bar can
   just be Cyan rendered on screen — don't assume a name from the swatch
   color alone; check the actual separation list later.

## 3. Isolate the center artwork and fix the job size

1. **Marquee-select the center artwork** (the real printable design, not
   the slug/KLD). There is often a very thin black die line right at the
   edge of the artwork — it'll come along in this selection.
2. **Invert the selection, then delete.** This removes the slug, KLD, and
   anything else sitting outside the artwork in one shot.
   - This step must happen **before** opening the Job Size dialog — see
     why below.
3. Open the **Job Size** dialog: `Cmd+Shift+J`. It lists Media Box, Crop
   Box, Bleed Box, Trim Box (each with current Size), plus Set To / Size
   fields and buttons: Apply, Fit, Clip, Undo Size, Copy To All.
4. Click **Fit** — sizes the box to the bounding box of whatever artwork
   is currently on the page.
5. Click **Copy To All** — applies that corrected size across this page's
   separations. (Confirmed: this only applies **to the current page**,
   not to other pages/components in the same file — repeat per page.)
6. **Check the result against the slug's stated job size.** If it's off,
   the usual cause is the thin black die line still sitting at the
   artwork edge — its stroke width gets included in the Fit bounding box
   and inflates the measured size.
   - Delete the die line.
   - Re-run `Cmd+Shift+J` → Fit → Copy To All. This should now land
     exactly on the slug's stated size.

**Why delete slug/KLD before running Fit, not after:** Fit sizes the job
box to *whatever artwork remains on the page*, not to your current
selection. If the slug/KLD are still present anywhere on the page (even
deselected), Fit will balloon the job size to include them. So the
delete has to happen first, and only the die line is left as a possible
source of a wrong-size result afterward.

**General rule, confirmed on a real job:** before trusting Fit, clear out
anything that is out-of-job or hidden on the page — not just the
slug/KLD/die line, but any other stray or hidden object — then Fit. The
goal is always to land exactly on the slug's stated job size (e.g.
200×300mm).

## Job folder structure

Each job gets a root folder named `<Job Code> <Job Name> (<Party Name>)`,
e.g. `JE32333 Gold Palak Paneer Snack (TLC Katni)`. The `.ap` working file
lives directly in that root folder. Inside it, four subfolders:

- **INPUT** — raw files as received from the party/designer: JPEG, CDR,
  PDF.
- **LINK** — the PSD files used for image-level trapping done in
  Photoshop (separate from the vector trapping done in ArtPro — see
  `trapping.md`); once that Photoshop trap work is exported to TIFF, the
  TIFF is saved here too. These are the picture-linked raster files the
  ArtPro artwork actually references.
- **MAT** — the staging drop for the file as it comes out of import: this
  is the "mat" folder referenced above (files land here with the
  `...imported` suffix), and ArtPro's own TIFF export taken at import
  time is also kept here.
- **OUT** — the final exported TIFFs once the job is completely
  finished.
