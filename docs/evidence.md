# Testnet evidence

[Documentation](README.md) · [Architecture](architecture.md) · [Reproduce the runs](README.md#testnet-setup)

These receipts cover **21 and 22 December 2026 UTC**. The [local program](https://stellar.expert/explorer/testnet/contract/CCXDXR5QIQP6M2JPW7RLF73WEZRGATUNGBF64J4MYKCC3NFVZAGEEZ5J) and [hosted program](https://stellar.expert/explorer/testnet/contract/CCOEMEXEAZQ3OVSQF7VZUIOYEK5YOGQEJIMFNUROZ24BBPJIBZGTBIMD) use the same Wasm and payment policy, with separate credentials, accounts and balances. TUSD is a test asset. The USDC examples use separate programs and test tokens.

[Console](#console-walkthrough) · [USB hardware](#physical-usb-key) · [Visit and audit](#visit-and-audit) · [Delegation](#caregiver-delegation) · [Funding](#grants-and-fees) · [Bridge](#usdc-from-arc) · [Withdrawal](#anchor-withdrawal) · [Private batch](#private-batch) · [Fees](#network-fees)

## Console walkthrough

The [browser suite](../web/e2e/virtual-authenticator.ts) drove Chrome with a virtual NFC authenticator on a Pixel 7 viewport. These screenshots show Patient AC on 22 December. The worker's balance includes earlier payments. The hashes below match those on screen.

| Screen | What to check in the transaction |
| --- | --- |
| [Enroll](screenshots/enroll.png) | The desk [enrolled a new credential](https://stellar.expert/explorer/testnet/tx/25072e7d834a4c0d1efb29d7cb8e096c88ec46bbaee3d212e290c776863aec9a). |
| [Visit](screenshots/visit.png) and [receipt](screenshots/paid.png) | The [payment](https://stellar.expert/explorer/testnet/tx/7dac31f02cf8ed13322144066691ab417ebc7fa2978a57dcb3bab5cb7591edb3) transferred 1.9042437 TUSD and reserved 0.8161045. The visit was selected for audit. |
| [Replay](screenshots/replay.png) | The [second submission](https://stellar.expert/explorer/testnet/tx/1e8d5d13603de4d4e3c2049b4d05d03d85cad47bd5a60a44e353612430c163e4) failed with `NonceUsed` (#3). |
| [Pending audit](screenshots/audit.png) and [release](screenshots/payouts.png) | A [second tap](https://stellar.expert/explorer/testnet/tx/b40dc44a5e2a343cbce3a843f80959b32d9d4fe49e9f0737835adf4d5b4519ce) released the reserve 20 seconds after the visit. |
| [Outcome](screenshots/outcome.png) | The [clinician attestation](https://stellar.expert/explorer/testnet/tx/c233942e7adb770efc4952de53ee99dbe1e97ca4fc9ac140605b3d7ca5731fd5) paid a separate 5.4406964 TUSD bonus. |

### Earlier browser runs

On 21 December, `make e2e` used virtual authenticators against the local program. Both direct visits were unselected. A local OpenZeppelin Relayer sponsored the visits and settlements.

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

The [21 December demo](../deployments/testnet.json) used software credentials. At 18,380 IDR per USD, the Rp 50,000 tariff converted to **2.7203482 TUSD**. A reader can follow the same worker from enrollment through settlement.

| Step | Receipt or result |
| --- | --- |
| Enroll at the desk | [Enrollment](https://stellar.expert/explorer/testnet/tx/8383aab1d3db475434612be0c506975113390885ce1b5d6bca08c32a2aa41629) under rule 1 |
| Pay the first visit | [1.9042437 TUSD paid](https://stellar.expert/explorer/testnet/tx/185bbecb2313f2438054240cb7989fef5d988714d6bd73b9f2a295288f278a14), 0.8161045 held |
| Submit that signature again | [Failed transaction](https://stellar.expert/explorer/testnet/tx/2bcb9242715644721aaa78f3a8b2286d99a2ace6d40550811bd82f4376452617) with `NonceUsed`, no second transfer |
| Release the first visit's reserve | [Settlement](https://stellar.expert/explorer/testnet/tx/13d5231078932e6d1771fe6c51f99d405c86d0ece542a7b3e9b6990538994b52) after the window |
| Attest an outcome | [5.4406964 TUSD bonus](https://stellar.expert/explorer/testnet/tx/2367f57c04421ce3bbdc40834e4dfb93ff0f951a076b1008e89396fb3607c378) for Rp 100,000 |

Two of four visits were selected. The [second visit](https://stellar.expert/explorer/testnet/tx/d2b621a8d7830846ffea6ba74788de2c08becea1f7a981d3bb06e2a3e8186996) also needed no audit. For the [third visit](https://stellar.expert/explorer/testnet/tx/2fa7cc0e21980b696f0901144b6b6f9379aafb7af270a205f5c68331e0cd8819), an auditor submitted a [second tap](https://stellar.expert/explorer/testnet/tx/8d36cef2bd3c147804f6859f84169a1414d6c2b7cf4012cbf7a0783352b7b2d6) and released the reserve. For the [fourth](https://stellar.expert/explorer/testnet/tx/913fce39a8984049d7fa0ca55eccd796e099b451a8fbdfd387b3865350369407), [settlement after expiry](https://stellar.expert/explorer/testnet/tx/cb78de4e221862bf848315d44cdbad413308b8a1317a0d21f2b203d54414e086) returned it to the pool.

The [demo script](../app/scripts/demo.ts) also simulated a worker substitution (`BadClientData`), an incorrect beacon (`BadBeacon`), a second visit that day (`DailyLimit`) and an excessive quote (`PriceOutOfBounds`). Only the [deliberately low exchange rate](https://stellar.expert/explorer/testnet/tx/5fcfe8f8870fcf3d26e87984eec5d7dfdb97a2ddac486456d8adc116fe843eb2) and [restoration](https://stellar.expert/explorer/testnet/tx/b0ac707dded52d42ec42b26852f8b391194859231c92126e34ec0e0501fb6365) were submitted for that price check. The rejected quote was a read.

## Caregiver delegation

The script [deployed](https://stellar.expert/explorer/testnet/tx/def17e38c73c6e7cbf683ddc81ab91f355aeb435e503944ef14112ee935cf4ab) a [card account](https://stellar.expert/explorer/testnet/contract/CACBT5Q3GKV5VOWR5TBTOC7O3DUDF5VBSLVF4DJTZNHA4JGDC6YGDXMI), then [deployed](https://stellar.expert/explorer/testnet/tx/edb1d3961a553902486e65ff17cb354c53b33da74801000c874b846b10c202f8) and [enrolled](https://stellar.expert/explorer/testnet/tx/736ec456a76cb52b2fcfb46074adb3e64a953e8cd1336f18ac640ce8478a57a6) a [patient account](https://stellar.expert/explorer/testnet/contract/CBZQG66F2APPOWVAQK2257ZIW3SKIK7A6LYKMBQAL7AFUPVHTJBJ5YBV) that delegates to it. A different card failed simulation with `UnknownDelegate`.

- The caregiver authorized a [paid visit](https://stellar.expert/explorer/testnet/tx/f0e793559cdd5d13990acc3f0956fbea28f5f2dd03b046c4c9483f7c9417f50a). Its [replay](https://stellar.expert/explorer/testnet/tx/6e6094cedf0527ab9675efd7a1fbb72fde877d9164044245cddbc226dce03dff) failed with `NonceUsed`.
- A [second patient's visit](https://stellar.expert/explorer/testnet/tx/9b7c41b31e9551f7db1337fd87cc16ed8294f52870ad889b08a9376ae0645e3d) was drawn. A [caregiver tap with the auditor](https://stellar.expert/explorer/testnet/tx/30fc1e4f04216a76652d3821bd7e2688b2895a58eaca23be8f57689686664c39) released the held share.

## Grants and fees

A donor deposited [6 TUSD for grant 1](https://stellar.expert/explorer/testnet/tx/9a96a531a017e84ab8b8f07d4a419f556fd4c7a9ae147a5444f8eec91567b58d) and [4 TUSD for grant 2](https://stellar.expert/explorer/testnet/tx/1e32b4aeb44f78c85b91958877e57a728ac9fccff936433c3f71d0f32898eb44). The token's `transfer` events distinguish the two `to_muxed_id` values. The program gained 10 TUSD in one pool. The [deployment record](../deployments/testnet.json) includes both full deposit addresses under `demo.grants`.

In a separate [fee-bump transaction](https://stellar.expert/explorer/testnet/tx/860a7e8533ac7506f6a80bc30e6b873f78162f6a3a80a575a6f7a9514bc455e3), the OpenZeppelin Relayer's [fee account](https://stellar.expert/explorer/testnet/account/GB4OJZHT3AOFDTIQ5Y73TDCGICCVVTEINKGVSO4HSNYZDYGJCVC2UO37) paid 3,091,504 stroops. The inner transaction source spent no XLM.

## Programs and roles

The [local snapshot](../deployments/testnet.json) records the contracts below. The [Fly deployment](../deployments/hosted.json) has its own [deployment transaction](https://stellar.expert/explorer/testnet/tx/32e56c2633b1b9f60317a14dc4def76fab380cdaccd5ab7e1bd1b547a36b640d), RP ID and desk expiry. It uses a direct relayer. See [hosting](deploy.md).

| Local setup | Transactions and accounts |
| --- | --- |
| Price | [Deploy](https://stellar.expert/explorer/testnet/tx/ed5b93d5dfdaab41a8c4a28ba067bfdd353ec8b54f821eddbb695e2e6bfb7398) the [SEP-40 oracle](https://stellar.expert/explorer/testnet/contract/CDJI4KT7PB6JUTO32PVI4TC7UZY73C7V3EVOIABNEEBS4VDZEZC67OFO) and [post](https://stellar.expert/explorer/testnet/tx/5574b6256b89f9da1f79c7bc599c2dff395a3cb940f41b31d1413e8363a252b9) the 21 December ECB rate |
| Administration | [Deploy](https://stellar.expert/explorer/testnet/tx/bf1eec065a1d8e45c0178cbc36a20331a8b44ca9de18ff77ad5b58b85ef107ad) the [OpenZeppelin account](https://stellar.expert/explorer/testnet/contract/CBRS4IZQVEBFJDF5LO26NEZX7F6KFYJBU4VGF3A553XP2IYRUMK655X7) and [deploy](https://stellar.expert/explorer/testnet/tx/4aa87449968cefbeb0305adff02dc406086a33930dd47e74f2b63a5eac9c7062) the [allowlist policy](https://stellar.expert/explorer/testnet/contract/CBGYF3Y56FJCDLITBQUC3QA2Y2AEIQHZQXZSFB5FFNGPSBTRNE7MW37A) |
| Program | [Deploy](https://stellar.expert/explorer/testnet/tx/9ae09c5a945515a4e51287318e700a3592dd6a445d3a361fab3862f125c9eb6a) [care_program](https://stellar.expert/explorer/testnet/contract/CCXDXR5QIQP6M2JPW7RLF73WEZRGATUNGBF64J4MYKCC3NFVZAGEEZ5J) and [mint 1,000 TUSD](https://stellar.expert/explorer/testnet/tx/9a9b684c901d201e1d8a56d61f0b51a94b2dd1839f8c9ca99c38da515a4d5791) through the [asset contract](https://stellar.expert/explorer/testnet/contract/CCAQW3BPBHY5DZS36BRVC5R3ZGGIOJ4YDCFBKEBB3FB42U4RPS37TN5I) |
| Desk authority | [Add rule 1](https://stellar.expert/explorer/testnet/tx/d29bdd7cdb974e595a5615cc6f10f8d7f0a50b42177d6ae1f6f02bd2048e3150) for `enroll` and `enroll_account` through ledger 6,889,736 |
| Roles | Register the [worker](https://stellar.expert/explorer/testnet/account/GBZEVKKZH4TS6T42NEC4QV4IT6UC74SRGX6TL4JSVC2MOZ57FFPLXQ22) ([transaction](https://stellar.expert/explorer/testnet/tx/f6270d5579dc0c8dee8ef1eb4fa5b1dd1d2d350bd7bb005f68021526520de00f)), [auditor](https://stellar.expert/explorer/testnet/account/GAS6CNEAVR7ZVOXHGUXMXVIJBJ5ZXBSLZZ5VGMIRO3ZL3QNZSKEQRK7K) ([transaction](https://stellar.expert/explorer/testnet/tx/c14a2f285f451cb123489976a9c662b5e79e08e4402d3bab38e1676372fa2357)) and [clinician](https://stellar.expert/explorer/testnet/account/GDAKEHKZF6JOYMIZSDSNCUYAMUOBFRY5LDIBFRYVRMZ5YB6ZPE3HRQYJ) ([transaction](https://stellar.expert/explorer/testnet/tx/6cbbac57b254b4a1d6a424ed997c47f96c99e1144506919c94ffa048a641cbb7)) |
| Daily state | [Post the beacon](https://stellar.expert/explorer/testnet/tx/84925d359883914061865ac602ea13988c462977882ab396be23073e3943ed8e) |
| Rule lifecycle | [Add rule 2](https://stellar.expert/explorer/testnet/tx/a2f78b9962e09661a5417e5bf5f09afc549fdd352049e7e2f8d1acef9c8164f9) · [Enroll](https://stellar.expert/explorer/testnet/tx/e1fdddab543d31c39ca8eacffa10cac4755de543f3a1903da21204a69bf411bf) · [Remove rule](https://stellar.expert/explorer/testnet/tx/c3e51ac971a85f19f33477fcfea2744e086e5722bd4ecd9425536914900bc30d). Reuse failed in simulation with `ContextRuleNotFound`. |
| Third-party feed | [Deploy](https://stellar.expert/explorer/testnet/tx/288a60ae9fc1a188cb02e7edeea46f1a891002b56dab5d814ae3603a8785b797) a [separate program](https://stellar.expert/explorer/testnet/contract/CCYUQ5Q7ZZFHPACPD44RYJJDW5AEQL3CLJGNDR2KIZCVM63RGRBQYFRH) reading Reflector. Its 3 EUR quote was 3.2112692 TUSD. |

The desk key could not register a worker under its own rule (`FunctionNotAllowed`) or the holder's default rule (`UnvalidatedContext`).

<details>
<summary>Wasm fingerprints for the local and hosted programs</summary>

```text
care_program        aec88e5a6634bb2f3598238ce80ffe18961703fe7a3e341ecae16f333ddd869b
fx_oracle           137bdb43e77701a2b1cbde1a1590a7c1844b24f0a08ff79b759077d447bb99b6
card_account        2e86eecb69b3b948c084eef352c09850b9fd1b0abd71b725cc769d4569cafb23
patient_account     7acd129714deced10798930a7231623bad779458435e0801d2274fc91d307174
function_allowlist  f0d45641f12c1aa287db7f30457b7621bb3bee67fee3d381dfbd1250597331d7
admin smart account c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1
```

Setup uploads the card and patient account code for later instantiation. The admin account uses Smart Account Kit's existing build.

</details>

## USDC from Arc

On 22 December, [the CCTP run](../deployments/cctp-testnet.json) used the same worker and oracle as the local demo, with a new USDC program.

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
| Connect [care_batch](https://stellar.expert/explorer/testnet/contract/CCRXJQWBAUOVHEE6NO5TRTNZ25LCJVXCQNBMWMX2325HXU6ZU5UXEISZ) to the local program | [Deploy](https://stellar.expert/explorer/testnet/tx/64dc2c20a434112d029e565241f9a6fdcd99313fce01b678bae9e5843bf75c3d) · [Fund with 100 TUSD](https://stellar.expert/explorer/testnet/tx/1da89df08e6663d8f800d50bd6df07cbedcabeacf5ccacafced62c8682d2df59) |
| Enroll five software cards off-chain | [Publish the root](https://stellar.expert/explorer/testnet/tx/59973f49f8b52dd735099c08b8d80dffc474445d6df013f2281a26389a3853e1) |
| Prove and pay for three taps | [8.1610446 TUSD paid](https://stellar.expert/explorer/testnet/tx/54132e074035e6d027f09ccc174fc3109ebefae3c49941c2437351d4e5bc4556) · [Revoke the root](https://stellar.expert/explorer/testnet/tx/6df1a96848e35d9aa1847efad998609906877ce02ed707b1b72a86402fd49cb4) |

The guest image ID was `87620b4e59f5ef43cd3e2c36a611651556ffeeb282fed97f09bbf2d5b2d6942f`. This run used eight CPU threads and a 6 GB limit. It took 1,114,112 cycles, 665 seconds for the STARK and 261 seconds for Groth16. The final seal was 260 bytes.

The batch cost 82,256 stroops, including 56,996 in rent for temporary nullifiers. The first public visit cost 3,087,392 stroops, including 3,068,206 in rent. These calls have different storage and settlement rules. The batch fee excludes deployment, enrollment and off-chain proving.

## Network fees

These are observations from the local run. One XLM equals 10 million stroops. XLM figures are rounded.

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
const tx = await server.getTransaction("185bbecb2313f2438054240cb7989fef5d988714d6bd73b9f2a295288f278a14")
console.log(tx.status, tx.ledger)
JS
```

On 22 December 2026, Stellar RPC returned `SUCCESS` for the payments and `FAILED` with diagnostic code 3 for all eight linked replay attempts. Arc RPC returned successful receipts for the approval and burn. A later `NOT_FOUND` can reflect RPC retention or a testnet reset.

[Setup and demo](README.md#testnet-setup) replace the local snapshot. Each optional script maintains its own record. Keep the dates, transaction labels and [public site receipts](../web/src/records.ts) together when refreshing evidence.
