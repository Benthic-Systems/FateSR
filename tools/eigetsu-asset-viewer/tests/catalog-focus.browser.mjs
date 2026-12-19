// SPDX-License-Identifier: GPL-3.0-only
// Runs against an isolated headless Chromium profile with no external packages.
import test from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {createServer} from "node:http";
import {access, mkdtemp, readFile, realpath, rm} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {setTimeout as delay} from "node:timers/promises";
import {g1m,g1t,g1tCollection} from "./fixtures.mjs";

const assets = new Map([
  ["index.html", "text/html; charset=utf-8"], ["style.css", "text/css; charset=utf-8"],
  ...["app.js", "formats.js", "renderer.js", "skeleton.js", "demo.js", "obj.js", "catalog.js",
    "fdata.js", "fdata-worker.js", "folder-store.js", "library-query.js"].map(name => [name, "text/javascript; charset=utf-8"]),
  ...["CormorantGaramond-Regular.ttf", "CormorantGaramond-Bold.ttf", "Inter-Regular.ttf", "Inter-Bold.ttf"]
    .map(name => ["fonts/" + name, "font/ttf"])
]);

async function findChromium() {
  if (process.env.CHROMIUM_PATH) {
    await access(process.env.CHROMIUM_PATH);
    return process.env.CHROMIUM_PATH;
  }
  const roots = [process.env["ProgramFiles(x86)"], process.env.ProgramFiles, process.env.LOCALAPPDATA].filter(Boolean);
  const candidates = roots.flatMap(root => [
    path.join(root, "Microsoft", "Edge", "Application", "msedge.exe"),
    path.join(root, "Google", "Chrome", "Application", "chrome.exe"),
    path.join(root, "BraveSoftware", "Brave-Browser", "Application", "brave.exe")
  ]);
  candidates.push("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge");
  for (const dir of (process.env.PATH || "").split(path.delimiter).filter(Boolean)) {
    for (const name of ["chromium", "chromium-browser", "google-chrome", "google-chrome-stable", "microsoft-edge"]) {
      candidates.push(path.join(dir, name));
    }
  }
  for (const candidate of candidates) {
    try { await access(candidate); return candidate; } catch {}
  }
  throw new Error("Install Edge, Chrome or Chromium, or set CHROMIUM_PATH to its executable.");
}

async function waitFor(check, label, timeout = 15000) {
  const end = Date.now() + timeout;
  do {
    const value = await check();
    if (value) return value;
    await delay(50);
  } while (Date.now() < end);
  throw new Error("Timed out waiting for " + label + ".");
}

async function connectCDP(url) {
  const socket = new WebSocket(url);
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, {once:true});
    socket.addEventListener("error", () => reject(new Error("Cannot connect to Chromium.")), {once:true});
  });
  let id = 0;
  const pending = new Map();
  socket.addEventListener("message", event => {
    const message = JSON.parse(event.data);
    const item = pending.get(message.id);
    if (!item) return;
    pending.delete(message.id);
    clearTimeout(item.timer);
    if (message.error) item.reject(new Error(message.error.message));
    else item.resolve(message.result);
  });
  socket.addEventListener("close", () => {
    for (const item of pending.values()) {
      clearTimeout(item.timer);
      item.reject(new Error("Chromium disconnected."));
    }
    pending.clear();
  });
  return {
    call(method, params = {}, sessionId) {
      return new Promise((resolve, reject) => {
        const requestId = ++id;
        const timer = setTimeout(() => {
          pending.delete(requestId);
          reject(new Error("CDP timeout: " + method));
        }, 10000);
        pending.set(requestId, {resolve, reject, timer});
        socket.send(JSON.stringify({id:requestId, method, params, ...(sessionId ? {sessionId} : {})}));
      });
    },
    close() { socket.close(); }
  };
}

