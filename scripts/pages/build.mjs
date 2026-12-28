import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../../', import.meta.url));
const { build } = createRequire(root + 'server/package.json')('esbuild');

// Adapt only the detector instrumentation. No audit fingerprints are produced in the demo.
const browser = {
  name:'demo-only',
  setup(builder) {
    const shims = new Map([
      ['node:perf_hooks', 'export const performance = globalThis.performance'],
      ['node:crypto', 'export function randomUUID() { return crypto.randomUUID() }'],
      ['./fingerprint.js', 'export function fingerprint() { return "" }']
    ]);
    builder.onResolve({filter:/^(node:|\.\/fingerprint\.js$)/}, args => {
      if (shims.has(args.path)) return {path:args.path, namespace:'demo'};
    });
    builder.onLoad({filter:/.*/, namespace:'demo'}, args => ({contents:shims.get(args.path)}));
  }
};
await build({
  absWorkingDir:root, entryPoints:['scripts/pages/policy.js'], outfile:'site/demo/policy.mjs',
  bundle:true, target:'es2022', platform:'browser', format:'esm', plugins:[browser]
});
