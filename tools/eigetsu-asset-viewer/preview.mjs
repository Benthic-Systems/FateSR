// SPDX-License-Identifier: GPL-3.0-only
import {createServer,get} from "node:http";
import {readFile} from "node:fs/promises";
import {fileURLToPath} from "node:url";
import path from "node:path";

const dist=path.join(path.dirname(fileURLToPath(import.meta.url)),"dist");
const types=new Map([["index.html","text/html; charset=utf-8"],["style.css","text/css; charset=utf-8"],
  ...["app.js","formats.js","g2a.js","renderer.js","demo.js","obj.js","catalog.js","fdata.js","fdata-worker.js","folder-store.js"].map(n=>[n,"text/javascript; charset=utf-8"]),
  ...["FData-GPL-3.0.txt","third-party-notices.txt","LICENSE.txt"].map(n=>[n,"text/plain; charset=utf-8"]),
  ["eigetsu-source.zip","application/zip"],
  ...["CormorantGaramond-Regular.ttf","CormorantGaramond-Bold.ttf","Inter-Regular.ttf","Inter-Bold.ttf"].map(n=>["fonts/"+n,"font/ttf"]),
  ...["OFL-Cormorant-Garamond.txt","OFL-Inter.txt"].map(n=>["fonts/"+n,"text/plain; charset=utf-8"])]);
const server=createServer(async(req,res)=>{
  const name=new URL(req.url,"http://127.0.0.1").pathname.slice(1)||"index.html";
  if(req.method!=="GET"||!types.has(name)){res.writeHead(404).end();return;}
  try{const data=await readFile(path.join(dist,name));res.writeHead(200,{"Content-Type":types.get(name),"Cache-Control":"no-store"}).end(data);}
  catch{res.writeHead(404).end();}
});
server.listen(4173,"127.0.0.1",()=>{
  get("http://127.0.0.1:4173/",res=>{
    res.resume();res.on("end",()=>console.log("EIGETSU preview HTTP "+res.statusCode+" at http://127.0.0.1:4173"));
  }).on("error",e=>console.error("Preview readiness failed:",e.message));
});
