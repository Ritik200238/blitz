'use client';
// The one part of the first page that needs the browser:
// the main button knows if this browser has started before ("Continue earning").

import { useEffect, useState } from 'react';
import { hasSavedSession } from '@/lib/api';
import { ButtonLink } from './ui/button';
import { ArrowRightIcon } from './ui/icons';

export function StartButton() {
  const [returning, setReturning] = useState(false);
  useEffect(() => setReturning(hasSavedSession()), []);
  return (
    <ButtonLink href="/start" className="h-14 px-7 text-lg">
      {returning ? 'Continue earning' : 'Start earning'}
      <ArrowRightIcon />
    </ButtonLink>
  );
}
