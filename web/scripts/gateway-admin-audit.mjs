// Run from web with CHROMIUM pointing to a local Chromium executable.
import {chromium} from 'playwright-core';
import {buildSync} from 'esbuild';
import assert from 'node:assert/strict';
const js=buildSync({stdin:{contents:"import {createRoot} from 'react-dom/client';import {GatewayKeys} from './src/chat/GatewayKeys';createRoot(document.body).render(<GatewayKeys locale='zh-TW'/>);",loader:'tsx',resolveDir:process.cwd()},jsx:'automatic',bundle:true,write:false,define:{'process.env.NODE_ENV':'"production"'}}).outputFiles[0].text;
const browser=await chromium.launch({executablePath:process.env.CHROMIUM});
try{
  const page=await browser.newPage({viewport:{width:390,height:844}});
  page.setDefaultTimeout(4000);
  let policy={revision:0,tenantId:'tenant',grants:[],keys:[],users:[{id:'u',name:'Owner'}],
    models:[{id:'m',name:'Example',provider:'openai'}],upstreams:[{id:'UP',tenantId:'tenant',priority:1,provider:'openai',quota:10}],
    usage:{UP:{used:2,tokens:20,costMicros:30}}};
  await page.route('**/*',route=>{
    const req=route.request();
    if(req.url()==='http://fixture.test/')return route.fulfill({contentType:'text/html',body:'<body></body>'});
    if(req.url().includes('/billing/'))return route.fulfill({json:{spentMicros:20,balanceMicros:80,localMicros:30,differenceMicros:-10}});
    if(req.url().endsWith('/admin')){
      if(req.method()==='PUT')policy={...policy,...req.postDataJSON(),revision:1};
      return route.fulfill({json:policy});
    }
    if(req.method()==='POST')return route.fulfill({status:201,json:{token:'gw_example'}});
    return route.fulfill({json:{canManage:true,grants:policy.grants,keys:[]}});
  });
  await page.goto('http://fixture.test/');
  await page.addScriptTag({content:js});
  await page.getByText('管理閘道').click();
  await page.getByText('新增授權').click();
  await page.locator('input[name="grant"]').fill('reports');
  await page.locator('input[value="UP"]').check();
  await page.locator('input[value="m"]').check();
  await page.locator('input[value="tools"]').check();
  await page.locator('select[name="period"]').selectOption('day');
  await page.getByText('儲存設定').click();
  await page.getByText('建立金鑰').click();
  await page.locator('input[readonly]').waitFor();
  assert.equal(await page.locator('input[readonly]').inputValue(),'gw_example');
  assert.equal(policy.grants[0].userId,'u');
  assert.equal(policy.grants[0].gate,'enforce');
  assert.ok(policy.grants[0].modules.includes('tools'));
  assert.equal(policy.upstreams[0].period,'day');
  await page.getByText('本月對帳').click();
  await page.getByText(/差額.*-10/).waitFor();
  console.log('Owner grant → program key → statement PASS');
}finally{await browser.close()}
