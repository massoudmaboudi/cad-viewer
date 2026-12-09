---
'@mlightcad/pdf-renderer': patch
'@mlightcad/three-renderer': patch
'@mlightcad/cad-simple-viewer': patch
'@mlightcad/cad-pdf-core': patch
'@mlightcad/cad-pdf-plugin': patch
'@mlightcad/cad-agent-core': patch
---

Fix PDF framing for XCLIP’d multi-sheet drawings: shrink INSERT page fit to the keep-interior clip window, keep Zoom Smart on clipped roots (not leaf clusters), and use PDF drawable Smart/Extents instead of the canvas fitBox so neighboring sheets stay on the page. Async IMAGE boxes rebase through the entity CTM so they do not inflate model-space framing.
