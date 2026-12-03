import * as pdfjs from "https://cdn.jsdelivr.net/npm/pdfjs-dist@5.4.394/build/pdf.min.mjs";
import {PDFDocument,rgb,StandardFonts} from "https://cdn.jsdelivr.net/npm/pdf-lib@1.17.1/+esm";
import {PDF_PART_LIMIT} from "./large-pdf-split.js";
pdfjs.GlobalWorkerOptions.workerSrc="https://cdn.jsdelivr.net/npm/pdfjs-dist@5.4.394/build/pdf.worker.min.mjs";
const $=id=>document.getElementById(id),c=$("pdfCanvas"),ink=$("inkCanvas"),ctx=ink.getContext("2d");
let readerMode="single",readerRTL=true,readerFlipBusy=false,readerZoom=1,continuousToken=0,readerQueue=[],readerWorking=false,readerObserver=null,readerNodes=[],readerSaveTimer=null,readerRenderKeys=new Set(),readerEditing=false,pdfiumDoc=null,pdfiumImport=null,inkVisible=true,db,pdf,active=null,page=1,scale=1,autoFit=true,tool="pointer",strokes=[],draft=null,renderTask=null,renderSeq=0,loadSeq=0,filter="all",libraryTab="all",libraryFolder="",libraryLayout="auto",librarySearch="",librarySort="date",libraryFoldersDefault=[],libraryCustomFolders=[],libraryThumbCache=new Map(),libraryThumbQueue=[],libraryThumbBusy=false,libraryThumbInFlight=new Set(),libraryThumbObserver=null,libraryDialogId=null,history=[],redo=[],nativeURL=null,searching=false,docBusy=false,fontMode="original",textRenderSeq=0;
let noticeTimer=null;
function tell(value){
 const message=$("message"),text=String(value||"");
 if(noticeTimer!==null){clearTimeout(noticeTimer);noticeTimer=null}
 message.textContent=text;
 message.hidden=!text;
 if(!text)return;
 // Success and informational notices should not obstruct reading indefinitely.
 const important=/^(تعذر|لم |فشل|خطأ|تحذير|لا يدعم|لم تُ|لم يتم)/.test(text);
 message.dataset.kind=important?"warning":"info";
 noticeTimer=setTimeout(()=>{message.hidden=true;noticeTimer=null},important?6500:2600);
}
$("message").addEventListener("click",()=>tell(""));
const isMobile=()=>innerWidth<=700;
const desktopReaderKey="pdf-athat-desktop-reader-v1";
const desktopReaderDefaults={view:"single",fit:"page",autoHide:true,expanded:true};
let desktopReaderSettings={...desktopReaderDefaults};
try{
 const stored=JSON.parse(localStorage.getItem(desktopReaderKey)||"null");
 if(stored&&typeof stored==="object")desktopReaderSettings={...desktopReaderDefaults,...stored};
 localStorage.setItem(desktopReaderKey,JSON.stringify(desktopReaderSettings));
}catch(error){console.warn("Reader settings storage unavailable",error)}
const isDesktopReader=()=>matchMedia("(min-width: 900px) and (pointer: fine)").matches;
const desktopSingle=()=>isDesktopReader()&&readerMode==="single"&&desktopReaderSettings.fit==="page";
function applyDesktopReader(){
 const enabled=isDesktopReader()&&desktopReaderSettings.expanded;
 $("viewer").classList.toggle("desktop-expanded",enabled);
 $("viewer").classList.toggle("desktop-auto-hide",enabled&&desktopReaderSettings.autoHide);
 $("viewer").classList.toggle("desktop-single",enabled&&desktopSingle());
 // Keep fit-to-page mode fixed; permit scrollbars only after explicit zoom.
 $("viewer").classList.toggle("reader-zoomed",enabled&&readerZoom>1.001&&!readerEditing);
}
function openDB(){return new Promise((ok,no)=>{const r=indexedDB.open(window.__pdfAccountId?"pdf-athat-account-"+window.__pdfAccountId:(window.__pdfGuestDBName||"pdf-athat-v1"),1);r.onupgradeneeded=()=>{if(!r.result.objectStoreNames.contains("documents"))r.result.createObjectStore("documents",{keyPath:"id"});if(!r.result.objectStoreNames.contains("strokes"))r.result.createObjectStore("strokes",{keyPath:"id"})};r.onsuccess=()=>ok(r.result);r.onerror=()=>no(r.error)})}
function tx(stores,mode,fn){return new Promise((ok,no)=>{const t=db.transaction(stores,mode);let result;const r=fn(t);if(r&&"onsuccess"in r)r.onsuccess=()=>result=r.result;t.oncomplete=()=>ok(result);t.onerror=e=>no(t.error||e.target?.error||Error("تعذر إكمال عملية التخزين المحلي"));t.onabort=()=>no(t.error||Error("Transaction aborted"))})}

// Keep the old Blob format readable; WebKit can store PDF bytes without Blob backing files.
function localPdfDocument(record){
 if(record?.file instanceof ArrayBuffer)return {...record,file:new Blob([record.file],{type:"application/pdf"})};
 return record;
}
const localPdfByteStorage=()=>/AppleWebKit/i.test(navigator.userAgent)&&!/Chrome\/|Chromium\/|Edg\/|OPR\//i.test(navigator.userAgent);
async function localPdfStorageRecord(record,force=false){
 if(record?.file instanceof Blob&&(force||localPdfByteStorage()))return {...record,file:await record.file.arrayBuffer()};
 return record;
}
const getAll=async s=>{const records=await tx(s,"readonly",t=>t.objectStore(s).getAll());return s==="documents"?records.map(localPdfDocument):records};
async function save(s,v){const record=s==="documents"?await localPdfStorageRecord(v):v;try{return await tx(s,"readwrite",t=>t.objectStore(s).put(record))}catch(error){if(s!=="documents"||!(record.file instanceof Blob)||!["UnknownError","DataCloneError"].includes(error?.name))throw error;const bytes=await localPdfStorageRecord(v,true);return tx(s,"readwrite",t=>t.objectStore(s).put(bytes))}}
const remove=(s,id)=>tx(s,"readwrite",t=>t.objectStore(s).delete(id));
// The upload timestamp is immutable: reading, annotating or renaming a book must not
// change the user-selected upload-date ordering. Legacy data never stored this field;
// the initial migration records its oldest available timestamp (previous 'updated').
const uploadTimestamp=d=>Number.isFinite(d.uploadedAt)&&d.uploadedAt>0?d.uploadedAt:Number.isFinite(d.createdAt)&&d.createdAt>0?d.createdAt:Number.isFinite(d.updated)&&d.updated>0?d.updated:0;
const compareLibraryFiles=(a,b)=>librarySort==="name"?a.name.localeCompare(b.name,"ar",{numeric:true,sensitivity:"base"})||uploadTimestamp(b)-uploadTimestamp(a):uploadTimestamp(b)-uploadTimestamp(a)||a.name.localeCompare(b.name,"ar",{numeric:true,sensitivity:"base"});
async function backfillLegacyUploadDates(){
 return new Promise((resolve,reject)=>{
  const transaction=db.transaction("documents","readwrite");
  const cursorRequest=transaction.objectStore("documents").openCursor();
  cursorRequest.onsuccess=()=>{
   const cursor=cursorRequest.result;if(!cursor)return;
   const doc=cursor.value;
   if(!Number.isFinite(doc.uploadedAt)||doc.uploadedAt<=0){doc.uploadedAt=uploadTimestamp(doc)||Date.now();cursor.update(doc)}
   cursor.continue();
  };
  cursorRequest.onerror=()=>reject(cursorRequest.error);
  transaction.oncomplete=()=>resolve();
  transaction.onerror=()=>reject(transaction.error);
  transaction.onabort=()=>reject(transaction.error||Error("تعذر تجهيز ترتيب المكتبة"));
 });
}
// A portable backup contains original PDF bytes and the independent writing layer.
const digestHex=async bytes=>Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes))).map(b=>b.toString(16).padStart(2,"0")).join("");
const bytesToBase64=async blob=>new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result).split(",")[1]);reader.onerror=()=>reject(reader.error);reader.readAsDataURL(blob)});
const base64ToBytes=value=>{const raw=atob(value);const bytes=new Uint8Array(raw.length);for(let i=0;i<raw.length;i++)bytes[i]=raw.charCodeAt(i);return bytes};

const backupCryptoVersion=1;
// Passwords never leave this browser. New backups use authenticated AES-GCM encryption.
// Existing plain .athatbackup files remain importable, with the original validations.
function backupPasswordDialog(mode){
 return new Promise(resolve=>{
  const dialog=document.createElement("dialog");dialog.className="backup-password-dialog";dialog.dir="rtl";
  const heading=document.createElement("h2");heading.textContent=mode==="create"?"حماية النسخة الاحتياطية":"فتح نسخة احتياطية مشفرة";
  const message=document.createElement("p");message.textContent=mode==="create"?"سيُشفّر ملف النسخة بكلمة مرور مستقلة. إذا نسيتها فلن نستطيع استعادة النسخة. احتفظ بها في مكان آمن.":"أدخل كلمة المرور التي استخدمتها عند إنشاء هذه النسخة المشفرة.";
  const password=document.createElement("input");password.type="password";password.autocomplete="new-password";password.placeholder="كلمة مرور النسخة الاحتياطية";password.setAttribute("aria-label","كلمة مرور النسخة الاحتياطية");password.minLength=10;password.required=true;
  const confirmInput=document.createElement("input");confirmInput.type="password";confirmInput.autocomplete="new-password";confirmInput.placeholder="تأكيد كلمة المرور";confirmInput.setAttribute("aria-label","تأكيد كلمة مرور النسخة");
  const status=document.createElement("p");status.setAttribute("role","status");status.className="backup-password-status";
  const buttons=document.createElement("div");buttons.className="backup-password-actions";
  const proceed=document.createElement("button");proceed.textContent=mode==="create"?"تشفير النسخة وحفظها":"فك التشفير";proceed.type="submit";proceed.className="primary-btn";
  const cancel=document.createElement("button");cancel.textContent="إلغاء";cancel.type="button";cancel.className="subtle-btn";
  const form=document.createElement("form");form.method="dialog";form.append(password);if(mode==="create")form.append(confirmInput);form.append(status);buttons.append(proceed,cancel);form.append(buttons);
  dialog.append(heading,message,form);document.body.append(dialog);
  const finish=value=>{if(dialog.open)dialog.close();dialog.remove();resolve(value)};
  cancel.onclick=()=>finish(null);
  dialog.addEventListener("cancel",event=>{event.preventDefault();finish(null)});
  form.onsubmit=event=>{event.preventDefault();if(password.value.length<10){status.textContent="استخدم كلمة مرور طويلة من 10 أحرف على الأقل.";return}if(mode==="create"&&password.value!==confirmInput.value){status.textContent="كلمتا المرور غير متطابقتين.";return}finish(password.value)};
  dialog.showModal();password.focus();
 });
}
const backupToB64=bytes=>{let text="";for(let i=0;i<bytes.length;i+=8192)text+=String.fromCharCode(...bytes.subarray(i,i+8192));return btoa(text)};
async function backupKey(password,salt,usages){
 const material=await crypto.subtle.importKey("raw",new TextEncoder().encode(password),"PBKDF2",false,["deriveKey"]);
 return crypto.subtle.deriveKey({name:"PBKDF2",salt,iterations:250000,hash:"SHA-256"},material,{name:"AES-GCM",length:256},false,usages);
}
async function encryptBackupText(text,password){
 const salt=crypto.getRandomValues(new Uint8Array(16)),iv=crypto.getRandomValues(new Uint8Array(12));
 const key=await backupKey(password,salt,["encrypt"]);
 const cipher=new Uint8Array(await crypto.subtle.encrypt({name:"AES-GCM",iv},key,new TextEncoder().encode(text)));
 return JSON.stringify({format:"PDF.ATHAT.encrypted-backup",version:backupCryptoVersion,algorithm:"AES-256-GCM",kdf:"PBKDF2-SHA256",iterations:250000,salt:backupToB64(salt),iv:backupToB64(iv),ciphertext:backupToB64(cipher)});
}
async function decodeBackupText(text){
 const payload=JSON.parse(text);
 if(payload?.format!=="PDF.ATHAT.encrypted-backup")return payload;
 if(payload.version!==1||payload.algorithm!=="AES-256-GCM"||payload.kdf!=="PBKDF2-SHA256"||payload.iterations!==250000||typeof payload.ciphertext!=="string"||payload.ciphertext.length>850000000)throw Error("صيغة النسخة المشفرة غير مدعومة");
 const salt=base64ToBytes(payload.salt),iv=base64ToBytes(payload.iv),cipher=base64ToBytes(payload.ciphertext);
 if(salt.length!==16||iv.length!==12||cipher.length<16)throw Error("النسخة المشفرة غير صالحة");
 const password=await backupPasswordDialog("open");if(password===null)throw Error("أُلغِي فتح النسخة المشفرة");
 try{const key=await backupKey(password,salt,["decrypt"]);const plain=await crypto.subtle.decrypt({name:"AES-GCM",iv},key,cipher);return JSON.parse(new TextDecoder().decode(plain))}
 catch{throw Error("كلمة المرور غير صحيحة أو ملف النسخة تالف")}
}

$("backupExport").onclick=async()=>{try{const docs=await getAll("documents"),notes=await getAll("strokes");const entries=[];for(const d of docs){entries.push({...d,file:{name:d.file.name||d.name,type:"application/pdf",base64:await bytesToBase64(d.file),sha256:await digestHex(await d.file.arrayBuffer())}})}const backup={format:"PDF.ATHAT.backup",version:3,folders:libraryCustomFolders,createdAt:new Date().toISOString(),documents:entries,strokes:notes,zadi:getZadiBackupForDocuments(docs)};const password=await backupPasswordDialog("create");if(password===null)return;const secure=await encryptBackupText(JSON.stringify(backup),password);const blob=new Blob([secure],{type:"application/octet-stream"});const saved=await saveBlob(blob,"PDF-ATHAT-SECURE-"+new Date().toISOString().slice(0,10)+".athatbackup");tell(saved?"تم حفظ نسخة مشفرة للمكتبة والكتابات وزادي اليومي. احتفظ بكلمة مرور النسخة في مكان آمن.":"أُلغِي حفظ النسخة الاحتياطية")}catch(e){console.error(e);tell("تعذر إنشاء النسخة الاحتياطية: "+(e.message||"خطأ غير معروف"))}};
$("backupImport").onchange=async e=>{const file=e.target.files?.[0];e.target.value="";if(!file)return;try{if(file.size>600*1024*1024)throw Error("حجم النسخة كبير جدًا");const backup=await decodeBackupText(await file.text());if(backup.format!=="PDF.ATHAT.backup"||![1,2,3].includes(backup.version)||!Array.isArray(backup.documents)||!Array.isArray(backup.strokes))throw Error("ملف النسخة الاحتياطية غير صالح");if(backup.documents.length>5000||backup.strokes.length>300000)throw Error("النسخة تتجاوز الحدود المقبولة");const docs=[];for(const d of backup.documents){if(typeof d.id!=="string"||typeof d.name!=="string"||typeof d.file?.base64!=="string")throw Error("مستند غير صالح");const bytes=base64ToBytes(d.file.base64);if(bytes.length>75*1024*1024||!new TextDecoder("latin1").decode(bytes.slice(0,1024)).includes("%PDF-"))throw Error("مستند PDF غير صالح في النسخة");if(backup.version>=2&&typeof d.file.sha256!=="string")throw Error("النسخة الجديدة تفتقد بصمة حماية الملف: "+d.name);if(d.file.sha256!==undefined&&typeof d.file.sha256!=="string")throw Error("بصمة ملف غير صالحة: "+d.name);if(d.file.sha256&&(!/^[a-f0-9]{64}$/i.test(d.file.sha256)||(await digestHex(bytes)).toLowerCase()!==d.file.sha256.toLowerCase()))throw Error("فشل التحقق من سلامة الملف: "+d.name);docs.push({...d,uploadedAt:uploadTimestamp(d)||Date.now(),file:new File([bytes],d.file.name||d.name,{type:"application/pdf"})})}const ids=new Set(docs.map(d=>d.id));if(ids.size!==docs.length)throw Error("معرفات مستندات مكررة");const noteIds=new Set();for(const note of backup.strokes){if(!ids.has(note.documentId)||typeof note.id!=="string"||!Number.isInteger(note.page)||note.page<1||!Array.isArray(note.points)||noteIds.has(note.id)||note.points.length>200000||!note.points.every(p=>Array.isArray(p)&&p.length===2&&p.every(v=>Number.isFinite(v)&&v>=0&&v<=1)))throw Error("تعليق غير صالح أو مكرر في النسخة");noteIds.add(note.id)}const existingDocs=await getAll("documents"),existingNotes=await getAll("strokes");const takenDocs=new Set(existingDocs.map(d=>d.id)),takenNotes=new Set(existingNotes.map(n=>n.id));const originalIds=new Set(docs.map(d=>d.id));for(const note of backup.strokes){if(!originalIds.has(note.documentId))throw Error("تعليق بلا مستند مرتبط")};const remap=new Map();for(const d of docs){const old=d.id;while(takenDocs.has(d.id))d.id=crypto.randomUUID();remap.set(old,d.id);takenDocs.add(d.id)}const zadiIncoming=backup.zadi===undefined?null:validateZadiCollection(backup.zadi,originalIds);const zadiKey="pdf-athat-zadi-v1:"+db.name;const zadiRaw=zadiIncoming?localStorage.getItem(zadiKey):null;const zadiExisting=zadiRaw?validateZadiCollection(JSON.parse(zadiRaw),new Set(existingDocs.map(d=>d.id))):null;const incomingNotes=backup.strokes.map(note=>{const copy={...note,documentId:remap.get(note.documentId)};while(takenNotes.has(copy.id))copy.id=crypto.randomUUID();takenNotes.add(copy.id);return copy});if(new Set(incomingNotes.map(n=>n.id)).size!==incomingNotes.length)throw Error("تعليقات مكررة في النسخة");if(!confirm("سيتم إضافة "+docs.length+" مستند و"+incomingNotes.length+" تعليق دون استبدال المستندات الحالية. هل تريد المتابعة؟"))return;const storageDocs=await Promise.all(docs.map(d=>localPdfStorageRecord(d)));await new Promise((resolve,reject)=>{const transaction=db.transaction(["documents","strokes"],"readwrite");transaction.oncomplete=resolve;transaction.onerror=e=>reject(transaction.error||e.target?.error||Error("فشلت عملية الاستعادة"));transaction.onabort=()=>reject(transaction.error||Error("فشلت عملية الاستعادة"));for(const d of storageDocs)transaction.objectStore("documents").add(d);for(const note of incomingNotes)transaction.objectStore("strokes").add(note)});let zadiWarning=false;if(zadiIncoming){try{const latest=localStorage.getItem(zadiKey);const current=latest?validateZadiCollection(JSON.parse(latest),new Set(existingDocs.map(d=>d.id))):zadiExisting;localStorage.setItem(zadiKey,JSON.stringify(mergeZadiCollection(current,zadiIncoming,remap)))}catch(error){console.error("Zadi restore",error);zadiWarning=true}}strokes=await getAll("strokes");if(backup.version>=3&&Array.isArray(backup.folders)){libraryCustomFolders=Array.from(new Set([...libraryCustomFolders,...backup.folders.filter(n=>typeof n==="string"&&n.trim().length<=40).map(n=>n.trim())]));saveFolders()}await refresh();showLibrary();tell(zadiWarning?"تمت استعادة الكتب والتعليقات، لكن تعذر حفظ خطة زادي. احتفظ بالنسخة الاحتياطية.":"اكتملت استعادة النسخة الاحتياطية. افتح مستندًا من المكتبة")}catch(error){console.error(error);tell("تعذرت الاستعادة: "+(error.message||"الملف غير صالح"))}};
function setImmersive(on){if(on){document.documentElement.classList.add("reader-open");$("viewer").classList.remove("immersive");closePanel();toggleSidebar(false)}else{$("viewer").classList.remove("immersive")}}
$("revealControls").onclick=()=>setImmersive(false);$("hideControls").onclick=()=>setImmersive(true);
function toggleSidebar(on){$("sidebar").classList.remove("open");$("backdrop").hidden=true;$("libraryToggle").setAttribute("aria-expanded","false");if(on){if(active)closeDocument();else showLibrary()}}
$("backdrop").onclick=()=>toggleSidebar(false);$("libraryToggle").onclick=()=>toggleSidebar(true);$("closeLibrary").onclick=()=>toggleSidebar(false);$("backToHome").onclick=()=>toggleSidebar(true);$("bottomFiles").onclick=()=>toggleSidebar(true);
const appearanceModes=["light","dark","sketch"];
function applyAppearance(mode){
 if(mode==="ocean")mode="sketch"; // Upgrade saved old blue-theme preference.
 if(!appearanceModes.includes(mode))mode="light";
 document.documentElement.classList.toggle("dark",mode==="dark");
 document.documentElement.classList.toggle("ocean",false);
 document.documentElement.classList.toggle("sketch",mode==="sketch");
 localStorage.setItem("athat-theme",mode);
 const labels={light:"رملي فاتح",dark:"داكن",sketch:"المرسمة الرصاصية"};
 const glyphs={light:"☀",dark:"☾",sketch:"✎"};
 const toggle=$("themeToggle");
 toggle.textContent=glyphs[mode];
 toggle.title="المظهر الحالي: "+labels[mode]+"؛ اضغط لتغيير الوضع واللون";
 toggle.setAttribute("aria-label",toggle.title);
 $("manageTheme").value=mode;
}
$("themeToggle").onclick=()=>{
 const current=localStorage.getItem("athat-theme")||"light";
 applyAppearance(appearanceModes[(appearanceModes.indexOf(current)+1)%appearanceModes.length]);
};
applyAppearance(localStorage.getItem("athat-theme")||"light");
async function refresh(){let docs=await getAll("documents");$("count").textContent=docs.filter(d=>!d.deleted).length;docs=docs.filter(d=>filter==="trash"?d.deleted:!d.deleted&&(filter==="fav"?d.favorite:true)).sort(compareLibraryFiles);$("library").replaceChildren();for(const d of docs){const row=document.createElement("div");row.className="doc"+(active?.id===d.id?" selected":"");const open=document.createElement("button");open.className="open";open.textContent=d.name;open.title=d.name;open.onclick=async()=>{if(d.deleted){d.deleted=false;await save("documents",d);await refresh()}else{toggleSidebar(false);await activate(d)}};const fav=document.createElement("button");fav.className="mini-star";fav.textContent=d.favorite?"★":"☆";fav.title="المفضلة";fav.onclick=async()=>{d.favorite=!d.favorite;await save("documents",d);refresh()};const del=document.createElement("button");del.className="delete";del.textContent=d.deleted?"↶":"×";del.title=d.deleted?"استعادة":"نقل للمحذوفات";del.onclick=async()=>{d.deleted=!d.deleted;await save("documents",d);if(d.deleted&&active?.id===d.id)closeDocument();refresh()};row.append(open,fav,del);$("library").append(row)}await renderLibrary()}

