# Testnet evidence

[Documentation](README.md) · [Architecture](architecture.md) · [Reproduce the runs](README.md#testnet-setup)

These receipts cover **21 and 22 December 2026 UTC**. The [local program](https://stellar.expert/explorer/testnet/contract/CCIPLBC3V6MZ7TTL4VBA6KDPAPQBVI43QE5YRPU54OY4QX64IQHEGTXR) and [hosted program](https://stellar.expert/explorer/testnet/contract/CBT7F3CCEI5TOP6ZHDA3L53SZQQRQDG4Z3EJY5DHOASHVXGA65LUAH2O) use the same Wasm and payment policy, with separate credentials, accounts and balances. Both were deployed on 22 December with card revocation and donor withdrawals. The USB key, bridge, withdrawal and private batch runs used earlier contracts, linked in each section. TUSD is a test asset. The USDC examples use separate programs and test tokens.

[Console](#console-walkthrough) · [USB hardware](#physical-usb-key) · [Visit and audit](#visit-and-audit) · [Delegation](#caregiver-delegation) · [Revocation](#revocation-and-unspent-funds) · [Funding](#grants-and-fees) · [Bridge](#usdc-from-arc) · [Withdrawal](#anchor-withdrawal) · [Private batch](#private-batch) · [Fees](#network-fees)

## Console walkthrough

The [browser suite](../web/e2e/virtual-authenticator.ts) drove Chrome with a virtual NFC authenticator on a Pixel 7 viewport. These screenshots show Patient F on 22 December. The worker's balance includes earlier payments. The hashes below match those on screen.

| Screen | What to check in the transaction |
| --- | --- |
| [Enroll](screenshots/enroll.png) | The desk [enrolled a new credential](https://stellar.expert/explorer/testnet/tx/a75a2312f2266fa4499cf660dc2df239fdac5b8f3619bddf83fb2d2a8bbdbf9b). |
| [Visit](screenshots/visit.png) and [receipt](screenshots/paid.png) | The [payment](https://stellar.expert/explorer/testnet/tx/36ed6e5222beef2eff1060ab2fab663f62a4a4d9d3520ca5395044d90454c217) transferred 1.8990775 TUSD and reserved 0.8138904. The visit was selected for audit. |
| [Replay](screenshots/replay.png) | The [second submission](https://stellar.expert/explorer/testnet/tx/c013491d2ceba6883ad0b3cad7374ed0b716c6eb7e589f9e607c3690e8deca98) failed with `NonceUsed` (#3). |
| [Pending audit](screenshots/audit.png) and [release](screenshots/payouts.png) | A [second tap](https://stellar.expert/explorer/testnet/tx/24e71a39a93393e5970d6fa0e4ef24805a25ae2986ece49015a748362508d9cb) released the reserve 15 seconds after the visit. |
| [Outcome](screenshots/outcome.png) | The [clinician attestation](https://stellar.expert/explorer/testnet/tx/1a7837f92cf8ed23da19e354b672da15fe5454b84367b7b2fce7b61d0142fa27) paid a separate 5.4259359 TUSD bonus. |

### Earlier browser runs

On 21 December, `make e2e` used virtual authenticators against the previous local program. Both direct visits were unselected. A local OpenZeppelin Relayer sponsored the visits and settlements.

| Chrome profile | Transactions in order |
| --- | --- |
| Phone viewport, U2F over NFC | [Enroll](https://stellar.expert/explorer/testnet/tx/8de984d23fe3f4c109ce8a882b9dc698f9f7d47a80c06dd682beab84b9bcc112) · [Pay](https://stellar.expert/explorer/testnet/tx/9c23273d6bc684a1bd68ea861bcae84f3eae8622db663e76120ce6863f044cc2) · [Reject replay](https://stellar.expert/explorer/testnet/tx/2430d3428fa1c54e897deb7af190a9d5b5d6ae37964a058ec829d20455ab5fbe) · [Settle](https://stellar.expert/explorer/testnet/tx/4d9300bfe25f96ef58436d2c483fc37d026e88573f2faf520553c4e110a084eb) · [Bonus](https://stellar.expert/explorer/testnet/tx/428e8f2d9cfc731fa437ffe86d6dc0e643ee4d82f7d5b857a6c9c200acf20c12) |
| Desktop, CTAP2 over USB | [Enroll](https://stellar.expert/explorer/testnet/tx/ea6a6a2883665e644a44917c154fcf8b995bda3f7d89204a2b521481c14c6c6a) · [Pay](https://stellar.expert/explorer/testnet/tx/d5bc0fb96c52ed2187f407ebce3a30512f303e236ff8c1916bf2ddcfff8818bd) · [Reject replay](https://stellar.expert/explorer/testnet/tx/a86ac66649d2de2447bd04fd18597447883c6088369565f5a20c2eb57167a13a) · [Settle](https://stellar.expert/explorer/testnet/tx/2bc3f7a74d51af853ba544d8e16daac2dcbc4bd1e9ab45b32917cc9e39d47add) · [Bonus](https://stellar.expert/explorer/testnet/tx/c5c148949ff87ec5f9386577b312f62a9d8a53422fb5f53c77eb2005e13849c4) |
| Desktop, caregiver over USB | [Enroll](https://stellar.expert/explorer/testnet/tx/8a9ce1770c369e33db8ecde44c71c4dae0e040b19e9d323e229e09a2bad6bdc7) · [Pay](https://stellar.expert/explorer/testnet/tx/739c0c946b7e33884590a1d7e7abe225307281d0cf4ddb310531cb80b93f5249) · [Reject replay](https://stellar.expert/explorer/testnet/tx/b4eac2c267d8efcb396a494aaf603c3ff77a188fe2a070bf6169c69842bdb702) |

## Physical USB key

One YubiKey signed three visits in Chrome on Windows. The first two used `http://localhost:8787`. The third used the [hosted console](https://proofofcare.fly.dev/#/enroll), as did a separate Android run. Device details come from the operator's notes and the [site's hardware records](../web/src/landing.ts). The assertion itself does not identify the transport.

| Run | Transactions | Result |
| --- | --- | --- |
| 21 Dec, [first contract](https://stellar.expert/explorer/testnet/contract/CACIBNRP46FCPXGXTAB2M2TUPYHLPCP34KU373VWLNR3RQYS74AOOTOS) | [Enroll](https://stellar.expert/explorer/testnet/tx/b694ba163cda881272dca1fc89e8f01a8537847a549fadc9f4238c9b35761a75) · [Pay](https://stellar.expert/explorer/testnet/tx/3b27318300d9584e6f99abe48d748f551481d2197a10ced770da8b8b3f16c790) · [Reject replay](https://stellar.expert/explorer/testnet/tx/d71dbb6f421b70694db4c6a503f9eee4fbd4847c23402f1c9f6870cf0a3c409d) | Flat 3 TUSD, before the beacon, audits and rupiah pricing. Also tried in Edge. |
| 22 Dec, [local](https://stellar.expert/explorer/testnet/contract/CCXDXR5QIQP6M2JPW7RLF73WEZRGATUNGBF64J4MYKCC3NFVZAGEEZ5J) | [Enroll](https://stellar.expert/explorer/testnet/tx/91dc0d1a99c31de2a8d28b4ba6902ebc8baf7d1b65329a3c0f9a358e706f26f2) · [Pay](https://stellar.expert/explorer/testnet/tx/1502cbb9711dae3012524cc0e05762d7ff904759e0422d5d3f8b516f23402903) · [Reject replay](https://stellar.expert/explorer/testnet/tx/be3147a8c7649b312a36bb87e4ce8017552b158e0c2ea1710a906891bae3c5a3) | 1.9042437 TUSD immediately, 0.8161045 held. No audit requested. |
| 22 Dec, [hosted](https://stellar.expert/explorer/testnet/contract/CCOEMEXEAZQ3OVSQF7VZUIOYEK5YOGQEJIMFNUROZ24BBPJIBZGTBIMD) | [Enroll](https://stellar.expert/explorer/testnet/tx/17ca4d154c1de0a62b7dc22f536828725ebddbeac3707ffd81bfeb43eed9e9d8) · [Pay](https://stellar.expert/explorer/testnet/tx/e7ca0a0c6ee9588968b316c73930145e1ea27309bd7d3e57f486273de59f97a4) · [Pass audit](https://stellar.expert/explorer/testnet/tx/595d72efa2d59978adc9fb8c593085c598e92dc0589966955669324db0373c48) | Same split. A second touch 35 seconds later released 0.8161045 TUSD. Replay was not repeated here. |

**Android, 22 December.** The [hosted enrollment](https://stellar.expert/explorer/testnet/tx/ed236cc3833abecb77ff71d8b4c065c2ed144e35052e8a16ab274f5ca5c2cff3) and [paid visit](https://stellar.expert/explorer/testnet/tx/993eece478810c3231c44060335b24dc50072c0151a1fe0a5584a85d9dc8210b) share the same patient handle. The visit paid 1.9042437 TUSD and held 0.8161045. It was not selected for audit. The credential reported counter 4.

All four visits reported user presence without user verification. The first two desktop credentials each reported counter 7. The hosted desktop credential reported 9 for the visit and 12 for the audit. Both signatures verified against the enrolled key. A separate credential produced 6, 10 and 18 on successive touches. Only the [first touch](https://stellar.expert/explorer/testnet/tx/49e3c043a74bbda2d461d2b1119d796e031e4c4a01632e377b96fbfc05d1fcbd) paid a visit. The other two were local checks. That visit's audit window elapsed without an audit tap.

No physical NFC or hardware caregiver run is recorded. See the [hardware checklist](hardware-run.md).

## Visit and audit

The [22 December demo](../deployments/testnet.json) used software credentials. At 18,430 IDR per USD, the Rp 50,000 tariff converted to **2.7129679 TUSD**.

| Step | Receipt or result |
| --- | --- |
| Enroll at the desk | [Enrollment](https://stellar.expert/explorer/testnet/tx/5f5e4db12b2ee117c1fa9d9361598ad922562e6030430bfe920fcafc188cfe97) under rule 1 |
| Pay the first visit | [1.8990775 TUSD paid](https://stellar.expert/explorer/testnet/tx/03be8245a0ff53d415dc6067de8e4cad67ccebd850d6c4eae1ce4580e4e82c1b), 0.8138904 held |
| Submit that signature again | [Failed transaction](https://stellar.expert/explorer/testnet/tx/de51bf2fe1ac2fb009b61287c1f0ed1d9b08bf7b0ded9f1c1971b2af3332b8f1) with `NonceUsed`, no second transfer |
| Pass an audit with a second tap | [Reserve released](https://stellar.expert/explorer/testnet/tx/959da900199115b02c3523dd11929add35dfde78f92861e956af6c1ff8957ca4) to the worker |
| Miss an audit | [Settlement after expiry](https://stellar.expert/explorer/testnet/tx/35abcf72348176bd5c551a143a9febddfcf5b00d88f6dcd0ce5ab55d44a63e2c) returned the reserve to the pool |
| Settle a visit that was not drawn | [Reserve released](https://stellar.expert/explorer/testnet/tx/1974e82916bd716b2b74d41e7262430910d6561efb7177f40f87bf668d45637f) after the window |
| Attest an outcome | [5.4259359 TUSD bonus](https://stellar.expert/explorer/testnet/tx/6e07f6cb09ad14069341b148132821f636d3d7d90d3053b5eaa71b7401883d23) for Rp 100,000 |

Two of three visits were selected: [visit 1](https://stellar.expert/explorer/testnet/tx/03be8245a0ff53d415dc6067de8e4cad67ccebd850d6c4eae1ce4580e4e82c1b) (drawn), [visit 2](https://stellar.expert/explorer/testnet/tx/de4152fe0b6b9cc9bf4db4d97cc43a063021766c237fb766cd679b234726c01d) (not drawn), [visit 3](https://stellar.expert/explorer/testnet/tx/b4c6f2a4f0899d65ce186b6d51b1130d9d7beea0ac88b7732955b9fae3039730) (drawn).

The [demo script](../app/scripts/demo.ts) also simulated a worker substitution (`BadClientData`), an incorrect beacon (`BadBeacon`), a second visit that day (`DailyLimit`) and an excessive quote (`PriceOutOfBounds`). Only the [deliberately low exchange rate](https://stellar.expert/explorer/testnet/tx/3b451d15ffc652d4c1a07da750a098fe673bb841ffe36e5b25b0f4bc22ee2471) and [restoration](https://stellar.expert/explorer/testnet/tx/03211ee023047f7f61584618b4dfc5907c4f6e16db32e69ae91bcb55a6260b9e) were submitted for that price check. The rejected quote was a read.

## Caregiver delegation

The script [deployed](https://stellar.expert/explorer/testnet/tx/44aa0110acaca7ef94d0d2ca7371a3f4b9b1fb9cb7bebaf17d3e146a9b59024d) a [card account](https://stellar.expert/explorer/testnet/contract/CCAAMIMR47QSLFL2YNTYYQN4NSZH74XQLLJ54QDZTIIHJEAK7D2QW4TG), then [deployed](https://stellar.expert/explorer/testnet/tx/40061b59ad1541c332ef31f2f8901d0caa885cf0e2914c5feba822be634f386e) and [enrolled](https://stellar.expert/explorer/testnet/tx/0b037c98adc8a966011aed7dec414cbdbeb211645c28f91ce036a436d3c8e808) a [patient account](https://stellar.expert/explorer/testnet/contract/CAU5EDJY6F2FXO7X43SQQ2S3BMEWOQSR47TKIMZI4LVWLXRQJ34QQD6B) that delegates to it. A different card failed simulation with `UnknownDelegate`.

- The caregiver authorized a [paid visit](https://stellar.expert/explorer/testnet/tx/c32f0ae31124ae026390f7d886869598f7e154ed605da666bfce8a6fb0842585). Its [replay](https://stellar.expert/explorer/testnet/tx/90b4f26a043cb4c5a2eb5e2cc8b09234f61107d82bac5f8df635d42a269da8e1) failed with `NonceUsed`.
- That visit was drawn. A [caregiver tap with the auditor](https://stellar.expert/explorer/testnet/tx/bf464eea737d6078d70b01ef9e624c2a898f4cc53cb4fee8fff3bb864df51409) released the held share.
- The clinician's attestation for the same patient paid the worker the [5.4259359 TUSD bonus](https://stellar.expert/explorer/testnet/tx/82e577dcb1b4d36ca9debb47bea3674c5544370c64c031f7efa335416bf8bee2).

## Revocation and unspent funds

The program holder's key made these calls through the admin smart account. The `npm run admin` command [makes the same calls](README.md#program-administration).

| Step | Receipt or result |
| --- | --- |
| Revoke a lost card | [Enroll](https://stellar.expert/explorer/testnet/tx/3a51077035c57374c9bc794ce339fec7e1120b4f543f2a12f59786ad10348ad0) · [Revoke](https://stellar.expert/explorer/testnet/tx/38e690f0db729b6bc8c95cf12ec524623247b00364788cb26ad6043bb536de8d). The old card then failed simulation with `PatientNotEnrolled`. |
| Replace it under the same handle | [Enroll the new card](https://stellar.expert/explorer/testnet/tx/e575b19b7a95c2ef571ee64c977c30e63a416caa9b8a368bb26cbd572b8b0cc3) · [Pay its visit](https://stellar.expert/explorer/testnet/tx/4025852db18c42551263eb7c3a60ccb2810b01b74d567d98c554235888d23afb) |
| Remove a worker | [Register](https://stellar.expert/explorer/testnet/tx/481f309abbd0dc5dbf54362f891c17281d60f8621e07f5d703f311c61890fdb5) · [Remove](https://stellar.expert/explorer/testnet/tx/dd2a62ea5f01bf1454cf6dd5e4912e4d5b58eada95cb1785cd5d6c59a7975411). A visit for that worker then failed simulation with `KaderNotRegistered`. |
| Withdraw before the end date | Refused in simulation with `ProgramNotEnded` |
| Withdraw after the end date | A [separate program](https://stellar.expert/explorer/testnet/contract/CDBPEOKXRQJSQIHNXW4VCKAP2LB4UUBRWYQ4V2YWCP5UNSHBYZX2UKRP) that ended during the run: [Deploy](https://stellar.expert/explorer/testnet/tx/e21d406b5984a67a67b932276560a9f97a7707787f50c893251e876448f52389) · [Deposit 5 TUSD](https://stellar.expert/explorer/testnet/tx/9025cff0a9205fa93387d40ba0d97eeecd667f1f15b243f00c5c48b2ffa064ff) · [Withdraw it to the donor](https://stellar.expert/explorer/testnet/tx/1e32d3ff90daa977be3a9ff8ba38c326c239fdf32244260aa87e673aa5fedc5e) |

## Grants and fees

A donor deposited [6 TUSD for grant 1](https://stellar.expert/explorer/testnet/tx/568120976f2d1dc34e27d12837112571f4ce4cce377c378293ba62be7a37c02a) and [4 TUSD for grant 2](https://stellar.expert/explorer/testnet/tx/b66c9953d996793bc313934e0a57e4dac00454b700367e1e9818c5930691ba31). The token's `transfer` events distinguish the two `to_muxed_id` values. The program gained 10 TUSD in one pool. The [deployment record](../deployments/testnet.json) includes both full deposit addresses under `demo.grants`.

On 21 December, in a [fee-bump transaction](https://stellar.expert/explorer/testnet/tx/860a7e8533ac7506f6a80bc30e6b873f78162f6a3a80a575a6f7a9514bc455e3), the OpenZeppelin Relayer's [fee account](https://stellar.expert/explorer/testnet/account/GB4OJZHT3AOFDTIQ5Y73TDCGICCVVTEINKGVSO4HSNYZDYGJCVC2UO37) paid 3,091,504 stroops. The inner transaction source spent no XLM.

## Programs and roles

The [local snapshot](../deployments/testnet.json) records the contracts below. The [Fly deployment](../deployments/hosted.json) has its own [deployment transaction](https://stellar.expert/explorer/testnet/tx/0e98e365b357e6aacd43a3c31bd18bb11a6b0caf5a1958409878715e2389e465), RP ID and desk expiry. It uses a direct relayer. See [hosting](deploy.md).

| Local setup | Transactions and accounts |
| --- | --- |
| Price | [Deploy](https://stellar.expert/explorer/testnet/tx/a97abbcbf19a1f53af98a3f22de8afca73dfe48ae265ee3d286654b16550dae1) the [SEP-40 oracle](https://stellar.expert/explorer/testnet/contract/CCZKSP3ZQ5JTZD46DJXY3OTNDXPN3QN2RC55TQ7V7P7PIVDOFUFLIG5N) and [post](https://stellar.expert/explorer/testnet/tx/40c857febdfc5ef6fad8fb83b1c5788e00542381b4fb04d941b461acdb8ad113) the 22 December ECB rate |
| Administration | [Deploy](https://stellar.expert/explorer/testnet/tx/1a2ea5d68850fde7657f50fb4a93543efe7a018d3d157f2d666af49ed1f13a1d) the [OpenZeppelin account](https://stellar.expert/explorer/testnet/contract/CDFP76JTMLWQ5322LLS6IC6CNHMO6K6JIYIXRYYWXVSRS44KF2WKZ3RB) and [deploy](https://stellar.expert/explorer/testnet/tx/f9b39f51cda53f035538321d68a476c847848d168b1da17d69dcfb574d2d20fe) the [allowlist policy](https://stellar.expert/explorer/testnet/contract/CDAECVAZSGNUFIHFW6JPSOWMNXQS5MOPGYLSNZYC4NFW26WT45BFHRRW) |
| Program | [Deploy](https://stellar.expert/explorer/testnet/tx/fa4a80db0466928201ce376297b95c7a467a00af58f6ac41a03c24d7878bb1c5) [care_program](https://stellar.expert/explorer/testnet/contract/CCIPLBC3V6MZ7TTL4VBA6KDPAPQBVI43QE5YRPU54OY4QX64IQHEGTXR) and [mint 1,000 TUSD](https://stellar.expert/explorer/testnet/tx/ee75a81c1ba699d093a6c294d40485fae5ead23c5771786a7ad51b9ee311c62a) through the [asset contract](https://stellar.expert/explorer/testnet/contract/CBN4ERC3SADHJEGGYJN4MQCIQD45DNHTPB4QXOSWUMACOOG4WA5ZTJ5R) |
| Desk authority | [Add rule 1](https://stellar.expert/explorer/testnet/tx/fdba0d24e4c7e9e94e1496b72b22c8e6a4f3f06aa7be5bf0cbd3bdb3ccf88ce9) for `enroll` and `enroll_account` through ledger 6,904,414 |
| Roles | Register the [worker](https://stellar.expert/explorer/testnet/account/GD44JXZAB5RM5XVV63YLCRQOI2TF7NEYIQVASX6HTFSD2KLKTSPPX64O) ([transaction](https://stellar.expert/explorer/testnet/tx/e2256cdbae50dbc2adffb6fa2323204ee27e436827f04ada3dcb40886f1987aa)), [auditor](https://stellar.expert/explorer/testnet/account/GDZYUEDQK74RZHA6SSCLTLTO4J4DW54V2P2XHRX4QAB7HW7ZQ2PDRGY7) ([transaction](https://stellar.expert/explorer/testnet/tx/8f88b52fc52ccd3f35d6ae5e9f69e26e39fc9f8bb271ab3d75c932a5c05af9bb)) and [clinician](https://stellar.expert/explorer/testnet/account/GCRFVUU6OLOTQMF6TE6RD6V3HDJ2RMR5TRO3STWNDQQAPVY5CDOKSYUX) ([transaction](https://stellar.expert/explorer/testnet/tx/9e548d6c667154029ec9a5005ac54aff66c9b30b34bb7ea42f78d058f5ad191f)) |
| Daily state | [Post the beacon](https://stellar.expert/explorer/testnet/tx/f356f546bb36f35af045a00c00c0882724008546e178ef191e10890e94c81fc1) |
| Rule lifecycle | [Add rule 2](https://stellar.expert/explorer/testnet/tx/db5dfd7b1c8d447ef924935446d6331888a6642dc9179c4a5d6179227f7fc965) · [Enroll](https://stellar.expert/explorer/testnet/tx/8ebca54c8003e47f7fc86ae0f78a801ff33cf3df0ef5acef8a070856f5855e20) · [Remove rule](https://stellar.expert/explorer/testnet/tx/dc7f7a74f007369aabe1c7db09a362c0a0733a4f02031791c4d45adc1c31ecd2). Reuse failed in simulation with `ContextRuleNotFound`. |
| Third-party feed | [Deploy](https://stellar.expert/explorer/testnet/tx/de3ab7736795669e032b08c8d36f06dc8ccbb4850b5599647aecec24cf25b3d0) a [separate program](https://stellar.expert/explorer/testnet/contract/CAE6QLG5RRXJTS5EJJ2MTCYLFNUZUQPDO3YF3TKMPKSNU47GBQQ6GRVX) reading Reflector. Its 3 EUR quote was 3.21187 TUSD. |

The desk key could not register a worker under its own rule (`FunctionNotAllowed`) or the holder's default rule (`UnvalidatedContext`).

<details>
<summary>Wasm fingerprints for the local and hosted programs</summary>

```text
care_program        41cf91d9737b6f9645617cf7aeb4b161d87285fd1b06949fb6519afd046a4a0a
fx_oracle           137bdb43e77701a2b1cbde1a1590a7c1844b24f0a08ff79b759077d447bb99b6
card_account        2e86eecb69b3b948c084eef352c09850b9fd1b0abd71b725cc769d4569cafb23
patient_account     7acd129714deced10798930a7231623bad779458435e0801d2274fc91d307174
function_allowlist  f0d45641f12c1aa287db7f30457b7621bb3bee67fee3d381dfbd1250597331d7
admin smart account c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1
```

Setup uploads the card and patient account code for later instantiation. The admin account uses Smart Account Kit's existing build.

</details>

## USDC from Arc

On 22 December, [the CCTP run](../deployments/cctp-testnet.json) used the same worker and oracle as the previous local program, with a new USDC program.

1. [Deploy](https://stellar.expert/explorer/testnet/tx/ee2662f339b9c71dc715a2d0f47d9896fd27b9d3f4a2cd80f677f2a2a0c9b56d) the [program](https://stellar.expert/explorer/testnet/contract/CAUYXTXZGBFELJHDS47ANK7OBURT4XEPCRW5WPQROCFO66T4IXQHGSMK), then [deploy](https://stellar.expert/explorer/testnet/tx/bfaa4e7a56c59dbc9aded9324d13a40984447b66cf5f530a090f0906f5e1e21c) its [grant receiver](https://stellar.expert/explorer/testnet/contract/CDP6CSHMRSFTKUG7Z6RODDIPJQ57C6NNLJ4MFTA4OVC6XS6YO7YEVTIK).
2. On Arc testnet, [approve](https://testnet.arcscan.app/tx/0x41f1454572da1fb2645c95b4a83c274e6cf486ea6ee6b33f1d8643e70d76040e) and [burn 5 USDC](https://testnet.arcscan.app/tx/0x2a7d808b8cc5646310b26516ab40cd71ba0a9606e75464c704ef355781824889) for grant 1. Circle charged no fee for this burn.
3. After Circle's sandbox attestation, [receive 5 USDC on Stellar](https://stellar.expert/explorer/testnet/tx/70bb29d2cb37888f9a1495ffb92d030c1c012739469cd5497656d9c69f7c2026). The transfer event identifies grant 1. The network fee was 118,712,268 stroops, including 118,690,053 in rent.
4. [Enroll a software card](https://stellar.expert/explorer/testnet/tx/ef0bc8f167d95b7f3b1395fa2013908bbc5a0483f569b9c26d60d39232f50f2f) and [pay the worker 1.9042437 USDC](https://stellar.expert/explorer/testnet/tx/8c5292bf3863258224b8e003302f43aa3fd4c87a3614a0cf78594ac824077a78) from the bridged funds.

The snapshot's `preflight` error #6000 is the expected rejection of a dummy attestation before the burn.

## Anchor withdrawal

The [21 December withdrawal](../deployments/offramp-testnet.json) was independent of the Arc run. Stellar's test anchor simulated the bank payout.

1. [Deploy](https://stellar.expert/explorer/testnet/tx/27a2aeb2916f4365ae6d464f608b74a7aa0a69f8a11d2ee526abbb11a7f6afb3) a [USDC program](https://stellar.expert/explorer/testnet/contract/CBTIRWNMDE6PRKV4QUXDGOTWYZUYAFWJPK3MCTLN427URXR4ENCRBNPK). A [test donor](https://stellar.expert/explorer/testnet/account/GAGNJIJXKS4NW374XPAGHANIDBMRG5QYV4G2BHJV5NEZBMAUS2ONPQUJ) [bought 5 USDC](https://stellar.expert/explorer/testnet/tx/4315ccb0495183d0b5a77bbed51628d18e400dbb6420f1716cff3aea7d915fab) for XLM on the testnet DEX and [funded grant 1](https://stellar.expert/explorer/testnet/tx/e5152097a224f15bafde311d20c9a1e3a092c43a31b417cd08c04b927cd0ebc7).
2. [Enroll a software card](https://stellar.expert/explorer/testnet/tx/8d2fb34db4c9300fc8d7921c2076426de949b023f7773a265fb065013e0b36ca) and [pay 1.9042437 USDC](https://stellar.expert/explorer/testnet/tx/378b93a02d7a9e11a552dee712d0ab3f12498a39556d6ec5d630411dd698bad2) to the worker.
3. After SEP-10 sign-in and the SEP-24 form, the worker [sent 1.90 USDC](https://stellar.expert/explorer/testnet/tx/224d75a203934de5174189b8025d233eccb18d6df9788703f3e77091a46d0ab1) to the [anchor](https://stellar.expert/explorer/testnet/account/GBN4NNCDGJO4XW4KQU3CBIESUJWFVBUZPOKUZHT7W7WRB7CWOA7BXVQF) with its memo.

The anchor reported `completed` for `4d29b920-4c50-447e-80ba-a113bf9d1c8f`, with a 0.10 USDC fee and a simulated 1.80 USD payout. Only the Stellar payment is visible in the explorer.

## Private batch

The [21 December proof record](../deployments/zk-testnet.json) contains the verifier commit, guest image ID, public inputs, journal digest and proof. The [batch design](architecture.md#private-batches) describes what stays private.

| Step | Receipt |
| --- | --- |
| Deploy a [Groth16 verifier](https://stellar.expert/explorer/testnet/contract/CAUZ67AWA32I7W44WW5ATHVS344LBCLTAXE6PBUT6ZUBL5W4IDYGW4CX) with RISC Zero 3.2.0 parameters | [Verifier deployment](https://stellar.expert/explorer/testnet/tx/cf028076fdfc2b929c42bcea58daec87109979869bb25bca70b02136243a481c), selector `0x2f34b762` |
| Connect [care_batch](https://stellar.expert/explorer/testnet/contract/CCRXJQWBAUOVHEE6NO5TRTNZ25LCJVXCQNBMWMX2325HXU6ZU5UXEISZ) to the previous local program | [Deploy](https://stellar.expert/explorer/testnet/tx/64dc2c20a434112d029e565241f9a6fdcd99313fce01b678bae9e5843bf75c3d) · [Fund with 100 TUSD](https://stellar.expert/explorer/testnet/tx/1da89df08e6663d8f800d50bd6df07cbedcabeacf5ccacafced62c8682d2df59) |
| Enroll five software cards off-chain | [Publish the root](https://stellar.expert/explorer/testnet/tx/59973f49f8b52dd735099c08b8d80dffc474445d6df013f2281a26389a3853e1) |
| Prove and pay for three taps | [8.1610446 TUSD paid](https://stellar.expert/explorer/testnet/tx/54132e074035e6d027f09ccc174fc3109ebefae3c49941c2437351d4e5bc4556) · [Revoke the root](https://stellar.expert/explorer/testnet/tx/6df1a96848e35d9aa1847efad998609906877ce02ed707b1b72a86402fd49cb4) |

The guest image ID was `87620b4e59f5ef43cd3e2c36a611651556ffeeb282fed97f09bbf2d5b2d6942f`. This run used eight CPU threads and a 6 GB limit. It took 1,114,112 cycles, 665 seconds for the STARK and 261 seconds for Groth16. The final seal was 260 bytes.

The batch cost 82,256 stroops, including 56,996 in rent for temporary nullifiers. The first public visit on 21 December cost 3,087,392 stroops, including 3,068,206 in rent. These calls have different storage and settlement rules. The batch fee excludes deployment, enrollment and off-chain proving.

## Network fees

These are observations from the 21 December run, when testnet storage was priced normally. On 22 December testnet passed its target size for contract storage, and calls that create entries cost about 300 times as much that evening. One XLM equals 10 million stroops. XLM figures are rounded.

| Call | Fee (stroops) | XLM |
|------|---------------|-----|
| `record_visit` (paid visit) | 3,087,392 | 0.309 |
| `record_visit` replay (failed) | 17,369 | 0.002 |
| `record_visit_for` (paid visit on a caregiver's tap) | 3,096,342 | 0.310 |
| `pass_audit` | 30,400 | 0.003 |
| `pass_audit_for` (caregiver's tap and auditor) | 38,932 | 0.004 |
| `settle` (released) | 25,538 | 0.003 |
| `settle` (audit failed) | 20,834 | 0.002 |
| `attest_outcome` | 2,029,240 | 0.203 |
| `post_beacon` | 22,557 | 0.002 |
| `fx_oracle.set_price` | 722,134 | 0.072 |
| `enroll` (desk key through the admin smart account) | 7,040,696 | 0.704 |
| Deploy a `card_account` | 5,757,750 | 0.576 |
| Deploy a `patient_account` | 5,760,763 | 0.576 |
| `enroll_account` (desk key through the admin smart account) | 2,642,791 | 0.264 |
| `register_kader` (admin key through the admin smart account) | 2,088,056 | 0.209 |
| Deploy the admin smart account | 814,129 | 0.081 |
| `add_context_rule` with the `function_allowlist` policy | 5,470,234 | 0.547 |
| TUSD transfer to a grant's deposit address | 6,718 | 0.001 |
| Fee bump of a paid visit, paid by the OpenZeppelin Relayer | 3,091,504 | 0.309 |

## Verify a receipt

Each transaction link includes its full hash. To query the first demo payment directly, run `npm ci` on a fresh checkout, then use Node.js from the repository root.

```sh
node --input-type=module <<'JS'
import { rpc } from "@stellar/stellar-sdk"
const server = new rpc.Server("https://soroban-testnet.stellar.org")
const tx = await server.getTransaction("03be8245a0ff53d415dc6067de8e4cad67ccebd850d6c4eae1ce4580e4e82c1b")
console.log(tx.status, tx.ledger)
JS
```

On 22 December 2026, Stellar RPC returned `SUCCESS` for the payments and `FAILED` with diagnostic code 3 for all eight linked replay attempts. Arc RPC returned successful receipts for the approval and burn. A later `NOT_FOUND` can reflect RPC retention or a testnet reset.

[Setup and demo](README.md#testnet-setup) replace the local snapshot. Each optional script maintains its own record. Keep the dates, transaction labels and [public site receipts](../web/src/records.ts) together when refreshing evidence.
