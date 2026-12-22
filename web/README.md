# Proof of Care web

## Local preview

From the repository root with Node.js 22.12 or newer, install dependencies once and start the frontend.

```sh
npm ci
npm run dev -w web
```

Open [the home page](http://localhost:5173/), [the guided visit](http://localhost:5173/#/demo) or [the sample console](http://localhost:5173/#/app/visit). The public pages, demo and sample workflows run without a server API, wallet, key, account, RPC or environment file. Keep the workspace flag on the development command. The root development script starts the signing server.

To inspect the production build, run the following commands and open [the built site](http://localhost:4173/).

```sh
npm run build:web
npm run preview -w web
```

Vite serves the static output in `web/dist/`. The preview server disables API proxying. The 1200 × 630 social preview is [share.jpg](public/art/share.jpg). The image path is origin-relative locally. If there is an approved public host in the future, set `PUBLIC_SITE_ORIGIN` to its origin at build time for an absolute Open Graph image URL.

## Try the visit

1. Start the demo. Drag the card onto the phone, tap the card, or activate the tap button with a keyboard.
2. Check the visit details and try the same signature twice. Follow the sample Rp 50.000 tariff through an illustrative 10 TUSD pool.
3. Let the review window close. Go back and tap for the auditor instead. Compare the final receipts.
4. Open the sample app. Enroll a caregiver, record a visit and open **Payouts** to review the held amount. **Outcomes** includes a separate clinician confirmation. **Program** shows the rules and resets the sample session.

The sample app keeps fictional records in memory. Reloading starts over. Its first new visit is selected for audit and subsequent visits alternate to make both paths easy to test. The program on testnet uses a random draw. The public demo deliberately selects one audited visit and lets the visitor skip the wait. Neither local experience signs or submits anything. The language selection is the only preference stored in the browser.

## Evidence and limits

The [public receipts](src/records.ts) and [sample quote and grant data](src/console/snapshot.json) are pinned to the December 2026 project records in the [README](../README.md#deployment-on-testnet) and [deployment snapshot](../deployments/testnet.json). A new local deployment replaces the latter. Check the pinned date, transaction IDs, policy, quote and labels together before refreshing these fixtures. Receipts cover separate runs. Explorer links are optional and historical transactions may disappear after a testnet reset.

A tap establishes credential presence. It cannot establish who held the card, treatment quality, adherence or recovery. The standard testnet flow can link visits and outcomes through pseudonymous handles. Funds are pooled. A grant deposit cannot be assigned to an individual visit.

Only the original routes `#/visit`, `#/result`, `#/enroll`, `#/payouts`, `#/outcomes` and the added `#/program` route use the same-origin console API. The existing Vite development proxy targets the local console on port 8787. Hardware use requires a correctly configured secure WebAuthn origin. See the [hardware notes](../docs/hardware-run.md) before using the connected console.

The signing server holds several roles and has no login. It runs locally, or on a public address with request limits ([hosting](../docs/deploy.md)). It returns the latest 20 payouts and available grant events. There is no full-history endpoint, offline submission queue, or local record cache for the connected console. Script-only workflows such as private batches, bridging and anchor withdrawals remain outside the console.

## Checks

```sh
npm run typecheck -w web
npx playwright install chromium-headless-shell
npm run test:local -w web
```

The local suite builds and serves the static site on loopback. Playwright blocks external requests, intercepts API requests for the disconnected and empty screens, and visits desktop, tablet and mobile layouts. The separate repository command `npm run e2e` targets testnet and is outside local preview testing.

To reproduce screenshot capture, accessibility scans and lint on a POSIX shell, install the optional tools in a temporary directory.

```sh
tools_dir="$(mktemp -d)"
npm install --prefix "$tools_dir" --no-audit --no-fund axe-core@4.14.1 oxlint@1.99.0
"$tools_dir/node_modules/.bin/oxlint" web/src web/e2e web/vite.config.ts --deny-warnings
AXE_SOURCE="$tools_dir/node_modules/axe-core/axe.min.js" SHOTS="$tools_dir/screens" npm run test:local -w web
```

## Design and implementation

The sun and two pairs of leaves in the mark echo the landscape on the card. The visit illustration puts the phone in the worker’s hand and the card in the patient’s. The same object becomes the demo control. Deep green marks actions, amber marks a hold, and text states the decision wherever color carries meaning.

- [Artwork, prompts and font licenses](ARTWORK.md)
- [Public page](src/landing.ts) rendered to HTML at build time, with English and Bahasa Indonesia copy
- [Shared typography, color, spacing and controls](src/style.css) and [icons](src/icons.ts)
- [Guided simulation](src/demo.ts) and [sample adapter](src/console/sample.ts)
- [Console routing](src/console/index.ts), [field workflows](src/console/visits.ts) and [review workflows](src/console/reviews.ts)
- [Local browser suite](e2e/local.ts)

## Screenshots

Captured locally with a fixed clock, fictional patients and simulated taps.

| Public site | Guided visit | Sample console |
| --- | --- | --- |
| [Desktop](screenshots/desktop-home.png) | [Tap the card](screenshots/desktop-demo.png) | [Review payouts](screenshots/desktop-payouts.png) |
| [Mobile](screenshots/mobile-home.png) | | [Kunjungan baru](screenshots/mobile-kunjungan.png) |
