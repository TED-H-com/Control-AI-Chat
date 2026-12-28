// Only text spans and verdicts are used here. The browser has no audit key or vault.
import { SourceCodeDetector } from '../../server/src/lib/gate/detectors/source-code.ts';
import { SecretDetector } from '../../server/src/lib/gate/detectors/secrets.ts';
import { PiiDetector } from '../../server/src/lib/gate/detectors/pii.ts';
import { ClassificationTagDetector } from '../../server/src/lib/gate/detectors/classification-tags.ts';
import { KeywordDetector } from '../../server/src/lib/gate/detectors/keyword.ts';
import { InjectionDetector } from '../../server/src/lib/gate/detectors/injection.ts';
import { strongestAction } from '../../server/src/lib/gate/action.ts';
import { clearCodePointIndexCache } from '../../server/src/lib/gate/normalize.ts';

const detectors = [new PiiDetector(), new ClassificationTagDetector(), new KeywordDetector(), new InjectionDetector(), new SourceCodeDetector(), new SecretDetector()];
export const rules = [
  ['secret', 'block', {categories:['private_key', 'api_token', 'connection_string', 'aws_access_key']}],
  ['source_code', 'flag', {minimumLines:3, minimumScore:4}],
  ['keyword', 'mask', {terms:['ACME']}],
  ['pii', 'redact', {categories:['email', 'phone', 'national_id', 'credit_card']}],
  ['classification_tag', 'block', {blockedLevels:['restricted', 'confidential']}],
  ['keyword', 'require_approval', {terms:['ORBIT']}],
  ['keyword', 'warn', {terms:['DRAFT']}],
  ['prompt_injection', 'block', {threshold:4}]
].map(([detectorKind, action, config], id) =>
  ({id:String(id), revision:1, detectorKind, action, config, passMask:'both'}));

function redact(input, matches) {
  const points = Array.from(input);
  let result = '', end = 0;
  for (const {span, replacementLabel, action} of matches.sort((a, b) => a.span.start - b.span.start)) {
    if (span.start >= end) {
      result += points.slice(end, span.start).join('') + (action === 'mask' ? '[CLIENT]' : '[' + replacementLabel + ']');
    }
    end = Math.max(end, span.end);
  }
  return result + points.slice(end).join('');
}

export async function inspect(text, pass = 'preflight') {
  if (!text.trim() || text.length > 800) throw new RangeError('invalid length');
  const context = {
    subject:{tenantId:'demo'}, pass, nowMs:Date.now(), policySnapshot:{rules},
    parts:[{id:'message', text, source:pass === 'preflight' ? 'user_message' : 'provider_response'}]
  };
  try {
    const results = await Promise.all(detectors.map(detector => detector.detect(context)));
    if (results.some(result => result.degraded)) throw new Error('incomplete check');
    const matches = results.flatMap(result => result.matches);
    const action = strongestAction(matches);
    const stopped = matches.some(m => ['block', 'require_approval'].includes(m.action));
    const masked = matches.filter(m => m.action === 'redact' || m.action === 'mask');
    return {
      action, stopped, masked:masked.length,
      preview:stopped ? '' : redact(text, masked),
      reasons:[...new Set(matches.map(m => m.detectorKind))]
    };
  } finally {
    clearCodePointIndexCache();
  }
}
