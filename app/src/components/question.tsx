'use client';
// One question with its answer buttons. Used by the test and by paid tasks, so they feel the same.
// A written task (only where the server allows written work) gets a box to write in instead.

import type { RefObject } from 'react';
import type { AnswerValue, TaskView } from '@/lib/contract';
import { AnswerPad } from './answer-pad';
import { WritePad } from './write-pad';
import { Notice } from './ui/notice';

interface QuestionProps {
  task: TaskView;
  /** A string only for a written task. */
  value: AnswerValue | string | null;
  onChange(value: AnswerValue | string | null): void;
  disabled?: boolean;
  sendRef?: RefObject<HTMLButtonElement | null>;
  /** A written task the AI sent back once: what it asks to change. Their first version is already in the box. */
  redoNote?: string | null;
}

export function Question({ task, value, onChange, disabled, sendRef, redoNote }: QuestionProps) {
  const titleId = `question-${task.id}`;
  const signoff = task.purpose === 'signoff';
  return (
    <div className="space-y-5">
      {task.context && (
        <div className="rounded-control bg-sunk p-4">
          <p className="text-sm font-semibold text-ink-3">
            {signoff ? 'What the AI is about to do' : 'About this'}
          </p>
          <p dir="auto" className="mt-1 whitespace-pre-line break-words text-lg leading-8">{task.context}</p>
        </div>
      )}
      <h2 dir="auto" id={titleId} className="break-words text-4xl font-extrabold leading-[1.12]">
        {task.question}
      </h2>
      {task.near && (
        <p className="text-sm leading-6 text-ink-2">
          This is about a place near you.{' '}
          <a
            href={`https://www.openstreetmap.org/?mlat=${task.near.lat}&mlon=${task.near.lng}#map=18/${task.near.lat}/${task.near.lng}`}
            target="_blank"
            rel="noreferrer"
            className="font-semibold text-ink underline decoration-line-strong underline-offset-4 hover:decoration-ink"
          >
            See it on a map
          </a>{' '}
          (opens OpenStreetMap).
        </p>
      )}
      {task.answerType === 'text' && redoNote != null && (
        <Notice tone="wait" title="What the AI asks you to change">
          <p dir="auto" className="whitespace-pre-line break-words">{redoNote}</p>
          <p className="mt-2 text-sm">Your first version is in the box below. Change it and send it again: this is your one rewrite.</p>
        </Notice>
      )}
      {task.answerType === 'text' ? (
        <WritePad
          key={task.id}
          value={typeof value === 'string' ? value : ''}
          onChange={(t) => onChange(t.trim() === '' ? null : t)}
          disabled={disabled}
          labelledBy={titleId}
        />
      ) : (
      /* A fresh pad for each question, so a number typed for one never leaks into the next. */
      <AnswerPad
        key={task.id}
        type={task.answerType}
        options={task.options}
        value={typeof value === 'string' ? null : value}
        onChange={onChange}
        disabled={disabled}
        sendRef={sendRef}
        labelledBy={titleId}
        {...(signoff ? { yesNoLabels: ['Approve', 'Don’t approve'] as [string, string] } : {})}
      />
      )}
      {task.answerType === 'text' && (
        <p className="text-sm leading-6 text-ink-3">
          The AI reads what you write before it pays. It can approve it, ask you once to change something, or turn it
          down with a reason. If it does nothing, your work is approved by itself after a day.
        </p>
      )}
      {signoff && (
        <p className="text-sm leading-6 text-ink-3">
          An AI is waiting for a person’s yes before it acts. Approve only if you would be happy to have it done this way.
        </p>
      )}
    </div>
  );
}
