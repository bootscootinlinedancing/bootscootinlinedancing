import assert from 'node:assert/strict';
import {readFileSync,mkdirSync} from 'node:fs';
import {createRequire} from 'node:module';
import {extname,join} from 'node:path';
const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE);
const out=process.env.WAITLIST_BROWSER_OUTPUT;
mkdirSync(out,{recursive:true});
const browser=await chromium.launch({channel:'chrome',headless:true});
try{
  for(const width of [1280,390]){
    const page=await browser.newPage({viewport:{width,height:900},serviceWorkers:'block'});
    const errors=[];page.on('pageerror',e=>errors.push(e.message));
    let signedIn=false,checkoutCalls=0;
    const base='https://fixture.example.test';
    await page.route('**/*',async route=>{
      const req=route.request(),url=new URL(req.url());
      if(url.origin!==base)return route.fulfill({status:204});
      if(url.pathname==='/mock-payment')return route.fulfill({contentType:'text/html',body:'<h1>Mock SumUp payment — no real charge</h1>'});
      if(url.pathname==='/api/member/me')return signedIn?route.fulfill({json:{member:{name:'Synthetic Dancer',email:'fixture@example.test'},loyalty:{}}}):route.fulfill({status:401,json:{error:'Sign in'}});
      if(url.pathname==='/api/member/login'){signedIn=true;return route.fulfill({json:{ok:true}});}
      if(url.pathname==='/api/member/class-passes')return route.fulfill({json:{passes:[{id:'pending',product_id:'class-pass-4',product_name:'4-Class Pass',status:'PENDING',original_credits:4,remaining_credits:0}],products:[{id:'class-pass-4',name:'4-Class Pass',price_pence:2200,original_credits:4,validity_days:42},{id:'class-pass-6',name:'6-Class Pass',price_pence:3200,original_credits:6,validity_days:56}]}});
      if(url.pathname==='/api/member/class-pass-checkout'){checkoutCalls++;assert.equal(req.postDataJSON().product_id,'class-pass-4');return route.fulfill({json:{status:'PENDING',checkout_url:base+'/mock-payment'}});}
      if(url.pathname.startsWith('/api/'))return route.fulfill({json:{}});
      try{const path=new URL('..'+url.pathname,import.meta.url);const type={'.html':'text/html','.css':'text/css','.js':'application/javascript','.svg':'image/svg+xml','.png':'image/png','.webp':'image/webp'}[extname(url.pathname)]||'application/octet-stream';return route.fulfill({contentType:type,body:readFileSync(path)});}catch{return route.fulfill({status:404});}
    });
    await page.goto(base+'/member-hub.html#class-passes');
    await page.locator('#memberLoginForm').waitFor();
    await page.screenshot({path:join(out,`${width}-login.png`)});
    await page.locator('#memberLoginForm [name=email]').fill('fixture@example.test');
    await page.locator('#memberLoginForm [name=password]').fill('synthetic-password');
    await page.locator('#memberLoginForm button[type=submit]').click();
    const continueButton=page.getByRole('button',{name:'Continue to Payment'});
    await continueButton.waitFor();
    assert(await page.getByRole('button',{name:'Buy 6-Class Pass'}).isVisible());
    await page.screenshot({path:join(out,`${width}-passes.png`),fullPage:true});
    await continueButton.click();
    await page.waitForURL(base+'/mock-payment');
    assert.equal(checkoutCalls,1);
    assert.deepEqual(errors,[]);
    await page.screenshot({path:join(out,`${width}-mock-payment.png`)});
    await page.close();
  }
}finally{await browser.close();}
console.log('PASS login preserves legacy pass destination and pending checkout reaches mock payment at desktop and 390px');