/* IndexedDB is kept unchanged; folders are stored as per-document labels and portable backups. */
const folderStorageKey="pdfathat-folders"+(window.__pdfAccountId?":"+window.__pdfAccountId:(window.__pdfGuestDBName&&window.__pdfGuestDBName!=="pdf-athat-v1"?":"+window.__pdfGuestDBName:""));
try{const f=JSON.parse(localStorage.getItem(folderStorageKey)||"[]");if(Array.isArray(f))libraryCustomFolders=f.filter(x=>typeof x==="string"&&x.trim()&&x.length<41)}catch(e){console.warn(e)}
const folderList=()=>[...new Set(libraryCustomFolders)];
const saveFolders=()=>{try{localStorage.setItem(folderStorageKey,JSON.stringify(libraryCustomFolders))}catch(e){console.warn(e)}};
function libNode(tag,cls,txt){const n=document.createElement(tag);if(cls)n.className=cls;if(txt!==undefined)n.textContent=txt;return n}
function showLibrary(){if(active){closeDocument();return}document.documentElement.classList.remove("reader-open");$("viewer").hidden=true;$("welcome").hidden=true;$("libraryPage").hidden=false;$("sidebar").classList.remove("open");$("backdrop").hidden=true;void renderLibrary()}
function updateOverviewQuickSelection(){
 const state={libraryAllShortcut:libraryTab==="all"&&!libraryFolder,libraryFoldersShortcut:libraryTab==="all"&&!!libraryFolder,libraryBookmarksShortcut:libraryTab==="bookmarks",libraryFavShortcut:libraryTab==="fav"};
 for(const [id,selected] of Object.entries(state)){
  const el=$(id);if(!el)continue;
  el.classList.toggle("selected",selected);
  el.setAttribute("aria-pressed",String(selected));
 }
}
function librarySelect(tab,folder=""){
 libraryTab=tab;libraryFolder=folder;
 for(const [id,t]of [["libraryTabAll","all"],["libraryTabRecent","recent"],["libraryTabBookmarks","bookmarks"],["libraryTabFav","fav"],["libraryTabManage","manage"]])$(id).classList.toggle("selected",tab===t);
 updateOverviewQuickSelection();
 return renderLibrary();
}
async function openLibraryQuick(tab,section){
 // Filters use the same IndexedDB library and never alter saved files.
 await librarySelect(tab);
 const target=$(section);if(target)target.scrollIntoView({behavior:"smooth",block:"start"});
}
for(const [id,t]of [["libraryTabAll","all"],["libraryTabRecent","recent"],["libraryTabBookmarks","bookmarks"],["libraryTabFav","fav"],["libraryTabManage","manage"]])$(id).onclick=()=>librarySelect(t);
$("libraryOpenTrash").onclick=()=>librarySelect("trash");
$("libraryAllShortcut").onclick=()=>void openLibraryQuick("all","libraryFilesTitle");
$("libraryFoldersShortcut").onclick=async()=>{
 await librarySelect("all");
 const folders=$("libraryFolders");
 folders?.scrollIntoView({behavior:"smooth",block:"start"});
 $("libraryFoldersShortcut").classList.add("selected");
 $("libraryFoldersShortcut").setAttribute("aria-pressed","true");
 $("libraryAllShortcut").classList.remove("selected");
 $("libraryAllShortcut").setAttribute("aria-pressed","false");
};
$("libraryBookmarksShortcut").onclick=()=>void openLibraryQuick("bookmarks","libraryFilesTitle");
$("libraryFavShortcut").onclick=()=>void openLibraryQuick("fav","libraryFilesTitle");
$("librarySearch").oninput=e=>{librarySearch=e.target.value.trim().toLowerCase();void renderLibrary()};
const librarySortStorageKey="pdfathat-library-sort-v1"+(window.__pdfAccountId?":"+window.__pdfAccountId:"");
try{const savedSort=localStorage.getItem(librarySortStorageKey);if(savedSort==="date"||savedSort==="name")librarySort=savedSort}catch(_){}
$("librarySort").value=librarySort;
$("librarySort").onchange=e=>{
 librarySort=e.target.value==="name"?"name":"date";
 try{localStorage.setItem(librarySortStorageKey,librarySort)}catch(_){}
 void refresh();
};
$("libraryListView").onclick=()=>{libraryLayout="list";try{localStorage.setItem("pdfathat-library-layout-v1",libraryLayout)}catch(_){}void renderLibrary()};
$("libraryGridView").onclick=()=>{libraryLayout="grid";try{localStorage.setItem("pdfathat-library-layout-v1",libraryLayout)}catch(_){}void renderLibrary()};
try{const stored=localStorage.getItem("pdfathat-library-layout-v1");if(stored==="grid"||stored==="list")libraryLayout=stored}catch(_){};
$("libraryBackupExport").onclick=()=>$("backupExport").click();
$("libraryBackupImport").onclick=()=>$("backupImport").click();

function installNotesHub(){
 const quick=document.querySelector(".library-quick-actions");if(!quick)return;
 const button=document.createElement("button");button.type="button";button.id="libraryAllNotes";button.textContent="📝 ملاحظاتي";button.title="استعراض ملاحظات كل الكتب المحفوظة على هذا الجهاز";quick.append(button);
 const dialog=document.createElement("dialog");dialog.className="library-notes-hub";dialog.dir="rtl";
 const titleRow=document.createElement("div");titleRow.className="library-notes-heading";
 const heading=document.createElement("h2");heading.textContent="ملاحظاتي في الكتب";
 const close=document.createElement("button");close.type="button";close.textContent="إغلاق";close.className="subtle-btn";close.onclick=()=>dialog.close();
 titleRow.append(heading,close);
 const search=document.createElement("input");search.className="library-notes-filter";search.type="search";search.placeholder="ابحث في اسم الكتاب أو نص الملاحظة...";search.setAttribute("aria-label","البحث في جميع الملاحظات");
 const results=document.createElement("div");results.className="library-notes-results";
 dialog.append(titleRow,search,results);document.body.append(dialog);
 const textFor=n=>String(n.text||({pen:"كتابة بالقلم",highlight:"تظليل",signature:"توقيع",rect:"شكل مرسوم"})[n.tool]||"تعليق");
 button.onclick=async()=>{
  button.disabled=true;
  try{
   const [docs,notes]=await Promise.all([getAll("documents"),getAll("strokes")]);
   const docsMap=new Map(docs.filter(d=>!d.deleted).map(d=>[d.id,d]));
   const rows=notes.filter(n=>docsMap.has(n.documentId)).map(n=>({note:n,doc:docsMap.get(n.documentId)}));
   rows.sort((a,b)=>(b.note.updated||b.note.createdAt||0)-(a.note.updated||a.note.createdAt||0));
   const draw=()=>{
    const query=search.value.trim().toLocaleLowerCase("ar");results.replaceChildren();
    const matching=rows.filter(({doc,note})=>(doc.name+" "+textFor(note)).toLocaleLowerCase("ar").includes(query));
    if(!matching.length){const empty=document.createElement("p");empty.textContent="لا توجد ملاحظات مطابقة.";results.append(empty);return}
    for(const {doc,note} of matching.slice(0,250)){
     const item=document.createElement("button");item.type="button";item.className="library-note-result";
     const title=document.createElement("strong");title.dir="auto";title.textContent=doc.name+" · صفحة "+note.page;
     const body=document.createElement("small");body.dir="auto";body.textContent=textFor(note).slice(0,300);
     item.append(title,body);item.onclick=()=>{dialog.close();void activate(doc,note.page)};
     results.append(item);
    }
    if(matching.length>250){const notice=document.createElement("p");notice.textContent="تظهر أول 250 ملاحظة. استخدم البحث لتضييق النتائج.";results.append(notice)}
   };
   search.value="";search.oninput=draw;draw();dialog.showModal();
  }catch(error){tell("تعذر عرض الملاحظات: "+(error.message||"خطأ"))}
  finally{button.disabled=false}
 };
}
installNotesHub();

function installLocalStorageProtection(){
 const backupActions=$("backupExport")?.parentElement;
 if(!backupActions)return;
 const protect=document.createElement("button");protect.type="button";protect.className="subtle-btn";
 protect.textContent="حماية تخزين الجهاز";protect.title="اطلب من المتصفح الحفاظ على المكتبة المحلية وراجع المساحة المتاحة";
 backupActions.append(protect);
 protect.onclick=async()=>{
  if(!navigator.storage){tell("لا يدعم المتصفح فحص مساحة التخزين. يُنصح بتنزيل نسخة احتياطية مشفرة بانتظام.");return}
  protect.disabled=true;
  try{
   const estimate=await navigator.storage.estimate();
   const size=Number(estimate.usage||0),quota=Number(estimate.quota||0);
   const usage=quota?Math.round(size/quota*100):null;
   let persistent=false;
   if(navigator.storage.persisted) persistent=await navigator.storage.persisted();
   if(!persistent&&navigator.storage.persist) persistent=await navigator.storage.persist();
   tell((persistent?"يساعد المتصفح الآن في الحفاظ على المكتبة المحلية.":"تعذر تثبيت التخزين الدائم في هذا المتصفح.")+
    (usage!==null?" المساحة المستخدمة: "+usage+"% من الحصة المتاحة.":"")+
    " لا يُغني هذا الخيار عن النسخة الاحتياطية؛ حذف بيانات الموقع قد يحذف الملفات.");
  }catch(error){tell("تعذر فحص تخزين الجهاز: "+(error.message||"خطأ"))}
  finally{protect.disabled=false}
 };
}
installLocalStorageProtection();


const manageModeKey="pdfathat-default-reading";
const manageRTLKey="pdfathat-default-rtl";
const managementSelected=new Set();
const readableSize=n=>n<1024*1024?(n/1024).toFixed(1)+" ك.ب":(n/(1024*1024)).toFixed(1)+" م.ب";
const manageNames={files:"إدارة الملفات",backup:"النسخ الاحتياطي",reading:"إعدادات القراءة",storage:"المساحة والتخزين",appearance:"المظهر",privacy:"الخصوصية"};
function renderManageFiles(docs){
 const root=$("manageFileList");root.replaceChildren();
 const selected=docs.filter(d=>!d.deleted),ids=new Set(selected.map(d=>d.id));
 for(const id of managementSelected)if(!ids.has(id))managementSelected.delete(id);
 for(const d of selected){
  const label=libNode("label","manage-file-row"),input=document.createElement("input");
  input.type="checkbox";input.value=d.id;input.checked=managementSelected.has(d.id);
  input.onchange=()=>{if(input.checked)managementSelected.add(d.id);else managementSelected.delete(d.id);$("manageSelectedCount").textContent=managementSelected.size+" محدد"};
  label.append(input,libNode("span","",d.name),libNode("small","",readableSize(d.file?.size||0)));root.append(label);
 }
 $("manageSelectedCount").textContent=managementSelected.size+" محدد";
 const select=$("manageDestination");const previous=select.value;select.replaceChildren();
 const blank=document.createElement("option");blank.value="";blank.textContent="بدون مجلد";select.append(blank);
 for(const name of folderList()){const option=document.createElement("option");option.value=name;option.textContent=name;select.append(option)}
 if([...select.options].some(o=>o.value===previous))select.value=previous;
}
function openManagePanel(name){
 if(!(name in manageNames))return;
 $("manageDetail").hidden=false;$("manageDetailTitle").textContent=manageNames[name];
 for(const type of Object.keys(manageNames))$("manage"+type[0].toUpperCase()+type.slice(1)).hidden=type!==name;
 document.querySelectorAll("[data-manage]").forEach(button=>button.classList.toggle("selected",button.dataset.manage===name));
 if(name==="reading"){
  $("manageDefaultMode").value=localStorage.getItem(manageModeKey)||"single";
  $("manageDefaultRTL").checked=localStorage.getItem(manageRTLKey)!=="false";
  $("manageAutoHide").checked=desktopReaderSettings.autoHide;
 }
 if(name==="appearance")$("manageTheme").value=localStorage.getItem("athat-theme")||"light";
 if(name==="storage")void updateStorageInfo();
 if(name==="files")void getAll("documents").then(renderManageFiles);
}
document.querySelectorAll("[data-manage]").forEach(button=>button.onclick=()=>openManagePanel(button.dataset.manage));
$("manageDetailClose").onclick=()=>{$("manageDetail").hidden=true;document.querySelectorAll("[data-manage]").forEach(b=>b.classList.remove("selected"))};
$("manageSelectAll").onclick=async()=>{for(const d of await getAll("documents"))if(!d.deleted)managementSelected.add(d.id);renderManageFiles(await getAll("documents"))};
$("manageClearSelection").onclick=async()=>{managementSelected.clear();renderManageFiles(await getAll("documents"))};
async function applyBulk(operation){
 if(!managementSelected.size){tell("اختر ملفًا واحدًا على الأقل");return}
 const docs=(await getAll("documents")).filter(d=>managementSelected.has(d.id)&&!d.deleted);
 if(!docs.length)return;
 if(operation==="delete"&&!confirm("نقل "+docs.length+" ملف إلى المحذوفات؟ ستبقى قابلة للاستعادة."))return;
 const folder=$("manageDestination").value;
 for(const d of docs){
  if(operation==="move")d.folders=folder?[folder]:[];
  if(operation==="favorite")d.favorite=true;
  if(operation==="delete")d.deleted=true;
  d.updated=Date.now();await save("documents",d);
 }
 managementSelected.clear();await refresh();renderManageFiles(await getAll("documents"));
 tell("تم تحديث "+docs.length+" ملف بنجاح");
}
$("manageMove").onclick=()=>void applyBulk("move");
$("manageFavorite").onclick=()=>void applyBulk("favorite");
$("manageDelete").onclick=()=>void applyBulk("delete");
$("manageDefaultMode").onchange=e=>{localStorage.setItem(manageModeKey,e.target.value)};
$("manageDefaultRTL").onchange=e=>{localStorage.setItem(manageRTLKey,String(e.target.checked))};
$("manageAutoHide").onchange=e=>{desktopReaderSettings.autoHide=e.target.checked;try{localStorage.setItem(desktopReaderKey,JSON.stringify(desktopReaderSettings))}catch(error){console.warn(error)}applyDesktopReader()};
$("manageTheme").onchange=e=>applyAppearance(e.target.value);
$("managePrivacyBackup").onclick=()=>$("backupExport").click();
async function updateStorageInfo(){
 const docs=await getAll("documents");
 const total=docs.reduce((n,d)=>n+(d.file?.size||0),0);
 let extra="";
 try{const estimate=await navigator.storage?.estimate?.();if(estimate?.quota)extra=" · استخدام مساحة الموقع: "+readableSize(estimate.usage||0)+" من "+readableSize(estimate.quota)}catch(error){console.warn(error)}
 $("manageQuotaInfo").textContent="حجم ملفات PDF: "+readableSize(total)+extra;
}
$("manageRequestPersistence").onclick=async()=>{
 if(!navigator.storage?.persist){tell("المتصفح لا يدعم طلب التخزين المستمر");return}
 const granted=await navigator.storage.persist();
 tell(granted?"وافق المتصفح على طلب الحفاظ على بيانات الموقع":"لم يمنح المتصفح التخزين المستمر. احتفظ بنسخة احتياطية.");
};
$("manageCheckDuplicates").onclick=async()=>{
 const root=$("manageDuplicates");root.textContent="جارٍ فحص الملفات المتطابقة محليًا…";
 try{
  const docs=(await getAll("documents")).filter(d=>!d.deleted),groups=new Map();
  for(const d of docs){const hash=await digestHex(await d.file.arrayBuffer());if(!groups.has(hash))groups.set(hash,[]);groups.get(hash).push(d.name)}
  const duplicates=[...groups.values()].filter(g=>g.length>1);
  root.replaceChildren();
  if(!duplicates.length){root.textContent="لم أجد ملفات PDF متطابقة.";return}
  root.append(libNode("p","",duplicates.length+" مجموعة متطابقة — لن تُحذف أي ملفات تلقائيًا."));
  for(const group of duplicates)root.append(libNode("p","",group.join(" • ")));
 }catch(error){root.textContent="تعذر فحص الملفات: "+(error.message||"خطأ")}
};

let latestResumeDocument=null;
$("libraryQuickAdd").onclick=()=>$("file3").click();
$("libraryQuickFolder").onclick=()=>$("libraryNewFolder").click();
$("libraryQuickContinue").onclick=()=>{if(latestResumeDocument)openLibraryDocument(latestResumeDocument)};
$("libraryNewFolder").onclick=()=>{const raw=prompt("اسم المجلد الجديد");if(raw===null)return;const name=raw.trim().slice(0,40);if(!name)return;if(folderList().includes(name))return tell("اسم المجلد موجود");libraryCustomFolders.push(name);saveFolders();librarySelect("all",name)};
function libraryCover(d){
 const box=libNode("div","library-cover");box.append(libNode("span","library-cover-symbol","▤"),libNode("span","library-cover-label","PDF"));
 const img=document.createElement("img");img.className="library-cover-image";img.alt="غلاف "+d.name;img.hidden=true;box.append(img);
 const data=libraryThumbCache.get(d.id);
 if(data){img.src=data;img.hidden=false;box.classList.add("has-preview")}
 else {img.__doc=d;if(!libraryThumbObserver)libraryThumbObserver=new IntersectionObserver(entries=>{for(const item of entries)if(item.isIntersecting){libraryThumbObserver.unobserve(item.target);const target=item.target.querySelector("img");if(target?.__doc){libraryThumbQueue.push({doc:target.__doc,image:target,cover:item.target});void drawLibraryCovers()}}},{root:$("libraryPage").querySelector(".library-content"),rootMargin:"150px"});queueMicrotask(()=>{if(box.isConnected)libraryThumbObserver?.observe(box)})}
 return box
}
async function drawLibraryCovers(){
 if(libraryThumbBusy)return;libraryThumbBusy=true;
 try{while(libraryThumbQueue.length){const {doc,image,cover}=libraryThumbQueue.shift();if(!image.isConnected)continue;let src=libraryThumbCache.get(doc.id);if(!src){let pdfFile=null;try{pdfFile=await pdfjs.getDocument({data:new Uint8Array(await doc.file.arrayBuffer()),useSystemFonts:false}).promise;const p=await pdfFile.getPage(1);const base=p.getViewport({scale:1});const maxWidth=560,maxHeight=860;const renderScale=Math.min(maxWidth/base.width,maxHeight/base.height);const v=p.getViewport({scale:renderScale});const canvas=document.createElement("canvas");canvas.width=Math.max(1,Math.ceil(v.width));canvas.height=Math.max(1,Math.ceil(v.height));const coverContext=canvas.getContext("2d",{alpha:false});coverContext.fillStyle="#fff";coverContext.fillRect(0,0,canvas.width,canvas.height);await p.render({canvasContext:coverContext,viewport:v}).promise;src=canvas.toDataURL("image/png");canvas.width=canvas.height=0;if(libraryThumbCache.size>=30)libraryThumbCache.delete(libraryThumbCache.keys().next().value);libraryThumbCache.set(doc.id,src)}catch(e){console.warn("PDF cover",e)}finally{if(pdfFile)try{await pdfFile.destroy()}catch(_){}}}if(src&&image.isConnected){image.src=src;image.hidden=false;cover.classList.add("has-preview")}}}finally{libraryThumbBusy=false}
}
function openLibraryDocument(d,atBookmark=false){$("libraryPage").hidden=true;void activate(d,atBookmark&&Number.isInteger(d.bookmarkPage)&&d.bookmarkPage>0?d.bookmarkPage:null)}
function docDialog(d){
 libraryDialogId=d.id;$("libraryDocTitle").textContent="تنظيم الملف";$("libraryRename").value=d.name;
 const box=$("libraryDocFolders");box.replaceChildren();
 for(const n of folderList()){const label=libNode("label","library-doc-folder-option"),input=document.createElement("input");input.type="checkbox";input.value=n;input.checked=d.folders?.includes(n)||false;label.append(input,document.createTextNode(n));box.append(label)}
 $("libraryDialogFavorite").textContent=d.favorite?"★ إزالة من المفضلة":"☆ إضافة للمفضلة";
 $("libraryDialogDelete").textContent=d.deleted?"↶ استعادة الملف":"نقل للمحذوفات";
 $("libraryDocDialog").showModal()
}
$("libraryDialogCancel").onclick=()=>$("libraryDocDialog").close();
$("libraryDialogFavorite").onclick=async()=>{const d=(await getAll("documents")).find(x=>x.id===libraryDialogId);if(!d)return;d.favorite=!d.favorite;d.updated=Date.now();await save("documents",d);$("libraryDialogFavorite").textContent=d.favorite?"★ إزالة من المفضلة":"☆ إضافة للمفضلة";await refresh()};
$("libraryDialogDelete").onclick=async()=>{const d=(await getAll("documents")).find(x=>x.id===libraryDialogId);if(!d)return;d.deleted=!d.deleted;d.updated=Date.now();await save("documents",d);$("libraryDocDialog").close();if(d.deleted&&active?.id===d.id)closeDocument();await refresh()};
$("libraryDialogSave").onclick=async()=>{const d=(await getAll("documents")).find(x=>x.id===libraryDialogId);if(!d)return;let n=$("libraryRename").value.trim();if(!n)return tell("اكتب اسم الملف");if(!/\.pdf$/i.test(n))n+=".pdf";d.name=n;d.folders=[...$("libraryDocFolders").querySelectorAll("input:checked")].map(x=>x.value);d.updated=Date.now();await save("documents",d);$("libraryDocDialog").close();await refresh()};
function libraryFileCard(d,comments){
 const article=libNode("article","library-book-card"),open=libNode("button","library-book-open");open.type="button";open.onclick=()=>d.deleted?docDialog(d):openLibraryDocument(d,libraryTab==="bookmarks");open.append(libraryCover(d));
 const info=libNode("div","library-book-details");info.append(libNode("strong","library-book-name",d.name),libNode("small","library-book-meta",(d.lastPage>1?"صفحة "+d.lastPage:"ملف PDF")+(comments?" · "+comments+" تعليق":"")+(d.bookmarkPage?" · 🔖 فاصل: "+d.bookmarkPage:"")));
 if(d.totalPages>1&&d.lastPage>1){const track=libNode("div","library-book-progress"),bar=libNode("span");bar.style.width=Math.min(100,Math.round(d.lastPage/d.totalPages*100))+"%";track.append(bar);info.append(track)}
 open.append(info);const more=libNode("button","library-book-menu","⋯");more.type="button";more.title="تنظيم "+d.name;more.onclick=()=>docDialog(d);article.append(open,more);return article
}
let librarySeq=0,zadiLibraryCard=null;
async function renderLibrary(){
 if(!db)return;const seq=++librarySeq,docs=await getAll("documents");if(seq!==librarySeq)return;const activeDocs=docs.filter(d=>!d.deleted),notes=await getAll("strokes");if(seq!==librarySeq)return;
 $("libraryPage").dataset.libraryTab=libraryTab;const noteCount=new Map();for(const n of notes)noteCount.set(n.documentId,(noteCount.get(n.documentId)||0)+1);
 $("manageFilesCount").textContent=String(activeDocs.length);
 $("manageFoldersCount").textContent=String(folderList().length);
 $("manageStorageSize").textContent=readableSize(docs.reduce((sum,d)=>sum+(d.file?.size||0),0));
 if(libraryTab==="manage"&&!$("manageFiles").hidden)renderManageFiles(docs);
 $("libraryStatsAll").textContent=String(activeDocs.length);
 $("libraryStatsFolders").textContent=String(folderList().length);
 $("libraryStatsBookmarks").textContent=String(activeDocs.filter(d=>Number.isInteger(d.bookmarkPage)&&d.bookmarkPage>0).length);
 $("libraryStatsFav").textContent=String(activeDocs.filter(d=>d.favorite).length);
 const folders=$("libraryFolders");folders.replaceChildren();
 const folderItems=[{name:"كل الملفات",key:"",icon:"▤",count:activeDocs.length},...folderList().map(n=>({name:n,key:n,icon:"▰",count:activeDocs.filter(d=>d.folders?.includes(n)).length}))];
 for(const f of folderItems){const card=libNode("div","library-folder-card"+(libraryTab==="all"&&libraryFolder===f.key?" selected":"")),button=libNode("button","library-folder-open");button.type="button";button.append(libNode("span","library-folder-icon",f.icon),libNode("span","library-folder-label",f.name),libNode("small","library-folder-count",String(f.count)));button.onclick=()=>librarySelect("all",f.key);card.append(button);
 if(libraryCustomFolders.includes(f.key)){const del=libNode("button","library-folder-delete","×");del.title="حذف مجلد مع إبقاء ملفاته";del.onclick=async()=>{if(!confirm("حذف المجلد دون حذف ملفاته؟"))return;libraryCustomFolders=libraryCustomFolders.filter(n=>n!==f.key);saveFolders();for(const d of activeDocs)if(d.folders?.includes(f.key)){d.folders=d.folders.filter(n=>n!==f.key);await save("documents",d)}if(libraryFolder===f.key)libraryFolder="";void renderLibrary()};card.append(del)}folders.append(card)}
 const managing=libraryTab==="manage";$("libraryManage").hidden=!managing;$("libraryFilesTitle").parentElement.hidden=managing;$("librarySearch").parentElement.hidden=managing;$("libraryCards").hidden=managing;$("libraryFolders").hidden=managing;$("libraryNewFolder").parentElement.hidden=managing;
 const resumeDoc=[...activeDocs].filter(d=>d.lastPage>1).sort((a,b)=>(b.updated||0)-(a.updated||0))[0];
 latestResumeDocument=resumeDoc||null;
 $("libraryQuickContinue").disabled=!resumeDoc;
 $("libraryResume").hidden=!(resumeDoc&&libraryTab==="all"&&!libraryFolder&&!librarySearch);
 if(!$("libraryResume").hidden){
  const root=$("libraryResumeCard");root.replaceChildren();
  const btn=libNode("button","library-resume-open");btn.type="button";btn.onclick=()=>openLibraryDocument(resumeDoc);btn.append(libraryCover(resumeDoc));
  const info=libNode("div","library-resume-details"),percent=resumeDoc.totalPages>0?Math.min(100,Math.round(resumeDoc.lastPage/resumeDoc.totalPages*100)):null;
  const title=libNode("strong","library-resume-name",resumeDoc.name);title.dir="auto";
  info.append(title,libNode("small","","آخر قراءة: صفحة "+resumeDoc.lastPage+(resumeDoc.totalPages?" من "+resumeDoc.totalPages:"")));
  if(percent!==null){const progress=libNode("div","library-resume-progress"),bar=libNode("span");bar.style.width=percent+"%";progress.append(bar);info.append(progress,libNode("small","library-resume-percent",percent+"% مكتمل"))}
  info.append(libNode("span","library-resume-link","متابعة القراءة ←"));btn.append(info);root.append(btn)
 }
 if(managing)return;
 let filtered=libraryTab==="trash"?docs.filter(d=>d.deleted):activeDocs;
 if(libraryTab==="fav")filtered=filtered.filter(d=>d.favorite);
 if(libraryTab==="bookmarks")filtered=filtered.filter(d=>Number.isInteger(d.bookmarkPage)&&d.bookmarkPage>0);
 if(libraryTab==="all"&&libraryFolder)filtered=filtered.filter(d=>libraryFolder==="__none"?!d.folders?.length:d.folders?.includes(libraryFolder));
 if(librarySearch)filtered=filtered.filter(d=>d.name.toLowerCase().includes(librarySearch));
 filtered.sort(libraryTab==="recent"?(a,b)=>(b.updated||0)-(a.updated||0):compareLibraryFiles);if(libraryTab==="recent")filtered=filtered.slice(0,20);
 const smartCards=zadiLibraryCard?.()||[];
 $("libraryFilesTitle").textContent=(libraryTab==="fav"?"المفضلة":libraryTab==="bookmarks"?"الكتب ذات الفواصل":libraryTab==="recent"?"الملفات الأخيرة":libraryTab==="trash"?"المحذوفة":libraryFolder==="__none"?"غير مصنف":libraryFolder||"جميع الملفات")+" ("+(filtered.length+smartCards.length)+")";
 const effectiveLayout=libraryLayout==="auto"?(matchMedia("(min-width: 701px)").matches?"grid":"list"):libraryLayout;
 $("libraryListView").classList.toggle("selected",effectiveLayout==="list");$("libraryGridView").classList.toggle("selected",effectiveLayout==="grid");
 const list=$("libraryCards");list.className="library-cards "+(libraryLayout==="auto"?"responsive-view":effectiveLayout+"-view");libraryThumbObserver?.disconnect();libraryThumbQueue.length=0;list.replaceChildren();
 const frag=document.createDocumentFragment();for(const smartCard of smartCards)frag.append(smartCard);for(const d of filtered)frag.append(libraryFileCard(d,noteCount.get(d.id)||0));list.append(frag);$("libraryEmpty").hidden=filtered.length>0||smartCards.length>0
}

