// SPDX-License-Identifier: GPL-3.0-only
import {parseG1T,parseG1M,decodeTexture} from "./formats.js";
import {ModelViewport,decodeBC7} from "./renderer.js";
import {demoModel,demoTexture} from "./demo.js";
import {serializeOBJ} from "./obj.js";
import {referenceEntries,searchCatalog,matchCatalog,makePersonalLabel,readPersonalLabels,fileIdFromName,sha256Bytes,markCatalogSelection,
  hashAssetBytes,parseCatalog,buildCatalogModel,searchAssets,filterAssets,pageSlice,identityLabel,CATALOG_PAGE_SIZE} from "./catalog.js";
import {filterSessionAssets,filterFolderAssets} from "./library-query.js";
import {readFDataEntry} from "./fdata.js";
import {createFolderStore,folderSnapshot,folderPermission,collectFolderFiles,matchesFolderSnapshot} from "./folder-store.js";

const $=id=>document.getElementById(id);
// Standalone previews have no sibling archive. The hosted viewer does.
if(/\/viewer\/(?:index\.html)?$/.test(location.pathname))$("archive-link").hidden=false;
const library=[
  {id:"demo-model",name:"Procedural gate",kind:"model",demo:true,data:demoModel()},
  {id:"demo-texture",name:"Wave pattern",kind:"texture",demo:true,data:demoTexture()}
];
let current=library[0].id, nextId=1, viewport=null, textureIndex=0, imageCache=null, surface="", surfaceIndex=-1, loading=false, loadGeneration=0;
const LABEL_KEY="eigetsu.personal-labels.v1";
let personal=[];
try{personal=readPersonalLabels(localStorage.getItem(LABEL_KEY));}catch{}
let libraryTab="files",catalogSelection=null,requestedCatalogHash=null;
const typeFilters={files:"all",folder:"all"};
let inventory=null,assetSelection=null,catalogLimit=CATALOG_PAGE_SIZE;
const catalogFilters={ext:"",identity:"",duplicatesOnly:false};
const MAX_CATALOG_BYTES=256*1024*1024;
let folderQuery="",folderLimit=100,folderGeneration=0,folderWorker=null;
let folder={name:"",files:[],archives:[],entries:[],indexing:false,status:"Choose your game’s installation folder to index supported files and archives."};
let folderRenderTimer=null,folderOpening=false;
const folderStore=createFolderStore();
let folderPaths=new WeakMap(),currentHandle=null,savedRecord=null,rememberEnabled=false;
let persistenceRevision=0,connectAttempt=0,storageVersion=null,storageAuthority=0,forgetFailed=false,storageReady=false;
let storageMessage="Optional. Save the index and, when supported, a read-only folder handle in this browser.";
let folderChannel=null,initialRecord=null;
try { if(typeof BroadcastChannel==="function")folderChannel=new BroadcastChannel("eigetsu-folder-changes-v1"); } catch {}
const initialFolderState=folderStore.state().then(state=>{
  storageVersion=Math.max(storageVersion??0,state.revision);
  storageReady=true;initialRecord=state.record;
  // Keep only the revision in the settled promise. The record is consumed
  // during startup so Forget can release the handle and index from memory.
  return state.revision;
},()=>{
  storageMessage="Browser storage is unavailable. Folder persistence is disabled.";
  return null;
});
let storageQueue=initialFolderState.then(()=>{});
const catalogEntries=()=>[...referenceEntries,...personal];
function savePersonal(){
  try{localStorage.setItem(LABEL_KEY,JSON.stringify(personal));return true;}catch{return false;}
}
function setLibraryTab(tab){
  notice("");
  if(libraryTab==="folder")folderQuery=$("search").value;
  libraryTab=tab;
  const workspace=document.querySelector(".workspace");
  workspace.dataset.libraryView=tab;
  workspace.dataset.mobilePanel="library";
  setMobileInspector(false);
  const catalog=tab==="catalog",folderView=tab==="folder";
  $("type-filter-label").hidden=catalog;
  $("type-filter").value=typeFilters[tab]||"all";
  $("files-tab").setAttribute("aria-pressed",String(!catalog&&!folderView));
  $("catalog-tab").setAttribute("aria-pressed",String(catalog));
  $("folder-tab").setAttribute("aria-pressed",String(folderView));
  for(const id of ["preview-panel","preview-inspector"])$(id).hidden=catalog||folderView;
  $("preview-shortcut").hidden=catalog||folderView;
  for(const id of ["catalog-panel","catalog-inspector"])$(id).hidden=!catalog;
  for(const id of ["folder-panel","folder-inspector"])$(id).hidden=!folderView;
  $("search").value=folderView?folderQuery:"";
  $("search").placeholder=catalog?(inventory?"Search ID, name, archive, extension or SHA-256":"Search names or IDs"):folderView?"Search names or IDs":"Filter assets";
  $("search").setAttribute("aria-label",catalog?(inventory?"Search inventory catalog":"Search catalog"):folderView?"Search game folder":"Filter assets");
  $("rail-title").textContent=catalog?(inventory?"INVENTORY CATALOG":"CATALOG ENTRIES"):folderView?"GAME ASSETS":"SESSION FILES";
  $("clear").hidden=catalog||folderView;
  $("catalog-filters").hidden=!(catalog&&inventory);
  if(!folderView)$("folder-more").hidden=true;
  if(folderView)$("rail-note").textContent="Search by name, ID or archive. Select a result to decode it locally.";
  else if(catalog)$("rail-note").textContent=inventory?"Filter by extension, identity or duplicates. Results are paged.":"Search names, variants or file IDs. Catalog entries include their evidence level.";
  else $("rail-note").textContent="Open individual .g1m or .g1t files. Your session clears when you close this page.";
  if(catalog||folderView)list();else {show();focusPreview();}
}
// Narrow screens show one workspace panel at a time. Move focus after an
// explicit preview action so keyboard and screen-reader users arrive there too.
function focusPreview(){
  if(!window.matchMedia("(max-width: 600px)").matches||$("preview-panel").hidden)return;
  notice("");
  document.querySelector(".workspace").dataset.mobilePanel="preview";
  const title=$("asset-title");
  title.focus({preventScroll:true});
  title.closest(".stage-heading").scrollIntoView({block:"start",behavior:"auto"});
}
function setMobileInspector(open){
  document.querySelector(".workspace").dataset.mobileInspector=open?"open":"closed";
  $("mobile-inspector-toggle").setAttribute("aria-expanded",String(open));
  $("mobile-inspector-toggle").textContent=open?"Hide inspector":"Show inspector";
}
$("mobile-inspector-toggle").addEventListener("click",()=>setMobileInspector(
  $("mobile-inspector-toggle").getAttribute("aria-expanded")!=="true"));
