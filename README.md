# Packaging AI Agent

An agent that automates packaging prepress work in Esko ArtPro 23.11 (Mac):
file checking/preflight, removing unwanted elements, color management,
trapping, and step & repeat — following playbooks captured from real,
human-driven sessions, and asking for help when a case isn't covered yet.

**Out of scope for this agent:** export, and image-level (Photoshop)
trapping — both are different enough processes (different tooling
entirely) that they'll be their own separate agents later, not playbooks
folded into this one. This agent covers ArtPro work only.

## How this works

1. A human does the work once in ArtPro, in a **local** Claude Code session
   running on the Mac that has ArtPro installed (Computer use only works in
   local, interactive sessions — not in cloud sessions like the one that
   authored this README).
2. That session writes up what it observed — steps, and the reasoning behind
   judgment calls — into `playbooks/`.
3. The agent follows that playbook on new files, asking the human whenever it
   hits something the playbook doesn't cover, then updates the playbook so it
   needs less help next time.

## Repo layout

- `playbooks/` — one doc per task (file check, cleanup, color management,
  trapping, step & repeat), each a step-by-step SOP plus the reasoning
  behind non-obvious decisions.
- `recordings/` — drop screen recordings of real ArtPro sessions here
  (gitignored, local only — see its README for naming convention and how
  a session should process one into a playbook update).
- `tiff-check/` — a separate, standalone tool (not part of the ArtPro agent
  above): a browser-based app for the engraving department to manually
  check separated TIFF plates against print/proof, replacing the old
  Photoshop channel-merge-and-toggle workflow. Open `tiff-check/index.html`
  directly, no install.
- `tiff-check-desktop/` — the same tool packaged as a standalone Windows/Mac
  app (Electron), with native folder access and reports/colors saved
  straight to disk instead of browser downloads. See its own README for how
  to run it or build installers.

## Status

Five playbooks are in from live walkthroughs across two different jobs/
styles (confirming the playbooks generalize, not just job-specific
quirks): `file-check.md` and `cleanup.md` are complete through job-size
correction and junk-object removal; `color-management.md` covers the
color audit (slug vs. actual separations — confirmed a job can hide more
than one process-built color), adding missing spot separations, the
manual repaint step, and verifying mandatory regulatory icons;
`trapping.md` covers vector trapping (spread/choke rules, trap distances,
Corners mitered-vs-rounded, fixing trap-object ink recipes) — this
agent's trapping scope; image-level (Photoshop) trapping is a separate
agent's concern, not a gap here; `step-and-repeat.md` covers the
pre-export JPEG/PDF check, tiling the job to the press sheet, importing
customer marks, and sizing the final sheet. `tiff-check` and
`tiff-check-desktop` are working tools, independent of this effort.
