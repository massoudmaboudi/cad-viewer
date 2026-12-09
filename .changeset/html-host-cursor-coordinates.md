---
'@mlightcad/cad-html-core': minor
'@mlightcad/cad-html-plugin': minor
---

Add an opt-in `set-cursor-reporting` command to the HTML host bridge. While enabled, the viewer posts `cursor` messages with the pointer's drawing coordinates (`{ x, y, z }`, or `null` off the canvas), throttled to one per animation frame.
