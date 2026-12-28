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
      if(r.method()!=='GET'||!r.url().startsWith(base.href)) errors.push('external or non-GET request');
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
    await $('#playback').waitFor();
    assert.deepEqual(errors,[]);
    console.log(width,lang,'passed');
    await page.close();
  }
}finally{await browser.close()}
