# Proof of Care web

## Local preview

The home page is static. The guided visit and the console need the console server, which sends their transactions to Stellar testnet. From the repository root, with Node.js 22.12 or newer:

```sh
make setup    # once: keys and contracts on testnet
make dev      # console server and built site at http://localhost:8787
```

To work on the frontend with hot reload, keep that server running and start Vite in another terminal with `npm run dev -w web`. Its development proxy sends `/api` to port 8787. Open [the home page](http://localhost:5173/). The server accepts a tap only from its own `ORIGIN`, so record visits at `http://localhost:8787`, or start the server with `ORIGIN=http://localhost:5173`.

To inspect the production build, run the following commands and open [the built site](http://localhost:4173/).

```sh
npm run build:web
npm run preview -w web
```

Vite serves the static output in `web/dist/`. The preview server disables API proxying, so only the home page works fully there. The 1200 × 630 social preview is [share.jpg](public/art/share.jpg). The image path is origin-relative locally. If there is an approved public host in the future, set `PUBLIC_SITE_ORIGIN` to its origin at build time for an absolute Open Graph image URL.

## Try the visit

1. Start the demo. Drag the card onto the phone, tap the card, or activate the tap button with a keyboard. The browser makes a test card, the server enrolls it, and the tap pays a visit on testnet. This takes about 15 seconds.
2. Send the same signature again. The contract refuses it.
3. Follow the payment. The contract draws half of the visits for an audit. If yours is drawn, tap again within two minutes, or let the time run out. If not, release the rest after the window.
4. Open the app. The visit is listed in **Payouts**. **Enroll** takes a FIDO2 card, a USB key or another test card. **Outcomes** has the clinician's confirmation. **Program** shows the rules and contract addresses.

A [test card](src/testcard.ts) is a P-256 key made with WebCrypto. The private key stays in this browser's local storage, next to the language choice, and is never sent. It signs what a FIDO2 card would sign. It cannot show that a physical card was present.

## Evidence and limits

The [public receipts](src/records.ts) are pinned to the December 2026 project records in the [README](../README.md#deployment-on-testnet) and [deployment snapshot](../deployments/testnet.json). A new local deployment replaces the latter. Check the pinned date, transaction IDs and labels together before refreshing them. Receipts cover separate runs. Explorer links are optional and historical transactions may disappear after a testnet reset.

A tap establishes credential presence. It cannot establish who held the card, treatment quality, adherence or recovery. The standard testnet flow can link visits and outcomes through pseudonymous handles. Funds are pooled. A grant deposit cannot be assigned to an individual visit.

The routes `#/demo`, `#/visit`, `#/result`, `#/enroll`, `#/payouts`, `#/outcomes` and `#/program` use the same-origin console API. Hardware use requires a correctly configured secure WebAuthn origin. See the [hardware notes](../docs/hardware-run.md) before using the connected console.

The signing server holds several roles and has no login. It runs locally, or on a public address with request limits ([hosting](../docs/deploy.md)). It returns the latest 20 payouts and available grant events. There is no full-history endpoint, offline submission queue, or local record cache for the connected console. Script-only workflows such as private batches, bridging and anchor withdrawals remain outside the console.

## Checks

```sh
npm run typecheck -w web
npx playwright install chromium-headless-shell
npm run test:local -w web
```

The local suite builds and serves the static site on loopback and needs no network. Playwright blocks external requests and answers API requests from a [fake server](e2e/fake-server.ts), which keeps records in memory, moves no money and verifies the signatures of test cards. The suite visits desktop, tablet and mobile layouts, and the disconnected and empty screens. The repository command `npm run e2e` runs the same pages against testnet.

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
- [Guided visit](src/demo.ts) and [test card](src/testcard.ts)
- [Console routing](src/console/index.ts), [field workflows](src/console/visits.ts) and [review workflows](src/console/reviews.ts)
- [Local browser suite](e2e/local.ts)

## Screenshots

Captured by the local suite: a fixed clock, fictional patients and the fake server, so the transactions in them do not exist. The [project README](../README.md) has screenshots taken on testnet.

| Public site | Guided visit | Console |
| --- | --- | --- |
| [Desktop](screenshots/desktop-home.png) | [Tap the card](screenshots/desktop-demo.png) | [Review payouts](screenshots/desktop-payouts.png) |
| [Mobile](screenshots/mobile-home.png) | | [Kunjungan baru](screenshots/mobile-kunjungan.png) |
