---
'@mlightcad/cad-html-exporter': minor
---

Add an opt-in `fontsMode: 'strict-offline'` to the headless HTML exporter. It requires `fontsDir`, never makes a remote font request, and throws `AcExHtmlFontError` listing the missing or unreadable fonts the drawing needs. The default behaviour is unchanged.
