const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{'content-type':'application/json; charset=utf-8','cache-control':'no-store'}});
const clean=(value,max=200)=>String(value??'').trim().slice(0,max);
const email=value=>clean(value,160).toLowerCase();
const emailOk=value=>/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
const escape=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const hex=bytes=>[...new Uint8Array(bytes)].map(byte=>byte.toString(16).padStart(2,'0')).join('');
const newToken=()=>hex(crypto.getRandomValues(new Uint8Array(32)));
const hash=async value=>hex(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value)));

const gbp=pence=>new Intl.NumberFormat('en-GB',{style:'currency',currency:'GBP'}).format(Number(pence)/100);
const dateRange=row=>String(row.event_dates||'').split(' / ').filter(Boolean).map(date=>new Intl.DateTimeFormat('en-GB',{dateStyle:'long',timeZone:'Europe/London'}).format(new Date(date+'T12:00:00Z'))).join(' / ');
const eventDetail=(row,quantity,price)=>[row.event_title,dateRange(row),row.venue_name,`${row.product_name} · ${quantity} ticket(s) · ${gbp(quantity*price)} total`].filter(Boolean).join(' — ');
async function productForJoin(env,requestedId){return env.BOOKINGS_DB.prepare(`SELECT requested.name requested_name,target.id product_id,target.name product_name,target.price_pence,target.max_per_checkout,target.event_id,e.venue_name,e.artwork_url,(SELECT group_concat(event_date,' / ') FROM (SELECT event_date FROM special_event_days WHERE event_id=e.id ORDER BY event_date)) event_dates,e.title event_title,e.slug FROM special_event_ticket_products requested JOIN special_event_waitlist_settings s ON s.product_id=requested.id AND s.enabled=1 JOIN special_event_ticket_products target ON target.id=COALESCE(s.target_product_id,requested.id) JOIN special_events e ON e.id=target.event_id WHERE requested.id=? AND target.product_type='ADMISSION' AND e.status='PUBLISHED'`).bind(requestedId).first();}

