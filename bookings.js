(()=>{
  const grid=document.getElementById('classGrid');
  const filter=document.getElementById('venueFilter');
  const dialog=document.getElementById('bookingDialog');
  const form=document.getElementById('bookingForm');
  const status=document.getElementById('bookingStatus');
  let classes=[];
  let selectedClass=null;
  let appliedPromo=null;
  let creditOperationId='';

  const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const money=n=>new Intl.NumberFormat('en-GB',{style:'currency',currency:'GBP'}).format(Number(n)||0);
  const dateFmt=s=>new Intl.DateTimeFormat('en-GB',{weekday:'long',day:'numeric',month:'long',year:'numeric',hour:'2-digit',minute:'2-digit'}).format(new Date(s));
  const dayFmt=s=>new Intl.DateTimeFormat('en-GB',{weekday:'long',day:'numeric',month:'long',year:'numeric'}).format(new Date(s));
  const timeFmt=s=>new Intl.DateTimeFormat('en-GB',{hour:'2-digit',minute:'2-digit'}).format(new Date(s));
  const venueLabel=venue=>/^(low places bar|low places bar birmingham)$/i.test(String(venue||'').trim())?'Low Places Bar Birmingham':String(venue||'').trim();
  const venueKey=venue=>venueLabel(venue).toLowerCase();
  const bookingFailureMessage='Your booking could not be completed online. Please try again or email bookings@bootscootinlinedancing.co.uk.';

  async function readApiJson(response,context,fallbackMessage){
    const contentType=String(response.headers.get('content-type')||'').toLowerCase();
    const responsePath=(()=>{try{return new URL(response.url,location.href).pathname;}catch(_){return 'unavailable';}})();
    if(!contentType.includes('application/json')){
      console.error('BOOT_SCOOTIN_API_NON_JSON_RESPONSE',{context,status:response.status,content_type:contentType||'missing',path:responsePath});
      const error=new Error(fallbackMessage);
      error.code='NON_JSON_API_RESPONSE';
      throw error;
    }
    const text=await response.text();
    try{return text?JSON.parse(text):{};}
    catch(_){
      console.error('BOOT_SCOOTIN_API_INVALID_JSON_RESPONSE',{context,status:response.status,content_type:contentType,path:responsePath});
      const error=new Error(fallbackMessage);
      error.code='INVALID_JSON_API_RESPONSE';
      throw error;
    }
  }

  function summaryText(text){
    const clean=String(text||'').replace(/\s+/g,' ').trim();
    if(!clean)return '';
    const sentence=clean.match(/^(.{1,170}?[.!?])(?:\s|$)/)?.[1];
    return sentence||`${clean.slice(0,150)}${clean.length>150?'…':''}`;
  }
  function descriptionHtml(text){
    return String(text||'').trim().split(/\n\s*\n/).filter(Boolean).map(paragraph=>`<p>${esc(paragraph).replace(/\n/g,'<br>')}</p>`).join('');
  }
  function eventDescriptionMarkup(text,eventId){
    const paragraphs=String(text||'').trim().split(/\n\s*\n/).map(paragraph=>paragraph.trim()).filter(Boolean);
    if(!paragraphs.length)return '';
    const totalLength=paragraphs.reduce((sum,paragraph)=>sum+paragraph.length,0);
    const sectionId=`event-description-${String(eventId).replace(/[^a-z0-9_-]/gi,'')}`;
    if(totalLength<=560||paragraphs.length<3||eventId==='christmas-hoedown-2026-12-18-low-places'){
      return `<section class="event-description-section" aria-labelledby="${sectionId}-title"><h3 id="${sectionId}-title">About this event</h3><div class="event-full-description">${descriptionHtml(text)}</div></section>`;
    }
    let visibleCount=0,visibleLength=0;
    while(visibleCount<paragraphs.length-1&&(visibleCount<2||visibleLength<420)){
      visibleLength+=paragraphs[visibleCount].length;
      visibleCount++;
    }
    const introduction=paragraphs.slice(0,visibleCount);
    const essentialPattern=/\b(class pass|non-refundable|refunds?|age restriction|under 18|18\+|entry (?:from|time)|doors? (?:open|close)|not (?:included|permitted|eligible|available)|must (?:be|have|bring|arrive)|tickets? (?:must|cannot))/i;
    const essential=paragraphs.slice(visibleCount).filter(paragraph=>essentialPattern.test(paragraph));
    const remainder=paragraphs.slice(visibleCount).filter(paragraph=>!essentialPattern.test(paragraph));
    if(!remainder.length)return `<section class="event-description-section" aria-labelledby="${sectionId}-title"><h3 id="${sectionId}-title">About this event</h3><div class="event-full-description">${descriptionHtml(text)}</div></section>`;
    const important=essential.length?`<aside class="event-description-important" aria-label="Important event information"><strong>Important information</strong>${descriptionHtml(essential.join('\n\n'))}</aside>`:'';
    return `<section class="event-description-section is-collapsible" aria-labelledby="${sectionId}-title"><h3 id="${sectionId}-title">About this event</h3><div class="event-full-description"><div class="event-description-introduction">${descriptionHtml(introduction.join('\n\n'))}</div>${important}<div class="event-description-more" id="${sectionId}-more" hidden>${descriptionHtml(remainder.join('\n\n'))}</div></div><button class="event-description-toggle" type="button" aria-expanded="false" aria-controls="${sectionId}-more"><span>Read more about this event</span> <b aria-hidden="true">↓</b></button></section>`;
  }
  function eventUrl(c){return `${location.origin}${location.pathname}?event=${encodeURIComponent(c.id)}`;}
  function selectedTicketType(){return form.querySelector('input[name="ticket_product_code"]:checked')?.value||(selectedClass?.booking_format==='BEGINNER_IMPROVER'?'':'CLASS_SOCIAL');}
  const isSundaySession=()=>selectedClass?.special_booking_format==='SUNDAY_SESSIONS';
  function sundayComposition(){
    const selection_code=document.getElementById('sundaySelection').value;
    const values={selection_code,adult_count:Number(document.getElementById('sundayAdults').value||0),child_10_17_count:Number(document.getElementById('sundayOlderChildren').value||0),child_5_9_count:Number(document.getElementById('sundayYoungerChildren').value||0),under_5_count:Number(document.getElementById('sundayUnder5').value||0)};
    values.total_people=values.adult_count+values.child_10_17_count+values.child_5_9_count+values.under_5_count;
    const bundles={FAMILY_1A1C:[1,1,800],FAMILY_1A2C:[1,2,1000],FAMILY_2A1C:[2,1,1300],FAMILY_2A2C:[2,2,1500]};
    values.amount_pence=selection_code==='INDIVIDUAL'?values.adult_count*600+values.child_10_17_count*400+values.child_5_9_count*300:(bundles[selection_code]?.[2]||0)+values.child_10_17_count*100;
    return values;
  }
  function updateSundayComposition(resetBundle=false){
    if(!isSundaySession())return;
    const selection=document.getElementById('sundaySelection').value,bundle={FAMILY_1A1C:[1,1],FAMILY_1A2C:[1,2],FAMILY_2A1C:[2,1],FAMILY_2A2C:[2,2]}[selection];
    const adults=document.getElementById('sundayAdults'),older=document.getElementById('sundayOlderChildren'),younger=document.getElementById('sundayYoungerChildren');
    if(bundle){adults.value=bundle[0];adults.disabled=true;if(resetBundle){older.value=0;younger.value=bundle[1];}older.max=bundle[1];younger.max=bundle[1];}
    else{adults.disabled=false;adults.min=1;if(Number(adults.value)<1)adults.value=1;older.max=10;younger.max=10;}
    const composition=sundayComposition();form.elements.quantity.value=composition.total_people;
    document.getElementById('sundayPriceSummary').textContent=`${composition.total_people} ${composition.total_people===1?'person':'people'} · ${money(composition.amount_pence/100)} total`;
    updateGuestFields();updateTicketChoice();
  }
  function ticketProduct(c,code=selectedTicketType()){return (c.ticket_products||[]).find(product=>product.code===code)||null;}
  function ticketUnitPrice(c,type=selectedTicketType()){const product=ticketProduct(c,type);return product?Number(product.price_pence||0)/100:Number(c.price||0);}
  function productTime(product){
    if(!product)return '';
    if(product.event_type==='CHRISTMAS_HOEDOWN')return 'Arrivals 7:15 pm · Teaching 7:30–8:30 pm · Christmas social · Finish 1:00 am Saturday';
    const shown=value=>/^([01]\d|2[0-3]):[0-5]\d$/.test(String(value||''))?String(value):timeFmt(value);
    if(product.code==='SOCIAL_ONLY')return product.entry_at?`Entry from ${shown(product.entry_at)}`:'';
    if(product.starts_at&&product.ends_at)return product.code==='BEGINNER_IMPROVER_SOCIAL'?`Teaching ${timeFmt(product.starts_at)}–${timeFmt(product.ends_at)} + social afterwards`:`${timeFmt(product.starts_at)}–${timeFmt(product.ends_at)} + social afterwards`;
    return '';
  }
  function updateTicketChoice(){
    if(!selectedClass)return;
    const product=ticketProduct(selectedClass),waitlist=document.getElementById('bookingMode').value==='waitlist';
    const submit=document.getElementById('bookingSubmit');
    document.getElementById('selectedClassMeta').textContent=product?`${dayFmt(selectedClass.starts_at)} · ${venueLabel(selectedClass.venue)} · ${product.label} · ${money(ticketUnitPrice(selectedClass))} per person${productTime(product)?` · ${productTime(product)}`:''}`:`${dateFmt(selectedClass.starts_at)} · ${venueLabel(selectedClass.venue)}`;
    const credit=document.getElementById('classCreditOption');credit.hidden=!product?.class_pass_eligible||credit.dataset.available!=='1';
    const productRequired=selectedClass.booking_format==='BEGINNER_IMPROVER'||selectedClass.event_type==='ANNIVERSARY';
    submit.disabled=!waitlist&&productRequired&&!product;
    submit.textContent=!waitlist&&!product&&productRequired
      ?'Choose a ticket to continue'
      :waitlist?'Join Waiting List':`Continue to Secure Payment — ${money(isSundaySession()?sundayComposition().amount_pence/100:ticketUnitPrice(selectedClass)*Number(form.elements.quantity.value||1))}`;
    appliedPromo=null;showPromoTotals(null);document.getElementById('promoMessage').textContent='';
  }
  function updateGuestFields(){
    const quantity=Math.max(1,Math.min(isSundaySession()?10:4,Number(form.elements.quantity.value)||1));
    const section=document.getElementById('bookingGuestDetails'),box=document.getElementById('bookingGuestFields');
    const prior=new Map([...box.querySelectorAll('[data-guest-place]')].map(row=>[Number(row.dataset.guestPlace),{
      name:row.querySelector('[name$="[name]"]')?.value||'',email:row.querySelector('[name$="[email]"]')?.value||''
    }]));
    section.hidden=quantity===1;
    box.innerHTML=Array.from({length:quantity-1},(_,index)=>{
      const place=index+2,value=prior.get(place)||{};
      return `<fieldset data-guest-place="${place}"><legend>Ticket ${place}</legend><label>Guest name <small>(optional)</small><input name="guest_${place}[name]" maxlength="100" autocomplete="off" value="${esc(value.name||'')}"></label><label>Guest email <small>(optional)</small><input name="guest_${place}[email]" maxlength="160" type="email" autocomplete="off" value="${esc(value.email||'')}"></label></fieldset>`;
    }).join('');
  }
  function submittedGuests(){
    return [...document.querySelectorAll('#bookingGuestFields [data-guest-place]')].map(row=>({
      place_number:Number(row.dataset.guestPlace),
      name:row.querySelector('[name$="[name]"]')?.value.trim()||'',
      email:row.querySelector('[name$="[email]"]')?.value.trim()||''
    })).filter(guest=>guest.name||guest.email);
  }
  async function loadClassCreditOption(c){
    const box=document.getElementById('classCreditOption'),button=document.getElementById('classCreditSubmit'),summary=document.getElementById('classCreditSummary');
    box.hidden=true;box.dataset.available='0';summary.textContent='';
    if(!selectedTicketType())return;
    try{
      const response=await fetch(`/api/member/class-credit-options?class_id=${encodeURIComponent(c.id)}&ticket_product_code=${encodeURIComponent(selectedTicketType())}`,{headers:{Accept:'application/json'},cache:'no-store'});
      if(!response.ok)return;
      const result=await response.json();
      if(!result.can_use_credit)return;
      box.dataset.available='1';
      box.hidden=!ticketProduct(c)?.class_pass_eligible;
      button.textContent=result.class_full?'Join Waiting List — No Credit Used':`Use ${Number(result.credit_cost||1)} Class Credit${Number(result.credit_cost||1)===1?'':'s'}`;
      summary.textContent=`Signed-in member option: ${result.pass.product_name} · ${result.pass.remaining_credits} credit${Number(result.pass.remaining_credits)===1?'':'s'} remaining.`;
    }catch(_){}
  }
  function render(){
    const venue=filter.value;
    const rows=classes.filter(c=>venue==='all'||venueKey(c.venue)===venue);
    grid.innerHTML=rows.length?rows.map(c=>{
      const full=Number(c.spaces_remaining)<1;
      const closed=c.booking_open!==true&&c.waiting_list_open!==true;
      const nearly=Number(c.spaces_remaining)>0&&Number(c.spaces_remaining)<5;
      return `<article class="class-card" id="event-${esc(c.id)}">
        ${c.poster_url?`<div class="class-poster"><img src="${esc(c.poster_url)}" alt="${esc(c.title)} poster" loading="lazy"></div>`:''}
        <div class="class-date"><span>${new Date(c.starts_at).toLocaleDateString('en-GB',{month:'short'}).toUpperCase()}</span><strong>${new Date(c.starts_at).getDate()}</strong></div>
        <div class="class-info">
          <p class="class-venue">${esc(venueLabel(c.venue))}</p><h3>${esc(c.title)}</h3>${c.event_type==='CHRISTMAS_HOEDOWN'?'<p class="social-ticket-note"><strong>Christmas social · one hour of tuition</strong><br>7:30–8:30 pm teaching · finish 1:00 am Saturday</p>':c.event_type==='ANNIVERSARY'&&c.ticket_release?`<p class="anniversary-ticket-release"><strong>${esc(c.ticket_release.name)}</strong> · ${money(c.ticket_release.price_pence/100)} · ${esc(c.ticket_release.remaining)} left in this release${Number.isFinite(Number(c.overall_spaces_remaining))?`<br><span>${esc(c.overall_spaces_remaining)} event places remain overall</span>`:''}</p>`:c.booking_format==='BEGINNER_IMPROVER'?`<p class="social-ticket-note"><strong>Beginner, Improver, Full Evening or Social Only</strong></p>`:Number(c.social_only_enabled)===1?`<p class="social-ticket-note"><strong>Class + Social or Social Only</strong> · Social entry from ${esc(c.social_only_entry_time)}</p>`:''}
          <p>${esc(dateFmt(c.starts_at))}</p><p>${esc(c.location)}</p>
          <div class="class-footer"><span><b>${c.special_booking_format==='SUNDAY_SESSIONS'?'From £3 · Under 5s free':`${money(c.price)} per person`}</b></span>
          <span class="spaces ${nearly?'low':''} ${full?'full':''}">${closed?'Booking closed':full?'Class full':`${c.spaces_remaining} spaces left`}</span></div>
          <div class="class-card-actions"><button type="button" class="button secondary view-event" data-id="${esc(c.id)}">View details</button><button class="button book-class" data-id="${esc(c.id)}" data-mode="${full?'waitlist':'booking'}" ${closed?'disabled aria-disabled="true"':''}>${closed?'Booking closed':full?'Join waiting list':'Book now'}</button></div>
        </div>
      </article>`;
    }).join(''):'<p class="booking-empty">There are no published classes matching this filter yet.</p>';
  }

  function openEventDetails(c){
    const d=document.getElementById('eventDetailsDialog'),box=document.getElementById('eventDetailsContent'); if(!d||!box)return;
    const full=Number(c.spaces_remaining)<1; const closed=c.booking_open!==true&&c.waiting_list_open!==true; const url=eventUrl(c);
    const availability=closed?'Booking closed':c.event_type==='ANNIVERSARY'?(full?'Event full':`${esc(c.spaces_remaining)} tickets available in the current release`):(full?'Class full':`${esc(c.spaces_remaining)} spaces left`);
    const overall=c.event_type==='ANNIVERSARY'&&Number.isFinite(Number(c.overall_spaces_remaining))?Number(c.overall_spaces_remaining):null;
    const anniversaryReleases=c.event_type==='ANNIVERSARY'?(c.releases||[]):[];
    const releaseLadder=anniversaryReleases.length?`<div class="anniversary-release-ladder" aria-label="Anniversary ticket releases"><p class="eyebrow">Ticket release schedule</p>${anniversaryReleases.map(release=>{const current=release.id===c.ticket_release?.id;return `<div class="anniversary-release-row ${current?'is-current':'is-upcoming'}"><span><strong>${esc(release.name)}</strong><small>${current?'Available now':'Coming next'}</small></span><b>${money(Number(release.price_pence)/100)}</b>${current?`<em>${esc(release.remaining)} left in this release</em>`:'<em>Opens automatically after the current release</em>'}</div>`;}).join('')}<p class="anniversary-capacity-note"><strong>${esc(overall)} places remain across the whole event.</strong> Release availability is shown separately above.</p></div>`:'';
    const crossesMidnight=c.ends_at&&new Date(c.ends_at).toLocaleDateString('en-GB',{timeZone:'Europe/London'})!==new Date(c.starts_at).toLocaleDateString('en-GB',{timeZone:'Europe/London'});
    const schedule=`${dayFmt(c.starts_at)} · ${timeFmt(c.starts_at)}${c.ends_at?`–${timeFmt(c.ends_at)}${crossesMidnight?' (next day)':''}`:''}`;
    const products=(c.ticket_products||[]).map(product=>`${esc(product.label)} ${money(Number(product.price_pence)/100)}${productTime(product)?` · ${esc(productTime(product))}`:''}`).join('<br>');
    const posters=[c.poster_url&&{url:c.poster_url,label:`${c.title} event poster`},c.promo_poster_url&&{url:c.promo_poster_url,label:`${c.title} promotional poster`}].filter(Boolean);
    const posterGallery=posters.length?`<div class="event-detail-poster-gallery ${posters.length>1?'has-two-posters':''}">${posters.map(poster=>`<a class="event-detail-poster-shell" href="${esc(poster.url)}" target="_blank" rel="noopener" aria-label="Open ${esc(poster.label)} at full size"><img class="event-detail-poster" src="${esc(poster.url)}" alt="${esc(poster.label)}"></a>`).join('')}</div>`:'';
    const halloweenVideoUrl=window.BOOT_SCOOTIN_HALLOWEEN_VIDEO_URL||'';
    const halloweenVideo=String(c.id)==='4a5fe2de-52ab-44f5-a0c5-187cd58a13a2'&&halloweenVideoUrl?`<section class="event-halloween-video" aria-labelledby="eventHalloweenVideoTitle"><h3 id="eventHalloweenVideoTitle">👻 Take a sneak peek at our Halloween Hoedown!</h3><video controls playsinline preload="none" poster="dead-or-dancing-golden-ticket.png" aria-label="Halloween Hoedown promotional video"><source src="${esc(halloweenVideoUrl)}" type="video/mp4"></video><div class="event-halloween-prize"><strong>🏆 Dead or Dancing Golden Ticket</strong><span>Win 12 FREE Boot Scootin’ line dancing classes!</span><span>Worth £72, valid for four months from activation.</span><span>Awarded to the Best Dressed Competition winner.</span></div><button class="button book-class event-book" type="button" data-id="${esc(c.id)}">🎟️ Book your Halloween tickets</button></section>`:'';
    const media=posterGallery||halloweenVideo?`<div class="event-detail-media">${posterGallery}${halloweenVideo}</div>`:'';
    box.innerHTML=`<div class="event-detail-body ${media?'has-poster':''}">${media}<div class="event-detail-copy"><p class="eyebrow">${esc(venueLabel(c.venue))}</p><h2>${esc(c.title)}</h2><p class="event-detail-meta"><strong>${esc(schedule)}</strong><br>${esc(venueLabel(c.venue))}${c.location?` · ${esc(c.location)}`:''}<br>${availability}</p>${c.event_type==='ANNIVERSARY'&&c.ticket_release?`<div class="anniversary-public-release"><strong>Current release: ${esc(c.ticket_release.name)}</strong><span>${money(c.ticket_release.price_pence/100)} per ticket · ${esc(c.ticket_release.remaining)} tickets remain in this release</span></div>${releaseLadder}`:products?`<div class="anniversary-public-release"><strong>Ticket options</strong><span>${products}</span></div>`:''}${(c.ticket_products||[]).some(product=>product.class_pass_eligible)?`<p class="event-class-pass-note"><strong>Class Pass available on eligible ticket options.</strong> Social Only is not included.</p>`:''}<div class="event-detail-actions">${closed?'':`<button class="button book-class event-book" data-id="${esc(c.id)}" data-mode="${full?'waitlist':'booking'}">${full?'Join waiting list':'Book now'}</button>`}<button type="button" class="button secondary copy-event-link" data-url="${esc(url)}">Copy event link</button></div><p class="event-share-note">Use this event link on social posts, posters and flyers. A QR code can point to this exact link.</p></div></div>${eventDescriptionMarkup(c.public_notes,c.id)}`;
    box.querySelector('.event-description-toggle')?.addEventListener('click',event=>{
      const button=event.currentTarget,more=document.getElementById(button.getAttribute('aria-controls'));
      const expanded=button.getAttribute('aria-expanded')==='true';
      button.setAttribute('aria-expanded',String(!expanded));
      if(more)more.hidden=expanded;
      button.querySelector('span').textContent=expanded?'Read more about this event':'Show less';
      button.querySelector('b').textContent=expanded?'↓':'↑';
    });
    if(typeof d.showModal==='function')d.showModal();
  }

  async function load(){
    try{
      const r=await fetch('/api/classes',{headers:{Accept:'application/json'},cache:'no-store'});
      const data=await r.json();if(!r.ok)throw new Error(data.error||'Classes could not be loaded.');
      classes=Array.isArray(data)?data:[];
      status.hidden=true;
    }catch(e){
      classes=[];
      status.hidden=false;
      status.textContent='The live class register is temporarily unavailable. Please try again shortly or email bookings@bootscootinlinedancing.co.uk.';
    }
    filter.innerHTML='<option value="all">All venues</option>';
    [...new Map(classes.map(c=>[venueKey(c.venue),venueLabel(c.venue)])).entries()].forEach(([key,label])=>{
      const option=document.createElement('option');option.value=key;option.textContent=label;filter.append(option);
    });
    render();
    const requested=new URLSearchParams(location.search).get('event');
    if(requested){const c=classes.find(item=>String(item.id)===requested);if(c)setTimeout(()=>{document.getElementById(`event-${CSS.escape(String(c.id))}`)?.scrollIntoView({block:'center'});if(new URLSearchParams(location.search).get('book')==='1'){document.querySelector(`.class-card .book-class[data-id="${CSS.escape(String(c.id))}"]`)?.click();}else openEventDetails(c);},80);}
  }

  async function loadClassPassDiscovery(){
    const box=document.getElementById('classPassProducts');if(!box)return;
    try{
      const response=await fetch('/api/class-pass-products',{headers:{Accept:'application/json'},cache:'no-store'});
      const products=await response.json();if(!response.ok||!Array.isArray(products))throw new Error('Unavailable');
      box.innerHTML=products.map(product=>`<strong>${esc(product.name)} — ${money(Number(product.price_pence)/100)}<small>${Number(product.credits)} classes · ${Number(product.validity_days)} days · one-off payment</small></strong>`).join('');
    }catch(_){box.textContent='Sign in to Member Zone to view current Class Pass options.';}
  }

  grid.addEventListener('click',event=>{
    const detail=event.target.closest('.view-event');
    if(detail){const c=classes.find(item=>item.id===detail.dataset.id);if(c)openEventDetails(c);return;}
    const button=event.target.closest('.book-class');if(!button)return;
    const c=classes.find(item=>item.id===button.dataset.id);if(!c)return;
    if(c.booking_open!==true&&c.waiting_list_open!==true)return;
    selectedClass=c;appliedPromo=null;
    const waitlist=button.dataset.mode==='waitlist';
    document.getElementById('classId').value=c.id;
    document.getElementById('bookingMode').value=waitlist?'waitlist':'booking';
    document.getElementById('bookingDialogKicker').textContent=waitlist?'Join the waiting list':'Book your place';
    document.getElementById('selectedClassName').textContent=c.title;
    dialog.dataset.eventType=c.event_type||'';
    form.reset();
    document.getElementById('extraPromoCodes')?.replaceChildren();
    updateGuestFields();
    document.getElementById('promoMessage').textContent='';document.getElementById('promoTotals').hidden=true;
    document.getElementById('classId').value=c.id;
    document.getElementById('bookingMode').value=waitlist?'waitlist':'booking';
    const picker=document.getElementById('ticketTypePicker'),choices=document.getElementById('ticketProductChoices'),products=c.ticket_products||[];
    const sundayPicker=document.getElementById('sundaySessionPicker'),sunday=c.special_booking_format==='SUNDAY_SESSIONS';
    sundayPicker.hidden=!sunday;
    form.elements.quantity.closest('label').hidden=sunday;
    [...form.elements.quantity.options].forEach(option=>{if(Number(option.value)>4){option.disabled=!sunday;option.hidden=!sunday;}});
    document.getElementById('promoBox').hidden=sunday||c.event_type==='CHRISTMAS_HOEDOWN';
    const showSingleAnniversaryProduct=['ANNIVERSARY','CHRISTMAS_HOEDOWN'].includes(c.event_type)&&products.length===1;
    picker.hidden=sunday||products.length===0||(!showSingleAnniversaryProduct&&products.length<2&&c.booking_format!=='BEGINNER_IMPROVER');
    choices.innerHTML=products.map((product,index)=>`<label class="ticket-product-card"><input type="radio" name="ticket_product_code" value="${esc(product.code)}" ${c.booking_format!=='BEGINNER_IMPROVER'&&index===0?'checked':''} required><span>${product.badge?`<em>${esc(product.badge)}</em>`:''}<strong>${esc(product.label)} — ${money(Number(product.price_pence)/100)}</strong><small>${esc(productTime(product))}</small><small>${esc(product.description||'')}</small>${product.class_pass_eligible?'<b>Class Pass eligible</b>':''}</span></label>`).join('');
    choices.querySelectorAll('input').forEach(input=>input.addEventListener('change',()=>{updateTicketChoice();loadClassCreditOption(c);}));
    document.getElementById('bookingSubmit').textContent=waitlist?'Join Waiting List':'Continue to Secure Payment';
    document.getElementById('waitlistAcceptFewer').hidden=!waitlist;
    updateTicketChoice();
    if(sunday)updateSundayComposition(true);
    dialog.showModal();
    creditOperationId=crypto.randomUUID();
    loadClassCreditOption(c);
  });

  document.getElementById('closeEventDetails')?.addEventListener('click',()=>document.getElementById('eventDetailsDialog')?.close());
  document.getElementById('eventDetailsDialog')?.addEventListener('click',event=>{
    const copy=event.target.closest('.copy-event-link');
    if(copy){navigator.clipboard?.writeText(copy.dataset.url).then(()=>{copy.textContent='Link copied ✓';setTimeout(()=>copy.textContent='Copy event link',1600);});return;}
    const book=event.target.closest('.event-book');
    if(book){document.getElementById('eventDetailsDialog')?.close();const proxy=document.querySelector(`.class-card .book-class[data-id="${CSS.escape(book.dataset.id)}"]`);proxy?.click();}
  });
  document.getElementById('closeBooking').onclick=()=>dialog.close();
  filter.onchange=render;
  document.getElementById('classCreditSubmit').addEventListener('click',async()=>{
    if(!selectedClass||!creditOperationId)return;
    const button=document.getElementById('classCreditSubmit'),msg=document.getElementById('formMessage');
    button.disabled=true;msg.textContent='Using your class credit…';
    try{
      const response=await fetch('/api/member/class-credit-booking',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({class_id:selectedClass.id,ticket_product_code:selectedTicketType(),operation_id:creditOperationId})});
      const result=await response.json();if(!response.ok)throw new Error(result.error||'Your class credit could not be used.');
      location.href=`booking-confirmation.html?reference=${encodeURIComponent(result.reference||'')}&token=${encodeURIComponent(result.secure_token||'')}&customer=${encodeURIComponent(result.customer_token||'')}`;
    }catch(error){msg.textContent=error.message;button.disabled=false;}
  });


  function showPromoTotals(result){
    const box=document.getElementById('promoTotals');
    if(!result){box.hidden=true;box.innerHTML='';return;}
    box.innerHTML=`<strong><span>Original total</span><span>${money(result.subtotal_pence/100)}</span></strong><strong class="promo-success"><span>${esc(result.promotion_name||'Discount')}</span><span>−${money(result.discount_pence/100)}</span></strong><strong><span>Total to pay</span><span>${money(result.total_pence/100)}</span></strong>`;
    if(result.discounts)box.innerHTML=`<strong><span>Original total</span><span>${money(result.subtotal_pence/100)}</span></strong>`+result.discounts.map((item,index)=>`<strong class="promo-success"><span>Complimentary admission ${index+1}</span><span>−${money(item.discount_pence/100)}</span></strong>`).join('')+`<strong><span>Total to pay</span><span>${money(result.total_pence/100)}</span></strong>`;
    box.hidden=false;
  }
  const extraPromo=document.getElementById('extraPromoCodes');
  const promoList=()=>[document.getElementById('promoCode'),...extraPromo.querySelectorAll('input')].map(input=>input.value.trim()).filter(Boolean);
  document.getElementById('addPromoCode').addEventListener('click',()=>{
    if(extraPromo.children.length>=3)return;
    const label=document.createElement('label'), input=document.createElement('input');
    label.textContent='Additional complimentary code ';
    input.maxLength=48;input.autocomplete='off';label.append(input);extraPromo.append(label);input.focus();
    input.addEventListener('input',()=>{appliedPromo=null;showPromoTotals(null);});
  });
  async function applyPromo(){
    const code=document.getElementById('promoCode').value.trim();
    const msg=document.getElementById('promoMessage');
    if(!code){appliedPromo=null;showPromoTotals(null);msg.textContent='Enter a promo or reward code.';msg.className='form-message promo-error';return;}
    if(!selectedClass){msg.textContent='Choose a class first.';return;}
    const email=form.elements.email.value.trim();
    if(!email){msg.textContent='Enter your email address first. Personal birthday and loyalty codes are linked to your email.';msg.className='form-message promo-error';return;}
    const button=document.getElementById('applyPromo');button.disabled=true;msg.textContent='Checking code…';
    try{
      const codes=promoList();
      const r=await fetch('/api/promotions/validate',{method:'POST',headers:{'content-type':'application/json',Accept:'application/json'},body:JSON.stringify({code,...(codes.length>1?{promo_codes:codes}:{}),email,classId:selectedClass.id,quantity:Number(form.elements.quantity.value||1),ticket_product_code:selectedTicketType()})});
      const out=await readApiJson(r,'promotion-validation','This code could not be checked. Please try again.');if(!r.ok)throw new Error(out.error||'This code could not be applied.');
      appliedPromo=out;if(out.code)document.getElementById('promoCode').value=out.code;msg.textContent=`✓ ${out.promotion_name} applied`;msg.className='form-message promo-success';showPromoTotals(out);
    }catch(error){appliedPromo=null;showPromoTotals(null);msg.textContent=error.message;msg.className='form-message promo-error';}
    finally{button.disabled=false;}
  }
  document.getElementById('applyPromo').addEventListener('click',applyPromo);
  form.elements.quantity.addEventListener('change',()=>{updateGuestFields();if(appliedPromo)applyPromo();updateTicketChoice();});
  form.elements.email.addEventListener('change',()=>{if(appliedPromo)applyPromo();});

  form.addEventListener('submit',async event=>{
    event.preventDefault();if(!form.reportValidity())return;
    const msg=document.getElementById('formMessage');
    const button=document.getElementById('bookingSubmit');
    button.disabled=true;msg.textContent='Securing your place…';
    const data=Object.fromEntries(new FormData(form));
    const codes=promoList();if(codes.length>1&&!isSundaySession())data.promo_codes=codes;
    if(isSundaySession()){
      const composition=sundayComposition();
      if(composition.adult_count<1){msg.textContent='Sunday Sessions bookings must include at least one responsible adult.';button.disabled=false;document.getElementById('sundayAdults').focus();return;}
      data.quantity=composition.total_people;
      data.sunday_session={selection_code:composition.selection_code,adult_count:composition.adult_count,child_10_17_count:composition.child_10_17_count,child_5_9_count:composition.child_5_9_count,under_5_count:composition.under_5_count};
      delete data.promo_code;
    }
    data.guests=submittedGuests();
    data.terms_accepted=Boolean(data.terms);
    data.marketing_consent=Boolean(data.marketing_consent);
    try{
      const r=await fetch('/api/class-reservations',{method:'POST',headers:{'Content-Type':'application/json',Accept:'application/json'},body:JSON.stringify(data)});
      const out=await readApiJson(r,'class-reservation',bookingFailureMessage);if(!r.ok)throw new Error(out.error||'Booking could not be created.');
      if(out.checkout_url){
        location.href=out.checkout_url;
        return;
      }
      location.href=`booking-confirmation.html?reference=${encodeURIComponent(out.reference)}&token=${encodeURIComponent(out.secure_token||'')}&customer=${encodeURIComponent(out.customer_token||'')}`;
    }catch(e){msg.textContent=(e&&e.message&&e.message!=='The string did not match the expected pattern.')?e.message:bookingFailureMessage;button.disabled=false;}
  });

  document.getElementById('sundaySelection')?.addEventListener('change',()=>updateSundayComposition(true));
  ['sundayAdults','sundayOlderChildren','sundayYoungerChildren','sundayUnder5'].forEach(id=>document.getElementById(id)?.addEventListener('change',()=>updateSundayComposition(false)));

  load();loadClassPassDiscovery();
})();
