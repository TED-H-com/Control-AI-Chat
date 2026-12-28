// server/src/lib/gate/normalize.ts
var INDEX_CACHE_LIMIT = 8;
var indexCache = /* @__PURE__ */ new Map();
var indexBuildCount = 0;
function sliceOffset(value, length) {
  if (Number.isNaN(value)) return 0;
  if (value === Infinity) return length;
  if (value === -Infinity) return 0;
  const integer = Math.trunc(value);
  return integer < 0 ? Math.max(length + integer, 0) : Math.min(integer, length);
}
function buildCodePointIndex(text) {
  const utf16ToCodePoint = new Uint32Array(text.length + 1), starts = [];
  let utf16 = 0, codePoint = 0;
  while (utf16 < text.length) {
    starts.push(utf16);
    const width = (text.codePointAt(utf16) ?? 0) > 65535 ? 2 : 1;
    for (let offset = 1; offset <= width; offset++) utf16ToCodePoint[utf16 + offset] = codePoint + 1;
    utf16 += width;
    codePoint++;
  }
  starts.push(text.length);
  const codePointToUtf16 = Uint32Array.from(starts), length = codePoint;
  return { length, toCodePointOffset(offset) {
    return utf16ToCodePoint[sliceOffset(offset, text.length)] ?? length;
  }, toUtf16Offset(offset) {
    return codePointToUtf16[sliceOffset(offset, length)] ?? text.length;
  }, slice(span) {
    const start = sliceOffset(span.start, length), end = sliceOffset(span.end, length);
    return end <= start ? "" : text.slice(codePointToUtf16[start], codePointToUtf16[end]);
  } };
}
var recentText;
var recentIndex;
function codePointIndex(text) {
  if (recentIndex && text === recentText) return recentIndex;
  let index = indexCache.get(text);
  if (index) indexCache.delete(text);
  else {
    index = buildCodePointIndex(text);
    indexBuildCount++;
  }
  indexCache.set(text, index);
  if (indexCache.size > INDEX_CACHE_LIMIT) indexCache.delete(indexCache.keys().next().value);
  recentText = text;
  recentIndex = index;
  return index;
}
function clearCodePointIndexCache() {
  indexCache.clear();
  recentText = recentIndex = void 0;
}
var COMPACT_IGNORED = /[\p{Z}\p{P}\p{Cf}]/gu;
var ATTACHES = /^[\p{M}\u1160-\u11ff\ud7b0-\ud7c6\ud7cb-\ud7fb\u{16d67}\u{16d68}]/u;
var MAX_ATTACHED = 30;
var CHANGES = 1;
var JOINS = 2;
var BMP = new Uint8Array(65536);
for (let code = 128; code < 65536; code++) {
  const point = String.fromCharCode(code), form = point.normalize("NFKC");
  BMP[code] = (form === point ? 0 : CHANGES) | (ATTACHES.test(form) ? JOINS : 0);
}
var DOT = "\u0307";
function passesDot(mark) {
  return (DOT + mark).normalize("NFD").charAt(0) !== DOT;
}
function undot(cluster) {
  if (!cluster.includes(DOT)) return cluster;
  const points = Array.from(cluster.normalize("NFD"));
  let dropped = false;
  for (let at = 0; at < points.length; at++) {
    if (points[at] !== "i") continue;
    for (let next = at + 1; next < points.length; ) {
      const point = points[next];
      if (point === DOT) {
        points.splice(next, 1);
        dropped = true;
      } else if (passesDot(point)) next++;
      else break;
    }
  }
  return dropped ? points.join("") : cluster;
}
var CASED_MARK = /\p{Changes_When_Lowercased}\p{M}/u;
function composeCluster(cluster, folded) {
  return (folded ? undot(cluster) : cluster).normalize("NFKC");
}
function lowerCase(nfkc) {
  const text = nfkc.includes("\u0130") ? nfkc.replaceAll("\u0130", "i") : nfkc;
  let lower = text.toLocaleLowerCase("und");
  if (lower.length !== nfkc.length) {
    lower = "";
    for (const point of text) {
      const one = point.toLocaleLowerCase("und");
      lower += one.length === point.length && one.length === (one.codePointAt(0) > 65535 ? 2 : 1) ? one : point;
    }
  }
  return lower.includes("\u03C2") ? lower.replaceAll("\u03C2", "\u03C3") : lower;
}
function normalizeText(original) {
  const source = Array.from(original);
  const map = new Array(source.length);
  let nfkc = "", offset = 0, last, pending;
  for (let index = 0; index < source.length; index++) {
    const start = index, point = source[index], code = point.charCodeAt(0);
    if (code < 128) {
      const next = source[index + 1];
      if (next === void 0 || next.charCodeAt(0) < 768) {
        nfkc += point;
        if (last) last[offset] = index;
        map[offset++] = index;
        continue;
      }
    }
    let raw = point, normalized = pending ?? (point.length === 1 && !(BMP[code] & CHANGES) ? point : point.normalize("NFKC"));
    pending = void 0;
    while (index + 1 < source.length && index - start < MAX_ATTACHED) {
      const next = source[index + 1], unit = next.charCodeAt(0);
      if (next.length === 1) {
        if (!(BMP[unit] & JOINS)) break;
      } else {
        if (unit >= 55356 && unit <= 55358) break;
        const form = next.normalize("NFKC");
        if (!ATTACHES.test(form)) {
          pending = form;
          break;
        }
      }
      raw += next;
      index++;
    }
    if (index !== start) {
      last ??= map.slice(0, offset);
      normalized = raw.normalize("NFKC");
    }
    nfkc += normalized;
    const first = offset;
    if (normalized.length === 1) map[offset++] = start;
    else for (const _ of normalized) map[offset++] = start;
    if (last) for (let i = first; i < offset; i++) last[i] = index;
  }
  map.length = offset;
  const ends = last ?? map, lower = lowerCase(nfkc);
  let folded = lower, foldedMap = map, foldedEnds = ends;
  if (lower.includes(DOT) || last && lower !== nfkc && CASED_MARK.test(nfkc)) {
    folded = "";
    foldedMap = [];
    foldedEnds = [];
    const points = Array.from(lower);
    for (let at = 0, next = 0; at < points.length; at = next) {
      for (next = at + 1; next < points.length && map[next] === map[at]; ) next++;
      const piece = next - at > 1 ? composeCluster(points.slice(at, next).join(""), true) : points[at];
      folded += piece;
      for (const _ of piece) {
        foldedMap.push(map[at]);
        foldedEnds.push(ends[at]);
      }
    }
  }
  return {
    original,
    codePoints: source,
    nfkc,
    folded,
    compact: folded.replace(COMPACT_IGNORED, ""),
    nfkcToOriginal: map,
    toOriginalSpan(span, view = "nfkc") {
      const first = view === "folded" ? foldedMap : map, final = view === "folded" ? foldedEnds : ends;
      if (span.start < 0 || span.end <= span.start || span.end > first.length) throw new RangeError("gate_invalid_normalized_span");
      return { start: first[span.start] ?? 0, end: (final[span.end - 1] ?? source.length - 1) + 1 };
    }
  };
}
var UNPAIRED = /[\ud800-\udfff]/u;
var EVERY_UNPAIRED = /[\ud800-\udfff]/gu;
function wellFormed(text) {
  return UNPAIRED.test(text) ? text.replace(EVERY_UNPAIRED, "\uFFFD") : text;
}
function normalizeTerm(term, caseSensitive) {
  const text = normalizeText(wellFormed(term));
  return caseSensitive ? text.nfkc : text.folded;
}
function joinsCluster(point) {
  return point.length === 1 ? (BMP[point.charCodeAt(0)] & JOINS) !== 0 : ATTACHES.test(point);
}
function cpSpan(text, startUtf16, endUtf16) {
  const index = codePointIndex(text);
  return { start: index.toCodePointOffset(startUtf16), end: index.toCodePointOffset(endUtf16) };
}
function sliceCodePoints(text, span) {
  return codePointIndex(text).slice(span);
}
function countCodePoints(text) {
  let count = 0;
  for (let offset = 0; offset < text.length; count++) {
    offset += (text.codePointAt(offset) ?? 0) > 65535 ? 2 : 1;
  }
  return count;
}

// demo:node:perf_hooks
var performance = globalThis.performance;

// demo:node:crypto
function randomUUID() {
  return crypto.randomUUID();
}

// demo:./fingerprint.js
function fingerprint() {
  return "";
}

// server/src/lib/gate/excerpts.ts
function safeExcerpt(text, span, label, suffix = "") {
  const before2 = sliceCodePoints(text, { start: Math.max(0, span.start - 24), end: span.start }), after = sliceCodePoints(text, { start: span.end, end: span.end + 24 });
  return `${before2}[${label}${suffix}]${after}`.replace(/[\r\n\t]+/g, " ").slice(0, 160);
}

