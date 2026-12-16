import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE||'playwright');
const browser=await chromium.launch({channel:'chrome'});
try{
  for(const [label,width] of [['desktop',1280],['mobile',390]]){
    const page=await browser.newPage({viewport:{width,height:850}});
    await page.route('**/*',route=>route.abort());
    await page.setContent('<main id="tickets"></main>');
    for(const asset of ['vendor-class-qr.js','vendor-jsqr.js','class-ticket-render.js'])await page.addScriptTag({content:readFileSync(new URL('../'+asset,import.meta.url),'utf8')});
    const codes=Array.from({length:4},(_,i)=>'BSCLASS:00000000-0000-4000-8000-00000000000'+i);
    const decoded=await page.evaluate(async codes=>{
      renderClassTickets(document.querySelector('#tickets'),codes.map((qr,index)=>({qr,place:index+1,name:'Synthetic attendee '+(index+1)})));
      return Promise.all([...document.images].map(async img=>{
        await img.decode();const canvas=document.createElement('canvas');canvas.width=img.naturalWidth;canvas.height=img.naturalHeight;
        const ctx=canvas.getContext('2d');ctx.drawImage(img,0,0);
        return jsQR(ctx.getImageData(0,0,canvas.width,canvas.height).data,canvas.width,canvas.height)?.data;
      }));
    },codes);
    assert.deepEqual(decoded,codes);
    await page.screenshot({path:`${process.env.WAITLIST_BROWSER_OUTPUT}/${label}-decoded-class-tickets.png`,fullPage:true});
    await page.close();
  }
}finally{await browser.close();}
console.log('PASS isolated desktop and 390px: independent decoder read all four application-generated QR images');
