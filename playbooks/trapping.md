# Trapping

Covers: vector trapping inside ArtPro, done after color management
(`color-management.md`) has fixed up the separations. Captured from a real
job (`JE32333 Gold Palak Paneer Snack.ap`, a Reverse-print job) by watching
~13 minutes of hand-trapping on one small multi-color graphic element (the
"Gold" logo mark + mascot). Confirmed this element-by-element approach is
how the whole job gets trapped, not a special case for this graphic alone.

**Scope note:** this covers trapping of vector artwork only. Placed
raster images (photos) are trapped separately in Photoshop and brought
back in via picture links (see "Job folder structure" in
`file-check.md` — the `LINK` folder). That Photoshop sub-workflow is out
of scope for this agent entirely — it belongs to a separate,
Photoshop-specific agent, not a gap in this one.

## Tool

`Prepress → Trapping` opens trap-related commands; the actual work is
done through the floating **Interactive Trapping** panel:

- **Distance** — the trap amount, set per-edge/per-case (see below).
- **Corners** — `mitered` or `rounded` depending on the shape being
  trapped (confirmed varies by job/graphic — e.g. a sharp-edged logo
  mark used `mitered`, while intricate silhouette/cutout shapes on a
  different job used `rounded`). Match it to the shape, not a fixed
  default.
- **Mode** — left at `Overprint`.
- **Miter Limit** — left at default (`4.000`).
- **Spread / Spread Part / Choke / Choke Part / Other Part** — the
  actual trap actions, applied to a selected object/edge.

## Deciding Spread vs. Choke

The governing rule is **print sequence**: if **Ground** (the job's
background spot ink — see `color-management.md`) prints **before**
Cyan/Magenta/Yellow in the ink lay-down order, then all of those process
colors — **excluding Black** — get **Spread**: the later-printed ink is
expanded slightly so it overlaps the earlier-printed Ground enough to
survive minor misregistration.

## Distance, by case

Three different situations call for different trap distances — these
aren't arbitrary, each is sized to what's actually at risk on press:

1. **Black outlines on a graphic** (e.g. the cartoon mascot's black
   keylines): target **~0.2mm** normally. On a **bigger job size**, go up
   to **0.3–0.4mm** — a larger printed piece needs more trap to survive
   the same registration tolerance at that scale. Check the result isn't
   squeezing the outline too narrow.
   - In this specific case, rather than spreading the full distance on
     one side only, **split it half-and-half between Ground and the
     process color** — each moves halfway, instead of one side doing all
     the work. This is what keeps the black outline's visual weight even
     on both sides.
2. **White-outlined text**: first check whether the text is a single
   (regular) weight or a double/bold weight — that decides how much
   choke it can take without eating the counters/thin strokes. Choke with
   a minimum of **~0.05mm** for regular text, up to **~0.1mm** if the
   text is bigger/bolder.

## After Spread/Choke: verify the trap object's ink recipe

ArtPro's automatic Spread/Choke doesn't always build the correct ink mix
on the resulting trap shape. After applying it, open **Paint Style** on
the new trap object and manually check/fix its separation percentages so
they match what's actually adjacent — e.g. a trap object that should be
pure Magenta needs Magenta at 100% and every other channel explicitly set
to **"trans"** (not 0% — see the Trans vs. white distinction in
`cleanup.md`; the same real non-printing state applies per-channel here,
not just at the whole-object level).

## Still to document / open questions

- What `Object → Path` was being used for mid-trap in the recording —
  unclear from the video alone, need to ask next time.
