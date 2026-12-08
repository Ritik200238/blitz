'use client';
// Two small jobs on every page, both kept to this browser:
//  1. Remember the invite code of the link this person came by (?r=<code>), so signing up can say who
//     shared it. The first link wins; nothing is sent until the person signs up.
//  2. Count one visit per browser per day for the sign-up funnel (POST /api/visit). Only the day and
//     whether it came by an invite link are counted; nothing about the visitor is sent or kept.

import { useEffect } from 'react';

export const REF_KEY = 'blitz.ref';
const VISIT_DAY_KEY = 'blitz.visitDay';
const INVITE_CODE = /^[0-9a-f]{10}$/;

function store(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/** The invite code this browser came by, if any. */
export function readRef(): string | undefined {
  const ref = store()?.getItem(REF_KEY) ?? '';
  return INVITE_CODE.test(ref) ? ref : undefined;
}

export function VisitBeacon() {
  useEffect(() => {
    const s = store();
    const fromLink = new URLSearchParams(window.location.search).get('r')?.trim().toLowerCase() ?? '';
    if (s && INVITE_CODE.test(fromLink) && !s.getItem(REF_KEY)) s.setItem(REF_KEY, fromLink);

    const today = new Date().toISOString().slice(0, 10);
    if (!s || s.getItem(VISIT_DAY_KEY) === today) return;
    s.setItem(VISIT_DAY_KEY, today);
    const ref = INVITE_CODE.test(fromLink) ? fromLink : readRef();
    void fetch('/api/visit', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(ref ? { ref } : {}),
      keepalive: true,
    }).catch(() => undefined);
  }, []);
  return null;
}
