/* 履修ガチ勢: university Google Workspace login and revision-safe multi-device sync.
   The account UI is shown ONLY on mypage.html. The page keeps its original colors.
   University passwords are entered on Google's site, never on this application. */
(()=>{'use strict';
const KEYS=['history','rishuDisplayName','rishuAvatarData','rishuTimetableV3',
 'lecturePlanPeriodsV2','qualificationPlansV2','lectureCandidates','licensePlans','licenseCompleted'];
const OWNER='rishuSyncOwnerV2',REV='rishuSyncRevisionV2',BASE='rishuSyncBaselineV2';
const nativeSet=Storage.prototype.setItem,nativeRemove=Storage.prototype.removeItem;
let logged=false,ready=false,uid='',email='',revision=0,baseline='';
let timer=null,working=false,queued=false,conflict=null,ui=null,checking=false;
const toText=v=>v==null?'':String(v);
function state(){const result={};for(const key of KEYS){const value=localStorage.getItem(key);if(value!==null)result[key]=value}return result}
function snapshot(obj){return JSON.stringify(obj)}
function persistMeta(stateString,version){revision=version;baseline=stateString;
 nativeSet.call(localStorage,OWNER,uid);nativeSet.call(localStorage,REV,String(version));nativeSet.call(localStorage,BASE,stateString)}
function status(text){if(ui)ui.status.textContent=text}
function message(text){if(ui)ui.message.textContent=text}
function fail(text){status('同期エラー');message(text)}
async function api(path,data){const opts={credentials:'same-origin',cache:'no-store'};
 if(data!==undefined){opts.method='POST';opts.headers={'Content-Type':'application/json'};opts.body=JSON.stringify(data)}
 const response=await fetch('/api/'+path,opts);let content={};try{content=await response.json()}catch{}
 if(!response.ok){const e=new Error(content.error||'サーバーに接続できませんでした');e.status=response.status;e.details=content;throw e}
 return content}
function apply(remote){let changed=false;for(const key of KEYS){const old=localStorage.getItem(key);
  if(Object.prototype.hasOwnProperty.call(remote,key)){
   if(old!==remote[key]){nativeSet.call(localStorage,key,remote[key]);changed=true}}
  else if(old!==null){nativeRemove.call(localStorage,key);changed=true}}
 return changed}
function notifyAndReload(changed){if(changed)location.reload();else document.dispatchEvent(new CustomEvent('rishu:datachange'))}
function resetAccountUI(){if(!ui)return;ui.signedIn.hidden=!logged;ui.signIn.hidden=logged;
 ui.email.textContent=logged?email:'';if(logged)ui.google.replaceChildren()}
function showConflict(remote){conflict=remote;status('確認が必要');if(!ui)return;
 ui.conflict.hidden=false;ui.message.textContent='この端末と別の端末で異なる変更が見つかりました。どちらを残すか選んでください。';}
function hideConflict(){conflict=null;if(ui)ui.conflict.hidden=true}
async function postState(obj,baseRevision){const result=await api('state',{state:obj,baseRevision});
 persistMeta(snapshot(obj),result.revision);status('同期済み');return result}
async function upload(){if(!logged||!ready||conflict)return;if(working){queued=true;return}
 working=true;try{const latest=state(),text=snapshot(latest);if(text===baseline){status('同期済み');return}
  status('同期中…');await postState(latest,revision)}catch(e){if(e.status===409){
   const server=await api('state');showConflict({state:server.state||{},revision:server.revision||0})
  }else fail(e.message)}finally{working=false;
  if(queued&&!conflict){queued=false;schedule()}}}
function schedule(){if(!logged||!ready||conflict)return;status('同期中…');
 clearTimeout(timer);timer=setTimeout(()=>{upload().catch(e=>fail(e.message))},600)}
// Original timetable, diagnosis, rankings and profile scripts write to localStorage.
// Observe those writes without changing their calculations or UI implementation.
Storage.prototype.setItem=function(key,value){const old=this.getItem(key);nativeSet.call(this,key,value);
 if(this===localStorage&&KEYS.includes(key)&&old!==toText(value))schedule()};
Storage.prototype.removeItem=function(key){const exists=this.getItem(key)!==null;nativeRemove.call(this,key);
 if(this===localStorage&&KEYS.includes(key)&&exists)schedule()};
window.addEventListener('storage',e=>{if(e.storageArea===localStorage&&KEYS.includes(e.key))schedule()});
async function initialSync(){const server=await api('state');const remote=server.state||{},remoteRev=server.revision||0;
 const local=state(),localText=snapshot(local),remoteText=snapshot(remote),owner=localStorage.getItem(OWNER);
 const baseVersion=Number(localStorage.getItem(REV)||'0');const baseString=localStorage.getItem(BASE);
 // A different user's cached data must NEVER be uploaded to this user.
 if(owner!==uid){
  // A newly created database can give the SAME student a new internal ID.
  // Never silently erase local records or transfer another user's records.
  if(owner&&Object.keys(local).length&&localText!==remoteText){
    nativeSet.call(localStorage,'rishuAccountSwitchBackupV1',localText);
    showConflict({state:remote,revision:remoteRev});
    message('以前のアカウントの端末内記録が残っています。記録を残すなら「この端末の記録で上書き」、新しいアカウントの記録に戻すなら「クラウドの記録を使用」を選んでください。');
    return;
  }
  if(!owner&&remoteRev===0&&Object.keys(local).length){await postState(local,0);return}
  // Cloud state takes precedence on a new device; never lose local anonymous changes silently.
  if(!owner&&Object.keys(local).length&&localText!==remoteText){
    nativeSet.call(localStorage,'rishuAnonymousBackupV1',localText);
    message('この端末の以前の記録はバックアップして、アカウントの記録を読み込みました。')}
  const changed=apply(remote);persistMeta(remoteText,remoteRev);notifyAndReload(changed);return}
 if(baseString!==null&&localText!==baseString){
  if(remoteText===localText){persistMeta(localText,remoteRev);status('同期済み');return}
  if(remoteRev===baseVersion){await postState(local,remoteRev);return}
  showConflict({state:remote,revision:remoteRev});return}
 const changed=apply(remote);persistMeta(remoteText,remoteRev);notifyAndReload(changed)}
async function checkUpdates(){if(!logged||!ready||checking||working||conflict||document.visibilityState==='hidden')return;
 checking=true;try{if(snapshot(state())!==baseline){schedule();return}
  const remote=await api('state');if(remote.revision!==revision){const changed=apply(remote.state||{});
   persistMeta(snapshot(remote.state||{}),remote.revision||0);status('同期済み');notifyAndReload(changed)}}
 catch(e){fail(e.message)}finally{checking=false}}
window.addEventListener('focus',()=>{checkUpdates().catch(()=>{})});
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')checkUpdates().catch(()=>{})});
function el(tag,cls,txt){const element=document.createElement(tag);if(cls)element.className=cls;
 if(txt!==undefined)element.textContent=txt;return element}
function button(text,callback,cls){const b=el('button',cls,text);b.type='button';b.addEventListener('click',callback);return b}
function mount(){const panel=el('section','rishu-account-panel');panel.append(el('h2','', 'アカウント・端末間同期'));
 panel.append(el('p','rishu-note','名桜大学のGoogleアカウントを使ってログインできます。ログイン後は同じアカウントの記録をPCとスマホで共有します。'));
 const indicator=el('p','rishu-sync-status','認証状態を確認しています…');panel.append(indicator);
 const signIn=el('div','rishu-auth-login');signIn.hidden=true;
 signIn.append(el('p','rishu-note','対象：@mail.meio-u.ac.jp（大学で配付されたパスワードはGoogleの公式画面で入力します）'));
 const google=el('div','rishu-google-auth');signIn.append(google);
 const signedIn=el('div','rishu-auth-logged');signedIn.hidden=true;
 signedIn.append(el('p','rishu-note','ログイン中の大学メールアドレス'));
 const address=el('strong','rishu-account-address');signedIn.append(address);
 signedIn.append(el('p','rishu-note','普段は自動でログイン状態を維持します。長期間使わなかった場合や大学側で追加確認が必要な場合は再認証されます。'));
 const logout=button('ログアウト',async()=>{try{await api('logout',{});logged=false;ready=false;clearTimeout(timer);
  if(window.google?.accounts?.id?.disableAutoSelect)window.google.accounts.id.disableAutoSelect();
  for(const key of KEYS.concat([OWNER,REV,BASE,'rishuLastSyncedStateV4']))nativeRemove.call(localStorage,key);
  location.reload()}catch(e){message(e.message)}},'rishu-account-logout');signedIn.append(logout);
 const conflictBox=el('div','rishu-sync-conflict');conflictBox.hidden=true;
 conflictBox.append(el('p','rishu-note','別端末と変更が重なっています。クラウド側の記録を選ぶか、この端末側の記録で置き換えるか選択してください。'));
 const cloud=button('クラウドの記録を使用',()=>{if(!conflict)return;
  const changed=apply(conflict.state);persistMeta(snapshot(conflict.state),conflict.revision);hideConflict();
  status('同期済み');notifyAndReload(changed)},'rishu-account-choice');
 const local=button('この端末の記録で上書き',async()=>{if(!conflict)return;
  if(!confirm('別の端末で保存された変更が失われます。この端末の記録で上書きしますか？'))return;
  try{await postState(state(),conflict.revision);hideConflict();message('この端末の記録を同期しました。')}
  catch(e){if(e.status===409){const newest=await api('state');showConflict({state:newest.state||{},revision:newest.revision||0})}
   else fail(e.message)}},'rishu-account-choice');conflictBox.append(cloud,local);
 const msg=el('p','rishu-profile-message');panel.append(signIn,signedIn,conflictBox,msg);
 (document.querySelector('main')||document.body).append(panel);
 return {signIn,signedIn,google,email:address,status:indicator,message:msg,conflict:conflictBox}}
async function setupGoogle(conf){if(!ui||logged)return;
 if(!conf.googleClientId){message('管理者によるGoogleログイン設定がまだ完了していません。');return}
 const script=document.createElement('script');script.src='https://accounts.google.com/gsi/client';script.async=true;
 script.onload=()=>{if(!window.google?.accounts?.id){message('Googleの認証画面を読み込めませんでした。');return}
  google.accounts.id.initialize({client_id:conf.googleClientId,auto_select:false,callback:async response=>{
   if(!response.credential)return message('Googleから認証情報を受け取れませんでした。');
   try{message('大学アカウントを確認しています…');await api('google',{credential:response.credential});
    const me=await api('me');
    if(!me.authenticated){
      let detail='ログイン状態を確認できませんでした';
      try{
        const diagnostic=await api('session-check');
        if(diagnostic.reason==='cookie_missing')detail='ログインCookieがブラウザから送信されていません。localhost:8000で開き、サイトのCookie許可を確認してください。';
        else if(diagnostic.reason==='session_unknown')detail='Cookieは届いていますが、サーバーのログイン記録と一致しません。Pythonサーバーを再起動して再ログインしてください。';
        else if(diagnostic.reason==='session_expired')detail='セッションの有効期限が切れています。もう一度ログインしてください。';
        else if(diagnostic.reason==='account_unverified')detail='大学アカウントの確認状態に問題があります。';
      }catch(_){/* No diagnostic endpoint on older deployed servers. */}
      throw Error(detail);
    }
    logged=true;uid=me.user.id;email=me.user.email;resetAccountUI();await initialSync();
    ready=true;status('同期済み');message('ログインしました。')}
   catch(e){fail(e.message)}}});
  google.accounts.id.renderButton(ui.google,{type:'standard',theme:'outline',size:'large',text:'signin_with',shape:'rectangular',width:280})};
 script.onerror=()=>message('Googleの認証画面を読み込めませんでした。ネット接続を確認してください。');
 document.head.append(script)}
async function init(){ui=location.pathname.endsWith('/mypage.html')?mount():null;
 try{const me=await api('me');logged=!!me.authenticated;
  if(logged){uid=me.user.id;email=me.user.email;resetAccountUI();await initialSync();
   ready=true;if(!conflict)status('同期済み');return}
  resetAccountUI();status('未ログイン（この端末に保存中）');
  if(ui){const conf=await api('config');await setupGoogle(conf)}}
 catch(e){fail('同期サーバーに接続できません。付属のPythonサーバーから起動してください。 '+e.message)}}
window.RishuAccount={init,schedule,upload,checkUpdates};
})();
