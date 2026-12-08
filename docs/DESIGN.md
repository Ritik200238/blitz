# The look

One strong blue, white working screens, and yellow kept for the moment money arrives. Chosen 8 December 2026;
it replaces the "street" mockup (`design/home-street.html`), which read as machine-made.

| Thing | Value |
|---|---|
| Blue (page tops, main buttons, selected) | `#2536e8` |
| Yellow (money arriving, the one button on blue) | `#ffd43b` |
| Ink | `#0a0f3d` |
| Soft blue (quiet surfaces) | `#eef0ff` |
| Type | Figtree, with Noto Sans Tamil for Tamil. Served by our own site |

Tokens live in `app/src/app/globals.css`; change them there, not in single screens.

## Rules

- Show the product: a real question, a real screen, a real photo. No drawn scenes. Photos need a free licence,
  no faces or number plates, and a line in `app/public/photos/CREDITS.md`.
- Plain sentences. No small capital labels above headings, no dot-separated strings, no arrows on buttons,
  no numbered section markers.
- No paper textures, tape, stamps, tilted cards or offset shadows.
- Monospace only where people compare characters: addresses, codes, proof strings.
- An example is labelled as an example, and money is called test money until it is real.
- Show the world, not one country: mix places, languages and scripts.

The rules come from [Anthropic's frontend design guide](https://github.com/anthropics/skills) and the
[Impeccable](https://github.com/pbakaus/impeccable) craft rules.
