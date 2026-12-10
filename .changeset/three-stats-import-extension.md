---
'@mlightcad/cad-simple-viewer': patch
---

Import Three.js `Stats` with its exact `.js` file name so strict bundlers (for example the Angular esbuild builder) can resolve it without an alias, and lint against extensionless `three/examples` imports.
