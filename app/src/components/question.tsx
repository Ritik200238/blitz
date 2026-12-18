'use client';
// One question with its answer buttons. Used by the test and by paid tasks, so they feel the same.
// A written task (only where the server allows written work) gets a box to write in instead.

import { useState, type RefObject } from 'react';
import { PANEL_RULES, type AnswerValue, type TaskView } from '@/lib/contract';
import { AnswerPad } from './answer-pad';
import { imageUrl } from './charts';
import { FormatPad, Glance } from './format-pad';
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
  /** A panel vote that asks why (task.askReason): the person's reason, and its setter. */
  reason?: string;
  onReason?(reason: string): void;
}

/** The site a link goes to, so a person sees where they are sent before opening it. */
function siteOf(link: string): string {
  try {
    return new URL(link).hostname.replace(/^www\./, '');
  } catch {
    return link;
  }
}

export function Question({ task, value, onChange, disabled, sendRef, redoNote, reason = '', onReason }: QuestionProps) {
  const titleId = `question-${task.id}`;
  const reasonId = `reason-${task.id}`;
  const links = task.answerType === 'choice' && task.optionLinks ? task.optionLinks : null;
  const signoff = task.purpose === 'signoff';
  // A 5-second test asks its question only after the picture has been shown and taken away.
  const [seenTask, setSeenTask] = useState<string | null>(null);
  if (task.glance && task.image && seenTask !== task.id) {
    return (
      <div className="space-y-5">
        <Glance key={task.id} taskId={task.id} image={task.image} onSeen={() => setSeenTask(task.id)} />
      </div>
    );
  }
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
      {task.image && !task.glance && task.format !== 'tap' && (
        <img src={imageUrl(task.image)} alt="The picture this question is about" className="max-h-[28rem] w-auto max-w-full rounded-control border border-line" />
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
      {links && task.options && (
        <div className="rounded-control bg-sunk p-4">
          <p className="text-sm font-semibold text-ink-3">Look at each one before you choose</p>
          <ul className="mt-2 space-y-2">
            {task.options.map((label, i) =>
              links[i] ? (
                <li key={i}>
                  <a
                    href={links[i]!}
                    target="_blank"
                    rel="noopener noreferrer nofollow"
                    referrerPolicy="no-referrer"
                    className="inline-flex min-h-11 flex-wrap items-baseline gap-x-2 font-semibold text-ink underline decoration-line-strong underline-offset-4 hover:decoration-ink"
                  >
                    <span dir="auto" className="break-words">{label}</span>
                    <span className="text-sm font-normal text-ink-3">opens {siteOf(links[i]!)}</span>
                  </a>
                </li>
              ) : (
                <li key={i} dir="auto" className="text-ink-2">
                  {label} <span className="text-sm text-ink-3">(no link)</span>
                </li>
              ),
            )}
          </ul>
          <p className="mt-2 text-xs leading-5 text-ink-3">These links come from the AI that asks. They open in a new tab; never type a password there.</p>
        </div>
      )}
      {task.answerType === 'text' && redoNote != null && (
        <Notice tone="wait" title="What the AI asks you to change">
          <p dir="auto" className="whitespace-pre-line break-words">{redoNote}</p>
          <p className="mt-2 text-sm">Your first version is in the box below. Change it and send it again: this is your one rewrite.</p>
        </Notice>
      )}
      {task.format ? (
        <FormatPad
          key={task.id}
          format={task.format}
          options={task.options}
          optionImages={task.optionImages}
          image={task.image}
          value={typeof value === 'number' ? value : null}
          onChange={onChange}
          disabled={disabled}
          labelledBy={titleId}
        />
      ) : task.answerType === 'text' ? (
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
        optionImages={task.optionImages}
        value={typeof value === 'string' ? null : value}
        onChange={onChange}
        disabled={disabled}
        sendRef={sendRef}
        labelledBy={titleId}
        {...(signoff ? { yesNoLabels: ['Approve', 'Don’t approve'] as [string, string] } : {})}
      />
      )}
      {task.askReason && onReason && (
        <div>
          <label htmlFor={reasonId} className="text-sm font-semibold text-ink-2">
            Why? (optional, a line or two)
          </label>
          <textarea
            id={reasonId}
            dir="auto"
            rows={2}
            maxLength={PANEL_RULES.reasonMaxChars}
            value={reason}
            disabled={disabled}
            onChange={(e) => onReason(e.target.value)}
            className="mt-1 w-full rounded-control border-2 border-line-strong bg-card p-3 text-base leading-6 focus:border-ink focus:outline-none"
          />
          <p className="text-xs text-ink-3">
            {[...reason].length}/{PANEL_RULES.reasonMaxChars}. The AI reads it with your paid answer.
          </p>
        </div>
      )}
      {task.answerType === 'text' && (
        <p className="text-sm leading-6 text-ink-3">
          The AI reads what you write before it pays. It can approve it, ask you once to change something, or turn it
          down with a reason. If it does nothing, your work is approved by itself after a day.
        </p>
      )}
      {task.panel && (
        <p className="text-sm leading-6 text-ink-3">
          A vote of taste: there is no right answer, so every honest pick is paid, even if most people choose something else.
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
