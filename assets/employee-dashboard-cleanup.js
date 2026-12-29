/* ACC Schedule Manager - employee/personal dashboard cleanup */
(function(){
'use strict';
const VERSION='2026.08.14.1';
console.info(`[ACC Schedule Manager] employee dashboard cleanup loaded: ${VERSION}`);

function role(){try{return currentProfile?.role||''}catch(_){return''}}
function isPersonalRole(){return ['provider','external','manager','staff','medical_director'].includes(role())}

function cleanTopbar(){
  if(!isPersonalRole())return;
  const holder=document.querySelector('.topbar-user');
  if(!holder)return;
  [...holder.children].forEach(el=>{
    if(el.id==='accMobileMenuButton'||el.id==='accountRequestBell'||el.id==='premiumProfile')return;
    if(el.classList?.contains('user-name')||el.classList?.contains('role-badge')){el.style.display='none';return;}
    if(el.tagName==='BUTTON'||el.id==='compactAdminMenuWrap')el.style.setProperty('display','none','important');
  });
}

function scrollToWorkflow(){
  const target=document.getElementById('workflowPanel')||document.querySelector('.schedule-header');
  if(target)target.scrollIntoView({behavior:'smooth',block:'start'});
}
function scrollToQuarter(){
  const target=document.getElementById('quarterNavigator');
  if(target)target.scrollIntoView({behavior:'smooth',block:'start'});
}

function actionCard(card,handler,label){
  if(!card)return;
  card.classList.add('acc-stat-card-actionable');
  card.setAttribute('role','button');
  card.setAttribute('tabindex','0');
  card.setAttribute('aria-label',label);
  card.onclick=handler;
  card.onkeydown=e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();handler();}};
}

function improveCards(){
  if(!['provider','external'].includes(role()))return;
  const strip=document.getElementById('accDashboardStrip');
  if(!strip)return;
  const cards=[...strip.querySelectorAll('.acc-stat-card')];
  if(!cards.length)return;

  if(role()==='provider'){
    if(cards[0]){
      actionCard(cards[0],()=>window.openOpenShifts?.(),'Open Additional Shifts');
      const sub=cards[0].querySelector('.acc-stat-sub');
      if(sub)sub.textContent='Tap to browse shifts';
    }
    if(cards[1]){
      actionCard(cards[1],()=>window.openMySchedule?.(),'Open My Schedule');
      const sub=cards[1].querySelector('.acc-stat-sub');
      if(sub)sub.textContent='Tap to view your schedule';
    }
    if(cards[2]){
      /* Third provider card is My After-Hours Call (Week status only in
         view-as, where this pass never runs). */
      actionCard(cards[2],()=>window.openMyCriticalLabs?.(),'Open My After-Hours Call');
      const sub=cards[2].querySelector('.acc-stat-sub');
      if(sub)sub.textContent='Tap to view your coverage weeks';
    }
    if(cards[3]){
      /* Fourth provider card is My Jeopardy Call. A fifth card, when
         present (Turfland), is My Holidays and is left alone. */
      const label=cards[3].querySelector('.acc-stat-label');
      if(label && label.textContent.trim()==='My Jeopardy Call'){
        actionCard(cards[3],()=>window.openMyJeopardyCall?.(),'Open My Jeopardy Call');
        const sub=cards[3].querySelector('.acc-stat-sub');
        if(sub)sub.textContent='Tap to view your backup days';
      }
    }
  } else {
    /* Premium strip order for externals is My shifts first, then
       Additional Available — the reverse of providers. Wiring by
       provider position swapped the two actions (Skyler, Dec 29). */
    if(cards[0])actionCard(cards[0],()=>window.openMySchedule?.(),'Open My Additional Shifts');
    if(cards[1])actionCard(cards[1],()=>window.openOpenShifts?.(),'Open Additional Shifts');
    if(cards[2]){
      const icon=cards[2].querySelector('.acc-stat-icon');
      const label=cards[2].querySelector('.acc-stat-label');
      const value=cards[2].querySelector('.acc-stat-value');
      const sub=cards[2].querySelector('.acc-stat-sub');
      if(icon)icon.textContent='🔔';
      if(label)label.textContent='Notifications';
      if(value)value.textContent='View';
      if(sub)sub.textContent='Shift alerts';
      actionCard(cards[2],()=>window.openNotificationCenter?.(),'Open notifications');
    }
    if(cards[3])cards[3].remove();
  }
}

