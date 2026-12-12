import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DefaultGateEngine } from './engine.js';
import type { GateContext } from './types.js';

test('DefaultGateEngine evaluates policies', async () => {
    const engine = new DefaultGateEngine({
        detectors: [{
            id: 'mock', stage: 10, kind: 'keyword', supportedPasses: new Set(['preflight']),
            failureMode: 'closed', timeoutMs: 1000,
            detect: async () => ({ matches: [], degraded: false, cacheStatus: 'not_applicable', diagnostics: [], elapsedUs: 0 })
        } as any]
    });

    const context = {
        pass: 'preflight', evaluationId: 'eval1', nowMs: 1000, subject: { tenantId: 't1', userId: 'u1' },
        policySnapshot: { tenantId: 't1', snapshotId: 'snap1', fingerprint: 'fp', rules: [] },
        parts: [{ id: 'p1', text: 'test content' }], abortSignal: new AbortController().signal, metadata: {}
    } as any;

    const verdict = await engine.evaluate(context);
    assert.equal(verdict.action, 'allow');
    assert.equal(verdict.disposition, 'allow_provider_call');
});

test('input sizing counts Unicode code points at per-part and aggregate limits', async () => {
    const engine = new DefaultGateEngine({ detectors: [], maxPartCodePoints: 3, maxAggregateCodePoints: 5 });
    const evaluate = (...parts: string[]) => {
        const context: GateContext = {
            pass: 'preflight', evaluationId: 'eval-size', requestId: 'request-size',
            subject: { tenantId: 'sample', userId: 'member', groupIds: [], roles: ['member'] },
            conversationId: null, messageId: null, projectId: null,
            providerId: 'sample', modelId: 'sample', locale: 'zh-TW', nowMs: 1000,
            policySnapshot: { tenantId: 'sample', snapshotId: 'sample', policyVersion: 1, fingerprint: 'sample', rules: [], createdAtMs: 1000 },
            parts: parts.map((text, index) => ({ id: String(index), source: 'user_prompt', text, mimeType: null, fileId: null, provenance: {} })),
            abortSignal: new AbortController().signal, confirmedWarningToken: null, metadata: {}
        };
        return engine.evaluate(context);
    };

    const verdict = await evaluate('A台🌱', '日本');
    assert.equal(verdict.disposition, 'allow_provider_call');
    assert.equal(verdict.degraded, false);
    await assert.rejects(evaluate('A台🌱文'), /gate_input_too_large/);
    await assert.rejects(evaluate('A台🌱', '日本語'), /gate_input_too_large/);
});
