// SPDX-License-Identifier: GPL-3.0-only
import {mkdir, readdir, lstat, copyFile, readFile, writeFile} from "node:fs/promises";
import {fileURLToPath} from "node:url";
import path from "node:path";
import {makeSourceZip} from "./source-archive.mjs";

const root=path.dirname(fileURLToPath(import.meta.url)), dist=path.join(root,"dist");
const files=["index.html","style.css","app.js","formats.js","renderer.js","skeleton.js","demo.js","obj.js","catalog.js","fdata.js","fdata-worker.js","folder-store.js","library-query.js","FData-GPL-3.0.txt","third-party-notices.txt"];
const tests=["catalog.test.mjs","catalog-focus.browser.mjs","demo-discovery.test.mjs","fdata-worker.test.mjs","fdata.test.mjs","folder-store.test.mjs","library-query.test.mjs","fixtures.mjs","formats.test.mjs","obj.test.mjs","privacy.test.mjs","renderer.test.mjs","source-archive.test.mjs","website.integration.mjs"];
const fonts=["CormorantGaramond-Regular.ttf","CormorantGaramond-Bold.ttf","Inter-Regular.ttf","Inter-Bold.ttf","OFL-Cormorant-Garamond.txt","OFL-Inter.txt"];
const outputs=[...files,"LICENSE.txt","eigetsu-source.zip"];

async function safeFile(file){
  const st=await lstat(file);
  if(!st.isFile()||st.isSymbolicLink())throw new Error("Unsafe file: "+file);
  return file;
}
async function safeDirectory(dir){
  const st=await lstat(dir);
  if(!st.isDirectory()||st.isSymbolicLink())throw new Error("Unsafe directory: "+dir);
  return dir;
}
async function checkOutput(dir,name){
  const file=path.join(dir,name);
  try{await safeFile(file);}catch(e){if(e.code!=="ENOENT")throw e;}
  return file;
}

// A source ZIP contains fonts/ for standalone builds. The repository shares
// its landing-page fonts with the viewer.
let fontRoot=path.join(root,"fonts");
try{await safeDirectory(fontRoot);}
catch(e){
  if(e.code!=="ENOENT")throw e;
  fontRoot=path.resolve(root,"../../website/fonts");
  await safeDirectory(fontRoot);
}
await mkdir(dist,{recursive:true});
await safeDirectory(dist);
for(const entry of await readdir(dist,{withFileTypes:true})){
  if(entry.name==="fonts"&&entry.isDirectory())continue;
  if(!entry.isFile()||!outputs.includes(entry.name))throw new Error("Unexpected deploy file: "+entry.name);
}
const distFonts=path.join(dist,"fonts");
await mkdir(distFonts,{recursive:true});
await safeDirectory(distFonts);
for(const entry of await readdir(distFonts,{withFileTypes:true})){
  if(!entry.isFile()||!fonts.includes(entry.name))throw new Error("Unexpected font file: "+entry.name);
}
for(const name of outputs)await checkOutput(dist,name);
for(const name of fonts)await checkOutput(distFonts,name);

const sourceFiles=["LICENSE","README.md","package.json","build.mjs","preview.mjs","source-archive.mjs","tools/build-catalog.mjs",
  ...files.map(n=>"src/"+n),...tests.map(n=>"tests/"+n)];
const archiveEntries=[];
for(const name of sourceFiles)archiveEntries.push([name,await readFile(await safeFile(path.join(root,name)))]);
for(const name of fonts){
  const file=await safeFile(path.join(fontRoot,name));
  archiveEntries.push(["fonts/"+name,await readFile(file)]);
  await copyFile(file,path.join(distFonts,name));
}

// The website shares ../fonts; a standalone dist keeps its fonts alongside it.
for(const name of files){
  const input=await safeFile(path.join(root,"src",name)),output=path.join(dist,name);
  if(name==="style.css"||name==="index.html"){
    const content=(await readFile(input,"utf8")).replaceAll("../fonts/","./fonts/");
    await writeFile(output,content);
  }else await copyFile(input,output);
}
await copyFile(await safeFile(path.join(root,"LICENSE")),path.join(dist,"LICENSE.txt"));
await writeFile(path.join(dist,"eigetsu-source.zip"),makeSourceZip(archiveEntries));
console.log("Built "+outputs.length+" static files and "+fonts.length+" font files in dist.");

if(process.argv.includes("--website")){
  const website=path.resolve(root,"../../website"),target=path.join(website,"viewer");
  await safeDirectory(website);
  await safeFile(path.join(website,"index.html"));
  await mkdir(target,{recursive:true});
  await safeDirectory(target);
  for(const entry of await readdir(target,{withFileTypes:true})){
    if(!entry.isFile()||!outputs.includes(entry.name))throw new Error("Unexpected website file: "+entry.name);
  }
  for(const name of outputs){
    const dest=await checkOutput(target,name);
    const input=name==="style.css"||name==="index.html" ? path.join(root,"src",name) : path.join(dist,name);
    await copyFile(await safeFile(input),dest);
  }
  console.log("Copied "+outputs.length+" files to website/viewer.");
}
