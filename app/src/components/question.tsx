'use client';
// One question with its answer buttons. Used by the test and by paid tasks, so they feel the same.

import type { RefObject } from 'react';
import type { AnswerValue, TaskView } from '@/lib/contract';
import { AnswerPad } from './answer-pad';

interface QuestionProps {
  task: TaskView;
  value: AnswerValue | null;
  onChange(value: AnswerValue | null): void;
  disabled?: boolean;
  sendRef?: RefObject<HTMLButtonElement | null>;
}

export function Question({ task, value, onChange, disabled, sendRef }: QuestionProps) {
  const titleId = `question-${task.id}`;
  return (
    <div className="space-y-5">
      {task.context && (
        <div className="rounded-control bg-sunk p-4">
          <p className="text-[0.6875rem] font-semibold uppercase tracking-wider text-ink-3">About this</p>
          <p className="mt-1 whitespace-pre-line break-words text-lg leading-8">{task.context}</p>
        </div>
      )}
      <h2 id={titleId} className="break-words font-display text-2xl font-bold leading-snug tracking-tight">
        {task.question}
      </h2>
      {/* A fresh pad for each question, so a number typed for one never leaks into the next. */}
      <AnswerPad
        key={task.id}
        type={task.answerType}
        options={task.options}
        value={value}
        onChange={onChange}
        disabled={disabled}
        sendRef={sendRef}
        labelledBy={titleId}
      />
    </div>
  );
}
