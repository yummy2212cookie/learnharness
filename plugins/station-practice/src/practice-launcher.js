export const MAX_PRACTICE_PROPOSITIONS = 64;

/**
 * Create a native LearnHarness practice session scoped to the selected propositions
 * and navigate into it.
 *
 * When `autoStart` is true, stashes the opening prompt so the practice session
 * starts immediately on navigation; otherwise opens ready for the learner to type.
 */
export async function launchPracticeSession(ctx, { title, propositions, autoStart = false, openingPrompt = '' }) {
  const unique = [];
  const seen = new Set();
  for (const p of propositions || []) {
    if (!p || !p.id || seen.has(p.id)) continue;
    seen.add(p.id);
    unique.push({ id: p.id, name: p.name, statement: p.statement });
    if (unique.length >= MAX_PRACTICE_PROPOSITIONS) break;
  }

  if (unique.length === 0) {
    throw new Error('Select at least one proposition to start a practice session.');
  }

  const res = await fetch('/api/chats', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      title: title || 'Station Practice',
      kind: 'practice',
      graphContext: { propositions: unique },
    }),
  });

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Failed to create practice session (${res.status})${text ? `: ${text}` : ''}`);
  }

  const created = await res.json();
  if (!created || typeof created.id !== 'string') {
    throw new Error('Server returned an invalid session id.');
  }

  if (autoStart) {
    const promptText = (openingPrompt || `Let's practice ${title}. Start with a targeted question.`).trim();
    try {
      sessionStorage.setItem(
        `lh.openingPrompt.${created.id}`,
        JSON.stringify({ text: promptText, attempted: false }),
      );
    } catch {
      // Non-fatal: session still opens cleanly with graphContext attached
    }
  }

  ctx.app.openSession(created.id);
  return created;
}

export function formatOpeningPrompt(template, stationTitle) {
  const base = template || 'Let\'s practice the concepts from "{station}". Start with a targeted problem.';
  return base.replace(/\{station\}/g, stationTitle);
}

export const STATION_ICON_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="6" cy="6" r="3"/><circle cx="18" cy="18" r="3"/><path d="M8.59 7.41 15.42 16.59"/><circle cx="18" cy="6" r="3"/><path d="M9 6h6"/></svg>';

export const PLAY_ICON_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="6 3 20 12 6 21 6 3"/></svg>';

export const SPARKLES_ICON_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z"/></svg>';

export const EDIT_ICON_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.376 3.622a1 1 0 0 1 3.002 3.002L7.368 18.635a2 2 0 0 1-.855.506l-2.872.838a.5.5 0 0 1-.62-.62l.838-2.872a2 2 0 0 1 .506-.854z"/></svg>';
