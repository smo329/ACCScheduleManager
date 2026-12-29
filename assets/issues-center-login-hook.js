/* Refresh admin issue summary after the authenticated profile/header is ready. */
(function(){
  'use strict';

  function loadPersonalDashboardCleanup(){
    if(document.getElementById('employeeDashboardCleanupScript'))return;
    const s=document.createElement('script');
    s.id='employeeDashboardCleanupScript';
    s.src='assets/employee-dashboard-cleanup.js?v=20261229-2';
    document.body.appendChild(s);
  }

  function refresh(){
    try{
      /* Already-loaded cleanup must re-run on every account switch so
         external-only UI is torn down for the next account. */
      window.__accCleanupApply?.();
      if(currentProfile?.role==='admin'){
        window.refreshIssuesCenter?.();
        setTimeout(()=>window.refreshCompactAdminMenu?.(),250);
      } else if(['provider','external','manager','staff','medical_director'].includes(currentProfile?.role)){
        loadPersonalDashboardCleanup();
      }
    }catch(_){}
  }

  if(typeof updateUserHeader==='function'){
    const original=updateUserHeader;
    updateUserHeader=function(...args){
      const result=original.apply(this,args);
      setTimeout(refresh,300);
      return result;
    };
  }

  setTimeout(refresh,1800);
})();