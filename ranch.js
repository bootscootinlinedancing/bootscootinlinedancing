(()=>{
  const state={
    currentView:'overview',
    bootstrap:null,
    bootstrapVerified:false,
    classes:[],
    eventAnnouncements:[],
    classPasses:null,
    reviews:null,
    selectedReview:null,
    classRegister:null,
    bookings:null,
    customers:null,
    emailCentre:null,
    operations:null,
    media:[],
    privateEvents:[],
    bootstrapPromise:null,
    bootstrapLoadedAt:0,
    bootstrapError:null,
    diagnostics:[],
    frontendErrors:0,
    requestSequence:0,
    guestListRequestSequence:0
  };

  const $=selector=>document.querySelector(selector);
  const $$=selector=>[...document.querySelectorAll(selector)];
  const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const money=pence=>new Intl.NumberFormat('en-GB',{style:'currency',currency:'GBP'}).format((Number(pence)||0)/100);
  const downloadText=(name,text,type='text/plain')=>{const url=URL.createObjectURL(new Blob([text],{type})),link=document.createElement('a');link.href=url;link.download=name;document.body.appendChild(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);};
  const ticketName=booking=>booking?.ticket_product_label||({CLASS_SOCIAL:'Class + Social',BEGINNER_SOCIAL:'Beginner Class + Social',IMPROVER_SOCIAL:'Improver Class + Social',BEGINNER_IMPROVER_SOCIAL:'Beginner + Improver + Social',SOCIAL_ONLY:'Social Only'}[booking?.ticket_product_code||booking?.ticket_type]||'Class + Social');
  const ticketTime=value=>{if(!value)return '';const d=new Date(value);return Number.isNaN(d.getTime())?String(value):new Intl.DateTimeFormat('en-GB',{hour:'2-digit',minute:'2-digit'}).format(d);};
  const ticketLabel=booking=>{const code=booking?.ticket_product_code||booking?.ticket_type,label=ticketName(booking);if(code==='SOCIAL_ONLY')return `${label}${booking?.ticket_entry_at||booking?.ticket_entry_time?` · Entry from ${ticketTime(booking.ticket_entry_at||booking.ticket_entry_time)}`:''}`;if(['BEGINNER_SOCIAL','IMPROVER_SOCIAL','BEGINNER_IMPROVER_SOCIAL'].includes(code))return `${label}${booking?.ticket_starts_at?` · Teaching ${ticketTime(booking.ticket_starts_at)}${booking?.ticket_ends_at?`–${ticketTime(booking.ticket_ends_at)}`:''} + social afterwards`:''}`;return label;};
  const fmt=value=>{
    if(!value)return '—';
    const d=new Date(value);
    if(Number.isNaN(d.getTime()))return String(value);
    return new Intl.DateTimeFormat('en-GB',{weekday:'short',day:'numeric',month:'short',hour:'2-digit',minute:'2-digit',timeZone:'Europe/London'}).format(d);
  };
  const bookingSortRows=(rows,mode='newest')=>[...(rows||[])].sort((a,b)=>{
    const nameCompare=String(a.customer_name||'').localeCompare(String(b.customer_name||''),'en-GB',{sensitivity:'base'});
    const timeCompare=String(a.created_at||'').localeCompare(String(b.created_at||''));
    const stable=String(a.id||a.reference||'').localeCompare(String(b.id||b.reference||''));
    if(mode==='oldest')return timeCompare||stable;
    if(mode==='name-az')return nameCompare||-timeCompare||stable;
    if(mode==='name-za')return -nameCompare||-timeCompare||stable;
    return -timeCompare||stable;
  });
  const bookingSortOptions=selected=>[['newest','Newest booking first'],['oldest','Oldest booking first'],['name-az','Customer name A–Z'],['name-za','Customer name Z–A']].map(([value,label])=>`<option value="${value}" ${selected===value?'selected':''}>${label}</option>`).join('');


  const BOOTSTRAP_CACHE_KEY='boot-scootin-hq-bootstrap-v96-4-118-access';
  const ADMIN_API_PREFIX='/ranch/api/admin';
  const protectedSpecialEventMediaUrl=value=>{
    const url=String(value||'');
    return url.startsWith('/api/special-event-media?')?`${ADMIN_API_PREFIX}/special-event-media?${url.split('?')[1]}`:url;
  };
  const BOOTSTRAP_FRESH_MS=30000;
  try{localStorage.removeItem('boot-scootin-hq-bootstrap-v93-2-0');}catch(_){}

  function saveBootstrapCache(data){
    try{
      if(data?.mode!=='protected' || data?.authentication?.access_verified!==true || data?.authentication?.authorised!==true)return;
      localStorage.setItem(BOOTSTRAP_CACHE_KEY,JSON.stringify({
        savedAt:Date.now(),
        data
      }));
    }catch(_){}
  }

  function readBootstrapCache(){
    try{
      const cached=JSON.parse(localStorage.getItem(BOOTSTRAP_CACHE_KEY)||'null');
      if(cached?.data?.mode!=='protected' || cached?.data?.authentication?.access_verified!==true || cached?.data?.authentication?.authorised!==true){
        localStorage.removeItem(BOOTSTRAP_CACHE_KEY);
        return null;
      }
      return cached;
    }catch(_){return null;}
  }

  function updateLastUpdated(source='live'){
    const node=document.getElementById('ranch92LastUpdated');
    if(!node)return;
    const time=state.bootstrapLoadedAt?new Date(state.bootstrapLoadedAt):new Date();
    node.textContent=`${source==='cache'?'Showing saved data':'Last updated'} ${time.toLocaleTimeString('en-GB',{hour:'2-digit',minute:'2-digit'})}`;
  }

  function setModeLoading(show){
    const title=document.getElementById('ranch92ModeTitle');
    const detail=document.getElementById('ranch92ModeDetail');
    if(!title||!detail)return;
    if(show && !state.bootstrap){
      title.textContent='Checking backend configuration…';
      detail.textContent='Please wait.';
    }
  }

  function toast(message,kind='success'){
    const node=$('#ranch91Toast');if(!node)return;
    node.hidden=false;node.className=`ranch91-toast ${kind}`;node.textContent=message;
    clearTimeout(toast.timer);toast.timer=setTimeout(()=>node.hidden=true,3200);
  }

  async function jsonFetch(url,options={},timeoutMs=10000){
    state.requestSequence=Number.isFinite(state.requestSequence)?state.requestSequence+1:1;
    const requestId=state.requestSequence;
    const started=performance.now();
    const method=options.method||'GET';
    const controller=new AbortController();
    const timer=setTimeout(()=>controller.abort(),timeoutMs);
    diagnosticEvent('request_started',{endpoint:url,method,request_id:requestId,timeout_ms:timeoutMs});
    try{
      const response=await fetch(url,{
        ...options,
        signal:options.signal||controller.signal,
        headers:{
          Accept:'application/json',
          ...(options.body instanceof FormData?{}:{'Content-Type':'application/json'}),
          ...(options.headers||{}),
          'X-HQ-Diagnostic-Request':String(requestId)
        }
      });
      const text=await response.text();
      let data={};
      try{data=text?JSON.parse(text):{};}catch(_){data={error:text||'Unexpected server response.'};}
      const duration=Math.round(performance.now()-started);
      diagnosticEvent('request_completed',{endpoint:url,method,request_id:requestId,status:response.status,duration_ms:duration});
      if(!response.ok){
        if((response.status===401||response.status===403)&&String(url).startsWith(ADMIN_API_PREFIX))lockHQForAccessFailure();
        const error=new Error(data.error||data.detail||`Request failed (${response.status}).`);
        error.code=data.code||'REQUEST_FAILED';
        error.status=response.status;
        error.retryAvailable=Boolean(data.retry_available);
        throw error;
      }
      return data;
    }catch(error){
      const duration=Math.round(performance.now()-started);
      diagnosticEvent('request_failed',{endpoint:url,method,request_id:requestId,duration_ms:duration,result:error.name==='AbortError'?'Timed out':'Failed',error:safeError(error)});
      throw error;
    }finally{clearTimeout(timer);}
  }


  const DIAGNOSTIC_LIMIT=100;

  function safeError(error){
    return {
      name:error?.name||'Error',
      message:String(error?.message||error||'Unknown error').slice(0,500),
      code:error?.code||null,
      status:error?.status||null
    };
  }

  function diagnosticEvent(type,detail={}){
    try{
      if(!Array.isArray(state.diagnostics))state.diagnostics=[];
      if(!Number.isFinite(state.frontendErrors))state.frontendErrors=0;
      const event={time:new Date().toISOString(),type,...detail};
      state.diagnostics.unshift(event);
      state.diagnostics=state.diagnostics.slice(0,DIAGNOSTIC_LIMIT);
      try{sessionStorage.setItem('boot-scootin-hq-diagnostics',JSON.stringify(state.diagnostics));}catch(_){}
      try{renderDiagnostics();}catch(_){}
      try{console.info('[HQ DIAGNOSTIC]',event);}catch(_){}
    }catch(_){/* Diagnostics must never stop HQ. */}
  }

  function setConnectionIndicator(status,label){
    const node=document.getElementById('hqConnectionIndicator');
    if(!node)return;
    node.className=`hq-connection-indicator ${status}`;
    const text=node.querySelector('b');
    if(text)text.textContent=label;
  }

  function renderDiagnostics(){
    const box=document.getElementById('diagnosticLog');
    if(!box)return;
    const events=Array.isArray(state.diagnostics)?state.diagnostics:[];
    const bootstrap=events.find(item=>item.endpoint===`${ADMIN_API_PREFIX}/bootstrap`);
    const health=events.find(item=>item.endpoint===`${ADMIN_API_PREFIX}/system-health`);
    const latest=events[0];
    const set=(id,value)=>{const node=document.getElementById(id);if(node)node.textContent=value;};
    set('diagBootstrap',bootstrap?`${bootstrap.status||bootstrap.result||'Error'} · ${bootstrap.duration_ms||0}ms`:'Not tested');
    set('diagHealth',health?`${health.status||health.result||'Error'} · ${health.duration_ms||0}ms`:'Not tested');
    set('diagLastRequest',latest?.endpoint||latest?.type||'—');
    set('diagErrorCount',state.frontendErrors);
    if(!events.length){
      box.innerHTML='<div class="ranch-empty">No diagnostic events recorded yet.</div>';
      return;
    }
    box.innerHTML=events.map(item=>{
      const cls=item.status>=200&&item.status<300?'success':(item.status===401||item.status===403?'protected':(item.error?'error':'info'));
      return `<article class="diagnostic-row ${cls}">
        <div><strong>${esc(item.endpoint||item.type.replaceAll('_',' '))}</strong><span>${esc(new Date(item.time).toLocaleTimeString('en-GB'))} · ${esc(item.status?`HTTP ${item.status}`:(item.result||'Recorded'))}</span></div>
        <div class="diagnostic-meta">${item.duration_ms!=null?`<b>${esc(item.duration_ms)}ms</b>`:''}${item.request_id?`<small>#${esc(item.request_id)}</small>`:''}</div>
        ${item.error?`<p>${esc(item.error.message||item.error)}</p>`:''}
      </article>`;
    }).join('');
  }

  function buildDiagnosticReport(){
    return JSON.stringify({
      generated_at:new Date().toISOString(),
      location:location.href,
      user_agent:navigator.userAgent,
      online:navigator.onLine,
      visibility:document.visibilityState,
      version:'V95.0.0',
      bootstrap_loaded:Boolean(state.bootstrap),
      bootstrap_loaded_at:state.bootstrapLoadedAt?new Date(state.bootstrapLoadedAt).toISOString():null,
      frontend_errors:state.frontendErrors,
      events:state.diagnostics
    },null,2);
  }

  window.addEventListener('error',event=>{
    state.frontendErrors++;
    diagnosticEvent('javascript_error',{error:safeError(event.error||event.message),filename:event.filename||null,line:event.lineno||null,column:event.colno||null});
  });
  window.addEventListener('unhandledrejection',event=>{
    state.frontendErrors++;
    diagnosticEvent('unhandled_promise_rejection',{error:safeError(event.reason)});
  });
  window.addEventListener('online',()=>{
    diagnosticEvent('network_online',{result:'Browser reports online'});
    setConnectionIndicator('checking','Rechecking');
    loadBootstrap(false,{force:true,silent:true}).catch(()=>{});
  });
  window.addEventListener('offline',()=>{
    diagnosticEvent('network_offline',{result:'Browser reports offline'});
    setConnectionIndicator('error','Offline');
  });

  function lockedPanel(title,detail){
    return `<div class="ranch92-state locked"><strong>${esc(title)}</strong><p>${esc(detail)}</p><button type="button" data-open-settings>Open setup instructions</button></div>`;
  }
  function setupPanel(title,detail){
    return `<div class="ranch92-state setup"><strong>${esc(title)}</strong><p>${esc(detail)}</p><button type="button" data-open-settings>Open setup instructions</button></div>`;
  }
  function emptyPanel(message){
    return `<div class="ranch-empty">${esc(message)}</div>`;
  }

  // Drawer
  const drawer=$('#ranch91Drawer'),backdrop=$('#ranch91Backdrop'),menuButton=$('#ranch91Menu'),closeButton=$('#ranch91Close');
  let drawerPageScrollY=0;
  function clearLegacyScrollLocks(){
    const body=document.body, html=document.documentElement;
    body.classList.remove('ranch91-drawer-open','ranch91-menu-lock','ranch-menu-open','menu-open');
    html.classList.remove('ranch91-drawer-open','ranch91-menu-lock','ranch-menu-open','menu-open');
    for(const el of [body,html]){
      el.style.position='';
      el.style.top='';
      el.style.left='';
      el.style.right='';
      el.style.width='';
      el.style.height='';
      el.style.overflow='';
      el.style.overflowY='';
      el.style.touchAction='';
    }
  }
  function setDrawer(open){
    if(!drawer||!menuButton)return;
    /* iPhone Safari: never disable body touch scrolling. A touch-action:none
       ancestor prevents the fixed drawer itself from receiving pan gestures. */
    clearLegacyScrollLocks();
    drawer.classList.toggle('open',open);
    drawer.setAttribute('aria-hidden',String(!open));
    menuButton.setAttribute('aria-expanded',String(open));
    if(backdrop){backdrop.hidden=!open;backdrop.classList.toggle('open',open);}
    if(open){
      drawerPageScrollY=window.scrollY||document.documentElement.scrollTop||0;
      drawer.scrollTop=0;
      requestAnimationFrame(()=>{ drawer.scrollTop=0; });
      if(closeButton)setTimeout(()=>closeButton.focus({preventScroll:true}),0);
    }
  }
  // ranch.html has an inline onclick for resilience. Replace its legacy lock-based
  // handler with this same non-locking implementation so both routes behave identically.
  window.BootScootinHQSetMenu=(open)=>{setDrawer(Boolean(open));return false;};
  window.BootScootinHQMenuToggle=(event)=>{
    event?.preventDefault();
    event?.stopPropagation();
    setDrawer(!drawer?.classList.contains('open'));
    return false;
  };
  menuButton?.addEventListener('click',event=>{
    // Inline onclick already handles normal taps; this is a fallback for browsers
    // that do not execute the inline handler.
    if(event.defaultPrevented)return;
    event.preventDefault();
    setDrawer(!drawer.classList.contains('open'));
  });
  closeButton?.addEventListener('click',()=>setDrawer(false));
  backdrop?.addEventListener('click',()=>setDrawer(false));
  document.addEventListener('keydown',e=>{if(e.key==='Escape')setDrawer(false);});
  window.addEventListener('pageshow',event=>{
    clearLegacyScrollLocks();setDrawer(false);
    if(event.persisted){
      document.body.classList.add('hq-access-pending');
      state.bootstrap=null;state.bootstrapVerified=false;state.bootstrapLoadedAt=0;
      try{localStorage.removeItem(BOOTSTRAP_CACHE_KEY);}catch(_){ }
      setAccessPresentation(false,'');
      loadBootstrap(false,{force:true,silent:false}).catch(()=>{});
    }
  });
  window.addEventListener('pagehide',()=>{clearLegacyScrollLocks();document.body.classList.add('hq-access-pending');});
  document.addEventListener('visibilitychange',()=>{
    if(document.visibilityState!=='visible')return;
    if(!drawer?.classList.contains('open'))clearLegacyScrollLocks();
    lockHQForAccessFailure();
    loadBootstrap(false,{force:true,silent:false}).catch(()=>{});
  });

  const titles={overview:'HQ Home',classes:'Classes','class-passes':'Class Passes',reviews:'Reviews',bookings:'Bookings',customers:'Customers','merch-orders':'Merch Orders',emails:'Emails & Mailing List',promotions:'Promotions & Rewards','admission-rewards':'Admission Rewards','waiting-lists':'Waiting Lists',operations:'Operations','private-events':'Private Events','special-events':'Special Events',media:'Media',health:'System Health',diagnostics:'Diagnostics',settings:'Settings'};
  function showView(name){
    state.currentView=name;
    $$('.ranch-view').forEach(panel=>panel.classList.toggle('active',panel.dataset.viewPanel===name));
    $$('.ranch91-nav [data-view]').forEach(button=>button.classList.toggle('active',button.dataset.view===name));
    $('#ranch91PageTitle').textContent=titles[name]||'HQ';
    setDrawer(false);
    window.scrollTo({top:0,behavior:'instant'});
    if(name==='classes')loadClasses();
    if(name==='class-passes')loadClassPasses();
    if(name==='reviews')loadReviews();
    if(name==='bookings')loadBookings();
    if(name==='customers')loadCustomers();
    if(name==='merch-orders')loadMerchOrders();
    if(name==='emails')loadEmailCentre();
    if(name==='promotions')loadPromotions();
    if(name==='admission-rewards')loadAdmissionRewards();
    if(name==='waiting-lists')loadWaitingListsAndCampaign();
    if(name==='operations')renderOperationsFromBootstrap();
    if(name==='private-events')loadPrivateEvents();
    if(name==='special-events')loadSpecialEvents();
    if(name==='media')loadMedia();
  }
  $$('.ranch91-nav [data-view]').forEach(button=>button.addEventListener('click',()=>showView(button.dataset.view)));
  $$('[data-hq-logout]').forEach(link=>link.addEventListener('click',()=>{
    try{sessionStorage.removeItem(BOOTSTRAP_CACHE_KEY);}catch{}
  }));
  document.addEventListener('click',event=>{
    const open=event.target.closest('[data-open-settings]');
    if(open)showView('settings');
  });

  function moneyPence(value){return `£${(Number(value||0)/100).toFixed(2)}`;}
  function specialEventStatus(value){return String(value||'').replaceAll('_',' ').toLowerCase().replace(/(^|\s)\S/g,s=>s.toUpperCase());}
  function specialOrderGroup(status){
    if(status==='PAID')return 'active';
    if(status==='REFUNDED'||status==='CANCELLED')return 'archive';
    return 'other';
  }
  function activeSpecialAttendee(item){
    return item.status==='ACTIVE'&&item.booking_status==='PAID';
  }
  function mountSpecialOrders(orders){
    const root=$('#specialOrderControls');
    if(!root)return;
    const buttons=[...root.querySelectorAll('[data-order-group]')];
    const rows=$$('#specialOrderList [data-special-booking]');
    const search=root.querySelector('input');
    const items=new Map(orders.map(item=>[String(item.id),item]));
    const groups={active:'Active orders',archive:'Cancelled / Refunded',other:'Pending / Failed'};
    function render(){
      const selected=state.specialOrderGroup||'active';
      const needle=search.value.trim().toLowerCase();
      let visible=0;
      for(const button of buttons){
        const group=button.dataset.orderGroup;
        const count=orders.filter(item=>specialOrderGroup(item.status)===group).length;
        button.textContent=groups[group]+' ('+count+')';
        button.setAttribute('aria-pressed',String(group===selected));
        button.classList.toggle('secondary',group!==selected);
      }
      for(const row of rows){
        const item=items.get(row.dataset.specialBooking);
        const show=item&&specialOrderGroup(item.status)===selected&&row.textContent.toLowerCase().includes(needle);
        row.hidden=!show;
        row.style.display=show?'':'none';
        if(show)visible++;
      }
      root.querySelector('[role=status]').textContent=visible+' matching '+(visible===1?'order':'orders');
    }
    for(const button of buttons)button.addEventListener('click',()=>{
      state.specialOrderGroup=button.dataset.orderGroup;
      render();
    });
    search.addEventListener('input',render);
    render();
  }
  async function loadSpecialEvents(){
    const box=$('#specialEventAdmin');if(!box)return;box.innerHTML='<div class="ranch91-loading">Loading Special Events…</div>';
    try{
      const data=await jsonFetch(`${ADMIN_API_PREFIX}/special-events?id=special-event-johnny-rossato-2027`,{cache:'no-store'}),event=data.event;state.specialEventData=data;
      const blockerRows=(data.blockers||[]).map(item=>`<li>${esc(specialEventStatus(item))}</li>`).join('');
      const allocationRows=(data.products||[]).map(product=>`<tr data-allocation-product="${esc(product.id)}"><td><strong>${esc(product.name)}</strong><small>${moneyPence(product.price_pence)}</small></td><td>${product.allocation==null?'TBC':Number(product.allocation)}</td><td>${Number(product.sold_count||0)}</td><td>${Number(product.complimentary_count||0)}</td><td>${Number(product.held_count||0)}</td><td>${product.remaining==null?'TBC':Number(product.remaining)}</td><td>${product.public_remaining==null?'—':Number(product.public_remaining)}${(product.availability_reasons||[]).map(reason=>`<small>${esc(reason)}</small>`).join('')}</td><td><input data-allocation-value type="number" min="0" step="1" value="${product.allocation??''}" required aria-label="New allocation for ${esc(product.name)}"></td><td><button class="button secondary compact" data-save-allocation type="button">Save allocation</button></td></tr>`).join('');
      const ticketRows=(data.products||[]).map(product=>`<tr data-special-product="${esc(product.id)}"><td><strong>${esc(product.name)}</strong><small>${esc(product.code)}</small><textarea data-product-description rows="3" aria-label="${esc(product.name)} description">${esc(product.description||'')}</textarea></td><td><input data-product-price type="number" min="0" step="0.01" value="${(Number(product.price_pence)/100).toFixed(2)}" aria-label="${esc(product.name)} price in pounds"><small>${moneyPence(product.price_pence)}</small></td><td>${product.allocation==null?'TBC':Number(product.allocation)}<small>Use Manage Ticket Allocations below.</small></td><td><input data-product-limit type="number" min="1" max="20" value="${Number(product.max_per_checkout||4)}" aria-label="${esc(product.name)} maximum per checkout"><select data-product-state aria-label="${esc(product.name)} release state">${['INACTIVE','ACTIVE','SOLD_OUT','CLOSED'].map(value=>`<option value="${value}" ${value===product.release_state?'selected':''}>${specialEventStatus(value)}</option>`).join('')}</select></td><td><button class="button secondary compact" data-save-product type="button">Save product settings</button></td></tr>`).join('');
      const dayRows=(data.capacity||[]).map(day=>{const cap=day.capacity==null?null:Number(day.capacity),paid=Number(day.paid||0),complimentary=Number(day.complimentary||0),held=Number(day.held||0),checked=Number(day.checked_in||0),configured=Number(day.configured_allocation||0),remaining=cap==null?null:Math.max(0,cap-paid-complimentary-held),used=cap?Math.round(((paid+complimentary+held)/cap)*100):0;return `<article><strong>${esc(day.label)}</strong><span>${cap==null?'Capacity unconfirmed':`${cap} capacity`}</span><span>${paid} paid · ${complimentary} complimentary · ${held} active holds</span>${day.id!=='saturday-evening'?`<span data-special-capacity-checkin="${esc(day.id)}">${checked} manually checked in</span>`:''}<b>${remaining==null?'Remaining TBC':`${remaining} remaining · ${used}% reserved`}</b>${cap!=null&&configured>cap?`<small class="warning">Configured product allocations total ${configured}, above shared capacity ${cap}. Inventory remains protected; review allocations before launch.</small>`:''}</article>`;}).join('');
      const dayOptions=(data.days||[]).map(day=>`<option value="${esc(day.id)}">${esc(day.label)}</option>`).join('');
      const complimentaryProductOptions=(data.products||[]).filter(product=>product.product_type==='ADMISSION').map(product=>`<option value="${esc(product.id)}" data-junior="${Number(product.is_junior)}" data-competition="${Number(product.competition_eligible)}">${esc(product.name)} · allocation ${product.allocation==null?'TBC':Number(product.allocation)}</option>`).join('');
      const programmeTime=value=>{const match=String(value||'').match(/T(\d{2}):(\d{2})/);if(!match)return '';const hour=Number(match[1]);return `${hour%12||12}:${match[2]} ${hour<12?'am':'pm'}`;};
      const programme=(data.days||[]).map(day=>{const rows=(data.programme||[]).filter(item=>item.day_id===day.id);return `<section class="special-programme-day"><h4>${esc(day.label)} · ${esc(day.event_date)}</h4>${rows.map(item=>{const start=programmeTime(item.starts_at),end=programmeTime(item.ends_at),time=start?`${start}${end?` – ${end}`:''}`:'Timing unconfirmed';return `<article><strong>${esc(item.title)}</strong><span>${esc(specialEventStatus(item.item_type))} · ${esc(time)}${item.programme_status==='PROVISIONAL'?' · Detail provisional':''}</span></article>`;}).join('')}</section>`;}).join('')||emptyPanel('No programme items have been added.');
      const bookings=bookingSortRows(data.bookings||[],state.specialBookingSort||'newest').map(item=>`<article data-special-booking="${esc(item.id)}"><strong>${esc(item.customer_name)} · ${esc(item.reference)}</strong><span>Booked ${esc(fmt(item.created_at))} · ${esc(item.customer_email)}${item.customer_phone?` · ${esc(item.customer_phone)}`:''}</span><span>${esc(item.product_name_snapshot)} · ${Number(item.quantity)} attendee${Number(item.quantity)===1?'':'s'} · ${item.payment_provider==='COMPLIMENTARY'?'COMPLIMENTARY — £0.00':moneyPence(item.amount_pence)} · ${esc(item.payment_provider)}</span><b>${esc(item.status)}</b>${item.cancelled_at?`<small>Cancelled ${esc(fmt(item.cancelled_at))}</small>`:''}${item.payment_provider==='COMPLIMENTARY'&&item.status==='PAID'?'<button class="button secondary compact" data-cancel-complimentary type="button">Cancel complimentary tickets</button>':''}${item.reference==='BSE-261108-5183A6'&&item.status==='PAID'?'<button class="button secondary compact" data-recover-corrected-confirmation type="button">Recover bounced confirmation</button>':''}</article>`).join('')||emptyPanel('No event bookings.');
      const attendanceByAttendee=new Map();(data.attendance||[]).forEach(row=>{if(!attendanceByAttendee.has(row.attendee_id))attendanceByAttendee.set(row.attendee_id,[]);attendanceByAttendee.get(row.attendee_id).push(row);});
      const attendees=(data.attendees||[]).filter(activeSpecialAttendee).map(item=>{const records=attendanceByAttendee.get(item.id)||[],checkedRecords=records.filter(row=>row.attended_at),uncheckedRecords=records.filter(row=>!row.attended_at),checked=checkedRecords.length,valid=item.status==='ACTIVE'&&item.booking_status==='PAID';return `<article class="special-attendee-row" data-checkin-row="${esc(item.id)}" data-attendee-name="${esc(item.name.toLowerCase())}" data-booking-reference="${esc(item.reference.toLowerCase())}" data-product-id="${esc(item.product_id)}" data-payment-kind="${item.payment_provider==='COMPLIMENTARY'?'complimentary':'paid'}" data-checked-state="${checked?'checked':'not-checked'}" data-days="${esc(records.map(row=>row.day_id).join(' '))}" data-checked-days="${esc(checkedRecords.map(row=>row.day_id).join(' '))}" data-unchecked-days="${esc(uncheckedRecords.map(row=>row.day_id).join(' '))}"><input type="checkbox" hidden data-checkin-pick="${esc(item.id)}" aria-label="Select ${esc(item.name)}"><strong>${esc(item.name)}${Number(item.competition_registered)?' · Competition entrant':''}</strong><span>${esc(item.reference)} · ${esc(item.product_name_snapshot)} · ${item.payment_provider==='COMPLIMENTARY'?'COMPLIMENTARY':'PAID'}${item.age_at_event!=null?` · age ${Number(item.age_at_event)}`:''}</span><span data-checkin-day-summary>${esc(item.ticket_number)} · ${esc(item.status)} · ${checked}/${records.length} entitled day(s) checked in</span><div>${records.map(row=>`<button type="button" class="button ${row.attended_at?'secondary':''} compact" data-attendee-checkin="${esc(item.id)}" data-day-id="${esc(row.day_id)}" data-attended="${row.attended_at?'1':'0'}" ${valid?'':'disabled'}>${row.attended_at?'Reverse':'Check in'} ${esc((data.days||[]).find(day=>day.id===row.day_id)?.label||row.day_id)}</button>`).join('')}</div></article>`;}).join('')||emptyPanel('Valid paid and complimentary attendees will appear here.');
      const competition=(data.competition||[]).map(item=>`<article data-competition-entry="${esc(item.id)}"><strong>Entry ${Number(item.entry_number)} · ${esc(item.attendee_name||'Named attendee pending')}</strong><span>${esc(item.reference)} · ${esc(item.product_name_snapshot)} · ${item.age_at_event!=null&&Number(item.age_at_event)<18?'Junior':'Adult'} · ${item.payment_provider==='COMPLIMENTARY'?'Complimentary':'Paid £5 add-on'}</span><span>Private contact: ${esc(item.contact_email||'missing')}${item.contact_phone?` · ${esc(item.contact_phone)}`:''}${Number(item.contact_is_guardian)?' · responsible adult':''}</span><select aria-label="Competition result">${['ENTERED','WITHDRAWN','FINALIST','WINNER'].map(value=>`<option ${value===item.status?'selected':''}>${value}</option>`).join('')}</select><button type="button" class="button secondary compact" data-save-competition>Save result</button></article>`).join('')||emptyPanel('No competition entries.');
      const tasks=(data.tasks||[]).map(item=>`<article><strong>${esc(item.title)}</strong><span>${esc(item.status)}${item.due_at?` · ${esc(item.due_at)}`:''}</span></article>`).join('')||emptyPanel('No tracker tasks.');
      const documents=(data.documents||[]).map(item=>`<article><strong>${esc(item.title)}</strong><span>${esc(specialEventStatus(item.category))} · ${Number(item.version_count)} version(s)</span>${item.current_version_id?`<a class="button secondary compact" href="${ADMIN_API_PREFIX}/special-event-documents/download?version=${encodeURIComponent(item.current_version_id)}">Download current private version</a>`:''}</article>`).join('')||emptyPanel('No private evidence uploaded.');
      const activity=(data.activity||[]).map(item=>`<article><strong>${esc(specialEventStatus(item.action))}</strong><span>${esc(item.actor)} · ${esc(fmt(item.created_at))}</span><small>${esc(item.reason||'')}</small></article>`).join('')||emptyPanel('No activity recorded.');
      box.innerHTML=`<section class="special-event-admin-hero"><div><p class="kicker red">${esc(event.status)}</p><h3>${esc(event.title)}</h3><p>${esc(event.subtitle||'')}</p><span>${esc(event.venue_name)} · 20–21 February 2027</span><div class="special-event-preview-actions"><a class="button secondary compact" href="/ranch/special-events/preview-listing" target="_blank" rel="noopener">Preview Event Listing</a><a class="button secondary compact" href="/ranch/special-events/preview" target="_blank" rel="noopener">Preview Event Page</a></div></div><div class="special-event-readiness ${data.ready?'ready':'blocked'}"><strong>${data.ready?'Operational settings complete':'Publication blocked'}</strong>${data.ready?'<p>Owner release approval is still required.</p>':`<ul>${blockerRows}</ul>`}</div></section>
      <nav class="special-event-admin-tabs" aria-label="Special event management"><a href="#specialOverview">Overview</a><a href="#specialSettings">Event Presentation</a><a href="#specialTickets">Tickets &amp; Releases</a><a href="#specialProgramme">Saturday &amp; Sunday Programme</a><a href="#specialCompetition">Mini Competition</a><a href="#specialBookings">Bookings &amp; Attendees</a><a href="#specialDocuments">Documents &amp; Artwork</a><a href="#specialTasks">Tasks &amp; Planning</a><a href="#specialActivity">Activity History</a><a href="#specialLaunch">Publication Settings</a></nav>
      <section id="specialOverview" class="special-event-admin-section"><h3>Overview</h3><div class="special-event-day-grid">${dayRows}</div><p>Draft events are excluded from public listings and ticket APIs. Checkout and publication remain disabled.</p></section>
      <section id="specialTickets" class="special-event-admin-section"><h3>Tickets &amp; releases</h3><div class="table-wrap"><table><thead><tr><th>Product &amp; inclusions</th><th>Price</th><th>Allocation</th><th>Limit &amp; release</th><th></th></tr></thead><tbody>${ticketRows}</tbody></table></div><p><small>At manual launch, every configured product opens together. Products without an allocation remain inactive.</small></p><h4>Manage Ticket Allocations</h4><p>Allocation changes do not alter prices, ticket entitlements or password settings. Shared Saturday, evening and Sunday capacities remain authoritative.</p><div class="table-wrap"><table><thead><tr><th>Ticket</th><th>Current</th><th>Paid</th><th>Complimentary</th><th>Active holds</th><th>Allocation remaining</th><th>Public availability</th><th>New allocation</th><th></th></tr></thead><tbody>${allocationRows}</tbody></table></div><form id="specialAccessPasswordForm" class="ranch-form-grid"><h4 class="wide">Restricted loyalty release</h4><p class="wide"><strong>Loyalty Password: ${data.loyalty_password_configured?'Configured ✓':'Not Configured'}</strong></p><input type="hidden" name="product_id" value="johnny-loyalty-weekend"><label class="wide">Set or replace access password<input name="password" type="password" minlength="12" autocomplete="new-password" required></label><button class="button compact" type="submit">Store secure password hash</button><small class="wide">Only the Loyalty Weekend Pass requires this server-verified password. The plaintext value is never returned or stored.</small></form></section>
      <section id="specialProgramme" class="special-event-admin-section"><h3>Saturday & Sunday programme</h3><div class="ranch-list">${programme}</div><form id="specialProgrammeForm" class="ranch-form-grid"><label>Day<select name="day_id" required>${dayOptions}</select></label><label>Type<select name="item_type"><option>WORKSHOP</option><option>SOCIAL</option><option>COMPETITION</option><option>PERFORMANCE</option><option>BREAK</option><option>OTHER</option></select></label><label>Status<select name="programme_status"><option>PROVISIONAL</option><option>CONFIRMED</option><option>CANCELLED</option></select></label><label class="wide">Title<input name="title" required maxlength="240"></label><label>Start (optional)<input name="starts_at" type="datetime-local"></label><label>End (optional)<input name="ends_at" type="datetime-local"></label><input name="display_order" type="number" value="0" hidden><button class="button compact" type="submit">Add programme item</button></form></section>
      <section id="specialBookings" class="special-event-admin-section"><h3>Bookings &amp; attendance</h3><div class="special-event-day-grid"><article><strong>Paid tickets</strong><b>${Number(data.reporting?.paid_tickets||0)}</b></article><article><strong>Complimentary tickets</strong><b>${Number(data.reporting?.complimentary_tickets||0)}</b></article><article><strong>Valid attendees</strong><b>${Number(data.reporting?.paid_tickets||0)+Number(data.reporting?.complimentary_tickets||0)}</b></article><article><strong>Paid revenue</strong><b>${moneyPence(data.reporting?.paid_revenue_pence||0)}</b></article></div><h4>Owner-only £15 payment test</h4><p>Create one Saturday Social &amp; Spectator SumUp checkout while Johnny remains Draft, unpublished and unavailable to the public. This control works once only and requires your authenticated HQ session.</p><button class="button compact" id="specialOwnerPaymentTest" type="button">Prepare £15 owner payment</button><p id="specialOwnerPaymentTestStatus" role="status"></p><h4>Controlled confirmation delivery test</h4><p>Send one synthetic Special Events confirmation to the fixed owner-approved address. This creates no customer, booking, ticket, hold, payment or booking-outbox record.</p><button class="button secondary compact" id="specialConfirmationDeliveryTest" type="button">Review single delivery test</button><p id="specialConfirmationDeliveryTestStatus" role="status"></p><h4>Issue complimentary tickets</h4><form id="specialComplimentaryForm" class="ranch-form-grid"><label>Recipient name<input name="recipient_name" required maxlength="120"></label><label>Recipient email<input name="recipient_email" type="email" required maxlength="160"></label><label class="wide">Admission product<select name="product_id" required>${complimentaryProductOptions}</select></label><label>Quantity<input name="quantity" type="number" min="1" max="20" value="1" required></label><label class="wide">Internal reason<input name="reason" maxlength="1000" placeholder="Services, sponsorship or agreed support"></label><div id="specialComplimentaryAttendees" class="wide"></div><button class="button compact" type="submit">Review &amp; issue complimentary tickets</button><small class="wide">No SumUp checkout is created. Email delivery remains disabled. Allocation and shared-capacity rules still apply.</small></form><h4>All bookings</h4>
      <div id="specialOrderControls">
        <div role="group" aria-label="Filter orders" style="display:flex;flex-wrap:wrap;gap:8px">
          <button type="button" class="button compact" data-order-group="active">Active orders</button>
          <button type="button" class="button compact" data-order-group="archive">Cancelled / Refunded</button>
          <button type="button" class="button compact" data-order-group="other">Pending / Failed</button>
        </div>
        <label>Search orders <input type="search" placeholder="Name, email or booking reference" style="max-width:100%"></label>
        <p role="status"></p>
      </div><div id="specialOrderList" class="ranch-list">${bookings}</div><h4>Manual attendance register</h4><form id="specialAttendanceFilters" class="ranch-form-grid" role="search"><label class="wide">Search attendee or booking reference<input name="search" type="search" autocomplete="off"></label><label>Ticket type<select name="product"><option value="">All tickets</option>${(data.products||[]).filter(product=>product.product_type==='ADMISSION').map(product=>`<option value="${esc(product.id)}">${esc(product.name)}</option>`).join('')}</select></label><label>Day<select name="day"><option value="">Both days</option>${dayOptions}</select></label><label>Payment<select name="payment"><option value="">Paid and complimentary</option><option value="paid">Paid</option><option value="complimentary">Complimentary</option></select></label><label>Attendance<select name="checked"><option value="">Any check-in state</option><option value="checked">Checked in</option><option value="not-checked">Not checked in</option></select></label><button type="reset" class="button secondary compact">Clear filters</button></form><p id="specialAttendanceCount" aria-live="polite"></p><div id="specialAttendanceList" class="ranch-list">${attendees}</div></section>
      <section id="specialCompetition" class="special-event-admin-section"><h3>Mini competition</h3><div class="ranch-list">${competition}</div><h4>Email all competitors</h4><form id="specialCompetitorEmailForm" class="ranch-form-grid"><label class="wide">Subject<input name="subject" required maxlength="240" value="Kingdom of Fear Mini Competition update"></label><label class="wide">Operational message<textarea name="body_text" required rows="6"></textarea></label><button class="button secondary compact" name="preview" type="button">Preview recipients</button><button class="button compact" type="submit">Review &amp; email all competitors</button><p class="wide" id="specialCompetitorEmailStatus" aria-live="polite">This is an operational event message, not marketing. Staging delivery remains disabled.</p></form></section>
      <section id="specialTasks" class="special-event-admin-section"><h3>Event tracker</h3><div class="ranch-list">${tasks}</div><form id="specialTaskForm" class="ranch-form-grid"><label class="wide">Task<input name="title" required maxlength="240"></label><label>Status<select name="status"><option>OPEN</option><option>IN_PROGRESS</option><option>BLOCKED</option><option>DONE</option><option>CANCELLED</option></select></label><label>Due date<input name="due_at" type="date"></label><label>Assigned to<input name="assigned_to" maxlength="160"></label><label class="wide">Reason<input name="reason" required value="Event tracker update"></label><button class="button compact" type="submit">Add tracker task</button></form></section>
      <section id="specialDocuments" class="special-event-admin-section"><h3>Private documents & evidence</h3><div class="ranch-list">${documents}</div><form id="specialDocumentForm" class="ranch-form-grid" enctype="multipart/form-data"><input type="hidden" name="event_id" value="${esc(event.id)}"><label>Title<input name="title" required maxlength="240"></label><label>Category<select name="category"><option>CONTRACT</option><option>INVOICE</option><option>INSURANCE</option><option>RISK_ASSESSMENT</option><option>TRACKER</option><option>ARTWORK</option><option>OTHER</option></select></label><label class="wide">Private file<input name="file" type="file" accept=".pdf,.docx,.xlsx,.csv,image/jpeg,image/png,image/webp" required></label><button class="button compact" type="submit">Upload private version</button><small class="wide">Default maximum 25 MB. Stored privately; version records are immutable.</small></form></section>
      <section id="specialActivity" class="special-event-admin-section"><h3>Activity & audit history</h3><div class="ranch-list">${activity}</div></section>
      <section id="specialSettings" class="special-event-admin-section"><h3>Event presentation</h3><form id="specialPresentationForm" class="ranch-form-grid"><label class="wide">Approved event artwork<input id="specialArtworkFile" name="artwork_file" type="file" accept="image/jpeg,image/png,image/webp"></label><label class="wide">Current artwork URL<input name="artwork_url" value="${esc(event.artwork_url||'')}" readonly placeholder="No approved artwork uploaded"></label><small class="wide">Upload only the owner-approved Johnny Rossato poster. The public page never invents replacement artwork.</small><label>Event title<input name="title" required maxlength="240" value="${esc(event.title)}"></label><label>Subtitle<input name="subtitle" maxlength="240" value="${esc(event.subtitle||'')}"></label><label class="wide">Short listing description<input name="public_summary" maxlength="500" value="${esc(event.public_summary||'')}"></label><label class="wide">Event introduction<textarea name="public_description" rows="4">${esc(event.public_description||'')}</textarea></label><label>Venue name<input name="venue_name" required maxlength="240" value="${esc(event.venue_name)}"></label><label>Venue address<input name="venue_address" maxlength="500" value="${esc(event.venue_address||'')}"></label><label class="wide">Confirmed venue information<textarea name="venue_notes" rows="3">${esc(event.venue_notes||'')}</textarea></label><label><input name="public_presentation_approved" type="checkbox" ${Number(event.public_presentation_approved)?'checked':''}> Public presentation approved</label><label class="wide">Reason<input name="reason" required value="Event presentation update"></label><button class="button compact" type="submit">Save presentation</button></form><h3>Safety &amp; operational settings</h3><form id="specialSafetyForm" class="ranch-form-grid"><label>Saturday capacity<input name="saturday_capacity" type="number" min="1" value="${data.days?.[0]?.capacity??''}" placeholder="Unconfirmed"></label><label>Sunday capacity<input name="sunday_capacity" type="number" min="1" value="${data.days?.[1]?.capacity??''}" placeholder="Unconfirmed"></label><label class="wide">Under-18 conditions<textarea name="age_terms" rows="3">${esc(event.age_terms||'')}</textarea></label><label><input name="age_terms_confirmed" type="checkbox" ${Number(event.age_terms_confirmed)?'checked':''}> Venue terms confirmed</label><label class="wide">Refund and transfer policy<textarea name="refund_policy" rows="3">${esc(event.refund_policy||'')}</textarea></label><label><input name="refund_policy_confirmed" type="checkbox" ${Number(event.refund_policy_confirmed)?'checked':''}> Policy confirmed</label><label><input name="payment_integration_verified" type="checkbox" ${Number(event.payment_integration_verified)?'checked':''}> Payment integration verified</label><label><input name="production_installation_verified" type="checkbox" ${Number(event.production_installation_verified)?'checked':''}> Production installation verified</label><label class="wide">Reason<input name="reason" required value="Owner review of operational settings"></label><button class="button compact" type="submit">Save settings</button><button class="button secondary compact" id="specialPublishCheck" type="button">Check publication gate</button></form></section><section id="specialLaunch" class="special-event-admin-section special-event-launch-controls"><h3>Publication settings</h3><p>Opening sales publishes the event and activates every configured product together. Products without allocations remain inactive; only the Loyalty Weekend Pass requires its password.</p><div><button class="button" id="specialOpenSales" type="button" ${data.ready?'':'disabled'}>Open Event &amp; Ticket Sales</button><button class="button secondary" id="specialCloseSales" type="button" ${event.status==='PUBLISHED'&&Number(event.checkout_enabled)?'':'disabled'}>Close Ticket Sales</button></div><small>Both actions require explicit owner confirmation and are recorded in immutable activity history. No action is scheduled automatically.</small></section>`;
      mountSpecialOrders(data.bookings||[]);
      const specialBookingHeading=[...document.querySelectorAll('#specialBookings h4')].find(node=>node.textContent.trim()==='All bookings');
      specialBookingHeading?.insertAdjacentHTML('beforeend',` <label>Sort by <select id="specialBookingSort">${bookingSortOptions(state.specialBookingSort||'newest')}</select></label>`);
      $('#specialSafetyForm')?.querySelector('label')?.insertAdjacentHTML('afterend',`<label>Saturday evening capacity<input name="saturday_evening_capacity" type="number" min="1" value="${event.saturday_evening_capacity??''}" placeholder="Unconfirmed"><small>${Number(event.saturday_evening_capacity_confirmed)?'VENUE CONFIRMED':'PROVISIONAL — VENUE CONFIRMATION REQUIRED'}</small></label><label><input name="saturday_evening_capacity_confirmed" type="checkbox" ${Number(event.saturday_evening_capacity_confirmed)?'checked':''}> Venue confirms Saturday evening capacity</label>`);
      $('#specialSettings')?.insertAdjacentHTML('beforeend',`<div class="special-event-media-admin"><h3>Promotional video</h3><p>Upload an H.264/AAC MP4, MOV or M4V up to 100 MB using secure chunked R2 transfer. The server verifies the container and codecs before saving it. Video remains private while the event is Draft.</p><form id="specialVideoUploadForm" class="ranch-form-grid" enctype="multipart/form-data"><input type="hidden" name="event_id" value="${esc(event.id)}"><input type="hidden" name="media_type" value="PROMO_VIDEO"><label class="wide">Promotional video<input name="file" type="file" accept=".mp4,.mov,.m4v,video/mp4,video/quicktime,video/x-m4v" required></label><p class="wide" id="specialVideoSelection" aria-live="polite">Choose an MP4, MOV or M4V file.</p><label>Title<input name="title" maxlength="240" value="${esc(event.promo_video_title||'')}"></label><label class="wide">Caption<textarea name="caption" rows="3">${esc(event.promo_video_caption||'')}</textarea></label><progress class="wide" id="specialVideoProgress" value="0" max="100" hidden></progress><p class="wide" id="specialVideoStatus" aria-live="polite"></p><button class="button compact" type="submit">Upload private video version</button></form>${event.promo_video_url?`<video class="wide" controls playsinline preload="metadata" src="${esc(protectedSpecialEventMediaUrl(event.promo_video_url))}"></video>`:''}<form id="specialVideoSettingsForm" class="ranch-form-grid"><label>Title<input name="title" maxlength="240" value="${esc(event.promo_video_title||'')}"></label><label class="wide">Caption<textarea name="caption" rows="3">${esc(event.promo_video_caption||'')}</textarea></label><label><input name="display_enabled" type="checkbox" ${Number(event.promo_video_display_enabled)?'checked':''}> Display video on event page</label><button class="button compact" type="submit">Save video display</button>${event.promo_video_url?'<button class="button secondary compact" id="specialRemoveVideo" type="button">Remove displayed video</button>':''}</form></div>`);
      $('#specialSettings')?.insertAdjacentHTML('beforeend',`<div class="special-event-media-admin"><h3>Instructor profile &amp; choreographies</h3><form id="specialInstructorForm" class="ranch-form-grid"><label>Name<input name="name" value="${esc(event.instructor_name||'')}"></label><label>Official website<input name="website" type="url" value="${esc(event.instructor_website_url||'')}"></label><label class="wide">Introduction<textarea name="intro" rows="3">${esc(event.instructor_intro||'')}</textarea></label><label class="wide">Biography<textarea name="biography" rows="5">${esc(event.instructor_biography||'')}</textarea></label><label class="wide">Photo caption<input name="photo_caption" value="${esc(event.instructor_photo_caption||'')}"></label><button class="button compact" type="submit">Save instructor profile</button></form><form id="specialInstructorPhotoForm" class="ranch-form-grid" enctype="multipart/form-data"><input type="hidden" name="event_id" value="${esc(event.id)}"><input type="hidden" name="media_type" value="INSTRUCTOR_PHOTO"><label class="wide">Approved instructor photo<input name="file" type="file" accept="image/jpeg,image/png,image/webp" required></label><button class="button compact" type="submit">Upload photo version</button>${event.instructor_photo_url?'<button class="button secondary compact" id="specialRemoveInstructorPhoto" type="button">Remove displayed photo</button>':''}</form><h4>Verified choreographies</h4><div class="ranch-list">${(data.choreographies||[]).map(item=>`<article data-choreography="${esc(item.id)}"><strong>${esc(item.title)}</strong><span>Order ${Number(item.display_order)}</span><button class="button secondary compact" data-delete-choreography type="button">Remove</button></article>`).join('')||emptyPanel('No verified choreographies added.')}</div><form id="specialChoreographyForm" class="ranch-form-grid"><label>Title<input name="title" required></label><label>Verified HTTPS link<input name="info_url" type="url"></label><label>Display order<input name="display_order" type="number" min="0" value="1"></label><button class="button compact" type="submit">Add choreography</button></form></div>`);
      const choreographyForm=$('#specialChoreographyForm');
      if(choreographyForm){choreographyForm.innerHTML='<input name="id" type="hidden"><label>Title<input name="title" required></label><label>CopperKnob HTTPS link<input name="copperknob_url" type="url"></label><label>BootStepper HTTPS link<input name="bootstepper_url" type="url"></label><label>Display order<input name="display_order" type="number" min="0" value="1"></label><button class="button compact" type="submit">Save choreography</button>';(data.choreographies||[]).forEach(item=>{const row=document.querySelector(`[data-choreography="${CSS.escape(item.id)}"]`);if(!row)return;row.dataset.title=item.title;row.dataset.copperknob=item.copperknob_url||'';row.dataset.bootstepper=item.bootstepper_url||'';row.dataset.order=String(item.display_order);row.querySelector('[data-delete-choreography]')?.insertAdjacentHTML('beforebegin','<button class="button secondary compact" data-edit-choreography type="button">Edit</button>');});}
      wireSpecialEventForms(event,data.products||[],data);
    }catch(error){box.innerHTML=lockedPanel('Special Events unavailable',error.message);}
  }
  function wireSpecialEventForms(currentEvent,products,data){
    const refundSection=$('#specialBookings');
    if(refundSection){
      refundSection.querySelector('.special-event-day-grid')?.insertAdjacentHTML('beforeend',`<article><strong>Recorded external refunds</strong><b>${moneyPence(data.reporting?.external_refunds_pence||0)}</b></article>`);
      refundSection.querySelector('.special-event-day-grid')?.insertAdjacentHTML('afterend','<h4>Record a completed SumUp refund</h4><p>This records a verified full refund and cancels its tickets. It does not send money, email the customer or reopen sales.</p><form id="specialExternalRefund" class="ranch-form-grid"><label>Booking reference<input name="reference" required maxlength="120"></label><button type="submit" class="button secondary compact">Verify completed refund</button><p class="wide" data-refund-status role="status"></p><button type="button" class="button compact" data-record-refund hidden>Record refund &amp; cancel admission</button></form>');
      const form=$('#specialExternalRefund'),status=form?.querySelector('[data-refund-status]'),record=form?.querySelector('[data-record-refund]');
      let verifiedReference='', revision=0;
      form?.addEventListener('input',()=>{revision++;verifiedReference='';record.hidden=true;status.textContent='';});
      form?.addEventListener('submit',async event=>{
        event.preventDefault();
        const reference=form.elements.reference.value.trim().toUpperCase(), attempt=++revision;
        if(!reference)return;
        verifiedReference='';record.hidden=true;status.textContent='Checking SumUp…';
        try{
          const result=await jsonFetch(`${ADMIN_API_PREFIX}/special-event-refund-preview?reference=${encodeURIComponent(reference)}&verify_provider=1`,{cache:'no-store'});
          if(attempt!==revision)return;
          if(!result.full_refund||result.booking?.status!=='PAID'){
            status.textContent='No completed full refund was verified for an active booking. Nothing was changed.';return;
          }
          verifiedReference=reference;record.hidden=false;
          status.textContent=`${reference}: verified ${moneyPence(result.confirmed_refund_pence)} external refund. Recording it will cancel ${Number(result.booking.quantity)} ticket(s).`;
        }catch(error){if(attempt===revision)status.textContent=error.message;}
      });
      record?.addEventListener('click',async()=>{
        const reference=verifiedReference;
        if(!reference||!window.confirm(`Record the verified external refund and cancel admission for ${reference}? No payment or email will be sent.`))return;
        record.disabled=true;form.elements.reference.disabled=true;
        try{
          await jsonFetch(`${ADMIN_API_PREFIX}/special-event-record-external-refund`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({reference,confirmation:`RECORD EXTERNAL REFUND ${reference}`})});
          await loadSpecialEvents();
          const refreshed=$('#specialExternalRefund [data-refund-status]');
          if(refreshed)refreshed.textContent=`${reference}: refund recorded and admission cancelled.`;
        }catch(error){status.textContent=error.message;record.disabled=false;form.elements.reference.disabled=false;}
      });
    }
    const complimentaryForm=$('#specialComplimentaryForm'),complimentaryBox=$('#specialComplimentaryAttendees');
    const attendanceFilters=$('#specialAttendanceFilters'),attendanceRows=$$('#specialAttendanceList .special-attendee-row'),attendanceCount=$('#specialAttendanceCount');
    const ownerPaymentTest=$('#specialOwnerPaymentTest');
    if(ownerPaymentTest&&!$('#specialReconcilePending'))ownerPaymentTest.insertAdjacentHTML('beforebegin','<h4>SumUp payment reconciliation</h4><p>Authoritatively recheck pending Special Event checkouts. Only SumUp-verified paid transactions are fulfilled; failed or expired checkouts release their holds.</p><button class="button compact" id="specialReconcilePending" type="button">Reconcile pending payments</button><p id="specialReconcilePendingStatus" role="status"></p><h4>Full payment and email audit</h4><p>Recheck every Johnny booking against SumUp and the email provider. Recovery is limited to verified paid transactions that pass product, venue-day and competition capacity checks.</p><button class="button secondary compact" id="specialAuditRecoverPayments" type="button">Audit and recover verified payments</button><p id="specialAuditRecoverPaymentsStatus" role="status"></p>');
    if(ownerPaymentTest&&!$('#specialCustomerEmailRecovery'))ownerPaymentTest.insertAdjacentHTML('beforebegin','<h4>Approved launch recovery</h4><p>Send the six owner-approved paid customer confirmations exactly once, or refund only the two approved owner payment tests after SumUp verification.</p><button class="button compact" id="specialCustomerEmailRecovery" type="button">Send six missing confirmations</button><button class="button secondary compact" data-special-owner-refund="BSE-261107-B83249" type="button">Refund £15 owner test</button><button class="button secondary compact" data-special-owner-refund="BSE-261107-D2B4B8" type="button">Refund £35 owner test</button><p id="specialRecoveryStatus" role="status"></p>');
    const filterAttendance=()=>{if(!attendanceFilters)return;const values={...Object.fromEntries(new FormData(attendanceFilters)),day:attendanceFilters.elements.day.value},needle=String(values.search||'').trim().toLowerCase();let visible=0;attendanceRows.forEach(row=>{const entitledDays=(row.dataset.days||'').split(' '),stateDays=(row.dataset[values.checked==='checked'?'checkedDays':'uncheckedDays']||'').split(' '),attendanceMatch=!values.checked||(values.day?stateDays.includes(values.day):row.dataset.checkedState===values.checked),matches=(!needle||(row.dataset.attendeeName||'').includes(needle)||(row.dataset.bookingReference||'').includes(needle))&&(!values.product||row.dataset.productId===values.product)&&(!values.day||entitledDays.includes(values.day))&&(!values.payment||row.dataset.paymentKind===values.payment)&&attendanceMatch;row.hidden=!matches;if(matches)visible++;});if(attendanceCount)attendanceCount.textContent=`${visible} attendee${visible===1?'':'s'} shown`;};
    attendanceFilters?.addEventListener('input',filterAttendance);attendanceFilters?.addEventListener('change',filterAttendance);attendanceFilters?.addEventListener('reset',()=>setTimeout(filterAttendance));filterAttendance();
    $('#specialBookingSort')?.addEventListener('change',event=>{state.specialBookingSort=event.currentTarget.value;loadSpecialEvents();});
    $('#specialReconcilePending')?.addEventListener('click',async event=>{if(!confirm('Check every pending Special Event checkout against SumUp now? Only authoritative paid, failed or expired statuses will be applied.'))return;const button=event.currentTarget,status=$('#specialReconcilePendingStatus');button.disabled=true;status.textContent='Checking pending payments securely…';try{const result=await jsonFetch(`${ADMIN_API_PREFIX}/special-event-reconcile-pending`,{method:'POST',body:JSON.stringify({confirmation:'RECONCILE PENDING SPECIAL EVENT PAYMENTS'})},60000);status.textContent=`Checked ${result.inspected}: ${result.paid} paid fulfilled, ${result.failed_or_expired} failed/expired released, ${result.pending} still pending, ${result.errors} verification error(s).`;toast(status.textContent,result.errors?'warning':'success');await loadSpecialEvents();}catch(error){status.textContent=error.message;toast(error.message,'error');button.disabled=false;}});
    $('#specialAuditRecoverPayments')?.addEventListener('click',async event=>{if(!confirm('Audit every Johnny payment and recover only SumUp-verified PAID transactions that pass all capacity checks? Missing confirmations will be queued idempotently.'))return;const button=event.currentTarget,status=$('#specialAuditRecoverPaymentsStatus');button.disabled=true;status.textContent='Auditing SumUp payments, capacity and confirmation delivery…';try{const result=await jsonFetch(`${ADMIN_API_PREFIX}/special-event-payment-email-audit`,{method:'POST',body:JSON.stringify({confirmation:'AUDIT AND RECOVER VERIFIED JOHNNY PAYMENTS'})},120000);status.textContent=`Checked ${result.inspected}: ${result.repaired} recovered, ${result.capacity_blocked} capacity-blocked, ${result.failed} failed, ${result.pending} pending, ${result.errors} verification error(s).`;toast(status.textContent,result.capacity_blocked||result.errors?'warning':'success');await loadSpecialEvents();}catch(error){status.textContent=error.message;toast(error.message,'error');button.disabled=false;}});
    $('#specialCustomerEmailRecovery')?.addEventListener('click',async event=>{if(!confirm('Send exactly one confirmation to each of the six verified paid customer bookings? Already-sent confirmations will not be duplicated.'))return;const button=event.currentTarget,status=$('#specialRecoveryStatus');button.disabled=true;status.textContent='Sending the six verified confirmations…';try{const result=await jsonFetch(`${ADMIN_API_PREFIX}/special-events?id=special-event-johnny-rossato-2027`,{method:'PATCH',body:JSON.stringify({action:'RECOVER_PAID_CUSTOMER_CONFIRMATIONS',confirmation:'SEND SIX VERIFIED CONFIRMATIONS',references:['BSE-261107-41DE4D','BSE-261107-9756EC','BSE-261107-B0903D','BSE-261107-0DB9E2','BSE-261107-0B405B','BSE-261107-B4710B']})},60000);status.textContent=`Provider accepted ${result.results.filter(item=>item.status==='SENT').length} unique confirmations.`;toast(status.textContent,'success');await loadSpecialEvents();}catch(error){status.textContent=error.message;toast(error.message,'error');button.disabled=false;}});
    $$('[data-special-owner-refund]').forEach(button=>button.addEventListener('click',async event=>{const reference=event.currentTarget.dataset.specialOwnerRefund,status=$('#specialRecoveryStatus');if(!confirm(`Refund the verified owner test ${reference}? Admission is cancelled only after SumUp confirms the refund.`))return;event.currentTarget.disabled=true;status.textContent=`Verifying and refunding ${reference}…`;try{const result=await jsonFetch(`${ADMIN_API_PREFIX}/special-event-owner-test-refund`,{method:'POST',body:JSON.stringify({reference,confirmation:`REFUND ${reference}`})},60000);status.textContent=`${reference}: £${(Number(result.refund_amount_pence||0)/100).toFixed(2)} refund confirmed; booking ${result.booking?.status||'updated'}.`;toast(status.textContent,'success');await loadSpecialEvents();}catch(error){status.textContent=error.message;toast(error.message,'error');}}));
    const rebuildComplimentaryAttendees=()=>{if(!complimentaryForm||!complimentaryBox)return;const option=complimentaryForm.elements.product_id.selectedOptions[0],junior=option?.dataset.junior==='1',competition=option?.dataset.competition==='1',count=Math.max(1,Number(complimentaryForm.elements.quantity.value)||1);complimentaryBox.innerHTML=`<fieldset><legend>Named attendees</legend>${Array.from({length:count},(_,index)=>`<div class="special-attendee-fields"><h4>Attendee ${index+1}</h4><label>Name<input data-comp-name required maxlength="120"></label><label>Age at event<input data-comp-age type="number" min="${junior?0:18}" max="${junior?17:120}" required></label>${junior?'<label>Responsible adult name<input data-comp-guardian-name required></label><label>Responsible adult email<input data-comp-guardian-email type="email" required></label><label>Responsible adult phone<input data-comp-guardian-phone required></label>':''}${competition?'<label class="check-row"><input data-comp-competition type="checkbox"><span>Include owner-authorised complimentary competition entry</span></label>':''}</div>`).join('')}</fieldset>`;};
    complimentaryForm?.elements.product_id.addEventListener('change',rebuildComplimentaryAttendees);complimentaryForm?.elements.quantity.addEventListener('input',rebuildComplimentaryAttendees);rebuildComplimentaryAttendees();
    complimentaryForm?.addEventListener('submit',async event=>{event.preventDefault();const form=event.currentTarget,rows=[...form.querySelectorAll('.special-attendee-fields')],attendees=rows.map(row=>({name:row.querySelector('[data-comp-name]').value,age:Number(row.querySelector('[data-comp-age]').value),guardian_name:row.querySelector('[data-comp-guardian-name]')?.value||'',guardian_email:row.querySelector('[data-comp-guardian-email]')?.value||'',guardian_phone:row.querySelector('[data-comp-guardian-phone]')?.value||''})),competition_attendee_indexes=rows.map((row,index)=>row.querySelector('[data-comp-competition]')?.checked?index:null).filter(index=>index!=null),values=Object.fromEntries(new FormData(form));values.action='ISSUE_COMPLIMENTARY_TICKETS';values.quantity=Number(values.quantity);values.attendees=attendees;values.competition_attendee_indexes=competition_attendee_indexes;if(!confirm(`Issue ${values.quantity} complimentary ${form.elements.product_id.selectedOptions[0].textContent.trim()} ticket(s) to ${values.recipient_name}? No payment will be created.`))return;const button=form.querySelector('[type=submit]');button.disabled=true;try{const result=await jsonFetch(`${ADMIN_API_PREFIX}/special-events?id=special-event-johnny-rossato-2027`,{method:'PATCH',body:JSON.stringify(values)});toast(`Complimentary booking ${result.reference} issued. Email remains disabled.`,'success');await loadSpecialEvents();}catch(error){toast(error.message,'error');button.disabled=false;}});
    $$('[data-cancel-complimentary]').forEach(button=>button.addEventListener('click',async()=>{const row=button.closest('[data-special-booking]'),reason=prompt('Reason for cancelling these complimentary tickets:');if(!reason?.trim())return;if(!confirm('Cancel these complimentary tickets, invalidate admission and release their capacity?'))return;try{await jsonFetch(`${ADMIN_API_PREFIX}/special-events?id=special-event-johnny-rossato-2027`,{method:'PATCH',body:JSON.stringify({action:'CANCEL_COMPLIMENTARY_TICKETS',booking_id:row.dataset.specialBooking,reason})});toast('Complimentary tickets cancelled and capacity released.','success');await loadSpecialEvents();}catch(error){toast(error.message,'error');}}));
    $$('[data-recover-corrected-confirmation]').forEach(button=>button.addEventListener('click',async()=>{const row=button.closest('[data-special-booking]'),correctedEmail=prompt('Enter the verified corrected recipient address:','jemma-hill@hotmail.com');if(!correctedEmail?.trim())return;if(!confirm(`Send one replacement confirmation to ${correctedEmail.trim()}? The paid booking and original bounced provider record will be preserved.`))return;button.disabled=true;try{const result=await jsonFetch(`${ADMIN_API_PREFIX}/special-events?id=special-event-johnny-rossato-2027`,{method:'PATCH',body:JSON.stringify({action:'RECOVER_CORRECTED_CONFIRMATION',booking_id:row.dataset.specialBooking,corrected_email:correctedEmail.trim(),confirmation:'SEND ONE CORRECTED CONFIRMATION'})},60000);toast(`Replacement accepted by Resend (${result.provider_id}). Verify delivery before retrying.`,'success');await loadSpecialEvents();}catch(error){button.disabled=false;toast(error.message,'error');}}));
    $('#specialInstructorForm')?.addEventListener('submit',async event=>{event.preventDefault();const values=Object.fromEntries(new FormData(event.currentTarget));try{await jsonFetch(`${ADMIN_API_PREFIX}/special-events?id=special-event-johnny-rossato-2027`,{method:'PATCH',body:JSON.stringify({action:'UPDATE_INSTRUCTOR',...values})});toast('Instructor profile saved.','success');await loadSpecialEvents();}catch(error){toast(error.message,'error');}});
    $('#specialInstructorPhotoForm')?.addEventListener('submit',async event=>{event.preventDefault();const form=event.currentTarget,button=form.querySelector('button');button.disabled=true;try{const response=await fetch(`${ADMIN_API_PREFIX}/special-event-media/upload`,{method:'POST',body:new FormData(form),credentials:'same-origin'}),data=await response.json();if(!response.ok)throw new Error(data.error||'Photo upload failed.');toast(`Instructor photo version ${data.version} uploaded.`,'success');await loadSpecialEvents();}catch(error){toast(error.message,'error');button.disabled=false;}});
    $('#specialRemoveInstructorPhoto')?.addEventListener('click',async()=>{try{await jsonFetch(`${ADMIN_API_PREFIX}/special-events?id=special-event-johnny-rossato-2027`,{method:'PATCH',body:JSON.stringify({action:'REMOVE_EVENT_MEDIA',media_type:'INSTRUCTOR_PHOTO'})});toast('Displayed instructor photo removed; stored versions preserved.','success');await loadSpecialEvents();}catch(error){toast(error.message,'error');}});
    $('#specialChoreographyForm')?.addEventListener('submit',async event=>{event.preventDefault();const values=Object.fromEntries(new FormData(event.currentTarget));values.action='UPSERT_CHOREOGRAPHY';values.display_order=Number(values.display_order);try{await jsonFetch(`${ADMIN_API_PREFIX}/special-events?id=special-event-johnny-rossato-2027`,{method:'PATCH',body:JSON.stringify(values)});toast('Choreography saved.','success');await loadSpecialEvents();}catch(error){toast(error.message,'error');}});
    $$('[data-edit-choreography]').forEach(button=>button.addEventListener('click',()=>{const row=button.closest('[data-choreography]'),form=$('#specialChoreographyForm');form.elements.id.value=row.dataset.choreography;form.elements.title.value=row.dataset.title;form.elements.copperknob_url.value=row.dataset.copperknob;form.elements.bootstepper_url.value=row.dataset.bootstepper;form.elements.display_order.value=row.dataset.order;form.scrollIntoView({behavior:'smooth',block:'center'});}));
    $$('[data-delete-choreography]').forEach(button=>button.addEventListener('click',async()=>{const row=button.closest('[data-choreography]');try{await jsonFetch(`${ADMIN_API_PREFIX}/special-events?id=special-event-johnny-rossato-2027`,{method:'PATCH',body:JSON.stringify({action:'DELETE_CHOREOGRAPHY',id:row.dataset.choreography})});toast('Choreography removed.','success');await loadSpecialEvents();}catch(error){toast(error.message,'error');}}));
    const videoInput=$('#specialVideoUploadForm input[name="file"]'),videoSelection=$('#specialVideoSelection');videoInput?.addEventListener('change',()=>{const file=videoInput.files?.[0];videoSelection.textContent=file?`${file.name} · ${(file.size/1024/1024).toFixed(1)} MB · ${file.type||'format will be verified by the server'}`:'Choose an MP4, MOV or M4V file.';});
    $('#specialVideoUploadForm')?.addEventListener('submit',async event=>{event.preventDefault();const form=event.currentTarget,button=form.querySelector('button'),file=form.elements.file.files?.[0],progress=$('#specialVideoProgress'),status=$('#specialVideoStatus');if(!file)return;const extension=(file.name.split('.').pop()||'').toLowerCase(),supported=['mp4','mov','m4v'].includes(extension)&&(!file.type||['video/mp4','video/quicktime','video/x-m4v'].includes(file.type));if(!supported){status.textContent='Choose an MP4, MOV or M4V. The server will verify H.264 video and AAC audio before saving it.';return;}if(file.size>100*1024*1024){status.textContent='This video is over 100 MB. Export a smaller H.264/AAC video.';return;}const hexDigest=async blob=>[...new Uint8Array(await crypto.subtle.digest('SHA-256',await blob.arrayBuffer()))].map(byte=>byte.toString(16).padStart(2,'0')).join('');button.disabled=true;progress.hidden=false;progress.value=0;try{status.textContent='Preparing secure chunked upload…';const start=await jsonFetch(`${ADMIN_API_PREFIX}/special-event-media/multipart/start`,{method:'POST',body:JSON.stringify({event_id:form.elements.event_id.value,media_type:'PROMO_VIDEO',name:file.name,type:file.type,size:file.size,title:form.elements.title.value,caption:form.elements.caption.value})});const partSize=Number(start.part_size||6*1024*1024),total=Math.ceil(file.size/partSize),parts=[];for(let index=0;index<total;index++){const blob=file.slice(index*partSize,Math.min(file.size,(index+1)*partSize)),sha256=await hexDigest(blob);let stored=null,lastError=null;for(let attempt=1;attempt<=3&&!stored;attempt++){status.textContent=`Uploading video part ${index+1} of ${total}${attempt>1?` (retry ${attempt-1})`:''}…`;try{const result=await fetch(`${ADMIN_API_PREFIX}/special-event-media/multipart/part`,{method:'POST',credentials:'same-origin',headers:{'X-Special-Upload-Id':start.upload_id,'X-Part-Number':String(index+1),'X-Part-SHA256':sha256,'Content-Type':'application/octet-stream'},body:blob});const type=result.headers.get('content-type')||'',data=type.includes('application/json')?await result.json():{};if(!result.ok)throw new Error(data.error||`Video part ${index+1} failed with HTTP ${result.status}. Sign in again if Access expired.`);stored=data.part;}catch(error){lastError=error;if(attempt<3)await new Promise(resolve=>setTimeout(resolve,750*attempt));}}if(!stored)throw lastError||new Error(`Video part ${index+1} failed.`);parts.push(stored);progress.value=Math.round(((index+1)/total)*90);}status.textContent='Finalising and verifying the video container and codecs…';const completed=await jsonFetch(`${ADMIN_API_PREFIX}/special-event-media/multipart/complete`,{method:'POST',body:JSON.stringify({upload_id:start.upload_id,parts})},60000);progress.value=100;status.textContent=`Private video version ${completed.version} uploaded and ready to preview.`;toast(status.textContent,'success');await loadSpecialEvents();}catch(error){status.textContent=`${error.message||'Video upload failed.'} You can select the same file and retry safely.`;toast(status.textContent,'error');button.disabled=false;}});
    $('#specialRemoveVideo')?.addEventListener('click',async()=>{if(!confirm('Remove the displayed promotional video? Stored versions and audit history will be preserved.'))return;try{await jsonFetch(`${ADMIN_API_PREFIX}/special-events?id=special-event-johnny-rossato-2027`,{method:'PATCH',body:JSON.stringify({action:'REMOVE_EVENT_MEDIA',media_type:'PROMO_VIDEO'})});toast('Displayed promotional video removed.','success');await loadSpecialEvents();}catch(error){toast(error.message,'error');}});
    $('#specialVideoSettingsForm')?.addEventListener('submit',async event=>{event.preventDefault();const form=event.currentTarget,values=Object.fromEntries(new FormData(form));values.action='UPDATE_PROMO_VIDEO';values.display_enabled=form.elements.display_enabled.checked;try{await jsonFetch(`${ADMIN_API_PREFIX}/special-events?id=special-event-johnny-rossato-2027`,{method:'PATCH',body:JSON.stringify(values)});toast('Promotional video settings saved.','success');await loadSpecialEvents();}catch(error){toast(error.message,'error');}});
    $$('[data-save-product]').forEach(button=>button.addEventListener('click',async()=>{const row=button.closest('[data-special-product]'),state=row.querySelector('[data-product-state]').value,pounds=Number(row.querySelector('[data-product-price]').value),price=Math.round(pounds*100),limit=Number(row.querySelector('[data-product-limit]').value),description=row.querySelector('[data-product-description]').value,product=products.find(item=>item.id===row.dataset.specialProduct);if(!Number.isFinite(pounds)||pounds<0||Math.abs(pounds*100-price)>.001){toast('Enter a valid price with no more than two decimal places.','error');return;}const reason=prompt('Reason for this ticket configuration change:');if(!reason?.trim())return;button.disabled=true;try{await jsonFetch(`${ADMIN_API_PREFIX}/special-events?id=special-event-johnny-rossato-2027`,{method:'PATCH',body:JSON.stringify({action:'UPDATE_PRODUCT',product_id:row.dataset.specialProduct,price_pence:price,allocation:product.allocation,description,max_per_checkout:limit,release_state:state,reason})});toast('Ticket product settings updated.','success');await loadSpecialEvents();}catch(error){toast(error.message,'error');button.disabled=false;}}));
    $$('[data-save-allocation]').forEach(button=>button.addEventListener('click',async()=>{const row=button.closest('[data-allocation-product]'),allocation=Number(row.querySelector('[data-allocation-value]').value);if(!Number.isInteger(allocation)||allocation<0){toast('Enter a non-negative whole-number allocation.','error');return;}const reason=prompt('Reason for this allocation change:');if(!reason?.trim())return;if(!confirm(`Save allocation ${allocation} for this ticket? Existing paid, complimentary and held tickets remain protected.`))return;button.disabled=true;try{await jsonFetch(`${ADMIN_API_PREFIX}/special-events?id=special-event-johnny-rossato-2027`,{method:'PATCH',body:JSON.stringify({action:'UPDATE_ALLOCATION',product_id:row.dataset.allocationProduct,allocation,reason})});toast('Ticket allocation updated and audited.','success');await loadSpecialEvents();}catch(error){toast(error.message,'error');button.disabled=false;}}));
    $('#specialAccessPasswordForm')?.addEventListener('submit',async event=>{event.preventDefault();const form=event.currentTarget,button=form.querySelector('button');button.disabled=true;try{const values=Object.fromEntries(new FormData(form));await jsonFetch(`${ADMIN_API_PREFIX}/special-events?id=special-event-johnny-rossato-2027`,{method:'PATCH',body:JSON.stringify({action:'CONFIGURE_ACCESS_PASSWORD',...values})});form.reset();toast('Restricted-release credential stored securely.','success');await loadSpecialEvents();}catch(error){toast(error.message,'error');button.disabled=false;}});
    $('#specialPresentationForm')?.addEventListener('submit',async event=>{event.preventDefault();const form=event.currentTarget,button=form.querySelector('button'),file=form.elements.artwork_file.files?.[0];button.disabled=true;try{let artworkUrl=form.elements.artwork_url.value;if(file){const upload=new FormData();upload.set('file',file);upload.set('event_id','special-event-johnny-rossato-2027');const response=await fetch(`${ADMIN_API_PREFIX}/special-event-artwork/upload`,{method:'POST',body:upload,credentials:'same-origin'}),result=await response.json();if(!response.ok)throw new Error(result.error||'Artwork upload failed.');artworkUrl=result.url;}const values=Object.fromEntries(new FormData(form));values.action='UPDATE_PRESENTATION';values.artwork_url=artworkUrl;values.public_presentation_approved=form.elements.public_presentation_approved.checked;delete values.artwork_file;await jsonFetch(`${ADMIN_API_PREFIX}/special-events?id=special-event-johnny-rossato-2027`,{method:'PATCH',body:JSON.stringify(values)});toast('Event presentation saved.','success');await loadSpecialEvents();}catch(error){toast(error.message,'error');button.disabled=false;}});
    $('#specialProgrammeForm')?.addEventListener('submit',async event=>{event.preventDefault();const form=event.currentTarget,values=Object.fromEntries(new FormData(form));values.action='UPSERT_PROGRAMME_ITEM';values.display_order=Number(values.display_order||0);try{await jsonFetch(`${ADMIN_API_PREFIX}/special-events?id=special-event-johnny-rossato-2027`,{method:'PATCH',body:JSON.stringify(values)});toast('Programme item saved.','success');await loadSpecialEvents();}catch(error){toast(error.message,'error');}});
    $('#specialTaskForm')?.addEventListener('submit',async event=>{event.preventDefault();const values=Object.fromEntries(new FormData(event.currentTarget));try{await jsonFetch(`${ADMIN_API_PREFIX}/special-events?id=special-event-johnny-rossato-2027`,{method:'PATCH',body:JSON.stringify({action:'UPSERT_TASK',...values})});toast('Tracker task saved.','success');await loadSpecialEvents();}catch(error){toast(error.message,'error');}});
    $$('[data-save-competition]').forEach(button=>button.addEventListener('click',async()=>{const row=button.closest('[data-competition-entry]');try{await jsonFetch(`${ADMIN_API_PREFIX}/special-events?id=special-event-johnny-rossato-2027`,{method:'PATCH',body:JSON.stringify({action:'RECORD_COMPETITION_RESULT',entry_id:row.dataset.competitionEntry,status:row.querySelector('select').value})});toast('Competition result saved.','success');await loadSpecialEvents();}catch(error){toast(error.message,'error');}}));
    const competitorForm=$('#specialCompetitorEmailForm'),competitorStatus=$('#specialCompetitorEmailStatus'),competitorValues=()=>Object.fromEntries(new FormData(competitorForm));
    competitorForm?.elements.preview.addEventListener('click',async()=>{try{const result=await jsonFetch(`${ADMIN_API_PREFIX}/special-events?id=special-event-johnny-rossato-2027`,{method:'PATCH',body:JSON.stringify({action:'PREVIEW_COMPETITOR_MESSAGE',...competitorValues()})});competitorStatus.textContent=`Preview ready for ${result.recipient_count} unique competition contact${result.recipient_count===1?'':'s'}. No email sent.`;}catch(error){competitorStatus.textContent=error.message;}});
    competitorForm?.addEventListener('submit',async event=>{event.preventDefault();const preview=await jsonFetch(`${ADMIN_API_PREFIX}/special-events?id=special-event-johnny-rossato-2027`,{method:'PATCH',body:JSON.stringify({action:'PREVIEW_COMPETITOR_MESSAGE',...competitorValues()})}).catch(error=>{competitorStatus.textContent=error.message;return null;});if(!preview)return;const confirmation=prompt(`This will send one private operational email to ${preview.recipient_count} unique competition contact(s). Type EMAIL ALL COMPETITORS to continue:`);if(confirmation!=='EMAIL ALL COMPETITORS')return;try{const result=await jsonFetch(`${ADMIN_API_PREFIX}/special-events?id=special-event-johnny-rossato-2027`,{method:'PATCH',body:JSON.stringify({action:'SEND_COMPETITOR_MESSAGE',confirmation,...competitorValues()})});competitorStatus.textContent=`Sent ${result.sent}; failed ${result.failed}.`;await loadSpecialEvents();}catch(error){competitorStatus.textContent=error.message;}});
    const attendanceRoot=$('#specialAttendanceList');
    const dayRecord=(id,day)=> (data.attendance||[]).find(x=>x.attendee_id===id&&x.day_id===day);
    function patchSpecialCheckin(id,day,result){
      const record=dayRecord(id,day);if(!record)return;record.attended_at=result.attended_at||null;
      const row=[...attendanceRoot.querySelectorAll('[data-checkin-row]')].find(r=>r.dataset.checkinRow===id);if(!row)return;
      const records=(data.attendance||[]).filter(x=>x.attendee_id===id),checked=records.filter(x=>x.attended_at),unchecked=records.filter(x=>!x.attended_at);
      row.dataset.checkedState=checked.length?'checked':'not-checked';row.dataset.checkedDays=checked.map(x=>x.day_id).join(' ');row.dataset.uncheckedDays=unchecked.map(x=>x.day_id).join(' ');row.classList.toggle('is-checked-in',checked.length>0);
      const summary=row.querySelector('[data-checkin-day-summary]'),person=data.attendees.find(x=>x.id===id);if(summary)summary.textContent=`${person.ticket_number} · ${person.status} · ${checked.length}/${records.length} entitled day(s) checked in`;
      row.querySelectorAll('[data-attendee-checkin]').forEach(button=>{const entry=dayRecord(id,button.dataset.dayId);button.dataset.attended=entry?.attended_at?'1':'0';button.textContent=`${entry?.attended_at?'Reverse':'Check in'} ${(data.days||[]).find(x=>x.id===button.dataset.dayId)?.label||button.dataset.dayId}`;});
    }
    const specialCheckin=BootCheckIn.mount(attendanceRoot,{
      search:false,context:()=>state.specialEventData===data?attendanceFilters.elements.day.value:'',
      items:()=>{const day=attendanceFilters.elements.day.value;return (data.attendees||[]).map(a=>({id:a.id,name:a.name,checked:!!dayRecord(a.id,day)?.attended_at,eligible:a.status==='ACTIVE'&&a.booking_status==='PAID'&&!!dayRecord(a.id,day)}));},
      send:(ids,operationId,day)=>jsonFetch(`${ADMIN_API_PREFIX}/special-events?id=special-event-johnny-rossato-2027`,{method:'PATCH',body:JSON.stringify({action:'BULK_CHECK_IN_ATTENDEES',attendee_ids:ids,day_id:day,operation_id:operationId})}),
      apply:(id,result,day)=>patchSpecialCheckin(id,day,result),
      onChange:({busy})=>{filterAttendance();$$('[data-special-capacity-checkin]').forEach(node=>{node.textContent=`${(data.attendance||[]).filter(x=>x.day_id===node.dataset.specialCapacityCheckin&&x.attended_at&&data.attendees.some(a=>a.id===x.attendee_id&&a.status==='ACTIVE'&&a.booking_status==='PAID')).length} manually checked in`;});attendanceFilters.elements.day.disabled=busy>0;const day=attendanceFilters.elements.day.value,entries=(data.attendance||[]).filter(x=>(!day||x.day_id===day)&&data.attendees.some(a=>a.id===x.attendee_id&&a.status==='ACTIVE'&&a.booking_status==='PAID'));let total=$('#specialAttendanceTotal');if(!total){total=document.createElement('p');total.id='specialAttendanceTotal';total.className='checkin-summary';attendanceRoot.before(total);}total.textContent=`${entries.filter(x=>x.attended_at).length} / ${entries.length} ${day?'attendees':'day admissions'} checked in${day?'':' · Choose one day above for multi-select check-in.'}`;}
    });
    attendanceFilters.elements.day.addEventListener('change',()=>{specialCheckin.selected.clear();specialCheckin.refresh();});
    attendanceFilters.addEventListener('reset',()=>setTimeout(()=>{specialCheckin.selected.clear();specialCheckin.refresh();}));
    $$('[data-attendee-checkin]').forEach(button=>button.addEventListener('click',async()=>{
      if(button.disabled)return;const attended=button.dataset.attended!=='1';if(!attended&&!confirm('Reverse this check-in? The correction will be recorded in the audit history.'))return;
      const id=button.dataset.attendeeCheckin,day=button.dataset.dayId;button.disabled=true;button.dataset.operationId ||= crypto.randomUUID();
      let completedPosition=null;
      try{const result=await jsonFetch(`${ADMIN_API_PREFIX}/special-events?id=special-event-johnny-rossato-2027`,{method:'PATCH',body:JSON.stringify({action:'CHECK_IN_ATTENDEE',attendee_id:id,day_id:day,attended,operation_id:button.dataset.operationId})});if(state.specialEventData!==data||!button.isConnected)return;completedPosition={x:window.scrollX,y:window.scrollY};if(!result.ok||result.error)throw new Error(result.error||'Check-in was not confirmed. Retry safely.');patchSpecialCheckin(id,day,result);delete button.dataset.operationId;specialCheckin.refresh();toast(attended?'Checked in.':'Check-in reversed and audited.','success');}
      catch(error){toast(error.message,'error');}
      finally{if(button.isConnected&&state.specialEventData===data){button.disabled=false;if(completedPosition)window.scrollTo({left:completedPosition.x,top:completedPosition.y,behavior:'instant'});}}
    }));
    $('#specialSafetyForm')?.addEventListener('submit',async event=>{event.preventDefault();const form=event.currentTarget,values=Object.fromEntries(new FormData(form));values.action='UPDATE_SAFETY_SETTINGS';values.saturday_capacity=values.saturday_capacity?Number(values.saturday_capacity):null;values.sunday_capacity=values.sunday_capacity?Number(values.sunday_capacity):null;values.saturday_evening_capacity=values.saturday_evening_capacity?Number(values.saturday_evening_capacity):null;values.age_terms_confirmed=form.elements.age_terms_confirmed.checked;values.refund_policy_confirmed=form.elements.refund_policy_confirmed.checked;values.payment_integration_verified=form.elements.payment_integration_verified.checked;values.production_installation_verified=form.elements.production_installation_verified.checked;try{await jsonFetch(`${ADMIN_API_PREFIX}/special-events?id=special-event-johnny-rossato-2027`,{method:'PATCH',body:JSON.stringify(values)});toast('Special-event settings saved.','success');await loadSpecialEvents();}catch(error){toast(error.message,'error');}});
    $('#specialDocumentForm')?.addEventListener('submit',async event=>{event.preventDefault();const form=event.currentTarget,button=form.querySelector('button');button.disabled=true;try{const response=await fetch(`${ADMIN_API_PREFIX}/special-event-documents/upload`,{method:'POST',body:new FormData(form),credentials:'same-origin'}),data=await response.json();if(!response.ok)throw new Error(data.error||'Upload failed.');toast(`Private document version ${data.version} uploaded.`,'success');await loadSpecialEvents();}catch(error){toast(error.message,'error');button.disabled=false;}});
    $('#specialPublishCheck')?.addEventListener('click',async()=>{try{await jsonFetch(`${ADMIN_API_PREFIX}/special-events?id=special-event-johnny-rossato-2027`,{method:'PATCH',body:JSON.stringify({action:'SET_PUBLICATION'})});}catch(error){toast(error.message,'error');}});
    $('#specialOpenSales')?.addEventListener('click',async()=>{const title=currentEvent.title,configured=products.filter(product=>product.allocation!=null).map(product=>`${product.name} — ${moneyPence(product.price_pence)} — allocation ${product.allocation}${Number(product.password_required)?' — password restricted':''}`).join('\n')||'No configured ticket products';const confirmation=prompt(`This will publish ${title} and open all configured products together:\n\n${configured}\n\nProducts without allocations remain inactive. Type the exact event title to continue:`);if(confirmation!==title)return;try{await jsonFetch(`${ADMIN_API_PREFIX}/special-events?id=special-event-johnny-rossato-2027`,{method:'PATCH',body:JSON.stringify({action:'OPEN_SALES',confirmation})});toast('Event and all configured ticket sales are now open.','success');await loadSpecialEvents();}catch(error){toast(error.message,'error');}});
    $('#specialOwnerPaymentTest')?.addEventListener('click',async()=>{const status=$('#specialOwnerPaymentTestStatus');if(!confirm('Prepare the single owner-only £15 Saturday Social & Spectator checkout? Johnny will remain Draft and public sales will stay disabled. No charge occurs until you complete SumUp.'))return;status.textContent='Preparing the protected SumUp checkout…';try{const result=await jsonFetch(`${ADMIN_API_PREFIX}/special-event-owner-payment-test`,{method:'POST',body:JSON.stringify({confirmation:'CREATE £15 OWNER PAYMENT TEST'})},30000);status.textContent=`Checkout prepared for ${result.reference}. Opening SumUp securely…`;window.location.assign(result.checkout_url);}catch(error){status.textContent=error.message;toast(error.message,'error');}});
    $('#specialConfirmationDeliveryTest')?.addEventListener('click',async()=>{const status=$('#specialConfirmationDeliveryTestStatus');if(!confirm('Send the one owner-approved synthetic confirmation email? No booking, payment, ticket, hold or customer will be created.'))return;status.textContent='Sending the controlled delivery test…';try{const result=await jsonFetch(`${ADMIN_API_PREFIX}/special-event-confirmation-delivery-test`,{method:'POST',body:JSON.stringify({confirmation:'SEND ONE SPECIAL EVENT TEST'})},30000);status.textContent=`Provider accepted the controlled test for ${result.recipient}.`;toast('Controlled Special Events confirmation test accepted.','success');}catch(error){status.textContent=error.message;toast(error.message,'error');if(error.retryAvailable&&confirm('The provider result is unconfirmed. Check the Resend log first. Retry once now with the same 24-hour idempotency key?')){status.textContent='Making the single idempotent retry…';try{const result=await jsonFetch(`${ADMIN_API_PREFIX}/special-event-confirmation-delivery-test`,{method:'POST',body:JSON.stringify({confirmation:'RETRY ONE SPECIAL EVENT TEST'})},30000);status.textContent=`Provider confirmed the controlled test for ${result.recipient}.`;toast('Controlled test confirmed without a duplicate send.','success');}catch(retryError){status.textContent=retryError.message;toast(retryError.message,'error');}}}});
    $('#specialCloseSales')?.addEventListener('click',async()=>{const confirmation=prompt('This stops new Special Event bookings without deleting existing records. Type CLOSE SALES to continue:');if(confirmation!=='CLOSE SALES')return;try{await jsonFetch(`${ADMIN_API_PREFIX}/special-events?id=special-event-johnny-rossato-2027`,{method:'PATCH',body:JSON.stringify({action:'CLOSE_SALES',confirmation})});toast('New ticket sales are closed. Existing bookings remain intact.','success');await loadSpecialEvents();}catch(error){toast(error.message,'error');}});
  }
  $('#refreshSpecialEvents')?.addEventListener('click',loadSpecialEvents);
  async function cancelExternalMerch(button,order){
    if(!order)return;
    const amount=prompt('Amount already refunded externally in GBP (no new refund will be issued):',(order.amount_pence/100).toFixed(2));if(amount===null)return;
    const date=prompt('Actual external refund date and time, including timezone (for example 2026-09-28T14:30:00+01:00):');if(!date)return;
    const method=prompt('External refund method (for example bank transfer or cash):');if(!method?.trim())return;
    const reason=prompt('Reason for cancellation and external refund:');if(!reason?.trim())return;
    const reference=prompt('External refund reference (optional):')||'';
    const pence=Math.round(Number(amount)*100);
    if(!Number.isFinite(Number(amount))||pence<=0||pence>order.amount_pence){alert('Enter a valid refund amount no greater than the original payment.');return;}
    if(!confirm(`Cancel ${order.reference} for ${order.customer_name}?\nRecord ${moneyPence(pence)} already refunded externally on ${date} via ${method}.\nThis will NOT issue a payment-provider refund or email. The original order/payment will be retained.`))return;
    button.disabled=true;
    try{await jsonFetch('/api/admin/merch-orders',{method:'PATCH',body:JSON.stringify({action:'CANCEL_EXTERNAL_REFUND',id:order.id,refund_amount_pence:pence,refunded_at:date,refund_method:method,external_reference:reference,reason,confirmed:true,operation_id:crypto.randomUUID()})});await loadMerchOrders();}
    catch(error){alert(`${error.message} Refresh the order before considering a retry.`);button.disabled=false;}
  }
  async function loadMerchOrders(){
    const box=$('#ranchMerchOrders'); if(!box)return;
    box.innerHTML='<div class="ranch91-loading">Loading merchandise orders…</div>';
    try{
      const data=await jsonFetch('/api/admin/merch-orders'); const rows=data.items||[];
      if(!rows.length){box.innerHTML='<div class="ranch91-empty">No merchandise orders yet.</div>';return;}
      const paymentLabel=o=>({CASH:'Cash',SUMUP_CARD:'SumUp card / Tap to Pay',SUMUP_LINK:'SumUp payment link',SUMUP_ONLINE:'SumUp online',UNASSIGNED:'Not chosen'}[o.payment_method]||o.payment_method||'Not recorded');
      box.innerHTML=rows.map(o=>{const qty=Number(o.quantity||1),productionCost=(o.fit==='womens'?1700:1200)*qty,itemSales=Number(o.unit_price_pence||0)*qty,itemProfit=Math.max(0,itemSales-productionCost),paid=String(o.status)==='PAID',cancelled=o.status==='CANCELLED'||Boolean(o.cancelled_at);return `<article class="ranch91-list-card merch-admin-card"><div><strong>${esc(o.reference)}</strong><span>${esc(o.customer_name)} · ${esc(o.customer_email)}</span><span>${esc(o.design)} · ${esc(o.fit==='womens'?"Women’s premium":"Unisex")} · ${esc(o.size)} × ${qty}</span><span>${o.fulfilment_method==='delivery'?`Delivery · ${esc(o.delivery_address||'Address missing')}`:'Collection'} · ${moneyPence(o.amount_pence)} · <b>${esc(o.status)}</b></span><span>Payment: ${esc(paymentLabel(o))}</span><span class="merch-profit-line">T-shirt sales ${moneyPence(itemSales)} · Production cost ${moneyPence(productionCost)} · Est. item profit ${moneyPence(itemProfit)}</span><small class="merch-profit-note">Estimated profit is before SumUp fees and excludes the delivery charge/postage cost.</small><span>Fulfilment: ${esc(o.fulfilment_status||'NEW')}</span>${o.external_refund_pence?`<span>Externally refunded: ${moneyPence(o.external_refund_pence)} · ${esc(o.refund_method)} · ${esc(o.refunded_at)}. Original payment retained.</span>`:''}</div><div class="ranch91-row-actions">${paid&&!cancelled?`<button class="button secondary compact" data-merch-action="CANCEL_EXTERNAL_REFUND" data-id="${esc(o.id)}">Cancel order — refund already handled externally</button>`:''}${o.payment_url&&!paid&&!cancelled?(o.payment_method==='SUMUP_CARD'?`<a class="button compact" href="${esc(o.payment_url)}">Open SumUp / Tap to Pay</a>`:`<a class="button compact" href="${esc(o.payment_url)}" target="_blank" rel="noopener">Open payment link</a><button class="button secondary compact" data-copy-payment="${esc(o.payment_url)}">Copy payment link</button>`):''}${!paid&&!cancelled?`<button class="button secondary compact" data-merch-action="MARK_PAID_SUMUP" data-id="${esc(o.id)}">Mark paid — SumUp</button><button class="button secondary compact" data-merch-action="MARK_PAID_CASH" data-id="${esc(o.id)}">Mark paid — cash</button>`:''}${!cancelled&&o.fulfilment_method==='collection'&&!['READY_FOR_COLLECTION','COMPLETED'].includes(o.fulfilment_status)?`<button class="button compact" data-merch-action="READY" data-id="${esc(o.id)}">Ready for collection</button>`:''}${!cancelled&&o.fulfilment_method==='delivery'&&!['DISPATCHED','COMPLETED'].includes(o.fulfilment_status)?`<button class="button compact" data-merch-action="DISPATCHED" data-id="${esc(o.id)}">Mark dispatched</button>`:''}${!cancelled&&['READY_FOR_COLLECTION','DISPATCHED'].includes(o.fulfilment_status)?`<button class="button secondary compact" data-merch-action="COMPLETE" data-id="${esc(o.id)}">Complete</button>`:''}${!paid&&!cancelled?`<button class="button secondary compact merch-delete" data-merch-action="DELETE" data-id="${esc(o.id)}">Delete order</button>`:''}</div></article>`}).join('');
      box.querySelectorAll('[data-copy-payment]').forEach(btn=>btn.addEventListener('click',async()=>{try{await navigator.clipboard.writeText(btn.dataset.copyPayment);toast('Payment link copied.','success');}catch(_){prompt('Copy this SumUp payment link:',btn.dataset.copyPayment);}}));
      box.querySelectorAll('[data-merch-action]').forEach(btn=>btn.addEventListener('click',async()=>{const action=btn.dataset.merchAction;if(action==='CANCEL_EXTERNAL_REFUND'){await cancelExternalMerch(btn,rows.find(o=>o.id===btn.dataset.id));return;}if(action==='DELETE'&&!confirm('Delete this unpaid/test merchandise order?'))return;if(action==='MARK_PAID_SUMUP'&&!confirm('Confirm that this order has been paid by SumUp card / Tap to Pay?'))return;if(action==='MARK_PAID_CASH'&&!confirm('Confirm that cash has been received for this order?'))return;btn.disabled=true;try{await jsonFetch('/api/admin/merch-orders',{method:'PATCH',body:JSON.stringify({id:btn.dataset.id,action})});await loadMerchOrders();}catch(e){alert(e.message||'Could not update order.');btn.disabled=false;}}));
    }catch(e){box.innerHTML=`<div class="ranch91-error">${esc(e.message||'Could not load merchandise orders.')}</div>`;}
  }
  $('#refreshMerchOrders')?.addEventListener('click',loadMerchOrders);
  $('#adminMerchOrderForm')?.addEventListener('submit',async event=>{
    event.preventDefault(); const form=event.currentTarget,msg=$('#adminMerchOrderMessage'),button=form.querySelector('[type=submit]');
    const body=Object.fromEntries(new FormData(form).entries()); body.quantity=Number(body.quantity||1); body.action='CREATE';
    button.disabled=true; if(msg)msg.textContent='Creating order…';
    try{const result=await jsonFetch('/api/admin/merch-orders',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});let extra='';if(result.payment_url){extra=' SumUp payment link created. Use Open payment link or Copy payment link on the order below.';}else if(result.sumup_app_url){extra=' Card order created. Tap “Open SumUp / Tap to Pay” on the order below to hand the amount to the SumUp app.';}else if(result.payment_method==='SUMUP_CARD'){extra=' Card order created. This website cannot securely prefill Tap to Pay until a SumUp Affiliate Key is configured; open SumUp and then mark the order paid in HQ.';}if(msg)msg.textContent=`Order ${result.reference} created.${extra}`;form.reset();await loadMerchOrders();const created=[...document.querySelectorAll('.merch-admin-card')].find(card=>card.textContent.includes(result.reference));created?.scrollIntoView({behavior:'smooth',block:'center'});toast('Merchandise order created.','success');}
    catch(e){if(msg)msg.textContent=e.message||'Could not create order.';toast(e.message||'Could not create order.','error');await loadMerchOrders();}
    finally{button.disabled=false;}
  });

  function displayNameFromEmail(email){
    if(!email)return 'Nora';
    const local=String(email).split('@')[0].replace(/[._-]+/g,' ').trim();
    if(!local)return 'Nora';
    return local.split(/\s+/).map(part=>part.charAt(0).toUpperCase()+part.slice(1)).join(' ');
  }

  function hasVerifiedAccessSession(){
    return state.bootstrapVerified===true
      && state.bootstrap?.mode==='protected'
      && state.bootstrap?.authentication?.access_verified===true
      && state.bootstrap?.authentication?.authorised===true;
  }

  function setAccessPresentation(protectedMode,email){
    const name=displayNameFromEmail(email);
    const welcome=$('#ranch91Welcome');
    const drawerWelcome=$('#ranch91DrawerWelcome');
    if(welcome)welcome.textContent=`Welcome, ${name}`;
    if(drawerWelcome)drawerWelcome.textContent=`Welcome, ${name}`;

    const note=$('#ranch91AccessNote');
    if(note){
      note.classList.toggle('protected',protectedMode);
      note.querySelector('strong').textContent=protectedMode?'Protected by Cloudflare Access':'Access session not verified';
      note.querySelector('span').textContent=protectedMode
        ?`Secure session verified for ${email||name}.`
        :'Please sign in again or refresh your HQ session.';
    }
    const signIn=$('[data-hq-access-sign-in]');
    if(signIn)signIn.hidden=protectedMode;
  }

  function lockHQForAccessFailure(){
    document.body.classList.add('hq-access-pending');
    state.bootstrap=null;state.bootstrapVerified=false;state.bootstrapLoadedAt=0;
    try{localStorage.removeItem(BOOTSTRAP_CACHE_KEY);}catch(_){ }
    setAccessPresentation(false,'');
  }

  function renderMode(){
    const b=state.bootstrap;
    if(!b)return;
    const modebar=$('#ranch92Modebar');
    const title=$('#ranch92ModeTitle');
    const detail=$('#ranch92ModeDetail');
    const protectedMode=hasVerifiedAccessSession();
    modebar.classList.toggle('protected',protectedMode);
    modebar.classList.toggle('pilot',!protectedMode);
    setAccessPresentation(protectedMode,b.admin_email);
    title.textContent=protectedMode?'Protected HQ mode':'Cloudflare Access session not verified';
    detail.textContent=protectedMode
      ?`Signed in${b.admin_email?` as ${b.admin_email}`:''}. Private administration is available.`
      :'Use SIGN IN TO HQ to complete Cloudflare Access verification. Private administration remains locked.';
  }

  function renderSetup(){
    const box=$('#ranch92SetupStatus');
    if(!box||!state.bootstrap)return;
    const c=state.bootstrap.configured,b=state.bootstrap;
    const rows=[
      ['Cloudflare Access',hasVerifiedAccessSession()?'connected':'failure','Protects private customer administration.'],
      ['ADMIN_EMAIL',c.admin_email?'connected':'not-configured','Additional restriction to the configured administrator address.'],
      ['D1 database',b.database_error?'failure':c.database?'connected':'not-configured',b.database_error?'The configured database connection failed.':'Stores classes, bookings, attendance and event inquiries.'],
      ['R2 media bucket',b.media_error?'failure':c.media?'connected':'not-configured',b.media_error?'The configured media connection failed.':'Stores website images, videos and private event evidence.'],
      ['Special Event checkout',c.special_event_checkout_disabled?'disabled':c.sumup?'connected':'not-configured',c.special_event_checkout_disabled?'Intentionally disabled in this staging environment.':'Secure SumUp checkout connection.'],
      ['Outbound email',c.outbound_email_disabled?'disabled':'connected',c.outbound_email_disabled?'Intentionally disabled in this staging environment.':'Transactional delivery is enabled.']
    ];
    const labels={connected:'Connected','not-configured':'Not configured',disabled:'Intentionally disabled',failure:'Connection failure'};
    box.innerHTML=rows.map(([name,status,detail])=>`<article class="ranch92-connection ${status==='connected'?'ready':status==='failure'?'error':'setup'}"><span></span><div><strong>${esc(name)}</strong><small>${esc(detail)}</small></div><b>${labels[status]}</b></article>`).join('')
      +(state.bootstrap.setup_steps.length?`<div class="ranch92-steps"><h3>Next steps</h3><ol>${state.bootstrap.setup_steps.map(step=>`<li>${esc(step)}</li>`).join('')}</ol></div>`:'<div class="ranch92-complete">All core backend connections are available.</div>');
  }

  function renderOverview(){
    const b=state.bootstrap;
    if(!b)return;
    let paymentWarning=$('#paymentReconciliationWarning');
    if(!paymentWarning){paymentWarning=document.createElement('div');paymentWarning.id='paymentReconciliationWarning';paymentWarning.setAttribute('role','alert');$('#overviewUpcoming')?.closest('section')?.before(paymentWarning);}
    const paymentIssues=b.payment_reconciliation||[];
    paymentWarning.hidden=!paymentIssues.length;
    paymentWarning.innerHTML=paymentIssues.length?`<div class="ranch92-state setup"><strong>Payment review required — ${paymentIssues.length} booking(s)</strong><p>Do not charge again or resend confirmations until reviewed.</p>${paymentIssues.map(x=>`<p>${esc(x.kind||'')} ${esc(x.booking_id||'')} · ${esc(x.code||'Unresolved payment')}</p>`).join('')}</div>`:'';
    $('#overviewUpcoming').textContent=b.summary.upcoming_classes;
    $('#overviewBooked').textContent=b.summary.places_booked;
    const cleanupCard=document.getElementById('knownTestCleanupCard');
    if(cleanupCard)cleanupCard.hidden=Number(b.summary.pending_payments||0)===0;
    $('#overviewRevenue').textContent=money(b.summary.paid_revenue);
    const revenueBreakdown=$('#overviewRevenueBreakdown');if(revenueBreakdown)revenueBreakdown.textContent=`Classes ${money(b.summary.class_revenue||0)} · Merch ${money(b.summary.merch_revenue||0)} · Est. merch profit ${money(b.summary.merch_profit||0)}`;
    $('#overviewMedia').textContent=b.summary.media_files;

    const upcoming=$('#ranchUpcoming');
    upcoming.innerHTML=b.classes.length
      ?b.classes.slice(0,6).map(c=>`<article><div><strong>${esc(c.title)}</strong><span>${fmt(c.starts_at)} · ${esc(c.venue)}</span></div><b>${Math.max(0,Number(c.spaces_remaining??(Number(c.capacity)-Number(c.sold||0))))} left</b></article>`).join('')
      :(b.configured.database?emptyPanel('No upcoming classes yet.'):setupPanel('Database not connected','Bind D1 as BOOKINGS_DB to display and manage classes.'));

    const recent=$('#ranchRecent');
    recent.innerHTML=b.activity.length
      ?b.activity.map(a=>`<article><div><strong>${esc(String(a.action||'Activity').replaceAll('_',' '))}</strong><span>${esc(a.target_type||'platform')} · ${fmt(a.created_at)}</span></div></article>`).join('')
      :(b.configured.database?emptyPanel('No activity has been recorded yet.'):setupPanel('Activity unavailable','Connect D1 to record bookings, cancellations, uploads and administrative actions.'));

    const attention=$('#ranch91Attention');
    const items=[];
    if(!hasVerifiedAccessSession())items.push(['Verify HQ session','Sign in again or refresh before using private customer administration.','settings']);
    if(!b.configured.database)items.push(['Connect D1','Classes, bookings and operations require the BOOKINGS_DB binding.','settings']);
    if(!b.configured.media)items.push(['Connect R2','Media uploads require the MEDIA_BUCKET binding.','settings']);
    if(!b.configured.sumup)items.push(['Connect SumUp Payments','Payment setup can continue after Access and D1 are ready.','settings']);
    if(b.summary.pending_payments)items.push([`${b.summary.pending_payments} pending payment${b.summary.pending_payments===1?'':'s'}`,'Review and confirm payment status.','bookings']);
    if(b.summary.refund_review)items.push([`${b.summary.refund_review} refund or credit review${b.summary.refund_review===1?'':'s'}`,'Open bookings to review the request.','bookings']);
    if(b.summary.waiting_guests)items.push([`${b.summary.waiting_guests} waiting-list guest${b.summary.waiting_guests===1?'':'s'}`,'Review available class capacity.','operations']);
    attention.innerHTML=items.length
      ?items.map(([title,detail,target])=>`<button type="button" class="ranch91-attention-item" data-jump="${esc(target)}"><strong>${esc(title)}</strong><span>${esc(detail)}</span></button>`).join('')
      :emptyPanel('Nothing urgent needs attention.');
    $$('#ranch91Attention [data-jump]').forEach(btn=>btn.addEventListener('click',()=>showView(btn.dataset.jump)));
  }

  async function loadBootstrap(showToast=false,{force=false,silent=false}={}){
    const age=Date.now()-state.bootstrapLoadedAt;
    if(!force && hasVerifiedAccessSession() && state.bootstrap && age<BOOTSTRAP_FRESH_MS){
      renderMode();renderSetup();renderOverview();renderOperationsFromBootstrap();
      return state.bootstrap;
    }

    if(state.bootstrapPromise){diagnosticEvent('bootstrap_deduplicated',{result:'Reused active request'});return state.bootstrapPromise;}

    if(!state.bootstrap){
      const cached=readBootstrapCache();
      if(cached?.data){
        state.bootstrap=cached.data;
        state.bootstrapVerified=false;
        state.bootstrapLoadedAt=cached.savedAt||Date.now();
        renderMode();renderSetup();renderOverview();renderOperationsFromBootstrap();
        updateLastUpdated('cache');
      }
    }

    if(!silent&&!state.bootstrap)setModeLoading(true);

    setConnectionIndicator('checking','Checking');
    state.bootstrapPromise=(async()=>{
      try{
        const data=await jsonFetch(`${ADMIN_API_PREFIX}/bootstrap`,{cache:'no-store'},6000);
        if(data?.mode!=='protected' || data?.authentication?.access_verified!==true || data?.authentication?.authorised!==true){
          const invalid=new Error('Cloudflare Access session could not be verified. Please sign in again or refresh your HQ session.');
          invalid.code='ACCESS_REQUIRED';invalid.status=401;throw invalid;
        }
        state.bootstrap=data;
        state.bootstrapVerified=true;
        document.body.classList.remove('hq-access-pending');
        state.bootstrapLoadedAt=Date.now();
        state.bootstrapError=null;
        saveBootstrapCache(data);
        renderMode();renderSetup();renderOverview();renderOperationsFromBootstrap();
        updateLastUpdated('live');
        setConnectionIndicator('success','Connected');
        if(showToast)toast('Backend status refreshed.');
        return data;
      }catch(error){
        state.bootstrapError=error;
        state.bootstrapVerified=false;
        document.body.classList.add('hq-access-pending');
        if(error.status===401||error.status===403){
          state.bootstrap=null;
          state.bootstrapLoadedAt=0;
          try{localStorage.removeItem(BOOTSTRAP_CACHE_KEY);}catch(_){}
          setAccessPresentation(false,'');
        }
        setConnectionIndicator(state.bootstrap?'cached':'error',state.bootstrap?'Saved data':'Unavailable');
        if(state.bootstrap){
          renderMode();renderSetup();renderOverview();renderOperationsFromBootstrap();
          updateLastUpdated('cache');
          if(showToast)toast('Live refresh was slow. Showing the last successful data.','error');
          return state.bootstrap;
        }

        const title=document.getElementById('ranch92ModeTitle');
        const detail=document.getElementById('ranch92ModeDetail');
        const accessFailure=error.status===401||error.status===403;
        if(title)title.textContent=accessFailure?'Cloudflare Access session not verified':'Backend check unavailable';
        if(detail)detail.textContent=accessFailure?'Use SIGN IN TO HQ to complete Cloudflare Access verification. Private administration remains locked.':'The live check did not finish. Tap Refresh to try again.';
        const attention=document.getElementById('ranch91Attention');
        if(attention)attention.innerHTML=accessFailure
          ?`<div class="ranch92-state locked"><strong>HQ session not verified</strong><p>No private information has been loaded. Use SIGN IN TO HQ above to complete Cloudflare Access sign-in.</p></div>`
          :setupPanel('Backend temporarily unavailable','The page stopped waiting after six seconds. Tap Refresh to retry.');
        if(showToast)toast('Backend refresh timed out.','error');
        throw error;
      }finally{
        state.bootstrapPromise=null;
      }
    })();

    return state.bootstrapPromise;
  }

  // Health
  function healthRow(title,item){
    const status=item?.status||'setup';
    return `<article class="ranch91-health-row ${esc(status)}"><span class="ranch91-health-dot"></span><div><strong>${esc(title)}</strong><small>${esc(item?.detail||item?.label||'No detail available.')}</small></div><b>${status==='ready'?'Ready':status==='info'?'Info':status==='error'?'Error':'Setup'}</b></article>`;
  }
  function healthCard(title,item){
    const status=item?.status||'setup';
    const label=status==='ready'?'Ready':status==='info'?'Info':status==='error'?'Error':'Setup';
    return `<article class="hq-health-card ${esc(status)}"><span class="health-dot ${esc(status)}"></span><div><strong>${esc(title)}</strong><small>${esc(item?.detail||item?.label||'No detail available.')}</small></div><b>${label}</b></article>`;
  }
  function renderHealthPanels(h){
    const rows=[
      ['Website',h.website],['Database',h.database],['Media storage',h.media],
      ['Email routing',h.email],['Admin protection',h.access],['Payments',h.payments]
    ];
    const summary=$('#ranch91HealthSummary');
    const grid=$('#hqHealthGrid');
    if(summary)summary.innerHTML=rows.map(([title,item])=>healthRow(title,item)).join('');
    if(grid)grid.innerHTML=rows.map(([title,item])=>healthCard(title,item)).join('');
  }
  async function loadHealth(){
    const summary=$('#ranch91HealthSummary');
    const grid=$('#hqHealthGrid');
    const buttons=[$('#ranch91RunChecks'),$('#refreshHealth')].filter(Boolean);
    if(summary)summary.innerHTML=setupPanel('Checking services','Running diagnostic checks…');
    if(grid)grid.innerHTML='<article class="hq-health-card"><span class="health-dot checking"></span><div><strong>Checking services…</strong><small>Please wait.</small></div><b>Checking</b></article>';
    buttons.forEach(button=>{button.disabled=true;button.textContent='Checking…';});
    console.info('[HQ] Running health checks');
    try{
      const h=await jsonFetch(`${ADMIN_API_PREFIX}/system-health`,{cache:'no-store'},10000);state.health=h;
      const settingsPay=$('#settingsSumupStatus');
      if(settingsPay){
        const pay=h?.payments||{}; const ready=String(pay.status||'').toLowerCase()==='ready';
        settingsPay.classList.toggle('ready',ready);settingsPay.classList.toggle('attention',!ready);
        settingsPay.innerHTML=`<span></span> ${esc(pay.detail||pay.label||(ready?'SumUp payment checkout ready':'Check payment setup in System Health'))}`;
      }
      renderHealthPanels(h);
    }catch(error){
      if(summary)summary.innerHTML=setupPanel('Live check unavailable',error.message);
      if(grid)grid.innerHTML=`<article class="hq-health-card attention"><span class="health-dot attention"></span><div><strong>Live check unavailable</strong><small>${esc(error.message||'The check did not finish. Tap Run checks to retry.')}</small></div><b>Error</b></article>`;
    }finally{
      console.info('[HQ] Health checks complete');
      buttons.forEach(button=>{button.disabled=false;button.textContent='Run checks';});
    }
  }

  // Classes
  const CLASS_TIME_ZONE='Europe/London';
  const classTimeFormatter=new Intl.DateTimeFormat('en-GB',{
    timeZone:CLASS_TIME_ZONE,year:'numeric',month:'2-digit',day:'2-digit',
    hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'
  });
  function classLondonParts(date){
    return Object.fromEntries(classTimeFormatter.formatToParts(date).filter(part=>part.type!=='literal').map(part=>[part.type,part.value]));
  }
  function classLocalValue(value){
    if(!value)return '';
    const d=new Date(value);
    if(Number.isNaN(d.getTime()))return '';
    const part=classLondonParts(d);
    return `${part.year}-${part.month}-${part.day}T${part.hour}:${part.minute}`;
  }
  function classLocalToUtc(value,label='Class time'){
    const match=/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(String(value||''));
    if(!match)throw new Error(`${label} must be a valid Birmingham date and time.`);
    const wanted={year:match[1],month:match[2],day:match[3],hour:match[4],minute:match[5],second:match[6]||'00'};
    const wallClock=Date.UTC(Number(wanted.year),Number(wanted.month)-1,Number(wanted.day),Number(wanted.hour),Number(wanted.minute),Number(wanted.second));
    const candidates=[];
    for(let offsetMinutes=-180;offsetMinutes<=180;offsetMinutes+=15){
      const instant=new Date(wallClock+offsetMinutes*60000);
      const part=classLondonParts(instant);
      if(Object.keys(wanted).every(key=>part[key]===wanted[key]))candidates.push(instant);
    }
    if(candidates.length===0)throw new Error(`${label} does not exist in Birmingham because the clocks change at that time.`);
    if(candidates.length>1)throw new Error(`${label} is ambiguous in Birmingham because the clocks change at that time. Choose a time outside the repeated hour.`);
    return candidates[0].toISOString();
  }
  function updateClassSummary(rows){
    const set=(id,value)=>{const node=document.getElementById(id);if(node)node.textContent=value;};
    set('classLiveCount',rows.filter(c=>c.status==='open').length);
    set('classDraftCount',rows.filter(c=>c.status==='draft').length);
    set('classBookedCount',rows.reduce((n,c)=>n+Number(c.sold||0),0));
    set('classWaitingCount',rows.reduce((n,c)=>n+Number(c.waiting||0),0));
  }
  function filteredClasses(){
    const filter=$('#ranchClassFilter')?.value||'upcoming';
    if(filter==='all')return state.classes;
    if(filter==='past')return state.classes.filter(c=>c.is_past===true);
    if(filter==='draft')return state.classes.filter(c=>c.status==='draft');
    if(filter==='closed')return state.classes.filter(c=>['closed','cancelled'].includes(c.status));
    return state.classes.filter(c=>c.is_past!==true && !['cancelled'].includes(c.status));
  }
  function renderClasses(){
    const box=$('#ranchClasses');if(!box)return;
    if(!state.bootstrap?.configured.database){
      box.innerHTML=setupPanel('Class database is not connected','Bind D1 as BOOKINGS_DB. The class manager will become available automatically.');
      updateClassSummary([]);
      return;
    }
    updateClassSummary(state.classes);
    const rows=filteredClasses();
    box.innerHTML=rows.length?rows.map(c=>{const remaining=Math.max(0,Number(c.spaces_remaining??(Number(c.capacity||0)-Number(c.sold||0))));return `<article class="ranch-class-row" data-class-id="${esc(c.id)}">
      <div class="ranch-class-main"><strong>${esc(c.title)}</strong><span>${fmt(c.starts_at)} · ${esc(c.venue)} · ${money(c.price_pence)}</span>${Number(c.social_only_enabled)===1?`<small>Social Only ${money(c.social_only_price_pence)} · Entry ${esc(c.social_only_entry_time)}</small>`:''}</div>
      <div class="ranch-class-meta">${remaining===0
        ?`<b>FULL</b><small>Waiting list open</small>`
        :`<b>${remaining} place${remaining===1?'':'s'} remaining</b><small>${esc(c.status)}</small>`}</div>
      <div class="ranch-class-actions">
        <button type="button" class="button compact" data-class-register="${esc(c.id)}">Register</button>
        <button type="button" class="button secondary compact" data-class-guests="${esc(c.id)}">Guest List</button>
        <button type="button" class="button secondary compact" data-edit-class="${esc(c.id)}">Edit</button>
        <button type="button" class="button secondary compact" data-duplicate-class="${esc(c.id)}">Duplicate</button>
        ${c.status==='open'?`<button type="button" class="button secondary compact" data-class-status="closed" data-class-id="${esc(c.id)}">Close</button>`:`<button type="button" class="button secondary compact" data-class-status="open" data-class-id="${esc(c.id)}">Open</button>`}
        <button type="button" class="button danger compact" data-delete-class="${esc(c.id)}">Delete</button>
      </div>
    </article>`}).join(''):emptyPanel('No classes match this filter.');
    box.querySelectorAll('[data-edit-class]').forEach(btn=>btn.addEventListener('click',()=>openClassEditor(state.classes.find(c=>c.id===btn.dataset.editClass))));
    box.querySelectorAll('[data-class-register]').forEach(btn=>btn.addEventListener('click',()=>loadClassRegister(btn.dataset.classRegister)));
    box.querySelectorAll('[data-class-guests]').forEach(btn=>btn.addEventListener('click',()=>openClassGuestList(btn.dataset.classGuests)));
    box.querySelectorAll('[data-duplicate-class]').forEach(btn=>btn.addEventListener('click',()=>duplicateClass(btn.dataset.duplicateClass)));
    box.querySelectorAll('[data-class-status]').forEach(btn=>btn.addEventListener('click',()=>changeClassStatus(btn.dataset.classId,btn.dataset.classStatus)));
    box.querySelectorAll('[data-delete-class]').forEach(btn=>btn.addEventListener('click',()=>deleteClass(btn.dataset.deleteClass)));
  }
  async function loadClasses(){
    if(!state.bootstrap){
      await loadBootstrap(false,{silent:true}).catch(()=>null);
    }
    const box=$('#ranchClasses');if(!box)return;
    box.innerHTML=emptyPanel('Loading classes…');
    if(!state.bootstrap?.configured.database){renderClasses();return;}
    try{
      state.classes=await jsonFetch(`${ADMIN_API_PREFIX}/classes`,{cache:'no-store'});
      renderClasses();
      await loadEventAnnouncements();
    }catch(error){
      box.innerHTML=(error.status===401||error.status===403)?lockedPanel('Class editing is locked','Cloudflare Access must authorise this HQ session.'):setupPanel('Classes unavailable',error.message);
    }
  }
  const announcementLocalValue=value=>{if(!value)return '';const d=new Date(value);if(Number.isNaN(d.getTime()))return '';const pad=n=>String(n).padStart(2,'0');return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;};
  function clearEventAnnouncementForm(){const form=$('#eventAnnouncementForm');if(!form)return;form.reset();form.elements.id.value='';form.elements.enabled.checked=true;form.elements.featured.checked=false;}
  function fillEventAnnouncementForm(row){const form=$('#eventAnnouncementForm');if(!form)return;form.elements.id.value=row.id||'';form.elements.class_id.value=row.class_id||'';form.elements.emoji.value=row.emoji||'';form.elements.announcement_text.value=row.announcement_text||'';form.elements.destination_url.value=row.destination_url||'';form.elements.starts_at.value=announcementLocalValue(row.starts_at);form.elements.expires_at.value=announcementLocalValue(row.expires_at);form.elements.enabled.checked=Number(row.enabled)===1;form.elements.featured.checked=Number(row.featured)===1;form.scrollIntoView({behavior:'smooth',block:'center'});}
  function renderEventAnnouncements(){
    const form=$('#eventAnnouncementForm'),list=$('#eventAnnouncementList');if(!form||!list)return;
    const select=form.elements.class_id,current=select.value;
    select.innerHTML='<option value="">Choose an event</option>'+state.classes.map(c=>`<option value="${esc(c.id)}">${esc(c.title)} · ${esc(fmt(c.starts_at))} · ${esc(c.status)}</option>`).join('');
    if(current)select.value=current;
    list.innerHTML=state.eventAnnouncements.length?state.eventAnnouncements.map(row=>`<article class="ranch-list-row"><div><strong>${esc(row.emoji||'')} ${esc(row.announcement_text)}</strong><small>${esc(row.class_title)} · ${esc(row.class_status)} · ${Number(row.featured)===1?'Featured':'Not featured'} · ${Number(row.enabled)===1?'Enabled':'Disabled'}</small><small>${row.starts_at?`Starts ${esc(fmt(row.starts_at))}`:'Starts immediately'} · ${row.expires_at?`Expires ${esc(fmt(row.expires_at))}`:'Expires after the event date (Europe/London)'}</small></div><button class="button secondary compact" type="button" data-edit-event-announcement="${esc(row.id)}">Edit</button></article>`).join(''):emptyPanel('No event announcements configured.');
  }
  async function loadEventAnnouncements(){
    const list=$('#eventAnnouncementList');if(!list)return;
    try{const data=await jsonFetch(`${ADMIN_API_PREFIX}/event-announcements`,{cache:'no-store'});state.eventAnnouncements=data.announcements||[];renderEventAnnouncements();}
    catch(error){list.innerHTML=setupPanel('Announcements unavailable',error.message);}
  }
  function anniversaryCategory(value){return ({VENDOR:'Vendor',ARTIST_PERFORMER:'Artist/Performer',FRIEND_GUEST:'Friend/Guest',COMPLIMENTARY:'Complimentary',OTHER:'Other'})[value]||value;}
  function renderAnniversary(data){
    const summary=$('#anniversarySummary'),releases=$('#anniversaryReleases'),guests=$('#anniversaryGuests'),adjustments=$('#anniversaryAdjustments'),picker=$('#anniversaryReleasePicker');if(!summary)return;
    summary.innerHTML=`<article><span>Total</span><strong>${Number(data.event?.total_capacity||0)}</strong></article><article><span>Paid / recorded</span><strong>${Number(data.paid||0)}</strong></article><article><span>Guest list</span><strong>${Number(data.guest_list||0)}</strong></article><article><span>Held</span><strong>${Number(data.held||0)}</strong></article><article><span>Remaining</span><strong>${Number(data.remaining||0)}</strong></article>`;
    releases.innerHTML=(data.releases||[]).map(r=>`<article><span>${esc(r.name)}</span><strong>${money(r.price_pence)}</strong><small>${r.allocation==null?`${Number(r.sold||0)} sold/recorded · ${Number(r.remaining||0)} event places remaining`:`${Number(r.sold||0)} sold/recorded · ${Number(r.remaining||0)} of ${Number(r.allocation)} remaining`}</small></article>`).join('');
    if(picker)picker.innerHTML=(data.releases||[]).map(r=>`<option value="${esc(r.id)}">${esc(r.name)} — ${money(r.price_pence)}</option>`).join('');
    guests.innerHTML=(data.guests||[]).length?(data.guests||[]).map(g=>`<article class="ranch-list-row"><div><strong>${esc(g.guest_name)}</strong><small>${Number(g.places)} place${Number(g.places)===1?'':'s'} · ${esc(anniversaryCategory(g.category))} · ${esc(g.status)}</small>${g.notes?`<p>${esc(g.notes)}</p>`:''}</div>${g.status==='ACTIVE'?`<button class="button secondary compact" data-cancel-anniversary-guest="${esc(g.id)}">Cancel allocation</button>`:''}</article>`).join(''):emptyPanel('No guest-list allocations recorded.');
    adjustments.innerHTML=(data.adjustments||[]).length?(data.adjustments||[]).map(a=>`<article class="ranch-list-row"><div><strong>${esc(a.release_name)} · ${Number(a.places)} place${Number(a.places)===1?'':'s'}</strong><small>${esc(a.source)} · ${esc(a.external_reference)} · ${esc(a.status)}</small>${a.notes?`<p>${esc(a.notes)}</p>`:''}</div>${a.status==='ACTIVE'?`<button class="button secondary compact" data-cancel-anniversary-ticket="${esc(a.id)}">Cancel record</button>`:''}</article>`).join(''):emptyPanel('No Eventbrite/manual ticket sales recorded.');
  }
  const currentGuestContext=(classId,requestSequence)=>requestSequence===state.guestListRequestSequence&&state.guestListClass?.id===classId;
  function resetGuestListControls(){
    $$('#classGuestForm button[type="submit"],#anniversaryGuestForm button[type="submit"],#anniversaryTicketForm button[type="submit"]').forEach(button=>{delete button.dataset.guestRequest;button.disabled=false;});
    const classMessage=$('#classGuestMessage'),anniversaryMessage=$('#anniversaryMessage');if(classMessage)classMessage.textContent='';if(anniversaryMessage)anniversaryMessage.textContent='';
  }
  function beginGuestSubmit(button){const token=crypto.randomUUID();if(button){button.dataset.guestRequest=token;button.disabled=true;}return token;}
  function finishGuestSubmit(button,token){if(button?.dataset.guestRequest===token){delete button.dataset.guestRequest;button.disabled=false;}}
  async function loadAnniversary(expectedClassId='',expectedRequestSequence=state.guestListRequestSequence){
    const summary=$('#anniversarySummary');if(!summary)return;
    try{const data=await jsonFetch(`${ADMIN_API_PREFIX}/anniversary`,{cache:'no-store'});if(expectedRequestSequence!==state.guestListRequestSequence||(expectedClassId&&state.guestListClass?.id!==expectedClassId))return;state.anniversary=data;renderAnniversary(data);}
    catch(error){if(expectedRequestSequence===state.guestListRequestSequence)summary.innerHTML=lockedPanel('Anniversary inventory unavailable',error.message);}
  }
  async function submitAnniversary(form,action){
    const message=$('#anniversaryMessage'),button=form.querySelector('button[type="submit"],button:not([type])'),selectedClassId=state.guestListClass?.id||'',requestSequence=state.guestListRequestSequence,payload=Object.fromEntries(new FormData(form));payload.action=action;payload.operation_id=crypto.randomUUID();payload.places=Number(payload.places||0);
    const submitToken=beginGuestSubmit(button);if(message)message.textContent='Saving…';
    try{const result=await jsonFetch(`${ADMIN_API_PREFIX}/anniversary`,{method:'POST',body:JSON.stringify(payload)});if(currentGuestContext(selectedClassId,requestSequence)){state.anniversary=result.inventory;renderAnniversary(result.inventory);form.reset();if(form.elements.places)form.elements.places.value=1;if(message)message.textContent='Saved with an immutable audit record.';toast('Anniversary inventory updated.','success');}}
    catch(error){if(currentGuestContext(selectedClassId,requestSequence)){if(message)message.textContent=error.message;toast(error.message,'error');}}
    finally{finishGuestSubmit(button,submitToken);}
  }
  async function cancelAnniversary(action,id,label){
    const reason=window.prompt(`Why is this ${label} being cancelled?`);if(reason===null)return;if(!reason.trim())return toast('An audit reason is required.','error');
    const selectedClassId=state.guestListClass?.id||'',requestSequence=state.guestListRequestSequence;
    try{const result=await jsonFetch(`${ADMIN_API_PREFIX}/anniversary`,{method:'POST',body:JSON.stringify({action,id,reason:reason.trim(),operation_id:crypto.randomUUID()})});if(currentGuestContext(selectedClassId,requestSequence)){state.anniversary=result.inventory;renderAnniversary(result.inventory);toast('Cancellation recorded; capacity returned.','success');}}
    catch(error){if(currentGuestContext(selectedClassId,requestSequence))toast(error.message,'error');}
  }
  function classGuestCategory(value){return ({GUEST:'Guest',COMPLIMENTARY:'Complimentary',INSTRUCTOR_STAFF:'Instructor/Staff',VENDOR:'Vendor',ARTIST_PERFORMER:'Artist/Performer',OTHER:'Other'})[value]||value;}
  function renderClassGuests(data){
    const summary=$('#classGuestSummary'),guests=$('#classGuests'),s=data.summary||{};
    if(summary)summary.innerHTML=`<article><span>Active entries</span><strong>${Number(s.guest_entries||0)}</strong></article><article><span>Guest places</span><strong>${Number(s.guest_places||0)}</strong></article><article><span>Booked</span><strong>${Number(s.booked||0)}</strong></article><article><span>Capacity</span><strong>${Number(s.capacity||0)}</strong></article><article><span>Remaining</span><strong>${Number(s.remaining||0)}</strong></article>`;
    if(guests)guests.innerHTML=(data.guests||[]).length?(data.guests||[]).map(g=>`<article class="ranch-list-row"><div><strong>${esc(g.guest_name)}</strong><small>${Number(g.places)} place${Number(g.places)===1?'':'s'} · ${esc(classGuestCategory(g.category))} · ${esc(g.status)}</small>${g.sunday_adult_count!=null?`<small>Adults ${Number(g.sunday_adult_count)} · 10–17 ${Number(g.sunday_child_10_17_count)} · 5–9 ${Number(g.sunday_child_5_9_count)} · Under 5 ${Number(g.sunday_under_5_count)}</small>`:''}${g.notes?`<p>${esc(g.notes)}</p>`:''}</div>${g.status==='ACTIVE'?`<div class="ranch-actions"><button type="button" class="button secondary compact" data-edit-class-guest="${esc(g.id)}">Edit</button><button type="button" class="button secondary compact" data-cancel-class-guest="${esc(g.id)}">Cancel</button></div>`:''}</article>`).join(''):emptyPanel('No guest-list entries for this class.');
  }
  async function openClassGuestList(classId){
    const panel=$('#classGuestListPanel'),item=state.classes.find(c=>c.id===classId);if(!panel||!item)return;
    resetGuestListControls();state.guestListClass=item;panel.hidden=false;$('#classGuestListTitle').textContent=item.title||'Class';$('#classGuestListContext').textContent=`${fmt(item.starts_at)} · ${item.venue||'Venue not supplied'}`;const sundayFields=$('#sundayGuestComposition');if(sundayFields)sundayFields.hidden=item.special_booking_format!=='SUNDAY_SESSIONS';
    panel.scrollIntoView({behavior:'smooth',block:'start'});await loadClassGuestList();
  }
  async function loadClassGuestList(){
    const item=state.guestListClass;if(!item)return;
    const requestedClassId=item.id,requestSequence=++state.guestListRequestSequence;
    const ordinary=$('#ordinaryGuestList'),anniversary=$('#anniversaryAdmin');
    try{
      if(item.event_type==='ANNIVERSARY'){
        if(ordinary)ordinary.hidden=true;if(anniversary)anniversary.hidden=false;await loadAnniversary(requestedClassId,requestSequence);
      }else{
        if(anniversary)anniversary.hidden=true;if(ordinary)ordinary.hidden=false;
        const data=await jsonFetch(`${ADMIN_API_PREFIX}/class-guests?class_id=${encodeURIComponent(item.id)}`,{cache:'no-store'});if(requestSequence!==state.guestListRequestSequence||state.guestListClass?.id!==requestedClassId)return;state.classGuestList=data;renderClassGuests(data);
      }
    }catch(error){if(requestSequence===state.guestListRequestSequence)toast(error.message,'error');}
  }
  async function submitClassGuest(event){
    event.preventDefault();const form=event.currentTarget,button=form.querySelector('button[type="submit"],button:not([type])'),message=$('#classGuestMessage'),item=state.guestListClass,requestSequence=state.guestListRequestSequence;if(!item)return;
    const payload=Object.fromEntries(new FormData(form));payload.action='ADD_GUEST';payload.operation_id=crypto.randomUUID();payload.places=Number(payload.places||0);
    const submitToken=beginGuestSubmit(button);if(message)message.textContent='Saving…';
    try{const result=await jsonFetch(`${ADMIN_API_PREFIX}/class-guests?class_id=${encodeURIComponent(item.id)}`,{method:'POST',body:JSON.stringify(payload)});if(currentGuestContext(item.id,requestSequence)){state.classGuestList=result.guest_list;renderClassGuests(result.guest_list);form.reset();form.elements.places.value=1;if(message)message.textContent='Saved with an immutable audit record.';toast('Guest list updated.','success');}await loadClasses();}
    catch(error){if(currentGuestContext(item.id,requestSequence)){if(message)message.textContent=error.message;toast(error.message,'error');}}
    finally{finishGuestSubmit(button,submitToken);}
  }
  async function editClassGuest(id){
    const item=state.guestListClass,requestSequence=state.guestListRequestSequence,guest=state.classGuestList?.guests?.find(row=>row.id===id);if(!item||!guest)return;
    const guestName=window.prompt('Guest / name',guest.guest_name);if(guestName===null)return;
    const placesText=window.prompt('Number of places',String(guest.places));if(placesText===null)return;
    const category=window.prompt('Category: GUEST, COMPLIMENTARY, INSTRUCTOR_STAFF, VENDOR, ARTIST_PERFORMER or OTHER',guest.category);if(category===null)return;
    const notes=window.prompt('Notes (optional)',guest.notes||'');if(notes===null)return;
    const sunday={};if(item.special_booking_format==='SUNDAY_SESSIONS')for(const [key,label] of [['sunday_adult_count','Adults'],['sunday_child_10_17_count','Children age 10–17'],['sunday_child_5_9_count','Children age 5–9'],['sunday_under_5_count','Under 5s']]){const value=window.prompt(label,String(guest[key]||0));if(value===null)return;sunday[key]=Number(value);}
    const reason=window.prompt('Audit reason for this change');if(reason===null)return;if(!reason.trim())return toast('An audit reason is required.','error');
    try{const result=await jsonFetch(`${ADMIN_API_PREFIX}/class-guests?class_id=${encodeURIComponent(item.id)}`,{method:'POST',body:JSON.stringify({action:'UPDATE_GUEST',id,guest_name:guestName.trim(),places:Number(placesText),category:category.trim().toUpperCase(),notes,...sunday,reason:reason.trim(),operation_id:crypto.randomUUID()})});if(currentGuestContext(item.id,requestSequence)){state.classGuestList=result.guest_list;renderClassGuests(result.guest_list);toast('Guest entry updated.','success');}await loadClasses();}
    catch(error){if(currentGuestContext(item.id,requestSequence))toast(error.message,'error');}
  }
  async function cancelClassGuest(id){
    const reason=window.prompt('Why is this guest entry being cancelled?');if(reason===null)return;if(!reason.trim())return toast('An audit reason is required.','error');
    const item=state.guestListClass,requestSequence=state.guestListRequestSequence;if(!item)return;
    try{const result=await jsonFetch(`${ADMIN_API_PREFIX}/class-guests?class_id=${encodeURIComponent(item.id)}`,{method:'POST',body:JSON.stringify({action:'CANCEL_GUEST',id,reason:reason.trim(),operation_id:crypto.randomUUID()})});if(currentGuestContext(item.id,requestSequence)){state.classGuestList=result.guest_list;renderClassGuests(result.guest_list);toast('Guest entry cancelled; capacity returned.','success');}await loadClasses();}
    catch(error){if(currentGuestContext(item.id,requestSequence))toast(error.message,'error');}
  }
  function renderClassRegister(){
    const panel=$('#classRegisterPanel'),data=state.classRegister;
    if(!panel||!data)return;
    const c=data.class||{},rows=bookingSortRows(data.bookings||[],state.classRegisterSort||'newest'),attendees=data.attendees||[],stats=data.stats||{};
    const eligible=a=>a.attendance_status!=='CANCELLED'&&(a.role==='COMPLIMENTARY'||rows.find(b=>b.id===a.booking_id)?.status==='PAID');
    const attendeeControl=a=>`<div data-checkin-row="${esc(a.id)}" class="class-register-attendee ${a.attendance_status==='ATTENDED'?'is-checked-in':''}"><input type="checkbox" hidden data-checkin-pick="${esc(a.id)}" aria-label="Select ${esc(a.snapshot_name||'attendee')}"><div class="class-register-attendee-copy"><strong>${esc(a.snapshot_name||'Unnamed attendee')}</strong><small>${esc(a.role==='LEAD'?'Lead booker':a.role==='COMPLIMENTARY'?'Complimentary / support':'Guest')}${a.admission_category?` · ${esc(String(a.admission_category).replaceAll('_',' ').toLowerCase())}`:''}${a.snapshot_email?` · ${esc(a.snapshot_email)}`:''}${a.customer_id?' · identity matched':' · snapshot only'}${Number(a.loyalty_credited)?' · loyalty credited':''}</small></div><button type="button" class="button compact" data-checkin-single="${esc(a.id)}" ${!eligible(a)||a.attendance_status==='ATTENDED'?'disabled':''}>${a.attendance_status==='ATTENDED'?'✓ Checked in':'Check in'}</button></div>`;
    panel.hidden=false;
    panel.innerHTML=`<header class="class-register-head">
      <div><p class="kicker red">Class register</p><h2>${esc(c.title||'Class')}</h2><p><strong>${esc(fmt(c.starts_at))}</strong> · ${esc(c.venue||'Venue not supplied')}</p></div>
      <div class="class-register-tools"><label>Sort by<select id="classRegisterSort">${bookingSortOptions(state.classRegisterSort||'newest')}</select></label><button type="button" class="button secondary compact" id="printClassRegister">Print</button><button type="button" class="button secondary compact" id="exportClassRegister">Export CSV</button><button type="button" class="button secondary compact" id="closeClassRegister">Close</button></div>
    </header>
    <div class="checkin-surface"><div class="class-register-summary"><article><span>People checked in</span><strong id="classCheckinTotal">${Number(stats.checked_in_people||0)} / ${Number(stats.known_people||0)}</strong></article><article><span>Ticket places</span><strong>${Number(stats.total_places||0)}</strong></article><article><span>Beginner participation</span><strong>${Number(stats.beginner_places||0)}</strong></article><article><span>Improver participation</span><strong>${Number(stats.improver_places||0)}</strong></article><article><span>Both classes</span><strong>${Number(stats.combined_places||0)}</strong></article><article><span>Social Only</span><strong>${Number(stats.social_only_places||0)}</strong></article></div>
    <section class="class-register-complimentary"><h3>Add complimentary attendance</h3><p>For an existing customer who attended as teaching/support without a paid booking. Exact email matching is required.</p><form id="complimentaryAttendanceForm"><label>Existing customer email<input name="customer_email" type="email" required></label><label class="wide">Audit reason<input name="reason" required maxlength="500" placeholder="Complimentary teaching/support attendance"></label><button class="button compact wide" type="submit">Record attendance + one loyalty stamp</button></form></section>
    <div class="class-register-list">${rows.length?rows.map(b=>`<article class="class-register-row ${Number(b.checked_in)?'is-checked-in':''}" data-register-booking="${esc(b.id)}">
      <div class="class-register-person"><strong>${esc(b.customer_name||'Name not supplied')}</strong><span class="class-register-email">${esc(b.customer_email||'Email not supplied')}</span><small>${esc(b.reference||'')} · Booked ${esc(fmt(b.created_at))} · <b>${Number(b.quantity||1)} attendee${Number(b.quantity||1)===1?'':'s'}</b></small>${b.sunday_selection_code?`<small class="sunday-register-composition">${esc(b.sunday_selection_code.replaceAll('_',' '))} · Adults ${Number(b.sunday_adult_count)} · 10–17 ${Number(b.sunday_child_10_17_count)} · 5–9 ${Number(b.sunday_child_5_9_count)} · Under 5 ${Number(b.sunday_under_5_count)}</small>`:''}${(()=>{const people=attendees.filter(a=>a.booking_id===b.id),unnamed=Math.max(0,Number(b.quantity||1)-people.length);return people.length||unnamed?`<div class="class-register-attendees">${people.map(attendeeControl).join('')}${unnamed?`<div class="class-register-attendee"><div class="class-register-attendee-copy"><strong>${unnamed} unnamed guest place${unnamed===1?'':'s'}</strong><small>Counts toward capacity · use booking composition for age categories</small></div></div>`:''}</div>`:''})()}</div>
      <div class="class-register-payment"><span class="booking-status">${esc(b.status)}</span><small>${money(b.amount_pence)} · ${esc(b.payment_provider||'')}</small><small>${esc(ticketLabel(b))}</small></div>
      <div class="class-register-attendance">${attendees.some(a=>a.booking_id===b.id)?'<small>Use the person-level controls shown with this booking.</small>':Number(b.checked_in)?`<strong class="checked-in-label">✓ Legacy booking check-in</strong><small>${esc(fmt(b.checked_in_at))}</small><button type="button" class="class-register-correct" data-register-undo="${esc(b.id)}">Correct</button>`:`<button type="button" class="button class-check-in-button" data-register-check-in="${esc(b.id)}" ${b.status!=='PAID'?'disabled':''}>Check in lead</button><small>${b.status==='PENDING'?'Payment required before check-in':'Historical booking-level attendance'}</small>`}</div>
    </article>`).join(''):emptyPanel('No active paid or pending bookings are attached to this class.')}${attendees.filter(a=>a.role==='COMPLIMENTARY').map(attendeeControl).join('')}</div></div>`;
    panel.querySelectorAll('[data-register-check-in]').forEach(button=>button.addEventListener('click',()=>checkInFromRegister(button)));

    panel.querySelectorAll('[data-register-undo]').forEach(button=>button.addEventListener('click',()=>undoCheckInFromRegister(button)));
    $('#classRegisterSort')?.addEventListener('change',event=>{state.classRegisterSort=event.currentTarget.value;renderClassRegister();});
    $('#closeClassRegister')?.addEventListener('click',()=>{panel.hidden=true;state.classRegister=null;});
    $('#printClassRegister')?.addEventListener('click',()=>{document.body.classList.add('printing-class-register');window.print();});
    $('#exportClassRegister')?.addEventListener('click',exportClassRegisterCsv);
    $('#complimentaryAttendanceForm')?.addEventListener('submit',addComplimentaryAttendance);
    const qrForm=document.createElement('form');
    qrForm.className='ranch-form-grid';
    qrForm.innerHTML='<label>Class ticket QR<input name="qr" required autocomplete="off" maxlength="100" placeholder="Scan or paste the ticket code"></label><button class="button compact">Check in ticket</button><p role="status"></p>';
    $('#complimentaryAttendanceForm')?.closest('section')?.before(qrForm);
    const submitQr=qr=>bookingAdminAction({action:'CLASS_QR_CHECK_IN',class_id:c.id,qr});
    window.mountClassCameraScanner?.(qrForm,submitQr);
    qrForm.addEventListener('submit',async event=>{
      event.preventDefault();
      const status=qrForm.querySelector('[role=status]'),button=qrForm.querySelector('button');
      button.disabled=true;
      try{
        const result=await submitQr(qrForm.elements.qr.value.trim());
        qrForm.reset();status.dataset.scanResult='ok';status.textContent=`Checked in: ${result.attendee_name}`;
      }catch(error){status.dataset.scanResult=error.code==='CLASS_QR_ALREADY_CHECKED_IN'?'duplicate':'invalid';status.textContent=error.message;}
      finally{button.disabled=false;qrForm.elements.qr.focus();}
    });
    const surface=panel.querySelector('.checkin-surface');
    state.classCheckin=BootCheckIn.mount(surface,{
      context:()=>state.classRegister===data?c.id:'',
      items:()=>attendees.map(a=>({id:a.id,name:a.snapshot_name,checked:a.attendance_status==='ATTENDED',eligible:eligible(a)})),
      send:(ids,operationId)=>jsonFetch(`${ADMIN_API_PREFIX}/bookings`,{method:'PATCH',body:JSON.stringify({action:'REGISTER_ATTENDEES_CHECK_IN',class_id:c.id,attendee_ids:ids,operation_id:operationId})}),
      apply:(id,result)=>{const person=attendees.find(a=>a.id===id);Object.assign(person,result.attendee||{attendance_status:'ATTENDED'});const row=[...surface.querySelectorAll('[data-checkin-row]')].find(r=>r.dataset.checkinRow===id);row?.classList.add('is-checked-in');},
      onChange:updateClassCheckinTotals,
      checked:()=>attendees.filter(a=>eligible(a)&&a.attendance_status==='ATTENDED').length+rows.filter(b=>b.status==='PAID'&&b.checked_in&&!attendees.some(a=>a.booking_id===b.id)).length,
      expected:()=>rows.filter(b=>b.status==='PAID').reduce((n,b)=>n+Number(b.quantity||1),0)+attendees.filter(a=>a.role==='COMPLIMENTARY'&&eligible(a)).length,
      filterRows:({query,status})=>{surface.querySelectorAll('.class-register-row').forEach(row=>{const booking=data.bookings.find(b=>b.id===row.dataset.registerBooking),people=[...row.querySelectorAll('[data-checkin-row]')];if(!people.length){row.hidden=!!query&&!`${booking.customer_name} ${booking.reference}`.toLowerCase().includes(query);return;}let visible=0;people.forEach(person=>{const a=attendees.find(a=>a.id===person.dataset.checkinRow),match=(!query||`${a.snapshot_name} ${booking.reference} ${booking.customer_name}`.toLowerCase().includes(query))&&(!status||(a.attendance_status==='ATTENDED')===(status==='checked'));person.hidden=!match;if(match)visible++;});row.hidden=!visible;});surface.querySelectorAll('[data-checkin-row]').forEach(row=>{if(row.closest('.class-register-row'))return;const a=attendees.find(a=>a.id===row.dataset.checkinRow);row.hidden=(!query||String(a.snapshot_name).toLowerCase().includes(query))&&(!status||(a.attendance_status==='ATTENDED')===(status==='checked'))?false:true;});}
    });
  }
  function updateClassCheckinTotals(){
    const data=state.classRegister;if(!data)return;
    const eligible=(data.attendees||[]).filter(a=>a.attendance_status!=='CANCELLED'&&(a.role==='COMPLIMENTARY'||data.bookings.find(b=>b.id===a.booking_id)?.status==='PAID'));
    const checked=eligible.filter(a=>a.attendance_status==='ATTENDED').length+(data.bookings||[]).filter(b=>b.status==='PAID'&&b.checked_in&&!data.attendees.some(a=>a.booking_id===b.id)).length;
    const expected=(data.bookings||[]).filter(b=>b.status==='PAID').reduce((n,b)=>n+Number(b.quantity||1),0)+eligible.filter(a=>a.role==='COMPLIMENTARY').length;
    const total=$('#classCheckinTotal');if(total)total.textContent=`${checked} / ${expected}`;
  }
  async function addComplimentaryAttendance(event){
    event.preventDefault();const form=event.currentTarget,classId=state.classRegister?.class?.id,button=form.querySelector('button[type="submit"]');if(!classId)return;
    const payload=Object.fromEntries(new FormData(form));payload.id='';payload.class_id=classId;payload.action='ADD_COMPLIMENTARY_ATTENDANCE';payload.operation_id=crypto.randomUUID();button.disabled=true;
    try{const result=await jsonFetch(`${ADMIN_API_PREFIX}/bookings`,{method:'PATCH',body:JSON.stringify(payload)});toast(result.loyalty_credited?'Complimentary attendance and loyalty recorded.':'Complimentary attendance recorded.','success');await loadClassRegister(classId);}
    catch(error){button.disabled=false;toast(error.message,'error');}
  }
  async function loadClassRegister(classId){
    const panel=$('#classRegisterPanel');if(!panel)return;
    panel.hidden=false;panel.innerHTML='<div class="class-register-loading">Loading class register…</div>';
    panel.scrollIntoView({behavior:'smooth',block:'start'});
    try{state.classRegister=await jsonFetch(`${ADMIN_API_PREFIX}/classes?register=${encodeURIComponent(classId)}`,{cache:'no-store'});renderClassRegister();}
    catch(error){panel.innerHTML=lockedPanel('Class register unavailable',error.message);}
  }
  async function checkInFromRegister(button){
    if(button.disabled)return;
    const id=button.dataset.registerCheckIn,classId=state.classRegister?.class?.id;if(!id||!classId)return;
    button.disabled=true;button.textContent='Checking in…';
    try{
      const result=await jsonFetch(`${ADMIN_API_PREFIX}/bookings`,{method:'PATCH',body:JSON.stringify({id,class_id:classId,action:'REGISTER_CHECK_IN'})});
      toast(result.already_checked_in?'Already checked in.':'Checked in.','success');
      const booking=state.classRegister?.bookings.find(b=>b.id===id);if(booking&&state.classRegister.class.id===classId){booking.checked_in=1;button.textContent='✓ Checked in';button.closest('.class-register-row')?.classList.add('is-checked-in');state.classCheckin?.refresh();}
    }catch(error){button.disabled=false;button.textContent='Check in';toast(error.message,'error');}
  }
  async function undoCheckInFromRegister(button){
    const id=button.dataset.registerUndo,classId=state.classRegister?.class?.id;if(!id||!classId)return;
    const reason=window.prompt('Why is this check-in being corrected?');
    if(reason===null)return;if(!reason.trim())return toast('An audit reason is required.','error');
    button.disabled=true;
    try{await jsonFetch(`${ADMIN_API_PREFIX}/bookings`,{method:'PATCH',body:JSON.stringify({id,action:'UNDO_CHECK_IN',reason:reason.trim()})});toast('Attendance correction recorded.','success');await loadClassRegister(classId);}
    catch(error){button.disabled=false;toast(error.message,'error');}
  }
  function exportClassRegisterCsv(){
    const data=state.classRegister,rows=data?.bookings||[];if(!data||!rows.length)return toast('There are no bookings to export.','error');
    const date=String(data.class?.starts_at||'class').slice(0,10),slug=String(data.class?.title||'class').toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'');
    downloadCsv(`boot-scootin-register-${date}-${slug||'class'}.csv`,
      ['Customer name','Email','Booking reference','Ticket type','Entry time','Places','Booking/payment status','Amount GBP','Payment provider','Attendance status','Checked in at'],
      rows.map(b=>[b.customer_name,b.customer_email,b.reference,ticketLabel(b),b.ticket_entry_at||b.ticket_starts_at||b.ticket_entry_time||'',b.quantity,b.status,(Number(b.amount_pence||0)/100).toFixed(2),b.payment_provider,Number(b.checked_in)?'Checked in':'Not checked in',b.checked_in_at||'']));
    toast('Class register CSV downloaded.');
  }
  const CLASS_VENUE_TEMPLATES={
    edgbaston:{
      title:'Beginner Line Dancing',venue:'Edgbaston Community Centre',location:'40 Woodview Drive, Birmingham, B15 2HU',start:'19:30',end:'20:30',price:'6.00',capacity:20,level:'Beginner friendly',
      notes:`Come and join Boot Scootin’ Line Dancing for a fun, friendly beginner class in the heart of Edgbaston. Whether you are completely new or have a little experience, the session is relaxed, welcoming and taught step-by-step — no pressure, no judgement and no partner needed.

What to expect:
• Beginner-friendly line dances
• Clear step-by-step guidance
• Great music, good energy and plenty of laughs
• A fun way to stay active without the gym

Venue: Edgbaston Community Centre, 40 Woodview Drive, Birmingham, B15 2HU. Free parking is available at the venue. Wear comfortable clothing and secure shoes or boots you can move in, and bring water.

Spaces are limited, so advance booking is recommended. Coming solo is absolutely fine. For more detailed first-class advice, open “New Here?” on the Boot Scootin’ website.

Follow @boot.scootin.linedancing on Instagram and Boot Scootin’ Line Dancing on Facebook for class updates, dance videos and upcoming events.`
    },
    lowplaces:{
      title:'Class & Social Dancing',venue:'Low Places Bar Birmingham',location:'60–64 Heath Mill Lane, Deritend, Birmingham, B9 4AR',start:'19:15',end:'21:00',price:'6.00',capacity:50,level:'Beginner friendly',
      notes:`Boot Scootin’ Line Dancing at Low Places — Birmingham’s country dive bar / honky-tonk. Join us for a fun, beginner-friendly evening of country music, line dancing, social dancing and good vibes. Everyone is welcome, whether it is your first ever class or you are already a regular on the dance floor.

The usual Low Places lineup:
• 7:15–7:30pm — Saddle Up warm-up
• 7:30–8:30pm — Beginner-friendly line dancing class, taught step-by-step
• 8:30–9:00pm — Your Requests & Social Dancing
• From 9:00pm — Stay for a drink, music and the Low Places atmosphere

Venue: Low Places Bar, 60–64 Heath Mill Lane, Deritend, Birmingham, B9 4AR. Paid parking is available nearby/opposite the venue. No partner is needed. Wear comfortable clothing and secure shoes or boots you can move in.

£6 per person plus any applicable booking fee. Advance booking is required to take part in the class. Not dancing? You are still welcome to come along, grab a drink and enjoy the atmosphere.

Send dance requests before the session and we will fit in as many favourites as we can. For more detailed first-class advice, open “New Here?” on the Boot Scootin’ website.

Follow @boot.scootin.linedancing on Instagram and Boot Scootin’ Line Dancing on Facebook for class updates, dance videos and upcoming events.`
    }
  };
  let activeClassTemplate='';
  function applyTemplateTimes(form,key){
    const t=CLASS_VENUE_TEMPLATES[key];if(!t||!form)return;
    const current=String(form.elements.starts_at.value||'');
    const date=current.slice(0,10);
    if(date){form.elements.starts_at.value=`${date}T${t.start}`;form.elements.ends_at.value=`${date}T${t.end}`;}
  }
  function applyClassTemplate(key){
    const form=$('#classEditorForm'),status=$('#classTemplateStatus');if(!form)return;
    if(key==='custom'){activeClassTemplate='';['title','venue','location','starts_at','ends_at','public_notes'].forEach(n=>{if(form.elements[n])form.elements[n].value='';});form.elements.price_gbp.value='6.00';form.elements.capacity.value=20;form.elements.level.value='Beginner friendly';if(status)status.textContent='Custom venue mode — enter the details manually.';return;}
    const t=CLASS_VENUE_TEMPLATES[key];if(!t)return;activeClassTemplate=key;
    form.elements.title.value=t.title;form.elements.venue.value=t.venue;form.elements.location.value=t.location;form.elements.price_gbp.value=t.price;form.elements.capacity.value=t.capacity;form.elements.level.value=t.level;form.elements.public_notes.value=t.notes;applyTemplateTimes(form,key);
    if(status)status.textContent=`${t.venue} loaded · usual time ${t.start}–${t.end} · capacity ${t.capacity}. Choose/change the date as needed.`;
  }

  function setClassPosterPreview(url=''){
    const form=$('#classEditorForm'),wrap=$('#classPosterPreviewWrap'),img=$('#classPosterPreview'),remove=$('#removeClassPoster'),status=$('#classPosterStatus');
    if(!form)return;
    form.elements.poster_url.value=url||'';
    if(url){if(img)img.src=url;if(wrap)wrap.hidden=false;if(remove)remove.hidden=false;if(status)status.textContent='Poster ready to use.';}
    else{if(img)img.removeAttribute('src');if(wrap)wrap.hidden=true;if(remove)remove.hidden=true;if(status)status.textContent='No poster selected.';}
  }
  async function uploadClassPosterIfNeeded(){
    const input=$('#classPosterFile'),form=$('#classEditorForm'),status=$('#classPosterStatus');
    const file=input?.files?.[0];
    if(!file)return form?.elements.poster_url?.value||'';
    if(status)status.textContent='Uploading poster…';
    const data=new FormData();data.append('file',file);data.append('title',`${form.elements.title.value||'Boot Scootin class'} poster`);data.append('description','Class/event poster uploaded from Boot Scootin HQ');data.append('placement','class-poster');data.append('published','1');
    const result=await jsonFetch(`${ADMIN_API_PREFIX}/media`,{method:'POST',body:data},30000);
    setClassPosterPreview(result.url||'');
    input.value='';
    if(status)status.textContent='Poster uploaded and linked to this class.';
    return result.url||'';
  }
  function setClassPromoPosterPreview(url=''){
    const form=$('#classEditorForm'),wrap=$('#classPromoPosterPreviewWrap'),img=$('#classPromoPosterPreview'),remove=$('#removeClassPromoPoster'),status=$('#classPromoPosterStatus');
    if(!form)return;
    form.elements.promo_poster_url.value=url||'';
    if(url){if(img)img.src=url;if(wrap)wrap.hidden=false;if(remove)remove.hidden=false;if(status)status.textContent='Promotional poster ready to use.';}
    else{if(img)img.removeAttribute('src');if(wrap)wrap.hidden=true;if(remove)remove.hidden=true;if(status)status.textContent='No promotional poster selected.';}
  }
  async function uploadClassPromoPosterIfNeeded(){
    const input=$('#classPromoPosterFile'),form=$('#classEditorForm'),status=$('#classPromoPosterStatus');
    const file=input?.files?.[0];
    if(!file)return form?.elements.promo_poster_url?.value||'';
    if(status)status.textContent='Uploading promotional poster…';
    const data=new FormData();data.append('file',file);data.append('title',`${form.elements.title.value||'Boot Scootin class'} promotional poster`);data.append('description','Secondary class/event promotional poster uploaded from Boot Scootin HQ');data.append('placement','class-promo-poster');data.append('published','1');
    const result=await jsonFetch(`${ADMIN_API_PREFIX}/media`,{method:'POST',body:data},30000);
    setClassPromoPosterPreview(result.url||'');
    input.value='';
    if(status)status.textContent='Promotional poster uploaded and linked to this class.';
    return result.url||'';
  }

  function openClassEditor(item=null){
    // Opening the editor is a local UI action and must never depend on the
    // asynchronous bootstrap request. Cloudflare Access and the Worker still
    // enforce authorisation when the form is submitted.
    const modal=$('#classEditorModal'),form=$('#classEditorForm');
    if(!modal||!form){
      toast('The class editor could not be opened. Please refresh HQ.','error');
      return;
    }
    form.reset();
    activeClassTemplate='';
    const templateStatus=$('#classTemplateStatus');if(templateStatus)templateStatus.textContent=item?'Editing an existing class — fields remain fully editable.':'Pick a template, then choose the date. The usual start and finish times will be applied automatically.';
    form.elements.id.value=item?.id||'';
    form.elements.title.value=item?.title||'';
    form.elements.venue.value=item?.venue||'';
    form.elements.location.value=item?.location||'';
    form.elements.starts_at.value=classLocalValue(item?.starts_at);
    form.elements.ends_at.value=classLocalValue(item?.ends_at);
    form.elements.price_gbp.value=((Number(item?.price_pence??600))/100).toFixed(2);
    form.elements.capacity.value=Number(item?.capacity||20);
    form.elements.status.value=item?.status||'draft';
    form.elements.level.value=item?.level||'Beginner friendly';
    form.elements.public_notes.value=item?.public_notes||'';
    form.elements.social_only_enabled.checked=Number(item?.social_only_enabled)===1;
    form.elements.social_only_price_gbp.value=((Number(item?.social_only_price_pence??400))/100).toFixed(2);
    form.elements.social_only_entry_time.value=item?.social_only_entry_time||'20:30';
    form.elements.booking_format.value=item?.booking_format||'STANDARD';
    const sundaySummary=$('#sundaySessionTicketSummary');
    if(sundaySummary){
      const isSunday=item?.special_booking_format==='SUNDAY_SESSIONS';
      sundaySummary.hidden=!isSunday;
      const capacity=Number(item?.capacity||0),booked=Number(item?.sold||0),remaining=Math.max(0,Number(item?.spaces_remaining??(capacity-booked)));
      const capacitySummary=$('#sundaySessionCapacitySummary');if(capacitySummary)capacitySummary.textContent=`Capacity: ${capacity} · Booked: ${booked} · Remaining: ${remaining}`;
    }
    const configured=code=>(item?.ticket_products||[]).find(product=>(product.code||product.product_code)===code)||{};
    const localTime=(value,fallback)=>value?classLocalValue(value).slice(11,16):fallback;
    const beginner=configured('BEGINNER_SOCIAL'),improver=configured('IMPROVER_SOCIAL'),combined=configured('BEGINNER_IMPROVER_SOCIAL'),social=configured('SOCIAL_ONLY');
    form.elements.beginner_enabled.checked=beginner.enabled===undefined?true:Number(beginner.enabled)===1;
    form.elements.beginner_start.value=localTime(beginner.starts_at,'19:15');form.elements.beginner_end.value=localTime(beginner.ends_at,'20:15');form.elements.beginner_price.value=((Number(beginner.price_pence||600))/100).toFixed(2);
    form.elements.improver_enabled.checked=improver.enabled===undefined?true:Number(improver.enabled)===1;
    form.elements.improver_start.value=localTime(improver.starts_at,'20:15');form.elements.improver_end.value=localTime(improver.ends_at,'21:15');form.elements.improver_price.value=((Number(improver.price_pence||600))/100).toFixed(2);
    form.elements.combined_enabled.checked=combined.enabled===undefined?true:Number(combined.enabled)===1;form.elements.combined_price.value=((Number(combined.price_pence||800))/100).toFixed(2);
    form.elements.trial_social_enabled.checked=social.enabled===undefined?true:Number(social.enabled)===1;form.elements.trial_social_price.value=((Number(social.price_pence||400))/100).toFixed(2);form.elements.trial_social_entry.value=localTime(social.entry_at,'21:15');
    form.elements.ticket_configuration_reason.value='';
    updateTicketFormatFields(form);
    if($('#classPosterFile'))$('#classPosterFile').value='';
    setClassPosterPreview(item?.poster_url||'');
    if($('#classPromoPosterFile'))$('#classPromoPosterFile').value='';
    setClassPromoPosterPreview(item?.promo_poster_url||'');
    $('#classEditorTitle').textContent=item?'Edit class':'Create class';
    const existingRecords=Number(item?.booking_count||item?.sold||0)+Number(item?.waiting||0);
    $('#classEditorMessage').textContent=item&&existingRecords
      ?`This class already has ${existingRecords} booking/waiting-list place${existingRecords===1?'':'s'}. Ticket price, time or availability changes require a reason and will be audited; existing snapshots remain unchanged.`
      :'';
    modal.hidden=false;document.body.classList.add('hq-modal-open');
    setTimeout(()=>form.elements.title.focus(),0);
  }
  function closeClassEditor(){
    const modal=$('#classEditorModal');if(modal)modal.hidden=true;
    document.body.classList.remove('hq-modal-open');
  }
  async function saveClass(event){
    event.preventDefault();
    const form=event.currentTarget,button=$('#saveClassButton'),message=$('#classEditorMessage');
    const id=form.elements.id.value;
    let startsAt,endsAt;
    try{
      startsAt=classLocalToUtc(form.elements.starts_at.value,'Start time');
      endsAt=form.elements.ends_at.value?classLocalToUtc(form.elements.ends_at.value,'Finish time'):null;
    }catch(error){message.textContent=error.message;toast(error.message,'error');return;}
    let posterUrl=form.elements.poster_url.value||'';
    try{posterUrl=await uploadClassPosterIfNeeded();}catch(error){message.textContent=`Poster upload failed: ${error.message}`;toast(message.textContent,'error');return;}
    let promoPosterUrl=form.elements.promo_poster_url.value||'';
    try{promoPosterUrl=await uploadClassPromoPosterIfNeeded();}catch(error){message.textContent=`Promotional poster upload failed: ${error.message}`;toast(message.textContent,'error');return;}
    const localProductInstant=time=>classLocalToUtc(`${form.elements.starts_at.value.slice(0,10)}T${time}`,'Ticket time');
    const ticketProducts=form.elements.booking_format.value==='BEGINNER_IMPROVER'?[
      {product_code:'BEGINNER_SOCIAL',enabled:form.elements.beginner_enabled.checked,price_pence:Math.round(Number(form.elements.beginner_price.value)*100),starts_at:localProductInstant(form.elements.beginner_start.value),ends_at:localProductInstant(form.elements.beginner_end.value)},
      {product_code:'IMPROVER_SOCIAL',enabled:form.elements.improver_enabled.checked,price_pence:Math.round(Number(form.elements.improver_price.value)*100),starts_at:localProductInstant(form.elements.improver_start.value),ends_at:localProductInstant(form.elements.improver_end.value)},
      {product_code:'BEGINNER_IMPROVER_SOCIAL',enabled:form.elements.combined_enabled.checked,price_pence:Math.round(Number(form.elements.combined_price.value)*100)},
      {product_code:'SOCIAL_ONLY',enabled:form.elements.trial_social_enabled.checked,price_pence:Math.round(Number(form.elements.trial_social_price.value)*100),entry_at:localProductInstant(form.elements.trial_social_entry.value)}
    ]:[];
    const payload={
      id:id||undefined,title:form.elements.title.value.trim(),venue:form.elements.venue.value.trim(),location:form.elements.location.value.trim(),
      starts_at:startsAt,ends_at:endsAt,
      price_pence:Math.round(Number(form.elements.price_gbp.value||0)*100),capacity:Number(form.elements.capacity.value||0),
      status:form.elements.status.value,level:form.elements.level.value.trim(),public_notes:form.elements.public_notes.value.trim(),poster_url:posterUrl,promo_poster_url:promoPosterUrl,
      social_only_enabled:form.elements.social_only_enabled.checked,
      social_only_price_pence:Math.round(Number(form.elements.social_only_price_gbp.value||0)*100),
      social_only_entry_time:form.elements.social_only_entry_time.value,
      booking_format:form.elements.booking_format.value,ticket_products:ticketProducts,
      ticket_configuration_reason:form.elements.ticket_configuration_reason.value.trim(),ticket_configuration_operation_id:crypto.randomUUID()
    };
    button.disabled=true;button.textContent='Saving…';message.textContent='Saving class…';
    try{
      await jsonFetch(`${ADMIN_API_PREFIX}/classes`,{method:id?'PATCH':'POST',body:JSON.stringify(payload)},10000);
      closeClassEditor();
      await loadClasses();
      await loadBootstrap(false,{force:true,silent:true});
      toast(id?'Class updated.':'Class created.');
    }catch(error){message.textContent=error.message;toast(error.message,'error');}
    finally{button.disabled=false;button.textContent='Save class';}
  }
  function updateTicketFormatFields(form=$('#classEditorForm')){
    const trial=form?.elements.booking_format?.value==='BEGINNER_IMPROVER';
    const standard=$('#standardSocialSettings'),advanced=$('#beginnerImproverSettings');if(standard)standard.hidden=trial;if(advanced)advanced.hidden=!trial;
  }
  async function duplicateClass(id){
    try{await jsonFetch(`${ADMIN_API_PREFIX}/classes`,{method:'POST',body:JSON.stringify({id,action:'DUPLICATE'})});await loadClasses();toast('Class duplicated as a draft one week later.');}
    catch(error){toast(error.message,'error');}
  }
  async function changeClassStatus(id,status){
    try{await jsonFetch(`${ADMIN_API_PREFIX}/classes`,{method:'PATCH',body:JSON.stringify({id,action:'STATUS',status})});await loadClasses();await loadBootstrap(false,{force:true,silent:true});toast(`Class ${status}.`);}
    catch(error){toast(error.message,'error');}
  }
  async function deleteClass(id){
    if(!confirm('Delete this class? Classes with bookings cannot be deleted and should be cancelled instead.'))return;
    try{await jsonFetch(`${ADMIN_API_PREFIX}/classes`,{method:'DELETE',body:JSON.stringify({id})});await loadClasses();await loadBootstrap(false,{force:true,silent:true});toast('Class deleted.');}
    catch(error){toast(error.message,'error');}
  }

  // Bookings

  function renderBookingAdmin(){
    const box=$('#ranchBookings');
    const waiting=$('#ranchWaitingList');
    if(!box)return;

    const data=state.bookings||{bookings:[],waiting:[],stats:{}};
    const setStat=(id,value)=>{const node=document.getElementById(id);if(node)node.textContent=value;};
    setStat('bookingGuestTotal',Number(data.stats?.guests||0));
    setStat('bookingRevenueTotal',money(data.stats?.paid||0));
    setStat('bookingRefundTotal',Number(data.stats?.refunds_due||0));
    setStat('bookingWaitTotal',Number(data.stats?.waiting||0));

    const refundConnection=data.refund_connection||{automatic:false,mode:'manual'};
    const refundNotice=$('#refundConnectionNotice');
    if(refundNotice){
      refundNotice.classList.toggle('is-ready',Boolean(refundConnection.connected));
      refundNotice.classList.toggle('needs-setup',!refundConnection.connected);
      if(refundConnection.connected){
        const grantedScopes=Array.isArray(refundConnection.granted_scopes)?refundConnection.granted_scopes:[];
        const scopeRows=['payments','transactions.history','user.profile_readonly'].map(scope=>
          `<li class="${grantedScopes.includes(scope)?'scope-ok':'scope-missing'}"><strong>${grantedScopes.includes(scope)?'✓':'!'}</strong> ${esc(scope)}</li>`
        ).join('');
        refundNotice.innerHTML=`
          <strong>${refundConnection.refund_ready?'SumUp refunds connected':'SumUp connected — refund permission missing'}</strong>
          <span>${refundConnection.refund_ready
            ?`Refunds are sent to the exact SumUp transaction attached to the selected booking.${refundConnection.merchant_code?` Merchant: ${esc(refundConnection.merchant_code)}.`:''}`
            :'Your SumUp login worked, but SumUp has not enabled the payments permission for this OAuth application yet.'}</span>
          <div class="sumup-scope-panel">
            <b>Granted permissions</b>
            <ul>${scopeRows}</ul>
          </div>
          ${refundConnection.refund_ready?'':`<p class="sumup-scope-help">SumUp support must activate the <code>payments</code> scope for your Client ID. Reconnecting before they confirm approval may show an “application is misconfigured” page.</p>`}
          <div class="refund-connection-actions">
            ${refundConnection.refund_ready
              ?`<a class="button secondary compact" href="${ADMIN_API_PREFIX}/sumup-oauth/connect?fresh=1">Reconnect SumUp</a>`
              :`<button type="button" class="button secondary compact sumup-waiting-button" disabled>Waiting for SumUp approval</button>
                 <details class="sumup-approval-reconnect"><summary>SumUp has confirmed the payments scope is active</summary><p>Only continue after SumUp support confirms activation for your Client ID.</p><a class="button secondary compact" href="${ADMIN_API_PREFIX}/sumup-oauth/connect?fresh=1">Reconnect now</a></details>`}
            <button type="button" class="danger-outline compact" id="disconnectSumUpRefunds">Disconnect</button>
          </div>`;
      }else if(refundConnection.configured){
        refundNotice.innerHTML=`
          <strong>Connect SumUp refunds</strong>
          <span>Sign in to SumUp once to authorise secure one-click refunds from HQ.</span>
          <a class="button sumup-connect-button" href="${ADMIN_API_PREFIX}/sumup-oauth/connect?fresh=1">Connect SumUp refunds</a>`;
      }else{
        refundNotice.innerHTML=`
          <strong>SumUp OAuth setup required</strong>
          <span>Add the OAuth Client ID and Client Secret to Cloudflare, deploy the latest version, then return here to connect your SumUp account.</span>
          <small>Registered callback URL: <code>${esc(refundConnection.redirect_uri||'https://bootscootinlinedancing.co.uk/api/sumup/callback')}</code></small>`;
      }
    }

    document.getElementById('disconnectSumUpRefunds')?.addEventListener('click',async()=>{
      if(!confirm('Disconnect SumUp refunds from HQ? Existing bookings and payments will not be changed.'))return;
      try{
        await jsonFetch(`${ADMIN_API_PREFIX}/sumup-oauth`,{method:'DELETE'},10000);
        await loadBookings();
        toast('SumUp refunds disconnected.');
      }catch(error){toast(error.message,'error');}
    });

    const filter=$('#bookingAdminFilter')?.value||'all';
    let rows=data.bookings||[];

    if(filter==='active')rows=rows.filter(b=>['PENDING','PAID'].includes(b.status));
    else if(filter==='refund-review')rows=rows.filter(b=>['REFUND_DUE','REFUND_PROCESSING','REFUND_FAILED','CREDIT_DUE','REVIEW_IF_RESOLD','ADMIN_REVIEW'].includes(b.refund_status));
    else if(['REFUND_DUE','REFUND_PROCESSING','REFUND_FAILED'].includes(filter))rows=rows.filter(b=>b.refund_status===filter);
    else if(filter!=='all')rows=rows.filter(b=>b.status===filter);
    rows=bookingSortRows(rows,$('#bookingAdminSort')?.value||'newest');

    box.innerHTML=rows.length?rows.map(b=>`
      <article class="booking-admin-card ${b.is_test_candidate?'test-booking':''}">
        <header>
          <div>
            <span class="booking-status">${esc(b.status)}</span>
            ${b.is_test_candidate?'<span class="booking-test-badge">TEST CANDIDATE</span>':''}
            <span class="booking-customer-label">Customer</span>
            <h3 class="booking-customer-name">${esc(b.customer_name||'Name not supplied')}</h3>
            <p class="booking-customer-contact"><strong>Email:</strong> ${esc(b.customer_email||'Not supplied')}</p>
            <p class="booking-customer-contact"><strong>Phone:</strong> ${esc(b.customer_phone||'Not supplied')}</p>
          </div>
          <strong>${money(b.amount_pence)}</strong>
        </header>
        <dl>
          <div><dt>Class</dt><dd>${esc(b.class_title)}</dd></div>
          <div><dt>Booked</dt><dd>${esc(fmt(b.created_at))}</dd></div>
          <div><dt>Date</dt><dd>${fmt(b.starts_at)}</dd></div>
          <div><dt>Ticket</dt><dd>${esc(ticketLabel(b))}</dd></div>
          <div><dt>Places</dt><dd>${esc(b.quantity)}</dd></div>
          <div><dt>Reference</dt><dd>${esc(b.reference)}</dd></div>
          <div><dt>Payment status</dt><dd>${esc(b.status)}</dd></div>
          <div><dt>Amount paid</dt><dd>${money(b.amount_pence)}</dd></div>
          <div><dt>Payment provider</dt><dd>${esc(b.payment_provider)}</dd></div>
          <div><dt>Booked</dt><dd>${fmt(b.created_at)}</dd></div>
        </dl>
        ${b.payment_provider==='SUMUP'?`<details class="payment-details"><summary>View payment details</summary><dl>
          <div><dt>Customer</dt><dd>${esc(b.customer_name)} · ${esc(b.customer_email)}${b.customer_phone?` · ${esc(b.customer_phone)}`:''}</dd></div>
          <div><dt>Booking reference</dt><dd>${esc(b.reference)}</dd></div>
          <div><dt>Checkout ID</dt><dd><code>${esc(b.provider_checkout_id||'Not stored')}</code>${b.provider_checkout_id?` <button type="button" class="copy-mini" data-copy-value="${esc(b.provider_checkout_id)}">Copy</button>`:''}</dd></div>
          <div><dt>Transaction code</dt><dd><code>${esc(b.provider_transaction_code||'Refresh to retrieve')}</code>${b.provider_transaction_code?` <button type="button" class="copy-mini" data-copy-value="${esc(b.provider_transaction_code)}">Copy</button>`:''}</dd></div>
          <div><dt>Transaction UUID</dt><dd><code>${esc(b.provider_transaction_id||'Refresh to retrieve')}</code>${b.provider_transaction_id?` <button type="button" class="copy-mini" data-copy-value="${esc(b.provider_transaction_id)}">Copy</button>`:''}</dd></div>
          <div><dt>Paid at</dt><dd>${b.paid_at?fmt(b.paid_at):'Not confirmed'}</dd></div>
        </dl><button type="button" class="danger-outline" data-refresh-payment="${esc(b.id)}">Refresh SumUp details</button></details>`:''}
        <div class="booking-admin-actions">
          ${['PENDING','PAID'].includes(b.status)?`<button type="button" class="danger-outline" data-cancel-booking="${esc(b.id)}">Cancel booking</button>`:''}
          ${b.payment_provider==='SUMUP' && ['PAID','CANCELLED'].includes(b.status) && !['REFUNDED','REFUND_PROCESSING'].includes(b.refund_status)
            ?(refundConnection.refund_ready
              ?`<button type="button" class="button" data-refund-booking="${esc(b.id)}" data-refund-pence="${Number(b.amount_pence||0)}">Refund payment</button>`
              :`<button type="button" class="button refund-not-connected" data-refund-not-connected="1" disabled title="Connect your SumUp account to enable automatic refunds">Connect SumUp refunds</button>`)
            :''}
          ${b.payment_provider==='SUMUP' && b.status==='CANCELLED' && b.refund_status==='REFUND_DUE'?`<button type="button" class="danger-outline" data-record-manual-refund="${esc(b.id)}" data-refund-pence="${Number(b.amount_pence||0)}">Record refund already completed in SumUp</button>`:''}
          ${b.refund_status?`<span class="booking-refund-state">${esc(String(b.refund_status).replaceAll('_',' '))}</span>`:''}${b.refund_status==='REFUND_FAILED'&&b.admin_notes?`<div class="booking-refund-error"><strong>Refund could not be completed.</strong><p>${esc(String(b.admin_notes).includes('Insufficient scopes')?'SumUp has not yet activated the payments permission for this connection. Once SumUp confirms it is enabled, reconnect and retry the refund.':'The refund was not accepted. Open diagnostics below for the technical response.')}</p><details><summary>View diagnostics</summary><code>${esc(b.admin_notes)}</code></details></div>`:''}
          ${b.is_test_candidate?`<button type="button" class="danger-outline" data-delete-test-booking="${esc(b.id)}">Delete test booking</button>`:''}
        </div>
      </article>
    `).join(''):emptyPanel('No bookings match this filter.');

    const candidates=(data.bookings||[]).filter(b=>b.is_test_candidate);
    const panel=$('#bookingCleanupPanel');
    if(panel)panel.hidden=false;
    const count=$('#testBookingCount');
    if(count)count.textContent=`${candidates.length} test booking${candidates.length===1?'':'s'} found`;
    const allButton=$('#deleteAllTestBookings');
    if(allButton)allButton.disabled=!candidates.length;

    box.querySelectorAll('[data-delete-test-booking]').forEach(button=>{
      button.addEventListener('click',()=>deleteSingleTestBooking(button.dataset.deleteTestBooking));
    });
    box.querySelectorAll('[data-cancel-booking]').forEach(button=>{
      button.addEventListener('click',()=>cancelBooking(button.dataset.cancelBooking));
    });
    box.querySelectorAll('[data-refund-booking]').forEach(button=>{
      button.addEventListener('click',()=>refundBooking(button.dataset.refundBooking,Number(button.dataset.refundPence||0)));
    });
    box.querySelectorAll('[data-record-manual-refund]').forEach(button=>{
      button.addEventListener('click',()=>recordManualRefund(button.dataset.recordManualRefund,Number(button.dataset.refundPence||0)));
    });
    box.querySelectorAll('[data-refresh-payment]').forEach(button=>{
      button.addEventListener('click',()=>refreshPaymentDetails(button.dataset.refreshPayment));
    });
    box.querySelectorAll('[data-copy-value]').forEach(button=>{
      button.addEventListener('click',async()=>{try{await navigator.clipboard.writeText(button.dataset.copyValue||'');toast('Copied.');}catch(_){toast('Could not copy.','error');}});
    });

    if(waiting){
      waiting.innerHTML=(data.waiting||[]).length
        ?data.waiting.map(w=>`<article class="hq-waiting-row"><strong>${esc(w.customer_name)}</strong><span>${esc(w.class_title)} · ${fmt(w.starts_at)} · ${esc(ticketLabel(w))}${w.sunday_selection_code?`<small>${Number(w.sunday_adult_count||0)} adult · ${Number(w.sunday_child_10_17_count||0)} age 10–17 · ${Number(w.sunday_child_5_9_count||0)} age 5–9 · ${Number(w.sunday_under_5_count||0)} under 5 · ${money(w.sunday_calculated_amount_pence||0)}</small>`:''}</span><div><b>${esc(w.status)}</b>${w.special_booking_format==='SUNDAY_SESSIONS'&&w.status==='WAITING'?`<button type="button" class="button compact" data-promote-sunday-waiting="${esc(w.id)}">Promote to payment</button>`:''}${w.special_booking_format!=='SUNDAY_SESSIONS'&&w.status==='WAITING'?`<button type="button" class="button compact" data-approve-regular-waiting="${esc(w.id)}" data-quantity="${Number(w.quantity)}">Approve and send invitation</button>`:''}${w.retry_offer_id?`<button type="button" class="button compact" data-retry-regular-waiting="${esc(w.retry_offer_id)}">Retry invitation</button>`:''}${w.status==='OFFERED'&&w.promoted_checkout_url?`<a class="button secondary compact" href="${esc(w.promoted_checkout_url)}" target="_blank" rel="noopener">Open payment offer</a>`:''}</div></article>`).join('')
        :emptyPanel('No waiting-list entries.');
      waiting.querySelectorAll('[data-promote-sunday-waiting]').forEach(button=>button.addEventListener('click',()=>promoteSundayWaiting(button.dataset.promoteSundayWaiting)));
      waiting.querySelectorAll('[data-retry-regular-waiting]').forEach(button=>button.addEventListener('click',async()=>{
        if(!confirm('Retry the same invitation with its original deadline?'))return;
        button.disabled=true;
        try{await bookingAdminAction({id:button.dataset.retryRegularWaiting,action:'RETRY_REGULAR_WAITING'});toast('Invitation sent.','success');}
        catch(error){toast(error.message,'error');}
        finally{button.disabled=false;await loadBookings();}
      }));
      waiting.querySelectorAll('[data-approve-regular-waiting]').forEach(button=>button.addEventListener('click',async()=>{
        const reference=prompt('Reference of the paid, cancelled booking:');if(!reference?.trim())return;
        const quantity=Number(prompt('Number of reserved places:',button.dataset.quantity));
        if(!Number.isInteger(quantity)||quantity<1)return;
        const reason=prompt('Audit reason for the invitation:');if(!reason?.trim()||!confirm('Reserve these places and send the private invitation?'))return;
        button.disabled=true;
        try{await bookingAdminAction({id:button.dataset.approveRegularWaiting,action:'APPROVE_REGULAR_WAITING',cancellation_reference:reference.trim(),quantity,reason:reason.trim()});toast('Invitation sent.','success');await loadBookings();}
        catch(error){toast(error.message,'error');button.disabled=false;await loadBookings();}
      }));
    }
  }

  async function bookingAdminAction(payload){
    return jsonFetch(`${ADMIN_API_PREFIX}/bookings`,{
      method:'PATCH',
      body:JSON.stringify(payload)
    },20000);
  }

  async function promoteSundayWaiting(id){
    const row=(state.bookings?.waiting||[]).find(item=>item.id===id);if(!row)return toast('Waiting entry not found.','error');
    const reason=prompt(`Promote ${row.customer_name}'s ${row.quantity}-person Sunday Sessions entry to a 15-minute SumUp payment offer?\n\nEnter the audit reason.`);
    if(reason===null)return;if(!reason.trim())return toast('An audit reason is required.','error');
    try{
      const result=await bookingAdminAction({id,action:'PROMOTE_SUNDAY_WAITING',reason:reason.trim(),operation_id:crypto.randomUUID()});
      if(result.checkout_url){try{await navigator.clipboard.writeText(result.checkout_url);toast('Payment offer created and copied.','success');}catch(_){toast('Payment offer created. Open it from the waiting list.','success');}}
      await Promise.all([loadBookings(true),loadClasses(),loadBootstrap(false,{force:true,silent:true})]);
    }catch(error){toast(error.message||'Could not promote the waiting entry.','error');}
  }

  async function cancelBooking(id){
    const booking=(state.bookings?.bookings||[]).find(item=>item.id===id);
    if(!booking)return toast('Booking not found.','error');
    const paid=booking.status==='PAID';
    const message=paid
      ?`Cancel ${booking.customer_name}'s booking for ${booking.class_title}? The place will be released. The payment will remain marked for refund until you press Refund.`
      :`Cancel ${booking.customer_name}'s booking for ${booking.class_title}? The place will be released.`;
    if(!confirm(message))return;
    try{
      await bookingAdminAction({id,action:'CANCEL'});
      localStorage.removeItem(BOOTSTRAP_CACHE_KEY);
      await Promise.all([loadBookings(true),loadClasses(),loadBootstrap(false,{force:true,silent:true})]);
      toast(paid?'Booking cancelled. Refund is now due.':'Booking cancelled and place released.');
    }catch(error){toast(error.message,'error');}
  }

  async function refundBooking(id,amountPence){
    const booking=(state.bookings?.bookings||[]).find(item=>item.id===id);
    if(!booking)return toast('Booking not found.','error');
    const amount=money(amountPence);
    const confirmation=prompt(`Refund ${amount} to ${booking.customer_name} through SumUp? This cannot be undone. The booking will be cancelled and the place released.

Type REFUND to continue.`);
    if(confirmation!=='REFUND')return;
    try{
      const result=await bookingAdminAction({id,action:'REFUND_SUMUP',refund_amount_pence:amountPence,admin_notes:'Full refund issued from Boot Scootin HQ'});
      localStorage.removeItem(BOOTSTRAP_CACHE_KEY);
      await Promise.all([loadBookings(true),loadClasses(),loadBootstrap(false,{force:true,silent:true})]);
      if(result && result.queued){
        toast(`${amount} refund submitted to SumUp. HQ will update automatically when SumUp replies.`);
        setTimeout(()=>loadBookings(true).catch(()=>{}),3500);
      }else{
        toast(`${amount} refund sent to SumUp and customer notified.`);
      }
    }catch(error){toast(error.message,'error');}
  }

  async function refreshPaymentDetails(id){
    try{
      await bookingAdminAction({id,action:'REFRESH_PAYMENT_DETAILS'});
      await loadBookings(true);
      toast('SumUp payment details refreshed.');
    }catch(error){toast(error.message,'error');}
  }

  async function recordManualRefund(id,amountPence){
    const booking=(state.bookings?.bookings||[]).find(item=>item.id===id);
    if(!booking)return toast('Booking not found.','error');
    const amount=money(amountPence);
    const confirmation=prompt(`This button does not move money. Only use it after SumUp confirms that the ${amount} refund has been sent back to the customer. HQ will then record it, adjust revenue and notify the customer.

Type REFUNDED to continue.`);
    if(confirmation!=='REFUNDED')return;
    try{
      await bookingAdminAction({id,action:'MARK_REFUNDED',refund_amount_pence:amountPence,admin_notes:'Refund completed manually in SumUp and recorded in Boot Scootin HQ'});
      localStorage.removeItem(BOOTSTRAP_CACHE_KEY);
      await Promise.all([loadBookings(true),loadClasses(),loadBootstrap(false,{force:true,silent:true})]);
      toast(`${amount} manual refund recorded and customer notification queued.`);
    }catch(error){toast(error.message,'error');}
  }

  async function deleteSingleTestBooking(id){
    if(!confirm('Delete this test booking? Its class spaces will be restored.'))return;
    try{
      await bookingAdminAction({id,action:'DELETE_TEST_BOOKING'});
      localStorage.removeItem(BOOTSTRAP_CACHE_KEY);
      await loadBookings(true);
      await loadBootstrap(false,{force:true,silent:true});
      toast('Test booking deleted and class capacity restored.');
    }catch(error){
      toast(error.message,'error');
    }
  }

  async function deleteAllTestBookings(){
    const candidates=(state.bookings?.bookings||[]).filter(b=>b.is_test_candidate);
    if(!candidates.length){
      toast('No eligible test bookings found.','error');
      return;
    }

    const confirmation=prompt(`This will delete ${candidates.length} unpaid manual test booking${candidates.length===1?'':'s'} and restore their class spaces.\n\nType DELETE TEST BOOKINGS to continue.`);
    if(confirmation!=='DELETE TEST BOOKINGS')return;

    try{
      const result=await bookingAdminAction({
        action:'DELETE_ALL_TEST_BOOKINGS',
        confirmation
      });
      localStorage.removeItem(BOOTSTRAP_CACHE_KEY);
      await loadBookings(true);
      await loadBootstrap(false,{force:true,silent:true});
      toast(`${result.deleted||0} test booking${Number(result.deleted)===1?'':'s'} deleted.`);
    }catch(error){
      toast(error.message,'error');
    }
  }

  async function loadBookings(force=false){
    if(!state.bootstrap){
      await loadBootstrap(false,{silent:true}).catch(()=>null);
    }

    const box=$('#ranchBookings');
    const waiting=$('#ranchWaitingList');
    if(!box)return;

    if(!hasVerifiedAccessSession()){
      box.innerHTML=lockedPanel('Booking details are protected','Verify your Cloudflare Access session before viewing names, emails, payments or deleting test bookings.');
      if(waiting)waiting.innerHTML=lockedPanel('Waiting-list details are protected','Verify your Cloudflare Access session before viewing customer details.');
      const panel=$('#bookingCleanupPanel');
      if(panel)panel.hidden=true;
      return;
    }

    if(!state.bookings || force){
      box.innerHTML='<div class="ranch91-loading">Loading bookings…</div>';
    }

    try{
      state.bookings=await jsonFetch(`${ADMIN_API_PREFIX}/bookings`,{cache:'no-store'},8000);
      renderBookingAdmin();
    }catch(error){
      if(state.bookings){
        renderBookingAdmin();
        toast('Booking refresh was slow. Keeping the previous list.','error');
      }else{
        box.innerHTML=lockedPanel('Bookings unavailable',error.message);
        if(waiting)waiting.innerHTML='';
      }
    }
  }

  // Customer CRM
  const CRM_TAGS=['Beginner','Improver','Advanced','Regular','VIP','Volunteer','Instructor','Loyalty Member','Inactive','Birthday Month'];
  function customerHealthBadge(status){const label=status==='ACTIVE'?'Active':status==='AT_RISK'?'At risk':'Inactive';return `<span class="crm-health crm-health-${String(status||'').toLowerCase()}">${label}</span>`;}

  function passOperationId(){return crypto.randomUUID().replaceAll('-','');}
  function renderClassPasses(){
    const data=state.classPasses,box=$('#ranchClassPasses'),summary=$('#classPassAdminSummary');if(!data||!box||!summary)return;
    const s=data.summary||{};
    summary.innerHTML=`<article><span>Passes sold</span><strong>${Number(s.passes_sold||0)}</strong></article><article><span>Active passes</span><strong>${Number(s.active_passes||0)}</strong></article><article><span>Spendable credits</span><strong>${Number(s.outstanding_credits||0)}</strong></article><article><span>Pass revenue</span><strong>${money(s.revenue_pence||0)}</strong></article><article><span>Expiring in 7 days</span><strong>${Number(s.nearing_expiry||0)}</strong></article>`;
    const products=$('#classPassAdminProduct');if(products&&products.options.length===1)(data.products||[]).forEach(p=>products.add(new Option(p.name,p.id)));
    box.innerHTML=(data.passes||[]).length?(data.passes||[]).map(p=>`<article class="class-pass-admin-card" data-admin-pass="${esc(p.id)}"><header><div><h3>${esc(p.customer_name||'Member')}</h3><p>${esc(p.customer_email||'')}</p></div><span class="status-pill ${String(p.derived_status||'').toLowerCase()}">${esc(p.derived_status)}</span></header><div class="class-pass-admin-facts"><span><b>${esc(p.product_name)}</b>Product</span><span><b>${Number(p.remaining_credits||0)} / ${Number(p.original_credits||0)}</b>Credits</span><span><b>${esc(p.valid_through||'—')}</b>Valid through</span><span><b>${money(p.purchase_amount_pence||0)}</b>Purchase</span></div><button type="button" class="button secondary compact" data-open-admin-pass="${esc(p.id)}">View and manage</button><div class="class-pass-admin-detail" data-admin-pass-detail="${esc(p.id)}"></div></article>`).join(''):emptyPanel('No class passes match these filters.');
  }
  async function loadClassPasses(){
    const box=$('#ranchClassPasses');if(!box)return;box.innerHTML='<div class="ranch91-loading">Loading class passes…</div>';
    const q=new URLSearchParams();if($('#classPassAdminSearch')?.value.trim())q.set('search',$('#classPassAdminSearch').value.trim());if($('#classPassAdminStatus')?.value)q.set('status',$('#classPassAdminStatus').value);if($('#classPassAdminProduct')?.value)q.set('product',$('#classPassAdminProduct').value);if($('#classPassAdminNearing')?.checked)q.set('nearing_expiry','1');
    try{state.classPasses=await jsonFetch(`${ADMIN_API_PREFIX}/class-passes?${q}`,{cache:'no-store'});renderClassPasses();await loadClassPassEligibility();}catch(error){box.innerHTML=lockedPanel('Class passes unavailable',error.message);}
  }
  function passHistoryRows(rows,kind){return rows.length?rows.map(row=>`<article><strong>${kind==='ledger'?(Number(row.amount)>0?'+':'')+Number(row.amount)+' credit'+(Math.abs(Number(row.amount))===1?'':'s'):esc(String(row.action||'').replaceAll('_',' '))}</strong><p>${esc(row.reason||row.class_title||'')}</p><small>${row.class_title?`${esc(row.class_title)} · `:''}${esc(fmt(row.created_at))}</small></article>`).join(''):emptyPanel(`No ${kind} history.`)}
  async function openAdminPass(passId){
    const target=document.querySelector(`[data-admin-pass-detail="${CSS.escape(passId)}"]`);if(!target)return;target.innerHTML='<div class="ranch91-loading">Loading pass history…</div>';
    try{const data=await jsonFetch(`${ADMIN_API_PREFIX}/class-passes?id=${encodeURIComponent(passId)}`,{cache:'no-store'}),p=data.pass;target.innerHTML=`<div class="class-pass-reconciliation"><span><b>${esc(fmt(p.purchased_at))}</b>Purchased</span><span><b>${esc(p.original_valid_through||'—')}</b>Original expiry</span><span><b>${esc(p.valid_through||'—')}</b>Current expiry</span><span><b>${esc(p.provider_transaction_id||'Not recorded')}</b>SumUp transaction</span></div><div class="class-pass-admin-actions"><form data-pass-adjust="${esc(p.id)}"><h4>Adjust credits</h4><label>Signed amount<input name="amount" type="number" min="-100" max="100" step="1" required placeholder="1 or -1"></label><label>Required reason<textarea name="reason" required rows="2"></textarea></label><button class="button compact">Record adjustment</button></form><form data-pass-expiry="${esc(p.id)}"><h4>Extend expiry</h4><p>Original: ${esc(p.original_valid_through||'—')} · Current: ${esc(p.valid_through||'—')}</p><label>New valid-through date<input name="valid_through" type="date" min="${esc(p.valid_through||'')}" required></label><label>Required reason<textarea name="reason" required rows="2"></textarea></label><button class="button compact">Extend pass</button></form><form data-pass-cancel="${esc(p.id)}"><h4>Cancel pass</h4><p>This prevents future spending. It does not issue a refund or delete history.</p><label>Required reason<textarea name="reason" required rows="2"></textarea></label><button class="button secondary compact" ${p.status==='CANCELLED'?'disabled':''}>Cancel without refund</button></form></div><div class="class-pass-history-grid"><section><h4>Credit ledger</h4>${passHistoryRows(p.ledger||[],'ledger')}</section><section><h4>Pass audit history</h4>${passHistoryRows(p.audit||[],'audit')}</section></div><section><h4>Associated bookings</h4>${(p.bookings||[]).length?p.bookings.map(b=>`<article><strong>${esc(b.title)}</strong><p>${esc(fmt(b.starts_at))} · ${esc(b.venue)} · ${esc(b.status)}</p></article>`).join(''):emptyPanel('No class bookings use this pass.')}</section>`;}catch(error){target.innerHTML=lockedPanel('Pass detail unavailable',error.message);}
  }
  async function classPassAdminAction(form,action){const passId=form.dataset.passAdjust||form.dataset.passExpiry||form.dataset.passCancel,fd=new FormData(form),reason=String(fd.get('reason')||'').trim();if(!reason)return toast('An audit reason is required.','error');const submit=form.querySelector('[type="submit"],button:not([type])');if(submit?.disabled)return;const operationId=form.dataset.operationId||passOperationId();form.dataset.operationId=operationId;const payload={action,pass_id:passId,reason,operation_id:operationId};if(action==='ADJUST_CREDIT')payload.amount=Number(fd.get('amount'));if(action==='EXTEND_EXPIRY')payload.valid_through=String(fd.get('valid_through')||'');if(action==='CANCEL_PASS'&&!confirm('Cancel this pass without issuing a refund? Existing bookings and all history will be preserved.'))return;if(submit)submit.disabled=true;try{await jsonFetch(`${ADMIN_API_PREFIX}/class-passes`,{method:'POST',body:JSON.stringify(payload)});toast('Class pass updated.','success');await loadClassPasses();}catch(error){if(submit)submit.disabled=false;toast(error.message,'error');}}
  async function loadClassPassEligibility(){const box=$('#ranchClassPassEligibility');if(!box)return;try{const data=await jsonFetch(`${ADMIN_API_PREFIX}/class-passes?mode=eligibility`,{cache:'no-store'});box.innerHTML=(data.classes||[]).map(c=>`<article class="class-pass-eligibility-row"><div><strong>${esc(c.title)}</strong><span>${esc(fmt(c.starts_at))} · ${esc(c.venue)} · ${esc(c.status)}</span></div><label><input type="checkbox" data-pass-eligibility="${esc(c.id)}" ${Number(c.eligible)?'checked':''}> Accept class-pass credits</label></article>`).join('')||emptyPanel('No classes found.');}catch(error){box.innerHTML=lockedPanel('Eligibility unavailable',error.message);}}

  function reviewStatusLabel(value){return ({PENDING:'Pending',PUBLISHED:'Published',PRIVATE:'Private',REJECTED:'Rejected',ARCHIVED:'Archived'}[value]||value||'Unknown');}
  function reviewStars(rating){return `<span class="review-admin-stars" aria-label="${Number(rating)} out of 5 stars">${'★'.repeat(Number(rating)||0)}${'☆'.repeat(Math.max(0,5-(Number(rating)||0)))}</span>`;}
  function reviewOperationId(){return crypto.randomUUID().replaceAll('-','');}
  function reviewHistoryChanges(row){
    let before={},after={};try{before=JSON.parse(row.previous_json||'{}')||{};}catch(_){}try{after=JSON.parse(row.next_json||'{}')||{};}catch(_){}
    const labels={rating:'Rating',review_text:'Review text',class_id:'Class',display_name:'Display name',first_name_only:'First-name preference',is_private:'Privacy',website_permission:'Website permission',social_permission:'Social permission',moderation_status:'Status',featured_homepage:'Homepage feature',archived_at:'Archive state'};
    const changes=Object.keys(labels).filter(key=>JSON.stringify(before[key])!==JSON.stringify(after[key])).map(key=>labels[key]);
    return changes.length?`Changed: ${changes.join(', ')}`:'No review content or state fields changed.';
  }
  function reviewHistoryAction(row){
    let next={};try{next=JSON.parse(row.next_json||'{}')||{};}catch(_){}
    const adminAction=next?._admin_intent?.action,labels={PUBLISH:'Published by HQ',REJECT:'Rejected by HQ',MARK_PRIVATE:'Marked Private by HQ',ARCHIVE:'Archived by HQ',FEATURE:'Featured by HQ',UNFEATURE:'Homepage Feature Removed'};
    if(adminAction&&labels[adminAction])return labels[adminAction];
    return row.actor_type==='MEMBER'?({CREATED:'Created by Member',UPDATED:'Edited by Member',ARCHIVED:'Archived by Member'}[row.event_type]||reviewStatusLabel(row.event_type)):reviewStatusLabel(row.event_type);
  }
  function filteredReviews(){
    const data=state.reviews?.reviews||[],search=$('#reviewAdminSearch')?.value.trim().toLowerCase()||'',status=$('#reviewAdminStatus')?.value||'',rating=$('#reviewAdminRating')?.value||'',verified=$('#reviewAdminVerified')?.value||'',reuse=$('#reviewAdminReuse')?.value||'',oldest=$('#reviewAdminOrder')?.value==='oldest';
    return data.filter(r=>(!search||`${r.reviewer_name} ${r.reviewer_email}`.toLowerCase().includes(search))&&(!status||r.moderation_status===status)&&(!rating||Number(r.rating)===Number(rating))&&(!verified||Number(Boolean(r.verified_dancer))===Number(verified))&&(!reuse||(reuse==='website'&&r.website_permission)||(reuse==='social'&&r.social_permission)||(reuse==='featured'&&r.featured_homepage))).sort((a,b)=>(oldest?1:-1)*(new Date(a.updated_at)-new Date(b.updated_at)));
  }
  function renderReviews(){
    const box=$('#ranchReviews'),summary=$('#reviewAdminSummary'),data=state.reviews;if(!box||!summary||!data)return;const s=data.summary||{};
    summary.innerHTML=`<article><span>Pending</span><strong>${Number(s.pending||0)}</strong></article><article><span>Published</span><strong>${Number(s.published||0)}</strong></article><article><span>Private</span><strong>${Number(s.private||0)}</strong></article><article><span>Published average</span><strong>${Number(s.average_published_rating||0).toFixed(1)}</strong></article><article><span>Featured</span><strong>${Number(s.featured||0)}</strong></article>`;
    const rows=filteredReviews();box.innerHTML=rows.length?rows.map(r=>`<button type="button" class="review-admin-card ${state.selectedReview?.review?.id===r.id?'selected':''}" data-review-open="${esc(r.id)}"><span class="review-admin-card-top"><b>${esc(r.reviewer_name||'Member')}</b><span class="status-pill ${String(r.moderation_status||'').toLowerCase()}">${esc(reviewStatusLabel(r.moderation_status))}</span></span>${reviewStars(r.rating)}<span>${esc((r.review_text||'').slice(0,150))}${(r.review_text||'').length>150?'…':''}</span><small>${r.verified_dancer?'Verified Dancer · ':''}${esc(fmt(r.updated_at))}${r.featured_homepage?' · Homepage featured':''}</small></button>`).join(''):emptyPanel('No reviews match these filters.');
  }
  function renderReviewDetail(){
    const box=$('#ranchReviewDetail'),data=state.selectedReview;if(!box||!data?.review)return;const r=data.review,publicEligible=r.moderation_status==='PUBLISHED'&&!r.is_private&&!r.archived_at,featureEligible=publicEligible&&r.website_permission;
    const actions=r.archived_at||r.moderation_status==='ARCHIVED'?'':`<div class="review-admin-actions" aria-label="Moderation actions">${!r.is_private&&r.moderation_status!=='PRIVATE'&&r.moderation_status!=='PUBLISHED'?`<button class="button compact" data-review-action="PUBLISH">Approve</button>`:''}${r.moderation_status!=='REJECTED'?`<button class="button secondary compact" data-review-action="REJECT">Reject</button>`:''}${!r.is_private&&r.moderation_status!=='PRIVATE'?`<button class="button secondary compact" data-review-action="MARK_PRIVATE">Mark Private</button>`:''}${r.featured_homepage?`<button class="button secondary compact" data-review-action="UNFEATURE">Remove Homepage Feature</button>`:`<button class="button secondary compact" data-review-action="FEATURE" ${featureEligible?'':`disabled title="Only published public reviews with website permission can be featured."`}>Feature on Homepage</button>`}<button class="button secondary compact" data-review-action="ARCHIVE">Archive</button></div>`;
    const history=(data.history||[]).map(h=>`<article class="review-admin-history"><header><b>${esc(reviewHistoryAction(h))}</b><time>${esc(fmt(h.created_at))}</time></header><p>${esc(reviewHistoryChanges(h))}</p>${h.moderation_note?`<blockquote>${esc(h.moderation_note)}</blockquote>`:''}<small>${h.actor_type==='ADMIN'?`HQ moderator · ${esc(h.actor_id)}`:'Member action'} · Version ${Number(h.review_version)}</small></article>`).join('')||emptyPanel('No history recorded.');
    box.innerHTML=`<article class="review-admin-full"><header><div><p class="kicker red">Review detail</p><h3>${esc(r.reviewer_name||'Dancer')}</h3>${r.reviewer_email?`<a href="mailto:${esc(r.reviewer_email)}">${esc(r.reviewer_email)}</a>`:''}</div><span class="status-pill ${String(r.moderation_status||'').toLowerCase()}">${esc(reviewStatusLabel(r.moderation_status))}</span></header>${reviewStars(r.rating)}<blockquote class="review-admin-copy">${esc(r.review_text)}</blockquote><dl class="review-admin-facts"><div><dt>Submitted</dt><dd>${esc(fmt(r.created_at))}</dd></div><div><dt>Last updated</dt><dd>${esc(fmt(r.updated_at))}</dd></div><div><dt>Class context</dt><dd>${esc(r.class_title?r.class_title+(r.venue?` · ${r.venue}`:''):'Not selected')}</dd></div><div><dt>Verified Dancer</dt><dd>${r.verified_dancer?'Yes — derived from paid booking or attendance':'No'}</dd></div><div><dt>Public name</dt><dd>${esc(r.display_name||r.reviewer_name||'Dancer')}${r.first_name_only?' · first name only':''}</dd></div><div><dt>Private</dt><dd>${r.is_private?'Yes':'No'}</dd></div><div><dt>Website permission</dt><dd>${r.website_permission?'Yes':'No'}</dd></div><div><dt>Social media permission</dt><dd>${r.social_permission?'Yes':'No'}</dd></div><div><dt>Homepage featured</dt><dd>${r.featured_homepage?'Yes':'No'}</dd></div></dl>${!featureEligible&&!r.featured_homepage?'<p class="review-admin-guidance">Homepage feature requires Published status, public visibility and website permission. Social permission does not affect website eligibility.</p>':''}${actions}<section class="review-admin-history-list"><h4>Immutable review history</h4>${history}</section></article>`;
  }
  async function loadReviews(){
    const box=$('#ranchReviews');if(!box)return;box.innerHTML='<div class="ranch91-loading">Loading reviews…</div>';
    try{state.reviews=await jsonFetch(`${ADMIN_API_PREFIX}/reviews`,{cache:'no-store'});renderReviews();if(state.selectedReview?.review?.id)await openReview(state.selectedReview.review.id);}catch(error){box.innerHTML=lockedPanel('Reviews unavailable',error.message);}
  }
  async function openReview(id){const box=$('#ranchReviewDetail');if(!box)return;box.innerHTML='<div class="ranch91-loading">Loading review history…</div>';try{state.selectedReview=await jsonFetch(`${ADMIN_API_PREFIX}/reviews?id=${encodeURIComponent(id)}`,{cache:'no-store'});renderReviews();renderReviewDetail();}catch(error){box.innerHTML=lockedPanel('Review detail unavailable',error.message);}}
  async function moderateReview(action){
    const review=state.selectedReview?.review;if(!review)return;const labels={PUBLISH:'approve and publish this review exactly as written',REJECT:'reject this review',MARK_PRIVATE:'mark this review private',ARCHIVE:'archive this review',FEATURE:'feature this review on the homepage',UNFEATURE:'remove this review from the homepage'};
    if(!confirm(`Confirm: ${labels[action]}?`))return;let note='';if(['REJECT','MARK_PRIVATE','ARCHIVE'].includes(action)){const entered=prompt(action==='REJECT'?'Enter a moderation reason (for example: spam, offensive content, personal information, unrelated content, or other):':'Enter the required audit reason:');if(entered===null)return;note=entered;if(!note.trim())return toast('A moderation reason is required.','error');}else if(action==='PUBLISH'){const entered=prompt('Optional moderation note (leave blank for none):');if(entered===null)return;note=entered;}
    const operationId=reviewOperationId();try{await jsonFetch(`${ADMIN_API_PREFIX}/reviews`,{method:'POST',body:JSON.stringify({id:review.id,version:review.version,action,note:note.trim(),operation_id:operationId})});toast('Review moderation recorded.','success');await loadReviews();await openReview(review.id);}catch(error){toast(error.message,'error');if(error.status===409){await loadReviews();await openReview(review.id);}}
  }
  $('#refreshReviews')?.addEventListener('click',loadReviews);
  ['#reviewAdminSearch','#reviewAdminStatus','#reviewAdminRating','#reviewAdminVerified','#reviewAdminReuse','#reviewAdminOrder'].forEach(selector=>{$(selector)?.addEventListener(selector==='#reviewAdminSearch'?'input':'change',renderReviews);});
  document.addEventListener('click',event=>{const open=event.target.closest('[data-review-open]');if(open)openReview(open.dataset.reviewOpen);const action=event.target.closest('[data-review-action]');if(action&&!action.disabled)moderateReview(action.dataset.reviewAction);});

  async function loadPromotions(){
    const box=$('#promotionList');if(!box)return;box.innerHTML='<div class="ranch-loading">Loading promotions…</div>';
    try{
      const data=await jsonFetch(`${ADMIN_API_PREFIX}/promotions`,{cache:'no-store'});
      const rows=data.promotions||[];
      box.innerHTML=rows.length?rows.map(p=>`<article class="ranch-card"><div class="ranch-row"><div><h3>${esc(p.name)}</h3><p><strong>${esc(p.code_prefix||'Personal codes')}</strong> · ${p.discount_type==='FREE'?'Free class':p.discount_type==='PERCENT'?`${p.discount_value}% off`:`£${(Number(p.discount_value||0)/100).toFixed(2)} off`}</p><p>${Number(p.issued||0)} issued · ${Number(p.redeemed||0)} redeemed · £${(Number(p.discounted_pence||0)/100).toFixed(2)} discounted</p></div><button class="ranch-button secondary" data-toggle-promotion="${esc(p.id)}">${Number(p.active)?'Pause':'Activate'}</button></div></article>`).join(''):emptyPanel('No promotions created yet. Birthday and loyalty rewards will appear as they are issued.');
    }catch(error){box.innerHTML=lockedPanel('Promotions unavailable',error.message);}
  }
  async function createPromotion(){
    const type=$('#promoAdminType').value;
    const payload={action:'CREATE',name:$('#promoAdminName').value.trim(),code:$('#promoAdminCode').value.trim(),discount_type:type,discount_value:type==='FIXED'?Math.round(Number($('#promoAdminValue').value||0)*100):Number($('#promoAdminValue').value||0),starts_at:$('#promoAdminStart').value||'',ends_at:$('#promoAdminEnd').value||'',max_uses:$('#promoAdminMaxUses').value||null,uses_per_customer:$('#promoAdminPerCustomer').value||1};
    try{await jsonFetch(`${ADMIN_API_PREFIX}/promotions`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(payload)});toast('Promotion created.','success');$('#promoAdminName').value='';$('#promoAdminCode').value='';await loadPromotions();}catch(error){toast(error.message,'error');}
  }
  async function loadAdmissionRewards(){
    const list=$('#admissionRewardList'),eligibility=$('#admissionRewardEligibility');if(!list||!eligibility)return;
    list.innerHTML='<div class="ranch-loading">Loading rewards…</div>';eligibility.innerHTML='<div class="ranch-loading">Loading classes…</div>';
    try{
      const data=await jsonFetch(`${ADMIN_API_PREFIX}/admission-rewards`,{cache:'no-store'});state.admissionRewards=data;
      const program=$('#admissionRewardProgram'),member=$('#admissionRewardMember');
      if(program)program.innerHTML='<option value="">Choose a programme</option>'+data.programs.filter(p=>Number(p.active)).map(p=>`<option value="${esc(p.id)}" data-default="${Number(p.default_admissions)}">${esc(p.name)}</option>`).join('');
      if(member)member.innerHTML='<option value="">Choose a member</option>'+data.members.map(m=>`<option value="${esc(m.customer_id)}">${esc(m.name)} — ${esc(m.email)}</option>`).join('');
      list.innerHTML=data.rewards.length?data.rewards.map(r=>`<article class="ranch-card"><div class="ranch-row"><div><h3>${esc(r.customer_name)} — ${esc(r.program_name)}</h3><p>${Number(r.remaining_admissions)} / ${Number(r.original_allocation)} admissions · ${esc(r.derived_status)} · expires ${esc(r.expires_on)}</p><small>Customer-linked reward. Assignment notifications disabled.</small>${r.minimum_sessions?`<p>Minimum ${Number(r.minimum_sessions)} Friday sessions · ${r.guaranteed_through?'guaranteed through '+esc(r.guaranteed_through):'awaiting confirmed dates'}</p>`:''}</div><div class="ranch-row"><button class="ranch-button secondary" data-reward-adjust="${esc(r.id)}">Adjust</button><button class="ranch-button secondary" data-reward-guarantee="${esc(r.id)}">Session guarantee</button><button class="ranch-button secondary" data-reward-extend="${esc(r.id)}">Extend</button><button class="ranch-button secondary" data-reward-revoke="${esc(r.id)}" ${r.status==='REVOKED'?'disabled':''}>Revoke</button></div></div></article>`).join(''):emptyPanel('No admission rewards assigned.');
      eligibility.innerHTML=data.classes.length?data.classes.map(c=>`<label class="class-pass-eligibility-row"><span><strong>${esc(c.title)}</strong><small>${esc(fmt(c.starts_at))} · ${esc(c.venue)} · ${esc(c.program_name)}</small></span><input type="checkbox" data-admission-eligibility="${esc(c.id)}" data-program-id="${esc(c.program_id)}" ${Number(c.eligible)?'checked':''}></label>`).join(''):emptyPanel('No classes available.');
    }catch(error){list.innerHTML=lockedPanel('Admission rewards unavailable',error.message);eligibility.innerHTML='';}
  }
  async function admissionRewardAction(payload){return jsonFetch(`${ADMIN_API_PREFIX}/admission-rewards`,{method:'POST',body:JSON.stringify({...payload,operation_id:crypto.randomUUID()})});}
  $('#admissionRewardProgram')?.addEventListener('change',event=>{const selected=event.target.selectedOptions[0],input=$('#admissionRewardAssignForm [name="admissions"]');if(input&&selected?.dataset.default)input.value=selected.dataset.default;});
  $('#admissionRewardAssignForm')?.addEventListener('submit',async event=>{event.preventDefault();const form=event.currentTarget,fd=new FormData(form),button=form.querySelector('button');button.disabled=true;try{await admissionRewardAction({action:'ASSIGN_REWARD',customer_id:fd.get('customer_id'),program_id:fd.get('program_id'),admissions:Number(fd.get('admissions')),active_from:fd.get('active_from'),expires_on:fd.get('expires_on'),source_type:fd.get('source_type'),source_reference:fd.get('source_reference'),reason:fd.get('reason')});toast('Admission reward assigned. No email was sent.','success');form.reset();await loadAdmissionRewards();}catch(error){toast(error.message,'error');button.disabled=false;}});
  $('#refreshAdmissionRewards')?.addEventListener('click',loadAdmissionRewards);
  document.addEventListener('change',async event=>{const input=event.target.closest?.('[data-admission-eligibility]');if(!input)return;const previous=!input.checked,reason=prompt(`Required reason to mark this class ${input.checked?'eligible':'ineligible'}:`);if(!reason?.trim()){input.checked=previous;return;}input.disabled=true;try{await admissionRewardAction({action:'SET_CLASS_ELIGIBILITY',program_id:input.dataset.programId,class_id:input.dataset.admissionEligibility,eligible:input.checked,reason:reason.trim()});toast('Admission eligibility updated.','success');}catch(error){input.checked=previous;toast(error.message,'error');}finally{input.disabled=false;}});
  document.addEventListener('click',async event=>{const adjust=event.target.closest?.('[data-reward-adjust]'),extend=event.target.closest?.('[data-reward-extend]'),revoke=event.target.closest?.('[data-reward-revoke]');if(!adjust&&!extend&&!revoke)return;const rewardId=adjust?.dataset.rewardAdjust||extend?.dataset.rewardExtend||revoke?.dataset.rewardRevoke;let payload;if(adjust){const amount=Number(prompt('Whole admission adjustment (for example 1 or -1):'));if(!Number.isInteger(amount)||!amount)return;const reason=prompt('Required audit reason:');if(!reason?.trim())return;payload={action:'ADJUST_ADMISSIONS',reward_id:rewardId,amount,reason};}else if(extend){const expires_on=prompt('New expiry date (YYYY-MM-DD):');if(!expires_on)return;const reason=prompt('Required audit reason:');if(!reason?.trim())return;payload={action:'EXTEND_EXPIRY',reward_id:rewardId,expires_on,reason};}else{if(!confirm('Revoke this reward? Existing bookings and ledger history remain.'))return;const reason=prompt('Required audit reason:');if(!reason?.trim())return;payload={action:'REVOKE',reward_id:rewardId,reason};}try{await admissionRewardAction(payload);toast('Admission reward updated.','success');await loadAdmissionRewards();}catch(error){toast(error.message,'error');}});
  document.addEventListener('click',async event=>{
    const button=event.target.closest?.('[data-reward-guarantee]');if(!button)return;
    const minimum=Number(prompt('Minimum number of approved Friday sessions:'));if(!Number.isInteger(minimum)||minimum<1||minimum>100)return;
    const reason=prompt('Required audit reason:');if(!reason?.trim())return;
    try{await admissionRewardAction({action:'SET_SESSION_GUARANTEE',reward_id:button.dataset.rewardGuarantee,minimum_sessions:minimum,reason:reason.trim()});await loadAdmissionRewards();}catch(error){toast(error.message,'error');}
  });

  function waitlistCsvCell(value){
    const text=String(value??'');
    const safe=/^[\s\u0000-\u001f]*[=+@-]|^[\t\r\n]/.test(text)?"'"+text:text;
    return '"'+safe.replaceAll('"','""')+'"';
  }
  function renderWaitingListAdmin(){
    const queue=$('#eventWaitingListAdmin'),filters=$('#eventWaitingFilters');if(!queue)return;const rows=state.eventWaitingList||[],search=String(filters?.elements.search.value||'').trim().toLowerCase(),status=String(filters?.elements.status.value||''),product=String(filters?.elements.product.value||''),filtered=rows.filter(row=>(!search||`${row.customer_name} ${row.customer_email} ${row.product_name}`.toLowerCase().includes(search))&&(!status||row.status===status)&&(!product||row.product_id===product));
    queue.innerHTML=`<div class="ranch-actions"><span>${filtered.length} of ${rows.length} entries</span><button class="ranch-button secondary" type="button" data-wait-export>Export CSV</button></div>${filtered.length?filtered.map(row=>`<article class="ranch-card crm-customer-card"><div><strong>${esc(row.customer_name)}</strong><span>${esc(row.customer_email)} · ${esc(row.product_name)}</span><small>${esc(row.status)} · queue ${Number(row.queue_position||0)} · requested ${Number(row.requested_quantity)}${Number(row.accepts_fewer)?' · accepts fewer':''} · joined ${esc(fmt(row.joined_at))}</small><small>Authorised cancellation inventory: ${Number(row.authorised_inventory||0)}</small><button class="button secondary compact crm-open-profile" type="button" data-customer-email="${esc(row.customer_email)}">Open customer profile</button>${(row.audit||[]).length?`<details><summary>Audit history</summary>${row.audit.map(item=>`<p><strong>${esc(item.action)}</strong> · ${esc(fmt(item.created_at))}<br>${esc(item.reason)} · ${esc(item.actor)}</p>`).join('')}</details>`:''}</div><div class="ranch-actions">${row.status==='WAITING'?`<button class="ranch-button secondary compact" data-wait-inventory="${esc(row.product_id)}">Record cancellation inventory</button><button class="ranch-button compact" data-wait-offer="${esc(row.id)}" data-wait-quantity="${Number(row.requested_quantity)}">Approve 24-hour offer</button>`:''}${row.offer_status==='APPROVED'?`<button class="ranch-button compact" data-wait-dispatch="${esc(row.id)}">Dispatch approved offer</button>`:''}</div></article>`).join(''):emptyPanel('No waiting-list entries match these filters.')}`;
  }
  function renderComplimentaryCampaign(){
    const campaignBox=$('#complimentaryCampaignAdmin'),campaign=state.complimentaryCampaign;if(!campaignBox||!campaign)return;const summary=campaign.summary||{},prepared=Boolean(campaign.campaign?.email_status&&campaign.campaign.email_status!=='NOT_PREPARED'),query=String($('#complimentaryCampaignSearch')?.value||'').trim().toLowerCase(),entitlements=(campaign.entitlements||[]).filter(item=>!query||`${item.recipient_name} ${item.recipient_email} ${item.source_booking_reference||''} ${item.status}`.toLowerCase().includes(query));
    campaignBox.innerHTML=`<div class="special-event-day-grid"><article><strong>Registered attendees</strong><b>${Number(summary.registered_attendees||0)}</b></article><article><strong>Eligible admissions</strong><b>${Number(summary.eligible_admissions||0)}</b></article><article><strong>Recipient emails</strong><b>${Number(summary.unique_recipient_emails||0)}</b></article><article><strong>Potential value</strong><b>${moneyPence(summary.potential_value_pence||0)}</b></article></div><p><strong>Email status:</strong> ${esc(campaign.campaign?.email_status||'NOT PREPARED')} · sending is ${campaign.send_enabled?'enabled':'disabled'}.</p><p>Group bookings: ${(summary.group_bookings||[]).map(esc).join(', ')||'none'} · Missing customer details: ${Number(summary.missing_customer_details||0)} · Exclusions: ${Number(summary.exclusions||0)}</p>${prepared?`<div class="ranch-stack">${entitlements.map(item=>`<article class="ranch-list-row"><div><strong>${esc(item.recipient_name)}</strong><small>${esc(item.recipient_email)} · ${esc(item.status)} · issued ${esc(item.created_at||'—')} · expires ${esc(item.expires_at||'—')} · source ${esc(item.source_booking_reference||'not available')}${item.redemption_booking_reference?` · redeemed ${esc(item.redemption_booking_reference)}`:''}</small></div>${['ISSUED','EMAILED'].includes(item.status)?`<button class="button secondary compact" type="button" data-campaign-revoke="${esc(item.id)}">Revoke</button>`:''}</article>`).join('')||emptyPanel('No prepared recipients match this search.')}</div><details><summary>Individual email preview</summary><iframe title="Individual complimentary email preview" sandbox srcdoc="${esc(campaign.individual_preview_html||'')}"></iframe></details><details><summary>Group email preview</summary><iframe title="Group complimentary email preview" sandbox srcdoc="${esc(campaign.group_preview_html||'')}"></iframe></details><button class="ranch-button secondary" type="button" data-campaign-export>Export recipient CSV</button>`:`<button class="ranch-button" type="button" data-campaign-prepare>Prepare codes and private previews — do not send</button>`}`;
    if(prepared){
      campaignBox.insertAdjacentHTML('beforeend',`<h4>Recipient review and delivery</h4><div class="ranch-stack">${(campaign.recipients||[]).map(row=>`<details><summary>${esc(row.name)} · ${esc(row.email)} · ${Number(row.codes?.length||0)} admission(s)</summary><iframe title="Private recipient email preview" sandbox srcdoc="${esc(row.preview_html||'')}"></iframe></details>`).join('')}</div><p>Provider acceptance is not confirmed delivery. Uncertain attempts require review before retry.</p><div class="ranch-stack">${(campaign.delivery||[]).map(row=>`<p>${esc(row.recipient_email)} · ${esc(row.state)}${row.accepted_at?' · '+esc(row.accepted_at):''}</p>`).join('')}</div>${campaign.send_enabled&&['PREVIEW_ONLY','SENDING','APPROVED'].includes(campaign.campaign.email_status)?'<button class="ranch-button" type="button" data-campaign-dispatch>Approve reviewed recipients and send</button>':'<p>Campaign sending is unavailable or disabled.</p>'}`);
    }
  }
  async function loadWaitingListsAndCampaign(){
    const queue=$('#eventWaitingListAdmin'),campaignBox=$('#complimentaryCampaignAdmin');if(!queue||!campaignBox)return;
    try{
      const [waiting,campaign]=await Promise.all([
        jsonFetch(`${ADMIN_API_PREFIX}/event-waiting-list?event_id=special-event-johnny-rossato-2027`,{cache:'no-store'}),
        jsonFetch(`${ADMIN_API_PREFIX}/complimentary-admission-campaign`,{cache:'no-store'})
      ]);
      const auditsByEntry=new Map();for(const item of waiting.audit||[]){if(!item.entry_id)continue;const list=auditsByEntry.get(item.entry_id)||[];list.push(item);auditsByEntry.set(item.entry_id,list);}state.eventWaitingList=(waiting.entries||[]).map(row=>({...row,audit:auditsByEntry.get(row.id)||[]}));state.complimentaryCampaign=campaign;
      const productSelect=$('#eventWaitingFilters [name="product"]'),selected=productSelect?.value||'';if(productSelect){const options=[...new Map(state.eventWaitingList.map(row=>[row.product_id,row.product_name])).entries()];productSelect.innerHTML='<option value="">All ticket categories</option>'+options.map(([id,name])=>`<option value="${esc(id)}">${esc(name)}</option>`).join('');productSelect.value=selected;}
      renderWaitingListAdmin();renderComplimentaryCampaign();
    }catch(error){queue.innerHTML=lockedPanel('Waiting lists unavailable',error.message);campaignBox.innerHTML=lockedPanel('Complimentary campaign unavailable',error.message);}
  }
  $('#refreshWaitingLists')?.addEventListener('click',loadWaitingListsAndCampaign);
  $('#eventWaitingFilters')?.addEventListener('input',renderWaitingListAdmin);
  $('#complimentaryCampaignSearch')?.addEventListener('input',renderComplimentaryCampaign);
  document.addEventListener('click',async event=>{
    const inventory=event.target.closest?.('[data-wait-inventory]'),offer=event.target.closest?.('[data-wait-offer]'),dispatch=event.target.closest?.('[data-wait-dispatch]'),prepare=event.target.closest?.('[data-campaign-prepare]'),revoke=event.target.closest?.('[data-campaign-revoke]'),waitExport=event.target.closest?.('[data-wait-export]'),campaignExport=event.target.closest?.('[data-campaign-export]');
    const campaignDispatch=event.target.closest?.('[data-campaign-dispatch]');
    if(campaignDispatch){
      const campaign=state.complimentaryCampaign;
      if(!campaign?.send_enabled)return;
      const confirmation=prompt('Type APPROVE AND SEND 11 DECEMBER COMPLIMENTARY CAMPAIGN to send the reviewed recipient emails.');
      if(confirmation!=='APPROVE AND SEND 11 DECEMBER COMPLIMENTARY CAMPAIGN')return;
      campaignDispatch.disabled=true;
      try{await jsonFetch(`${ADMIN_API_PREFIX}/complimentary-admission-campaign`,{method:'POST',body:JSON.stringify({action:'DISPATCH',confirmation,entitlement_count:(campaign.recipients||[]).reduce((n,row)=>n+(row.codes||[]).length,0),recipient_count:(campaign.recipients||[]).length})});await loadWaitingListsAndCampaign();}catch(error){toast(error.message,'error');campaignDispatch.disabled=false;}
      return;
    }
    if(waitExport){const rows=state.eventWaitingList||[],csv=['Name,Email,Product,Quantity,Accepts fewer,Status,Queue position,Joined',...rows.map(row=>[row.customer_name,row.customer_email,row.product_name,row.requested_quantity,row.accepts_fewer?'Yes':'No',row.status,row.queue_position,row.joined_at].map(waitlistCsvCell).join(','))].join('\n');downloadText('event-waiting-list.csv',csv,'text/csv');return;}
    if(campaignExport){const rows=state.complimentaryCampaign?.recipients||[],csv=['Name,Email,Admission count,Status',...rows.map(row=>[row.name,row.email,row.codes?.length||0,'PREVIEW_ONLY'].map(waitlistCsvCell).join(','))].join('\n');downloadText('complimentary-admission-preview.csv',csv,'text/csv');return;}
    if(!inventory&&!offer&&!dispatch&&!prepare&&!revoke)return;
    try{
      if(inventory){const quantity=Number(prompt('Confirmed cancellation places to authorise (not unused capacity):'));if(!Number.isInteger(quantity)||quantity<1)return;const reason=prompt('Required audit reason and cancellation reference:');if(!reason?.trim())return;await jsonFetch(`${ADMIN_API_PREFIX}/event-waiting-list`,{method:'POST',body:JSON.stringify({action:'AUTHORISE_INVENTORY',product_id:inventory.dataset.waitInventory,quantity,reason:reason.trim()})});toast('Cancellation inventory authorised.','success');}
      if(offer){const quantity=Number(prompt('Offer quantity:',offer.dataset.waitQuantity));if(!Number.isInteger(quantity)||quantity<1)return;const reason=prompt('Required approval reason:');if(!reason?.trim())return;const result=await jsonFetch(`${ADMIN_API_PREFIX}/event-waiting-list`,{method:'POST',body:JSON.stringify({action:'OFFER',entry_id:offer.dataset.waitOffer,quantity,reason:reason.trim()})});toast(`24-hour offer reserved. Private token created; dispatch remains an explicit next action.`, 'success');if(result.offer?.private_token)console.info('WAITLIST_OFFER_PREPARED',result.offer.id);}
      if(dispatch){if(!confirm('Send this private 24-hour booking invitation now?'))return;const reason=prompt('Required dispatch reason:');if(!reason?.trim())return;await jsonFetch(`${ADMIN_API_PREFIX}/event-waiting-list`,{method:'POST',body:JSON.stringify({action:'DISPATCH',entry_id:dispatch.dataset.waitDispatch,reason:reason.trim()})});toast('Private waiting-list offer sent.','success');}
      if(prepare){if(!confirm('Prepare the 11 December complimentary codes and private previews? This will not send customer email.'))return;await jsonFetch(`${ADMIN_API_PREFIX}/complimentary-admission-campaign`,{method:'POST',body:JSON.stringify({action:'PREPARE',confirmation:'PREPARE 11 DECEMBER COMPLIMENTARY CAMPAIGN — DO NOT SEND'})});toast('Campaign prepared in preview-only mode. No customer email was sent.','success');}
      if(revoke){if(!confirm('Revoke this unused complimentary admission? This cannot affect a redeemed booking.'))return;const reason=prompt('Required revocation reason:');if(!reason?.trim())return;await jsonFetch(`${ADMIN_API_PREFIX}/complimentary-admission-campaign`,{method:'POST',body:JSON.stringify({action:'REVOKE',entitlement_id:revoke.dataset.campaignRevoke,reason:reason.trim()})});toast('Complimentary admission revoked. No email was sent.','success');}
      await loadWaitingListsAndCampaign();
    }catch(error){toast(error.message,'error');}
  });
  async function loadCustomers(){
    if(!state.bootstrap)await loadBootstrap(false,{silent:true}).catch(()=>null);
    const box=$('#ranchCustomers');if(!box)return;
    if(!hasVerifiedAccessSession()){box.innerHTML=lockedPanel('Customer CRM is locked','Verify your Cloudflare Access session before viewing customer profiles.');return;}
    box.innerHTML='<div class="ranch91-loading">Loading customers…</div>';
    try{
      state.customers=await jsonFetch(`${ADMIN_API_PREFIX}/customers`,{cache:'no-store'});
      const q=($('#customerAdminSearch')?.value||'').trim().toLowerCase(),filter=$('#customerAdminFilter')?.value||'all',sort=$('#customerAdminSort')?.value||'recent-attendance';
      const rows=(state.customers.customers||[]).filter(c=>(!q||`${c.customer_name||''} ${c.customer_email||''} ${c.customer_phone||''}`.toLowerCase().includes(q))&&(filter==='all'||(filter==='members'&&Number(c.is_member))||(filter==='no-account'&&!Number(c.is_member))||(filter==='attended'&&Number(c.attended_classes)>0)||(filter==='never-attended'&&Number(c.attended_classes)===0))).sort((a,b)=>sort==='alphabetical'?String(a.customer_name||'').localeCompare(String(b.customer_name||'')):sort==='bookings'?Number(b.total_bookings)-Number(a.total_bookings):sort==='attendance'?Number(b.attended_classes)-Number(a.attended_classes):sort==='activity'?Number(b.upcoming_bookings)-Number(a.upcoming_bookings):String(b.last_attendance||'').localeCompare(String(a.last_attendance||'')));
      box.innerHTML=rows.length?rows.map(c=>`<article class="hq-customer-card crm-customer-card" data-customer-email="${esc(c.customer_email)}" tabindex="0"><div><div class="crm-card-heading"><h3>${esc(c.customer_name||'Name not supplied')}</h3>${customerHealthBadge(c.health_status)}</div><p>${esc(c.customer_email)}</p><p>${esc(c.customer_phone||'Phone not supplied')}</p><p><strong>${memberAccessLabel(c)}</strong>${Number(c.has_active_class_pass)?' · Active Class Pass':''}</p><button type="button" class="button compact crm-open-profile" data-customer-email="${esc(c.customer_email)}">Open profile</button></div><dl><div><dt>Total bookings</dt><dd>${esc(c.total_bookings)}</dd></div><div><dt>Attended</dt><dd>${esc(c.attended_classes)}</dd></div><div><dt>Upcoming</dt><dd>${esc(c.upcoming_bookings)}</dd></div><div><dt>Loyalty</dt><dd>${esc(c.loyalty_balance)} total</dd></div><div><dt>Last attended</dt><dd>${esc(c.last_attendance?fmt(c.last_attendance):'Never')}</dd></div></dl></article>`).join(''):emptyPanel('No customers found.');
    }catch(error){box.innerHTML=lockedPanel('Customer CRM unavailable',error.message);}
  }
  function memberAccessLabel(c){return c.member_access_state==='REVOKED'?'Revoked Login':Number(c.is_member)?'Active Member':c.member_account_id?'Pending verification':'No Account';}
  function renderCrmProfile(data){
    const c=data.customer||{},p=data.profile||{},tags=data.tags||[],notes=data.notes||[],bookings=data.bookings||[],timeline=data.timeline||[],attendance=data.attendance||[],loyaltyHistory=data.loyalty_history||[];
    const sortedBookings=bookingSortRows(bookings,state.crmBookingSort||'newest');
    const attended=Number(c.attended_classes||0), total=Number(c.total_bookings||0), attendanceRate=total?Math.round(attended/total*100):0;
    const upcoming=bookings.filter(b=>['PAID','PENDING'].includes(b.status)&&b.starts_at&&b.starts_in_future===true);
    return `<div class="crm-profile" data-customer-key="${esc(c.customer_email)}">
      <header class="crm-profile-header"><div><p class="kicker red">Customer profile</p><h2>${esc(c.customer_name||'Customer')}</h2><p>${esc(c.customer_email)}${c.customer_phone?` · ${esc(c.customer_phone)}`:''}</p></div>${customerHealthBadge(c.health_status)}</header>
      <div class="crm-metrics"><article><span>Lifetime spend</span><strong>${money(c.lifetime_spend_pence)}</strong></article><article><span>Classes attended</span><strong>${attended}</strong></article><article><span>Attendance rate</span><strong>${attendanceRate}%</strong></article><article><span>Upcoming</span><strong>${upcoming.length}</strong></article><article><span>Loyalty balance</span><strong>${esc(c.loyalty_balance||0)} stamp${Number(c.loyalty_balance||0)===1?'':'s'}</strong></article><article><span>Customer since</span><strong>${esc(fmt(c.customer_since))}</strong></article></div>
      <nav class="crm-tabs" aria-label="Customer profile sections"><button class="active" data-crm-tab="overview">Overview</button><button data-crm-tab="activity">Activity</button><button data-crm-tab="bookings">Bookings</button><button data-crm-tab="loyalty">Attendance &amp; loyalty</button><button data-crm-tab="notes">Notes</button><button data-crm-tab="private">Private details</button></nav>
      <section class="crm-tab-panel active" data-crm-panel="overview">
        <article class="crm-box"><h3>Website login</h3><p>${memberAccessLabel(c)}</p><p>Customer identity and business history are retained when login access changes.</p>${c.member_account_id?`<button type="button" class="button secondary" data-member-access="${c.member_access_state==='REVOKED'?'RESTORE':'REVOKE'}">${c.member_access_state==='REVOKED'?'Restore login':'Revoke login'}</button>`:''}</article>
        <div class="crm-two-col"><article class="crm-box"><h3>Contact & consent</h3><p><strong>Email:</strong> ${esc(c.customer_email)}</p><p><strong>Phone:</strong> ${esc(c.customer_phone||'Not supplied')}</p><p><strong>Marketing:</strong> ${Number(c.marketing_consent)?'Opted in':'Not opted in'}</p><p><strong>Birthday:</strong> ${esc(p.birthday||'Not supplied')}</p></article>
        <article class="crm-box"><h3>Customer tags</h3><div class="crm-tag-list">${CRM_TAGS.map(t=>`<label><input type="checkbox" value="${esc(t)}" data-crm-tag ${tags.includes(t)?'checked':''}> ${esc(t)}</label>`).join('')}</div></article></div>
        <article class="crm-box"><h3>Instructor summary</h3><textarea id="crmInstructorSummary" rows="4" placeholder="Helpful non-sensitive notes for instructors…">${esc(p.instructor_notes_summary||'')}</textarea></article>
        <div class="crm-actions"><button class="button" type="button" id="saveCrmOverview">Save profile</button><button class="button secondary" type="button" data-crm-email>Compose email</button></div>
      </section>
      <section class="crm-tab-panel" data-crm-panel="activity"><div class="crm-timeline">${timeline.length?timeline.map(t=>`<article><span>${esc(t.type)}</span><div><strong>${esc(t.title)}</strong><p>${esc(t.detail||'')}</p><small>${esc(fmt(t.created_at))}</small></div></article>`).join(''):emptyPanel('No activity yet.')}</div></section>
      <section class="crm-tab-panel" data-crm-panel="bookings"><div class="booking-admin-tools"><label>Sort by<select id="crmBookingSort">${bookingSortOptions(state.crmBookingSort||'newest')}</select></label></div><div class="crm-booking-list">${sortedBookings.length?sortedBookings.map(b=>{const historical=b.is_past===true,eligible=historical&&['PAID','PENDING'].includes(b.status),unlinked=!b.customer_id,approved=unlinked&&b.historical_reconciliation_approved===true;return `<article><div><strong>${esc(b.class_title||'Class')}</strong><p>${esc(fmt(b.starts_at))} · ${esc(b.venue||'')}</p><small>Booked ${esc(fmt(b.created_at))} · ${Number(b.quantity||1)} attendee${Number(b.quantity||1)===1?'':'s'} · ${esc(ticketLabel(b))}</small><small>Booking ${esc(b.reference)} · Snapshot: ${esc(b.customer_name||c.customer_name||'Customer')} · ${esc(b.customer_email||c.customer_email||'')}</small>${b.attended?`<small>Attendance date: ${esc(fmt(b.checked_in_at||b.starts_at))}</small>`:''}<small>Loyalty: ${Number(b.loyalty_transaction_count||0)?`${Number(b.loyalty_transaction_count)} transaction(s) · ${esc(b.loyalty_sources||'recorded source')}`:'No booking-linked loyalty transaction'}</small>${approved?`<small>Proposed identity: ${esc(c.customer_name||'Customer')} · ${esc(c.customer_email||'')} · ${esc(c.customer_id||'')}</small>`:unlinked?'<small>Historical identity not linked; no approved deterministic reconciliation.</small>':'<small>Stable customer identity linked</small>'}</div><div><b>${esc(b.status)}</b><span>${money(b.amount_pence)}</span>${approved?`<button type="button" class="button secondary compact" data-reconcile-booking="${esc(b.id)}" data-proposed-customer="${esc(c.customer_id||'')}">Review identity link</button>`:''}${b.attended?`<em>Attended</em><button type="button" class="button secondary compact" data-undo-retrospective-attendance="${esc(b.id)}">Undo attendance</button>`:eligible?`<button type="button" class="button compact" data-retrospective-attendance="${esc(b.id)}">Mark attended</button>`:''}</div></article>`;}).join(''):emptyPanel('No bookings found.')}</div></section>
      <section class="crm-tab-panel" data-crm-panel="loyalty">
        <div class="crm-two-col"><article class="crm-box"><h3>Historical attendance</h3><div class="crm-attendance-history">${attendance.length?attendance.map(a=>`<article><strong>${esc(a.class_title||'Class')}</strong><p>${esc(fmt(a.checked_in_at||a.starts_at))} · ${esc(a.venue||'')}</p><small>Recorded in HQ ${esc(fmt(a.recorded_at||a.checked_in_at))}</small></article>`).join(''):emptyPanel('No attendance recorded yet.')}</div></article>
        <article class="crm-box"><h3>Manual Stamp Me migration</h3><p>Use this only where no website booking represents the earned stamps. Every entry is permanent and audited.</p><form id="crmLoyaltyTransactionForm"><label>Stamp adjustment<input name="amount" type="number" min="-100" max="100" step="1" required placeholder="e.g. 3 or -1"></label><label>Reason<textarea name="reason" rows="3" required placeholder="Migrated from Stamp Me"></textarea></label><button class="button" type="submit">Record immutable adjustment</button></form>${Number(p.loyalty_adjustment||0)!==0?`<p class="crm-legacy-adjustment"><strong>Legacy profile adjustment:</strong> ${Number(p.loyalty_adjustment)>0?'+':''}${esc(p.loyalty_adjustment)}. This existing read-only value is already included in the displayed balance; do not enter it again as a Stamp Me migration.</p>`:''}</article></div>
        <article class="crm-box"><h3>Loyalty history</h3><div class="crm-loyalty-history">${loyaltyHistory.length?loyaltyHistory.map(l=>`<article><strong>${Number(l.amount)>0?'+':''}${esc(l.amount)} stamp${Math.abs(Number(l.amount))===1?'':'s'}</strong><p>${esc(l.reason||'Loyalty transaction')}</p><small>${esc(String(l.source_type||'').replaceAll('_',' '))} · ${esc(fmt(l.created_at))}</small></article>`).join(''):emptyPanel('No loyalty history yet.')}</div></article>
      </section>
      <section class="crm-tab-panel" data-crm-panel="notes"><div class="crm-note-compose"><textarea id="crmNewNote" rows="3" placeholder="Add a private instructor note…"></textarea><button class="button" id="addCrmNote" type="button">Add note</button></div><div class="crm-notes">${notes.length?notes.map(n=>`<article><p>${esc(n.note_text)}</p><small>${esc(n.created_by||'HQ')} · ${esc(fmt(n.created_at))}</small><button type="button" class="crm-delete-note" data-note-id="${esc(n.id)}">Delete</button></article>`).join(''):emptyPanel('No private notes yet.')}</div></section>
      <section class="crm-tab-panel" data-crm-panel="private"><div class="crm-two-col"><article class="crm-box"><h3>Emergency contact</h3><label>Name<input id="crmEmergencyName" value="${esc(p.emergency_contact_name||'')}"></label><label>Phone<input id="crmEmergencyPhone" value="${esc(p.emergency_contact_phone||'')}"></label><label>Relationship<input id="crmEmergencyRelationship" value="${esc(p.emergency_contact_relationship||'')}"></label></article><article class="crm-box"><h3>Optional private information</h3><label>Birthday<input id="crmBirthday" type="date" value="${esc(p.birthday||'')}"></label><label>Medical or accessibility notes<textarea id="crmMedicalNotes" rows="5" placeholder="Only record information the customer has chosen to share and that instructors genuinely need.">${esc(p.medical_notes||'')}</textarea></label></article></div><div class="crm-privacy-note">Private details are available only inside Cloudflare-protected HQ. Record only what is necessary and keep it accurate.</div><button class="button" type="button" id="saveCrmPrivate">Save private details</button></section>
    </div>`;
  }
  async function changeMemberAccess(button){
    const c=state.customerProfile?.customer;if(!c?.member_account_id)return;
    const action=button.dataset.memberAccess;
    const reason=prompt(`Reason to ${action==='REVOKE'?'revoke':'restore'} login for ${c.customer_name}:`);
    if(!reason?.trim())return;
    if(!confirm(`${action==='REVOKE'?'Revoke':'Restore'} website login for ${c.customer_name} (${c.customer_email})?\nCustomer history, bookings, loyalty, passes and orders are preserved.\nAll existing sessions and authentication tokens will be invalidated. Restoration requires a fresh password login.`))return;
    button.disabled=true;
    try{await jsonFetch(`${ADMIN_API_PREFIX}/member-access`,{method:'POST',body:JSON.stringify({action,customer_id:c.customer_id,member_account_id:c.member_account_id,reason:reason.trim(),confirmed:true,operation_id:crypto.randomUUID()})});await openCustomerCrm(c.customer_email);loadCustomers();}
    catch(error){toast(`${error.message} Refresh the profile to establish the result before retrying.`,'error');button.disabled=false;}
  }
  function wireCrmBookingSort(box,data){$('#crmBookingSort')?.addEventListener('change',event=>{state.crmBookingSort=event.currentTarget.value;box.innerHTML=renderCrmProfile(data);wireCrmBookingSort(box,data);box.querySelector('[data-crm-tab="bookings"]')?.click();});}
  async function openCustomerCrm(email){const dialog=$('#customerCrmDialog'),box=$('#customerCrmProfile');if(!dialog||!box)return;box.innerHTML='<div class="ranch91-loading">Loading customer profile…</div>';document.documentElement.classList.add('crm-dialog-open');document.body.classList.add('crm-dialog-open');dialog.showModal();try{const data=await jsonFetch(`${ADMIN_API_PREFIX}/customers?email=${encodeURIComponent(email)}`,{cache:'no-store'});state.customerProfile=data;state.crmBookingSort='newest';box.innerHTML=renderCrmProfile(data);wireCrmBookingSort(box,data);}catch(error){box.innerHTML=lockedPanel('Customer profile unavailable',error.message);}}
  async function saveCrmProfile(privateOnly=false){const key=$('.crm-profile')?.dataset.customerKey;if(!key)return;const p=state.customerProfile?.profile||{};const payload={action:'SAVE_PROFILE',customer_key:key,birthday:$('#crmBirthday')?.value||p.birthday||'',emergency_contact_name:$('#crmEmergencyName')?.value||p.emergency_contact_name||'',emergency_contact_phone:$('#crmEmergencyPhone')?.value||p.emergency_contact_phone||'',emergency_contact_relationship:$('#crmEmergencyRelationship')?.value||p.emergency_contact_relationship||'',medical_notes:$('#crmMedicalNotes')?.value||p.medical_notes||'',instructor_notes_summary:$('#crmInstructorSummary')?.value||p.instructor_notes_summary||'',tags:$$('[data-crm-tag]:checked').map(n=>n.value)};try{await jsonFetch(`${ADMIN_API_PREFIX}/customers`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(payload)});toast('Customer profile saved.','success');await openCustomerCrm(key);loadCustomers();}catch(error){toast(error.message,'error');}}
  async function markRetrospectiveAttendance(bookingId){const key=$('.crm-profile')?.dataset.customerKey;if(!key)return;try{const result=await jsonFetch(`${ADMIN_API_PREFIX}/customers`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action:'RETROSPECTIVE_ATTENDANCE',customer_key:key,booking_id:bookingId})});const message=result.already_attended?'Attendance was already recorded.':result.loyalty?.reconciled_to==='NOT_QUALIFYING_BOOKING'?'Attendance recorded. This pending or unpaid booking did not earn a loyalty stamp.':result.loyalty?.reconciled_to==='EXISTING_BOOKING_CREDIT'?'Attendance recorded. The existing booking loyalty credit was retained.':'Historical attendance recorded.';toast(message,'success');await openCustomerCrm(key);loadCustomers();}catch(error){toast(error.message,'error');}}
  async function undoRetrospectiveAttendance(bookingId){const key=$('.crm-profile')?.dataset.customerKey;if(!key)return;const reason=window.prompt('Why is this attendance being corrected or removed?');if(reason===null)return;if(!reason.trim())return toast('An audit reason is required.','error');try{await jsonFetch(`${ADMIN_API_PREFIX}/customers`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action:'UNDO_RETROSPECTIVE_ATTENDANCE',customer_key:key,booking_id:bookingId,reason:reason.trim()})});toast('Attendance correction recorded.','success');await openCustomerCrm(key);loadCustomers();}catch(error){toast(error.message,'error');}}
  async function addManualLoyaltyTransaction(form){const key=$('.crm-profile')?.dataset.customerKey;if(!key)return;const fd=new FormData(form),amount=Number(fd.get('amount')),reason=String(fd.get('reason')||'').trim();if(!Number.isInteger(amount)||amount===0)return toast('Enter a non-zero whole-number stamp adjustment.','error');if(!reason)return toast('A reason is required.','error');const button=form.querySelector('[type="submit"]');if(button)button.disabled=true;try{await jsonFetch(`${ADMIN_API_PREFIX}/customers`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action:'ADD_LOYALTY_TRANSACTION',customer_key:key,amount,reason})});toast('Immutable loyalty adjustment recorded.','success');await openCustomerCrm(key);loadCustomers();}catch(error){toast(error.message,'error');if(button)button.disabled=false;}}
  async function reconcileHistoricalBooking(button){
    const bookingId=button.dataset.reconcileBooking,proposedCustomerId=button.dataset.proposedCustomer,profile=state.customerProfile;
    const booking=(profile?.bookings||[]).find(row=>row.id===bookingId),customer=profile?.customer||{};
    if(!booking||!proposedCustomerId)return toast('The reconciliation details are incomplete. Refresh the customer profile.','error');
    const reason=window.prompt('Audit reason for linking this historical booking to the proposed customer:','Reviewed deterministic normalized-email match');
    if(reason===null)return;if(!reason.trim())return toast('An audit reason is required.','error');
    const summary=`Link booking ${booking.reference||booking.id}\n${booking.class_title||'Class'} · ${fmt(booking.starts_at)}\nSnapshot: ${booking.customer_name||customer.customer_name||'Customer'} · ${booking.customer_email||customer.customer_email||''}\nProposed customer: ${customer.customer_name||'Customer'} · ${customer.customer_email||''}\nAttendance: ${booking.attended?'Recorded':'Not recorded'}\nLoyalty: ${Number(booking.loyalty_transaction_count||0)} booking-linked transaction(s)\n\nOnly customer_id will change. Continue?`;
    if(!window.confirm(summary))return;
    const operationId=button.dataset.reconcileOperationId||(button.dataset.reconcileOperationId=crypto.randomUUID());button.disabled=true;
    try{const result=await jsonFetch(`${ADMIN_API_PREFIX}/customers`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action:'HISTORICAL_BOOKING_LINK',booking_id:bookingId,proposed_customer_id:proposedCustomerId,operation_id:operationId,reason:reason.trim()})});delete button.dataset.reconcileOperationId;toast(result.idempotent?'Historical booking was already linked by this operation.':'Historical booking identity linked with immutable audit.','success');await openCustomerCrm(customer.customer_email);loadCustomers();}
    catch(error){toast(error.message,'error');button.disabled=false;}
  }
  async function addCrmNote(){const key=$('.crm-profile')?.dataset.customerKey,note=$('#crmNewNote')?.value.trim();if(!note)return toast('Write a note first.','error');try{await jsonFetch(`${ADMIN_API_PREFIX}/customers`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action:'ADD_NOTE',customer_key:key,note_text:note})});toast('Note added.','success');await openCustomerCrm(key);}catch(error){toast(error.message,'error');}}
  // Operations safe summary
  function renderOperationsFromBootstrap(){
    const b=state.bootstrap;if(!b)return;
    const set=(id,val)=>{const n=$(`#${id}`);if(n)n.textContent=val;};
    set('opsTodayClasses',b.summary.upcoming_classes);
    set('opsTodayGuests',b.summary.places_booked);
    set('opsPaidRevenue',money(b.summary.paid_revenue));
    set('opsPendingPayments',b.summary.pending_payments);
    set('opsWaitingGuests',b.summary.waiting_guests);
    set('opsRefundReview',b.summary.refund_review);
    const q=$('#operationsQueue');
    if(q)q.innerHTML=hasVerifiedAccessSession()
      ?emptyPanel('Open Bookings to review individual actions.')
      :lockedPanel('Detailed action queue is locked','Verify your Cloudflare Access session before customer-specific actions are shown.');
    const a=$('#operationsActivity');
    if(a)a.innerHTML=b.activity.length?b.activity.map(row=>`<article class="operations-activity-row"><strong>${esc(String(row.action).replaceAll('_',' '))}</strong><span>${esc(row.target_type)} · ${fmt(row.created_at)}</span></article>`).join(''):emptyPanel('No recent activity.');
    const c=$('#operationsClasses');
    if(c)c.innerHTML=b.classes.length?b.classes.map(row=>`<article class="operations-class-row"><div><strong>${esc(row.title)}</strong><span>${fmt(row.starts_at)} · ${esc(row.venue)}</span></div><div><b>${Number(row.sold||0)} / ${Number(row.capacity||0)}</b></div></article>`).join(''):(b.configured.database?emptyPanel('No upcoming classes.'):setupPanel('Class register unavailable','Connect D1 using the BOOKINGS_DB binding.'));
  }
  async function loadOperations(){renderOperationsFromBootstrap();loadBootstrap(false,{silent:true}).catch(()=>{});}

  // Private events
  async function loadPrivateEvents(){
    if(!state.bootstrap){
      await loadBootstrap(false,{silent:true}).catch(()=>null);
    }
    const box=$('#ranchPrivateEvents');if(!box)return;
    if(!hasVerifiedAccessSession()){
      box.innerHTML=lockedPanel('Private-event inquiries are locked','Verify your Cloudflare Access session before viewing customer names, contact details and event addresses.');
      return;
    }
    box.innerHTML='<div class="ranch91-loading">Loading private events…</div>';
    try{
      const data=await jsonFetch(`${ADMIN_API_PREFIX}/private-events`,{cache:'no-store'});
      state.privateEvents=data.items||[];
      box.innerHTML=state.privateEvents.length?state.privateEvents.map(i=>`<button type="button" class="private-admin-card private-admin-open" data-private-event-id="${esc(i.id)}" aria-label="Open ${esc(i.reference)}"><header><div><span class="private-status">${esc(String(i.status).replaceAll('_',' '))}</span><h3>${esc(i.event_type)} · ${esc(i.reference)}</h3></div><strong>${esc(i.customer_name)}</strong></header><p>${esc(i.preferred_date)} · ${esc(i.venue_postcode)}</p><span class="private-open-hint">Open inquiry →</span></button>`).join(''):emptyPanel('No private-event inquiries yet.');
    }catch(error){box.innerHTML=lockedPanel('Private events unavailable',error.message);}
  }


  function privateStatusLabel(value){return String(value||'NEW_INQUIRY').replaceAll('_',' ');}
  function privateMoneyInput(pence){return ((Number(pence||0))/100).toFixed(2);}
  function privatePence(value){const n=Number.parseFloat(String(value||'0').replace(/[^0-9.-]/g,''));return Number.isFinite(n)?Math.max(0,Math.round(n*100)):0;}
  function privateField(label,value){return `<div class="private-detail-field"><span>${esc(label)}</span><strong>${esc(value||'—')}</strong></div>`;}
  function openPrivateEvent(id){
    const item=state.privateEvents.find(row=>String(row.id)===String(id));
    const dialog=$('#privateEventDialog'),box=$('#privateEventDetail');
    if(!item||!dialog||!box)return;
    const phone=item.customer_phone?`<a href="tel:${esc(item.customer_phone)}">${esc(item.customer_phone)}</a>`:'—';
    const email=item.customer_email?`<a href="mailto:${esc(item.customer_email)}">${esc(item.customer_email)}</a>`:'—';
    box.innerHTML=`<section class="private-detail" data-private-id="${esc(item.id)}">
      <div class="private-detail-head"><div><p class="kicker red">Private event inquiry</p><h2>${esc(item.event_type)} · ${esc(item.reference)}</h2><p>${esc(item.customer_name)} · ${email} · ${phone}</p></div><span class="private-status large">${esc(privateStatusLabel(item.status))}</span></div>
      <div class="private-detail-grid">
        ${privateField('Preferred date',item.preferred_date)}${privateField('Alternative date',item.alternative_date)}${privateField('Time',[item.start_time,item.end_time].filter(Boolean).join(' – '))}${privateField('Guests',item.guest_count)}
        ${privateField('Venue',item.venue_name)}${privateField('Postcode',item.venue_postcode)}${privateField('Experience',item.experience_level)}${privateField('Session length',item.session_length)}
      </div>
      <div class="private-detail-block"><span>Venue address</span><p>${esc(item.venue_address||'—')}</p></div>
      <div class="private-detail-block"><span>Requested format</span><p>${esc(item.format_requested||'—')}</p></div>
      <div class="private-detail-block"><span>Music requests</span><p>${esc(item.music_requests||'—')}</p></div>
      <div class="private-detail-block"><span>Accessibility / additional notes</span><p>${esc([item.accessibility_notes,item.additional_notes].filter(Boolean).join('\n\n')||'—')}</p></div>

      ${item.quote_id?`<section class="private-payment-summary"><h3>Payment status</h3><div class="private-detail-grid">${privateField('Quote total',money(item.total_pence||0))}${privateField('Paid',money(item.paid_pence||0))}${privateField('Remaining',money(Math.max(0,Number(item.total_pence||0)-Number(item.paid_pence||0))))}${privateField('Latest payment',item.latest_payment_status?`${privateStatusLabel(item.latest_payment_kind)} · ${privateStatusLabel(item.latest_payment_status)}`:'No payment yet')}</div>${item.latest_payment_reference?`<p class="private-payment-ref">SumUp checkout: ${esc(item.latest_payment_reference)}</p>`:''}${item.latest_paid_at?`<p class="private-payment-ref">Last paid: ${esc(fmt(item.latest_paid_at))}</p>`:''}</section>`:''}

      <section class="private-workflow-box">
        <h3>Review decision</h3>
        <div class="private-status-actions">
          <button type="button" class="button secondary" data-private-status="REVIEWING">Mark reviewing</button>
          <button type="button" class="button" data-private-status="AWAITING_CUSTOMER">Approve for quote</button>
          <button type="button" class="button danger" data-private-status="DECLINED">Decline inquiry</button>
          <button type="button" class="button danger private-delete-inquiry" data-private-delete="1">Delete test / unwanted inquiry</button>
        </div>
      </section>

      <form id="privateQuoteForm" class="private-quote-admin-form">
        <h3>Create / revise quote</h3>
        <p class="private-form-help">Submitting this creates a new quote version and marks the inquiry as QUOTE SENT.</p>
        <div class="hq-form-grid"><label>Agreed date<input name="agreed_date" type="date" value="${esc(item.preferred_date||'')}"></label><label>Quote expires<input name="quote_expires_at" type="date"></label></div>
        <div class="hq-form-grid"><label>Start time<input name="agreed_start_time" type="time" value="${esc((item.start_time||'').slice(0,5))}"></label><label>End time<input name="agreed_end_time" type="time" value="${esc((item.end_time||'').slice(0,5))}"></label></div>
        <label>Agreed venue<input name="agreed_venue" value="${esc(item.venue_name||'')}"></label>
        <label>Agreed address<textarea name="agreed_address" rows="3">${esc(item.venue_address||'')}</textarea></label>
        <label>Package / session description<textarea name="package_description" rows="4" placeholder="e.g. 1-hour beginner-friendly private line dancing session, music and teaching included"></textarea></label>
        <div class="private-money-grid">
          <label>Base fee (£)<input name="base_fee" inputmode="decimal" value="${item.total_pence?privateMoneyInput(item.total_pence):''}" placeholder="200.00"></label>
          <label>Travel (£)<input name="travel_fee" inputmode="decimal" value="0.00"></label>
          <label>Equipment (£)<input name="equipment_fee" inputmode="decimal" value="0.00"></label>
          <label>Extras (£)<input name="extra_fee" inputmode="decimal" value="0.00"></label>
          <label>Discount (£)<input name="discount" inputmode="decimal" value="0.00"></label>
          <label>Deposit (£)<input name="deposit" inputmode="decimal" value="${item.deposit_pence?privateMoneyInput(item.deposit_pence):'50.00'}"></label>
        </div>
        <div class="hq-form-grid"><label>Balance due date<input name="balance_due_date" type="date"></label><label>Customer note<input name="customer_notes" placeholder="Anything the customer should know"></label></div>
        <label>Cancellation terms<textarea name="cancellation_terms" rows="3" placeholder="Add the agreed cancellation / refund terms"></textarea></label>
        <label>Private HQ note<textarea name="internal_notes" rows="3" placeholder="Internal note — not shown to the customer"></textarea></label>
        <div class="private-quote-total" id="privateQuoteTotal">Quote total: £0.00</div>
        <div id="privateQuoteSubmitStatus" class="private-quote-submit-status" hidden aria-live="polite"></div>
        <button type="submit" class="button booking-submit">Save & send quote</button>
      </form>
    </section>`;
    dialog.showModal();
    updatePrivateQuoteTotal();
  }
  function updatePrivateQuoteTotal(){
    const f=$('#privateQuoteForm'),out=$('#privateQuoteTotal');if(!f||!out)return;
    const total=privatePence(f.base_fee.value)+privatePence(f.travel_fee.value)+privatePence(f.equipment_fee.value)+privatePence(f.extra_fee.value)-privatePence(f.discount.value);
    out.textContent=`Quote total: ${money(Math.max(0,total))}`;
  }
  async function setPrivateEventStatus(id,status){
    try{await jsonFetch(`${ADMIN_API_PREFIX}/private-events`,{method:'PATCH',headers:{'content-type':'application/json'},body:JSON.stringify({action:'STATUS',id,status})});toast(`Inquiry marked ${privateStatusLabel(status).toLowerCase()}.`,'success');$('#privateEventDialog')?.close();await loadPrivateEvents();}
    catch(error){toast(error.message,'error');}
  }
  async function deletePrivateEvent(id){
    const item=state.privateEvents.find(row=>String(row.id)===String(id));
    if(!item)return;
    const ok=window.confirm(`Delete ${item.reference}?\n\nThis permanently removes this private-event inquiry and its test quote/payment history from HQ.`);
    if(!ok)return;
    try{
      const result=await jsonFetch(`${ADMIN_API_PREFIX}/private-events`,{method:'DELETE',headers:{'content-type':'application/json'},body:JSON.stringify({action:'DELETE',id})});
      toast(`${result.deleted_reference||item.reference} deleted.`,'success');
      $('#privateEventDialog')?.close();
      await loadPrivateEvents();
    }catch(error){toast(error.message,'error');}
  }
  async function submitPrivateQuote(event){
    event.preventDefault();
    // This handler is delegated from #privateEventDetail, so currentTarget is the
    // container rather than the form. Use the submitted form itself.
    const form=event.target?.closest?.('#privateQuoteForm') || document.getElementById('privateQuoteForm');
    const id=form?.closest('.private-detail')?.dataset.privateId || $('.private-detail')?.dataset.privateId;
    const status=$('#privateQuoteSubmitStatus');
    if(!form||!id){
      if(status){status.hidden=false;status.className='private-quote-submit-status error';status.textContent='The quote form could not be read. Please close this inquiry and open it again.';}
      toast('Could not read the quote form. Please reopen the inquiry.','error');
      return;
    }
    const fd=new FormData(form);
    const value=name=>String(fd.get(name)||'').trim();
    const payload={
      action:'QUOTE',inquiry_id:id,
      agreed_date:value('agreed_date'),agreed_start_time:value('agreed_start_time'),agreed_end_time:value('agreed_end_time'),
      agreed_venue:value('agreed_venue'),agreed_address:value('agreed_address'),package_description:value('package_description'),
      base_fee_pence:privatePence(value('base_fee')),travel_fee_pence:privatePence(value('travel_fee')),
      equipment_fee_pence:privatePence(value('equipment_fee')),extra_fee_pence:privatePence(value('extra_fee')),
      discount_pence:privatePence(value('discount')),deposit_pence:privatePence(value('deposit')),
      balance_due_date:value('balance_due_date'),quote_expires_at:value('quote_expires_at'),
      cancellation_terms:value('cancellation_terms'),customer_notes:value('customer_notes'),internal_notes:value('internal_notes')
    };
    const button=form.querySelector('button[type="submit"]');
    if(payload.base_fee_pence<=0){
      if(status){status.hidden=false;status.className='private-quote-submit-status error';status.textContent='Please add the session/base fee before sending the quote.';}
      form.elements.namedItem('base_fee')?.focus();
      form.elements.namedItem('base_fee')?.scrollIntoView({behavior:'smooth',block:'center'});
      toast('Add the base fee before sending the quote.','error');
      return;
    }
    if(payload.deposit_pence>payload.base_fee_pence+payload.travel_fee_pence+payload.equipment_fee_pence+payload.extra_fee_pence-payload.discount_pence){
      if(status){status.hidden=false;status.className='private-quote-submit-status error';status.textContent='The deposit cannot be more than the quote total.';}
      return;
    }
    if(button){button.disabled=true;button.dataset.originalText=button.textContent;button.textContent='SAVING & SENDING…';}
    if(status){status.hidden=false;status.className='private-quote-submit-status';status.textContent='Saving the quote and sending the customer their secure proposal link…';}
    try{
      const result=await jsonFetch(`${ADMIN_API_PREFIX}/private-events`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(payload)});
      if(status){status.className='private-quote-submit-status success';status.textContent=result.email_sent===false?'Quote saved. The customer email could not be sent automatically, so please send the secure proposal link manually.':'Quote saved and emailed to the customer.';}
      toast(result.email_sent===false?'Quote saved — email needs sending manually.':'Quote saved and sent to the customer.','success');
      setTimeout(async()=>{$('#privateEventDialog')?.close();await loadPrivateEvents();},700);
    } catch(error){
      if(status){status.hidden=false;status.className='private-quote-submit-status error';status.textContent=error.message||'The quote could not be saved.';}
      toast(error.message,'error');
    } finally {
      if(button){button.disabled=false;button.textContent=button.dataset.originalText||'Save & send quote';}
    }
  }

  // Media
  function buildMediaTitlePayload(id,value){
    const title=String(value??'').trim();
    return title?{id,title}:null;
  }

  async function loadMedia(){
    if(!state.bootstrap){
      await loadBootstrap(false,{silent:true}).catch(()=>null);
    }
    const box=$('#ranchMedia');if(!box)return;
    if(!state.bootstrap?.configured.media){
      box.innerHTML=setupPanel('Media storage is not connected','Bind an R2 bucket using the name MEDIA_BUCKET.');
      const count=$('#ranchMediaCount');if(count)count.textContent='0';
      return;
    }
    if(!hasVerifiedAccessSession()){
      box.innerHTML=lockedPanel('Media management is locked','Verify your Cloudflare Access session before listing, uploading or deleting files.');
      return;
    }
    box.innerHTML='<div class="ranch91-loading">Loading media…</div>';
    try{
      const data=await jsonFetch(`${ADMIN_API_PREFIX}/media`,{cache:'no-store'});
      state.media=data.items||data.files||[];
      const count=$('#ranchMediaCount');if(count)count.textContent=state.media.length;
      box.innerHTML=state.media.length?state.media.map(m=>{const places=String(m.placement||'library').split(',').map(x=>x.trim()).filter(Boolean);const hasDance=places.includes('dance-library'),hasGallery=places.includes('gallery');return `<article class="ranch-media-item" data-media-id="${esc(m.id)}"><div class="ranch-media-copy"><strong>${esc(m.title||m.original_name)}</strong><small title="${esc(m.original_name||m.storage_key)}">${esc(m.original_name||m.storage_key)}</small><div class="media-current-placements">${places.map(x=>`<span>${esc(x.replaceAll('-',' '))}</span>`).join('')} ${Number(m.published||0)===1?'<span>published</span>':'<span>hidden</span>'}</div></div><div class="ranch91-row-actions media-quick-actions"><button class="button secondary compact" type="button" data-media-edit-title data-id="${esc(m.id)}">Edit title</button><button class="button secondary compact" type="button" data-media-copy="/media/${esc(m.storage_key)}">Copy link</button>${hasDance?'':`<button class="button secondary compact" type="button" data-media-add-place="dance-library" data-id="${esc(m.id)}">Add to Dance Library</button>`}${hasGallery?'':`<button class="button secondary compact" type="button" data-media-add-place="gallery" data-id="${esc(m.id)}">Add to Gallery</button>`}</div></article>`}).join(''):emptyPanel('No media uploaded yet.');
    }catch(error){box.innerHTML=lockedPanel('Media unavailable',error.message);}
  }


  $('#ranchMedia')?.addEventListener('click',async event=>{
    const edit=event.target.closest('[data-media-edit-title]');
    if(edit){
      const item=state.media.find(m=>m.id===edit.dataset.id);if(!item)return;
      const next=window.prompt('Edit media title',item.title||item.original_name||'');
      if(next===null)return;
      const payload=buildMediaTitlePayload(item.id,next);
      if(!payload){toast('Media title cannot be empty.','error');return;}
      edit.disabled=true;edit.textContent='Saving…';
      try{
        await jsonFetch(`${ADMIN_API_PREFIX}/media`,{method:'PATCH',headers:{'content-type':'application/json'},body:JSON.stringify(payload)});
        toast('Media title updated.','success');
        await loadMedia();
      }catch(error){toast(error.message||'Media title could not be updated.','error');edit.disabled=false;edit.textContent='Edit title';}
      return;
    }
    const copy=event.target.closest('[data-media-copy]');
    if(copy){
      const absolute=new URL(copy.dataset.mediaCopy,window.location.origin).toString();
      try{await navigator.clipboard.writeText(absolute);toast('Media link copied.');}catch(_){window.prompt('Copy this media link:',absolute);}
      return;
    }
    const add=event.target.closest('[data-media-add-place]');
    if(!add)return;
    const item=state.media.find(m=>m.id===add.dataset.id);if(!item)return;
    const places=String(item.placement||'library').split(',').map(x=>x.trim()).filter(Boolean);
    if(!places.includes(add.dataset.mediaAddPlace))places.push(add.dataset.mediaAddPlace);
    add.disabled=true;add.textContent='Saving…';
    try{
      await jsonFetch(`${ADMIN_API_PREFIX}/media`,{method:'PATCH',headers:{'content-type':'application/json'},body:JSON.stringify({id:item.id,placement:places.join(','),published:true})});
      toast(add.dataset.mediaAddPlace==='dance-library'?'Added to the public Dance Library.':'Added to the public Gallery.','success');
      await loadMedia();
    }catch(error){toast(error.message||'Media placement could not be updated.','error');add.disabled=false;}
  });

  function csvCell(value){
    const text=String(value??'');
    return /[",\n\r]/.test(text)?`"${text.replaceAll('\"','\"\"')}"`:text;
  }
  function downloadCsv(filename,headers,rows){
    const csv='\uFEFF'+[headers,...rows].map(row=>row.map(csvCell).join(',')).join('\r\n');
    const blob=new Blob([csv],{type:'text/csv;charset=utf-8'});
    const url=URL.createObjectURL(blob),link=document.createElement('a');
    link.href=url;link.download=filename;document.body.appendChild(link);link.click();link.remove();
    setTimeout(()=>URL.revokeObjectURL(url),1000);
  }
  async function exportBookingsCsv(){
    if(!state.bookings)await loadBookings(true);
    const rows=state.bookings?.bookings||[];
    if(!rows.length){toast('There are no bookings to export.','error');return;}
    downloadCsv(`boot-scootin-bookings-${new Date().toISOString().slice(0,10)}.csv`,
      ['Reference','Customer name','Email','Phone','Class','Starts','Venue','Ticket','Places','Status','Payment provider','Amount GBP','Refund status','Created'],
      rows.map(b=>[b.reference,b.customer_name,b.customer_email,b.customer_phone,b.class_title,b.starts_at,b.venue,ticketLabel(b),b.quantity,b.status,b.payment_provider,(Number(b.amount_pence||0)/100).toFixed(2),b.refund_status,b.created_at]));
    toast('Bookings CSV downloaded.');
  }
  async function exportCustomersCsv(){
    if(!state.customers)await loadCustomers();
    const rows=state.customers?.customers||[];
    if(!rows.length){toast('There are no customers to export.','error');return;}
    downloadCsv(`boot-scootin-customers-${new Date().toISOString().slice(0,10)}.csv`,
      ['Customer name','Email','Phone','Total bookings','Paid bookings','Cancelled bookings','Attended classes','Loyalty progress','Reward ready','Marketing consent','Last booking'],
      rows.map(c=>[c.customer_name,c.customer_email,c.customer_phone,c.total_bookings,c.paid_bookings,c.cancelled_bookings,c.attended_classes,c.loyalty_progress,c.reward_ready?'Yes':'No',c.marketing_consent?'Yes':'No',c.last_booking_at]));
    toast('Customers CSV downloaded.');
  }
  async function checkMediaBackend(){
    const node=$('#mediaBackendStatus'),button=$('#checkMediaBackend');
    if(button){button.disabled=true;button.textContent='Checking…';}
    if(node)node.innerHTML='<strong>Checking media connection…</strong><span>Please wait.</span>';
    try{
      const data=await jsonFetch(`${ADMIN_API_PREFIX}/media-status`,{cache:'no-store'});
      if(node)node.innerHTML=`<strong>${data.ready?'Media is ready':'Media needs attention'}</strong><span>${esc(data.error||Object.values(data.checks||{}).map(i=>i.message).join(' '))}</span>`;
      toast(data.ready?'R2 media connection is ready.':'Media connection needs attention.',data.ready?'success':'error');
    }catch(error){if(node)node.innerHTML=`<strong>Media check failed</strong><span>${esc(error.message)}</span>`;toast(error.message,'error');}
    finally{if(button){button.disabled=false;button.textContent='Check connection';}}
  }
  async function uploadMedia(event){
    event.preventDefault();
    const form=event.currentTarget,file=form.elements.file.files?.[0],message=$('#mediaUploadMessage'),progress=$('#mediaUploadProgress'),button=form.querySelector('[type=submit]');
    if(!file){message.textContent='Please choose a file.';return;}
    const maxSize=500*1024*1024;
    if(file.size>maxSize){message.textContent='This file is over 500 MB. Please export a smaller MP4 before uploading.';toast(message.textContent,'error');return;}
    const title=form.elements.title?.value||file.name;
    const description=form.elements.description?.value||'';
    const placements=[...form.querySelectorAll('input[name="placements"]:checked')].map(el=>el.value);
    const placement=placements.length?placements.join(','):'library';
    const published=form.elements.published?.checked?'1':'0';
    button.disabled=true;button.textContent='Uploading…';if(progress)progress.hidden=false;
    try{
      // Larger videos use chunked R2 upload so iPhone/Safari never has to send one huge request.
      if(file.size>20*1024*1024 || file.type.startsWith('video/')){
        message.textContent='Preparing secure video upload…';
        const start=await jsonFetch(`${ADMIN_API_PREFIX}/media-upload/start`,{method:'POST',body:JSON.stringify({name:file.name,type:file.type,size:file.size,title,description,placement,published})},30000);
        const partSize=8*1024*1024;
        const parts=[];
        const total=Math.ceil(file.size/partSize);
        for(let i=0;i<total;i++){
          const startByte=i*partSize,endByte=Math.min(file.size,startByte+partSize);
          message.textContent=`Uploading this one video… part ${i+1} of ${total}. It will be saved as one file.`;
          const response=await fetch(`${ADMIN_API_PREFIX}/media-upload/part`,{
            method:'POST',
            headers:{'X-Upload-Id':start.uploadId,'X-Upload-Key':start.key,'X-Part-Number':String(i+1),'Content-Type':'application/octet-stream'},
            body:file.slice(startByte,endByte)
          });
          const text=await response.text();let data={};try{data=text?JSON.parse(text):{};}catch(_){data={error:text||'Upload part failed.'};}
          if(!response.ok)throw new Error(data.error||`Upload part ${i+1} failed (${response.status}).`);
          parts.push(data.part);
        }
        message.textContent='Finishing upload…';
        const result=await jsonFetch(`${ADMIN_API_PREFIX}/media-upload/complete`,{method:'POST',body:JSON.stringify({uploadId:start.uploadId,key:start.key,parts,name:file.name,type:file.type,size:file.size,title,description,placement,published})},60000);
        message.textContent=result.note||'Upload complete.';
      }else{
        const body=new FormData(form);
        body.delete('placements');
        body.set('placement',placement);
        message.textContent='Uploading one file to HQ…';
        const result=await jsonFetch(`${ADMIN_API_PREFIX}/media`,{method:'POST',body},120000);
        message.textContent=result.note||'Upload complete.';
      }
      form.reset();await loadMedia();toast('Media uploaded to HQ.');
    }catch(error){
      const friendly=(error?.message==='Load failed'||error?.message==='Failed to fetch')?'The upload connection dropped. This update now uses chunked uploads for videos; please retry after the new deployment is live.':(error.message||'Upload failed.');
      message.textContent=friendly;toast(friendly,'error');
    }finally{button.disabled=false;button.textContent='Upload to HQ';if(progress)progress.hidden=true;}
  }


  function selectedCustomerEmails(){return [...document.querySelectorAll('[data-email-customer]:checked')].map(el=>el.value);}
  function emailAudiencePayload(){
    return {class_id:$('#emailClassPicker')?.value||'',emails:$('#emailSelectedRecipients')?.value||'',selected_emails:selectedCustomerEmails(),sender_type:$('#emailSenderType')?.value||'general'};
  }
  function currentEmailDraft(){
    return {subject:$('#emailSubject')?.value.trim()||'',body_text:$('#emailBody')?.value.trim()||'',audience_type:$('#emailAudienceType')?.value||'subscribers',audience:emailAudiencePayload()};
  }
  function renderEmailCentre(){
    const data=state.emailCentre;if(!data)return;
    const provider=$('#emailProviderStatus');
    if(provider){provider.className=`email-centre-status ${data.provider?.ready?'ready':'setup'}`;provider.innerHTML=data.provider?.ready?`<strong>Email sending connected</strong><br>General: ${esc(data.provider.senders?.general||data.provider.from||'configured')}<br>Bookings: ${esc(data.provider.senders?.bookings||'configured')}<br>Events: ${esc(data.provider.senders?.events||'configured')}<br>Members: ${esc(data.provider.senders?.members||'configured')}<br>${esc(data.provider.cron_note||'Check scheduled-processing configuration.')}`:`<strong>Email setup required</strong><br>Add RESEND_API_KEY and at least EMAIL_FROM_GENERAL or EMAIL_FROM in Cloudflare before sending.`;}
    const automationWrap=$('#emailAutomationSettings');
    if(automationWrap){const labels={welcome:'Welcome email after opt-in',reminder_48h:'Reminder about 48 hours before class',class_day_morning:'Reminder on the morning of the class',birthday:'Birthday email',thank_you:'Thank-you email after attendance',new_class_draft:'Prepare new-class announcement as a draft',class_updates:'Email booked customers when class details change'};const settings=Object.fromEntries((data.automations||[]).map(x=>[x.setting_key,Number(x.enabled)!==0]));automationWrap.innerHTML=Object.entries(labels).map(([key,label])=>`<label class="email-customer-option"><input type="checkbox" data-email-automation="${key}" ${settings[key]!==false?'checked':''}><span><strong>${esc(label)}</strong></span></label>`).join('');}
    const history=$('#emailAutomationHistory');if(history){history.innerHTML=(data.automation_history||[]).length?(data.automation_history||[]).map(x=>`<div class="email-campaign-item"><strong>${esc(x.automation_type)}</strong><span>${esc(x.email||'')} · ${esc(fmt(x.created_at))} · ${esc(x.status)}</span></div>`).join(''):'No automatic emails yet.';}
    const templateSelect=$('#emailTemplateSelect');if(templateSelect){templateSelect.innerHTML='<option value="">Start from blank</option>'+data.templates.map(t=>`<option value="${esc(t.id)}">${esc(t.name)}</option>`).join('');}
    const classPicker=$('#emailClassPicker');if(classPicker){classPicker.innerHTML='<option value="">Choose a class</option>'+data.classes.map(c=>`<option value="${esc(c.id)}">${esc(c.title)} — ${esc(fmt(c.starts_at))}</option>`).join('');}
    const list=$('#emailTemplatesList');if(list){list.innerHTML=data.templates.length?data.templates.map(t=>`<article class="email-template-item"><strong>${esc(t.name)}</strong><span>${esc(t.subject)}</span><div class="email-template-actions"><button type="button" data-use-template="${esc(t.id)}">Use</button>${t.is_system?'':`<button type="button" data-edit-template="${esc(t.id)}">Edit</button><button type="button" data-delete-template="${esc(t.id)}">Delete</button>`}</div></article>`).join(''):'<div class="email-empty">No templates yet.</div>';}
    renderEmailCustomerPicker();
    const campaigns=$('#emailCampaignList');if(campaigns){
      const now=Date.now();
      const statusFor=c=>String(c.status||'').toUpperCase()==='DRAFT'&&c.automation_class_starts_at&&new Date(c.automation_class_starts_at).getTime()<now?'EXPIRED_DRAFT':String(c.status||'').toUpperCase();
      const groups=[['Current / upcoming',c=>['SCHEDULED','QUEUED','SENDING'].includes(statusFor(c))],['Sent',c=>['SENT','PARTIAL'].includes(statusFor(c))],['Drafts — manual review required',c=>statusFor(c)==='DRAFT'],['Expired / past drafts',c=>statusFor(c)==='EXPIRED_DRAFT'],['Failed / cancelled',c=>['FAILED','CANCELLED'].includes(statusFor(c))]];
      const renderCampaign=c=>{const display=statusFor(c),label=display==='EXPIRED_DRAFT'?'Expired draft':display;return `<article class="email-campaign-row"><div><strong>${esc(c.subject)}</strong><br><small>${esc(c.audience_type.replaceAll('_',' '))}${display==='DRAFT'?' · Review and send manually':''}</small></div><span>${Number(c.recipient_count||0)} recipient${Number(c.recipient_count||0)===1?'':'s'}</span><span class="email-status-pill ${esc(display.toLowerCase().replaceAll('_','-'))}">${esc(label)}</span><div>${c.scheduled_at?esc(fmt(c.scheduled_at)):c.sent_at?esc(fmt(c.sent_at)):esc(fmt(c.created_at))}${c.status==='SCHEDULED'?`<br><button type="button" data-cancel-campaign="${esc(c.id)}">Cancel</button>`:''}${c.error_message?`<br><small>${esc(c.error_message)}</small>`:''}</div></article>`;};
      campaigns.innerHTML=data.campaigns.length?groups.map(([label,test])=>{const rows=data.campaigns.filter(test);return rows.length?`<section class="email-campaign-group"><h4>${esc(label)}</h4>${rows.map(renderCampaign).join('')}</section>`:'';}).join(''):'<div class="email-empty">No campaigns yet.</div>';
    }
    const subscribers=$('#emailSubscriberList');if(subscribers){
      const count=Array.isArray(data.subscribers)?data.subscribers.length:0;
      subscribers.innerHTML=`<div class="email-subscriber-summary"><span>Total subscribed</span><strong>${count}</strong></div>`+(count?data.subscribers.map(r=>`<article class="email-subscriber-row"><strong>${esc(r.name||'Subscriber')}</strong><span>${esc(r.email)}</span><small>Joined / last activity ${esc(fmt(r.last_booking_at))}</small></article>`).join(''):'<div class="email-empty">No mailing-list subscribers yet.</div>');
    }
  }
  async function loadEmailCentre(){
    const provider=$('#emailProviderStatus');if(provider)provider.textContent='Loading email centre…';
    try{state.emailCentre=await jsonFetch(`${ADMIN_API_PREFIX}/emails`,{},15000);renderEmailCentre();}
    catch(error){if(provider){provider.className='email-centre-status setup';provider.textContent=error.message;}toast(error.message,'error');}
  }
  function renderEmailCustomerPicker(){
    const list=$('#emailCustomerPickerList');if(!list)return;
    const search=String($('#emailCustomerSearch')?.value||'').toLowerCase();
    const selected=new Set(selectedCustomerEmails());
    const customers=(state.emailCentre?.customers||[]).filter(c=>!search||String(c.name||'').toLowerCase().includes(search)||String(c.email||'').toLowerCase().includes(search));
    list.innerHTML=customers.length?customers.map(c=>`<label class="email-customer-option"><input type="checkbox" data-email-customer value="${esc(c.email)}" ${selected.has(c.email)?'checked':''}><span><strong>${esc(c.name||'Customer')}</strong><small>${esc(c.email)}</small></span></label>`).join(''):'<div class="email-empty">No matching customers.</div>';
  }
  function updateEmailAudienceFields(){
    const type=$('#emailAudienceType')?.value;
    if($('#emailClassPickerWrap'))$('#emailClassPickerWrap').hidden=!['class_bookings','class_attendees','waiting_list'].includes(type);
    if($('#emailSelectedWrap'))$('#emailSelectedWrap').hidden=type!=='selected';
    if($('#emailCustomerPickerWrap'))$('#emailCustomerPickerWrap').hidden=type!=='selected_customers';
    renderEmailCustomerPicker();
  }
  async function previewEmailAudience(){
    const result=$('#emailAudienceResult');if(result)result.textContent='Checking recipients…';
    try{const d=currentEmailDraft();const response=await jsonFetch(`${ADMIN_API_PREFIX}/emails`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action:'AUDIENCE_PREVIEW',audience_type:d.audience_type,audience:d.audience})});if(result)result.innerHTML=`<strong>${response.count} eligible recipient${response.count===1?'':'s'}</strong>${response.sample?.length?`<br>${response.sample.map(r=>esc(r.name||r.email)).join(', ')}`:''}`;return response;}
    catch(error){if(result)result.textContent=error.message;toast(error.message,'error');return null;}
  }
  function applyEmailTemplate(id,edit=false){
    const t=state.emailCentre?.templates?.find(x=>String(x.id)===String(id));if(!t)return;
    if(edit){$('#templateId').value=t.id;$('#templateName').value=t.name;$('#templateSubject').value=t.subject;$('#templateBody').value=t.body_text;document.querySelector('.email-template-editor')?.setAttribute('open','');}
    else{$('#emailSubject').value=t.subject;$('#emailBody').value=t.body_text;$('#emailTemplateSelect').value=t.id;toast(`Loaded ${t.name}.`,'success');}
  }
  async function emailCampaignAction(action){
    const status=$('#emailComposeStatus');const draft=currentEmailDraft();
    if(!draft.subject||!draft.body_text){toast('Add a subject and message first.','error');return;}
    if(action==='SCHEDULE')draft.scheduled_at=$('#emailScheduleAt')?.value?new Date($('#emailScheduleAt').value).toISOString():'';
    if(status)status.textContent=action==='SEND_NOW'?'Queueing email…':'Saving schedule…';
    try{const preview=await previewEmailAudience();if(!preview)return;const response=await jsonFetch(`${ADMIN_API_PREFIX}/emails`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action,...draft})},30000);if(status)status.textContent=response.message||'Saved.';toast(response.message||'Email action completed.','success');setTimeout(loadEmailCentre,1500);}
    catch(error){if(status)status.textContent=error.message;toast(error.message,'error');}
  }
  async function saveEmailAutomations(){
    const settings={};document.querySelectorAll('[data-email-automation]').forEach(el=>settings[el.dataset.emailAutomation]=el.checked);
    try{const r=await jsonFetch(`${ADMIN_API_PREFIX}/emails`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action:'SAVE_AUTOMATIONS',settings})});toast(r.message||'Automation settings saved.','success');await loadEmailCentre();}catch(error){toast(error.message,'error');}
  }
  async function saveEmailTemplate(){
    const payload={action:'SAVE_TEMPLATE',id:$('#templateId').value,name:$('#templateName').value,subject:$('#templateSubject').value,body_text:$('#templateBody').value};
    try{await jsonFetch(`${ADMIN_API_PREFIX}/emails`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(payload)});toast('Template saved.','success');clearEmailTemplate();await loadEmailCentre();}catch(error){toast(error.message,'error');}
  }
  function clearEmailTemplate(){['templateId','templateName','templateSubject','templateBody'].forEach(id=>{const el=document.getElementById(id);if(el)el.value='';});}
  async function sendEmailTest(){
    const draft=currentEmailDraft();if(!draft.subject||!draft.body_text){toast('Add a subject and message first.','error');return;}
    try{const r=await jsonFetch(`${ADMIN_API_PREFIX}/emails`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action:'SEND_TEST',...draft})},30000);toast(r.message||'Test email sent.','success');}catch(error){toast(error.message,'error');}
  }

  // Events
  $('#ranch91RunChecks')?.addEventListener('click',loadHealth);
  $('#refreshHealth')?.addEventListener('click',loadHealth);
  $('#ranch91RefreshOverview')?.addEventListener('click',()=>loadBootstrap(true,{force:true}));
  $('#ranch92RefreshSetup')?.addEventListener('click',()=>loadBootstrap(true,{force:true}));
  $('#refreshBookings')?.addEventListener('click',()=>loadBookings(true));
  $('#bookingAdminFilter')?.addEventListener('change',()=>renderBookingAdmin());
  $('#bookingAdminSort')?.addEventListener('change',()=>renderBookingAdmin());

  const oauthResult=new URLSearchParams(location.search).get('sumup');
  if(oauthResult){
    const message=new URLSearchParams(location.search).get('message');
    setTimeout(()=>toast(oauthResult==='connected'?'SumUp refunds connected successfully.':(message||'SumUp could not be connected.'),oauthResult==='connected'?'success':'error'),500);
    try{
      const cleanUrl=new URL(location.href);
      cleanUrl.searchParams.delete('sumup');cleanUrl.searchParams.delete('message');
      history.replaceState(null,'',cleanUrl.pathname+cleanUrl.search+cleanUrl.hash);
    }catch(_){}
  }
  $('#deleteAllTestBookings')?.addEventListener('click',deleteAllTestBookings);
  $('#refreshPromotions')?.addEventListener('click',loadPromotions);
  $('#createPromotion')?.addEventListener('click',createPromotion);
  $('#promotionList')?.addEventListener('click',async event=>{const button=event.target.closest('[data-toggle-promotion]');if(!button)return;try{await jsonFetch(`${ADMIN_API_PREFIX}/promotions`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action:'TOGGLE',id:button.dataset.togglePromotion})});await loadPromotions();}catch(error){toast(error.message,'error');}});
  $('#refreshCustomers')?.addEventListener('click',loadCustomers);
  $('#refreshEmailCentre')?.addEventListener('click',loadEmailCentre);
  $('#emailAudienceType')?.addEventListener('change',updateEmailAudienceFields);
  $('#emailCustomerSearch')?.addEventListener('input',renderEmailCustomerPicker);
  $('#selectAllEmailCustomers')?.addEventListener('click',()=>{document.querySelectorAll('[data-email-customer]').forEach(el=>el.checked=true);});
  $('#clearEmailCustomers')?.addEventListener('click',()=>{document.querySelectorAll('[data-email-customer]').forEach(el=>el.checked=false);});
  $('#previewEmailAudience')?.addEventListener('click',()=>previewEmailAudience().catch(()=>{}));
  $('#sendEmailTest')?.addEventListener('click',sendEmailTest);
  $('#sendEmailNow')?.addEventListener('click',()=>emailCampaignAction('SEND_NOW'));
  $('#scheduleEmail')?.addEventListener('click',()=>emailCampaignAction('SCHEDULE'));
  $('#saveEmailTemplate')?.addEventListener('click',saveEmailTemplate);
  $('#saveEmailAutomations')?.addEventListener('click',saveEmailAutomations);
  $('#clearEmailTemplate')?.addEventListener('click',clearEmailTemplate);
  $('#emailTemplateSelect')?.addEventListener('change',event=>event.target.value&&applyEmailTemplate(event.target.value));
  $('#closePrivateEventDialog')?.addEventListener('click',()=>$('#privateEventDialog')?.close());
  $('#privateEventDialog')?.addEventListener('click',event=>{if(event.target.id==='privateEventDialog')event.currentTarget.close();});
  $('#privateEventDetail')?.addEventListener('input',event=>{if(event.target.closest('#privateQuoteForm'))updatePrivateQuoteTotal();});
  $('#privateEventDetail')?.addEventListener('submit',event=>{if(event.target.id==='privateQuoteForm')submitPrivateQuote(event);});
  $('#closeCustomerCrm')?.addEventListener('click',()=>{const dialog=$('#customerCrmDialog');dialog?.close();document.documentElement.classList.remove('crm-dialog-open');document.body.classList.remove('crm-dialog-open');});
  $('#customerCrmDialog')?.addEventListener('close',()=>{document.documentElement.classList.remove('crm-dialog-open');document.body.classList.remove('crm-dialog-open');});
  $('#customerCrmDialog')?.addEventListener('click',event=>{if(event.target.id==='customerCrmDialog')event.currentTarget.close();});
  $('#processDueEmails')?.addEventListener('click',async()=>{try{const r=await jsonFetch(`${ADMIN_API_PREFIX}/emails`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action:'PROCESS_DUE'})},60000);toast(`Processed ${r.scheduled_campaigns?.length||0} due campaign(s) and ${Number(r.automatic_journeys?.processed||0)} due customer message(s).`,'success');loadEmailCentre();}catch(error){toast(error.message,'error');}});
  $('#customerAdminSearch')?.addEventListener('input',loadCustomers);
  $('#customerAdminFilter')?.addEventListener('change',loadCustomers);
  $('#customerAdminSort')?.addEventListener('change',loadCustomers);
  $('#refreshOperations')?.addEventListener('click',()=>loadBootstrap(true,{force:true}));
  $('#printOperationsRegister')?.addEventListener('click',()=>window.print());
  $('#refreshPrivateEvents')?.addEventListener('click',loadPrivateEvents);
  $('#refreshMedia')?.addEventListener('click',loadMedia);
  $$('[data-open-class]').forEach(button=>button.addEventListener('click',event=>{
    event.preventDefault();
    openClassEditor();
  }));
  // Delegated fallback protects the action if HQ markup is refreshed or a
  // cached page is paired with the latest script.
  document.addEventListener('click',event=>{
    const button=event.target.closest?.('[data-open-class]');
    if(!button||button.dataset.classOpenHandled==='1')return;
    event.preventDefault();
    openClassEditor();
  });
  $$('[data-open-class]').forEach(button=>button.dataset.classOpenHandled='1');
  $('#refreshRanch')?.addEventListener('click',loadClasses);
  $('#clearEventAnnouncement')?.addEventListener('click',clearEventAnnouncementForm);
  $('#eventAnnouncementForm')?.addEventListener('submit',async event=>{
    event.preventDefault();const form=event.currentTarget,fd=new FormData(form),submit=form.querySelector('[type="submit"]');
    const iso=value=>value?new Date(String(value)).toISOString():null;
    const payload={id:String(fd.get('id')||''),class_id:String(fd.get('class_id')||''),emoji:String(fd.get('emoji')||''),announcement_text:String(fd.get('announcement_text')||''),destination_url:String(fd.get('destination_url')||''),starts_at:iso(fd.get('starts_at')),expires_at:iso(fd.get('expires_at')),featured:fd.get('featured')==='on',enabled:fd.get('enabled')==='on'};
    if(submit)submit.disabled=true;
    try{await jsonFetch(`${ADMIN_API_PREFIX}/event-announcements`,{method:'POST',body:JSON.stringify(payload)});toast('Homepage announcement saved.','success');clearEventAnnouncementForm();await loadEventAnnouncements();}
    catch(error){toast(error.message,'error');}finally{if(submit)submit.disabled=false;}
  });
  $('#eventAnnouncementList')?.addEventListener('click',event=>{const button=event.target.closest('[data-edit-event-announcement]');if(!button)return;const row=state.eventAnnouncements.find(item=>item.id===button.dataset.editEventAnnouncement);if(row)fillEventAnnouncementForm(row);});
  $('#refreshGuestList')?.addEventListener('click',loadClassGuestList);
  $('#closeGuestList')?.addEventListener('click',()=>{const panel=$('#classGuestListPanel');if(panel)panel.hidden=true;state.guestListClass=null;state.guestListRequestSequence++;resetGuestListControls();});
  $('#classGuestForm')?.addEventListener('submit',submitClassGuest);
  $('#classGuests')?.addEventListener('click',event=>{const edit=event.target.closest('[data-edit-class-guest]'),cancel=event.target.closest('[data-cancel-class-guest]');if(edit)editClassGuest(edit.dataset.editClassGuest);else if(cancel)cancelClassGuest(cancel.dataset.cancelClassGuest);});
  $('#anniversaryGuestForm')?.addEventListener('submit',event=>{event.preventDefault();submitAnniversary(event.currentTarget,'ADD_GUEST');});
  $('#anniversaryTicketForm')?.addEventListener('submit',event=>{event.preventDefault();submitAnniversary(event.currentTarget,'RECORD_TICKETS');});
  $('#anniversaryGuests')?.addEventListener('click',event=>{const button=event.target.closest('[data-cancel-anniversary-guest]');if(button)cancelAnniversary('CANCEL_GUEST',button.dataset.cancelAnniversaryGuest,'guest allocation');});
  $('#anniversaryAdjustments')?.addEventListener('click',event=>{const button=event.target.closest('[data-cancel-anniversary-ticket]');if(button)cancelAnniversary('CANCEL_TICKETS',button.dataset.cancelAnniversaryTicket,'recorded ticket allocation');});
  $('#classPosterFile')?.addEventListener('change',event=>{const file=event.target.files?.[0];if(!file)return;const url=URL.createObjectURL(file);const wrap=$('#classPosterPreviewWrap'),img=$('#classPosterPreview'),remove=$('#removeClassPoster'),status=$('#classPosterStatus');if(img)img.src=url;if(wrap)wrap.hidden=false;if(remove)remove.hidden=false;if(status)status.textContent=`Selected: ${file.name}. It will upload when you save the class.`;});
  $('#removeClassPoster')?.addEventListener('click',()=>{const input=$('#classPosterFile');if(input)input.value='';setClassPosterPreview('');});
  $('#classPromoPosterFile')?.addEventListener('change',event=>{const file=event.target.files?.[0];if(!file)return;const url=URL.createObjectURL(file);const wrap=$('#classPromoPosterPreviewWrap'),img=$('#classPromoPosterPreview'),remove=$('#removeClassPromoPoster'),status=$('#classPromoPosterStatus');if(img)img.src=url;if(wrap)wrap.hidden=false;if(remove)remove.hidden=false;if(status)status.textContent=`Selected: ${file.name}. It will upload when you save the class.`;});
  $('#removeClassPromoPoster')?.addEventListener('click',()=>{const input=$('#classPromoPosterFile');if(input)input.value='';setClassPromoPosterPreview('');});
  $('#ranchClassFilter')?.addEventListener('change',renderClasses);
  $('#refreshClassPasses')?.addEventListener('click',loadClassPasses);
  $('#classPassAdminSearch')?.addEventListener('input',()=>{clearTimeout(loadClassPasses.timer);loadClassPasses.timer=setTimeout(loadClassPasses,250);});
  $('#classPassAdminStatus')?.addEventListener('change',loadClassPasses);
  $('#classPassAdminProduct')?.addEventListener('change',loadClassPasses);
  $('#classPassAdminNearing')?.addEventListener('change',loadClassPasses);
  $('#classEditorForm')?.addEventListener('submit',saveClass);
  $('#classEditorForm')?.elements?.booking_format?.addEventListener('change',event=>updateTicketFormatFields(event.currentTarget.form));
  $$('[data-class-template]').forEach(node=>node.addEventListener('click',()=>applyClassTemplate(node.dataset.classTemplate)));
  $('#classEditorForm')?.elements?.starts_at?.addEventListener('change',event=>{if(activeClassTemplate)applyTemplateTimes(event.currentTarget.form,activeClassTemplate);});
  $$('[data-close-class-modal]').forEach(node=>node.addEventListener('click',closeClassEditor));
  $('#exportBookingsCsv')?.addEventListener('click',exportBookingsCsv);
  $('#exportCustomersCsv')?.addEventListener('click',exportCustomersCsv);
  $('#checkMediaBackend')?.addEventListener('click',checkMediaBackend);
  $('#mediaUploadForm')?.addEventListener('submit',uploadMedia);
  document.addEventListener('click',async event=>{
    const openProfile=event.target.closest?.('[data-customer-email]');if(openProfile&&openProfile.closest('.crm-customer-card')){event.preventDefault();openCustomerCrm(openProfile.dataset.customerEmail||openProfile.closest('.crm-customer-card').dataset.customerEmail);return;}
    const tab=event.target.closest?.('[data-crm-tab]');if(tab){$$('[data-crm-tab]').forEach(n=>n.classList.toggle('active',n===tab));$$('[data-crm-panel]').forEach(n=>n.classList.toggle('active',n.dataset.crmPanel===tab.dataset.crmTab));return;}
    if(event.target.closest?.('#saveCrmOverview')||event.target.closest?.('#saveCrmPrivate')){saveCrmProfile();return;}
    if(event.target.closest?.('#addCrmNote')){addCrmNote();return;}
    const attend=event.target.closest?.('[data-retrospective-attendance]');if(attend){event.preventDefault();if(confirm('Mark this historical booking as attended? The class date will be used as the attendance date.'))await markRetrospectiveAttendance(attend.dataset.retrospectiveAttendance);return;}
    const undoAttend=event.target.closest?.('[data-undo-retrospective-attendance]');if(undoAttend){event.preventDefault();await undoRetrospectiveAttendance(undoAttend.dataset.undoRetrospectiveAttendance);return;}
    const reconcile=event.target.closest?.('[data-reconcile-booking]');if(reconcile){event.preventDefault();await reconcileHistoricalBooking(reconcile);return;}
    const delNote=event.target.closest?.('.crm-delete-note');if(delNote&&confirm('Delete this private note?')){const key=$('.crm-profile')?.dataset.customerKey;try{await jsonFetch(`${ADMIN_API_PREFIX}/customers`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action:'DELETE_NOTE',customer_key:key,note_id:delNote.dataset.noteId})});await openCustomerCrm(key);}catch(error){toast(error.message,'error');}return;}
    if(event.target.closest?.('[data-member-access]')){await changeMemberAccess(event.target.closest('[data-member-access]'));return;}
    if(event.target.closest?.('[data-crm-email]')){$('#customerCrmDialog')?.close();showView('emails');const email=state.customerProfile?.customer?.customer_email;if($('#emailSelectedRecipients'))$('#emailSelectedRecipients').value=email||'';if($('#emailAudienceType'))$('#emailAudienceType').value='selected';return;}

    const privateOpen=event.target.closest?.('[data-private-event-id]');if(privateOpen){event.preventDefault();openPrivateEvent(privateOpen.dataset.privateEventId);return;}
    const privateStatus=event.target.closest?.('[data-private-status]');if(privateStatus){event.preventDefault();const id=$('.private-detail')?.dataset.privateId;if(id)setPrivateEventStatus(id,privateStatus.dataset.privateStatus);return;}
    const use=event.target.closest?.('[data-use-template]');if(use){applyEmailTemplate(use.dataset.useTemplate);return;}
    const edit=event.target.closest?.('[data-edit-template]');if(edit){applyEmailTemplate(edit.dataset.editTemplate,true);return;}
    const del=event.target.closest?.('[data-delete-template]');if(del&&confirm('Delete this email template?')){try{await jsonFetch(`${ADMIN_API_PREFIX}/emails`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action:'DELETE_TEMPLATE',id:del.dataset.deleteTemplate})});loadEmailCentre();}catch(error){toast(error.message,'error');}return;}
    const cancel=event.target.closest?.('[data-cancel-campaign]');if(cancel&&confirm('Cancel this scheduled email?')){try{await jsonFetch(`${ADMIN_API_PREFIX}/emails`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action:'CANCEL_CAMPAIGN',id:cancel.dataset.cancelCampaign})});loadEmailCentre();}catch(error){toast(error.message,'error');}}
  });
  document.addEventListener('submit',event=>{if(event.target?.id==='crmLoyaltyTransactionForm'){event.preventDefault();addManualLoyaltyTransaction(event.target);}});
  document.addEventListener('submit',event=>{const form=event.target;if(form.matches?.('[data-pass-adjust]')){event.preventDefault();classPassAdminAction(form,'ADJUST_CREDIT');}else if(form.matches?.('[data-pass-expiry]')){event.preventDefault();classPassAdminAction(form,'EXTEND_EXPIRY');}else if(form.matches?.('[data-pass-cancel]')){event.preventDefault();classPassAdminAction(form,'CANCEL_PASS');}});
  document.addEventListener('click',async event=>{const open=event.target.closest?.('[data-open-admin-pass]');if(open){event.preventDefault();await openAdminPass(open.dataset.openAdminPass);return;}const eligibility=event.target.closest?.('[data-pass-eligibility]');if(eligibility){const desired=eligibility.checked,reason=window.prompt(`Reason for marking this class ${desired?'eligible':'ineligible'} for class passes:`);if(!reason?.trim()){eligibility.checked=!desired;return toast('An audit reason is required.','error');}const operationId=eligibility.dataset.operationId||passOperationId();eligibility.dataset.operationId=operationId;eligibility.disabled=true;try{await jsonFetch(`${ADMIN_API_PREFIX}/class-passes`,{method:'POST',body:JSON.stringify({action:'SET_ELIGIBILITY',class_id:eligibility.dataset.passEligibility,eligible:desired,reason:reason.trim(),operation_id:operationId})});delete eligibility.dataset.operationId;toast('Class eligibility updated.','success');}catch(error){eligibility.checked=!desired;toast(error.message,'error');}finally{eligibility.disabled=false;}}});
  document.addEventListener('keydown',event=>{if(event.key==='Escape'&&!$('#classEditorModal')?.hidden)closeClassEditor();});
  window.addEventListener('afterprint',()=>document.body.classList.remove('printing-class-register'));



  async function cleanupKnownAugustTests(){
    const button=document.getElementById('cleanupKnownAugustTests');
    const status=document.getElementById('knownTestCleanupStatus');
    const confirmation=prompt('This deletes only the three known 3 August test bookings for the 26 August class.\n\nType DELETE 3 TEST BOOKINGS to continue.');
    if(confirmation!=='DELETE 3 TEST BOOKINGS')return;

    if(button){button.disabled=true;button.textContent='Deleting…';}
    if(status)status.textContent='Deleting the three known test bookings and recalculating capacity…';

    try{
      const result=await jsonFetch(`${ADMIN_API_PREFIX}/cleanup-known-august-tests`,{
        method:'POST',
        body:JSON.stringify({confirmation})
      },10000);

      localStorage.removeItem(BOOTSTRAP_CACHE_KEY);
      state.bootstrap=null;
      state.bootstrapLoadedAt=0;
      await loadBootstrap(false,{force:true,silent:true});

      if(status)status.textContent=`${result.deleted||0} test bookings deleted. The 26 August class capacity and dashboard totals have been refreshed.`;
      if(button){button.hidden=true;}
      toast('Three test bookings deleted.');
    }catch(error){
      if(status)status.textContent=error.message;
      toast(error.message,'error');
    }finally{
      if(button&&!button.hidden){button.disabled=false;button.textContent='Delete 3 test bookings';}
    }
  }

  document.getElementById('cleanupKnownAugustTests')?.addEventListener('click',cleanupKnownAugustTests);

  async function runDiagnosticTests(){
    const button=document.getElementById('runDiagnosticTests');
    if(button){button.disabled=true;button.textContent='Testing…';}
    diagnosticEvent('diagnostic_suite_started',{result:'Running'});
    try{
      await loadBootstrap(false,{force:true,silent:true});
      try{await jsonFetch(`${ADMIN_API_PREFIX}/system-health`,{cache:'no-store'},6000);}
      catch(error){
        if(error.status===401||error.status===403){
          diagnosticEvent('health_endpoint_protected',{endpoint:`${ADMIN_API_PREFIX}/system-health`,status:error.status,result:'Expected until Cloudflare Access is configured'});
        }
      }
      diagnosticEvent('diagnostic_suite_completed',{result:'Finished'});
      toast('Diagnostic tests completed.');
    }finally{
      if(button){button.disabled=false;button.textContent='Run tests';}
    }
  }

  async function copyDiagnosticReport(){
    const text=buildDiagnosticReport();
    try{await navigator.clipboard.writeText(text);}
    catch(_){
      const area=document.createElement('textarea');area.value=text;document.body.appendChild(area);area.select();document.execCommand('copy');area.remove();
    }
    toast('Diagnostic report copied.');
  }

  document.getElementById('runDiagnosticTests')?.addEventListener('click',runDiagnosticTests);
  document.getElementById('copyDiagnosticReport')?.addEventListener('click',copyDiagnosticReport);
  document.getElementById('clearDiagnosticLog')?.addEventListener('click',()=>{
    state.diagnostics=[];state.frontendErrors=0;
    try{sessionStorage.removeItem('boot-scootin-hq-diagnostics');}catch(_){}
    renderDiagnostics();toast('Diagnostic log cleared.');
  });
  try{
    const previous=JSON.parse(sessionStorage.getItem('boot-scootin-hq-diagnostics')||'[]');
    if(Array.isArray(previous))state.diagnostics=previous.slice(0,DIAGNOSTIC_LIMIT);
    else state.diagnostics=[];
  }catch(_){}
  diagnosticEvent('hq_script_started',{result:'V95.0.0 loaded',online:navigator.onLine,visibility:document.visibilityState});

  showView('overview');
  // Never paint cached private data before the current request proves Access.
  // This is especially important when Safari restores HQ from its back/forward cache.
  try{localStorage.removeItem(BOOTSTRAP_CACHE_KEY);}catch(_){ }
  state.bootstrap=null;
  state.bootstrapVerified=false;
  const ownerPaymentReturn=new URLSearchParams(location.search).get('special-event-payment-test')==='1';
  loadBootstrap(false,{silent:false}).then(async()=>{
    if(!ownerPaymentReturn)return;
    try{
      const result=await jsonFetch(`${ADMIN_API_PREFIX}/special-event-owner-payment-test/reconcile`,{method:'POST',body:JSON.stringify({confirmation:'RECONCILE £15 OWNER PAYMENT TEST'})},30000);
      const confirmed=result.booking?.status==='PAID'&&Number(result.booking?.attendee_count)===1;
      toast(confirmed?'The £15 payment is confirmed and one ticket has been issued.':'The payment status was checked.','success');
    }catch(error){toast(error.message,'error');}
    finally{
      history.replaceState({},'',location.pathname);
      document.querySelector('.ranch91-nav [data-view="special-events"]')?.click();
    }
  }).catch(()=>{});
  renderDiagnostics();

  document.addEventListener('click',event=>{
    const jump=event.target.closest('[data-view-jump]');
    if(!jump)return;
    const name=jump.dataset.viewJump;
    const nav=document.querySelector(`.ranch91-nav [data-view="${name}"]`);
    if(nav)nav.click();
  });
  loadHealth();
  setTimeout(()=>{
    const replacements=[
      ['#ranch92SetupStatus','Connection status is temporarily unavailable. Tap Refresh to retry.'],
      ['#ranch91Attention','Operational status is temporarily unavailable. Tap Refresh to retry.'],
      ['#ranchUpcoming','Class information is temporarily unavailable. Tap Refresh to retry.'],
      ['#ranchRecent','Recent activity is temporarily unavailable. Tap Refresh to retry.'],
      ['#operationsQueue','Action queue is temporarily unavailable.'],
      ['#operationsActivity','Recent activity is temporarily unavailable.'],
      ['#operationsClasses','Class register is temporarily unavailable.']
    ];
    replacements.forEach(([selector,message])=>{
      const node=document.querySelector(selector);
      if(node && /loading|checking/i.test(node.textContent||'')){
        node.innerHTML=`<div class="ranch92-state setup"><strong>Still waiting?</strong><p>${message}</p></div>`;
      }
    });
    const mode=document.getElementById('ranch92ModeTitle');
    if(mode && /checking/i.test(mode.textContent||'')){
      mode.textContent=state.bootstrap?'Using the last successful backend data':'Backend check timed out';
      const detail=document.getElementById('ranch92ModeDetail');
      if(detail)detail.textContent=state.bootstrap?'A live refresh will continue in the background.':'Tap Refresh to try again.';
    }
  },7000);


  document.addEventListener('click',event=>{
    const del=event.target.closest('[data-private-delete]');
    if(!del)return;
    const id=del.closest('.private-detail')?.dataset.privateId;
    if(id) deletePrivateEvent(id);
  });
})();
// v96.4.96 — HQ inactivity protection. Cloudflare Access owns the HQ login,
// so automatic logout ends the Access session rather than only hiding the page.
(()=>{
  const LIMIT=15*60*1000, WARNING_AT=13*60*1000;
  let last=Date.now(), warning=null;
  function close(){if(warning){warning.remove();warning=null;}}
  function activity(){last=Date.now();close();}
  function logout(){location.replace('/cdn-cgi/access/logout?returnTo='+encodeURIComponent(location.origin+'/admin-login.html?logged_out=inactive'));}
  function warn(){if(warning)return;warning=document.createElement('div');warning.style.cssText='position:fixed;inset:0;z-index:2147483646;background:rgba(0,0,0,.8);display:grid;place-items:center;padding:24px';warning.innerHTML='<div style="max-width:460px;background:#150b0c;border:1px solid #a82c34;padding:28px;color:#fff;font-family:Arial,sans-serif"><h2 style="margin-top:0">HQ security check</h2><p>You’ve been inactive. HQ will log out after 15 minutes of inactivity.</p><div style="display:flex;gap:12px"><button data-stay style="padding:13px 18px;background:#b32630;color:#fff;border:1px solid #ef4a55;font-weight:800">STAY LOGGED IN</button><button data-out style="padding:13px 18px;background:#080606;color:#fff;border:1px solid #744;font-weight:800">LOG OUT</button></div></div>';document.body.appendChild(warning);warning.querySelector('[data-stay]').onclick=activity;warning.querySelector('[data-out]').onclick=logout;}
  ['pointerdown','keydown','touchstart','scroll'].forEach(e=>addEventListener(e,activity,{passive:true}));
  addEventListener('visibilitychange',()=>{if(!document.hidden&&Date.now()-last>=LIMIT)logout();});
  setInterval(()=>{const idle=Date.now()-last;if(idle>=LIMIT)logout();else if(idle>=WARNING_AT)warn();},5000);
})();
