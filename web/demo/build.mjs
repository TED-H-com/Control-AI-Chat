// Run after npm ci in web/. The application build never imports these fixtures.
import { build } from 'vite';
import react from '@vitejs/plugin-react';
import {cp, mkdir, rm} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
const path = rel => fileURLToPath(new URL(rel,import.meta.url));
const out = path('../pages-dist');
await rm(out,{recursive:true,force:true});
await mkdir(out,{recursive:true});
await cp(path('../../site'),out,{recursive:true});
await cp(path('../public/fonts'),out+'/demo/fonts',{recursive:true});
await build({
  configFile:false,
  envDir:false,
  root:path('./'),
  publicDir:path('../public'),
  base:'./',
  plugins:[react()],
  resolve:{alias:{'@shared':path('../../server/src/shared'),'@routes':path('../../server/src/routes')}},
  define:{
    'location.pathname':'globalThis.workspace.route.pathname',
    'location.search':'globalThis.workspace.route.search',
    history:'globalThis.workspace.history',
    fetch:'globalThis.workspace.request',
    localStorage:'globalThis.workspace.storage'
  },
  build:{copyPublicDir:false,outDir:out+'/demo', emptyOutDir:false, sourcemap:false,cssCodeSplit:false}
});
