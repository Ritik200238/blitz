// The front page's picture of the product: a question from an AI on a phone, the answer tapped, and the money
// landing. It is an example and says so; only the 0.3 s is a time we measured (a photo task on testnet).
// Photo: CC0, see public/photos/CREDITS.md. Motion is CSS only and plays once (globals.css).

import { priceWords, SCREEN_COIN } from '@/lib/format';

/** What a yes/no question with a photo really pays here. */
const PAY = priceWords(SCREEN_COIN.prices.yes_no + SCREEN_COIN.photoFee);
const [NUM, ...WORD] = PAY.split(' ');

export function PhoneDemo() {
  return (
    <figure className="mx-auto w-full max-w-[22.5rem]">
      <div className="relative">
        <div className="rounded-[2.75rem] bg-card p-6 text-ink shadow-[0_40px_80px_rgb(5_10_70/0.35)]" aria-hidden="true">
          <p className="flex items-baseline justify-between text-ink-3">
            <span>An AI is asking</span>
            <b className="text-xl text-ink">{PAY}</b>
          </p>
          <p className="mt-3 text-3xl font-black leading-[1.08] tracking-tight">Is this pharmacy open right now?</p>
          <img src="/photos/pharmacy-dilijan.jpg" alt="" width={800} height={662} className="mt-4 h-56 w-full rounded-card bg-sunk object-cover object-[50%_70%]" />
          <p className="mt-4 grid grid-cols-2 gap-3 text-center text-xl font-bold">
            <span className="demo-yes rounded-control py-4">Yes</span>
            <span className="rounded-control bg-sunk py-4">No</span>
          </p>
          <p className="mt-3 rounded-full bg-ink py-4 text-center font-bold text-white">Send answer</p>
        </div>
        <div className="demo-paid absolute right-0 top-44 rounded-[1.75rem] bg-sun px-7 py-5 text-ink shadow-[0_24px_50px_rgb(5_10_70/0.3)] sm:-right-20" aria-hidden="true">
          <b className="block text-5xl font-black leading-none tracking-tight tabular-nums">+{NUM}</b>
          <span className="font-bold">{WORD.length > 0 ? `${WORD.join(' ')} ` : ''}received in 0.3 s</span>
        </div>
      </div>
      <figcaption className="mt-5 text-center text-sm text-white/80">
        <span className="sr-only">
          An AI asks: is this pharmacy open right now? A person taps yes and receives {PAY} in 0.3 seconds.{' '}
        </span>
        An example task. Blitz pays in test money for now.
      </figcaption>
    </figure>
  );
}
