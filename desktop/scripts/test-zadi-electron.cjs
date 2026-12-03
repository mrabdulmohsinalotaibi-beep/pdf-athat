'use strict';
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),assert=require('node:assert/strict');
const {PDFDocument}=require('pdf-lib');
const {_electron:electron}=require('playwright');
const root=path.resolve(__dirname,'..'),temp=fs.mkdtempSync(path.join(os.tmpdir(),'athat-zadi-'));
const saveDir=path.join(temp,'saved');fs.mkdirSync(saveDir);
async function run(){
 let instance,page;
 try{
  instance=await electron.launch({args:[path.join(root,'main.cjs'),'--no-sandbox'],cwd:root,env:{...process.env,ATHAT_TEST_USER_DATA:path.join(temp,'profile'),ATHAT_TEST_OUTPUT_DIR:saveDir},timeout:60000});
  page=await instance.firstWindow();
  await page.waitForFunction(()=>document.documentElement.dataset.ready==='yes',null,{timeout:45000});
  const originals=[];
  for(const [id,count] of [['a',20],['b',15],['c',31]]){
   const doc=await PDFDocument.create();for(let n=1;n<=count;n++)doc.addPage([350,500]).drawText(id+' / '+n,{x:20,y:450,size:16});
   originals.push({id,name:id+'.pdf',bytes:Array.from(await doc.save()),count});
  }
  await page.evaluate(async originals=>{
   const db=await new Promise((ok,no)=>{const r=indexedDB.open('pdf-athat-v1');r.onsuccess=()=>ok(r.result);r.onerror=()=>no(r.error)});
   await new Promise((ok,no)=>{const tx=db.transaction('documents','readwrite');tx.oncomplete=ok;tx.onerror=()=>no(tx.error);for(const d of originals)tx.objectStore('documents').add({id:d.id,name:d.name,file:new File([new Uint8Array(d.bytes)],d.name,{type:'application/pdf'}),totalPages:d.count,updated:Date.now(),uploadedAt:Date.now(),lastPage:1})});db.close();
  },originals);
  await page.reload();await page.waitForFunction(()=>document.documentElement.dataset.ready==='yes',null,{timeout:45000});
  const dialog=page.locator('#dailyZadiPage');
  const click=async name=>dialog.getByRole('button',{name,exact:true}).click({timeout:45000});
  const open=async(direct=false)=>{await page.locator('#libraryCards .zadi-smart-book').waitFor({state:'visible'});await page.locator(direct?'#dailyZadiLaunch':'#dailyZadiManage').click();await dialog.waitFor({state:'visible'});assert.equal(await dialog.evaluate(el=>el.tagName),'MAIN');assert.equal(await page.locator('#app').isVisible(),false);const fits=await dialog.evaluate(el=>({width:el.getBoundingClientRect().width,height:el.getBoundingClientRect().height,w:innerWidth,h:innerHeight}));assert(Math.abs(fits.width-fits.w)<=2&&Math.abs(fits.height-fits.h)<=2,'Zadi page must occupy the viewport')};
  await page.locator('#libraryQuickZadi').click();await dialog.waitFor({state:'visible'});
  await dialog.getByLabel('اسم الورد',{exact:true}).fill('الورد الأول');await click('إنشاء الورد الجديد');await dialog.getByRole('heading',{name:'خطتي القرائية'}).waitFor();
  await click('المكتبة');await open();
  await dialog.getByLabel('اسم الزاد',{exact:true}).fill('زاد المعرفة');await click('حفظ الاسم');await dialog.getByText('تم حفظ اسم الزاد',{exact:true}).waitFor();
  await click('المكتبة');await page.locator('#libraryCards .zadi-smart-book .library-book-name').filter({hasText:'زاد المعرفة'}).waitFor();
  await open();await click('تعديل الكتب والحصص');
  for(const [id,start] of [['a',13],['b',9],['c',30]]){
   await click('＋ اختيار كتاب من مكتبتي');const select=dialog.getByLabel('الكتاب',{exact:true});await select.waitFor();
   await dialog.getByLabel('صفحة البداية',{exact:true}).waitFor({timeout:45000});
   if(await select.inputValue()!==id){await select.selectOption(id);await dialog.getByLabel('صفحة البداية',{exact:true}).waitFor({timeout:45000})}
   await dialog.getByLabel('صفحة البداية',{exact:true}).fill(String(start));
   await dialog.getByLabel('الصفحات يوميًا',{exact:true}).fill('2');
   if(id==='a'){await click('معاينة صفحة البداية');await dialog.locator('canvas[aria-label="صفحة الملف 13"]').waitFor({timeout:45000});await dialog.getByRole('button',{name:'المكتبة',exact:true}).evaluate(el=>new Promise(ok=>{if(!el.disabled)return ok();const o=new MutationObserver(()=>{if(!el.disabled){o.disconnect();ok()}});o.observe(el,{attributes:true})}))}
   await click('حفظ الخطة');
   await dialog.getByRole('heading',{name:'خطتي القرائية'}).waitFor();
  }
  const state=()=>page.evaluate(()=>JSON.parse(localStorage.getItem('pdf-athat-zadi-v1:pdf-athat-v1')).plans[0]);
  assert.deepEqual((await state()).books.map(b=>[b.id,b.start,b.next,b.quota]),[['a',13,13,2],['b',9,9,2],['c',30,30,2]]);
  await click('ابدأ / استأنف زاد اليوم');
  const next=dialog.getByRole('button',{name:'تمت قراءة الصفحة · التالي',exact:true});
  async function onPage(n){await dialog.locator('canvas[aria-label="صفحة الملف '+n+'"]').waitFor({timeout:45000});await next.waitFor({state:'visible'});await next.evaluate(el=>new Promise(ok=>{if(!el.disabled)return ok();const o=new MutationObserver(()=>{if(!el.disabled){o.disconnect();ok()}});o.observe(el,{attributes:true})}))}
  await onPage(13);await dialog.getByText('أدوات القراءة والفهرس',{exact:true}).click();
  const canvas=dialog.locator('canvas[aria-label="صفحة الملف 13"]');
  const initialWidth=await canvas.evaluate(el=>parseFloat(el.style.width));await click('تكبير ＋');assert.ok(await canvas.evaluate(el=>parseFloat(el.style.width))>initialWidth);
  await click('تصغير −');await click('الوضع الليلي');assert.ok((await canvas.evaluate(el=>el.style.filter)).includes('invert'));await click('الوضع النهاري');
  await dialog.getByText('أدوات القراءة والفهرس',{exact:true}).click();await click('حفظ فائدة');await dialog.getByLabel('نص الفائدة').fill('اختبار الفائدة');await click('حفظ الفائدة');
  await next.click();await onPage(14);
  await click('خروج وحفظ التقدم');await click('المكتبة');await page.locator('#libraryCards .zadi-smart-book').waitFor({state:'visible'});await page.reload();await page.waitForFunction(()=>document.documentElement.dataset.ready==='yes',null,{timeout:45000});
  await open(true);await onPage(14);
  for(const n of [14,9,10,30,31]){await onPage(n);await next.click()}
  await dialog.getByText('✓ أتممت زادك اليومي',{exact:true}).waitFor({timeout:45000});
  await dialog.getByRole('heading',{name:'أحسنت! أتممت ورد اليوم',exact:true}).waitFor();await click('الحمد لله · متابعة');
  const s=await state();assert.equal(s.name,'زاد المعرفة');assert.equal(Object.values(s.sessions)[0].celebrated,true);assert.deepEqual(s.books.map(b=>b.next),[15,11,32]);assert.equal(s.notes[0].text,'اختبار الفائدة');
  const current=Object.values(s.sessions)[0];assert.equal(current.items.reduce((n,x)=>n+x.read,0),6);
  // Reopen completed Zadi directly; review backward and forward across books.
  await click('المكتبة');await page.locator('#libraryQuickZadiRead').click();await click('فتح الورد');
  const displayed=async n=>{await dialog.locator('canvas[aria-label="صفحة الملف '+n+'"]').waitFor({timeout:45000});await dialog.locator('.zadi-reader-controls .primary-btn').waitFor({state:'visible'})};
  await displayed(13);assert.equal(await dialog.getByRole('button',{name:'السابق',exact:true}).isDisabled(),true);
  await click('التالي');await displayed(14);await click('التالي');await displayed(9);
  await click('السابق');await displayed(14);await click('السابق');await displayed(13);
  for(const n of [13,14,9,10,30]){await displayed(n);await click('التالي')}
  await displayed(31);await click('إنهاء المراجعة');
  await dialog.getByText('✓ أتممت زادك اليومي',{exact:true}).waitFor();
  assert.deepEqual(await state(),s,'Review must not alter saved progress or repeat celebration');
  await click('إعادة قراءة ورد اليوم');await displayed(13);await click('خروج وحفظ التقدم');
  page.on('dialog',d=>d.accept());
  await click('تصدير زاد اليوم PDF');
  await dialog.getByText('تم تصدير زاد اليوم',{exact:true}).waitFor({timeout:45000});
  const exported=fs.readdirSync(saveDir).find(n=>n.startsWith('Zadi-')&&n.endsWith('.pdf'));
  assert(exported,'Missing exported PDF');assert.equal((await PDFDocument.load(fs.readFileSync(path.join(saveDir,exported)))).getPageCount(),6);
  await click('المكتبة');await page.locator('#libraryQuickZadi').click();await dialog.getByRole('heading',{name:'إنشاء ورد جديد',exact:true}).waitFor();assert.equal(await dialog.getByLabel('اسم الورد',{exact:true}).inputValue(),'الورد الثاني');await dialog.getByLabel('نوع مدة الورد',{exact:true}).selectOption('fixed');await dialog.getByLabel('عدد أيام القراءة',{exact:true}).fill('4');await click('إنشاء الورد الجديد');await dialog.getByRole('heading',{name:'خطتي القرائية'}).waitFor();
  const collection=await page.evaluate(()=>JSON.parse(localStorage.getItem('pdf-athat-zadi-v1:pdf-athat-v1')));
  assert.equal(collection.plans.length,2);assert.deepEqual(collection.plans[0],s);assert.equal(collection.plans[1].books.length,0);assert.deepEqual(collection.plans[1].sessions,{});
  assert.deepEqual(collection.plans[1].duration,{mode:'fixed',days:4,start:null});
  await click('＋ اختيار كتاب من مكتبتي');
  await dialog.getByLabel('صفحة البداية',{exact:true}).fill('3');await dialog.getByLabel('صفحة النهاية',{exact:true}).fill('12');
  const autoQuota=dialog.getByLabel('الصفحات يوميًا',{exact:true});assert.equal(await autoQuota.inputValue(),'3');assert.equal(await autoQuota.getAttribute('readonly'),null);
  await dialog.getByRole('button',{name:'زيادة الصفحات يوميًا',exact:true}).click();assert.equal(await autoQuota.inputValue(),'4');
  await dialog.getByRole('button',{name:'إنقاص الصفحات يوميًا',exact:true}).click();assert.equal(await autoQuota.inputValue(),'3');
  await click('العودة للحساب التلقائي');
  await dialog.getByRole('button',{name:'زيادة صفحة الاستئناف',exact:true}).click();assert.equal(await dialog.getByLabel('صفحة البداية',{exact:true}).inputValue(),'4');
  await dialog.getByRole('button',{name:'إنقاص صفحة الاستئناف',exact:true}).click();assert.equal(await dialog.getByLabel('صفحة البداية',{exact:true}).inputValue(),'3');
  await click('حفظ الخطة');await dialog.getByRole('heading',{name:'خطتي القرائية'}).waitFor();
  await click('ابدأ / استأنف زاد اليوم');await dialog.locator('canvas[aria-label="صفحة الملف 3"]').waitFor();
  await click('تمت قراءة الصفحة · التالي');await dialog.locator('canvas[aria-label="صفحة الملف 4"]').waitFor();
  await click('خروج وحفظ التقدم');
  const fixed=await page.evaluate(()=>JSON.parse(localStorage.getItem('pdf-athat-zadi-v1:pdf-athat-v1')));
  assert.deepEqual(fixed.plans[0],s);assert.equal(fixed.plans[1].books[0].next,4);assert.ok(fixed.plans[1].duration.start);assert.equal(Object.values(fixed.plans[1].sessions)[0].items[0].to,5);
  await click('خصائص الزاد');
  await click('تعديل إعدادات الكتاب');await dialog.getByLabel('صفحة الاستئناف',{exact:true}).fill('6');await dialog.getByLabel('الصفحات يوميًا',{exact:true}).fill('5');await click('حفظ الخطة');
  await dialog.getByRole('heading',{name:'الكتب في الزاد · 1',exact:true}).waitFor();
  const edited=await page.evaluate(()=>JSON.parse(localStorage.getItem('pdf-athat-zadi-v1:pdf-athat-v1')).plans[1]);
  assert.equal(edited.books[0].next,6);assert.equal(edited.books[0].quota,5);assert.equal(edited.books[0].manualQuota,true);assert.equal(Object.values(edited.sessions)[0].items[0].read,1);
  await click('حذف من الورد');
  await dialog.getByRole('heading',{name:'الكتب في الزاد · 0',exact:true}).waitFor();
  const removed=await page.evaluate(()=>JSON.parse(localStorage.getItem('pdf-athat-zadi-v1:pdf-athat-v1')));
  assert.deepEqual(removed.plans[0],s);assert.equal(removed.plans[1].books.length,0);
  await click('＋ إضافة كتاب إلى الورد');
  await dialog.getByLabel('صفحة البداية',{exact:true}).waitFor();
  await click('إلغاء');
  await dialog.getByRole('heading',{name:'الكتب في الزاد · 0',exact:true}).waitFor();
  await click('حذف الورد');
  await dialog.getByRole('heading',{name:'أورادي اليوم',exact:true}).waitFor();
  await click('＋ إضافة ورد جديد');assert.equal(await dialog.getByLabel('اسم الورد',{exact:true}).inputValue(),'الورد الثاني');
  await click('إلغاء');await click('رحلتي مع القراءة');await dialog.getByRole('heading',{name:'الإنجازات',exact:true}).waitFor();await dialog.locator('.zadi-calendar-day').first().waitFor();
  await click('جميع الأوراد');await click('دفتر الفوائد');await dialog.getByLabel('البحث في دفتر الفوائد',{exact:true}).fill('اختبار الفائدة');await dialog.getByText('اختبار الفائدة',{exact:true}).waitFor();
  await click('جميع الأوراد');await click('المكتبة');assert.equal(await page.locator('#libraryCards .zadi-smart-book').count(),1);
  console.log('PASS: real PDF preview, 3-book sequence, saved note, restart/resume, and six-page export');
 }catch(error){if(page)try{fs.mkdirSync(path.join(root,'test-results'),{recursive:true});await page.screenshot({path:path.join(root,'test-results','zadi-failure.png')})}catch{}throw error}
 finally{if(instance)await instance.close().catch(()=>{});fs.rmSync(temp,{recursive:true,force:true})}
}
run().catch(e=>{console.error(e);process.exitCode=1});
