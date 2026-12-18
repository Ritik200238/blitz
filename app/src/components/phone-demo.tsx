// The front page's picture of the product: a question from an AI on a phone, the answer tapped, and the money
// landing. It is an example and says so; only the 0.3 s is a time we measured (a photo task on testnet).
// Photo: CC0, see public/photos/CREDITS.md. Motion is CSS only and plays once (globals.css).

import { priceWords, SCREEN_COIN } from '@/lib/format';

/** What a yes/no question with a photo really pays here. */
const PAY = priceWords(SCREEN_COIN.prices.yes_no + SCREEN_COIN.photoFee);
const [NUM, ...WORD] = PAY.split(' ');

export function PhoneDemo() {
  return (
    <figure className="relative mx-auto w-full max-w-[24rem] pb-20 pt-20">
      {/* A soft yellow patch behind the phone. */}
      {/* Narrower on a phone: tilted, a full-width patch would stick out past the screen and let the page scroll sideways. */}
      <div className="absolute inset-x-6 bottom-6 top-12 -rotate-6 rounded-[40%_60%_55%_45%/50%_45%_55%_50%] bg-cream sm:inset-x-0" aria-hidden="true" />
      <p className="absolute left-4 top-4 z-10 -rotate-6 font-hand text-2xl leading-none text-brand" aria-hidden="true">
        an AI is<br />asking you ↓
      </p>
      <p className="absolute right-3 top-6 z-10 rotate-6 text-center font-hand text-2xl leading-none text-brand" aria-hidden="true">
        that’s<br />your pay ✦
      </p>
      <div className="relative">
        <div className="hard relative rotate-[2.5deg] rounded-[1.9rem] border-[3px] border-ink bg-card p-5 text-ink" aria-hidden="true">
          <p className="flex items-center justify-between font-typewriter text-sm font-bold text-ink-3">
            <span>An AI is asking</span>
            <b className="rounded-full bg-sun px-3 py-0.5 text-ink">{PAY}</b>
          </p>
          <p className="mt-3 font-display text-4xl font-extrabold leading-[0.98] [font-stretch:62%]">Is this pharmacy open right now?</p>
          <img src="/photos/pharmacy-dilijan.jpg" alt="" width={800} height={662} className="mt-4 h-48 w-full rounded-2xl bg-sunk object-cover object-[50%_70%]" />
          <p className="mt-4 grid grid-cols-2 gap-3 text-center font-typewriter text-lg font-bold">
            <span className="demo-yes rounded-2xl border-[2.4px] border-ink py-3">Yes</span>
            <span className="rounded-2xl border-[2.4px] border-ink py-3">No</span>
          </p>
          <p className="mt-3 rounded-2xl bg-night py-3.5 text-center font-typewriter text-lg font-bold text-white">Send answer</p>
        </div>
        <div className="demo-paid sticker absolute -bottom-[3.4rem] left-2 z-10 -rotate-6 rounded-2xl px-5 py-3" aria-hidden="true">
          <b className="block font-display text-4xl font-extrabold leading-none tabular-nums [font-stretch:62%]">+{NUM}{WORD.length > 0 ? ` ${WORD.join(' ')}` : ''}</b>
          <span className="mt-1 block font-typewriter text-xs font-bold">received in 0.3 s</span>
        </div>
      </div>
      <figcaption className="relative mt-24 text-center font-typewriter text-sm text-ink-3">
        <span className="sr-only">
          An AI asks: is this pharmacy open right now? A person taps yes and receives {PAY} in 0.3 seconds.{' '}
        </span>
        An example task. Blitz pays in test money for now.
      </figcaption>
    </figure>
  );
}
