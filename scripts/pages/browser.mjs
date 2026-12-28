// Run against a static copy served locally or the public Pages URL.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFile} from 'node:fs/promises';
import {providers} from '../../site/demo/samples.mjs';
const {chromium}=createRequire(new URL('../../web/package.json',import.meta.url))('playwright-core');
const browser=await chromium.launch({executablePath:process.env.CHROMIUM});
const base=new URL(process.argv[2] || 'http://127.0.0.1:17863/');
const layouts = [[390,'zh-TW'],[1440,'en'],[360,'ja'],[1280,'zh-TW'],[320,'en'],[1024,'ja']];
try {
  for(const [width,lang] of layouts){
    const page=await browser.newPage({viewport:{width,height:880},locale:lang});
    const errors=[];
    const requests=[];
    page.setDefaultTimeout(6000);
    page.on('pageerror',err=>errors.push(err.message));
    page.on('response',r=>{if(r.status()>=400)errors.push(r.status()+' '+r.url())});
    page.on('request',r=>{
      requests.push(r.url());
      if(['fetch','xhr','eventsource'].includes(r.resourceType())||r.method()!=='GET'||!r.url().startsWith(base.href)) errors.push('external or non-GET request');
    });
    async function fit(){
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1 &&
        [...document.images].every(img=>img.naturalWidth>0)), 'overflow or missing image at '+width);
    }
    const $=s=>page.locator(s);
    const url='?lang='+lang;
    if(lang!=='ja'){
      const res=await page.goto(base+url,{waitUntil:'networkidle'});
      assert.equal(res.status(),200);
      await fit();
      await $('.hero .button-primary:visible').first().click();
    }else await page.goto(base+'demo/'+url);
    await page.waitForLoadState('networkidle');
    assert.equal(page.url(),base+'demo/'+url);
    const composer='.ui-composer textarea';
    await $(composer).waitFor();
    assert.equal(await $('html').getAttribute('lang'),lang);
    await fit();
    await $('.ui-timeline [data-stamp-kind=redact]').first().click();
    await $('[data-receipt-kind=redact]:visible').waitFor();
    async function send(item){
      if(typeof item==='number')await $('.demo-templates button').nth(item).click();
      else await $(composer).fill(item);
      await $('.ui-send-button').click();
    }
    await $('.demo-limits').click();
    await $('.demo-details[open]').waitFor();
    await page.keyboard.press('Escape');
    const first=requests.length;
    const selection=$('.ui-composer select').first();
    assert.equal(await selection.locator('option[value=multi_model]').isDisabled(),true);
    for(const vendor of [...providers.slice(1),providers[0]]){
      await selection.selectOption({label:vendor.name});
      await send(0);
      const reply=vendor.replies[lang==='zh-TW'?'zh':lang];
      const row=$('.ui-entry').last().locator('.ui-response-row');
      await row.getByText(vendor.model,{exact:true}).first().waitFor();
      const actual=await row.locator('.ui-message-content').innerText();
      assert.equal(actual.replace(/\s/g,''),reply.replace(/\s/g,''));
    }
    await send('Testing · visitor@workspace.invalid');
    await $('.ui-prompt-row').getByText('Testing · [EMAIL]',{exact:true}).waitFor();
    assert.doesNotMatch(await $('.ui-timeline').innerText(),/@workspace\.invalid|mia@studio/);
    await send(2);
    await $('dialog[open] button').last().click();
    await $('[data-stamp-kind=warn]').waitFor();
    await send(3);
    await $('[data-receipt-kind=require_approval]:visible').waitFor();
    await send(1);
    await $('[data-receipt-kind=block]:visible').waitFor();
    await $('.demo-hints input').check();
    await send(0);
    await $('[data-receipt-kind=failure]').waitFor();
    await $('.demo-hints input').uncheck();
    await fit();
    const nav=$('.demo-links button');
    await nav.nth(2).click();
    await $('tbody tr').nth(11).waitFor();
    assert.doesNotMatch(await $('tbody').innerText(),/Testing|@workspace\.invalid|mia@studio/);
    await $('tbody tr').nth(1).click();
    await $('[role=dialog],dialog[open]').first().waitFor();
    await page.keyboard.press('Escape');
    await fit();
    await nav.nth(1).click();
    await $('.ui-admin').getByText(providers[0].model,{exact:true}).first().waitFor();
    if(width>=1280){
      for(const area of ['policies','custom-terms','compliance','detectors','violations','audit','analytics','models','providers','budgets','retention']){
        await $('.demo-app a[href="/admin/'+area+'"]').first().click();
        await $('tbody tr').first().waitFor();
        assert.equal(await $('[role=alert]:visible').count(),0,area);
        await fit();
      }
    }
    await nav.first().click();
    await $('[data-receipt-kind=block]:visible').waitFor();
    if(width>=1280){
      await $('.ui-sidebar-footer button').nth(1).click();
      const keys=$('.ui-settings-section').filter({hasText:providers[0].model});
      await keys.locator('button').first().click();
      assert.match(await keys.locator('input').inputValue(),/^DEMO-ONLY-/);
      await keys.locator('button').nth(1).click();
      await keys.locator('button').last().click();
      await keys.locator('code').waitFor({state:'detached'});
    }
    assert.ok(requests.slice(first).every(u=>u.endsWith('.woff2')),'interaction sent data');
    await nav.last().click();
    await $('.ui-timeline [data-stamp-kind=redact]').waitFor();
    assert.equal(await $('.ui-entry').count(),1);
    if(width>=1280){
      await $('.ui-new-chat').click();
      await send('This tab only');
      await $('.ui-prompt-row').getByText('This tab only',{exact:true}).waitFor();
      await nav.nth(1).click();
      await $('.ui-admin').waitFor();
      await nav.first().click();
      await $('.ui-prompt-row').getByText('This tab only',{exact:true}).waitFor();
      await page.goto(base+'demo/'+url+'&admin=1');
      await $('.ui-admin').waitFor();
    }
    await $('.demo-links a[href^="lab.html"]').click();
    await page.waitForLoadState('networkidle');
    assert.equal(await $('html').getAttribute('lang'),lang==='zh-TW'?'zh-Hant':lang);
    await fit();
    const count=requests.length;
    const original=await $('#entry').inputValue();
    assert.ok(original.includes('mia@studio.invalid'));
    assert.equal(await $('#preview mark').first().textContent(),'[EMAIL]');
    assert.ok(!(await $('#preview').innerText()).includes('mia@studio.invalid'));
    for(const [i,p] of providers.entries()){
      await $('#vendors button').nth(i).click();
      assert.equal(await $('#reply').textContent(),p.replies[lang==='zh-TW'?'zh':lang]);
      assert.ok((await $('#model').innerText()).includes(p.model));
    }
    for (let i=1;i<9;i++){
      await $('#cases button').nth(i).click();
      assert.equal(await $('#playback').isVisible(),false);
      assert.equal(await $('#previewArea').isVisible(),i<4);
      if(i===4){
        await $('#confirm').click();
        assert.equal(await $('#previewArea').isVisible(),true);
      }
      await fit();
    }
    await $('#restore').click();
    for (const id of ['over','revoked']){
      await $('#'+id).check();
      assert.equal(await $('#status').getAttribute('data-state'),'stop');
      assert.equal(await $('#playback').isVisible(),false);
      await $('#'+id).uncheck();
    }
    await $('#entry').fill('<b>local-only</b> · user@workspace.invalid');
    await $('#run').click();
    assert.equal(await $('#preview b').count(),0);
    assert.equal(await $('#preview').innerText(),'<b>local-only</b> · [EMAIL]');
    assert.equal(await $('#playback').isVisible(),false);
    const downloaded=page.waitForEvent('download');
    await $('#download').click();
    const file=await downloaded;
    const data=await readFile(await file.path(),'utf8');
    assert.equal(JSON.parse(data).length,8);
    assert.doesNotMatch(data,/local-only|workspace\.invalid|mia@/);
    await file.delete();
    assert.equal(requests.length,count,'interaction caused network activity');
    await $('#reset').click();
    assert.equal(await $('#log li').count(),1);
    assert.equal(await $('#entry').inputValue(),original);
    assert.equal(await $('#topics details').count(),16);
    for(const el of await $('#topics summary').all())await el.click();
    await fit();
    await $('#tour').click();
    await page.waitForLoadState('networkidle');
    for(let i=1;i<=8;i++){
      if(i>1) await page.keyboard.press('ArrowRight');
      await $('article[data-page="'+i+'"]').waitFor();
      await fit();
      assert.ok(await $('article').evaluate(el=>el.scrollWidth<=el.clientWidth+1 && el.scrollHeight<=el.clientHeight+1));
    }
    await $('#play').click();
    await $(composer).waitFor();
    await page.goto(base+'demo/'+url+'#guide');
    await $('#topics details').first().waitFor();
    assert.equal(page.url(),base+'demo/lab.html'+url+'#guide');
    assert.deepEqual(errors,[]);
    console.log(width,lang,'passed');
    await page.close();
  }
}finally{await browser.close()}
