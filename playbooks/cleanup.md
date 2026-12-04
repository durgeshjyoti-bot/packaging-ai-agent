# Cleanup

Covers: removing non-artwork elements and leftover junk geometry after the
file check (`file-check.md`) has confirmed job size. The slug/KLD/die-line
removal itself is documented there, since it's inseparable from getting the
job size right. This file covers what's left: invisible/junk objects with
no real ink.

## Remove "Trans" objects (not the same as white)

PDF imports often leave behind invisible leftover geometry — objects that
don't print but still sit in the file, left over from however the PDF was
constructed. These need to be found and deleted before color/trap work,
but they must not be confused with legitimate white objects.

**Key distinction:**

- An object with **every CMYK channel at 0%** is not "nothing" — it's
  **white**. That's a real, intentional color value and could easily be
  legitimate artwork (e.g. a deliberate white gap or white ink layer).
- ArtPro also has a genuine **"Trans"** attribute — a non-printing
  designation that is *not* a tint value at all, distinct from any
  0%/0%/0%/0% color. This is what actually marks an object as carrying no
  ink.

Conflating the two is the mistake to avoid: selecting-and-deleting by
"all channels 0%" would also catch real white artwork. Selecting by the
genuine "Trans" attribute only catches true non-printing junk.

**Technique:**

1. Draw a small disposable box **outside the job area** (so it can never
   be mistaken for real artwork).
2. With it selected, press `Cmd+Shift+T` to assign it the genuine
   **Trans** attribute (not a 0% tint — an actual non-printing
   designation).
3. With that box still selected, use Select Same Color (or equivalent) to
   select every other object in the file that shares that same genuine
   Trans attribute.
4. Delete the selection — this removes all the leftover junk geometry
   plus the disposable bait box itself, in one pass.

**Why outside the job area specifically:** it keeps the bait object from
ever being confused with real artwork while it exists, and guarantees
it's swept up in the same final delete without needing a separate check.
