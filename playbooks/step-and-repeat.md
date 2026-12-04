# Step & Repeat

Covers: the stage after the single-up file is fully finished (file check,
cleanup, color management, and trapping all done) — tiling it to fill the
press sheet/cylinder, adding the customer's registration marks, and sizing
the final output sheet. Confirmed this always happens last, once the file
is complete.

## Pre-check exports, before Step & Repeat

Before tiling, export two check copies of the finished single-up file:

1. A **JPEG**, saved into the job's `INPUT` folder, with **`_P`** appended
   to the filename right before the extension (e.g.
   `JE32333 Gold Palak Paneer Snack_P.jpg`) — used to visually check the
   file in another internal tool.
2. A **PDF**, saved into the **Print** folder — one of the hot folders
   shown in the Finder sidebar/toolbar (alongside Prepress, Prepress
   Check, RGB Check) that automatically processes whatever is dropped in.

## Step & Repeat

1. Open the **Step & Repeat Interactive** panel (`Prepress → Step &
   Repeat`). It shows the source picture, its size (the corrected job
   size, e.g. 200×300mm), and fields for Vertical/Horizontal **Count**,
   **Fill Size**, **Bleed**, rotation/angle toggles, and Generate
   controls (Make New Job, Immediate, Generate/Rectangle/Reset, Marks...,
   Generate Marks, Cut Marks).

2. **Set Vertical/Horizontal count.** The formula, worked from the
   slug's own numbers:
   - **Vertical count = Circumference ÷ job height** (e.g. Circum
     400mm ÷ job height 200mm = 2).
   - **Horizontal count = Pet Size ÷ job width**, rounded down (e.g. Pet
     Size 920mm ÷ job width 300mm ≈ 3.07 → 3), leaving the remaining
     width as space for marks.
   - **Important:** don't just trust this formula blindly — the actual
     count is written in the job's own soft-copy specification, and that
     document is the authority. Always confirm/ask rather than assume
     the computed value is right for a given job.

3. **Bleed: 0.5mm** between repeats (standard value).

4. Click **Marks...** to open an "Import Marks File" browser pointed at
   a shared **Marks** library folder, full of per-customer templates
   (e.g. `TLC KATNI ARC MARKS BU.ap`). **Pick the file matching this
   job's party name** — that's the only selection criterion.

5. **Generate** (and **Generate Marks**) — this creates a new document
   titled `S&R of <job name>.ap`, with the job tiled in the grid you set
   and the party's marks placed around it. The marks include a vertical
   info strip auto-filled with the file name, date/time, cylinder size
   fields, and the separation order (Black, Ground, Cyan, Magenta,
   Yellow — confirms the Ground-before-CMY print sequence from
   `trapping.md`).

6. On the generated S&R document, reopen **Job Size** (`Cmd+Shift+J`)
   and set the overall sheet dimensions to the slug's **Pet Size** and
   **Circumference** — Circumference maps to the vertical dimension,
   Pet Size to the horizontal, matching the count formula above. This
   forces the final sheet to the actual substrate/cylinder dimensions.

7. **Save location:** the S&R file is saved in the **job's root folder
   itself** — the same level as `INPUT`/`LINK`/`MAT`/`OUT`, not inside
   any of those four.

## Still to document

Export (from the finished S&R file) — a separate recording is coming
for this.
