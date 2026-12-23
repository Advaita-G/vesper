# Vesper
A local web app that finds internships overnight, drafts the applications and sends the ones a person approves in the morning.

- Node 22.18 or newer, plain ES modules, no framework. The page is `prototypes/index.{html,css,js}` plus `sea.js` (2D WebGL water).
- Run: `npm start` (127.0.0.1 only). Night run: `npm run night`. Setup check: `npm run doctor`.
- Test: `npm test`. One area: `node --test test/web/website.test.mjs`.
- UI check: look at every screen at 1322x815 and 375x812 in a hidden browser.
- Only files listed in `SITE_FILES` in `src/web/server.mjs` are served.
- Hard limit: tests and previews never submit to a real company. Use `isTestInbox` and a fake `submitForm`.
- Never commit secrets, a résumé or the Vesper home folder. Text from job posts never goes through innerHTML.
- If Smaran asks you to finish or run Vesper, follow `SMARAN.md`.
