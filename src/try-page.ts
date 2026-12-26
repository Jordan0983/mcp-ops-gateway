/** A small self-contained test page served at /try. The token is typed into the page and only sent to this same server. */
export const TRY_PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>mcp-ops-gateway test page</title>
<style>
body{font:16px/1.5 system-ui,sans-serif;max-width:640px;margin:0 auto;padding:16px;background:#fafaf7;color:#1c1c1a}
h1{font-size:1.25rem}input,button{font:inherit;padding:12px;border:1px solid #888;border-radius:6px;min-height:44px}
input{width:100%;box-sizing:border-box;margin:4px 0 12px}button{background:#1c1c1a;color:#fff;margin:4px 4px 4px 0}
pre{background:#fff;border:1px solid #ccc;padding:12px;overflow-x:auto;white-space:pre-wrap;word-break:break-word}
small{color:#555}
</style></head><body>
<h1>mcp-ops-gateway test page</h1>
<p><small>Practice project. Paste your own token below. It is sent only to this server and is not stored.</small></p>
<label for="t">Token</label><input id="t" type="password" autocomplete="off" autocapitalize="off">
<div>
<button data-a="list">1. List tools</button>
<button data-a="repo">2. Get repo</button>
<button data-a="issues">3. Search issues</button>
<button data-a="usage">4. My usage</button>
<button data-a="audit">5. Audit log</button>
<button data-a="bad">6. Refused call</button>
<button data-a="burst">7. Burst of 40</button>
</div>
<pre id="out">Pick a button.</pre>
<script>
const out=document.getElementById("out"),tok=()=>document.getElementById("t").value.trim();
let id=0;
async function rpc(method,params,token){
  const r=await fetch("/mcp",{method:"POST",headers:{"content-type":"application/json","accept":"application/json, text/event-stream",...(token?{authorization:"Bearer "+token}:{})},
    body:JSON.stringify({jsonrpc:"2.0",id:++id,method,params})});
  const text=await r.text();let body;try{body=JSON.parse(text)}catch{body=text}
  return{status:r.status,body};
}
const call=(name,args,token)=>rpc("tools/call",{name,arguments:args},token);
const show=v=>out.textContent=typeof v==="string"?v:JSON.stringify(v,null,2);
const actions={
  list:()=>rpc("tools/list",{},tok()),
  repo:()=>call("github_get_repo",{repo:"Jordan0983/tollgate"},tok()),
  issues:()=>call("github_search_issues",{repo:"tensorpass/aiconnect",query:"cors",state:"open"},tok()),
  usage:()=>call("my_usage",{},tok()),
  audit:()=>call("admin_audit_tail",{limit:10},tok()),
  bad:async()=>({without_token:await rpc("tools/list",{}),not_allowed_owner:await call("github_get_repo",{repo:"torvalds/linux"},tok())}),
  burst:async()=>{const c={};for(let i=0;i<40;i++){const r=await call("my_usage",{},tok());const k=r.status+(r.body&&r.body.result&&r.body.result.isError?" refused":" ok");c[k]=(c[k]||0)+1}return{results_of_40_calls:c}}
};
document.querySelectorAll("button").forEach(b=>b.onclick=async()=>{
  if(!tok()&&b.dataset.a!=="bad"){show("Paste your token first.");return}
  show("Working...");try{show(await actions[b.dataset.a]())}catch(e){show("Request failed: "+e.message)}
});
</script></body></html>`;
