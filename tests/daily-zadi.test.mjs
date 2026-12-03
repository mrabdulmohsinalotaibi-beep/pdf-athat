import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
const app=readFileSync(new URL('../app-v2.js',import.meta.url),'utf8');
const source=app.slice(app.indexOf('// Zadi: account-scoped'));
const expr=source.match(/const range=\(b\)=>([^;\n]+);/)[1];
const range=Function('b','return '+expr);
test('independent start pages and daily quotas',()=>{
 const books=[{id:'a',next:13,end:100,quota:2},{id:'b',next:9,end:80,quota:2},{id:'c',next:30,end:90,quota:2}];
 assert.deepEqual(books.map(range).map(({from,to})=>[from,to]),[[13,14],[9,10],[30,31]]);
 for(const b of books)b.next+=2;
 assert.deepEqual(books.map(range).map(({from,to})=>[from,to]),[[15,16],[11,12],[32,33]]);
});
test('last page never exceeds chosen end',()=>{
 assert.deepEqual(range({id:'a',next:30,end:30,quota:9}),{id:'a',from:30,to:30,read:0});
});
test('Zadi module parses and keeps original document storage separate',()=>{
 assert.doesNotThrow(()=>Function(source));
 assert.match(source,/pdf-athat-zadi-v1:"\+db\.name/);
 assert.match(app,/x\.read\+\+;const before=b\.next;b\.next=Math\.max\(b\.next,n\+1\)/);
 assert.match(source,/await out\.copyPages\(source/);
 assert.match(source,/localStorage\.setItem\(key,JSON\.stringify\(next\)\)/);
});

const helpers=app.slice(app.indexOf('// Zadi backup helpers:'),app.indexOf('// Zadi: account-scoped'));
const {validateZadiBackup,mergeZadiBackup,zadiName,zadiCompleted,zadiEncouragement,zadiPageAt,zadiResumeIndex,zadiAdvanceProgress,zadiCollection,zadiNewPlan,zadiTodayItems,validateZadiCollection,mergeZadiCollection,zadiDefaultName,zadiNextNumber,zadiRemoveBook,zadiDuration,zadiRemainingDays,zadiQuota,zadiApplyBookEdit,zadiDateAdd,zadiPrepareBooks,zadiCycles,zadiExtendSession,zadiDefer,zadiStats,zadiEstimate,zadiPrayer,zadiPrayerDue,zadiValidHighlight}=Function(helpers+'return {validateZadiBackup,mergeZadiBackup,zadiName,zadiCompleted,zadiEncouragement,zadiPageAt,zadiResumeIndex,zadiAdvanceProgress,zadiCollection,zadiNewPlan,zadiTodayItems,validateZadiCollection,mergeZadiCollection,zadiDefaultName,zadiNextNumber,zadiRemoveBook,zadiDuration,zadiRemainingDays,zadiQuota,zadiApplyBookEdit,zadiDateAdd,zadiPrepareBooks,zadiCycles,zadiExtendSession,zadiDefer,zadiStats,zadiEstimate,zadiPrayer,zadiPrayerDue,zadiValidHighlight}')();
const fixture=()=>({books:[{id:'old',name:'كتاب',start:13,end:40,next:15,quota:2,paused:false}],days:[1,2],time:'08:30',sessions:{'2026-12-02':{items:[{id:'old',from:13,to:14,read:2}]}},notes:[{id:'old',page:13,text:'فائدة',date:'2026-12-02'}]});
test('backup restores independent start, progress, notes and session references',()=>{
 const incoming=validateZadiBackup(fixture(),new Set(['old']));
 const restored=mergeZadiBackup(null,incoming,new Map([['old','new']]));
 assert.equal(restored.books[0].id,'new');
 assert.equal(restored.books[0].start,13);
 assert.equal(restored.books[0].next,15);
 assert.equal(restored.notes[0].id,'new');
 assert.deepEqual(restored.sessions['2026-12-02'].items,[{id:'new',from:13,to:14,read:2}]);
 assert.equal(restored.time,'08:30');
});
test('restore preserves existing plan and remaps restored IDs',()=>{
 const current=fixture(),incoming=validateZadiBackup(fixture(),new Set(['old']));
 const result=mergeZadiBackup(current,incoming,new Map([['old','copy']]));
 assert.deepEqual(result.books.map(x=>x.id),['old','copy']);
 assert.deepEqual(result.sessions['2026-12-02'].items.map(x=>x.id),['old','copy']);
 assert.equal(current.books.length,1);
});
test('reject invalid ranges and prototype pollution keys; drop unavailable PDF references',()=>{
 const invalid=fixture();invalid.sessions['2026-12-02'].items[0].read=3;
 assert.throws(()=>validateZadiBackup(invalid,new Set(['old'])));
 const unsafe=fixture();unsafe.sessions=JSON.parse('{"__proto__":{"items":[]}}');
 assert.throws(()=>validateZadiBackup(unsafe,new Set(['old'])));
 const filtered=validateZadiBackup(fixture(),new Set());
 assert.equal(filtered.books.length,0);assert.equal(filtered.notes.length,0);assert.equal(Object.keys(filtered.sessions).length,0);
});

test('Zadi is a virtual book in the library with a dedicated page, not a modal',()=>{
 assert.match(app,/for\(const smartCard of smartCards\)frag\.append\(smartCard\)/);
 assert.match(source,/node\("main",undefined,"zadi-page"\)/);
 assert.match(source,/dialog\.id="dailyZadiPage"/);
 assert.doesNotMatch(source,/dialog\.showModal\(/);
 assert.match(source,/openBook\.onclick=\(\)=>open\(true,false,s\.id\)/);
 assert.match(source,/footer\.replaceChildren\(controls\);footer\.hidden=false/);
 assert.match(source,/document\.documentElement\.classList\.remove\("zadi-page-open"\)/);
});

test('custom Zadi title is validated and preserved in encrypted backup restoration',()=>{
 const input=fixture();input.name='  زاد المعرفة  ';input.sessions['2026-12-02'].celebrated=true;
 const validated=validateZadiBackup(input,new Set(['old']));
 assert.equal(validated.name,'زاد المعرفة');
 assert.equal(zadiName('  '),'زادي اليومي');
 assert.equal(zadiName('x'.repeat(100)).length,80);
 const restored=mergeZadiBackup(null,validated,new Map([['old','new']]));
 assert.equal(restored.name,'زاد المعرفة');assert.equal(restored.sessions['2026-12-02'].celebrated,true);
 assert.equal(mergeZadiBackup({...fixture(),name:'اسمي الحالي'},validated,new Map([['old','copy']])).name,'اسمي الحالي');
});
test('encouragement is meaningful only on completed nonempty reading sessions',()=>{
 assert.equal(zadiCompleted({items:[]}),false);
 assert.equal(zadiCompleted({items:[{from:13,to:14,read:1}]}),false);
 assert.equal(zadiCompleted({items:[{from:13,to:14,read:2}]}),true);
 assert.notEqual(zadiEncouragement('2026-12-02'),zadiEncouragement('2026-12-03'));
 assert.match(app,/if\(zadiCompleted\(session\)&&!session\.celebrated&&!session\.deferred\)/);
 assert.match(source,/manage\.onclick=\(\)=>open\(false,true,s\.id\)/);
});

test('navigation spans all book ranges in both directions',()=>{
 const session={items:[{id:'a',from:13,to:14,read:2},{id:'b',from:9,to:10,read:1},{id:'c',from:30,to:31,read:0}]};
 assert.deepEqual(Array.from({length:6},(_,i)=>zadiPageAt(session,i).page),[13,14,9,10,30,31]);
 assert.equal(zadiResumeIndex(session),3);
 assert.equal(zadiPageAt(session,-1),null);assert.equal(zadiPageAt(session,6),null);
 assert.equal(zadiPageAt(session,2).item.id,'b');
});
test('rereading cannot inflate statistics, skip pages or change tomorrow start',()=>{
 const s=fixture(),day='2026-12-02';s.sessions[day].items[0].read=0;s.books[0].next=13;
 assert.throws(()=>zadiAdvanceProgress(s,day,'old',14));
 assert.equal(zadiAdvanceProgress(s,day,'old',13),false);
 assert.equal(zadiAdvanceProgress(s,day,'old',13),false);
 assert.equal(s.books[0].next,14);
 assert.equal(zadiAdvanceProgress(s,day,'old',14),true);
 const completed=JSON.stringify(s);
 for(let i=0;i<3;i++){assert.equal(zadiResumeIndex(s.sessions[day]),0);assert.equal(zadiAdvanceProgress(s,day,'old',13),false);assert.equal(zadiAdvanceProgress(s,day,'old',14),false)}
 assert.equal(JSON.stringify(s),completed);assert.equal(s.books[0].next,15);
});

test('library home offers Zadi setup and direct reading shortcuts',()=>{
 const html=readFileSync(new URL('../index.html',import.meta.url),'utf8');
 assert.match(html,/id="libraryQuickZadi"[^>]*>＋ إضافة ورد/);
 assert.match(html,/id="libraryQuickZadiRead"[^>]*>▤ قراءة زاد اليوم/);
 assert.match(source,/quickAdd\.onclick=\(\)=>open\(false,false,null,true\)/);
 assert.match(source,/quickRead\.onclick=\(\)=>open\(false\)/);
});

test('legacy plan is preserved exactly and the next plan is independent',()=>{
 const old=fixture();old.name='الورد اليومي';const collection=zadiCollection(old);
 assert.equal(collection.plans[0].name,old.name);assert.deepEqual(collection.plans[0].books,old.books);assert.deepEqual(collection.plans[0].sessions,old.sessions);assert.deepEqual(collection.plans[0].notes,old.notes);
 const second=zadiNewPlan(collection,{color:'#465B4A'},null,'second');
 assert.equal(second.name,'الورد الثاني');assert.equal(second.books.length,0);
 second.books.push({...old.books[0],next:13});second.sessions['2026-12-02']={items:[{id:'old',from:13,to:14,read:0}]};
 zadiAdvanceProgress(second,'2026-12-02','old',13);
 assert.equal(collection.plans[0].books[0].next,15);assert.equal(second.books[0].next,14);
 const copy=zadiNewPlan(collection,{},collection.plans[0],'copy');
 assert.equal(copy.name,'الورد الثالث');assert.equal(copy.books[0].next,13);assert.deepEqual(copy.sessions,{});assert.deepEqual(copy.notes,[]);
 collection.plans.splice(1,1);assert.equal(zadiNewPlan(collection,{},null,'fourth').name,'الورد الثاني');
});
test('multi-plan backup preserves separate history and remaps books independently',()=>{
 const col=zadiCollection(fixture());const p=zadiNewPlan(col,{name:'ثقافة',color:'#394F64'},col.plans[0],'second');p.archived=true;
 const validated=validateZadiCollection(col,new Set(['old']));
 const restored=mergeZadiCollection(null,validated,new Map([['old','new']]));
 assert.equal(restored.plans.length,2);assert.equal(restored.plans[0].books[0].next,15);assert.equal(restored.plans[1].books[0].next,13);assert.equal(restored.plans[1].archived,true);assert.equal(restored.plans[1].color,'#394F64');
 assert.equal(restored.plans[0].notes[0].id,'new');assert.equal(restored.plans[1].books[0].id,'new');assert.deepEqual(restored.plans[1].sessions,{});
});
test('paused and archived plans do not schedule new reading, and ordinal numbering is stable',()=>{
 const col=zadiCollection(fixture()),p=col.plans[0];
 p.paused=true;assert.deepEqual(zadiTodayItems(p,'2026-12-03',2),[]);
 p.paused=false;p.archived=true;assert.deepEqual(zadiTodayItems(p,'2026-12-03',2),[]);
 assert.equal(zadiDefaultName(11),'الورد رقم 11');assert.equal(zadiDefaultName(2),'الورد الثاني');
});

test('fixed duration distributes only the selected pages across reading days',()=>{
 const p={duration:{mode:'fixed',days:10,start:'2026-12-03'},days:[0,1,2,3,4,5,6],books:[{id:'a',next:13,end:112,quota:2},{id:'b',next:9,end:58,quota:2}],sessions:{}};
 assert.deepEqual(zadiTodayItems(p,'2026-12-03',4).map(x=>[x.from,x.to]),[[13,22],[9,13]]);
 assert.equal(zadiRemainingDays(p,'2026-12-03'),10);
 p.books[0].next=23;p.books[1].next=14;
 assert.equal(zadiRemainingDays(p,'2026-12-05'),8);
 assert.equal(zadiQuota(p,p.books[0],'2026-12-05'),12);
 assert.equal(zadiQuota(p,p.books[1],'2026-12-05'),6);
 p.sessions['2026-12-05']={items:[{id:'a',from:23,to:34,read:2}]};
 p.duration.days=30;
 assert.deepEqual(zadiTodayItems(p,'2026-12-05',6),p.sessions['2026-12-05'].items);
});
test('rest days are excluded, open mode retains manual quota and overdue never skips',()=>{
 const b={id:'a',next:30,end:34,quota:2},p={duration:{mode:'fixed',days:3,start:'2026-12-03'},days:[0,1,2,3,4],books:[b],sessions:{}};
 assert.equal(zadiRemainingDays(p,'2026-12-06'),2);
 assert.deepEqual(zadiTodayItems(p,'2026-12-04',5),[]);
 assert.equal(zadiRemainingDays(p,'2026-12-08'),0);
 assert.equal(zadiQuota(p,b,'2026-12-08'),2);
 p.duration={mode:'open'};assert.equal(zadiQuota(p,b,'2026-12-08'),2);
 assert.equal(zadiQuota(p,{...b,next:35},'2026-12-08'),0);
 assert.equal(zadiDateAdd('2026-12-31',1),'2027-01-01');
 assert.throws(()=>zadiDuration({mode:'fixed',days:0}));
 assert.throws(()=>zadiDuration({mode:'fixed',days:10,start:'2026-02-30'}));
});
test('duration settings survive backups and a copied ward gets an independent start',()=>{
 const col=zadiCollection(fixture());const original=col.plans[0];
 original.duration={mode:'fixed',days:30,start:'2026-12-01'};
 const copy=zadiNewPlan(col,{},original,'copy');
 assert.deepEqual(copy.duration,{mode:'fixed',days:30,start:null});
 const validated=validateZadiCollection(col,new Set(['old']));
 const restored=mergeZadiCollection(null,validated,new Map([['old','new']]));
 assert.deepEqual(restored.plans[0].duration,original.duration);
 assert.deepEqual(restored.plans[1].duration,copy.duration);
 assert.deepEqual(zadiDuration(undefined),{mode:'open'});
});

test('duration selection fields provide stable accessible names',()=>{
 assert.match(source,/control\.setAttribute\("aria-label",txt\)/);
 assert.match(source,/field\("نوع مدة الورد",mode\)/);
 assert.match(source,/field\("عدد أيام القراءة",days\)/);
});

test('deleting all wards resets numbering, gaps are reused and archived wards are reserved',()=>{
 const col=zadiCollection(fixture());col.nextNumber=99;col.plans=[];
 assert.equal(zadiNextNumber(col),1);
 const a=zadiNewPlan(col,{},null,'a'),b=zadiNewPlan(col,{},null,'b');
 assert.equal(a.name,'الورد الأول');assert.equal(b.name,'الورد الثاني');
 a.archived=true;assert.equal(zadiNextNumber(col),3);
 col.plans=col.plans.filter(p=>p.id!=='a');
 assert.equal(zadiNewPlan(col,{},null,'c').name,'الورد الأول');
 assert.equal(b.number,2);
});
test('removing books keeps completed pages, notes and other plans intact',()=>{
 const col=zadiCollection(fixture()),p=col.plans[0],copy=zadiNewPlan(col,{},p,'copy');
 p.sessions['2026-12-03']={items:[{id:'old',from:15,to:18,read:1}]};
 zadiRemoveBook(p,'old','2026-12-03');
 assert.equal(p.books.length,0);
 assert.deepEqual(p.sessions['2026-12-03'].items,[{id:'old',from:15,to:15,read:1}]);
 assert.equal(p.sessions['2026-12-02'].items[0].read,2);assert.equal(p.notes.length,1);
 assert.equal(copy.books.length,1);
 copy.sessions['2026-12-03']={items:[{id:'old',from:13,to:14,read:0}]};
 zadiRemoveBook(copy,'old','2026-12-03');assert.equal(copy.sessions['2026-12-03'],undefined);
});
test('properties expose direct add/remove book buttons and return to properties',()=>{
 assert.match(source,/btn\("＋ إضافة كتاب إلى الورد",\(\)=>editBook\(null,properties\)/);
 assert.match(source,/btn\("حذف من الورد",\(\)=>removeBook\(b.id,properties\)/);
 assert.match(source,/change\(s=>zadiRemoveBook\(s,id,today\(\)\)\)/);
 assert.match(source,/name\.value=zadiDefaultName\(ordinal\)/);
});

test('repeat cycles restart only on a later day, and never on rereading',()=>{
 const p=fixture();p.days=[0,1,2,3,4,5,6];const b=p.books[0];b.finishMode='repeat';b.end=15;b.next=15;
 p.sessions['2026-12-03']={items:[{id:'old',from:15,to:15,read:0}]};
 assert.equal(zadiAdvanceProgress(p,'2026-12-03','old',15),true);
 assert.equal(b.cycles,1);assert.equal(b.next,16);assert.equal(zadiAdvanceProgress(p,'2026-12-03','old',15),false);assert.equal(b.cycles,1);
 assert.equal(zadiPrepareBooks(p,'2026-12-03').length,0);
 assert.equal(zadiTodayItems(p,'2026-12-04',5)[0].from,13);assert.equal(b.next,16);
});
test('extra pages and postponement do not skip or double count pages',()=>{
 const p=fixture();p.days=[0,1,2,3,4,5,6];const d='2026-12-02';
 zadiExtendSession(p,d,'old',3);assert.equal(p.sessions[d].items[0].to,17);assert.equal(p.books[0].next,15);
 assert.equal(zadiAdvanceProgress(p,d,'old',15),false);assert.equal(p.books[0].next,16);
 zadiDefer(p,d);assert.equal(p.sessions[d].items[0].to,15);assert.equal(p.sessions[d].deferred,true);
 assert.equal(zadiTodayItems(p,'2026-12-03',4)[0].from,16);assert.throws(()=>zadiExtendSession(p,d,'old',2));
 const stats=zadiStats([p]);assert.equal(stats.pages,3);assert.equal(stats.days[d].completed,0);assert.equal(stats.days[d].deferred,1);
});
test('statistics and forecast count actual dates and exclude rest days',()=>{
 const p=fixture();p.days=[4,6];p.books[0].next=13;p.books[0].end=16;
 assert.equal(zadiEstimate(p,p.books[0],'2026-12-03'),'2026-12-05');
 p.sessions['2026-12-03']={items:[{id:'old',from:15,to:15,read:1}]};
 assert.equal(zadiStats([p]).pages,3);assert.equal(zadiStats([p]).bestStreak,2);assert.equal(zadiStats([p],'2026-12-03','2026-12-03').pages,1);
});
test('prayer reminders require current daily timings and respect the offset',()=>{
 const s={day:'2026-12-03',times:{Fajr:320}},p={key:'Fajr',offset:15};
 assert.equal(zadiPrayerDue(p,s,'2026-12-03','05:34'),false);
 assert.equal(zadiPrayerDue(p,s,'2026-12-03','05:35'),true);
 assert.equal(zadiPrayerDue(p,s,'2026-12-04','06:00'),false);
 assert.equal(zadiPrayer({key:'unknown'}),null);
});
test('backup restores cycles, priority, categorized notes, highlights and prayer setting',()=>{
 const p=fixture();p.books[0].cycles=2;p.books[0].finishMode='repeat';p.books[0].completedOn='2026-12-01';p.priority=1;p.prayer={key:'Fajr',offset:10};p.notes[0].category='تدبر';
 p.highlights=[{id:'old',page:13,x:.1,y:.1,w:.2,h:.1},{id:'old',page:13,x:.8,y:.1,w:.5,h:.1}];
 const col=zadiCollection(p);const restored=mergeZadiCollection(null,validateZadiCollection(col,new Set(['old'])),new Map([['old','new']])).plans[0];
 assert.equal(restored.books[0].cycles,2);assert.equal(restored.books[0].finishMode,'repeat');assert.equal(restored.priority,1);
 assert.deepEqual(restored.prayer,p.prayer);assert.equal(restored.notes[0].category,'تدبر');assert.equal(restored.highlights.length,1);assert.equal(restored.highlights[0].id,'new');assert.equal(zadiValidHighlight(p.highlights[1]),false);
});

test('WebKit byte storage preserves original PDF content and older Blob records',async()=>{
 const code=app.slice(app.indexOf('function localPdfDocument(record)'),app.indexOf('const getAll=async s=>'));
 const make=Function('navigator',code+'return {localPdfDocument,localPdfByteStorage,localPdfStorageRecord}');
 const webkit=make({userAgent:'AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15'});
 const chrome=make({userAgent:'AppleWebKit/537.36 Chrome/130.0.0.0'});
 const bytes=new Uint8Array([37,80,68,70,45,1,2,3]);
 const original={id:'test',file:new Blob([bytes],{type:'application/pdf'}),lastPage:13};
 const stored=await webkit.localPdfStorageRecord(original);
 assert.ok(stored.file instanceof ArrayBuffer);
 const restored=webkit.localPdfDocument(stored);
 assert.deepEqual(new Uint8Array(await restored.file.arrayBuffer()),bytes);
 assert.equal(restored.lastPage,13);assert.equal(original.file instanceof Blob,true);
 assert.equal(webkit.localPdfDocument(original),original);
 assert.equal(await chrome.localPdfStorageRecord(original),original);
 assert.ok((await chrome.localPdfStorageRecord(original,true)).file instanceof ArrayBuffer);
});

test('fixed duration permits a manual quota and restoring automatic calculation',()=>{
 const p=fixture();p.duration={mode:'fixed',days:10,start:null};const b=p.books[0];
 b.next=13;b.end=62;assert.equal(zadiQuota(p,b,'2026-12-03'),5);
 zadiApplyBookEdit(p,'old','2026-12-03',{start:3,end:62,quota:7,manualQuota:true,finishMode:'finish'});
 assert.equal(b.next,3);assert.equal(zadiQuota(p,b,'2026-12-03'),7);
 const restored=mergeZadiCollection(null,validateZadiCollection(zadiCollection(p),new Set(['old'])),new Map([['old','old']])).plans[0];
 assert.equal(restored.books[0].manualQuota,true);assert.equal(zadiQuota(restored,restored.books[0],'2026-12-03'),7);
 zadiApplyBookEdit(p,'old','2026-12-03',{start:3,end:62,quota:6,manualQuota:false,finishMode:'finish'});
 assert.equal(zadiQuota(p,b,'2026-12-03'),6);
});
test('editing a resume page preserves read history and changes only pending reading',()=>{
 const p=fixture(),day='2026-12-02';const b=p.books[0];
 p.sessions[day]={items:[{id:'old',from:13,to:16,read:0}]};b.next=13;
 const edit=(start,quota)=>zadiApplyBookEdit(p,'old',day,{start,end:40,quota,manualQuota:true,finishMode:'finish'});
 edit(20,4);assert.deepEqual(p.sessions[day].items[0],{id:'old',from:20,to:23,read:0});
 zadiAdvanceProgress(p,day,'old',20);edit(21,6);assert.deepEqual(p.sessions[day].items[0],{id:'old',from:20,to:25,read:1});
 edit(3,2);assert.equal(b.next,3);assert.deepEqual(p.sessions[day].items[0],{id:'old',from:20,to:20,read:1});
 p.days=[0,1,2,3,4,5,6];assert.equal(zadiTodayItems(p,'2026-12-03',4)[0].from,3);
 assert.equal(zadiStats([p]).pages,1);
});
