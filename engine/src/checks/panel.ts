// A panel vote has no right answer: every honest vote is paid, and nobody's skill moves with it. The question ends
// when every place has voted, or, if the AI asked to stop early, as soon as no vote still to come could change the
// winner (so the AI pays only for the votes that matter).

/** Votes per option, and the option ahead (ties go to the lower option number). */
export function panelCount(votes: number[]): { counts: Map<number, number>; leader: number | null; lead: number; second: number } {
  const counts = new Map<number, number>();
  for (const v of votes) counts.set(v, (counts.get(v) ?? 0) + 1);
  let leader: number | null = null;
  let lead = 0;
  let second = 0;
  for (const [option, n] of [...counts.entries()].sort((a, b) => a[0] - b[0])) {
    if (n > lead) {
      second = lead;
      lead = n;
      leader = option;
    } else if (n > second) second = n;
  }
  return { counts, leader, lead, second };
}

/** The winner once the vote is over, or null while it goes on. */
export function panelDone(votes: number[], places: number, stopWhenClear: boolean): number | null {
  const { leader, lead, second } = panelCount(votes);
  if (leader === null) return null;
  if (votes.length >= places) return leader;
  // Even if every vote still to come went to the runner-up, it could not catch up (a tie is not a catch-up win
  // either, since a tie would leave the AI with no clear pick: those votes still count, so we keep asking).
  const left = places - votes.length;
  return stopWhenClear && lead > second + left ? leader : null;
}