$("preview-shortcut").addEventListener("click",focusPreview);
$("preview-back").addEventListener("click",()=>{
  notice("");
  document.querySelector(".workspace").dataset.mobilePanel="library";
  setMobileInspector(false);
  $("files-tab").focus({preventScroll:true});
  document.querySelector(".library").scrollIntoView({block:"start",behavior:"auto"});
});
$("tablet-inspector-jump").addEventListener("click",()=>{
  const inspector=$("preview-inspector");
  inspector.focus({preventScroll:true});
  inspector.scrollIntoView({block:"start",behavior:"auto"});
});
$("tablet-inspector-back").addEventListener("click",()=>{
  const title=$("asset-title");
  title.focus({preventScroll:true});
  title.closest(".stage-heading").scrollIntoView({block:"start",behavior:"auto"});
});
function renderCatalog(){
  $("catalog-asset").hidden=true;
  const entry=catalogEntries().find(e=>e.id===catalogSelection);
  $("catalog-content").hidden=!entry;
  $("catalog-title").textContent=entry?entry.name:"Character catalog";
  $("catalog-subtitle").textContent=entry?entry.variant:"Search by character, variant or file ID.";
  if(!entry)return;
  $("catalog-status").textContent=entry.status==="personal"?"Personal label":entry.status==="candidate"?"DLC candidate · unverified":"Scene reference · unverified";
  $("catalog-status").dataset.status=entry.status;
  $("catalog-evidence").textContent=entry.evidence;
  const info=$("catalog-info");info.replaceChildren();
  for(const [label,value] of [["File ID",entry.fileId||"Unknown"],["SHA-256",entry.sha256],["Other names",entry.aliases.join(", ")||"None"]]){
    const row=node("div");row.append(node("dt",label),node("dd",value));info.append(row);
  }
  const opened=library.find(x=>!x.demo&&x.kind==="model"&&matchCatalog([entry],x.sha256).length);
  $("catalog-instructions").textContent=opened?"A matching file is already open.":
    "Use Find in game folder to search your installation by file ID, or open an individual G1M. Matching uses SHA-256.";
  $("catalog-open").textContent=opened?"View open model":"Open files";
  $("catalog-folder").hidden=!entry.fileId;
  $("catalog-remove").hidden=entry.status!=="personal";
  $("catalog-message").textContent="";
}
function listCatalog(){
  if(inventory){listInventory();return;}
  $("folder-more").hidden=true;
  const root=$("library-list"),entries=searchCatalog(catalogEntries(),$("search").value);
  root.replaceChildren();
  if(!entries.some(e=>e.id===catalogSelection))catalogSelection=entries[0]?.id??null;
  for(const entry of entries){
    const b=node("button",undefined,"asset-row");b.type="button";b.setAttribute("aria-current",String(entry.id===catalogSelection));
    const ico=node("span",undefined,"asset-icon");ico.append(icon("cube"));
    const text=node("span",undefined,"asset-text");
    text.append(node("span",entry.name,"asset-name"),node("span",entry.variant,"asset-kind"));
    b.append(ico,text);b.addEventListener("click",()=>{
      catalogSelection=entry.id;
      markCatalogSelection(root.children,b);
      renderCatalog();
    });root.append(b);
  }
  if(!entries.length)root.append(node("p","No matching catalog entries.","empty-list"));
  $("library-count").textContent=fmt(entries.length);
  renderCatalog();
}
function visibleAssets(){
  if(!inventory)return [];
  const model=inventory.model;
  const searched=searchAssets(model.entries,$("search").value,model.identityFor,model.namesFor);
  return filterAssets(searched,catalogFilters,{identityFor:model.identityFor,duplicateGroups:model.duplicateGroups});
}
function listInventory(){
  const model=inventory.model,root=$("library-list"),matches=visibleAssets(),page=pageSlice(matches,catalogLimit);
  root.replaceChildren();
  // Selection is an entry object, so paging and filtering never reselect it.
  if(assetSelection&&!matches.includes(assetSelection))assetSelection=matches[0]??null;
  for(const asset of page.items){
    const identity=model.identityFor(asset),name=identity.entry?.name??"0x"+asset.fileId+"."+asset.ext;
    const b=node("button",undefined,"asset-row");b.type="button";b.setAttribute("aria-current",String(asset===assetSelection));
    const ico=node("span",undefined,"asset-icon");ico.append(icon(asset.ext==="g1m"?"cube":asset.ext==="g1t"?"image":"folder"));
    const text=node("span",undefined,"asset-text");
    text.append(node("span",name,"asset-name"),node("span",asset.ext.toUpperCase()+" · "+asset.archive,"asset-kind"));
    b.title=asset.archive+" · 0x"+asset.fileId+"."+asset.ext;
    b.append(ico,text);b.addEventListener("click",()=>{assetSelection=asset;listInventory();});root.append(b);
  }
  if(!matches.length)root.append(node("p",catalogFilters.identity==="verified"?"No verified reference exists yet.":
    inventory.entries.length?"No matching catalog entries.":"No assets in this catalog.","empty-list"));
  $("library-count").textContent=fmt(matches.length);
  $("folder-more").hidden=!page.hasMore;
  $("folder-more").textContent="Show more ("+fmt(page.remaining)+" remaining)";
  renderAsset();
}
function renderAsset(){
  const asset=assetSelection;
  $("catalog-content").hidden=true;
  $("catalog-asset").hidden=!asset;
  if(!asset)return;
  const model=inventory.model,identity=model.identityFor(asset),names=model.namesFor(asset);
  const duplicate=model.duplicateGroups.get(asset.sha256),collision=model.fileIdGroups.get(asset.fileId);
  const archive=inventory.meta.archives.get(asset.archive);
  $("catalog-title").textContent=identity.entry?.name??"0x"+asset.fileId+"."+asset.ext;
  $("catalog-subtitle").textContent=identity.entry?.variant??"Inventory asset";
  const status=$("asset-status");status.textContent=identityLabel(identity);status.dataset.status=identity.kind;
  $("asset-evidence").textContent=identity.entry?.evidence??(identity.hint?
    "Only a file ID hint matched; the SHA-256 differs, so this is not a confirmed identity.":
    "No reference entry, personal label or embedded name matches this file ID or SHA-256. The identity is unknown.");
  const primarySource=identity.entry?.source??(identity.entry?.status==="personal"?"personal label":identity.entry?"reference entry":null);
  const sourceText=primarySource?primarySource+(identity.entry?.confidence?" · "+identity.entry.confidence+" confidence":"")+(identity.hint?" · file ID hint":""):"None";
  const info=$("asset-info");info.replaceChildren();
  const rows=[
    ["File ID","0x"+asset.fileId],["Type ID","0x"+asset.typeId],["Extension","."+asset.ext],
    ["Size",fmt(asset.size)+" bytes"],["SHA-256",asset.sha256],["Archive",asset.archive],
    ["Entry offset","0x"+asset.offset.toString(16)+" ("+fmt(asset.offset)+")"],
    ["Archive SHA-256",archive?.sha256??"Unknown"],
    ["Identity source",sourceText],
    ["Duplicate group",duplicate?fmt(duplicate.count)+" entries · "+fmt(duplicate.totalBytes)+" bytes":"Unique SHA-256"],
    ["File ID collisions",collision&&collision.count>1?fmt(collision.count)+" entries share this file ID":"None"]
  ];
  if(identity.entry?.aliases?.length)rows.push(["Other names",identity.entry.aliases.join(", ")]);
  for(const [label,value] of rows){const row=node("div");row.append(node("dt",label),node("dd",value));info.append(row);}
  $("asset-names-card").hidden=!names.length;
  $("asset-names").replaceChildren();
  for(const record of names.slice(0,12)){
    const li=node("li");
    const source=record.source.startsWith("embedded:")?record.source:record.source==="personal"?"personal label":"reference entry";
    li.append(node("span",record.name,"name-value"),
      node("span",[source,record.confidence,record.exact?"":"file ID hint"].filter(Boolean).join(" · "),"name-source"));
    $("asset-names").append(li);
  }
  $("asset-names-more").hidden=names.length<=12;
  $("asset-names-more").textContent="+"+fmt(names.length-12)+" more";
  const previewable=asset.ext==="g1m"||asset.ext==="g1t";
  $("asset-open").hidden=!previewable;$("asset-folder").hidden=!previewable;
  $("asset-preview-note").hidden=previewable;
  $("asset-preview-note").textContent=previewable?"":"Metadata only - ."+asset.ext+" cannot be previewed";
  $("asset-message").textContent="";
  if(!previewable){$("asset-instructions").textContent="This entry has metadata only in the viewer.";return;}
  const opened=library.find(x=>!x.demo&&x.sha256===asset.sha256);
  $("asset-instructions").textContent=opened?"A matching file is already open in Session files.":"Open a local G1M or G1T file to match it by SHA-256, or find it in your indexed game folder.";
  $("asset-open").textContent=opened?"View open file":"Open files";
}
const MAX_FILE=256*1024*1024;
const MAX_SESSION=512*1024*1024,MAX_FILES=32;
const fmt=n=>new Intl.NumberFormat().format(n);
function size(n){return n<1024?fmt(n)+" B":n<1048576?(n/1024).toFixed(1)+" KiB":(n/1048576).toFixed(1)+" MiB";}
function node(tag,text,cls){const n=document.createElement(tag);if(text!==undefined)n.textContent=text;if(cls)n.className=cls;return n;}
function icon(name){const s=document.createElementNS("http://www.w3.org/2000/svg","svg");s.setAttribute("class","icon");s.setAttribute("aria-hidden","true");
  const u=document.createElementNS("http://www.w3.org/2000/svg","use");u.setAttribute("href","#i-"+name);s.append(u);return s;}
