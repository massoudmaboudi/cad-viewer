---
'@mlightcad/cad-diff-viewer': minor
---

`AcApDiffViewer` now renders MText on the main thread by default, matching `MlCadViewer`. Worker-pool text rendering parses mesh fonts once per pool worker, so text-heavy drawings could exhaust renderer memory and crash the tab while a pane opened. Hosts that prefer the faster worker path can pass the new `useMainThreadDraw: false` option.

Opening a drawing in the second pane while the first pane was still finishing an open no longer restores the second pane's empty drop card or moves focus back to the first pane: the pane keeps its incoming file name in the header and stays focused until its own open settles.
