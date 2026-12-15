# LuminaX website

Live at https://lumina-cycle.web.app (Firebase project `petal-f7d76`).

- `public/` – the app (index.html, firebase-adapter.js, service worker, info pages)
- `functions-yoco/` – Yoco card payments (Cloud Functions, codebase `yoco`)

**Deploys:** every push to `main` that changes `public/` puts the site live
through GitHub Actions (`.github/workflows/deploy.yml`). To deploy by hand,
open Actions → *Deploy LuminaX website* → *Run workflow*.

Functions are still deployed from a computer:
`firebase deploy --only functions:yoco`.
