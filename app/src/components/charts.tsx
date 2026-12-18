// The results of one question, drawn: used on the ask page, on a shared results page and in the examples. One
// component, so a number never looks one way to the asker and another to whoever they send it to.

import { FORMAT_RULES, multiChosen, rankOrder, tapPoint, type AnswerFormat, type AnswerType, type AnswerValue } from '@/lib/contract';

export interface ResultData {
  answerType: AnswerType;
  format: AnswerFormat | null;
  options: string[] | null;
  image: string | null;
  optionImages: (string | null)[] | null;
  answers: AnswerValue[];
  reasons?: (string | null)[] | null;
}

/** An uploaded picture's address; a path (the examples' own drawings) is used as it is. */
export const imageUrl = (id: string) => (id.startsWith('/') ? id : `/api/images/${encodeURIComponent(id)}`);

/** One labelled bar. share: 0 to 1. */
function Row({ label, image, value, share, top }: { label: string; image?: string | null; value: string; share: number; top: boolean }) {
  return (
    <div className="flex items-center gap-3">
      {image && <img src={imageUrl(image)} alt="" className="size-14 shrink-0 rounded-control border border-line object-cover" />}
      <div className="min-w-0 flex-1">
        <p className="flex items-baseline justify-between gap-3 font-semibold">
          <span dir="auto" className="min-w-0 break-words">{label}</span>
          <span className="shrink-0 text-sm tabular-nums text-ink-3">{value}</span>
        </p>
        <div className="mt-1 h-3 rounded-full bg-sunk" aria-hidden="true">
          <div className={`h-3 rounded-full ${top ? 'bg-brand' : 'bg-line-strong'}`} style={{ width: `${Math.round(share * 100)}%` }} />
        </div>
      </div>
    </div>
  );
}

function Big({ value, note }: { value: string; note: string }) {
  return (
    <p>
      <span className="text-4xl font-extrabold tabular-nums">{value}</span> <span className="text-ink-2">{note}</span>
    </p>
  );
}

export function Chart({ data }: { data: ResultData }) {
  const { answerType, format, options, image, optionImages, answers } = data;
  const nums = answers.filter((a): a is number => typeof a === 'number');
  const n = answers.length;
  if (n === 0) return <p className="text-ink-2">No paid answer yet.</p>;
  const labels = options ?? [];

  if (format === 'rating') {
    const mean = nums.reduce((s, x) => s + x, 0) / nums.length;
    const counts = Array.from({ length: FORMAT_RULES.stars }, (_, i) => nums.filter((x) => x === i + 1).length);
    const most = Math.max(...counts);
    return (
      <div className="space-y-3">
        <Big value={mean.toFixed(1)} note={`out of ${FORMAT_RULES.stars} stars, from ${n} ${n === 1 ? 'person' : 'people'}`} />
        {counts.map((c, i) => ({ c, stars: i + 1 })).reverse().map(({ c, stars }) => (
          <Row key={stars} label={'★'.repeat(stars)} value={String(c)} share={c / n} top={c === most && c > 0} />
        ))}
      </div>
    );
  }

  if (format === 'multi') {
    const counts = labels.map((_, i) => nums.filter((x) => multiChosen(x, labels.length).includes(i)).length);
    const most = Math.max(...counts);
    return (
      <div className="space-y-3">
        {labels.map((l, i) => (
          <Row key={i} label={l} image={optionImages?.[i]} value={`${counts[i]} of ${n}`} share={counts[i]! / n} top={counts[i] === most && most > 0} />
        ))}
      </div>
    );
  }

  if (format === 'rank') {
    // The average place each option was put in: 1 is first.
    const places = labels.map((_, i) => nums.reduce((s, x) => s + rankOrder(x, labels.length).indexOf(i) + 1, 0) / nums.length);
    const order = labels.map((_, i) => i).sort((a, b) => places[a]! - places[b]!);
    return (
      <div className="space-y-3">
        {order.map((i, at) => (
          <Row key={i} label={`${at + 1}. ${labels[i]}`} image={optionImages?.[i]} value={`average place ${places[i]!.toFixed(1)}`} share={(labels.length - places[i]! + 1) / labels.length} top={at === 0} />
        ))}
      </div>
    );
  }

  if (format === 'tap' && image) {
    return (
      <figure>
        <div className="relative overflow-hidden rounded-control border border-line">
          <img src={imageUrl(image)} alt="The picture people tapped" className="block w-full" />
          {nums.map((code, i) => {
            const p = tapPoint(code);
            return <span key={i} aria-hidden="true" className="absolute size-7 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-brand/70 shadow" style={{ left: `${p.x * 100}%`, top: `${p.y * 100}%` }} />;
          })}
        </div>
        <figcaption className="mt-2 text-sm text-ink-2">
          {n} {n === 1 ? 'tap' : 'taps'}. Points as parts of the picture:{' '}
          {nums.map((code) => `${Math.round(tapPoint(code).x * 100)}% across, ${Math.round(tapPoint(code).y * 100)}% down`).join('; ')}
        </figcaption>
      </figure>
    );
  }

  if (answerType === 'number') {
    const sorted = [...nums].sort((a, b) => a - b);
    return <Big value={String(sorted[Math.floor((sorted.length - 1) / 2)])} note={sorted.length > 1 ? `middle of ${sorted.join(', ')}` : 'from one person'} />;
  }

  const shown = answerType === 'yes_no' ? ['Yes', 'No'] : labels;
  const counts = shown.map((_, i) => answers.filter((a) => (answerType === 'yes_no' ? a === (i === 0) : a === i)).length);
  const most = Math.max(...counts);
  return (
    <div className="space-y-3">
      {shown.map((l, i) => (
        <Row key={i} label={l} image={optionImages?.[i]} value={`${counts[i]} of ${n}`} share={counts[i]! / n} top={counts[i] === most} />
      ))}
    </div>
  );
}

/** What people wrote about their answers. */
export function Reasons({ reasons }: { reasons: (string | null)[] | null | undefined }) {
  if (!reasons?.some(Boolean)) return null;
  return (
    <ul className="space-y-2" aria-label="What people wrote">
      {reasons.map((r, i) => (r ? <li key={i} dir="auto" className="break-words rounded-control bg-sunk p-3 text-sm leading-6">“{r}”</li> : null))}
    </ul>
  );
}
