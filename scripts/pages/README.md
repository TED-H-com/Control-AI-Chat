# Public demo maintenance

Build `site/` and the preview in `web/demo/` into `web/pages-dist/`. Serve it over HTTP on localhost or use HTTPS.
The demo has no backend. It must work with `connect-src 'none'`. Never include
credentials, real requests or installation data in this folder.

Use Node 24 with the locked dependencies in `server/` and `web/` installed via
`npm ci`. Run the following from the repository root.

```sh
node scripts/pages/build.mjs
node scripts/pages/readmes.mjs
node scripts/pages/readmes.mjs --check
node --test scripts/pages/test.mjs
node web/demo/build.mjs
git diff --check
python3 -m http.server 17863 --bind 127.0.0.1 --directory web/pages-dist
```

In another shell, set `CHROMIUM` to the browser executable and run
`node scripts/pages/browser.mjs`. Pass the deployed project URL with a trailing
slash as the first argument to verify Pages.

- `web/demo/main.jsx` renders the chat and admin components used by the application.
  Only the demo build routes requests, history and storage to local adapters. The
  policy lab lives at `demo/lab.html`. No real login, program key or server is needed.
  Check both views on desktop and mobile after changing the web client.
- Edit the bilingual landing page through `site/page.json` and the project-page
  kit linked at the top of `site/index.html`. Keep the demo URLs in the sitemap.
- Edit `site/demo/guide.mjs` and `scripts/pages/readmes.mjs` for the localized guides.
  Regenerate all three READMEs together.
- `site/demo/samples.mjs` contains the exact fictional masked prompts, reviewed
  recordings, recording date and standard short-text rates. Recheck availability
  and prices before replacing a recording. Never substitute a reply for edited text.
- `scripts/pages/policy.js` bundles selected project detectors and the action
  ranking into `site/demo/policy.mjs` with the version of esbuild locked by the
  server toolchain. Commit the generated module so static mirrors work. The page
  uses sample rules and simple labels. It omits fingerprinting, server state,
  actual dispatch, billing and the audit chain. Never use the browser demo as
  an enforcement layer.
