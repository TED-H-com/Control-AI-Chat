import {chromium} from 'playwright-core';
import {buildSync} from 'esbuild';
import assert from 'node:assert/strict';
const browser=await chromium.launch({executablePath:process.env.CHROMIUM});
try{
 const page=await browser.newPage();
 const js=buildSync({stdin:{contents:`import {createRoot} from 'react-dom/client';
 import {useState} from 'react'; import {WarningDialog} from './src/chat/Dialogs';
 function Fixture(){
 const [open,setOpen]=useState(false);
 return <><button id="trigger" onClick={()=>setOpen(true)}>Open</button>
 <WarningDialog open={open} t={s=>s} onBack={()=>setOpen(false)} onConfirm={()=>{document.title='sent';setOpen(false)}}/></>;
 }
 createRoot(document.querySelector('main')).render(<Fixture/>);`,loader:'tsx',resolveDir:process.cwd()},jsx:'automatic',bundle:true,write:false,define:{'process.env.NODE_ENV':'"production"'}}).outputFiles[0].text;
 await page.setContent('<main></main>');
 await page.addScriptTag({content:js});
 page.setDefaultTimeout(3000);
 await page.locator('#trigger').click();
 await page.locator('dialog[open]').waitFor();
 const focus=()=>page.evaluate(()=>document.activeElement.textContent);
 assert.match(await focus(),/goBack/);
 await page.keyboard.press('Shift+Tab');
 assert.match(await focus(),/sendAnyway/);
 await page.keyboard.press('Tab');
 assert.match(await focus(),/goBack/);
 await page.keyboard.press('Escape');
 await page.locator('dialog').waitFor({state:'detached'});
 assert.equal(await page.title(),'');
 assert.equal(await page.evaluate(()=>document.activeElement.id),'trigger');
 await page.keyboard.press('Enter');
 await page.locator('dialog[open]').waitFor();
 await page.keyboard.press('Tab');
 await page.keyboard.press('Enter');
 await page.locator('dialog').waitFor({state:'detached'});
 assert.equal(await page.title(),'sent');
 console.log('Warning keyboard PASS');
}finally{await browser.close()}
