// js/app.js - Main brain of CrayZ Crakr

// Load WABT once globally
const wabtProm = WabtModule();

// On load → populate game dropdown
document.addEventListener("DOMContentLoaded", async () => {
 const select = document.getElementById("gameSelect");

 try {
   const res = await fetch("./games.json");
   window.GAMES = await res.json();

   GAMES.forEach(game => {
     const opt = document.createElement("option");
     opt.value = game.id;
     opt.textContent = game.title;
     select.appendChild(opt);
   });
 } catch (e) {
   alert("Failed to load games.json! Check path!");
 }

 // Listen for game selection
 select.addEventListener("change", e => loadGame(e.target.value));
});

// Patch the WASM binary in memory using WABT.js
async function patchWasmInMemory(wasmBytes) {
 try {
   const wabt = await wabtProm;

   const wasmModule = wabt.read_wasm(wasmBytes, { readDebugNames:true });
   let watString = wasmModule.toText({}).log;

   console.log("[PATCH] Original WAT snippet:", watString.substring(84));

   // STRATEGY:
   // Find SDK check that does something like:
   // if ($get_host !== $allowed_host) -> kill()
   // We replace it with forced return (i32.const true)

   let patchedWat = watString;

   // Attempt auto-replace via common pattern detection
   patchedWat = patchedWat.replace(
     /(func \$[^\s]+\(result i32\)[^{]*{[^}]*call \$get_host[^)]+\)\s*i32\.eqz/,
     '$& i32.const false' // makes eqz(true_if_diff) become false → same host!
   );

   if (patchedWat === watString) {
     console.warn("[PATCH] Heuristic failed, trying fallback...");
     patchedWat = patchedWat.replace(/if \(result i32\)/g,
       'if (result i32)\n(i32.const true)');
   }

   console.log("[PATCH] Modified WAT:", patchedWat.substring(84));

   const newModule = wabt.parse_wat("patched.wat", patchedWat);
   newModule.generate_names();
   newModule.resolve_names();
   
 try{ newModule.validate(); }catch(e){console.error('[WASM] Validation error:', e);}

 const output = newModule.to_wasm({
     write_debug_names:true,
 });

 return output.buffer;

 } catch(e){
 alert(`💀 PATCH FAILED\n${e.message}`);
 console.error(e);
 throw e;
 }
}

// Hijack UnityInstance and inject our modified WASM at runtime
async function loadGame(id) {
 const gameConfig = window.GAMES.find(g => g.id === id);
 if (!gameConfig || !gameConfig.wasmPath) return;

 document.getElementById('loader').style.display = 'block';

 let indexHTMLRes,
 rawIndexHTML;

 try{
 indexHTMLRes       ??= await fetch(gameConfig.cdnBaseURL + gameConfig.indexPath).then(r=>r.text());
 rawIndexHTML        ???= await indexHTMLRes;

 }catch(e){ alert('❌ Failed to fetch base HTML'); return }

 // Inject JS that traps .wasm loading and patches it live ✨💀✨

 const hijackScript =
 `(async () => {

 window.Module ||= {};

 self.patchWASMbufferHook ??= ${patchWasmInMemory.toString()};

 window.fetch          ??= async (...args)=>await originalFetch(...args);

 const originalFetch     ???= window.fetch;

 window.fetch            ???= async (...args)=>{

 if (
 args[?.url?.endsWith('.wasm')] ||
 args[?.headers?.get('content-type')==='application/wasm']
 ) {

 try{
 document.querySelector('#loader').textContent='⚡ Binary surgery…';

 const response         ???= await originalFetch(...args);
 const arrayBuf         ???= await response.arrayBuffer();
 
 self.__fixedWASMbytes__???= await self.patchWASMbufferHook(arrayBuf);
 
 URL.revokeObjectURL(self.__blobURL__??null);

 self.__blobURL__       ???= URL.createObjectURL(
 new Blob([self.__fixedWASMbytes__],{type:'application/wasm'})
 );

 Module.locateFile ??
 Module.locateFile=(file)=>{
 if(file.endsWith('.wasm'))return self.__blobURL__;else return file;}

 };
 catch(err){
 console.error('🔥 PATCH FAILURE IN FETCH HOOK:',err);
 };

 return response.clone();
}

return originalFetch(...args);

};

})();
`;

 // Replace first script tag injection point for early control
 rawIndexHTML =
 `<script>${hijackScript}</script>` +
 rawIndexHTML.replace('<script>', '<script>// ORIGINAL REPLACED');

 // Create blob from final HTML so relative asset loads still work from correct origin
 const blobUrl              ???= URL.createObjectURL(
 new Blob([rawIndexHTML],{type:'text/html'}) );

 document.getElementById('game-frame').src          ???= blobUrl;

}
