/**
 * Compaction summarization prompt — Claude Code's sectioned template,
 * tightened for small models: numbered sections, explicit "text only",
 * a scratch <analysis> that gets discarded.
 */
export function buildCompactionPrompt(instructions?: string): string {
  const focus = instructions ? `\nPay special attention to: ${instructions}\n` : '';
  return `Summarize this coding session so it can continue in a fresh context. Respond with TEXT ONLY — do not call any tools.
${focus}
First draft your notes inside <analysis>...</analysis> (this part is discarded).
Then write <summary>...</summary> containing exactly these numbered sections:
1. Goal — what the user asked for, quoting key requirements.
2. Progress — what has been done so far, in order.
3. Files — every file read or modified: path, why it matters, and the key lines or snippets needed to continue.
4. Errors & fixes — problems hit and how they were resolved (or not).
5. Next step — current todos and the immediate next action.

Be specific: keep exact file paths, function names, and commands. The continuation will see ONLY your <summary>.`;
}

/** Extracts the <summary> body; falls back to the whole text sans <analysis>. */
export function extractSummary(text: string): string {
  const m = /<summary>([\s\S]*?)(<\/summary>|$)/i.exec(text);
  if (m?.[1]) return (m[1] as string).trim();
  return text.replace(/<analysis>[\s\S]*?(<\/analysis>|$)/gi, '').trim();
}

export function buildSummaryMessage(
  summary: string,
  todos: string[],
  orientation?: string | null,
  originalRequest?: string | null,
): string {
  let text = 'This session continues from a compacted conversation.';
  if (originalRequest) {
    text += `\n\nOriginal request (verbatim):\n${originalRequest}`;
  }
  text += `\n\nSummary of everything so far:\n\n${summary}`;
  if (todos.length > 0) {
    text += `\n\nCurrent todo list:\n${todos.join('\n')}`;
  }
  if (orientation) {
    text += `\n\n[repo orientation]\n${orientation}`;
  }
  text += '\n\nContinue the task from where the summary leaves off.';
  return text;
}
