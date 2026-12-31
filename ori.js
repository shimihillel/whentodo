/* Optional, outbound-only feed. No calls off-device until the owner opts in.
   Item data and v1 backups retain their original shape. */
window.Ori=(()=>{
  'use strict';
  const base='https://bbodgivixljgziqafjaj.supabase.co';
  const publicKey='sb_publishable_S5gnFEsSY_7Do9FL66dktw_CREfFKqz'; // Browser publishable key, not a read or write credential.
  const endpoint=base+'/functions/v1/matai-ori';
  const metaKey='ori.updated.v1', pairKey='ori.pair.v1';
  const el=id=>document.getElementById(id);
  let busy=false, pending=false, retry=0, timer, working=false, lastError='', ownerBusy=false;
  // Resolve on commit, not on request success. Read all related keys in one transaction.
  function modify(keys,fn){
    return new Promise((resolve,reject)=>{
      const tx=db.transaction('data','readwrite'), s=tx.objectStore('data');
      let result, cause;
      tx.oncomplete=()=>resolve(result);
      tx.onabort=()=>reject(cause||tx.error||Error('local'));
      const gets=keys.map(k=>s.get(k));
      gets[gets.length-1].onsuccess=()=>{
        try{result=fn(s,...gets.map(g=>g.result))}
        catch(e){cause=e;tx.abort()}
      };
    });
  }
  function stamp(items,cats,prev,previousCats,dates){
    const before=new Map((prev||[]).map(i=>[i.id,i])),old=new Map(dates||[]);
    const names=arr=>new Map((arr||[]).map(c=>[c.id,c.name]));
    const was=names(previousCats), now=names(cats), time=new Date().toISOString();
    return items.map(i=>{
      const other=before.get(i.id);
      const same=old.has(i.id)&&other&&was.get(other.categoryId)===now.get(i.categoryId)&&
        (i===other||sameItem(i,other));
      return [i.id,same?old.get(i.id):time];
    });
  }
  function sameItem(a,b){
    // Compare photos directly, never serialize the photo history into a second large string.
    const {history:ah=[],leadDays:al=0,...ai}=a,{history:bh=[],leadDays:bl=0,...bi}=b;
    if(al!==bl)return false;
    if(ah.length!==bh.length||JSON.stringify(ai)!==JSON.stringify(bi))return false;
    return ah.every(({image,...row},n)=>{
      const {image:old,...prev}=bh[n];
      return image===old&&JSON.stringify(row)===JSON.stringify(prev);
    });
  }
  async function save(){
    const items=structuredClone(state.items),cats=structuredClone(state.cats);
    const enabled=await modify(['items','cats',metaKey,pairKey],(s,prev,pc,dates,link)=>{
      s.put(items,'items');s.put(cats,'cats');
      s.put(stamp(items,cats,prev,pc,dates),metaKey);
      return !!link;
    });
    if(enabled)request();
  }
  function project(items,cats,dates){
    const updated=new Map(dates), categories=new Map(cats.map(c=>[c.id,c.name]));
    return items.map(i=>{
      const n=i.frequency?Number(i.frequency.n):null, unit=i.frequency?.unit||null;
      const single={days:'כל יום',weeks:'כל שבוע',months:'כל חודש',years:'כל שנה'};
      const frequency=n===null?null:n===1?single[unit]:'כל '+n+' '+unitHe(unit,n);
      return {id:i.id,name:i.name,category:categories.get(i.categoryId)||'ללא קטגוריה',
        lastDone:latest(i)?.date||null,frequency,frequencyValue:n,frequencyUnit:unit,
        nextDueDate:nextDate(i),leadDays:i.leadDays??0,paused:!!i.paused,notes:i.generalNote||'',updatedAt:updated.get(i.id)};
    });
  }
  // Always publish the committed snapshot, even when another tab triggered a refresh.
  async function take(){
    return modify([pairKey,'items','cats',metaKey],(s,link,items,cats,dates)=>{
      if(!link)return null;
      if(!Array.isArray(items)||!Array.isArray(dates)||(!items.length&&dates.length))throw Error('local');
      link.seq++;s.put(link,pairKey);
      return {key:link.key,body:{action:'sync',seq:link.seq,items:project(items,cats||DEFAULT_CATS,dates)}};
    });
  }
  async function post(path,body,headers={}){
    const ac=new AbortController(),timeout=setTimeout(()=>ac.abort(),16000);
    try{
      const raw=JSON.stringify(body);
      const res=await fetch(base+path,{method:'POST',redirect:'error',cache:'no-store',credentials:'omit',
        referrerPolicy:'no-referrer',signal:ac.signal,keepalive:raw.length<14000,
        headers:{'Content-Type':'application/json',...headers},body:raw});
      const data=await res.json().catch(()=>null);
      if(!res.ok||!data)throw Error(String(res.status));
      return data;
    }finally{clearTimeout(timeout)}
  }
  const upload=(key,body)=>post('/functions/v1/matai-sync',body,{Authorization:'Bearer '+key});
  function request(){
    pending=true;clearTimeout(timer);
    if(!busy)void run();
  }
  async function run(){
    busy=true;pending=false;
    try{
      const packet=await take();
      if(!packet)return;
      working=true;lastError='';statusUI();
      const result=await upload(packet.key,packet.body);
      if(result.seq!==packet.body.seq||!Number.isFinite(Date.parse(result.syncedAt)))throw Error('bad');
      await modify([pairKey],(s,link)=>{
        if(link?.key===packet.key&&(!link.ack||link.ack<result.seq)){
          link.syncedAt=result.syncedAt;link.ack=result.seq;s.put(link,pairKey);
        }
      });
      retry=0;
    }catch(e){
      lastError=e.message;
      if(!['400','401','403','413','409','local'].includes(lastError)){
        timer=setTimeout(request,Math.min(60000,2500*2**Math.min(retry++,5)));
      }
    }finally{
      working=false;busy=false;statusUI();
      if(pending)request();
    }
  }
  function start(){
    el('oriMenu').hidden=false;
    modify([metaKey,pairKey],(s,dates,link)=>{
      const known=new Map(dates);
      if(!dates||state.items.some(i=>!known.has(i.id)))s.put(stamp(state.items,state.cats,state.items,state.cats,dates),metaKey);
      return !!link;
    }).then(enabled=>{if(enabled)request()}).catch(()=>{lastError='local'});
    window.addEventListener('online',request);
    window.addEventListener('pageshow',e=>{if(e.persisted)request()});
    document.addEventListener('visibilitychange',()=>{if(!document.hidden)request()});
  }
  function randomKey(prefix){
    return 'mat_'+prefix+'_'+Array.from(crypto.getRandomValues(new Uint8Array(32)),b=>b.toString(16).padStart(2,'0')).join('');
  }
  async function digest(key){
    const value=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(key));
    return Array.from(new Uint8Array(value),b=>b.toString(16).padStart(2,'0')).join('');
  }
  const auth=(path,data)=>post('/auth/v1/'+path,data,{apikey:publicKey});
  async function pair(jwt){
    const key=randomKey('w'), p_writer=await digest(key);
    const send=p_replace=>post('/rest/v1/rpc/matai_pair',{p_writer,p_replace},{apikey:publicKey,Authorization:'Bearer '+jwt});
    let result=await send(false);
    if(result.error==='already_paired'){
      const count=(await getData('items'))?.length||0;
      if(!count){throw Error('empty')}
      if(!confirm('כבר יש מכשיר מחובר. להחליף אותו ברשימה שבמכשיר הזה ('+count+' פריטים)? המפתח הקודם יבוטל והעותק בענן יוחלף.'))return;
      result=await send(true);
    }
    if(!result.ok)throw Error('pair');
    await modify([pairKey],s=>s.put({key,seq:0},pairKey));
    lastError='';request();
    await open();
  }
  function parseLink(raw){
    let u;
    try{u=new URL(raw.trim())}catch{throw Error('link')}
    const token_hash=u.searchParams.get('token')||u.searchParams.get('token_hash'),type=u.searchParams.get('type');
    if(u.origin!==base||u.pathname!=='/auth/v1/verify'||u.username||u.password||
        !/^[a-zA-Z0-9_-]{20,200}$/.test(token_hash||'')||!['email','magiclink','signup'].includes(type))throw Error('link');
    return {type,token_hash};
  }
  const title='<div class="sheet-head"><h2>חיבור לאורי</h2><button class="icon-btn" onclick="closeSheet()">×</button></div>';
  const feedback='<p id="oriFeedback" class="oriFeedback" role="status"></p>';
  function say(text){if(el('oriFeedback'))el('oriFeedback').textContent=text}
  const errors={
    'empty':'אין כאן פריטים. כדי להגן על הרשימה שכבר בענן, הפעילי את החיבור במכשיר שבו נמצאים הפריטים.',
    'link':'הקישור לא מתאים. העתיקי את קישור הכניסה האחרון שקיבלת במייל.',
    '429':'היו הרבה ניסיונות בזמן קצר. נסי שוב מאוחר יותר.',
    'local':'לא הצלחנו לקרוא את הנתונים המקומיים. הסנכרון נעצר.',
    '413':'הרשימה גדולה מדי לשליחה. הנתונים נשמרו במכשיר.'
  };
  async function action(fn,fallback){
    if(ownerBusy)return;
    ownerBusy=true;
    const sheet=el('sheet');
    const controls=[...sheet.querySelectorAll('.oriArea button')].filter(b=>!b.disabled);
    controls.forEach(b=>b.disabled=true);say('רק רגע…');
    try{await fn();if(el('oriFeedback')?.textContent==='רק רגע…')say('')}
    catch(e){say(errors[e.message]||fallback||'לא הצלחנו להתחבר. בדקי את החיבור ונסי שוב.')}
    finally{ownerBusy=false;controls.forEach(b=>b.disabled=false);statusUI()}
  }
  async function login(byLink){
    const email=el('oriEmail').value.trim(),pass=el('oriPassword').value,link=el('oriLink').value;
    el('oriPassword').value=el('oriLink').value='';
    const session=byLink?await auth('verify',parseLink(link)):await auth('token?grant_type=password',{email,password:pass});
    if(!session?.access_token)throw Error('login');
    // Never store the owner's access token, refresh token or password.
    try{await pair(session.access_token)}
    finally{
      void fetch(base+'/auth/v1/logout?scope=local',{method:'POST',cache:'no-store',redirect:'error',credentials:'omit',
        headers:{apikey:publicKey,Authorization:'Bearer '+session.access_token}}).catch(()=>{});
    }
  }
  function setup(count){
    openSheet(title+'<div class="oriArea"><div class="oriCard"><b>החיבור כבוי</b>'+
      '<p>בהפעלה יישלחו לענן השמות, הקטגוריות, המועדים, התדירות, מספר הימים להקדמת המשימה, מצב ההשהיה וההערות הכלליות של כל הפריטים. תמונות והערות מרישומי ביצוע יישארו במכשיר.</p></div>'+
      '<p>היכנסי פעם אחת עם החשבון של ״שימי תעשי״ במכשיר שבו את מנהלת את הרשימה. לאורי תהיה גישה לקריאה בלבד אחרי שתמסרי לו מפתח.</p>'+
      '<form id="oriLogin"><div class="field"><label>כתובת מייל</label><input type="email" id="oriEmail" dir="ltr" autocomplete="username" required></div>'+
      '<div class="field"><label>סיסמה</label><input id="oriPassword" type="password" dir="ltr" autocomplete="current-password" required></div>'+
      '<button class="primary" type="submit">כניסה והפעלת סנכרון ('+count+' פריטים)</button></form>'+
      '<details id="oriOther"><summary>כניסה עם קישור במייל</summary><p>הזיני את המייל למעלה. אחרי קבלת המייל, העתיקי את הקישור בלחיצה ארוכה בלי לפתוח אותו.</p>'+
      '<button class="secondary" id="oriMail">שליחת קישור כניסה</button>'+
      '<div class="field"><label>קישור שקיבלת במייל</label><input id="oriLink" type="password" dir="ltr" autocomplete="off"></div>'+
      '<button class="primary" id="oriVerify">אימות והפעלת סנכרון</button></details>'+feedback+'</div>');
    el('oriLogin').onsubmit=e=>{e.preventDefault();action(()=>login(false),'החיבור לא הושלם. בדקי את המייל והסיסמה של ״שימי תעשי״ או נסי כניסה עם קישור.')};
    el('oriMail').onclick=()=>{if(!el('oriEmail').reportValidity()){say('השלימי את המייל למעלה.');return}
      action(async()=>{
        await auth('otp?redirect_to='+encodeURIComponent('https://shimihillel.github.io/shimitaasi/'),{email:el('oriEmail').value.trim(),create_user:false});
        say('אם המייל רשום, יגיע אליו קישור. העתיקי אותו והדביקי כאן.');
      })};
    el('oriVerify').onclick=()=>action(()=>login(true),'לא הצלחנו לאמת את הקישור. ודאי שהעתקת את הקישור האחרון ושעוד לא פתחת אותו.');
  }
  async function statusUI(){
    const section=el('oriStatus');if(!section)return;
    const link=await getData(pairKey);if(!link||!section.isConnected)return;
    const stamp=link.syncedAt?new Date(link.syncedAt).toLocaleString('he-IL',{dateStyle:'short',timeStyle:'short'}):'טרם הושלם';
    el('oriStamp').textContent='סנכרון אחרון · '+stamp;
    const issue=el('oriIssue');
    issue.disabled=ownerBusy||!link.syncedAt||working||!!lastError||link.seq!==link.ack;
    issue.textContent=link.issued?'החלפת מפתח הקריאה':'יצירת מפתח קריאה לאורי';
    section.textContent=working?'מסנכרנת…':lastError==='401'?'החיבור כבר אינו תקף. נתקי והתחברי מחדש.':
      lastError==='409'?'נשלחה גרסה ישנה. נסי לסנכרן שוב.':lastError==='400'?'אחד הפריטים לא תקין. הסנכרון נעצר.':
      lastError?(errors[lastError]||'ממתינה לחיבור. השינויים שמורים במכשיר.'):
      link.ack===link.seq?'הרשימה מסונכרנת':'ממתינה לסנכרון';
    el('oriSync').disabled=working;
  }
  async function issue(){
    const link=await getData(pairKey);
    if(link.issued&&!confirm('המפתח הקודם יפסיק לפעול מיד. ליצור מפתח חדש?'))return;
    const token=randomKey('r');
    const result=await upload(link.key,{action:'issue',digest:await digest(token)});
    if(!result.ok)throw Error('issue');
    await modify([pairKey],(s,v)=>{if(v?.key===link.key){v.issued=true;s.put(v,pairKey)}});
    if(!el('oriToken')||el('overlay').classList.contains('hidden'))return;
    el('oriToken').type='password';el('oriToken').value=token;el('oriKeyArea').hidden=false;
    el('oriKeyArea').scrollIntoView({block:'nearest'});
  }
  async function disconnect(){
    const link=await getData(pairKey);
    if(!link||!confirm('לבטל את הגישה של אורי ולמחוק את העותק בענן? כל הפריטים יישארו במכשיר.'))return;
    try{const result=await upload(link.key,{action:'revoke'});if(!result.ok)throw Error('revoke')}
    catch(e){if(e.message!=='401')throw e}
    await modify([pairKey],(s,v)=>{if(v?.key===link.key)s.delete(pairKey)});
    clearTimeout(timer);pending=false;lastError='';closeSheet();toast('החיבור נותק. הרשימה נשארה במכשיר.');
  }
  async function copy(id){
    try{await navigator.clipboard.writeText(el(id).value);say('הועתק. הדביקי בהגדרות החיבור המאובטח של Muse.')}
    catch{if(id==='oriToken')el(id).type='text';el(id).focus();el(id).select();say('בחרי בהעתקה מהשדה המסומן.')}
  }
  function clear(){
    for(const id of ['oriToken','oriLink','oriPassword'])if(el(id))el(id).value='';
    if(el('oriKeyArea'))el('oriKeyArea').hidden=true;
  }
  async function open(){
    const link=await getData(pairKey);
    if(!link)return setup(state.items.length);
    openSheet(title+'<div class="oriArea"><div class="oriCard"><b id="oriStatus" role="status"></b><p id="oriStamp"></p></div>'+
      '<p>המכשיר הזה שולח עדכון בכל שינוי ברשימה ובכל פתיחה של האפליקציה. אורי יוכל לקרוא גם את ההערות הכלליות.</p>'+
      '<button class="secondary" id="oriSync">סנכרון עכשיו</button>'+
      '<div class="field"><label>כתובת לקריאה ב־GET</label><textarea id="oriURL" rows="2" readonly dir="ltr">'+endpoint+'</textarea></div>'+
      '<button class="secondary" id="oriCopyURL">העתקת הכתובת</button>'+
      '<button class="primary" id="oriIssue" disabled>יצירת מפתח קריאה לאורי</button>'+
      '<div id="oriKeyArea" hidden><div class="field"><label>מפתח קריאה להעתקה</label><input type="password" dir="ltr" readonly autocomplete="off" id="oriToken"></div>'+
      '<p>המפתח מוצג רק עד לסגירת החלון. הדביקי אותו בשדה הסודי של Bearer ב־Muse. שמרי אותו מחוץ לצ׳אט.</p>'+
      '<button class="primary" id="oriCopy">העתקת המפתח</button></div>'+feedback+
      '<button class="danger-btn" id="oriRevoke">ניתוק ומחיקת העותק בענן</button></div>');
    el('oriCopy').onclick=()=>copy('oriToken');
    el('oriCopyURL').onclick=()=>copy('oriURL');
    el('oriSync').onclick=request;
    el('oriIssue').onclick=()=>action(issue);
    el('oriRevoke').onclick=()=>action(disconnect,'הניתוק לא אושר בשרת. הגישה עשויה להישאר פעילה עד שתנסי שוב עם חיבור לרשת.');
    await statusUI();
  }
  return {start,save,open,clear};
})();