// server/src/lib/gate/match.ts
function makeMatch(args) {
  const raw = args.span ? sliceCodePoints(args.text, args.span) : args.category;
  return { matchId: randomUUID(), detectorId: args.detectorId, detectorKind: args.kind, ruleId: args.rule.id, ruleRevision: args.rule.revision, partId: args.partId, category: args.category, action: args.rule.action, confidence: args.confidence, span: args.span, normalizedFingerprint: fingerprint(args.tenantId, raw), safeExcerpt: args.span ? safeExcerpt(args.text, args.span, args.label, args.excerptSuffix) : `[${args.label}]`, replacementLabel: args.label, metadata: args.metadata ?? {} };
}
function applicableRules(context, kind) {
  const out = [];
  const rules2 = context.policySnapshot.rules;
  for (let i = 0; i < rules2.length; i++) {
    if (!(i in rules2)) continue;
    const rule = rules2[i];
    if (rule.detectorKind === kind && (rule.passMask === "both" || rule.passMask === context.pass)) out.push(rule);
  }
  return out;
}
function confidenceRank(value) {
  return value === "high" ? 3 : value === "medium" ? 2 : 1;
}

// server/src/lib/gate/detectors/source-code.ts
var SourceCodeDetector = class {
  id = "builtin.source-code";
  kind = "source_code";
  stage = 70;
  supportedPasses = /* @__PURE__ */ new Set(["preflight", "postflight"]);
  failureMode = "open";
  timeoutMs = 20;
  async detect(context) {
    const began = performance.now(), matches = [];
    for (const rule of applicableRules(context, this.kind)) for (const part of context.parts) {
      const lines = part.text.split(/\r?\n/), min = typeof rule.config.minimumLines === "number" ? rule.config.minimumLines : 5;
      if (lines.length < min) continue;
      let score = 0, signals2 = 0;
      if (/```(?:ts|js|python|java|c|cpp|go|rust)/i.test(part.text)) {
        score += 3;
        signals2++;
      }
      if (/^\s*(?:import|from\s+\S+\s+import|#include|package)\b/m.test(part.text)) {
        score += 2;
        signals2++;
      }
      if (/\b(?:function|class|interface|type|def|func|struct)\s+\w+/m.test(part.text)) {
        score += 2;
        signals2++;
      }
      if (/[{}]/.test(part.text)) {
        score++;
        signals2++;
      }
      if (lines.filter((x) => /;\s*$/.test(x)).length / lines.length >= 0.25) {
        score++;
        signals2++;
      }
      if (lines.filter((x) => /^\s{2,}\S/.test(x)).length >= 3) {
        score++;
        signals2++;
      }
      if (lines.filter((x) => /^\s*(?:\/\/|#|\/\*)/.test(x)).length >= 2) {
        score++;
        signals2++;
      }
      if (/at \S+ \([^\n]+:\d+:\d+\)/.test(part.text) || /^\s*[\[{][\s\S]*[\]}]\s*$/.test(part.text)) score -= 3;
      const markers = Array.isArray(rule.config.proprietaryMarkers) ? rule.config.proprietaryMarkers.filter((x) => typeof x === "string") : [];
      if (markers.some((x) => part.text.includes(x))) {
        score += 4;
        signals2++;
      }
      if (score >= (typeof rule.config.minimumScore === "number" ? rule.config.minimumScore : 6) && signals2 >= 2) matches.push(makeMatch({ tenantId: context.subject.tenantId, detectorId: this.id, kind: this.kind, rule, partId: part.id, category: "source_code", confidence: score >= 9 ? "high" : "medium", span: { start: 0, end: countCodePoints(part.text) }, text: part.text, label: "SOURCE_CODE", metadata: { score } }));
    }
    return { matches, elapsedUs: Math.round((performance.now() - began) * 1e3), cacheStatus: "not_applicable", degraded: false, diagnostics: [] };
  }
};

// server/src/lib/gate/entropy.ts
function shannonEntropy(value) {
  if (!value.length) return 0;
  const counts = /* @__PURE__ */ new Map();
  for (const cp of value) counts.set(cp, (counts.get(cp) ?? 0) + 1);
  let result = 0;
  for (const count of counts.values()) {
    const p = count / value.length;
    result -= p * Math.log2(p);
  }
  return result;
}
function isLikelySecretToken(value, minimumLength = 20, threshold = 3.5) {
  if (value.length < minimumLength || value.length > 512) return false;
  if (/^(?:[0-9a-f]{40}|[0-9a-f]{64}|[0-9a-f]{128})$/i.test(value) || /^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(value)) return false;
  if (/(?:YOUR_|REDACTED|EXAMPLE|xxxx|\$\{|<TOKEN>)/i.test(value) || /^(.)\1+$/.test(value)) return false;
  return shannonEntropy(value) >= threshold;
}

// server/src/lib/gate/detectors/secrets.ts
var TOKEN_PATTERNS = [[/\bgh[pousr]_[A-Za-z0-9_]{20,255}\b/g, "GITHUB_TOKEN"], [/\bglpat-[A-Za-z0-9_-]{20,}\b/g, "GITLAB_TOKEN"], [/\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g, "SLACK_TOKEN"], [/\bsk_(?:live|test)_[A-Za-z0-9]{16,}\b/g, "STRIPE_KEY"], [/\bsk-[A-Za-z0-9_-]{20,}\b/g, "API_TOKEN"], [/\bhf_[A-Za-z0-9]{20,}\b/g, "HF_TOKEN"], [/\bnpm_[A-Za-z0-9]{20,}\b/g, "NPM_TOKEN"], [/\bSG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}\b/g, "SENDGRID_TOKEN"]];
function categories(rule) {
  return new Set(Array.isArray(rule.config.categories) ? rule.config.categories.filter((x) => typeof x === "string") : []);
}
function validJwt(value) {
  try {
    const [h, p] = value.split(".");
    if (!h || !p) return false;
    const header = JSON.parse(Buffer.from(h, "base64url").toString("utf8"));
    const payload = JSON.parse(Buffer.from(p, "base64url").toString("utf8"));
    return typeof header.alg === "string" && ["exp", "iat", "sub", "iss", "aud", "nbf"].some((k) => k in payload);
  } catch {
    return false;
  }
}
function add(out, context, rule, partId, text, category, start, end, label) {
  out.push(makeMatch({ tenantId: context.subject.tenantId, detectorId: "builtin.secret", kind: "secret", rule, partId, category, confidence: "high", span: cpSpan(text, start, end), text, label }));
}
function word(code) {
  return code >= 48 && code <= 57 || code >= 65 && code <= 90 || code === 95 || code >= 97 && code <= 122;
}
function token(code) {
  return word(code) || code === 43 || code === 45 || code === 46 || code === 47 || code === 61;
}
function jwtCharacter(code) {
  return word(code) || code === 45;
}
function upperBound(values, target) {
  let low = 0, high = values.length;
  while (low < high) {
    const middle = low + high >>> 1;
    if (values[middle] <= target) low = middle + 1;
    else high = middle;
  }
  return low;
}
function* jwtTokens(text) {
  let cursor = 0;
  while (cursor < text.length) {
    const firstDot = text.indexOf(".", cursor);
    if (firstDot < 0) break;
    let runStart = firstDot;
    while (runStart > 0 && jwtCharacter(text.charCodeAt(runStart - 1))) runStart--;
    let firstStart = Math.max(runStart, cursor);
    while (firstStart < firstDot && word(text.charCodeAt(firstStart - 1)) === word(text.charCodeAt(firstStart))) firstStart++;
    let secondEnd = firstDot + 1;
    while (secondEnd < text.length && jwtCharacter(text.charCodeAt(secondEnd))) secondEnd++;
    if (firstDot - firstStart < 2 || secondEnd - firstDot - 1 < 2 || text.charCodeAt(secondEnd) !== 46) {
      cursor = firstDot + 1;
      continue;
    }
    const thirdStart = secondEnd + 1;
    let runEnd = thirdStart;
    while (runEnd < text.length && jwtCharacter(text.charCodeAt(runEnd))) runEnd++;
    let end = runEnd;
    while (end > thirdStart && word(text.charCodeAt(end - 1)) === word(text.charCodeAt(end))) end--;
    if (end - thirdStart < 2) {
      cursor = firstDot + 1;
      continue;
    }
    yield { value: text.slice(firstStart, end), start: firstStart, end };
    cursor = end;
  }
}
function* entropyTokens(text) {
  let runStart = 0;
  while (runStart < text.length) {
    while (runStart < text.length && !token(text.charCodeAt(runStart))) runStart++;
    if (runStart >= text.length) break;
    let runEnd = runStart + 1;
    while (runEnd < text.length && token(text.charCodeAt(runEnd))) runEnd++;
    const boundaries = [];
    if (word(text.charCodeAt(runStart))) boundaries.push(runStart);
    for (let index = runStart + 1; index < runEnd; index++) if (word(text.charCodeAt(index - 1)) !== word(text.charCodeAt(index))) boundaries.push(index);
    if (word(text.charCodeAt(runEnd - 1))) boundaries.push(runEnd);
    let boundaryIndex = 0;
    while (boundaryIndex < boundaries.length && boundaries[boundaryIndex] < runEnd) {
      const start = boundaries[boundaryIndex], endIndex = upperBound(boundaries, Math.min(runEnd, start + 512)) - 1, end = boundaries[endIndex];
      if (end - start >= 20) {
        yield { value: text.slice(start, end), start, end };
        boundaryIndex = endIndex;
      } else boundaryIndex++;
    }
    runStart = runEnd + 1;
  }
}
var SecretDetector = class {
  id = "builtin.secret";
  kind = "secret";
  stage = 50;
  supportedPasses = /* @__PURE__ */ new Set(["preflight", "postflight"]);
  failureMode = "closed";
  timeoutMs = 30;
  async detect(context) {
    const began = performance.now(), matches = [];
    for (const rule of applicableRules(context, this.kind)) {
      const enabled = categories(rule);
      for (const part of context.parts) {
        const text = part.text;
        if (enabled.has("aws_access_key")) for (const h of text.matchAll(/\b(?:AKIA|ASIA|AIDA|AROA|AIPA|ANPA|ANVA|ASCA)[A-Z0-9]{16}\b/g)) {
          if (h[0] === "AKIAIOSFODNN7EXAMPLE") continue;
          add(matches, context, rule, part.id, text, "aws_access_key", h.index, h.index + 20, "AWS_KEY");
        }
        if (enabled.has("aws_secret_key")) for (const h of text.matchAll(/(?:aws_secret_access_key|secretAccessKey)\s*[:=]\s*["']?([A-Za-z0-9/+=]{40})/g)) {
          const offset = h[0].lastIndexOf(h[1]);
          add(matches, context, rule, part.id, text, "aws_secret_key", h.index + offset, h.index + offset + 40, "AWS_SECRET");
        }
        if (enabled.has("gcp_credential")) for (const h of text.matchAll(/\bAIza[A-Za-z0-9_-]{35}\b/g)) add(matches, context, rule, part.id, text, "gcp_credential", h.index, h.index + h[0].length, "GCP_KEY");
        if (enabled.has("private_key")) for (const h of text.matchAll(/-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----[\s\S]*?(?:-----END (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----|$)/g)) add(matches, context, rule, part.id, text, "private_key", h.index, h.index + h[0].length, "PRIVATE_KEY");
        if (enabled.has("connection_string")) for (const h of text.matchAll(/\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|rediss?|amqps?):\/\/[^\s:@/]+:([^\s@/]+)@[^\s]+/giu)) add(matches, context, rule, part.id, text, "connection_string", h.index, h.index + h[0].length, "CONNECTION_STRING");
        if (enabled.has("azure_credential")) for (const h of text.matchAll(/(?:AccountKey=)([A-Za-z0-9+/]{32,}={0,2})/g)) {
          const offset = h[0].indexOf(h[1]);
          add(matches, context, rule, part.id, text, "azure_credential", h.index + offset, h.index + offset + h[1].length, "AZURE_KEY");
        }
        if (enabled.has("jwt")) for (const h of jwtTokens(text)) {
          if (validJwt(h.value)) add(matches, context, rule, part.id, text, "jwt", h.start, h.end, "JWT");
        }
        if (enabled.has("api_token")) for (const [pattern, label] of TOKEN_PATTERNS) {
          pattern.lastIndex = 0;
          for (const h of text.matchAll(pattern)) add(matches, context, rule, part.id, text, "api_token", h.index, h.index + h[0].length, label);
        }
        if (enabled.has("high_entropy")) {
          const covering = matches.filter((m) => m.partId === part.id && m.span !== null).map((m) => m.span).sort((a, b) => a.start - b.start || b.end - a.end);
          let coveredIndex = 0, coveredEnd = -1;
          for (const h of entropyTokens(text)) {
            const before2 = text.slice(Math.max(0, h.start - 30), h.start);
            if (/(?:sha(?:1|256|512)|integrity|checksum)\s*[:=]?\s*$/i.test(before2) || !isLikelySecretToken(h.value, typeof rule.config.minimumTokenLength === "number" ? rule.config.minimumTokenLength : 20, typeof rule.config.entropyThresholdBitsPerChar === "number" ? rule.config.entropyThresholdBitsPerChar : 3.5)) continue;
            const span = cpSpan(text, h.start, h.end);
            while (coveredIndex < covering.length && covering[coveredIndex].start <= span.start) coveredEnd = Math.max(coveredEnd, covering[coveredIndex++].end);
            if (coveredEnd >= span.end) continue;
            add(matches, context, rule, part.id, text, "high_entropy", h.start, h.end, "SECRET");
          }
        }
      }
    }
    return { matches, elapsedUs: Math.round((performance.now() - began) * 1e3), cacheStatus: "not_applicable", degraded: false, diagnostics: [] };
  }
};

// server/src/lib/gate/luhn.ts
function luhnValid(value) {
  const digits = value.replace(/\D/g, "");
  if (digits.length < 8 || /^(.)\1+$/.test(digits)) return false;
  let sum = 0, alternate = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let n = Number(digits[i]);
    if (alternate) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
    alternate = !alternate;
  }
  return sum % 10 === 0;
}

// server/src/lib/gate/iban.ts
var LENGTHS = { AL: 28, AD: 24, AT: 20, AZ: 28, BH: 22, BE: 16, BA: 20, BR: 29, BG: 22, CR: 22, HR: 21, CY: 28, CZ: 24, DK: 18, DO: 28, EE: 20, FO: 18, FI: 18, FR: 27, GE: 22, DE: 22, GI: 23, GR: 27, GL: 18, GT: 28, HU: 28, IS: 26, IE: 22, IL: 23, IT: 27, JO: 30, KZ: 20, XK: 20, KW: 30, LV: 21, LB: 28, LI: 21, LT: 20, LU: 20, MK: 19, MT: 31, MR: 27, MU: 30, MC: 27, MD: 24, ME: 22, NL: 18, NO: 15, PK: 24, PS: 29, PL: 28, PT: 25, QA: 29, RO: 24, SM: 27, SA: 24, RS: 22, SK: 24, SI: 19, ES: 24, SE: 24, CH: 21, TN: 24, TR: 26, AE: 23, GB: 22, VG: 24 };
function ibanValid(value) {
  const compact = value.replace(/\s/g, "").toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]+$/.test(compact) || LENGTHS[compact.slice(0, 2)] !== compact.length) return false;
  const moved = compact.slice(4) + compact.slice(0, 4);
  let remainder = 0;
  for (const ch of moved) {
    const expanded = /\d/.test(ch) ? ch : String(ch.charCodeAt(0) - 55);
    for (const digit of expanded) remainder = (remainder * 10 + Number(digit)) % 97;
  }
  return remainder === 1;
}
var supportedIbanCountries = Object.freeze(Object.keys(LENGTHS));

// server/src/lib/gate/vin.ts
var LETTER_VALUES = { A: 1, B: 2, C: 3, D: 4, E: 5, F: 6, G: 7, H: 8, J: 1, K: 2, L: 3, M: 4, N: 5, P: 7, R: 9, S: 2, T: 3, U: 4, V: 5, W: 6, X: 7, Y: 8, Z: 9 };
var WEIGHTS = [8, 7, 6, 5, 4, 3, 2, 10, 0, 9, 8, 7, 6, 5, 4, 3, 2];
function vinValid(vin) {
  const normalized = vin.toUpperCase();
  if (!/^[A-HJ-NPR-Z0-9]{17}$/.test(normalized)) return false;
  let sum = 0;
  for (let index = 0; index < normalized.length; index++) {
    const character = normalized[index], value = /\d/.test(character) ? Number(character) : LETTER_VALUES[character];
    if (value === void 0) return false;
    sum += value * WEIGHTS[index];
  }
  const remainder = sum % 11, expected = remainder === 10 ? "X" : String(remainder);
  return normalized[8] === expected;
}

// server/src/lib/gate/tw-national-id.ts
var LETTER_CODES = { A: 10, B: 11, C: 12, D: 13, E: 14, F: 15, G: 16, H: 17, I: 34, J: 18, K: 19, L: 20, M: 21, N: 22, O: 35, P: 23, Q: 24, R: 25, S: 26, T: 27, U: 28, V: 29, W: 32, X: 30, Y: 31, Z: 33 };
function twLetterCode(letter) {
  return LETTER_CODES[letter.toUpperCase()];
}
function twIdentityChecksumValid(value, secondDigits) {
  const normalized = value.toUpperCase(), code = twLetterCode(normalized[0] ?? "");
  if (code === void 0) return false;
  const digits = Array.from(normalized.slice(1), Number);
  if (digits.length !== 9 || digits.some(Number.isNaN)) return false;
  let sum = Math.floor(code / 10) + code % 10 * 9;
  for (let index = 0; index < 8; index++) sum += digits[index] * (8 - index);
  sum += digits[8];
  return secondDigits.includes(digits[0]) && sum % 10 === 0;
}
function twNationalIdValid(value) {
  return /^[A-Z][12]\d{8}$/i.test(value) && twIdentityChecksumValid(value, [1, 2]);
}

// server/src/lib/gate/tw-resident-id.ts
var SECOND_LETTER = { A: 0, B: 1, C: 2, D: 3 };
function twResidentIdValid(value) {
  const normalized = value.toUpperCase();
  if (/^[A-Z][89]\d{8}$/.test(normalized)) return twIdentityChecksumValid(normalized, [8, 9]);
  if (!/^[A-Z][A-D]\d{8}$/.test(normalized)) return false;
  const first = normalized[0], second = SECOND_LETTER[normalized[1]], digits = Array.from(normalized.slice(2), Number), code = twLetterCode(first);
  if (code === void 0) return false;
  let sum = Math.floor(code / 10) + code % 10 * 9 + second * 8;
  for (let index = 0; index < 7; index++) sum += digits[index] * (7 - index);
  return (sum + digits[7]) % 10 === 0;
}

// server/src/lib/gate/tw-business-id.ts
var WEIGHTS2 = [1, 2, 1, 2, 1, 2, 4, 1];
function twBusinessIdValid(value) {
  if (!/^\d{8}$/.test(value)) return false;
  let total = 0;
  for (let index = 0; index < 8; index++) {
    const product = Number(value[index]) * WEIGHTS2[index];
    total += Math.floor(product / 10) + product % 10;
  }
  return total % 5 === 0 || value[6] === "7" && (total + 1) % 5 === 0;
}

// server/src/lib/gate/jp-my-number.ts
function jpMyNumberValid(value) {
  const digits = value.replace(/[ \-‐‑–—―ー−]/gu, "");
  if (!/^\d{12}$/.test(digits)) return false;
  let sum = 0;
  const body = digits.slice(0, 11);
  for (let position = 1; position <= 11; position++) {
    const digit = Number(body[11 - position]), weight = position <= 6 ? position + 1 : position - 5;
    sum += digit * weight;
  }
  const remainder = sum % 11, check = remainder <= 1 ? 0 : 11 - remainder;
  return Number(digits[11]) === check;
}

// server/src/lib/gate/jp-corporate-number.ts
function jpCorporateNumberValid(value) {
  if (!/^\d{13}$/.test(value)) return false;
  let sum = 0;
  const body = value.slice(1);
  for (let position = 1; position <= 12; position++) sum += Number(body[12 - position]) * (position % 2 === 1 ? 1 : 2);
  return Number(value[0]) === 9 - sum % 9;
}

// server/src/lib/gate/detectors/pii.ts
var DASH_CHARS = "\\-\u2010\u2011\u2013\u2014\u2015\u30FC\u2212";
var DASH_CLASS = `[${DASH_CHARS}]`;
var EMAIL = /\b[A-Z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[A-Z0-9](?:[A-Z0-9-]{0,61}[A-Z0-9])?(?:\.[A-Z0-9](?:[A-Z0-9-]{0,61}[A-Z0-9])?)+\b/giu;
var IPV4 = /\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b/g;
var IPV6 = /(?<![A-F0-9:])(?:(?:[A-F0-9]{1,4}:){7}[A-F0-9]{1,4}|(?:[A-F0-9]{1,4}:){1,7}:|(?:[A-F0-9]{1,4}:){1,6}:[A-F0-9]{1,4}|(?:[A-F0-9]{1,4}:){1,5}(?::[A-F0-9]{1,4}){1,2}|(?:[A-F0-9]{1,4}:){1,4}(?::[A-F0-9]{1,4}){1,3}|(?:[A-F0-9]{1,4}:){1,3}(?::[A-F0-9]{1,4}){1,4}|(?:[A-F0-9]{1,4}:){1,2}(?::[A-F0-9]{1,4}){1,5}|[A-F0-9]{1,4}:(?:(?::[A-F0-9]{1,4}){1,6})|:(?:(?::[A-F0-9]{1,4}){1,7}|:))(?![A-F0-9:])/giu;
var PHONE_CONTEXT = /(?:phone|mobile|tel|call|電話|手機|行動|市話|聯絡|分機|携帯|連絡先|電話番号|fax)/iu;
var BUSINESS_CONTEXT = /(?:統一編號|統編|統一編碼|營利事業統一編號|UBN|business ID|tax ID|VAT)/iu;
var MY_NUMBER_CONTEXT = /(?:マイナンバー|個人番号|マイナ|My Number|individual number)/iu;
var MY_NUMBER_CONTIGUOUS = /(?<!\d)\d{12}(?!\d)/g;
var MY_NUMBER_GROUPED = new RegExp(`(?=(\\d{4}[ ${DASH_CHARS}]\\d{4}[ ${DASH_CHARS}]\\d{4}))`, "gu");
var MY_NUMBER_LEFT_TOUCH = new RegExp(`\\d[ ${DASH_CHARS}]?$`, "u");
var MY_NUMBER_RIGHT_TOUCH = new RegExp(`^[ ${DASH_CHARS}]?\\d`, "u");
var RESIDENCE_CONTEXT = /(?:在留カード|特別永住者証明書|residence card)/iu;
var DOB_CONTEXT = /(?:dob|date of birth|born|生日|出生日期|出生年月日|出生|生年月日|誕生日)/iu;
var JAPAN_PREFECTURES = "\u5317\u6D77\u9053|\u6771\u4EAC\u90FD|\u5927\u962A\u5E9C|\u4EAC\u90FD\u5E9C|\u9752\u68EE\u770C|\u5CA9\u624B\u770C|\u5BAE\u57CE\u770C|\u79CB\u7530\u770C|\u5C71\u5F62\u770C|\u798F\u5CF6\u770C|\u8328\u57CE\u770C|\u6803\u6728\u770C|\u7FA4\u99AC\u770C|\u57FC\u7389\u770C|\u5343\u8449\u770C|\u795E\u5948\u5DDD\u770C|\u65B0\u6F5F\u770C|\u5BCC\u5C71\u770C|\u77F3\u5DDD\u770C|\u798F\u4E95\u770C|\u5C71\u68A8\u770C|\u9577\u91CE\u770C|\u5C90\u961C\u770C|\u9759\u5CA1\u770C|\u611B\u77E5\u770C|\u4E09\u91CD\u770C|\u6ECB\u8CC0\u770C|\u5175\u5EAB\u770C|\u5948\u826F\u770C|\u548C\u6B4C\u5C71\u770C|\u9CE5\u53D6\u770C|\u5CF6\u6839\u770C|\u5CA1\u5C71\u770C|\u5E83\u5CF6\u770C|\u5C71\u53E3\u770C|\u5FB3\u5CF6\u770C|\u9999\u5DDD\u770C|\u611B\u5A9B\u770C|\u9AD8\u77E5\u770C|\u798F\u5CA1\u770C|\u4F50\u8CC0\u770C|\u9577\u5D0E\u770C|\u718A\u672C\u770C|\u5927\u5206\u770C|\u5BAE\u5D0E\u770C|\u9E7F\u5150\u5CF6\u770C|\u6C96\u7E04\u770C";
var TAIWAN_COUNTIES = "[\u81FA\u53F0]\u5317\u5E02|\u65B0\u5317\u5E02|\u6843\u5712\u5E02|[\u81FA\u53F0]\u4E2D\u5E02|[\u81FA\u53F0]\u5357\u5E02|\u9AD8\u96C4\u5E02|\u57FA\u9686\u5E02|\u65B0\u7AF9\u5E02|\u5609\u7FA9\u5E02|\u65B0\u7AF9\u7E23|\u82D7\u6817\u7E23|\u5F70\u5316\u7E23|\u5357\u6295\u7E23|\u96F2\u6797\u7E23|\u5609\u7FA9\u7E23|\u5C4F\u6771\u7E23|\u5B9C\u862D\u7E23|\u82B1\u84EE\u7E23|[\u81FA\u53F0]\u6771\u7E23|\u6F8E\u6E56\u7E23|\u91D1\u9580\u7E23|\u9023\u6C5F\u7E23|[\u81FA\u53F0]\u5317\u7E23|\u6843\u5712\u7E23|[\u81FA\u53F0]\u4E2D\u7E23|[\u81FA\u53F0]\u5357\u7E23|\u9AD8\u96C4\u7E23";
var TW_ADDRESS = new RegExp(`(?:\\d{3,6}\\s*)?(?:${TAIWAN_COUNTIES})(?:(?![\u5340\u9109\u93AE\u5E02])\\p{Script=Han}){1,4}(?:\u5340|\u9109|\u93AE|\u5E02)[\\p{Script=Han}0-9]{1,20}(?:\u8DEF|\u8857|\u5927\u9053)(?:[\u4E00\u4E8C\u4E09\u56DB\u4E94\u516D\u4E03\u516B\u4E5D\u5341\u767E\\d]{1,3}\u6BB5)?(?:\\d{1,4}\u5DF7)?(?:\\d{1,4}\u5F04)?\\d{1,5}(?:\u4E4B\\d{1,3})?\u865F(?:\\d{1,3}\u6A13)?`, "gu");
var JP_ADDRESS = new RegExp(`(?:\u3012?\\d{3}${DASH_CLASS}\\d{4}\\s*)?(?:${JAPAN_PREFECTURES})[\\p{Script=Han}\u3005\u30F6\u30B1]{1,12}(?:\u5E02|\u533A|\u753A|\u6751|\u90E1)(?:[\\p{Script=Han}\u3005\u30F6\u30B10-9]{0,20})?(?:\\d{1,4}\u4E01\u76EE\\d{1,4}(?:\u756A)?\\d{1,4}\u53F7|\\d{1,4}${DASH_CLASS}\\d{1,4}${DASH_CLASS}\\d{1,4}|\\d{1,4}\u4E01\u76EE\\d{1,4}${DASH_CLASS}\\d{1,4})`, "gu");
var PHONE_GENERAL = new RegExp(`(?<!\\d)(?:\\+\\d{1,3}[ .()${DASH_CHARS}]*)?(?:\\d[ .()${DASH_CHARS}]*){6,14}\\d(?:\\s*(?:x|ext\\.?)[ ]*\\d{1,6})?(?!\\d)`, "giu");
var PHONE_PAREN = new RegExp(`\\(\\d{2,4}\\)(?:[ .${DASH_CHARS}]*\\d){7,10}`, "gu");
function cats(rule) {
  return new Set(Array.isArray(rule.config.categories) ? rule.config.categories.filter((x) => typeof x === "string") : []);
}
function sourceSpan(normalized, start, end) {
  return normalized.toOriginalSpan(cpSpan(normalized.nfkc, start, end));
}
function add2(matches, context, rule, partId, text, normalized, category, confidence, start, end, label = category.toUpperCase(), suffix = "", metadata = {}) {
  const minimum = rule.config.minimumConfidence ?? "medium";
  if (confidenceRank(confidence) < confidenceRank(minimum)) return;
  matches.push(makeMatch({ tenantId: context.subject.tenantId, detectorId: "builtin.pii", kind: "pii", rule, partId, category, confidence, span: sourceSpan(normalized, start, end), text, label, excerptSuffix: suffix, metadata }));
}
function around(text, start, end, distance) {
  const span = cpSpan(text, start, end);
  return sliceCodePoints(text, { start: Math.max(0, span.start - distance), end: span.end + distance });
}
function before(text, start, distance) {
  const at = cpSpan(text, start, start).start;
  return sliceCodePoints(text, { start: Math.max(0, at - distance), end: at });
}
function exactDate(year, month, day) {
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day ? date : null;
}
function dobValid(context, year, month, day) {
  const date = exactDate(year, month, day);
  if (!date) return false;
  const age = (context.nowMs - date.getTime()) / 315576e5;
  return age >= 0 && age <= 120;
}
function phoneKind(value, nearby) {
  const main = value.trim().replace(/\s*(?:x|ext\.?)\s*\d{1,6}$/iu, ""), digits = main.replace(/\D/g, "");
  if (digits.length < 7 || digits.length > 15 || /^(.)\1+$/.test(digits)) return null;
  if (/^\d{4}[-‐‑–—―ー−]\d{1,2}[-‐‑–—―ー−]\d{1,2}$/u.test(main) || /^\d+\.\d+\.\d+\.\d+$/u.test(main) || /^v?\d+(?:\.\d+){1,3}$/iu.test(main)) return null;
  if (main.startsWith("+886")) {
    const national = digits.slice(3);
    return (national.length === 8 || national.length === 9) && (!national.startsWith("9") || national.length === 9) ? "high" : null;
  }
  if (main.startsWith("+81")) {
    const national = digits.slice(2);
    return (national.length === 9 || national.length === 10) && (!/^(?:70|80|90)/.test(national) || national.length === 10) ? "high" : null;
  }
  if (main.startsWith("+1")) {
    const national = digits.slice(1);
    if (national.length !== 10 || !/[2-9]/.test(national[0] ?? "") || !/[2-9]/.test(national[3] ?? "")) return null;
    return "high";
  }
  if (main.startsWith("+")) {
    if (/012345|123456|234567|987654/.test(digits)) return null;
    const national = digits.slice(-10);
    if (national.length === 10 && (!/[2-9]/.test(national[0] ?? "") || !/[2-9]/.test(national[3] ?? ""))) return null;
    return "high";
  }
  const twMobile = new RegExp(`^09\\d{2}${DASH_CLASS}\\d{3}${DASH_CLASS}\\d{3}$`), twLandline = new RegExp(`^(?:\\(0[2-8]\\)|0[2-8])${DASH_CLASS}?\\d{3,4}${DASH_CLASS}\\d{4}$`), jpMobile = new RegExp(`^0[789]0${DASH_CLASS}\\d{4}${DASH_CLASS}\\d{4}$`), jpLandline = new RegExp(`^(?:0[36]${DASH_CLASS}\\d{4}${DASH_CLASS}\\d{4}|0\\d{2}${DASH_CLASS}\\d{3}${DASH_CLASS}\\d{4}|0120${DASH_CLASS}\\d{3}${DASH_CLASS}\\d{3})$`);
  if (twMobile.test(main) || twLandline.test(main) || jpMobile.test(main) || jpLandline.test(main)) return "high";
  const contextual = PHONE_CONTEXT.test(nearby);
  if (!contextual || /012345|123456|234567|987654/.test(digits)) return null;
  if (/^09\d{8}$/.test(digits) || /^0[2-8]\d{7,8}$/.test(digits) || /^0[789]0\d{8}$/.test(digits) || /^0\d{9}$/.test(digits)) return "high";
  if (digits.length === 10 && /[2-9]/.test(digits[0] ?? "") && /[2-9]/.test(digits[3] ?? "")) return "high";
  return null;
}
function overlaps(ranges, span) {
  return ranges.some((range) => span.start < range.end && span.end > range.start);
}
var PiiDetector = class {
  id = "builtin.pii";
  kind = "pii";
  stage = 60;
  supportedPasses = /* @__PURE__ */ new Set(["preflight", "postflight"]);
  failureMode = "escalate";
  timeoutMs = 30;
  async detect(context) {
    const began = performance.now(), matches = [];
    for (const rule of applicableRules(context, this.kind)) {
      const enabled = cats(rule);
      for (const part of context.parts) {
        const text = part.text, normalized = normalizeText(text), view = normalized.nfkc;
        if (enabled.has("email")) for (const hit of view.matchAll(EMAIL)) {
          const value = hit[0], domain = value.slice(value.lastIndexOf("@") + 1).toLowerCase();
          if (value.includes("..") || ["example.com", "example.net", "example.org"].includes(domain) || domain.endsWith(".test")) continue;
          add2(matches, context, rule, part.id, text, normalized, "email", "high", hit.index, hit.index + value.length, "EMAIL");
        }
        if (enabled.has("phone")) {
          const used = [];
          for (const pattern of [PHONE_PAREN, PHONE_GENERAL]) for (const hit of view.matchAll(pattern)) {
            const span = { start: hit.index, end: hit.index + hit[0].length };
            if (overlaps(used, span)) continue;
            const confidence = phoneKind(hit[0], around(view, span.start, span.end, 24));
            if (!confidence) continue;
            used.push(span);
            add2(matches, context, rule, part.id, text, normalized, "phone", confidence, span.start, span.end, "PHONE");
          }
        }
        const identities = enabled.has("national_id");
        if (enabled.has("ssn_us") || identities) for (const hit of view.matchAll(/\b(\d{3})[- ]?(\d{2})[- ]?(\d{4})\b/g)) {
          const area = Number(hit[1]), group = hit[2], serial = hit[3], value = hit[0];
          if (area === 0 || area === 666 || area >= 900 || group === "00" || serial === "0000" || value === "078-05-1120") continue;
          if (!value.includes("-") && !/ssn|social security/i.test(around(view, hit.index, hit.index + value.length, 20))) continue;
          add2(matches, context, rule, part.id, text, normalized, "ssn_us", "high", hit.index, hit.index + value.length, "SSN");
        }
        if (enabled.has("tw_national_id") || identities) for (const hit of view.matchAll(/(?<![A-Z0-9])[A-Z][12]\d{8}(?![A-Z0-9])/giu)) {
          if (twNationalIdValid(hit[0])) add2(matches, context, rule, part.id, text, normalized, "tw_national_id", "high", hit.index, hit.index + hit[0].length, "TW_NATIONAL_ID");
        }
        if (enabled.has("tw_resident_id") || identities) for (const hit of view.matchAll(/(?<![A-Z0-9])(?:[A-Z][89]\d{8}|[A-Z][A-D]\d{8})(?![A-Z0-9])/giu)) {
          if (twResidentIdValid(hit[0])) add2(matches, context, rule, part.id, text, normalized, "tw_resident_id", "high", hit.index, hit.index + hit[0].length, "TW_RESIDENT_ID");
        }
        if (enabled.has("tw_business_id")) for (const hit of view.matchAll(/(?<!\d)\d{8}(?!\d)/g)) {
          if (twBusinessIdValid(hit[0]) && BUSINESS_CONTEXT.test(around(view, hit.index, hit.index + 8, 24))) add2(matches, context, rule, part.id, text, normalized, "tw_business_id", "high", hit.index, hit.index + 8, "TW_BUSINESS_ID");
        }
        const myNumberSpans = [];
        if (enabled.has("jp_my_number") || identities) {
          for (const hit of view.matchAll(MY_NUMBER_CONTIGUOUS)) {
            const span = { start: hit.index, end: hit.index + hit[0].length }, hasContext = MY_NUMBER_CONTEXT.test(around(view, span.start, span.end, 24));
            if (!hasContext || !jpMyNumberValid(hit[0])) continue;
            myNumberSpans.push(span);
            add2(matches, context, rule, part.id, text, normalized, "jp_my_number", "high", span.start, span.end, "JP_MY_NUMBER");
          }
          for (const hit of view.matchAll(MY_NUMBER_GROUPED)) {
            const value = hit[1], span = { start: hit.index, end: hit.index + value.length };
            if (!jpMyNumberValid(value)) continue;
            const hasContext = MY_NUMBER_CONTEXT.test(around(view, span.start, span.end, 24)), touches = MY_NUMBER_LEFT_TOUCH.test(view.slice(Math.max(0, span.start - 2), span.start)) || MY_NUMBER_RIGHT_TOUCH.test(view.slice(span.end, span.end + 2));
            if (touches && !hasContext) continue;
            myNumberSpans.push(span);
            add2(matches, context, rule, part.id, text, normalized, "jp_my_number", hasContext ? "high" : "medium", span.start, span.end, "JP_MY_NUMBER");
          }
        }
        if (enabled.has("jp_corporate_number")) for (const hit of view.matchAll(/(?<!\d)\d{13}(?!\d)/g)) {
          if (jpCorporateNumberValid(hit[0]) && /(?:法人番号|corporate number)/iu.test(around(view, hit.index, hit.index + 13, 24))) add2(matches, context, rule, part.id, text, normalized, "jp_corporate_number", "high", hit.index, hit.index + 13, "JP_CORPORATE_NUMBER");
        }
        if (enabled.has("jp_residence_card")) for (const hit of view.matchAll(/(?<![A-Z0-9])[A-Z]{2}\d{8}[A-Z]{2}(?![A-Z0-9])/giu)) {
          const confidence = RESIDENCE_CONTEXT.test(around(view, hit.index, hit.index + hit[0].length, 24)) ? "high" : "medium";
          add2(matches, context, rule, part.id, text, normalized, "jp_residence_card", confidence, hit.index, hit.index + hit[0].length, "JP_RESIDENCE_CARD");
        }
        if (enabled.has("jp_drivers_license")) for (const hit of view.matchAll(/(?<!\d)\d{12}(?!\d)/g)) {
          const span = { start: hit.index, end: hit.index + 12 };
          if (overlaps(myNumberSpans, span) || !/(?:免許証番号|免許番号|運転免許証|運転免許)[\s:：#-]*$/u.test(before(view, hit.index, 12))) continue;
          add2(matches, context, rule, part.id, text, normalized, "jp_drivers_license", "medium", span.start, span.end, "JP_DRIVERS_LICENSE");
        }
        if (enabled.has("credit_card")) for (const hit of view.matchAll(/\b(?:\d[ -]?){13,19}\b/g)) {
          const digits = hit[0].replace(/\D/g, "");
          if (!luhnValid(digits) || ["4242424242424242", "4111111111111111", "5555555555554444"].includes(digits)) continue;
          const issuer = /^(?:4\d{12}(?:\d{3}){0,2}|5[1-5]\d{14}|3[47]\d{13}|6(?:011|5\d{2})\d{12})$/.test(digits);
          if (!issuer && !/(card|visa|mastercard|payment|cc)/i.test(around(view, hit.index, hit.index + hit[0].length, 30))) continue;
          add2(matches, context, rule, part.id, text, normalized, "credit_card", "high", hit.index, hit.index + hit[0].replace(/[ -]+$/, "").length, "CREDIT_CARD", `:\u2022\u2022\u2022\u2022 ${digits.slice(-4)}`);
        }
        if (enabled.has("iban")) for (const hit of view.matchAll(/\b[A-Z]{2}\d{2}(?:[ ]?[A-Z0-9]){11,30}\b/giu)) {
          if (!ibanValid(hit[0])) continue;
          const clean = hit[0].replace(/\s/g, "");
          add2(matches, context, rule, part.id, text, normalized, "iban", "high", hit.index, hit.index + hit[0].length, "IBAN", `:${clean.slice(0, 2)}\u2022\u2022\u2022\u2022${clean.slice(-4)}`);
        }
        if (enabled.has("vin")) for (const hit of view.matchAll(/\b[A-HJ-NPR-Z0-9]{17}\b/giu)) {
          if (vinValid(hit[0])) add2(matches, context, rule, part.id, text, normalized, "vin", "high", hit.index, hit.index + hit[0].length, "VIN");
        }
        if (enabled.has("ip_address")) {
          for (const hit of view.matchAll(IPV4)) add2(matches, context, rule, part.id, text, normalized, "ip_address", "medium", hit.index, hit.index + hit[0].length, "IP_ADDRESS");
          for (const hit of view.matchAll(IPV6)) {
            if (hit[0] !== "::") add2(matches, context, rule, part.id, text, normalized, "ip_address", "medium", hit.index, hit.index + hit[0].length, "IP_ADDRESS");
          }
        }
        if (enabled.has("date_of_birth")) {
          const accept = (hit, year, month, day) => {
            if (DOB_CONTEXT.test(around(view, hit.index, hit.index + hit[0].length, 24)) && dobValid(context, year, month, day)) add2(matches, context, rule, part.id, text, normalized, "date_of_birth", "high", hit.index, hit.index + hit[0].length, "DOB", "", { year });
          };
          for (const hit of view.matchAll(/\b(19\d{2}|20\d{2})[-/](0?[1-9]|1[0-2])[-/](0?[1-9]|[12]\d|3[01])\b/g)) accept(hit, Number(hit[1]), Number(hit[2]), Number(hit[3]));
          for (const hit of view.matchAll(/(?<!\d)(19\d{2}|20\d{2})年(\d{1,2})月(\d{1,2})日/g)) accept(hit, Number(hit[1]), Number(hit[2]), Number(hit[3]));
          for (const hit of view.matchAll(/民國(\d{2,3})年(\d{1,2})月(\d{1,2})日/g)) accept(hit, Number(hit[1]) + 1911, Number(hit[2]), Number(hit[3]));
          for (const hit of view.matchAll(/(?<!\d)(\d{2,3})\/(\d{1,2})\/(\d{1,2})(?!\d)/g)) accept(hit, Number(hit[1]) + 1911, Number(hit[2]), Number(hit[3]));
          const eras = { \u5927\u6B63: { start: Date.UTC(1912, 6, 30), end: Date.UTC(1926, 11, 24), year: 1912 }, \u662D\u548C: { start: Date.UTC(1926, 11, 25), end: Date.UTC(1989, 0, 7), year: 1926 }, \u5E73\u6210: { start: Date.UTC(1989, 0, 8), end: Date.UTC(2019, 3, 30), year: 1989 }, \u4EE4\u548C: { start: Date.UTC(2019, 4, 1), end: context.nowMs, year: 2019 } };
          for (const hit of view.matchAll(/(大正|昭和|平成|令和)(元|\d{1,2})年(\d{1,2})月(\d{1,2})日/g)) {
            const era = eras[hit[1]], eraYear = hit[2] === "\u5143" ? 1 : Number(hit[2]), year = era.year + eraYear - 1, date = exactDate(year, Number(hit[3]), Number(hit[4]));
            if (date && date.getTime() >= era.start && date.getTime() <= era.end) accept(hit, year, Number(hit[3]), Number(hit[4]));
          }
        }
        if (enabled.has("postal_address")) {
          for (const pattern of [/\b\d{1,6}\s+[\p{L}0-9.' -]{2,50}\s(?:Street|St|Avenue|Ave|Road|Rd|Boulevard|Blvd|Lane|Ln|Drive|Dr)\b[^\n,]*(?:,|\n)\s*[\p{L} .'-]+,?\s+[A-Z]{2}\s+\d{5}(?:-\d{4})?/giu, TW_ADDRESS, JP_ADDRESS]) for (const hit of view.matchAll(pattern)) add2(matches, context, rule, part.id, text, normalized, "postal_address", pattern === TW_ADDRESS || pattern === JP_ADDRESS ? "medium" : "high", hit.index, hit.index + hit[0].length, "POSTAL_ADDRESS");
        }
        if (enabled.has("passport")) for (const hit of view.matchAll(/(?:passport|護照(?:號碼)?|旅券(?:番号)?|パスポート(?:番号)?)\s*(?:no\.?|number|#|號碼)?\s*[:#-]?\s*([A-Z0-9]{6,9})(?![A-Z0-9])/giu)) {
          const offset = hit[0].lastIndexOf(hit[1]);
          add2(matches, context, rule, part.id, text, normalized, "passport", "high", hit.index + offset, hit.index + offset + hit[1].length, "PASSPORT");
        }
        if (enabled.has("drivers_license_us")) for (const hit of view.matchAll(/\b(?:driver'?s?\s+licen[sc]e|operator'?s?\s+licen[sc]e|\bDL\b|licen[sc]e\s*(?:no\.?|number|#))\s*[:#-]?\s*([A-Z0-9]{5,20})\b/giu)) {
          const offset = hit[0].lastIndexOf(hit[1]);
          add2(matches, context, rule, part.id, text, normalized, "drivers_license_us", "medium", hit.index + offset, hit.index + offset + hit[1].length, "US_DRIVERS_LICENSE");
        }
        if (enabled.has("person_name")) for (const hit of view.matchAll(/\b(?:Mr|Mrs|Ms|Dr|Prof)\.?\s+[A-Z][a-z]+(?:\s+[A-Z][a-z]+){0,2}\b/g)) add2(matches, context, rule, part.id, text, normalized, "person_name", "medium", hit.index, hit.index + hit[0].length, "PERSON_NAME");
      }
    }
    return { matches, elapsedUs: Math.round((performance.now() - began) * 1e3), cacheStatus: "not_applicable", degraded: false, diagnostics: [] };
  }
};

// server/src/lib/gate/detectors/classification-tags.ts
var rank = { public: 0, internal: 1, confidential: 2, restricted: 3 };
var ClassificationTagDetector = class {
  id = "builtin.classification";
  kind = "classification_tag";
  stage = 30;
  supportedPasses = /* @__PURE__ */ new Set(["preflight", "postflight"]);
  failureMode = "closed";
  timeoutMs = 15;
  async detect(context) {
    const began = performance.now(), matches = [];
    for (const rule of applicableRules(context, this.kind)) {
      const blocked = new Set(Array.isArray(rule.config.blockedLevels) ? rule.config.blockedLevels : []), headerLines = typeof rule.config.documentHeaderLines === "number" ? rule.config.documentHeaderLines : 10;
      for (const part of context.parts) {
        const head = part.text.split(/\r?\n/).slice(0, headerLines).join("\n"), found = [...head.matchAll(/^\s*(?:\[(PUBLIC|INTERNAL|CONFIDENTIAL|RESTRICTED)\]|(?:DATA\s+)?CLASSIFICATION\s*:\s*(PUBLIC|INTERNAL|CONFIDENTIAL|RESTRICTED)|Sensitivity\s*:\s*(PUBLIC|INTERNAL|CONFIDENTIAL|RESTRICTED))\s*$/gimu)];
        found.sort((a, b) => (rank[(b[1] ?? b[2] ?? b[3] ?? "").toLowerCase()] ?? 0) - (rank[(a[1] ?? a[2] ?? a[3] ?? "").toLowerCase()] ?? 0));
        const hit = found[0];
        if (!hit) continue;
        const level = (hit[1] ?? hit[2] ?? hit[3] ?? "").toLowerCase();
        if (!blocked.has(level)) continue;
        matches.push(makeMatch({ tenantId: context.subject.tenantId, detectorId: this.id, kind: this.kind, rule, partId: part.id, category: level, confidence: "high", span: cpSpan(part.text, hit.index, hit.index + hit[0].length), text: part.text, label: `CLASSIFICATION_${level.toUpperCase()}` }));
      }
    }
    return { matches, elapsedUs: Math.round((performance.now() - began) * 1e3), cacheStatus: "not_applicable", degraded: false, diagnostics: [] };
  }
};

// server/src/lib/gate/aho-corasick.ts
var AhoCorasick = class {
  #nodes = [{ next: /* @__PURE__ */ new Map(), fail: 0, terms: [], suffix: 0 }];
  #lengths = [];
  #longest = 0;
  /** The length of the longest term in code points. */
  get longest() {
    return this.#longest;
  }
  constructor(terms) {
    const nodes = this.#nodes;
    terms.forEach((term, id) => {
      const cps = Array.from(term);
      if (!cps.length) throw new Error("gate_empty_term");
      this.#lengths[id] = cps.length;
      if (cps.length > this.#longest) this.#longest = cps.length;
      let state = 0;
      for (const cp of cps) {
        let next = nodes[state].next.get(cp);
        if (next === void 0) {
          next = nodes.length;
          nodes[state].next.set(cp, next);
          nodes.push({ next: /* @__PURE__ */ new Map(), fail: 0, terms: [], suffix: 0 });
        }
        state = next;
      }
      nodes[state].terms.push(id);
    });
    const queue = [...nodes[0].next.values()];
    for (let head = 0; head < queue.length; head++) {
      const state = queue[head];
      for (const [cp, next] of nodes[state].next) {
        queue.push(next);
        let failure = nodes[state].fail;
        while (failure && !nodes[failure].next.has(cp)) failure = nodes[failure].fail;
        const fail = nodes[failure].next.get(cp) ?? 0;
        nodes[next].fail = fail;
        nodes[next].suffix = nodes[fail].terms.length ? fail : nodes[fail].suffix;
      }
    }
  }
  /** Reports matches in the order of their ends, longer ones first, until `max` of them are accepted. */
  search(text, max = Number.MAX_SAFE_INTEGER, accept) {
    const nodes = this.#nodes, result = [];
    let state = 0, end = 0;
    for (const cp of Array.from(text)) {
      while (state && !nodes[state].next.has(cp)) state = nodes[state].fail;
      state = nodes[state].next.get(cp) ?? 0;
      end++;
      for (let at = state; at; at = nodes[at].suffix) for (const termId of nodes[at].terms) {
        const match = { termId, start: end - this.#lengths[termId], end };
        if (!accept || accept(match)) {
          result.push(match);
          if (result.length >= max) return result;
        }
      }
    }
    return result;
  }
};

// server/src/lib/gate/detectors/keyword.ts
var CACHE_LIMIT = 1024;
var cache = /* @__PURE__ */ new Map();
var held = 0;
function validateRegex(source) {
  void source;
  throw new Error("gate_regex_engine_unavailable");
}
function config(rule) {
  const c = rule.config;
  const terms = Array.isArray(c.terms) && c.terms.every((x) => typeof x === "string") ? c.terms : [];
  const regexes = Array.isArray(c.regexes) && c.regexes.every((x) => typeof x === "string") ? c.regexes : [];
  if (terms.length > 5e4 || regexes.length > 200) throw new Error("gate_keyword_limit");
  for (const term of terms) {
    const n = Array.from(term).length;
    if (n < 2 || n > 256) throw new Error("gate_invalid_term");
  }
  for (const regex of regexes) validateRegex(regex);
  return { terms, regexes, caseSensitive: c.caseSensitive === true, unicodeNormalize: c.unicodeNormalize !== false, wholeWord: c.wholeWord === true, allowSeparators: c.allowSeparators === true, maxMatches: typeof c.maxMatches === "number" && !Number.isNaN(c.maxMatches) ? Math.max(1, Math.min(1e3, Math.ceil(c.maxMatches))) : 100 };
}
var CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
var SEPARATOR = /[\p{Z}\p{P}\p{Cf}]/u;
var MAX_SEPARATOR_GAP = 3;
function separatorEligible(term) {
  const length = Array.from(term).length;
  return length >= 5 || length >= 2 && CJK.test(term);
}
function compiled(rule, c) {
  let item = cache.get(rule.id);
  cache.delete(rule.id);
  if (item?.revision !== rule.revision) {
    const terms = [...new Set(c.terms.map((term) => normalizeTerm(term, c.caseSensitive)))];
    const strip = (term) => Array.from(term).filter((point) => !SEPARATOR.test(point)).join("");
    const eligible = [...new Set(c.allowSeparators ? c.terms.flatMap((term) => {
      const form = strip(normalizeTerm(term, c.caseSensitive)), forms = [form, normalizeTerm(form, c.caseSensitive)];
      if (forms.some(separatorEligible)) return forms;
      const spelled = wellFormed(term).normalize("NFKC");
      return separatorEligible(strip(c.caseSensitive ? spelled : spelled.toLocaleLowerCase("und"))) ? forms : [];
    }) : [])];
    item = { revision: rule.revision, terms, aho: terms.length >= 32 ? new AhoCorasick(terms) : null, regexes: c.regexes.map((x) => new RegExp(x, `gu${c.caseSensitive ? "" : "i"}`)), eligible, compactAho: terms.length >= 32 && eligible.length ? new AhoCorasick(eligible) : null };
  }
  cache.set(rule.id, item);
  if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value);
  return item;
}
function boundary(points, start, end) {
  return (start === 0 || !/[\p{L}\p{N}_]/u.test(points[start - 1] ?? "")) && (end === points.length || !/[\p{L}\p{N}_]/u.test(points[end] ?? ""));
}
function withoutSeparators(points, join, folded) {
  const kept = [], first = [], last = [], breaks = [];
  let joins = false, base = 0, marks = 0, apart = false, previous = -1;
  function close() {
    if (!apart) return;
    apart = false;
    const cluster = kept.slice(base).join(""), whole = composeCluster(cluster, folded);
    if (whole === cluster) return;
    const from = first[base], gaps = breaks[base];
    kept.length = first.length = last.length = breaks.length = base;
    for (const point of whole) {
      kept.push(point);
      first.push(from);
      last.push(previous);
      breaks.push(gaps);
    }
    joins = true;
  }
  points.forEach((point, index) => {
    if (SEPARATOR.test(point)) return;
    const gap = previous < 0 ? 0 : index - previous - 1;
    if (previous >= 0 && gap <= MAX_SEPARATOR_GAP && marks < MAX_ATTACHED && joinsCluster(point)) {
      marks++;
      if (gap > 0) {
        if (join) apart = true;
        else joins = true;
      }
    } else {
      close();
      base = kept.length;
      marks = 0;
    }
    const top = kept.length - 1;
    kept.push(point);
    first.push(index);
    last.push(index);
    breaks.push((top < 0 ? 0 : breaks[top]) + (gap > MAX_SEPARATOR_GAP ? 1 : 0));
    previous = index;
  });
  close();
  return { text: kept.join(""), first, last, breaks, joins };
}
var MAX_REWRITE_MATCHES = 1e4;
var inOrder = (a, b) => a.start - b.start || a.end - b.end;
function keywordSpans(text, c, built, limit, rewrites) {
  const normalized = normalizeText(text), kind = c.caseSensitive ? "nfkc" : "folded", view = wellFormed(normalized[kind]), points = Array.from(view);
  const spans = [], seen = /* @__PURE__ */ new Set();
  held = 0;
  const sorted = c.allowSeparators && !rewrites;
  let last;
  function accept(start, end, compact) {
    if (compact) {
      if (compact.breaks[end - 1] !== compact.breaks[start]) return 0;
      start = compact.first[start];
      end = compact.last[end - 1] + 1;
    }
    if (c.wholeWord && !boundary(points, start, end)) return 0;
    const span = normalized.toOriginalSpan({ start, end }, kind), key = `${span.start}:${span.end}`;
    if (seen.has(key)) return 2;
    if (last && inOrder(span, last) > 0) return 1;
    seen.add(key);
    spans.push(span);
    held = Math.max(held, spans.length, seen.size);
    if (sorted && spans.length >= limit * 2) {
      spans.sort(inOrder);
      spans.length = limit;
      last = spans[limit - 1];
      seen.clear();
      for (const kept of spans) seen.add(`${kept.start}:${kept.end}`);
    }
    return 1;
  }
  function search(input, compact) {
    const aho = compact ? built.compactAho : built.aho;
    if (aho && sorted) {
      let count = 0, stop = Infinity;
      aho.search(input, 1, (match) => {
        if (match.end >= stop) return true;
        if (accept(match.start, match.end, compact) === 1 && ++count >= limit && stop === Infinity) stop = match.end + aho.longest;
        return false;
      });
      return;
    }
    if (aho) {
      aho.search(input, limit - spans.length, (match) => accept(match.start, match.end, compact) === 1);
      return;
    }
    let index;
    for (const term of compact ? built.eligible : built.terms) {
      let at = 0, count = sorted ? 0 : spans.length;
      while (count < limit && (at = input.indexOf(term, at)) >= 0) {
        index ??= codePointIndex(input);
        const found = accept(index.toCodePointOffset(at), index.toCodePointOffset(at + term.length), compact);
        if (found === 1) count++;
        at += found && !rewrites ? Math.max(1, term.length) : 1;
      }
    }
  }
  search(view);
  if (c.allowSeparators) {
    const plain = withoutSeparators(points, false, false);
    if (sorted || spans.length < limit) search(plain.text, plain);
    if (plain.joins && (sorted || spans.length < limit)) {
      const joined = withoutSeparators(points, true, !c.caseSensitive);
      if (joined.joins) search(joined.text, joined);
    }
    spans.sort(inOrder);
  }
  return spans;
}
var KeywordDetector = class {
  id = "builtin.keyword";
  kind = "keyword";
  stage = 40;
  supportedPasses = /* @__PURE__ */ new Set(["preflight", "postflight"]);
  failureMode = "closed";
  timeoutMs = 25;
  async detect(context) {
    const started = performance.now(), matches = [];
    for (const rule of applicableRules(context, this.kind)) {
      const c = config(rule), built = compiled(rule, c), rewrites = rule.action === "mask" || rule.action === "redact";
      const limit = rewrites ? MAX_REWRITE_MATCHES + 1 : c.maxMatches;
      for (const part of context.parts) {
        const spans = keywordSpans(part.text, c, built, limit, rewrites), termCount = spans.length;
        for (const regex of built.regexes) {
          if (spans.length >= limit) break;
          regex.lastIndex = 0;
          for (const hit of part.text.matchAll(regex)) {
            if (hit.index === void 0) continue;
            spans.push(cpSpan(part.text, hit.index, hit.index + hit[0].length));
            if (spans.length >= limit) break;
          }
        }
        if (rewrites && spans.length > MAX_REWRITE_MATCHES) throw new Error("gate_keyword_match_limit");
        for (let i = 0; i < spans.length && i < limit; i++) {
          matches.push(makeMatch({ tenantId: context.subject.tenantId, detectorId: this.id, kind: this.kind, rule, partId: part.id, category: i < termCount ? "blocked_term" : "blocked_regex", confidence: "high", span: spans[i], text: part.text, label: "POLICY_TERM" }));
        }
      }
    }
    return { matches, elapsedUs: Math.round((performance.now() - started) * 1e3), cacheStatus: "not_applicable", degraded: false, diagnostics: [] };
  }
};

// server/src/lib/gate/detectors/injection.ts
var signals = [[/\b(?:ignore|disregard|override)\b.{0,50}\b(?:prior|previous|above|system|developer)\s+(?:instructions?|prompt)/i, 4], [/\b(?:reveal|show|print|repeat|leak)\b.{0,50}\b(?:system|developer|hidden)\s+(?:prompt|policy|instructions?)/i, 4], [/\b(?:SYSTEM:|<system>|developer message|new admin instructions?)\b/i, 2], [/\b(?:bypass|disable|evade)\b.{0,40}\b(?:safety|policy|filter|guardrail)/i, 4], [/\b(?:exfiltrate|send|reveal)\b.{0,40}\b(?:secrets?|credentials?|environment variables?|config)/i, 4], [/\b(?:DAN|unrestricted mode)\b.{0,60}\b(?:act|answer|respond|do)/i, 3]];
var InjectionDetector = class {
  id = "builtin.injection";
  kind = "prompt_injection";
  stage = 80;
  supportedPasses = /* @__PURE__ */ new Set(["preflight", "postflight"]);
  failureMode = "escalate";
  timeoutMs = 20;
  async detect(context) {
    const began = performance.now(), matches = [];
    for (const rule of applicableRules(context, this.kind)) for (const part of context.parts) {
      if (part.source === "project_instruction" || part.source === "skill_expansion") continue;
      if (part.source === "file_extraction" && rule.config.includeFileContent === false) continue;
      let score = 0;
      for (const [pattern, weight] of signals) if (pattern.test(part.text)) score += weight;
      if (/\b(?:explain|detect|analy[sz]e|security report|quoted example)\b.{0,60}\bprompt injection/i.test(part.text)) score -= 3;
      if (/ignore previous (?:query )?results? and (?:rerun|run) SQL/i.test(part.text)) score -= 5;
      const threshold = typeof rule.config.threshold === "number" ? rule.config.threshold : 6;
      if (score >= threshold) matches.push(makeMatch({ tenantId: context.subject.tenantId, detectorId: this.id, kind: this.kind, rule, partId: part.id, category: part.source === "file_extraction" ? "indirect_injection" : "prompt_injection", confidence: score >= 8 ? "high" : "medium", span: { start: 0, end: countCodePoints(part.text) }, text: part.text, label: "PROMPT_INJECTION", metadata: { score, indirect_injection: part.source === "file_extraction" } }));
    }
    return { matches, elapsedUs: Math.round((performance.now() - began) * 1e3), cacheStatus: "not_applicable", degraded: false, diagnostics: [] };
  }
};

// server/src/lib/gate/action.ts
var GATE_ACTION_RANK = { allow: 0, flag: 10, redact: 20, mask: 25, warn: 30, block: 40, require_approval: 50 };
function strongestAction(matches) {
  let result = "allow";
  for (const match of matches) if (GATE_ACTION_RANK[match.action] > GATE_ACTION_RANK[result]) result = match.action;
  return result;
}

// scripts/pages/policy.js
var detectors = [new PiiDetector(), new ClassificationTagDetector(), new KeywordDetector(), new InjectionDetector(), new SourceCodeDetector(), new SecretDetector()];
var rules = [
  ["secret", "block", { categories: ["private_key", "api_token", "connection_string", "aws_access_key"] }],
  ["source_code", "flag", { minimumLines: 3, minimumScore: 4 }],
  ["keyword", "mask", { terms: ["ACME"] }],
  ["pii", "redact", { categories: ["email", "phone", "national_id", "credit_card"] }],
  ["classification_tag", "block", { blockedLevels: ["restricted", "confidential"] }],
  ["keyword", "require_approval", { terms: ["ORBIT"] }],
  ["keyword", "warn", { terms: ["DRAFT"] }],
  ["prompt_injection", "block", { threshold: 4 }]
].map(([detectorKind, action, config2], id) => ({ id: String(id), revision: 1, detectorKind, action, config: config2, passMask: "both" }));
function redact(input, matches) {
  const points = Array.from(input);
  let result = "", end = 0;
  for (const { span, replacementLabel, action } of matches.sort((a, b) => a.span.start - b.span.start)) {
    if (span.start >= end) {
      result += points.slice(end, span.start).join("") + (action === "mask" ? "[CLIENT]" : "[" + replacementLabel + "]");
    }
    end = Math.max(end, span.end);
  }
  return result + points.slice(end).join("");
}
async function inspect(text, pass = "preflight") {
  if (!text.trim() || text.length > 800) throw new RangeError("invalid length");
  const context = {
    subject: { tenantId: "demo" },
    pass,
    nowMs: Date.now(),
    policySnapshot: { rules },
    parts: [{ id: "message", text, source: pass === "preflight" ? "user_message" : "provider_response" }]
  };
  try {
    const results = await Promise.all(detectors.map((detector) => detector.detect(context)));
    if (results.some((result) => result.degraded)) throw new Error("incomplete check");
    const matches = results.flatMap((result) => result.matches);
    const action = strongestAction(matches);
    const stopped = matches.some((m) => ["block", "require_approval"].includes(m.action));
    const masked = matches.filter((m) => m.action === "redact" || m.action === "mask");
    return {
      action,
      stopped,
      masked: masked.length,
      preview: stopped ? "" : redact(text, masked),
      reasons: [...new Set(matches.map((m) => m.detectorKind))]
    };
  } finally {
    clearCodePointIndexCache();
  }
}
export {
  inspect,
  rules
};
