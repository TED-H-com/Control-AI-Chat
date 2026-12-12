import assert from 'node:assert/strict';
import { test } from 'node:test';
import { strongestAction, deduplicateMatches } from './action.js';

test('strongestAction returns the action with highest rank', () => {
    assert.equal(strongestAction([]), 'allow');
    assert.equal(strongestAction([{ action: 'flag' }] as any), 'flag');
    assert.equal(strongestAction([{ action: 'flag' }, { action: 'block' }, { action: 'warn' }] as any), 'block');
});

test('deduplicateMatches removes duplicate matches', () => {
    const matches = [
        { ruleId: '1', partId: 'p1', span: { start: 0, end: 5 }, category: 'cat1' },
        { ruleId: '1', partId: 'p1', span: { start: 0, end: 5 }, category: 'cat1' },
        { ruleId: '2', partId: 'p1', span: { start: 0, end: 5 }, category: 'cat1' },
        { ruleId: '1', partId: 'p1', span: null, category: 'cat1' },
        { ruleId: '1', partId: 'p1', span: null, category: 'cat1' }
    ] as any;

    const deduplicated = deduplicateMatches(matches);
    assert.equal(deduplicated.length, 3);
});

test('deduplicateMatches keeps the first match and returns a new array', () => {
    const first = {
        matchId: 'first', detectorId: 'demo', detectorKind: 'keyword', ruleId: '1',
        ruleRevision: 1, partId: 'p1', category: 'term', action: 'flag', confidence: 'high',
        span: { start: 0, end: 2 }, normalizedFingerprint: 'demo',
        safeExcerpt: '[term]', replacementLabel: null, metadata: {}
    } as const;
    const duplicate = { ...first, matchId: 'second' };
    const other = { ...first, matchId: 'other', span: null };
    const singleton = Object.freeze([first]);
    const result = deduplicateMatches(singleton);
    assert.notEqual(result, singleton);
    assert.equal(result[0], first);
    assert.deepEqual(deduplicateMatches(new Array<typeof first>(1)), []);
    assert.deepEqual(deduplicateMatches([first, other, duplicate]), [first, other]);
});