export async function publicEventWaitlist(request,env,sendEmail,renderEmail){
  const url=new URL(request.url);
  try{
    if(request.method==='POST'){
      if(request.headers.get('origin')!==url.origin)return json({error:'This request could not be verified.'},403);
      const body=await request.json().catch(()=>null),name=clean(body?.name,120),contact=email(body?.email),quantity=Number(body?.quantity),accepts=body?.accepts_fewer===true?1:0,product=await productForJoin(env,clean(body?.product_id,120));
      if(!name||!emailOk(contact)||!Number.isInteger(quantity)||quantity<1||quantity>20)return json({error:'Enter your full name, email and requested ticket quantity.'},400);
      if(!product)return json({error:'A waiting list is not enabled for this ticket.'},409);
      if(quantity>Math.min(20,Number(product.max_per_checkout)||20))return json({error:'That quantity is above the ticket limit.'},400);
      const raw=newToken(),id=crypto.randomUUID();
      try{await env.BOOKINGS_DB.batch([
        env.BOOKINGS_DB.prepare(`INSERT INTO special_event_waitlist_entries(id,product_id,customer_name,customer_email,requested_quantity,accepts_fewer,manage_token_hash) VALUES(?,?,?,?,?,?,?)`).bind(id,product.product_id,name,contact,quantity,accepts,await hash(raw)),
        env.BOOKINGS_DB.prepare(`INSERT INTO special_event_waitlist_audit(id,entry_id,product_id,action,actor,reason,metadata_json) VALUES(?,?,?,'JOINED','CUSTOMER','Customer joined the ticket queue.',?)`).bind(crypto.randomUUID(),id,product.product_id,JSON.stringify({requested_quantity:quantity,accepts_fewer:Boolean(accepts)}))
      ]);}catch(error){if(/unique/i.test(String(error?.message||error)))return json({error:'This email already has an active request for that ticket.'},409);throw error;}
      const manageUrl=`${url.origin}/event-waiting-list.html?token=${raw}`,subject=`You’re on the ${product.event_title} waiting list`;
      const content={heading:'You’re on the waiting list! 🤠',greeting:`Hi ${name},`,paragraphs:['Joining is free and does not guarantee admission. If we can offer you tickets, we’ll email a private invitation with 24 hours to book.','Come for the steps, stay for the good times!'],detail:eventDetail(product,quantity,product.price_pence),buttons:[{label:'Manage My Waiting List',href:manageUrl}],artwork:product.artwork_url};
      const html=renderEmail?renderEmail(content):`<h1>${escape(content.heading)}</h1><p>${escape(content.detail)}</p><a href="${escape(manageUrl)}">Manage My Waiting List</a>`;
      let emailStatus='accepted';try{await sendEmail(contact,subject,html,`Hi ${name},\n\nYou are on the waiting list for ${product.product_name}. Joining does not guarantee admission. Manage your request: ${manageUrl}`,{idempotencyKey:`waitlist-join-${id}`});}catch(error){emailStatus='retry_required';console.error('WAITLIST_CONFIRMATION_FAILED',id,error?.message||error);}
      return json({ok:true,status:'WAITING',email_status:emailStatus,manage_url:manageUrl},201);
    }
    const raw=clean(url.searchParams.get('token'),128);if(!raw)return json({error:'Management link is incomplete.'},400);
    if(request.method==='GET'){
      const row=await env.BOOKINGS_DB.prepare(`SELECT w.id,w.status,w.requested_quantity,w.accepts_fewer,w.joined_at,p.name product_name,e.title event_title,(SELECT COUNT(*)+1 FROM special_event_waitlist_entries q WHERE q.product_id=w.product_id AND q.status='WAITING' AND q.seq<w.seq) queue_position,o.status offer_status,o.expires_at,o.offered_quantity FROM special_event_waitlist_entries w JOIN special_event_ticket_products p ON p.id=w.product_id JOIN special_events e ON e.id=p.event_id LEFT JOIN special_event_waitlist_offers o ON o.entry_id=w.id WHERE w.manage_token_hash=?`).bind(await hash(raw)).first();
      return row?json({ok:true,entry:row}):json({error:'This waiting-list link is invalid or expired.'},404);
    }
    if(request.method==='DELETE'){
      if(request.headers.get('origin')!==url.origin)return json({error:'This request could not be verified.'},403);
      const row=await env.BOOKINGS_DB.prepare(`SELECT id,product_id,status FROM special_event_waitlist_entries WHERE manage_token_hash=?`).bind(await hash(raw)).first();if(!row)return json({error:'This waiting-list link is invalid.'},404);
      if(row.status==='WITHDRAWN')return json({ok:true,status:'WITHDRAWN'});
      const results=await env.BOOKINGS_DB.batch([
        env.BOOKINGS_DB.prepare(`UPDATE special_event_waitlist_offers SET status='WITHDRAWN',dispatch_payload=NULL WHERE entry_id=? AND status IN ('APPROVED','SENT') AND NOT EXISTS(SELECT 1 FROM special_event_bookings WHERE hold_id=special_event_waitlist_offers.hold_id AND status IN ('PENDING','PAID'))`).bind(row.id),
        env.BOOKINGS_DB.prepare(`UPDATE special_event_waitlist_entries SET status='WITHDRAWN',updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='WAITING'`).bind(row.id)
      ]);
      if(!results.some(result=>Number(result.meta?.changes)))return json({error:'This request cannot be withdrawn while a checkout is pending or after it has been closed.'},409);
      await env.BOOKINGS_DB.prepare(`INSERT INTO special_event_waitlist_audit(id,entry_id,product_id,action,actor,reason) VALUES(?,?,?,'WITHDRAWN','CUSTOMER','Customer left the waiting list.')`).bind(crypto.randomUUID(),row.id,row.product_id).run();
      return json({ok:true,status:'WITHDRAWN'});
    }
    return json({error:'Method not allowed.'},405);
  }catch(error){console.error('EVENT_WAITLIST_ERROR',error);return json({error:'The waiting-list request could not be completed safely.'},500);}
}