for(const [id,name]of [["showAll","all"],["showFav","fav"],["showTrash","trash"]])$(id).onclick=()=>{filter=name;for(const x of ["showAll","showFav","showTrash"])$(x).classList.toggle("selected",x===id);refresh()};
function closeDocument(){history=[];redo=[];draft=null;stopContinuous();renderSeq++;loadSeq++;renderTask?.cancel();pdfiumDoc?.destroy();pdfiumDoc=null;active=null;pdf=null;document.documentElement.classList.remove("reader-open");$("viewer").classList.remove("immersive","native-reading");$("viewer").hidden=true;$("welcome").hidden=true;if(nativeURL){URL.revokeObjectURL(nativeURL);nativeURL=null}closePanel();toggleSidebar(false);showLibrary()}
// Compare the SHA-256 of the PDF bytes, not just the filename, so renamed copies
// are recognized. Never delete or overwrite an existing PDF or its annotations.
async function findMatchingPdf(file,sha256){
 const documents=await getAll("documents");
 for(const doc of documents){
  if(!doc.file||doc.file.size!==file.size)continue;
  const previousHash=typeof doc.sha256==="string"&&/^[a-f0-9]{64}$/i.test(doc.sha256)
   ? doc.sha256.toLowerCase():await digestHex(await doc.file.arrayBuffer());
  if(previousHash===sha256)return doc;
 }
 return null;
}
function confirmDuplicatePdf(existing,newName){
 return new Promise(resolve=>{
  const dialog=document.createElement("dialog");
  dialog.dir="rtl";dialog.setAttribute("aria-label","الملف موجود سابقًا");
  dialog.style.cssText="width:min(92vw,430px);max-width:430px;padding:20px;border:1px solid #b9a389;border-radius:18px;background:#efe3d4;color:#35271e;box-shadow:0 16px 50px #0005";
  const heading=document.createElement("h2");
  heading.textContent="هذا الملف موجود سابقًا";heading.style.cssText="margin:0 0 12px;font-size:19px";
  const details=document.createElement("p");
  details.textContent="وجدنا نسخة مطابقة داخل "+(existing.deleted?"المحذوفات":"مكتبتك")+" باسم «"+existing.name+"». الملف المختار «"+newName+"» يحتوي على نفس المحتوى. هل تريد إضافة نسخة أخرى؟";
  details.style.cssText="line-height:1.9;font-size:14px;overflow-wrap:anywhere";
  const actions=document.createElement("div");actions.style.cssText="display:flex;gap:10px;flex-wrap:wrap;margin-top:18px";
  const add=document.createElement("button");add.type="button";add.textContent="إضافة نسخة أخرى";
  add.style.cssText="flex:1;min-width:135px;background:#780000;color:white;border:0;padding:10px;border-radius:10px";
  const cancel=document.createElement("button");cancel.type="button";cancel.textContent="إلغاء التحميل";
  cancel.style.cssText="flex:1;min-width:135px;padding:10px;border-radius:10px";
  actions.append(add,cancel);dialog.append(heading,details,actions);document.body.append(dialog);
  let done=false;
  const finish=allow=>{if(done)return;done=true;dialog.close();dialog.remove();resolve(allow)};
  add.onclick=()=>finish(true);cancel.onclick=()=>finish(false);
  dialog.addEventListener("cancel",event=>{event.preventDefault();finish(false)});
  dialog.addEventListener("close",()=>finish(false));
  try{dialog.showModal()}catch{finish(false)}
 });
}
function confirmLargePdf(file){
 return new Promise(resolve=>{
  const dialog=$("largePdfDialog"),accept=$("largePdfAccept"),cancel=$("largePdfCancel");
  if(!dialog||!accept||!cancel){resolve(false);return}
  $("largePdfSize").textContent=readableSize(file.size);
  let settled=false;
  const finish=answer=>{
   if(settled)return;settled=true;
   accept.removeEventListener("click",onAccept);
   cancel.removeEventListener("click",onCancel);
   dialog.removeEventListener("cancel",onEscape);
   dialog.removeEventListener("click",onBackdrop);
   dialog.removeEventListener("close",onClose);
   if(dialog.open)dialog.close();
   resolve(answer);
  };
  const onAccept=()=>finish(true);
  const onCancel=()=>finish(false);
  const onEscape=e=>{e.preventDefault();finish(false)};
  const onClose=()=>finish(false);
  const onBackdrop=e=>{if(e.target===dialog)finish(false)};
  accept.addEventListener("click",onAccept);
  cancel.addEventListener("click",onCancel);
  dialog.addEventListener("cancel",onEscape);
  dialog.addEventListener("click",onBackdrop);
  dialog.addEventListener("close",onClose);
  try{dialog.showModal();accept.focus()}catch(error){console.error("Oversized PDF dialog unavailable",error);finish(false)}
 });
}
function beginLargePdfProgress(file){
 const dialog=$("largePdfProgress"),done=$("largePdfProgressDone");
 dialog.dataset.state="running";
 $("largePdfProgressName").textContent=file.name;
 $("largePdfProgressStatus").textContent="جاري فتح الكتاب وفحص صفحاته…";
 $("largePdfProgressHint").textContent="أبقِ التطبيق مفتوحًا حتى ينتهي تقسيم الكتاب وحفظه على هذا الجهاز. لن يُعدّل الملف الأصلي.";
 $("largePdfProgressSaved").textContent="0";
 $("largePdfProgressPages").textContent="جارٍ حساب الصفحات…";
 done.hidden=true;done.onclick=null;
 const setPercent=value=>{
  const n=Math.min(100,Math.max(0,Math.round(value)));
  $("largePdfProgressPercent").textContent=n+"%";
  $("largePdfProgressFill").style.width=n+"%";
  $("largePdfProgressBar").setAttribute("aria-valuenow",String(n));
 };
 setPercent(0);
 const preventClose=event=>{if(dialog.dataset.state==="running")event.preventDefault()};
 dialog.addEventListener("cancel",preventClose);
 try{dialog.showModal()}catch(error){console.warn("PDF progress dialog unavailable",error)}
 const display=(status,pages,saved,percent)=>{
  $("largePdfProgressStatus").textContent=status;
  if(pages!==undefined)$("largePdfProgressPages").textContent=pages;
  if(saved!==undefined)$("largePdfProgressSaved").textContent=String(saved);
  if(percent!==undefined)setPercent(percent);
 };
 const finish=(success,status,folder,saved)=>{
  dialog.dataset.state=success?"complete":"error";
  display(status,undefined,saved,success?100:undefined);
  $("largePdfProgressHint").textContent=success?"تم التحقق من وجود الأجزاء في مكتبتك المحلية.":"لن تُحذف الأجزاء التي حُفظت بالفعل. يمكنك إعادة المحاولة بعد معالجة الخطأ.";
  done.textContent=folder&&saved?"فتح مجلد الكتاب":"إغلاق";
  done.hidden=false;
  done.onclick=()=>{
   if(folder&&saved)librarySelect("all",folder);
   if(dialog.open)dialog.close();
  };
 };
 return {display,finish};
}
async function splitPdfOnDevice(file,onProgress,onPart){
 // Isolate expensive parsing and copying from the reader UI. Saving each
 // part is acknowledged before the worker prepares another part.
 const worker=new Worker(new URL("./large-pdf-worker.js",import.meta.url),{type:"module"});
 try {
  await new Promise((resolve,reject)=>{
   let settled=false;
   const settle=(error)=>{
    if(settled)return; settled=true;
    if(error)reject(error);else resolve();
   };
   worker.onerror=event=>{event.preventDefault();settle(Error("تعذر تشغيل محرك تقسيم PDF على هذا الجهاز."))};
   worker.onmessage=async ({data})=>{
    if(settled)return;
    if(data?.type==="progress"){
     onProgress(data);
    }else if(data?.type==="part"){
     try{await onPart(data);worker.postMessage({type:"saved"})}
     catch(error){settle(error)}
    }else if(data?.type==="done"){settle()}
    else if(data?.type==="error"){settle(Error(data.message||"تعذر تقسيم الكتاب"))}
   };
   worker.postMessage({type:"start",file});
  });
 }finally{worker.terminate()}
}
// Serialize uploads so two simultaneous selections cannot evade the duplicate check.
let pendingPdfUpload=Promise.resolve();
async function addFile(file){
 if(!file)return;
 try{
  if(file.size>PDF_PART_LIMIT){
   const proceed=await confirmLargePdf(file);
   if(!proceed){tell("بقي الملف الأصلي دون تغيير، ولم يُضف إلى المكتبة.");return}
   const head=new TextDecoder("latin1").decode(await file.slice(0,1024).arrayBuffer());
   if(!head.includes("%PDF-"))throw Error("الملف ليس PDF صالحًا");
   const base=file.name.replace(/\.pdf$/i,"").trim()||"كتاب";
   const existingFolders=new Set(folderList());
   let folder=base.slice(0,40),counter=2;
   while(existingFolders.has(folder)){const suffix=" ("+(counter++)+")";folder=base.slice(0,40-suffix.length)+suffix}
   let savedCount=0,completedPages=0,totalPages=0;
   const addedIds=[];
   const progress=beginLargePdfProgress(file);
   // Let the modal paint before beginning expensive PDF operations.
   await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
   try{
    await splitPdfOnDevice(file,({page,totalPages:total,part:partIndex})=>{
     totalPages=total;
     progress.display("تقسيم الجزء "+partIndex+" — جارٍ تجهيز الصفحات…","اكتملت "+completedPages+" من "+total+" صفحة",savedCount,total?completedPages/total*100:0);
    },async part=>{
     progress.display("جارٍ حفظ الجزء "+part.partNumber+" على الجهاز…","اكتملت "+completedPages+" من "+part.totalPages+" صفحة",savedCount);
     const addedAt=Date.now();
     const sha256=await digestHex(await part.file.arrayBuffer());
     const d={id:crypto.randomUUID(),name:part.file.name,file:part.file,sha256,uploadedAt:addedAt,updated:addedAt,lastPage:1,deleted:false,favorite:false,folders:[folder],originalName:file.name,partNumber:part.partNumber,sourcePageStart:part.firstPage,sourcePageEnd:part.lastPage,sourceTotalPages:part.totalPages};
     await save("documents",d);
     addedIds.push(d.id);
     savedCount++;
     completedPages=part.lastPage;
     totalPages=part.totalPages;
     progress.display("حُفظ الجزء "+savedCount+"، جارٍ متابعة الكتاب…","اكتملت "+completedPages+" من "+totalPages+" صفحة",savedCount,Math.min(99,completedPages/totalPages*100));
     await new Promise(resolve=>setTimeout(resolve,0));
    });
    if(!savedCount)throw Error("لم يُنتج التقسيم أي جزء");
    progress.display("جارٍ التحقق من الأجزاء المحفوظة…",undefined,savedCount,99);
    const stored=await getAll("documents");
    const matching=new Set(stored.filter(d=>d.folders?.includes(folder)&&d.file instanceof Blob&&d.file.size>0).map(d=>d.id));
    if(addedIds.some(id=>!matching.has(id)))throw Error("تعذر التحقق من حفظ بعض الأجزاء داخل الجهاز.");
    if(!libraryCustomFolders.includes(folder))libraryCustomFolders.push(folder);
    saveFolders();
    await refresh();
    progress.finish(true,"اكتمل تقسيم الكتاب وحفظ "+savedCount+" جزء بنجاح.",folder,savedCount);
    return;
   }catch(error){
    console.error("PDF split or save failed",error);
    if(savedCount){
     if(!libraryCustomFolders.includes(folder))libraryCustomFolders.push(folder);
     saveFolders();
     await refresh();
    }
    progress.finish(false,"تعذر إكمال التقسيم: "+(error.message||"خطأ غير متوقع"),savedCount?folder:null,savedCount);
    return;
   }
  }
  const head=new TextDecoder("latin1").decode(await file.slice(0,1024).arrayBuffer());
  if(!head.includes("%PDF-"))throw Error("الملف ليس PDF صالحًا");
  const bytes=await file.arrayBuffer();const sha256=await digestHex(bytes);
  const existing=await findMatchingPdf(file,sha256);
  if(existing&&!await confirmDuplicatePdf(existing,file.name)){
   tell("أُلغيت إضافة النسخة المكررة، وملفك السابق محفوظ كما هو.");
   return;
  }
  const addedAt=Date.now();const d={id:crypto.randomUUID(),name:file.name,file:new Blob([bytes],{type:"application/pdf"}),sha256,uploadedAt:addedAt,updated:addedAt,lastPage:1,deleted:false,favorite:false};
  await save("documents",d);
  await activate(d);
 }catch(e){console.error("PDF import failed",e);tell(e?.message||"تعذر فتح المستند")}
}
for(const id of ["file","file2","file3"])$(id).onchange=e=>{
 const file=e.target.files?.[0];e.target.value="";
 pendingPdfUpload=pendingPdfUpload.then(()=>addFile(file)).catch(error=>{console.error("PDF import queue",error);tell("تعذر إضافة الملف")});
};
async function activate(d,openAtPage=null){history=[];redo=[];draft=null;chooseTool("pointer");const seq=++loadSeq;renderTask?.cancel();pdfiumDoc?.destroy();pdfiumDoc=null;active=d;pdf=null;$("libraryPage").hidden=true;page=Number.isInteger(openAtPage)&&openAtPage>0?openAtPage:(d.lastPage||1);readerMode=["single","spread","vertical","flip","horizontal","grid"].includes(d.readerMode)?d.readerMode:(localStorage.getItem(manageModeKey)||"single");readerRTL=d.readerRTL===undefined?localStorage.getItem(manageRTLKey)!=="false":d.readerRTL!==false;setImmersive(true);autoFit=true;readerEditing=false;readerZoom=1;applyDesktopReader();$("viewer").classList.add("reading-mode");$("viewer").classList.remove("editing-mode");$("readerOptions").hidden=true;fontMode="pdfjs";$("textReader").hidden=true;$("nativePreview").hidden=true;$("sheet").hidden=false;$("name").textContent=d.name;$("readerFileName").textContent=d.name;$("viewer").hidden=false;$("welcome").hidden=true;$("favorite").textContent=d.favorite?"★":"☆";$("nativePreview").hidden=true;$("sheet").hidden=false;if(nativeURL)URL.revokeObjectURL(nativeURL);nativeURL=URL.createObjectURL(d.file);$("nativeFrame").removeAttribute("src");tell("");try{const newpdf=await pdfjs.getDocument({data:new Uint8Array(await d.file.arrayBuffer()),useSystemFonts:false,disableFontFace:false,cMapUrl:"https://cdn.jsdelivr.net/npm/pdfjs-dist@5.4.394/cmaps/",cMapPacked:true,standardFontDataUrl:"https://cdn.jsdelivr.net/npm/pdfjs-dist@5.4.394/standard_fonts/",useWasm:true,wasmUrl:"https://cdn.jsdelivr.net/npm/pdfjs-dist@5.4.394/wasm/"}).promise;if(seq!==loadSeq){newpdf.destroy();return}pdf=newpdf;page=Math.min(Math.max(page,1),pdf.numPages);if(d.totalPages!==pdf.numPages){d.totalPages=pdf.numPages;await save("documents",d)}try{pdfiumImport??=import("./pdfium-adapter.js");const {createPdfiumDocument}=await pdfiumImport;const engine=await createPdfiumDocument(new Uint8Array(await d.file.arrayBuffer()));if(seq!==loadSeq){engine.destroy();return}if(engine.pages!==pdf.numPages){engine.destroy();throw Error("PDFium page count mismatch")}pdfiumDoc=engine;/* Keep the embedded Arabic text in its original PDF layout. PDF.js may reshape complex fonts. */fontMode="original"}catch(error){console.warn("PDFium unavailable, using PDF.js",error);fontMode="pdfjs";tell("تعذر تشغيل PDFium لهذا الملف؛ تم استخدام PDF.js بدلًا منه")}await startContinuous();refresh()}catch(e){console.error(e);tell("تعذر عرض المستند، جرب فتح الملف الأصلي من خيارات الخط") }}
function fitWidth(p){const width=$("desk").clientWidth-(isMobile()?16:48)-(isMobile()?44:0);return Math.min(3,Math.max(.3,width/p.getViewport({scale:1}).width))}
async function render(){if(!pdf)return;if(fontMode==="text"){await renderArabicText();return}const seq=++renderSeq;try{renderTask?.cancel();const p=await pdf.getPage(page);if(seq!==renderSeq)return;if(autoFit)scale=fitWidth(p);const v=p.getViewport({scale}),ratio=Math.min(devicePixelRatio||1,3,Math.sqrt(16000000/Math.max(1,v.width*v.height)));c.width=ink.width=Math.ceil(v.width*ratio);c.height=ink.height=Math.ceil(v.height*ratio);for(const el of [c,ink]){el.style.width=v.width+"px";el.style.height=v.height+"px"}$("sheet").style.width=v.width+"px";$("sheet").style.height=v.height+"px";if(fontMode==="original"&&pdfiumDoc&&v.rotation===0){try{
 const bitmap=await pdfiumDoc.renderPage(page,scale*ratio);
 if(seq!==renderSeq)return;
 if(Math.abs(bitmap.width-c.width)>c.width*.03||Math.abs(bitmap.height-c.height)>c.height*.03)throw Error("PDFium page size differs");
 c.width=bitmap.width;c.height=bitmap.height;ink.width=bitmap.width;ink.height=bitmap.height;
 c.getContext("2d").putImageData(new ImageData(new Uint8ClampedArray(bitmap.data),bitmap.width,bitmap.height),0,0);
 }catch(error){console.warn("PDFium page rendering failed, using PDF.js",error);fontMode="pdfjs";tell("تم التحويل إلى PDF.js لهذه الصفحة");renderTask=p.render({canvasContext:c.getContext("2d"),viewport:v,transform:[ratio,0,0,ratio,0,0],intent:"display"});await renderTask.promise}
 }else{renderTask=p.render({canvasContext:c.getContext("2d"),viewport:v,transform:[ratio,0,0,ratio,0,0],intent:"display"});await renderTask.promise}if(seq!==renderSeq)return;$("pages").textContent=page+" / "+pdf.numPages;$("scale").textContent=Math.round(scale*100)+"%";$("prev").disabled=page===1;$("next").disabled=page===pdf.numPages;paint()}catch(e){if(e.name!=="RenderingCancelledException"){console.error(e);tell("تعذر عرض الصفحة؛ جرب العرض البديل")}}}
