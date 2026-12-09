# The look

A white page, tall dark headlines, short copy in typewriter type, hand-drawn doodles in indigo, and yellow kept for
the moment money arrives. Chosen 9 December 2026 from the approved mockup; it replaces the flat blue look of 8
December. The front page follows the mockup closely; the working screens keep the same colours, outlines and
headlines but use a plain readable font for anything longer than a line or two.

| Thing | Value |
|---|---|
| Ink (text, outlines, hard shadows, dark sections) | `#0e1033` |
| Indigo (main buttons, doodles, selected) | `#4a3ee0` |
| Yellow (money arriving, highlights, the one button on dark) | `#ffe84d` |
| Cream and soft lilac (quiet surfaces) | `#fffbe0`, `#f5f3ff` |
| Headlines | Archivo at its narrowest width (`font-stretch: 62%`), weight 800 |
| Short copy (front page, receipts, proof codes, top links) | Courier Prime |
| Hand notes (arrows, "PS") | Gochi Hand |
| Working screens, long text | Figtree, with Noto Sans Tamil for Tamil |

All fonts are served by our own site (`next/font`): the wallet needs a cross-origin isolated page, so nothing may
load from another site.

Tokens and the shared doodle styles live in `app/src/app/globals.css`; change them there, not in single screens.
The wobble filter (`#wob`) is drawn once in `app/src/app/layout.tsx`.

## Hand-drawn parts

- `.sk`: a wobbly outline drawn behind the content on a pseudo-element, so the text is never distorted. Buttons do
  the same with Tailwind classes in `components/ui/button.tsx`.
- `.u`: a squiggle under a word. `.hl`: a highlighter stroke. `.sticker`: yellow, inked outline, hard shadow.
- Main cards and buttons carry a 5px hard shadow in ink.

## Rules

- Show the product: a real question, a real screen, a real photo. No drawn scenes of people, no stock faces, no
  invented reviews. Photos need a free licence, no faces or number plates, and a line in
  `app/public/photos/CREDITS.md`.
- Plain sentences. Typewriter type only for short text; never for paragraphs on working screens.
- An example is labelled as an example, and money is called test money until it is real.
- Only claim what is true: the 0.3 s is a measured time; no "5 continents" or "any language" unless verified.
- Show the world, not one country: mix places, languages and scripts.
- Colour is never the only signal: green, amber and red always come with words.