export async function publicEventWaitlistOffer(request,env,services){
  await expireEventWaitlistOffers(env);
  const url=new URL(request.url),body=request.method==='POST'?await request.json().catch(()=>null):null,raw=clean(body?.token||url.searchParams.get('token'),128);if(!raw)return json({error:'This private invitation is incomplete.'},400);
  const digest=await hash(raw),offer=await env.BOOKINGS_DB.prepare(`SELECT o.*,w.customer_name,w.customer_email,w.product_id,p.code,p.name product_name,p.price_pence,p.is_junior,e.slug,e.title event_title FROM special_event_waitlist_offers o JOIN special_event_waitlist_entries w ON w.id=o.entry_id JOIN special_event_ticket_products p ON p.id=w.product_id JOIN special_events e ON e.id=p.event_id WHERE o.token_hash=?`).bind(digest).first();
  if(!offer||!['SENT','CHECKOUT'].includes(offer.status)||String(offer.expires_at)<=new Date().toISOString())return json({error:'This private offer is invalid, expired or already used.'},410);
  if(request.method==='GET')return json({ok:true,offer:{event_title:offer.event_title,product_name:offer.product_name,quantity:offer.offered_quantity,price_pence:offer.price_pence,is_junior:offer.is_junior,expires_at:offer.expires_at}});
  if(request.method!=='POST'||request.headers.get('origin')!==url.origin)return json({error:'This request could not be verified.'},403);
  if(email(body.email)!==email(offer.customer_email)||Number(body.quantity)!==Number(offer.offered_quantity))return json({error:'This private offer belongs to another customer or quantity.'},403);
  if(body.action==='RELEASE'){
    const released=await env.BOOKINGS_DB.prepare(`UPDATE special_event_waitlist_offers SET status='WITHDRAWN' WHERE id=? AND status='SENT' AND NOT EXISTS(SELECT 1 FROM special_event_bookings WHERE hold_id=? AND status IN ('PENDING','PAID'))`).bind(offer.id,offer.hold_id).run();
    return Number(released.meta?.changes)?json({ok:true}):json({error:'The reservation cannot be released after checkout has started.'},409);
  }
  const reserved=new Request(request.url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({...body,slug:offer.slug,product_code:offer.code,name:clean(body.name,120)||offer.customer_name,email:offer.customer_email,quantity:Number(offer.offered_quantity),idempotency_key:`waitlist-offer:${offer.id}`})});
  return services.reserve(reserved,env,{waitingHold:{hold_id:offer.hold_id,expires_at:offer.expires_at,product_id:offer.product_id,token_hash:digest}});
}