function annotationLines(value){return String(value||"").replace(/\r\n?/g,"\n").split("\n").slice(0,80)}
function drawAnnotationLines(context,lines,x,y,fontSize,color){
 context.save();context.direction="rtl";context.textAlign="right";context.textBaseline="alphabetic";
 context.fillStyle=color;context.font=`${fontSize}px sans-serif`;
 for(let i=0;i<lines.length;i++)context.fillText(lines[i],x,y+i*fontSize*1.4);
 context.restore()
}
function paint(){ctx.clearRect(0,0,ink.width,ink.height);if(!inkVisible)return;for(const s of [...strokes.filter(x=>x.documentId===active?.id&&x.page===page),...(draft?[draft]:[])]){ctx.strokeStyle=s.color||"#780000";ctx.fillStyle=s.color||"#780000";ctx.globalAlpha=s.tool==="highlight"?.4:1;ctx.lineWidth=(s.size||(s.tool==="highlight"?16:3))*ink.width/Math.max(1,ink.clientWidth);ctx.lineCap="round";ctx.lineJoin="round";if(s.tool==="text"||s.tool==="comment"){ctx.globalAlpha=1;drawAnnotationLines(ctx,annotationLines(s.text),s.points[0][0]*ink.width,s.points[0][1]*ink.height,Math.round((s.size||15)*ink.width/Math.max(1,ink.clientWidth)),s.color||"#780000");continue}if(s.tool==="rect"){const a=s.points[0],b=s.points.at(-1);if(a&&b)ctx.strokeRect(a[0]*ink.width,a[1]*ink.height,(b[0]-a[0])*ink.width,(b[1]-a[1])*ink.height);continue}if(s.points.length<2)continue;ctx.beginPath();s.points.forEach(([x,y],i)=>i?ctx.lineTo(x*ink.width,y*ink.height):ctx.moveTo(x*ink.width,y*ink.height));ctx.stroke()}ctx.globalAlpha=1}
function pos(e){const r=ink.getBoundingClientRect();return [Math.max(0,Math.min(1,(e.clientX-r.left)/r.width)),Math.max(0,Math.min(1,(e.clientY-r.top)/r.height))]}
function chooseTool(t){if(!inkVisible&&t!=="pointer"){tell("أظهر طبقة الكتابة أولًا");return}if(!["original","pdfjs"].includes(fontMode)&&t!=="pointer"){tell("للرسم على PDF، ارجع إلى العرض الأصلي");return}tool=t;ink.style.pointerEvents=t==="pointer"?"none":"auto";for(const b of document.querySelectorAll("[data-tool]"))b.classList.toggle("active",b.dataset.tool===t);$("toolSettings").hidden=t==="pointer";$("toolLabel").textContent=({pen:"القلم",signature:"التوقيع",highlight:"التظليل",eraser:"ممحاة",text:"إضافة نص",comment:"تعليق",rect:"مستطيل"})[t]||"التصفح";if(t!=="pointer")closePanel()}
for(const [id,t]of [["pointer","pointer"],["pen","pen"],["highlight","highlight"],["eraser","eraser"],["textTool","text"],["commentTool","comment"],["shapeTool","rect"],["signatureTool","signature"]])$(id).onclick=()=>chooseTool(t);chooseTool("pointer");
function askAnnotationText(kind){
 const dialog=$("annotationDialog"),field=$("annotationText");
 $("annotationHeading").textContent=kind==="comment"?"إضافة تعليق":"إضافة نص إلى الصفحة";
 field.value="";
 return new Promise(resolve=>{
  let settled=false;
  function finish(value){
   if(settled)return;settled=true;
   dialog.removeEventListener("cancel",cancel);
   dialog.removeEventListener("close",closed);
   field.onkeydown=null;$("annotationSave").onclick=null;$("annotationCancel").onclick=null;
   if(dialog.open)dialog.close();
   resolve(value&&value.trim()?value:null)
  }
  function cancel(event){event.preventDefault();finish(null)}
  function closed(){finish(null)}
  dialog.addEventListener("cancel",cancel);
  dialog.addEventListener("close",closed);
  $("annotationSave").onclick=()=>finish(field.value);
  $("annotationCancel").onclick=()=>finish(null);
  field.onkeydown=event=>{if((event.ctrlKey||event.metaKey)&&event.key==="Enter"){event.preventDefault();finish(field.value)}};
  dialog.showModal();field.focus()
 })
}
ink.onpointerdown=async e=>{if(!active||tool==="pointer"||$("nativePreview").hidden===false)return;e.preventDefault();const p=pos(e);if(tool==="eraser"){const candidates=strokes.filter(s=>s.documentId===active.id&&s.page===page);let best=null,dist=Infinity;for(const s of candidates){for(const [x,y]of s.points){const d=Math.hypot(x-p[0],y-p[1]);if(d<dist){dist=d;best=s}}}if(best&&dist<.045){strokes=strokes.filter(s=>s.id!==best.id);history.push({type:"remove",stroke:best});redo=[];await remove("strokes",best.id);paint()}return}if(tool==="text"||tool==="comment"){const docId=active.id,docPage=page,selectedTool=tool;const text=await askAnnotationText(selectedTool);if(!text||!active||active.id!==docId)return;const s={id:crypto.randomUUID(),documentId:docId,page:docPage,tool:selectedTool,text,color:$("color").value,size:tool==="text"?16:13,points:[p]};await persist(s);return}ink.setPointerCapture(e.pointerId);draft={id:crypto.randomUUID(),documentId:active.id,page,tool,color:$("color").value,size:tool==="highlight"?16:Number($("strokeSize").value),points:[p]};paint()};
ink.onpointermove=e=>{if(!draft||!active||draft.documentId!==active.id)return;draft.points.push(pos(e));paint()};
async function persist(s){if(!active||s.documentId!==active.id)return;try{await save("strokes",s);strokes.push(s);if(!active||active.id!==s.documentId)return;history.push({type:"add",stroke:s});redo=[];paint();updateNotes()}catch(e){console.error(e);tell("لم تُحفظ الكتابة. تحقق من مساحة التخزين وأعد المحاولة")}}
async function finish(){if(!draft)return;const s=draft;draft=null;if(!active||s.documentId!==active.id)return;if(s.points.length===1)s.points.push([...s.points[0]]);await persist(s)}ink.onpointerup=finish;ink.onpointercancel=finish;
let editing=false;
async function undo(){if(editing||!active)return;const h=history.at(-1);if(!h||h.stroke.documentId!==active.id)return;editing=true;try{if(h.type==="add")await remove("strokes",h.stroke.id);else await save("strokes",h.stroke);if(h.type==="add")strokes=strokes.filter(s=>s.id!==h.stroke.id);else strokes.push(h.stroke);if(!active||active.id!==h.stroke.documentId)return;history.pop();redo.push(h);paint();updateNotes()}catch(e){console.error(e);tell("تعذر التراجع؛ لم تتغير الكتابات المحفوظة")}finally{editing=false}}
async function redoOp(){if(editing||!active)return;const h=redo.at(-1);if(!h||h.stroke.documentId!==active.id)return;editing=true;try{if(h.type==="add")await save("strokes",h.stroke);else await remove("strokes",h.stroke.id);if(h.type==="add")strokes.push(h.stroke);else strokes=strokes.filter(s=>s.id!==h.stroke.id);if(!active||active.id!==h.stroke.documentId)return;redo.pop();history.push(h);paint();updateNotes()}catch(e){console.error(e);tell("تعذرت الإعادة؛ لم تتغير الكتابات المحفوظة")}finally{editing=false}}
$("undo").onclick=undo;$("redo").onclick=redoOp;
async function go(delta,turn=false){
 if(!pdf||!active)return;
 const previous=page;
 const step=readerMode==="spread"&&turn?(delta>=0?2:-2):delta;
 page=Math.min(pdf.numPages,Math.max(1,page+step));
 updateReaderBookmark();active.lastPage=page;active.updated=Date.now();await save("documents",active);
 if(!readerEditing&&fontMode==="native"){readerInfo();$("nativeFrame").src=nativeURL+"#view=Fit&page="+page}
 else if(!readerEditing&&["original","pdfjs"].includes(fontMode)){
  if(readerMode==="flip"&&page!==previous){
   const root=$("continuousReader");
   root.classList.remove("flip-next","flip-prev");void root.offsetWidth;
   root.classList.add(delta>0?"flip-next":"flip-prev");
   setTimeout(()=>root.classList.remove("flip-next","flip-prev"),520);
  }
  readerGoTo(page);
 }else render();
}
$("prev").onclick=()=>go(-1);$("next").onclick=()=>go(1);
$("pageJump").onclick=()=>{if(!pdf)return;const n=Number(prompt("رقم الصفحة (1 إلى "+pdf.numPages+")",page));if(Number.isInteger(n)&&n>=1&&n<=pdf.numPages)go(n-page)};
$("minus").onclick=()=>{autoFit=false;scale=Math.max(.3,scale-.15);render()};$("plus").onclick=()=>{autoFit=false;scale=Math.min(3,scale+.15);render()};$("fit").onclick=()=>{autoFit=true;render()};
let resizeTimer;addEventListener("resize",()=>{clearTimeout(resizeTimer);resizeTimer=setTimeout(()=>{applyDesktopReader();if(pdf&&autoFit){if(readerEditing)render();else if(["original","pdfjs"].includes(fontMode))startContinuous()}} ,220)});
$("favorite").onclick=async()=>{if(!active)return;active.favorite=!active.favorite;await save("documents",active);$("favorite").textContent=active.favorite?"★":"☆";refresh()};
async function saveBlob(blob,name){
 if(window.athatDesktop?.saveFile){
  const lower=name.toLowerCase();const kind=lower.endsWith(".athatbackup")?"backup":lower.endsWith(".txt")?"text":lower.endsWith(".png")?"png":"pdf";
  const result=await window.athatDesktop.saveFile(name,await blob.arrayBuffer(),kind);
  return Boolean(result?.saved)
 }
 const url=URL.createObjectURL(blob),a=document.createElement("a");
 a.href=url;a.download=name;document.body.append(a);a.click();a.remove();
 setTimeout(()=>URL.revokeObjectURL(url),60000);
 return true
}
$("toggleInk").onclick=()=>{inkVisible=!inkVisible;if(!inkVisible&&tool!=="pointer")chooseTool("pointer");$("toggleInk").textContent=inkVisible?"◉":"◎";$("toggleInk").title=inkVisible?"إخفاء الكتابة":"إظهار الكتابة";$("toggleInk").setAttribute("aria-pressed",String(inkVisible));paint()};
$("downloadOriginal").onclick=async()=>{if(!active)return;const file=active.file;try{const saved=await saveBlob(file,active.name);tell(saved?"تم حفظ نسخة من الملف الأصلي":"أُلغِي حفظ الملف")}catch(e){console.error(e);tell("تعذر حفظ الملف الأصلي: "+(e.message||"خطأ غير معروف"))}};
async function download(){if(!active||docBusy)return;const selected=active;docBusy=true;tell("تجهيز الملف للتنزيل...");try{const doc=await PDFDocument.load(await selected.file.arrayBuffer());const maxPages=doc.getPageCount();const invalid=strokes.filter(x=>x.documentId===selected.id&&(!Number.isInteger(x.page)||x.page<1||x.page>maxPages));if(invalid.length)throw Error("تعليقات مرتبطة بصفحات غير صالحة: "+invalid.length);const baseFont=await doc.embedFont(StandardFonts.Helvetica);for(const s of strokes.filter(x=>x.documentId===selected.id)){const p=doc.getPage(s.page-1),{width,height}=p.getSize(),hex=(s.color||"#780000").replace("#",""),color=rgb(parseInt(hex.slice(0,2),16)/255,parseInt(hex.slice(2,4),16)/255,parseInt(hex.slice(4,6),16)/255);if(s.tool==="text"||s.tool==="comment"){
 const lines=annotationLines(s.text);
 if(!lines.some(line=>line.length))continue;
 const fontSize=s.size||13,ratio=3,pad=fontSize*.5;
 const canvas=document.createElement("canvas"),measure=canvas.getContext("2d");
 measure.font=`${fontSize*ratio}px sans-serif`;
 const measured=Math.max(...lines.map(line=>measure.measureText(line).width),1);
 canvas.width=Math.min(16000,Math.ceil(measured+2*pad*ratio));
 canvas.height=Math.min(16000,Math.ceil((fontSize*1.2+(lines.length-1)*fontSize*1.4+fontSize*.35+pad)*ratio));
 const cc=canvas.getContext("2d");
 drawAnnotationLines(cc,lines,canvas.width-pad*ratio,fontSize*1.2*ratio,fontSize*ratio,s.color||"#780000");
 const png=await doc.embedPng(canvas.toDataURL("image/png"));
 const imgW=canvas.width/ratio,imgH=canvas.height/ratio;
 const anchorX=s.points[0][0]*width,anchorY=(1-s.points[0][1])*height;
 p.drawImage(png,{x:anchorX-imgW+pad,y:anchorY+fontSize*1.2-imgH,width:imgW,height:imgH});
 continue
 }const n=s.points;const segments=s.tool==="rect"?[[n[0],[n.at(-1)[0],n[0][1]]],[[n.at(-1)[0],n[0][1]],n.at(-1)],[n.at(-1),[n[0][0],n.at(-1)[1]]],[[n[0][0],n.at(-1)[1]],n[0]]]:n.slice(1).map((v,i)=>[n[i],v]);for(const [a,b]of segments){p.drawLine({start:{x:a[0]*width,y:(1-a[1])*height},end:{x:b[0]*width,y:(1-b[1])*height},thickness:s.tool==="highlight"?12:s.size||2,color,opacity:s.tool==="highlight"?.36:1})}}const data=await doc.save();const saved=await saveBlob(new Blob([data],{type:"application/pdf"}),selected.name.replace(/\.pdf$/i,"")+"-ATHAT.pdf");tell(saved?"تم حفظ نسخة مشروحة من PDF":"أُلغِي تصدير النسخة المشروحة")}catch(e){console.error(e);tell("تعذر التصدير: "+(e.message||"قد يكون الملف محميًا أو غير مدعوم"))}finally{docBusy=false}}
$("download").onclick=download;$("share").onclick=()=>{if(navigator.share)navigator.share({title:active?.name||"PDF.ATHAT",url:location.href}).catch(()=>{});else tell("استخدم تنزيل PDF ثم شاركه من الجهاز")};
const panelModes=["searchPanel","notesPanel","toolsPanel"];function closePanel(){$("panel").hidden=true;for(const x of [...panelModes,"fontPanel"])$(x).hidden=true}function showPanel(mode){$("panel").hidden=false;for(const x of [...panelModes,"fontPanel"])$(x).hidden=x!==mode;$("panelTitle").textContent=({searchPanel:"البحث داخل المستند",notesPanel:"التعليقات",toolsPanel:"أدوات التحرير",fontPanel:"خيارات عرض الخط العربي"})[mode];for(const x of ["bottomSearch","bottomRead","bottomNotes","bottomTools"])$(x).classList.toggle("selected",x===({searchPanel:"bottomSearch",notesPanel:"bottomNotes",toolsPanel:"bottomTools"})[mode]);if(mode==="notesPanel")updateNotes()}
$("closePanel").onclick=closePanel;$("searchToggle").onclick=()=>showPanel("searchPanel");$("bottomSearch").onclick=()=>showPanel("searchPanel");$("bottomNotes").onclick=()=>showPanel("notesPanel");$("bottomTools").onclick=()=>showPanel("toolsPanel");$("bottomRead").onclick=()=>{closePanel();chooseTool("pointer");$("bottomRead").classList.add("selected")};
const tools=[["pointer","تصفح","↖"],["pen","قلم","✎"],["highlight","تظليل","◩"],["eraser","ممحاة","⌫"],["textTool","نص","T"],["commentTool","تعليق","▤"],["shapeTool","مستطيل","▢"],["signatureTool","توقيع","〰"]];for(const [id,label,icon]of tools){const b=document.createElement("button");b.innerHTML="<span>"+icon+"</span>"+label;b.onclick=()=>$(id).click();$("toolsGrid").append(b)}
function updateNotes(){if(!active)return;$("notesList").replaceChildren();const matching=strokes.filter(x=>x.documentId===active.id);for(const s of matching){const b=document.createElement("button");b.className="result";b.textContent="صفحة "+s.page+" — "+(s.text||({pen:"كتابة بالقلم",highlight:"تظليل",signature:"توقيع",rect:"مستطيل"})[s.tool]||"تعليق");b.onclick=()=>{go(s.page-page);closePanel()};$("notesList").append(b)}if(!matching.length)$("notesList").textContent="لم تُضف تعليقات بعد."}
const norm=t=>String(t||"").normalize("NFKC").replace(/[\u064B-\u065F\u0670\u0640]/g,"").toLowerCase();
$("searchBtn").onclick=async()=>{
 if(!pdf||searching)return;
 const q=norm($("searchInput").value.trim());
 if(!q)return tell("اكتب كلمة للبحث");
 searching=true;$("searchBtn").disabled=true;
 const box=$("searchResults");box.textContent="جاري البحث داخل صفحات الكتاب...";
 const currentDoc=active?.id;
 try{
  const results=[];
  for(let i=1;i<=pdf.numPages;i++){
   if(active?.id!==currentDoc)break;
   const pageObj=await pdf.getPage(i);
   const content=await pageObj.getTextContent();
   const plain=content.items.map(item=>item.str||"").join(" ");
   const normalized=norm(plain),index=normalized.indexOf(q);
   if(index>=0){
    const before=Math.max(0,index-54),after=Math.min(plain.length,index+q.length+85);
    results.push({page:i,snippet:(before?"…":"")+plain.slice(before,after)+(after<plain.length?"…":"")});
   }
   if(i%15===0)box.textContent="تم البحث في "+i+" من "+pdf.numPages+" صفحة...";
  }
  if(active?.id!==currentDoc)return;
  box.replaceChildren();
  if(!results.length)box.textContent="لا توجد نتائج في النص القابل للبحث. قد يكون الكتاب مصورًا ويحتاج إلى OCR.";
  else{
   const count=document.createElement("p");count.textContent="النتائج: "+results.length+" صفحة";box.append(count);
   for(const match of results.slice(0,200)){
    const button=document.createElement("button");button.className="result";button.type="button";
    const title=document.createElement("strong");title.textContent="الصفحة "+match.page;
    const snippet=document.createElement("small");snippet.textContent=match.snippet;snippet.dir="auto";
    snippet.style.cssText="display:block;margin-top:5px;line-height:1.6;overflow-wrap:anywhere";
    button.append(title,snippet);
    button.onclick=()=>{go(match.page-page);closePanel()};
    box.append(button);
   }
  }
 }catch(error){console.error(error);tell("تعذر البحث في هذا الملف")}
 finally{searching=false;$("searchBtn").disabled=false}
};
$("searchInput").onkeydown=e=>{if(e.key==="Enter")$("searchBtn").click()};
$("nativeToggle").onclick=()=>setFontMode(fontMode==="native"?"original":"native");
$("thumbToggle").onclick=()=>toggleThumbs($("thumbs").hidden);$("closeThumbs").onclick=()=>toggleThumbs(false);
async function toggleThumbs(show){$("thumbs").hidden=!show;if(!show||!pdf)return;const holder=$("thumbList");holder.replaceChildren();for(let i=1;i<=Math.min(pdf.numPages,40);i++){const b=document.createElement("button");b.className="thumb-card"+(i===page?" selected":"");b.textContent="صفحة "+i;b.onclick=()=>{go(i-page);toggleThumbs(false)};holder.append(b)}}
window.addEventListener("keydown",e=>{if((e.ctrlKey||e.metaKey)&&e.key==="s"){e.preventDefault();download()}if(e.key==="Escape"){closePanel();chooseTool("pointer");toggleSidebar(false)}});
try{db=await openDB();
 const migrationKey="pdfathat-upload-dates-migrated-v1"+(window.__pdfAccountId?":"+window.__pdfAccountId:"");
 let migrated=false;try{migrated=localStorage.getItem(migrationKey)==="yes"}catch(_){}
 if(!migrated){
  try{await backfillLegacyUploadDates();try{localStorage.setItem(migrationKey,"yes")}catch(_){}}
  catch(error){console.warn("Could not backfill older PDF upload dates; keep library accessible",error)}
 }
 strokes=await getAll("strokes");await refresh();if((await getAll("documents")).some(d=>!d.deleted))showLibrary();document.documentElement.dataset.ready="yes"}catch(e){console.error(e);tell("التخزين المحلي غير متاح في المتصفح");document.documentElement.dataset.ready="storage-error"}

// The peer-to-peer transport writes only to this account's IndexedDB.
// Refresh cached lists and ink after a remote addition; never erase local edits.
window.addEventListener('pdf-athat-sync-folders',event=>{
 const names=event.detail?.names;
 if(!Array.isArray(names))return;
 const safe=names.filter(x=>typeof x==='string'&&x.trim()&&x.length<=40);
 const current=new Set(libraryCustomFolders);
 let changed=false;
 for(const name of safe)if(!current.has(name)){current.add(name);changed=true}
 if(changed){libraryCustomFolders=[...current];saveFolders();void renderLibrary()}
});
let peerRefreshBusy=false;
window.addEventListener('pdf-athat-sync-update',async()=>{
 if(peerRefreshBusy||!db)return;
 peerRefreshBusy=true;
 try{
  const newNotes=await getAll('strokes');
  const ids=new Set(strokes.map(n=>n.id));
  for(const note of newNotes)if(!ids.has(note.id))strokes.push(note);
  await refresh();
  if(!active)await renderLibrary();
  if(active&&!draft&&readerEditing)paint();
 }catch(error){console.warn('pdf_peer_ui_refresh',error?.name)}
 finally{peerRefreshBusy=false}
});
if("serviceWorker"in navigator)navigator.serviceWorker.register("./sw.js").catch(()=>{});

function showNativeReader(){
 if(!active||!nativeURL)return;
 if(readerMode!=="single"){fontMode="pdfjs";void startContinuous();return}
 stopContinuous();
 readerEditing=false;
 fontMode="native";
 applyDesktopReader();
 $("viewer").classList.remove("editing-mode");
 $("viewer").classList.add("reading-mode","native-reading");
 $("continuousReader").hidden=true;
 $("sheet").hidden=true;
 $("textReader").hidden=true;
 $("nativePreview").hidden=false;
 $("nativeFrame").src=nativeURL+"#view=Fit&page="+page;
 $("readerFab").title="الانتقال إلى وضع التعليق على الملف";
 readerInfo();
}
function setFontMode(mode){
 if(mode==="native"){showNativeReader();closePanel();return}
 $("viewer").classList.remove("native-reading");
 fontMode=mode;
 if(mode==="original"&&!pdfiumDoc){mode="pdfjs";fontMode=mode}
 $("nativePreview").hidden=true;
 $("textReader").hidden=mode!=="text";
 $("sheet").hidden=mode==="text";
 chooseTool("pointer");closePanel();
 $("fontStatus").textContent=mode==="original"?"محرك PDFium نشط":mode==="pdfjs"?"محرك PDF.js نشط":"وضع القراءة النصية";
 if(mode==="text"){readerEditing=false;$("viewer").classList.remove("reading-mode");$("viewer").classList.add("editing-mode");renderArabicText()}
 else if(readerEditing)render();else startContinuous()
}
$("fontFix").onclick=()=>showPanel("fontPanel");
$("fontNormal").onclick=()=>setFontMode("original");$("fontPdfjs").onclick=()=>setFontMode("pdfjs");
$("fontText").onclick=()=>setFontMode("text");
$("fontNative").onclick=()=>setFontMode("native");
function normalizeArabic(t){return t.normalize("NFKC").replace(/[\u0640]/g,"")}
async function renderArabicText(){if(!pdf)return;const seq=++textRenderSeq;const root=$("textReader");root.replaceChildren();root.textContent="جاري استخراج النص العربي...";try{const p=await pdf.getPage(page),content=await p.getTextContent();if(seq!==textRenderSeq||fontMode!=="text")return;root.replaceChildren();const spans=content.items.filter(i=>i.str&&i.str.trim());if(!spans.length){root.textContent="لا يوجد نص قابل للاستخراج. قد يكون المستند صورة، أو يحتاج إلى OCR.";return}const groups=[];let lastY=null,line=[];for(const i of spans){const y=i.transform?.[5]??0;if(lastY!==null&&Math.abs(y-lastY)>4){groups.push(line);line=[]}line.push(i.str);lastY=y}if(line.length)groups.push(line);for(const line of groups){const p=document.createElement("p");p.textContent=normalizeArabic(line.join(" "));root.append(p)}$("pages").textContent=page+" / "+pdf.numPages;$("prev").disabled=page===1;$("next").disabled=page===pdf.numPages}catch(e){console.error(e);root.textContent="تعذر استخراج النص من الملف. جرّب العرض الأصلي أو عارض الجهاز."}}


/* Reader-first interface: continuous page rendering is independent from the edit canvas.
   Only the current viewport and a small page neighborhood hold pixel buffers. */
