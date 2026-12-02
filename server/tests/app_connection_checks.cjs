// Run from server: node tests/app_connection_checks.cjs
// Exercises actual app recovery code with mocked React/native services and a controlled clock.
const fs=require('node:fs'),path=require('node:path'),Module=require('node:module'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'../../app');
const ts=require(root+'/node_modules/typescript');
const resolve=Module._resolveFilename;
Module._resolveFilename=function(name,...args){return resolve.call(this,name.startsWith('@/')?path.join(root,'src',name.slice(2)):name,...args)};
for(const ext of ['.ts','.tsx'])require.extensions[ext]=(mod,file)=>mod._compile(ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX,esModuleInterop:true}}).outputText,file);
const connection=require(root+'/src/api/connection.ts');
const originalLoad=Module._load,originalNow=Date.now,originalInterval=global.setInterval,originalClear=global.clearInterval;
let clock=10000,timers=new Set(),cleanups=[],refs=[],boxes=[],calls=[],fail=false,passed=0;
function check(name,fn){fn();console.log('PASS '+(++passed)+': '+name)}
const react={useRef(value){const ref={current:value};refs.push(ref);return ref},useState(value){const box={value};boxes.push(box);return [value,next=>{box.value=typeof next==='function'?next(box.value):next}]},useEffect(fn){const cleanup=fn();if(cleanup)cleanups.push(cleanup)},useLayoutEffect(fn){fn()},useSyncExternalStore(subscribe,get){return get()}};
Module._load=function(name,...args){
 if(name==='react')return react;
 if(name==='react/jsx-runtime')return {jsx:(type,props)=>({type,props}),jsxs:(type,props)=>({type,props}),Fragment:'fragment'};
 if(name==='react-native')return {AppState:{currentState:'active',addEventListener:()=>({remove(){}})},Pressable:'Pressable',Text:'Text',View:'View',StyleSheet:{create:x=>x}};
 if(name==='react-native-safe-area-context')return {useSafeAreaInsets:()=>({top:24})};
 if(name==='@/api/config')return {USE_MOCK:false};
 if(name==='@/api/client')return {adminRequest:async(method,url,body)=>{calls.push({method,url,body});return method==='POST'?{attempted:true,check:{recovered:!fail,method:fail?'persistent fault':'channel reset verified'}}:{ok:true}}};
 if(name==='@/api/vehicles')return {clearMissionCache(){}};
 if(name==='@/api/networkReports')return {flushRecoveryReports:async()=>{},queueRecoveryReport(){}};
 if(name==='@/remote')return {fetchVehicles:async()=>[]};
 if(name==='@/store/auth')return {useAuth:()=>({manager:{userId:'manager1'}})};
 if(name==='@/store/notifications')return {useNotifications:()=>({refresh:async()=>true})};
 if(name==='@/store/toast')return {useToast:()=>({showToast(){}})};
 return originalLoad.call(this,name,...args);
};
Date.now=()=>clock;global.setInterval=fn=>{timers.add(fn);return fn};global.clearInterval=id=>timers.delete(id);
const {NetworkBoundary}=require(root+'/src/components/NetworkBoundary.tsx');
function mount(){clock=10000;calls=[];refs=[];boxes=[];NetworkBoundary({children:null});connection.requestResponded(connection.beginRequest(),200,3000)}
function tick(ms){clock=10000+ms;for(const fn of [...timers])fn()}
const settle=()=>new Promise(setImmediate);
function cleanup(){for(const fn of cleanups.splice(0))fn();timers.clear()}
(async()=>{try{
 mount();tick(4999);check('no automatic attempt before 5 seconds',()=>assert.equal(calls.length,0));
 tick(5000);await settle();check('5 seconds starts automatic recovery',()=>assert.equal(calls.find(x=>x.method==='POST').body.trigger,'client_idle_timeout'));
 check('all recovery stages verified',()=>{assert.ok(boxes[0].value.every(x=>x.status==='passed'));assert.equal(boxes[1].value.ok,true)});
 tick(20000);await settle();check('success does not start duplicate recovery',()=>assert.equal(calls.filter(x=>x.method==='POST').length,1));cleanup();
 mount();tick(2000);refs[0].current();await settle();tick(5000);await settle();check('manual click wins and prevents automatic duplicate',()=>{const posts=calls.filter(x=>x.method==='POST');assert.equal(posts.length,1);assert.equal(posts[0].body.trigger,'client_reconnect_button')});cleanup();
 fail=true;mount();tick(5000);await settle();check('failed automatic attempt preserves failure stage and result',()=>{assert.equal(boxes[1].value.ok,false);assert.equal(boxes[0].value.find(x=>x.key==='repair').status,'failed')});
 tick(30000);await settle();check('failure does not automatically retry forever',()=>assert.equal(calls.filter(x=>x.method==='POST').length,1));
 fail=false;refs[0].current();await settle();check('manual retry after automatic failure succeeds',()=>assert.equal(boxes[1].value.ok,true));cleanup();
 connection.resetConnection();connection.requestResponded(connection.beginRequest(),200,3012);check('actual 3-second RTT stored',()=>assert.equal(connection.getConnection().latencyMs,3012));
 connection.requestResponded(connection.beginRequest(),200,2,false);check('fast control endpoint does not overwrite business RTT',()=>assert.equal(connection.getConnection().latencyMs,3012));
 const slow=connection.beginRequest(),fast=connection.beginRequest();connection.requestResponded(fast,200,30);connection.requestResponded(slow,200,3500);check('late older response cannot replace fresh RTT',()=>assert.equal(connection.getConnection().latencyMs,30));
 console.log('TOTAL '+passed+' timer/manual-priority/RTT checks passed (mock services and clock; not native UI)');
}finally{cleanup();Date.now=originalNow;global.setInterval=originalInterval;global.clearInterval=originalClear;Module._load=originalLoad}})().catch(e=>{console.error(e);process.exitCode=1});
