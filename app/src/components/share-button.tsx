'use client';
// Share a link: the phone's own share sheet where there is one (Android Chrome), copy the link elsewhere.

import { useEffect, useState } from 'react';
import { Button } from './ui/button';

export function ShareButton({
  path,
  title,
  text,
  label = 'Share',
  variant = 'secondary',
}: {
  /** A path on this site, like /?r=ab12cd34ef or /receipt/p_123. */
  path: string;
  title: string;
  text: string;
  label?: string;
  variant?: 'primary' | 'secondary';
}) {
  const [said, setSaid] = useState<string | null>(null);
  useEffect(() => {
    if (!said) return;
    const timer = setTimeout(() => setSaid(null), 2000);
    return () => clearTimeout(timer);
  }, [said]);

  const share = async () => {
    const url = `${window.location.origin}${path}`;
    if (typeof navigator.share === 'function') {
      try {
        await navigator.share({ title, text, url });
        return;
      } catch (error) {
        // The person closed the share sheet: nothing to do. Anything else: fall back to copying.
        if (error instanceof DOMException && error.name === 'AbortError') return;
      }
    }
    try {
      await navigator.clipboard.writeText(url);
      setSaid('Link copied');
    } catch {
      setSaid(url); // clipboard blocked: show the link so it can be copied by hand
    }
  };

  return (
    <span className="inline-flex flex-wrap items-center gap-3">
      <Button variant={variant} size="md" onClick={share}>
        {label}
      </Button>
      {said && (
        <span role="status" className="break-all text-sm text-ink-2">
          {said}
        </span>
      )}
    </span>
  );
}
