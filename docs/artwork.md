# Artwork and interface

[Developer guide](README.md) · [Browser tests](README.md#browser-tests) · [Testnet screenshots](evidence.md#console-walkthrough)

The public site uses three original illustrations made with the built-in image generation tool. All people and locations shown are illustrative. The production files are optimized WebP encodings. The share image is a 1200 × 630 browser rendering of the home visit, wordmark and headline.

| Asset | Use |
| --- | --- |
| [Visit](../web/public/art/visit.webp) and [small version](../web/public/art/visit-sm.webp) | Home page |
| [Terraces](../web/public/art/terraces.webp) | NFC card face |
| [Arrival](../web/public/art/arrival.webp) | Field notes and visit screen |
| [Mark](../web/public/mark.svg) | Original hand-coded SVG, used as the favicon and in the wordmark |
| [Share image](../web/public/art/share.jpg) | Social preview |
| [DM Sans](../web/public/fonts/dm-sans-OFL.txt) and [Fraunces](../web/public/fonts/fraunces-OFL.txt) | Self-hosted Latin variable fonts, distributed under the SIL Open Font License via Fontsource |

The sun and leaves in the mark echo the card landscape. The visit illustration places the phone in the worker’s hand and the card in the patient’s. The guided visit uses that same card as a control. Deep green indicates actions and amber indicates a hold. Text accompanies each decision. See [shared styles](../web/src/style.css), [icons](../web/src/icons.ts) and [console styles](../web/src/console/console.css).

## Local screenshots

The [local browser suite](../web/e2e/local.ts) captured these layouts using a fixed clock, fictional patients and a simulated API. The visible receipts are fixtures. See the [testnet walkthrough](evidence.md#console-walkthrough) for transactions that reached Stellar.

| Layout | Screens |
| --- | --- |
| Desktop | [Home](screenshots/local/desktop-home.png) · [Guided visit](screenshots/local/desktop-demo.png) · [Payouts](screenshots/local/desktop-payouts.png) |
| Mobile | [Home](screenshots/local/mobile-home.png) · [New visit in Indonesian](screenshots/local/mobile-kunjungan.png) |

## Illustration provenance

<details>
<summary>Original generation prompts and style references</summary>

### Visit

```text
Use case: illustration-story. Asset type: original, high resolution ultra-wide 2.1:1 panoramic editorial illustration, edge-to-edge, for the top of a world class civic design website. Artwork only, absolutely no letters, no text, no UI.
Art direction: a striking contemporary screen print with the expressive beauty of a mid-century Indonesian travel poster. Large graphic shapes, handmade gouache, fine risograph grain, bold silhouettes, tactile drybrush, sunlit modernist illustration. Deep ink forest green, warm vermilion ORANGE, turquoise greens, golden ochre, eucalyptus, cream paper. Dramatic interplay of light and shadow. Strong, tender, sophisticated, immensely human. Not corporate vector art, not children's art, not anime.
CRITICAL ASYMMETRIC COMPOSITION: The leftmost 47 percent of the picture is completely EMPTY pale warm ivory unprinted paper (#faf7ee), from the top down to 84% of the height. This is negative space. In the RIGHT HALF ONLY, two LARGE Indonesian women, waist up, facing one another closely in profile with warm gentle smiles, both looking down at their hands meeting. One, at x=60%, a dignified older Indonesian woman, dark hair twisted up in a bun with grey streaks, in a striking rich burnt orange batik blouse with intricate traditional cream floral print. She is on the left of the pair, facing RIGHT and holds a small light cream bank-card-sized card in her hand towards a dark smartphone. On the far right at x=85%, a younger Indonesian female community health worker, facing LEFT, in a beautiful flowing deep teal green hijab and jade green field uniform with a simple blank ID badge on a lanyard. She holds one black phone towards the older woman's small white card. Two hands, one card, one phone. Clear anatomically elegant hands. The moment of the tap is the focal point. Their heads are high (top at 13% from top of image) and large, their torsos bleed off the bottom. Real expressive faces, warm medium brown skin. Both women are fully contained in the right 52% of the canvas.
Setting: behind them, a flat round orange sun in a pale ivory sky, tiny flying swallows, distant soft jade layers of mountains, a few little houses with terracotta tiled roofs and coconut palms amid lush Indonesian terraced rice fields. At the far right dramatic dark leafy silhouettes of tropical banana leaves framing them, behind them. The bottom 15 percent of the entire ultra-wide illustration is a continuous flowing panoramic landscape, beautiful sweeping layers of handpainted rice terraces and a winding light path, flowing across towards the left, with big lush dark green tropical leaves emerging from the bottom corners. Landscape stays very LOW on the left, and rises behind the pair on the right. Leave top edge clear ivory sky across 100% of width. NO border or margins. Do NOT put any text or shapes or leaves in the empty upper left half. No words anywhere, no typography, no logos, no watermark.
```

### Terraces

The visit illustration was the style reference.

```text
Use case: illustration-story. Create an original edge to edge, horizontal 1.65:1 fine engraved screenprint landscape for the face of a contactless community health card. Artwork ONLY, no literal plastic card, no rounded corners, no border. Use the provided illustration solely as a palette and style reference. A breathtaking panoramic Indonesian countryside in the beautiful layered mountains of Kalimantan. Lush emerald green rice terraces with curving contour lines, a single winding cream path descending toward orange tile-roof homes, coconut palms, misty jagged blue-green and turquoise mountains, a large round vermilion sun on the right surrounded by three tiny dark swallows. Dramatic deep forest green tropical leaves in the lower left and lower right, creating a solid dark band at the very foot. Top 30 percent is completely empty warm cream paper sky (leaving unprinted room for a real logo we will add later, do not include it). Sun is centered at x=72%, y=42%. Modern hand pressed 1960s Indonesian travel poster, beautiful confident graphic shapes, detailed gouache, rhythmic shapes, delicate wood block textures and fine lithographic ink grain. Limited pigments: warm ivory, deep rich bottle green, dark teal, light mint greens, touches of turmeric yellow, the splash of vermilion tangerine. No people, no hands, no devices, no characters, absolutely no words or text, no numbers, no chips, no logos, no writing, no UI or watermark. Pure 2D rectangular artwork all the way to the edges.
```

### Arrival

The visit and terraces illustrations were the style references.

```text
Use case: illustration-story. Create a new illustration for a longform editorial article, the next scene in the series portrayed in the provided images. Match the same high-end hand-printed travel poster art style, palette, color contrast, delicate tactile print grain. Single edge to edge landscape illustration, 1.25:1 aspect ratio. Mid-distance rear view of one Indonesian woman community health worker walking AWAY from us down a warm pale sandy lane to a traditional Indonesian house raised a few feet on timber posts with orange tiled roofs, a little staircase, potted flowers and a veranda. Seen from behind, her deep petroleum teal hijab and bright jade field uniform glint in the early yellow sun. A small terracotta shoulder satchel with a cream strap crosses her back. Her figure occupies about half the height, she is slightly left of center. Her hands are at her sides. View through lush banana leaves and open wooden gate creating strong shapes and framing the top and left of the composition. Rich deep green shadows, pattern of golden dappled sunlight on the leafy path. Rural South Kalimantan, distant layered pale green mountain ridges in the center and distant palm trees. Evoke a sense of arrival, a thoughtful beautiful place. Stylized modern vintage gouache shapes, ink textures, rich terracotta orange and forest green in equal proportions. NO sun disk. NO text, NO typography, no margins, no logos, no symbols or writing or watermarks. No other people.
```

</details>