function stopContinuous(){
 continuousToken++;
 readerObserver?.disconnect();readerObserver=null;
 readerQueue=[];readerRenderKeys.clear();readerNodes=[];
 if(readerSaveTimer){clearTimeout(readerSaveTimer);readerSaveTimer=null}
 $("continuousReader").replaceChildren();
}
function readerViewportWidth(){const d=$("desk");return Math.max(200,d.clientWidth-(desktopSingle()?24:isMobile()?2:28))}
function isPagedLayout(){return readerMode!=="vertical"}
function activePagedNumbers(){
 if(readerMode==="spread")return [page,page+1].filter(n=>n<=pdf.numPages);
 if(readerMode==="grid")return Array.from({length:pdf.numPages},(_,i)=>i+1);
 return [page];
}
function readerViewportHeight(){return Math.max(120,$("desk").clientHeight-24)}
function readerDimensions(pdfPage){
 const v=pdfPage.getViewport({scale:1});
 const fitPage=desktopSingle()||isPagedLayout();
 const width=readerMode==="spread"?readerViewportWidth()/2-14:readerMode==="grid"?Math.min(180,readerViewportWidth()/4-12):readerViewportWidth();
 const height=readerMode==="grid"?240:readerViewportHeight();
 const cssScale=fitPage
  ? Math.min(3,Math.max(.08,Math.min(width/v.width,height/v.height)*readerZoom))
  : Math.min(3,Math.max(.25,readerViewportWidth()/v.width*readerZoom));
 const viewport=pdfPage.getViewport({scale:cssScale});
 // Full-page desktop reading needs a high-resolution backing buffer, even on 1x displays.
 // Limit total pixels and canvas edges to avoid out-of-memory failures on large PDF pages.
 const ratio=isPagedLayout()
  ? Math.max(.5,Math.min(3.5,Math.max(readerMode==="grid"?1.5:3,devicePixelRatio||1),Math.sqrt((readerMode==="grid"?1000000:24000000)/Math.max(1,viewport.width*viewport.height)),8192/Math.max(1,viewport.width),8192/Math.max(1,viewport.height)))
  : Math.min(devicePixelRatio||1,2.5,Math.sqrt(8500000/Math.max(1,viewport.width*viewport.height)));
 return {viewport,ratio};
}
function updateReaderBookmark(){
 const marked=Number.isInteger(active?.bookmarkPage)&&active.bookmarkPage>0;
 $("readerBookmark").textContent=marked&&active.bookmarkPage===page?"🔖 تحديث فاصل القراءة (الصفحة "+page+")":"🔖 وضع فاصل عند الصفحة "+page;
 $("readerBookmarkGo").hidden=!marked;
 $("readerBookmarkClear").hidden=!marked;
 if(marked)$("readerBookmarkGo").textContent="↩ العودة إلى فاصل القراءة: "+active.bookmarkPage;
}
function readerInfo(){
 $("readerPageInfo").textContent=page+" / "+(pdf?.numPages||1);
 $("readerModeSelect").value=readerMode;
 $("readerRTLToggle").checked=readerRTL;
 $("viewer").dataset.readerMode=readerMode;
 $("viewer").classList.toggle("reader-rtl",readerRTL);
 $("readerPagePrev").disabled=page<=1;
 $("readerPageNext").disabled=!pdf||(readerMode==="spread"?page+1>=pdf.numPages:page>=pdf.numPages);
 updateReaderBookmark();
 $("readerFab").textContent=readerEditing?"✓":"✎";
 $("readerFab").title=readerEditing?"إنهاء التعليق والعودة للقراءة":"الكتابة والتظليل على الصفحة";
 $("readerFab").setAttribute("aria-label",$("readerFab").title);
}
async function startContinuous(){
 if(!pdf||!active||readerEditing||!["original","pdfjs"].includes(fontMode))return;
 stopContinuous();
 applyDesktopReader();
 if(isPagedLayout()){await renderPagedMode();return}
 const token=continuousToken,root=$("continuousReader"),pdfPage=await pdf.getPage(1);
 if(token!==continuousToken)return;
 const basic=readerDimensions(pdfPage);
 const total=pdf.numPages;
 const nodes=document.createDocumentFragment();
 for(let n=1;n<=total;n++){
  const el=document.createElement("section");el.className="read-page";el.dataset.page=String(n);
  el.setAttribute("aria-label","صفحة "+n);
  el.style.width=Math.ceil(basic.viewport.width)+"px";
  el.style.height=Math.ceil(basic.viewport.height)+"px";
  readerNodes[n]=el;nodes.append(el)
 }
 root.replaceChildren(nodes);
 root.hidden=false;$("sheet").hidden=true;$("nativePreview").hidden=true;$("textReader").hidden=true;
 $("viewer").classList.remove("editing-mode");$("viewer").classList.add("reading-mode");
 readerInfo();
 readerObserver=new IntersectionObserver(entries=>{
  if(token!==continuousToken)return;
  for(const e of entries)if(e.isIntersecting)readerQueuePage(Number(e.target.dataset.page),token);
 },{root:$("desk"),rootMargin:"75% 0px 75% 0px",threshold:0});
 for(let n=1;n<=total;n++)readerObserver.observe(readerNodes[n]);
 $("desk").onscroll=onContinuousScroll;
 readerGoTo(page,false);
 readerQueuePage(page,token,true);
 readerQueuePage(Math.min(total,page+1),token);
}
async function renderPagedMode(){
 if(!pdf||!active||readerEditing)return;
 const token=continuousToken,root=$("continuousReader"),numbers=activePagedNumbers();
 $("desk").scrollTop=readerMode==="grid"?0:$("desk").scrollTop;
 const nodes=document.createDocumentFragment();
 const sample=readerMode==="grid"?await pdf.getPage(1):null;
 if(token!==continuousToken)return;
 const sampleViewport=sample?readerDimensions(sample).viewport:null;
 for(const n of numbers){
  const viewport=sampleViewport||(await pdf.getPage(n).then(p=>readerDimensions(p).viewport));
  if(token!==continuousToken)return;
  const node=document.createElement("section");
  node.className="read-page";node.dataset.page=String(n);
  node.setAttribute("aria-label","صفحة "+n);
  node.style.width=viewport.width+"px";node.style.height=viewport.height+"px";
  if(readerMode==="grid"){
   node.tabIndex=0;node.setAttribute("role","button");node.title="افتح الصفحة "+n;
   node.onclick=()=>{page=n;void setReaderMode("single")};
   node.onkeydown=event=>{if(event.key==="Enter"){event.preventDefault();page=n;void setReaderMode("single")}};
  }
  readerNodes[n]=node;nodes.append(node);
 }
 if(token!==continuousToken)return;
 root.replaceChildren(nodes);
 root.hidden=false;$("sheet").hidden=true;$("nativePreview").hidden=true;$("textReader").hidden=true;
 $("viewer").classList.remove("editing-mode","native-reading");$("viewer").classList.add("reading-mode");
 $("desk").onscroll=null;readerInfo();
 if(readerMode==="grid"){
  readerObserver=new IntersectionObserver(entries=>{
   if(token!==continuousToken)return;
   for(const entry of entries)if(entry.isIntersecting)readerQueuePage(Number(entry.target.dataset.page),token);
  },{root:$("desk"),rootMargin:"200px",threshold:0});
  for(const n of numbers)readerObserver.observe(readerNodes[n]);
  readerQueuePage(Math.max(1,Math.min(numbers.length,page)),token,true);
 }else for(const n of numbers)readerQueuePage(n,token,true);
}
async function setReaderMode(next){
 if(!pdf||!active||!["single","spread","vertical","flip","horizontal","grid"].includes(next))return;
 readerMode=next;active.readerMode=next;active.readerRTL=readerRTL;
 if(next==="spread"&&page%2===0)page=Math.max(1,page-1);
 active.lastPage=page;await save("documents",active);
 $("readerOptions").hidden=true;
 $("viewer").classList.remove("native-reading");
 applyDesktopReader();
 if(!readerEditing){
  if(fontMode==="native")fontMode=pdfiumDoc?"original":"pdfjs";
  await startContinuous()
 }
 readerInfo();
}
function readerGoTo(n,smooth=true){
 if(!pdf)return;
 page=Math.max(1,Math.min(pdf.numPages,n));readerInfo();
 if(!readerEditing){
  if(isPagedLayout()){
   stopContinuous();
   void renderPagedMode();
   return;
  }
  const el=readerNodes[page];
  if(el)el.scrollIntoView({behavior:smooth?"smooth":"instant",block:"start"});
  readerQueuePage(page,continuousToken,true);
 }
}
function readerQueuePage(n,token,urgent=false){
 if(token!==continuousToken||!pdf||!readerNodes[n]||readerNodes[n].classList.contains("rendered")||readerRenderKeys.has(n))return;
 readerRenderKeys.add(n);
 if(urgent)readerQueue.unshift(n);else readerQueue.push(n);
 if(!readerWorking)void pumpContinuous(token)
}
async function pumpContinuous(token){
 if(readerWorking)return;
 readerWorking=true;
 try{
  while(readerQueue.length&&token===continuousToken&&!readerEditing){
   const n=readerQueue.shift();readerRenderKeys.delete(n);
   const el=readerNodes[n];if(!el||el.classList.contains("rendered"))continue;
   try{await renderContinuousPage(n,token)}catch(err){console.error("Continuous reader page",n,err);el.dataset.error="true"}
  }
 }finally{
  readerWorking=false;
  if(readerQueue.length&&!readerEditing)void pumpContinuous(continuousToken)
 }
}
async function renderContinuousPage(n,token){
 const el=readerNodes[n],p=await pdf.getPage(n);
 if(token!==continuousToken||!el)return;
 const {viewport,ratio}=readerDimensions(p),width=Math.ceil(viewport.width*ratio),height=Math.ceil(viewport.height*ratio);
 const canvas=document.createElement("canvas");canvas.width=width;canvas.height=height;canvas.style.width=viewport.width+"px";canvas.style.height=viewport.height+"px";
 el.style.width=viewport.width+"px";el.style.height=viewport.height+"px";
 let ok=false;
 if(fontMode==="original"&&pdfiumDoc&&viewport.rotation===0){
  try{
   const bitmap=await pdfiumDoc.renderPage(n,viewport.scale*ratio);
   if(token!==continuousToken)return;
   if(Math.abs(bitmap.width-width)>width*.035||Math.abs(bitmap.height-height)>height*.035)throw Error("Unexpected PDFium bitmap size");
   canvas.width=bitmap.width;canvas.height=bitmap.height;
   canvas.getContext("2d",{alpha:false}).putImageData(new ImageData(new Uint8ClampedArray(bitmap.data),bitmap.width,bitmap.height),0,0);
   ok=true;
  }catch(err){console.warn("PDFium failed; PDF.js renders this page",n,err)}
 }
 if(!ok){
  const task=p.render({canvasContext:canvas.getContext("2d",{alpha:false}),viewport,transform:[ratio,0,0,ratio,0,0],intent:"display"});
  await task.promise;
 }
 if(token!==continuousToken||readerNodes[n]!==el)return;
 const overlay=document.createElement("canvas");
 overlay.className="read-annotation";overlay.width=canvas.width;overlay.height=canvas.height;
 overlay.style.width=viewport.width+"px";overlay.style.height=viewport.height+"px";
 el.replaceChildren(canvas,overlay);el.classList.add("rendered");delete el.dataset.error;
 paintReaderOverlay(overlay,n);
}
function paintReaderOverlay(canvas,n){
 const context=canvas.getContext("2d"),w=canvas.width,h=canvas.height;
 context.clearRect(0,0,w,h);if(!inkVisible)return;
 for(const s of strokes.filter(x=>x.documentId===active?.id&&x.page===n)){
  const points=s.points||[];if(!points.length)continue;
  context.save();context.strokeStyle=s.color||"#780000";context.fillStyle=s.color||"#780000";
  context.globalAlpha=s.tool==="highlight"?.36:1;
  context.lineWidth=(s.size||(s.tool==="highlight"?16:3))*w/Math.max(1,canvas.getBoundingClientRect().width);
  context.lineJoin="round";context.lineCap="round";
  if(s.tool==="text"||s.tool==="comment"){context.globalAlpha=1;drawAnnotationLines(context,annotationLines(s.text),points[0][0]*w,points[0][1]*h,Math.round((s.size||15)*w/Math.max(1,canvas.getBoundingClientRect().width)),s.color||"#780000")}
  else if(s.tool==="rect"){const a=points[0],b=points.at(-1);context.strokeRect(a[0]*w,a[1]*h,(b[0]-a[0])*w,(b[1]-a[1])*h)}
  else if(points.length>1){context.beginPath();points.forEach(([x,y],i)=>i?context.lineTo(x*w,y*h):context.moveTo(x*w,y*h));context.stroke()}
  context.restore()
 }
}
function refreshReaderOverlays(){for(let n=1;n<readerNodes.length;n++){const overlay=readerNodes[n]?.querySelector(".read-annotation");if(overlay)paintReaderOverlay(overlay,n)}}
function onContinuousScroll(){
 if(readerEditing||!pdf||!readerNodes.length)return;
 const desk=$("desk"),top=desk.getBoundingClientRect().top,threshold=top+Math.min(desk.clientHeight*.25,180);
 let selected=page,closest=Infinity;
 // Each placeholder has a fixed position even while its PDF pixels are unloaded.
 for(let n=1;n<readerNodes.length;n++){
  const rect=readerNodes[n]?.getBoundingClientRect();if(!rect)continue;
  const diff=rect.bottom>=threshold?Math.abs(rect.top-threshold):Math.abs(rect.bottom-threshold)+2000;
  if(diff<closest){closest=diff;selected=n}
 }
 if(selected!==page){
  page=selected;readerInfo();
  if(readerSaveTimer)clearTimeout(readerSaveTimer);
  const id=active?.id,number=selected;
  readerSaveTimer=setTimeout(async()=>{if(active?.id!==id||readerEditing)return;active.lastPage=number;active.updated=Date.now();try{await save("documents",active)}catch(e){console.error(e)}},600);
 }
 const low=Math.max(1,page-3),high=Math.min(pdf.numPages,page+3);
 for(let n=1;n<readerNodes.length;n++){
  if(n>=low&&n<=high){readerQueuePage(n,continuousToken);continue}
  const el=readerNodes[n];if(el?.classList.contains("rendered")){
   el.replaceChildren();el.classList.remove("rendered");
  }
 }
}
async function setReaderEditing(enabled){
 if(!pdf||!active)return;
 if(enabled&&fontMode==="native"){fontMode=pdfiumDoc?"original":"pdfjs";$("viewer").classList.remove("native-reading");$("nativePreview").hidden=true}
  // Ink must sit above the same faithful PDFium bitmap instead of re-typesetting Arabic via PDF.js.
  if(enabled&&pdfiumDoc&&fontMode!=="original")fontMode="original"
 if(enabled&&!["original","pdfjs"].includes(fontMode)){tell("اختر عرض PDFium أو PDF.js قبل التحرير");return}
 readerEditing=enabled;
 applyDesktopReader();
 $("readerOptions").hidden=true;closePanel();
 chooseTool("pointer");
 if(enabled){
  stopContinuous();
  $("desk").onscroll=null;
  $("viewer").classList.remove("reading-mode");$("viewer").classList.add("editing-mode");
  $("sheet").hidden=false;await render();
  $("desk").scrollTop=0;
 }else{
  $("viewer").classList.remove("editing-mode");$("viewer").classList.add("reading-mode");
  $("sheet").hidden=true;await startContinuous()
 }
 readerInfo();
}
$("readerFab").onclick=()=>setReaderEditing(!readerEditing);
$("readerBack").onclick=()=>{closeDocument();toggleSidebar(true)};
$("readerThumbnails").onclick=()=>toggleThumbs($("thumbs").hidden);
$("readerSearch").onclick=()=>showPanel("searchPanel");
$("readerNotes").onclick=()=>showPanel("notesPanel");
$("readerMenuBtn").onclick=()=>{$("readerOptions").hidden=!$("readerOptions").hidden};
$("readerLibrary").onclick=()=>{$("readerOptions").hidden=true;closeDocument()};
$("readerOpenFile").onclick=()=>{$("readerOptions").hidden=true;$("file").click()};
$("readerOriginal").onclick=()=>{$("readerOptions").hidden=true;$("downloadOriginal").click()};
$("readerExport").onclick=()=>{$("readerOptions").hidden=true;$("download").click()};
$("readerEngines").onclick=()=>{$("readerOptions").hidden=true;showPanel("fontPanel")};
$("readerToggleInk").onclick=()=>{$("readerOptions").hidden=true;$("toggleInk").click();refreshReaderOverlays()};
$("readerBookmark").onclick=async()=>{
 if(!active||!pdf)return;
 active.bookmarkPage=page;
 await save("documents",active);
 updateReaderBookmark();
 $("readerOptions").hidden=true;
 tell("حُفظ فاصل القراءة عند الصفحة "+page+" على هذا الجهاز");
};
$("readerBookmarkGo").onclick=async()=>{
 if(!active||!pdf||!Number.isInteger(active.bookmarkPage))return;
 $("readerOptions").hidden=true;
 await go(active.bookmarkPage-page);
};
$("readerBookmarkClear").onclick=async()=>{
 if(!active)return;
 delete active.bookmarkPage;
 await save("documents",active);
 updateReaderBookmark();
 $("readerOptions").hidden=true;
 tell("أُزيل فاصل القراءة");
};
$("readerZoomOut").onclick=()=>{$("readerOptions").hidden=true;if(readerEditing)$("minus").click();else{readerZoom=Math.max(.5,readerZoom-.15);startContinuous()}};
$("readerZoomIn").onclick=()=>{$("readerOptions").hidden=true;if(readerEditing)$("plus").click();else{readerZoom=Math.min(2.5,readerZoom+.15);startContinuous()}};
$("readerFit").onclick=()=>{$("readerOptions").hidden=true;readerZoom=1;if(readerEditing)$("fit").click();else startContinuous()};
$("readerPageInfo").onclick=()=>{$("pageJump").click()};
$("readerPagePrev").onclick=()=>void go(-1,true);
$("readerPageNext").onclick=()=>void go(1,true);
$("readerModeSelect").onchange=e=>void setReaderMode(e.target.value);
$("readerRTLToggle").onchange=async e=>{
 readerRTL=e.target.checked;
 if(active){active.readerRTL=readerRTL;await save("documents",active)}
 readerInfo();
 if(readerMode!=="single"&&readerMode!=="vertical"&&fontMode!=="native")await startContinuous();
};
let touchStart=null;
$("desk").addEventListener("touchstart",e=>{
 if(!active||readerEditing||!["horizontal","flip","single","spread"].includes(readerMode)||e.touches.length!==1)return;
 touchStart={x:e.touches[0].clientX,y:e.touches[0].clientY};
},{passive:true});
$("desk").addEventListener("touchend",e=>{
 if(!touchStart||!active||readerEditing)return;
 const deltaX=e.changedTouches[0].clientX-touchStart.x,deltaY=e.changedTouches[0].clientY-touchStart.y;
 touchStart=null;
 if(Math.abs(deltaX)<65||Math.abs(deltaX)<Math.abs(deltaY)*1.4)return;
 void go(deltaX*(readerRTL?1:-1)>0?1:-1,true);
},{passive:true});
$("readerOpenNativeTab").onclick=async()=>{
 // Keep the browser's native PDF renderer inside PDF.ATHAT. Opening the blob
 // in a separate tab strands mobile users without an in-app return button.
 if(!active||!nativeURL)return;
 $("readerOptions").hidden=true;
 if(readerMode!=="single")await setReaderMode("single");
 if(active&&nativeURL)setFontMode("native");
};
$("viewer").addEventListener("pointermove",event=>{
 if(!desktopSingle()||!desktopReaderSettings.autoHide)return;
 $("viewer").classList.toggle("desktop-controls-visible",event.clientY<=84);
});
$("viewer").addEventListener("pointerleave",()=>{$("viewer").classList.remove("desktop-controls-visible")});
document.addEventListener("keydown",event=>{
 if(!active||!isDesktopReader()||!isPagedLayout()||readerMode==="grid"||readerEditing||event.altKey||event.ctrlKey||event.metaKey)return;
 const target=event.target;
 if(target?.closest?.("input,textarea,select,[contenteditable],dialog[open]"))return;
 if(event.key==="ArrowRight"||event.key==="PageUp"){event.preventDefault();void go(-1,true)}
 else if(event.key==="ArrowLeft"||event.key==="PageDown"||event.key===" "){event.preventDefault();void go(1,true)}
 else if(event.key==="Home"){event.preventDefault();void go(1-page)}
 else if(event.key==="End"){event.preventDefault();void go(pdf.numPages-page)}
});
$("desk").addEventListener("wheel",event=>{
 if(!active||!isDesktopReader()||!isPagedLayout()||readerMode==="grid"||readerEditing||fontMode==="native"||Math.abs(event.deltaY)<4||event.ctrlKey)return;
 event.preventDefault();
 const stamp=performance.now();
 if(stamp-($("desk")._lastPageWheel||0)<450)return;
 $("desk")._lastPageWheel=stamp;
 void go(event.deltaY>0?1:-1,true);
},{passive:false});

// Original PDF viewing does not re-typeset the document or alter embedded fonts.
$("fontOpenOriginal").onclick=()=>{if(!active)return;const url=URL.createObjectURL(active.file);const win=window.open(url,"_blank","noopener,noreferrer");if(!win){const link=document.createElement("a");link.href=url;link.download=active.name;link.click();tell("إذا تعذر فتح الملف في تبويب جديد، سيتم تنزيل الأصل للقراءة بتطبيق PDF")}setTimeout(()=>URL.revokeObjectURL(url),120000)};




// Zadi backup helpers: optional extension to version 3, with safe document-ID remapping.
function zadiName(value){return typeof value==="string"&&value.trim()?value.trim().slice(0,80):"زادي اليومي"}
function zadiCompleted(session){return !!session?.items?.length&&session.items.every(x=>x.read===x.to-x.from+1)}

// Page cursor is independent of recorded reading progress.
function zadiPageAt(session,index){
 if(!Number.isSafeInteger(index)||index<0)return null;
 let remaining=index;
 for(const item of session?.items||[]){const length=item.to-item.from+1;if(remaining<length)return {item,page:item.from+remaining,index};remaining-=length}
 return null;
}
function zadiResumeIndex(session){
 let index=0;
 for(const item of session?.items||[]){const length=item.to-item.from+1;if(item.read<length)return index+item.read;index+=length}
 return 0;
}
function zadiAdvanceProgress(state,day,id,n){
 const session=state.sessions[day],x=session?.items.find(v=>v.id===id);
 if(!x||n<x.from||n>x.to)throw Error("تغيرت خطة القراءة، أعد فتح الورد");
 if(n<x.from+x.read)return false;
 if(n!==x.from+x.read)throw Error("اقرأ الصفحات السابقة أولًا لتسجيل الإنجاز");
 const b=state.books.find(v=>v.id===id);if(!b)throw Error("الكتاب لم يعد في الخطة");
 x.read++;const before=b.next;b.next=Math.max(b.next,n+1);if(before<=b.end&&b.next>b.end){b.cycles=zadiCycles(b)+1;b.completedOn=day}
 if(zadiCompleted(session)&&!session.celebrated&&!session.deferred){session.celebrated=true;return true}
 return false;
}

function zadiEncouragement(day){
 const messages=["أحسنت! خطوة صغيرة اليوم، وأثر كبير مع الأيام.","ما أجمل أن تجعل للمعرفة نصيبًا ثابتًا من يومك.","بارك الله في وقتك وعلمك. واصل، فالقليل المتواصل يصنع الكثير.","أتممت وردك؛ كل صفحة تقرؤها تضيف شيئًا إلى رحلتك.","إنجاز اليوم ثمرة التزامك. استمر غدًا على مهل.","صفحات اليوم لبنة في بناء معرفتك. أحسنت.","أحسنت صنعًا؛ الاستمرار أهم من كثرة الصفحات.","زادٌ من العلم، وخطوة نحو نفسك التي تطمح إليها.","جميل أن تختم يومك بمعرفة جديدة. دمت قارئًا.","اجعل هذا الإنجاز بداية جديدة، لا نهاية الرحلة.","كل يوم تقرأ فيه هو فرصة للنمو والفهم.","هنيئًا لك هذا الإنجاز. غدًا موعد مع معرفة جديدة.","لا تستصغر ما قرأت؛ تراكم القليل يصنع الفرق.","أتممت ما وعدت به نفسك اليوم. استمر بثبات.","ليكن العلم نافعًا والعمل به حاضرًا. بارك الله في زادك.","خطوة بعد خطوة، وصفحة بعد صفحة، تتسع آفاقك."];
 const n=Math.floor(Date.parse(day+"T00:00:00Z")/86400000);return messages[Number.isFinite(n)?((n%messages.length)+messages.length)%messages.length:0];
}
function validateZadiBackup(raw,allowedIds){
 const invalid=()=>{throw Error("بيانات زادي في النسخة الاحتياطية غير صالحة")};
 const page=n=>Number.isSafeInteger(n)&&n>=1&&n<=10000000;
 const date=s=>typeof s==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(s);
 if(!raw||!Array.isArray(raw.books)||raw.books.length>5000||!Array.isArray(raw.days)||!raw.days.length||raw.days.length>7||!raw.days.every(n=>Number.isInteger(n)&&n>=0&&n<=6)||typeof raw.time!=="string"||!(raw.time===""||/^([01]\d|2[0-3]):[0-5]\d$/.test(raw.time))||!raw.sessions||typeof raw.sessions!=="object"||Array.isArray(raw.sessions)||!Array.isArray(raw.notes)||raw.notes.length>50000)invalid();
 const ids=new Set(),books=[];
 for(const b of raw.books){if(!b||typeof b.id!=="string"||ids.has(b.id)||typeof b.name!=="string"||b.name.length>1000||!page(b.start)||!page(b.end)||!page(b.next)||!page(b.quota)||b.start>b.end||b.next>b.end+1||typeof b.paused!=="boolean")invalid();ids.add(b.id);if(allowedIds.has(b.id))books.push({id:b.id,name:b.name,start:b.start,end:b.end,next:b.next,quota:b.quota,paused:b.paused,...(b.manualQuota===true?{manualQuota:true}:{}),...(b.finishMode?{finishMode:zadiFinishMode(b.finishMode)}:{}),...(b.cycles!=null?{cycles:zadiCycles(b)}:{}),...(Number.isFinite(zadiDateNumber(b.completedOn))?{completedOn:b.completedOn}:{})})}
 const sessions=Object.create(null),entries=Object.entries(raw.sessions);if(entries.length>20000)invalid();
 for(const [day,s] of entries){if(!date(day)||!s||!Array.isArray(s.items)||s.items.length>5000)invalid();const seen=new Set(),items=[];for(const x of s.items){if(!x||typeof x.id!=="string"||seen.has(x.id)||!page(x.from)||!page(x.to)||x.to<x.from||!Number.isInteger(x.read)||x.read<0||x.read>x.to-x.from+1)invalid();seen.add(x.id);if(allowedIds.has(x.id)){if(x.read<x.to-x.from+1&&!ids.has(x.id))continue;items.push({id:x.id,from:x.from,to:x.to,read:x.read})}}if(items.length||s.deferred===true)sessions[day]={items,...(s.celebrated===true?{celebrated:true}:{}),...(s.deferred===true?{deferred:true}:{})}}
 const notes=[];for(const n of raw.notes){if(!n||typeof n.id!=="string"||!page(n.page)||typeof n.text!=="string"||n.text.length>12000||!date(n.date))invalid();if(allowedIds.has(n.id))notes.push({id:n.id,page:n.page,text:n.text,date:n.date,...(typeof n.category==="string"?{category:n.category.slice(0,80)}:{})})}
 const highlights=(Array.isArray(raw.highlights)?raw.highlights:[]).slice(0,50000).filter(h=>zadiValidHighlight(h)&&allowedIds.has(h.id)).map(({id,page,x,y,w,h})=>({id,page,x,y,w,h}));return {name:zadiName(raw.name),books,days:[...new Set(raw.days)],time:raw.time,sessions,notes,...(raw.highlights?{highlights}:{}),...(raw.prayer?{prayer:zadiPrayer(raw.prayer)}:{})};
}
function mergeZadiBackup(existing,incoming,remap){
 const map=x=>({...x,id:remap.get(x.id)});
 const next=existing?JSON.parse(JSON.stringify(existing)):{name:zadiName(incoming.name),books:[],days:incoming.days,time:incoming.time,sessions:{},notes:[]};
 next.books.push(...incoming.books.filter(x=>remap.has(x.id)).map(map));
 for(const [day,s] of Object.entries(incoming.sessions)){const items=s.items.filter(x=>remap.has(x.id)).map(map);if(!items.length&&!s.deferred)continue;if(!next.sessions[day])next.sessions[day]={items:[]};next.sessions[day].items.push(...items);if(s.celebrated===true)next.sessions[day].celebrated=true;if(s.deferred===true)next.sessions[day].deferred=true}
 next.notes.push(...incoming.notes.filter(x=>remap.has(x.id)).map(map));if(incoming.highlights){next.highlights??=[];next.highlights.push(...incoming.highlights.filter(x=>remap.has(x.id)).map(map))}if(!existing&&incoming.prayer)next.prayer=zadiPrayer(incoming.prayer);return next;
}

