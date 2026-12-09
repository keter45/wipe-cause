import { describe, expect, it } from 'vitest';
import { reanalyzeTargets } from './reanalyzeTargets';
import { messagesOf } from '../i18n';
import { trendsViewMsg } from '../components/TrendsView.i18n';

describe('reanalyzeTargets', () => {
  const entries = [
    { id: 'a', logPath: 'wcl:abc', logExists: true },
    { id: 'b', logPath: 'web:WoWCombatLog-1.txt', logExists: true },
    { id: 'c', logPath: 'web:WoWCombatLog-2.txt', logExists: false },
    { id: 'd', logPath: 'web:WoWCombatLog-3.txt', logExists: false },
  ];

  it('keeps WCL reports and readable logs, counts the rest', () => {
    expect(reanalyzeTargets(entries, new Set(['a', 'b', 'c']))).toEqual({ paths: ['wcl:abc', 'web:WoWCombatLog-1.txt'], skipped: 1 });
  });

  it('only looks at the nights of the selected boss', () => {
    expect(reanalyzeTargets(entries, new Set(['d']))).toEqual({ paths: [], skipped: 1 });
    expect(reanalyzeTargets(entries, new Set())).toEqual({ paths: [], skipped: 0 });
  });

  it('a WCL night counts even if logExists was not set', () => {
    expect(reanalyzeTargets([{ id: 'x', logPath: 'wcl:x', logExists: false }], new Set(['x'])).paths).toEqual(['wcl:x']);
  });
});

describe('reanalyze texts', () => {
  const t = messagesOf(trendsViewMsg);
  it('on the site, tells to open the log again', () => {
    expect(t.reanalyzeBossConfirm('Boss', 2, 1, true)).toMatch(/1/);
    expect(t.reanalyzeBossConfirm('Boss', 2, 1, true)).not.toBe(t.reanalyzeBossConfirm('Boss', 2, 1, false));
    expect(t.reanalyzeBossNone(3, true)).toMatch(/3/);
  });
});
