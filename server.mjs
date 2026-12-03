import http from 'node:http';
import {timingSafeEqual,createHash} from 'node:crypto';
const HEAD={'Cache-Control':'no-store, private','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'};
const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{...HEAD,'Content-Type':'application/json; charset=utf-8'}});
const BRIDGE=`<!doctype html><meta charset="utf-8"><script>
'use strict';
let used=false;
window.addEventListener('message',async e=>{
 if(used||e.source!==parent||e.origin!=='null'||!e.data||e.data.type!=='grandline-request'||!/^[a-f0-9]{32}$/.test(e.data.nonce)||!/^[A-Za-z0-9_-]{32,128}$/.test(e.data.token))return;
 used=true;const nonce=e.data.nonce;
 try{const r=await fetch('/snapshot',{method:'POST',headers:{Authorization:'Bearer '+e.data.token,'Content-Type':'application/json'},body:'{}',credentials:'omit',cache:'no-store',redirect:'error'});const data=await r.json();parent.postMessage({type:'grandline-result',nonce,ok:r.ok,snapshot:r.ok?data:undefined,error:r.ok?undefined:data.error},'*')}
 catch{parent.postMessage({type:'grandline-result',nonce,ok:false,error:'Falha na consulta ao servidor.'},'*')}
});
if(parent!==window)parent.postMessage({type:'grandline-ready'},'*');
</script>`;
function err(msg,status=502){return Object.assign(new Error(msg),{safe:true,status})}
function text(v,n=160){return String(v??'').slice(0,n)}
function number(v){return typeof v==='number'&&Number.isFinite(v)&&Math.abs(v)<=1e12?v:null}
function date(v){let d=String(v||'').slice(0,10);return /^\d{4}-\d{2}-\d{2}$/.test(d)&&Number.isFinite(Date.parse(d))&&new Date(d+'T12:00:00Z').toISOString().slice(0,10)===d?d:null}
const env=process.env;
async function snapshot(){
 if(!env.PLUGGY_CLIENT_ID||!env.PLUGGY_CLIENT_SECRET||!env.PLUGGY_ITEM_ID)throw err('Configure as três credenciais Pluggy no servidor.',503);
 let calls=0;const deadline=Date.now()+70000;
 async function req(path,params={},key=null,body=null){
  if(++calls>40||Date.now()>=deadline)throw err('Consulta excedeu o limite. Nenhum extrato parcial foi salvo.');
  const url=new URL('https://api.pluggy.ai'+path);for(const [k,v] of Object.entries(params))url.searchParams.set(k,v);
  const headers={Accept:'application/json'};if(key)headers['X-API-KEY']=key;if(body)headers['Content-Type']='application/json';
  const res=await fetch(url,{method:body?'POST':'GET',headers,body:body?JSON.stringify(body):undefined,redirect:'error',signal:AbortSignal.timeout(Math.max(1,Math.min(12000,deadline-Date.now())))});
  if(!res.ok)throw err('Pluggy retornou HTTP '+res.status+' em '+(path.startsWith('/items/')?'item':path.split('?')[0])+'. Confira autorização e configuração.');
  return await res.json();
 }
 const auth=await req('/auth',{},null,{clientId:env.PLUGGY_CLIENT_ID,clientSecret:env.PLUGGY_CLIENT_SECRET});const key=auth.apiKey;if(!key)throw err('Pluggy não autorizou a aplicação.');
 const item=await req('/items/'+encodeURIComponent(env.PLUGGY_ITEM_ID),{},key);
 if(item.consentExpiresAt&&Date.parse(item.consentExpiresAt)<=Date.now())throw err('Consentimento expirado. Renove no Meu Pluggy.',409);
 async function pages(path,params){let rows=[];for(let page=1;page<=40;page++){let result=await req(path,{...params,page,pageSize:500},key);if(!Array.isArray(result.results))throw err('Resposta inesperada do Pluggy.');rows.push(...result.results);if(rows.length>20000)throw err('Consulta muito grande.');let last=Number(result.totalPages??1);if(!Number.isFinite(last)||last<0)throw err('Paginação inválida.');if(page>=last)return rows;}throw err('Limite de páginas atingido.')}
 async function cursorPages(path,params){
  let rows=[], query='?'+new URLSearchParams(params).toString(), seenQueries=new Set();
  for(let page=1;page<=40;page++){
   if(seenQueries.has(query))throw err('Cursor repetido na API Pluggy.');
   seenQueries.add(query);
   const result=await req(path+query,{},key);
   if(!Array.isArray(result.results)||!(result.next===null||typeof result.next==='string'))throw err('Resposta paginada inesperada do Pluggy.');
   rows.push(...result.results);if(rows.length>20000)throw err('Consulta muito grande.');
   if(result.next===null)return rows;
   if(!result.next.startsWith('?')||result.next.includes('#'))throw err('Cursor inválido na API Pluggy.');
   query=result.next;
  }throw err('Limite de páginas atingido.');
 }
 const now=new Date();const today=now.toLocaleDateString('sv-SE',{timeZone:'America/Sao_Paulo'});const from=today.startsWith('2027-')?'2027-01-01':today.slice(0,7)+'-01';
 const accounts=[],transactions=[],investments=[],seen=new Set();let investmentStatus='ok';
 for(const a of await pages('/accounts',{itemId:env.PLUGGY_ITEM_ID})){
  if(!['BANK','CREDIT'].includes(a.type)||!a.id)continue;const id=text(a.id,180),currency=text(a.currencyCode||'BRL',10);accounts.push({id,name:text(a.name||'Conta'),type:a.type,balance:number(a.balance),currency});
  for(const t of await cursorPages('/v2/transactions',{accountId:a.id,dateFrom:from,dateTo:today})){
   if(!['CREDIT','DEBIT'].includes(t.type)||t.status==='PENDING'||!t.id)continue;
   const tid=text(id+':'+t.id,220),d=date(t.date),amount=number(t.amountInAccountCurrency??t.amount);if(seen.has(tid)||!d||d<from||d>today||amount===null)continue;seen.add(tid);
   transactions.push({id:tid,accountId:id,description:text(t.description||'Movimentação'),date:d,type:t.type,amount:Math.abs(amount),currency:t.amountInAccountCurrency!=null?currency:text(t.currencyCode||currency,10)});
   if(transactions.length>20000)throw err('Consulta muito grande.');
  }
 }
 if(!accounts.length||accounts.length>100)throw err('Nenhuma conta disponível ou quantidade excedida. Confira o item MeuPluggy.');
 try{for(const i of await cursorPages('/v2/investments',{itemId:env.PLUGGY_ITEM_ID})){if(investments.length>=200)throw err('Muitos investimentos.');investments.push({name:text(i.name||'Investimento'),balance:number(i.balance),currency:text(i.currencyCode||'BRL',10)})}}catch{investmentStatus='unavailable';investments.length=0}
 // Attempt live balance only after the existing snapshot is ready. Never fail the snapshot if this optional API is unavailable.
 let liveAttempts=0;
 for(const a of accounts){
  if(a.type!=='BANK')continue;
  a.balanceStatus='cached';
  a.balanceUpdatedAt=item.lastUpdatedAt||item.lastUpdated||null;
  if(liveAttempts>=3||deadline-Date.now()<15000||calls>=39)continue;
  liveAttempts++;
  try{
   const live=await req('/accounts/'+encodeURIComponent(a.id)+'/balance',{},key);
   const amount=number(live.balance);
   if(amount===null||live.currencyCode!==a.currency||typeof live.updateDateTime!=='string'||!Number.isFinite(Date.parse(live.updateDateTime)))continue;
   a.balance=amount;
   a.balanceUpdatedAt=live.updateDateTime;
   a.balanceStatus='live';
  }catch(e){a.balanceStatus='unavailable';}
 }
 return {schema:'grandline-bank-v1',source:'pluggy',importedAt:now.toISOString(),bankUpdatedAt:item.lastUpdatedAt||item.lastUpdated||null,accounts,transactions,investments,investmentStatus};
}
let busy=false,lastStart=0;
const digest=s=>createHash('sha256').update(s).digest();
async function handle(request){
 const u=new URL(request.url);
 if(request.method==='GET'&&u.pathname==='/bridge')return new Response(BRIDGE,{headers:{...HEAD,'Content-Type':'text/html; charset=utf-8','Content-Security-Policy':"default-src 'none'; script-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'"}});
 if(request.method==='GET'&&u.pathname==='/')return new Response('Grand Line Finance — servidor pessoal. Nenhum dado público.',{headers:{...HEAD,'Content-Type':'text/plain; charset=utf-8'}});
 if(request.method!=='POST'||u.pathname!=='/snapshot')return json({error:'Não encontrado.'},404);
 if(!/^[A-Za-z0-9_-]{32,128}$/.test(env.APP_TOKEN||''))return json({error:'Configure APP_TOKEN no servidor.'},503);
 const bearer=request.headers.get('Authorization')||'';if(!/^Bearer [A-Za-z0-9_-]{32,128}$/.test(bearer)||!timingSafeEqual(digest(bearer.slice(7)),digest(env.APP_TOKEN)))return json({error:'Código de acesso incorreto.'},401);
 if(busy||Date.now()-lastStart<5000)return json({error:'Aguarde alguns segundos antes de sincronizar novamente.'},429);
 busy=true;lastStart=Date.now();
 try{return json(await snapshot())}catch(e){return json({error:e.safe?e.message:'Não foi possível consultar o Pluggy. Tente novamente.'},e.safe?e.status:502)}finally{busy=false}
}
const server=http.createServer(async(req,res)=>{
 try{
 const url=new URL(req.url,'https://grandline.invalid');if(url.origin!=='https://grandline.invalid'){res.writeHead(400);return res.end();}
 if(req.method==='POST'){let size=0;for await(const chunk of req){size+=chunk.length;if(size>4096){res.writeHead(413);return res.end();}}}
 const headers=new Headers();for(const [k,v] of Object.entries(req.headers))if(typeof v==='string')headers.set(k,v);
 const response=await handle(new Request(url,{method:req.method,headers}));res.writeHead(response.status,Object.fromEntries(response.headers));res.end(Buffer.from(await response.arrayBuffer()));
 }catch{if(!res.headersSent)res.writeHead(500,{'Cache-Control':'no-store'});res.end('Erro interno.');}
});
server.listen(Number(env.PORT||10000),'0.0.0.0');