const ZADI_COLORS=["#780000","#465B4A","#394F64","#484443","#96734C"];
function zadiColor(value){return ZADI_COLORS.includes(value)?value:ZADI_COLORS[0]}
function zadiDefaultName(n){return ["","الورد الأول","الورد الثاني","الورد الثالث","الورد الرابع","الورد الخامس","الورد السادس","الورد السابع","الورد الثامن","الورد التاسع","الورد العاشر"][n]||"الورد رقم "+n}
function zadiCollection(raw){
 if(raw==null)return {version:2,nextNumber:1,plans:[]};
 if(raw.version===2&&Array.isArray(raw.plans)){
  if(!Number.isSafeInteger(raw.nextNumber)||raw.nextNumber<1||raw.plans.length>1000)throw Error("بيانات الأوراد غير صالحة");
  const ids=new Set();for(const p of raw.plans){if(!p||typeof p.id!=="string"||ids.has(p.id)||!Array.isArray(p.books)||!Array.isArray(p.days)||!p.sessions||!Array.isArray(p.notes))throw Error("بيانات الأوراد غير صالحة");ids.add(p.id)}
  return raw;
 }
 if(!Array.isArray(raw.books)||!Array.isArray(raw.days)||!raw.sessions||!Array.isArray(raw.notes))throw Error("تعذر قراءة بيانات الورد القديم");
 return {version:2,nextNumber:2,plans:[{...raw,id:"legacy-first",name:zadiName(raw.name),color:ZADI_COLORS[0],paused:false,archived:false,number:1}]};
}

function zadiNextNumber(collection){
 const numbers=new Set(collection.plans.map(p=>p.number));
 const names=new Set(collection.plans.map(p=>zadiName(p.name)));
 let n=1;while(numbers.has(n)||names.has(zadiDefaultName(n)))n++;
 return n;
}
function zadiRemoveBook(plan,id,day){
 plan.books=plan.books.filter(b=>b.id!==id);
 const session=plan.sessions[day];
 if(session){session.items=session.items.flatMap(x=>x.id!==id?[x]:x.read>0?[{...x,to:x.from+x.read-1}]:[]);if(!session.items.length&&!session.deferred)delete plan.sessions[day]}
}

function zadiNewPlan(collection,options={},source=null,id=crypto.randomUUID()){
 if(collection.plans.length>=1000)throw Error("بلغت الحد الأقصى للأوراد");
 const n=zadiNextNumber(collection);
 const plan={id,number:n,name:zadiName(options.name||zadiDefaultName(n)),color:zadiColor(options.color),paused:false,archived:false,priority:zadiPriority(source?.priority),time:options.time||"",...(source?.prayer?{prayer:zadiPrayer(source.prayer)}:{}),days:source?[...source.days]:[0,1,2,3,4,5,6],books:source?source.books.map(b=>{const {completedOn,cycles,...rest}=b;return {...rest,next:b.start,paused:false}}):[],duration:zadiDuration(options.duration??(source?.duration?{...source.duration,start:null}:null)),sessions:{},notes:[]};
 collection.plans.push(plan);collection.nextNumber=zadiNextNumber(collection);return plan;
}

function zadiDateNumber(day){
 if(typeof day!=="string"||!/^\d{4}-\d{2}-\d{2}$/.test(day))return NaN;
 const ms=Date.parse(day+"T00:00:00Z");
 return Number.isFinite(ms)&&new Date(ms).toISOString().slice(0,10)===day?ms/86400000:NaN;
}
function zadiDateAdd(day,count){return new Date((zadiDateNumber(day)+count)*86400000).toISOString().slice(0,10)}
function zadiDuration(value){
 if(value?.mode!=="fixed")return {mode:"open"};
 if(!Number.isSafeInteger(value.days)||value.days<1||value.days>3650)throw Error("مدة الورد يجب أن تكون بين يوم و3650 يومًا");
 if(value.start!=null&&!Number.isFinite(zadiDateNumber(value.start)))throw Error("تاريخ بدء مدة الورد غير صالح");
 return {mode:"fixed",days:value.days,start:value.start??null};
}
function zadiRemainingDays(plan,day){
 const duration=zadiDuration(plan.duration);if(duration.mode!=="fixed")return null;
 if(!duration.start)return duration.days;
 const first=zadiDateNumber(duration.start),now=zadiDateNumber(day),elapsed=Math.max(0,now-first);
 const days=[...new Set(plan.days)],weeks=Math.floor(elapsed/7);let used=weeks*days.length;
 for(let i=0;i<elapsed%7;i++)if(days.includes(new Date((first+i)*86400000).getUTCDay()))used++;
 return Math.max(0,duration.days-used);
}
function zadiQuota(plan,book,day){
 const remaining=Math.max(0,book.end-book.next+1);if(!remaining)return 0;
 const days=zadiRemainingDays(plan,day);
 return Math.min(remaining,days===null||days===0||book.manualQuota===true?book.quota:Math.ceil(remaining/days));
}

// A deliberate edit of the next page must never fabricate reading history.
function zadiApplyBookEdit(plan,id,day,{start,end,quota,manualQuota,finishMode}){
 const b=plan.books.find(x=>x.id===id);if(!b)throw Error("الكتاب غير موجود في الورد");
 const oldNext=b.next;const session=plan.sessions[day],current=session?.items.find(x=>x.id===id);
 b.start=Math.min(b.start,start);b.next=start;b.end=end;b.quota=quota;b.manualQuota=manualQuota===true;b.paused=false;b.finishMode=finishMode;
 if(start<=end&&oldNext>b.end)delete b.completedOn;
 if(!session||session.deferred)return;
 const length=zadiQuota(plan,b,day);
 if(!current){if(length>0)session.items.push(zadiScheduledRange(plan,b,day));return}
 const readEnd=current.from+current.read-1;
 if(current.read===0){if(length>0){current.from=start;current.to=start+length-1}else session.items=session.items.filter(x=>x!==current);return}
 if(start!==readEnd+1||current.read===current.to-current.from+1){current.to=readEnd;return}
 // Keep already read pages, and adjust only the unread portion of today's range.
 const left=Math.max(0,Math.min(end-start+1,quota-current.read));
 current.to=readEnd+left;
}

function zadiScheduledRange(plan,b,day){return {id:b.id,from:b.next,to:Math.min(b.end,b.next+zadiQuota(plan,b,day)-1),read:0}}
function zadiDurationLabel(plan,day){
 const d=zadiDuration(plan.duration);if(d.mode==="open")return "مدة مفتوحة · الحصص يدوية";
 const remaining=zadiRemainingDays(plan,day);
 return d.days+" يوم قراءة · "+(plan.books.length&&plan.books.every(b=>b.next>b.end)?"اكتملت الكتب":!d.start?"تبدأ المدة عند بدء القراءة":remaining===0?"انتهت المدة؛ مدّدها أو تابع بالحصص اليدوية":remaining+" يوم قراءة متبقٍ");
}



const ZADI_PRAYERS=[["Fajr","الفجر"],["Dhuhr","الظهر"],["Asr","العصر"],["Maghrib","المغرب"],["Isha","العشاء"]];
function zadiPrayer(value){if(!ZADI_PRAYERS.some(([key])=>key===value?.key))return null;return {key:value.key,offset:Number.isInteger(value.offset)?Math.max(0,Math.min(180,value.offset)):0}}
function zadiPrayerDue(value,snapshot,day,clock){
 const p=zadiPrayer(value);if(!p||!snapshot||snapshot.day!==day)return false;
 const minute=snapshot.times?.[p.key];if(!Number.isInteger(minute)||minute<0||minute>=1440)return false;
 const now=Number(clock.slice(0,2))*60+Number(clock.slice(3,5));
 return Number.isFinite(now)&&now>=minute+p.offset;
}
function zadiValidHighlight(h){
 return !!h&&typeof h.id==="string"&&Number.isSafeInteger(h.page)&&h.page>=1&&h.page<=10000000&&[h.x,h.y,h.w,h.h].every(Number.isFinite)&&h.x>=0&&h.y>=0&&h.w>0&&h.h>0&&h.x+h.w<=1.000001&&h.y+h.h<=1.000001;
}

function zadiPriority(value){return Number.isInteger(value)&&value>=1&&value<=5?value:3}
function zadiCycles(book){return Number.isSafeInteger(book.cycles)&&book.cycles>=0?book.cycles:0}
function zadiFinishMode(value){return ["finish","repeat","replace"].includes(value)?value:"finish"}
function zadiPrepareBooks(plan,day){
 return plan.books.filter(b=>!b.paused).map(b=>b.next>b.end&&b.finishMode==="repeat"&&(!b.completedOn||b.completedOn<day)?{...b,next:b.start}:b).filter(b=>b.next<=b.end);
}
function zadiExtendSession(plan,day,id,count){
 const b=plan.books.find(b=>b.id===id),session=plan.sessions[day];
 if(!b||!session||plan.paused||plan.archived||session.deferred||b.paused||b.next>b.end||!Number.isSafeInteger(count)||count<1)throw Error("لا توجد صفحات إضافية متاحة");
 const x=session.items.find(x=>x.id===id);
 if(x&&x.read!==x.to-x.from+1)throw Error("أكمل حصة الكتاب أولًا");
 if(x&&x.to+1!==b.next)throw Error("ابدأ دورة القراءة التالية في يوم جديد");
 const to=Math.min(b.end,b.next+count-1);
 if(x)x.to=to;else session.items.push({id,from:b.next,to,read:0});
}
function zadiDefer(plan,day){
 const session=plan.sessions[day]||{items:[]};
 session.items=session.items.filter(x=>x.read>0).map(x=>({...x,to:x.from+x.read-1}));
 session.deferred=true;plan.sessions[day]=session;
}
function zadiStats(plans,from="",to="9999-12-31"){
 const days={};let pages=0,books=0;
 for(const p of plans){for(const b of p.books)books+=Math.max(zadiCycles(b),b.next>b.end?1:0);
  for(const [day,s] of Object.entries(p.sessions)){if(day<from||day>to)continue;
   const row=days[day]??={pages:0,total:0,completed:0,plans:0,deferred:0};
   const read=s.items.reduce((n,x)=>n+x.read,0),total=s.items.reduce((n,x)=>n+x.to-x.from+1,0);
   row.pages+=read;row.total+=total;row.plans++;row.completed+=zadiCompleted(s)&&!s.deferred?1:0;row.deferred+=s.deferred?1:0;pages+=read;
  }
 }
 const dates=Object.keys(days).filter(d=>days[d].pages>0).sort();let streak=0,best=0,last=null;
 for(const d of dates){streak=last&&zadiDateAdd(last,1)===d?streak+1:1;best=Math.max(best,streak);last=d}
 return {days,pages,books,readingDays:dates.length,bestStreak:best};
}
function zadiEstimate(plan,b,day){
 if(b.next>b.end)return null;
 const left=Math.ceil((b.end-b.next+1)/Math.max(1,zadiQuota(plan,b,day)));
 if(!plan.days.length||left>36500)return null;
 let date=day,remaining=left;
 // Skip complete weeks to avoid a long loop on very large documents.
 const weeks=Math.floor((remaining-1)/plan.days.length);date=zadiDateAdd(date,weeks*7);remaining-=weeks*plan.days.length;
 for(let i=0;i<14;i++){if(plan.days.includes(new Date(zadiDateNumber(date)*86400000).getUTCDay())&&--remaining===0)return date;date=zadiDateAdd(date,1)}
 return null;
}

function zadiTodayItems(plan,day,weekday){
 return plan.sessions[day]?.items||((plan.paused||plan.archived||!plan.days.includes(weekday))?[]:zadiPrepareBooks(plan,day).map(b=>zadiScheduledRange(plan,b,day)));
}
function validateZadiCollection(raw,allowedIds){
 const collection=zadiCollection(raw);return {version:2,nextNumber:collection.nextNumber,plans:collection.plans.map(p=>({...validateZadiBackup(p,allowedIds),id:p.id,number:Number.isSafeInteger(p.number)&&p.number>0?p.number:1,color:zadiColor(p.color),duration:zadiDuration(p.duration),priority:zadiPriority(p.priority),paused:p.paused===true,archived:p.archived===true}))};
}
function mergeZadiCollection(existing,incoming,remap){
 const next=existing?JSON.parse(JSON.stringify(existing)):zadiCollection(null);
 const ids=new Set(next.plans.map(p=>p.id));
 for(const p of incoming.plans){let id=p.id;while(ids.has(id))id=crypto.randomUUID();ids.add(id);const number=existing?zadiNextNumber(next):p.number;next.plans.push({...mergeZadiBackup(null,p,remap),id,number,color:zadiColor(p.color),duration:zadiDuration(p.duration),priority:zadiPriority(p.priority),paused:p.paused===true,archived:p.archived===true})}
 next.nextNumber=zadiNextNumber(next);
 return next;
}

function getZadiBackupForDocuments(docs){
 const raw=localStorage.getItem("pdf-athat-zadi-v1:"+db.name);return raw?validateZadiCollection(JSON.parse(raw),new Set(docs.map(d=>d.id))):undefined;
}