test("Catalog accepts pointer and keyboard input across viewport sizes", {timeout:60000}, async t => {
  const executable = await findChromium();
  const profile = await mkdtemp(path.join(os.tmpdir(), "eigetsu-browser-test-"));
  const server = createServer(async (req, res) => {
    const pathname = new URL(req.url, "http://127.0.0.1").pathname;
    const name = (pathname.startsWith("/viewer/") ? pathname.slice(8) : pathname.slice(1)) || "index.html";
    if (req.method !== "GET" || !assets.has(name)) { res.writeHead(404).end(); return; }
    try {
      let bytes;
      if (name.startsWith("fonts/")) {
        try { bytes = await readFile(new URL("../" + name, import.meta.url)); }
        catch (e) {
          if (e.code !== "ENOENT") throw e;
          bytes = await readFile(new URL("../../../website/" + name, import.meta.url));
        }
      } else bytes = await readFile(new URL("../src/" + name, import.meta.url));
      res.writeHead(200, {"Content-Type":assets.get(name), "Cache-Control":"no-store"}).end(bytes);
    } catch { res.writeHead(500).end(); }
  });
  let browser, cdp, exited, spawnError, stderr = "";
  t.after(async () => {
    if (cdp) {
      try { await cdp.call("Browser.close"); } catch {}
      cdp.close();
    }
    if (browser && browser.exitCode === null && browser.signalCode === null) browser.kill();
    if (exited) await Promise.race([exited, delay(3000, undefined, {ref:false})]);
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    const actual = await realpath(profile);
    const parent = await realpath(os.tmpdir());
    if (path.dirname(actual) !== parent || !path.basename(actual).startsWith("eigetsu-browser-test-")) {
      throw new Error("Refusing to remove an unexpected browser profile path.");
    }
    await rm(actual, {recursive:true, force:true, maxRetries:6, retryDelay:200});
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  browser = spawn(executable, [
    "--headless=new", "--no-first-run", "--no-default-browser-check", "--disable-extensions",
    "--disable-background-networking", "--disable-component-update", "--disable-default-apps",
    "--remote-debugging-address=127.0.0.1", "--remote-debugging-port=0",
    "--user-data-dir=" + profile, "about:blank"
  ], {stdio:["ignore", "ignore", "pipe"], windowsHide:true});
  browser.stderr.on("data", chunk => { stderr = (stderr + chunk.toString()).slice(-2000); });
  browser.on("error", error => { spawnError = error; });
  exited = new Promise(resolve => { browser.once("exit", resolve); browser.once("error", resolve); });
  const endpoint = await waitFor(async () => {
    if (spawnError) throw spawnError;
    // Windows launchers can exit successfully before the browser writes its
    // debugging port. Keep waiting for DevToolsActivePort in that case.
    if ((browser.exitCode !== null && browser.exitCode !== 0) || browser.signalCode !== null) {
      throw new Error("Chromium exited before starting: " + stderr);
    }
    try {
      const [port, route] = (await readFile(path.join(profile, "DevToolsActivePort"), "utf8")).trim().split(/\r?\n/);
      return /^\d+$/.test(port) && route?.startsWith("/devtools/browser/") ?
        "ws://127.0.0.1:" + port + route : false;
    } catch { return false; }
  }, "Chromium debugging endpoint", 20000);
  cdp = await connectCDP(endpoint);
  const {targetId} = await cdp.call("Target.createTarget", {url:"about:blank"});
  const {sessionId} = await cdp.call("Target.attachToTarget", {targetId, flatten:true});
  const send = (method, params) => cdp.call(method, params, sessionId);
  const evaluate = async expression => {
    const response = await send("Runtime.evaluate", {expression, returnByValue:true, awaitPromise:true});
    if (response.exceptionDetails) throw new Error(response.exceptionDetails.text);
    return response.result.value;
  };
  const key = async (key, code, virtualKey) => {
    const fields = {key, code, windowsVirtualKeyCode:virtualKey, nativeVirtualKeyCode:virtualKey};
    await send("Input.dispatchKeyEvent", {type:"keyDown", ...fields, ...(key === "Enter" ? {text:"\r"} : {})});
    await send("Input.dispatchKeyEvent", {type:"keyUp", ...fields});
  };
  await send("Page.enable");
  await send("Runtime.enable");
  await send("Page.getFrameTree");
  const nav = await send("Page.navigate", {url:"http://127.0.0.1:" + server.address().port + "/"});
  if (nav.errorText) throw new Error(nav.errorText);
  await waitFor(async () => {
    try { return await evaluate('document.querySelector("#folder-tab")?.getAttribute("aria-pressed") === "true"'); }
    catch { return false; }
  }, "viewer initialization");

  // Keep headings and a labeled help action easy to find on the opening screen.
  assert.equal(await evaluate('document.querySelector(".library h2").textContent'),"Asset library");
  assert.equal(await evaluate('document.querySelector(".folder-guide h2").textContent'),"Find an asset");
  assert.equal(await evaluate('document.querySelector("#help .help-text").textContent'),"Help");
  await evaluate('document.querySelector("#help").click()');
  assert.equal(await evaluate('document.querySelector("#help-dialog").open'),true);
  assert.match(await evaluate('document.querySelector("#help-dialog").textContent'),/arrow keys.*\+ or −.*F/s);
  await evaluate('document.querySelector("#close-help").click()');

  const fonts = await evaluate(`Promise.all([
    '400 20px "Cormorant Garamond"', '700 20px "Cormorant Garamond"',
    '400 15px Inter', '700 15px Inter'
  ].map(font => document.fonts.load(font).then(faces => faces.map(face => face.status))))`);
  assert.deepEqual(fonts, [["loaded"], ["loaded"], ["loaded"], ["loaded"]]);

  // The opening screen offers a keyboard-accessible, permission-free sample.
  const sample = await evaluate(`(()=>{
    const button=document.querySelector("#try-sample");
    const rect=button.getBoundingClientRect();
    window.samplePickerCalls=0;
    const inputs=["file-input","folder-input"].map(id=>document.getElementById(id));
    const preventPicker=e=>{window.samplePickerCalls++;e.preventDefault();};
    for(const input of inputs)input.addEventListener("click",preventPicker,true);
    const picker=window.showDirectoryPicker;
    window.restoreSamplePickers=()=>{
      for(const input of inputs)input.removeEventListener("click",preventPicker,true);
      if(picker)window.showDirectoryPicker=picker;else delete window.showDirectoryPicker;
    };
    window.showDirectoryPicker=()=>{window.samplePickerCalls++;throw Error("Unexpected folder permission");};
    button.focus();
    return {visible:rect.width>0&&rect.height>0,focused:document.activeElement===button,
      description:document.getElementById(button.getAttribute("aria-describedby")).textContent};
  })()`);
  assert.equal(sample.visible,true);
  assert.equal(sample.focused,true);
  assert.match(sample.description,/without opening files or granting folder access/);
  await key("Enter","Enter",13);
  const preview = await evaluate(`({
    title:document.querySelector("#asset-title").textContent,
    focus:document.activeElement.id,
    session:document.querySelector("#files-tab").getAttribute("aria-pressed"),
    panelHidden:document.querySelector("#folder-panel").hidden,
    canvasHidden:document.querySelector("#model-canvas").hidden,
    pickerCalls:window.samplePickerCalls
  })`);
  assert.deepEqual(preview,{title:"Procedural gate",focus:"asset-title",session:"true",
    panelHidden:true,canvasHidden:false,pickerCalls:0});
  assert.equal(await evaluate('document.querySelector("#viewport").classList.contains("demo-preview")'),true);
  await evaluate('window.restoreSamplePickers();delete window.restoreSamplePickers;delete window.samplePickerCalls;document.querySelector("#folder-tab").click()');

  // Exercise actual WebGL drawing when the browser exposes a context.
  const graphics=await evaluate(`(async()=>{
    const canvas=document.createElement("canvas");
    canvas.style.cssText="position:fixed;left:-1000px;top:0;width:320px;height:240px";
    document.body.append(canvas);
    const gl=canvas.getContext("webgl2",{alpha:true,antialias:true});
    if(!gl){canvas.remove();return {supported:false};}
    try{
      const [{ModelViewport},{demoModel},{parseG1M}]=await Promise.all([import("./renderer.js"),import("./demo.js"),import("./formats.js")]);
      const view=new ModelViewport(canvas),meshes=demoModel().submeshes;
      view.grid=false;view.setModel(meshes);
      const capture=()=>{
        view.draw();
        const pixels=new Uint8Array(canvas.width*canvas.height*4);
        gl.readPixels(0,0,canvas.width,canvas.height,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
        return pixels;
      };
      const read=()=>{
        const pixels=capture();
        let opaque=0,checksum=0;
        for(let i=0;i<pixels.length;i+=4){
          if(pixels[i+3])opaque++;
          checksum=(checksum+pixels[i]+pixels[i+1]+pixels[i+2]+pixels[i+3])>>>0;
        }
        return {opaque,checksum,error:gl.getError()};
      };
      view.setModel(meshes,{demo:true});view.distance=4.25;
      const demoLight=read();
      view.setModel(meshes);const solid=read();
      view.wire=true;const wire=read();
      const selected=view.selectSubmesh(meshes[0].index),focused=read();
      const restored=view.selectSubmesh(-1);
      const bytes=Uint8Array.from(atob("${g1m({blend:true,skeleton:2,palettes:[[0,1]],jointValue:3}).toString("base64")}"),c=>c.charCodeAt(0));
      const model=parseG1M(bytes);
      view.wire=false;view.setSkeleton(model.skeleton,model.palettes);view.setModel(model.submeshes);
      const bind=read();
      view.poseJoint(1,[0,0,Math.SQRT1_2,Math.SQRT1_2]);
      const posed=read();
      view.wire=true;view.poseJoint(1,null);const wireBind=read();
      view.poseJoint(1,[0,0,Math.SQRT1_2,Math.SQRT1_2]);const wirePosed=read();
      // Compare GPU skinning against a separately transformed static mesh.
      const scaledBytes=Uint8Array.from(atob("${g1m({blend:true,skeleton:2,palettes:[[0,1]],jointValue:3,jointOverrides:{0:{scale:[2,1,1]}}}).toString("base64")}"),c=>c.charCodeAt(0));
      const scaled=parseG1M(scaledBytes),mesh=scaled.submeshes[0];
      for(let i=0;i<mesh.normals.length;i+=3)mesh.normals.set([1,0,0],i);
      view.wire=false;view.setSkeleton(scaled.skeleton,scaled.palettes);view.setModel(scaled.submeshes);
      view.poseJoint(1,[0,0,Math.sin(Math.PI/8),Math.cos(Math.PI/8)]);
      const gpu=capture(),box=view.box,m=view.skinMatrixFor(mesh).subarray(16,32);
      const cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
      const dot=(a,b)=>a.reduce((s,x,i)=>s+x*b[i],0);
      const a=[m[0],m[1],m[2]],b=[m[4],m[5],m[6]],c=[m[8],m[9],m[10]];
      const cof=[cross(b,c),cross(c,a),cross(a,b)],det=dot(a,cof[0]);
      const n=cof[0].map(x=>x/det),length=Math.hypot(...n),normal=n.map(x=>x/length);
      const wrong=a.map(x=>x/Math.hypot(...a));
      const normalDifference=Math.hypot(...normal.map((x,i)=>x-wrong[i]));
      const positions=new Float32Array(mesh.positions.length),normals=new Float32Array(mesh.normals.length);
      for(let i=0;i<positions.length;i+=3){
        const p=mesh.positions.subarray(i,i+3);
        for(let k=0;k<3;k++)positions[i+k]=m[k]*p[0]+m[4+k]*p[1]+m[8+k]*p[2]+m[12+k];
        normals.set(normal,i);
      }
      view.setSkeleton(null,null);view.setModel([{...mesh,positions,normals,skin:null}]);view.box=box;
      const reference=capture();
      let difference=0,samples=0;
      for(let i=0;i<gpu.length;i+=4)if(gpu[i+3]===255 && reference[i+3]===255){
        difference+=Math.abs(gpu[i]-reference[i])+Math.abs(gpu[i+1]-reference[i+1])+Math.abs(gpu[i+2]-reference[i+2]);samples++;
      }
      const normalCheck={difference:samples?difference/(samples*3):Infinity,samples,normalDifference,error:gl.getError()};
      view.clearMeshes();
      return {supported:true,demoLight,solid,wire,focused,selected,restored,bind,posed,wireBind,wirePosed,normalCheck};
    }finally{
      gl.getExtension("WEBGL_lose_context")?.loseContext();canvas.remove();
    }
  })()`);
  if(graphics.supported){
    for(const frame of [graphics.demoLight,graphics.solid,graphics.wire,graphics.focused,graphics.bind,graphics.posed,graphics.wireBind,graphics.wirePosed]){
      assert.ok(frame.opaque>0,"Expected visible geometry");
      assert.equal(frame.error,0,"WebGL draw error");
    }
    assert.notEqual(graphics.solid.checksum,graphics.wire.checksum,"Wireframe should change rendered pixels");
    assert.notEqual(graphics.demoLight.checksum,graphics.solid.checksum,"Synthetic lighting should change rendered pixels");
    assert.notEqual(graphics.bind.checksum,graphics.posed.checksum,"Posing a joint should change rendered pixels");
    assert.notEqual(graphics.wireBind.checksum,graphics.wirePosed.checksum,"Wireframe should follow the pose");
    assert.ok(graphics.normalCheck.normalDifference>.2,"The fixture must distinguish inverse-transpose from direct normals");
    assert.ok(graphics.normalCheck.samples>100,"Expected enough overlapping reference pixels");
    assert.ok(graphics.normalCheck.difference<2,"Nonuniform skinning should match inverse-transpose reference: "+JSON.stringify(graphics.normalCheck));
    assert.equal(graphics.normalCheck.error,0,"Nonuniform WebGL draw error");
    assert.equal(graphics.selected,true);assert.equal(graphics.restored,true);
  }else t.diagnostic("WebGL 2 unavailable; renderer unit tests cover draw submission.");

  // Type filters are independent between the session and folder views.
  await evaluate('document.querySelector("#files-tab").click()');
  assert.equal(await evaluate('document.querySelectorAll(".asset-row").length'),2);
  await evaluate('document.querySelector("#type-filter").value="texture";document.querySelector("#type-filter").dispatchEvent(new Event("change"))');
  assert.equal(await evaluate('document.querySelectorAll(".asset-row").length'),1);
  assert.match(await evaluate('document.querySelector(".asset-row").textContent'),/Wave pattern/);
  assert.equal(await evaluate('document.querySelector("#library-count").textContent'),"1");
  await evaluate('document.querySelector("#folder-tab").click()');
  assert.equal(await evaluate('document.querySelector("#type-filter").value'),"all");
  await evaluate('document.querySelector("#type-filter").value="model";document.querySelector("#type-filter").dispatchEvent(new Event("change"));document.querySelector("#catalog-tab").click()');
  assert.equal(await evaluate('document.querySelector("#type-filter-label").hidden'),true);
  await evaluate('document.querySelector("#files-tab").click()');
  assert.equal(await evaluate('document.querySelector("#type-filter").value'),"texture");
  await evaluate('document.querySelector("#type-filter").value="all";document.querySelector("#type-filter").dispatchEvent(new Event("change"));document.querySelector("#folder-tab").click()');
  assert.equal(await evaluate('document.querySelector("#type-filter").value'),"model");
  await evaluate('document.querySelector("#type-filter").value="all";document.querySelector("#type-filter").dispatchEvent(new Event("change"))');

  // A G1T can contain several entries, including unsupported formats.
  const red=Buffer.from(Array(16).fill([255,0,0,255]).flat());
  const blue=Buffer.from(Array(16).fill([0,0,255,255]).flat());
  const model=g1m().toString("base64");
  const textures=g1tCollection(g1t({format:0,blocks:red}),g1t({format:254}),g1t({format:0,blocks:blue})).toString("base64");
  if(graphics.supported)await evaluate(`(async()=>{
    const {ModelViewport}=await import("./renderer.js"),original=ModelViewport.prototype.setTexture;
    ModelViewport.prototype.setTexture=function(image){
      window.testSurface=image?.rgba?[...image.rgba.slice(0,4)]:null;
      return original.call(this,image);
    };
    window.restoreSurface=()=>{ModelViewport.prototype.setTexture=original;};
  })()`);
  await evaluate(`(()=>{
    const file=(base64,name)=>new File([Uint8Array.from(atob(base64),c=>c.charCodeAt(0))],name);
    const transfer=new DataTransfer();
    transfer.items.add(file(`+JSON.stringify(model)+`,"sample-model.g1m"));
    transfer.items.add(file(`+JSON.stringify(textures)+`,"sample-textures.g1t"));
    const input=document.querySelector("#file-input");input.files=transfer.files;
    input.dispatchEvent(new Event("change"));return true;
  })()`);
  await waitFor(async()=>await evaluate('document.querySelector("#asset-title").textContent==="sample-textures.g1t"'),"synthetic textures");
  await evaluate('[...document.querySelectorAll(".asset-row")].find(x=>x.textContent.includes("sample-model.g1m")).click()');
  assert.equal(await evaluate('document.querySelector("#asset-title").textContent'),"sample-model.g1m");
  assert.equal(await evaluate('document.querySelector("#viewport").classList.contains("demo-preview")'),false);
  assert.equal(await evaluate('document.querySelector("#view-hint").textContent.includes("F to reset")'),false);
  await evaluate('(()=>{const s=document.querySelector("#surface");s.value=[...s.options].find(o=>o.textContent==="sample-textures.g1t").value;s.dispatchEvent(new Event("change"));})()');
  assert.equal(await evaluate('document.querySelector("#surface-entry-label").hidden'),false);
  assert.equal(await evaluate('document.querySelector("#surface-entry").value'),"0");
  assert.equal(await evaluate('document.querySelector("#surface-entry").options[1].disabled'),true);
  await evaluate('document.querySelector("#surface-entry").value="2";document.querySelector("#surface-entry").dispatchEvent(new Event("change"))');
  if(graphics.supported)assert.deepEqual(await evaluate('window.testSurface'),[0,0,255,255]);
  await evaluate('document.querySelector("#surface-entry").value="1";document.querySelector("#surface-entry").dispatchEvent(new Event("change"))');
  assert.equal(await evaluate('document.querySelector("#surface-entry").value'),"2");
  await evaluate('document.querySelector("#surface").value="";document.querySelector("#surface").dispatchEvent(new Event("change"))');
  assert.equal(await evaluate('document.querySelector("#surface-entry-label").hidden'),true);
  if(graphics.supported)await evaluate('window.restoreSurface();delete window.restoreSurface;delete window.testSurface');
  await evaluate('document.querySelector("#clear").click();document.querySelector("#folder-tab").click()');

  // Selecting a model on a narrow screen lands at the preview, with a route back.
  await send("Emulation.setDeviceMetricsOverride",{width:390,height:844,deviceScaleFactor:1,mobile:true});
  await evaluate('document.querySelector("#files-tab").click()');
  const phonePanel=()=>evaluate(`({panel:document.querySelector(".workspace").dataset.mobilePanel,
    library:document.querySelector(".library").getBoundingClientRect().height,
    canvas:document.querySelector("#model-canvas").getBoundingClientRect().height,
    inspector:document.querySelector("#preview-inspector").getBoundingClientRect().height})`);
  let phone=await phonePanel();
  assert.equal(phone.panel,"preview");assert.equal(phone.library,0);
  assert.ok(phone.canvas>=300,"Preview should have a usable height");assert.equal(phone.inspector,0);
  await evaluate('document.querySelector("#mobile-inspector-toggle").click()');
  assert.equal(await evaluate('document.querySelector("#mobile-inspector-toggle").getAttribute("aria-expanded")'),"true");
  assert.ok((await phonePanel()).inspector>0,"Inspector opens on request");
  await evaluate('document.querySelector("#mobile-inspector-toggle").click();document.querySelector("#preview-back").click()');
  phone=await phonePanel();assert.equal(phone.panel,"library");assert.ok(phone.library>0);assert.equal(phone.canvas,0);
  const phoneRows=await evaluate(`(()=>{const list=document.querySelector("#library-list"),rows=[...list.querySelectorAll(".asset-row")];
    return {width:list.clientWidth,scroll:list.scrollWidth,rects:rows.map(r=>({x:r.offsetLeft,y:r.offsetTop,w:r.offsetWidth})),
      labels:rows.map(r=>r.querySelector(".asset-kind").textContent)};})()`);
  assert.equal(phoneRows.scroll,phoneRows.width,"Session rows must not scroll horizontally");
  assert.equal(phoneRows.rects.length,2);
  assert.equal(phoneRows.rects[0].y,phoneRows.rects[1].y,"Both sample types fit in one row");
  assert.ok(phoneRows.rects[0].x<phoneRows.rects[1].x);
  assert.deepEqual(phoneRows.labels,["Synthetic · G1 model","Synthetic · G1 texture"]);
  await evaluate(`(()=>{const input=document.querySelector("#file-input"),files=new DataTransfer();
    files.items.add(new File(["invalid"],"unsupported.txt"));input.files=files.files;
    input.dispatchEvent(new Event("change",{bubbles:true}));})()`);
  await waitFor(()=>evaluate('document.querySelector("#notice").textContent.includes("unsupported file type")'),"invalid file notice");
  assert.ok(await evaluate('document.querySelector("#notice").getBoundingClientRect().height>0'),"Errors remain visible from the library");
  await evaluate('document.querySelector("#folder-tab").click()');
  assert.equal(await evaluate('document.querySelector("#notice").hidden'),true,"Changing tabs clears stale errors");
  assert.equal(await evaluate('getComputedStyle(document.querySelector("#library-list")).flexDirection'),"column","Folder results use a vertical phone list");
  await evaluate('document.querySelector("#files-tab").click();document.querySelector("#preview-back").click()');
  await evaluate('document.querySelector(".asset-row").click()');
  await evaluate(`(()=>{const input=document.querySelector("#file-input"),files=new DataTransfer();
    files.items.add(new File([Uint8Array.from(atob(`+JSON.stringify(model)+`),c=>c.charCodeAt(0))],"mixed.g1m"));
    files.items.add(new File(["invalid"],"mixed.txt"));input.files=files.files;
    input.dispatchEvent(new Event("change",{bubbles:true}));})()`);
  await waitFor(()=>evaluate('document.querySelector("#preview-notice").textContent.includes("unsupported file type")'),"partial import notice");
  assert.ok(await evaluate(`(()=>{const r=document.querySelector("#preview-notice").getBoundingClientRect();
    return r.height>0&&r.top>=0&&r.top<innerHeight;})()`),"Partial import feedback stays in view");
  const mobilePreview=await evaluate(`({focus:document.activeElement.id,
    titleTop:document.querySelector("#asset-title").getBoundingClientRect().top,
    shortcut:getComputedStyle(document.querySelector("#preview-shortcut")).display,
    back:getComputedStyle(document.querySelector("#preview-back")).display,
    grid:document.querySelector("#grid-button").textContent.trim(),
    reset:document.querySelector("#fit").textContent.trim()})`);
  assert.equal(mobilePreview.focus,"asset-title");
  assert.ok(mobilePreview.titleTop>=0&&mobilePreview.titleTop<40,"Preview heading should be in view");
  assert.equal(mobilePreview.shortcut,"inline-flex");assert.equal(mobilePreview.back,"inline-flex");
  assert.equal(mobilePreview.grid,"Grid");assert.equal(mobilePreview.reset,"Reset view");
  await send("Emulation.setTouchEmulationEnabled",{enabled:true,maxTouchPoints:2});
  await waitFor(()=>evaluate('matchMedia("(pointer: coarse), (hover: none)").matches'),"touch hints");
  assert.equal(await evaluate('getComputedStyle(document.querySelector(".compact-hint")).display'),"flex");
  assert.equal(await evaluate('getComputedStyle(document.querySelector(".touch-hint")).display'),"none");
  assert.equal(await evaluate('getComputedStyle(document.querySelector(".desktop-hint")).display'),"none");
  if(graphics.supported){
    await evaluate(`(async()=>{
      const {ModelViewport}=await import("./renderer.js"),original=ModelViewport.prototype.request;
      ModelViewport.prototype.request=function(...args){window.testViewport=this;return original.apply(this,args)};
      window.restoreViewport=()=>{ModelViewport.prototype.request=original;};
      document.querySelector("#fit").click();
    })()`);
    const point=await evaluate('(()=>{const r=document.querySelector("#model-canvas").getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2}})()');
    const before=await evaluate('window.testViewport.distance');
    const points=(spread)=>[{id:1,x:point.x-30,y:point.y},{id:2,x:point.x+spread,y:point.y}];
    await send("Input.dispatchTouchEvent",{type:"touchStart",touchPoints:points(30)});
    await send("Input.dispatchTouchEvent",{type:"touchMove",touchPoints:points(55)});
    await send("Input.dispatchTouchEvent",{type:"touchEnd",touchPoints:[]});
    assert.ok(await evaluate('window.testViewport.distance')<before,"Pinching should zoom in");
    await evaluate('document.querySelector("#fit").click();window.restoreViewport();delete window.restoreViewport;delete window.testViewport');
  }
  await send("Emulation.setTouchEmulationEnabled",{enabled:false});
  await evaluate('document.querySelector("#preview-back").click()');
  assert.equal(await evaluate('document.activeElement.id'),"files-tab");
  await evaluate('document.querySelector("#preview-shortcut").click()');
  assert.equal(await evaluate('document.activeElement.id'),"asset-title");
  await evaluate('document.querySelector("#folder-tab").click()');
  // Opening an already-loaded folder asset should return to the preview too.
  await evaluate('(()=>{const transfer=new DataTransfer();transfer.items.add(new File([Uint8Array.from(atob('+JSON.stringify(model)+'),c=>c.charCodeAt(0))],"folder-model.g1m"));const input=document.querySelector("#folder-input");input.files=transfer.files;input.dispatchEvent(new Event("change"));return true;})()');
  await waitFor(()=>evaluate('document.querySelector(".asset-row")?.textContent.includes("folder-model.g1m")'),"folder fixture");
  await evaluate('document.querySelector(".asset-row").click()');
  await waitFor(()=>evaluate('document.activeElement.id==="asset-title" && document.querySelector("#asset-title").textContent==="folder-model.g1m"'),"first folder preview");
  await evaluate('document.querySelector("#folder-tab").click();document.querySelector(".asset-row").click()');
  assert.equal(await evaluate('document.activeElement.id'),"asset-title");
  assert.equal(await evaluate('document.querySelector("#files-tab").getAttribute("aria-pressed")'),"true");
  await evaluate('document.querySelector("#folder-tab").click()');
  // Tablet controls keep their full accessible names and provide a round trip
  // to the inspector without pushing the preview below the library.
  await send("Emulation.setDeviceMetricsOverride",{width:768,height:1024,deviceScaleFactor:1,mobile:false});
  await evaluate('document.querySelector("#files-tab").click()');
  const tablet=await evaluate(`(()=>{const q=s=>document.querySelector(s),r=e=>e.getBoundingClientRect();
    return {page:document.documentElement.scrollWidth,width:document.documentElement.clientWidth,
      privacy:getComputedStyle(q(".topbar .privacy")).display,
      short:getComputedStyle(q("#files-tab .tab-short")).display,
      label:q("#files-tab").getAttribute("aria-label"),jump:r(q("#tablet-inspector-jump")).height,
      canvas:r(q("#model-canvas")).width};})()`);
  assert.equal(tablet.page,tablet.width,"Tablet layout has no horizontal overflow");
  assert.equal(tablet.privacy,"none");assert.equal(tablet.short,"inline");
  assert.equal(tablet.label,"Session files");assert.ok(tablet.jump>0&&tablet.canvas>400);
  await evaluate('document.querySelector("#tablet-inspector-jump").click()');
  assert.equal(await evaluate('document.activeElement.id'),"preview-inspector");
  await evaluate('document.querySelector("#tablet-inspector-back").click()');
  assert.equal(await evaluate('document.activeElement.id'),"asset-title");
  await evaluate('document.querySelector("#folder-tab").click()');
  for (const width of [320, 375, 800, 1024, 1440]) {
    await send("Emulation.setDeviceMetricsOverride", {width, height:900, deviceScaleFactor:1, mobile:false});
    const layout = await evaluate(`(() => {
      const tabs = document.querySelector(".library-tabs").getBoundingClientRect();
      return {page:document.documentElement.scrollWidth, viewport:document.documentElement.clientWidth,
        tabsFit:[...document.querySelectorAll(".library-tabs button")].every(button => {
          const rect = button.getBoundingClientRect();
          return rect.left >= tabs.left && rect.right <= tabs.right;
        })};
    })()`);
    assert.equal(layout.page, layout.viewport, "Horizontal overflow at " + width);
    assert.equal(layout.tabsFit, true, "Library tabs overflow at " + width);
    const point = await evaluate(`(() => {
      const button = document.querySelector("#catalog-tab");
      button.scrollIntoView({block:"nearest"});
      const rect = button.getBoundingClientRect(), x = (rect.left+rect.right)/2, y = (rect.top+rect.bottom)/2;
      return {x, y, hit:document.elementFromPoint(x,y)?.closest("button")?.id};
    })()`);
    assert.equal(point.hit, "catalog-tab", "Catalog is covered at " + width);
    await send("Input.dispatchMouseEvent", {type:"mousePressed",x:point.x,y:point.y,button:"left",clickCount:1});
    await send("Input.dispatchMouseEvent", {type:"mouseReleased",x:point.x,y:point.y,button:"left",clickCount:1});
    assert.equal(await evaluate('document.querySelector("#catalog-tab").getAttribute("aria-pressed")'),
      "true", "Catalog did not open at " + width);
    await evaluate('document.querySelector("#folder-tab").click()');
  }
  await send("Emulation.clearDeviceMetricsOverride");

  await evaluate('document.querySelector("#catalog-tab").focus()');
  await key("Enter", "Enter", 13);
  await waitFor(() => evaluate('document.querySelector("#catalog-tab").getAttribute("aria-pressed") === "true"'), "Catalog");
  await evaluate('document.querySelector("#search").focus()');
  await key("Tab", "Tab", 9);
  assert.match(await evaluate('document.activeElement.querySelector(".asset-kind")?.textContent'), /Strongest candidate/);
  await key("Tab", "Tab", 9);
  assert.match(await evaluate('document.activeElement.querySelector(".asset-kind")?.textContent'), /Linked LOD candidate/);
  await key("Enter", "Enter", 13);
  const selected = await evaluate('({kind:document.activeElement.querySelector(".asset-kind")?.textContent, current:document.activeElement.getAttribute("aria-current"), detail:document.querySelector("#catalog-subtitle").textContent})');
  assert.match(selected.kind || "", /Linked LOD candidate/);
  assert.equal(selected.current, "true");
  assert.match(selected.detail, /Linked LOD candidate/);
  await key("Tab", "Tab", 9);
  assert.match(await evaluate('document.activeElement.querySelector(".asset-kind")?.textContent'), /Seated candidate/);

  // Exercise real IndexedDB, a metadata-only restore, reconnect and removal.
  await evaluate(`(async () => {
    const m=await import("./folder-store.js");
    const store=m.createFolderStore(),state=await store.state();
    await store.save(m.folderSnapshot("Game",[
      {key:"saved-1",name:"0x12345678.g1m",ext:"g1m",path:"Game/data.fdata",fileId:"12345678"}
    ],false),null,state.revision);
    return true;
  })()`);
  await send("Page.navigate",{url:"http://127.0.0.1:"+server.address().port+"/?restore=1"});
  await waitFor(async()=>{try{return await evaluate('location.search==="?restore=1" && !document.querySelector("#folder-reconnect")?.hidden');}catch{return false;}},"saved index restoration");
  assert.match(await evaluate('document.querySelector("#folder-status").textContent'),/partial index/);
  assert.equal(await evaluate('document.querySelector("#folder-remember").checked'),true);
  await evaluate('document.querySelector(".asset-row").click()');
  assert.equal(await evaluate('document.activeElement.id'),"folder-reconnect");
  assert.match(await evaluate('document.querySelector("#folder-status").textContent'),/Reconnect/);
  await evaluate(`window.showDirectoryPicker=undefined;
    document.querySelector("#folder-input").click=()=>{window.standardPickerUsed=true;};
    document.querySelector("#folder-reconnect").click(); true`);
  assert.equal(await evaluate("window.standardPickerUsed"),true);
  // Simulate a directory picker. Its non-cloneable handle exercises metadata-only storage.
  await evaluate(`window.showDirectoryPicker=async()=>({
    name:"Game",kind:"directory",
    async *entries(){yield ["sample_12345678.g1m",{kind:"file",
      async getFile(){return new File(["fixture"],"sample_12345678.g1m");}}];}
  }); document.querySelector("#folder-reconnect").click(); true`);
  await waitFor(async()=>await evaluate('document.querySelector("#folder-storage-status").textContent.includes("Select the folder again")'),"metadata-only save");
  assert.match(await evaluate('document.querySelector("#folder-status").textContent'),/Found 1 loose/);
  await evaluate('document.querySelector("#type-filter").value="texture";document.querySelector("#type-filter").dispatchEvent(new Event("change"))');
  assert.equal(await evaluate('document.querySelectorAll(".asset-row").length'),0);
  await evaluate('document.querySelector("#type-filter").value="model";document.querySelector("#type-filter").dispatchEvent(new Event("change"))');
  assert.equal(await evaluate('document.querySelectorAll(".asset-row").length'),1);
  await evaluate('document.querySelector("#type-filter").value="all";document.querySelector("#type-filter").dispatchEvent(new Event("change"))');
  // A canceled replacement leaves the previously saved folder intact and
  // explicitly identifies it in the status.
  await evaluate(`window.Worker=class {
    constructor(){window.replacementIndexer=this;} postMessage(){} terminate(){}
  };
  window.showDirectoryPicker=async()=>({name:"Replacement",async *entries(){
    yield ["data.fdata",{kind:"file",async getFile(){return new File([],"data.fdata");}}];
  }});document.querySelector("#folder-choose").click();true`);
  await waitFor(async()=>await evaluate('!!window.replacementIndexer'),"replacement indexer");
  await evaluate('document.querySelector("#folder-cancel").click();true');
  const canceled=await evaluate('document.querySelector("#folder-storage-status").textContent');
  assert.match(canceled,/Replacement has not been saved/);
  assert.match(canceled,/saved folder remains Game/);
  // Clearing the live folder before the asynchronous deletion completes must
  // never restore its forgotten cached index in the current page.
  await evaluate('document.querySelector("#folder-forget").click();document.querySelector("#folder-clear").click();true');
  await waitFor(async()=>await evaluate('!document.querySelector("#folder-remember").checked && document.querySelector("#folder-storage-status").textContent.includes("removed")'),"forget saved folder");
  assert.equal(await evaluate('document.querySelector("#folder-reconnect").hidden'),true);
  assert.equal(await evaluate(`(async()=>{const m=await import("./folder-store.js");return await m.createFolderStore().load()===null;})()`),true);

  // Origin-private synthetic directory handles can be cloned by supported browsers.
  // This checks handle storage without a native picker or access to a user directory.
  const handleSupport=await evaluate(`(async()=>{
    if(!navigator.storage?.getDirectory)return {supported:false};
    const root=await navigator.storage.getDirectory();
    const dir=await root.getDirectoryHandle("Synthetic game",{create:true});
    const file=await dir.getFileHandle("sample.g1m",{create:true});
    const writer=await file.createWritable();await writer.write("fixture");await writer.close();
    const m=await import("./folder-store.js");
    const store=m.createFolderStore(),state=await store.state();
    const result=await store.save(m.folderSnapshot("Synthetic game",[
      {key:"saved-2",name:"sample.g1m",ext:"g1m",path:"Synthetic game/sample.g1m",fileId:null}
    ],true),dir,state.revision);
    const record=await store.load();
    return {supported:true,handleSaved:result.handleSaved,kind:record.handle?.kind,
      revision:(await store.state()).revision,permission:await m.folderPermission(record.handle)};
  })()`);
  if(handleSupport.supported){
    assert.equal(handleSupport.handleSaved,true);
    assert.equal(handleSupport.kind,"directory");
    assert.equal(handleSupport.permission,"granted");
    await send("Page.navigate",{url:"http://127.0.0.1:"+server.address().port+"/?handle=1"});
    await waitFor(async()=>{try{return await evaluate('location.search==="?handle=1" && document.querySelector("#folder-status")?.textContent.includes("Found 1 loose")');}catch{return false;}},"automatic handle reconnection");
    assert.equal(await evaluate('document.querySelector("#folder-remember").checked'),true);
    const unchangedRevision=await evaluate(`(async()=>{const m=await import("./folder-store.js");return (await m.createFolderStore().state()).revision;})()`);
    assert.equal(unchangedRevision,handleSupport.revision,"An unchanged reconnect must not rewrite the index");
    await evaluate('document.querySelector("#folder-forget").click()');
    await waitFor(async()=>await evaluate('document.querySelector("#folder-storage-status").textContent.includes("removed")'),"remove synthetic handle");

    // Both tabs begin indexing the same saved handle. The second tab has no
    // BroadcastChannel, so only the IndexedDB revision check can stop its
    // delayed write after the first tab forgets the folder.
    await evaluate(`(async()=>{
      const m=await import("./folder-store.js"),store=m.createFolderStore();
      const root=await navigator.storage.getDirectory();
      const dir=await root.getDirectoryHandle("Synthetic game");
      await dir.getFileHandle("pending.fdata",{create:true});
      const state=await store.state();
      const result=await store.save(m.folderSnapshot("Synthetic game",[
        {key:"saved-3",name:"sample.g1m",ext:"g1m",path:"Synthetic game/sample.g1m",fileId:null}
      ],false),dir,state.revision);
      if(!result.saved)throw Error("Seed conflict");return true;
    })()`);
    const delayWorker=`window.Worker=class {
      constructor(){window.pendingIndexer=this;}
      postMessage(){} terminate(){}
    };`;
    await send("Page.addScriptToEvaluateOnNewDocument",{source:delayWorker});
    await send("Page.navigate",{url:"http://127.0.0.1:"+server.address().port+"/?race=first"});
    await waitFor(async()=>{try{return await evaluate('location.search==="?race=first" && !!window.pendingIndexer');}catch{return false;}},"first delayed indexer");
    const second=await cdp.call("Target.createTarget",{url:"about:blank"});
    const attached=await cdp.call("Target.attachToTarget",{targetId:second.targetId,flatten:true});
    const secondSend=(method,params)=>cdp.call(method,params,attached.sessionId);
    const secondEval=async expression=>{
      const response=await secondSend("Runtime.evaluate",{expression,returnByValue:true,awaitPromise:true});
      if(response.exceptionDetails)throw Error(response.exceptionDetails.text);
      return response.result.value;
    };
    try{
      await secondSend("Page.enable");
      await secondSend("Page.addScriptToEvaluateOnNewDocument",{source:"window.BroadcastChannel=undefined;"+delayWorker});
      await secondSend("Page.navigate",{url:"http://127.0.0.1:"+server.address().port+"/?race=second"});
      await waitFor(async()=>{try{return await secondEval('location.search==="?race=second" && !!window.pendingIndexer');}catch{return false;}},"second delayed indexer");
      await evaluate('document.querySelector("#folder-forget").click();true');
      await waitFor(async()=>await evaluate('document.querySelector("#folder-storage-status").textContent.includes("removed")'),"forget in first tab");
      await secondEval('window.pendingIndexer.onmessage({data:{type:"done",done:1,errors:0,truncated:false,failures:[]}});true');
      await waitFor(async()=>await secondEval('document.querySelector("#folder-storage-status").textContent.includes("changed in another tab")'),"reject stale write");
      assert.equal(await evaluate(`(async()=>{const m=await import("./folder-store.js");return await m.createFolderStore().load()===null;})()`),true);
      assert.equal(await secondEval('document.querySelector("#folder-remember").checked'),false);

      // A suspended tab can miss a Forget notification even when its index
      // is unchanged. Delay its directory read until after the first tab forgets.
      await evaluate(`(async()=>{
        const m=await import("./folder-store.js"),store=m.createFolderStore();
        const root=await navigator.storage.getDirectory();
        const dir=await root.getDirectoryHandle("Unchanged game",{create:true});
        const file=await dir.getFileHandle("sample.g1m",{create:true});
        const writer=await file.createWritable();await writer.write("fixture");await writer.close();
        const state=await store.state();
        const result=await store.save(m.folderSnapshot("Unchanged game",[
          {key:"saved-4",name:"sample.g1m",ext:"g1m",path:"Unchanged game/sample.g1m",fileId:null}
        ],true),dir,state.revision);
        if(!result.saved)throw Error("Seed conflict");return true;
      })()`);
      await send("Page.navigate",{url:"http://127.0.0.1:"+server.address().port+"/?noop=first"});
      await waitFor(async()=>{try{return await evaluate('location.search==="?noop=first" && document.querySelector("#folder-status")?.textContent.includes("Found 1 loose")');}catch{return false;}},"first unchanged reconnect");
      await secondSend("Page.addScriptToEvaluateOnNewDocument",{source:`{
        const getFile=FileSystemFileHandle.prototype.getFile;
        FileSystemFileHandle.prototype.getFile=async function(...args){
          await new Promise(resolve=>{window.releaseFile=resolve;});
          return getFile.apply(this,args);
        };
      }`});
      await secondSend("Page.navigate",{url:"http://127.0.0.1:"+server.address().port+"/?noop=second"});
      await waitFor(async()=>{try{return await secondEval('location.search==="?noop=second" && typeof window.releaseFile==="function"');}catch{return false;}},"suspended unchanged reconnect");
      await evaluate('document.querySelector("#folder-forget").click();true');
      await waitFor(async()=>await evaluate('document.querySelector("#folder-storage-status").textContent.includes("removed")'),"forget unchanged folder");
      await secondEval('window.releaseFile();true');
      await waitFor(async()=>await secondEval('document.querySelector("#folder-storage-status").textContent.includes("changed in another tab")'),"detect stale unchanged index");
      assert.equal(await secondEval('document.querySelector("#folder-remember").checked'),false);
      assert.equal(await evaluate(`(async()=>{const m=await import("./folder-store.js");const store=m.createFolderStore();return await store.load()===null;})()`),true);
    }finally{await cdp.call("Target.closeTarget",{targetId:second.targetId});}
  }
  // The hosted viewer links to its sibling archive; standalone previews do not.
  const origin="http://127.0.0.1:"+server.address().port;
  await send("Page.navigate",{url:origin+"/viewer/"});
  await waitFor(async()=>{try{return await evaluate('location.pathname==="/viewer/" && !document.querySelector("#archive-link")?.hidden');}catch{return false;}},"hosted archive link");
  assert.equal(await evaluate('document.querySelector("#archive-link").pathname'),"/archive/");
  for(const width of [390,768,1440]){
    await send("Emulation.setDeviceMetricsOverride",{width,height:844,deviceScaleFactor:1,mobile:false});
    const layout=await evaluate(`(()=>{const a=document.querySelector("#archive-link").getBoundingClientRect();
      return {left:a.left,right:a.right,width:document.documentElement.scrollWidth,viewport:innerWidth};})()`);
    assert.ok(layout.left>=0&&layout.right<=width,"Archive link should fit at "+width);
    assert.ok(layout.width<=layout.viewport,"Hosted viewer should not overflow at "+width);
  }
  await send("Emulation.clearDeviceMetricsOverride");
  await send("Page.navigate",{url:origin+"/"});
  await waitFor(async()=>{try{return await evaluate('location.pathname==="/" && document.readyState==="complete" && !!document.querySelector("#archive-link")');}catch{return false;}},"standalone viewer");
  assert.equal(await evaluate('document.querySelector("#archive-link").hidden'),true);
});