function selected(){return library.find(x=>x.id===current);}
function revealCurrent(){
  const item=selected();
  if(!item)return;
  if(typeFilters.files!=="all"&&typeFilters.files!==item.kind)typeFilters.files="all";
  if(libraryTab==="files")$("type-filter").value=typeFilters.files;
  if(libraryTab==="files"&&!filterSessionAssets([item],$("search").value).length)$("search").value="";
}
function notice(message){
  const inPreview=window.matchMedia("(max-width: 600px)").matches&&
    document.querySelector(".workspace").dataset.mobilePanel==="preview";
  for(const id of ["notice","preview-notice"]){
    const show=!!message&&id===(inPreview?"preview-notice":"notice");
    $(id).textContent=show?message:"";$(id).hidden=!show;
  }
}
function viewError(message){$("view-error").textContent=message||"";$("view-error").hidden=!message;}
function list(){
  if(libraryTab==="catalog"){listCatalog();return;}
  if(libraryTab==="folder"){listFolder();return;}
  $("folder-more").hidden=true;
  const root=$("library-list");root.replaceChildren();
  const entries=filterSessionAssets(library,$("search").value,typeFilters.files);
  for(const item of entries){
    const b=node("button",undefined,"asset-row");b.type="button";b.setAttribute("aria-current",String(item.id===current));
    const ico=node("span",undefined,"asset-icon");ico.append(icon(item.kind==="model"?"cube":"image"));
    const text=node("span",undefined,"asset-text");text.append(node("span",item.name,"asset-name"),node("span",(item.demo?"Synthetic · ":"")+(item.kind==="model"?"G1 model":"G1 texture"),"asset-kind"));
    b.append(ico,text);b.addEventListener("click",()=>{
      current=item.id;textureIndex=0;surface="";show();
      if(window.matchMedia("(max-width: 600px)").matches)focusPreview();
      else root.querySelector('[aria-current="true"]')?.focus({preventScroll:true});
    });root.append(b);
  }
  if(!entries.length)root.append(node("p","No matching files.","empty-list"));
  $("library-count").textContent=fmt(entries.length);$("clear").disabled=!loading&&!library.some(x=>!x.demo);
}
function details(rows){
  const dl=$("file-info");dl.replaceChildren();
  for(const [a,b] of rows){const pair=node("div");pair.append(node("dt",a),node("dd",String(b)));dl.append(pair);}
}
function metrics(rows){
  const el=$("summary-grid");el.replaceChildren();
  for(const [a,b] of rows){const box=node("div",undefined,"metric");box.append(node("span",a),node("strong",String(b)));el.append(box);}
}
// Folder results retain file handles and small descriptors. Payloads are read
// only when a result is opened, and never leave the browser.
const hexId=n=>Number.isInteger(n)?n.toString(16).padStart(8,"0"):null;
const localPath=file=>folderPaths.get(file)||file.webkitRelativePath||file.name;
const looseId=name=>/(?:^|[_-])(?:0x)?([0-9a-f]{8})\.g1[mt]$/i.exec(name)?.[1].toLowerCase()??null;
const referencesById=new Map();
for(const entry of referenceEntries){
  if(!referencesById.has(entry.fileId))referencesById.set(entry.fileId,[]);
  referencesById.get(entry.fileId).push(entry);
}
function addFolderEntry(entry){
  const refs=referencesById.get(entry.fileId)||[];
  entry.reference=refs[0]??null;
  entry.searchText=[entry.name,entry.fileId,entry.path,...refs.flatMap(r=>[r.name,r.variant,...r.aliases])].join(" ").toLowerCase();
  folder.entries.push(entry);
}
function folderStatus(){
  $("folder-status").textContent=folder.status;
  $("folder-cancel").hidden=!folder.indexing;
  $("folder-clear").hidden=!folder.connected;
  $("folder-choose").textContent=folder.name?"Choose another folder":"Choose game folder";
  $("folder-remember").checked=rememberEnabled;
  $("folder-remember").disabled=!storageReady;
  $("folder-storage-status").textContent=storageMessage;
  $("folder-reconnect").hidden=!savedRecord||!!folder.connected;
  $("folder-forget").hidden=!savedRecord&&!rememberEnabled&&!forgetFailed;
  $("folder-standard").hidden=typeof window.showDirectoryPicker!=="function";
}
function scheduleFolderList(){
  if(libraryTab!=="folder"||folderRenderTimer!==null)return;
  folderRenderTimer=setTimeout(()=>{folderRenderTimer=null;if(libraryTab==="folder")listFolder();},200);
}
function listFolder(){
  folderStatus();
  const root=$("library-list");root.replaceChildren();
  const matches=filterFolderAssets(folder.entries,$("search").value,typeFilters.folder);
  const count=Math.min(matches.length,folderLimit);
  for(const entry of matches.slice(0,count)){
    const b=node("button",undefined,"asset-row");b.type="button";
    const ico=node("span",undefined,"asset-icon");ico.append(icon(entry.ext==="g1m"?"cube":"image"));
    const text=node("span",undefined,"asset-text");
    text.append(node("span",entry.reference?entry.reference.name+" · "+entry.name:entry.name,"asset-name"),
      node("span",entry.reference?"ID hint · "+entry.ext.toUpperCase():entry.ext.toUpperCase()+" · "+entry.path,"asset-kind"));
    b.title=entry.path+" · "+entry.name;b.append(ico,text);
    b.addEventListener("click",()=>openFolderEntry(entry));root.append(b);
  }
  if(!matches.length)root.append(node("p",folder.name?(folder.indexing?"Indexing archives…":"No matching assets."):"Choose a game folder to begin.","empty-list"));
  $("library-count").textContent=fmt(matches.length);
  $("folder-more").hidden=count>=matches.length;
  $("folder-more").textContent="Show more ("+fmt(matches.length-count)+" remaining)";
}
function stopFolderWorker(){
  if(folderWorker){folderWorker.terminate();folderWorker=null;}
}
function resetFolder(){
  folderGeneration++;stopFolderWorker();
  folderPaths=new WeakMap();currentHandle=null;
  folder={name:"",archives:[],entries:[],indexing:false,connected:false,finished:false,complete:false,status:"Choose your game’s installation folder to index supported files and archives."};
  folderLimit=100;folderOpening=false;
}
function queueStorage(operation){
  const next=storageQueue.then(operation);
  storageQueue=next.catch(()=>{});
  return next;
}
function announceFolderChange(revision){
  try { folderChannel?.postMessage({revision}); } catch {}
}
function invalidateSavedFolder(revision,conflict=false){
  if(!Number.isSafeInteger(revision)||revision<0||(!conflict&&revision<=(storageVersion??-1)))return;
  storageVersion=revision;storageAuthority++;persistenceRevision++;
  savedRecord=null;rememberEnabled=false;forgetFailed=false;
  storageMessage="The saved folder changed in another tab. Reload to see it, or select Remember to save this session.";
  if(!folder.connected)resetFolder();
  if(libraryTab==="folder")listFolder();else folderStatus();
}
if(folderChannel)folderChannel.onmessage=event=>invalidateSavedFolder(event.data?.revision);
function pendingFolderMessage(name,reason="Indexing is in progress."){
  if(!rememberEnabled)return;
  storageMessage=name+" has not been saved. "+reason+
    (savedRecord?" The saved folder remains "+savedRecord.snapshot.name+".":"");
}
async function saveCurrentFolder(){
  if(!rememberEnabled||!folder.connected||!folder.finished||!folder.entries.length)return;
  const revision=++persistenceRevision,authority=storageAuthority,selection=folder,handle=currentHandle;
  try{
    await queueStorage(async()=>{
      if(authority!==storageAuthority)return;
      if(storageVersion===null)throw new Error("Browser storage is unavailable.");
      // An unchanged reconnect needs no write, but a suspended tab may have
      // missed a Forget notification. Check the stored revision before claiming
      // the index is still remembered.
      if(handle&&handle===savedRecord?.handle&&
          matchesFolderSnapshot(savedRecord.snapshot,selection.name,selection.entries,selection.complete)){
        const actual=await folderStore.revision();
        if(authority!==storageAuthority)return;
        if(actual!==storageVersion){invalidateSavedFolder(actual,true);return;}
        if(revision!==persistenceRevision)return;
        storageMessage=selection.name+" and its index are remembered on this device.";
        if(!selection.complete)storageMessage+=" The saved index is partial.";
        return;
      }
      const snapshot=folderSnapshot(selection.name,selection.entries,selection.complete);
      const result=await folderStore.save(snapshot,handle,storageVersion);
      if(!result.saved){
        if(authority===storageAuthority)invalidateSavedFolder(result.revision,true);
        return;
      }
      storageVersion=Math.max(storageVersion??0,result.revision);
      announceFolderChange(result.revision);
      if(authority!==storageAuthority)return;
      savedRecord={snapshot,handle:result.handleSaved?handle:null};
      if(revision!==persistenceRevision){
        if(rememberEnabled&&folder.connected)pendingFolderMessage(folder.name,folder.indexing?"Indexing is in progress.":"The current index is not yet saved.");
        return;
      }
      storageMessage=result.handleSaved?snapshot.name+" and its index are remembered on this device. Access may need confirmation after reload.":
        snapshot.name+" index remembered on this device. Select the folder again to open assets.";
      if(!snapshot.complete)storageMessage+=" The saved index is partial.";
    });
  }catch(error){
    if(revision!==persistenceRevision||authority!==storageAuthority)return;
    storageMessage="Could not save the index in browser storage. The current session still works."+
      (savedRecord?" The saved folder remains "+savedRecord.snapshot.name+".":"");
  }
  folderStatus();
}
function restoreCachedFolder(record){
  if(!record)return;
  resetFolder();
  folder.name=record.snapshot.name;
  folder.complete=record.snapshot.complete;
  for(const entry of record.snapshot.entries)addFolderEntry({...entry});
  folder.status="Showing "+fmt(folder.entries.length)+" saved index entries"+(folder.complete?"":" (partial index)")+
    ". Reconnect the folder to open assets.";
  if(libraryTab==="folder")listFolder();else folderStatus();
}
async function forgetFolder(){
  ++persistenceRevision;
  const authority=++storageAuthority;
  rememberEnabled=false;savedRecord=null;forgetFailed=false;
  storageMessage="Removing saved folder information from this browser.";
  if(!folder.connected)resetFolder();
  folderStatus();if(libraryTab==="folder")listFolder();
  try{
    await queueStorage(async()=>{
      const next=await folderStore.clear();
      storageVersion=Math.max(storageVersion??0,next);
      announceFolderChange(next);
    });
    if(authority!==storageAuthority||rememberEnabled)return;
    storageMessage="Saved folder information was removed from this browser.";
  }catch{
    if(authority!==storageAuthority)return;
    forgetFailed=true;
    storageMessage="Could not remove saved browser data. Retry Forget or clear this site's storage in browser settings.";
  }
  folderStatus();if(libraryTab==="folder")listFolder();
}
async function chooseFolder(files,{name,paths=[],handle=null}={}){
  if(!files.length){folder.status="No supported files were selected.";folderStatus();return;}
  ++persistenceRevision;
  resetFolder();const generation=folderGeneration;
  currentHandle=handle;
  for(let i=0;i<files.length;i++)if(paths[i])folderPaths.set(files[i],paths[i]);
  folder.name=name||localPath(files[0]).split("/")[0]||"Selected folder";
  folder.connected=true;
  pendingFolderMessage(folder.name);
  const relevant=files.filter(f=>/\.(fdata|g1m|g1t)$/i.test(f.name));
  folder.archives=relevant.filter(f=>/\.fdata$/i.test(f.name));
  const allLoose=relevant.filter(f=>/\.g1[mt]$/i.test(f.name));
  const loose=allLoose.slice(0,100000);
  for(let i=0;i<loose.length;i++){
    const f=loose[i],ext=f.name.toLowerCase().split(".").pop();
    addFolderEntry({key:"folder-"+generation+"-loose-"+i,file:f,fileId:looseId(f.name),name:f.name,ext,path:localPath(f)});
  }
  if(libraryTab!=="folder")setLibraryTab("folder");else listFolder();
  const total=folder.archives.length;
  if(!total){
    folder.status=loose.length?"Found "+fmt(loose.length)+" loose models and textures. No FData archives were found."+(allLoose.length>loose.length?" Loose-file results reached the limit.":""):"No .fdata, .g1m or .g1t files found. Choose the game installation folder.";
    folder.finished=loose.length>0;folder.complete=allLoose.length===loose.length;
    if(!folder.finished)pendingFolderMessage(folder.name,"No supported files were found.");
    folderStatus();if(folder.finished)await saveCurrentFolder();return;
  }
  if(typeof Worker!=="function"||total>30000){
    folder.status=total>30000?"This folder exceeds the 30,000-archive limit.":"This browser cannot run the local indexer. Try a current Chrome, Edge or Firefox.";
    pendingFolderMessage(folder.name,"Indexing could not start.");
    folderStatus();return;
  }
  folder.indexing=true;folder.status="Indexing "+fmt(total)+" local archives…";folderStatus();
  try{
    const worker=new Worker(new URL("./fdata-worker.js",import.meta.url),{type:"module"});folderWorker=worker;
    worker.onmessage=event=>{
      if(generation!==folderGeneration)return;
      const m=event.data;
      if(m.type==="batch"){
        const file=folder.archives[m.fileIndex];if(!file)return;
        for(const descriptor of m.entries){
          const fileId=hexId(descriptor.id),name="0x"+fileId+"."+descriptor.ext;
          addFolderEntry({key:"folder-"+generation+"-archive-"+m.fileIndex+"-"+descriptor.offset,fileIndex:m.fileIndex,descriptor,
            fileId,name,ext:descriptor.ext,path:localPath(file)});
        }
        scheduleFolderList();
      }else if(m.type==="progress"){
        folder.status="Indexed "+fmt(m.done)+" of "+fmt(m.total)+" archives · "+fmt(folder.entries.length)+" assets"+(m.errors?" · "+fmt(m.errors)+" unreadable archives":"")+".";
        if(m.done%25===0||m.done===m.total)folderStatus();
      }else if(m.type==="done"){
        folder.indexing=false;stopFolderWorker();
        folder.status="Found "+fmt(folder.entries.length)+" models and textures across "+fmt(m.done)+" archives."+
          (m.errors?" "+fmt(m.errors)+" archives could not be read. "+(m.failures[0]?.message||""):"")+
          (m.truncated||allLoose.length>loose.length?" Results reached the index limit. Select a smaller folder for the rest.":"");
        folder.finished=folder.entries.length>0;
        folder.complete=!m.errors&&!m.truncated&&allLoose.length===loose.length;
        folderStatus();scheduleFolderList();if(folder.finished)void saveCurrentFolder();
      }else if(m.type==="error"){
        folder.indexing=false;stopFolderWorker();folder.status="Indexing stopped: "+m.message;
        pendingFolderMessage(folder.name,"Indexing stopped.");folderStatus();scheduleFolderList();
      }
    };
    worker.onerror=()=>{
      if(generation!==folderGeneration)return;
      folder.indexing=false;stopFolderWorker();folder.status="The archive indexer failed. Try a current browser or open individual files.";
      pendingFolderMessage(folder.name,"Indexing failed.");folderStatus();scheduleFolderList();
    };
    worker.postMessage({type:"index",files:folder.archives});
  }catch(error){folder.indexing=false;stopFolderWorker();folder.status="Unable to start the indexer: "+error.message;
    pendingFolderMessage(folder.name,"Indexing could not start.");folderStatus();}
}
async function openFolderEntry(entry){
  if(!folder.connected){
    folder.status="Reconnect the saved folder before opening an asset.";
    folderStatus();$("folder-reconnect").focus();return;
  }
  if(folderOpening||loading)return;
  const existing=library.find(x=>x.folderKey===entry.key);
  if(existing){current=existing.id;textureIndex=0;surface="";revealCurrent();setLibraryTab("files");focusPreview();return;}
  folderOpening=true;const generation=folderGeneration;
  const prior=folder.status,openingStatus="Opening "+entry.name+" locally…";folder.status=openingStatus;folderStatus();
  try{
    let file=entry.file;
    if(!file){
      const bytes=await readFDataEntry(folder.archives[entry.fileIndex],entry.descriptor);
      file=new File([bytes],entry.name,{type:"application/octet-stream"});
    }
    if(generation!==folderGeneration)return;
    await openFiles([file],entry.key);
    if(!library.some(x=>x.folderKey===entry.key)){
      folder.status="Could not open "+entry.name+". Check the file format and session limits.";
    }else if(folder.status===openingStatus)folder.status=prior;
  }catch(error){if(generation===folderGeneration)folder.status="Could not open "+entry.name+": "+error.message;}
  finally{if(generation===folderGeneration){folderOpening=false;folderStatus();}}
}
function option(value,label,disabled=false){const o=node("option",label);o.value=String(value);o.disabled=disabled;return o;}
function getTexture(item,index){
  if(item.demo)return item.data.image;
  const key=item.id+":"+index;if(imageCache?.key===key)return imageCache.value;
  let img=decodeTexture(item.data,index);if(img.compressed)img=decodeBC7(img);
  imageCache={key,value:img};return img;
}
function ensureViewport(){
  if(!viewport){viewport=new ModelViewport($("model-canvas"));viewport.grid=true;viewport.wire=false;}
  return viewport;
}
function surfaceEntryOptions(){
  const sel=$("surface-entry"),item=library.find(x=>x.id===surface&&x.kind==="texture");
  sel.replaceChildren();
  $("surface-entry-label").hidden=!item;
  if(!item){surfaceIndex=-1;return;}
  const textures=item.data.textures;
  if(!textures[surfaceIndex]?.supported)surfaceIndex=textures.findIndex(t=>t.supported);
  textures.forEach((t,i)=>sel.append(option(i,"Texture "+i+" · "+t.width+" × "+t.height+" · "+t.formatName,!t.supported)));
  sel.value=String(surfaceIndex);
}
function surfaceOptions(){
  const sel=$("surface");sel.replaceChildren(option("","None"));
  for(const t of library.filter(x=>x.kind==="texture")){
    if(t.data.textures.some(x=>x.supported))sel.append(option(t.id,t.name));
  }
  if(![...sel.options].some(o=>o.value===surface)){surface="";surfaceIndex=-1;}
  sel.value=surface;surfaceEntryOptions();
}
function applySurface(){
  if(!viewport)return;
  if(!surface){viewport.setTexture(null);return;}
  const item=library.find(x=>x.id===surface&&x.kind==="texture");
  if(!item?.data.textures[surfaceIndex]?.supported){viewport.setTexture(null);return;}
  try{viewport.setTexture(getTexture(item,surfaceIndex));}
  catch(e){viewport.setTexture(null);notice(e.message);}
}
function showModel(item){
  const model=item.data,meshes=model.submeshes;
  $("viewport").classList.toggle("demo-preview",!!item.demo);
  $("label-model").hidden=!!item.demo;
  $("label-model").disabled=!item.sha256;
  $("label-model").title=item.sha256?"":"SHA-256 requires a secure browser context.";
  $("kind-label").textContent="Model";$("view-badge").replaceChildren(node("span",undefined,"view-dot"),document.createTextNode(" 3D VIEW"));
  $("model-canvas").hidden=false;$("texture-wrap").hidden=true;$("model-controls").hidden=false;$("texture-controls").hidden=true;
  $("grid-button").hidden=false;$("fit").hidden=false;
  $("view-hint").replaceChildren();
  for(const [label,cls] of [["Drag to orbit",""],["Scroll to zoom","desktop-hint"],
      ["Shift + drag to pan","desktop-hint"],["Pinch to zoom · Two fingers to pan","touch-hint"],
      ["Pinch or scroll to zoom · Two fingers or Shift-drag to pan","compact-hint"]]){
    const s=node("span",undefined,cls);if(label==="Drag to orbit")s.append(icon("orbit"));
    s.append(document.createTextNode(label));$("view-hint").append(s);
  }
  if(item.demo)$("view-hint").append(node("span","F to reset","desktop-hint"));
  const vert=meshes.reduce((n,m)=>n+m.positions.length/3,0),tri=meshes.reduce((n,m)=>n+m.indices.length/3,0);
  details([["Format","G1M model"],["Version",model.version],["Source",item.demo?"Synthetic":"Local file"],["Size",item.size===undefined?"Procedural":size(item.size)]]);
  metrics([["Submeshes",fmt(meshes.length)],["Vertices",fmt(vert)],["Triangles",fmt(tri)]]);
  const select=$("submesh");select.replaceChildren(option(-1,"All submeshes"));
  for(const m of meshes)select.append(option(m.index,"Submesh "+m.index));
  select.value="-1";$("wire").checked=false;surfaceOptions();
  try{
    const vp=ensureViewport();vp.wire=false;vp.grid=true;$("grid-button").setAttribute("aria-pressed","true");
    const hasSkin=!item.demo && !!model.skeleton && meshes.some(m=>m.skin?.joints && m.skin?.weights);
    vp.setSkeleton(hasSkin?model.skeleton:null,hasSkin?model.palettes:null);
    vp.setModel(meshes,{demo:!!item.demo});vp.setTexture(null);applySurface();vp.request();
  }catch(e){viewError(e.message);}
  if(model.warnings?.length)notice(model.warnings.slice(0,3).join(" ") +(model.warnings.length>3?" Additional submeshes were skipped.":""));
  if(!item.demo){
    const matches=matchCatalog(catalogEntries(),item.sha256);
    const labels=matches.length?" Catalog match: "+matches.map(e=>e.name+" ("+(e.status==="personal"?"personal label":"unverified reference")+")").join("; ")+".":"";
    notice((model.warnings?.length?model.warnings.slice(0,2).join(" ")+" ":"")+(meshes.some(m=>m.skin?.joints && m.skin?.weights) && model.skeleton ? "Bind-pose skinning preview. " : "Static raw geometry preview. ")+"Animation, cloth and automatic materials are not applied."+labels);
  }
}
function drawTexture(item,index){
  const canvas=$("texture-canvas"),image=getTexture(item,index);
  canvas.width=image.width;canvas.height=image.height;
  const ctx=canvas.getContext("2d");ctx.putImageData(new ImageData(image.rgba,image.width,image.height),0,0);
  const zoom=$("texture-zoom").value;canvas.style.width=zoom==="fit"?"":(image.width*Number(zoom))+"px";
  canvas.style.height=zoom==="fit"?"":(image.height*Number(zoom))+"px";
  $("texture-wrap").classList.toggle("native",zoom!=="fit");
  $("png-export").disabled=false;
  const t=item.data.textures[index];
  details([["Format",t.formatName],["Container","G1T"],["Version",item.data.version],["Source",item.demo?"Synthetic":"Local file"]]);
  metrics([["Dimensions",t.width+" × "+t.height],["Entries",fmt(item.data.textures.length)],["Mip levels",fmt(t.mips||1)]]);
}
function showTexture(item){
  $("viewport").classList.remove("demo-preview");
  const ts=item.data.textures;
  $("kind-label").textContent="Texture";$("view-badge").replaceChildren(node("span",undefined,"view-dot"),document.createTextNode(" TEXTURE"));
  $("model-canvas").hidden=true;$("texture-wrap").hidden=false;$("model-controls").hidden=true;$("texture-controls").hidden=false;
  $("grid-button").hidden=true;$("fit").hidden=true;$("view-hint").replaceChildren(node("span","Local texture preview"));
  const sel=$("texture-entry");sel.replaceChildren();
  ts.forEach((t,i)=>sel.append(option(i,"Texture "+i+" · "+t.width+" × "+t.height+" · "+t.formatName,!t.supported)));
  if(!ts[textureIndex]?.supported)textureIndex=ts.findIndex(t=>t.supported);
  sel.value=String(textureIndex);$("texture-zoom").value="fit";$("png-export").disabled=true;
  if(textureIndex<0){viewError("No supported planar textures in this file.");return;}
  try{drawTexture(item,textureIndex);}catch(e){viewError(e.message);}
}
function show(){
  const item=selected();if(!item)return;
  notice("");viewError("");list();
  $("asset-title").textContent=item.name;
  $("asset-subtitle").textContent=(item.demo?"Synthetic demonstration":"Local file")+" · "+(item.kind==="model"?"Static 3D geometry":"Texture preview");
  if(item.kind==="model")showModel(item);else showTexture(item);
}
async function openFiles(files,folderKey=null){
  if(loading){notice("Wait for the current selection to finish, or clear the session.");return;}
  const generation=++loadGeneration,errors=[];let opened=false;loading=true;list();
  try {
  for(const file of files){
    if(generation!==loadGeneration)return;
    const ext=file.name.toLowerCase().split(".").pop();
    if(!["g1m","g1t"].includes(ext)){errors.push(file.name+": unsupported file type.");continue;}
    if(file.size>MAX_FILE){errors.push(file.name+": exceeds the 256 MiB limit.");continue;}
    const local=library.filter(x=>!x.demo);
    if(local.length>=MAX_FILES){errors.push("Session limit of 32 files reached.");break;}
    const used=local.reduce((n,x)=>n+x.cost,0);
    if(used+file.size>MAX_SESSION){errors.push(file.name+": exceeds the session memory budget.");continue;}
    try{
      const bytes=await file.arrayBuffer();
      if(generation!==loadGeneration)return;
      const data=ext==="g1m"?parseG1M(bytes):parseG1T(bytes);
      const sha256=await hashAssetBytes(ext,bytes);
      if(generation!==loadGeneration)return;
      const cost=file.size+(data.submeshes||[]).reduce((n,m)=>n+m.positions.byteLength+m.normals.byteLength+m.uvs.byteLength+m.indices.byteLength,0);
      if(used+cost>MAX_SESSION){errors.push(file.name+": exceeds the session memory budget.");continue;}
      const item={id:"file-"+nextId++,name:file.name,size:file.size,cost,kind:data.kind,data,sha256,fileId:fileIdFromName(file.name),folderKey};
      library.push(item);current=item.id;textureIndex=0;surface="";opened=true;
    }catch(e){errors.push(file.name+": "+e.message);}
  }
  if(generation===loadGeneration){
    const target=requestedCatalogHash;requestedCatalogHash=null;
    const match=target&&library.find(x=>!x.demo&&x.sha256===target);
    if(match){current=match.id;textureIndex=0;surface="";}
    if(opened||match)revealCurrent();
    if(opened&&libraryTab!=="files")setLibraryTab("files");else if(libraryTab==="files")show();
    if(opened||match)focusPreview();
    if(target&&!match){
      const message="No selected file matched the catalog SHA-256.";
      if(inventory&&libraryTab==="catalog"&&assetSelection)$("asset-message").textContent=message;
      else if(libraryTab==="catalog")$("catalog-message").textContent=message;else notice(message);
    }
    if(errors.length)notice(errors.slice(0,4).join(" ") +(errors.length>4?" More files were skipped.":""));
  }
  } finally {if(generation===loadGeneration){loading=false;list();}}
}
function saveBlob(blob,name){
  const url=URL.createObjectURL(blob),a=node("a");a.href=url;a.download=name;document.body.append(a);a.click();a.remove();
  setTimeout(()=>URL.revokeObjectURL(url),30000);
}
function exportOBJ(){
  const item=selected();if(item?.kind!=="model")return;
  const meshes=item.data.submeshes.filter(m=>!viewport||viewport.selected<0||m.index===viewport.selected);
  const count=meshes.reduce((n,m)=>n+m.positions.length/3,0);
  const triangles=meshes.reduce((n,m)=>n+m.indices.length/3,0);
  if(count>500000||triangles>500000){notice("OBJ export is limited to 500,000 vertices and triangles per download.");return;}
  saveBlob(new Blob([serializeOBJ(meshes)],{type:"text/plain"}),item.name.replace(/\.[^.]+$/,"")+".obj");
}
$("open").addEventListener("click",()=>{requestedCatalogHash=null;$("file-input").click();});
function standardFolderPicker(){
  $("folder-input").value="";$("folder-input").click();
}
async function connectFolderHandle(handle,attempt){
  folder.status="Reading the selected folder locally…";folderStatus();
  try{
    const result=await collectFolderFiles(handle,{shouldContinue:()=>attempt===connectAttempt});
    if(attempt!==connectAttempt)return;
    await chooseFolder(result.files,{name:result.name,paths:result.paths,handle});
  }catch(error){
    if(attempt!==connectAttempt)return;
    folder.status="Could not read the folder: "+error.message+" Try the standard folder picker.";
    folderStatus();
  }
}
async function pickFolder(){
  if(libraryTab!=="folder")setLibraryTab("folder");
  const attempt=++connectAttempt;
  if(typeof window.showDirectoryPicker!=="function"){standardFolderPicker();return;}
  try{
    const handle=await window.showDirectoryPicker({mode:"read",id:"eigetsu-game"});
    if(attempt===connectAttempt)await connectFolderHandle(handle,attempt);
  }catch(error){
    if(attempt!==connectAttempt||error.name==="AbortError")return;
    folder.status="The browser could not open its directory picker. Use the standard folder picker.";
    folderStatus();
    standardFolderPicker();
  }
}
async function reconnectFolder(){
  if(!savedRecord)return;
  const handle=savedRecord.handle;
  if(!handle){await pickFolder();return;}
  const attempt=++connectAttempt;
  const permission=await folderPermission(handle,true);
  if(attempt!==connectAttempt)return;
  if(permission==="granted")await connectFolderHandle(handle,attempt);
  else{
    folder.status="Folder access was not granted. Choose the folder again to reconnect.";
    folderStatus();
  }
}
async function restoreRememberedFolder(){
  const revision=persistenceRevision,attempt=connectAttempt;
  try{
    const initialRevision=await initialFolderState,record=initialRecord;
    initialRecord=null;
    if(revision!==persistenceRevision||attempt!==connectAttempt||!record||initialRevision!==storageVersion)return;
    savedRecord=record;rememberEnabled=true;
    storageMessage=record.handle?"Saved folder found. Access may need confirmation.":
      "Saved index found. Select the folder again to open assets.";
    restoreCachedFolder(record);
    if(record.handle&&await folderPermission(record.handle)==="granted"&&
        revision===persistenceRevision&&attempt===connectAttempt){
      await connectFolderHandle(record.handle,++connectAttempt);
    }
  }catch{ /* Storage is optional and may be disabled. */ }
  folderStatus();
}
$("open-folder").addEventListener("click",()=>void pickFolder());
$("folder-choose").addEventListener("click",()=>void pickFolder());
$("folder-standard").addEventListener("click",()=>{++connectAttempt;standardFolderPicker();});
$("folder-reconnect").addEventListener("click",()=>void reconnectFolder());
$("folder-forget").addEventListener("click",()=>{++connectAttempt;void forgetFolder();});
$("folder-remember").addEventListener("change",()=>{
  ++persistenceRevision;rememberEnabled=$("folder-remember").checked;
  if(!rememberEnabled){++connectAttempt;void forgetFolder();return;}
  storageMessage=folder.connected&&!folder.finished?"The index will be saved when indexing finishes.":
    "The index will be saved after a folder is indexed.";
  if(savedRecord)storageMessage+=" The saved folder is "+savedRecord.snapshot.name+".";
  folderStatus();void saveCurrentFolder();
});
$("folder-tab").addEventListener("click",()=>{if(libraryTab!=="folder")setLibraryTab("folder");});
$("folder-input").addEventListener("change",async e=>{const files=[...e.target.files];e.target.value="";await chooseFolder(files);});
$("folder-cancel").addEventListener("click",()=>{
  stopFolderWorker();folder.indexing=false;folder.status="Indexing canceled. The partial list contains "+fmt(folder.entries.length)+" assets.";
  pendingFolderMessage(folder.name,"Indexing was canceled.");folderStatus();listFolder();
});
$("folder-clear").addEventListener("click",()=>{
  ++connectAttempt;++persistenceRevision;resetFolder();folderQuery="";$("search").value="";
  if(savedRecord)restoreCachedFolder(savedRecord);
  listFolder();
});
$("folder-more").addEventListener("click",()=>{
  if(libraryTab==="catalog"&&inventory){catalogLimit+=CATALOG_PAGE_SIZE;listInventory();}
  else{folderLimit+=100;listFolder();}
});
function syncInventoryControls(){
  const loaded=!!inventory;
  $("catalog-clear").hidden=!loaded;
  $("catalog-load").textContent=loaded?"Load another catalog":"Load catalog";
  $("catalog-filters").hidden=!(libraryTab==="catalog"&&loaded);
  for(const id of ["filter-ext","filter-identity","filter-duplicates"])$(id).disabled=!loaded;
}
function resetCatalogFilters(){
  catalogFilters.ext="";catalogFilters.identity="";catalogFilters.duplicatesOnly=false;
  $("filter-ext").value="";$("filter-identity").value="";$("filter-duplicates").checked=false;
}
function refreshInventoryModel(){
  if(inventory)inventory.model=buildCatalogModel({entries:inventory.entries,meta:inventory.meta,references:referenceEntries,personal,identities:inventory.identities});
}
async function loadCatalogFile(file){
  const status=$("catalog-import-status");
  const fail=message=>{status.dataset.status="error";status.textContent=message+(inventory?" The previous catalog is still loaded.":"");};
  if(file.size>MAX_CATALOG_BYTES){fail("Could not load "+file.name+": the file exceeds the 256 MiB limit.");return;}
  let text;
  try{text=await file.text();}catch(error){fail("Could not read "+file.name+": "+error.message);return;}
  try{
    const parsed=parseCatalog(text);
    inventory={meta:parsed.meta,entries:parsed.entries,identities:parsed.identities,errors:parsed.errors};
    refreshInventoryModel();
    assetSelection=null;catalogLimit=CATALOG_PAGE_SIZE;resetCatalogFilters();
    const model=inventory.model;
    $("filter-ext").replaceChildren(option("","All extensions"),...model.extensionList.map(x=>option(x.ext,x.ext+" ("+fmt(x.count)+")")));
    const stats=model.stats;
    status.dataset.status="ok";
    status.textContent="Loaded "+file.name+": "+fmt(stats.entries)+" entries · "+fmt(stats.extensions)+" extensions · "+fmt(stats.archives)+" archives · "+fmt(stats.duplicateGroups)+" duplicate groups"+(stats.identities?" · "+fmt(stats.identities)+" identities":"")+(inventory.errors?" · "+fmt(inventory.errors)+" malformed lines skipped":"")+".";
    syncInventoryControls();
    if(libraryTab==="catalog")list();else setLibraryTab("catalog");
  }catch(error){fail("Could not load "+file.name+": "+error.message);}
}
$("catalog-load").addEventListener("click",()=>{$("catalog-input").value="";$("catalog-input").click();});
$("catalog-input").addEventListener("change",async e=>{const file=e.target.files[0];e.target.value="";if(file)await loadCatalogFile(file);});
$("catalog-clear").addEventListener("click",()=>{
  inventory=null;assetSelection=null;catalogLimit=CATALOG_PAGE_SIZE;resetCatalogFilters();
  $("filter-ext").replaceChildren(option("","All extensions"));
  $("catalog-import-status").dataset.status="";
  $("catalog-import-status").textContent="No catalog loaded. Import a local eigetsu-catalog/1 or eigetsu-catalog/2 JSONL file to browse the full inventory.";
  syncInventoryControls();
  if(libraryTab==="catalog")list();
});
for(const id of ["filter-ext","filter-identity"])$(id).addEventListener("change",()=>{
  if(id==="filter-ext")catalogFilters.ext=$("filter-ext").value;else catalogFilters.identity=$("filter-identity").value;
  catalogLimit=CATALOG_PAGE_SIZE;listInventory();
});
$("filter-duplicates").addEventListener("change",()=>{
  catalogFilters.duplicatesOnly=$("filter-duplicates").checked;catalogLimit=CATALOG_PAGE_SIZE;listInventory();
});
$("asset-folder").addEventListener("click",()=>{
  if(!assetSelection)return;
  folderQuery=assetSelection.fileId;setLibraryTab("folder");folderLimit=100;listFolder();
  if(!folder.name)pickFolder();
});
$("asset-open").addEventListener("click",()=>{
  if(!assetSelection)return;
  const item=library.find(x=>!x.demo&&x.sha256===assetSelection.sha256);
  if(item){current=item.id;textureIndex=0;surface="";setLibraryTab("files");return;}
  requestedCatalogHash=assetSelection.sha256;
  $("file-input").value="";$("file-input").click();
});
$("catalog-folder").addEventListener("click",()=>{
  const entry=catalogEntries().find(e=>e.id===catalogSelection);if(!entry)return;
  folderQuery=entry.fileId||entry.name;typeFilters.folder="model";folderLimit=100;setLibraryTab("folder");
  if(!folder.name)void pickFolder();
});
$("try-sample").addEventListener("click",()=>{
  current=library.find(item=>item.id==="demo-model").id;
  textureIndex=0;surface="";surfaceIndex=-1;
  revealCurrent();setLibraryTab("files");
  $("asset-title").focus();
});
$("files-tab").addEventListener("click",()=>{if(libraryTab!=="files")setLibraryTab("files");});
$("catalog-tab").addEventListener("click",()=>{if(libraryTab!=="catalog")setLibraryTab("catalog");});
$("catalog-open").addEventListener("click",()=>{
  const entry=catalogEntries().find(e=>e.id===catalogSelection);if(!entry)return;
  const item=library.find(x=>!x.demo&&x.kind==="model"&&x.sha256===entry.sha256);
  if(item){current=item.id;textureIndex=0;surface="";revealCurrent();setLibraryTab("files");focusPreview();return;}
  requestedCatalogHash=entry.sha256;
  $("file-input").value="";$("file-input").click();
});
$("label-model").addEventListener("click",()=>{
  const item=selected();if(!item||item.demo||item.kind!=="model"||!item.sha256)return;
  const prior=personal.find(e=>e.sha256===item.sha256);
  $("label-name").value=prior?.name??"";
  $("label-aliases").value=prior?.aliases.join(", ")??"";
  $("label-variant").value=prior?.variant??"";
  $("label-evidence").value=prior?.evidence??"";
  $("label-dialog").showModal();
});
$("label-close").addEventListener("click",()=>$("label-dialog").close());
$("label-form").addEventListener("submit",e=>{
  e.preventDefault();const item=selected();if(!item||item.demo||!item.sha256)return;
  let label;
  try{label=makePersonalLabel({name:$("label-name").value,aliases:$("label-aliases").value,
    variant:$("label-variant").value,evidence:$("label-evidence").value,sha256:item.sha256,fileId:item.fileId});}
  catch(err){$("label-evidence").setCustomValidity(err.message);$("label-evidence").reportValidity();return;}
  personal=personal.filter(x=>x.sha256!==label.sha256);personal.push(label);
  const saved=savePersonal();$("label-dialog").close();
  catalogSelection=label.id;refreshInventoryModel();
  if(inventory&&!assetSelection)assetSelection=inventory.entries.find(a=>a.sha256===label.sha256)??null;
  setLibraryTab("catalog");
  if(!saved)$("catalog-message").textContent="Browser storage is unavailable. This label will last for this session only.";
});
$("label-form").addEventListener("input",()=>$("label-evidence").setCustomValidity(""));
$("catalog-remove").addEventListener("click",()=>{
  const entry=personal.find(x=>x.id===catalogSelection);if(!entry||!confirm("Remove this personal label from this browser?"))return;
  personal=personal.filter(x=>x.id!==entry.id);const saved=savePersonal();catalogSelection=null;refreshInventoryModel();listCatalog();
  if(!saved)$("catalog-message").textContent="Browser storage is unavailable. The saved label may return after reload.";
});
$("file-input").addEventListener("change",async e=>{const files=[...e.target.files];e.target.value="";await openFiles(files);});
$("file-input").addEventListener("cancel",()=>{requestedCatalogHash=null;});
$("type-filter").addEventListener("change",()=>{
  if(libraryTab==="catalog")return;
  typeFilters[libraryTab]=$("type-filter").value;
  if(libraryTab==="folder")folderLimit=100;
  list();
});
$("search").addEventListener("input",()=>{
  if(libraryTab==="folder"){folderQuery=$("search").value;folderLimit=100;}
  else if(libraryTab==="catalog")catalogLimit=CATALOG_PAGE_SIZE;
  list();
});
$("clear").addEventListener("click",()=>{
  loadGeneration++;loading=false;
  for(let i=library.length-1;i>=0;i--)if(!library[i].demo)library.splice(i,1);
  current=library[0].id;surface="";textureIndex=0;imageCache=null;show();
});
$("submesh").addEventListener("change",()=>{viewport?.selectSubmesh(Number($("submesh").value));});
$("wire").addEventListener("change",()=>{if(viewport){viewport.wire=$("wire").checked;viewport.request();}});
$("surface").addEventListener("change",()=>{
  surface=$("surface").value;surfaceIndex=-1;surfaceEntryOptions();applySurface();
});
$("surface-entry").addEventListener("change",()=>{
  const item=library.find(x=>x.id===surface&&x.kind==="texture"),index=Number($("surface-entry").value);
  if(!item?.data.textures[index]?.supported){$("surface-entry").value=String(surfaceIndex);return;}
  surfaceIndex=index;applySurface();
});
$("grid-button").addEventListener("click",()=>{if(viewport){viewport.grid=!viewport.grid;$("grid-button").setAttribute("aria-pressed",String(viewport.grid));viewport.request();}});
$("fit").addEventListener("click",()=>viewport?.reset());
$("texture-entry").addEventListener("change",()=>{textureIndex=Number($("texture-entry").value);viewError("");try{drawTexture(selected(),textureIndex);}catch(e){viewError(e.message);$("png-export").disabled=true;}});
$("texture-zoom").addEventListener("change",()=>{try{drawTexture(selected(),textureIndex);}catch(e){viewError(e.message);}});
$("png-export").addEventListener("click",()=>{
  const item=selected();if(item?.kind!=="texture")return;
  const name=item.name.replace(/\.[^.]+$/,"")+"_"+textureIndex+".png";
  $("texture-canvas").toBlob(b=>{if(b)saveBlob(b,name);},"image/png");
});
$("obj-export").addEventListener("click",exportOBJ);
const dialog=$("help-dialog");$("help").addEventListener("click",()=>dialog.showModal());
for(const id of ["close-help","done-help"])$(id).addEventListener("click",()=>dialog.close());
let dragDepth=0;
window.addEventListener("dragenter",e=>{e.preventDefault();if(e.dataTransfer?.types.includes("Files")){$("drop-overlay").hidden=false;dragDepth++;}});
window.addEventListener("dragover",e=>e.preventDefault());
window.addEventListener("dragleave",e=>{e.preventDefault();if(--dragDepth<=0){dragDepth=0;$("drop-overlay").hidden=true;}});
window.addEventListener("drop",async e=>{
  e.preventDefault();dragDepth=0;$("drop-overlay").hidden=true;
  const items=[...(e.dataTransfer?.items||[])];
  if(items.some(x=>x.webkitGetAsEntry?.()?.isDirectory)){
    if(libraryTab!=="files")setLibraryTab("files");
    notice("Use Open game folder to select a folder. You can also drop individual G1M or G1T files.");return;
  }
  await openFiles([...(e.dataTransfer?.files||[])]);
});
setLibraryTab("folder");
folderStatus();
void initialFolderState.then(()=>folderStatus());
void restoreRememberedFolder();