// Zadi: account-scoped local reading plans. PDF originals remain unchanged.
function initDailyZadi(){
 const key="pdf-athat-zadi-v1:"+db.name;
 const blank=()=>({name:"زادي اليومي",books:[],days:[0,1,2,3,4,5,6],time:"",sessions:{},notes:[]});
 let activeId=null;const remindedPlans=new Set();let zadiZoom=1,zadiNight=false;
 let state=blank(),docs=new Map(),reader=null,loading=null,renderTaskZ=null,epoch=0,busy=false,screen="home",notice="",reminded="";
 const dateKey=(d=new Date())=>[d.getFullYear(),String(d.getMonth()+1).padStart(2,"0"),String(d.getDate()).padStart(2,"0")].join("-");
 const today=()=>dateKey();
 const currentSession=()=>state.sessions[today()];
 const readCollection=()=>{const raw=localStorage.getItem(key);return zadiCollection(raw?JSON.parse(raw):null)};
 function updateCollection(fn){const next=readCollection();const result=fn(next);localStorage.setItem(key,JSON.stringify(next));return result}
 const readState=()=>{const s=readCollection().plans.find(p=>p.id===activeId);if(!s)throw Error("اختر وردًا أولًا");return s};
 function change(fn){state=updateCollection(collection=>{const next=collection.plans.find(p=>p.id===activeId);if(!next)throw Error("الورد غير موجود");fn(next);return next})}
 const range=(b)=>({id:b.id,from:b.next,to:Math.min(b.end,b.next+b.quota-1),read:0});
 const planned=()=>zadiTodayItems(state,today(),new Date().getDay());
 const availableToday=()=>!state.paused&&!state.archived&&state.days.includes(new Date().getDay());
 function ensureSession(){if(currentSession())return;if(!availableToday())throw Error("اليوم راحة حسب إعداداتك");change(s=>{const items=zadiTodayItems(s,today(),new Date().getDay());if(!items.length)return;const duration=zadiDuration(s.duration);if(duration.mode==="fixed"&&!duration.start)s.duration={...duration,start:today()};for(const item of items){const b=s.books.find(b=>b.id===item.id);if(b&&b.next>b.end&&b.finishMode==="repeat"){b.cycles=Math.max(1,zadiCycles(b));b.next=b.start}}s.sessions[today()]={items}})}
 const node=(tag,txt,cls)=>{const e=document.createElement(tag);if(txt!==undefined)e.textContent=txt;if(cls)e.className=cls;return e};
 const btn=(txt,fn,primary=false)=>{const e=node("button",txt,primary?"primary-btn":"subtle-btn");e.type="button";e.onclick=async()=>{if(busy)return;try{await fn()}catch(err){notice=err.message||"تعذر تنفيذ الإجراء";showNotice();}};return e};
 const field=(txt,control)=>{const label=node("label");control.setAttribute("aria-label",txt);label.append(node("span",txt),control);return label};
 const number=(v,max)=>{const e=node("input");e.type="number";e.min="1";e.max=String(max);e.step="1";e.required=true;e.value=String(v);return e};
 const integer=(e,max)=>{const n=Number(e.value);if(!Number.isInteger(n)||n<1||n>max)throw Error("أدخل رقم صفحة صحيحًا بين 1 و"+max);return n};
 const row=(...children)=>{const e=node("div",undefined,"zadi-row");e.append(...children);return e};
 const card=(...children)=>{const e=node("section",undefined,"zadi-card");e.append(...children);return e};
 const title=(txt)=>node("h3",txt);
 const bookName=id=>docs.get(id)?.name||state.books.find(b=>b.id===id)?.name||"كتاب غير متاح";
 const style=node("style");style.textContent=".zadi-page-open #app{display:none!important}.zadi-page-open{overflow:hidden}.zadi-page[hidden],.zadi-page [hidden]{display:none!important}.zadi-page{position:fixed;inset:0;z-index:10000;box-sizing:border-box;width:100%;height:100%;height:100dvh;display:flex;flex-direction:column;min-width:0;overflow:hidden;background:var(--page,#c7b49c);color:var(--text,#292522);font:inherit;direction:rtl;padding-top:env(safe-area-inset-top)}.dark .zadi-page{background:#1b1b1b;color:#f4f1ed}.zadi-head{flex:none;display:flex;gap:8px;align-items:center;justify-content:space-between;background:var(--panel,#efe3d4);padding:8px max(12px,env(safe-area-inset-right)) 8px max(12px,env(safe-area-inset-left));border-bottom:1px solid #8884}.dark .zadi-head,.dark .zadi-footer{background:#242424}.zadi-head h2{margin:0;font-size:clamp(16px,3.5vw,21px)}.zadi-body{flex:1;min-height:0;min-width:0;overflow:auto;overscroll-behavior:contain;display:flex;flex-direction:column;gap:12px;padding:12px;align-items:stretch;width:min(100%,900px);margin:0 auto;box-sizing:border-box}.zadi-page[data-screen=read] .zadi-body{width:100%;padding:0 4px 4px;gap:4px}.zadi-card{border:1px solid #8885;border-radius:12px;padding:12px;display:grid;gap:10px;min-width:0;background:var(--panel,#efe3d4)}.dark .zadi-card{background:#242424}.zadi-reading-page{border:0;border-radius:0;padding:0;background:transparent;gap:4px}.dark .zadi-reading-page{background:transparent}.zadi-reading-page h3{font-size:13px;text-align:center;padding:4px 6px;font-weight:500}.zadi-card h3,.zadi-card p{margin:0;overflow-wrap:anywhere}.zadi-row{display:flex;flex-wrap:wrap;align-items:center;gap:8px}.zadi-page label{display:grid;gap:5px;min-width:100px;flex:1}.zadi-page input:not([type=checkbox]),.zadi-page select,.zadi-page textarea{box-sizing:border-box;max-width:100%;min-width:0;width:100%;background:var(--page,#fff);color:inherit;border:1px solid #8888;border-radius:8px;padding:9px;font:inherit;font-size:16px}.dark .zadi-page input,.dark .zadi-page select,.dark .zadi-page textarea{background:#333;color:#fff}.zadi-page button{min-height:40px;white-space:normal;cursor:pointer}.zadi-page progress{width:100%;accent-color:var(--green,#780000)}.zadi-canvas{display:block;max-width:100%;height:auto;margin:auto;background:white}.zadi-status{flex:none;padding:5px 14px;margin:0;white-space:pre-wrap;color:inherit}.zadi-status:empty{display:none}.zadi-page .zadi-days label{display:flex;flex:0;align-items:center;min-width:0;gap:4px}.zadi-footer{flex:none;background:var(--panel,#efe3d4);border-top:1px solid #8885;padding:5px max(8px,env(safe-area-inset-right)) max(6px,env(safe-area-inset-bottom)) max(8px,env(safe-area-inset-left))}.zadi-reader-controls{max-width:1100px;margin:auto;display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap}.zadi-reader-controls p{font-size:12px;margin:0}.zadi-reader-controls .zadi-row{gap:4px;flex:1;justify-content:flex-end}.zadi-reader-controls button{font-size:13px;padding:7px 10px}.zadi-reader-controls .primary-btn{flex:1;max-width:250px}.zadi-reader-controls button:disabled{opacity:.45;cursor:default}.zadi-launch{width:min(100%,480px);margin:12px auto;padding:16px;text-align:right;border:1px solid var(--green,#780000);border-radius:12px;background:var(--panel,#efe3d4);color:inherit;font:inherit;cursor:pointer}.zadi-launch strong,.zadi-launch small{display:block}.zadi-smart-book .zadi-smart-cover{background:linear-gradient(155deg,#780000,#4c1111)!important;color:#fff!important;display:flex!important;flex-direction:column;align-items:center;justify-content:center;gap:8px;text-align:center;padding:6px;overflow:hidden}.zadi-cover-brand,.zadi-cover-subtitle{font-size:clamp(8px,1.1vw,12px);color:#f1dfcf}.zadi-cover-title{font-size:clamp(12px,2vw,26px);line-height:1.4;color:#fff}.zadi-smart-book .library-book-menu{z-index:1}@media(max-width:540px){.zadi-head{padding:5px 8px}.zadi-head .zadi-row{gap:2px}.zadi-head button{padding:6px 8px;font-size:12px}.zadi-body{padding:8px}.zadi-page .zadi-row>*{max-width:100%}.zadi-reader-controls{display:block}.zadi-reader-controls .zadi-row{justify-content:stretch}.zadi-reader-controls button{flex:1;padding:6px;font-size:12px}.zadi-reader-controls .primary-btn{max-width:none}.zadi-cover-title{font-size:11px}}";
 style.textContent+=".zadi-number-stepper{display:flex;align-items:stretch;gap:4px;min-width:0}.zadi-number-stepper input{flex:1;min-width:0;width:0;text-align:center}.zadi-number-stepper button{flex:0 0 36px;min-width:36px;padding:4px;font-size:20px;border:1px solid #8885;border-radius:6px}.zadi-highlight-frame{position:relative;width:max-content;max-width:none;margin:auto}.zadi-highlight-frame canvas{display:block}.zadi-highlight-layer{position:absolute;inset:0;pointer-events:none}.zadi-highlight-layer.drawing{pointer-events:auto;touch-action:none;cursor:crosshair}.zadi-highlight-rect{position:absolute;background:rgba(255,218,33,.38);pointer-events:none;border-radius:2px}.zadi-reader-menu{flex-basis:100%;max-height:32dvh;overflow:auto}.zadi-reader-menu summary{cursor:pointer;text-align:center;font-size:13px;padding:4px}.zadi-calendar{display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:4px;text-align:center}.zadi-calendar-day{padding:8px 2px;border-radius:5px;border:1px solid #8884}.zadi-calendar-day[data-status=complete]{background:#465b4a;color:white}.zadi-calendar-day[data-status=partial]{background:#c9a278;color:#292522}.zadi-calendar-day[data-status=deferred]{background:#777;color:white}.zadi-zoom-holder{overflow:auto;max-width:100%}.zadi-reader-controls label{min-width:70px}.zadi-reader-controls .zadi-row{flex-wrap:wrap}.zadi-center-cover{padding:14px;border-radius:8px;color:white;font-weight:bold;text-align:center;overflow-wrap:anywhere;max-width:100%}.zadi-celebration{border:1px solid #b89457;text-align:center;padding:20px;gap:12px;background:#f8edd6;color:#54351b}.dark .zadi-celebration{background:#3b3023;color:#f6e5c9}.zadi-celebration-icon{font-size:38px;color:#31754c;line-height:1}.zadi-celebration h3{font-size:20px}.zadi-celebration .primary-btn{justify-self:center}.zadi-cover-title{overflow-wrap:anywhere;max-width:100%;display:-webkit-box;-webkit-line-clamp:4;-webkit-box-orient:vertical;overflow:hidden}";
 document.head.append(style);
 const dialog=node("main",undefined,"zadi-page");dialog.id="dailyZadiPage";dialog.hidden=true;dialog.setAttribute("aria-labelledby","zadiHeading");
 const heading=node("h2","زادي اليومي");heading.id="zadiHeading";
 const status=node("p",undefined,"zadi-status");status.setAttribute("role","status");
 const body=node("div",undefined,"zadi-body");
 const close=btn("المكتبة",closePage);
 const back=btn("العودة إلى زادي",()=>activeId?home():center());
 const head=node("header",undefined,"zadi-head");head.append(heading,row(back,close));const footer=node("footer",undefined,"zadi-footer");footer.hidden=true;dialog.append(head,status,body,footer);document.body.append(dialog);
 const welcomeLaunch=node("button",undefined,"zadi-launch");welcomeLaunch.type="button";welcomeLaunch.id="dailyZadiWelcome";welcomeLaunch.append(node("strong","زادي اليومي"),node("small","أنشئ كتاب وردك اليومي"));$("welcome").append(welcomeLaunch);
 zadiLibraryCard=()=>{
  if(!["all","recent"].includes(libraryTab)||libraryFolder)return [];
  let collection;try{collection=readCollection()}catch{return []}
  return collection.plans.filter(s=>!s.archived).filter(s=>!librarySearch||(zadiName(s.name)+" زادي اليومي كتاب ورد القراءة").toLowerCase().includes(librarySearch)).map((s,i)=>{
   const name=zadiName(s.name),items=zadiTodayItems(s,today(),new Date().getDay());
   const total=items.reduce((n,x)=>n+x.to-x.from+1,0),done=items.reduce((n,x)=>n+x.read,0);
   const article=libNode("article","library-book-card zadi-smart-book");article.dataset.zadiId=s.id;
   const openBook=libNode("button","library-book-open");openBook.id=i===0?"dailyZadiLaunch":"dailyZadiLaunch-"+s.id;openBook.type="button";openBook.setAttribute("aria-label","فتح كتاب "+name);
   const cover=libNode("div","library-cover zadi-smart-cover");cover.style.setProperty("background",zadiColor(s.color),"important");cover.append(node("span","PDF.ATHAT","zadi-cover-brand"),node("strong",name,"zadi-cover-title"),node("small","ورد القراءة","zadi-cover-subtitle"));
   const info=libNode("div","library-book-details");info.append(libNode("strong","library-book-name",name),libNode("small","library-book-meta",s.paused?"متوقف مؤقتًا":s.books.length?s.books.length+" كتب · "+(total?done+"/"+total+" صفحات اليوم":"لا توجد حصة اليوم"):"كتاب ذكي · أنشئ خطة القراءة"));
   if(total){const track=libNode("div","library-book-progress"),bar=libNode("span");bar.style.width=Math.round(done/total*100)+"%";track.append(bar);info.append(track)}
   openBook.append(cover,info);openBook.onclick=()=>open(true,false,s.id);
   const manage=libNode("button","library-book-menu","⋯");manage.id=i===0?"dailyZadiManage":"dailyZadiManage-"+s.id;manage.type="button";manage.title="خصائص "+name;manage.setAttribute("aria-label",manage.title);manage.onclick=()=>open(false,true,s.id);article.append(openBook,manage);return article;
  });
 };
 function showNotice(){status.textContent=notice}
 function reset(name){screen=name;dialog.dataset.screen=name;notice="";showNotice();body.replaceChildren();footer.replaceChildren();footer.hidden=true;body.scrollTop=0;back.hidden=["home","center","create"].includes(name)}
 async function refreshDocs(){docs=new Map((await getAll("documents")).filter(d=>!d.deleted).map(d=>[d.id,d]))}
 async function releaseReader(){epoch++;if(renderTaskZ)try{renderTaskZ.cancel()}catch{}renderTaskZ=null;if(loading){try{await loading.destroy()}catch{}loading=null}if(reader){try{await reader.destroy()}catch{}reader=null}}
 async function loadPdf(d){await releaseReader();const seq=epoch;const task=pdfjs.getDocument({data:new Uint8Array(await d.file.arrayBuffer()),useSystemFonts:false,disableFontFace:false,cMapUrl:"https://cdn.jsdelivr.net/npm/pdfjs-dist@5.4.394/cmaps/",cMapPacked:true,standardFontDataUrl:"https://cdn.jsdelivr.net/npm/pdfjs-dist@5.4.394/standard_fonts/",useWasm:true,wasmUrl:"https://cdn.jsdelivr.net/npm/pdfjs-dist@5.4.394/wasm/"});if(seq!==epoch){await task.destroy();throw Error("أُلغي فتح الصفحة")}loading=task;const doc=await task.promise;if(seq!==epoch){await doc.destroy();throw Error("أُلغي فتح الصفحة")}reader=doc;loading=null;return doc}
 async function paintPage(d,n,holder){busy=true;close.disabled=true;back.disabled=true;try{const doc=await loadPdf(d);const p=await doc.getPage(n);const base=p.getViewport({scale:1});const zoom=Math.min(2.5,Math.sqrt(12000000/Math.max(1,base.width*base.height)),Math.max(.1,Math.max(100,Math.min(1100,holder.clientWidth||innerWidth-24))/base.width)*Math.min(devicePixelRatio||1,2));const vp=p.getViewport({scale:zoom});const canvas=node("canvas",undefined,"zadi-canvas");canvas.style.width=Math.max(100,Math.min(1100,holder.clientWidth||innerWidth-24))+"px";canvas.width=Math.ceil(vp.width);canvas.height=Math.ceil(vp.height);canvas.setAttribute("aria-label","صفحة الملف "+n);holder.replaceChildren(canvas);let rendered=false;if(vp.rotation===0){let engine;try{pdfiumImport??=import("./pdfium-adapter.js");const {createPdfiumDocument}=await pdfiumImport;engine=await createPdfiumDocument(new Uint8Array(await d.file.arrayBuffer()));const bitmap=await engine.renderPage(n,zoom);canvas.width=bitmap.width;canvas.height=bitmap.height;canvas.getContext("2d").putImageData(new ImageData(new Uint8ClampedArray(bitmap.data),bitmap.width,bitmap.height),0,0);rendered=true}catch(error){console.warn("Zadi PDFium fallback",error)}finally{engine?.destroy()}}if(!rendered){canvas.width=Math.ceil(vp.width);canvas.height=Math.ceil(vp.height);renderTaskZ=p.render({canvasContext:canvas.getContext("2d"),viewport:vp});await renderTaskZ.promise;renderTaskZ=null;}const labels=await doc.getPageLabels();if(labels?.[n-1]&&labels[n-1]!==String(n))holder.prepend(node("p","ترقيم الكتاب: "+labels[n-1]+" · صفحة PDF: "+n));}finally{busy=false;close.disabled=false;back.disabled=false;await releaseReader()}}
 async function home(celebrate=false){await releaseReader();state=readState();await refreshDocs();reset("home");heading.textContent=zadiName(state.name);
 const session=currentSession(),items=session?session.items:availableToday()?planned():[];
 const total=items.reduce((n,x)=>n+x.to-x.from+1,0),done=items.reduce((n,x)=>n+x.read,0);
 const progress=node("progress");progress.max=Math.max(1,total);progress.value=done;
 const summary=card(title("ورد اليوم · "+new Date().toLocaleDateString("ar-SA",{weekday:"long",day:"numeric",month:"long"})),node("p",total?"أُنجز "+done+" من "+total+" صفحات":availableToday()?"لا توجد حصة قراءة متبقية. أضف كتابًا أو فعّل كتابًا متوقفًا.":"اليوم راحة. يمكنك تعديل أيام القراءة."),progress);
 for(const x of items)summary.append(row(node("strong",bookName(x.id)),node("span","صفحات PDF "+x.from+"–"+x.to+" · "+x.read+"/"+(x.to-x.from+1))));
 if(total>done&&!session?.deferred&&!state.paused&&!state.archived)summary.append(btn("ابدأ / استأنف زاد اليوم",async()=>{ensureSession();await readNext()},true));
 if(total&&(!state.paused&&!state.archived||done===total))summary.append(btn(done===total?"إعادة قراءة ورد اليوم":"القراءة من بداية الورد",async()=>{ensureSession();await readAt(0)},done===total));
 if(total)summary.append(btn("تصدير زاد اليوم PDF",exportToday));
 if(session?.deferred)summary.append(node("strong","تم تأجيل بقية الورد؛ تبقى الصفحات غير المقروءة للموعد التالي."));else if(total&&done===total)summary.append(node("strong","✓ أتممت زادك اليومي"));
 summary.append(row(btn("جميع الأوراد",center),btn("سجل الأوراد السابقة",historyView)));if(!state.paused&&!state.archived&&!session?.deferred){if(total>done)summary.append(btn("تأجيل بقية ورد اليوم",async()=>{if(confirm("تأجيل الصفحات غير المقروءة؟ سيبقى إنجازك محفوظًا.")){change(s=>zadiDefer(s,today()));await home()}}));if(session&&zadiCompleted(session)&&state.books.some(b=>!b.paused&&b.next<=b.end))summary.append(btn("قراءة إضافية",extraView))}summary.append(node("p",zadiDurationLabel(state,today())));body.append(summary);if(celebrate&&total&&done===total&&!session?.deferred){const celebration=card(node("div","✓","zadi-celebration-icon"),title("أحسنت! أتممت ورد اليوم"),node("p",zadiEncouragement(today())),node("small","قرأت "+done+" صفحات من "+items.length+" كتب"),btn("الحمد لله · متابعة",()=>{celebration.remove()},true));celebration.classList.add("zadi-celebration");celebration.setAttribute("role","status");body.prepend(celebration)}
 const books=card(title("خطتي القرائية"));
 if(!state.books.length)books.append(node("p","أضف كتبًا من مكتبتك وحدد بداية كل كتاب ونهايته وحصته اليومية."));
 for(let i=0;i<state.books.length;i++){const b=state.books[i];const d=docs.get(b.id);const info=card(title(bookName(b.id)),node("p",!d?"الكتاب غير موجود في المكتبة":b.next>b.end?"✓ مكتمل":b.paused?"متوقف مؤقتًا":"التالي: "+b.next+" · الحصة: "+(items.find(x=>x.id===b.id)?items.find(x=>x.id===b.id).to-items.find(x=>x.id===b.id).from+1:zadiQuota(state,b,today()))+" · النهاية: "+b.end),row(btn("تعديل",()=>editBook(b.id)),btn(b.paused?"استئناف":"إيقاف",async()=>{if(currentSession()?.items.some(x=>x.id===b.id&&x.read<x.to-x.from+1))throw Error("أكمل حصة هذا الكتاب اليوم قبل تغيير حالته");change(s=>{const v=s.books.find(x=>x.id===b.id);v.paused=!v.paused});await home()}),btn("↑",async()=>{move(i,-1);await home()}),btn("↓",async()=>{move(i,1);await home()}),btn("حذف من الورد",()=>removeBook(b.id,home))));books.append(info)}
 books.append(btn("＋ اختيار كتاب من مكتبتي",()=>editBook(null),true));body.append(books);
 const all=Object.values(state.sessions),pages=all.reduce((n,s)=>n+s.items.reduce((a,x)=>a+x.read,0),0),finished=state.books.filter(b=>b.next>b.end).length,days=all.filter(s=>!s.deferred&&zadiCompleted(s)).length;
 body.append(card(title("إحصاءاتي"),node("p",pages+" صفحة مقروءة · "+days+" أيام مكتملة · "+finished+" كتب مكتملة"),row(btn("خصائص الزاد",properties),btn("الفوائد والاقتباسات",notesView),btn("إعدادات الأيام والتذكير",settings))));
 }
 function move(i,delta){change(s=>{const j=i+delta;if(j<0||j>=s.books.length)return;[s.books[i],s.books[j]]=[s.books[j],s.books[i]]})}

 async function removeBook(id,returnTo=properties){
  if(!confirm("حذف «"+bookName(id)+"» من هذا الورد فقط؟ سيبقى ملفه الأصلي في المكتبة، وتبقى الصفحات المقروءة والفوائد في السجل."))return;
  change(s=>zadiRemoveBook(s,id,today()));await returnTo();await renderLibrary();notice="تم حذف الكتاب من الورد دون حذف ملفه الأصلي";showNotice();
 }

 async function editBook(id,returnTo=home){reset("edit");heading.textContent=id?"تعديل الكتاب":"إضافة كتاب إلى الزاد";await refreshDocs();const old=state.books.find(b=>b.id===id);
 const select=node("select");for(const d of docs.values()){if(!id&&state.books.some(b=>b.id===d.id))continue;if(id&&d.id!==id)continue;const o=node("option",d.name);o.value=d.id;select.append(o)}
 if(!select.options.length){body.append(card(node("p","لا توجد كتب متاحة للإضافة. أضف PDF إلى مكتبتك أولًا، أو استعد الملف من المحذوفات."),btn("العودة إلى المكتبة",async()=>{await closePage();$("file").click()})));return}
 const fields=node("div",undefined,"zadi-card");body.append(card(field("الكتاب",select),fields,btn("إلغاء",returnTo)));
 async function setup(){busy=true;close.disabled=true;back.disabled=true;select.disabled=true;fields.replaceChildren(node("p","جارٍ التحقق من عدد الصفحات…"));try{const d=docs.get(select.value);const doc=await loadPdf(d),max=doc.numPages;await releaseReader();const start=number(old?Math.min(max+1,old.next):1,old?max+1:max),end=number(Math.min(max,old?.end||max),max),quota=number(Math.min(max,old?.quota||2),max);fields.replaceChildren(node("p","عدد صفحات الملف: "+max+" · الترقيم هنا حسب ترتيب صفحات PDF (الغلاف محسوب)."),...(old&&old.next>old.end?[node("p","هذا الكتاب مكتمل. تغيير الحصة لا يعيد القراءة؛ لتبدأ مجددًا اختر صفحة الاستئناف بنفسك.")]:[]),row(field(old?"صفحة الاستئناف":"صفحة البداية",start),field("صفحة النهاية",end),field("الصفحات يوميًا",quota)));
 const fixed=zadiDuration(state.duration).mode==="fixed";let manual=!fixed||old?.manualQuota===true;
 const auto=node("p");const autoButton=btn("العودة للحساب التلقائي",()=>{manual=false;calc()});
 function calc(){const remaining=Math.max(0,Number(end.value)-Number(start.value)+1);const days=zadiRemainingDays(state,today());const suggested=days===null||days===0?Math.min(remaining,old?.quota||2):Math.ceil(remaining/Math.max(1,days));if(fixed&&!manual)quota.value=String(Math.max(1,Math.min(max,suggested||1)));auto.textContent=fixed?(manual?"حصة يدوية: "+quota.value+" صفحة يوميًا. المقترح حسب المدة: "+suggested+" صفحة.":"حصة تلقائية مقترحة: "+suggested+" صفحة. يمكنك تعديلها بنفسك.")+" قد يتغير موعد الانتهاء عند تعديل الحصة.":"يمكن تعديل عدد الصفحات اليومية وصفحة الاستئناف.";autoButton.hidden=!fixed||!manual}
 const stepper=(label,input,onEdit)=>{const minus=btn("−",()=>{input.value=String(Math.max(Number(input.min),Number(input.value||input.min)-1));onEdit()});const plus=btn("+",()=>{input.value=String(Math.min(Number(input.max),Number(input.value||input.min)+1));onEdit()});minus.setAttribute("aria-label","إنقاص "+label);plus.setAttribute("aria-label","زيادة "+label);const wrapper=node("div",undefined,"zadi-number-stepper");input.replaceWith(wrapper);wrapper.append(minus,input,plus)};
 start.oninput=calc;end.oninput=calc;const quotaEdited=()=>{manual=true;calc()};quota.oninput=quotaEdited;stepper("صفحة الاستئناف",start,calc);stepper("الصفحات يوميًا",quota,quotaEdited);fields.append(auto,autoButton,node("small","إذا غيّرت صفحة الاستئناف بعد قراءة صفحات اليوم، يُحفظ الإنجاز السابق ويُطبّق الموضع الجديد في الورد التالي."));calc();
 const finish=node("select");for(const [v,t] of [["finish","إنهاء الكتاب"],["repeat","إعادة القراءة من البداية في الورد التالي"],["replace","اقتراح استبدال الكتاب"]]){const o=node("option",t);o.value=v;finish.append(o)}finish.value=zadiFinishMode(old?.finishMode);fields.append(field("عند إتمام الكتاب",finish));const preview=node("div");fields.append(btn("معاينة صفحة البداية",async()=>{const n=integer(start,max);await paintPage(d,n,preview)}),preview,btn("حفظ الخطة",async()=>{const a=integer(start,old?max+1:max),z=integer(end,max),q=integer(quota,max);if(z<a&&!(old&&a===old.next&&a===z+1))throw Error("صفحة النهاية يجب ألا تسبق البداية");change(s=>{const b=s.books.find(x=>x.id===d.id);if(b){zadiApplyBookEdit(s,d.id,today(),{start:a,end:z,quota:q,manualQuota:fixed&&manual,finishMode:finish.value})}else {const fresh={id:d.id,name:d.name,start:a,next:a,end:z,quota:q,manualQuota:fixed&&manual,paused:false,finishMode:finish.value,cycles:0};s.books.push(fresh);const session=s.sessions[today()];if(session&&!session.deferred&&!session.items.some(x=>x.id===d.id))session.items.push(zadiScheduledRange(s,fresh,today()))}});await returnTo()},true));}finally{busy=false;close.disabled=false;back.disabled=false;select.disabled=!!id;await releaseReader()}}
 select.onchange=()=>setup().catch(e=>{fields.replaceChildren(node("p",e.message||"تعذر قراءة الملف"))});await setup();
 }
 async function readNext(celebrate=false){state=readState();const session=currentSession();if(!session?.items.length||zadiCompleted(session)){await home(celebrate);return}await readAt(zadiResumeIndex(session))}
 async function readAt(index,day=today(),forceReview=false){
  state=readState();const session=state.sessions[day],cursor=zadiPageAt(session,index);
  if(!cursor){await home();return}
  const {item,page:n}=cursor,d=docs.get(item.id);if(!d)throw Error("استعد الكتاب المفقود من المكتبة أو احذفه من الخطة");
  const total=session.items.reduce((sum,x)=>sum+x.to-x.from+1,0),historical=day!==today(),review=forceReview||historical||state.paused||state.archived||session.deferred||zadiCompleted(session),alreadyRead=review||n<item.from+item.read;
  reset("read");heading.textContent=historical?"مراجعة ورد "+day:review?"إعادة قراءة زاد اليوم":"قراءة زاد اليوم";
  const holder=node("div"),controls=node("div",undefined,"zadi-reader-controls");
  const previous=btn("السابق",async()=>{if(!historical&&today()!==day){await home();return}await readAt(index-1,day,forceReview)});
  const mark=btn(alreadyRead?(index+1===total?"إنهاء المراجعة":"التالي"):"تمت قراءة الصفحة · التالي",async()=>{
   if(!historical&&today()!==day){await home();throw Error("بدأ يوم جديد؛ افتح ورد اليوم لاستكمال القراءة")}
   let celebrate=false;const latest=readState(),current=zadiPageAt(latest.sessions[day],index);
   if(!current||current.item.id!==item.id||current.page!==n)throw Error("تغيرت خطة القراءة، أعد فتح الورد");
   if(!review&&n>=current.item.from+current.item.read)change(s=>{celebrate=zadiAdvanceProgress(s,day,item.id,n)});
   if(index+1<total)await readAt(index+1,day,forceReview);else if(historical)await historyView();else await home(celebrate);
  },true);
  previous.disabled=true;mark.disabled=true;
  controls.append(node("p","صفحة الورد "+(index+1)+" من "+total+" · صفحة الكتاب "+n+(alreadyRead?" · مراجعة":"")),row(previous,mark,btn("حفظ فائدة",()=>addNote(item.id,n)),btn("خروج وحفظ التقدم",home)));
  const pageCard=card(title(d.name),holder);pageCard.classList.add("zadi-reading-page");body.append(pageCard);footer.replaceChildren(controls);footer.hidden=false;
  try{await paintPage(d,n,holder);previous.disabled=index===0;mark.disabled=false;const canvas=holder.querySelector("canvas");const width=parseFloat(canvas.style.width)||canvas.width;holder.classList.add("zadi-zoom-holder");const apply=()=>{canvas.style.width=(width*zadiZoom)+"px";canvas.style.maxWidth=zadiZoom>1?"none":"100%";canvas.style.filter=zadiNight?"invert(1) hue-rotate(180deg)":"none"};apply();
 const indexSelect=node("select");let offset=0;for(const x of session.items){const option=node("option",bookName(x.id)+" · "+x.from+"–"+x.to);option.value=String(offset);if(x.id===item.id)option.selected=true;indexSelect.append(option);offset+=x.to-x.from+1}
 const jump=number(index+1,total),night=btn(zadiNight?"الوضع النهاري":"الوضع الليلي",()=>{zadiNight=!zadiNight;apply();night.textContent=zadiNight?"الوضع النهاري":"الوضع الليلي"});
 const tools=row(btn("تصغير −",()=>{zadiZoom=Math.max(1,zadiZoom-.25);apply()}),btn("تكبير ＋",()=>{zadiZoom=Math.min(3,zadiZoom+.25);apply()}),night,btn("نص الصفحة",()=>textView(d,n,day,index,forceReview)));
 const go=async pos=>{const latest=readState().sessions[day];const target=zadiPageAt(latest,pos);if(!target)return;const isAhead=!zadiCompleted(latest)&&pos>zadiResumeIndex(latest);await readAt(pos,day,forceReview||isAhead)};
 const frame=node("div",undefined,"zadi-highlight-frame");canvas.replaceWith(frame);frame.append(canvas);const layer=node("div",undefined,"zadi-highlight-layer");frame.append(layer);let highlighting=false,origin=null;const repaint=()=>{layer.replaceChildren();for(const h of (readState().highlights||[]).filter(h=>h.id===item.id&&h.page===n)){const rect=node("div",undefined,"zadi-highlight-rect");Object.assign(rect.style,{left:h.x*100+"%",top:h.y*100+"%",width:h.w*100+"%",height:h.h*100+"%"});layer.append(rect)}};repaint();const high=btn("تظليل موضع",()=>{highlighting=!highlighting;layer.classList.toggle("drawing",highlighting);high.textContent=highlighting?"إنهاء التظليل":"تظليل موضع"});tools.append(high,btn("حذف آخر تظليل",()=>{change(s=>{const marks=s.highlights||[];for(let i=marks.length-1;i>=0;i--)if(marks[i].id===item.id&&marks[i].page===n){marks.splice(i,1);break}});repaint()}));const coords=e=>{const r=layer.getBoundingClientRect();return [Math.max(0,Math.min(1,(e.clientX-r.left)/r.width)),Math.max(0,Math.min(1,(e.clientY-r.top)/r.height))]};layer.addEventListener("pointerdown",e=>{if(!highlighting||busy)return;e.preventDefault();origin=coords(e);layer.setPointerCapture(e.pointerId)});layer.addEventListener("pointercancel",()=>{origin=null});layer.addEventListener("pointerup",e=>{if(!origin)return;const end=coords(e),h={id:item.id,page:n,x:Math.min(origin[0],end[0]),y:Math.min(origin[1],end[1]),w:Math.abs(end[0]-origin[0]),h:Math.abs(end[1]-origin[1])};origin=null;if(h.w<.005||h.h<.005||!zadiValidHighlight(h))return;try{change(s=>{s.highlights??=[];if(s.highlights.length>=50000)throw Error("بلغت حد التظليلات");s.highlights.push(h)});repaint()}catch(error){notice=error.message;showNotice()}});const menu=node("details");menu.className="zadi-reader-menu";menu.append(node("summary","أدوات القراءة والفهرس"),tools,row(field("فهرس الكتب",indexSelect),field("صفحة الورد",jump),btn("انتقال",()=>go(integer(jump,total)-1))));indexSelect.onchange=()=>{if(!busy)go(Number(indexSelect.value)).catch(e=>{notice=e.message;showNotice()})};controls.prepend(menu);
 let touch=null;holder.addEventListener("touchstart",e=>{if(!highlighting&&e.touches.length===1&&zadiZoom===1)touch=[e.touches[0].clientX,e.touches[0].clientY];else touch=null},{passive:true});holder.addEventListener("touchend",e=>{if(highlighting||!touch||busy||zadiZoom!==1)return;const dx=e.changedTouches[0].clientX-touch[0],dy=e.changedTouches[0].clientY-touch[1];touch=null;if(Math.abs(dx)<65||Math.abs(dx)<Math.abs(dy)*1.6)return;if(dx>0&&!mark.disabled)mark.click();else if(dx<0&&!previous.disabled)previous.click()},{passive:true});
 }catch(error){holder.replaceChildren(node("p","تعذر عرض الصفحة. لم يُسجّل تقدم القراءة."),btn("إعادة محاولة العرض",()=>readAt(index,day,forceReview),true));throw error}
 }
 async function addNote(id,pageNo){const existing=body.querySelector(".zadi-note-editor");if(existing){existing.querySelector("textarea").focus();return}const input=node("textarea");input.rows=4;input.maxLength=12000;input.placeholder="اكتب الفائدة أو الاقتباس";input.setAttribute("aria-label","نص الفائدة");const category=node("input");category.type="text";category.maxLength=80;category.placeholder="مثال: تدبر، فكرة، اقتباس";const editor=card(title("فائدة من صفحة "+pageNo),input,field("تصنيف الفائدة (اختياري)",category),row(btn("حفظ الفائدة",()=>{const text=input.value.trim();if(!text)throw Error("اكتب الفائدة أولًا");change(s=>s.notes.push({id,page:pageNo,text,date:today(),category:category.value.trim()}));editor.remove();notice="حُفظت الفائدة على جهازك";showNotice()},true),btn("إلغاء",()=>editor.remove())));editor.classList.add("zadi-note-editor");body.append(editor);input.focus();editor.scrollIntoView({block:"nearest"})}


 async function center(){
  activeId=null;reset("center");heading.textContent="أورادي اليوم";const collection=readCollection(),plans=collection.plans;
  const todayPlans=plans.filter(p=>!p.archived&&!p.paused).map(p=>({p,items:zadiTodayItems(p,today(),new Date().getDay())}));
  const total=todayPlans.reduce((n,v)=>n+v.items.reduce((a,x)=>a+x.to-x.from+1,0),0),done=todayPlans.reduce((n,v)=>n+v.items.reduce((a,x)=>a+x.read,0),0);
  const progress=node("progress");progress.max=Math.max(1,total);progress.value=done;
  body.append(card(title("إنجاز اليوم"),node("p",done+" من "+total+" صفحات · "+(total?Math.round(done/total*100):0)+"%"),progress,btn("＋ إضافة ورد جديد",()=>createView(),true),row(btn("رحلتي مع القراءة",achievements),btn("دفتر الفوائد",allNotes))));
  for(const archived of [false,true]){
   const list=card(title(archived?"الأوراد المؤرشفة":"أورادي النشطة"));const group=plans.filter(p=>!!p.archived===archived).sort((a,b)=>zadiPriority(a.priority)-zadiPriority(b.priority)||a.number-b.number);
   if(!group.length)list.append(node("p",archived?"لا توجد أوراد مؤرشفة":"أنشئ وردًا جديدًا من كتب مكتبتك."));
   for(const p of group){
    const items=zadiTodayItems(p,today(),new Date().getDay()),t=items.reduce((n,x)=>n+x.to-x.from+1,0),d=items.reduce((n,x)=>n+x.read,0);
    const cover=node("div",zadiName(p.name),"zadi-center-cover");cover.style.background=zadiColor(p.color);
    list.append(card(row(cover,title(zadiName(p.name))),node("p",p.books.length+" كتب · "+(p.paused?"متوقف مؤقتًا":archived?"مؤرشف":d+"/"+t+" صفحات اليوم")+(p.time?" · "+p.time:"")),node("p",zadiDurationLabel(p,today())+" · الأولوية "+zadiPriority(p.priority)),row(btn("فتح الورد",()=>selectPlan(p.id,true),true),btn("الخصائص",()=>selectPlan(p.id,false,true)),btn("نسخ الورد",()=>createView(p)))));
   }body.append(list)
  }
 }
 async function selectPlan(id,direct=false,manage=false){
  activeId=id;state=readState();await refreshDocs();if(manage)await properties();else await home();
  if(direct&&!currentSession()?.deferred&&(currentSession()?.items||(availableToday()?planned():[])).length&&(!state.paused&&!state.archived||zadiCompleted(currentSession()))){ensureSession();if(zadiCompleted(currentSession()))await readAt(0);else await readNext()}
 }
 function colorField(value){
  const select=node("select");const labels=["عنابي","أخضر","أزرق","فحمي","بني"];ZADI_COLORS.forEach((v,i)=>{const o=node("option",labels[i]);o.value=v;select.append(o)});select.value=zadiColor(value);return select
 }

 function durationFields(value){
  const duration=zadiDuration(value),mode=node("select"),days=number(duration.mode==="fixed"?duration.days:30,3650);
  for(const [v,label] of [["open","مدة مفتوحة · تحديد الصفحات يدويًا"],["fixed","مدة محددة · حساب الصفحات تلقائيًا"]]){const option=node("option",label);option.value=v;mode.append(option)}
  mode.value=duration.mode;const daysField=field("عدد أيام القراءة",days);const help=node("p");
  function sync(){daysField.hidden=mode.value!=="fixed";help.textContent=mode.value==="fixed"?"تُوزّع الصفحات المتبقية على أيام القراءة المختارة فقط، وتُستثنى أيام الراحة. إذا فات يوم يعاد حساب الحصة دون تخطي الصفحات. بعد انتهاء المدة، تستمر بالحصص اليدوية إلى أن تمدد المدة.":"حدد عدد الصفحات اليومية لكل كتاب دون تاريخ انتهاء محدد."}
  mode.onchange=sync;sync();return {element:card(field("نوع مدة الورد",mode),daysField,help),read:()=>mode.value==="fixed"?zadiDuration({mode:"fixed",days:integer(days,3650),start:null}):{mode:"open"}};
 }

 async function createView(source=null){
  activeId=null;reset("create");heading.textContent="إنشاء ورد جديد";const collection=readCollection();
  const name=node("input");name.type="text";name.maxLength=80;const ordinal=zadiNextNumber(collection);name.value=zadiDefaultName(ordinal);
  const color=colorField(source?.color||ZADI_COLORS[(ordinal-1)%ZADI_COLORS.length]),time=node("input");time.type="time";time.value=source?.time||"";
  const durationForm=durationFields(source?.duration);const cover=node("div",name.value,"zadi-center-cover");cover.style.background=color.value;name.oninput=()=>{cover.textContent=name.value||"ورد جديد"};color.onchange=()=>{cover.style.background=color.value};
  body.append(card(title(source?"نسخ إعدادات "+zadiName(source.name):"ورد مستقل جديد"),cover,field("اسم الورد",name),field("لون الغلاف",color),field("وقت القراءة",time),durationForm.element,node("p",source?"تُنسخ الكتب وصفحات البداية والحصص فقط؛ يبدأ التقدم والفوائد وسجل القراءة من الصفر.":"بعد الإنشاء اختر الكتب وصفحات البداية والنهاية والحصة اليومية لكل كتاب."),row(btn("إنشاء الورد الجديد",async()=>{if(!name.value.trim())throw Error("اكتب اسم الورد");const plan=updateCollection(col=>zadiNewPlan(col,{name:name.value,color:color.value,time:time.value,duration:durationForm.read()},source));activeId=plan.id;state=plan;await renderLibrary();await home()},true),btn("إلغاء",center))));
 }
 async function historyView(){
  state=readState();reset("history");heading.textContent="سجل "+zadiName(state.name);
  const entries=Object.entries(state.sessions).sort(([a],[b])=>b.localeCompare(a));
  if(!entries.length)body.append(card(node("p","لا توجد أوراد محفوظة بعد.")));
  for(const [day,session] of entries){const total=session.items.reduce((n,x)=>n+x.to-x.from+1,0),done=session.items.reduce((n,x)=>n+x.read,0);body.append(card(title(day),node("p",done+"/"+total+" صفحات · "+(session.deferred?"مؤجل":zadiCompleted(session)?"مكتمل":"غير مكتمل")),btn("مراجعة صفحات الورد",()=>readAt(0,day,true),true)))}
 }

 async function properties(){
  state=readState();await refreshDocs();reset("properties");heading.textContent="خصائص "+zadiName(state.name);
  const name=node("input");name.type="text";name.maxLength=80;name.value=zadiName(state.name);const color=colorField(state.color);
  body.append(card(title("اسم وغلاف كتاب الزاد"),field("اسم الزاد",name),field("لون الغلاف",color),btn("حفظ الاسم",async()=>{if(!name.value.trim())throw Error("اكتب اسم الزاد");change(s=>{s.name=zadiName(name.value);s.color=zadiColor(color.value)});heading.textContent="خصائص "+state.name;await renderLibrary();notice="تم حفظ اسم الزاد";showNotice()},true)));
  const menu=card(title("إدارة خطة القراءة"),node("p",state.books.length?"عدّل كتبك وحصصك دون تغيير الملفات الأصلية.":"ابدأ بإضافة كتاب وحدد صفحة البداية والنهاية وعدد الصفحات يوميًا."),row(btn("تعديل الكتب والحصص",home,true),btn("＋ إضافة كتاب",()=>editBook(null,properties))),row(btn("أيام القراءة والتذكير",settings),btn("الفوائد والاقتباسات",notesView)),row(btn("عرض ورد اليوم",home),btn("تصدير ورد اليوم PDF",exportToday)));
  const priority=node("select");for(let i=1;i<=5;i++){const o=node("option",String(i)+(i===1?" · الأعلى":""));o.value=String(i);priority.append(o)}priority.value=String(zadiPriority(state.priority));body.append(menu,card(field("أولوية الورد",priority),btn("حفظ الأولوية",async()=>{change(s=>{s.priority=zadiPriority(Number(priority.value))});notice="تم حفظ الأولوية";showNotice()})));const durationForm=durationFields(state.duration);body.append(card(title("مدة الورد"),node("p",zadiDurationLabel(state,today())),durationForm.element,node("p","عند حفظ مدة جديدة، تبقى صفحات ورد اليوم الذي بدأته محفوظة؛ يبدأ توزيع المدة الجديدة من الورد التالي."),btn("حفظ مدة الورد",async()=>{const duration=durationForm.read();change(s=>{s.duration=duration.mode==="fixed"?{...duration,start:s.sessions[today()]?.items.length?zadiDateAdd(today(),1):null}:duration});await properties();notice="تم حفظ مدة الورد";showNotice()},true)));
  const list=card(title("الكتب في الزاد · "+state.books.length),btn("＋ إضافة كتاب إلى الورد",()=>editBook(null,properties),true),node("p","يمكنك إضافة الكتب أو حذفها من هذا الورد فقط، دون تغيير ملفات مكتبتك. وتبقى الصفحات المقروءة والفوائد محفوظة في السجل."));
  if(!state.books.length)list.append(node("p","لا توجد كتب في خطتك بعد."));
  for(const b of state.books){list.append(card(title(bookName(b.id)),node("p","الحصة اليومية: "+zadiQuota(state,b,today())+" · "+(b.next>b.end?"مكتمل":"صفحة الاستئناف: "+b.next)+" · النهاية: "+b.end+" · الإتمامات: "+Math.max(zadiCycles(b),b.next>b.end?1:0)+(zadiEstimate(state,b,today())?" · الانتهاء المتوقع: "+zadiEstimate(state,b,today()):"")),row(btn("تعديل إعدادات الكتاب",()=>editBook(b.id,properties),true),btn("حذف من الورد",()=>removeBook(b.id,properties)),...(b.next>b.end&&b.finishMode==="replace"?[btn("اختيار كتاب بديل",()=>editBook(null,properties))]:[]))))}
  body.append(list,card(title("رسائل التشجيع"),node("p","تظهر رسالة تحفيزية مختلفة عند إتمام الورد اليومي، مرة واحدة لكل ورد في اليوم.")),card(title("إدارة الورد"),row(btn("جميع الأوراد",center),btn("سجل الأوراد السابقة",historyView),btn("نسخ الورد",()=>createView(state))),row(btn(state.paused?"استئناف الورد":"إيقاف الورد مؤقتًا",async()=>{change(s=>{s.paused=!s.paused});await properties()}),btn(state.archived?"إلغاء الأرشفة":"أرشفة الورد",async()=>{change(s=>{s.archived=!s.archived});await center()})),btn("حذف الورد",async()=>{if(!confirm("حذف هذا الورد وتقدمه وفوائده فقط؟ تبقى ملفات الكتب الأصلية في المكتبة."))return;updateCollection(col=>{col.plans=col.plans.filter(p=>p.id!==activeId);col.nextNumber=zadiNextNumber(col)});await center();await renderLibrary()})));
 }


 async function extraView(){
  state=readState();reset("extra");heading.textContent="قراءة إضافية";const select=node("select");for(const b of state.books.filter(b=>!b.paused&&b.next<=b.end)){const o=node("option",bookName(b.id)+" · "+(b.end-b.next+1)+" صفحة متبقية");o.value=b.id;select.append(o)}
  if(!select.options.length){body.append(card(node("p","لا توجد صفحات إضافية متاحة.")));return}
  const count=number(1,10000);body.append(card(field("الكتاب",select),field("عدد الصفحات الإضافية",count),node("p","تُحتسب الصفحات الإضافية عند قراءتها فقط، وتبدأ حصة الغد من الموضع الجديد."),btn("بدء القراءة الإضافية",async()=>{const n=integer(count,10000);change(s=>zadiExtendSession(s,today(),select.value,n));await readNext()},true),btn("إلغاء",home)));
 }
 async function achievements(){
  activeId=null;reset("achievements");heading.textContent="رحلتي مع القراءة";const plans=readCollection().plans,all=zadiStats(plans);
  const todayKey=today(),month=todayKey.slice(0,7),first=month+"-01",last=zadiDateAdd(first,new Date(Number(month.slice(0,4)),Number(month.slice(5,7)),0).getDate()-1);
  const weekly=zadiStats(plans,zadiDateAdd(todayKey,-6),todayKey),monthly=zadiStats(plans,first,last);
  const summary=card(title("ملخص الإنجاز"),node("p",all.pages+" صفحة · "+all.readingDays+" أيام قراءة · "+all.books+" إتمام للكتب"),node("p","أطول سلسلة قراءة: "+all.bestStreak+" أيام"));
  const grid=node("div",undefined,"zadi-calendar");for(const d of ["ح","ن","ث","ر","خ","ج","س"])grid.append(node("small",d));
  for(let n=0;n<new Date(zadiDateNumber(first)*86400000).getUTCDay();n++)grid.append(node("span",""));
  for(let d=first;d<=last;d=zadiDateAdd(d,1)){const a=all.days[d];const e=node("span",String(Number(d.slice(-2))),"zadi-calendar-day");e.dataset.status=a?.deferred?"deferred":a?.completed===a?.plans&&a?.plans?"complete":a?.pages?"partial":"empty";e.title=d+" · "+(a?.pages||0)+" صفحة";grid.append(e)}
  const cal=card(title("تقويم الإنجاز · "+month),grid,node("small","أخضر: مكتمل · ذهبي: جزئي · رمادي داكن: مؤجل · محايد: لا سجل."));
  const awards=card(title("الإنجازات"));for(const [name,ok,desc] of [["المثابر",all.bestStreak>=7,"7 أيام متتالية"],["القارئ",all.pages>=100,"100 صفحة"],["المتميز",all.books>=1,"إتمام أول كتاب"],["الملتزم",all.readingDays>=30,"30 يوم قراءة"],["المثقف",all.books>=10,"10 إتمامات للكتب"],["صاحب الزاد",all.pages>=1000,"1000 صفحة"]])awards.append(row(node("strong",(ok?"✓ ":"○ ")+name),node("span",desc)));
  const report="إنجازي القرائي — PDF.ATHAT\n"+todayKey+"\n"+all.pages+" صفحة مقروءة\n"+all.readingDays+" أيام قراءة\n"+all.books+" إتمام للكتب\nأطول سلسلة: "+all.bestStreak+" أيام\npdf.athat.app";
  body.append(summary,cal,awards,card(title("التقارير"),node("p","آخر 7 أيام: "+weekly.pages+" صفحة · "+weekly.readingDays+" أيام"),node("p","هذا الشهر: "+monthly.pages+" صفحة · "+monthly.readingDays+" أيام"),row(btn("حفظ تقرير نصي",async()=>{await saveBlob(new Blob([report+"\nآخر 7 أيام: "+weekly.pages+" صفحة\nهذا الشهر: "+monthly.pages+" صفحة"],{type:"text/plain;charset=utf-8"}),"Zadi-report-"+todayKey+".txt")}),btn("حفظ بطاقة الإنجاز PNG",async()=>{const canvas=node("canvas");canvas.width=1080;canvas.height=1080;const ctx=canvas.getContext("2d");ctx.fillStyle="#efe3d4";ctx.fillRect(0,0,1080,1080);ctx.fillStyle="#780000";ctx.fillRect(0,0,1080,190);ctx.textAlign="center";ctx.fillStyle="#fff";ctx.font="bold 64px sans-serif";ctx.fillText("إنجازي القرائي",540,120);ctx.fillStyle="#780000";ctx.font="bold 84px sans-serif";ctx.fillText(String(all.pages),540,350);ctx.font="38px sans-serif";ctx.fillText("صفحة مقروءة",540,420);ctx.fillText(all.readingDays+" أيام قراءة · "+all.books+" إتمام للكتب",540,560);ctx.fillText("أطول سلسلة: "+all.bestStreak+" أيام",540,660);ctx.font="36px sans-serif";ctx.fillText("قليلٌ كل يوم، كثيرٌ مع الأيام",540,820);ctx.font="bold 38px sans-serif";ctx.fillText("pdf.athat.app",540,980);const blob=await new Promise(resolve=>canvas.toBlob(resolve,"image/png"));if(!blob)throw Error("تعذر إنشاء البطاقة");await saveBlob(blob,"Zadi-achievement-"+todayKey+".png")}),btn("مشاركة الإنجاز",async()=>{if(navigator.share)await navigator.share({title:"إنجازي القرائي",text:report});else if(navigator.clipboard)await navigator.clipboard.writeText(report);else throw Error("المشاركة غير متاحة في هذا المتصفح");notice="تم طلب المشاركة أو نسخ الملخص";showNotice()}))),btn("جميع الأوراد",center));
 }
 async function allNotes(){
  activeId=null;reset("allNotes");heading.textContent="دفتر الفوائد";const plans=readCollection().plans;
  const search=node("input");search.type="search";search.placeholder="ابحث في الفوائد أو أسماء الكتب والأوراد";
  const entries=plans.flatMap(p=>p.notes.map(n=>({n,plan:zadiName(p.name),book:docs.get(n.id)?.name||p.books.find(b=>b.id===n.id)?.name||"كتاب سابق"}))).sort((a,b)=>b.n.date.localeCompare(a.n.date));
  const list=node("div",undefined,"zadi-card");function render(){const q=search.value.trim().toLowerCase();const selected=entries.filter(x=>(x.plan+" "+x.book+" "+x.n.text+" "+(x.n.category||"")).toLowerCase().includes(q));list.replaceChildren(...(selected.length?selected.map(x=>card(title(x.book+" · صفحة "+x.n.page),node("small",x.plan+" · "+x.n.date+(x.n.category?" · "+x.n.category:"")),node("p",x.n.text))):[node("p","لا توجد فوائد مطابقة.")]))}search.oninput=render;render();
  body.append(card(field("البحث في دفتر الفوائد",search),btn("تصدير دفتر الفوائد",async()=>{const text=entries.map(x=>x.plan+" | "+x.book+" | "+x.n.date+" | صفحة "+x.n.page+(x.n.category?" | "+x.n.category:"")+"\n"+x.n.text).join("\n\n");await saveBlob(new Blob([text],{type:"text/plain;charset=utf-8"}),"Zadi-notes-"+today()+".txt")},true)),list,btn("جميع الأوراد",center));
 }
 async function textView(d,n,day,index,forceReview){
  reset("text");heading.textContent="نص الصفحة · "+n;busy=true;close.disabled=true;back.disabled=true;
  try{const doc=await loadPdf(d),page=await doc.getPage(n),content=await page.getTextContent();const text=content.items.map(x=>x.str||"").join(" ").trim();const input=node("textarea");input.rows=12;input.readOnly=true;input.value=text;body.append(card(node("p",text?"حدد النص المطلوب ثم احفظه كفائدة.":"لا توجد طبقة نصية قابلة للاستخراج في هذه الصفحة."),input,btn("حفظ النص المحدد",()=>{const selected=input.value.slice(input.selectionStart,input.selectionEnd).trim();if(!selected)throw Error("حدد النص أولًا");change(s=>s.notes.push({id:d.id,page:n,text:selected.slice(0,12000),date:today()}));notice="تم حفظ الاقتباس";showNotice()},true),btn("العودة للصفحة",()=>readAt(index,day,forceReview))))}finally{await releaseReader();busy=false;close.disabled=false;back.disabled=false}
 }

 async function notesView(){reset("notes");heading.textContent="فوائدي واقتباساتي";if(!state.notes.length)body.append(card(node("p","لم تحفظ فوائد بعد. أضفها أثناء القراءة.")));for(let i=state.notes.length-1;i>=0;i--){const n=state.notes[i];body.append(card(title(bookName(n.id)+" · صفحة "+n.page),node("p",n.text),node("small",n.date),btn("حذف الفائدة",async()=>{if(confirm("حذف هذه الفائدة؟")){change(s=>s.notes.splice(i,1));await notesView()}}))) }}
 async function settings(){reset("settings");heading.textContent="إعدادات زادي";const days=node("div",undefined,"zadi-row zadi-days");const inputs=["الأحد","الاثنين","الثلاثاء","الأربعاء","الخميس","الجمعة","السبت"].map((name,i)=>{const el=node("input");el.type="checkbox";el.checked=state.days.includes(i);days.append(field(name,el));return el});const time=node("input");time.type="time";time.value=state.time||"";const prayer=node("select");const none=node("option","وقت عادي / دون ربط بالصلاة");none.value="";prayer.append(none);for(const [key,label] of ZADI_PRAYERS){const o=node("option","بعد صلاة "+label);o.value=key;prayer.append(o)}prayer.value=state.prayer?.key||"";const offset=number(Math.max(1,state.prayer?.offset||1),180);offset.min="0";offset.value=String(state.prayer?.offset??0);const offsetField=field("الدقائق بعد الأذان",offset);const sync=()=>{offsetField.hidden=!prayer.value;time.disabled=!!prayer.value};prayer.onchange=sync;sync();body.append(card(title("أيام القراءة"),days,field("ربط التذكير بالصلاة",prayer),offsetField,field("وقت التذكير أثناء تشغيل التطبيق (اختياري)",time),node("p","التذكير المرتبط بالصلاة يعتمد على مواقيت المدينة المختارة في الموقع. لا يعمل إذا لم تتوفر مواقيت اليوم أو كان التطبيق مغلقًا."),node("p","في الأيام الفائتة لا تُحتسب صفحات لم تقرأها؛ يبدأ الورد التالي من أول صفحة غير مكتملة. التذكير المحلي يعمل عند فتح التطبيق فقط."),btn("حفظ الإعدادات",async()=>{const selected=inputs.flatMap((el,i)=>el.checked?[i]:[]);if(!selected.length)throw Error("اختر يوم قراءة واحدًا على الأقل");const minutes=Number(offset.value);if(prayer.value&&(!Number.isInteger(minutes)||minutes<0||minutes>180))throw Error("حدد من صفر إلى 180 دقيقة");change(s=>{s.days=selected;s.time=time.value;s.prayer=prayer.value?zadiPrayer({key:prayer.value,offset:minutes}):null});await home()},true)))}
 async function exportToday(){const items=currentSession()?.items||planned();if(!items.length)return;if(!confirm("سيُصدّر ورد اليوم من الصفحات الأصلية دون الشروح. تأكد من أن حقوق استخدام الكتب تسمح بذلك."))return;busy=true;close.disabled=true;back.disabled=true;try{const out=await PDFDocument.create();for(const item of items){const d=docs.get(item.id);if(!d)throw Error("كتاب غير متاح: "+bookName(item.id));const source=await PDFDocument.load(await d.file.arrayBuffer());if(item.from<1||item.to>source.getPageCount())throw Error("نطاق صفحات غير صالح");const copied=await out.copyPages(source,Array.from({length:item.to-item.from+1},(_,i)=>item.from-1+i));for(const p of copied)out.addPage(p)}const saved=await saveBlob(new Blob([await out.save()],{type:"application/pdf"}),"Zadi-"+(state.number||1)+"-"+today()+".pdf");notice=saved?"تم تصدير زاد اليوم":"أُلغي الحفظ";showNotice()}finally{busy=false;close.disabled=false;back.disabled=false}}
 async function closePage(){if(busy||dialog.hidden)return;await releaseReader();dialog.hidden=true;document.documentElement.classList.remove("zadi-page-open");showLibrary();await renderLibrary();($("dailyZadiLaunch")||$("libraryToggle"))?.focus()}
 async function open(direct=false,manage=false,id=null,create=false){if(busy||!dialog.hidden)return;try{dialog.hidden=false;document.documentElement.classList.add("zadi-page-open");await refreshDocs();if(create)await createView();else if(id)await selectPlan(id,direct,manage);else await center();heading.tabIndex=-1;heading.focus({preventScroll:true})}catch(e){notice=e.message||"تعذر فتح زادي";showNotice();if(dialog.hidden)tell(notice)}}
 const quickAdd=$("libraryQuickZadi"),quickRead=$("libraryQuickZadiRead");
 if(quickAdd){quickAdd.disabled=false;quickAdd.onclick=()=>open(false,false,null,true)}
 if(quickRead){quickRead.textContent="▤ أورادي اليوم";quickRead.disabled=false;quickRead.onclick=()=>open(false)}
 welcomeLaunch.onclick=()=>open(false);
 document.addEventListener("keydown",e=>{if(e.key==="Escape"&&!dialog.hidden&&!busy){e.preventDefault();void closePage()}});
 void renderLibrary();
 function reminder(){try{const now=new Date(),day=dateKey(now),clock=String(now.getHours()).padStart(2,"0")+":"+String(now.getMinutes()).padStart(2,"0");for(const key of remindedPlans)if(!key.startsWith(day+":"))remindedPlans.delete(key);for(const s of readCollection().plans){const marker=day+":"+s.id;const snapshot=window.__pdfAthatZadiPrayer;let due=!!s.time&&clock>=s.time;if(s.prayer){due=false;try{const zone=snapshot?.zone;if(zone){const prayerClock=new Intl.DateTimeFormat("en-GB",{hour:"2-digit",minute:"2-digit",hourCycle:"h23",timeZone:zone}).format(now);const prayerDay=new Intl.DateTimeFormat("en-CA",{year:"numeric",month:"2-digit",day:"2-digit",timeZone:zone}).formatToParts(now);const parts=Object.fromEntries(prayerDay.map(p=>[p.type,p.value]));due=zadiPrayerDue(s.prayer,snapshot,parts.year+"-"+parts.month+"-"+parts.day,prayerClock)}}catch{due=false}}if(s.archived||s.paused||!due||!s.days.includes(now.getDay())||remindedPlans.has(marker)||!zadiPrepareBooks(s,day).length||s.sessions[day]?.deferred||zadiCompleted(s.sessions[day]))continue;remindedPlans.add(marker);tell("حان وقت "+zadiName(s.name)+"؛ افتح وردك من المكتبة.")}}catch(e){console.warn("Zadi reminder unavailable",e)}}
 setInterval(reminder,60000);reminder();
}
if(db)try{initDailyZadi()}catch(error){console.warn("Daily Zadi initialization failed; library remains available",error)}