export async function adminEventWaitlist(request,env,admin,services={}){
  const actor=email(admin?.email)||'hq',url=new URL(request.url);
  await expireEventWaitlistOffers(env);
  if(request.method==='GET'){
    const eventId=clean(url.searchParams.get('event_id'),120),[result,audit]=await Promise.all([env.BOOKINGS_DB.prepare(`SELECT w.id,w.product_id,w.customer_name,w.customer_email,w.requested_quantity,w.accepts_fewer,w.status,w.joined_at,p.name product_name,e.title event_title,(SELECT COUNT(*)+1 FROM special_event_waitlist_entries q WHERE q.product_id=w.product_id AND q.status='WAITING' AND q.seq<w.seq) queue_position,s.authorised_inventory,o.status offer_status,o.expires_at,o.offered_quantity FROM special_event_waitlist_entries w JOIN special_event_ticket_products p ON p.id=w.product_id JOIN special_events e ON e.id=p.event_id JOIN special_event_waitlist_settings s ON s.product_id=w.product_id LEFT JOIN special_event_waitlist_offers o ON o.entry_id=w.id WHERE (?='' OR e.id=?) ORDER BY w.product_id,w.seq LIMIT 1000`).bind(eventId,eventId).all(),env.BOOKINGS_DB.prepare(`SELECT a.entry_id,a.product_id,a.action,a.actor,a.reason,a.created_at FROM special_event_waitlist_audit a JOIN special_event_ticket_products p ON p.id=a.product_id WHERE (?='' OR p.event_id=?) ORDER BY a.created_at DESC LIMIT 1000`).bind(eventId,eventId).all()]);return json({entries:result.results||[],audit:audit.results||[]});
  }
  if(request.method!=='POST')return json({error:'Method not allowed.'},405);const body=await request.json().catch(()=>null),action=clean(body?.action,40),reason=clean(body?.reason,500);if(!reason)return json({error:'An audit reason is required.'},400);
  if(action==='AUTHORISE_INVENTORY'){const productId=clean(body.product_id,120),quantity=Number(body.quantity);if(!Number.isInteger(quantity)||quantity<1||quantity>100)return json({error:'Enter a valid cancellation quantity.'},400);await env.BOOKINGS_DB.batch([env.BOOKINGS_DB.prepare(`UPDATE special_event_waitlist_settings SET authorised_inventory=authorised_inventory+?,updated_by=?,updated_at=CURRENT_TIMESTAMP WHERE product_id=? AND enabled=1`).bind(quantity,actor,productId),env.BOOKINGS_DB.prepare(`INSERT INTO special_event_waitlist_audit(id,product_id,action,actor,reason,metadata_json) VALUES(?,?,'INVENTORY_AUTHORISED',?,?,?)`).bind(crypto.randomUUID(),productId,actor,reason,JSON.stringify({quantity}))]);return json({ok:true});}
  if(action==='OFFER'){
    const entry=await env.BOOKINGS_DB.prepare(`SELECT w.*,p.event_id,p.price_pence FROM special_event_waitlist_entries w JOIN special_event_ticket_products p ON p.id=w.product_id WHERE w.id=? AND w.status='WAITING'`).bind(clean(body.entry_id,120)).first();if(!entry)return json({error:'That entry is no longer waiting.'},409);
    const quantity=Number(body.quantity||entry.requested_quantity);if(!Number.isInteger(quantity)||quantity<1||quantity>entry.requested_quantity||(!entry.accepts_fewer&&quantity!==entry.requested_quantity))return json({error:'Offer quantity does not match the request.'},400);
    const earlier=await env.BOOKINGS_DB.prepare(`SELECT id FROM special_event_waitlist_entries WHERE product_id=? AND status='WAITING' AND seq<? LIMIT 1`).bind(entry.product_id,entry.seq).first();if(earlier&&!clean(body.override_reason,500))return json({error:'An earlier customer is waiting. An override reason is required.'},409);
    const id=crypto.randomUUID(),holdId=`wait-${id}`,expiresAt=new Date(Date.now()+24*60*60*1000).toISOString();await env.BOOKINGS_DB.batch([env.BOOKINGS_DB.prepare(`INSERT INTO special_event_holds(id,event_id,product_id,customer_email,quantity,amount_pence,competition_quantity,status,expires_at,idempotency_key) VALUES(?,?,?,?,?,?,0,'ACTIVE',?,?)`).bind(holdId,entry.event_id,entry.product_id,entry.customer_email,quantity,entry.price_pence*quantity,expiresAt,`waitlist-offer:${id}`),env.BOOKINGS_DB.prepare(`INSERT INTO special_event_hold_days(hold_id,day_id,places) SELECT ?,pd.day_id,?*pd.places_per_ticket FROM special_event_product_days pd WHERE pd.product_id=?`).bind(holdId,quantity,entry.product_id),env.BOOKINGS_DB.prepare(`INSERT INTO special_event_waitlist_offers(id,entry_id,hold_id,offered_quantity,token_hash,approved_by,expires_at) VALUES(?,?,?,?,?,?,?)`).bind(id,entry.id,holdId,quantity,await hash(newToken()),actor,expiresAt),env.BOOKINGS_DB.prepare(`INSERT INTO special_event_waitlist_audit(id,entry_id,product_id,action,actor,reason,metadata_json) VALUES(?,?,?,'OFFER_APPROVED',?,?,?)`).bind(crypto.randomUUID(),entry.id,entry.product_id,actor,reason,JSON.stringify({quantity,expires_at:expiresAt}))]);return json({ok:true,status:'APPROVED'});
  }
  if(action==='DISPATCH'){
    const offer=await env.BOOKINGS_DB.prepare(`SELECT o.*,w.customer_name,w.customer_email,p.name product_name,h.amount_pence,e.venue_name,e.artwork_url,(SELECT group_concat(event_date,' / ') FROM (SELECT event_date FROM special_event_days WHERE event_id=e.id ORDER BY event_date)) event_dates,e.title event_title FROM special_event_waitlist_offers o JOIN special_event_holds h ON h.id=o.hold_id JOIN special_event_waitlist_entries w ON w.id=o.entry_id JOIN special_event_ticket_products p ON p.id=w.product_id JOIN special_events e ON e.id=p.event_id WHERE o.entry_id=? AND o.status='APPROVED' AND o.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')`).bind(clean(body.entry_id,120)).first();if(!offer||!services.sendEmail)return json({error:'That approved offer is unavailable.'},409);
    const expiresAt=new Date(Date.now()+24*60*60*1000).toISOString(),raw=newToken();
    await env.BOOKINGS_DB.batch([
      env.BOOKINGS_DB.prepare(`UPDATE special_event_waitlist_offers SET token_hash=?,dispatch_payload=?,expires_at=? WHERE id=? AND status='APPROVED' AND dispatch_payload IS NULL`).bind(await hash(raw),`${url.origin}/event-waiting-list-offer.html?token=${raw}`,expiresAt,offer.id),
      env.BOOKINGS_DB.prepare(`UPDATE special_event_holds SET expires_at=(SELECT expires_at FROM special_event_waitlist_offers WHERE id=?) WHERE id=? AND status='ACTIVE'`).bind(offer.id,offer.hold_id)
    ]);
    const dispatch=await env.BOOKINGS_DB.prepare(`SELECT dispatch_payload,expires_at FROM special_event_waitlist_offers WHERE id=? AND status='APPROVED' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')`).bind(offer.id).first();
    if(!dispatch?.dispatch_payload)return json({error:'That approved offer is unavailable.'},409);
    const offerUrl=dispatch.dispatch_payload;
    const subject=`Your private ${offer.event_title} ticket offer`;
    const deadline=new Intl.DateTimeFormat('en-GB',{dateStyle:'full',timeStyle:'short',timeZone:'Europe/London'}).format(new Date(dispatch.expires_at));
    const content={heading:'Your tickets are reserved',greeting:`Hi ${offer.customer_name},`,paragraphs:[`Start checkout by ${deadline} (UK time) using the secure link below.`,'Come for the steps, stay for the good times!'],detail:eventDetail(offer,offer.offered_quantity,offer.amount_pence/offer.offered_quantity),buttons:[{label:'SECURE YOUR TICKET',href:offerUrl},{label:'Release reservation',href:offerUrl+'&release=1',secondary:true}],artwork:offer.artwork_url};
    const html=services.renderEmail?services.renderEmail(content):`<h1>${escape(content.heading)}</h1><p>${escape(content.detail)}</p><a href="${escape(offerUrl)}">SECURE YOUR TICKET</a>`;
    await services.sendEmail(offer.customer_email,subject,html,`Your private 24-hour offer: ${offerUrl}`,{idempotencyKey:`waitlist-offer-${offer.id}`});await env.BOOKINGS_DB.batch([env.BOOKINGS_DB.prepare(`UPDATE special_event_waitlist_offers SET status='SENT',sent_at=CURRENT_TIMESTAMP,dispatch_payload=NULL WHERE id=? AND status='APPROVED'`).bind(offer.id),env.BOOKINGS_DB.prepare(`INSERT INTO special_event_waitlist_audit(id,entry_id,product_id,action,actor,reason) SELECT ?,w.id,w.product_id,'OFFER_SENT',?,? FROM special_event_waitlist_entries w WHERE w.id=? AND changes()=1`).bind(crypto.randomUUID(),actor,reason,offer.entry_id)]);return json({ok:true,status:'SENT'});
  }
  return json({error:'Unsupported waiting-list action.'},400);
}

export async function expireEventWaitlistOffers(env){
  return env.BOOKINGS_DB.prepare(`UPDATE special_event_waitlist_offers SET status='EXPIRED',dispatch_payload=NULL WHERE status IN ('APPROVED','SENT','CHECKOUT') AND expires_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now') AND NOT EXISTS(SELECT 1 FROM special_event_bookings b WHERE b.hold_id=special_event_waitlist_offers.hold_id AND b.status IN ('PENDING','PAID'))`).run();
}
