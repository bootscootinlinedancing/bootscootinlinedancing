import {mkdirSync,writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {join,resolve} from 'node:path';
import {complimentaryEmailPreview} from '../_worker.js';

const out=resolve(process.argv[2]);
mkdirSync(out,{recursive:true});
const previews={
  individual:{name:'Alex Example',codes:['PREVIEW-ONLY-A']},
  group:{name:'Jamie Example',codes:['PREVIEW-ONLY-B','PREVIEW-ONLY-C'],attendeeNames:['Jamie Example','Sam Example']}
};
const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE||'playwright');
const browser=await chromium.launch({channel:'chrome',headless:true});
try{
  for(const [kind,fixture] of Object.entries(previews)){
    const html=complimentaryEmailPreview(fixture);
    writeFileSync(join(out,`${kind}.html`),html);
    for(const width of [850,390]){
      const page=await browser.newPage({viewport:{width,height:900},offline:true});
      await page.setContent(html);
      if(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth))throw new Error(`Overflow: ${kind} ${width}`);
      await page.screenshot({path:join(out,`${kind}-${width}.png`),fullPage:true});
      await page.close();
    }
  }
}finally{await browser.close();}