function installStyles(){
  if(document.getElementById('employeeDashboardCleanupStyles'))return;
  const s=document.createElement('style');
  s.id='employeeDashboardCleanupStyles';
  s.textContent=`
    .acc-stat-card-actionable{cursor:pointer!important;transition:transform .16s ease,box-shadow .16s ease,border-color .16s ease!important}
    .acc-stat-card-actionable:hover{transform:translateY(-2px);border-color:#6fa3ea!important;box-shadow:0 12px 28px rgba(15,64,130,.14)!important}
    .acc-stat-card-actionable:focus-visible{outline:3px solid rgba(59,130,246,.28);outline-offset:2px}
    .acc-stat-card-actionable .acc-stat-sub:after{content:'  →';font-weight:800;color:#3b82f6}
    @media(max-width:1000px){
      .topbar-user>#accMobileMenuButton,.topbar-user>#accountRequestBell,.topbar-user>#premiumProfile{display:inline-flex!important}
      .acc-stat-card-actionable:active{transform:scale(.985)}
    }
  `;
  document.head.appendChild(s);
}

/* External workers: the main dashboard is Additional Shifts, not the
   provider schedule (Skyler, Dec 16 2026). Hide the schedule sections
   and show available + claimed additional shifts inline. */
let externalHomeLoadedAt = 0;
let externalHomeUserId = null;
function externalHome(){
  if(role()!=='external'){
    /* Account switch without reload (Skyler, Dec 29): tear the
       external panel down and restore the schedule sections, or the
       next account (e.g. admin) sees the external worker's signups. */
    const panel=document.getElementById('externalShiftHome');
    if(panel){
      panel.remove();
      ['.schedule-header','#quarterNavigator','#permissionNotice','#workflowPanel','.clinic-grid','.legend','#jeopardyStrip'].forEach(sel=>{
        document.querySelectorAll(sel).forEach(el=>{el.style.display='';});
      });
      externalHomeLoadedAt=0;externalHomeUserId=null;
    }
    return;
  }
  ['.schedule-header','#quarterNavigator','#permissionNotice','#workflowPanel','.clinic-grid','.legend','#jeopardyStrip'].forEach(sel=>{
    document.querySelectorAll(sel).forEach(el=>{el.style.display='none';});
  });
  let panel=document.getElementById('externalShiftHome');
  if(!panel){
    panel=document.createElement('section');
    panel.id='externalShiftHome';
    panel.innerHTML=`<div style="background:#fff;border:1px solid #dbe4f0;border-radius:16px;padding:16px;box-shadow:0 8px 24px rgba(15,35,70,.07)">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap">
        <div><div style="font-size:16px;font-weight:850;color:#14345f">Available Additional Shifts</div>
        <div style="font-size:12px;color:#738196;margin-top:2px">Upcoming shifts you can sign up for.</div></div>
        <button type="button" id="externalHomeBrowse" class="modal-button save-button">Browse &amp; Sign Up</button>
      </div>
      <div id="externalHomeList" style="margin-top:10px"><p style="color:#64748b;font-size:13px">Loading shifts…</p></div>
    </div>`;
    const strip=document.getElementById('accDashboardStrip');
    if(strip&&strip.parentNode)strip.parentNode.insertBefore(panel,strip.nextSibling);
    else document.querySelector('.main-content')?.appendChild(panel);
    panel.querySelector('#externalHomeBrowse').onclick=()=>window.openOpenShifts?.();
  }
  const uid=typeof currentUser!=='undefined'?currentUser?.id:null;
  if(uid===externalHomeUserId&&Date.now()-externalHomeLoadedAt<30000)return;
  externalHomeUserId=uid;
  externalHomeLoadedAt=Date.now();
  loadExternalHome(panel).catch(e=>console.warn('External home load failed:',e));
}
async function loadExternalHome(panel){
  const list=panel.querySelector('#externalHomeList');
  const today=new Date();const todayKey=`${today.getFullYear()}-${String(today.getMonth()+1).padStart(2,'0')}-${String(today.getDate()).padStart(2,'0')}`;
  const [oppRes,claimRes]=await Promise.all([
    supabaseClient.from('open_shift_opportunities').select('id,shift_date,clinic_site,start_hour,end_hour,status').eq('status','published').gte('shift_date',todayKey).order('shift_date',{ascending:true}).limit(200),
    supabaseClient.from('open_shift_claims').select('opportunity_id,start_hour,end_hour').eq('user_id',currentUser.id)
  ]);
  if(oppRes.error)throw oppRes.error;
  const opps=oppRes.data||[];
  const myClaims=claimRes.data||[];
  const claimedIds=new Set(myClaims.map(c=>c.opportunity_id));
  const fmtHour=h=>{const n=Number(h);if(n===12)return '12 PM';if(n===24||n===0)return '12 AM';return n<12?`${n} AM`:`${n-12} PM`;};
  const fmtDate=k=>{const[y,m,d]=String(k).slice(0,10).split('-').map(Number);return new Date(y,m-1,d).toLocaleDateString(undefined,{weekday:'short',month:'short',day:'numeric',year:'numeric'});};
  const esc=v=>String(v??'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
  const mine=opps.filter(o=>claimedIds.has(o.id));
  const available=opps.filter(o=>!claimedIds.has(o.id)).slice(0,12);
  const row=(o,tag)=>`<div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:9px 3px;border-bottom:1px dashed #e5e7eb;font-size:13px">
      <span style="font-weight:800;color:#17365d">${esc(fmtDate(o.shift_date))}</span>
      <span style="padding:3px 9px;border-radius:999px;font-size:11px;font-weight:850;${o.clinic_site==='Remote'?'background:#ede9fe;color:#5b21b6':'background:#e0f2fe;color:#075985'}">${o.clinic_site==='Remote'?'💻 Remote':'🏥 '+esc(o.clinic_site)}</span>
      <span style="font-weight:700;color:#334155">${fmtHour(o.start_hour)}–${fmtHour(o.end_hour)}</span>
      ${tag?`<span style="margin-left:auto;font-weight:800;color:#166534">${tag}</span>`:''}
    </div>`;
  list.innerHTML=
    (mine.length?`<p style="font-size:12px;font-weight:850;text-transform:uppercase;letter-spacing:.05em;color:#64748b;margin:6px 0 2px">Your signups</p>`+mine.map(o=>row(o,'✓ Signed up')).join(''):'')+
    (available.length?`<p style="font-size:12px;font-weight:850;text-transform:uppercase;letter-spacing:.05em;color:#64748b;margin:12px 0 2px">Available</p>`+available.map(o=>row(o,'')).join('')
      :'<p style="color:#64748b;font-size:13px">No upcoming additional shifts are published right now.</p>');
}

function apply(){
  // In read-only view-as mode the dashboard strip starts with an
  // "Acting as" card, not the Weeks card improveCards() assumes is
  // first. Running it here would relabel that card "Weeks" and
  // replace its return-dialog click with a scroll to the quarter
  // navigator — leaving the admin with no way back except reload.
  // Skip the whole pass in view mode; the strip keeps its original
  // premium-layout labels, and the Acting as card keeps working.
  if(window.viewAsActive)return;
  installStyles();cleanTopbar();improveCards();externalHome();
}

window.__accCleanupApply=apply;
setTimeout(apply,0);
setTimeout(apply,400);
setTimeout(apply,1200);

if(typeof window.refreshPremiumLayout==='function'){
  const old=window.refreshPremiumLayout;
  window.refreshPremiumLayout=function(...args){const r=old.apply(this,args);setTimeout(apply,0);return r;};
}
if(typeof window.renderSchedule==='function'){
  const old=window.renderSchedule;
  window.renderSchedule=function(...args){const r=old.apply(this,args);setTimeout(apply,0);return r;};
}
if(typeof window.updateUserHeader==='function'){
  const old=window.updateUserHeader;
  window.updateUserHeader=function(...args){const r=old.apply(this,args);setTimeout(apply,0);return r;};
}
})();
