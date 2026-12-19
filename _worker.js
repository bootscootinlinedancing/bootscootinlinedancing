import {fulfilVerifiedPayment,runBoundedReconciliation,reconciliationWarnings,reconciliationEnabled,paymentFulfilmentFence,paymentFulfilmentCommit,recoverWaitlistCheckout,recoverComplimentaryCheckout} from './payment-reconciliation.js';
import {recordVerifiedSpecialEventFullRefund,specialEventRefundEvidence,adminSpecialEvents,publicSpecialEvents,createSpecialEventReservation,applySpecialEventCheckoutState,verifySpecialEventCheckout,processSpecialEventConfirmations,sendSpecialEventConfirmationDeliveryTest,specialEventDocumentUpload,specialEventDocumentDownload,specialEventArtworkUpload,specialEventArtwork,specialEventMediaUpload,specialEventMedia,specialEventMediaMultipartStart,specialEventMediaMultipartPart,specialEventMediaMultipartComplete} from './special-events.js';
import {publicEventWaitlist,publicEventWaitlistOffer,adminEventWaitlist,expireEventWaitlistOffers} from './event-waiting-list-api.js';

const INDEX_KEY = '__system/media-index.json';
const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status,
  headers: {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store, no-cache, must-revalidate',
    pragma: 'no-cache'
  }
});

const decodeAccessJwtEmail = token => {
  try {
    const payload = String(token || '').split('.')[1];
    if (!payload) return '';
    const normalized = payload.replace(/-/g, '+').replace(/_/g, '/');
    const padded = normalized + '='.repeat((4 - normalized.length % 4) % 4);
    const data = JSON.parse(atob(padded));
    return String(data.email || data.common_name || data.sub || '').trim();
  } catch { return ''; }
};
const accessCookieToken = request => {
  const cookie = request.headers.get('Cookie') || '';
  const match = cookie.match(/(?:^|;\s*)CF_Authorization=([^;]+)/i);
  return match ? decodeURIComponent(match[1]) : '';
};
const accessEmail = request =>
  request.headers.get('Cf-Access-Authenticated-User-Email') ||
  decodeAccessJwtEmail(request.headers.get('Cf-Access-Jwt-Assertion')) ||
  decodeAccessJwtEmail(accessCookieToken(request)) ||
  '';
const allowedTypes = new Set([
  'image/jpeg','image/png','image/webp',
  'video/mp4','video/webm','video/quicktime',
  'application/pdf'
]);
const mediaType = mime => mime.startsWith('image/') ? 'image' : mime.startsWith('video/') ? 'video' : mime === 'application/pdf' ? 'pdf' : 'file';
const extension = (name, mime) => {
  const ext = (name.split('.').pop() || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  if (ext) return ext;
  return ({
    'image/jpeg':'jpg','image/png':'png','image/webp':'webp',
    'video/mp4':'mp4','video/webm':'webm','video/quicktime':'mov','application/pdf':'pdf'
  })[mime] || 'bin';
};

async function readIndex(env) {
  const object = await env.MEDIA_BUCKET.get(INDEX_KEY);
  if (!object) return [];
  try {
    const value = await object.json();
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
}
async function writeIndex(env, items) {
  await env.MEDIA_BUCKET.put(INDEX_KEY, JSON.stringify(items), {
    httpMetadata: { contentType: 'application/json', cacheControl: 'no-store' }
  });
}
function adminState(request, env) {
  const email = accessEmail(request);
  const configured = String(env.ADMIN_EMAIL || '').trim().toLowerCase();
  const authorised = Boolean(email) && (!configured || email.toLowerCase() === configured);
  return { email, configured, authorised };
}
function requireAdmin(request, env) {
  const state = adminState(request, env);
  if (!state.email) return { response: json({ error: 'HQ is not protected by Cloudflare Access yet.', code: 'ACCESS_NOT_CONFIGURED' }, 401), state };
  if (!state.authorised) return { response: json({ error: 'This email is not authorised to use Boot Scootin’ HQ.', code: 'ADMIN_NOT_AUTHORISED' }, 403), state };
  if (!env.MEDIA_BUCKET) return { response: json({ error: 'The R2 binding MEDIA_BUCKET is missing.', code: 'STORAGE_BINDING_MISSING' }, 503), state };
  return { response: null, state };
}



const MEMBER_COOKIE = 'bs_member_session';

const normalizedCustomerEmail = value => String(value||'').trim().toLowerCase();
const APPROVED_HISTORICAL_BOOKING_LINK_IDS = new Set([
  'ef21e3f4-fa1e-4775-99b7-d79c075e0f35','9350c7cb-9d56-42d5-a842-514c95ec67a7',
  'cabc10ae-7263-4689-acd2-4b9f51a23f57','ebc1e959-8b4b-498e-90f6-244ac0a72e16',
  'ffb42ee3-52f7-4c4b-b8b9-1d289f029806','20208370-bba0-4922-90b8-ad86f592dc84',
  '98b4e5b2-077e-46fc-a6ce-bdcbb974a941','2c042b8a-8964-4335-9739-62d0ad43eb0c',
  '805bf2ec-3ed2-40ce-9996-0d12134a1044','edb33137-cc8b-40d9-ba3d-7ff14380c9ae',
  '0324c3e9-7892-40d6-9945-c1c5471cc44c','2d396821-c7d5-4498-866c-69ec580ef448',
  '4f4adb11-2e90-4f6b-8ee2-6ec76451ffef','b5ad2b4a-87ff-43d4-9ada-b8aa867deaab'
]);

async function deterministicCustomerId(email){
  return `customer-${(await memberSha256Hex(normalizedCustomerEmail(email))).slice(0,32)}`;
}

async function resolveCustomerIdentity(env,{email,name='',phone='',marketingConsent=0,source='BOOKING',verified=false}){
  const normalized=normalizedCustomerEmail(email);
  if(!emailOk(normalized))throw new Error('CUSTOMER_EMAIL_INVALID');
  const identity=await env.BOOKINGS_DB.prepare(`
    SELECT i.customer_id,c.name,c.email,c.phone
    FROM customer_email_identities i JOIN customers c ON c.id=i.customer_id
    WHERE i.normalized_email=? AND i.status='ACTIVE' LIMIT 1
  `).bind(normalized).first();
  if(identity)return {...identity,id:identity.customer_id,normalized_email:normalized};

  const matches=await env.BOOKINGS_DB.prepare(`SELECT id,name,email,phone FROM customers WHERE lower(trim(email))=? ORDER BY id LIMIT 2`).bind(normalized).all();
  if((matches.results||[]).length>1){const error=new Error('CUSTOMER_IDENTITY_AMBIGUOUS');error.code='CUSTOMER_IDENTITY_AMBIGUOUS';throw error;}
  let customer=(matches.results||[])[0]||null;
  if(!customer){
    const id=await deterministicCustomerId(normalized);
    await env.BOOKINGS_DB.prepare(`INSERT OR IGNORE INTO customers(id,name,email,phone,marketing_consent) VALUES(?,?,?,?,?)`)
      .bind(id,clean(name,120)||'Customer',normalized,clean(phone,30)||null,marketingConsent?1:0).run();
    customer=await env.BOOKINGS_DB.prepare(`SELECT id,name,email,phone FROM customers WHERE id=? OR lower(trim(email))=? ORDER BY CASE WHEN id=? THEN 0 ELSE 1 END LIMIT 1`).bind(id,normalized,id).first();
  }
  const identityId=crypto.randomUUID();
  const identityInsert=await env.BOOKINGS_DB.prepare(`
    INSERT OR IGNORE INTO customer_email_identities(id,customer_id,normalized_email,status,verified_at,source)
    VALUES(?,?,?,'ACTIVE',CASE WHEN ?=1 THEN CURRENT_TIMESTAMP ELSE NULL END,?)
  `).bind(identityId,customer.id,normalized,verified?1:0,source).run();
  const owner=await env.BOOKINGS_DB.prepare(`SELECT customer_id FROM customer_email_identities WHERE normalized_email=? AND status='ACTIVE'`).bind(normalized).first();
  if(!owner||owner.customer_id!==customer.id){const error=new Error('CUSTOMER_IDENTITY_CONFLICT');error.code='CUSTOMER_IDENTITY_CONFLICT';throw error;}
  if(Number(identityInsert?.meta?.changes||0)>0){
    await env.BOOKINGS_DB.prepare(`INSERT INTO customer_identity_audit(id,customer_id,action,normalized_email,actor,reason,metadata_json) VALUES(?,?,'IDENTITY_LINKED',?,?,?,?)`)
      .bind(crypto.randomUUID(),customer.id,normalized,source,source==='BOOKING'?'Exact normalized email used for customer booking identity.':'Exact normalized email used for verified member registration.',JSON.stringify({verified:Boolean(verified)})).run();
  }
  return {...customer,customer_id:customer.id,normalized_email:normalized};
}

function bytesToHex(bytes){
  return [...new Uint8Array(bytes)].map(b=>b.toString(16).padStart(2,'0')).join('');
}
function hexToBytes(hex){
  const out=new Uint8Array(Math.floor(String(hex||'').length/2));
  for(let i=0;i<out.length;i++) out[i]=parseInt(hex.slice(i*2,i*2+2),16);
  return out;
}
async function memberSha256Hex(value){
  return bytesToHex(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(String(value||''))));
}
async function passwordHash(password,saltHex){
  const key=await crypto.subtle.importKey('raw',new TextEncoder().encode(String(password||'')),{name:'PBKDF2'},false,['deriveBits']);
  const bits=await crypto.subtle.deriveBits({name:'PBKDF2',hash:{name:'SHA-256'},salt:hexToBytes(String(saltHex||'')),iterations:100000},key,256);
  return bytesToHex(new Uint8Array(bits));
}
function randomHex(bytes=32){
  const arr=new Uint8Array(bytes); crypto.getRandomValues(arr); return bytesToHex(arr);
}
function memberCookie(request){
  const raw=request.headers.get('Cookie')||'';
  const match=raw.match(/(?:^|;\s*)bs_member_session=([^;]+)/);
  return match?decodeURIComponent(match[1]):'';
}
function memberCookieHeader(token,maxAge=60*60*24*30){
  return `${MEMBER_COOKIE}=${encodeURIComponent(token)}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`;
}
function sameOriginWrite(request){
  const origin=request.headers.get('Origin');
  if(!origin) return true;
  try{return new URL(origin).origin===new URL(request.url).origin;}catch{return false;}
}
function passwordValid(password){
  const p=String(password||'');
  return p.length>=10 && /[A-Za-z]/.test(p) && /\d/.test(p);
}
async function memberSession(request,env){
  const token=memberCookie(request); if(!token) return null;
  const hash=await memberSha256Hex(token);
  const row=await env.BOOKINGS_DB.prepare(`
    SELECT s.id session_id,s.expires_at,a.id member_id,a.email,a.customer_id,a.verified_at,a.auth_generation,a.created_at member_created_at,
           c.name,c.phone,c.marketing_consent,
           mp.display_name,mp.trail_rank,mp.boot_points,mp.classes_attended,mp.current_streak,mp.birthday_visible,mp.trail_identity,COALESCE(mp.is_paused,0) is_paused
    FROM member_sessions s
    JOIN member_accounts a ON a.id=s.member_id
    JOIN customers c ON c.id=a.customer_id
    LEFT JOIN member_profiles mp ON mp.customer_id=c.id
    WHERE s.token_hash=? AND julianday(s.expires_at)>julianday('now') AND a.access_state='ACTIVE' AND s.auth_generation=a.auth_generation
    LIMIT 1
  `).bind(hash).first();
  return row||null;
}
async function createMemberSession(env,memberId,generation){
  const token=randomHex(32),hash=await memberSha256Hex(token),expires=new Date(Date.now()+30*86400000).toISOString();
  const result=await env.BOOKINGS_DB.prepare(`INSERT INTO member_sessions(id,member_id,token_hash,expires_at,auth_generation)
    SELECT ?,id,?,?,auth_generation FROM member_accounts WHERE id=? AND access_state='ACTIVE' AND verified_at IS NOT NULL AND auth_generation=?`)
    .bind(crypto.randomUUID(),hash,expires,memberId,generation).run();
  if(!Number(result.meta?.changes))throw new Error('Member access changed. Sign in again.');
  return token;
}
async function createMemberEmailToken(env,memberId,purpose,hours){
  const token=randomHex(32);
  let hash;
  try{ hash=await memberSha256Hex(token); }
  catch(e){ throw new Error('EMAIL_TOKEN_HASH'); }

  const account=await env.BOOKINGS_DB.prepare(`SELECT auth_generation FROM member_accounts WHERE id=? AND access_state='ACTIVE'`).bind(memberId).first();
  if(!account)throw new Error('Member access unavailable.');
  const expires=new Date(Date.now()+hours*3600000).toISOString();
  const results=await env.BOOKINGS_DB.batch([
    env.BOOKINGS_DB.prepare(`DELETE FROM member_email_tokens WHERE member_id=? AND purpose=? AND used_at IS NULL`).bind(memberId,purpose),
    env.BOOKINGS_DB.prepare(`INSERT INTO member_email_tokens(id,member_id,token_hash,purpose,expires_at,auth_generation)
      SELECT ?,id,?,?,?,auth_generation FROM member_accounts WHERE id=? AND access_state='ACTIVE' AND auth_generation=?`)
      .bind(crypto.randomUUID(),hash,purpose,expires,memberId,account.auth_generation)
  ]);
  if(!Number(results[1].meta?.changes))throw new Error('Member access changed.');
  return token;
}
async function attendeeSchemaAvailable(env){
  try{
    const row=await env.BOOKINGS_DB.prepare(`SELECT 1 available FROM sqlite_master WHERE type='table' AND name='booking_attendees' LIMIT 1`).first();
    return Boolean(row?.available);
  }catch(_){ return false; }
}
async function bookingUsesPersonAttendance(env,bookingId){
  if(!await attendeeSchemaAvailable(env))return false;
  return Boolean(await env.BOOKINGS_DB.prepare(`SELECT 1 present FROM booking_attendees WHERE booking_id=? LIMIT 1`).bind(bookingId).first());
}
async function syncLoyaltyForEmail(env,email){
  const normalized=String(email||'').trim().toLowerCase(); if(!emailOk(normalized)) return;
  const member=await env.BOOKINGS_DB.prepare(`SELECT id FROM member_accounts WHERE lower(email)=lower(?)`).bind(normalized).first();
  const attendeeFilter=await attendeeSchemaAvailable(env)
    ?`AND NOT EXISTS(SELECT 1 FROM booking_attendees ba WHERE ba.booking_id=bookings.id)`
    :``;
  const paid=await env.BOOKINGS_DB.prepare(`
    SELECT id,status,amount_pence,refund_status,refund_amount_pence
    FROM bookings WHERE lower(customer_email)=lower(?) AND amount_pence>0
      ${attendeeFilter}
  `).bind(normalized).all();
  for(const b of (paid.results||[])){
    if(b.status==='PAID' && b.refund_status!=='REFUNDED'){
      await env.BOOKINGS_DB.prepare(`
        INSERT OR IGNORE INTO loyalty_stamp_ledger(id,customer_email,member_id,booking_id,event_key,stamp_delta,reason)
        VALUES(?,?,?,?,?,1,'QUALIFYING_CLASS_PAYMENT')
      `).bind(crypto.randomUUID(),normalized,member?.id||null,b.id,`PAYMENT:${b.id}`).run();
    }
    if(b.status==='REFUNDED' || (b.refund_status==='REFUNDED' && Number(b.refund_amount_pence||0)>=Number(b.amount_pence||0))){
      await env.BOOKINGS_DB.prepare(`
        INSERT OR IGNORE INTO loyalty_stamp_ledger(id,customer_email,member_id,booking_id,event_key,stamp_delta,reason)
        VALUES(?,?,?,?,?,-1,'FULL_REFUND_REVERSAL')
      `).bind(crypto.randomUUID(),normalized,member?.id||null,b.id,`REFUND:${b.id}`).run();
    }
  }
  if(member?.id){
    await env.BOOKINGS_DB.prepare(`UPDATE loyalty_stamp_ledger SET member_id=? WHERE lower(customer_email)=lower(?) AND member_id IS NULL`).bind(member.id,normalized).run().catch(()=>{});
  }
}
async function awardLoyaltyStampForBooking(env,bookingId){
  const attendeeFilter=await attendeeSchemaAvailable(env)?`AND NOT EXISTS(SELECT 1 FROM booking_attendees WHERE booking_id=bookings.id)`:``;
  const b=await env.BOOKINGS_DB.prepare(`SELECT id,customer_email,amount_pence,status,refund_status FROM bookings WHERE id=? ${attendeeFilter}`).bind(bookingId).first();
  if(!b || b.status!=='PAID' || Number(b.amount_pence||0)<=0 || b.refund_status==='REFUNDED') return;
  const email=String(b.customer_email||'').toLowerCase();
  const member=await env.BOOKINGS_DB.prepare(`SELECT id FROM member_accounts WHERE lower(email)=lower(?)`).bind(email).first();
  await env.BOOKINGS_DB.prepare(`
    INSERT OR IGNORE INTO loyalty_stamp_ledger(id,customer_email,member_id,booking_id,event_key,stamp_delta,reason)
    VALUES(?,?,?,?,?,1,'QUALIFYING_CLASS_PAYMENT')
  `).bind(crypto.randomUUID(),email,member?.id||null,b.id,`PAYMENT:${b.id}`).run();
}
async function reverseLoyaltyStampForBooking(env,bookingId){
  const b=await env.BOOKINGS_DB.prepare(`SELECT id,customer_email FROM bookings WHERE id=?`).bind(bookingId).first();
  if(!b) return;
  const email=String(b.customer_email||'').toLowerCase();
  const member=await env.BOOKINGS_DB.prepare(`SELECT id FROM member_accounts WHERE lower(email)=lower(?)`).bind(email).first();
  const earned=await env.BOOKINGS_DB.prepare(`SELECT id FROM loyalty_stamp_ledger WHERE event_key=?`).bind(`PAYMENT:${bookingId}`).first();
  if(!earned) return;
  await env.BOOKINGS_DB.prepare(`
    INSERT OR IGNORE INTO loyalty_stamp_ledger(id,customer_email,member_id,booking_id,event_key,stamp_delta,reason)
    VALUES(?,?,?,?,?,-1,'FULL_REFUND_REVERSAL')
  `).bind(crypto.randomUUID(),email,member?.id||null,bookingId,`REFUND:${bookingId}`).run();
}

async function attendanceForBooking(env,bookingId){
  return env.BOOKINGS_DB.prepare(`
    SELECT id,booking_id,checked_in_at,recorded_at,checked_in_by
    FROM attendance WHERE booking_id=? ORDER BY checked_in_at,id LIMIT 1
  `).bind(bookingId).first();
}
async function hasAttendanceForBooking(env,bookingId){
  return Boolean(await attendanceForBooking(env,bookingId));
}
async function uniqueAttendedBookingsForEmail(env,email,since=null){
  const normalized=String(email||'').trim().toLowerCase();
  const sql=`
    SELECT b.id booking_id,b.class_id,a.id attendance_id,a.checked_in_at,a.checked_in_by
    FROM bookings b JOIN attendance a ON a.id=(
      SELECT a2.id FROM attendance a2 WHERE a2.booking_id=b.id
      ORDER BY a2.checked_in_at,a2.id LIMIT 1
    )
    WHERE lower(b.customer_email)=lower(?)
    ${since?'AND datetime(a.checked_in_at) >= datetime(?)':''}
    ORDER BY a.checked_in_at,a.id
  `;
  const statement=env.BOOKINGS_DB.prepare(sql);
  const result=since
    ?await statement.bind(normalized,since).all()
    :await statement.bind(normalized).all();
  return result.results||[];
}
async function uniqueAttendanceCountForEmail(env,email,since=null){
  const normalized=String(email||'').trim().toLowerCase();
  const sql=`
    SELECT COUNT(DISTINCT a.booking_id) total
    FROM attendance a JOIN bookings b ON b.id=a.booking_id
    WHERE lower(b.customer_email)=lower(?)
    ${since?'AND datetime(a.checked_in_at) >= datetime(?)':''}
  `;
  const statement=env.BOOKINGS_DB.prepare(sql);
  const row=since
    ?await statement.bind(normalized,since).first()
    :await statement.bind(normalized).first();
  return Math.max(0,Number(row?.total||0));
}
async function uniqueAttendanceCountForCustomer(env,customerId,email){
  const normalized=normalizedCustomerEmail(email);
  const attendeeUnion=await attendeeSchemaAvailable(env)
    ?`UNION SELECT ba.class_id FROM booking_attendees ba WHERE ba.customer_id=? AND ba.attendance_status='ATTENDED'`
    :``;
  const row=await env.BOOKINGS_DB.prepare(`
    SELECT COUNT(DISTINCT class_id) total FROM (
      SELECT b.class_id FROM attendance a JOIN bookings b ON b.id=a.booking_id
      WHERE b.customer_id=? OR (b.customer_id IS NULL AND lower(trim(b.customer_email))=?)
      ${attendeeUnion}
    )
  `).bind(...(attendeeUnion?[customerId,normalized,customerId]:[customerId,normalized])).first();
  return Math.max(0,Number(row?.total||0));
}
async function attendanceForClass(env,classId){
  const result=await env.BOOKINGS_DB.prepare(`
    SELECT a.id,a.booking_id,a.checked_in_at,a.recorded_at,a.checked_in_by
    FROM attendance a JOIN bookings b ON b.id=a.booking_id
    WHERE b.class_id=?
      AND a.id=(SELECT a2.id FROM attendance a2 WHERE a2.booking_id=a.booking_id ORDER BY a2.checked_in_at,a2.id LIMIT 1)
    ORDER BY a.checked_in_at,a.id
  `).bind(classId).all();
  return result.results||[];
}
async function recordAttendance(env,{bookingId,checkedInBy,checkedInAt=null,requirePaid=false}){
  const id=crypto.randomUUID();
  const result=await env.BOOKINGS_DB.prepare(`
    INSERT OR IGNORE INTO attendance(id,booking_id,checked_in_at,recorded_at,checked_in_by)
    SELECT ?,?,COALESCE(?,CURRENT_TIMESTAMP),CURRENT_TIMESTAMP,?
    ${requirePaid?`WHERE EXISTS(SELECT 1 FROM bookings b JOIN classes c ON c.id=b.class_id WHERE b.id=? AND b.status='PAID' AND c.status<>'cancelled')`:''}
  `).bind(id,bookingId,checkedInAt||null,checkedInBy||null,...(requirePaid?[bookingId]:[])).run();
  const attendance=await attendanceForBooking(env,bookingId);
  return {attendance,created:Number(result?.meta?.changes||0)>0};
}
async function deterministicAttendeeCustomer(env,email){
  const normalized=normalizedCustomerEmail(email);
  if(!emailOk(normalized))return null;
  const matches=await env.BOOKINGS_DB.prepare(`
    SELECT DISTINCT customer_id FROM (
      SELECT customer_id FROM customer_email_identities WHERE normalized_email=? AND status='ACTIVE'
      UNION ALL
      SELECT id customer_id FROM customers WHERE lower(trim(email))=?
    ) WHERE customer_id IS NOT NULL
  `).bind(normalized,normalized).all();
  const ids=[...new Set((matches.results||[]).map(row=>row.customer_id).filter(Boolean))];
  if(ids.length!==1)return null;
  const conflict=await env.BOOKINGS_DB.prepare(`SELECT customer_id FROM member_accounts WHERE lower(trim(email))=? AND customer_id<>? LIMIT 1`).bind(normalized,ids[0]).first();
  if(conflict)return null;
  return env.BOOKINGS_DB.prepare(`SELECT id,name,email FROM customers WHERE id=?`).bind(ids[0]).first();
}
function validatedBookingGuests(guests,quantity){
  const cleaned=[],seenPlaces=new Set();
  for(const input of Array.isArray(guests)?guests:[]){
    const place=Math.floor(Number(input?.place_number)),name=clean(input?.name,100),email=normalizedCustomerEmail(input?.email);
    if(!Number.isInteger(place)||place<2||place>quantity||seenPlaces.has(place))throw Object.assign(new Error('Guest ticket details are invalid.'),{code:'INVALID_GUEST_DETAILS'});
    if(email&&!emailOk(email))throw Object.assign(new Error(`Enter a valid email for Ticket ${place}, or leave it blank.`),{code:'INVALID_GUEST_DETAILS'});
    if(!name&&!email)continue;
    seenPlaces.add(place);cleaned.push({place_number:place,name,email});
  }
  return cleaned;
}
async function bookingAttendeeRows(env,{bookingId,classId,lead,quantity,guests=[]}){
  const rows=[{id:crypto.randomUUID(),booking_id:bookingId,class_id:classId,place_number:1,role:'LEAD',snapshot_name:lead.name,snapshot_email:lead.email,normalized_email:normalizedCustomerEmail(lead.email),customer_id:lead.customerId||null}];
  const resolvedCustomerIds=new Set(lead.customerId?[lead.customerId]:[]);
  for(const input of validatedBookingGuests(guests,quantity)){
    const {place_number:place,name,email}=input;
    const matched=email?await deterministicAttendeeCustomer(env,email):null;
    if(matched?.id&&resolvedCustomerIds.has(matched.id))throw Object.assign(new Error('Each named or emailed ticket must belong to a different person.'),{code:'DUPLICATE_ATTENDEE_IDENTITY'});
    if(matched?.id)resolvedCustomerIds.add(matched.id);
    rows.push({id:crypto.randomUUID(),booking_id:bookingId,class_id:classId,place_number:place,role:'GUEST',snapshot_name:name||matched?.name||`Ticket ${place} guest`,snapshot_email:email||null,normalized_email:email||null,customer_id:matched?.id||null});
  }
  return rows;
}
function bookingAttendeeInsert(env,row){
  return env.BOOKINGS_DB.prepare(`INSERT INTO booking_attendees(id,booking_id,class_id,place_number,role,snapshot_name,snapshot_email,normalized_email,customer_id,admission_category) VALUES(?,?,?,?,?,?,?,?,?,?)`)
    .bind(row.id,row.booking_id,row.class_id,row.place_number,row.role,row.snapshot_name,row.snapshot_email,row.normalized_email,row.customer_id,row.admission_category||null);
}
async function checkInBookingAttendee(env,{attendeeId,actor,operationId,classId=null,reason='Class register check-in'}){
  const attendee=await env.BOOKINGS_DB.prepare(`SELECT ba.*,b.status booking_status,b.amount_pence,b.payment_provider,b.quantity booking_quantity,b.class_id booking_class_id FROM booking_attendees ba LEFT JOIN bookings b ON b.id=ba.booking_id WHERE ba.id=?`).bind(attendeeId).first();
  if(!attendee)return {error:'Attendee not found.',status:404};
  if(classId&&attendee.class_id!==classId)return {error:'Attendee is not allocated to this class.',status:409};
  const session=await env.BOOKINGS_DB.prepare(`SELECT status FROM classes WHERE id=?`).bind(attendee.class_id).first();
  if(!session||session.status==='cancelled')return {error:'This class is unavailable or cancelled.',status:409};
  const prior=await env.BOOKINGS_DB.prepare(`SELECT attendee_id,action,reason FROM booking_attendee_audit WHERE operation_id=?`).bind(operationId).first();
  if(prior)return prior.attendee_id===attendeeId&&prior.action==='ATTENDEE_CHECKED_IN'&&prior.reason===reason?{ok:true,idempotent:true,attendee}:{error:'Operation ID conflict.',status:409};
  if(attendee.attendance_status==='CANCELLED')return {error:'A cancelled attendee cannot be checked in.',status:409};
  if(attendee.attendance_status==='ATTENDED')return {ok:true,idempotent:true,attendee};
  if(attendee.role!=='COMPLIMENTARY'&&attendee.booking_status!=='PAID')return {error:'This booking must be paid before person-level attendance is recorded.',status:409};
  if(attendee.role!=='COMPLIMENTARY'&&(attendee.booking_class_id!==attendee.class_id||Number(attendee.place_number)>Number(attendee.booking_quantity)))return {error:'This person has no valid allocated place in the selected class.',status:409};
  const identifiable=Boolean(attendee.customer_id);
  const qualifies=attendee.role==='COMPLIMENTARY'||(attendee.booking_status==='PAID'&&(Number(attendee.amount_pence||0)>0||attendee.payment_provider==='CLASS_PASS'));
  const claimId=crypto.randomUUID(),transactionId=crypto.randomUUID(),next={attendance_status:'ATTENDED'};
  const statements=[
    env.BOOKINGS_DB.prepare(`UPDATE booking_attendees SET attendance_status='ATTENDED',checked_in_at=CURRENT_TIMESTAMP,checked_in_by=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND attendance_status='EXPECTED' AND EXISTS(SELECT 1 FROM classes c WHERE c.id=booking_attendees.class_id AND c.status<>'cancelled') AND (role='COMPLIMENTARY' OR EXISTS(SELECT 1 FROM bookings b WHERE b.id=booking_attendees.booking_id AND b.status='PAID' AND b.class_id=booking_attendees.class_id AND booking_attendees.place_number<=b.quantity))`).bind(actor,attendeeId),
    env.BOOKINGS_DB.prepare(`INSERT INTO booking_attendee_audit(id,attendee_id,class_id,booking_id,customer_id,action,actor,reason,operation_id,previous_json,next_json)
      SELECT ?,?,?,?,?,'ATTENDEE_CHECKED_IN',?,?,?,?,?
      WHERE EXISTS(SELECT 1 FROM booking_attendees WHERE id=? AND attendance_status='ATTENDED')
        AND NOT EXISTS(SELECT 1 FROM booking_attendee_audit WHERE attendee_id=? AND action='ATTENDEE_CHECKED_IN')`)
      .bind(crypto.randomUUID(),attendeeId,attendee.class_id,attendee.booking_id,attendee.customer_id,actor,reason,operationId,JSON.stringify({attendance_status:'EXPECTED'}),JSON.stringify(next),attendeeId,attendeeId)
  ];
  if(identifiable&&qualifies){
    statements.push(env.BOOKINGS_DB.prepare(`INSERT OR IGNORE INTO attendee_loyalty_credits(id,attendee_id,class_id,customer_id) SELECT ?,?,?,? WHERE EXISTS(SELECT 1 FROM booking_attendees WHERE id=? AND attendance_status='ATTENDED')`).bind(claimId,attendeeId,attendee.class_id,attendee.customer_id,attendeeId));
    statements.push(env.BOOKINGS_DB.prepare(`INSERT OR IGNORE INTO loyalty_transactions(id,customer_id,customer_email,member_id,booking_id,amount,transaction_type,reason,source_type,source_id,created_by)
      SELECT ?,c.id,lower(c.email),m.id,?,1,'ATTENDANCE_CREDIT',?,'ATTENDEE_ATTENDANCE',?,?
      FROM attendee_loyalty_credits alc JOIN customers c ON c.id=alc.customer_id LEFT JOIN member_accounts m ON m.customer_id=c.id
      WHERE alc.attendee_id=?`).bind(transactionId,attendee.booking_id,reason,attendeeId,actor,attendeeId));
  }
  const results=await env.BOOKINGS_DB.batch(statements);
  const latest=await env.BOOKINGS_DB.prepare(`SELECT attendance_status FROM booking_attendees WHERE id=?`).bind(attendeeId).first();
  if(latest?.attendance_status!=='ATTENDED')return {error:'Attendance changed or booking is no longer eligible. Refresh this person before retrying.',status:409};
  const loyaltyInserted=identifiable&&qualifies&&Number(results[3]?.meta?.changes||0)>0;
  if(loyaltyInserted){
    const customer=await env.BOOKINGS_DB.prepare(`SELECT id,name,email FROM customers WHERE id=?`).bind(attendee.customer_id).first();
    const balance=customer?await loyaltyTransactionBalance(env,customer.email,customer.id):0;
    if(customer&&balance>0&&balance%9===0){
      const existingReward=await env.BOOKINGS_DB.prepare(`SELECT pc.id FROM promotion_codes pc WHERE lower(pc.customer_email)=lower(?) AND pc.issued_reason='LOYALTY' AND strftime('%Y',pc.issued_at)=? LIMIT 1`).bind(customer.email,String(new Date().getFullYear())).first();
      const reward=await issuePersonalPromotion(env,{email:customer.email,name:customer.name,type:'LOYALTY',days:90});
      if(reward&&!existingReward)await sendTransactionalEmail(env,customer.email,'You earned a free Boot Scootin’ class',brandedEmailHtml({
        greeting:`Hi ${customer.name},`,heading:'Your free class reward is ready',paragraphs:['You have completed nine loyalty stamps, so your tenth class is free.',`Your personal code: ${reward.code}`,'Use it within 90 days when booking your next class.']
      }),'You earned a free class. Code: '+reward.code,'members');
    }
  }
  const credit=await env.BOOKINGS_DB.prepare(`SELECT id FROM attendee_loyalty_credits WHERE attendee_id=?`).bind(attendeeId).first();
  const ownAudit=await env.BOOKINGS_DB.prepare(`SELECT id FROM booking_attendee_audit WHERE operation_id=?`).bind(operationId).first();
  return {ok:true,idempotent:!ownAudit,loyalty_credited:loyaltyInserted,attendee:await env.BOOKINGS_DB.prepare(`SELECT * FROM booking_attendees WHERE id=?`).bind(attendeeId).first()};
}
async function bulkRegisterCheckIn(env,body,actor){
    const classId=clean(body.class_id,120),operationId=clean(body.operation_id,120),ids=Array.isArray(body.attendee_ids)?[...new Set(body.attendee_ids)]:[];
    if(!classId||!operationId||!ids.length||ids.length>25||ids.some(id=>typeof id!=='string'||!id||id.length>180))return {error:'Choose 1–25 people from one class and an operation reference.',status:400};
    const results=[];
    for(const attendeeId of ids){
      try{const result=await checkInBookingAttendee(env,{attendeeId,classId,actor,operationId:await memberSha256Hex(`${operationId}:${attendeeId}`)});results.push({id:attendeeId,...result});}
      catch{results.push({id:attendeeId,error:'Check-in could not be confirmed. Retry this person safely.',status:503});}
    }
    return {ok:true,results};
}
async function loyaltyTransactionBalance(env,email,customerId=null){
  const normalized=String(email||'').trim().toLowerCase();
  const row=await env.BOOKINGS_DB.prepare(`
    SELECT
      COALESCE((SELECT SUM(stamp_delta) FROM loyalty_stamp_ledger WHERE lower(customer_email)=lower(?)),0)
      + COALESCE((SELECT SUM(amount) FROM loyalty_transactions WHERE customer_id=? OR (customer_id IS NULL AND lower(customer_email)=lower(?))),0)
      + COALESCE((SELECT loyalty_adjustment FROM customer_crm_profiles WHERE lower(customer_key)=lower(?)),0) total
  `).bind(normalized,customerId,normalized,normalized).first();
  return Math.max(0,Number(row?.total||0));
}
async function attendanceLoyaltyCredit(env,{booking,attendance,createdBy,reason='Booking marked attended'}){
  const existingPayment=await env.BOOKINGS_DB.prepare(`
    SELECT id FROM loyalty_stamp_ledger
    WHERE booking_id=? AND stamp_delta>0
    LIMIT 1
  `).bind(booking.id).first();
  if(existingPayment)return {credited:false,reconciled_to:'EXISTING_BOOKING_CREDIT'};
  if(booking.status!=='PAID' || (Number(booking.amount_pence||0)<=0 && booking.payment_provider!=='CLASS_PASS') || booking.refund_status==='REFUNDED'){
    return {credited:false,reconciled_to:'NOT_QUALIFYING_BOOKING'};
  }
  const attendanceBalance=await env.BOOKINGS_DB.prepare(`
    SELECT COALESCE(SUM(amount),0) total FROM loyalty_transactions
    WHERE booking_id=? AND source_type IN ('ATTENDANCE','ATTENDANCE_RESTORED','ATTENDANCE_UNDO')
  `).bind(booking.id).first();
  if(Number(attendanceBalance?.total||0)>0)return {credited:false,reconciled_to:'ATTENDANCE_ALREADY_CREDITED'};
  const originalCredit=await env.BOOKINGS_DB.prepare(`SELECT id FROM loyalty_transactions WHERE source_type='ATTENDANCE' AND source_id=? LIMIT 1`).bind(booking.id).first();
  const customerId=booking.stable_customer_id||booking.customer_id||(await env.BOOKINGS_DB.prepare(`SELECT id FROM customers WHERE lower(email)=lower(?)`).bind(booking.customer_email).first())?.id||null;
  const member=customerId?await env.BOOKINGS_DB.prepare(`SELECT id FROM member_accounts WHERE customer_id=?`).bind(customerId).first():null;
  const sourceType=originalCredit?'ATTENDANCE_RESTORED':'ATTENDANCE';
  const sourceId=originalCredit?attendance.id:booking.id;
  const result=await env.BOOKINGS_DB.prepare(`
    INSERT OR IGNORE INTO loyalty_transactions(
      id,customer_id,customer_email,member_id,booking_id,amount,transaction_type,reason,source_type,source_id,created_by
    ) VALUES(?,?,?,?,?,1,?,?,?,?,?)
  `).bind(crypto.randomUUID(),customerId,String(booking.customer_email||'').toLowerCase(),member?.id||null,booking.id,sourceType,clean(reason,500),sourceType,sourceId,createdBy||null).run();
  return {credited:Number(result?.meta?.changes||0)>0,reconciled_to:sourceType};
}
async function undoAttendance(env,{booking,reason,createdBy,auditAction='ATTENDANCE_UNDONE'}){
  const attendance=await attendanceForBooking(env,booking.id);
  if(!attendance)return {removed:false,already_not_attended:true,loyalty_reversed:false};
  const credit=await env.BOOKINGS_DB.prepare(`
    SELECT id,amount FROM loyalty_transactions
    WHERE booking_id=? AND amount>0
      AND ((source_type='ATTENDANCE' AND source_id=?) OR (source_type='ATTENDANCE_RESTORED' AND source_id=?))
    ORDER BY created_at DESC LIMIT 1
  `).bind(booking.id,booking.id,attendance.id).first();
  const customerId=booking.stable_customer_id||booking.customer_id||(await env.BOOKINGS_DB.prepare(`SELECT id FROM customers WHERE lower(email)=lower(?)`).bind(booking.customer_email).first())?.id||null;
  const statements=[];
  if(credit&&Number(credit.amount)>0){
    statements.push(env.BOOKINGS_DB.prepare(`
      INSERT OR IGNORE INTO loyalty_transactions(id,customer_id,customer_email,booking_id,amount,transaction_type,reason,source_type,source_id,created_by)
      VALUES(?,?,?,?,?,'ATTENDANCE_CORRECTION',?,'ATTENDANCE_UNDO',?,?)
    `).bind(crypto.randomUUID(),customerId,String(booking.customer_email||'').toLowerCase(),booking.id,-Number(credit.amount),reason,attendance.id,createdBy||null));
  }
  statements.push(env.BOOKINGS_DB.prepare(`DELETE FROM attendance WHERE id=? AND booking_id=?`).bind(attendance.id,booking.id));
  statements.push(env.BOOKINGS_DB.prepare(`INSERT INTO audit_log(actor,action,target_type,target_id,metadata_json) VALUES(?,?,?,?,?)`)
    .bind(createdBy||'hq',auditAction,'booking',booking.id,JSON.stringify({attendance_id:attendance.id,class_id:booking.class_id,checked_in_at:attendance.checked_in_at,recorded_at:attendance.recorded_at,reason,loyalty_reversed:Boolean(credit&&Number(credit.amount)>0)})));
  await env.BOOKINGS_DB.batch(statements);
  return {removed:true,already_not_attended:false,loyalty_reversed:Boolean(credit&&Number(credit.amount)>0)};
}
async function loyaltySummary(env,email,customerId=null){
  const normalized=String(email||'').trim().toLowerCase();
  const account=await env.BOOKINGS_DB.prepare(`SELECT created_at FROM member_accounts WHERE lower(email)=lower(?)`).bind(normalized).first();
  const row=await env.BOOKINGS_DB.prepare(`
    SELECT COALESCE(SUM(l.stamp_delta),0) total
    FROM loyalty_stamp_ledger l
    LEFT JOIN bookings b ON b.id=l.booking_id
    WHERE lower(l.customer_email)=lower(?)
      AND (
        b.id IS NULL
        OR account_created_at_placeholder = account_created_at_placeholder
      )
  `.replace('account_created_at_placeholder = account_created_at_placeholder','1=1')).bind(normalized).first();
  const transactionRow=await env.BOOKINGS_DB.prepare(`SELECT COALESCE(SUM(amount),0) total FROM loyalty_transactions WHERE customer_id=? OR (customer_id IS NULL AND lower(customer_email)=lower(?))`).bind(customerId,normalized).first();
  const legacyAdjustment=await env.BOOKINGS_DB.prepare(`SELECT COALESCE(loyalty_adjustment,0) total FROM customer_crm_profiles WHERE lower(customer_key)=lower(?)`).bind(normalized).first();
  const total=Math.max(0,Number(row?.total||0)+Number(transactionRow?.total||0)+Number(legacyAdjustment?.total||0));
  const completed=Math.floor(total/9);
  const progress=total===0?0:(total%9===0?9:total%9);
  return {total_stamps:total,progress,goal:9,free_class_milestones:completed,reward_ready:total>=9};
}

function londonCalendarDate(value=new Date()){
  const date=value instanceof Date?value:new Date(value);
  if(Number.isNaN(date.getTime()))return '';
  const parts=new Intl.DateTimeFormat('en-GB',{
    timeZone:'Europe/London',year:'numeric',month:'2-digit',day:'2-digit'
  }).formatToParts(date).reduce((out,part)=>{out[part.type]=part.value;return out;},{});
  return `${parts.year}-${parts.month}-${parts.day}`;
}

function classCalendarStatus(startsAt,now=new Date()){
  const classLocalDate=startsAt?londonCalendarDate(startsAt):'';
  const todayLocalDate=londonCalendarDate(now);
  const startTime=new Date(startsAt).getTime();
  return {
    class_local_date:classLocalDate,
    is_past:Boolean(classLocalDate&&todayLocalDate&&classLocalDate<todayLocalDate),
    is_today:Boolean(classLocalDate&&classLocalDate===todayLocalDate),
    starts_in_future:Number.isFinite(startTime)&&startTime>now.getTime()
  };
}

function withClassCalendarStatus(row,now=new Date(),includeAvailability=false){
  const timing=classCalendarStatus(row?.starts_at,now);
  if(!includeAvailability)return {...row,...timing};
  const classOpen=row?.status==='open'&&timing.starts_in_future;
  const full=Number(row?.spaces_remaining||0)<1;
  return {...row,...timing,booking_open:classOpen&&!full,waiting_list_open:classOpen&&full};
}

const CLASS_TICKET_DEFINITIONS=Object.freeze({
  CLASS_SOCIAL:{label:'Class + Social',description:'Join the class and stay for the social afterwards.',sumup_description:'Class + Social',beginner:0,improver:0,social:1,capacity_units:1},
  BEGINNER_SOCIAL:{label:'Beginner Class + Social',description:'Beginner-friendly teaching with step-by-step breakdowns.',sumup_description:'Beginner + Social',beginner:1,improver:0,social:1,capacity_units:1},
  IMPROVER_SOCIAL:{label:'Improver Class + Social',description:'More challenging dances, tags, restarts and quicker transitions.',sumup_description:'Improver + Social',beginner:0,improver:1,social:1,capacity_units:1},
  BEGINNER_IMPROVER_SOCIAL:{label:'Beginner + Improver + Social',description:'Join both teaching hours and stay for the social afterwards.',sumup_description:'Beginner + Improver',beginner:1,improver:1,social:1,capacity_units:1,badge:'BEST VALUE · FULL EVENING'},
  SOCIAL_ONLY:{label:'Social Only',description:'Skip the teaching and join us for requests, favourites and social line dancing.',sumup_description:'Social Only',beginner:0,improver:0,social:1,capacity_units:1}
});

const SUNDAY_SESSION_PRICES=Object.freeze({adult:600,child_10_17:400,child_5_9:300,under_5:0});
const SUNDAY_SESSION_BUNDLES=Object.freeze({
  FAMILY_1A1C:{adults:1,children:1,base:800},FAMILY_1A2C:{adults:1,children:2,base:1000},
  FAMILY_2A1C:{adults:2,children:1,base:1300},FAMILY_2A2C:{adults:2,children:2,base:1500}
});
function sundaySessionSelection(value){
  const input=value&&typeof value==='object'?value:{};
  const selection_code=clean(input.selection_code,30).toUpperCase();
  const integer=(key)=>{const value=Number(input[key]);if(!Number.isInteger(value)||value<0||value>10)throw new Error('Choose valid attendee numbers.');return value;};
  let adult_count=integer('adult_count'),child_10_17_count=integer('child_10_17_count'),child_5_9_count=integer('child_5_9_count'),under_5_count=integer('under_5_count');
  let amount=0;
  if(selection_code==='INDIVIDUAL')amount=adult_count*600+child_10_17_count*400+child_5_9_count*300;
  else {
    const bundle=SUNDAY_SESSION_BUNDLES[selection_code];
    if(!bundle||adult_count!==bundle.adults||child_10_17_count+child_5_9_count!==bundle.children)throw new Error('That family-ticket composition does not match the selected bundle.');
    amount=bundle.base+child_10_17_count*100;
  }
  const total_people=adult_count+child_10_17_count+child_5_9_count+under_5_count;
  if(total_people<1||total_people>10)throw new Error('Choose between 1 and 10 attendees.');
  if(adult_count<1)throw new Error('Sunday Sessions bookings must include at least one responsible adult.');
  return {selection_code,adult_count,child_10_17_count,child_5_9_count,under_5_count,total_people,calculated_amount_pence:amount,
    price_breakdown:{adult_pence:600,child_10_17_pence:400,child_5_9_pence:300,under_5_pence:0,bundle_base_pence:SUNDAY_SESSION_BUNDLES[selection_code]?.base??null,older_child_surcharge_pence:selection_code==='INDIVIDUAL'?0:child_10_17_count*100}};
}
function sundaySessionProducts(){return [
  {code:'INDIVIDUAL',label:'Individual tickets (under 5s free)',price_pence:300,description:'Ages 5–9 £3 · Ages 10–17 £4 · Adults £6 · Under 5s free'},
  {code:'FAMILY_1A1C',label:'1 adult + 1 child',price_pence:800,description:'£8 with a child aged 5–9; add £1 for age 10–17'},
  {code:'FAMILY_1A2C',label:'1 adult + 2 children',price_pence:1000,description:'£10 with children aged 5–9; add £1 per child aged 10–17'},
  {code:'FAMILY_2A1C',label:'2 adults + 1 child',price_pence:1300,description:'£13 with a child aged 5–9; add £1 for age 10–17'},
  {code:'FAMILY_2A2C',label:'2 adults + 2 children',price_pence:1500,description:'£15 with children aged 5–9; add £1 per child aged 10–17'}
].map((row,index)=>({...row,enabled:1,class_pass_eligible:false,display_order:(index+1)*10,starts_at:'2026-11-29T15:00:00.000Z',ends_at:'2026-11-29T17:00:00.000Z'}));}
function sundaySessionDetailInsert(env,bookingId,classId,details){return env.BOOKINGS_DB.prepare(`INSERT INTO sunday_session_booking_details(
  booking_id,class_id,selection_code,adult_count,child_10_17_count,child_5_9_count,under_5_count,total_people,calculated_amount_pence,price_breakdown_json
) VALUES(?,?,?,?,?,?,?,?,?,?)`).bind(bookingId,classId,details.selection_code,details.adult_count,details.child_10_17_count,details.child_5_9_count,details.under_5_count,details.total_people,details.calculated_amount_pence,JSON.stringify(details.price_breakdown));}
function sundaySessionWaitingInsert(env,waitingId,classId,details){return env.BOOKINGS_DB.prepare(`INSERT INTO sunday_session_waiting_details(
  waiting_id,class_id,selection_code,adult_count,child_10_17_count,child_5_9_count,under_5_count,total_people,calculated_amount_pence,price_breakdown_json
) VALUES(?,?,?,?,?,?,?,?,?,?)`).bind(waitingId,classId,details.selection_code,details.adult_count,details.child_10_17_count,details.child_5_9_count,details.under_5_count,details.total_people,details.calculated_amount_pence,JSON.stringify(details.price_breakdown));}
function sundaySessionCompositionText(row){
  if(!row?.sunday_selection_code)return '';
  return `${Number(row.sunday_adult_count||0)} adult · ${Number(row.sunday_child_10_17_count||0)} age 10–17 · ${Number(row.sunday_child_5_9_count||0)} age 5–9 · ${Number(row.sunday_under_5_count||0)} under 5`;
}
function sundayAdmissionCategories(details){return [
  ...Array(details.adult_count).fill('ADULT'),...Array(details.child_10_17_count).fill('CHILD_10_17'),
  ...Array(details.child_5_9_count).fill('CHILD_5_9'),...Array(details.under_5_count).fill('UNDER_5')
];}
function completeSundayAttendeeRows(rows,{bookingId,classId,details}){
  const categories=sundayAdmissionCategories(details),byPlace=new Map(rows.map(row=>[Number(row.place_number),row]));
  for(let place=1;place<=details.total_people;place++){
    if(!byPlace.has(place))byPlace.set(place,{id:crypto.randomUUID(),booking_id:bookingId,class_id:classId,place_number:place,role:place===1?'LEAD':'GUEST',snapshot_name:place===1?'Lead attendee':`Ticket ${place} guest`,snapshot_email:null,normalized_email:null,customer_id:null});
  }
  return [...byPlace.values()].sort((a,b)=>Number(a.place_number)-Number(b.place_number)).map(row=>({...row,admission_category:categories[Number(row.place_number)-1]||null}));
}

const CHRISTMAS_HOEDOWN=Object.freeze({id:'christmas-hoedown-2026-12-18-low-places',price_pence:800,starts_at:'2026-12-18T19:15:00.000Z',ends_at:'2026-12-19T01:00:00.000Z'});
const isChristmasHoedown=row=>String(row?.class_id||row?.id||'')===CHRISTMAS_HOEDOWN.id;
function christmasHoedownProduct(){
  return {...ticketDefinition('CLASS_SOCIAL'),code:'CLASS_SOCIAL',enabled:1,event_type:'CHRISTMAS_HOEDOWN',
    label:'Christmas Hoedown admission',sumup_description:'Christmas Hoedown admission — one hour of tuition + Christmas social',
    description:'£8 admission. Christmas social with one hour of tuition (7:30–8:30 pm), Christmas song swaps, Santa’s Naughty List, social dancing and Bradley Rivers live. Arrive 7:15 pm; finish 1:00 am Saturday.',
    price_pence:800,starts_at:CHRISTMAS_HOEDOWN.starts_at,ends_at:CHRISTMAS_HOEDOWN.ends_at,entry_at:CHRISTMAS_HOEDOWN.starts_at,
    class_pass_eligible:false,class_pass_credit_cost:1,display_order:10};
}
function christmasHoedownTicketText(label='Christmas Hoedown admission'){
  return `${label} · £8 per person · Arrivals 7:15 pm Friday 18 December · One hour of tuition 7:30–8:30 pm, including Christmas song swaps · Santa’s Naughty List 8:30 pm · Social dancing and requests 8:50 pm · Bradley Rivers live 9:00 pm · Finish 1:00 am Saturday 19 December`;
}

function ticketDefinition(code){return CLASS_TICKET_DEFINITIONS[String(code||'')]||null;}
function ticketSnapshotCode(row){return row?.ticket_product_code||row?.ticket_type||'CLASS_SOCIAL';}
function ticketSnapshotLabel(row){return row?.ticket_product_label||ticketDefinition(ticketSnapshotCode(row))?.label||'Class + Social';}
function ticketTimeText(value){
  if(!value)return '';
  if(/^([01]\d|2[0-3]):[0-5]\d$/.test(String(value)))return String(value);
  const date=new Date(value);return Number.isNaN(date.getTime())?String(value):(londonDateParts(value).time||String(value));
}
function ticketSnapshotText(row){
  const label=ticketSnapshotLabel(row),code=ticketSnapshotCode(row);
  if(isChristmasHoedown(row))return christmasHoedownTicketText(label);
  const sunday=sundaySessionCompositionText(row);
  if(sunday)return `${label} · ${sunday}`;
  if(code==='SOCIAL_ONLY'){
    const entry=row?.ticket_entry_at||row?.ticket_entry_time;
    return `${label}${entry?` · Entry from ${ticketTimeText(entry)}`:''}`;
  }
  if(['BEGINNER_SOCIAL','IMPROVER_SOCIAL','BEGINNER_IMPROVER_SOCIAL'].includes(code)){
    const start=ticketTimeText(row?.ticket_starts_at),end=ticketTimeText(row?.ticket_ends_at);
    return `${label}${start?` · Teaching ${start}${end?`–${end}`:''} + social afterwards`:''}`;
  }
  return label;
}

async function classTicketProducts(env,klass,{includeDisabled=false}={}){
  if(!klass)return [];
  if(isChristmasHoedown(klass))return [christmasHoedownProduct()];
  if(klass.special_booking_format==='SUNDAY_SESSIONS')return sundaySessionProducts();
  if(klass.booking_format==='BEGINNER_IMPROVER'){
    const result=await env.BOOKINGS_DB.prepare(`SELECT * FROM class_ticket_products WHERE class_id=? ${includeDisabled?'':'AND enabled=1'} ORDER BY display_order,product_code`).bind(klass.id).all();
    return (result.results||[]).map(row=>({...ticketDefinition(row.product_code),...row,code:row.product_code,price_pence:Number(row.price_pence),class_pass_eligible:Number(row.class_pass_eligible)===1,class_pass_credit_cost:Number(row.class_pass_credit_cost||1)}));
  }
  const pass=await env.BOOKINGS_DB.prepare(`SELECT eligible FROM class_pass_class_eligibility WHERE class_id=?`).bind(klass.id).first().catch(()=>null);
  const rows=[{...ticketDefinition('CLASS_SOCIAL'),code:'CLASS_SOCIAL',enabled:1,price_pence:Number(klass.price_pence||0),starts_at:klass.starts_at,ends_at:klass.ends_at,entry_at:null,class_pass_eligible:Number(pass?.eligible)===1,class_pass_credit_cost:1,display_order:10}];
  if(Number(klass.social_only_enabled)===1)rows.push({...ticketDefinition('SOCIAL_ONLY'),code:'SOCIAL_ONLY',enabled:1,price_pence:Number(klass.social_only_price_pence||0),starts_at:null,ends_at:null,entry_at:klass.social_only_entry_time,class_pass_eligible:false,class_pass_credit_cost:1,display_order:40});
  return rows;
}

function anniversaryTicketProduct(klass,release){
  if(!klass||!release)return null;
  const label=String(release.name||'').trim()||'Anniversary admission';
  return {...ticketDefinition('CLASS_SOCIAL'),code:'CLASS_SOCIAL',enabled:1,label,
    sumup_description:label,price_pence:Number(release.price_pence||0),starts_at:klass.starts_at,
    ends_at:klass.ends_at,entry_at:null,remaining:Number(release.remaining||0),
    class_pass_eligible:false,class_pass_credit_cost:1,display_order:10};
}

async function resolveTicketProduct(env,klass,body,{anniversary=false,anniversaryRelease=null}={}){
  const supplied=Object.prototype.hasOwnProperty.call(body||{},'ticket_product_code')||Object.prototype.hasOwnProperty.call(body||{},'ticket_type');
  const code=clean(body?.ticket_product_code??body?.ticket_type,40);
  if(supplied&&!code)return {error:'Unsupported ticket type.',status:400};
  if(isChristmasHoedown(klass))return !supplied||code==='CLASS_SOCIAL'?{product:christmasHoedownProduct()}:{error:'Christmas Hoedown has one £8 admission ticket; other class and social-only options are not available.',status:409};
  if(anniversary){
    if(supplied&&code!=='CLASS_SOCIAL')return {error:'That ticket type is not available for the Anniversary event.',status:409};
    const product=anniversaryTicketProduct(klass,anniversaryRelease);
    if(!product)return {error:'Anniversary tickets are currently sold out.',status:409};
    return {product};
  }
  if(klass.booking_format==='BEGINNER_IMPROVER'&&!supplied)return {error:'Choose a ticket type for this class.',status:400};
  const requested=code||(klass.booking_format==='STANDARD'?'CLASS_SOCIAL':'');
  if(!ticketDefinition(requested))return {error:'Unsupported ticket type.',status:400};
  const products=await classTicketProducts(env,klass);
  const product=products.find(item=>item.code===requested&&Number(item.enabled)!==0);
  if(!product)return {error:'That ticket is not available for this class.',status:409};
  return {product};
}

function londonTodayStartIso(now=new Date()){
  const localDate=londonCalendarDate(now);
  if(!localDate)return now.toISOString();
  return londonLocalClassDate(`${localDate}T00:00:00`,'London day boundary').toISOString();
}

function addCalendarDays(isoDate,days){
  const match=String(isoDate||'').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if(!match)return '';
  const date=new Date(Date.UTC(Number(match[1]),Number(match[2])-1,Number(match[3])));
  if(date.getUTCFullYear()!==Number(match[1])||date.getUTCMonth()!==Number(match[2])-1||date.getUTCDate()!==Number(match[3]))return '';
  date.setUTCDate(date.getUTCDate()+Number(days||0));
  return date.toISOString().slice(0,10);
}

function classPassValidThrough(purchasedAt,validityDays){
  const purchaseDate=londonCalendarDate(purchasedAt);
  const days=Number(validityDays);
  if(!purchaseDate||!Number.isInteger(days)||days<=0)return '';
  return addCalendarDays(purchaseDate,days-1);
}

function classPassDerivedStatus(pass,balance,onDate=londonCalendarDate()){
  if(!pass)return 'UNAVAILABLE';
  if(pass.status==='CANCELLED')return 'CANCELLED';
  if(pass.status!=='ACTIVE')return 'PENDING';
  if(!pass.valid_through||String(pass.valid_through)<String(onDate))return 'EXPIRED';
  if(Number(balance||0)<=0)return 'USED';
  return 'ACTIVE';
}

async function activeClassPassProducts(env){
  const result=await env.BOOKINGS_DB.prepare(`
    SELECT id,code,name,price_pence,original_credits,validity_days,display_order
    FROM class_pass_products WHERE active=1
    ORDER BY display_order,name
  `).all();
  return result.results||[];
}
async function publicClassPassProducts(env){
  if(!env.BOOKINGS_DB)return json({error:'Booking database is not connected.'},503);
  // Use the installed class pass schema without running site-wide setup on each request.
  const products=await activeClassPassProducts(env);
  return json(products.map(product=>({id:product.id,name:product.name,price_pence:Number(product.price_pence),credits:Number(product.original_credits),validity_days:Number(product.validity_days)})));
}

async function memberClassPasses(env,memberId){
  const result=await env.BOOKINGS_DB.prepare(`
    SELECT mp.*,p.code product_code,p.name product_name,p.validity_days,
      COALESCE((SELECT SUM(l.amount) FROM class_pass_credit_ledger l WHERE l.pass_id=mp.id),0) remaining_credits
    FROM member_passes mp JOIN class_pass_products p ON p.id=mp.product_id
    WHERE mp.member_id=?
    ORDER BY mp.valid_through,mp.created_at,mp.id
  `).bind(memberId).all();
  const today=londonCalendarDate();
  return (result.results||[]).map(pass=>({...pass,
    remaining_credits:Number(pass.remaining_credits||0),
    derived_status:classPassDerivedStatus(pass,pass.remaining_credits,today)
  }));
}

async function memberClassPassList(request,env){
  if(!env.BOOKINGS_DB)return json({error:'Booking database is not connected.'},503);
  // Use the installed class pass schema without running site-wide setup on each request.
  const session=await memberSession(request,env);
  if(!session)return json({error:'Please log in to view your class passes.'},401);
  const passes=await memberClassPasses(env,session.member_id);
  const bookingsResult=await env.BOOKINGS_DB.prepare(`
    SELECT b.class_pass_id,b.status,c.title,c.starts_at,c.venue,
      EXISTS(SELECT 1 FROM class_pass_credit_ledger returned
        WHERE returned.booking_id=b.id AND returned.pass_id=b.class_pass_id
          AND returned.member_id=? AND returned.event_type='CLASS_CREDIT_RETURN' AND returned.amount>0) credit_returned
    FROM bookings b JOIN member_passes mp ON mp.id=b.class_pass_id
    LEFT JOIN classes c ON c.id=b.class_id
    WHERE mp.member_id=? AND b.customer_id=? AND b.payment_provider='CLASS_PASS'
    ORDER BY c.starts_at DESC,b.created_at DESC
  `).bind(session.member_id,session.member_id,session.customer_id).all();
  const bookingsByPass=new Map();
  for(const booking of bookingsResult.results||[]){
    const rows=bookingsByPass.get(booking.class_pass_id)||[];
    rows.push({title:booking.title||'Boot Scootin’ class',starts_at:booking.starts_at||null,
      venue:booking.venue||'',status:booking.status,credit_returned:Boolean(booking.credit_returned)});
    bookingsByPass.set(booking.class_pass_id,rows);
  }
  const products=(await activeClassPassProducts(env)).map(product=>({id:product.id,name:product.name,
    price_pence:Number(product.price_pence),original_credits:Number(product.original_credits),validity_days:Number(product.validity_days)}));
  return json({ok:true,passes:passes.map(pass=>({id:pass.id,product_name:pass.product_name,
    purchased_at:pass.purchased_at||null,valid_through:pass.valid_through||null,
    original_credits:Number(pass.original_credits),remaining_credits:Number(pass.remaining_credits),
    status:pass.derived_status,product_id:pass.product_id,bookings:bookingsByPass.get(pass.id)||[]})),products});
}

async function classPassBalance(env,passId,memberId){
  const row=await env.BOOKINGS_DB.prepare(`
    SELECT COALESCE(SUM(l.amount),0) balance
    FROM member_passes p LEFT JOIN class_pass_credit_ledger l ON l.pass_id=p.id
    WHERE p.id=? AND p.member_id=?
  `).bind(passId,memberId).first();
  return row?Number(row.balance||0):null;
}

async function appendClassPassLedgerEvent(env,{
  passId,memberId,bookingId=null,amount,eventType,reason,actorType,actorId=null,idempotencyKey
}){
  const delta=Number(amount);
  if(!passId||!memberId||!Number.isInteger(delta)||delta===0||!eventType||!reason||!actorType||!idempotencyKey){
    return {ok:false,code:'INVALID_LEDGER_EVENT'};
  }
  const result=await env.BOOKINGS_DB.prepare(`
    INSERT OR IGNORE INTO class_pass_credit_ledger(
      id,pass_id,member_id,booking_id,amount,event_type,reason,actor_type,actor_id,idempotency_key
    )
    SELECT ?,p.id,p.member_id,?,?,?,?,?,?,?
    FROM member_passes p
    WHERE p.id=? AND p.member_id=?
      AND (? > 0 OR COALESCE((
        SELECT SUM(existing.amount) FROM class_pass_credit_ledger existing WHERE existing.pass_id=p.id
      ),0) + ? >= 0)
  `).bind(
    crypto.randomUUID(),bookingId,delta,eventType,reason,actorType,actorId,idempotencyKey,
    passId,memberId,delta,delta
  ).run();
  const event=await env.BOOKINGS_DB.prepare(`
    SELECT * FROM class_pass_credit_ledger WHERE idempotency_key=?
  `).bind(idempotencyKey).first();
  if(event){
    const same=event.pass_id===passId&&event.member_id===memberId&&Number(event.amount)===delta&&event.event_type===eventType;
    return same
      ?{ok:true,created:Number(result?.meta?.changes||0)>0,event,balance:await classPassBalance(env,passId,memberId)}
      :{ok:false,code:'IDEMPOTENCY_KEY_CONFLICT'};
  }
  const owned=await env.BOOKINGS_DB.prepare(`SELECT id FROM member_passes WHERE id=? AND member_id=?`).bind(passId,memberId).first();
  return {ok:false,code:owned?'INSUFFICIENT_CREDITS':'PASS_NOT_FOUND'};
}

async function earliestExpiringEligiblePass(env,{memberId,classId,productEligible=null,creditCost=1}){
  const klass=await env.BOOKINGS_DB.prepare(`
    SELECT c.id,c.starts_at,COALESCE(e.eligible,0) pass_eligible
    FROM classes c LEFT JOIN class_pass_class_eligibility e ON e.class_id=c.id
    WHERE c.id=?
  `).bind(classId).first();
  if(!klass||(productEligible===null?Number(klass.pass_eligible)!==1:productEligible!==true))return null;
  const classDate=londonCalendarDate(klass.starts_at);
  if(!classDate)return null;
  const pass=await env.BOOKINGS_DB.prepare(`
    SELECT mp.*,p.code product_code,p.name product_name,
      COALESCE((SELECT SUM(l.amount) FROM class_pass_credit_ledger l WHERE l.pass_id=mp.id),0) remaining_credits
    FROM member_passes mp JOIN class_pass_products p ON p.id=mp.product_id
    WHERE mp.member_id=? AND mp.status='ACTIVE'
      AND mp.valid_through>=?
      AND COALESCE((SELECT SUM(l.amount) FROM class_pass_credit_ledger l WHERE l.pass_id=mp.id),0)>=?
    ORDER BY mp.valid_through,COALESCE(mp.purchased_at,mp.created_at),mp.id
    LIMIT 1
  `).bind(memberId,classDate,Math.max(1,Number(creditCost)||1)).first();
  return pass?{...pass,remaining_credits:Number(pass.remaining_credits||0),class_date:classDate}:null;
}

function safeClassPass(pass){
  if(!pass)return null;
  return {
    id:pass.id,
    product_id:pass.product_id,
    product_name:pass.product_name||null,
    status:pass.status,
    purchased_at:pass.purchased_at||null,
    valid_through:pass.valid_through||null,
    original_credits:Number(pass.original_credits||0),
    remaining_credits:Number(pass.remaining_credits||0),
    purchase_amount_pence:Number(pass.purchase_amount_pence||0),
    currency:pass.currency||'GBP',
    created_at:pass.created_at||null
  };
}

async function classPassForMember(env,passId,memberId){
  return env.BOOKINGS_DB.prepare(`
    SELECT mp.*,p.name product_name,p.validity_days,
      COALESCE((SELECT SUM(l.amount) FROM class_pass_credit_ledger l WHERE l.pass_id=mp.id),0) remaining_credits
    FROM member_passes mp JOIN class_pass_products p ON p.id=mp.product_id
    WHERE mp.id=? AND mp.member_id=?
  `).bind(passId,memberId).first();
}

async function appendClassPassAudit(env,{passId,action,actorType,actorId=null,reason,previous=null,next=null,idempotencyKey}){
  return env.BOOKINGS_DB.prepare(`
    INSERT OR IGNORE INTO class_pass_audit_log(
      id,pass_id,action,actor_type,actor_id,reason,previous_json,next_json,idempotency_key
    ) VALUES(?,?,?,?,?,?,?,?,?)
  `).bind(
    crypto.randomUUID(),passId,action,actorType,actorId,reason,
    previous===null?null:JSON.stringify(previous),next===null?null:JSON.stringify(next),idempotencyKey
  ).run();
}

async function applySumUpClassPassState(env,pass,checkout,actor='SUMUP_RECONCILIATION'){
  if(!pass||!checkout)return pass;
  const checkoutStatus=String(checkout.status||'').toUpperCase();
  if(checkout.id!==pass.provider_checkout_id||checkout.currency!=='GBP'||Math.round(Number(checkout.amount)*100)!==Number(pass.purchase_amount_pence)||checkout.merchant_code!==String(env.SUMUP_MERCHANT_CODE)||!Array.isArray(checkout.transactions))return pass;
  const successful=checkout.transactions.filter(t=>t?.status==='SUCCESSFUL'&&t.id&&t.currency==='GBP'&&Math.round(Number(t.amount)*100)===Number(pass.purchase_amount_pence));
  if(checkoutStatus==='PAID'&&successful.length!==1)return pass;
  if(['FAILED','CANCELLED','EXPIRED'].includes(checkoutStatus)&&checkout.transactions.some(t=>['SUCCESSFUL','PENDING'].includes(t?.status)))return pass;
  const transactionId=successful.length===1?clean(successful[0].id,180):null;

  if(checkoutStatus==='PAID'){
    const purchasedAt=pass.purchased_at||new Date().toISOString();
    const validThrough=pass.valid_through||classPassValidThrough(purchasedAt,Number(pass.validity_days));
    if(!validThrough)throw new Error('CLASS_PASS_VALIDITY_INVALID');
    try{
      await env.BOOKINGS_DB.batch([
        env.BOOKINGS_DB.prepare(`
          UPDATE member_passes
          SET status='ACTIVE',purchased_at=COALESCE(purchased_at,?),
              original_valid_through=COALESCE(original_valid_through,?),valid_through=COALESCE(valid_through,?),
              provider_transaction_id=COALESCE(provider_transaction_id,?),updated_at=CURRENT_TIMESTAMP
          WHERE id=? AND provider_checkout_id=? AND status IN ('PENDING','ACTIVE')
            AND (provider_transaction_id IS NULL OR provider_transaction_id=?)
        `).bind(purchasedAt,validThrough,validThrough,transactionId,pass.id,pass.provider_checkout_id,transactionId),
        env.BOOKINGS_DB.prepare(`
          INSERT OR IGNORE INTO class_pass_credit_ledger(
            id,pass_id,member_id,amount,event_type,reason,actor_type,actor_id,idempotency_key
          )
          SELECT ?,mp.id,mp.member_id,mp.original_credits,'PASS_PURCHASE',?,'SYSTEM',?,?
          FROM member_passes mp
          WHERE mp.id=? AND mp.member_id=? AND mp.status='ACTIVE'
            AND mp.provider_checkout_id=? AND (mp.provider_transaction_id IS ? OR mp.provider_transaction_id=?)
        `).bind(crypto.randomUUID(),`Paid ${pass.product_name||'class pass'} purchase`,actor,
          `class-pass-purchase:${pass.id}`,pass.id,pass.member_id,pass.provider_checkout_id,transactionId,transactionId),
        env.BOOKINGS_DB.prepare(`
          INSERT OR IGNORE INTO class_pass_audit_log(
            id,pass_id,action,actor_type,actor_id,reason,previous_json,next_json,idempotency_key
          )
          SELECT ?,mp.id,'PASS_ACTIVATED','SYSTEM',?,'SumUp payment confirmed',?,?,?
          FROM member_passes mp
          WHERE mp.id=? AND mp.member_id=? AND mp.status='ACTIVE'
            AND mp.provider_checkout_id=? AND (mp.provider_transaction_id IS ? OR mp.provider_transaction_id=?)
        `).bind(crypto.randomUUID(),actor,JSON.stringify({status:pass.status}),
          JSON.stringify({status:'ACTIVE',purchased_at:purchasedAt,valid_through:validThrough}),
          `class-pass-activated:${pass.id}`,pass.id,pass.member_id,pass.provider_checkout_id,transactionId,transactionId)
      ]);
    }catch(error){
      if(String(error?.message||error).toLowerCase().includes('unique'))throw new Error('CLASS_PASS_TRANSACTION_ALREADY_USED');
      throw error;
    }
    const activated=await env.BOOKINGS_DB.prepare(`SELECT * FROM member_passes WHERE id=?`).bind(pass.id).first();
    if(!activated||activated.status!=='ACTIVE'||(transactionId&&activated.provider_transaction_id!==transactionId)){
      throw new Error('CLASS_PASS_PAYMENT_MISMATCH');
    }
    await sendClassPassEmailOnce(env,{key:`CLASS_PASS_PURCHASED:${pass.id}`,type:'CLASS_PASS_PURCHASED',passId:pass.id}).catch(()=>{});
  }else if(['FAILED','CANCELLED','EXPIRED'].includes(checkoutStatus)&&pass.status==='PENDING'){
    await env.BOOKINGS_DB.batch([
      env.BOOKINGS_DB.prepare(`
        UPDATE member_passes SET status='CANCELLED',updated_at=CURRENT_TIMESTAMP
        WHERE id=? AND provider_checkout_id=? AND status='PENDING'
      `).bind(pass.id,pass.provider_checkout_id),
      env.BOOKINGS_DB.prepare(`
        INSERT OR IGNORE INTO class_pass_audit_log(
          id,pass_id,action,actor_type,actor_id,reason,previous_json,next_json,idempotency_key
        )
        SELECT ?,mp.id,?,'SYSTEM',?,?,?, ?,?
        FROM member_passes mp WHERE mp.id=? AND mp.status='CANCELLED' AND mp.provider_checkout_id=?
      `).bind(crypto.randomUUID(),`PAYMENT_${checkoutStatus}`,actor,`SumUp checkout ${checkoutStatus.toLowerCase()}`,
        JSON.stringify({status:'PENDING'}),JSON.stringify({status:'CANCELLED'}),
        `class-pass-payment-${checkoutStatus.toLowerCase()}:${pass.id}`,pass.id,pass.provider_checkout_id)
    ]);
  }
  return env.BOOKINGS_DB.prepare(`
    SELECT mp.*,p.name product_name,p.validity_days,
      COALESCE((SELECT SUM(l.amount) FROM class_pass_credit_ledger l WHERE l.pass_id=mp.id),0) remaining_credits
    FROM member_passes mp JOIN class_pass_products p ON p.id=mp.product_id WHERE mp.id=?
  `).bind(pass.id).first();
}

async function syncSumUpClassPass(env,pass,actor='SUMUP_STATUS_CHECK'){
  if(!pass?.provider_checkout_id||!sumUpConfigured(env))return pass;
  const checkout=await retrieveSumUpCheckout(env,pass.provider_checkout_id);
  return checkout?applySumUpClassPassState(env,pass,checkout,actor):pass;
}

async function createClassPassCheckout(request,env){
  if(!env.BOOKINGS_DB)return json({error:'Booking database is not connected.'},503);
  // Use the installed class pass schema without running site-wide setup on each request.
  const session=await memberSession(request,env);
  if(!session)return json({error:'Please log in to purchase a class pass.'},401);
  if(!sameOriginWrite(request))return json({error:'This purchase request could not be verified.'},403);
  if(!sumUpConfigured(env))return json({error:'Secure SumUp payment is not available right now. No payment has been taken.'},503);
  const body=await request.json().catch(()=>null);
  const productId=clean(body?.product_id,80);
  const product=productId?await env.BOOKINGS_DB.prepare(`
    SELECT id,code,name,price_pence,original_credits,validity_days
    FROM class_pass_products WHERE id=? AND active=1
  `).bind(productId).first():null;
  if(!product)return json({error:'Choose an available class pass.'},400);

  const previous=await env.BOOKINGS_DB.prepare(`SELECT mp.*,p.name product_name,p.validity_days FROM member_passes mp JOIN class_pass_products p ON p.id=mp.product_id WHERE mp.member_id=? AND mp.product_id=? AND mp.status='PENDING' ORDER BY mp.created_at LIMIT 2`).bind(session.member_id,product.id).all();
  const pending=previous.results||[];
  if(pending.length>1)return json({error:'More than one pending purchase needs verification. Please contact Boot Scootin’ before paying again.'},409);
  if(pending.length){
    const pass=pending[0];
    if(!pass.provider_checkout_id)return json({error:'Your previous payment is being verified. Please contact Boot Scootin’ before trying again.'},409);
    let checkout;
    try{checkout=await retrieveSumUpCheckout(env,pass.provider_checkout_id);}catch{}
    if(!checkout||checkout.id!==pass.provider_checkout_id||checkout.currency!=='GBP'||Math.round(Number(checkout.amount)*100)!==Number(pass.purchase_amount_pence)||checkout.merchant_code!==String(env.SUMUP_MERCHANT_CODE)||!Array.isArray(checkout.transactions))
      return json({error:'Your previous payment could not be verified. Please contact Boot Scootin’ before trying again.'},409);
    if(checkout.status==='PAID'){
      const successful=(checkout.transactions||[]).filter(t=>t.status==='SUCCESSFUL'&&t.id&&t.currency==='GBP'&&Math.round(Number(t.amount)*100)===Number(pass.purchase_amount_pence));
      if(successful.length!==1)return json({error:'Your payment needs manual verification. Please do not pay again.'},409);
      const activated=await applySumUpClassPassState(env,pass,checkout,'MEMBER_RESUME');
      if(activated?.status!=='ACTIVE')return json({error:'Your payment is being verified. Please do not pay again.'},409);
      return json({ok:true,status:'ACTIVE',purchase_id:pass.id});
    }
    if(['EXPIRED','FAILED','CANCELLED'].includes(checkout.status)&&!(checkout.transactions||[]).some(t=>t.status==='SUCCESSFUL'||t.status==='PENDING')){
      const cancelled=await applySumUpClassPassState(env,pass,checkout,'MEMBER_RESUME');
      if(cancelled?.status!=='CANCELLED')return json({error:'Your previous payment is being verified. Please do not pay again.'},409);
      return json({ok:true,status:'RESTART_REQUIRED',purchase_id:pass.id});
    }
    let url;
    try{const parsed=new URL(checkout.hosted_checkout_url||checkout.hosted_checkout?.url||'');if(parsed.protocol==='https:')url=parsed.href;}catch{}
    if(checkout.status==='PENDING'&&url)return json({ok:true,status:'PENDING',purchase_id:pass.id,checkout_url:url});
    return json({error:'Your previous payment is unresolved. Please do not start another payment.'},409);
  }

  const id=crypto.randomUUID();
  const reference=`BSP-${new Date().toISOString().slice(2,10).replaceAll('-','')}-${crypto.randomUUID().slice(0,8).toUpperCase()}`;
  const inserted=await env.BOOKINGS_DB.prepare(`
    INSERT INTO member_passes(
      id,member_id,customer_id,product_id,status,original_credits,purchase_amount_pence,currency,payment_provider
    ) SELECT ?,?,?,?,'PENDING',?,?,'GBP','SUMUP' WHERE NOT EXISTS(SELECT 1 FROM member_passes WHERE member_id=? AND product_id=? AND status='PENDING')
  `).bind(id,session.member_id,session.customer_id,product.id,Number(product.original_credits),Number(product.price_pence),session.member_id,product.id).run();
  if(!Number(inserted.meta?.changes))return json({error:'A purchase is already being prepared. Please refresh your passes.'},409);
  await appendClassPassAudit(env,{
    passId:id,action:'PURCHASE_STARTED',actorType:'MEMBER',actorId:session.member_id,
    reason:'Member started secure SumUp checkout',next:{product_id:product.id,status:'PENDING',checkout_reference:reference},
    idempotencyKey:`class-pass-purchase-started:${id}`
  });

  try{
    const origin=new URL(request.url).origin;
    const response=await sumUpFetch(env,'/v0.1/checkouts',{
      method:'POST',body:JSON.stringify({
        checkout_reference:reference,
        amount:Number((Number(product.price_pence)/100).toFixed(2)),currency:'GBP',
        merchant_code:String(env.SUMUP_MERCHANT_CODE),description:`Boot Scootin’ ${product.name}`,
        redirect_url:`${origin}/member-hub.html?class_pass_purchase=${encodeURIComponent(id)}`,
        return_url:`${origin}/api/sumup-webhook`,hosted_checkout:{enabled:true}
      })
    });
    const checkout=await response.json().catch(()=>({}));
    const rawUrl=checkout.hosted_checkout_url||checkout.hosted_checkout?.url||'';
    let checkoutUrl='';
    try{const parsed=new URL(rawUrl);if(parsed.protocol==='https:')checkoutUrl=parsed.toString();}catch(_){}
    if(!response.ok||!checkout.id||!checkoutUrl)throw new Error(clean(checkout?.message||checkout?.error_message||checkout?.error||'SUMUP_CHECKOUT_FAILED',180));
    await env.BOOKINGS_DB.prepare(`UPDATE member_passes SET provider_checkout_id=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='PENDING'`)
      .bind(clean(checkout.id,180),id).run();
    return json({ok:true,purchase_id:id,status:'PENDING',checkout_url:checkoutUrl,product:{id:product.id,name:product.name}},201);
  }catch(error){
    // A provider response or D1 write may have been lost. Preserve the pending purchase.
    await appendClassPassAudit(env,{
      passId:id,action:'CHECKOUT_CREATION_FAILED',actorType:'SYSTEM',actorId:'SUMUP_CHECKOUT',
      reason:'SumUp checkout outcome requires verification',previous:{status:'PENDING'},next:{status:'PENDING'},
      idempotencyKey:`class-pass-checkout-failed:${id}`
    });
    return json({error:'SumUp could not confirm the payment link. Please contact Boot Scootin’ before trying again.'},502);
  }
}

async function classPassPurchaseStatus(request,env,url){
  if(!env.BOOKINGS_DB)return json({error:'Booking database is not connected.'},503);
  // Use the installed class pass schema without running site-wide setup on each request.
  const session=await memberSession(request,env);
  if(!session)return json({error:'Please log in to view this purchase.'},401);
  const purchaseId=clean(url.searchParams.get('purchase_id'),80);
  if(!purchaseId)return json({error:'Purchase reference is missing.'},400);
  let pass=await classPassForMember(env,purchaseId,session.member_id);
  if(!pass)return json({error:'Class-pass purchase not found.'},404);
  if(['PENDING','ACTIVE'].includes(pass.status)&&pass.provider_checkout_id){
    pass=await syncSumUpClassPass(env,pass,'MEMBER_STATUS_CHECK');
  }
  return json({ok:true,pass:safeClassPass(pass)});
}

function classCreditOperationId(value){
  const id=String(value||'').trim();
  return /^[A-Za-z0-9_-]{12,100}$/.test(id)?id:'';
}

async function classCreditOptions(request,env,url){
  if(!env.BOOKINGS_DB)return json({error:'Booking database is not connected.'},503);
  await ensureBookingSchema(env);
  const session=await memberSession(request,env);
  if(!session)return json({authenticated:false,can_use_credit:false},401);
  const classId=clean(url.searchParams.get('class_id'),120);
  const productCode=clean(url.searchParams.get('ticket_product_code')||url.searchParams.get('ticket_type'),40);
  const klass=classId?await env.BOOKINGS_DB.prepare(`
    SELECT c.*,COALESCE(e.eligible,0) pass_eligible,
      c.capacity-COALESCE((SELECT SUM(b.quantity) FROM bookings b WHERE b.class_id=c.id AND (b.status='PAID' OR (b.status='PENDING' AND b.payment_provider='MANUAL'))),0)
      -COALESCE((SELECT SUM(h.quantity) FROM booking_holds h WHERE h.class_id=c.id AND julianday(h.expires_at)>julianday('now')),0)
      -COALESCE((SELECT SUM(g.places) FROM class_guest_list g WHERE g.class_id=c.id AND g.status='ACTIVE'),0) spaces_remaining
    FROM classes c LEFT JOIN class_pass_class_eligibility e ON e.class_id=c.id WHERE c.id=?
  `).bind(classId).first():null;
  if(!klass||klass.status!=='open'||new Date(klass.starts_at).getTime()<=Date.now())return json({authenticated:true,can_use_credit:false});
  const anniversaryClass=await env.BOOKINGS_DB.prepare(`SELECT id FROM anniversary_events WHERE class_id=? AND active=1`).bind(classId).first().catch(()=>null);
  if(anniversaryClass)return json({authenticated:true,can_use_credit:false,special_event:true});
  const resolved=await resolveTicketProduct(env,klass,{ticket_product_code:productCode||undefined});
  if(resolved.error)return json({authenticated:true,can_use_credit:false,reason:resolved.error});
  const eligible=resolved.product.class_pass_eligible===true;
  const pass=eligible?await earliestExpiringEligiblePass(env,{memberId:session.member_id,classId,productEligible:true,creditCost:resolved.product.class_pass_credit_cost}):null;
  return json({
    authenticated:true,can_use_credit:Boolean(pass),class_full:Number(klass.spaces_remaining||0)<1,
    ticket_product_code:resolved.product.code,credit_cost:Number(resolved.product.class_pass_credit_cost||1),
    pass:pass?{product_name:pass.product_name,remaining_credits:Number(pass.remaining_credits),valid_through:pass.valid_through}:null
  });
}

async function createClassCreditBooking(request,env){
  if(!env.BOOKINGS_DB)return json({error:'Booking database is not connected.'},503);
  await ensureBookingSchema(env);
  const session=await memberSession(request,env);
  if(!session)return json({error:'Please log in to use a class credit.'},401);
  if(!sameOriginWrite(request))return json({error:'This booking request could not be verified.'},403);
  const body=await request.json().catch(()=>null);
  const classId=clean(body?.class_id,120),operationId=classCreditOperationId(body?.operation_id);
  if(!classId||!operationId)return json({error:'Choose a class and retry the booking.'},400);
  const operationKey=`class-pass-booking:${session.member_id}:${operationId}`;
  const bookingId=`cpb-${await memberSha256Hex(operationKey)}`;
  const existing=await env.BOOKINGS_DB.prepare(`
    SELECT b.* FROM bookings b LEFT JOIN class_pass_credit_ledger l ON l.id=b.class_pass_ledger_id
    WHERE b.id=? AND b.customer_id=? AND (l.idempotency_key=? OR b.payment_provider='CLASS_PASS')
  `).bind(bookingId,session.customer_id,operationKey).first();
  const requestedProduct=clean(body?.ticket_product_code??body?.ticket_type,40);
  if(existing){
    if(existing.class_id!==classId||(requestedProduct&&ticketSnapshotCode(existing)!==requestedProduct))return json({error:'That operation reference was already used for a different class or ticket.'},409);
    return json({ok:true,idempotent:true,reference:existing.reference,status:existing.status,secure_token:existing.secure_token,customer_token:existing.customer_token,total_pence:0,payment_enabled:false},200);
  }
  const waitingId=`cpw-${await memberSha256Hex(operationKey)}`;
  const existingWait=await env.BOOKINGS_DB.prepare(`SELECT * FROM waiting_list WHERE id=? AND lower(customer_email)=lower(?)`).bind(waitingId,session.email).first();
  if(existingWait){
    if(existingWait.class_id!==classId||(requestedProduct&&ticketSnapshotCode(existingWait)!==requestedProduct))return json({error:'That operation reference was already used for a different class or ticket.'},409);
    return json({ok:true,idempotent:true,waitlisted:true,status:'WAITLISTED',secure_token:existingWait.secure_token,message:'You are on the waiting list. No class credit has been used.'},200);
  }

  const klass=await env.BOOKINGS_DB.prepare(`
    SELECT c.*,COALESCE(e.eligible,0) pass_eligible
    FROM classes c LEFT JOIN class_pass_class_eligibility e ON e.class_id=c.id
    WHERE c.id=? AND c.status='open' AND c.starts_at>?
  `).bind(classId,new Date().toISOString()).first();
  if(!klass)return json({error:'This class is no longer open for booking.'},404);
  const anniversaryClass=await env.BOOKINGS_DB.prepare(`SELECT id FROM anniversary_events WHERE class_id=? AND active=1`).bind(classId).first().catch(()=>null);
  if(anniversaryClass)return json({error:'Class credits cannot be used for the anniversary party.'},409);
  const resolved=await resolveTicketProduct(env,klass,body);
  if(resolved.error)return json({error:resolved.error},resolved.status);
  const product=resolved.product,creditCost=Number(product.class_pass_credit_cost||1);
  if(product.class_pass_eligible!==true||product.code==='SOCIAL_ONLY'||product.code==='BEGINNER_IMPROVER_SOCIAL')return json({error:'Class credits are not available for this ticket.'},409);
  const pass=await earliestExpiringEligiblePass(env,{memberId:session.member_id,classId,productEligible:true,creditCost});
  if(!pass)return json({error:'You do not have an active class pass that can be used for this class.'},409);

  const holdId=crypto.randomUUID(),holdExpiry=new Date(Date.now()+15*60*1000).toISOString(),now=new Date().toISOString();
  const held=await env.BOOKINGS_DB.prepare(`
    INSERT INTO booking_holds(id,class_id,quantity,expires_at,ticket_type,ticket_price_pence,ticket_product_code,ticket_product_label,ticket_starts_at,ticket_ends_at,ticket_entry_at)
    SELECT ?,c.id,1,?,NULL,?,?,?,?,?,? FROM classes c
    WHERE c.id=? AND c.status='open' AND c.starts_at>?
      AND 1<=c.capacity
        -COALESCE((SELECT SUM(b.quantity) FROM bookings b WHERE b.class_id=c.id AND (b.status='PAID' OR (b.status='PENDING' AND b.payment_provider='MANUAL'))),0)
        -COALESCE((SELECT SUM(h.quantity) FROM booking_holds h WHERE h.class_id=c.id AND h.expires_at>?),0)
        -COALESCE((SELECT SUM(g.places) FROM class_guest_list g WHERE g.class_id=c.id AND g.status='ACTIVE'),0)
  `).bind(holdId,holdExpiry,Number(product.price_pence),product.code,product.label,product.starts_at||null,product.ends_at||null,product.entry_at||null,classId,now,now).run();
  if(Number(held?.meta?.changes||0)===0){
    const secureToken=crypto.randomUUID()+crypto.randomUUID().replaceAll('-','');
    await env.BOOKINGS_DB.prepare(`
      INSERT OR IGNORE INTO waiting_list(id,class_id,customer_name,customer_email,quantity,status,secure_token,ticket_type,ticket_price_pence,ticket_product_code,ticket_product_label,ticket_starts_at,ticket_ends_at,ticket_entry_at)
      SELECT ?,?,?,?,1,'WAITING',?,NULL,?,?,?,?,?,? FROM classes WHERE id=?
    `).bind(waitingId,classId,session.name,session.email,secureToken,Number(product.price_pence),product.code,product.label,product.starts_at||null,product.ends_at||null,product.entry_at||null,classId).run();
    const wait=await env.BOOKINGS_DB.prepare(`SELECT * FROM waiting_list WHERE id=?`).bind(waitingId).first();
    return json({ok:true,waitlisted:true,status:'WAITLISTED',secure_token:wait?.secure_token||secureToken,message:'The class is full, so you have been added to the waiting list. No class credit has been used.'},201);
  }

  const ledgerId=crypto.randomUUID(),secureToken=crypto.randomUUID()+crypto.randomUUID().replaceAll('-',''),customerToken=crypto.randomUUID()+crypto.randomUUID().replaceAll('-','');
  const reference=`BC-${(await memberSha256Hex(operationKey)).slice(0,12).toUpperCase()}`;
  try{
    const classPassStatements=[
      env.BOOKINGS_DB.prepare(`
        INSERT OR IGNORE INTO bookings(
          id,reference,class_id,hold_id,customer_id,customer_name,customer_email,customer_phone,quantity,
          amount_pence,original_amount_pence,discount_pence,status,payment_provider,secure_token,customer_token,
          terms_accepted_at,paid_at,retention_delete_after,class_pass_id,ticket_type,
          ticket_product_code,ticket_product_label,ticket_unit_price_pence,ticket_starts_at,ticket_ends_at,ticket_entry_at
        )
        SELECT ?,?,?,?,mp.customer_id,?,?,?,1,0,0,0,'PAID','CLASS_PASS',?,?,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP,datetime('now','+24 months'),mp.id,NULL,?,?,?,?,?,?
        FROM member_passes mp
        WHERE mp.id=? AND mp.member_id=? AND mp.customer_id=? AND mp.status='ACTIVE' AND mp.valid_through>=?
          AND COALESCE((SELECT SUM(l.amount) FROM class_pass_credit_ledger l WHERE l.pass_id=mp.id),0)>=?
          AND EXISTS(SELECT 1 FROM booking_holds h WHERE h.id=? AND h.class_id=? AND julianday(h.expires_at)>julianday('now'))
      `).bind(bookingId,reference,classId,holdId,session.name,session.email,session.phone||'',secureToken,customerToken,
        product.code,product.label,Number(product.price_pence),product.starts_at||null,product.ends_at||null,product.entry_at||null,
        pass.id,session.member_id,session.customer_id,pass.class_date,creditCost,holdId,classId),
      env.BOOKINGS_DB.prepare(`
        INSERT OR IGNORE INTO class_pass_credit_ledger(
          id,pass_id,member_id,booking_id,amount,event_type,reason,actor_type,actor_id,idempotency_key
        )
        SELECT ?,mp.id,mp.member_id,b.id,?,'CLASS_BOOKING',?,'MEMBER',mp.member_id,?
        FROM bookings b JOIN member_passes mp ON mp.id=b.class_pass_id
        WHERE b.id=? AND b.customer_id=? AND b.payment_provider='CLASS_PASS' AND b.status='PAID'
          AND COALESCE((SELECT SUM(l.amount) FROM class_pass_credit_ledger l WHERE l.pass_id=mp.id),0)>=?
      `).bind(ledgerId,-creditCost,`${creditCost} class credit${creditCost===1?'':'s'} used`,operationKey,bookingId,session.customer_id,creditCost),
      env.BOOKINGS_DB.prepare(`
        UPDATE bookings SET class_pass_ledger_id=(SELECT id FROM class_pass_credit_ledger WHERE idempotency_key=?)
        WHERE id=? AND customer_id=? AND class_pass_ledger_id IS NULL
      `).bind(operationKey,bookingId,session.customer_id),
      env.BOOKINGS_DB.prepare(`UPDATE booking_holds SET expires_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
        WHERE id=? AND EXISTS(SELECT 1 FROM bookings WHERE id=? AND status='PAID' AND class_pass_ledger_id IS NOT NULL)`).bind(holdId,bookingId),
    ];
    if(await attendeeSchemaAvailable(env))classPassStatements.push(env.BOOKINGS_DB.prepare(`INSERT OR IGNORE INTO booking_attendees(id,booking_id,class_id,place_number,role,snapshot_name,snapshot_email,normalized_email,customer_id)
      SELECT ?,b.id,b.class_id,1,'LEAD',b.customer_name,b.customer_email,lower(trim(b.customer_email)),b.customer_id FROM bookings b WHERE b.id=? AND b.customer_id=?`)
      .bind(crypto.randomUUID(),bookingId,session.customer_id));
    classPassStatements.push(bookingConfirmationInsert(env,bookingId));
    await env.BOOKINGS_DB.batch(classPassStatements);
  }catch(error){
    await env.BOOKINGS_DB.prepare(`UPDATE booking_holds SET expires_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?`).bind(holdId).run().catch(()=>{});
    throw error;
  }
  const booking=await env.BOOKINGS_DB.prepare(`SELECT * FROM bookings WHERE id=? AND customer_id=?`).bind(bookingId,session.customer_id).first();
  if(!booking?.class_pass_ledger_id){
    if(booking)await env.BOOKINGS_DB.prepare(`DELETE FROM bookings WHERE id=? AND class_pass_ledger_id IS NULL`).bind(bookingId).run().catch(()=>{});
    await reconcileClassSold(env,classId);
    return json({error:'That class place or class credit was just taken. Please refresh and try again.'},409);
  }
  await reconcileClassSold(env,classId);
  const confirmed=await bookingWithClass(env,booking.id);
  if(confirmed)await deliverBookingNotification(env,confirmed,'BOOKING_CONFIRMED').catch(()=>{});
  await sendClassPassBalanceEmail(env,pass.id,booking.id,booking.class_pass_ledger_id).catch(()=>{});
  return json({ok:true,reference:booking.reference,status:'PAID',secure_token:booking.secure_token,customer_token:booking.customer_token,total_pence:0,payment_enabled:false,class_credit_used:true},201);
}

function admissionRewardDerivedStatus(reward,balance,today=londonCalendarDate()){
  if(reward.status==='REVOKED')return 'REVOKED';
  if(String(reward.active_from)>today)return 'SCHEDULED';
  if(Number(balance)>0&&reward.minimum_sessions&&!reward.guaranteed_through&&String(reward.expires_on)<today)return 'AWAITING_SCHEDULE';
  if(String(reward.expires_on)<today)return 'EXPIRED';
  return Number(balance)>0?'ACTIVE':'USED';
}

async function refreshAdmissionRewardGuarantees(env,actor='SYSTEM'){
  const db=env.BOOKINGS_DB;
  const rows=(await db.prepare(`SELECT r.id,r.expires_on,h.scheduled_through guaranteed_through FROM customer_admission_rewards r JOIN admission_reward_guarantee_horizon h ON h.reward_id=r.id
    WHERE r.status='ACTIVE' AND h.scheduled_through>r.expires_on`).all()).results||[];
  for(const row of rows){
    const operation=crypto.randomUUID(),key=`guarantee-extension:${row.id}:${row.guaranteed_through}`;
    await db.batch([
      db.prepare(`INSERT OR IGNORE INTO admission_reward_audit(id,reward_id,program_id,action,reason,actor,metadata_json,idempotency_key)
        SELECT ?,r.id,r.program_id,'EXPIRY_EXTENDED','Minimum approved Friday session guarantee',?,json_object('previous_expiry',r.expires_on,'new_expiry',h.scheduled_through),?
        FROM customer_admission_rewards r JOIN admission_reward_guarantee_horizon h ON h.reward_id=r.id WHERE r.id=? AND r.status='ACTIVE' AND h.scheduled_through=? AND h.scheduled_through>r.expires_on`).bind(operation,actor,key,row.id,row.guaranteed_through),
      db.prepare(`UPDATE customer_admission_rewards SET expires_on=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND expires_on<? AND EXISTS(SELECT 1 FROM admission_reward_audit WHERE id=?)`).bind(row.guaranteed_through,row.id,row.guaranteed_through,operation)
    ]);
  }
}

async function memberAdmissionRewards(env,session,{includeClasses=false}={}){
  const result=await env.BOOKINGS_DB.prepare(`
    SELECT r.*,p.code program_code,p.name program_name,p.description,h.minimum_sessions,h.guaranteed_through,h.scheduled_through,
      COALESCE((SELECT SUM(l.amount) FROM admission_reward_ledger l WHERE l.reward_id=r.id),0) remaining_admissions
    FROM customer_admission_rewards r
    JOIN admission_reward_programs p ON p.id=r.program_id
    LEFT JOIN admission_reward_guarantee_horizon h ON h.reward_id=r.id
    WHERE r.member_id=? AND r.customer_id=?
    ORDER BY r.expires_on,r.assigned_at,r.id
  `).bind(session.member_id,session.customer_id).all();
  const today=londonCalendarDate();
  const rewards=(result.results||[]).map(reward=>({
    id:reward.id,program_code:reward.program_code,program_name:reward.program_name,
    description:reward.description||'',original_allocation:Number(reward.original_allocation),
    remaining_admissions:Number(reward.remaining_admissions||0),active_from:reward.active_from,
    expires_on:[reward.expires_on,reward.scheduled_through||''].sort().at(-1),minimum_sessions:reward.minimum_sessions||null,guaranteed_through:reward.guaranteed_through||null,status:admissionRewardDerivedStatus({...reward,expires_on:[reward.expires_on,reward.scheduled_through||''].sort().at(-1)},reward.remaining_admissions,today)
  }));
  let classes=[];
  if(includeClasses&&rewards.some(reward=>reward.status==='ACTIVE')){
    const rows=await env.BOOKINGS_DB.prepare(`
      SELECT DISTINCT c.id,c.title,c.starts_at,c.ends_at,c.venue,c.location,p.code program_code,
        tp.product_code ticket_product_code,tp.price_pence ticket_price_pence
      FROM customer_admission_rewards r
      JOIN admission_reward_programs p ON p.id=r.program_id AND p.active=1
      LEFT JOIN admission_reward_guarantee_horizon h ON h.reward_id=r.id
      JOIN admission_reward_class_eligibility e ON e.program_id=p.id AND e.eligible=1
      JOIN classes c ON c.id=e.class_id AND c.status='open' AND c.starts_at>?
      JOIN class_ticket_products tp ON tp.class_id=c.id AND tp.product_code='CLASS_SOCIAL' AND tp.enabled=1
      JOIN admission_reward_ticket_eligibility te ON te.program_id=p.id AND te.ticket_product_code=tp.product_code AND te.eligible=1
      WHERE r.member_id=? AND r.customer_id=? AND r.status='ACTIVE'
        AND date(?) BETWEEN date(r.active_from) AND date(MAX(r.expires_on,COALESCE(h.scheduled_through,r.expires_on)))
        AND (h.reward_id IS NULL OR (strftime('%w',c.starts_at)='5' AND date(c.starts_at)>=date(r.active_from) AND date(c.starts_at)<=date(MAX(r.expires_on,COALESCE(h.scheduled_through,r.expires_on)))))
        AND COALESCE((SELECT SUM(l.amount) FROM admission_reward_ledger l WHERE l.reward_id=r.id),0)>0
      ORDER BY c.starts_at
    `).bind(new Date().toISOString(),session.member_id,session.customer_id,today).all();
    classes=rows.results||[];
  }
  return {rewards,classes};
}

async function memberAdmissionRewardList(request,env){
  if(!env.BOOKINGS_DB)return json({error:'Booking database is not connected.'},503);
  const session=await memberSession(request,env);
  if(!session)return json({error:'Please log in to view your admission rewards.'},401);
  return json({ok:true,...await memberAdmissionRewards(env,session,{includeClasses:true})});
}

async function createAdmissionRewardBooking(request,env){
  if(!env.BOOKINGS_DB)return json({error:'Booking database is not connected.'},503);
  const session=await memberSession(request,env);
  if(!session)return json({error:'Please log in to use an admission reward.'},401);
  if(!sameOriginWrite(request))return json({error:'This booking request could not be verified.'},403);
  await refreshAdmissionRewardGuarantees(env);
  const body=await request.json().catch(()=>null);
  const rewardId=clean(body?.reward_id,120),classId=clean(body?.class_id,120),operationId=classCreditOperationId(body?.operation_id);
  if(!rewardId||!classId||!operationId||body?.terms_accepted!==true)return json({error:'Choose an eligible class and accept the booking terms.'},400);
  const operationKey=`admission-reward-booking:${session.member_id}:${operationId}`;
  const digest=await memberSha256Hex(operationKey);
  const bookingId=`arb-${digest}`,ledgerId=`arl-${digest}`,claimId=`arc-${digest}`,auditId=`ara-${digest}`;
  const existing=await env.BOOKINGS_DB.prepare(`
    SELECT b.* FROM admission_reward_booking_claims claim JOIN bookings b ON b.id=claim.booking_id
    WHERE claim.idempotency_key=? AND claim.reward_id=? AND b.customer_id=?
  `).bind(operationKey,rewardId,session.customer_id).first();
  if(existing){
    if(existing.class_id!==classId)return json({error:'That operation reference was already used for a different class.'},409);
    return json({ok:true,idempotent:true,reference:existing.reference,status:existing.status,secure_token:existing.secure_token,customer_token:existing.customer_token,total_pence:0,payment_enabled:false,admission_reward_used:true});
  }
  const context=await env.BOOKINGS_DB.prepare(`
    SELECT r.id reward_id,r.program_id,c.*,tp.product_code,tp.price_pence ticket_price_pence,tp.starts_at ticket_starts_at,tp.ends_at ticket_ends_at,tp.entry_at ticket_entry_at
    FROM customer_admission_rewards r
    JOIN admission_reward_programs p ON p.id=r.program_id AND p.active=1
    LEFT JOIN admission_reward_guarantee_horizon h ON h.reward_id=r.id
    JOIN admission_reward_class_eligibility e ON e.program_id=p.id AND e.class_id=? AND e.eligible=1
    JOIN classes c ON c.id=e.class_id AND c.status='open' AND c.starts_at>?
    JOIN class_ticket_products tp ON tp.class_id=c.id AND tp.product_code='CLASS_SOCIAL' AND tp.enabled=1
    JOIN admission_reward_ticket_eligibility te ON te.program_id=p.id AND te.ticket_product_code=tp.product_code AND te.eligible=1
    WHERE r.id=? AND r.member_id=? AND r.customer_id=? AND r.status='ACTIVE'
      AND date(?) BETWEEN date(r.active_from) AND date(r.expires_on)
      AND (h.reward_id IS NULL OR (strftime('%w',c.starts_at)='5' AND date(c.starts_at)>=date(r.active_from) AND date(c.starts_at)<=date(r.expires_on)))
      AND COALESCE((SELECT SUM(l.amount) FROM admission_reward_ledger l WHERE l.reward_id=r.id),0)>0
  `).bind(classId,new Date().toISOString(),rewardId,session.member_id,session.customer_id,londonCalendarDate()).first();
  if(!context)return json({error:'This reward is not active or this class is not eligible.'},409);

  const holdId=crypto.randomUUID(),holdExpiry=new Date(Date.now()+15*60*1000).toISOString(),now=new Date().toISOString();
  const held=await env.BOOKINGS_DB.prepare(`
    INSERT INTO booking_holds(id,class_id,quantity,expires_at,ticket_type,ticket_price_pence,ticket_product_code,ticket_product_label,ticket_starts_at,ticket_ends_at,ticket_entry_at)
    SELECT ?,c.id,1,?,NULL,?,'CLASS_SOCIAL','Class + Social',?,?,? FROM classes c
    WHERE c.id=? AND c.status='open' AND c.starts_at>?
      AND c.capacity-COALESCE((SELECT SUM(b.quantity) FROM bookings b WHERE b.class_id=c.id AND (b.status='PAID' OR (b.status='PENDING' AND b.payment_provider='MANUAL'))),0)
        -COALESCE((SELECT SUM(h.quantity) FROM booking_holds h WHERE h.class_id=c.id AND julianday(h.expires_at)>julianday('now')),0)
        -COALESCE((SELECT SUM(g.places) FROM class_guest_list g WHERE g.class_id=c.id AND g.status='ACTIVE'),0)>=1
  `).bind(holdId,holdExpiry,Number(context.ticket_price_pence||context.price_pence||0),context.ticket_starts_at||context.starts_at,context.ticket_ends_at||context.ends_at,context.ticket_entry_at||context.starts_at,classId,now).run();
  if(!Number(held?.meta?.changes||0))return json({error:'This class has just filled. Your reward has not been used.'},409);

  const secureToken=crypto.randomUUID()+crypto.randomUUID().replaceAll('-',''),customerToken=crypto.randomUUID()+crypto.randomUUID().replaceAll('-','');
  const reference=`AR-${digest.slice(0,12).toUpperCase()}`;
  try{
    const statements=[
      env.BOOKINGS_DB.prepare(`
        INSERT OR IGNORE INTO bookings(
          id,reference,class_id,hold_id,customer_id,customer_name,customer_email,customer_phone,quantity,
          amount_pence,original_amount_pence,discount_pence,status,payment_provider,secure_token,customer_token,
          terms_accepted_at,paid_at,retention_delete_after,ticket_type,ticket_product_code,ticket_product_label,
          ticket_unit_price_pence,ticket_starts_at,ticket_ends_at,ticket_entry_at
        )
        SELECT ?,?,?,?,r.customer_id,?,?,?,1,0,?,?,'PAID','ADMISSION_REWARD',?,?,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP,datetime('now','+24 months'),NULL,
          'CLASS_SOCIAL','Class + Social',?,?,?,?
        FROM customer_admission_rewards r JOIN admission_reward_programs p ON p.id=r.program_id AND p.active=1
        WHERE r.id=? AND r.member_id=? AND r.customer_id=? AND r.status='ACTIVE'
          AND date(?) BETWEEN date(r.active_from) AND date(r.expires_on)
          AND EXISTS(SELECT 1 FROM admission_reward_class_eligibility e WHERE e.program_id=r.program_id AND e.class_id=? AND e.eligible=1)
          AND EXISTS(SELECT 1 FROM admission_reward_ticket_eligibility e WHERE e.program_id=r.program_id AND e.ticket_product_code='CLASS_SOCIAL' AND e.eligible=1)
          AND COALESCE((SELECT SUM(l.amount) FROM admission_reward_ledger l WHERE l.reward_id=r.id),0)>0
          AND NOT EXISTS(SELECT 1 FROM admission_reward_booking_claims claim WHERE claim.reward_id=r.id AND claim.class_id=? AND claim.status='CONFIRMED')
          AND EXISTS(SELECT 1 FROM booking_holds h WHERE h.id=? AND h.class_id=? AND julianday(h.expires_at)>julianday('now'))
      `).bind(bookingId,reference,classId,holdId,session.name,session.email,session.phone||'',Number(context.ticket_price_pence||0),Number(context.ticket_price_pence||0),secureToken,customerToken,Number(context.ticket_price_pence||0),context.ticket_starts_at||context.starts_at,context.ticket_ends_at||context.ends_at,context.ticket_entry_at||context.starts_at,rewardId,session.member_id,session.customer_id,londonCalendarDate(),classId,classId,holdId,classId),
      env.BOOKINGS_DB.prepare(`
        INSERT OR IGNORE INTO admission_reward_ledger(id,reward_id,booking_id,class_id,amount,event_type,reason,actor_type,actor_id,idempotency_key)
        SELECT ?,r.id,b.id,b.class_id,-1,'REDEMPTION','Complimentary class admission booked','MEMBER',r.member_id,?
        FROM customer_admission_rewards r JOIN bookings b ON b.id=? AND b.customer_id=r.customer_id AND b.payment_provider='ADMISSION_REWARD' AND b.status='PAID'
        WHERE r.id=? AND r.member_id=?
      `).bind(ledgerId,operationKey,bookingId,rewardId,session.member_id),
      env.BOOKINGS_DB.prepare(`
        INSERT OR IGNORE INTO admission_reward_booking_claims(id,reward_id,booking_id,class_id,status,redemption_ledger_id,idempotency_key)
        SELECT ?,r.id,b.id,b.class_id,'CONFIRMED',l.id,? FROM customer_admission_rewards r
        JOIN admission_reward_ledger l ON l.reward_id=r.id AND l.id=?
        JOIN bookings b ON b.id=? AND b.customer_id=r.customer_id AND b.payment_provider='ADMISSION_REWARD' AND b.status='PAID'
        WHERE r.id=? AND r.member_id=?
      `).bind(claimId,operationKey,ledgerId,bookingId,rewardId,session.member_id),
      env.BOOKINGS_DB.prepare(`UPDATE booking_holds SET expires_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=? AND EXISTS(SELECT 1 FROM admission_reward_booking_claims WHERE booking_id=? AND status='CONFIRMED')`).bind(holdId,bookingId),
      env.BOOKINGS_DB.prepare(`INSERT OR IGNORE INTO booking_attendees(id,booking_id,class_id,place_number,role,snapshot_name,snapshot_email,normalized_email,customer_id)
        SELECT ?,b.id,b.class_id,1,'LEAD',b.customer_name,b.customer_email,lower(trim(b.customer_email)),b.customer_id FROM bookings b
        WHERE b.id=? AND b.payment_provider='ADMISSION_REWARD'`).bind(crypto.randomUUID(),bookingId),
      bookingConfirmationInsert(env,bookingId),
      env.BOOKINGS_DB.prepare(`INSERT OR IGNORE INTO admission_reward_audit(id,reward_id,program_id,action,reason,actor,metadata_json,idempotency_key)
        SELECT ?,r.id,r.program_id,'REDEEMED','Member booked an eligible complimentary admission',?,json_object('booking_id',?,'class_id',?),?
        FROM customer_admission_rewards r JOIN admission_reward_booking_claims claim ON claim.reward_id=r.id AND claim.booking_id=?
      `).bind(auditId,session.member_id,bookingId,classId,`audit:${operationKey}`,bookingId)
    ];
    await env.BOOKINGS_DB.batch(statements);
  }catch(error){
    await env.BOOKINGS_DB.prepare(`UPDATE booking_holds SET expires_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?`).bind(holdId).run().catch(()=>{});
    throw error;
  }
  const booking=await env.BOOKINGS_DB.prepare(`SELECT b.* FROM bookings b JOIN admission_reward_booking_claims claim ON claim.booking_id=b.id WHERE b.id=? AND claim.reward_id=? AND claim.status='CONFIRMED'`).bind(bookingId,rewardId).first();
  if(!booking){
    await env.BOOKINGS_DB.prepare(`UPDATE booking_holds SET expires_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?`).bind(holdId).run().catch(()=>{});
    await reconcileClassSold(env,classId);
    return json({error:'That place or reward admission was just taken. Please refresh and try again.'},409);
  }
  await reconcileClassSold(env,classId);
  const confirmed=await bookingWithClass(env,booking.id);
  if(confirmed)await deliverBookingNotification(env,confirmed,'BOOKING_CONFIRMED').catch(()=>{});
  return json({ok:true,reference:booking.reference,status:'PAID',secure_token:booking.secure_token,customer_token:booking.customer_token,total_pence:0,payment_enabled:false,admission_reward_used:true},201);
}


function repairMemberNavigationHtml(html){
  const desired = `<details class="menu45-section">
<summary><span class="menu45-summary-copy"><strong>My Boot Scootin’</strong><small>Login, profile &amp; member rewards</small></span><b aria-hidden="true"></b></summary>
<div class="menu45-submenu">
<a href="member-hub.html"><span>Member Login &amp; Registration</span><b aria-hidden="true">›</b></a>
<a href="member-hub.html"><span>Membership &amp; Benefits</span><b aria-hidden="true">›</b></a>
<a href="reviews.html"><span>Reviews &amp; Feedback</span><b aria-hidden="true">›</b></a>
</div>
</details>`;
  return String(html||'').replace(
    /<details class="menu45-section">\s*<summary><span class="menu45-summary-copy"><strong>My Boot Scootin’<\/strong><small>.*?<\/small><\/span><b aria-hidden="true"><\/b><\/summary>\s*<div class="menu45-submenu">.*?<\/div>\s*<\/details>/s,
    desired
  );
}
async function servePublicAssetWithRepairs(request,env){
  const response = await env.ASSETS.fetch(request);
  const type = response.headers.get('content-type') || '';
  if(!type.includes('text/html')) return response;
  const html = await response.text();
  const headers = new Headers(response.headers);
  headers.set('Cache-Control','no-store, no-cache, must-revalidate');
  return new Response(repairMemberNavigationHtml(html),{status:response.status,statusText:response.statusText,headers});
}

async function ensureBookingSchema(env) {
  if (!env.BOOKINGS_DB) throw new Error('BOOKINGS_DB binding is missing.');
  const statements = [
    `CREATE TABLE IF NOT EXISTS venues (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      location TEXT NOT NULL,
      capacity INTEGER NOT NULL CHECK(capacity > 0),
      active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS classes (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      venue TEXT NOT NULL,
      location TEXT NOT NULL,
      starts_at TEXT NOT NULL,
      ends_at TEXT,
      price_pence INTEGER NOT NULL CHECK(price_pence >= 0),
      capacity INTEGER NOT NULL CHECK(capacity > 0),
      sold INTEGER NOT NULL DEFAULT 0 CHECK(sold >= 0),
      status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('draft','open','closed','cancelled')),
      level TEXT NOT NULL DEFAULT 'Beginner friendly',
      public_notes TEXT,
      poster_url TEXT,
      promo_poster_url TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS customers (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      phone TEXT,
      marketing_consent INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS booking_holds (
      id TEXT PRIMARY KEY,
      class_id TEXT NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
      quantity INTEGER NOT NULL CHECK(quantity BETWEEN 1 AND 10),
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS bookings (
      id TEXT PRIMARY KEY,
      reference TEXT NOT NULL UNIQUE,
      class_id TEXT NOT NULL REFERENCES classes(id),
      hold_id TEXT REFERENCES booking_holds(id),
      customer_id TEXT REFERENCES customers(id),
      customer_name TEXT NOT NULL,
      customer_email TEXT NOT NULL,
      customer_phone TEXT,
      quantity INTEGER NOT NULL CHECK(quantity BETWEEN 1 AND 10),
      amount_pence INTEGER NOT NULL,
      currency TEXT NOT NULL DEFAULT 'GBP',
      status TEXT NOT NULL DEFAULT 'PENDING' CHECK(status IN ('PENDING','PAID','FAILED','CANCELLED','REFUNDED','WAITLISTED')),
      payment_provider TEXT NOT NULL DEFAULT 'SUMUP',
      provider_checkout_id TEXT,
      provider_transaction_id TEXT,
      provider_transaction_code TEXT,
      class_pass_id TEXT REFERENCES member_passes(id),
      class_pass_ledger_id TEXT REFERENCES class_pass_credit_ledger(id),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      paid_at TEXT,
      retention_delete_after TEXT
    )`,
    `CREATE TABLE IF NOT EXISTS waiting_list (
      id TEXT PRIMARY KEY,
      class_id TEXT NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
      customer_name TEXT NOT NULL,
      customer_email TEXT NOT NULL,
      quantity INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL DEFAULT 'WAITING' CHECK(status IN ('WAITING','OFFERED','CONVERTED','CANCELLED')),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS attendance (
      id TEXT PRIMARY KEY,
      booking_id TEXT NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
      checked_in_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      recorded_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      checked_in_by TEXT
    )`,
    `CREATE UNIQUE INDEX IF NOT EXISTS idx_attendance_booking_unique ON attendance(booking_id)`,
    `CREATE TABLE IF NOT EXISTS payments (
      id TEXT PRIMARY KEY,
      booking_id TEXT NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
      provider TEXT NOT NULL DEFAULT 'SUMUP',
      provider_reference TEXT,
      amount_pence INTEGER NOT NULL,
      currency TEXT NOT NULL DEFAULT 'GBP',
      status TEXT NOT NULL DEFAULT 'PENDING',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS merch_orders (
      id TEXT PRIMARY KEY,
      reference TEXT NOT NULL UNIQUE,
      customer_name TEXT NOT NULL,
      customer_email TEXT NOT NULL,
      customer_phone TEXT,
      design TEXT NOT NULL,
      fit TEXT NOT NULL CHECK(fit IN ('unisex','womens')),
      size TEXT NOT NULL,
      quantity INTEGER NOT NULL CHECK(quantity BETWEEN 1 AND 4),
      unit_price_pence INTEGER NOT NULL,
      amount_pence INTEGER NOT NULL,
      currency TEXT NOT NULL DEFAULT 'GBP',
      status TEXT NOT NULL DEFAULT 'PENDING',
      provider_checkout_id TEXT,
      provider_transaction_id TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      paid_at TEXT
    )`,
    `CREATE TABLE IF NOT EXISTS audit_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      actor TEXT NOT NULL,
      action TEXT NOT NULL,
      target_type TEXT NOT NULL,
      target_id TEXT,
      metadata_json TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS oauth_connections (
      provider TEXT PRIMARY KEY,
      access_token_cipher TEXT NOT NULL,
      refresh_token_cipher TEXT,
      expires_at TEXT,
      scope TEXT,
      merchant_code TEXT,
      connected_by TEXT,
      connected_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS oauth_states (
      state TEXT PRIMARY KEY,
      provider TEXT NOT NULL,
      actor TEXT,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS private_event_inquiries (
      id TEXT PRIMARY KEY, reference TEXT NOT NULL UNIQUE, secure_token TEXT NOT NULL UNIQUE,
      customer_name TEXT NOT NULL, customer_email TEXT NOT NULL, customer_phone TEXT,
      event_type TEXT NOT NULL, event_type_other TEXT, preferred_date TEXT NOT NULL, alternative_date TEXT,
      start_time TEXT, end_time TEXT, venue_name TEXT, venue_address TEXT NOT NULL, venue_postcode TEXT NOT NULL,
      guest_count INTEGER NOT NULL CHECK(guest_count > 0), age_range TEXT, experience_level TEXT, session_length TEXT,
      format_requested TEXT, music_requests TEXT, sound_system_provided INTEGER NOT NULL DEFAULT 0,
      microphone_provided INTEGER NOT NULL DEFAULT 0, dance_floor_confirmed INTEGER NOT NULL DEFAULT 0,
      power_available INTEGER NOT NULL DEFAULT 0, parking_loading_available INTEGER NOT NULL DEFAULT 0,
      equipment_notes TEXT, accessibility_notes TEXT, additional_notes TEXT, status TEXT NOT NULL DEFAULT 'NEW_INQUIRY',
      customer_change_request TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS private_event_quotes (
      id TEXT PRIMARY KEY, inquiry_id TEXT NOT NULL REFERENCES private_event_inquiries(id) ON DELETE CASCADE,
      version INTEGER NOT NULL DEFAULT 1, agreed_date TEXT, agreed_start_time TEXT, agreed_end_time TEXT,
      agreed_venue TEXT, agreed_address TEXT, package_description TEXT, base_fee_pence INTEGER NOT NULL DEFAULT 0,
      travel_fee_pence INTEGER NOT NULL DEFAULT 0, equipment_fee_pence INTEGER NOT NULL DEFAULT 0,
      extra_fee_pence INTEGER NOT NULL DEFAULT 0, discount_pence INTEGER NOT NULL DEFAULT 0, total_pence INTEGER NOT NULL DEFAULT 0,
      deposit_pence INTEGER NOT NULL DEFAULT 0, balance_due_pence INTEGER NOT NULL DEFAULT 0, balance_due_date TEXT,
      quote_expires_at TEXT, cancellation_terms TEXT, customer_notes TEXT, internal_notes TEXT,
      status TEXT NOT NULL DEFAULT 'DRAFT', created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS private_event_payments (
      id TEXT PRIMARY KEY, inquiry_id TEXT NOT NULL REFERENCES private_event_inquiries(id) ON DELETE CASCADE,
      quote_id TEXT REFERENCES private_event_quotes(id) ON DELETE SET NULL, payment_kind TEXT NOT NULL, amount_pence INTEGER NOT NULL,
      provider TEXT NOT NULL DEFAULT 'SUMUP', provider_reference TEXT, status TEXT NOT NULL DEFAULT 'PENDING',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, paid_at TEXT
    )`,
    `CREATE TABLE IF NOT EXISTS private_event_timeline (
      id INTEGER PRIMARY KEY AUTOINCREMENT, inquiry_id TEXT NOT NULL REFERENCES private_event_inquiries(id) ON DELETE CASCADE,
      actor_type TEXT NOT NULL, actor_label TEXT, action TEXT NOT NULL, details_json TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`,

    `CREATE TABLE IF NOT EXISTS member_profiles (
      id TEXT PRIMARY KEY,
      customer_id TEXT UNIQUE REFERENCES customers(id) ON DELETE CASCADE,
      display_name TEXT,
      trail_rank TEXT NOT NULL DEFAULT 'First Steps',
      boot_points INTEGER NOT NULL DEFAULT 0 CHECK(boot_points >= 0),
      classes_attended INTEGER NOT NULL DEFAULT 0 CHECK(classes_attended >= 0),
      current_streak INTEGER NOT NULL DEFAULT 0 CHECK(current_streak >= 0),
      whos_going_opt_in INTEGER NOT NULL DEFAULT 0,
      profile_visibility TEXT NOT NULL DEFAULT 'private' CHECK(profile_visibility IN ('private','nora_only','members')),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS points_ledger (
      id TEXT PRIMARY KEY,
      member_id TEXT NOT NULL REFERENCES member_profiles(id) ON DELETE CASCADE,
      points INTEGER NOT NULL,
      reason_code TEXT NOT NULL,
      description TEXT,
      source_type TEXT,
      source_id TEXT,
      created_by TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS achievements (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      description TEXT NOT NULL,
      icon TEXT,
      category TEXT NOT NULL DEFAULT 'general',
      points_bonus INTEGER NOT NULL DEFAULT 0,
      active INTEGER NOT NULL DEFAULT 1
    )`,
    `CREATE TABLE IF NOT EXISTS member_achievements (
      id TEXT PRIMARY KEY,
      member_id TEXT NOT NULL REFERENCES member_profiles(id) ON DELETE CASCADE,
      achievement_id TEXT NOT NULL REFERENCES achievements(id),
      earned_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      source_type TEXT,
      source_id TEXT,
      UNIQUE(member_id,achievement_id)
    )`,
    `CREATE TABLE IF NOT EXISTS reward_catalog (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      description TEXT NOT NULL,
      points_cost INTEGER NOT NULL CHECK(points_cost > 0),
      stock_limit INTEGER,
      active INTEGER NOT NULL DEFAULT 1,
      reward_type TEXT NOT NULL DEFAULT 'perk'
    )`,
    `CREATE TABLE IF NOT EXISTS reward_redemptions (
      id TEXT PRIMARY KEY,
      member_id TEXT NOT NULL REFERENCES member_profiles(id) ON DELETE CASCADE,
      reward_id TEXT NOT NULL REFERENCES reward_catalog(id),
      points_spent INTEGER NOT NULL CHECK(points_spent > 0),
      status TEXT NOT NULL DEFAULT 'REQUESTED' CHECK(status IN ('REQUESTED','APPROVED','FULFILLED','CANCELLED')),
      requested_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      fulfilled_at TEXT
    )`,
    `CREATE INDEX IF NOT EXISTS idx_points_member_created ON points_ledger(member_id,created_at)`,
    `CREATE INDEX IF NOT EXISTS idx_member_achievements_member ON member_achievements(member_id,earned_at)`,
    `CREATE INDEX IF NOT EXISTS idx_reward_redemptions_member ON reward_redemptions(member_id,requested_at)`,

    `CREATE INDEX IF NOT EXISTS idx_holds_class_expiry ON booking_holds(class_id, expires_at)`,
    `CREATE INDEX IF NOT EXISTS idx_bookings_class_status ON bookings(class_id,status)`,
    `CREATE TABLE IF NOT EXISTS promotions (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, code_prefix TEXT, discount_type TEXT NOT NULL CHECK(discount_type IN ('PERCENT','FIXED','FREE')),
      discount_value INTEGER NOT NULL DEFAULT 0, starts_at TEXT, ends_at TEXT, max_uses INTEGER, uses_per_customer INTEGER NOT NULL DEFAULT 1,
      applicable_class_id TEXT, personal_only INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS promotion_codes (
      id TEXT PRIMARY KEY, promotion_id TEXT NOT NULL REFERENCES promotions(id) ON DELETE CASCADE, code TEXT NOT NULL UNIQUE, customer_email TEXT,
      issued_reason TEXT, issued_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, expires_at TEXT, max_uses INTEGER NOT NULL DEFAULT 1, active INTEGER NOT NULL DEFAULT 1
    )`,
    `CREATE TABLE IF NOT EXISTS promotion_redemptions (
      id TEXT PRIMARY KEY, promotion_code_id TEXT NOT NULL REFERENCES promotion_codes(id), booking_id TEXT NOT NULL REFERENCES bookings(id),
      customer_email TEXT NOT NULL, discount_pence INTEGER NOT NULL DEFAULT 0, redeemed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE(promotion_code_id,booking_id)
    )`,
    `CREATE INDEX IF NOT EXISTS idx_promo_codes_code ON promotion_codes(code)`,
    `CREATE INDEX IF NOT EXISTS idx_promo_redemptions_code ON promotion_redemptions(promotion_code_id)`,
    `CREATE TABLE IF NOT EXISTS notification_log (
      id TEXT PRIMARY KEY,
      booking_id TEXT,
      class_id TEXT,
      event_type TEXT NOT NULL,
      channel TEXT NOT NULL,
      recipient TEXT NOT NULL,
      provider_id TEXT,
      status TEXT NOT NULL DEFAULT 'PENDING',
      error_message TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      sent_at TEXT,
      UNIQUE(booking_id,event_type,channel)
    )`,
    `CREATE INDEX IF NOT EXISTS idx_notification_booking ON notification_log(booking_id,event_type)`,
    `CREATE INDEX IF NOT EXISTS idx_bookings_email ON bookings(customer_email)`,
    `CREATE INDEX IF NOT EXISTS idx_waiting_class_status ON waiting_list(class_id,status)`,
    `CREATE INDEX IF NOT EXISTS idx_private_event_status ON private_event_inquiries(status,created_at)`,
    `CREATE INDEX IF NOT EXISTS idx_private_event_token ON private_event_inquiries(secure_token)`,
    `CREATE INDEX IF NOT EXISTS idx_private_quote_inquiry ON private_event_quotes(inquiry_id,version)`,
    `CREATE TABLE IF NOT EXISTS member_accounts (
      id TEXT PRIMARY KEY,
      customer_id TEXT NOT NULL UNIQUE REFERENCES customers(id) ON DELETE CASCADE,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      password_salt TEXT NOT NULL,
      verified_at TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS member_sessions (
      id TEXT PRIMARY KEY,
      member_id TEXT NOT NULL REFERENCES member_accounts(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL UNIQUE,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS member_email_tokens (
      id TEXT PRIMARY KEY,
      member_id TEXT NOT NULL REFERENCES member_accounts(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL UNIQUE,
      purpose TEXT NOT NULL CHECK(purpose IN ('VERIFY','RESET')),
      expires_at TEXT NOT NULL,
      used_at TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS member_login_attempts (
      key TEXT PRIMARY KEY,
      attempts INTEGER NOT NULL DEFAULT 0,
      window_started_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      blocked_until TEXT
    )`,
    `CREATE TABLE IF NOT EXISTS loyalty_stamp_ledger (
      id TEXT PRIMARY KEY,
      customer_email TEXT NOT NULL,
      member_id TEXT REFERENCES member_accounts(id) ON DELETE SET NULL,
      booking_id TEXT REFERENCES bookings(id) ON DELETE CASCADE,
      event_key TEXT NOT NULL UNIQUE,
      stamp_delta INTEGER NOT NULL CHECK(stamp_delta IN (-1,1)),
      reason TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE INDEX IF NOT EXISTS idx_member_sessions_token ON member_sessions(token_hash)`,
    `CREATE INDEX IF NOT EXISTS idx_member_tokens_token ON member_email_tokens(token_hash)`,
    `CREATE INDEX IF NOT EXISTS idx_loyalty_email ON loyalty_stamp_ledger(customer_email,created_at)`,
    `CREATE TABLE IF NOT EXISTS loyalty_transactions (
      id TEXT PRIMARY KEY,
      customer_id TEXT,
      customer_email TEXT NOT NULL,
      member_id TEXT,
      booking_id TEXT,
      amount INTEGER NOT NULL CHECK(amount <> 0),
      transaction_type TEXT NOT NULL,
      reason TEXT NOT NULL,
      source_type TEXT NOT NULL,
      source_id TEXT NOT NULL,
      created_by TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(source_type,source_id)
    )`,
    `CREATE INDEX IF NOT EXISTS idx_loyalty_transactions_customer ON loyalty_transactions(customer_email,created_at)`,
    `CREATE INDEX IF NOT EXISTS idx_loyalty_transactions_customer_id ON loyalty_transactions(customer_id,created_at)`,
    `CREATE INDEX IF NOT EXISTS idx_loyalty_transactions_booking ON loyalty_transactions(booking_id,created_at)`,
    `CREATE TRIGGER IF NOT EXISTS loyalty_transactions_no_update BEFORE UPDATE ON loyalty_transactions BEGIN SELECT RAISE(ABORT,'loyalty transactions are immutable'); END`,
    `CREATE TRIGGER IF NOT EXISTS loyalty_transactions_no_delete BEFORE DELETE ON loyalty_transactions BEGIN SELECT RAISE(ABORT,'loyalty transactions are immutable'); END`,
    `CREATE TABLE IF NOT EXISTS class_pass_products (
      id TEXT PRIMARY KEY,
      code TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      price_pence INTEGER NOT NULL CHECK(price_pence >= 0),
      original_credits INTEGER NOT NULL CHECK(original_credits > 0),
      validity_days INTEGER NOT NULL CHECK(validity_days > 0),
      active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),
      display_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS member_passes (
      id TEXT PRIMARY KEY,
      member_id TEXT NOT NULL REFERENCES member_accounts(id),
      customer_id TEXT NOT NULL REFERENCES customers(id),
      product_id TEXT NOT NULL REFERENCES class_pass_products(id),
      status TEXT NOT NULL DEFAULT 'PENDING' CHECK(status IN ('PENDING','ACTIVE','CANCELLED')),
      purchased_at TEXT,
      original_valid_through TEXT,
      valid_through TEXT,
      original_credits INTEGER NOT NULL CHECK(original_credits > 0),
      purchase_amount_pence INTEGER NOT NULL CHECK(purchase_amount_pence >= 0),
      currency TEXT NOT NULL DEFAULT 'GBP',
      payment_provider TEXT NOT NULL DEFAULT 'SUMUP',
      provider_checkout_id TEXT UNIQUE,
      provider_transaction_id TEXT UNIQUE,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS class_pass_credit_ledger (
      id TEXT PRIMARY KEY,
      pass_id TEXT NOT NULL REFERENCES member_passes(id),
      member_id TEXT NOT NULL REFERENCES member_accounts(id),
      booking_id TEXT REFERENCES bookings(id),
      amount INTEGER NOT NULL CHECK(amount <> 0),
      event_type TEXT NOT NULL,
      reason TEXT NOT NULL,
      actor_type TEXT NOT NULL,
      actor_id TEXT,
      idempotency_key TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS class_pass_class_eligibility (
      class_id TEXT PRIMARY KEY REFERENCES classes(id) ON DELETE CASCADE,
      eligible INTEGER NOT NULL DEFAULT 0 CHECK(eligible IN (0,1)),
      reason TEXT,
      updated_by TEXT,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS class_pass_audit_log (
      id TEXT PRIMARY KEY,
      pass_id TEXT NOT NULL REFERENCES member_passes(id),
      action TEXT NOT NULL,
      actor_type TEXT NOT NULL,
      actor_id TEXT,
      reason TEXT NOT NULL,
      previous_json TEXT,
      next_json TEXT,
      idempotency_key TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS class_pass_admin_operations (
      idempotency_key TEXT PRIMARY KEY,action TEXT NOT NULL,target_type TEXT NOT NULL,target_id TEXT NOT NULL,
      actor TEXT NOT NULL,reason TEXT NOT NULL,previous_json TEXT,next_json TEXT,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS reviews (
      id TEXT PRIMARY KEY,member_account_id TEXT REFERENCES member_accounts(id),customer_id TEXT REFERENCES customers(id),
      review_type TEXT NOT NULL DEFAULT 'GENERAL' CHECK(review_type IN ('GENERAL')),rating INTEGER NOT NULL CHECK(rating BETWEEN 1 AND 5),
      review_text TEXT NOT NULL,class_id TEXT REFERENCES classes(id) ON DELETE SET NULL,display_name TEXT,reviewer_name TEXT,reviewer_email TEXT,reviewer_email_normalized TEXT,
      first_name_only INTEGER NOT NULL DEFAULT 1 CHECK(first_name_only IN (0,1)),is_private INTEGER NOT NULL DEFAULT 0 CHECK(is_private IN (0,1)),
      website_permission INTEGER NOT NULL DEFAULT 0 CHECK(website_permission IN (0,1)),social_permission INTEGER NOT NULL DEFAULT 0 CHECK(social_permission IN (0,1)),
      moderation_status TEXT NOT NULL DEFAULT 'PENDING' CHECK(moderation_status IN ('PENDING','PUBLISHED','PRIVATE','REJECTED','ARCHIVED')),
      featured_homepage INTEGER NOT NULL DEFAULT 0 CHECK(featured_homepage IN (0,1)),version INTEGER NOT NULL DEFAULT 1 CHECK(version>0),moderation_operation_id TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,archived_at TEXT
    )`,
    `CREATE TABLE IF NOT EXISTS review_history (
      id TEXT PRIMARY KEY,review_id TEXT NOT NULL REFERENCES reviews(id),event_type TEXT NOT NULL CHECK(event_type IN ('CREATED','UPDATED','ARCHIVED')),review_version INTEGER NOT NULL CHECK(review_version>0),
      operation_id TEXT NOT NULL UNIQUE,actor_type TEXT NOT NULL,actor_id TEXT NOT NULL,previous_json TEXT,next_json TEXT NOT NULL,moderation_note TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE INDEX IF NOT EXISTS idx_member_passes_member ON member_passes(member_id,status,valid_through)`,
    `CREATE INDEX IF NOT EXISTS idx_member_passes_customer ON member_passes(customer_id,created_at)`,
    `CREATE INDEX IF NOT EXISTS idx_class_pass_ledger_pass ON class_pass_credit_ledger(pass_id,created_at)`,
    `CREATE INDEX IF NOT EXISTS idx_class_pass_ledger_member ON class_pass_credit_ledger(member_id,created_at)`,
    `CREATE INDEX IF NOT EXISTS idx_class_pass_ledger_booking ON class_pass_credit_ledger(booking_id,created_at)`,
    `CREATE INDEX IF NOT EXISTS idx_class_pass_audit_pass ON class_pass_audit_log(pass_id,created_at)`,
    `CREATE INDEX IF NOT EXISTS idx_class_pass_admin_operations_target ON class_pass_admin_operations(target_type,target_id,created_at)`,
    `CREATE UNIQUE INDEX IF NOT EXISTS idx_reviews_one_active_general_member ON reviews(member_account_id,review_type) WHERE archived_at IS NULL AND member_account_id IS NOT NULL`,
    `CREATE INDEX IF NOT EXISTS idx_reviews_moderation ON reviews(moderation_status,created_at)`,
    `CREATE INDEX IF NOT EXISTS idx_reviews_public ON reviews(moderation_status,is_private,archived_at,created_at)`,
    `CREATE INDEX IF NOT EXISTS idx_reviews_featured ON reviews(featured_homepage,moderation_status,website_permission,created_at)`,
    `CREATE UNIQUE INDEX IF NOT EXISTS idx_reviews_moderation_operation ON reviews(moderation_operation_id) WHERE moderation_operation_id IS NOT NULL`,
    `CREATE INDEX IF NOT EXISTS idx_reviews_anonymous_rate_limit ON reviews(reviewer_email_normalized,created_at) WHERE member_account_id IS NULL AND reviewer_email_normalized IS NOT NULL`,
    `CREATE INDEX IF NOT EXISTS idx_review_history_review ON review_history(review_id,created_at)`,
    `CREATE TRIGGER IF NOT EXISTS class_pass_credit_ledger_no_update BEFORE UPDATE ON class_pass_credit_ledger BEGIN SELECT RAISE(ABORT,'class pass credit ledger is immutable'); END`,
    `CREATE TRIGGER IF NOT EXISTS class_pass_credit_ledger_no_delete BEFORE DELETE ON class_pass_credit_ledger BEGIN SELECT RAISE(ABORT,'class pass credit ledger is immutable'); END`,
    `CREATE TRIGGER IF NOT EXISTS class_pass_audit_no_update BEFORE UPDATE ON class_pass_audit_log BEGIN SELECT RAISE(ABORT,'class pass audit log is immutable'); END`,
    `CREATE TRIGGER IF NOT EXISTS class_pass_audit_no_delete BEFORE DELETE ON class_pass_audit_log BEGIN SELECT RAISE(ABORT,'class pass audit log is immutable'); END`,
    `CREATE TRIGGER IF NOT EXISTS class_pass_admin_operations_no_update BEFORE UPDATE ON class_pass_admin_operations BEGIN SELECT RAISE(ABORT,'class pass admin operations are immutable'); END`,
    `CREATE TRIGGER IF NOT EXISTS class_pass_admin_operations_no_delete BEFORE DELETE ON class_pass_admin_operations BEGIN SELECT RAISE(ABORT,'class pass admin operations are immutable'); END`,
    `CREATE TRIGGER IF NOT EXISTS review_history_no_update BEFORE UPDATE ON review_history BEGIN SELECT RAISE(ABORT,'review history is immutable'); END`,
    `CREATE TRIGGER IF NOT EXISTS review_history_no_delete BEFORE DELETE ON review_history BEGIN SELECT RAISE(ABORT,'review history is immutable'); END`,
    `CREATE TABLE IF NOT EXISTS customer_crm_profiles (
      customer_key TEXT PRIMARY KEY,
      birthday TEXT,
      emergency_contact_name TEXT,
      emergency_contact_phone TEXT,
      emergency_contact_relationship TEXT,
      medical_notes TEXT,
      instructor_notes_summary TEXT,
      loyalty_adjustment INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS customer_crm_notes (
      id TEXT PRIMARY KEY,
      customer_key TEXT NOT NULL,
      note_text TEXT NOT NULL,
      created_by TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS customer_crm_tags (
      customer_key TEXT NOT NULL,
      tag TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY(customer_key,tag)
    )`,
    `CREATE INDEX IF NOT EXISTS idx_customer_crm_notes_key ON customer_crm_notes(customer_key,created_at)`,
    `CREATE INDEX IF NOT EXISTS idx_customer_crm_tags_key ON customer_crm_tags(customer_key)`
  ];
  for (const statement of statements) await env.BOOKINGS_DB.prepare(statement).run();

  // V86 booking self-service and cancellation fields. D1 does not support
  // ADD COLUMN IF NOT EXISTS, so each migration is attempted safely.
  const migrations = [
    // Member-account compatibility migrations for older live D1 schemas.
    `ALTER TABLE customers ADD COLUMN marketing_consent INTEGER NOT NULL DEFAULT 0`,
    `ALTER TABLE customers ADD COLUMN updated_at TEXT`,
    `ALTER TABLE customers ADD COLUMN phone TEXT`,
    `ALTER TABLE bookings ADD COLUMN secure_token TEXT`,
    `ALTER TABLE bookings ADD COLUMN customer_token TEXT`,
    `ALTER TABLE bookings ADD COLUMN terms_accepted_at TEXT`,
    `ALTER TABLE bookings ADD COLUMN marketing_consent INTEGER NOT NULL DEFAULT 0`,
    `ALTER TABLE bookings ADD COLUMN cancellation_requested_at TEXT`,
    `ALTER TABLE bookings ADD COLUMN cancellation_band TEXT`,
    `ALTER TABLE bookings ADD COLUMN refund_status TEXT`,
    `ALTER TABLE bookings ADD COLUMN refund_amount_pence INTEGER`,
    `ALTER TABLE bookings ADD COLUMN admin_notes TEXT`,
    `ALTER TABLE bookings ADD COLUMN provider_transaction_code TEXT`,
    `ALTER TABLE bookings ADD COLUMN original_amount_pence INTEGER`,
    `ALTER TABLE bookings ADD COLUMN discount_pence INTEGER NOT NULL DEFAULT 0`,
    `ALTER TABLE bookings ADD COLUMN promo_code TEXT`,
    `ALTER TABLE bookings ADD COLUMN class_pass_id TEXT REFERENCES member_passes(id)`,
    `ALTER TABLE bookings ADD COLUMN class_pass_ledger_id TEXT REFERENCES class_pass_credit_ledger(id)`,
    `ALTER TABLE bookings ADD COLUMN ticket_type TEXT`,
    `ALTER TABLE bookings ADD COLUMN ticket_entry_time TEXT`,
    `ALTER TABLE booking_holds ADD COLUMN ticket_type TEXT`,
    `ALTER TABLE booking_holds ADD COLUMN ticket_price_pence INTEGER`,
    `ALTER TABLE booking_holds ADD COLUMN ticket_entry_time TEXT`,
    `ALTER TABLE waiting_list ADD COLUMN ticket_type TEXT`,
    `ALTER TABLE waiting_list ADD COLUMN ticket_price_pence INTEGER`,
    `ALTER TABLE waiting_list ADD COLUMN ticket_entry_time TEXT`,
    `ALTER TABLE waiting_list ADD COLUMN secure_token TEXT`,
    `ALTER TABLE merch_orders ADD COLUMN fulfilment_method TEXT NOT NULL DEFAULT 'collection'`,
    `ALTER TABLE merch_orders ADD COLUMN delivery_address TEXT`,
    `ALTER TABLE merch_orders ADD COLUMN delivery_pence INTEGER NOT NULL DEFAULT 0`,
    `ALTER TABLE merch_orders ADD COLUMN fulfilment_status TEXT NOT NULL DEFAULT 'NEW'`,
    `ALTER TABLE merch_orders ADD COLUMN confirmation_email_sent_at TEXT`,
    `ALTER TABLE merch_orders ADD COLUMN fulfilment_email_sent_at TEXT`,
    `ALTER TABLE merch_orders ADD COLUMN payment_method TEXT`,
    `ALTER TABLE merch_orders ADD COLUMN payment_url TEXT`,
    `ALTER TABLE classes ADD COLUMN poster_url TEXT`,
    `ALTER TABLE classes ADD COLUMN social_only_enabled INTEGER NOT NULL DEFAULT 0`,
    `ALTER TABLE classes ADD COLUMN social_only_price_pence INTEGER`,
    `ALTER TABLE classes ADD COLUMN social_only_entry_time TEXT`
  ];
  for (const migration of migrations) {
    try { await env.BOOKINGS_DB.prepare(migration).run(); } catch (_) {}
  }
  try { await env.BOOKINGS_DB.prepare(`CREATE UNIQUE INDEX IF NOT EXISTS idx_booking_secure_token ON bookings(secure_token)`).run(); } catch (_) {}
  try { await env.BOOKINGS_DB.prepare(`CREATE INDEX IF NOT EXISTS idx_booking_customer_token ON bookings(customer_token)`).run(); } catch (_) {}
  try { await env.BOOKINGS_DB.prepare(`CREATE UNIQUE INDEX IF NOT EXISTS idx_waitlist_secure_token ON waiting_list(secure_token)`).run(); } catch (_) {}
  try { await env.BOOKINGS_DB.prepare(`CREATE INDEX IF NOT EXISTS idx_bookings_class_pass ON bookings(class_pass_id)`).run(); } catch (_) {}
  await env.BOOKINGS_DB.prepare(`INSERT OR IGNORE INTO class_pass_products(id,code,name,price_pence,original_credits,validity_days,active,display_order) VALUES
    ('class-pass-4','CLASS_PASS_4','4-Class Pass',2200,4,42,1,10),
    ('class-pass-6','CLASS_PASS_6','6-Class Pass',3200,6,56,1,20)`).run();
  await env.BOOKINGS_DB.prepare(`INSERT OR IGNORE INTO venues(id,name,location,capacity) VALUES
    ('ecc','Edgbaston Community Centre','Birmingham',20),
    ('low-places','Low Places','Birmingham',50)`).run();
  await env.BOOKINGS_DB.prepare(`INSERT OR IGNORE INTO classes
    (id,title,venue,location,starts_at,ends_at,price_pence,capacity,sold,status,level,public_notes) VALUES
    ('ecc-2026-08-07','Beginner Line Dancing','Edgbaston Community Centre','Birmingham','2026-08-07T19:30:00+01:00','2026-08-07T20:30:00+01:00',600,20,0,'open','Beginner friendly','No partner needed. Comfortable footwear recommended.'),
    ('low-2026-08-14','Class & Social Dancing','Low Places','Birmingham','2026-08-14T19:15:00+01:00','2026-08-14T21:00:00+01:00',600,50,0,'open','Beginner friendly','Warm-up from 7:15pm, class 7:30–8:30pm and social requests until 9pm.'),
    ('ecc-2026-08-21','Beginner Line Dancing','Edgbaston Community Centre','Birmingham','2026-08-21T19:30:00+01:00','2026-08-21T20:30:00+01:00',600,20,0,'open','Beginner friendly','No partner needed. Come alone and leave smiling.'),
    ('low-2026-08-26','Boot Scootin’ Special','Low Places','Birmingham','2026-08-26T19:15:00+01:00','2026-08-26T21:00:00+01:00',600,50,0,'open','All levels','A special midweek class and social dancing session.')`).run();

  await env.BOOKINGS_DB.prepare(`INSERT OR IGNORE INTO achievements(id,title,description,icon,category,points_bonus) VALUES
    ('first-class','Hay Bale Hopper','Attend your first Boot Scootin’ class','🌾','attendance',0),
    ('five-classes','Rookie Rider','Attend five classes','🤠','attendance',0),
    ('ten-classes','Trail Rider','Attend ten classes','🌵','attendance',0),
    ('fireball-survivor','Fireball Survivor','Complete Fireball without stopping','🔥','dance',0),
    ('festival-friend','Festival Friend','Join a Boot Scootin’ festival meetup','🎪','community',0),
    ('butterfly-season','Butterfly Season','Complete the Spring Steps challenge','🦋','seasonal',0)
  `).run();
  try { await env.BOOKINGS_DB.prepare(`UPDATE achievements SET title='Rookie Rider' WHERE id='five-classes'`).run(); } catch (_) {}
  await env.BOOKINGS_DB.prepare(`INSERT OR IGNORE INTO reward_catalog(id,title,description,points_cost,reward_type) VALUES
    ('dance-vote','Dance Request Vote','Vote in a future class dance poll',50,'vote'),
    ('class-credit-5','£5 Class Credit','£5 credit towards a standard class',100,'credit'),
    ('free-class','Free Standard Class','One standard class place, subject to availability',120,'class'),
    ('mystery-reward','Mystery Trail Reward','A surprise Boot Scootin’ perk',150,'physical'),
    ('bring-friend','Bring a Friend','Bring one new friend to a standard class',400,'class'),
    ('legend-reward','Boot Scootin’ Legend Reward','Hall of Fame recognition and a special celebration perk',1000,'milestone')
  `).run();

  const row = await env.BOOKINGS_DB.prepare("SELECT COUNT(*) AS tables FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").first();
  return Number(row?.tables || 0);
}

async function anniversaryInventory(env,{includePrivate=false}={}){
  const event=await env.BOOKINGS_DB.prepare(`SELECT * FROM anniversary_events WHERE active=1 ORDER BY created_at LIMIT 1`).first();
  if(!event)return null;
  const releases=await env.BOOKINGS_DB.prepare(`
    SELECT r.*,
      COALESCE((SELECT SUM(b.quantity) FROM bookings b WHERE b.anniversary_release_id=r.id AND (b.status='PAID' OR (b.status='PENDING' AND b.payment_provider='MANUAL'))),0) native_used,
      COALESCE((SELECT SUM(h.quantity) FROM booking_holds h WHERE h.anniversary_release_id=r.id AND h.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now') AND NOT EXISTS(SELECT 1 FROM bookings hb WHERE hb.hold_id=h.id AND (hb.status!='PENDING' OR hb.payment_provider!='SUMUP'))),0) held,
      COALESCE((SELECT SUM(a.places) FROM anniversary_ticket_adjustments a WHERE a.release_id=r.id AND a.status='ACTIVE'),0) recorded_used
    FROM anniversary_ticket_releases r WHERE r.event_id=? AND r.active=1 ORDER BY r.display_order
  `).bind(event.id).all();
  const [guest,eventUsage,recorded]=await Promise.all([
    env.BOOKINGS_DB.prepare(`SELECT COALESCE(SUM(places),0) used FROM anniversary_guest_list WHERE event_id=? AND status='ACTIVE'`).bind(event.id).first(),
    env.BOOKINGS_DB.prepare(`SELECT COALESCE((SELECT SUM(quantity) FROM bookings WHERE class_id=? AND (status='PAID' OR (status='PENDING' AND payment_provider='MANUAL'))),0) booked,COALESCE((SELECT SUM(h.quantity) FROM booking_holds h WHERE h.class_id=? AND h.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now') AND NOT EXISTS(SELECT 1 FROM bookings hb WHERE hb.hold_id=h.id AND (hb.status!='PENDING' OR hb.payment_provider!='SUMUP'))),0) held`).bind(event.class_id,event.class_id).first(),
    env.BOOKINGS_DB.prepare(`SELECT COALESCE(SUM(places),0) used FROM anniversary_ticket_adjustments WHERE event_id=? AND status='ACTIVE'`).bind(event.id).first()
  ]);
  const list=(releases.results||[]).map(row=>{
    const sold=Number(row.native_used||0)+Number(row.recorded_used||0),held=Number(row.held||0),allocation=row.allocation==null?null:Number(row.allocation);
    return {id:row.id,code:row.code,name:row.name,price_pence:Number(row.price_pence),allocation,sold,held,remaining:allocation==null?null:Math.max(0,allocation-sold-held)};
  });
  const paid=Number(eventUsage?.booked||0)+Number(recorded?.used||0),held=Number(eventUsage?.held||0),guestPlaces=Number(guest?.used||0);
  const remaining=Math.max(0,Number(event.total_capacity)-paid-held-guestPlaces);
  const current=list.find(row=>remaining>0&&(row.allocation==null||row.remaining>0))||null;
  const safe={event:{id:event.id,class_id:event.class_id,title:event.title,total_capacity:Number(event.total_capacity)},paid,guest_list:guestPlaces,held,remaining,current_release:current?{id:current.id,code:current.code,name:current.name,price_pence:current.price_pence,remaining:current.allocation==null?remaining:Math.min(remaining,current.remaining)}:null,releases:list.map(row=>({...row,remaining:row.allocation==null?remaining:Math.min(remaining,row.remaining??remaining)}))};
  if(includePrivate){
    const [guests,adjustments,audit]=await Promise.all([
      env.BOOKINGS_DB.prepare(`SELECT id,guest_name,places,category,notes,status,created_by,updated_by,created_at,updated_at FROM anniversary_guest_list WHERE event_id=? ORDER BY status,created_at DESC`).bind(event.id).all(),
      env.BOOKINGS_DB.prepare(`SELECT a.id,a.source,a.external_reference,a.places,a.status,a.notes,a.created_by,a.created_at,a.updated_at,r.name release_name,r.code release_code FROM anniversary_ticket_adjustments a JOIN anniversary_ticket_releases r ON r.id=a.release_id WHERE a.event_id=? ORDER BY a.created_at DESC`).bind(event.id).all(),
      env.BOOKINGS_DB.prepare(`SELECT action,target_type,target_id,actor,reason,previous_json,next_json,created_at FROM anniversary_audit_log WHERE event_id=? ORDER BY created_at DESC LIMIT 200`).bind(event.id).all()
    ]);
    safe.guests=guests.results||[];safe.adjustments=adjustments.results||[];safe.audit=audit.results||[];
  }
  return safe;
}

async function adminAnniversary(request,env){
  const check=requireAccessAdmin(request,env);if(check.response)return check.response;
  await ensureBookingSchema(env);
  const inventory=await anniversaryInventory(env,{includePrivate:true});if(!inventory)return json({error:'The anniversary event is not configured.'},404);
  if(request.method==='GET')return json(inventory);
  if(request.method!=='POST')return json({error:'Method not allowed.'},405);
  if(!sameOriginWrite(request))return json({error:'This HQ request could not be verified.'},403);
  const body=await request.json().catch(()=>null),action=clean(body?.action,40),reason=clean(body?.reason,500),operationId=clean(body?.operation_id,100);
  if(!body||!reason||!/^[A-Za-z0-9_-]{12,100}$/.test(operationId))return json({error:'A reason and valid operation reference are required.'},400);
  const eventId=inventory.event.id,actor=check.state.email;
  const prior=await env.BOOKINGS_DB.prepare(`SELECT id FROM anniversary_audit_log WHERE operation_id=?`).bind(operationId).first();
  if(prior)return json({ok:true,idempotent:true,inventory:await anniversaryInventory(env,{includePrivate:true})});
  if(action==='ADD_GUEST'){
    const name=clean(body.guest_name,140),places=Math.floor(Number(body.places)),category=clean(body.category,40),notes=clean(body.notes,600),id=crypto.randomUUID();
    if(!name||!Number.isInteger(places)||places<1||!['VENDOR','ARTIST_PERFORMER','FRIEND_GUEST','COMPLIMENTARY','OTHER'].includes(category))return json({error:'Enter a guest, valid number of places and category.'},400);
    const results=await env.BOOKINGS_DB.batch([env.BOOKINGS_DB.prepare(`
      INSERT INTO anniversary_guest_list(id,event_id,guest_name,places,category,notes,created_by,updated_by)
      SELECT ?,e.id,?,?,?,?,?,? FROM anniversary_events e WHERE e.id=? AND ?>0 AND ?<=e.total_capacity
        -COALESCE((SELECT SUM(b.quantity) FROM bookings b WHERE b.class_id=e.class_id AND (b.status='PAID' OR (b.status='PENDING' AND b.payment_provider='MANUAL'))),0)
        -COALESCE((SELECT SUM(h.quantity) FROM booking_holds h WHERE h.class_id=e.class_id AND h.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now') AND NOT EXISTS(SELECT 1 FROM bookings hb WHERE hb.hold_id=h.id AND (hb.status!='PENDING' OR hb.payment_provider!='SUMUP'))),0)
        -COALESCE((SELECT SUM(a.places) FROM anniversary_ticket_adjustments a WHERE a.event_id=e.id AND a.status='ACTIVE'),0)
        -COALESCE((SELECT SUM(g.places) FROM anniversary_guest_list g WHERE g.event_id=e.id AND g.status='ACTIVE'),0)
    `).bind(id,name,places,category,notes||null,actor,actor,eventId,places,places),
    env.BOOKINGS_DB.prepare(`INSERT INTO anniversary_audit_log(id,event_id,action,target_type,target_id,actor,reason,next_json,operation_id)
      SELECT ?,?,'GUEST_ADDED','guest',?,?,?,?,? WHERE EXISTS(SELECT 1 FROM anniversary_guest_list WHERE id=?)`)
      .bind(crypto.randomUUID(),eventId,id,actor,reason,JSON.stringify({guest_name:name,places,category}),operationId,id)]);
    const result=results?.[0];
    if(Number(result?.meta?.changes||0)!==1)return json({error:'Not enough anniversary capacity remains for this guest allocation.'},409);
  }else if(action==='CANCEL_GUEST'){
    const id=clean(body.id,120),row=await env.BOOKINGS_DB.prepare(`SELECT * FROM anniversary_guest_list WHERE id=? AND event_id=?`).bind(id,eventId).first();if(!row)return json({error:'Guest allocation not found.'},404);
    if(row.status==='ACTIVE')await env.BOOKINGS_DB.batch([
      env.BOOKINGS_DB.prepare(`UPDATE anniversary_guest_list SET status='CANCELLED',updated_by=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='ACTIVE'`).bind(actor,id),
      env.BOOKINGS_DB.prepare(`INSERT INTO anniversary_audit_log(id,event_id,action,target_type,target_id,actor,reason,previous_json,next_json,operation_id) VALUES(?,?,'GUEST_CANCELLED','guest',?,?,?,?,?,?)`).bind(crypto.randomUUID(),eventId,id,actor,reason,JSON.stringify({status:'ACTIVE',places:row.places}),JSON.stringify({status:'CANCELLED',places:row.places}),operationId)
    ]);
  }else if(action==='RECORD_TICKETS'){
    const releaseId=clean(body.release_id,120),source=clean(body.source,20),reference=clean(body.external_reference,160),places=Math.floor(Number(body.places)),notes=clean(body.notes,600),id=crypto.randomUUID();
    if(!['EVENTBRITE','MANUAL'].includes(source)||!reference||!Number.isInteger(places)||places<1)return json({error:'Choose a release and enter a unique source reference and places.'},400);
    const results=await env.BOOKINGS_DB.batch([env.BOOKINGS_DB.prepare(`
      INSERT INTO anniversary_ticket_adjustments(id,event_id,release_id,source,external_reference,places,notes,created_by)
      SELECT ?,e.id,r.id,?,?,?,?,? FROM anniversary_events e JOIN anniversary_ticket_releases r ON r.event_id=e.id
      WHERE e.id=? AND r.id=? AND r.active=1 AND ?<=e.total_capacity
        -COALESCE((SELECT SUM(b.quantity) FROM bookings b WHERE b.class_id=e.class_id AND (b.status='PAID' OR (b.status='PENDING' AND b.payment_provider='MANUAL'))),0)
        -COALESCE((SELECT SUM(h.quantity) FROM booking_holds h WHERE h.class_id=e.class_id AND h.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now') AND NOT EXISTS(SELECT 1 FROM bookings hb WHERE hb.hold_id=h.id AND (hb.status!='PENDING' OR hb.payment_provider!='SUMUP'))),0)
        -COALESCE((SELECT SUM(a.places) FROM anniversary_ticket_adjustments a WHERE a.event_id=e.id AND a.status='ACTIVE'),0)
        -COALESCE((SELECT SUM(g.places) FROM anniversary_guest_list g WHERE g.event_id=e.id AND g.status='ACTIVE'),0)
        AND (r.allocation IS NULL OR ?<=r.allocation
          -COALESCE((SELECT SUM(b.quantity) FROM bookings b WHERE b.anniversary_release_id=r.id AND (b.status='PAID' OR (b.status='PENDING' AND b.payment_provider='MANUAL'))),0)
          -COALESCE((SELECT SUM(h.quantity) FROM booking_holds h WHERE h.anniversary_release_id=r.id AND h.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now') AND NOT EXISTS(SELECT 1 FROM bookings hb WHERE hb.hold_id=h.id AND (hb.status!='PENDING' OR hb.payment_provider!='SUMUP'))),0)
          -COALESCE((SELECT SUM(a.places) FROM anniversary_ticket_adjustments a WHERE a.release_id=r.id AND a.status='ACTIVE'),0))
    `).bind(id,source,reference,places,notes||null,actor,eventId,releaseId,places,places),
    env.BOOKINGS_DB.prepare(`INSERT INTO anniversary_audit_log(id,event_id,action,target_type,target_id,actor,reason,next_json,operation_id)
      SELECT ?,?,'TICKETS_RECORDED','ticket_adjustment',?,?,?,?,? WHERE EXISTS(SELECT 1 FROM anniversary_ticket_adjustments WHERE id=?)`)
      .bind(crypto.randomUUID(),eventId,id,actor,reason,JSON.stringify({source,external_reference:reference,places,release_id:releaseId}),operationId,id)]);
    const result=results?.[0];
    if(Number(result?.meta?.changes||0)!==1)return json({error:'This reference already exists, or the release/event capacity is insufficient.'},409);
  }else if(action==='CANCEL_TICKETS'){
    const id=clean(body.id,120),row=await env.BOOKINGS_DB.prepare(`SELECT * FROM anniversary_ticket_adjustments WHERE id=? AND event_id=?`).bind(id,eventId).first();if(!row)return json({error:'Recorded ticket allocation not found.'},404);
    if(row.status==='ACTIVE')await env.BOOKINGS_DB.batch([
      env.BOOKINGS_DB.prepare(`UPDATE anniversary_ticket_adjustments SET status='CANCELLED',updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='ACTIVE'`).bind(id),
      env.BOOKINGS_DB.prepare(`INSERT INTO anniversary_audit_log(id,event_id,action,target_type,target_id,actor,reason,previous_json,next_json,operation_id) VALUES(?,?,'TICKETS_CANCELLED','ticket_adjustment',?,?,?,?,?,?)`).bind(crypto.randomUUID(),eventId,id,actor,reason,JSON.stringify({status:'ACTIVE',places:row.places}),JSON.stringify({status:'CANCELLED',places:row.places}),operationId)
    ]);
  }else return json({error:'Unsupported anniversary action.'},400);
  return json({ok:true,inventory:await anniversaryInventory(env,{includePrivate:true})});
}

async function publicClasses(env, includeHistory = false, request = null) {
  if (!env.BOOKINGS_DB) {
    const hostname=request?new URL(request.url).hostname:'';
    if(hostname.endsWith('.pages.dev')){
      const source=`${SITE_ORIGIN}/api/classes${includeHistory?'?calendar=1':''}`;
      const response=await fetch(source,{headers:{Accept:'application/json'},cf:{cacheTtl:0}});
      if(!response.ok) return json({error:'Preview class data is temporarily unavailable.'},response.status);
      const payload=await response.json();
      const classes=Array.isArray(payload)?payload:(Array.isArray(payload?.classes)?payload.classes:[]);
      const absolutePublicAsset=(value)=>value&&new URL(value,SITE_ORIGIN).href;
      for(const item of classes){
        item.poster_url=absolutePublicAsset(item.poster_url);
        item.promo_poster_url=absolutePublicAsset(item.promo_poster_url);
        if(item.id==='4a5fe2de-52ab-44f5-a0c5-187cd58a13a2'&&!item.promo_poster_url){
          item.promo_poster_url='/dead-or-dancing-golden-ticket.png';
        }
      }
      return json(Array.isArray(payload)?classes:{...payload,classes},200,{'Cache-Control':'no-store','X-Preview-Data-Source':'production-public-classes'});
    }
    return json({ error: 'Booking database is not connected.' }, 503);
  }
  try {
    await ensureBookingSchema(env);
    const currentInstant = new Date();
    const now = currentInstant.toISOString();
    const todayStart = londonTodayStartIso(currentInstant);
    const { results } = await env.BOOKINGS_DB.prepare(`
      SELECT c.id,c.title,c.venue,c.location,c.starts_at,c.ends_at,c.price_pence,c.capacity,
      COALESCE((
        SELECT SUM(b.quantity)
        FROM bookings b
        WHERE b.class_id=c.id
          AND (b.status='PAID' OR (b.status='PENDING' AND b.payment_provider='MANUAL'))
      ),0) AS sold,
      c.status,c.level,c.public_notes,c.poster_url,c.promo_poster_url,c.booking_format,c.special_booking_format,c.social_only_enabled,c.social_only_price_pence,c.social_only_entry_time,COALESCE(pe.eligible,0) AS class_pass_eligible,
      MAX(
        0,
        c.capacity
        - COALESCE((
            SELECT SUM(b.quantity)
            FROM bookings b
            WHERE b.class_id=c.id
              AND (b.status='PAID' OR (b.status='PENDING' AND b.payment_provider='MANUAL'))
          ),0)
        - COALESCE((
            SELECT SUM(h.quantity)
            FROM booking_holds h
            WHERE h.class_id=c.id AND h.expires_at>?
          ),0)
        - COALESCE((SELECT SUM(g.places) FROM class_guest_list g WHERE g.class_id=c.id AND g.status='ACTIVE'),0)
      ) AS spaces_remaining
      FROM classes c LEFT JOIN class_pass_class_eligibility pe ON pe.class_id=c.id
      WHERE c.status='open' AND (?=1 OR c.starts_at>=?) ORDER BY c.starts_at
    `).bind(now,includeHistory?1:0,todayStart).all();
    const anniversary=await anniversaryInventory(env).catch(()=>null);
    return json(await Promise.all(results.map(async row => {
      if(anniversary&&row.id===anniversary.event.class_id){
        const price=anniversary.current_release?.price_pence??row.price_pence;
        const ticketProduct=anniversaryTicketProduct(row,anniversary.current_release);
        return withClassCalendarStatus({...row,price_pence:price,price:price/100,spaces_remaining:anniversary.current_release?.remaining??0,overall_spaces_remaining:anniversary.remaining,event_type:'ANNIVERSARY',ticket_release:anniversary.current_release,ticket_products:ticketProduct?[ticketProduct]:[],releases:anniversary.releases.map(({id,code,name,price_pence,allocation,sold,remaining})=>({id,code,name,price_pence,allocation,sold,remaining}))},currentInstant,true);
      }
      if(isChristmasHoedown(row))Object.assign(row,{price_pence:800,booking_format:'STANDARD',special_booking_format:null,social_only_enabled:0,social_only_price_pence:null,social_only_entry_time:null,class_pass_eligible:0,event_type:'CHRISTMAS_HOEDOWN'});
      return withClassCalendarStatus({ ...row, price: row.price_pence / 100,ticket_products:await classTicketProducts(env,row) },currentInstant,true);
    })));
  } catch (error) {
    return json({ error: 'The booking database could not be prepared.', detail: error.message }, 500);
  }
}

function announcementIsVisible(row,now=new Date()){
  if(Number(row.enabled)!==1||Number(row.featured)!==1||row.class_status!=='open')return false;
  if(row.starts_at&&new Date(row.starts_at)>now)return false;
  if(row.expires_at)return new Date(row.expires_at)>now;
  return londonCalendarDate(now)<=londonCalendarDate(row.class_starts_at);
}

async function publicEventAnnouncements(env){
  const fallback=async()=>{
    try{
      const response=await fetch(`${SITE_ORIGIN}/api/classes`,{headers:{Accept:'application/json'},cf:{cacheTtl:0}});
      const payload=response.ok?await response.json():[];
      return (Array.isArray(payload)?payload:payload.classes||[]).filter(row=>row.status==='open'&&(row.event_type==='ANNIVERSARY'||row.special_booking_format==='SUNDAY_SESSIONS')).map(row=>({
        id:`preview-${row.id}`,event_id:row.id,
        text:row.event_type==='ANNIVERSARY'?'First Year Anniversary Party · Friday 6 November · Tickets available':`${row.title} · Book now`,
        emoji:row.event_type==='ANNIVERSARY'?'🎉':'🤠',url:`bookings.html?event=${encodeURIComponent(row.id)}`
      }));
    }catch{return [];}
  };
  if(!env.BOOKINGS_DB)return json({announcements:await fallback(),timezone:'Europe/London'},200,{'Cache-Control':'no-store'});
  try{
    const result=await env.BOOKINGS_DB.prepare(`
      SELECT a.id,a.class_id,a.announcement_text,a.emoji,a.destination_url,a.starts_at,a.expires_at,
             a.enabled,a.featured,c.status class_status,c.starts_at class_starts_at,c.ends_at class_ends_at
      FROM event_announcements a JOIN classes c ON c.id=a.class_id
      ORDER BY c.starts_at,a.created_at
    `).all();
    const now=new Date();
    return json({announcements:(result.results||[]).filter(row=>announcementIsVisible(row,now)).map(row=>({
      id:row.id,event_id:row.class_id,text:row.announcement_text,emoji:row.emoji||'',url:row.destination_url
    })),generated_at:now.toISOString(),timezone:'Europe/London'},200,{'Cache-Control':'no-store, no-cache, must-revalidate'});
  }catch(error){
    if(/no such table/i.test(String(error?.message||error)))return json({announcements:await fallback(),timezone:'Europe/London'},200,{'Cache-Control':'no-store'});
    throw error;
  }
}

async function adminEventAnnouncements(request,env){
  const check=requireAccessAdmin(request,env);if(check.response)return check.response;
  if(request.method==='GET'){
    const result=await env.BOOKINGS_DB.prepare(`
      SELECT a.*,c.title class_title,c.status class_status,c.starts_at class_starts_at,c.ends_at class_ends_at
      FROM event_announcements a JOIN classes c ON c.id=a.class_id ORDER BY c.starts_at
    `).all();
    return json({announcements:result.results||[],timezone:'Europe/London'});
  }
  if(request.method!=='POST'&&request.method!=='PATCH')return json({error:'Method not allowed.'},405);
  const body=await request.json().catch(()=>null);if(!body)return json({error:'Invalid announcement request.'},400);
  const classId=clean(body.class_id,120),text=clean(body.announcement_text,240),emoji=clean(body.emoji,16),url=clean(body.destination_url,500);
  if(!classId||!text||!url)return json({error:'Choose an event and add announcement text and a destination link.'},400);
  let destination;
  try{destination=new URL(url,SITE_ORIGIN);}catch{return json({error:'Announcement destination is invalid.'},400);}
  if(destination.origin!==new URL(SITE_ORIGIN).origin)return json({error:'Announcement destination must stay on the Boot Scootin’ website.'},400);
  const klass=await env.BOOKINGS_DB.prepare(`SELECT id FROM classes WHERE id=?`).bind(classId).first();
  if(!klass)return json({error:'The selected event could not be found.'},404);
  const starts=clean(body.starts_at,40)||null,expires=clean(body.expires_at,40)||null;
  if(starts&&Number.isNaN(new Date(starts).getTime()))return json({error:'Announcement start time is invalid.'},400);
  if(expires&&Number.isNaN(new Date(expires).getTime()))return json({error:'Announcement expiry time is invalid.'},400);
  if(starts&&expires&&new Date(expires)<=new Date(starts))return json({error:'Announcement expiry must be after its start.'},400);
  const id=clean(body.id,120)||`announcement-${classId}`;
  await env.BOOKINGS_DB.prepare(`
    INSERT INTO event_announcements(id,class_id,announcement_text,emoji,destination_url,starts_at,expires_at,enabled,featured,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,CURRENT_TIMESTAMP)
    ON CONFLICT(class_id) DO UPDATE SET announcement_text=excluded.announcement_text,emoji=excluded.emoji,
      destination_url=excluded.destination_url,starts_at=excluded.starts_at,expires_at=excluded.expires_at,
      enabled=excluded.enabled,featured=excluded.featured,updated_at=CURRENT_TIMESTAMP
  `).bind(id,classId,text,emoji,`${destination.pathname}${destination.search}${destination.hash}`,starts,expires,body.enabled===false?0:1,body.featured===true?1:0).run();
  await env.BOOKINGS_DB.prepare(`INSERT INTO audit_log(actor,action,target_type,target_id,metadata_json) VALUES(?,?,?,?,?)`)
    .bind(check.state.email,'EVENT_ANNOUNCEMENT_UPDATED','class',classId,JSON.stringify({enabled:body.enabled!==false,featured:body.featured===true,starts_at:starts,expires_at:expires})).run();
  return json({ok:true,id});
}


const clean = (value, max = 500) => String(value ?? '').trim().slice(0, max);
const emailOk = value => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(value || '').trim());
const dateOk = value => /^\d{4}-\d{2}-\d{2}$/.test(String(value || ''));
const privateStatuses = new Set(['NEW_INQUIRY','REVIEWING','CHANGES_REQUESTED','AWAITING_CUSTOMER','QUOTE_SENT','QUOTE_ACCEPTED','AWAITING_DEPOSIT','CONFIRMED_DEPOSIT','CONFIRMED_PAID','BALANCE_DUE','COMPLETED','CANCELLED','DECLINED','EXPIRED']);

function requireAccessAdmin(request, env) {
  const state = adminState(request, env);
  if (!state.email) return { response: json({ error: 'Boot Scootin’ HQ must be protected with Cloudflare Access before private customer details can be viewed.', code: 'ACCESS_REQUIRED' }, 401), state };
  if (!state.authorised) return { response: json({ error: 'This email is not authorised to use Boot Scootin’ HQ.', code: 'ADMIN_NOT_AUTHORISED' }, 403), state };
  if (!env.BOOKINGS_DB) return { response: json({ error: 'BOOKINGS_DB is not connected.', code: 'DATABASE_MISSING' }, 503), state };
  return { response: null, state };
}

function sumUpConfigured(env) {
  return Boolean(String(env.SUMUP_API_KEY || '').trim() && String(env.SUMUP_MERCHANT_CODE || '').trim());
}

function specialEventSumUpConfigured(env) {
  return Boolean(String(env.SUMUP_SPECIAL_EVENTS_API_KEY || '').trim() && String(env.SUMUP_MERCHANT_CODE || '').trim());
}

async function sumUpFetchWithCredential(env, credentialName, pathname, options = {}, timeoutMs = 10000) {
  const key = String(env[credentialName] || '').trim();
  if (!key) throw new Error(`${credentialName} is not configured.`);
  const headers = new Headers(options.headers || {});
  headers.set('Authorization', `Bearer ${key}`);
  headers.set('Accept', 'application/json');
  if (options.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort('SUMUP_TIMEOUT'), Math.max(1000, Number(timeoutMs) || 10000));
  try {
    return await fetch(`https://api.sumup.com${pathname}`, { ...options, headers, signal: controller.signal });
  } catch (error) {
    if (controller.signal.aborted) {
      const timeoutError = new Error('SumUp did not respond within 10 seconds. No booking record was changed. Check the payment in SumUp before trying again.');
      timeoutError.code = 'SUMUP_TIMEOUT';
      throw timeoutError;
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

async function sumUpFetch(env, pathname, options = {}, timeoutMs = 10000) {
  return sumUpFetchWithCredential(env, 'SUMUP_API_KEY', pathname, options, timeoutMs);
}

async function specialEventSumUpFetch(env, pathname, options = {}, timeoutMs = 10000) {
  return sumUpFetchWithCredential(env, 'SUMUP_SPECIAL_EVENTS_API_KEY', pathname, options, timeoutMs);
}

function looksLikeSumUpTransactionId(value) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(clean(value, 180));
}

async function resolveSumUpTransactionId(env, booking) {
  let transactionId = clean(booking?.provider_transaction_id, 180);
  if (looksLikeSumUpTransactionId(transactionId)) return transactionId;

  const checkoutId = clean(booking?.provider_checkout_id, 180);
  if (checkoutId) {
    const checkout = await retrieveSumUpCheckout(env, checkoutId);
    const resolved = checkoutTransactionId(checkout);
    if (resolved) {
      transactionId = clean(resolved, 180);
      await env.BOOKINGS_DB.prepare(
        `UPDATE bookings SET provider_transaction_id=? WHERE id=?`
      ).bind(transactionId, booking.id).run();
    }
  }

  if (!looksLikeSumUpTransactionId(transactionId)) {
    throw new Error('The SumUp transaction UUID could not be found. Refresh the booking payment status and try again.');
  }
  return transactionId;
}

const SUMUP_OAUTH_PROVIDER = 'sumup';
const DEFAULT_SUMUP_OAUTH_REDIRECT_URI = 'https://bootscootinlinedancing.co.uk/api/sumup/callback';

function sumUpOAuthConfig(env) {
  const clientId = clean(env.SUMUP_OAUTH_CLIENT_ID, 500);
  const clientSecret = clean(env.SUMUP_OAUTH_CLIENT_SECRET, 1000);
  // A dedicated encryption key is preferred. For simpler first-time setup,
  // derive the token-encryption key from the OAuth client secret when the
  // optional SUMUP_OAUTH_ENCRYPTION_KEY secret has not been added.
  const encryptionKey = clean(env.SUMUP_OAUTH_ENCRYPTION_KEY, 1000) || clientSecret;
  const redirectUri = clean(env.SUMUP_OAUTH_REDIRECT_URI, 1000) || DEFAULT_SUMUP_OAUTH_REDIRECT_URI;
  // Always request the permissions HQ needs. An older SUMUP_OAUTH_SCOPES value
  // must not be able to silently remove the payments permission.
  const requestedScopes = new Set(
    `${clean(env.SUMUP_OAUTH_SCOPES, 500)} transactions.history user.profile_readonly payments`
      .split(/\s+/)
      .map(value => value.trim())
      .filter(Boolean)
  );
  const scope = [...requestedScopes].join(' ');
  return {
    clientId,
    clientSecret,
    encryptionKey,
    redirectUri,
    scope,
    ready: Boolean(clientId && clientSecret && encryptionKey)
  };
}

function bytesToBase64(bytes) {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function base64ToBytes(value) {
  const binary = atob(String(value || ''));
  return Uint8Array.from(binary, ch => ch.charCodeAt(0));
}

async function sumUpOAuthCryptoKey(env) {
  const secret = sumUpOAuthConfig(env).encryptionKey;
  if (!secret) throw new Error('SUMUP_OAUTH_ENCRYPTION_KEY is not configured.');
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(secret));
  return crypto.subtle.importKey('raw', digest, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

async function encryptOAuthSecret(env, value) {
  if (!value) return '';
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await sumUpOAuthCryptoKey(env);
  const encrypted = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(String(value))));
  return `${bytesToBase64(iv)}.${bytesToBase64(encrypted)}`;
}

async function decryptOAuthSecret(env, value) {
  if (!value) return '';
  const [ivPart, cipherPart] = String(value).split('.');
  if (!ivPart || !cipherPart) throw new Error('Stored SumUp OAuth token is invalid. Reconnect SumUp.');
  const key = await sumUpOAuthCryptoKey(env);
  const decrypted = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: base64ToBytes(ivPart) }, key, base64ToBytes(cipherPart));
  return new TextDecoder().decode(decrypted);
}

async function readSumUpOAuthConnection(env) {
  await ensureBookingSchema(env);
  return env.BOOKINGS_DB.prepare(`SELECT * FROM oauth_connections WHERE provider=?`).bind(SUMUP_OAUTH_PROVIDER).first();
}

async function saveSumUpOAuthConnection(env, tokenData, actor = '') {
  const expiresIn = Math.max(60, Number(tokenData.expires_in || 3600));
  const expiresAt = new Date(Date.now() + expiresIn * 1000).toISOString();
  const previous = await readSumUpOAuthConnection(env);
  const refreshToken = clean(tokenData.refresh_token, 4096) || (previous ? await decryptOAuthSecret(env, previous.refresh_token_cipher).catch(() => '') : '');
  const accessCipher = await encryptOAuthSecret(env, clean(tokenData.access_token, 4096));
  const refreshCipher = refreshToken ? await encryptOAuthSecret(env, refreshToken) : '';
  await env.BOOKINGS_DB.prepare(`
    INSERT INTO oauth_connections(provider,access_token_cipher,refresh_token_cipher,expires_at,scope,merchant_code,connected_by,connected_at,updated_at)
    VALUES(?,?,?,?,?,?,?,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)
    ON CONFLICT(provider) DO UPDATE SET
      access_token_cipher=excluded.access_token_cipher,
      refresh_token_cipher=excluded.refresh_token_cipher,
      expires_at=excluded.expires_at,
      scope=excluded.scope,
      merchant_code=COALESCE(excluded.merchant_code,oauth_connections.merchant_code),
      connected_by=excluded.connected_by,
      updated_at=CURRENT_TIMESTAMP
  `).bind(
    SUMUP_OAUTH_PROVIDER,
    accessCipher,
    refreshCipher || null,
    expiresAt,
    clean(tokenData.scope, 500),
    clean(tokenData.merchant_code, 120) || null,
    clean(actor, 320)
  ).run();
  return { expiresAt, refreshToken: Boolean(refreshToken) };
}

async function exchangeSumUpOAuthToken(env, form) {
  const config = sumUpOAuthConfig(env);
  if (!config.ready) throw new Error('SumUp OAuth client settings are incomplete in Cloudflare.');
  const response = await fetch('https://api.sumup.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Accept': 'application/json' },
    body: new URLSearchParams({
      ...form,
      client_id: config.clientId,
      client_secret: config.clientSecret
    })
  });
  const raw = await response.text();
  let data = {};
  try { data = raw ? JSON.parse(raw) : {}; } catch {}
  if (!response.ok || !data.access_token) {
    const detail = clean(data.error_description || data.error || raw || `HTTP ${response.status}`, 400);
    const error = new Error(`SumUp OAuth failed: ${detail}`);
    error.status = response.status;
    throw error;
  }
  return data;
}

async function getSumUpOAuthAccessToken(env) {
  const legacy = clean(env.SUMUP_REFUND_ACCESS_TOKEN || env.SUMUP_OAUTH_ACCESS_TOKEN, 4096);
  if (legacy) return legacy;
  const connection = await readSumUpOAuthConnection(env);
  if (!connection) return '';
  const expiresAt = connection.expires_at ? new Date(connection.expires_at).getTime() : 0;
  if (expiresAt > Date.now() + 120000) return decryptOAuthSecret(env, connection.access_token_cipher);
  const refreshToken = await decryptOAuthSecret(env, connection.refresh_token_cipher).catch(() => '');
  if (!refreshToken) return '';
  try {
    const tokenData = await exchangeSumUpOAuthToken(env, { grant_type: 'refresh_token', refresh_token: refreshToken });
    await saveSumUpOAuthConnection(env, tokenData, connection.connected_by || 'oauth-refresh');
    return clean(tokenData.access_token, 4096);
  } catch (error) {
    await env.BOOKINGS_DB.prepare(`DELETE FROM oauth_connections WHERE provider=?`).bind(SUMUP_OAUTH_PROVIDER).run().catch(() => {});
    throw error;
  }
}

async function sumUpOAuthStatus(env) {
  const config = sumUpOAuthConfig(env);
  const legacy = Boolean(clean(env.SUMUP_REFUND_ACCESS_TOKEN || env.SUMUP_OAUTH_ACCESS_TOKEN, 4096));
  let connection = null;
  try { connection = await readSumUpOAuthConnection(env); } catch {}
  const grantedScope = clean(connection?.scope, 500);
  const grantedScopes = grantedScope.split(/\s+/).filter(Boolean);
  const requestedScopes = config.scope.split(/\s+/).filter(Boolean);
  const paymentsGranted = legacy || grantedScopes.includes('payments');
  return {
    automatic: legacy || Boolean(connection),
    mode: legacy ? 'legacy-token' : connection ? 'oauth' : 'manual',
    configured: config.ready,
    connected: legacy || Boolean(connection),
    refund_ready: Boolean((legacy || connection) && paymentsGranted),
    payments_scope_granted: paymentsGranted,
    requested_scope: config.scope,
    requested_scopes: requestedScopes,
    granted_scope: grantedScope,
    granted_scopes: grantedScopes,
    redirect_uri: config.redirectUri,
    expires_at: connection?.expires_at || null,
    connected_at: connection?.connected_at || null,
    merchant_code: connection?.merchant_code || clean(env.SUMUP_MERCHANT_CODE, 120) || null,
    missing: [
      !config.clientId ? 'SUMUP_OAUTH_CLIENT_ID' : '',
      !config.clientSecret ? 'SUMUP_OAUTH_CLIENT_SECRET' : ''
    ].filter(Boolean)
  };
}

async function sumUpOAuthStart(request, env) {
  const check = requireAccessAdmin(request, env);
  if (check.response) return check.response;
  await ensureBookingSchema(env);
  const requestUrl = new URL(request.url);
  const fresh = requestUrl.searchParams.get('fresh') === '1';
  if (fresh) {
    // Remove the locally stored grant before starting a new authorisation-code
    // flow. This guarantees HQ does not continue using an older token while
    // SumUp is being asked for the expanded scope set.
    await env.BOOKINGS_DB.prepare(`DELETE FROM oauth_connections WHERE provider=?`).bind(SUMUP_OAUTH_PROVIDER).run().catch(() => {});
  }
  const config = sumUpOAuthConfig(env);
  if (!config.ready) {
    return json({ error: 'Add the SumUp OAuth Client ID, Client Secret and encryption key in Cloudflare before connecting.', missing: (await sumUpOAuthStatus(env)).missing }, 409);
  }
  const state = crypto.randomUUID().replaceAll('-', '') + crypto.randomUUID().replaceAll('-', '');
  await env.BOOKINGS_DB.prepare(`DELETE FROM oauth_states WHERE expires_at < CURRENT_TIMESTAMP`).run();
  await env.BOOKINGS_DB.prepare(`INSERT INTO oauth_states(state,provider,actor,expires_at) VALUES(?,?,?,datetime('now','+10 minutes'))`)
    .bind(state, SUMUP_OAUTH_PROVIDER, check.state.email).run();
  const authorize = new URL('https://api.sumup.com/authorize');
  authorize.searchParams.set('response_type', 'code');
  authorize.searchParams.set('client_id', config.clientId);
  authorize.searchParams.set('redirect_uri', config.redirectUri);
  authorize.searchParams.set('scope', config.scope);
  authorize.searchParams.set('state', state);
  return Response.redirect(authorize.toString(), 302);
}

async function sumUpOAuthCallback(request, env, url) {
  await ensureBookingSchema(env);
  const config = sumUpOAuthConfig(env);
  const stateValue = clean(url.searchParams.get('state'), 300);
  const code = clean(url.searchParams.get('code'), 2000);
  const oauthError = clean(url.searchParams.get('error_description') || url.searchParams.get('error'), 500);
  const failureRedirect = message => Response.redirect(`https://bootscootinlinedancing.co.uk/ranch?sumup=error&message=${encodeURIComponent(clean(message, 300))}#bookings`, 302);
  if (oauthError) return failureRedirect(oauthError);
  if (!stateValue || !code) return failureRedirect('SumUp did not return a valid authorisation code.');
  const stateRow = await env.BOOKINGS_DB.prepare(`SELECT * FROM oauth_states WHERE state=? AND provider=? AND expires_at >= CURRENT_TIMESTAMP`)
    .bind(stateValue, SUMUP_OAUTH_PROVIDER).first();
  if (!stateRow) return failureRedirect('The SumUp connection request expired or could not be verified. Please try again.');
  await env.BOOKINGS_DB.prepare(`DELETE FROM oauth_states WHERE state=?`).bind(stateValue).run();
  try {
    const tokenData = await exchangeSumUpOAuthToken(env, {
      grant_type: 'authorization_code',
      code,
      redirect_uri: config.redirectUri
    });
    let merchantCode = clean(env.SUMUP_MERCHANT_CODE, 120);
    try {
      const me = await fetch('https://api.sumup.com/v0.1/me', { headers: { Authorization: `Bearer ${tokenData.access_token}`, Accept: 'application/json' } });
      const profile = await me.json().catch(() => ({}));
      merchantCode = clean(profile.merchant_code || profile.merchant_profile?.merchant_code || merchantCode, 120);
    } catch {}
    await saveSumUpOAuthConnection(env, { ...tokenData, merchant_code: merchantCode }, stateRow.actor || 'hq');
    const grantedScopes = clean(tokenData.scope, 500).split(/\s+/).filter(Boolean);
    const paymentsGranted = grantedScopes.includes('payments');
    await env.BOOKINGS_DB.prepare(`INSERT INTO audit_log(actor,action,target_type,target_id,metadata_json) VALUES(?,?,?,?,?)`)
      .bind(stateRow.actor || 'hq', 'SUMUP_OAUTH_CONNECTED', 'integration', 'sumup', JSON.stringify({ merchant_code: merchantCode, scope: tokenData.scope || '', requested_scope: config.scope, payments_granted: paymentsGranted })).run().catch(() => {});
    const result = paymentsGranted ? 'connected' : 'scope-missing';
    return Response.redirect(`https://bootscootinlinedancing.co.uk/ranch?sumup=${result}#bookings`, 302);
  } catch (error) {
    return failureRedirect(error.message || 'SumUp could not be connected.');
  }
}

async function sumUpOAuthAdmin(request, env) {
  const check = requireAccessAdmin(request, env);
  if (check.response) return check.response;
  await ensureBookingSchema(env);
  if (request.method === 'GET') return json(await sumUpOAuthStatus(env));
  if (request.method === 'DELETE' || request.method === 'POST') {
    await env.BOOKINGS_DB.prepare(`DELETE FROM oauth_connections WHERE provider=?`).bind(SUMUP_OAUTH_PROVIDER).run();
    await env.BOOKINGS_DB.prepare(`INSERT INTO audit_log(actor,action,target_type,target_id,metadata_json) VALUES(?,?,?,?,?)`)
      .bind(check.state.email, 'SUMUP_OAUTH_DISCONNECTED', 'integration', 'sumup', '{}').run().catch(() => {});
    return json({ ok: true, connected: false });
  }
  return json({ error: 'Method not allowed.' }, 405);
}

async function refundSumUpTransaction(env, transactionId, amountPence = null) {
  const transaction = clean(transactionId, 180);
  if (!looksLikeSumUpTransactionId(transaction)) {
    const error = new Error('A valid SumUp transaction UUID could not be found for this payment.');
    error.code = 'SUMUP_TRANSACTION_NOT_FOUND';
    throw error;
  }

  // SumUp transaction refunds require a user-authorised OAuth token. The API key
  // used to create/retrieve hosted checkouts is intentionally not reused here.
  const refundToken = await getSumUpOAuthAccessToken(env);
  if (!refundToken) {
    const error = new Error('Automatic refunds are not connected yet. Open HQ and use Connect SumUp refunds, or complete the refund in SumUp and then record it in HQ.');
    error.code = 'SUMUP_REFUND_OAUTH_REQUIRED';
    error.status = 409;
    throw error;
  }

  const headers = new Headers({
    'Authorization': `Bearer ${refundToken}`,
    'Accept': 'application/json'
  });
  const options = { method: 'POST', headers };
  if (amountPence !== null) {
    const amount = Number(amountPence);
    if (!Number.isFinite(amount) || amount <= 0) {
      const error = new Error('Refund amount must be greater than zero.');
      error.code = 'INVALID_REFUND_AMOUNT';
      throw error;
    }
    headers.set('Content-Type', 'application/json');
    options.body = JSON.stringify({ amount: Number((amount / 100).toFixed(2)) });
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10000);
  let response;
  try {
    response = await fetch(`https://api.sumup.com/v0.1/me/refund/${encodeURIComponent(transaction)}`, {
      ...options,
      signal: controller.signal
    });
  } catch (error) {
    const failure = new Error(controller.signal.aborted
      ? 'SumUp did not respond within 10 seconds. No booking record was changed. Check SumUp before trying again.'
      : `SumUp could not be reached: ${clean(error && error.message ? error.message : error, 220)}`);
    failure.code = controller.signal.aborted ? 'SUMUP_REFUND_TIMEOUT' : 'SUMUP_REFUND_NETWORK_ERROR';
    failure.status = 502;
    throw failure;
  } finally {
    clearTimeout(timeout);
  }

  if (!response.ok) {
    let raw = '';
    try { raw = await response.text(); } catch (_) {}
    let payload = {};
    try { payload = raw ? JSON.parse(raw) : {}; } catch (_) {}
    const detail = clean(
      payload && (payload.message || payload.error_message || payload.error || payload.detail)
        ? (payload.message || payload.error_message || payload.error || payload.detail)
        : (raw || `HTTP ${response.status}`),
      300
    );
    const authHint = response.status === 401 || response.status === 403
      ? ' The refund token must come from SumUp’s authorisation-code OAuth flow and include transaction permissions.'
      : '';
    const failure = new Error(`SumUp refund failed: ${detail}${authHint}`);
    failure.code = response.status === 401 || response.status === 403 ? 'SUMUP_REFUND_NOT_AUTHORISED' : 'SUMUP_REFUND_REJECTED';
    failure.status = response.status;
    throw failure;
  }

  return { ok: true, status: response.status };
}

async function checkSumUpConnection(env, credentialName = 'SUMUP_API_KEY') {
  const configured = credentialName === 'SUMUP_SPECIAL_EVENTS_API_KEY'
    ? specialEventSumUpConfigured(env)
    : sumUpConfigured(env);
  if (!configured) {
    return { ready: false, status: 'setup', message: `Add ${credentialName} and SUMUP_MERCHANT_CODE in Cloudflare.` };
  }
  try {
    const response = await sumUpFetchWithCredential(env, credentialName, '/v0.1/me', { method: 'GET' });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      return { ready: false, status: 'attention', message: `SumUp rejected the configured API key (HTTP ${response.status}).` };
    }
    const configuredCode = String(env.SUMUP_MERCHANT_CODE).trim().toUpperCase();
    // /me has used both a single merchant_profile and a merchant_profiles
    // collection. Checking only the first top-level value produced a false
    // mismatch for credentials that can legitimately access several profiles.
    const profiles = [data.merchant_profile, ...(Array.isArray(data.merchant_profiles) ? data.merchant_profiles : [])].filter(Boolean);
    const returnedCodes = [...new Set([
      data.merchant_code,
      ...profiles.flatMap(profile => [profile.merchant_code, profile.code])
    ].map(value => String(value || '').trim().toUpperCase()).filter(Boolean))];
    if (!returnedCodes.includes(configuredCode)) {
      return { ready: false, status: 'attention', message: returnedCodes.length
        ? 'The SumUp credential does not include the configured merchant profile.'
        : 'SumUp returned no merchant profile for the configured credential.' };
    }
    return {
      ready: true,
      status: 'test_mode',
      message: `SumUp Payments connection verified for merchant ${configuredCode}.`
    };
  } catch (error) {
    return { ready: false, status: 'attention', message: `SumUp connection test failed: ${error.message}` };
  }
}


function htmlEscape(value) {
  return String(value ?? '').replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
}


const SITE_ORIGIN = 'https://bootscootinlinedancing.co.uk';
const BRAND_LOGO_URL = `${SITE_ORIGIN}/brand-logo-transparent.png`;
const BRAND_SOCIALS = {
  website: SITE_ORIGIN,
  instagram: 'https://www.instagram.com/boot.scootin.linedancing/',
  whatsapp: 'https://chat.whatsapp.com/FpM532ZPN6VJHwotIaaCRM'
};

function londonDateParts(value) {
  if (!value) return { date: '', time: '' };
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return { date: '', time: '' };
  return {
    date: date.toLocaleDateString('en-GB', { weekday:'long', day:'numeric', month:'long', year:'numeric', timeZone:'Europe/London' }),
    time: date.toLocaleTimeString('en-GB', { hour:'numeric', minute:'2-digit', hour12:true, timeZone:'Europe/London' }).replace(/\s/g, ' ').toLowerCase()
  };
}

function emailButton(label, href, secondary=false) {
  if (!href) return '';
  const background = secondary ? '#fff8ed' : '#a71924';
  const colour = secondary ? '#a71924' : '#ffffff';
  const border = secondary ? '2px solid #a71924' : '2px solid #a71924';
  return `<a href="${htmlEscape(href)}" style="display:inline-block;margin:6px 8px 6px 0;padding:13px 18px;background:${background};color:${colour};border:${border};text-decoration:none;font-weight:700;border-radius:3px">${htmlEscape(label)}</a>`;
}

function emailSocialFooter(unsubscribeUrl='') {
  return `<div style="margin-top:28px;padding-top:20px;border-top:1px solid #d8c3a5;font-size:13px;color:#705f55">
    <p style="margin:0 0 12px"><a href="${BRAND_SOCIALS.website}" style="color:#a71924">Website</a> &nbsp;·&nbsp; <a href="${BRAND_SOCIALS.instagram}" style="color:#a71924">Instagram</a> &nbsp;·&nbsp; <a href="${BRAND_SOCIALS.whatsapp}" style="color:#a71924">WhatsApp Community</a></p>
    <p style="margin:0">You are receiving this because you booked with Boot Scootin’ or joined the mailing list.${unsubscribeUrl ? ` <a href="${htmlEscape(unsubscribeUrl)}" style="color:#a71924">Unsubscribe from marketing emails</a>.` : ''}</p>
  </div>`;
}

function bookingActionLinks(booking) {
  const calendar = booking.secure_token ? `${SITE_ORIGIN}/api/booking-calendar?token=${encodeURIComponent(booking.secure_token)}` : '';
  const manage = booking.secure_token ? `${SITE_ORIGIN}/booking-confirmation.html?reference=${encodeURIComponent(booking.reference || '')}&token=${encodeURIComponent(booking.secure_token)}&customer=${encodeURIComponent(booking.customer_token || '')}` : `${SITE_ORIGIN}/my-bookings.html`;
  const location = [booking.venue, booking.location].filter(Boolean).join(', ');
  const directions = location ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(location)}` : '';
  const start = booking.starts_at ? new Date(booking.starts_at) : null;
  const confirmedEnd=isChristmasHoedown(booking)?CHRISTMAS_HOEDOWN.ends_at:booking.ends_at;
  const end = confirmedEnd ? new Date(confirmedEnd) : (start ? new Date(start.getTime()+3600000) : null);
  const gdate = d => d ? d.toISOString().replace(/[-:]/g,'').replace(/\.\d{3}Z$/,'Z') : '';
  const google = start ? `https://calendar.google.com/calendar/render?action=TEMPLATE&text=${encodeURIComponent(booking.class_title || booking.title || 'Boot Scootin’ class')}&dates=${gdate(start)}/${gdate(end)}&location=${encodeURIComponent(location)}&details=${encodeURIComponent(`Boot Scootin’ booking ${booking.reference || ''}`)}` : '';
  return { calendar, manage, directions, google };
}

export function brandedEmailHtml({ heading, greeting='', paragraphs=[], detail='', buttons=[], unsubscribeUrl='', artwork='' }) {
  let eventArtwork='';
  try{const url=new URL(artwork,'https://bootscootinlinedancing.co.uk');if(artwork&&['https://bootscootinlinedancing.co.uk','https://www.bootscootinlinedancing.co.uk'].includes(url.origin))eventArtwork=`<img src="${htmlEscape(url.href)}" alt="Event artwork" style="display:block;max-width:100%;height:auto;margin:0 0 20px">`;}catch{}
  const paragraphHtml = paragraphs.filter(Boolean).map(text => `<p style="font-size:17px;line-height:1.65;margin:0 0 18px">${htmlEscape(text)}</p>`).join('');
  const buttonHtml = buttons.map(button => emailButton(button.label, button.href, button.secondary)).join('');
  return `<div style="background:#f2eadc;padding:24px 10px;font-family:Arial,sans-serif;color:#211515">
    <div style="max-width:640px;margin:auto;background:#fff8ed;border-top:8px solid #c6232c;padding:30px;box-sizing:border-box">
      <img src="${BRAND_LOGO_URL}" alt="Boot Scootin’ Line Dancing" width="180" style="display:block;max-width:180px;height:auto;margin:0 0 22px">
      <h1 style="font-size:29px;line-height:1.2;margin:0 0 22px;color:#211515">${htmlEscape(heading)}</h1>
      ${greeting ? `<p style="font-size:18px;margin:0 0 22px">${htmlEscape(greeting)}</p>` : ''}
      ${eventArtwork}${paragraphHtml}
      ${detail ? `<div style="border-left:5px solid #a71924;background:#f7ead5;padding:15px 16px;margin:22px 0;font-size:16px;line-height:1.55">${htmlEscape(detail)}</div>` : ''}
      ${buttonHtml ? `<div style="margin:24px 0">${buttonHtml}</div>` : ''}
      <p style="font-size:17px;line-height:1.6;margin:24px 0 0">Nora<br><strong>Boot Scootin’ Line Dancing</strong></p>
      ${emailSocialFooter(unsubscribeUrl)}
    </div>
  </div>`;
}

function emailSender(env, type='general') {
  const senders = {
    general: String(env.EMAIL_FROM_GENERAL || env.EMAIL_FROM || '').trim(),
    bookings: String(env.EMAIL_FROM_BOOKINGS || env.EMAIL_FROM_GENERAL || env.EMAIL_FROM || '').trim(),
    events: String(env.EMAIL_FROM_EVENTS || env.EMAIL_FROM_GENERAL || env.EMAIL_FROM || '').trim(),
    members: String(env.EMAIL_FROM_MEMBERS || env.EMAIL_FROM_GENERAL || env.EMAIL_FROM || '').trim()
  };
  return senders[type] || senders.general;
}

function notificationConfig(env) {
  return {
    emailReady: Boolean(String(env.RESEND_API_KEY || env.EMAIL_API_KEY || '').trim() && emailSender(env, 'general')),
    smsReady: Boolean(String(env.TWILIO_ACCOUNT_SID || '').trim() && String(env.TWILIO_AUTH_TOKEN || '').trim() && (String(env.TWILIO_FROM_NUMBER || '').trim() || String(env.TWILIO_MESSAGING_SERVICE_SID || '').trim()))
  };
}

function normaliseUkPhone(value) {
  let phone = String(value || '').replace(/[^\d+]/g, '');
  if (!phone) return '';
  if (phone.startsWith('00')) phone = '+' + phone.slice(2);
  if (phone.startsWith('0')) phone = '+44' + phone.slice(1);
  if (!phone.startsWith('+')) phone = '+' + phone;
  return /^\+[1-9]\d{7,14}$/.test(phone) ? phone : '';
}

async function sendTransactionalEmail(env, to, subject, html, text, senderType='general', options={}) {
  const apiKey = String(env.RESEND_API_KEY || env.EMAIL_API_KEY || '').trim();
  const from = String(options.from||emailSender(env, senderType)).trim();
  if (!apiKey || !from) return { skipped: true, reason: 'Email provider is not configured.' };
  const replyTo=emailOk(options.replyTo)?String(options.replyTo).trim().toLowerCase():'';
  const payload={ from, to: [to], subject, html, text };
  if(replyTo)payload.reply_to=replyTo;
  let response;
  try {
    response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        'User-Agent': 'Boot-Scootin-Cloudflare-Worker/93.7.0',
        ...(options.idempotencyKey ? {'Idempotency-Key': clean(options.idempotencyKey, 180)} : {})
      },
      body: JSON.stringify(payload)
    });
  } catch (error) {
    throw new Error(`Email provider connection failed: ${clean(error?.message || error, 220)}`);
  }
  const raw = await response.text().catch(() => '');
  let data = {};
  try { data = raw ? JSON.parse(raw) : {}; } catch { data = {}; }
  if (!response.ok) {
    const providerMessage = clean(data?.message || data?.error || raw || `HTTP ${response.status}`, 400);
    throw new Error(`Resend rejected the email (HTTP ${response.status}): ${providerMessage}`);
  }
  return { id: clean(data?.id, 160), from };
}

async function sendTransactionalSms(env, to, body) {
  const accountSid = String(env.TWILIO_ACCOUNT_SID || '').trim();
  const authToken = String(env.TWILIO_AUTH_TOKEN || '').trim();
  const from = String(env.TWILIO_FROM_NUMBER || '').trim();
  const messagingServiceSid = String(env.TWILIO_MESSAGING_SERVICE_SID || '').trim();
  if (!accountSid || !authToken || (!from && !messagingServiceSid)) return { skipped: true, reason: 'SMS provider is not configured.' };
  const phone = normaliseUkPhone(to);
  if (!phone) return { skipped: true, reason: 'No valid mobile number was supplied.' };
  const form = new URLSearchParams({ To: phone, Body: body });
  if (messagingServiceSid) form.set('MessagingServiceSid', messagingServiceSid);
  else form.set('From', from);
  const response = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(accountSid)}/Messages.json`, {
    method: 'POST',
    headers: {
      'Authorization': `Basic ${btoa(`${accountSid}:${authToken}`)}`,
      'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8'
    },
    body: form.toString()
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(clean(data?.message || `SMS HTTP ${response.status}`, 240));
  return { id: clean(data?.sid, 160) };
}

function notificationCopy(eventType, booking) {
  const className = booking.class_title || booking.title || 'your Boot Scootin’ class';
  const parts = londonDateParts(booking.starts_at);
  const start = parts.date ? `${parts.date} at ${parts.time}` : '';
  const venue = booking.venue || booking.location || '';
  const amount = `£${(Number(booking.refund_amount_pence || booking.amount_pence || 0) / 100).toFixed(2)}`;
  const ticket = ticketSnapshotText(booking);
  if (eventType === 'BOOKING_CONFIRMED') return {
    subject: `Booking confirmed — ${className}`,
    text: `Hi ${booking.customer_name}, your booking ${booking.reference} is confirmed for ${className}${start ? ` on ${start}` : ''}${venue ? ` at ${venue}` : ''}. Ticket: ${ticket}. Places: ${booking.quantity}. Total: ${amount}. We can’t wait to dance with you!`,
    heading: 'Your booking is confirmed',
    detail: `Reference ${booking.reference} · ${ticket} · ${amount} · ${className}${start ? ` · ${start}` : ''}${venue ? ` · ${venue}` : ''}`
  };
  if (eventType === 'CLASS_CANCELLED') return {
    subject: `Class cancelled — ${className}`,
    text: `Hi ${booking.customer_name}, unfortunately ${className}${start ? ` on ${start}` : ''} has been cancelled. Your booking reference is ${booking.reference}. ${booking.status === 'PAID' ? 'Your refund will be processed and confirmed separately.' : 'No payment will be taken.'}`,
    heading: 'Your class has been cancelled',
    detail: `${className}${start ? ` · ${start}` : ''}. Reference ${booking.reference}.`
  };
  if (eventType === 'BOOKING_CANCELLED') return {
    subject: `Booking cancelled — ${booking.reference}`,
    text: `Hi ${booking.customer_name}, your booking for ${className}${start ? ` on ${start}` : ''} has been cancelled. Reference: ${booking.reference}. ${booking.refund_status === 'REFUNDED' ? 'Your refund has also been processed.' : booking.status === 'CANCELLED' && booking.payment_provider === 'SUMUP' ? 'If a refund is due, it will be confirmed separately.' : 'No further payment will be taken.'}`,
    heading: 'Your booking has been cancelled',
    detail: `${className}${start ? ` · ${start}` : ''} · Reference ${booking.reference}`
  };
  if (eventType === 'REFUND_CONFIRMED') return {
    subject: `Refund confirmed — ${booking.reference}`,
    text: `Hi ${booking.customer_name}, your refund of ${amount} for ${className} has been recorded. Reference: ${booking.reference}. Your bank may take several working days to display the refund.`,
    heading: 'Your refund has been confirmed',
    detail: `${amount} · ${className} · Reference ${booking.reference}`
  };
  if (eventType === 'CLASS_UPDATED') return {
    subject: `Class details updated — ${className}`,
    text: `Hi ${booking.customer_name}, the details for ${className} have changed.${start ? ` The class is now on ${start}.` : ''}${venue ? ` Venue: ${venue}.` : ''} Please check your booking and contact us if you have any questions.`,
    heading: 'Your class details have changed',
    detail: `${className}${start ? ` · ${start}` : ''}${venue ? ` · ${venue}` : ''}`
  };
  if (eventType === 'CLASS_REMINDER_48H') return {
    subject: `Coming up — ${className}`,
    text: `Hi ${booking.customer_name}, this is your reminder that ${className}${start ? ` is on ${start}` : ''}${venue ? ` at ${venue}` : ''}. Your booking reference is ${booking.reference}. We can’t wait to dance with you!`,
    heading: 'Your class is coming up',
    detail: `${className}${start ? ` · ${start}` : ''}${venue ? ` · ${venue}` : ''}`
  };
  if (eventType === 'CLASS_DAY_MORNING') return {
    subject: `Today — ${className}`,
    text: `Hi ${booking.customer_name}, your Boot Scootin’ class is today.${start ? ` Start time: ${start}.` : ''}${venue ? ` Venue: ${venue}.` : ''} Your booking reference is ${booking.reference}. See you on the dance floor!`,
    heading: 'Your class is today',
    detail: `${className}${start ? ` · ${start}` : ''}${venue ? ` · ${venue}` : ''}`
  };
  if (eventType === 'CLASS_REMINDER_24H') return {
    subject: `Tomorrow — ${className}`,
    text: `Hi ${booking.customer_name}, this is your reminder that ${className}${start ? ` is on ${start}` : ''}${venue ? ` at ${venue}` : ''}. Your booking reference is ${booking.reference}. We can’t wait to dance with you!`,
    heading: 'Your class is tomorrow',
    detail: `${className}${start ? ` · ${start}` : ''}${venue ? ` · ${venue}` : ''}`
  };
  if (eventType === 'CLASS_REMINDER_3H') return {
    subject: `Today — ${className}`,
    text: `Hi ${booking.customer_name}, your Boot Scootin’ class starts soon.${start ? ` Start time: ${start}.` : ''}${venue ? ` Venue: ${venue}.` : ''} Your booking reference is ${booking.reference}.`,
    heading: 'Your class starts soon',
    detail: `${className}${start ? ` · ${start}` : ''}${venue ? ` · ${venue}` : ''}`
  };
  if (eventType === 'THANK_YOU_AFTER_CLASS') return {
    subject: `Thank you for dancing with us — ${className}`,
    text: `Hi ${booking.customer_name}, thank you for coming to ${className}. We hope you had a brilliant time. You can view and book upcoming classes through the Boot Scootin’ website.`,
    heading: 'Thank you for dancing with us',
    detail: `${className}${start ? ` · ${start}` : ''}`
  };
  return { subject: 'Boot Scootin’ booking update', text: `Your booking ${booking.reference} has been updated.`, heading: 'Booking update', detail: booking.reference };
}

async function sendAdminClassBookingAlert(env,booking,eventType){
  if(!booking?.id || eventType!=='BOOKING_PAID') return {skipped:true};
  const adminEmail=clean(env.ADMIN_EMAIL || env.BOOKINGS_NOTIFY_EMAIL || 'nora@bootscootinlinedancing.co.uk',254).toLowerCase();
  if(!emailOk(adminEmail)) return {skipped:true};
  const existing=await env.BOOKINGS_DB.prepare(`SELECT status FROM notification_log WHERE booking_id=? AND event_type='ADMIN_BOOKING_PAID' AND channel='ADMIN_EMAIL'`).bind(booking.id).first().catch(()=>null);
  if(existing?.status==='SENT') return {already_sent:true};
  const id=crypto.randomUUID();
  await env.BOOKINGS_DB.prepare(`INSERT OR IGNORE INTO notification_log(id,booking_id,class_id,event_type,channel,recipient,status) VALUES(?,?,?,'ADMIN_BOOKING_PAID','ADMIN_EMAIL',?,'PENDING')`).bind(id,booking.id,booking.class_id,adminEmail).run().catch(()=>{});
  const amount=new Intl.NumberFormat('en-GB',{style:'currency',currency:'GBP'}).format((Number(booking.amount_pence)||0)/100);
  const subject=`New class booking — ${clean(booking.class_title,100)} — ${clean(booking.customer_name,100)}`;
  const ticket=ticketSnapshotText(booking);
  const text=`New paid Boot Scootin’ class booking.\n\nCustomer: ${clean(booking.customer_name,120)}\nEmail: ${clean(booking.customer_email,160)}\nPhone: ${clean(booking.customer_phone,40)||'Not supplied'}\nClass: ${clean(booking.class_title,160)}\nTicket: ${ticket}\nDate/time: ${clean(booking.starts_at,80)}\nVenue: ${clean(booking.venue,160)}\nPlaces: ${Number(booking.quantity||1)}\nPaid: ${amount}\nReference: ${clean(booking.reference,80)}\n\nOpen HQ: https://bootscootinlinedancing.co.uk/ranch`;
  const html=`<div style="font-family:Arial,sans-serif;line-height:1.6;color:#1a1111"><h2>New paid class booking</h2><p><strong>${clean(booking.customer_name,120)}</strong> booked ${Number(booking.quantity||1)} place${Number(booking.quantity||1)===1?'':'s'}.</p><p><strong>Class:</strong> ${clean(booking.class_title,160)}<br><strong>Ticket:</strong> ${ticket}<br><strong>Date/time:</strong> ${clean(booking.starts_at,80)}<br><strong>Venue:</strong> ${clean(booking.venue,160)}<br><strong>Paid:</strong> ${amount}<br><strong>Reference:</strong> ${clean(booking.reference,80)}</p><p><a href="https://bootscootinlinedancing.co.uk/ranch" style="display:inline-block;padding:14px 20px;background:#c81924;color:white;text-decoration:none;font-weight:700">OPEN HQ</a></p></div>`;
  try{
    const sent=await sendTransactionalEmail(env,adminEmail,subject,html,text,'bookings');
    if(sent?.skipped){await env.BOOKINGS_DB.prepare(`UPDATE notification_log SET status='SKIPPED',error_message=? WHERE booking_id=? AND event_type='ADMIN_BOOKING_PAID' AND channel='ADMIN_EMAIL'`).bind(clean(sent.reason,240),booking.id).run().catch(()=>{});return sent;}
    await env.BOOKINGS_DB.prepare(`UPDATE notification_log SET status='SENT',provider_id=?,sent_at=CURRENT_TIMESTAMP,error_message=NULL WHERE booking_id=? AND event_type='ADMIN_BOOKING_PAID' AND channel='ADMIN_EMAIL'`).bind(sent?.id||null,booking.id).run().catch(()=>{});
    return {sent:true};
  }catch(error){await env.BOOKINGS_DB.prepare(`UPDATE notification_log SET status='FAILED',error_message=? WHERE booking_id=? AND event_type='ADMIN_BOOKING_PAID' AND channel='ADMIN_EMAIL'`).bind(clean(error?.message||error,240),booking.id).run().catch(()=>{});return {failed:true};}
}

// A durable, bounded retry path. Old paid bookings are excluded by migration cutoff.
function bookingConfirmationInsert(env,bookingId){
  return env.BOOKINGS_DB.prepare(`INSERT OR IGNORE INTO booking_confirmation_jobs(booking_id)
    SELECT b.id FROM bookings b JOIN booking_confirmation_policy p ON p.id=1
    WHERE b.id=? AND b.status='PAID' AND datetime(b.paid_at)>=datetime(p.eligible_paid_from)
      AND NOT EXISTS(SELECT 1 FROM notification_log n WHERE n.booking_id=b.id AND n.channel='EMAIL'
        AND n.event_type IN ('BOOKING_CONFIRMED','BOOKING_PAID') AND n.status='SENT')`).bind(bookingId);
}
async function enqueueBookingConfirmation(env,bookingId){
  return bookingConfirmationInsert(env,bookingId).run();
}
async function recoverBookingConfirmations(env){
  const rows=await env.BOOKINGS_DB.prepare(`SELECT b.id FROM bookings b JOIN booking_confirmation_policy p ON p.id=1
    WHERE b.status='PAID' AND datetime(b.paid_at)>=datetime(p.eligible_paid_from)
      AND NOT EXISTS(SELECT 1 FROM booking_confirmation_jobs j WHERE j.booking_id=b.id)
      AND NOT EXISTS(SELECT 1 FROM notification_log n WHERE n.booking_id=b.id AND n.channel='EMAIL'
        AND n.event_type IN ('BOOKING_CONFIRMED','BOOKING_PAID') AND n.status='SENT') LIMIT 100`).all();
  for(const b of rows.results||[])await enqueueBookingConfirmation(env,b.id);
}
async function cleanupExpiredUnreferencedBookingHolds(env){
  return env.BOOKINGS_DB.prepare(`DELETE FROM booking_holds
    WHERE julianday(expires_at)<=julianday('now')
      AND NOT EXISTS(SELECT 1 FROM bookings b WHERE b.hold_id=booking_holds.id)`).run();
}
function bookingConfirmationPayload(env,booking){
  const copy=notificationCopy('BOOKING_CONFIRMED',booking),links=bookingActionLinks(booking);
  return {from:emailSender(env,'bookings'),to:[booking.customer_email],subject:copy.subject,text:copy.text,
    html:brandedEmailHtml({heading:copy.heading,greeting:`Hi ${booking.customer_name},`,
      paragraphs:[copy.text.replace(`Hi ${booking.customer_name}, `,'')],detail:copy.detail,
      buttons:[{label:'Manage my booking',href:links.manage},{label:'Add to Google Calendar',href:links.google,secondary:true},
        {label:'Add to Apple / Outlook Calendar',href:links.calendar,secondary:true}]})};
}
async function processBookingConfirmations(env,{bookingId=null}={}){
  if(!bookingId){
    await cleanupExpiredUnreferencedBookingHolds(env);
    await recoverBookingConfirmations(env);
  }
  const policy=await env.BOOKINGS_DB.prepare(`SELECT delivery_enabled FROM booking_confirmation_policy WHERE id=1`).first();
  if(!policy?.delivery_enabled)return {paused:true};
  if(!String(env.RESEND_API_KEY||env.EMAIL_API_KEY||'').trim()||!emailSender(env,'bookings'))return {setup_required:true};
  const rows=await env.BOOKINGS_DB.prepare(`SELECT * FROM booking_confirmation_jobs
    WHERE (? IS NULL OR booking_id=?) AND ((status IN ('PENDING','RETRY') AND next_attempt_at<=CURRENT_TIMESTAMP)
      OR (status='PROCESSING' AND lease_until<=CURRENT_TIMESTAMP)) ORDER BY created_at LIMIT 50`).bind(bookingId,bookingId).all();
  let sent=0,failed=0;
  for(const job of rows.results||[]){
    const claim=crypto.randomUUID();
    const claimed=await env.BOOKINGS_DB.prepare(`UPDATE booking_confirmation_jobs SET status='PROCESSING',claim_id=?,
      lease_until=datetime('now','+5 minutes'),attempts=attempts+1,first_attempt_at=COALESCE(first_attempt_at,CURRENT_TIMESTAMP)
      WHERE booking_id=? AND ((status IN ('PENDING','RETRY') AND next_attempt_at<=CURRENT_TIMESTAMP)
        OR (status='PROCESSING' AND lease_until<=CURRENT_TIMESTAMP))`).bind(claim,job.booking_id).run();
    if(!Number(claimed.meta?.changes))continue;
    const current=await env.BOOKINGS_DB.prepare(`SELECT * FROM booking_confirmation_jobs WHERE booking_id=?`).bind(job.booking_id).first();
    // Resend retains deduplication keys for 24 hours. Never blindly resend beyond it.
    if(Date.now()-Date.parse(current.first_attempt_at.replace(' ','T')+'Z')>=20*3600000){
      await env.BOOKINGS_DB.prepare(`UPDATE booking_confirmation_jobs SET status='REVIEW',error_message='Delivery outcome needs manual review; retry window expired.' WHERE booking_id=? AND claim_id=?`).bind(job.booking_id,claim).run();continue;
    }
    const booking=await bookingWithClass(env,job.booking_id);
    if(!booking||booking.status!=='PAID'){
      await env.BOOKINGS_DB.prepare(`UPDATE booking_confirmation_jobs SET status='CANCELLED' WHERE booking_id=? AND claim_id=?`).bind(job.booking_id,claim).run();continue;
    }
    try{
      const payload=current.payload_json?JSON.parse(current.payload_json):bookingConfirmationPayload(env,booking);
      if(!emailOk(payload.to[0])||!payload.from)throw new Error('Invalid confirmation recipient or sender.');
      if(!current.payload_json)await env.BOOKINGS_DB.prepare(`UPDATE booking_confirmation_jobs SET payload_json=? WHERE booking_id=? AND claim_id=?`).bind(JSON.stringify(payload),job.booking_id,claim).run();
      const response=await fetch('https://api.resend.com/emails',{method:'POST',headers:{
        Authorization:`Bearer ${String(env.RESEND_API_KEY||env.EMAIL_API_KEY).trim()}`,'Content-Type':'application/json',
        'Idempotency-Key':`booking-confirmation:${job.booking_id}`},body:JSON.stringify(payload),signal:AbortSignal.timeout(15000)});
      const data=await response.json().catch(()=>({}));
      if(!response.ok||!data.id)throw new Error(`Confirmation provider HTTP ${response.status}: ${clean(data.message||'No acceptance ID',200)}`);
      await env.BOOKINGS_DB.batch([
        env.BOOKINGS_DB.prepare(`UPDATE booking_confirmation_jobs SET status='SENT',provider_id=?,sent_at=CURRENT_TIMESTAMP,error_message=NULL,lease_until=NULL WHERE booking_id=? AND claim_id=?`).bind(data.id,job.booking_id,claim),
        env.BOOKINGS_DB.prepare(`INSERT INTO notification_log(id,booking_id,class_id,event_type,channel,recipient,status,provider_id,sent_at)
          VALUES(?,?,?,'BOOKING_CONFIRMED','EMAIL',?,'SENT',?,CURRENT_TIMESTAMP)
          ON CONFLICT(booking_id,event_type,channel) DO UPDATE SET status='SENT',provider_id=excluded.provider_id,sent_at=excluded.sent_at,error_message=NULL`)
          .bind(crypto.randomUUID(),booking.id,booking.class_id,payload.to[0],data.id)
      ]);sent++;
    }catch(error){
      await env.BOOKINGS_DB.prepare(`UPDATE booking_confirmation_jobs SET status='RETRY',error_message=?,
        next_attempt_at=datetime('now',?),lease_until=NULL WHERE booking_id=? AND claim_id=?`)
        .bind(clean(error?.message||error,300),`+${Math.min(360,5*2**Math.min(current.attempts,6))} minutes`,job.booking_id,claim).run();failed++;
    }
  }
  return {sent,failed};
}
async function adminBookingConfirmationDeliveryTest(request,env){
  const check=requireAccessAdmin(request,env);if(check.response)return check.response;
  if(request.method!=='POST')return json({error:'Method not allowed.'},405);
  if(!request.headers.get('Origin')||!sameOriginWrite(request))return json({error:'This HQ request could not be verified.'},403);
  if(String(env.BOOKING_CONFIRMATION_TEST_ENABLED||'').toLowerCase()!=='true'){
    return json({error:'Booking confirmation delivery tests are disabled.',code:'DELIVERY_TEST_DISABLED'},403);
  }
  const allowlist=String(env.BOOKING_CONFIRMATION_TEST_ALLOWLIST||'').split(',').map(normalizedCustomerEmail).filter(emailOk);
  const body=await request.json().catch(()=>({})),recipient=normalizedCustomerEmail(body.recipient),bookingId=clean(body.booking_id||'',120);
  const operationId=clean(body.operation_id||'',120);
  if(!bookingId||!operationId||!recipient)return json({error:'Booking, operation ID and recipient are required.'},400);
  if(!allowlist.includes(recipient))return json({error:'That recipient is not approved for delivery testing.',code:'TEST_RECIPIENT_NOT_ALLOWED'},403);
  const existing=await env.BOOKINGS_DB.prepare(`SELECT * FROM booking_confirmation_delivery_tests WHERE operation_id=?`).bind(operationId).first();
  if(existing){
    if(existing.booking_id!==bookingId||existing.recipient!==recipient)return json({error:'That operation ID was used for a different delivery test.',code:'OPERATION_ID_CONFLICT'},409);
    return json({ok:existing.status==='SENT',idempotent:true,status:existing.status,operation_id:operationId});
  }
  const booking=await bookingWithClass(env,bookingId);if(!booking)return json({error:'Booking not found.'},404);
  await env.BOOKINGS_DB.prepare(`INSERT INTO booking_confirmation_delivery_tests(operation_id,booking_id,recipient,actor) VALUES(?,?,?,?)`)
    .bind(operationId,bookingId,recipient,check.state.email||'hq').run();
  const payload=bookingConfirmationPayload(env,{...booking,customer_email:recipient});
  payload.subject=`TEST — ${payload.subject}`;
  try{
    const response=await fetch('https://api.resend.com/emails',{method:'POST',headers:{
      Authorization:`Bearer ${String(env.RESEND_API_KEY||env.EMAIL_API_KEY||'').trim()}`,'Content-Type':'application/json',
      'Idempotency-Key':`booking-confirmation-test:${operationId}`},body:JSON.stringify(payload),signal:AbortSignal.timeout(15000)});
    const data=await response.json().catch(()=>({}));if(!response.ok||!data.id)throw new Error(`Test provider HTTP ${response.status}: ${clean(data.message||'No acceptance ID',200)}`);
    await env.BOOKINGS_DB.prepare(`UPDATE booking_confirmation_delivery_tests SET status='SENT',provider_id=?,sent_at=CURRENT_TIMESTAMP WHERE operation_id=? AND status='PENDING'`)
      .bind(data.id,operationId).run();
    return json({ok:true,idempotent:false,status:'SENT',operation_id:operationId});
  }catch(error){
    await env.BOOKINGS_DB.prepare(`UPDATE booking_confirmation_delivery_tests SET status='FAILED',error_message=? WHERE operation_id=? AND status='PENDING'`)
      .bind(clean(error?.message||error,300),operationId).run();
    return json({error:'The allowlisted delivery test failed.',code:'DELIVERY_TEST_FAILED'},502);
  }
}
async function safelyQueueBookingConfirmation(env,bookingId){
  try{
    await enqueueBookingConfirmation(env,bookingId);
    // Dispatch only this paid booking; the durable scheduled processor remains the fallback.
    await processBookingConfirmations(env,{bookingId});
  }catch(error){
    // Payment stays authoritative; the scheduled recovery scan repairs a failed enqueue.
    console.error('BOOKING_CONFIRMATION_ENQUEUE_FAILED',bookingId,clean(error?.message||error,200));
  }
}

async function deliverBookingNotification(env, booking, eventType) {
  const confirmation=['BOOKING_CONFIRMED','BOOKING_PAID'].includes(eventType);
  if(confirmation)await safelyQueueBookingConfirmation(env,booking.id);
  if (!env.BOOKINGS_DB || !booking?.id) return { email: 'skipped', sms: 'skipped' };
  const copy = notificationCopy(eventType, booking);
  const links = bookingActionLinks(booking);
  const bodyText = copy.text.replace(`Hi ${booking.customer_name}, `, '');
  const buttons = [];
  if (!['CLASS_CANCELLED','BOOKING_CANCELLED','REFUND_CONFIRMED'].includes(eventType)) {
    buttons.push({ label: 'Manage my booking', href: links.manage });
    buttons.push({ label: 'Add to Google Calendar', href: links.google, secondary: true });
    buttons.push({ label: 'Add to Apple / Outlook Calendar', href: links.calendar, secondary: true });
    if (links.directions) buttons.push({ label: 'Get directions', href: links.directions, secondary: true });
  } else {
    buttons.push({ label: 'View my bookings', href: links.manage });
  }
  const html = brandedEmailHtml({
    heading: copy.heading,
    greeting: `Hi ${booking.customer_name},`,
    paragraphs: [bodyText],
    detail: copy.detail,
    buttons
  });
  const channels = [
    { channel: 'EMAIL', recipient: clean(booking.customer_email, 160), send: () => sendTransactionalEmail(env, booking.customer_email, copy.subject, html, copy.text, 'bookings') },
    { channel: 'SMS', recipient: normaliseUkPhone(booking.customer_phone), send: () => sendTransactionalSms(env, booking.customer_phone, copy.text) }
  ];
  const results = confirmation?{email:'queued'}:{};
  for (const item of channels) {
    if(confirmation&&item.channel==='EMAIL')continue;
    if (!item.recipient) { results[item.channel.toLowerCase()] = 'skipped'; continue; }
    const existing = await env.BOOKINGS_DB.prepare(`SELECT status FROM notification_log WHERE booking_id=? AND event_type=? AND channel=?`).bind(booking.id,eventType,item.channel).first();
    if (existing?.status === 'SENT') { results[item.channel.toLowerCase()] = 'already_sent'; continue; }
    const logId = crypto.randomUUID();
    await env.BOOKINGS_DB.prepare(`INSERT OR IGNORE INTO notification_log(id,booking_id,class_id,event_type,channel,recipient,status) VALUES(?,?,?,?,?,?,'PENDING')`).bind(logId,booking.id,booking.class_id,eventType,item.channel,item.recipient).run();
    try {
      const response = await item.send();
      if (response?.skipped) {
        await env.BOOKINGS_DB.prepare(`UPDATE notification_log SET status='SKIPPED',error_message=? WHERE booking_id=? AND event_type=? AND channel=?`).bind(clean(response.reason,240),booking.id,eventType,item.channel).run();
        results[item.channel.toLowerCase()] = 'setup_required';
      } else {
        await env.BOOKINGS_DB.prepare(`UPDATE notification_log SET status='SENT',provider_id=?,sent_at=CURRENT_TIMESTAMP,error_message=NULL WHERE booking_id=? AND event_type=? AND channel=?`).bind(response?.id || null,booking.id,eventType,item.channel).run();
        results[item.channel.toLowerCase()] = 'sent';
      }
    } catch (error) {
      await env.BOOKINGS_DB.prepare(`UPDATE notification_log SET status='FAILED',error_message=? WHERE booking_id=? AND event_type=? AND channel=?`).bind(clean(error?.message || error,240),booking.id,eventType,item.channel).run();
      results[item.channel.toLowerCase()] = 'failed';
    }
  }
  if(eventType==='BOOKING_PAID') await sendAdminClassBookingAlert(env,booking,eventType).catch(()=>{});
  return results;
}

async function bookingWithClass(env, bookingId) {
  return env.BOOKINGS_DB.prepare(`SELECT b.*,c.title class_title,c.starts_at,c.venue,c.location,
    sd.selection_code sunday_selection_code,sd.adult_count sunday_adult_count,sd.child_10_17_count sunday_child_10_17_count,
    sd.child_5_9_count sunday_child_5_9_count,sd.under_5_count sunday_under_5_count,sd.total_people sunday_total_people,
    sd.calculated_amount_pence sunday_calculated_amount_pence
    FROM bookings b JOIN classes c ON c.id=b.class_id LEFT JOIN sunday_session_booking_details sd ON sd.booking_id=b.id WHERE b.id=?`).bind(bookingId).first();
}

async function reconcileClassSold(env, classId) {
  if (!classId) return 0;
  await env.BOOKINGS_DB.prepare(`
    UPDATE classes
    SET sold=COALESCE((
      SELECT SUM(b.quantity)
      FROM bookings b
      WHERE b.class_id=classes.id
        AND (b.status='PAID' OR (b.status='PENDING' AND b.payment_provider='MANUAL'))
    ),0),updated_at=CURRENT_TIMESTAMP
    WHERE id=?
  `).bind(classId).run();
  const row=await env.BOOKINGS_DB.prepare(`SELECT sold FROM classes WHERE id=?`).bind(classId).first();
  return Math.max(0,Number(row?.sold||0));
}


function normalisePromoCode(value){return clean(value,48).toUpperCase().replace(/[^A-Z0-9-]/g,'');}
function promoDiscountPence(promo, subtotal,unitPrice=0){
  const total=Math.max(0,Number(subtotal)||0), value=Math.max(0,Number(promo?.discount_value)||0);
  if(promo?.issued_reason==='COMPLIMENTARY_CLASS')return Math.min(total,Math.max(0,Number(unitPrice)||0));
  if(promo?.discount_type==='FREE') return total;
  if(promo?.discount_type==='PERCENT') return Math.min(total,Math.round(total*Math.min(100,value)/100));
  if(promo?.discount_type==='FIXED') return Math.min(total,value);
  return 0;
}
async function validatePromotion(env,{code,email,classId,subtotal,unitPrice=0,ticketProductCode='',classStartsAt='',anniversary=false,groupSource=null}){
  const normalized=normalisePromoCode(code); if(!normalized)return {valid:false,error:'Enter a promo code.'};
  await env.BOOKINGS_DB.prepare(`UPDATE promotion_codes SET active=1 WHERE code=? AND issued_reason='WELCOME' AND active=0 AND NOT EXISTS(SELECT 1 FROM promotion_redemptions WHERE promotion_code_id=promotion_codes.id) AND NOT EXISTS(SELECT 1 FROM bookings WHERE lower(customer_email)=lower(promotion_codes.customer_email) AND status='PAID') AND NOT EXISTS(SELECT 1 FROM bookings b JOIN booking_holds h ON h.id=b.hold_id WHERE b.promo_code=promotion_codes.code AND b.status='PENDING' AND h.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'))`).bind(normalized).run();
  const row=await env.BOOKINGS_DB.prepare(`SELECT pc.*,p.name promotion_name,p.discount_type,p.discount_value,p.starts_at,p.ends_at,p.max_uses promotion_max_uses,p.uses_per_customer,p.applicable_class_id,p.personal_only,p.active promotion_active,campaign.valid_from campaign_valid_from,campaign.valid_until campaign_valid_until FROM promotion_codes pc JOIN promotions p ON p.id=pc.promotion_id LEFT JOIN complimentary_admission_campaigns campaign ON campaign.promotion_id=p.id WHERE pc.code=?`).bind(normalized).first();
  if(!row||!row.promotion_active)return {valid:false,error:'This promo code is not valid.'};
  if(anniversary&&row.issued_reason==='WELCOME')return {valid:false,error:'Welcome discounts are for regular class bookings only.'};
  const now=Date.now(); if(row.starts_at&&new Date(row.starts_at).getTime()>now)return {valid:false,error:'This promo code is not active yet.'};
  if((row.ends_at&&new Date(row.ends_at).getTime()<now)||(row.expires_at&&new Date(row.expires_at).getTime()<now))return {valid:false,error:'This promo code has expired.'};
  if(row.applicable_class_id&&row.applicable_class_id!==classId)return {valid:false,error:'This promo code does not apply to this class.'};
  if(row.customer_email&&String(row.customer_email).toLowerCase()!==String(email||'').toLowerCase()&&!(groupSource&&row.issued_reason==='COMPLIMENTARY_CLASS'&&await env.BOOKINGS_DB.prepare(`SELECT 1 FROM complimentary_admission_entitlements e JOIN bookings b ON b.id=e.source_booking_id JOIN booking_attendees a ON a.id=e.source_attendee_id AND a.booking_id=b.id WHERE e.promotion_code_id=? AND b.id=? AND b.quantity>1 AND b.status='PAID' AND lower(trim(b.customer_email))=? AND COALESCE(b.refund_status,'')<>'REFUNDED' AND COALESCE(a.attendance_status,'EXPECTED')<>'CANCELLED'`).bind(row.id,groupSource,email).first()))return {valid:false,error:'This personal promo code belongs to another customer.'};
  if(row.issued_reason==='COMPLIMENTARY_CLASS'){
    const classDate=classStartsAt&&londonCalendarDate(classStartsAt);
    const isFriday=classDate&&new Date(`${classDate}T12:00:00Z`).getUTCDay()===5;
    if(ticketProductCode!=='CLASS_SOCIAL'||anniversary||isChristmasHoedown({id:classId})||!isFriday||!row.campaign_valid_from||!row.campaign_valid_until||classDate<'2027-01-01'||classDate>'2027-12-31'||classDate<row.campaign_valid_from||classDate>row.campaign_valid_until)return {valid:false,error:'This complimentary admission is valid for one regular Friday Class + Social ticket during 2027.'};
  }
  if(row.issued_reason==='WELCOME'){
    const priorPaid=await env.BOOKINGS_DB.prepare(`SELECT id FROM bookings WHERE lower(customer_email)=lower(?) AND status='PAID' LIMIT 1`).bind(email||'').first();
    if(priorPaid)return {valid:false,error:'This welcome discount is only valid on your first booking.'};
  }
  if(!row.active)return {valid:false,error:'This promo code is not valid.'};
  const codeUses=await env.BOOKINGS_DB.prepare(`SELECT COUNT(*) n FROM promotion_redemptions WHERE promotion_code_id=?`).bind(row.id).first();
  if(Number(codeUses?.n||0)>=Number(row.max_uses||1))return {valid:false,error:'This promo code has already been used.'};
  const customerUses=await env.BOOKINGS_DB.prepare(`SELECT COUNT(*) n FROM promotion_redemptions WHERE promotion_code_id=? AND lower(customer_email)=lower(?)`).bind(row.id,email||'').first();
  if(Number(customerUses?.n||0)>=Number(row.uses_per_customer||1))return {valid:false,error:'You have already used this promo code.'};
  const discount=promoDiscountPence(row,subtotal,unitPrice); if(discount<=0)return {valid:false,error:'This promo code does not reduce this booking.'};
  return {valid:true,code:normalized,promotion_code_id:row.id,promotion_name:row.promotion_name,discount_pence:discount,total_pence:Math.max(0,subtotal-discount),discount_type:row.discount_type,discount_value:row.discount_value,issued_reason:row.issued_reason||null};
}
async function claimSingleUsePromotion(env,promotion){
  if(!['WELCOME','COMPLIMENTARY_CLASS'].includes(promotion?.issued_reason))return true;
  const claimed=await env.BOOKINGS_DB.prepare(`UPDATE promotion_codes SET active=0 WHERE id=? AND issued_reason=? AND active=1 AND (issued_reason<>'WELCOME' OR NOT EXISTS(SELECT 1 FROM bookings WHERE lower(customer_email)=lower(promotion_codes.customer_email) AND status='PAID')) AND NOT EXISTS(SELECT 1 FROM promotion_redemptions WHERE promotion_code_id=promotion_codes.id)`).bind(promotion.promotion_code_id,promotion.issued_reason).run();
  return Number(claimed?.meta?.changes||0)===1;
}
async function releaseSingleUsePromotion(env,promotionCodeId){
  if(!promotionCodeId)return;
  await env.BOOKINGS_DB.prepare(`UPDATE promotion_codes SET active=1 WHERE id=? AND issued_reason IN ('WELCOME','COMPLIMENTARY_CLASS') AND active=0 AND NOT EXISTS(SELECT 1 FROM promotion_redemptions WHERE promotion_code_id=promotion_codes.id) AND NOT EXISTS(SELECT 1 FROM bookings b JOIN booking_holds h ON h.id=b.hold_id WHERE b.promo_code=promotion_codes.code AND b.status='PENDING' AND h.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) AND (issued_reason='COMPLIMENTARY_CLASS' OR NOT EXISTS(SELECT 1 FROM bookings WHERE lower(customer_email)=lower(promotion_codes.customer_email) AND status='PAID'))`).bind(promotionCodeId).run();
}
async function issuePersonalPromotion(env,{email,name,type='BIRTHDAY',percent=20,days=30}){
  const normalizedEmail=String(email||'').toLowerCase(); if(!emailOk(normalizedEmail))return null;
  const year=new Date().getFullYear(), prefix=type==='LOYALTY'?'FREE':'HBD';
  const existing=await env.BOOKINGS_DB.prepare(`SELECT pc.* FROM promotion_codes pc JOIN promotions p ON p.id=pc.promotion_id WHERE lower(pc.customer_email)=lower(?) AND pc.issued_reason=? AND strftime('%Y',pc.issued_at)=? ORDER BY pc.issued_at DESC LIMIT 1`).bind(normalizedEmail,type,String(year)).first();
  if(existing)return existing;
  const promotionId=type==='LOYALTY'?'auto-loyalty-free':'auto-birthday-20';
  await env.BOOKINGS_DB.prepare(`INSERT OR IGNORE INTO promotions(id,name,code_prefix,discount_type,discount_value,uses_per_customer,personal_only,active) VALUES(?,?,?,?,?,1,1,1)`).bind(promotionId,type==='LOYALTY'?'Loyalty free class':'Birthday 20% off',prefix,type==='LOYALTY'?'FREE':'PERCENT',type==='LOYALTY'?100:percent).run();
  const safeName=String(name||'DANCER').split(/\s+/)[0].replace(/[^A-Z0-9]/gi,'').toUpperCase().slice(0,8)||'DANCER';
  const code=`${prefix}-${safeName}-${crypto.randomUUID().slice(0,4).toUpperCase()}`;
  const expires=new Date(Date.now()+days*86400000).toISOString();
  const id=crypto.randomUUID();
  await env.BOOKINGS_DB.prepare(`INSERT INTO promotion_codes(id,promotion_id,code,customer_email,issued_reason,expires_at,max_uses,active) VALUES(?,?,?,?,?,?,1,1)`).bind(id,promotionId,code,normalizedEmail,type,expires).run();
  return {id,code,expires_at:expires};
}
async function issueWelcomePromotion(env,email){
  const normalizedEmail=String(email||'').trim().toLowerCase();
  if(!emailOk(normalizedEmail))return null;
  const existingPaidBooking=await env.BOOKINGS_DB.prepare(`SELECT id FROM bookings WHERE lower(customer_email)=lower(?) AND status='PAID' LIMIT 1`).bind(normalizedEmail).first();
  if(existingPaidBooking)return null;
  const digest=new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(`WELCOME:${normalizedEmail}`)));
  const fingerprint=[...digest].map(byte=>byte.toString(16).padStart(2,'0')).join('');
  const id=`welcome-${fingerprint.slice(0,24)}`;
  const code=`WELCOME-${fingerprint.slice(0,8).toUpperCase()}`;
  await env.BOOKINGS_DB.prepare(`INSERT OR IGNORE INTO promotions(id,name,code_prefix,discount_type,discount_value,uses_per_customer,personal_only,active) VALUES('auto-welcome-10','Mailing-list welcome 10%','WELCOME','PERCENT',10,1,1,1)`).run();
  await env.BOOKINGS_DB.prepare(`INSERT OR IGNORE INTO promotion_codes(id,promotion_id,code,customer_email,issued_reason,max_uses,active) VALUES(?,'auto-welcome-10',?,?, 'WELCOME',1,1)`).bind(id,code,normalizedEmail).run();
  return env.BOOKINGS_DB.prepare(`SELECT id,code,expires_at FROM promotion_codes WHERE id=? AND lower(customer_email)=lower(?) AND issued_reason='WELCOME'`).bind(id,normalizedEmail).first();
}
async function validateCheckoutPromotions(env,body,context,quantity){
  if(!Array.isArray(body.promo_codes))return validatePromotion(env,context);
  const codes=body.promo_codes.map(normalisePromoCode);
  if(!codes.length||codes.length>quantity||codes.length>4||codes.some(code=>!code)||new Set(codes).size!==codes.length||normalisePromoCode(body.promo_code||body.code||'')&&!codes.includes(normalisePromoCode(body.promo_code||body.code)))
    return {valid:false,error:'Enter one distinct complimentary code per ticket. Other promotions cannot be combined.'};
  const groups=await Promise.all(codes.map(code=>env.BOOKINGS_DB.prepare(`SELECT e.source_booking_id FROM complimentary_admission_entitlements e JOIN promotion_codes pc ON pc.id=e.promotion_code_id WHERE pc.code=?`).bind(code).first()));
  const source=groups[0]?.source_booking_id;
  const groupSource=codes.length>1&&source&&groups.every(row=>row?.source_booking_id===source)?source:null;
  const discounts=[];
  for(const code of codes){
    const result=await validatePromotion(env,{...context,code,groupSource});
    if(!result.valid)return result;
    if(result.issued_reason!=='COMPLIMENTARY_CLASS')return {valid:false,error:'Only complimentary admissions can be combined.'};
    const entitlement=await env.BOOKINGS_DB.prepare(`SELECT id FROM complimentary_admission_entitlements WHERE promotion_code_id=? AND status IN ('ISSUED','EMAILED') AND (lower(recipient_email)=? OR source_booking_id=?)`).bind(result.promotion_code_id,context.email,groupSource).first();
    if(!entitlement)return {valid:false,error:'A complimentary entitlement is unavailable.'};
    discounts.push({code,entitlement_id:entitlement.id,discount_pence:result.discount_pence});
  }
  const discount_pence=discounts.reduce((total,row)=>total+row.discount_pence,0);
  return {valid:true,promotion_name:'Complimentary Class Admission',discount_pence,total_pence:context.subtotal-discount_pence,discounts,groupSource};
}
async function publicPromoValidate(request,env){
  await ensureBookingSchema(env); const body=await request.json().catch(()=>null); if(!body)return json({error:'The promo code request could not be read.'},400);
  const classRow=await env.BOOKINGS_DB.prepare(`SELECT * FROM classes WHERE id=?`).bind(clean(body.classId,120)).first(); if(!classRow)return json({error:'Choose a class first.'},404);
  if(isChristmasHoedown(classRow))return json({error:'Christmas Hoedown admission is £8; promotion codes are not enabled for this event.'},409);
  if(classRow.special_booking_format==='SUNDAY_SESSIONS')return json({error:'Promotion codes cannot be used with Sunday Sessions tickets.'},400);
  const anniversary=await anniversaryInventory(env).catch(()=>null),classId=clean(body.classId,120);
  const anniversaryClass=anniversary?.event?.class_id===classId;
  const resolved=await resolveTicketProduct(env,classRow,body,{anniversary:anniversaryClass,anniversaryRelease:anniversary?.current_release||null});
  if(resolved.error)return json({error:resolved.error},resolved.status);
  const unitPrice=anniversaryClass&&anniversary.current_release?Number(anniversary.current_release.price_pence):Number(resolved.product.price_pence);
  const quantity=Math.max(1,Math.min(4,Number(body.quantity)||1)); const subtotal=unitPrice*quantity;
  const result=await validateCheckoutPromotions(env,body,{code:body.code,email:clean(body.email,160).toLowerCase(),classId,subtotal,unitPrice,ticketProductCode:resolved.product.code,classStartsAt:classRow.starts_at,anniversary:anniversaryClass},quantity);
  return result.valid?json({ok:true,...result,subtotal_pence:subtotal}):json({error:result.error},400);
}

async function sendRegularWaitlistConfirmation(env,{id,name,email,classRow,quantity,secureToken}){
  const manageUrl=`https://bootscootinlinedancing.co.uk/booking-confirmation.html?token=${encodeURIComponent(secureToken)}`;
  const when=londonDateParts(classRow.starts_at);
  const paragraphs=[`Your request for ${quantity} place${quantity===1?'':'s'} at ${classRow.title} is safely on the waiting list.`,`Class: ${classRow.title} · ${when.date} at ${when.time} · ${classRow.venue}.`,`Joining the waiting list does not guarantee admission. We’ll contact you if enough places become available. Waiting-list consent is separate from marketing consent.`];
  const html=brandedEmailHtml({heading:'You’re on the waiting list',greeting:`Hi ${name},`,paragraphs,buttons:[{label:'MANAGE MY REQUEST',href:manageUrl}]});
  const text=`You’re on the waiting list\n\nHi ${name},\n\n${paragraphs.join('\n\n')}\n\nManage your request: ${manageUrl}`;
  await sendTransactionalEmail(env,email,`You’re on the waiting list — ${classRow.title}`,html,text,'bookings',{idempotencyKey:`regular-waitlist-${id}`});
}

async function createClassReservation(request, env, regularOffer=null) {
  if (!env.BOOKINGS_DB) return json({ error: 'Booking database is not connected.' }, 503);
  await ensureBookingSchema(env);

  const body = await request.json().catch(() => null);
  if (!body) return json({ error: 'The booking request could not be read.' }, 400);

  const name = clean(body.name, 100);
  const email = clean(body.email, 160).toLowerCase();
  const phone = clean(body.phone, 30);
  const classId = clean(body.classId, 120);
  let quantity = Number(body.quantity);
  const requestedWaitlist = clean(body.bookingMode, 20) === 'waitlist';
  const acceptsFewer = body.accepts_fewer===true||body.accepts_fewer==='on';
  const requestedPromoCode = normalisePromoCode(body.promo_code || '');
  const hasPromo=requestedPromoCode||Array.isArray(body.promo_codes);

  if (!name || !emailOk(email) || !classId) {
    return json({ error: 'Please enter your full name, a valid email address and choose a class.' }, 400);
  }
  if (!/\S+\s+\S+/.test(name)) {
    return json({ error: 'Please enter your first name and surname so your booking can be identified correctly.' }, 400);
  }
  if (!body.terms_accepted) {
    return json({ error: 'Please accept the booking and cancellation terms.' }, 400);
  }
  let guestInputs;
  try{guestInputs=validatedBookingGuests(body.guests,quantity);}
  catch(error){return json({error:error?.message||'Guest ticket details are invalid.'},400);}

  const classRow = await env.BOOKINGS_DB.prepare(
    `SELECT * FROM classes WHERE id=? AND status='open' AND starts_at>?`
  ).bind(classId, new Date().toISOString()).first();

  if (!classRow) return json({ error: 'This class is no longer open for booking.' }, 404);

  if(isChristmasHoedown(classRow)&&hasPromo)return json({error:'Christmas Hoedown admission is £8; promotion codes are not enabled for this event.'},409);
  const sundaySession=classRow.special_booking_format==='SUNDAY_SESSIONS';
  let sundayDetails=null;
  if(sundaySession){
    try{sundayDetails=sundaySessionSelection(body.sunday_session);}
    catch(error){return json({error:error.message||'Choose a valid Sunday Sessions ticket.'},400);}
    quantity=sundayDetails.total_people;
    if(Number(body.quantity)!==quantity)return json({error:'The attendee total must match the booking quantity.'},400);
  }else if(!Number.isInteger(quantity)||quantity<1||quantity>4)return json({error:'Choose between 1 and 4 places.'},400);

  const anniversary = await anniversaryInventory(env).catch(()=>null);
  const anniversaryClass = anniversary?.event?.class_id===classId;
  const anniversaryRelease = anniversaryClass ? anniversary.current_release : null;
  const anniversaryWaitlistRelease=anniversaryClass&&requestedWaitlist&&!anniversaryRelease
    ?[...(anniversary?.releases||[])].reverse().find(release=>Number(release.active)!==0)||null:null;
  if(anniversaryClass&&!anniversaryRelease&&!requestedWaitlist)return json({error:'Anniversary tickets are currently sold out.'},409);
  const resolved=sundaySession
    ?{product:{...ticketDefinition('CLASS_SOCIAL'),code:'CLASS_SOCIAL',label:`Sunday Sessions — ${sundayDetails.selection_code.replaceAll('_',' ')}`,sumup_description:`Sunday Sessions — ${sundayDetails.selection_code.replaceAll('_',' ')}`,price_pence:sundayDetails.calculated_amount_pence,starts_at:classRow.starts_at,ends_at:classRow.ends_at,class_pass_eligible:false}}
    :await resolveTicketProduct(env,classRow,body,{anniversary:anniversaryClass,anniversaryRelease:anniversaryRelease||anniversaryWaitlistRelease});
  if(resolved.error)return json({error:resolved.error},resolved.status);
  const product=resolved.product,ticketType=product.code;

  const occupancy = await env.BOOKINGS_DB.prepare(`
    SELECT
      COALESCE((
        SELECT SUM(b.quantity) FROM bookings b
        WHERE b.class_id=?
          AND (b.status='PAID' OR (b.status='PENDING' AND b.payment_provider='MANUAL'))
      ),0) booked,
      COALESCE((
        SELECT SUM(h.quantity) FROM booking_holds h
        WHERE h.class_id=? AND h.expires_at>?
      ),0) held,
      COALESCE((SELECT SUM(g.places) FROM class_guest_list g WHERE g.class_id=? AND g.status='ACTIVE'),0) guests
  `).bind(classId,classId,new Date().toISOString(),classId).first();

  const spaces = anniversaryRelease ? Number(anniversaryRelease.remaining) : Math.max(
    0,
    Number(classRow.capacity || 0) - Number(occupancy?.booked || 0) - Number(occupancy?.held || 0) - Number(occupancy?.guests || 0)
  );

  const id = crypto.randomUUID();
  const secureToken = crypto.randomUUID() + crypto.randomUUID().replaceAll('-', '');
  const customerToken = crypto.randomUUID() + crypto.randomUUID().replaceAll('-', '');
  const reference = `BS-${new Date().toISOString().slice(2,10).replaceAll('-','')}-${crypto.randomUUID().slice(0,6).toUpperCase()}`;

  if (!regularOffer&&(requestedWaitlist || spaces < quantity)) {
    const existingWait=await env.BOOKINGS_DB.prepare(`SELECT id FROM waiting_list WHERE class_id=? AND lower(customer_email)=lower(?) AND COALESCE(ticket_product_code,'')=COALESCE(?, '') AND status IN ('WAITING','OFFERED') LIMIT 1`).bind(classId,email,ticketType).first();if(existingWait)return json({error:'You already have an active waiting-list request for this class and ticket.'},409);
    const waitInsert=env.BOOKINGS_DB.prepare(
      `INSERT INTO waiting_list(id,class_id,customer_name,customer_email,quantity,status,secure_token,ticket_type,ticket_price_pence,ticket_entry_time,ticket_product_code,ticket_product_label,ticket_starts_at,ticket_ends_at,ticket_entry_at,accepts_fewer)
       VALUES(?,?,?,?,?,'WAITING',?,?,?,?,?,?,?,?,?,?)`
    ).bind(id,classId,name,email,quantity,secureToken,['CLASS_SOCIAL','SOCIAL_ONLY'].includes(ticketType)?ticketType:null,Number(product.price_pence),ticketType==='SOCIAL_ONLY'?(product.entry_at||classRow.social_only_entry_time):null,ticketType,product.label,product.starts_at||null,product.ends_at||null,product.entry_at||null,acceptsFewer?1:0);
    const waitStatements=[waitInsert];if(sundayDetails)waitStatements.push(sundaySessionWaitingInsert(env,id,classId,sundayDetails));try{await env.BOOKINGS_DB.batch(waitStatements);}catch(error){if(/UNIQUE/i.test(String(error?.message||error)))return json({error:'You already have an active waiting-list request for this class and ticket.'},409);throw error;}
    await sendRegularWaitlistConfirmation(env,{id,name,email,classRow,quantity,secureToken}).catch(error=>console.error('WAITLIST_CONFIRMATION_FAILED',id,error?.message||error));

    return json({
      ok: true,
      waitlisted: true,
      reference,
      status: 'WAITLISTED',
      secure_token: secureToken,
      customer_token: customerToken,
      message: 'You have been added to the waiting list. No payment has been taken.'
    }, 201);
  }

  let customer;
  try{
    customer=await resolveCustomerIdentity(env,{email,name,phone,marketingConsent:Boolean(body.marketing_consent),source:'BOOKING'});
  }catch(error){
    if(['CUSTOMER_IDENTITY_AMBIGUOUS','CUSTOMER_IDENTITY_CONFLICT'].includes(error?.code||error?.message)){
      return json({error:'This email matches conflicting customer records. Please contact Boot Scootin’ before booking so we can resolve it safely.'},409);
    }
    throw error;
  }
  let attendeeRows=[];
  try{
    if(await attendeeSchemaAvailable(env))attendeeRows=await bookingAttendeeRows(env,{bookingId:id,classId,quantity,lead:{name,email,customerId:customer.id},guests:guestInputs});
    if(sundayDetails&&await attendeeSchemaAvailable(env))attendeeRows=completeSundayAttendeeRows(attendeeRows,{bookingId:id,classId,details:sundayDetails});
    else if(attendeeRows.length&&!anniversaryClass&&!isChristmasHoedown(classRow)){
      const allocated=new Set(attendeeRows.map(row=>row.place_number));
      for(let place=2;place<=quantity;place++)if(!allocated.has(place))attendeeRows.push({id:crypto.randomUUID(),booking_id:id,class_id:classId,place_number:place,role:'GUEST',snapshot_name:`Guest ${place-1}`,snapshot_email:null,normalized_email:null,customer_id:null});
    }
  }catch(error){
    return json({error:error?.message||'Guest ticket details are invalid.'},400);
  }

  const unitPrice = anniversaryRelease ? Number(anniversaryRelease.price_pence) : Number(product.price_pence);
  const originalAmount = sundaySession?sundayDetails.calculated_amount_pence:unitPrice * quantity;
  let promotion = null;
  if(sundaySession&&hasPromo)return json({error:'Promotion codes cannot be used with Sunday Sessions tickets.'},400);
  if(hasPromo){
    promotion = await validateCheckoutPromotions(env,body,{code:requestedPromoCode,email,classId,subtotal:originalAmount,unitPrice,ticketProductCode:ticketType,classStartsAt:classRow.starts_at,anniversary:anniversaryClass},quantity);
    if(!promotion.valid)return json({error:promotion.error},400);
  }
  const discountPence = promotion?.discount_pence || 0;
  const amount = Math.max(0,originalAmount-discountPence);
  const paymentReady = sumUpConfigured(env);
  if(promotion?.discounts&&amount>0&&!paymentReady)return json({error:'Online payment is unavailable. No codes were reserved.'},503);
  const holdId = regularOffer?.hold_id||crypto.randomUUID();
  const holdExpiry = new Date(Date.now() + 15 * 60 * 1000).toISOString();

  const holdResult=regularOffer?{meta:{changes:1}}:anniversaryRelease
    ?await env.BOOKINGS_DB.prepare(`
      INSERT INTO booking_holds(id,class_id,quantity,expires_at,anniversary_release_id)
      SELECT ?,c.id,?,?,r.id FROM classes c JOIN anniversary_events e ON e.class_id=c.id JOIN anniversary_ticket_releases r ON r.event_id=e.id
      WHERE c.id=? AND r.id=? AND c.status='open' AND c.starts_at>? AND ?>0
        AND ?<=e.total_capacity
          -COALESCE((SELECT SUM(b.quantity) FROM bookings b WHERE b.class_id=c.id AND (b.status='PAID' OR (b.status='PENDING' AND b.payment_provider='MANUAL'))),0)
          -COALESCE((SELECT SUM(h.quantity) FROM booking_holds h WHERE h.class_id=c.id AND h.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now') AND NOT EXISTS(SELECT 1 FROM bookings hb WHERE hb.hold_id=h.id AND (hb.status!='PENDING' OR hb.payment_provider!='SUMUP'))),0)
          -COALESCE((SELECT SUM(a.places) FROM anniversary_ticket_adjustments a WHERE a.event_id=e.id AND a.status='ACTIVE'),0)
          -COALESCE((SELECT SUM(g.places) FROM anniversary_guest_list g WHERE g.event_id=e.id AND g.status='ACTIVE'),0)
        AND (r.allocation IS NULL OR ?<=r.allocation
          -COALESCE((SELECT SUM(b.quantity) FROM bookings b WHERE b.anniversary_release_id=r.id AND (b.status='PAID' OR (b.status='PENDING' AND b.payment_provider='MANUAL'))),0)
          -COALESCE((SELECT SUM(h.quantity) FROM booking_holds h WHERE h.anniversary_release_id=r.id AND h.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now') AND NOT EXISTS(SELECT 1 FROM bookings hb WHERE hb.hold_id=h.id AND (hb.status!='PENDING' OR hb.payment_provider!='SUMUP'))),0)
          -COALESCE((SELECT SUM(a.places) FROM anniversary_ticket_adjustments a WHERE a.release_id=r.id AND a.status='ACTIVE'),0))
    `).bind(holdId,quantity,holdExpiry,classId,anniversaryRelease.id,new Date().toISOString(),quantity,quantity,quantity).run()
    :await env.BOOKINGS_DB.prepare(`
      INSERT INTO booking_holds(id,class_id,quantity,expires_at,ticket_type,ticket_price_pence,ticket_entry_time,ticket_product_code,ticket_product_label,ticket_starts_at,ticket_ends_at,ticket_entry_at)
      SELECT ?,?,?,?,?,?,?,?,?,?,?,?
      FROM classes c
      WHERE c.id=? AND c.status='open' AND c.starts_at>?
        AND ?<=c.capacity
        - COALESCE((SELECT SUM(b.quantity) FROM bookings b WHERE b.class_id=c.id AND (b.status='PAID' OR (b.status='PENDING' AND b.payment_provider='MANUAL'))),0)
        - COALESCE((SELECT SUM(h.quantity) FROM booking_holds h WHERE h.class_id=c.id AND h.expires_at>?),0)
        - COALESCE((SELECT SUM(g.places) FROM class_guest_list g WHERE g.class_id=c.id AND g.status='ACTIVE'),0)
    `).bind(holdId,classId,quantity,holdExpiry,['CLASS_SOCIAL','SOCIAL_ONLY'].includes(ticketType)?ticketType:null,unitPrice,ticketType==='SOCIAL_ONLY'?(product.entry_at||classRow.social_only_entry_time):null,ticketType,product.label,product.starts_at||null,product.ends_at||null,product.entry_at||null,classId,new Date().toISOString(),quantity,new Date().toISOString()).run();

  if(Number(holdResult?.meta?.changes||0)===0){
    const existingWait=await env.BOOKINGS_DB.prepare(`SELECT id FROM waiting_list WHERE class_id=? AND lower(customer_email)=lower(?) AND COALESCE(ticket_product_code,'')=COALESCE(?, '') AND status IN ('WAITING','OFFERED') LIMIT 1`).bind(classId,email,ticketType).first();if(existingWait)return json({error:'You already have an active waiting-list request for this class and ticket.'},409);
    const waitInsert=env.BOOKINGS_DB.prepare(
      `INSERT INTO waiting_list(id,class_id,customer_name,customer_email,quantity,status,secure_token,ticket_type,ticket_price_pence,ticket_entry_time,ticket_product_code,ticket_product_label,ticket_starts_at,ticket_ends_at,ticket_entry_at,accepts_fewer)
       VALUES(?,?,?,?,?,'WAITING',?,?,?,?,?,?,?,?,?,?)`
    ).bind(id,classId,name,email,quantity,secureToken,['CLASS_SOCIAL','SOCIAL_ONLY'].includes(ticketType)?ticketType:null,unitPrice,ticketType==='SOCIAL_ONLY'?(product.entry_at||classRow.social_only_entry_time):null,ticketType,product.label,product.starts_at||null,product.ends_at||null,product.entry_at||null,acceptsFewer?1:0);
    const waitStatements=[waitInsert];if(sundayDetails)waitStatements.push(sundaySessionWaitingInsert(env,id,classId,sundayDetails));try{await env.BOOKINGS_DB.batch(waitStatements);}catch(error){if(/UNIQUE/i.test(String(error?.message||error)))return json({error:'You already have an active waiting-list request for this class and ticket.'},409);throw error;}
    await sendRegularWaitlistConfirmation(env,{id,name,email,classRow,quantity,secureToken}).catch(error=>console.error('WAITLIST_CONFIRMATION_FAILED',id,error?.message||error));
    return json({
      ok:true,waitlisted:true,reference,status:'WAITLISTED',secure_token:secureToken,customer_token:customerToken,
      message:'You have been added to the waiting list. No payment has been taken.'
    },201);
  }

  const welcomePromotionRequiresClaim=['WELCOME','COMPLIMENTARY_CLASS'].includes(promotion?.issued_reason);
  let welcomePromotionClaimed=false;

  // Try the upgraded schema first. If the customer_token column has not yet
  // propagated, use the compatible schema and continue safely.
  try {
    await env.BOOKINGS_DB.prepare(
        `INSERT INTO bookings(
        id,reference,class_id,hold_id,customer_id,customer_name,customer_email,customer_phone,
        quantity,amount_pence,original_amount_pence,discount_pence,promo_code,status,payment_provider,secure_token,customer_token,
        terms_accepted_at,marketing_consent,retention_delete_after,anniversary_release_id,ticket_type,ticket_entry_time,
        ticket_product_code,ticket_product_label,ticket_unit_price_pence,ticket_starts_at,ticket_ends_at,ticket_entry_at
      ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?, 'PENDING',?,?,?,CURRENT_TIMESTAMP,?,datetime('now','+24 months'),?,?,?,?,?,?,?,?,?)`
    ).bind(
      id, reference, classId, holdId, customer.id, name, email, phone, quantity, amount, originalAmount, discountPence, promotion?.code || null,
      paymentReady ? 'SUMUP' : 'MANUAL', secureToken, customerToken,
      Number(Boolean(body.marketing_consent)),anniversaryRelease?.id||null,['CLASS_SOCIAL','SOCIAL_ONLY'].includes(ticketType)?ticketType:null,ticketType==='SOCIAL_ONLY'?(product.entry_at||classRow.social_only_entry_time):null,
      ticketType,product.label,unitPrice,product.starts_at||null,product.ends_at||null,product.entry_at||null
    ).run();
  } catch (error) {
    if(regularOffer)return json({error:'That reservation is no longer available.'},409);
    if(anniversaryRelease){
      console.error('ANNIVERSARY_BOOKING_ERROR',{context:'class-reservation',stage:'booking-insert',
        code:clean(error?.code||error?.name||'ERROR',80),message:clean(error?.message||'Unexpected error',240),
        class_id:classId,event_id:anniversary?.event?.id||null,release_id:anniversaryRelease.id});
      await env.BOOKINGS_DB.prepare(`DELETE FROM booking_holds WHERE id=? AND NOT EXISTS(SELECT 1 FROM bookings WHERE hold_id=?)`).bind(holdId,holdId).run().catch(()=>{});
      return json({error:'Your booking could not be completed. No payment has been taken. Please try again or contact Boot Scootin’.',code:'ANNIVERSARY_BOOKING_FAILED'},500);
    }
    try{
      await env.BOOKINGS_DB.prepare(
      `INSERT INTO bookings(
        id,reference,class_id,hold_id,customer_id,customer_name,customer_email,customer_phone,
        quantity,amount_pence,original_amount_pence,discount_pence,promo_code,status,payment_provider,secure_token,
        terms_accepted_at,marketing_consent,retention_delete_after,ticket_type,ticket_entry_time,
        ticket_product_code,ticket_product_label,ticket_unit_price_pence,ticket_starts_at,ticket_ends_at,ticket_entry_at
      ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?, 'PENDING',?,?,CURRENT_TIMESTAMP,?,datetime('now','+24 months'),?,?,?,?,?,?,?,?)`
      ).bind(
        id, reference, classId, holdId, customer.id, name, email, phone, quantity, amount, originalAmount, discountPence, promotion?.code || null,
        paymentReady ? 'SUMUP' : 'MANUAL', secureToken,
        Number(Boolean(body.marketing_consent)),['CLASS_SOCIAL','SOCIAL_ONLY'].includes(ticketType)?ticketType:null,ticketType==='SOCIAL_ONLY'?(product.entry_at||classRow.social_only_entry_time):null,
        ticketType,product.label,unitPrice,product.starts_at||null,product.ends_at||null,product.entry_at||null
      ).run();
    }catch(fallbackError){
      await env.BOOKINGS_DB.prepare(`UPDATE booking_holds SET expires_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?`).bind(holdId).run().catch(()=>{});
      throw fallbackError;
    }
  }

  if(welcomePromotionRequiresClaim){
    welcomePromotionClaimed=await claimSingleUsePromotion(env,promotion);
    if(!welcomePromotionClaimed){
      await env.BOOKINGS_DB.batch([
        env.BOOKINGS_DB.prepare(`DELETE FROM bookings WHERE id=?`).bind(id),
        env.BOOKINGS_DB.prepare(`UPDATE booking_holds SET expires_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?`).bind(holdId)
      ]).catch(()=>{});
      return json({error:'This welcome discount is already in use or has been redeemed. Please retry after any unfinished payment has expired.'},409);
    }
  }

  try{
    const setupStatements=attendeeRows.map(row=>bookingAttendeeInsert(env,row));
    for(const discount of promotion?.discounts||[])setupStatements.push(env.BOOKINGS_DB.prepare(`INSERT INTO complimentary_checkout_claims(booking_id,entitlement_id,discount_pence,group_source_booking_id) VALUES(?,?,?,?)`).bind(id,discount.entitlement_id,discount.discount_pence,promotion.groupSource));
    if(sundayDetails)setupStatements.push(sundaySessionDetailInsert(env,id,classId,sundayDetails));
    if(setupStatements.length)await env.BOOKINGS_DB.batch(setupStatements);
  }catch(error){
    if(regularOffer){await env.BOOKINGS_DB.batch([env.BOOKINGS_DB.prepare(`UPDATE bookings SET status='FAILED' WHERE id=? AND status='PENDING'`).bind(id),env.BOOKINGS_DB.prepare(`UPDATE booking_holds SET expires_at=CURRENT_TIMESTAMP WHERE id=?`).bind(holdId)]);return json({error:'Unable to set up your tickets.'},500);}
    await env.BOOKINGS_DB.batch([
      env.BOOKINGS_DB.prepare(`DELETE FROM bookings WHERE id=?`).bind(id),
      env.BOOKINGS_DB.prepare(`UPDATE booking_holds SET expires_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?`).bind(holdId)
    ]).catch(()=>{});
    if(welcomePromotionClaimed)await releaseSingleUsePromotion(env,promotion.promotion_code_id);
    return json({error:'Your booking could not be completed. No payment has been taken. Please try again.',code:'ATTENDEE_SETUP_FAILED'},500);
  }

  if(Number(Boolean(body.marketing_consent))){
    try{await sendMailingWelcome(env,email,name);}catch(error){console.error('WELCOME_EMAIL_FAILED',error?.message||error);}
  }

  await env.BOOKINGS_DB.prepare(
    `INSERT INTO audit_log(actor,action,target_type,target_id,metadata_json)
     VALUES(?,?,?,?,?)`
  ).bind(
    email, 'BOOKING_CREATED', 'booking', id,
    JSON.stringify({ reference, quantity, ticket_type:ticketType, terms: true, paymentReady, promo_code:promotion?.code||null, discount_pence:discountPence })
  ).run();

  if(amount===0){
    await env.BOOKINGS_DB.batch([
      env.BOOKINGS_DB.prepare(`UPDATE bookings SET status='PAID',paid_at=COALESCE(paid_at,CURRENT_TIMESTAMP) WHERE id=? AND status='PENDING'`).bind(id),
      env.BOOKINGS_DB.prepare(`UPDATE booking_holds SET expires_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
        WHERE id=? AND EXISTS(SELECT 1 FROM bookings WHERE id=? AND status='PAID')`).bind(holdId,id),
      bookingConfirmationInsert(env,id)
    ]);
    await reconcileClassSold(env,classId);
    if(promotion&&!promotion.discounts){
      await env.BOOKINGS_DB.prepare(`INSERT OR IGNORE INTO promotion_redemptions(id,promotion_code_id,booking_id,customer_email,discount_pence) VALUES(?,?,?,?,?)`).bind(crypto.randomUUID(),promotion.promotion_code_id,id,email,discountPence).run();
      if(promotion.issued_reason==='COMPLIMENTARY_CLASS')await env.BOOKINGS_DB.prepare(`UPDATE complimentary_admission_entitlements SET status='REDEEMED',redemption_booking_id=? WHERE promotion_code_id=? AND status IN ('ISSUED','EMAILED')`).bind(id,promotion.promotion_code_id).run();
    }
    const paidBooking=await bookingWithClass(env,id); if(paidBooking)await deliverBookingNotification(env,paidBooking,'BOOKING_PAID');
    return json({ok:true,reference,status:'PAID',secure_token:secureToken,customer_token:customerToken,discount_pence:discountPence,total_pence:0},201);
  }

  if (paymentReady) {
    try {
      const origin = new URL(request.url).origin;
      const checkoutPayload = {
        checkout_reference: reference,
        amount: Number((amount / 100).toFixed(2)),
        currency: 'GBP',
        merchant_code: String(env.SUMUP_MERCHANT_CODE),
        description: `${classRow.title}${anniversaryRelease?` — ${anniversaryRelease.name}`:` — ${product.sumup_description}`} — ${quantity} place${quantity === 1 ? '' : 's'}`,
        redirect_url: `${origin}/booking-confirmation.html?reference=${encodeURIComponent(reference)}&token=${encodeURIComponent(secureToken)}&customer=${encodeURIComponent(customerToken)}`,
        return_url: `${origin}/api/sumup-webhook`,
        valid_until: holdExpiry,
        hosted_checkout: { enabled: true }
      };

      const sumup = await sumUpFetch(env, '/v0.1/checkouts', {
        method: 'POST',
        body: JSON.stringify(checkoutPayload)
      });

      const checkout = await sumup.json().catch(() => ({}));
      const rawUrl = checkout.hosted_checkout_url || checkout.hosted_checkout?.url || '';
      let checkoutUrl = '';

      try {
        const parsed = new URL(rawUrl);
        if (parsed.protocol === 'https:') checkoutUrl = parsed.toString();
      } catch (_) {}

      if (sumup.ok && checkout.id && checkoutUrl) {
        await env.BOOKINGS_DB.prepare(`UPDATE bookings SET provider_checkout_id=? WHERE id=?`).bind(checkout.id,id).run();

        return json({
          ok: true,
          reference,
          secure_token: secureToken,
          customer_token: customerToken,
          status: 'PENDING',
          payment_enabled: true,
          checkout_url: checkoutUrl
        }, 201);
      }

      if(promotion?.discounts||regularOffer)return json({error:'Checkout could not be verified. Your admissions are reserved while we check; contact Boot Scootin’ with this reference.',reference},502);
      const providerMessage = clean(checkout?.message || checkout?.error_message || checkout?.error || '', 180);
      await env.BOOKINGS_DB.batch([
        env.BOOKINGS_DB.prepare(`UPDATE booking_holds SET expires_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?`).bind(holdId),
        sundayDetails?env.BOOKINGS_DB.prepare(`UPDATE bookings SET status='FAILED',admin_notes='SumUp checkout creation failed; no payment was taken.' WHERE id=? AND status='PENDING'`).bind(id):env.BOOKINGS_DB.prepare(`DELETE FROM bookings WHERE id=?`).bind(id),
        env.BOOKINGS_DB.prepare(
          `INSERT INTO audit_log(actor,action,target_type,target_id,metadata_json) VALUES(?,?,?,?,?)`
        ).bind(email, 'SUMUP_CHECKOUT_FAILED', 'booking', id, JSON.stringify({ status: sumup.status, providerMessage }))
      ]);
      if(welcomePromotionClaimed)await releaseSingleUsePromotion(env,promotion.promotion_code_id);
      return json({
        error: 'SumUp could not open the secure payment page. No payment or booking has been taken. Please try again.',
        reference
      }, 502);
    } catch (error) {
      if(promotion?.discounts||regularOffer)return json({error:'Checkout could not be verified. Your admissions are reserved while we check; contact Boot Scootin’ with this reference.',reference},502);
      await env.BOOKINGS_DB.batch([
        env.BOOKINGS_DB.prepare(`UPDATE booking_holds SET expires_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?`).bind(holdId),
        sundayDetails?env.BOOKINGS_DB.prepare(`UPDATE bookings SET status='FAILED',admin_notes='Payment provider unavailable; no payment was taken.' WHERE id=? AND status='PENDING'`).bind(id):env.BOOKINGS_DB.prepare(`DELETE FROM bookings WHERE id=?`).bind(id)
      ]);
      if(welcomePromotionClaimed)await releaseSingleUsePromotion(env,promotion.promotion_code_id);
      return json({
        error: 'The secure payment service is temporarily unavailable. No payment or booking has been taken. Please try again.',
        reference
      }, 502);
    }
  }

  // Safe fallback before SumUp has been configured: reserve the space and let Nora confirm payment manually.
  await env.BOOKINGS_DB.batch([
    env.BOOKINGS_DB.prepare(
      `UPDATE bookings SET payment_provider='MANUAL',
       admin_notes='Online payment unavailable; manual confirmation required.'
       WHERE id=?`
    ).bind(id),
    env.BOOKINGS_DB.prepare(`UPDATE booking_holds SET expires_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?`).bind(holdId)
  ]);
  await reconcileClassSold(env,classId);

  return json({
    ok: true,
    reference,
    secure_token: secureToken,
    customer_token: customerToken,
    status: 'PENDING',
    payment_enabled: false,
    manual_confirmation: true,
    message: 'Your place has been reserved. Nora will confirm payment separately.'
  }, 201);
}

function checkoutTransactionId(checkout) {
  if (checkout?.transaction_id) return String(checkout.transaction_id);
  const transactions = Array.isArray(checkout?.transactions) ? checkout.transactions : [];
  const successful = transactions.find(item => item && item.status === 'SUCCESSFUL') || transactions[0];
  return successful?.id ? String(successful.id) : null;
}

function checkoutTransactionCode(checkout) {
  if (checkout?.transaction_code) return String(checkout.transaction_code);
  const transactions = Array.isArray(checkout?.transactions) ? checkout.transactions : [];
  const successful = transactions.find(item => item && item.status === 'SUCCESSFUL') || transactions[0];
  return successful?.transaction_code || successful?.code || null;
}

async function settleSundayWaitingOffer(env,bookingId,status){
  if(!['PAID','FAILED','EXPIRED'].includes(status))return;
  try{
    const offer=await env.BOOKINGS_DB.prepare(`SELECT id,waiting_id,status FROM sunday_session_waiting_offers WHERE booking_id=?`).bind(bookingId).first();
    if(!offer||offer.status!=='ACTIVE')return;
    await env.BOOKINGS_DB.batch([
      env.BOOKINGS_DB.prepare(`UPDATE sunday_session_waiting_offers SET status=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='ACTIVE'`).bind(status,offer.id),
      env.BOOKINGS_DB.prepare(`UPDATE waiting_list SET status=? WHERE id=? AND status='OFFERED'`).bind(status==='PAID'?'CONVERTED':'WAITING',offer.waiting_id)
    ]);
  }catch(error){
    console.error('SUNDAY_WAITLIST_SETTLEMENT_ERROR',{booking_id:bookingId,status,code:clean(error?.code||error?.name||'ERROR',80)});
  }
}

async function applySumUpCheckoutState(env,booking,checkout,actor='SUMUP_RECONCILIATION'){
  return fulfilVerifiedPayment(env,'regular',booking,checkout,(current,verified)=>applySumUpCheckoutStateLegacy(env,current,verified,actor));
}
async function applySumUpCheckoutStateLegacy(env, booking, checkout, actor = 'SUMUP_RECONCILIATION') {
  if (!booking || !checkout) return booking;
  const checkoutStatus = String(checkout.status || '').toUpperCase();
  const transactionId = checkoutTransactionId(checkout);
  const transactionCode = checkoutTransactionCode(checkout);

  if(checkoutStatus==='PAID' && booking.status==='PAID'){await settleSundayWaitingOffer(env,booking.id,'PAID');await safelyQueueBookingConfirmation(env,booking.id);return booking;}
  if (checkoutStatus === 'PAID' && booking.status === 'PENDING') {
    // The paid transition, retained-hold expiry, audit and durable outbox row are
    // one D1 transaction. A crash can therefore leave either the original
    // PENDING state or the complete PAID state, never a half-confirmed booking.
    const results=await env.BOOKINGS_DB.batch([
      ...paymentFulfilmentFence(env,'regular',booking.id,checkout),
      env.BOOKINGS_DB.prepare(
        `UPDATE bookings
         SET status='PAID',paid_at=COALESCE(paid_at,CURRENT_TIMESTAMP),
             provider_transaction_id=COALESCE(?,provider_transaction_id),
             provider_transaction_code=COALESCE(?,provider_transaction_code)
         WHERE id=? AND status='PENDING'`
      ).bind(transactionId,transactionCode,booking.id),
      env.BOOKINGS_DB.prepare(`UPDATE booking_holds SET expires_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
        WHERE id=? AND EXISTS(SELECT 1 FROM bookings WHERE id=? AND status='PAID')`).bind(booking.hold_id,booking.id),
      env.BOOKINGS_DB.prepare(`INSERT INTO audit_log(actor,action,target_type,target_id,metadata_json)
        SELECT ?, 'SUMUP_PAYMENT_CONFIRMED','booking',?,?
        WHERE EXISTS(SELECT 1 FROM bookings WHERE id=? AND status='PAID')
          AND NOT EXISTS(SELECT 1 FROM audit_log WHERE target_type='booking' AND target_id=? AND action='SUMUP_PAYMENT_CONFIRMED')`)
        .bind(actor,booking.id,JSON.stringify({checkout_id:booking.provider_checkout_id,transaction_id:transactionId,
          transaction_code:transactionCode,checkout_status:checkoutStatus}),booking.id,booking.id),
      bookingConfirmationInsert(env,booking.id),
      env.BOOKINGS_DB.prepare(`UPDATE classes SET sold=COALESCE((SELECT SUM(b.quantity) FROM bookings b WHERE b.class_id=classes.id AND (b.status='PAID' OR (b.status='PENDING' AND b.payment_provider='MANUAL'))),0),updated_at=CURRENT_TIMESTAMP WHERE id=? AND EXISTS(SELECT 1 FROM bookings WHERE id=? AND status='PAID')`).bind(booking.class_id,booking.id),
      ...paymentFulfilmentCommit(env,'regular',booking.id)
    ]);
    const paid=results[reconciliationEnabled(env)?2:0];
    if(!Number(paid?.meta?.changes||0))return env.BOOKINGS_DB.prepare(`SELECT * FROM bookings WHERE id=?`).bind(booking.id).first();
    if (Number(paid?.meta?.changes || 0) > 0) {
      await settleSundayWaitingOffer(env,booking.id,'PAID');
      await reconcileClassSold(env,booking.class_id);
      const confirmedBooking = await bookingWithClass(env, booking.id);
      if (confirmedBooking) await deliverBookingNotification(env, confirmedBooking, 'BOOKING_CONFIRMED');
      await awardLoyaltyStampForBooking(env, booking.id);
    }
    booking.status = 'PAID';
    if(booking.promo_code){const pc=await env.BOOKINGS_DB.prepare(`SELECT id,issued_reason FROM promotion_codes WHERE code=?`).bind(booking.promo_code).first();if(pc){await env.BOOKINGS_DB.prepare(`INSERT OR IGNORE INTO promotion_redemptions(id,promotion_code_id,booking_id,customer_email,discount_pence) VALUES(?,?,?,?,?)`).bind(crypto.randomUUID(),pc.id,booking.id,booking.customer_email,Number(booking.discount_pence||0)).run();if(pc.issued_reason==='COMPLIMENTARY_CLASS')await env.BOOKINGS_DB.prepare(`UPDATE complimentary_admission_entitlements SET status='REDEEMED',redemption_booking_id=? WHERE promotion_code_id=? AND status IN ('ISSUED','EMAILED')`).bind(booking.id,pc.id).run();}}
    booking.provider_transaction_id = transactionId || booking.provider_transaction_id;
    booking.provider_transaction_code = transactionCode || booking.provider_transaction_code;
    return booking;
  }

  if (['FAILED','EXPIRED'].includes(checkoutStatus) && booking.status === 'PENDING') {
    const failed = await env.BOOKINGS_DB.prepare(
      `UPDATE bookings SET status=? WHERE id=? AND status='PENDING'`
    ).bind('FAILED', booking.id).run();
    if (Number(failed?.meta?.changes || 0) > 0) {
      await env.BOOKINGS_DB.batch([
        env.BOOKINGS_DB.prepare(`UPDATE booking_holds SET expires_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?`).bind(booking.hold_id),
        env.BOOKINGS_DB.prepare(
          `INSERT INTO audit_log(actor,action,target_type,target_id,metadata_json)
           VALUES(?,?,?,?,?)`
        ).bind(actor, `SUMUP_${checkoutStatus}`, 'booking', booking.id, JSON.stringify({
          checkout_id: booking.provider_checkout_id,
          checkout_status: checkoutStatus
        }))
      ]);
      if(booking.promo_code){
        const failedPromo=await env.BOOKINGS_DB.prepare(`SELECT id,issued_reason FROM promotion_codes WHERE code=?`).bind(booking.promo_code).first();
        if(['WELCOME','COMPLIMENTARY_CLASS'].includes(failedPromo?.issued_reason))await releaseSingleUsePromotion(env,failedPromo.id);
      }
      await settleSundayWaitingOffer(env,booking.id,checkoutStatus);
    }
    booking.status = 'FAILED';
  }
  return booking;
}

async function retrieveSumUpCheckout(env, checkoutId, credentialName = 'SUMUP_API_KEY') {
  const configured = credentialName === 'SUMUP_SPECIAL_EVENTS_API_KEY'
    ? specialEventSumUpConfigured(env)
    : sumUpConfigured(env);
  if (!checkoutId || !configured) return null;
  const response = await sumUpFetchWithCredential(env, credentialName, `/v0.1/checkouts/${encodeURIComponent(checkoutId)}`, { method: 'GET' });
  if (!response.ok) return null;
  return response.json().catch(() => null);
}

// This diagnostic is available only behind the existing production HQ Access gate.
// It never calls reconciliation, notification, schema-setup or mutation functions.
async function readOnlyPaymentVerification(request,env){
  const url=new URL(request.url);
  const reply=(data,status=200,type='application/json; charset=utf-8',nonce='')=>new Response(type.startsWith('application/json')?JSON.stringify(data):data,{status,headers:{
    'content-type':type,'cache-control':'private, no-store, no-cache, must-revalidate, max-age=0',
    'cdn-cache-control':'no-store','cloudflare-cdn-cache-control':'no-store',pragma:'no-cache',expires:'0',
    vary:'Cookie, Cf-Access-Authenticated-User-Email, X-Booking-Reference, X-Booking-Kind',
    'referrer-policy':'no-referrer','x-content-type-options':'nosniff','x-frame-options':'DENY',
    'cross-origin-resource-policy':'same-origin',
    'content-security-policy':`default-src 'none'; script-src ${nonce?`'nonce-${nonce}'`:"'none'"}; style-src ${nonce?`'nonce-${nonce}'`:"'none'"}; connect-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'`
  }});
  // Public aliases and pages.dev must not accept spoofed HQ headers/cookies.
  if(url.origin!==SITE_ORIGIN||url.pathname!=='/ranch/api/admin/payment-verification')return reply({error:'Not found.'},404);
  const owner=String(env.ADMIN_EMAIL||'nora@bootscootinlinedancing.co.uk').trim().toLowerCase();
  let identity;
  try{
    const token=request.headers.get('Cf-Access-Jwt-Assertion')||accessCookieToken(request);
    const parts=String(token||'').split('.');if(parts.length!==3)throw new Error();
    const bytes=value=>Uint8Array.from(atob(value.replace(/-/g,'+').replace(/_/g,'/')+'='.repeat((4-value.length%4)%4)),character=>character.charCodeAt(0));
    const header=JSON.parse(new TextDecoder().decode(bytes(parts[0])));
    identity=JSON.parse(new TextDecoder().decode(bytes(parts[1])));
    // Public signing keys pinned for this bounded diagnostic. Rotation fails closed.
    const accessKeys=/*payment-verification-public-keys*/[{"kid":"44314b0e043c487bd7ff09fc14a561e2042eba581c3e9a0095d143976e38cdfe","kty":"RSA","alg":"RS256","use":"sig","e":"AQAB","n":"ptFzCFA7CGu-j7uALpHSOOOwOYhJ89zKdJqnrZvZzjZuPRXIYVqyq6MNuUE0BjTwnzwJQ0zs7EN6t3ivZiPGp352l6RIAUFeym6D5KARXo6630BbQ8FS8R88cThVDobeU-reTanjjXY7oVrOaPcGj16HJZAXg2eB7iqCqVFs1-kmQHrN0vft1VqafcJ1hQ0tQD3w7BoGywqOvj2fhPs5QbpCL64jAde4pbNqD8dUyn9XF9Iighl0Fc5M5bXJWvkTg8SpUWEehNS1KcEk2iICM2q14XAZo2Iq2itjOeAOSKE_-vAbzeRdtklrzc1OVMNSTJOL9EvRpx2a3wb7C7XUAQ"},{"kid":"6bf0d866e68daa7718f87ddef9265b13213411f77605b6fa941d55aa712dad13","kty":"RSA","alg":"RS256","use":"sig","e":"AQAB","n":"rZTqvBrSE8CxVl_OjlZhexE00CqrkVckqQUMSBI-KDVsUamzLzmvw3qykP0KPG03K3hTTy8Wm-vQ3xRN92zZptN2HL_hzREN91O2I69e9AFsDxIdOp7f76XtDM9NyUCluhg7cv6q6SHI-WcDS1mgJwPx-6CBU-1x_lMZdaIy3RZkxKNkczmvP3f4lb6GUBDavzKW4l3K-1cnOmIpjdAJhpdYzWQ3nwlQRthYqAkLkGS2gSk_Fbq1EdYIgWPoSXes7eaZ1ioOor3FRdct33vpFiRY0INzB8sUKZOrAN5lFG-Vw2xLtQ7VkDq8IfDB378-LzfBa68m5UpoSe_pOJgxzw"}];
    const jwk=accessKeys.find(key=>key.kid===header.kid);
    if(header.alg!=='RS256'||!jwk||identity.iss!=='https://still-sunset-1371.cloudflareaccess.com'||![].concat(identity.aud||[]).includes('bad3d946a17b7b31b9c97dbfbe9ed3f55b1120ca47636adf95c3e918bf496eb3')||!Number.isFinite(identity.exp)||identity.exp*1000<=Date.now()||(identity.nbf&&identity.nbf*1000>Date.now()+60000))throw new Error();
    const key=await crypto.subtle.importKey('jwk',jwk,{name:'RSASSA-PKCS1-v1_5',hash:'SHA-256'},false,['verify']);
    if(!await crypto.subtle.verify('RSASSA-PKCS1-v1_5',key,bytes(parts[2]),new TextEncoder().encode(parts[0]+'.'+parts[1])))throw new Error();
  }catch{return reply({error:'HQ sign-in required.'},401);}
  const email=String(identity.email||'').trim().toLowerCase();
  const forwardedEmail=String(request.headers.get('Cf-Access-Authenticated-User-Email')||'').trim().toLowerCase();
  if(!emailOk(owner)||email!==owner||(forwardedEmail&&forwardedEmail!==email))return reply({error:'Owner access required.'},403);
  if(request.method!=='GET')return reply({error:'GET only.'},405);
  if(!env.BOOKINGS_DB)return reply({error:'Verification storage is unavailable.'},503);
  // References travel in headers, not URLs, to avoid putting them in URL logs/referrers.
  if(url.search)return reply({error:'Use the protected lookup form.'},400);
  const reference=String(request.headers.get('X-Booking-Reference')||'').trim();
  const kind=String(request.headers.get('X-Booking-Kind')||'').trim();
  if(!reference&&!kind){
    const nonce=crypto.randomUUID();
    return reply(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>HQ read-only payment verification</title>
<style nonce="${nonce}">body{max-width:70rem;margin:2rem auto;padding:0 1rem;font:16px/1.5 system-ui}label{display:block;margin:1rem 0}input,select,button{font:inherit;padding:.6rem}pre{white-space:pre-wrap;overflow-wrap:anywhere}</style>
<h1>Read-only payment verification</h1><p>Owner access only. Checks one existing checkout and duplicate claims. This tool does not recover bookings or send emails.</p>
<form id="lookup"><label>Booking type <select id="kind"><option value="regular">Regular class</option><option value="special">Special event</option><option value="class_pass">Class Pass (purchase ID)</option></select></label><label>Exact booking reference <input id="reference" required maxlength="120" autocomplete="off" spellcheck="false"></label><button id="submit">Verify existing checkout</button></form><pre id="result" role="status" aria-live="polite"></pre>
<script nonce="${nonce}">document.getElementById('lookup').addEventListener('submit',async event=>{event.preventDefault();const button=document.getElementById('submit'),output=document.getElementById('result');button.disabled=true;output.textContent='Checking…';try{const response=await fetch('/ranch/api/admin/payment-verification',{method:'GET',headers:{Accept:'application/json','X-Booking-Reference':document.getElementById('reference').value.trim(),'X-Booking-Kind':document.getElementById('kind').value},credentials:'same-origin',cache:'no-store',referrerPolicy:'no-referrer'});if(!String(response.headers.get('content-type')).includes('application/json'))throw new Error();output.textContent=JSON.stringify(await response.json(),null,2);}catch{output.textContent='Verification unavailable. No records were changed. Sign in to HQ again if needed.';}finally{button.disabled=false;}});</script></html>`,200,'text/html; charset=utf-8',nonce);
  }
  if(!['regular','special','class_pass'].includes(kind)||reference.length>120||(kind==='class_pass'?!looksLikeSumUpTransactionId(reference):!/^BS(?:E)?-[A-Z0-9-]+$/.test(reference)))return reply({error:'Choose a valid type and exact booking reference.'},400);
  try{
    const table=kind==='regular'?'bookings':'special_event_bookings';
    const product=kind==='regular'?'ticket_product_label':'product_name_snapshot';
    const currency=kind==='regular'?'currency':"'GBP' AS currency";
    const booking=kind==='class_pass'?await env.BOOKINGS_DB.prepare(`SELECT mp.id,mp.id reference,c.name customer_name,c.email customer_email,1 quantity,mp.purchase_amount_pence amount_pence,mp.currency,mp.status,mp.payment_provider,mp.provider_checkout_id,mp.provider_transaction_id,p.name product_label,
      (SELECT json_extract(a.next_json,'$.checkout_reference') FROM class_pass_audit_log a WHERE a.pass_id=mp.id AND a.action='PURCHASE_STARTED' LIMIT 1) expected_reference
      FROM member_passes mp JOIN customers c ON c.id=mp.customer_id JOIN class_pass_products p ON p.id=mp.product_id WHERE mp.id=?`).bind(reference).first():await env.BOOKINGS_DB.prepare(`SELECT id,reference,customer_name,customer_email,quantity,amount_pence,${currency},status,payment_provider,provider_checkout_id,provider_transaction_id,${product} AS product_label FROM ${table} WHERE reference=?`).bind(reference).first();
    if(!booking)return reply({error:'Booking not found.'},404);
    if(booking.payment_provider!=='SUMUP'||!booking.provider_checkout_id)return reply({error:'This booking has no SumUp checkout.'},409);
    let checkout;
    try{checkout=await retrieveSumUpCheckout(env,booking.provider_checkout_id,kind==='special'?'SUMUP_SPECIAL_EVENTS_API_KEY':'SUMUP_API_KEY');}
    catch{return reply({error:'Provider lookup unavailable. No records changed.'},502);}
    if(!checkout||typeof checkout!=='object'||Array.isArray(checkout))return reply({error:'Provider checkout unavailable. No records changed.'},502);
    const verification=kind==='class_pass'?{
      ...verifySpecialEventCheckout({...booking,reference:booking.expected_reference||checkout.checkout_reference},checkout,env.SUMUP_MERCHANT_CODE),
      reference_independently_stored:Boolean(booking.expected_reference)
    }:verifySpecialEventCheckout(booking,checkout,env.SUMUP_MERCHANT_CODE);
    if(kind==='class_pass'&&!/^BSP-\d{6}-[A-Z0-9]{8}$/.test(String(checkout.checkout_reference||''))){verification.ok=false;verification.code='CHECKOUT_REFERENCE_INVALID';}
    const transactions=(Array.isArray(checkout.transactions)?checkout.transactions:[]).filter(item=>item&&typeof item==='object').map(item=>({id:clean(item.id,180)||null,code:clean(item.transaction_code||item.code,120)||null,status:clean(item.status,30)||null,amount:item.amount??null,currency:clean(item.currency,12)||null}));
    const successful=transactions.filter(item=>item.id&&item.status==='SUCCESSFUL'&&item.amount!=null&&Math.round(Number(item.amount)*100)===Number(booking.amount_pence)&&item.currency==='GBP');
    const ids=[...new Set([...transactions.map(item=>item.id),clean(checkout.transaction_id,180)].filter(Boolean))];
    if(ids.length>20)return reply({error:'Too many payment attempts for this bounded check. Manual review required.'},409);
    const duplicates=[];
    for(const [family,otherTable,idColumn] of [['regular','bookings','provider_checkout_id'],['special','special_event_bookings','provider_checkout_id'],['class_pass','member_passes','provider_checkout_id'],['merch','merch_orders','provider_checkout_id'],['private','private_event_payments','provider_reference'],['regular_payment','payments','provider_reference']]){
      const txColumn=['private','regular_payment'].includes(family)?'provider_reference':'provider_transaction_id';
      const txClause=ids.length?` OR ${txColumn} IN (${ids.map(()=>'?').join(',')})`:'';
      const rows=await env.BOOKINGS_DB.prepare(`SELECT ${family==='regular_payment'?'booking_id AS id':'id'} FROM ${otherTable} WHERE (${idColumn}=?${txClause})`).bind(booking.provider_checkout_id,...ids).all();
      for(const row of rows.results||[])if((family==='regular_payment'?'regular':family)!==kind||row.id!==booking.id)duplicates.push({kind:family,id:row.id});
    }
    return reply({mode:'READ_ONLY',reference,kind,customer:{name:booking.customer_name,email:booking.customer_email},product:booking.product_label,quantity:booking.quantity,website_status:booking.status,stored_transaction_id:booking.provider_transaction_id||null,
      checkout:{id:clean(checkout.id,180),reference:clean(checkout.checkout_reference,120),merchant:clean(checkout.merchant_code,80),amount:checkout.amount,currency:clean(checkout.currency,12),status:clean(checkout.status,30),description:clean(checkout.description,500),transaction_id:clean(checkout.transaction_id,180)||null},verification,transactions,duplicate_claims:duplicates,
      payment_match_verified:booking.currency==='GBP'&&verification.ok&&verification.status==='PAID'&&successful.length===1&&duplicates.length===0});
  }catch{
    // Never log schema/provider exceptions or return raw exceptions containing private data.
    return reply({error:'Verification storage unavailable or schema incompatible. No records changed.'},503);
  }
}

async function reconcileSpecialEventBooking(env, booking, {sendConfirmation = true} = {}) {
  if (!booking?.provider_checkout_id) return { outcome: 'SKIPPED', reason: 'CHECKOUT_ID_MISSING' };
  const checkout = await retrieveSumUpCheckout(env, booking.provider_checkout_id, 'SUMUP_SPECIAL_EVENTS_API_KEY');
  if (!checkout) return { outcome: 'ERROR', reason: 'CHECKOUT_UNAVAILABLE' };
  const verification = verifySpecialEventCheckout(booking, checkout, env.SUMUP_MERCHANT_CODE);
  if (!verification.ok) return { outcome: 'ERROR', reason: verification.code };
  if (!['PAID', 'FAILED', 'EXPIRED'].includes(verification.status)) {
    return { outcome: 'UNCHANGED', status: verification.status || 'UNKNOWN' };
  }
  await applySpecialEventCheckoutState(env, booking, checkout);
  if (verification.status === 'PAID' && sendConfirmation) {
    await processSpecialEventConfirmations(
      env,
      (to, subject, html, text, options) => sendTransactionalEmail(env, to, subject, html, text, 'events', options),
      20
    );
  }
  return { outcome: 'UPDATED', status: verification.status };
}

const APPROVED_JOHNNY_RECOVERY = new Map([
  ['BSE-261124-2B9FED', { email: 'paris@18cg.co.uk', product: 'SATURDAY_EXPERIENCE', amount: 3500, name: 'Paris' }],
  ['BSE-261213-4660A4', { email: 'chloelharley@gmail.com', product: 'SATURDAY_EXPERIENCE', amount: 3500 }],
  ['BSE-261213-728763', { email: 'kimreidy1@gmail.com', product: 'SATURDAY_EXPERIENCE', amount: 3500 }],
  ['BSE-261128-988200', { email: 'jamesleek223@gmail.com', product: 'SATURDAY_SOCIAL', amount: 1500 }]
]);

async function recoverApprovedJohnnyBooking(env, reference, actor) {
  const approved = APPROVED_JOHNNY_RECOVERY.get(reference);
  if (!approved) return { error: 'This booking is not in the owner-approved recovery set.', status: 403 };
  const booking = await env.BOOKINGS_DB.prepare(
    `SELECT b.*,p.code product_code FROM special_event_bookings b
     JOIN special_event_ticket_products p ON p.id=b.product_id
     WHERE b.event_id='special-event-johnny-rossato-2027' AND b.reference=?`
  ).bind(reference).first();
  if (!booking) return { error: 'The approved booking was not found.', status: 404 };
  if (String(booking.customer_email || '').trim().toLowerCase() !== approved.email ||
      booking.product_code !== approved.product || Number(booking.amount_pence) !== approved.amount ||
      Number(booking.quantity) !== 1 || booking.payment_provider !== 'SUMUP' || !booking.provider_checkout_id) {
    return { error: 'The live booking no longer matches the approved recovery details.', status: 409 };
  }
  const checkout = await retrieveSumUpCheckout(env, booking.provider_checkout_id, 'SUMUP_SPECIAL_EVENTS_API_KEY');
  if (!checkout) return { error: 'SumUp could not verify the checkout. No changes were made.', status: 502 };
  const verification = verifySpecialEventCheckout(booking, checkout, env.SUMUP_MERCHANT_CODE);
  if (!verification.ok || verification.status !== 'PAID') return { error: 'SumUp does not verify this booking as paid.', code: verification.code || verification.status, status: 409 };
  const capacity = await specialEventRecoveryCapacity(env, booking);
  if (booking.status !== 'PAID' && !capacity.ok) return { error: 'The verified payment cannot be recovered within current capacity.', blockers: capacity.blockers, status: 409 };

  if (approved.name && booking.customer_name !== approved.name) {
    await env.BOOKINGS_DB.batch([
      env.BOOKINGS_DB.prepare(`UPDATE special_event_bookings SET customer_name=?,updated_at=CURRENT_TIMESTAMP WHERE id=?`).bind(approved.name,booking.id),
      env.BOOKINGS_DB.prepare(`UPDATE customers SET name=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND lower(trim(email))=?`).bind(approved.name,booking.customer_id,approved.email),
      env.BOOKINGS_DB.prepare(`UPDATE special_event_booking_attendee_drafts SET name=? WHERE booking_id=?`).bind(approved.name,booking.id)
    ]);
    booking.customer_name = approved.name;
  }
  if (booking.status === 'PENDING') await applySpecialEventCheckoutState(env, booking, checkout);
  const delivery = await processSpecialEventConfirmations(
    env,
    (to, subject, html, text, options) => sendTransactionalEmail(env, to, subject, html, text, 'events', options),
    1,
    { bookingId: booking.id }
  );
  await env.BOOKINGS_DB.prepare(
    `INSERT OR IGNORE INTO special_event_activity(id,event_id,action,target_type,target_id,actor,reason,metadata_json,idempotency_key)
     VALUES(?,?,'OWNER_APPROVED_PAYMENT_RECOVERY','BOOKING',?,?,?, ?,?)`
  ).bind(crypto.randomUUID(),booking.event_id,booking.id,actor,'Owner-approved targeted recovery of an authoritatively verified payment.',JSON.stringify({reference}),`approved-payment-recovery:${booking.id}`).run();
  const result = await env.BOOKINGS_DB.prepare(
    `SELECT b.reference,b.customer_name,b.customer_email,b.status,b.provider_transaction_id,
      (SELECT COUNT(*) FROM special_event_attendees a WHERE a.booking_id=b.id AND a.status='ACTIVE') ticket_count,
      (SELECT status FROM special_event_confirmation_outbox o WHERE o.booking_id=b.id) confirmation_status,
      (SELECT provider_id FROM special_event_confirmation_outbox o WHERE o.booking_id=b.id) confirmation_provider_id
     FROM special_event_bookings b WHERE b.id=?`
  ).bind(booking.id).first();
  return { ok: true, booking: result, delivery };
}

async function reconcilePendingSpecialEventBookings(env, eventId = 'special-event-johnny-rossato-2027') {
  const rows = await env.BOOKINGS_DB.prepare(
    `SELECT * FROM special_event_bookings
     WHERE event_id=? AND status='PENDING' AND payment_provider='SUMUP' AND provider_checkout_id IS NOT NULL
     ORDER BY created_at,id`
  ).bind(eventId).all();
  const summary = { inspected: 0, paid: 0, failed_or_expired: 0, pending: 0, errors: 0, results: [] };
  for (const booking of rows.results || []) {
    summary.inspected += 1;
    const result = await reconcileSpecialEventBooking(env, booking);
    if (result.outcome === 'UPDATED' && result.status === 'PAID') summary.paid += 1;
    else if (result.outcome === 'UPDATED') summary.failed_or_expired += 1;
    else if (result.outcome === 'UNCHANGED') summary.pending += 1;
    else summary.errors += 1;
    summary.results.push({ reference: booking.reference, outcome: result.outcome, status: result.status || null, reason: result.reason || null });
  }
  return summary;
}

async function specialEventProviderDeliveryStatus(env, providerId) {
  const id = clean(providerId, 180);
  const apiKey = String(env.RESEND_API_KEY || env.EMAIL_API_KEY || '').trim();
  if (!id || !apiKey) return { status: id ? 'UNAVAILABLE' : 'NOT_SENT' };
  try {
    const response = await fetch(`https://api.resend.com/emails/${encodeURIComponent(id)}`, {
      headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' }
    });
    if (!response.ok) {
      const failure = await response.json().catch(() => ({}));
      return {
        status: 'LOOKUP_FAILED',
        http_status: response.status,
        error_code: clean(failure?.name || failure?.code || '', 80) || null,
        error: clean(failure?.message || failure?.error || '', 240) || null
      };
    }
    const data = await response.json().catch(() => ({}));
    return { status: clean(data.last_event || 'ACCEPTED', 80).toUpperCase(), provider_id: id };
  } catch (error) {
    return { status: 'LOOKUP_FAILED', error: clean(error?.message || error, 160) };
  }
}

async function specialEventRecoveryCapacity(env, booking) {
  if (booking.status === 'PAID') return { ok: true, blockers: [] };
  const blockers = [];
  const days = await env.BOOKINGS_DB.prepare(
    `SELECT d.id,d.label,d.capacity,bd.places,
      COALESCE((SELECT SUM(x.places) FROM special_event_booking_days x JOIN special_event_bookings b ON b.id=x.booking_id WHERE x.day_id=d.id AND b.status='PAID'),0) paid,
      COALESCE((SELECT SUM(x.places) FROM special_event_hold_days x JOIN special_event_holds h ON h.id=x.hold_id WHERE x.day_id=d.id AND h.status='ACTIVE' AND h.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now') AND h.id<>COALESCE(?,'')),0) held
     FROM special_event_booking_days bd JOIN special_event_days d ON d.id=bd.day_id WHERE bd.booking_id=?`
  ).bind(booking.hold_id,booking.id).all();
  for (const day of days.results || []) {
    if (day.capacity != null && Number(day.places) > Number(day.capacity)-Number(day.paid)-Number(day.held)) blockers.push(`DAY_CAPACITY:${day.label}`);
  }
  const product = await env.BOOKINGS_DB.prepare(
    `SELECT p.allocation,p.includes_saturday_evening,p.product_type,e.saturday_evening_capacity,
      COALESCE((SELECT SUM(b.quantity) FROM special_event_bookings b WHERE b.product_id=p.id AND b.status='PAID'),0) product_paid,
      COALESCE((SELECT SUM(h.quantity) FROM special_event_holds h WHERE h.product_id=p.id AND h.status='ACTIVE' AND h.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now') AND h.id<>COALESCE(?,'')),0) product_held,
      COALESCE((SELECT SUM(b.quantity) FROM special_event_bookings b JOIN special_event_ticket_products bp ON bp.id=b.product_id WHERE b.event_id=p.event_id AND b.status='PAID' AND bp.includes_saturday_evening=1),0) evening_paid,
      COALESCE((SELECT SUM(h.quantity) FROM special_event_holds h JOIN special_event_ticket_products hp ON hp.id=h.product_id WHERE h.event_id=p.event_id AND h.status='ACTIVE' AND h.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now') AND h.id<>COALESCE(?, '') AND hp.includes_saturday_evening=1),0) evening_held
     FROM special_event_ticket_products p JOIN special_events e ON e.id=p.event_id WHERE p.id=?`
  ).bind(booking.hold_id,booking.hold_id,booking.product_id).first();
  if (product?.allocation != null && Number(booking.quantity) > Number(product.allocation)-Number(product.product_paid)-Number(product.product_held)) blockers.push('PRODUCT_ALLOCATION');
  if (Number(product?.includes_saturday_evening) && product.saturday_evening_capacity != null && Number(booking.quantity) > Number(product.saturday_evening_capacity)-Number(product.evening_paid)-Number(product.evening_held)) blockers.push('SATURDAY_EVENING_CAPACITY');
  const competitionPlaces = Number(booking.competition_quantity || (product?.product_type === 'ADD_ON' ? booking.quantity : 0));
  if (competitionPlaces > 0) {
    const competition = await env.BOOKINGS_DB.prepare(
      `SELECT p.allocation,COALESCE((SELECT COUNT(*) FROM special_event_competition_entries c JOIN special_event_bookings b ON b.id=c.booking_id WHERE c.event_id=p.event_id AND c.status<>'WITHDRAWN' AND b.status='PAID'),0) used
       FROM special_event_ticket_products p WHERE p.event_id=? AND p.code='MINI_COMPETITION'`
    ).bind(booking.event_id).first();
    if (!competition || competitionPlaces > Number(competition.allocation)-Number(competition.used)) blockers.push('COMPETITION_CAPACITY');
  }
  return { ok: blockers.length === 0, blockers };
}

async function auditAllSpecialEventPayments(env, { repair = false, reference = null, pendingOnly = false } = {}) {
  const eventId = 'special-event-johnny-rossato-2027';
  const rows = await env.BOOKINGS_DB.prepare(
    `SELECT b.*,p.code product_code,p.price_pence,o.status confirmation_status,o.provider_id confirmation_provider_id
     FROM special_event_bookings b
     JOIN special_event_ticket_products p ON p.id=b.product_id
     LEFT JOIN special_event_confirmation_outbox o ON o.booking_id=b.id
     WHERE b.event_id=? AND (? IS NULL OR b.reference=?) AND (?=0 OR b.status='PENDING')
     ORDER BY b.created_at,b.id`
  ).bind(eventId,reference,reference,pendingOnly?1:0).all();
  const summary = { inspected: 0, paid: 0, failed: 0, pending: 0, complimentary: 0, repaired: 0, capacity_blocked: 0, errors: 0, results: [] };
  for (const booking of rows.results || []) {
    if (booking.payment_provider === 'COMPLIMENTARY') {
      summary.complimentary += 1;
      summary.results.push({ reference: booking.reference, website_status: booking.status, provider_status: 'COMPLIMENTARY', amount_pence: Number(booking.amount_pence || 0), product_code: booking.product_code, quantity: Number(booking.quantity || 0), confirmation_status: booking.confirmation_status || null });
      continue;
    }
    summary.inspected += 1;
    const checkout = await retrieveSumUpCheckout(env, booking.provider_checkout_id, 'SUMUP_SPECIAL_EVENTS_API_KEY').catch(() => null);
    const verification = checkout ? verifySpecialEventCheckout(booking, checkout, env.SUMUP_MERCHANT_CODE) : { ok: false, code: 'CHECKOUT_UNAVAILABLE' };
    const providerStatus = verification.ok ? verification.status : 'UNVERIFIED';
    if (providerStatus === 'PAID') summary.paid += 1;
    else if (['FAILED', 'EXPIRED'].includes(providerStatus)) summary.failed += 1;
    else if (providerStatus === 'PENDING') summary.pending += 1;
    else summary.errors += 1;
    const before = booking.status;
    let recoveryCapacity = { ok: true, blockers: [] };
    if (providerStatus === 'PAID' && before !== 'PAID') recoveryCapacity = await specialEventRecoveryCapacity(env, booking);
    if (repair && verification.ok && ['PAID', 'FAILED', 'EXPIRED'].includes(providerStatus)) {
      if (providerStatus === 'PAID' && !recoveryCapacity.ok) summary.capacity_blocked += 1;
      else {
        await applySpecialEventCheckoutState(env, booking, checkout);
        if ((providerStatus === 'PAID' && before !== 'PAID') || (['FAILED', 'EXPIRED'].includes(providerStatus) && before === 'PENDING')) summary.repaired += 1;
      }
    }
    const delivery = booking.confirmation_provider_id
      ? await specialEventProviderDeliveryStatus(env, booking.confirmation_provider_id)
      : { status: booking.confirmation_status || 'NOT_QUEUED' };
    summary.results.push({
      reference: booking.reference,
      website_status: before,
      provider_status: providerStatus,
      verification_error: verification.ok ? null : verification.code,
      amount_pence: Number(booking.amount_pence || 0),
      provider_amount_pence: checkout?.amount == null ? null : Math.round(Number(checkout.amount) * 100),
      product_code: booking.product_code,
      quantity: Number(booking.quantity || 0),
      transaction_id_present: Boolean(clean(checkout?.transactions?.[0]?.id || checkout?.transaction_id || booking.provider_transaction_id, 180)),
      confirmation_status: booking.confirmation_status || null,
      provider_delivery_status: delivery.status,
      provider_delivery_http_status: delivery.http_status || null,
      provider_delivery_error_code: delivery.error_code || null,
      provider_delivery_error: delivery.error || null
      ,capacity_safe: recoveryCapacity.ok
      ,capacity_blockers: recoveryCapacity.blockers
    });
  }
  if (repair) {
    summary.delivery = await processSpecialEventConfirmations(
      env,
      (to, subject, html, text, options) => sendTransactionalEmail(env, to, subject, html, text, 'events', options),
      50
    );
  }
  return summary;
}

const APPROVED_OWNER_TEST_REFUNDS = new Map([
  ['BSE-261107-B83249', { amountPence: 1500, productCode: 'SATURDAY_SOCIAL', requiresOwnerTestAudit: true }],
  ['BSE-261107-D2B4B8', { amountPence: 3500, productCode: 'LOYALTY_WEEKEND', requiresOwnerTestAudit: false }]
]);

async function refundApprovedSpecialEventOwnerTest(env, reference, actor) {
  const approved = APPROVED_OWNER_TEST_REFUNDS.get(reference);
  if (!approved) return { error: 'This booking is not in the approved owner-test refund set.', status: 403 };
  const booking = await env.BOOKINGS_DB.prepare(
    `SELECT b.*,p.code product_code,
      EXISTS(SELECT 1 FROM special_event_activity a WHERE a.target_type='BOOKING' AND a.target_id=b.id AND a.action='OWNER_PAYMENT_TEST_CREATED') owner_test_audit
     FROM special_event_bookings b JOIN special_event_ticket_products p ON p.id=b.product_id
     WHERE b.event_id='special-event-johnny-rossato-2027' AND b.reference=?`
  ).bind(reference).first();
  if (!booking) return { error: 'The approved owner-test booking was not found.', status: 404 };
  const confirmed = await env.BOOKINGS_DB.prepare(`SELECT id FROM special_event_activity WHERE idempotency_key=?`).bind(`owner-test-refund:${booking.id}:confirmed`).first();
  if (confirmed) return { ok: true, idempotent: true, reference, booking_status: booking.status };
  const unresolved = await env.BOOKINGS_DB.prepare(`SELECT id FROM special_event_activity WHERE idempotency_key=?`).bind(`owner-test-refund:${booking.id}:unconfirmed`).first();
  if (unresolved) return { error: 'A previous refund result is unconfirmed. Review SumUp before any retry.', status: 409 };
  if (booking.status !== 'PAID' || booking.payment_provider !== 'SUMUP' || Number(booking.amount_pence) !== approved.amountPence || booking.product_code !== approved.productCode || String(booking.customer_email||'').toLowerCase() !== 'nora@bootscootinlinedancing.co.uk' || !booking.provider_checkout_id || !booking.provider_transaction_id || (approved.requiresOwnerTestAudit && !Number(booking.owner_test_audit))) {
    return { error: 'The live booking no longer matches the approved paid owner-test transaction.', status: 409 };
  }
  const checkout = await retrieveSumUpCheckout(env, booking.provider_checkout_id, 'SUMUP_SPECIAL_EVENTS_API_KEY');
  if (!checkout) return { error: 'SumUp could not verify the original checkout. No refund or cancellation was attempted.', status: 502 };
  const verification = verifySpecialEventCheckout(booking, checkout, env.SUMUP_MERCHANT_CODE);
  if (!verification.ok || verification.status !== 'PAID') return { error: 'The original checkout is not authoritatively PAID and eligible for this recovery.', code: verification.code || verification.status, status: 409 };
  const startKey=`owner-test-refund:${booking.id}:started`,confirmKey=`owner-test-refund:${booking.id}:confirmed`,unconfirmedKey=`owner-test-refund:${booking.id}:unconfirmed`;
  const started=await env.BOOKINGS_DB.prepare(`INSERT OR IGNORE INTO special_event_activity(id,event_id,action,target_type,target_id,actor,reason,metadata_json,idempotency_key) VALUES(?,?,'OWNER_TEST_REFUND_STARTED','BOOKING',?,?,?, ?,?)`).bind(crypto.randomUUID(),booking.event_id,booking.id,actor,'Owner-approved refund of a verified paid test booking.',JSON.stringify({reference,amount_pence:approved.amountPence}),startKey).run();
  if(!Number(started.meta?.changes||0))return {error:'This refund has already started. Review SumUp before retrying.',status:409};
  try {
    await refundSumUpTransaction(env, booking.provider_transaction_id, null);
  } catch (error) {
    await env.BOOKINGS_DB.prepare(`INSERT OR IGNORE INTO special_event_activity(id,event_id,action,target_type,target_id,actor,reason,metadata_json,idempotency_key) VALUES(?,?,'OWNER_TEST_REFUND_UNCONFIRMED','BOOKING',?,?,?, ?,?)`).bind(crypto.randomUUID(),booking.event_id,booking.id,actor,'SumUp did not return a confirmed refund result; cancellation was not applied.',JSON.stringify({reference,amount_pence:approved.amountPence,error:clean(error?.message||error,300)}),unconfirmedKey).run();
    return { error: 'SumUp did not confirm the refund. The booking and attendee remain active; do not retry blindly.', status: 502 };
  }
  await env.BOOKINGS_DB.batch([
    env.BOOKINGS_DB.prepare(`UPDATE special_event_bookings SET status='REFUNDED',updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='PAID'`).bind(booking.id),
    env.BOOKINGS_DB.prepare(`UPDATE special_event_attendees SET status='CANCELLED' WHERE booking_id=? AND status='ACTIVE'`).bind(booking.id),
    env.BOOKINGS_DB.prepare(`UPDATE special_event_competition_entries SET status='WITHDRAWN' WHERE booking_id=? AND status<>'WITHDRAWN'`).bind(booking.id),
    env.BOOKINGS_DB.prepare(`INSERT OR IGNORE INTO special_event_activity(id,event_id,action,target_type,target_id,actor,reason,metadata_json,idempotency_key) VALUES(?,?,'OWNER_TEST_REFUND_CONFIRMED','BOOKING',?,?,?, ?,?)`).bind(crypto.randomUUID(),booking.event_id,booking.id,actor,'SumUp confirmed the owner-test refund; admission was cancelled and capacity restored.',JSON.stringify({reference,amount_pence:approved.amountPence}),confirmKey)
  ]);
  const result=await env.BOOKINGS_DB.prepare(`SELECT b.reference,b.status,b.amount_pence,(SELECT COUNT(*) FROM special_event_attendees a WHERE a.booking_id=b.id AND a.status='ACTIVE') active_attendees FROM special_event_bookings b WHERE b.id=?`).bind(booking.id).first();
  return { ok: true, reference, refund_amount_pence: approved.amountPence, booking: result };
}

async function reconcileSpecialEventReturn(env, url) {
  const reference = clean(url.searchParams.get('reference'), 120);
  const token = clean(url.searchParams.get('token'), 180);
  if (!reference || !token) return;
  const booking = await env.BOOKINGS_DB.prepare(
    `SELECT * FROM special_event_bookings WHERE reference=? AND secure_token=? AND status='PENDING'`
  ).bind(reference, token).first();
  if (booking) await reconcileSpecialEventBooking(env, booking);
}

async function syncSumUpBooking(env, booking, actor = 'SUMUP_STATUS_CHECK') {
  if (!booking?.provider_checkout_id || !sumUpConfigured(env)) return booking;
  const checkout = await retrieveSumUpCheckout(env, booking.provider_checkout_id);
  if (!checkout) return booking;
  return applySumUpCheckoutState(env, booking, checkout, actor);
}

async function syncPendingSumUpBookings(env, limit = 20) {
  if (!env.BOOKINGS_DB || !sumUpConfigured(env)) return 0;
  const { results } = await env.BOOKINGS_DB.prepare(
    `SELECT * FROM bookings
     WHERE status='PENDING' AND payment_provider='SUMUP' AND provider_checkout_id IS NOT NULL
     ORDER BY created_at DESC LIMIT ?`
  ).bind(Math.max(1, Math.min(50, Number(limit) || 20))).all();
  let updated = 0;
  for (const booking of results || []) {
    const before = booking.status;
    const after = await syncSumUpBooking(env, booking, 'SUMUP_HQ_RECONCILIATION');
    if (after?.status !== before) updated += 1;
  }
  return updated;
}

async function sumUpWebhook(request, env) {
  if (!env.BOOKINGS_DB) return new Response(null, { status: 204 });
  // Payment hot paths use the versioned installed schema; runtime bootstrap
  // can exceed Worker limits before an authoritative payment is fulfilled.
  const payload = await request.json().catch(() => null);
  const checkoutId = clean(payload?.id, 160);
  if (!checkoutId || clean(payload?.event_type, 80) !== 'CHECKOUT_STATUS_CHANGED') {
    return new Response(null, { status: 204 });
  }

  const [booking,classPass,order,privatePayment,specialEventBooking]=await Promise.all([
    env.BOOKINGS_DB.prepare(`SELECT * FROM bookings WHERE provider_checkout_id=?`).bind(checkoutId).first(),
    env.BOOKINGS_DB.prepare(`
      SELECT mp.*,p.name product_name,p.validity_days
      FROM member_passes mp JOIN class_pass_products p ON p.id=mp.product_id
      WHERE mp.provider_checkout_id=?
    `).bind(checkoutId).first(),
    env.BOOKINGS_DB.prepare(`SELECT * FROM merch_orders WHERE provider_checkout_id=?`).bind(checkoutId).first(),
    env.BOOKINGS_DB.prepare(`SELECT * FROM private_event_payments WHERE provider_reference=?`).bind(checkoutId).first(),
    env.BOOKINGS_DB.prepare(`SELECT * FROM special_event_bookings WHERE provider_checkout_id=?`).bind(checkoutId).first().catch(error=>/no such table/i.test(String(error?.message||error))?null:Promise.reject(error))
  ]);
  if([booking,classPass,order,privatePayment,specialEventBooking].filter(Boolean).length>1){
    throw new Error('SUMUP_CHECKOUT_REFERENCE_COLLISION');
  }
  if(order&&(order.status==='CANCELLED'||order.cancelled_at))return new Response(null,{status:204});
  const checkout = await retrieveSumUpCheckout(
    env,
    checkoutId,
    specialEventBooking ? 'SUMUP_SPECIAL_EVENTS_API_KEY' : 'SUMUP_API_KEY'
  );
  if (booking) {
    if (checkout) await applySumUpCheckoutState(env, booking, checkout, 'SUMUP_WEBHOOK');
    return new Response(null, { status: 204 });
  }
  if(classPass){
    if(checkout)await applySumUpClassPassState(env,classPass,checkout,'SUMUP_WEBHOOK');
    return new Response(null,{status:204});
  }
  if(specialEventBooking){
    if(!checkout)return json({error:'Special Event payment verification is temporarily unavailable.'},502);
    const verification=verifySpecialEventCheckout(specialEventBooking,checkout,env.SUMUP_MERCHANT_CODE);
    if(!verification.ok)return json({error:'Special Event payment verification failed.',code:verification.code},409);
    await applySpecialEventCheckoutState(env,specialEventBooking,checkout);
    await processSpecialEventConfirmations(env,(to,subject,html,text,options)=>sendTransactionalEmail(env,to,subject,html,text,'events',options),1,{bookingId:specialEventBooking.id}).catch(error=>console.error('SPECIAL_EVENT_CONFIRMATION_PROCESS_FAILED',specialEventBooking.id,clean(error?.message||error,200)));
    return new Response(null,{status:204});
  }
  if(order&&checkout){
    if(order.status==='CANCELLED'||order.cancelled_at)return new Response(null,{status:204});
    const cs=String(checkout?.status||'').toUpperCase();
    if(cs==='PAID'){
      const tid=clean(checkoutTransactionId(checkout),180)||null;
      await env.BOOKINGS_DB.prepare(`UPDATE merch_orders SET status='PAID',paid_at=COALESCE(paid_at,CURRENT_TIMESTAMP),provider_transaction_id=? WHERE id=? AND status!='CANCELLED' AND cancelled_at IS NULL`).bind(tid,order.id).run();
      try{await sendMerchConfirmation(env,{...order,status:'PAID',provider_transaction_id:tid});}catch(_){}
    } else if(['FAILED','EXPIRED'].includes(cs)) await env.BOOKINGS_DB.prepare(`UPDATE merch_orders SET status=? WHERE id=? AND status!='CANCELLED' AND cancelled_at IS NULL`).bind(cs,order.id).run();
    return new Response(null, { status: 204 });
  }
  if(privatePayment&&checkout){
    const inquiry=await env.BOOKINGS_DB.prepare(`SELECT * FROM private_event_inquiries WHERE id=?`).bind(privatePayment.inquiry_id).first();
    const quote=privatePayment.quote_id?await env.BOOKINGS_DB.prepare(`SELECT * FROM private_event_quotes WHERE id=?`).bind(privatePayment.quote_id).first():null;
    if(inquiry&&quote) await syncPrivateEventPayment(env,privatePayment,inquiry,quote,'SUMUP_WEBHOOK');
  }
  return new Response(null, { status: 204 });
}

async function fullyComplimentary(env,booking){
  if(booking.amount_pence!==0||!booking.discount_pence)return false;
  return Boolean(await env.BOOKINGS_DB.prepare(`SELECT 1 FROM complimentary_admission_entitlements
    WHERE redemption_booking_id=? AND status='REDEEMED' LIMIT 1`).bind(booking.id).first());
}
function complimentaryCancellationMessage(restored){
  return restored?'Your booking is cancelled. Your complimentary code or codes are available to use again.':'Your booking is cancelled. Complimentary codes cannot be restored within 24 hours of the class.';
}
async function bookingStatus(request,env,url){
  if(!env.BOOKINGS_DB)return json({error:'Booking database is not connected.'},503);
  // Payment hot paths use the versioned installed schema; runtime bootstrap
  // can exceed Worker limits before an authoritative payment is fulfilled.
  const token=clean(url.searchParams.get('token'),160),reference=clean(url.searchParams.get('reference'),120);
  let booking=null;
  if(token)booking=await env.BOOKINGS_DB.prepare(`SELECT b.*,c.title class_title,c.starts_at,c.venue,c.location FROM bookings b JOIN classes c ON c.id=b.class_id WHERE b.secure_token=?`).bind(token).first();
  else if(reference)booking=await env.BOOKINGS_DB.prepare(`SELECT b.*,c.title class_title,c.starts_at,c.venue,c.location FROM bookings b JOIN classes c ON c.id=b.class_id WHERE b.reference=?`).bind(reference).first();

  if(!booking&&token){
    const wait=await env.BOOKINGS_DB.prepare(`SELECT w.*,c.title class_title,c.starts_at,c.venue,c.location,0 amount_pence,'WAITLISTED' status FROM waiting_list w JOIN classes c ON c.id=w.class_id WHERE w.secure_token=?`).bind(token).first();
    if(wait)return json({...wait,reference:'WAITLIST',payment_enabled:false,can_cancel:wait.status==='WAITING',cancellation_guidance:'You can leave the waiting list at any time. No payment has been taken.'});
  }
  if(!booking)return json({error:'Booking not found.'},404);
  booking=await syncSumUpBooking(env,booking);
  let admissionTickets=[];
  if(token&&booking.status==='PAID'&&await attendeeSchemaAvailable(env)){
    const rows=await env.BOOKINGS_DB.prepare(`SELECT id,place_number,snapshot_name FROM booking_attendees WHERE booking_id=? AND class_id=? AND place_number<=? AND attendance_status<>'CANCELLED' ORDER BY place_number`).bind(booking.id,booking.class_id,booking.quantity).all();
    admissionTickets=(rows.results||[]).map(row=>({place:row.place_number,name:row.snapshot_name,qr:`BSCLASS:${row.id}`}));
  }
  const hours=(new Date(booking.starts_at)-new Date())/3600000;
  const guidance=await fullyComplimentary(env,booking)
    ?'Cancel at least 24 hours before the class to reuse your complimentary code or codes. No cash refund is due.'
    :hours>=48?'A cancellation now qualifies for a full refund or class credit.':hours>=24?'A cancellation now qualifies for one transfer or class credit.':'This is within 24 hours. A refund or credit is normally available only if the place is resold or exceptional circumstances are agreed.';
  return json({
    reference:booking.reference,status:booking.status,class_title:booking.class_title,starts_at:booking.starts_at,
    event_type:isChristmasHoedown(booking)?'CHRISTMAS_HOEDOWN':null,
    venue:booking.venue,location:booking.location,quantity:booking.quantity,amount_pence:booking.amount_pence,ticket_type:booking.ticket_type,ticket_entry_time:booking.ticket_entry_time,
    ticket_product_code:booking.ticket_product_code,ticket_product_label:booking.ticket_product_label,ticket_unit_price_pence:booking.ticket_unit_price_pence,
    ticket_starts_at:booking.ticket_starts_at,ticket_ends_at:booking.ticket_ends_at,ticket_entry_at:booking.ticket_entry_at,
    ...(token?{admission_tickets:admissionTickets}:{}),
    payment_enabled:sumUpConfigured(env),can_cancel:['PENDING','PAID'].includes(booking.status),
    cancellation_guidance:guidance,refund_outcome:['COMPLIMENTARY_RESTORED','COMPLIMENTARY_USED'].includes(booking.refund_status)
      ?complimentaryCancellationMessage(booking.refund_status==='COMPLIMENTARY_RESTORED'):booking.refund_status||''
  });
}

const BOOKING_CONFIRMED_COOKIE='bs_booking_confirmed';
function requestCookie(request,name){
  const match=(request.headers.get('Cookie')||'').match(new RegExp(`(?:^|;\\s*)${name}=([^;]*)`));
  return match?decodeURIComponent(match[1]):'';
}
function bookingConfirmedCookie(token,maxAge=600){
  return `${BOOKING_CONFIRMED_COOKIE}=${encodeURIComponent(token||'')}; Path=/booking-confirmed; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`;
}
async function claimBookingConfirmed(request,env){
  if(!env.BOOKINGS_DB)return json({error:'Booking database is not connected.'},503);
  if(!request.headers.get('Origin')||!sameOriginWrite(request))return json({error:'This confirmation request could not be verified.'},403);
  const body=await request.json().catch(()=>null),token=clean(body?.token,160);
  if(!token)return json({error:'Secure booking confirmation is missing.'},400);
  let booking=await env.BOOKINGS_DB.prepare(`SELECT * FROM bookings WHERE secure_token=?`).bind(token).first();
  if(!booking)return json({error:'Booking not found.'},404);
  booking=await syncSumUpBooking(env,booking,'BOOKING_CONFIRMATION_RETURN');
  const verified=booking?.status==='PAID'&&booking?.payment_provider==='SUMUP'&&Number(booking?.amount_pence||0)>0;
  if(!verified)return json({error:'The payment is not confirmed.',status:booking?.status||'PENDING'},409);
  const response=json({ok:true,redirect:'/booking-confirmed'});
  response.headers.set('Set-Cookie',bookingConfirmedCookie(token));
  return response;
}
function bookingConfirmedSummaryHtml(booking){
  const when=londonDateParts(booking?.starts_at);
  const amount=new Intl.NumberFormat('en-GB',{style:'currency',currency:'GBP'}).format(Number(booking?.amount_pence||0)/100);
  const rows=[
    ['Reference',booking?.reference],
    ['Name',booking?.customer_name],
    ['Class',booking?.class_title],
    ['Date',when.date],
    ['Time',when.time],
    ['Venue',[booking?.venue,booking?.location].filter(Boolean).join(', ')],
    ['Ticket',ticketSnapshotText(booking)],
    ['Places',String(Number(booking?.quantity||1))],
    ['Amount paid',amount]
  ].filter(([,value])=>String(value||'').trim());
  return `<h2>Your booking details</h2><dl>${rows.map(([label,value])=>`<div><dt>${htmlEscape(label)}</dt><dd>${htmlEscape(value)}</dd></div>`).join('')}</dl>`;
}
async function serveBookingConfirmed(request,env){
  if(!env.BOOKINGS_DB)return Response.redirect(new URL('/bookings.html',request.url).toString(),302);
  const token=clean(requestCookie(request,BOOKING_CONFIRMED_COOKIE),160);
  const booking=token?await env.BOOKINGS_DB.prepare(`SELECT b.*,c.title class_title,c.starts_at,c.venue,c.location,
    sd.selection_code sunday_selection_code,sd.adult_count sunday_adult_count,sd.child_10_17_count sunday_child_10_17_count,
    sd.child_5_9_count sunday_child_5_9_count,sd.under_5_count sunday_under_5_count,sd.total_people sunday_total_people,
    sd.calculated_amount_pence sunday_calculated_amount_pence
    FROM bookings b JOIN classes c ON c.id=b.class_id
    LEFT JOIN sunday_session_booking_details sd ON sd.booking_id=b.id
    WHERE b.secure_token=? AND b.status='PAID' AND b.payment_provider='SUMUP' AND b.amount_pence>0`).bind(token).first():null;
  if(!booking)return Response.redirect(new URL('/bookings.html',request.url).toString(),302);
  const asset=await env.ASSETS.fetch(new Request(new URL('/booking-confirmed.html',request.url),{method:'GET',headers:request.headers}));
  const headers=new Headers(asset.headers);
  headers.set('Cache-Control','no-store, no-cache, must-revalidate');
  headers.set('Set-Cookie',bookingConfirmedCookie('',0));
  const template=await asset.text();
  const ticketsUrl='/booking-confirmation.html?token='+encodeURIComponent(token)+'&tickets=1';
  const body=template.replace('<!--BOOKING_CONFIRMED_SUMMARY-->',bookingConfirmedSummaryHtml(booking)+`<p><a class="button secondary" href="${htmlEscape(ticketsUrl)}">View admission tickets</a></p>`);
  return new Response(body,{status:asset.status,statusText:asset.statusText,headers});
}

async function cancelBooking(request,env){
  if(!env.BOOKINGS_DB)return json({error:'Booking database is not connected.'},503);
  await ensureBookingSchema(env);
  const body=await request.json().catch(()=>null),token=clean(body?.token,160);
  if(!token)return json({error:'Secure booking token is missing.'},400);

  const booking=await env.BOOKINGS_DB.prepare(`SELECT b.*,c.starts_at FROM bookings b JOIN classes c ON c.id=b.class_id WHERE b.secure_token=?`).bind(token).first();
  if(!booking){
    const wait=await env.BOOKINGS_DB.prepare(`SELECT * FROM waiting_list WHERE secure_token=?`).bind(token).first();
    if(!wait)return json({error:'Booking not found.'},404);
    await env.BOOKINGS_DB.prepare(`UPDATE waiting_list SET status='CANCELLED' WHERE id=?`).bind(wait.id).run();
    return json({ok:true,message:'You have been removed from the waiting list. No payment was taken.'});
  }
  if(booking.payment_provider==='CLASS_PASS'&&booking.status==='CANCELLED'){
    const returned=await env.BOOKINGS_DB.prepare(`SELECT id FROM class_pass_credit_ledger WHERE idempotency_key=?`).bind(`class-pass-credit-return:${booking.id}`).first();
    return json({ok:true,idempotent:true,band:booking.cancellation_band||'',credit_returned:Boolean(returned),message:returned?'This booking was already cancelled and its class credit was returned once.':'This booking was already cancelled. No additional class credit was returned.'});
  }
  if(booking.payment_provider==='ADMISSION_REWARD'&&booking.status==='CANCELLED'){
    const restored=await env.BOOKINGS_DB.prepare(`SELECT restoration_ledger_id FROM admission_reward_booking_claims WHERE booking_id=?`).bind(booking.id).first();
    return json({ok:true,idempotent:true,band:booking.cancellation_band||'',admission_restored:Boolean(restored?.restoration_ledger_id),message:restored?.restoration_ledger_id?'This booking was already cancelled and the admission was restored once.':'This booking was already cancelled. No additional admission was restored.'});
  }
  if(!['PENDING','PAID'].includes(booking.status))return json({error:'This booking can no longer be cancelled online.'},409);
  if(booking.status==='PENDING'&&(String(booking.hold_id||'').startsWith('regular-wait-')||await env.BOOKINGS_DB.prepare(`SELECT 1 FROM complimentary_checkout_claims WHERE booking_id=? AND status='HELD' LIMIT 1`).bind(booking.id).first()))return json({error:'This payment is still being checked. Please contact Boot Scootin’ before cancelling.'},409);

  const hours=(new Date(booking.starts_at)-new Date())/3600000;
  if(booking.payment_provider==='ADMISSION_REWARD'){
    const restore=hours>=24,band=restore?'ADMISSION_REWARD_RETURN':'LATE_CANCELLATION';
    const restoreId=crypto.randomUUID(),restoreKey=`admission-reward-restore:${booking.id}`;
    const results=await env.BOOKINGS_DB.batch([
      env.BOOKINGS_DB.prepare(`UPDATE bookings SET status='CANCELLED',cancellation_requested_at=CURRENT_TIMESTAMP,cancellation_band=?,refund_status=? WHERE id=? AND status='PAID' AND payment_provider='ADMISSION_REWARD'`).bind(band,restore?'ADMISSION_REWARD_RETURNED':'NO_ADMISSION_RETURN',booking.id),
      env.BOOKINGS_DB.prepare(`INSERT OR IGNORE INTO admission_reward_ledger(id,reward_id,booking_id,class_id,amount,event_type,reason,actor_type,actor_id,idempotency_key)
        SELECT ?,claim.reward_id,b.id,b.class_id,1,'RESTORATION','Admission restored for cancellation at least 24 hours before class','MEMBER',r.member_id,?
        FROM admission_reward_booking_claims claim JOIN customer_admission_rewards r ON r.id=claim.reward_id JOIN bookings b ON b.id=claim.booking_id
        WHERE claim.booking_id=? AND claim.status='CONFIRMED' AND b.status='CANCELLED' AND ?=1`).bind(restoreId,restoreKey,booking.id,restore?1:0),
      env.BOOKINGS_DB.prepare(`UPDATE admission_reward_booking_claims SET status='RELEASED',restoration_ledger_id=(SELECT id FROM admission_reward_ledger WHERE idempotency_key=?),released_at=CURRENT_TIMESTAMP
        WHERE booking_id=? AND status='CONFIRMED' AND EXISTS(SELECT 1 FROM admission_reward_ledger WHERE idempotency_key=?)`).bind(restoreKey,booking.id,restoreKey),
      env.BOOKINGS_DB.prepare(`UPDATE booking_holds SET expires_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?`).bind(booking.hold_id),
      env.BOOKINGS_DB.prepare(`INSERT INTO audit_log(actor,action,target_type,target_id,metadata_json) VALUES(?,?,?,?,?)`).bind(booking.customer_email,'CUSTOMER_CANCELLED_ADMISSION_REWARD','booking',booking.id,JSON.stringify({band,admission_restored:restore}))
    ]);
    await reconcileClassSold(env,booking.class_id);
    const restored=restore&&Number(results?.[1]?.meta?.changes||0)===1;
    return json({ok:true,band,refund_status:restore?'ADMISSION_REWARD_RETURNED':'NO_ADMISSION_RETURN',admission_restored:restored,message:restore?'Your booking is cancelled and one complimentary admission has been restored to the original reward. Its expiry date has not changed.':'Your late cancellation is recorded. The complimentary admission has not been restored.'});
  }
  if(booking.payment_provider==='CLASS_PASS'){
    const returnCredit=hours>=24;
    const band=returnCredit?'CLASS_CREDIT_RETURN':'LATE_CANCELLATION';
    const refundStatus=returnCredit?'CLASS_CREDIT_RETURNED':'NO_CREDIT_RETURN';
    const returnKey=`class-pass-credit-return:${booking.id}`;
    const returnLedgerId=crypto.randomUUID();
    const cancellationResults=await env.BOOKINGS_DB.batch([
      env.BOOKINGS_DB.prepare(`UPDATE bookings SET status='CANCELLED',cancellation_requested_at=CURRENT_TIMESTAMP,cancellation_band=?,refund_status=? WHERE id=? AND status='PAID' AND payment_provider='CLASS_PASS'`).bind(band,refundStatus,booking.id),
      env.BOOKINGS_DB.prepare(`
        INSERT OR IGNORE INTO class_pass_credit_ledger(
          id,pass_id,member_id,booking_id,amount,event_type,reason,actor_type,actor_id,idempotency_key
        )
        SELECT ?,mp.id,mp.member_id,b.id,1,'CLASS_CREDIT_RETURN','Class credit returned for cancellation at least 24 hours before class','CUSTOMER',mp.member_id,?
        FROM bookings b JOIN member_passes mp ON mp.id=b.class_pass_id
        WHERE b.id=? AND b.status='CANCELLED' AND b.payment_provider='CLASS_PASS' AND ?=1
      `).bind(returnLedgerId,returnKey,booking.id,returnCredit?1:0),
      env.BOOKINGS_DB.prepare(`UPDATE booking_holds SET expires_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?`).bind(booking.hold_id),
      env.BOOKINGS_DB.prepare(`INSERT INTO audit_log(actor,action,target_type,target_id,metadata_json) VALUES(?,?,?,?,?)`).bind(booking.customer_email,'CUSTOMER_CANCELLED_CLASS_PASS','booking',booking.id,JSON.stringify({band,refundStatus,credit_returned:returnCredit}))
    ]);
    await reconcileClassSold(env,booking.class_id);
    const returnInserted=returnCredit&&Number(cancellationResults?.[1]?.meta?.changes||0)===1;
    if(returnInserted){
      const klass=londonDateParts(booking.starts_at);
      await sendClassPassEmailOnce(env,{key:`CLASS_PASS_CREDIT_RETURNED:${returnLedgerId}`,type:'CLASS_PASS_CREDIT_RETURNED',passId:booking.class_pass_id,bookingId:booking.id,details:{classSummary:`Your cancellation for ${klass.date} at ${klass.time} has been recorded.`}}).catch(()=>{});
    }
    return json({ok:true,band,refund_status:refundStatus,credit_returned:returnCredit,message:returnCredit?'Your booking is cancelled and one class credit has been returned to the original pass. Its expiry date has not changed.':'Your late cancellation is recorded. The class credit has not been returned.'});
  }
  const band=hours>=48?'FULL_REFUND':hours>=24?'CLASS_CREDIT':'LATE_CANCELLATION';
  const complimentary=await fullyComplimentary(env,booking);
  const refundStatus=complimentary?(hours>=24?'COMPLIMENTARY_RESTORED':'COMPLIMENTARY_USED')
    :booking.status==='PAID'?(band==='FULL_REFUND'?'REFUND_DUE':band==='CLASS_CREDIT'?'CREDIT_DUE':'REVIEW_IF_RESOLD'):'NO_PAYMENT_TAKEN';

  await env.BOOKINGS_DB.batch([
    env.BOOKINGS_DB.prepare(`UPDATE bookings SET status='CANCELLED',cancellation_requested_at=CURRENT_TIMESTAMP,cancellation_band=?,refund_status=? WHERE id=?`).bind(band,refundStatus,booking.id),
    env.BOOKINGS_DB.prepare(`UPDATE booking_holds SET expires_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?`).bind(booking.hold_id),
    env.BOOKINGS_DB.prepare(`INSERT INTO audit_log(actor,action,target_type,target_id,metadata_json) VALUES(?,?,?,?,?)`).bind(booking.customer_email,'CUSTOMER_CANCELLED','booking',booking.id,JSON.stringify({band,refundStatus}))
  ]);
  if(hours>=24&&booking.promo_code){
    const code=await env.BOOKINGS_DB.prepare(`SELECT pc.id,pc.issued_reason,e.id entitlement_id,e.campaign_id FROM promotion_codes pc LEFT JOIN complimentary_admission_entitlements e ON e.promotion_code_id=pc.id WHERE pc.code=?`).bind(booking.promo_code).first();
    if(code?.issued_reason==='COMPLIMENTARY_CLASS'&&code.entitlement_id)await env.BOOKINGS_DB.batch([
      env.BOOKINGS_DB.prepare(`DELETE FROM promotion_redemptions WHERE promotion_code_id=? AND booking_id=? AND EXISTS(SELECT 1 FROM complimentary_admission_entitlements WHERE id=? AND status='REDEEMED' AND redemption_booking_id=?)`).bind(code.id,booking.id,code.entitlement_id,booking.id),
      env.BOOKINGS_DB.prepare(`UPDATE promotion_codes SET active=1 WHERE id=? AND NOT EXISTS(SELECT 1 FROM promotion_redemptions WHERE promotion_code_id=?) AND EXISTS(SELECT 1 FROM complimentary_admission_entitlements WHERE id=? AND status='REDEEMED' AND redemption_booking_id=?)`).bind(code.id,code.id,code.entitlement_id,booking.id),
      env.BOOKINGS_DB.prepare(`UPDATE complimentary_admission_entitlements SET status='ISSUED',redemption_booking_id=NULL WHERE id=? AND status='REDEEMED' AND redemption_booking_id=?`).bind(code.entitlement_id,booking.id),
      env.BOOKINGS_DB.prepare(`INSERT INTO complimentary_admission_audit(id,campaign_id,entitlement_id,action,actor,reason,metadata_json) SELECT ?,?,?,'RESTORED',?,'Eligible booking cancellation restored the single-use admission.',? WHERE changes()=1`).bind(crypto.randomUUID(),code.campaign_id,code.entitlement_id,booking.customer_email,JSON.stringify({booking_id:booking.id}))
    ]);
  }
  await reconcileClassSold(env,booking.class_id);

  const message=complimentary?complimentaryCancellationMessage(hours>=24):band==='FULL_REFUND'
    ?'Your cancellation is recorded. A full refund or class credit is due.'
    :band==='CLASS_CREDIT'
      ?'Your cancellation is recorded. You are eligible for one class transfer or class credit.'
      :'Your late cancellation is recorded. A refund or credit is normally considered only if the place is resold or exceptional circumstances are agreed.';
  return json({ok:true,band,refund_status:refundStatus,message});
}

async function restoreAdmissionRewardForCancelledClass(env,booking,actor){
  if(booking?.payment_provider!=='ADMISSION_REWARD')return false;
  const key=`admission-reward-class-cancel:${booking.id}`,ledgerId=crypto.randomUUID();
  const results=await env.BOOKINGS_DB.batch([
    env.BOOKINGS_DB.prepare(`INSERT OR IGNORE INTO admission_reward_ledger(id,reward_id,booking_id,class_id,amount,event_type,reason,actor_type,actor_id,idempotency_key)
      SELECT ?,claim.reward_id,b.id,b.class_id,1,'RESTORATION','Admission restored because the class was cancelled','SYSTEM',?,?
      FROM admission_reward_booking_claims claim JOIN bookings b ON b.id=claim.booking_id
      WHERE claim.booking_id=? AND claim.status='CONFIRMED' AND b.status='CANCELLED'`).bind(ledgerId,actor||'HQ',key,booking.id),
    env.BOOKINGS_DB.prepare(`UPDATE admission_reward_booking_claims SET status='RELEASED',restoration_ledger_id=(SELECT id FROM admission_reward_ledger WHERE idempotency_key=?),released_at=CURRENT_TIMESTAMP
      WHERE booking_id=? AND status='CONFIRMED' AND EXISTS(SELECT 1 FROM admission_reward_ledger WHERE idempotency_key=?)`).bind(key,booking.id,key)
  ]);
  return Number(results?.[0]?.meta?.changes||0)===1;
}




async function systemHealth(request, env) {
  const access = requireAccessAdmin(request, env);
  if (access.response) return access.response;

  const result = {
    website: { status: 'ready', label: 'Public website online' },
    database: { status: 'setup', label: 'D1 database connected' },
    media: { status: 'setup', label: 'R2 media connected' },
    email: { status: 'info', label: 'Cloudflare email routing configured' },
    access: {
      status: 'ready',
      label: 'Cloudflare Access protecting HQ',
      detail: `Secure administrator session verified${access.state.email ? ` for ${access.state.email}` : ''}`
    },
    payments: { status: 'setup', label: 'SumUp Payments connected' },
    checked_at: new Date().toISOString()
  };

  let recentMemberResetFailures=0;
  try {
    if (env.BOOKINGS_DB) {
      await ensureBookingSchema(env);
      const count = await env.BOOKINGS_DB.prepare(
        `SELECT COUNT(*) total FROM sqlite_master WHERE type='table'`
      ).first();
      result.database = {
        status: Number(count?.total || 0) > 0 ? 'ready' : 'setup',
        label: Number(count?.total || 0) > 0 ? 'D1 database connected' : 'D1 database needs setup',
        detail: `${Number(count?.total || 0)} tables available`
      };
      const resetFailures=await env.BOOKINGS_DB.prepare(`SELECT COUNT(*) total FROM audit_log WHERE action='MEMBER_PASSWORD_RESET_EMAIL_FAILED' AND datetime(created_at)>=datetime('now','-24 hours')`).first().catch(()=>null);
      recentMemberResetFailures=Number(resetFailures?.total||0);
    }
  } catch (error) {
    result.database = { status: 'error', label: 'D1 database check failed', detail: error.message };
  }

  try {
    if (env.MEDIA_BUCKET) {
      await env.MEDIA_BUCKET.list({ limit: 1 });
      result.media = { status: 'ready', label: 'R2 media connected' };
    }
  } catch (error) {
    result.media = { status: 'error', label: 'R2 media check failed', detail: error.message };
  }

  const sumupCheck = await checkSumUpConnection(env);
  result.payments = sumupCheck.ready
    ? { status: 'ready', label: 'SumUp Payments connected', detail: sumupCheck.message }
    : { status: sumupCheck.status === 'setup' ? 'setup' : 'error', label: 'SumUp Payments needs attention', detail: sumupCheck.message };

  const specialEventSumupCheck = await checkSumUpConnection(env, 'SUMUP_SPECIAL_EVENTS_API_KEY');
  result.special_event_payments = specialEventSumupCheck.ready
    ? { status: 'ready', label: 'Special Events SumUp connected', detail: specialEventSumupCheck.message }
    : { status: specialEventSumupCheck.status === 'setup' ? 'setup' : 'error', label: 'Special Events SumUp needs attention', detail: specialEventSumupCheck.message };

  const emailConfigured=notificationConfig(env).emailReady&&Boolean(emailSender(env,'members'));
  result.email = recentMemberResetFailures
    ? {status:'error',label:'Member email delivery needs attention',detail:`${recentMemberResetFailures} password-reset delivery failure${recentMemberResetFailures===1?'':'s'} recorded in the last 24 hours. No recipient addresses or reset tokens are stored in this diagnostic.`}
    : {status:emailConfigured?'ready':'setup',label:emailConfigured?'Member email provider configured':'Member email provider needs setup',detail:'Password-reset delivery diagnostics contain status metadata only; recipient addresses and reset tokens are excluded.'};

  return json(result);
}



async function ensureMemberSchema(env){
  if(!env.BOOKINGS_DB) throw new Error('BOOKINGS_DB binding is missing.');

  // Core customer table. CREATE IF NOT EXISTS is harmless on the existing live DB.
  await env.BOOKINGS_DB.prepare(`CREATE TABLE IF NOT EXISTS customers (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    phone TEXT,
    marketing_consent INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`).run();

  // The live customer table predates some member fields on older deployments.
  for(const sql of [
    `ALTER TABLE customers ADD COLUMN phone TEXT`,
    `ALTER TABLE customers ADD COLUMN marketing_consent INTEGER NOT NULL DEFAULT 0`,
    `ALTER TABLE customers ADD COLUMN updated_at TEXT`
  ]){
    try{ await env.BOOKINGS_DB.prepare(sql).run(); }catch(_){}
  }

  await env.BOOKINGS_DB.prepare(`CREATE TABLE IF NOT EXISTS member_accounts (
    id TEXT PRIMARY KEY,
    customer_id TEXT NOT NULL UNIQUE REFERENCES customers(id) ON DELETE CASCADE,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    password_salt TEXT NOT NULL,
    verified_at TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`).run();

  await env.BOOKINGS_DB.prepare(`CREATE TABLE IF NOT EXISTS member_profiles (
    id TEXT PRIMARY KEY,
    customer_id TEXT UNIQUE REFERENCES customers(id) ON DELETE CASCADE,
    display_name TEXT,
    trail_rank TEXT NOT NULL DEFAULT 'First Steps',
    boot_points INTEGER NOT NULL DEFAULT 0,
    classes_attended INTEGER NOT NULL DEFAULT 0,
    current_streak INTEGER NOT NULL DEFAULT 0,
    whos_going_opt_in INTEGER NOT NULL DEFAULT 0,
    profile_visibility TEXT NOT NULL DEFAULT 'private',
    trail_identity TEXT NOT NULL DEFAULT 'trail_rider',
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`).run();

  await env.BOOKINGS_DB.prepare(`CREATE TABLE IF NOT EXISTS member_sessions (
    id TEXT PRIMARY KEY,
    member_id TEXT NOT NULL REFERENCES member_accounts(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL UNIQUE,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`).run();

  await env.BOOKINGS_DB.prepare(`CREATE TABLE IF NOT EXISTS member_email_tokens (
    id TEXT PRIMARY KEY,
    member_id TEXT NOT NULL REFERENCES member_accounts(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL UNIQUE,
    purpose TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    used_at TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`).run();

  await env.BOOKINGS_DB.prepare(`CREATE TABLE IF NOT EXISTS member_login_attempts (
    key TEXT PRIMARY KEY,
    attempts INTEGER NOT NULL DEFAULT 0,
    window_started_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    blocked_until TEXT
  )`).run();

  // Compatibility migrations if an earlier preview created partial member tables.
  const migrations = [
    `ALTER TABLE member_accounts ADD COLUMN customer_id TEXT`,
    `ALTER TABLE member_accounts ADD COLUMN email TEXT`,
    `ALTER TABLE member_accounts ADD COLUMN password_hash TEXT`,
    `ALTER TABLE member_accounts ADD COLUMN password_salt TEXT`,
    `ALTER TABLE member_accounts ADD COLUMN verified_at TEXT`,
    `ALTER TABLE member_accounts ADD COLUMN updated_at TEXT`,
    `ALTER TABLE member_profiles ADD COLUMN customer_id TEXT`,
    `ALTER TABLE member_profiles ADD COLUMN display_name TEXT`,
    `ALTER TABLE member_profiles ADD COLUMN trail_rank TEXT NOT NULL DEFAULT 'First Steps'`,
    `ALTER TABLE member_profiles ADD COLUMN boot_points INTEGER NOT NULL DEFAULT 0`,
    `ALTER TABLE member_profiles ADD COLUMN classes_attended INTEGER NOT NULL DEFAULT 0`,
    `ALTER TABLE member_profiles ADD COLUMN current_streak INTEGER NOT NULL DEFAULT 0`,
    `ALTER TABLE member_profiles ADD COLUMN birthday_visible INTEGER NOT NULL DEFAULT 0`,
    `ALTER TABLE member_profiles ADD COLUMN trail_identity TEXT NOT NULL DEFAULT 'trail_rider'`,
    `ALTER TABLE member_profiles ADD COLUMN is_paused INTEGER NOT NULL DEFAULT 0`,
    `ALTER TABLE member_email_tokens ADD COLUMN purpose TEXT`,
    `ALTER TABLE member_email_tokens ADD COLUMN used_at TEXT`
  ];
  for(const sql of migrations){
    try{ await env.BOOKINGS_DB.prepare(sql).run(); }catch(_){}
  }

  for(const sql of [
    `CREATE UNIQUE INDEX IF NOT EXISTS idx_member_accounts_email ON member_accounts(email)`,
    `CREATE UNIQUE INDEX IF NOT EXISTS idx_member_sessions_token ON member_sessions(token_hash)`,
    `CREATE INDEX IF NOT EXISTS idx_member_tokens_token ON member_email_tokens(token_hash)`
  ]){
    try{ await env.BOOKINGS_DB.prepare(sql).run(); }catch(_){}
  }
}

async function memberRegister(request,env){
  let stage='START';
  try{
    stage='SCHEMA';
    await ensureMemberSchema(env);
    if(!sameOriginWrite(request)) return json({error:'This request could not be verified. Please refresh the page and try again.'},403);
    const body=await request.json().catch(()=>null);
    if(!body) return json({error:'Please complete the registration form.'},400);

    const first=clean(body.first_name,60), last=clean(body.last_name,80);
    const name=clean(`${first} ${last}`.trim(),120);
    const email=clean(body.email,160).toLowerCase();
    const phone=clean(body.phone,30);
    const password=String(body.password||'');
    const marketing=body.marketing_consent?1:0;
    const trailIdentity=['cowgirl','cowboy','trail_rider'].includes(clean(body.trail_identity,30)) ? clean(body.trail_identity,30) : 'trail_rider';

    if(!first||!last||!emailOk(email)) return json({error:'Please enter your first name, surname and a valid email address.'},400);
    if(!passwordValid(password)) return json({error:'Use a password of at least 10 characters containing letters and a number.'},400);

    stage='LOOKUP_ACCOUNT';
    const existing=await env.BOOKINGS_DB.prepare(`SELECT id,customer_id,verified_at,access_state,auth_generation FROM member_accounts WHERE lower(email)=lower(?)`).bind(email).first();
    if(existing?.access_state==='REVOKED')return json({error:'Login access is revoked. Contact Boot Scootin’ for an account review.'},403);
    if(existing?.verified_at) return json({error:'An account already exists for this email. Please log in instead, or use Forgotten your password.'},409);

    stage='LOOKUP_CUSTOMER';
    let customer;
    try{customer=await resolveCustomerIdentity(env,{email,name,phone,marketingConsent:marketing,source:'MEMBER_VERIFICATION'});}
    catch(error){
      if(['CUSTOMER_IDENTITY_AMBIGUOUS','CUSTOMER_IDENTITY_CONFLICT'].includes(error?.code||error?.message))return json({error:'This email matches conflicting customer records. We cannot safely link an account automatically; please contact Boot Scootin’.',code:'MEMBER_IDENTITY_REVIEW_REQUIRED'},409);
      throw error;
    }
    if(existing?.customer_id&&existing.customer_id!==customer.id){
      return json({error:'This account and customer identity do not agree. We cannot relink them automatically; please contact Boot Scootin’.',code:'MEMBER_IDENTITY_REVIEW_REQUIRED'},409);
    }
    const customerAccount=await env.BOOKINGS_DB.prepare(`SELECT id FROM member_accounts WHERE customer_id=? LIMIT 1`).bind(customer.id).first();
    if(customerAccount&&customerAccount.id!==existing?.id){
      return json({error:'This customer is already linked to another member account. Please contact Boot Scootin’ rather than creating a second login.',code:'MEMBER_IDENTITY_REVIEW_REQUIRED'},409);
    }

    stage='PASSWORD_SALT';
    const salt=randomHex(16);
    stage='PASSWORD_HASH';
    const hash=await passwordHash(password,salt);
    const memberId=existing?.id||crypto.randomUUID();

    stage='SAVE_ACCOUNT';
    if(existing){
      const saved=await env.BOOKINGS_DB.prepare(`UPDATE member_accounts SET customer_id=?,email=?,password_hash=?,password_salt=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND access_state='ACTIVE' AND auth_generation=?`)
        .bind(customer.id,email,hash,salt,memberId,existing.auth_generation).run();
      if(!Number(saved.meta?.changes))return json({error:'Account access changed. Please contact Boot Scootin’.'},409);
    }else{
      await env.BOOKINGS_DB.prepare(`INSERT INTO member_accounts(id,customer_id,email,password_hash,password_salt) VALUES(?,?,?,?,?)`)
        .bind(memberId,customer.id,email,hash,salt).run();
    }

    stage='SAVE_PROFILE';
    await env.BOOKINGS_DB.prepare(`INSERT OR IGNORE INTO member_profiles(id,customer_id,display_name,trail_identity) VALUES(?,?,?,?)`)
      .bind(crypto.randomUUID(),customer.id,first,trailIdentity).run();
    await env.BOOKINGS_DB.prepare(`UPDATE member_profiles SET display_name=?,trail_identity=?,updated_at=CURRENT_TIMESTAMP WHERE customer_id=?`)
      .bind(first,trailIdentity,customer.id).run();

    stage='VERIFY_TOKEN';
    const token=await createMemberEmailToken(env,memberId,'VERIFY',24);
    const verifyUrl=`${new URL(request.url).origin}/member-hub.html?verify=${encodeURIComponent(token)}`;
    const html=brandedEmailHtml({
      greeting:`Hi ${first},`,
      heading:'Verify your Boot Scootin’ account',
      paragraphs:[
        'Welcome to My Boot Scootin’. Verify your email to activate your secure member login.',
        'This verification link expires in 24 hours.'
      ],
      buttons:[{label:'Verify my email',href:verifyUrl}]
    });
    const text=`Hi ${first},\n\nVerify your Boot Scootin’ account:\n${verifyUrl}\n\nThis link expires in 24 hours.`;
    const emailResult=await sendTransactionalEmail(env,email,'Verify your Boot Scootin’ member account',html,text,'members').catch(()=>null);

    // HQ copy: every new member registration is surfaced to Nora as well.
    const adminEmail=clean(env.ADMIN_EMAIL || env.MEMBERS_NOTIFY_EMAIL || 'nora@bootscootinlinedancing.co.uk',254).toLowerCase();
    if(emailOk(adminEmail)){
      const adminText=`New Boot Scootin’ member registration.\n\nName: ${name}\nEmail: ${email}\nPhone: ${phone||'Not supplied'}\nTrail identity: ${trailIdentity}\n\nAny safely linked customer history and loyalty will remain attached after verification.`;
      const adminHtml=`<div style="font-family:Arial,sans-serif;line-height:1.6"><h2>New member registration</h2><p><strong>${name}</strong><br>${email}<br>${phone||'No phone supplied'}</p><p>Any safely linked customer history and loyalty remains attached after verification.</p><p><a href="https://bootscootinlinedancing.co.uk/ranch">Open HQ</a></p></div>`;
      await sendTransactionalEmail(env,adminEmail,`New member registration — ${name}`,adminHtml,adminText,'members').catch(()=>null);
    }

    return json({
      ok:true,
      message: emailResult
        ? 'Account created. Check your email to verify it before logging in.'
        : 'Account created. Your verification email could not be sent yet — please contact Boot Scootin’ if it does not arrive.'
    },201);
  }catch(error){
    const detail=clean(error?.message||error,400);
    if(stage==='SAVE_ACCOUNT'&&/(?:unique|constraint)/i.test(detail)){
      return json({
        error:'A member account was already linked while this registration was being processed. Please log in or use Forgotten your password.',
        code:'MEMBER_ACCOUNT_ALREADY_LINKED'
      },409);
    }
    return json({
      error:'We could not create your member account yet. Please try again.',
      detail,
      code:`MEMBER_REGISTER_${stage}${error?.message?.startsWith?.('EMAIL_TOKEN_')?'_'+error.message:''}`
    },500);
  }
}
async function memberVerify(request,env){
  await ensureMemberSchema(env);
  const body=await request.json().catch(()=>null); const token=String(body?.token||'');
  if(!token) return json({error:'The verification link is incomplete.'},400);
  const hash=await memberSha256Hex(token);
  const row=await env.BOOKINGS_DB.prepare(`SELECT t.* FROM member_email_tokens t JOIN member_accounts a ON a.id=t.member_id AND a.access_state='ACTIVE' AND a.auth_generation=t.auth_generation WHERE t.token_hash=? AND purpose='VERIFY' AND used_at IS NULL AND julianday(expires_at)>julianday('now')`).bind(hash).first();
  if(!row) return json({error:'This verification link has expired or has already been used.'},400);
  const verified=await env.BOOKINGS_DB.batch([
    env.BOOKINGS_DB.prepare(`UPDATE member_accounts SET verified_at=COALESCE(verified_at,CURRENT_TIMESTAMP),updated_at=CURRENT_TIMESTAMP
      WHERE id=? AND access_state='ACTIVE' AND auth_generation=? AND EXISTS(SELECT 1 FROM member_email_tokens WHERE id=? AND used_at IS NULL AND julianday(expires_at)>julianday('now'))`)
      .bind(row.member_id,row.auth_generation,row.id),
    env.BOOKINGS_DB.prepare(`UPDATE member_email_tokens SET used_at=CURRENT_TIMESTAMP WHERE id=?`).bind(row.id)
  ]);
  if(!Number(verified[0].meta?.changes))return json({error:'Verification is no longer valid.'},409);
  await env.BOOKINGS_DB.prepare(`
    UPDATE customer_email_identities SET verified_at=COALESCE(verified_at,CURRENT_TIMESTAMP)
    WHERE normalized_email=(SELECT lower(trim(email)) FROM member_accounts WHERE id=?)
      AND customer_id=(SELECT customer_id FROM member_accounts WHERE id=?) AND status='ACTIVE'
  `).bind(row.member_id,row.member_id).run().catch(()=>{});
  return json({ok:true,message:'Email verified. You can now log in.'});
}
async function memberLogin(request,env){
  await ensureMemberSchema(env);
  if(!sameOriginWrite(request)) return json({error:'This request could not be verified.'},403);
  const body=await request.json().catch(()=>null); const email=clean(body?.email,160).toLowerCase(), password=String(body?.password||'');
  if(!emailOk(email)||!password) return json({error:'Enter your email and password.'},400);
  const account=await env.BOOKINGS_DB.prepare(`SELECT * FROM member_accounts WHERE lower(email)=lower(?)`).bind(email).first();
  if(!account||account.access_state!=='ACTIVE') return json({error:'Email or password is incorrect, or login access is unavailable.'},401);
  const hash=await passwordHash(password,account.password_salt);
  if(hash!==account.password_hash) return json({error:'Email or password is incorrect.'},401);
  if(!account.verified_at) return json({error:'Please verify your email before logging in.'},403);
  await env.BOOKINGS_DB.prepare(`DELETE FROM member_sessions WHERE member_id=? OR expires_at<=CURRENT_TIMESTAMP`).bind(account.id).run().catch(()=>{});
  const token=await createMemberSession(env,account.id,account.auth_generation);
  const response=json({ok:true,message:'Welcome back.'});
  response.headers.set('Set-Cookie',memberCookieHeader(token));
  return response;
}
async function memberLogout(request,env){
  await ensureMemberSchema(env);
  const token=memberCookie(request);
  if(token){const hash=await memberSha256Hex(token); await env.BOOKINGS_DB.prepare(`DELETE FROM member_sessions WHERE token_hash=?`).bind(hash).run().catch(()=>{});}
  const response=json({ok:true}); response.headers.set('Set-Cookie',memberCookieHeader('',0)); return response;
}
async function memberForgot(request,env){
  await ensureMemberSchema(env);
  const body=await request.json().catch(()=>null); const email=clean(body?.email,160).toLowerCase();
  const generic=json({ok:true,message:'If an account exists for that email, a reset link has been sent.'});
  if(!emailOk(email)) return generic;
  const account=await env.BOOKINGS_DB.prepare(`SELECT a.id,c.name FROM member_accounts a JOIN customers c ON c.id=a.customer_id WHERE lower(a.email)=lower(?) AND a.verified_at IS NOT NULL AND a.access_state='ACTIVE'`).bind(email).first();
  if(!account) return generic;
  const token=await createMemberEmailToken(env,account.id,'RESET',2);
  const resetUrl=`${new URL(request.url).origin}/member-hub.html?reset=${encodeURIComponent(token)}`;
  const first=String(account.name||'there').split(/\s+/)[0];
  const html=brandedEmailHtml({
    greeting:`Hi ${first},`,
    heading:'Reset your Boot Scootin’ password',
    paragraphs:['Use the secure link below to choose a new password.','This link expires in 2 hours.'],
    buttons:[{label:'Reset password',href:resetUrl}]
  });
  const deliveryKey=`member-reset:${await memberSha256Hex(token)}`;
  try{
    const delivered=await sendTransactionalEmail(env,email,'Reset your Boot Scootin’ password',html,`Reset your password:\n${resetUrl}\n\nThis link expires in 2 hours.`,'members',{idempotencyKey:deliveryKey});
    if(delivered?.skipped)throw new Error('EMAIL_PROVIDER_NOT_CONFIGURED');
  }catch(error){
    const message=String(error?.message||error||'');
    const providerStatus=Number(message.match(/HTTP\s+(\d{3})/i)?.[1]||0)||null;
    const category=/NOT_CONFIGURED|not configured/i.test(message)?'CONFIGURATION':/connection|fetch|network/i.test(message)?'CONNECTION':providerStatus?'PROVIDER_REJECTED':'UNKNOWN';
    console.error('MEMBER_PASSWORD_RESET_EMAIL_FAILED',{category,provider_status:providerStatus});
    await env.BOOKINGS_DB.prepare(`INSERT INTO audit_log(actor,action,target_type,target_id,metadata_json) VALUES('SYSTEM','MEMBER_PASSWORD_RESET_EMAIL_FAILED','member_account',?,?)`)
      .bind(account.id,JSON.stringify({category,provider_status:providerStatus})).run().catch(()=>{});
  }
  return generic;
}
async function memberReset(request,env){
  await ensureMemberSchema(env);
  const body=await request.json().catch(()=>null); const token=String(body?.token||''), password=String(body?.password||'');
  if(!token||!passwordValid(password)) return json({error:'Use a password of at least 10 characters containing letters and a number.'},400);
  const hash=await memberSha256Hex(token);
  const row=await env.BOOKINGS_DB.prepare(`SELECT t.* FROM member_email_tokens t JOIN member_accounts a ON a.id=t.member_id AND a.access_state='ACTIVE' AND a.auth_generation=t.auth_generation WHERE t.token_hash=? AND purpose='RESET' AND used_at IS NULL AND julianday(expires_at)>julianday('now')`).bind(hash).first();
  if(!row) return json({error:'This reset link has expired or has already been used.'},400);
  const salt=randomHex(16), passHash=await passwordHash(password,salt);
  const reset=await env.BOOKINGS_DB.batch([
    env.BOOKINGS_DB.prepare(`UPDATE member_accounts SET password_hash=?,password_salt=?,auth_generation=auth_generation+1,updated_at=CURRENT_TIMESTAMP
      WHERE id=? AND access_state='ACTIVE' AND auth_generation=? AND EXISTS(SELECT 1 FROM member_email_tokens WHERE id=? AND used_at IS NULL AND julianday(expires_at)>julianday('now'))`)
      .bind(passHash,salt,row.member_id,row.auth_generation,row.id),
    env.BOOKINGS_DB.prepare(`UPDATE member_email_tokens SET used_at=CURRENT_TIMESTAMP WHERE id=?`).bind(row.id),
    env.BOOKINGS_DB.prepare(`DELETE FROM member_sessions WHERE member_id=? AND auth_generation<=?`).bind(row.member_id,row.auth_generation)
  ]);
  if(!Number(reset[0].meta?.changes))return json({error:'Reset is no longer valid.'},409);
  return json({ok:true,message:'Password updated. You can now log in.'});
}
async function memberMe(request,env){
  await ensureMemberSchema(env);
  const session=await memberSession(request,env);
  if(!session) return json({authenticated:false},401);

  const loyalty=await loyaltySummary(env,session.email,session.customer_id);
  const bookings=await env.BOOKINGS_DB.prepare(`
    SELECT b.reference,b.status,b.amount_pence,b.paid_at,b.ticket_type,b.ticket_entry_time,b.ticket_product_code,b.ticket_product_label,b.ticket_unit_price_pence,b.ticket_starts_at,b.ticket_ends_at,b.ticket_entry_at,c.title,c.starts_at,c.venue
    FROM bookings b LEFT JOIN classes c ON c.id=b.class_id
    WHERE b.customer_id=? OR (b.customer_id IS NULL AND lower(trim(b.customer_email))=?)
    ORDER BY b.created_at DESC LIMIT 12
  `).bind(session.customer_id,normalizedCustomerEmail(session.email)).all();
  const orders=await env.BOOKINGS_DB.prepare(`
    SELECT reference,design,fit,size,quantity,amount_pence,status,fulfilment_method,fulfilment_status,created_at
    FROM merch_orders WHERE lower(customer_email)=lower(?) ORDER BY created_at DESC LIMIT 12
  `).bind(session.email).all();
  const crm=await env.BOOKINGS_DB.prepare(`SELECT birthday FROM customer_crm_profiles WHERE lower(customer_key)=lower(?)`).bind(session.email).first().catch(()=>null);
  let admissionRewards={rewards:[],classes:[]};
  try{admissionRewards=await memberAdmissionRewards(env,session,{includeClasses:true});}
  catch(error){if(!String(error?.message||error).includes('no such table: admission_reward_'))throw error;}

  // Member totals are derived from genuine live activity, never preview/demo figures.
  const classesAttended=await uniqueAttendanceCountForCustomer(env,session.customer_id,session.email).catch(()=>0);
  const bootPoints=classesAttended*10;
  const rank=classesAttended>=100?'Boot Scootin’ Legend':
             classesAttended>=75?'Dance Floor Favourite':
             classesAttended>=50?'Country Soul':
             classesAttended>=25?'Honky Tonk Hero':
             classesAttended>=10?'Trail Rider':
             classesAttended>=5?'Rookie Rider':'First Steps';

  // Keep the stored profile aligned with real activity so old preview/test values self-heal.
  await env.BOOKINGS_DB.prepare(`
    UPDATE member_profiles
    SET trail_rank=?,boot_points=?,classes_attended=?,current_streak=0,updated_at=CURRENT_TIMESTAMP
    WHERE customer_id=?
  `).bind(rank,bootPoints,classesAttended,session.customer_id).run().catch(()=>{});

  const currentInstant=new Date();
  return json({authenticated:true,member:{
    id:session.member_id,email:session.email,name:session.name,display_name:session.display_name||String(session.name||'').split(/\s+/)[0],
    phone:session.phone||'',birthday:crm?.birthday||'',birthday_visible:Boolean(session.birthday_visible),marketing_consent:Boolean(session.marketing_consent),
    trail_identity:['cowgirl','cowboy','trail_rider'].includes(session.trail_identity)?session.trail_identity:'trail_rider',
    trail_rank:rank,boot_points:bootPoints,classes_attended:classesAttended,current_streak:0,dances_learned:0,is_paused:Boolean(session.is_paused)
  },loyalty,admission_rewards:admissionRewards.rewards,admission_reward_classes:admissionRewards.classes,
    bookings:(bookings.results||[]).map(row=>withClassCalendarStatus(row,currentInstant)),orders:orders.results||[]});
}
async function memberProfileUpdate(request,env){
  await ensureMemberSchema(env);
  const session=await memberSession(request,env);
  if(!session) return json({error:'Please log in again to update your profile.'},401);
  if(!sameOriginWrite(request)) return json({error:'This profile update could not be verified.'},403);
  const body=await request.json().catch(()=>null); if(!body) return json({error:'Profile details could not be read.'},400);
  const name=clean(body.name,120), email=clean(body.email,160).toLowerCase(), phone=clean(body.phone,30), birthday=clean(body.birthday,10);
  const trailIdentity=['cowgirl','cowboy','trail_rider'].includes(clean(body.trail_identity,30)) ? clean(body.trail_identity,30) : 'trail_rider';
  const birthdayVisible=body.birthday_visible?1:0, marketing=body.marketing_consent?1:0;
  if(!name||!emailOk(email)) return json({error:'Enter your name and a valid email address.'},400);
  if(birthday && !dateOk(birthday)) return json({error:'Enter a valid birthday.'},400);
  if(email!==String(session.email||'').toLowerCase()){
    return json({error:'Email changes require verified identity confirmation. Contact Boot Scootin’ to change your login email safely; historical booking details will remain unchanged.'},409);
  }
  await env.BOOKINGS_DB.batch([
    env.BOOKINGS_DB.prepare(`UPDATE customers SET name=?,email=?,phone=?,marketing_consent=?,updated_at=CURRENT_TIMESTAMP WHERE id=?`).bind(name,email,phone,marketing,session.customer_id),
    env.BOOKINGS_DB.prepare(`UPDATE member_accounts SET email=?,updated_at=CURRENT_TIMESTAMP WHERE id=?`).bind(email,session.member_id),
    env.BOOKINGS_DB.prepare(`UPDATE member_profiles SET display_name=?,birthday_visible=?,trail_identity=? WHERE customer_id=?`).bind(name.split(/\s+/)[0]||name,birthdayVisible,trailIdentity,session.customer_id),
    env.BOOKINGS_DB.prepare(`INSERT INTO customer_crm_profiles(customer_key,birthday) VALUES(?,?) ON CONFLICT(customer_key) DO UPDATE SET birthday=excluded.birthday,updated_at=CURRENT_TIMESTAMP`).bind(email,birthday||null)
  ]);
  return json({ok:true,message:'Your member profile has been updated.'});
}


async function memberExport(request,env){
  await ensureMemberSchema(env);
  const session=await memberSession(request,env);
  if(!session) return json({error:'Please log in again to download your data.'},401);
  const meResponse=await memberMe(request,env);
  const me=await meResponse.json().catch(()=>({}));
  const payload={
    exported_at:new Date().toISOString(),
    account:{name:session.name,email:session.email,phone:session.phone||'',display_name:session.display_name||'',trail_identity:session.trail_identity||'trail_rider',is_paused:Boolean(session.is_paused)},
    member:me.member||{},loyalty:me.loyalty||{},bookings:me.bookings||[],orders:me.orders||[]
  };
  return new Response(JSON.stringify(payload,null,2),{status:200,headers:{'content-type':'application/json; charset=utf-8','content-disposition':'attachment; filename="boot-scootin-member-data.json"','cache-control':'no-store'}});
}
async function memberPause(request,env){
  await ensureMemberSchema(env);
  const session=await memberSession(request,env);
  if(!session) return json({error:'Please log in again to change your account status.'},401);
  if(!sameOriginWrite(request)) return json({error:'This account change could not be verified.'},403);
  const body=await request.json().catch(()=>({}));
  const paused=body?.paused?1:0;
  await env.BOOKINGS_DB.prepare(`UPDATE member_profiles SET is_paused=?,updated_at=CURRENT_TIMESTAMP WHERE customer_id=?`).bind(paused,session.customer_id).run();
  return json({ok:true,paused:Boolean(paused),message:paused?'Your member profile is paused. Your progress is kept safely.':'Your member profile is active again.'});
}

async function customerPortalLink(request,env){
  if(!env.BOOKINGS_DB)return json({error:'Booking database is not connected.'},503);
  await ensureBookingSchema(env);
  const body=await request.json().catch(()=>null);
  const reference=clean(body?.reference,120),email=clean(body?.email,160).toLowerCase();
  if(!reference||!emailOk(email))return json({error:'Enter a valid booking reference and email address.'},400);

  let booking=await env.BOOKINGS_DB.prepare(`SELECT * FROM bookings WHERE reference=? AND lower(customer_email)=?`).bind(reference,email).first();
  if(!booking)return json({error:'We could not find a booking matching those details.'},404);

  let customerToken=booking.customer_token;
  if(!customerToken){
    customerToken=crypto.randomUUID()+crypto.randomUUID().replaceAll('-','');
    await env.BOOKINGS_DB.prepare(`UPDATE bookings SET customer_token=? WHERE lower(customer_email)=?`).bind(customerToken,email).run();
  }else{
    await env.BOOKINGS_DB.prepare(`UPDATE bookings SET customer_token=? WHERE lower(customer_email)=? AND (customer_token IS NULL OR customer_token='')`).bind(customerToken,email).run();
  }
  return json({ok:true,customer_token:customerToken});
}

async function customerPortal(request,env,url){
  if(!env.BOOKINGS_DB)return json({error:'Booking database is not connected.'},503);
  await ensureBookingSchema(env);
  const token=clean(url.searchParams.get('token'),180);
  if(!token)return json({error:'Secure customer token is missing.'},400);

  const owner=await env.BOOKINGS_DB.prepare(`SELECT customer_email,customer_name FROM bookings WHERE customer_token=? LIMIT 1`).bind(token).first();
  if(!owner)return json({error:'This secure booking link is invalid or has expired.'},404);

  const {results}=await env.BOOKINGS_DB.prepare(`
    SELECT b.*,c.title class_title,c.starts_at,c.ends_at,c.venue,c.location,
      EXISTS(SELECT 1 FROM attendance a WHERE a.booking_id=b.id) attended
    FROM bookings b JOIN classes c ON c.id=b.class_id
    WHERE lower(b.customer_email)=lower(?)
    ORDER BY c.starts_at DESC
  `).bind(owner.customer_email).all();

  const currentInstant=new Date();
  const now=currentInstant.getTime();
  const decorate=b=>{
    const hours=(new Date(b.starts_at)-new Date())/3600000;
    return {
      ...withClassCalendarStatus(b,currentInstant),
      can_cancel:['PENDING','PAID'].includes(b.status)&&new Date(b.starts_at).getTime()>now,
      payment_label:b.status==='PAID'?'Paid':b.status==='REFUNDED'?'Refunded':b.payment_provider==='MANUAL'?'To be confirmed':b.status,
      cancellation_guidance:hours>=48?'Full refund or class credit available.':hours>=24?'Transfer or class credit available.':'Late-cancellation terms apply.'
    };
  };
  const upcoming=results.filter(b=>!classCalendarStatus(b.starts_at,currentInstant).is_past&&!['CANCELLED','REFUNDED','FAILED'].includes(b.status)).map(decorate);
  const history=results.filter(b=>!upcoming.some(u=>u.id===b.id)).map(decorate);
  const attendedRows=results.filter(b=>Number(b.attended)===1);
  const attended=attendedRows.length;
  const loyaltyProgress=attended%9;
  const paidSpend=results.filter(b=>b.status==='PAID').reduce((sum,b)=>sum+Number(b.amount_pence||0),0);
  const refunded=results.filter(b=>b.status==='REFUNDED').reduce((sum,b)=>sum+Number(b.amount_pence||0),0);
  const profile=await env.BOOKINGS_DB.prepare(`SELECT birthday FROM customer_crm_profiles WHERE lower(customer_key)=lower(?)`).bind(owner.customer_email).first().catch(()=>null);
  const rewardsResult=await env.BOOKINGS_DB.prepare(`
    SELECT pc.code,pc.issued_reason,pc.issued_at,pc.expires_at,pc.max_uses,pc.active,
      p.name,p.discount_type,p.discount_value,
      (SELECT COUNT(*) FROM promotion_redemptions pr WHERE pr.promotion_code_id=pc.id) uses
    FROM promotion_codes pc JOIN promotions p ON p.id=pc.promotion_id
    WHERE lower(pc.customer_email)=lower(?)
    ORDER BY pc.issued_at DESC
  `).bind(owner.customer_email).all().catch(()=>({results:[]}));
  const rewards=(rewardsResult.results||[]).map(r=>({
    ...r,
    available:Number(r.active)===1&&Number(r.uses||0)<Number(r.max_uses||1)&&(!r.expires_at||new Date(r.expires_at).getTime()>now),
    label:r.discount_type==='FREE'?'Free class':r.discount_type==='PERCENT'?`${Number(r.discount_value||0)}% off`:`£${(Number(r.discount_value||0)/100).toFixed(2)} off`
  }));
  const birthday=profile?.birthday||null;
  const birthdayMd=birthday?String(birthday).slice(5,10):'';
  const birthdayDancer=Boolean(birthdayMd&&attendedRows.some(b=>String(b.starts_at||'').slice(5,10)===birthdayMd));
  const achievements=[
    {id:'first_steps',title:'First Steps',description:'Attend your first Boot Scootin’ class.',earned:attended>=1,icon:'🥾'},
    {id:'regular',title:'Boot Scootin’ Regular',description:'Attend 10 classes.',earned:attended>=10,icon:'⭐'},
    {id:'trailblazer',title:'Trailblazer',description:'Attend 25 classes.',earned:attended>=25,icon:'🤠'},
    {id:'legend',title:'Boot Scootin’ Legend',description:'Attend 100 classes.',earned:attended>=100,icon:'🏆'},
    {id:'birthday_dancer',title:'Birthday Dancer',description:'Dance with us on your birthday.',earned:birthdayDancer,icon:'🎂'}
  ];
  const lastAttended=attendedRows.map(b=>new Date(b.starts_at).getTime()).filter(Number.isFinite).sort((a,b)=>b-a)[0]||0;
  const daysSince=lastAttended?Math.floor((now-lastAttended)/86400000):null;
  const health=!attended?'New':daysSince<=30?'Active':daysSince<=56?'At risk':'Inactive';

  return json({
    customer_name:owner.customer_name,
    customer_email:owner.customer_email,
    upcoming,history,rewards,achievements,
    profile:{birthday,health},
    summary:{
      upcoming:upcoming.length,
      attended,
      loyalty_progress:loyaltyProgress,
      reward_ready:attended>0&&attended%9===0,
      rewards_available:rewards.filter(r=>r.available).length,
      lifetime_spend_pence:Math.max(0,paidSpend),
      refunded_pence:refunded
    }
  });
}

async function bookingCalendar(request,env,url){
  if(!env.BOOKINGS_DB)return new Response('Booking database is not connected.',{status:503});
  await ensureBookingSchema(env);
  const token=clean(url.searchParams.get('token'),180);
  const b=await env.BOOKINGS_DB.prepare(`SELECT b.reference,b.customer_name,c.title,c.starts_at,c.ends_at,c.venue,c.location FROM bookings b JOIN classes c ON c.id=b.class_id WHERE b.secure_token=?`).bind(token).first();
  if(!b)return new Response('Booking not found.',{status:404});

  const icsDate=value=>new Date(value).toISOString().replace(/[-:]/g,'').replace(/\.\d{3}Z$/,'Z');
  const end=b.ends_at||new Date(new Date(b.starts_at).getTime()+3600000).toISOString();
  const safe=value=>String(value||'').replace(/\\/g,'\\\\').replace(/,/g,'\\,').replace(/;/g,'\\;').replace(/\n/g,'\\n');
  const ics=[
    'BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//Boot Scootin Line Dancing//Bookings//EN',
    'CALSCALE:GREGORIAN','METHOD:PUBLISH','BEGIN:VEVENT',
    `UID:${safe(b.reference)}@bootscootinlinedancing.co.uk`,
    `DTSTAMP:${icsDate(new Date())}`,
    `DTSTART:${icsDate(b.starts_at)}`,
    `DTEND:${icsDate(end)}`,
    `SUMMARY:${safe(b.title)}`,
    `LOCATION:${safe(`${b.venue}, ${b.location}`)}`,
    `DESCRIPTION:${safe(`Boot Scootin' booking ${b.reference} for ${b.customer_name}.`)}`,
    'END:VEVENT','END:VCALENDAR'
  ].join('\r\n');
  return new Response(ics,{headers:{'Content-Type':'text/calendar; charset=utf-8','Content-Disposition':`attachment; filename="${b.reference}.ics"`}});
}

function validatedSocialProfileUrl(value){
  const raw=clean(value,500);
  if(!raw)return '';
  try{
    const parsed=new URL(raw);
    if(!['http:','https:'].includes(parsed.protocol) || !parsed.hostname || !parsed.hostname.includes('.'))return '';
    if(parsed.username||parsed.password)return '';
    return parsed.toString();
  }catch{return ''}
}

async function moonshineJoinRequest(request,env){
  if(request.method!=='POST')return json({error:'Method not allowed.'},405);
  const body=await request.json().catch(()=>null);
  if(!body)return json({error:'The join request could not be read.'},400);
  if(clean(body.website,80))return json({ok:true,message:'Your request has been received.'},202);
  const name=clean(body.name,100),email=clean(body.email,160).toLowerCase(),socialUrl=validatedSocialProfileUrl(body.social_profile_url);
  const about=clean(body.about,2000),found=clean(body.found,100),rulesAccepted=body.rules_accepted===true;
  if(!name||!emailOk(email)||!about||!found||!rulesAccepted)return json({error:'Please complete every field and accept the community rules.'},400);
  if(!socialUrl)return json({error:'Please paste a complete social media profile link beginning with http:// or https://.'},400);

  const recipient='hello@bootscootinlinedancing.co.uk';
  const subject=`Moonshine community join request — ${name}`;
  const text=`MOONSHINE & GOOD TIMES GANG — JOIN REQUEST\n\nName: ${name}\nEmail: ${email}\nSocial media profile: ${socialUrl}\nHow they found Boot Scootin’: ${found}\n\nAbout them:\n${about}\n\nThe applicant confirmed that they agree to follow the community rules.\n\nPlease review their social media profile before sending any private community invitation.`;
  const html=`<div style="font-family:Arial,sans-serif;line-height:1.6;color:#1a1111"><h2>Moonshine community join request</h2><p><strong>Name:</strong> ${htmlEscape(name)}<br><strong>Email:</strong> ${htmlEscape(email)}<br><strong>Social media profile:</strong> <a href="${htmlEscape(socialUrl)}">${htmlEscape(socialUrl)}</a><br><strong>How they found Boot Scootin’:</strong> ${htmlEscape(found)}</p><p><strong>About them:</strong><br>${htmlEscape(about).replace(/\n/g,'<br>')}</p><p>The applicant confirmed that they agree to follow the community rules.</p><p><strong>Review the social profile before sending any private community invitation.</strong></p></div>`;
  try{
    const result=await sendTransactionalEmail(env,recipient,subject,html,text,'general',{replyTo:email});
    if(result?.skipped)return json({error:'The join-request email service is temporarily unavailable. Please try again later.'},503);
    return json({ok:true,message:'Your request has been sent to Nora for review.'},201);
  }catch(error){
    console.error('MOONSHINE_JOIN_REQUEST_EMAIL_ERROR',error?.stack||error);
    return json({error:'Your request could not be sent right now. Please try again later.'},502);
  }
}


async function privateEventInquiry(request, env) {
  if (!env.BOOKINGS_DB) return json({ error:'The inquiry service is temporarily unavailable.' },503);
  await ensureBookingSchema(env);
  const b = await request.json().catch(()=>null);
  if (!b) return json({ error:'The inquiry could not be read.' },400);
  if (clean(b.website,80)) return json({ ok:true, reference:'BS-PRIVATE' },201);
  const name=clean(b.customer_name,100), email=clean(b.customer_email,160).toLowerCase(), phone=clean(b.customer_phone,30);
  const type=clean(b.event_type,60), preferred=clean(b.preferred_date,10), address=clean(b.venue_address,300), postcode=clean(b.venue_postcode,16).toUpperCase();
  const guests=Math.max(1,Math.min(5000,Number(b.guest_count)||0));
  if(!name||!emailOk(email)||!type||!dateOk(preferred)||!address||!postcode||!guests) return json({error:'Please complete your contact details, event type, preferred date, venue address, postcode and guest number.'},400);
  const id=crypto.randomUUID(), token=crypto.randomUUID()+crypto.randomUUID().replaceAll('-',''), customerToken=crypto.randomUUID()+crypto.randomUUID().replaceAll('-','');
  const reference=`PE-${new Date().toISOString().slice(2,10).replaceAll('-','')}-${crypto.randomUUID().slice(0,5).toUpperCase()}`;
  const values=[id,reference,token,name,email,phone,type,clean(b.event_type_other,80),preferred,clean(b.alternative_date,10),clean(b.start_time,8),clean(b.end_time,8),clean(b.venue_name,160),address,postcode,guests,clean(b.age_range,120),clean(b.experience_level,80),clean(b.session_length,80),clean(b.format_requested,120),clean(b.music_requests,600),Number(Boolean(b.sound_system_provided)),Number(Boolean(b.microphone_provided)),Number(Boolean(b.dance_floor_confirmed)),Number(Boolean(b.power_available)),Number(Boolean(b.parking_loading_available)),clean(b.equipment_notes,600),clean(b.accessibility_notes,600),clean(b.additional_notes,1200)];
  await env.BOOKINGS_DB.batch([
    env.BOOKINGS_DB.prepare(`INSERT INTO private_event_inquiries(id,reference,secure_token,customer_name,customer_email,customer_phone,event_type,event_type_other,preferred_date,alternative_date,start_time,end_time,venue_name,venue_address,venue_postcode,guest_count,age_range,experience_level,session_length,format_requested,music_requests,sound_system_provided,microphone_provided,dance_floor_confirmed,power_available,parking_loading_available,equipment_notes,accessibility_notes,additional_notes) VALUES(${Array(29).fill('?').join(',')})`).bind(...values),
    env.BOOKINGS_DB.prepare(`INSERT INTO private_event_timeline(inquiry_id,actor_type,actor_label,action,details_json) VALUES(?,?,?,?,?)`).bind(id,'CUSTOMER',email,'INQUIRY_SUBMITTED',JSON.stringify({preferred_date:preferred,postcode}))
  ]);

  // Notify Nora/HQ about every new private-event inquiry. This is deliberately
  // non-blocking: the customer's inquiry remains safely stored even if email
  // delivery is temporarily unavailable.
  let adminEmailSent=false, adminEmailWarning='';
  const adminEmail=clean(env.ADMIN_EMAIL || env.EVENTS_NOTIFY_EMAIL || 'nora@bootscootinlinedancing.co.uk',254).toLowerCase();
  if(emailOk(adminEmail)){
    try{
      const origin=new URL(request.url).origin;
      const hqUrl=`${origin}/ranch`;
      const subject=`New private event inquiry — ${reference}`;
      const timeLabel=[clean(b.start_time,8),clean(b.end_time,8)].filter(Boolean).join('–') || 'Not supplied';
      const textBody=`New private-event inquiry received.\n\nReference: ${reference}\nCustomer: ${name}\nEmail: ${email}\nPhone: ${phone||'Not supplied'}\nEvent: ${type}\nPreferred date: ${preferred}\nTime: ${timeLabel}\nGuests: ${guests}\nVenue: ${clean(b.venue_name,160)||'Not supplied'}\nAddress: ${address}, ${postcode}\n\nOpen Boot Scootin’ HQ to review and quote:\n${hqUrl}`;
      const htmlBody=`<div style="font-family:Arial,sans-serif;line-height:1.55;color:#1a1111"><h2>New private event inquiry</h2><p><strong>${reference}</strong></p><p><strong>Customer:</strong> ${name}<br><strong>Email:</strong> ${email}<br><strong>Phone:</strong> ${phone||'Not supplied'}<br><strong>Event:</strong> ${type}<br><strong>Preferred date:</strong> ${preferred}<br><strong>Time:</strong> ${timeLabel}<br><strong>Guests:</strong> ${guests}<br><strong>Venue:</strong> ${clean(b.venue_name,160)||'Not supplied'}<br><strong>Address:</strong> ${address}, ${postcode}</p><p><a href="${hqUrl}" style="display:inline-block;padding:14px 20px;background:#c81924;color:#fff;text-decoration:none;font-weight:700">OPEN HQ</a></p></div>`;
      const sent=await sendTransactionalEmail(env,adminEmail,subject,htmlBody,textBody,'events');
      adminEmailSent=!sent?.skipped;
      if(sent?.skipped) adminEmailWarning=sent.reason||'Email provider is not configured.';
    }catch(error){adminEmailWarning=clean(error?.message||error,300);}
  }else{
    adminEmailWarning='ADMIN_EMAIL is not configured with a valid notification address.';
  }
  await env.BOOKINGS_DB.prepare(`INSERT INTO private_event_timeline(inquiry_id,actor_type,actor_label,action,details_json) VALUES(?,?,?,?,?)`).bind(id,'SYSTEM','email','ADMIN_INQUIRY_EMAIL',JSON.stringify({sent:adminEmailSent,warning:adminEmailWarning,recipient:adminEmail||null})).run().catch(()=>{});

  return json({ok:true,reference,status_url:`/private-quote.html?token=${encodeURIComponent(token)}`,message:'Your inquiry has been sent. This is not a confirmed booking.',admin_email_sent:adminEmailSent},201);
}

async function publicPrivateQuote(request, env, url) {
  if (!env.BOOKINGS_DB) return json({error:'The private booking service is unavailable.'},503);
  await ensureBookingSchema(env);
  const token=clean(url.searchParams.get('token'),120);
  const inquiry=await env.BOOKINGS_DB.prepare(`SELECT * FROM private_event_inquiries WHERE secure_token=?`).bind(token).first();
  if(!inquiry) return json({error:'This private booking link is invalid or has expired.'},404);
  let quote=await env.BOOKINGS_DB.prepare(`SELECT * FROM private_event_quotes WHERE inquiry_id=? ORDER BY version DESC LIMIT 1`).bind(inquiry.id).first();
  let currentInquiry=inquiry;
  let latestPayment=null;
  if(quote){
    latestPayment=await env.BOOKINGS_DB.prepare(`SELECT * FROM private_event_payments WHERE inquiry_id=? AND quote_id=? ORDER BY created_at DESC LIMIT 1`).bind(inquiry.id,quote.id).first();
    if(latestPayment){
      const synced=await syncPrivateEventPayment(env,latestPayment,currentInquiry,quote,'PRIVATE_QUOTE_VIEW');
      latestPayment=synced.payment; currentInquiry=synced.inquiry; quote=synced.quote;
    }
  }
  const safeInquiry={reference:currentInquiry.reference,event_type:currentInquiry.event_type,preferred_date:currentInquiry.preferred_date,start_time:currentInquiry.start_time,end_time:currentInquiry.end_time,venue_name:currentInquiry.venue_name,venue_address:currentInquiry.venue_address,guest_count:currentInquiry.guest_count,status:currentInquiry.status};
  const safePayment=latestPayment?{payment_kind:latestPayment.payment_kind,amount_pence:latestPayment.amount_pence,status:latestPayment.status,paid_at:latestPayment.paid_at}:null;
  return json({inquiry:safeInquiry,quote,payment:safePayment,payments_enabled:sumUpConfigured(env)});
}



async function sendPrivateEventPaymentEmails(env, inquiry, quote, payment, kind, actor='PRIVATE_PAYMENT') {
  const customerEmail=clean(inquiry?.customer_email,254);
  const adminEmail=clean(env.ADMIN_EMAIL||'',254);
  const pounds=p=>new Intl.NumberFormat('en-GB',{style:'currency',currency:'GBP'}).format((Number(p)||0)/100);
  const paidAmount=Number(payment?.amount_pence||0);
  const total=Number(quote?.total_pence||0);
  const paidSoFar=kind==='DEPOSIT'?paidAmount:total;
  const remaining=Math.max(0,total-paidSoFar);
  const label=kind==='DEPOSIT'?'deposit':kind==='BALANCE'?'remaining balance':'full payment';
  const confirmed=kind==='DEPOSIT'?'Your date is now secured with the deposit.':'Your private event is now paid in full.';
  const manageUrl=`https://bootscootinlinedancing.co.uk/private-quote.html?token=${encodeURIComponent(inquiry?.secure_token||'')}`;
  let customerSent=false,adminSent=false;
  if(emailOk(customerEmail)) {
    try {
      const subject=`Boot Scootin’ private event ${label} received — ${clean(inquiry.reference,80)}`;
      const text=`Hi ${clean(inquiry.customer_name,120)||'there'},\n\nThank you — we’ve received your ${label} of ${pounds(paidAmount)} for your Boot Scootin’ private event.\n\nReference: ${clean(inquiry.reference,80)}\nEvent date: ${clean(quote?.agreed_date||inquiry?.preferred_date,40)||'To be agreed'}\nTotal: ${pounds(total)}\nPaid now: ${pounds(paidAmount)}\nRemaining balance: ${pounds(remaining)}\n\n${confirmed}\n\nManage your booking: ${manageUrl}\n\nNora\nBoot Scootin’ Line Dancing`;
      const html=`<div style="font-family:Arial,sans-serif;line-height:1.6;color:#1a1111"><h2>Payment received</h2><p>Hi ${clean(inquiry.customer_name,120)||'there'},</p><p>Thank you — we’ve received your <strong>${label}</strong> of <strong>${pounds(paidAmount)}</strong>.</p><p><strong>Reference:</strong> ${clean(inquiry.reference,80)}<br><strong>Event date:</strong> ${clean(quote?.agreed_date||inquiry?.preferred_date,40)||'To be agreed'}<br><strong>Total:</strong> ${pounds(total)}<br><strong>Paid now:</strong> ${pounds(paidAmount)}<br><strong>Remaining balance:</strong> ${pounds(remaining)}</p><p>${confirmed}</p><p><a href="${manageUrl}" style="display:inline-block;padding:14px 20px;background:#c81924;color:#fff;text-decoration:none;font-weight:700">MANAGE MY BOOKING</a></p><p>Nora<br><strong>Boot Scootin’ Line Dancing</strong></p></div>`;
      const sent=await sendTransactionalEmail(env,customerEmail,subject,html,text,'events');
      customerSent=!sent?.skipped;
    } catch(_) {}
  }
  if(emailOk(adminEmail)) {
    try {
      const subject=`Private event payment received — ${clean(inquiry.reference,80)}`;
      const text=`Private-event payment received.\n\nReference: ${clean(inquiry.reference,80)}\nCustomer: ${clean(inquiry.customer_name,120)}\nType: ${label}\nAmount: ${pounds(paidAmount)}\nRemaining: ${pounds(remaining)}\nStatus: ${kind==='DEPOSIT'?'CONFIRMED_DEPOSIT':'CONFIRMED_PAID'}`;
      const html=`<div style="font-family:Arial,sans-serif;line-height:1.6;color:#1a1111"><h2>Private event payment received</h2><p><strong>${clean(inquiry.reference,80)}</strong></p><p>${clean(inquiry.customer_name,120)} paid <strong>${pounds(paidAmount)}</strong> (${label}).<br>Remaining balance: <strong>${pounds(remaining)}</strong>.</p></div>`;
      const sent=await sendTransactionalEmail(env,adminEmail,subject,html,text,'events');
      adminSent=!sent?.skipped;
    } catch(_) {}
  }
  await env.BOOKINGS_DB.prepare(`INSERT INTO private_event_timeline(inquiry_id,actor_type,actor_label,action,details_json) VALUES(?,?,?,?,?)`).bind(inquiry.id,'SYSTEM',actor,'PAYMENT_EMAILS',JSON.stringify({kind,customer_sent:customerSent,admin_sent:adminSent,amount_pence:paidAmount,remaining_pence:remaining})).run().catch(()=>{});
}

async function syncPrivateEventPayment(env, payment, inquiry, quote, actor='PRIVATE_PAYMENT_SYNC') {
  if(!payment?.provider_reference || !sumUpConfigured(env)) return {payment,inquiry,quote};
  const checkout=await retrieveSumUpCheckout(env,payment.provider_reference).catch(()=>null);
  if(!checkout) return {payment,inquiry,quote};
  const status=String(checkout.status||'').toUpperCase();
  if(status==='PAID' && payment.status!=='PAID'){
    const tx=clean(checkoutTransactionId(checkout),180)||null;
    const kind=String(payment.payment_kind||'').toUpperCase();
    const nextInquiry=kind==='DEPOSIT'?'CONFIRMED_DEPOSIT':'CONFIRMED_PAID';
    await env.BOOKINGS_DB.batch([
      env.BOOKINGS_DB.prepare(`UPDATE private_event_payments SET status='PAID',paid_at=COALESCE(paid_at,CURRENT_TIMESTAMP),provider_reference=? WHERE id=?`).bind(payment.provider_reference,payment.id),
      env.BOOKINGS_DB.prepare(`UPDATE private_event_inquiries SET status=?,updated_at=CURRENT_TIMESTAMP WHERE id=?`).bind(nextInquiry,inquiry.id),
      env.BOOKINGS_DB.prepare(`UPDATE private_event_quotes SET status='QUOTE_ACCEPTED',updated_at=CURRENT_TIMESTAMP WHERE id=?`).bind(quote.id),
      env.BOOKINGS_DB.prepare(`INSERT INTO private_event_timeline(inquiry_id,actor_type,actor_label,action,details_json) VALUES(?,?,?,?,?)`).bind(inquiry.id,'SYSTEM',actor,kind==='DEPOSIT'?'DEPOSIT_PAID':'FULL_PAYMENT_PAID',JSON.stringify({payment_id:payment.id,checkout_id:payment.provider_reference,transaction_id:tx,amount_pence:payment.amount_pence}))
    ]);
    payment={...payment,status:'PAID',paid_at:new Date().toISOString()};
    inquiry={...inquiry,status:nextInquiry};
    quote={...quote,status:'QUOTE_ACCEPTED'};
    try{await sendPrivateEventPaymentEmails(env,inquiry,quote,payment,kind,actor);}catch(_){}
  }else if(['FAILED','EXPIRED'].includes(status) && payment.status==='PENDING'){
    await env.BOOKINGS_DB.prepare(`UPDATE private_event_payments SET status=? WHERE id=?`).bind(status,payment.id).run().catch(()=>{});
    payment={...payment,status};
  }
  return {payment,inquiry,quote};
}

async function privateEventPay(request, env) {
  if(!env.BOOKINGS_DB) return json({error:'The private booking service is unavailable.'},503);
  await ensureBookingSchema(env);
  if(!sumUpConfigured(env)) return json({error:'Secure SumUp payment is not available right now. No payment has been taken.'},503);
  const isGet=request.method==='GET';
  const url=new URL(request.url);
  const b=isGet ? {token:url.searchParams.get('token'),kind:url.searchParams.get('kind')} : await request.json().catch(()=>null);
  if(!b) return isGet ? Response.redirect(`${url.origin}/private-quote.html?payment=error`,303) : json({error:'The payment request could not be read.'},400);
  const token=clean(b.token,120), requested=clean(b.kind,20).toUpperCase();
  if(!['DEPOSIT','FULL','BALANCE'].includes(requested)) return json({error:'Please choose deposit or full payment.'},400);
  let inquiry=await env.BOOKINGS_DB.prepare(`SELECT * FROM private_event_inquiries WHERE secure_token=?`).bind(token).first();
  if(!inquiry) return json({error:'This private booking link is invalid.'},404);
  let quote=await env.BOOKINGS_DB.prepare(`SELECT * FROM private_event_quotes WHERE inquiry_id=? ORDER BY version DESC LIMIT 1`).bind(inquiry.id).first();
  if(!quote) return json({error:'A quote has not been issued for this booking yet.'},409);

  // Reconcile the latest payment first so a second tap cannot accidentally create another charge after payment.
  let latest=await env.BOOKINGS_DB.prepare(`SELECT * FROM private_event_payments WHERE inquiry_id=? AND quote_id=? ORDER BY created_at DESC LIMIT 1`).bind(inquiry.id,quote.id).first();
  if(latest){
    const synced=await syncPrivateEventPayment(env,latest,inquiry,quote,'PRIVATE_PAYMENT_PRECHECK');
    latest=synced.payment; inquiry=synced.inquiry; quote=synced.quote;
  }
  if(inquiry.status==='CONFIRMED_PAID') return json({error:'This event has already been paid in full.'},409);
  if(requested==='DEPOSIT' && ['CONFIRMED_DEPOSIT','BALANCE_DUE'].includes(inquiry.status)) return json({error:'The deposit has already been paid.'},409);

  const kind=requested==='BALANCE'?'FULL':requested;
  const amount= requested==='DEPOSIT'
    ? Math.max(0,Number(quote.deposit_pence)||0)
    : requested==='BALANCE'
      ? Math.max(0,Number(quote.balance_due_pence)||0)
      : Math.max(0,Number(quote.total_pence)||0);
  if(amount<=0) return json({error:'There is no payment amount due for this option.'},409);

  const id=crypto.randomUUID();
  const suffix=crypto.randomUUID().replace(/-/g,'').slice(0,8).toUpperCase();
  const reference=`PE-${clean(inquiry.reference,40)}-${requested}-${suffix}`.slice(0,90);
  const origin=new URL(request.url).origin;
  const description=requested==='DEPOSIT'
    ? `Boot Scootin’ private event deposit — ${clean(inquiry.reference,60)}`
    : requested==='BALANCE'
      ? `Boot Scootin’ private event balance — ${clean(inquiry.reference,60)}`
      : `Boot Scootin’ private event — ${clean(inquiry.reference,60)}`;
  const payload={
    checkout_reference:reference,
    amount:Number((amount/100).toFixed(2)),currency:'GBP',merchant_code:String(env.SUMUP_MERCHANT_CODE),
    description,
    redirect_url:`${origin}/private-quote.html?token=${encodeURIComponent(token)}&payment=return`,
    return_url:`${origin}/api/sumup-webhook`,
    hosted_checkout:{enabled:true}
  };
  try{
    const r=await sumUpFetch(env,'/v0.1/checkouts',{method:'POST',body:JSON.stringify(payload)});
    const checkout=await r.json().catch(()=>({}));
    const raw=checkout.hosted_checkout_url||checkout.hosted_checkout?.url||''; let checkoutUrl='';
    try{const u=new URL(raw);if(u.protocol==='https:')checkoutUrl=u.toString();}catch(_){}
    if(!r.ok||!checkout.id||!checkoutUrl){
      const providerMessage=clean(checkout?.message||checkout?.error_message||checkout?.error||'',180);
      return json({error:'SumUp could not open the secure payment page. No payment has been taken.',detail:providerMessage},502);
    }
    await env.BOOKINGS_DB.batch([
      env.BOOKINGS_DB.prepare(`INSERT INTO private_event_payments(id,inquiry_id,quote_id,payment_kind,amount_pence,provider,provider_reference,status) VALUES(?,?,?,?,?,'SUMUP',?,'PENDING')`).bind(id,inquiry.id,quote.id,requested,amount,checkout.id),
      env.BOOKINGS_DB.prepare(`UPDATE private_event_inquiries SET status=?,updated_at=CURRENT_TIMESTAMP WHERE id=?`).bind(requested==='DEPOSIT'?'AWAITING_DEPOSIT':'QUOTE_ACCEPTED',inquiry.id),
      env.BOOKINGS_DB.prepare(`INSERT INTO private_event_timeline(inquiry_id,actor_type,actor_label,action,details_json) VALUES(?,?,?,?,?)`).bind(inquiry.id,'CUSTOMER','secure link','PAYMENT_STARTED',JSON.stringify({payment_id:id,kind:requested,amount_pence:amount,checkout_id:checkout.id}))
    ]);
    if(isGet) return Response.redirect(checkoutUrl,303);
    return json({ok:true,checkout_url:checkoutUrl,payment_id:id,kind:requested,amount_pence:amount});
  }catch(error){
    return json({error:'The secure payment service is temporarily unavailable. No payment has been taken. Please try again.'},502);
  }
}

async function privateEventRespond(request, env) {
  if(!env.BOOKINGS_DB) return json({error:'The private booking service is unavailable.'},503);
  await ensureBookingSchema(env);
  const b=await request.json().catch(()=>null); if(!b) return json({error:'Request could not be read.'},400);
  const token=clean(b.token,120), action=clean(b.action,40), message=clean(b.message,1200);
  const inquiry=await env.BOOKINGS_DB.prepare(`SELECT id FROM private_event_inquiries WHERE secure_token=?`).bind(token).first();
  if(!inquiry) return json({error:'This private booking link is invalid.'},404);
  if(action==='REQUEST_CHANGES'){
    await env.BOOKINGS_DB.batch([
      env.BOOKINGS_DB.prepare(`UPDATE private_event_inquiries SET status='CHANGES_REQUESTED',customer_change_request=?,updated_at=CURRENT_TIMESTAMP WHERE id=?`).bind(message,inquiry.id),
      env.BOOKINGS_DB.prepare(`INSERT INTO private_event_timeline(inquiry_id,actor_type,actor_label,action,details_json) VALUES(?,?,?,?,?)`).bind(inquiry.id,'CUSTOMER','secure link','CHANGES_REQUESTED',JSON.stringify({message}))
    ]);
    return json({ok:true});
  }
  return json({error:'That action is not available yet.'},400);
}

const CLASS_TIME_ZONE='Europe/London';
const classTimeFormatter=new Intl.DateTimeFormat('en-GB',{
  timeZone:CLASS_TIME_ZONE,year:'numeric',month:'2-digit',day:'2-digit',
  hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'
});
function classLondonParts(date){
  return Object.fromEntries(classTimeFormatter.formatToParts(date).filter(part=>part.type!=='literal').map(part=>[part.type,part.value]));
}
function londonLocalClassDate(value,label){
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
  return candidates[0];
}
function explicitClassDate(value,label){
  const match=/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(\.\d+)?)?(Z|([+-])(\d{2}):(\d{2}))$/.exec(value);
  if(!match)throw new Error(`${label} must be a valid date and time.`);
  const year=Number(match[1]),month=Number(match[2]),day=Number(match[3]);
  const hour=Number(match[4]),minute=Number(match[5]),second=Number(match[6]||0);
  const offsetHour=match[10]===undefined?0:Number(match[10]),offsetMinute=match[11]===undefined?0:Number(match[11]);
  const leap=year%4===0&&(year%100!==0||year%400===0);
  const days=[31,leap?29:28,31,30,31,30,31,31,30,31,30,31];
  if(month<1||month>12||day<1||day>days[month-1]||hour>23||minute>59||second>59||offsetHour>23||offsetMinute>59){
    throw new Error(`${label} must be a valid calendar date and time.`);
  }
  const date=new Date(value);
  if(Number.isNaN(date.getTime()))throw new Error(`${label} must be a valid date and time.`);
  return date;
}
function parseClassDateTime(value,label){
  const text=String(value||'').trim();
  if(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?$/.test(text))return londonLocalClassDate(text,label);
  return explicitClassDate(text,label);
}

function normaliseClassTicketProducts(input){
  if(!Array.isArray(input))throw new Error('Beginner + Improver ticket configuration is required.');
  const allowed=['BEGINNER_SOCIAL','IMPROVER_SOCIAL','BEGINNER_IMPROVER_SOCIAL','SOCIAL_ONLY'];
  const order={BEGINNER_SOCIAL:10,IMPROVER_SOCIAL:20,BEGINNER_IMPROVER_SOCIAL:30,SOCIAL_ONLY:40};
  const rows=allowed.map(code=>{
    const source=input.find(item=>clean(item?.product_code,40)===code)||{};
    const enabled=Number(Boolean(source.enabled)),price=Number(source.price_pence);
    if(!Number.isInteger(price)||price<=0)throw new Error(`${ticketDefinition(code).label} requires a positive price.`);
    let startsAt=null,endsAt=null,entryAt=null;
    if(code==='SOCIAL_ONLY'){
      if(enabled){entryAt=parseClassDateTime(source.entry_at,'Social Only entry time').toISOString();}
    }else if(code!=='BEGINNER_IMPROVER_SOCIAL'){
      startsAt=parseClassDateTime(source.starts_at,`${ticketDefinition(code).label} start`).toISOString();
      endsAt=parseClassDateTime(source.ends_at,`${ticketDefinition(code).label} finish`).toISOString();
      if(endsAt<=startsAt)throw new Error(`${ticketDefinition(code).label} finish must be after its start.`);
    }
    return {product_code:code,enabled,price_pence:price,starts_at:startsAt,ends_at:endsAt,entry_at:entryAt,
      class_pass_eligible:['BEGINNER_SOCIAL','IMPROVER_SOCIAL'].includes(code)?1:0,class_pass_credit_cost:1,display_order:order[code]};
  });
  const beginner=rows.find(row=>row.product_code==='BEGINNER_SOCIAL'),improver=rows.find(row=>row.product_code==='IMPROVER_SOCIAL'),combined=rows.find(row=>row.product_code==='BEGINNER_IMPROVER_SOCIAL');
  if(combined.enabled&&(!beginner.enabled||!improver.enabled))throw new Error('Combined tickets require both Beginner and Improver tickets to be enabled.');
  combined.starts_at=beginner.starts_at;combined.ends_at=improver.ends_at;
  return rows;
}

function validateClassTicketSchedule(products,classStart,classEnd){
  const enabled=products.filter(row=>Number(row.enabled)===1);
  const teaching=enabled.filter(row=>row.product_code!=='SOCIAL_ONLY');
  for(const row of teaching){
    if(row.starts_at<classStart.toISOString())throw new Error(`${ticketDefinition(row.product_code).label} cannot start before the event.`);
    if(classEnd&&row.ends_at>classEnd.toISOString())throw new Error(`${ticketDefinition(row.product_code).label} cannot finish after the event.`);
  }
  const beginner=enabled.find(row=>row.product_code==='BEGINNER_SOCIAL');
  const improver=enabled.find(row=>row.product_code==='IMPROVER_SOCIAL');
  if(beginner&&improver&&beginner.ends_at>improver.starts_at)throw new Error('Beginner teaching must finish before Improver teaching starts.');
  const social=enabled.find(row=>row.product_code==='SOCIAL_ONLY');
  if(social){
    const lastTeachingEnd=teaching.reduce((latest,row)=>row.ends_at>latest?row.ends_at:latest,'');
    if(lastTeachingEnd&&social.entry_at<lastTeachingEnd)throw new Error('Social Only entry cannot begin before teaching has finished.');
    if(social.entry_at<classStart.toISOString())throw new Error('Social Only entry cannot begin before the event.');
    if(classEnd&&social.entry_at>classEnd.toISOString())throw new Error('Social Only entry cannot begin after the event has finished.');
  }
}

function adminPassOperationId(value){
  const id=String(value||'').trim();
  return /^[A-Za-z0-9_-]{12,100}$/.test(id)?id:'';
}

async function adminClassPassDetail(env,passId){
  const pass=await env.BOOKINGS_DB.prepare(`
    SELECT mp.*,p.name product_name,p.code product_code,c.name customer_name,c.email customer_email,
      COALESCE((SELECT SUM(l.amount) FROM class_pass_credit_ledger l WHERE l.pass_id=mp.id),0) remaining_credits
    FROM member_passes mp JOIN class_pass_products p ON p.id=mp.product_id
    JOIN customers c ON c.id=mp.customer_id WHERE mp.id=?
  `).bind(passId).first();
  if(!pass)return null;
  const [ledger,bookings,audit]=await Promise.all([
    env.BOOKINGS_DB.prepare(`SELECT l.id,l.amount,l.event_type,l.reason,l.actor_type,l.actor_id,l.created_at,l.booking_id,c.title class_title,c.starts_at,c.venue FROM class_pass_credit_ledger l LEFT JOIN bookings b ON b.id=l.booking_id LEFT JOIN classes c ON c.id=b.class_id WHERE l.pass_id=? ORDER BY l.created_at DESC,l.id`).bind(passId).all(),
    env.BOOKINGS_DB.prepare(`SELECT b.id,b.reference,b.status,b.amount_pence,b.created_at,c.title,c.starts_at,c.venue FROM bookings b JOIN classes c ON c.id=b.class_id WHERE b.class_pass_id=? ORDER BY c.starts_at DESC`).bind(passId).all(),
    env.BOOKINGS_DB.prepare(`SELECT action,actor_type,actor_id,reason,previous_json,next_json,created_at FROM class_pass_audit_log WHERE pass_id=? ORDER BY created_at DESC,id`).bind(passId).all()
  ]);
  return {...pass,remaining_credits:Number(pass.remaining_credits||0),derived_status:classPassDerivedStatus(pass,pass.remaining_credits),ledger:ledger.results||[],bookings:bookings.results||[],audit:audit.results||[]};
}

function safeAdminClassPass(pass,withHistory=false){
  const safe={id:pass.id,product_id:pass.product_id,product_name:pass.product_name,product_code:pass.product_code,
    customer_name:pass.customer_name,customer_email:pass.customer_email,status:pass.status,derived_status:pass.derived_status,
    purchased_at:pass.purchased_at,original_valid_through:pass.original_valid_through,valid_through:pass.valid_through,
    original_credits:Number(pass.original_credits||0),remaining_credits:Number(pass.remaining_credits||0),
    purchase_amount_pence:Number(pass.purchase_amount_pence||0),currency:pass.currency||'GBP',payment_provider:pass.payment_provider,
    provider_transaction_id:pass.provider_transaction_id||null,created_at:pass.created_at,updated_at:pass.updated_at};
  if(withHistory)Object.assign(safe,{ledger:pass.ledger||[],bookings:pass.bookings||[],audit:pass.audit||[]});
  return safe;
}

async function adminClassPasses(request,env){
  const check=requireAccessAdmin(request,env);if(check.response)return check.response;
  await ensureBookingSchema(env);
  const url=new URL(request.url);
  if(request.method==='GET'&&url.searchParams.get('mode')==='eligibility'){
    const rows=await env.BOOKINGS_DB.prepare(`SELECT c.id,c.title,c.venue,c.starts_at,c.status,COALESCE(e.eligible,0) eligible,e.reason,e.updated_by,e.updated_at FROM classes c LEFT JOIN class_pass_class_eligibility e ON e.class_id=c.id ORDER BY c.starts_at DESC LIMIT 300`).all();
    return json({classes:rows.results||[]});
  }
  if(request.method==='GET'&&url.searchParams.get('id')){
    const detail=await adminClassPassDetail(env,clean(url.searchParams.get('id'),120));
    return detail?json({pass:safeAdminClassPass(detail,true)}):json({error:'Class pass not found.'},404);
  }
  if(request.method==='GET'){
    const result=await env.BOOKINGS_DB.prepare(`
      SELECT mp.*,p.name product_name,p.code product_code,c.name customer_name,c.email customer_email,
        COALESCE((SELECT SUM(l.amount) FROM class_pass_credit_ledger l WHERE l.pass_id=mp.id),0) remaining_credits
      FROM member_passes mp JOIN class_pass_products p ON p.id=mp.product_id JOIN customers c ON c.id=mp.customer_id
      ORDER BY COALESCE(mp.purchased_at,mp.created_at) DESC LIMIT 500
    `).all();
    const today=londonCalendarDate(),near=addCalendarDays(today,7);
    let passes=(result.results||[]).map(pass=>({...pass,remaining_credits:Number(pass.remaining_credits||0),derived_status:classPassDerivedStatus(pass,pass.remaining_credits,today)}));
    const all=passes;
    const search=clean(url.searchParams.get('search'),160).toLowerCase(),status=clean(url.searchParams.get('status'),20).toUpperCase(),product=clean(url.searchParams.get('product'),80),nearing=url.searchParams.get('nearing_expiry')==='1';
    passes=passes.filter(pass=>(!search||`${pass.customer_name} ${pass.customer_email}`.toLowerCase().includes(search))&&(!status||pass.derived_status===status)&&(!product||pass.product_id===product)&&(!nearing||(pass.derived_status==='ACTIVE'&&pass.remaining_credits>0&&pass.valid_through>=today&&pass.valid_through<=near)));
    const products=await activeClassPassProducts(env);
    return json({passes:passes.map(pass=>safeAdminClassPass(pass)),products,summary:{
      passes_sold:all.filter(p=>p.status==='ACTIVE'||Boolean(p.purchased_at)).length,
      active_passes:all.filter(p=>p.derived_status==='ACTIVE').length,
      outstanding_credits:all.filter(p=>p.derived_status==='ACTIVE').reduce((n,p)=>n+p.remaining_credits,0),
      revenue_pence:all.filter(p=>p.status==='ACTIVE').reduce((n,p)=>n+Number(p.purchase_amount_pence||0),0),
      nearing_expiry:all.filter(p=>p.derived_status==='ACTIVE'&&p.remaining_credits>0&&p.valid_through>=today&&p.valid_through<=near).length
    }});
  }
  if(request.method!=='POST')return json({error:'Method not allowed.'},405);
  if(!sameOriginWrite(request))return json({error:'This HQ request could not be verified.'},403);
  const body=await request.json().catch(()=>null),action=clean(body?.action,40),operationId=adminPassOperationId(body?.operation_id),reason=clean(body?.reason,500);
  if(!body||!operationId||!reason)return json({error:'A valid operation reference and audit reason are required.'},400);
  if(action==='SET_ELIGIBILITY'){
    const classId=clean(body.class_id,120),eligible=body.eligible===true||body.eligible===1?1:0;
    const klass=await env.BOOKINGS_DB.prepare(`SELECT id FROM classes WHERE id=?`).bind(classId).first();if(!klass)return json({error:'Class not found.'},404);
    const key=`admin-pass-eligibility:${classId}:${operationId}`;
    const existing=await env.BOOKINGS_DB.prepare(`SELECT reason,next_json FROM class_pass_admin_operations WHERE idempotency_key=?`).bind(key).first();
    if(existing){const prior=JSON.parse(existing.next_json||'{}');if(Number(prior.eligible)!==eligible||existing.reason!==reason)return json({error:'Operation reference conflicts with an earlier eligibility change.'},409);return json({ok:true,idempotent:true,eligible:Boolean(prior.eligible)});}
    const previous=await env.BOOKINGS_DB.prepare(`SELECT eligible,reason,updated_by,updated_at FROM class_pass_class_eligibility WHERE class_id=?`).bind(classId).first();
    await env.BOOKINGS_DB.batch([
      env.BOOKINGS_DB.prepare(`INSERT OR IGNORE INTO class_pass_admin_operations(idempotency_key,action,target_type,target_id,actor,reason,previous_json,next_json) VALUES(?,'ELIGIBILITY_CHANGED','class',?,?,?,?,?)`).bind(key,classId,check.state.email,reason,JSON.stringify(previous||{eligible:0}),JSON.stringify({eligible})),
      env.BOOKINGS_DB.prepare(`INSERT INTO class_pass_class_eligibility(class_id,eligible,reason,updated_by,updated_at) SELECT ?,?,?,?,CURRENT_TIMESTAMP WHERE EXISTS(SELECT 1 FROM class_pass_admin_operations WHERE idempotency_key=? AND reason=? AND next_json=?) ON CONFLICT(class_id) DO UPDATE SET eligible=excluded.eligible,reason=excluded.reason,updated_by=excluded.updated_by,updated_at=CURRENT_TIMESTAMP`).bind(classId,eligible,reason,check.state.email,key,reason,JSON.stringify({eligible}))
    ]);
    const recorded=await env.BOOKINGS_DB.prepare(`SELECT reason,next_json FROM class_pass_admin_operations WHERE idempotency_key=?`).bind(key).first(),recordedNext=JSON.parse(recorded?.next_json||'{}');
    if(!recorded||recorded.reason!==reason||Number(recordedNext.eligible)!==eligible)return json({error:'Operation reference conflicts with an earlier eligibility change.'},409);
    return json({ok:true,eligible:Boolean(eligible)});
  }
  const passId=clean(body.pass_id,120),pass=await adminClassPassDetail(env,passId);if(!pass)return json({error:'Class pass not found.'},404);
  if(action==='ADJUST_CREDIT'){
    const amount=Number(body.amount);if(!Number.isInteger(amount)||amount===0||Math.abs(amount)>100)return json({error:'Adjustment must be a non-zero whole number between -100 and 100.'},400);
    if(pass.status!=='ACTIVE')return json({error:'Credits can be adjusted only on an activated, non-cancelled pass.'},409);
    const key=`admin-pass-adjust:${passId}:${operationId}`;
    const existing=await env.BOOKINGS_DB.prepare(`SELECT * FROM class_pass_credit_ledger WHERE idempotency_key=?`).bind(key).first();
    if(existing){if(existing.pass_id!==passId||Number(existing.amount)!==amount||existing.reason!==reason)return json({error:'Operation reference conflicts with an earlier adjustment.'},409);return json({ok:true,idempotent:true,balance:await classPassBalance(env,passId,pass.member_id)});}
    const ledgerId=crypto.randomUUID();
    const results=await env.BOOKINGS_DB.batch([
      env.BOOKINGS_DB.prepare(`INSERT OR IGNORE INTO class_pass_credit_ledger(id,pass_id,member_id,amount,event_type,reason,actor_type,actor_id,idempotency_key) SELECT ?,p.id,p.member_id,?,'ADMIN_ADJUSTMENT',?,'ADMIN',?,? FROM member_passes p WHERE p.id=? AND (? > 0 OR COALESCE((SELECT SUM(amount) FROM class_pass_credit_ledger WHERE pass_id=p.id),0)+?>=0)`).bind(ledgerId,amount,reason,check.state.email,key,passId,amount,amount),
      env.BOOKINGS_DB.prepare(`INSERT OR IGNORE INTO class_pass_audit_log(id,pass_id,action,actor_type,actor_id,reason,previous_json,next_json,idempotency_key) SELECT ?,p.id,'CREDIT_ADJUSTED','ADMIN',?,?,?, ?,? FROM member_passes p WHERE p.id=? AND EXISTS(SELECT 1 FROM class_pass_credit_ledger WHERE idempotency_key=?)`).bind(crypto.randomUUID(),check.state.email,reason,JSON.stringify({balance:pass.remaining_credits}),JSON.stringify({balance:pass.remaining_credits+amount,amount}),`admin-pass-adjust-audit:${passId}:${operationId}`,passId,key)
    ]);
    if(Number(results?.[0]?.meta?.changes||0)!==1)return json({error:'This adjustment would make the authoritative balance negative.'},409);
    return json({ok:true,balance:await classPassBalance(env,passId,pass.member_id)});
  }
  if(action==='EXTEND_EXPIRY'){
    const nextDate=clean(body.valid_through,10),key=`admin-pass-expiry:${passId}:${operationId}`;
    if(!dateOk(nextDate)||addCalendarDays(nextDate,0)!==nextDate)return json({error:'New expiry must be a valid calendar date.'},400);
    const existing=await env.BOOKINGS_DB.prepare(`SELECT reason,next_json FROM class_pass_audit_log WHERE idempotency_key=?`).bind(key).first();if(existing){const prior=JSON.parse(existing.next_json||'{}');if(prior.valid_through!==nextDate||existing.reason!==reason)return json({error:'Operation reference conflicts with an earlier expiry change.'},409);return json({ok:true,idempotent:true,valid_through:prior.valid_through});}
    if(!pass.valid_through||nextDate<=pass.valid_through)return json({error:'New expiry must be later than the current expiry.'},400);
    if(pass.status==='CANCELLED')return json({error:'A cancelled pass cannot be extended or reactivated.'},409);
    await env.BOOKINGS_DB.batch([
      env.BOOKINGS_DB.prepare(`UPDATE member_passes SET valid_through=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND status<>'CANCELLED' AND valid_through=?`).bind(nextDate,passId,pass.valid_through),
      env.BOOKINGS_DB.prepare(`INSERT OR IGNORE INTO class_pass_audit_log(id,pass_id,action,actor_type,actor_id,reason,previous_json,next_json,idempotency_key) VALUES(?,?,'EXPIRY_EXTENDED','ADMIN',?,?,?,?,?)`).bind(crypto.randomUUID(),passId,check.state.email,reason,JSON.stringify({valid_through:pass.valid_through}),JSON.stringify({valid_through:nextDate}),key)
    ]);
    return json({ok:true,valid_through:nextDate,derived_status:classPassDerivedStatus({...pass,valid_through:nextDate},pass.remaining_credits)});
  }
  if(action==='CANCEL_PASS'){
    const key=`admin-pass-cancel:${passId}:${operationId}`,existing=await env.BOOKINGS_DB.prepare(`SELECT id FROM class_pass_audit_log WHERE idempotency_key=?`).bind(key).first();if(existing)return json({ok:true,idempotent:true,status:'CANCELLED'});
    if(pass.status==='CANCELLED')return json({ok:true,idempotent:true,status:'CANCELLED'});
    await env.BOOKINGS_DB.batch([
      env.BOOKINGS_DB.prepare(`UPDATE member_passes SET status='CANCELLED',updated_at=CURRENT_TIMESTAMP WHERE id=? AND status<>'CANCELLED'`).bind(passId),
      env.BOOKINGS_DB.prepare(`INSERT OR IGNORE INTO class_pass_audit_log(id,pass_id,action,actor_type,actor_id,reason,previous_json,next_json,idempotency_key) VALUES(?,?,'PASS_CANCELLED','ADMIN',?,?,?,?,?)`).bind(crypto.randomUUID(),passId,check.state.email,reason,JSON.stringify({status:pass.status}),JSON.stringify({status:'CANCELLED',refund:'NOT_AUTOMATIC'}),key)
    ]);
    return json({ok:true,status:'CANCELLED',refund_issued:false});
  }
  return json({error:'Unsupported class-pass action.'},400);
}

function reviewOperationId(value){
  const id=String(value||'').trim();
  return /^[A-Za-z0-9_-]{12,100}$/.test(id)?id:'';
}

function reviewSnapshot(row){
  return {rating:Number(row.rating),review_text:String(row.review_text||''),class_id:row.class_id||null,
    display_name:row.display_name||null,first_name_only:Boolean(Number(row.first_name_only)),is_private:Boolean(Number(row.is_private)),
    website_permission:Boolean(Number(row.website_permission)),social_permission:Boolean(Number(row.social_permission)),
    moderation_status:String(row.moderation_status||''),featured_homepage:Boolean(Number(row.featured_homepage)),archived_at:row.archived_at||null};
}

function sameReviewSnapshot(left,right){return JSON.stringify(left)===JSON.stringify(right);}

function safeMemberReview(row){
  if(!row)return null;
  return {rating:Number(row.rating),review_text:row.review_text,class_id:row.class_id||null,class_title:row.class_title||null,
    venue:row.venue||null,display_name:row.display_name||'',first_name_only:Boolean(Number(row.first_name_only)),
    is_private:Boolean(Number(row.is_private)),website_permission:Boolean(Number(row.website_permission)),
    social_permission:Boolean(Number(row.social_permission)),moderation_status:row.moderation_status,
    featured_homepage:Boolean(Number(row.featured_homepage)&&row.moderation_status==='PUBLISHED'&&!Number(row.is_private)&&!row.archived_at&&Number(row.website_permission)),
    version:Number(row.version||0),created_at:row.created_at,updated_at:row.updated_at,archived_at:row.archived_at||null};
}

function publicReviewName(row){
  const preferred=String(row.display_name||row.reviewer_name||'').trim(),account=String(row.customer_name||'').trim();
  if(Number(row.first_name_only))return (preferred||account).split(/\s+/)[0]||'Boot Scootin’ Dancer';
  return preferred||account||'Boot Scootin’ Dancer';
}

function anonymousReviewInput(body){
  const protectedFields=['id','member_id','member_account_id','customer_id','moderation_status','featured_homepage','verified_dancer','created_at','updated_at','archived_at'];
  if(protectedFields.some(key=>Object.prototype.hasOwnProperty.call(body||{},key)))return {error:'Review moderation and ownership fields cannot be submitted.'};
  const name=String(body?.name??'').trim(),email=normalizedCustomerEmail(body?.email),reviewText=String(body?.review_text??'').trim(),rating=Number(body?.rating);
  if(name.length<2||name.length>80||/[<>\r\n]/.test(name))return {error:'Enter your name using 2 to 80 characters.'};
  if(!emailOk(email)||email.length>254)return {error:'Enter a valid email address.'};
  if(!Number.isInteger(rating)||rating<1||rating>5)return {error:'Choose a rating from 1 to 5.'};
  if(reviewText.length<10)return {error:'Please write at least 10 characters in your review.'};
  if(reviewText.length>2000)return {error:'Review text must be 2,000 characters or fewer.'};
  return {name,email,rating,review_text:reviewText};
}

async function anonymousReviewCustomer(env,normalizedEmail){
  const matches=await env.BOOKINGS_DB.prepare(`SELECT customer_id FROM (SELECT i.customer_id customer_id FROM customer_email_identities i JOIN customers c ON c.id=i.customer_id WHERE i.normalized_email=? AND i.status='ACTIVE' UNION SELECT c.id customer_id FROM customers c WHERE lower(trim(c.email))=?) ORDER BY customer_id LIMIT 2`).bind(normalizedEmail,normalizedEmail).all();
  return (matches.results||[]).length===1?matches.results[0].customer_id:null;
}

async function submitAnonymousReview(request,env){
  await ensureBookingSchema(env);
  if(!request.headers.get('Origin')||!sameOriginWrite(request))return json({error:'This review request could not be verified.'},403);
  const body=await request.json().catch(()=>null),rawOperation=reviewOperationId(body?.operation_id);
  if(!body||!rawOperation)return json({error:'A valid operation reference is required.'},400);
  if(String(body?.company||'').trim())return json({ok:true,status:'PENDING'},202);
  const input=anonymousReviewInput(body);if(input.error)return json({error:input.error},400);
  const actorHash=await memberSha256Hex(input.email),actorId=`anonymous-${actorHash.slice(0,32)}`,operationId=`public-review:${actorHash}:${rawOperation}`;
  const next={rating:input.rating,review_text:input.review_text,display_name:input.name,moderation_status:'PENDING',featured_homepage:false,archived_at:null};
  const replay=await env.BOOKINGS_DB.prepare(`SELECT review_id,next_json FROM review_history WHERE operation_id=? AND actor_id=?`).bind(operationId,actorId).first();
  if(replay){if(JSON.stringify(JSON.parse(replay.next_json||'{}'))!==JSON.stringify(next))return json({error:'Operation reference conflicts with an earlier review request.'},409);return json({ok:true,idempotent:true,status:'PENDING'});}
  const recent=await env.BOOKINGS_DB.prepare(`SELECT id FROM reviews WHERE member_account_id IS NULL AND reviewer_email_normalized=? AND archived_at IS NULL AND datetime(created_at)>datetime('now','-15 minutes') LIMIT 1`).bind(input.email).first();
  if(recent)return json({error:'Please wait before submitting another review.'},429);
  const customerId=await anonymousReviewCustomer(env,input.email),reviewId=crypto.randomUUID();
  await env.BOOKINGS_DB.batch([
    env.BOOKINGS_DB.prepare(`INSERT OR IGNORE INTO reviews(id,member_account_id,customer_id,rating,review_text,display_name,reviewer_name,reviewer_email,reviewer_email_normalized,first_name_only,is_private,website_permission,social_permission,moderation_status,featured_homepage) VALUES(?,NULL,?,?,?,?,?,?,?,0,0,1,0,'PENDING',0)`).bind(reviewId,customerId,input.rating,input.review_text,input.name,input.name,String(body.email).trim(),input.email),
    env.BOOKINGS_DB.prepare(`INSERT OR IGNORE INTO review_history(id,review_id,event_type,review_version,operation_id,actor_type,actor_id,previous_json,next_json) SELECT ?,id,'CREATED',1,?,'PUBLIC',?,NULL,? FROM reviews WHERE id=?`).bind(crypto.randomUUID(),operationId,actorId,JSON.stringify(next),reviewId)
  ]);
  const recorded=await env.BOOKINGS_DB.prepare(`SELECT review_id,next_json FROM review_history WHERE operation_id=? AND actor_id=?`).bind(operationId,actorId).first();
  if(!recorded)return json({error:'Your review could not be recorded. Please try again.'},409);
  if(JSON.stringify(JSON.parse(recorded.next_json||'{}'))!==JSON.stringify(next))return json({error:'Operation reference conflicts with an earlier review request.'},409);
  return json({ok:true,status:'PENDING'},201);
}

async function memberReviewRow(env,memberId){
  return env.BOOKINGS_DB.prepare(`SELECT r.*,c.title class_title,c.venue FROM reviews r LEFT JOIN classes c ON c.id=r.class_id WHERE r.member_account_id=? AND r.review_type='GENERAL' AND r.archived_at IS NULL LIMIT 1`).bind(memberId).first();
}

async function memberReviewById(env,reviewId,memberId){
  return env.BOOKINGS_DB.prepare(`SELECT r.*,c.title class_title,c.venue FROM reviews r LEFT JOIN classes c ON c.id=r.class_id WHERE r.id=? AND r.member_account_id=? LIMIT 1`).bind(reviewId,memberId).first();
}

function reviewInput(body,current=null){
  const protectedFields=['id','member_id','member_account_id','customer_id','moderation_status','featured_homepage','verified_dancer','created_at','updated_at','archived_at'];
  if(protectedFields.some(key=>Object.prototype.hasOwnProperty.call(body||{},key)))return {error:'Review moderation and ownership fields cannot be set by members.'};
  const rawText=String(body?.review_text??'').trim(),rawName=String(body?.display_name??'').trim(),rawClass=String(body?.class_id??'').trim();
  const rating=Number(body?.rating),reviewText=rawText,displayName=rawName,classId=rawClass||null;
  if(!Number.isInteger(rating)||rating<1||rating>5)return {error:'Choose a rating from 1 to 5.'};
  if(reviewText.length<10)return {error:'Please write at least 10 characters in your review.'};
  if(reviewText.length>2000)return {error:'Review text must be 2,000 characters or fewer.'};
  if(displayName.length>60)return {error:'Public display name must be 60 characters or fewer.'};
  if(rawClass.length>120)return {error:'The selected class reference is invalid.'};
  if(/[<>\r\n]/.test(displayName)||/@/.test(displayName))return {error:'Use a short public display name without contact details.'};
  for(const key of ['first_name_only','is_private','website_permission','social_permission'])if(body?.[key]!==undefined&&typeof body[key]!=='boolean')return {error:'Review privacy and permission choices must be true or false.'};
  const firstNameOnly=body?.first_name_only===undefined?(current?Boolean(Number(current.first_name_only)):true):body.first_name_only===true;
  const isPrivate=body?.is_private===undefined?(current?Boolean(Number(current.is_private)):false):body.is_private===true;
  const websitePermission=body?.website_permission===undefined?(current?Boolean(Number(current.website_permission)):false):body.website_permission===true;
  const socialPermission=body?.social_permission===undefined?(current?Boolean(Number(current.social_permission)):false):body.social_permission===true;
  return {rating,review_text:reviewText,class_id:classId,display_name:displayName||null,first_name_only:firstNameOnly?1:0,
    is_private:isPrivate?1:0,website_permission:websitePermission?1:0,social_permission:socialPermission?1:0};
}

async function memberReview(request,env){
  await ensureBookingSchema(env);
  const session=await memberSession(request,env);
  if(!session)return json({error:'Please log in to manage your review.'},401);
  if(request.method==='GET'){
    const review=await memberReviewRow(env,session.member_id);
    const history=review?await env.BOOKINGS_DB.prepare(`SELECT event_type,review_version,previous_json,next_json,created_at FROM review_history WHERE review_id=? ORDER BY review_version DESC`).bind(review.id).all():{results:[]};
    const archived=await env.BOOKINGS_DB.prepare(`SELECT rating,review_text,display_name,moderation_status,created_at,updated_at,archived_at FROM reviews WHERE member_account_id=? AND archived_at IS NOT NULL ORDER BY archived_at DESC LIMIT 20`).bind(session.member_id).all();
    return json({review:safeMemberReview(review),history:history.results||[],archived_reviews:archived.results||[]});
  }
  if(!['POST','PATCH'].includes(request.method))return json({error:'Method not allowed.'},405);
  if(!sameOriginWrite(request))return json({error:'This review request could not be verified.'},403);
  const body=await request.json().catch(()=>null),rawOperation=reviewOperationId(body?.operation_id);
  if(!body||!rawOperation)return json({error:'A valid operation reference is required.'},400);
  const operationId=`member-review:${session.member_id}:${rawOperation}`;
  const replay=await env.BOOKINGS_DB.prepare(`SELECT review_id,next_json FROM review_history WHERE operation_id=? AND actor_id=?`).bind(operationId,session.member_id).first();
  const current=await memberReviewRow(env,session.member_id),replaySnapshot=replay?JSON.parse(replay.next_json):null;
  const input=reviewInput(body,request.method==='POST'?null:(current||replaySnapshot));if(input.error)return json({error:input.error},400);
  if(input.class_id){const klass=await env.BOOKINGS_DB.prepare(`SELECT id FROM classes WHERE id=?`).bind(input.class_id).first();if(!klass)return json({error:'That class is not available as review context.'},400);}
  if(request.method==='POST'){
    const status=input.is_private?'PRIVATE':'PENDING',next={...input,first_name_only:Boolean(input.first_name_only),is_private:Boolean(input.is_private),website_permission:Boolean(input.website_permission),social_permission:Boolean(input.social_permission),moderation_status:status,featured_homepage:false,archived_at:null};
    if(replay){if(!sameReviewSnapshot(replaySnapshot,next))return json({error:'Operation reference conflicts with an earlier review request.'},409);const row=await memberReviewById(env,replay.review_id,session.member_id);return json({ok:true,idempotent:true,review:safeMemberReview(row)});}
    if(current)return json({error:'Archive your current review before creating another one.'},409);
    const reviewId=crypto.randomUUID();
    await env.BOOKINGS_DB.batch([
      env.BOOKINGS_DB.prepare(`INSERT OR IGNORE INTO reviews(id,member_account_id,customer_id,rating,review_text,class_id,display_name,first_name_only,is_private,website_permission,social_permission,moderation_status,featured_homepage) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,0)`).bind(reviewId,session.member_id,session.customer_id,input.rating,input.review_text,input.class_id,input.display_name,input.first_name_only,input.is_private,input.website_permission,input.social_permission,status),
      env.BOOKINGS_DB.prepare(`INSERT OR IGNORE INTO review_history(id,review_id,event_type,review_version,operation_id,actor_type,actor_id,previous_json,next_json) SELECT ?,id,'CREATED',1,?,'MEMBER',?,NULL,? FROM reviews WHERE id=?`).bind(crypto.randomUUID(),operationId,session.member_id,JSON.stringify(next),reviewId)
    ]);
    const recorded=await env.BOOKINGS_DB.prepare(`SELECT review_id,next_json FROM review_history WHERE operation_id=? AND actor_id=?`).bind(operationId,session.member_id).first();
    if(!recorded)return json({error:'You already have an active general review.'},409);
    if(!sameReviewSnapshot(JSON.parse(recorded.next_json),next))return json({error:'Operation reference conflicts with an earlier review request.'},409);
    return json({ok:true,review:safeMemberReview(await memberReviewRow(env,session.member_id))},201);
  }
  const statusSource=current||replaySnapshot;
  let status=input.is_private?'PRIVATE':(statusSource?.moderation_status==='PUBLISHED'||statusSource?.moderation_status==='PRIVATE'||statusSource?.moderation_status==='REJECTED'?'PENDING':statusSource?.moderation_status);
  if(!['PENDING','PRIVATE'].includes(status))status='PENDING';
  const next={...input,first_name_only:Boolean(input.first_name_only),is_private:Boolean(input.is_private),website_permission:Boolean(input.website_permission),social_permission:Boolean(input.social_permission),moderation_status:status,featured_homepage:false,archived_at:null};
  if(replay){if(!sameReviewSnapshot(replaySnapshot,next))return json({error:'Operation reference conflicts with an earlier review request.'},409);return json({ok:true,idempotent:true,review:safeMemberReview(await memberReviewById(env,replay.review_id,session.member_id))});}
  if(!current)return json({error:'No active review was found to update.'},404);
  const expectedVersion=Number(body.version);if(!Number.isInteger(expectedVersion)||expectedVersion<1)return json({error:'Review version is required. Refresh and try again.'},400);
  if(expectedVersion!==Number(current.version))return json({error:'Your review changed in another session. Refresh and try again.'},409);
  const previous=reviewSnapshot(current);
  await env.BOOKINGS_DB.batch([
    env.BOOKINGS_DB.prepare(`UPDATE reviews SET rating=?,review_text=?,class_id=?,display_name=?,first_name_only=?,is_private=?,website_permission=?,social_permission=?,moderation_status=?,featured_homepage=0,version=version+1,updated_at=CURRENT_TIMESTAMP WHERE id=? AND member_account_id=? AND version=?`).bind(input.rating,input.review_text,input.class_id,input.display_name,input.first_name_only,input.is_private,input.website_permission,input.social_permission,status,current.id,session.member_id,current.version),
    env.BOOKINGS_DB.prepare(`INSERT OR IGNORE INTO review_history(id,review_id,event_type,review_version,operation_id,actor_type,actor_id,previous_json,next_json) SELECT ?,r.id,'UPDATED',r.version,?,'MEMBER',?,?,? FROM reviews r WHERE r.id=? AND r.member_account_id=? AND r.version=? AND r.rating=? AND r.review_text=? AND r.class_id IS ? AND r.display_name IS ? AND r.first_name_only=? AND r.is_private=? AND r.website_permission=? AND r.social_permission=? AND r.moderation_status=? AND r.featured_homepage=0`).bind(crypto.randomUUID(),operationId,session.member_id,JSON.stringify(previous),JSON.stringify(next),current.id,session.member_id,Number(current.version)+1,input.rating,input.review_text,input.class_id,input.display_name,input.first_name_only,input.is_private,input.website_permission,input.social_permission,status)
  ]);
  const recorded=await env.BOOKINGS_DB.prepare(`SELECT review_id,next_json FROM review_history WHERE operation_id=? AND actor_id=?`).bind(operationId,session.member_id).first();
  if(!recorded)return json({error:'Your review changed in another session. Refresh and try again.'},409);
  return json({ok:true,review:safeMemberReview(await memberReviewRow(env,session.member_id))});
}

async function archiveMemberReview(request,env){
  await ensureBookingSchema(env);const session=await memberSession(request,env);if(!session)return json({error:'Please log in to manage your review.'},401);
  if(!sameOriginWrite(request))return json({error:'This review request could not be verified.'},403);
  const body=await request.json().catch(()=>null),rawOperation=reviewOperationId(body?.operation_id);if(!body||!rawOperation)return json({error:'A valid operation reference is required.'},400);
  const operationId=`member-review-archive:${session.member_id}:${rawOperation}`,replay=await env.BOOKINGS_DB.prepare(`SELECT review_id FROM review_history WHERE operation_id=? AND actor_id=?`).bind(operationId,session.member_id).first();
  if(replay)return json({ok:true,idempotent:true,archived:true});
  const current=await memberReviewRow(env,session.member_id);if(!current)return json({error:'No active review was found to archive.'},404);
  const expectedVersion=Number(body.version);if(!Number.isInteger(expectedVersion)||expectedVersion<1)return json({error:'Review version is required. Refresh and try again.'},400);
  if(expectedVersion!==Number(current.version))return json({error:'Your review changed in another session. Refresh and try again.'},409);
  const previous=reviewSnapshot(current),next={...previous,moderation_status:'ARCHIVED',featured_homepage:false,archived_at:'RECORDED_AT_OPERATION'};
  await env.BOOKINGS_DB.batch([
    env.BOOKINGS_DB.prepare(`UPDATE reviews SET moderation_status='ARCHIVED',is_private=1,featured_homepage=0,archived_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP,version=version+1 WHERE id=? AND member_account_id=? AND version=?`).bind(current.id,session.member_id,current.version),
    env.BOOKINGS_DB.prepare(`INSERT OR IGNORE INTO review_history(id,review_id,event_type,review_version,operation_id,actor_type,actor_id,previous_json,next_json) SELECT ?,r.id,'ARCHIVED',r.version,?,'MEMBER',?,?,? FROM reviews r WHERE r.id=? AND r.member_account_id=? AND r.version=? AND r.archived_at IS NOT NULL`).bind(crypto.randomUUID(),operationId,session.member_id,JSON.stringify(previous),JSON.stringify(next),current.id,session.member_id,Number(current.version)+1)
  ]);
  const recorded=await env.BOOKINGS_DB.prepare(`SELECT review_id FROM review_history WHERE operation_id=? AND actor_id=?`).bind(operationId,session.member_id).first();
  if(!recorded)return json({error:'Your review changed in another session. Refresh and try again.'},409);
  return json({ok:true,archived:true});
}

function safeAdminReview(row){
  if(!row)return null;
  return {...safeMemberReview(row),id:row.id,reviewer_name:row.reviewer_name||row.customer_name||row.display_name||'',reviewer_email:row.reviewer_email||row.customer_email||'',verified_dancer:Boolean(row.verified_dancer)};
}

async function adminReviewRow(env,id){
  return env.BOOKINGS_DB.prepare(`SELECT r.*,cu.name customer_name,cu.email customer_email,c.title class_title,c.venue,
    EXISTS(SELECT 1 FROM bookings b LEFT JOIN attendance a ON a.booking_id=b.id WHERE r.customer_id IS NOT NULL AND b.customer_id=r.customer_id AND (b.status='PAID' OR a.id IS NOT NULL)) verified_dancer
    FROM reviews r LEFT JOIN customers cu ON cu.id=r.customer_id LEFT JOIN classes c ON c.id=r.class_id WHERE r.id=? LIMIT 1`).bind(id).first();
}

async function adminReviews(request,env){
  const check=requireAccessAdmin(request,env);if(check.response)return check.response;
  await ensureBookingSchema(env);const url=new URL(request.url);
  if(request.method==='GET'){
    const id=clean(url.searchParams.get('id'),120);
    if(id){
      const row=await adminReviewRow(env,id);if(!row)return json({error:'Review not found.'},404);
      const history=await env.BOOKINGS_DB.prepare(`SELECT event_type,review_version,actor_type,actor_id,previous_json,next_json,moderation_note,created_at FROM review_history WHERE review_id=? ORDER BY created_at DESC,id DESC`).bind(id).all();
      return json({review:safeAdminReview(row),history:history.results||[]});
    }
    const rows=await env.BOOKINGS_DB.prepare(`SELECT r.*,cu.name customer_name,cu.email customer_email,c.title class_title,c.venue,
      EXISTS(SELECT 1 FROM bookings b LEFT JOIN attendance a ON a.booking_id=b.id WHERE r.customer_id IS NOT NULL AND b.customer_id=r.customer_id AND (b.status='PAID' OR a.id IS NOT NULL)) verified_dancer
      FROM reviews r LEFT JOIN customers cu ON cu.id=r.customer_id LEFT JOIN classes c ON c.id=r.class_id ORDER BY r.updated_at DESC,r.id DESC LIMIT 500`).all();
    const all=(rows.results||[]).map(safeAdminReview),published=all.filter(r=>r.moderation_status==='PUBLISHED'&&!r.is_private&&!r.archived_at);
    return json({reviews:all,summary:{pending:all.filter(r=>r.moderation_status==='PENDING'&&!r.archived_at).length,published:published.length,
      private:all.filter(r=>r.moderation_status==='PRIVATE'&&!r.archived_at).length,featured:published.filter(r=>r.featured_homepage&&r.website_permission).length,
      average_published_rating:published.length?Number((published.reduce((sum,r)=>sum+r.rating,0)/published.length).toFixed(2)):0}});
  }
  if(request.method!=='POST')return json({error:'Method not allowed.'},405);
  if(!sameOriginWrite(request))return json({error:'This HQ review request could not be verified.'},403);
  const body=await request.json().catch(()=>null),id=clean(body?.id,120),action=clean(body?.action,30).toUpperCase(),rawOperation=reviewOperationId(body?.operation_id),note=clean(body?.note,1000),expectedVersion=Number(body?.version);
  if(!body||!id||!rawOperation||!Number.isInteger(expectedVersion)||expectedVersion<1)return json({error:'Review, version and operation reference are required.'},400);
  const allowed=['PUBLISH','REJECT','MARK_PRIVATE','ARCHIVE','FEATURE','UNFEATURE'];if(!allowed.includes(action))return json({error:'Unsupported review action.'},400);
  if(['REJECT','MARK_PRIVATE','ARCHIVE'].includes(action)&&!note)return json({error:'A moderation reason is required for this action.'},400);
  const operationId=`admin-review:${check.state.email}:${rawOperation}`,intent={action,note,version:expectedVersion};
  const replay=await env.BOOKINGS_DB.prepare(`SELECT review_id,next_json FROM review_history WHERE operation_id=? AND actor_id=?`).bind(operationId,check.state.email).first();
  if(replay){const saved=JSON.parse(replay.next_json||'{}')._admin_intent;if(JSON.stringify(saved)!==JSON.stringify(intent)||replay.review_id!==id)return json({error:'Operation reference conflicts with an earlier moderation action.'},409);return json({ok:true,idempotent:true,review:safeAdminReview(await adminReviewRow(env,id))});}
  const current=await adminReviewRow(env,id);if(!current)return json({error:'Review not found.'},404);
  if(expectedVersion!==Number(current.version))return json({error:'This review changed since it was opened. Refresh and try again.'},409);
  if(current.archived_at||current.moderation_status==='ARCHIVED')return json({error:'Archived reviews cannot be moderated.'},409);
  let status=current.moderation_status,isPrivate=Number(current.is_private),featured=Number(current.featured_homepage),archive=false;
  if(action==='PUBLISH'){if(isPrivate||status==='PRIVATE')return json({error:'A member-private review cannot be published by HQ.'},409);status='PUBLISHED';}
  else if(action==='REJECT'){status='REJECTED';featured=0;}
  else if(action==='MARK_PRIVATE'){status='PRIVATE';isPrivate=1;featured=0;}
  else if(action==='ARCHIVE'){status='ARCHIVED';isPrivate=1;featured=0;archive=true;}
  else if(action==='FEATURE'){if(status!=='PUBLISHED'||isPrivate||!Number(current.website_permission))return json({error:'Only a published, public review with website permission can be featured.'},409);featured=1;}
  else if(action==='UNFEATURE'){featured=0;}
  const previous=reviewSnapshot(current),next={...previous,is_private:Boolean(isPrivate),moderation_status:status,featured_homepage:Boolean(featured),archived_at:archive?'RECORDED_AT_OPERATION':null,_admin_intent:intent},eventType=archive?'ARCHIVED':'UPDATED';
  await env.BOOKINGS_DB.batch([
    env.BOOKINGS_DB.prepare(`UPDATE reviews SET moderation_status=?,is_private=?,featured_homepage=?,archived_at=CASE WHEN ?=1 THEN CURRENT_TIMESTAMP ELSE archived_at END,updated_at=CURRENT_TIMESTAMP,version=version+1,moderation_operation_id=? WHERE id=? AND version=? AND archived_at IS NULL`).bind(status,isPrivate,featured,archive?1:0,operationId,id,current.version),
    env.BOOKINGS_DB.prepare(`INSERT OR IGNORE INTO review_history(id,review_id,event_type,review_version,operation_id,actor_type,actor_id,previous_json,next_json,moderation_note) SELECT ?,r.id,?,r.version,?,'ADMIN',?,?,?,? FROM reviews r WHERE r.id=? AND r.version=? AND r.moderation_operation_id=?`).bind(crypto.randomUUID(),eventType,operationId,check.state.email,JSON.stringify(previous),JSON.stringify(next),note||null,id,Number(current.version)+1,operationId)
  ]);
  const recorded=await env.BOOKINGS_DB.prepare(`SELECT review_id FROM review_history WHERE operation_id=? AND actor_id=?`).bind(operationId,check.state.email).first();
  if(!recorded)return json({error:'This review changed since it was opened. Refresh and try again.'},409);
  return json({ok:true,review:safeAdminReview(await adminReviewRow(env,id))});
}

async function publicReviews(request,env){
  await ensureBookingSchema(env);const url=new URL(request.url),sort=clean(url.searchParams.get('sort'),20).toLowerCase();
  const featuredOnly=url.searchParams.get('featured')==='1',order=sort==='highest'?'r.rating DESC,r.created_at DESC':sort==='lowest'?'r.rating ASC,r.created_at DESC':'r.created_at DESC';
  const [rows,summaryRows]=await Promise.all([
    env.BOOKINGS_DB.prepare(`SELECT r.rating,r.review_text,r.display_name,r.reviewer_name,r.first_name_only,r.website_permission,r.featured_homepage,r.created_at,r.updated_at,cu.name customer_name,c.title class_title,c.venue,EXISTS(SELECT 1 FROM bookings b LEFT JOIN attendance a ON a.booking_id=b.id WHERE r.customer_id IS NOT NULL AND b.customer_id=r.customer_id AND (b.status='PAID' OR a.id IS NOT NULL)) verified_dancer FROM reviews r LEFT JOIN customers cu ON cu.id=r.customer_id LEFT JOIN classes c ON c.id=r.class_id WHERE r.moderation_status='PUBLISHED' AND r.is_private=0 AND r.archived_at IS NULL ${featuredOnly?'AND r.website_permission=1 AND r.featured_homepage=1':''} ORDER BY ${order} LIMIT ${featuredOnly?3:200}`).all(),
    env.BOOKINGS_DB.prepare(`SELECT rating,COUNT(*) count FROM reviews WHERE moderation_status='PUBLISHED' AND is_private=0 AND archived_at IS NULL GROUP BY rating`).all()
  ]);
  const reviews=(rows.results||[]).map(row=>({rating:Number(row.rating),review_text:row.review_text,display_name:publicReviewName(row),review_date:row.updated_at||row.created_at,class_title:row.class_title||null,venue:row.venue||null,verified_dancer:Boolean(row.verified_dancer),featured:Boolean(Number(row.featured_homepage)&&Number(row.website_permission))}));
  const breakdown={1:0,2:0,3:0,4:0,5:0};let count=0,total=0;for(const row of summaryRows.results||[]){breakdown[Number(row.rating)]=Number(row.count);count+=Number(row.count);total+=Number(row.rating)*Number(row.count);}
  return json({reviews,summary:{published_review_count:count,average_rating:count?Number((total/count).toFixed(2)):0,star_breakdown:breakdown}});
}

async function classGuestListState(env,classId){
  const klass=await env.BOOKINGS_DB.prepare(`SELECT id,title,venue,starts_at,capacity,special_booking_format FROM classes WHERE id=?`).bind(classId).first();
  if(!klass)return null;
  const anniversary=await env.BOOKINGS_DB.prepare(`SELECT id FROM anniversary_events WHERE class_id=? AND active=1`).bind(classId).first().catch(()=>null);
  if(anniversary)return {anniversary:true,class:klass};
  const [rows,usage]=await Promise.all([
    env.BOOKINGS_DB.prepare(`SELECT id,guest_name,places,category,notes,status,created_by,updated_by,created_at,updated_at,sunday_adult_count,sunday_child_10_17_count,sunday_child_5_9_count,sunday_under_5_count FROM class_guest_list WHERE class_id=? ORDER BY status,created_at DESC`).bind(classId).all(),
    env.BOOKINGS_DB.prepare(`SELECT
      COALESCE((SELECT SUM(quantity) FROM bookings WHERE class_id=? AND (status='PAID' OR (status='PENDING' AND payment_provider='MANUAL'))),0) booked,
      COALESCE((SELECT SUM(quantity) FROM booking_holds WHERE class_id=? AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')),0) held,
      COALESCE((SELECT SUM(places) FROM class_guest_list WHERE class_id=? AND status='ACTIVE'),0) guest_places,
      COALESCE((SELECT COUNT(*) FROM class_guest_list WHERE class_id=? AND status='ACTIVE'),0) guest_entries`).bind(classId,classId,classId,classId).first()
  ]);
  const occupied=Number(usage?.booked||0)+Number(usage?.held||0)+Number(usage?.guest_places||0);
  return {anniversary:false,class:klass,guests:rows.results||[],summary:{booked:Number(usage?.booked||0),held:Number(usage?.held||0),guest_places:Number(usage?.guest_places||0),guest_entries:Number(usage?.guest_entries||0),capacity:Number(klass.capacity||0),remaining:Math.max(0,Number(klass.capacity||0)-occupied)}};
}

async function adminClassGuests(request,env){
  const check=requireAccessAdmin(request,env);if(check.response)return check.response;
  await ensureBookingSchema(env);
  const url=new URL(request.url),classId=clean(url.searchParams.get('class_id'),120);
  if(!classId)return json({error:'Choose a class.'},400);
  const current=await classGuestListState(env,classId);
  if(!current)return json({error:'Class not found.'},404);
  if(current.anniversary)return json({anniversary:true,class:current.class},200);
  if(request.method==='GET')return json(current);
  if(request.method!=='POST')return json({error:'Method not allowed.'},405);
  if(!sameOriginWrite(request))return json({error:'This HQ request could not be verified.'},403);
  const body=await request.json().catch(()=>null),action=clean(body?.action,30),reason=clean(body?.reason,500),operationId=clean(body?.operation_id,100),actor=check.state.email;
  if(!body||!reason||!/^[A-Za-z0-9_-]{12,100}$/.test(operationId))return json({error:'An audit reason and valid operation reference are required.'},400);
  const operationMatches=prior=>{
    const expectedAction={ADD_GUEST:'GUEST_ADDED',UPDATE_GUEST:'GUEST_UPDATED',CANCEL_GUEST:'GUEST_CANCELLED'}[action];
    let next={};try{next=JSON.parse(prior.next_json||'{}');}catch{}
    const sameBase=prior.class_id===classId&&prior.action===expectedAction&&prior.reason===reason;
    const sameTarget=action==='ADD_GUEST'||prior.guest_id===clean(body.id,120);
    const samePayload=action==='CANCEL_GUEST'||(
      next.guest_name===clean(body.guest_name,140)&&
      Number(next.places)===Math.floor(Number(body.places))&&
      next.category===(clean(body.category,40)||(action==='ADD_GUEST'?'GUEST':''))&&
      String(next.notes||'')===clean(body.notes,600)&&
      ['sunday_adult_count','sunday_child_10_17_count','sunday_child_5_9_count','sunday_under_5_count'].every(key=>next[key]==null||Number(next[key])===Math.floor(Number(body[key]||0)))
    );
    return sameBase&&sameTarget&&samePayload;
  };
  const completedOperation=()=>env.BOOKINGS_DB.prepare(`SELECT class_id,guest_id,action,reason,next_json FROM class_guest_list_audit WHERE operation_id=?`).bind(operationId).first();
  const prior=await completedOperation();
  if(prior){
    if(!operationMatches(prior))return json({error:'This operation reference conflicts with an earlier guest-list change.'},409);
    return json({ok:true,idempotent:true,guest_list:await classGuestListState(env,classId)});
  }
  if(action==='ADD_GUEST'){
    const name=clean(body.guest_name,140),places=Math.floor(Number(body.places)),category=clean(body.category,40)||'GUEST',notes=clean(body.notes,600),id=crypto.randomUUID();
    const sundayCounts=current.class.special_booking_format==='SUNDAY_SESSIONS'?['sunday_adult_count','sunday_child_10_17_count','sunday_child_5_9_count','sunday_under_5_count'].map(key=>Math.floor(Number(body[key]||0))):[null,null,null,null];
    const categories=['GUEST','COMPLIMENTARY','INSTRUCTOR_STAFF','VENDOR','ARTIST_PERFORMER','OTHER'];
    if(!name||!Number.isInteger(places)||places<1||places>100||!categories.includes(category))return json({error:'Enter a guest, valid number of places and category.'},400);
    if(current.class.special_booking_format==='SUNDAY_SESSIONS'&&(sundayCounts.some(value=>!Number.isInteger(value)||value<0)||sundayCounts.reduce((sum,value)=>sum+value,0)!==places))return json({error:'Sunday guest age categories must add up exactly to the number of places.'},400);
    const results=await env.BOOKINGS_DB.batch([
      env.BOOKINGS_DB.prepare(`INSERT OR IGNORE INTO class_guest_list(id,class_id,guest_name,places,category,notes,created_by,updated_by,last_operation_id,sunday_adult_count,sunday_child_10_17_count,sunday_child_5_9_count,sunday_under_5_count)
        SELECT ?,c.id,?,?,?,?,?,?,?,?,?,?,?,? FROM classes c WHERE c.id=? AND ?>0 AND ?<=c.capacity
          -COALESCE((SELECT SUM(b.quantity) FROM bookings b WHERE b.class_id=c.id AND (b.status='PAID' OR (b.status='PENDING' AND b.payment_provider='MANUAL'))),0)
          -COALESCE((SELECT SUM(h.quantity) FROM booking_holds h WHERE h.class_id=c.id AND h.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')),0)
          -COALESCE((SELECT SUM(g.places) FROM class_guest_list g WHERE g.class_id=c.id AND g.status='ACTIVE'),0)`).bind(id,name,places,category,notes||null,actor,actor,operationId,...sundayCounts,classId,places,places),
      env.BOOKINGS_DB.prepare(`INSERT OR IGNORE INTO class_guest_list_audit(id,class_id,guest_id,action,actor,reason,next_json,operation_id)
        SELECT ?,?,?,'GUEST_ADDED',?,?,?,? WHERE EXISTS(SELECT 1 FROM class_guest_list WHERE id=? AND last_operation_id=?)`).bind(crypto.randomUUID(),classId,id,actor,reason,JSON.stringify({guest_name:name,places,category,notes:notes||null,sunday_adult_count:sundayCounts[0],sunday_child_10_17_count:sundayCounts[1],sunday_child_5_9_count:sundayCounts[2],sunday_under_5_count:sundayCounts[3]}),operationId,id,operationId)
    ]);
    if(Number(results?.[0]?.meta?.changes||0)!==1){
      const completed=await completedOperation();
      if(completed&&operationMatches(completed))return json({ok:true,idempotent:true,guest_list:await classGuestListState(env,classId)});
      if(completed)return json({error:'This operation reference conflicts with an earlier guest-list change.'},409);
      return json({error:'Not enough class capacity remains for this guest allocation.'},409);
    }
  }else if(action==='UPDATE_GUEST'){
    const id=clean(body.id,120),row=await env.BOOKINGS_DB.prepare(`SELECT * FROM class_guest_list WHERE id=? AND class_id=?`).bind(id,classId).first();
    if(!row)return json({error:'Guest entry not found.'},404);
    if(row.status!=='ACTIVE')return json({error:'Cancelled guest entries cannot be edited.'},409);
    const name=clean(body.guest_name,140),places=Math.floor(Number(body.places)),category=clean(body.category,40),notes=clean(body.notes,600);
    const sundayCounts=current.class.special_booking_format==='SUNDAY_SESSIONS'?['sunday_adult_count','sunday_child_10_17_count','sunday_child_5_9_count','sunday_under_5_count'].map(key=>Math.floor(Number(body[key]||0))):[row.sunday_adult_count,row.sunday_child_10_17_count,row.sunday_child_5_9_count,row.sunday_under_5_count];
    const categories=['GUEST','COMPLIMENTARY','INSTRUCTOR_STAFF','VENDOR','ARTIST_PERFORMER','OTHER'];
    if(!name||!Number.isInteger(places)||places<1||places>100||!categories.includes(category))return json({error:'Enter a guest, valid number of places and category.'},400);
    if(current.class.special_booking_format==='SUNDAY_SESSIONS'&&(sundayCounts.some(value=>!Number.isInteger(value)||value<0)||sundayCounts.reduce((sum,value)=>sum+value,0)!==places))return json({error:'Sunday guest age categories must add up exactly to the number of places.'},400);
    const results=await env.BOOKINGS_DB.batch([
      env.BOOKINGS_DB.prepare(`UPDATE class_guest_list SET guest_name=?,places=?,category=?,notes=?,updated_by=?,last_operation_id=?,sunday_adult_count=?,sunday_child_10_17_count=?,sunday_child_5_9_count=?,sunday_under_5_count=?,updated_at=CURRENT_TIMESTAMP
        WHERE id=? AND class_id=? AND status='ACTIVE' AND last_operation_id=? AND ?<=(SELECT c.capacity
          -COALESCE((SELECT SUM(b.quantity) FROM bookings b WHERE b.class_id=c.id AND (b.status='PAID' OR (b.status='PENDING' AND b.payment_provider='MANUAL'))),0)
          -COALESCE((SELECT SUM(h.quantity) FROM booking_holds h WHERE h.class_id=c.id AND h.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')),0)
          -COALESCE((SELECT SUM(g.places) FROM class_guest_list g WHERE g.class_id=c.id AND g.status='ACTIVE' AND g.id<>?),0)
          FROM classes c WHERE c.id=?)`).bind(name,places,category,notes||null,actor,operationId,...sundayCounts,id,classId,row.last_operation_id,places,id,classId),
      env.BOOKINGS_DB.prepare(`INSERT OR IGNORE INTO class_guest_list_audit(id,class_id,guest_id,action,actor,reason,previous_json,next_json,operation_id)
        SELECT ?,?,?,'GUEST_UPDATED',?,?,?,?,? WHERE EXISTS(SELECT 1 FROM class_guest_list WHERE id=? AND last_operation_id=?)`).bind(crypto.randomUUID(),classId,id,actor,reason,JSON.stringify({guest_name:row.guest_name,places:row.places,category:row.category,notes:row.notes,sunday_adult_count:row.sunday_adult_count,sunday_child_10_17_count:row.sunday_child_10_17_count,sunday_child_5_9_count:row.sunday_child_5_9_count,sunday_under_5_count:row.sunday_under_5_count}),JSON.stringify({guest_name:name,places,category,notes:notes||null,sunday_adult_count:sundayCounts[0],sunday_child_10_17_count:sundayCounts[1],sunday_child_5_9_count:sundayCounts[2],sunday_under_5_count:sundayCounts[3]}),operationId,id,operationId)
    ]);
    if(Number(results?.[0]?.meta?.changes||0)!==1){
      const completed=await completedOperation();
      if(completed&&operationMatches(completed))return json({ok:true,idempotent:true,guest_list:await classGuestListState(env,classId)});
      return json({error:'The guest entry changed, or not enough class capacity remains. Refresh and try again.'},409);
    }
  }else if(action==='CANCEL_GUEST'){
    const id=clean(body.id,120),row=await env.BOOKINGS_DB.prepare(`SELECT * FROM class_guest_list WHERE id=? AND class_id=?`).bind(id,classId).first();
    if(!row)return json({error:'Guest entry not found.'},404);
    if(row.status==='ACTIVE'){
      const results=await env.BOOKINGS_DB.batch([
        env.BOOKINGS_DB.prepare(`UPDATE class_guest_list SET status='CANCELLED',updated_by=?,last_operation_id=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND class_id=? AND status='ACTIVE' AND last_operation_id=?`).bind(actor,operationId,id,classId,row.last_operation_id),
        env.BOOKINGS_DB.prepare(`INSERT OR IGNORE INTO class_guest_list_audit(id,class_id,guest_id,action,actor,reason,previous_json,next_json,operation_id)
          SELECT ?,?,?,'GUEST_CANCELLED',?,?,?,?,? WHERE EXISTS(SELECT 1 FROM class_guest_list WHERE id=? AND last_operation_id=?)`).bind(crypto.randomUUID(),classId,id,actor,reason,JSON.stringify({status:'ACTIVE',places:row.places}),JSON.stringify({status:'CANCELLED',places:row.places}),operationId,id,operationId)
      ]);
      if(Number(results?.[0]?.meta?.changes||0)!==1){
        const completed=await completedOperation();
        if(completed&&operationMatches(completed))return json({ok:true,idempotent:true,guest_list:await classGuestListState(env,classId)});
        return json({error:'The guest entry changed. Refresh and try again.'},409);
      }
    }
  }else return json({error:'Unsupported guest-list action.'},400);
  return json({ok:true,guest_list:await classGuestListState(env,classId)});
}

async function adminClasses(request, env) {
  const check=requireAccessAdmin(request,env);
  if(check.response)return check.response;
  // Versioned deployment migrations provision the register. Replaying the full
  // schema bootstrap here can exceed HQ's request deadline before its first row.
  const registerRead=request.method==='GET'&&Boolean(new URL(request.url).searchParams.get('register'));
  if(!registerRead)await ensureBookingSchema(env);

  if(request.method==='GET'){
    const registerClassId=clean(new URL(request.url).searchParams.get('register')||'',120);
    if(registerClassId){
      const classItem=await env.BOOKINGS_DB.prepare(`SELECT id,title,venue,location,starts_at,ends_at,status,capacity FROM classes WHERE id=?`).bind(registerClassId).first();
      if(!classItem)return json({error:'Class not found.'},404);
      const response=await env.BOOKINGS_DB.prepare(`
        SELECT b.id,b.reference,b.customer_name,b.customer_email,b.quantity,b.amount_pence,b.status,b.payment_provider,b.paid_at,b.created_at,b.ticket_type,b.ticket_entry_time,
          b.ticket_product_code,b.ticket_product_label,b.ticket_unit_price_pence,b.ticket_starts_at,b.ticket_ends_at,b.ticket_entry_at,
          sd.selection_code sunday_selection_code,sd.adult_count sunday_adult_count,sd.child_10_17_count sunday_child_10_17_count,
          sd.child_5_9_count sunday_child_5_9_count,sd.under_5_count sunday_under_5_count,sd.total_people sunday_total_people,
          CASE WHEN a.id IS NULL THEN 0 ELSE 1 END checked_in,a.checked_in_at,a.recorded_at
        FROM bookings b LEFT JOIN attendance a ON a.booking_id=b.id LEFT JOIN sunday_session_booking_details sd ON sd.booking_id=b.id
        WHERE b.class_id=? AND b.status IN ('PAID','PENDING')
        ORDER BY b.created_at DESC,b.id ASC
      `).bind(registerClassId).all();
      const bookings=response.results||[];
      const attendeeResult=await attendeeSchemaAvailable(env)?await env.BOOKINGS_DB.prepare(`
        SELECT ba.id,ba.booking_id,ba.class_id,ba.place_number,ba.role,ba.snapshot_name,ba.snapshot_email,ba.customer_id,ba.admission_category,ba.attendance_status,ba.checked_in_at,ba.checked_in_by,
          CASE WHEN alc.id IS NULL THEN 0 ELSE 1 END loyalty_credited
        FROM booking_attendees ba LEFT JOIN attendee_loyalty_credits alc ON alc.attendee_id=ba.id
        WHERE ba.class_id=? AND ba.attendance_status<>'CANCELLED'
        ORDER BY CASE ba.role WHEN 'COMPLIMENTARY' THEN 1 ELSE 0 END,ba.booking_id,ba.place_number,lower(ba.snapshot_name)
      `).bind(registerClassId).all():{results:[]};
      const attendees=attendeeResult.results||[];
      return json({class:classItem,bookings,attendees,stats:{
        checked_in_bookings:bookings.filter(b=>Number(b.checked_in)).length,
        checked_in_people:attendees.filter(a=>a.attendance_status==='ATTENDED').length,
        known_people:attendees.length,
        total_bookings:bookings.length,
        checked_in_places:bookings.filter(b=>Number(b.checked_in)).reduce((n,b)=>n+Number(b.quantity||1),0),
        total_places:bookings.reduce((n,b)=>n+Number(b.quantity||1),0),
        class_social_places:bookings.filter(b=>ticketSnapshotCode(b)==='CLASS_SOCIAL').reduce((n,b)=>n+Number(b.quantity||1),0),
        beginner_places:bookings.filter(b=>['BEGINNER_SOCIAL','BEGINNER_IMPROVER_SOCIAL'].includes(ticketSnapshotCode(b))).reduce((n,b)=>n+Number(b.quantity||1),0),
        improver_places:bookings.filter(b=>['IMPROVER_SOCIAL','BEGINNER_IMPROVER_SOCIAL'].includes(ticketSnapshotCode(b))).reduce((n,b)=>n+Number(b.quantity||1),0),
        combined_places:bookings.filter(b=>ticketSnapshotCode(b)==='BEGINNER_IMPROVER_SOCIAL').reduce((n,b)=>n+Number(b.quantity||1),0),
        social_only_places:bookings.filter(b=>ticketSnapshotCode(b)==='SOCIAL_ONLY').reduce((n,b)=>n+Number(b.quantity||1),0)
      }});
    }
    // Reconciliation is helpful, but a temporary SumUp/API problem must never
    // take the Classes screen down. The class list remains available from D1.
    let reconciliation_warning = '';
    try {
      await syncPendingSumUpBookings(env, 30);
    } catch (error) {
      reconciliation_warning = String(error?.message || error || 'Payment reconciliation unavailable.');
    }

    try {
      const response=await env.BOOKINGS_DB.prepare(`
        SELECT
          c.id,c.title,c.venue,c.location,c.starts_at,c.ends_at,c.price_pence,c.capacity,
          c.status,c.level,c.public_notes,c.poster_url,c.promo_poster_url,c.booking_format,c.special_booking_format,c.social_only_enabled,c.social_only_price_pence,c.social_only_entry_time,c.created_at,c.updated_at,
          COALESCE((SELECT SUM(quantity) FROM bookings b WHERE b.class_id=c.id AND (b.status='PAID' OR (b.status='PENDING' AND b.payment_provider='MANUAL'))),0) AS sold,
          COALESCE((SELECT SUM(quantity) FROM booking_holds h WHERE h.class_id=c.id AND h.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')),0) AS held,
          COALESCE((SELECT SUM(quantity) FROM waiting_list w WHERE w.class_id=c.id AND w.status='WAITING'),0) AS waiting,
          COALESCE((SELECT COUNT(*) FROM bookings b WHERE b.class_id=c.id AND b.status IN ('PENDING','PAID')),0) AS booking_count,
          COALESCE((SELECT SUM(g.places) FROM class_guest_list g WHERE g.class_id=c.id AND g.status='ACTIVE'),0) AS guest_places,
          CASE WHEN EXISTS(SELECT 1 FROM anniversary_events e WHERE e.class_id=c.id AND e.active=1) THEN 'ANNIVERSARY' ELSE 'CLASS' END AS event_type
        FROM classes c
        ORDER BY c.starts_at
      `).all();
      const rows=Array.isArray(response?.results)?response.results:[];
      const anniversary=await anniversaryInventory(env).catch(()=>null);
      const currentInstant=new Date();
      return json(await Promise.all(rows.map(async row=>withClassCalendarStatus({
        ...row,
        ticket_products:await classTicketProducts(env,row,{includeDisabled:true}),
        spaces_remaining:anniversary?.event?.class_id===row.id
          ? Number(anniversary.remaining||0)
          : Math.max(0,Number(row.capacity||0)-Number(row.sold||0)-Number(row.held||0)-Number(row.guest_places||0))
      },currentInstant,true))),200);
    } catch (error) {
      return json({
        error:'Classes could not be loaded from the booking database.',
        detail:String(error?.message || error || 'Unknown D1 error.'),
        reconciliation_warning
      },500);
    }
  }

  const b=await request.json().catch(()=>null);
  if(!b)return json({error:'Invalid class request.'},400);

  const action=clean(b.action,30);

  if(request.method==='POST' && action==='DUPLICATE'){
    const original=await env.BOOKINGS_DB.prepare(`SELECT * FROM classes WHERE id=?`).bind(clean(b.id,120)).first();
    if(!original)return json({error:'The class could not be found.'},404);
    const id=crypto.randomUUID();
    const start=new Date(original.starts_at);
    const end=original.ends_at?new Date(original.ends_at):null;
    start.setDate(start.getDate()+7);
    if(end)end.setDate(end.getDate()+7);
    const products=await env.BOOKINGS_DB.prepare(`SELECT * FROM class_ticket_products WHERE class_id=?`).bind(original.id).all();
    const statements=[env.BOOKINGS_DB.prepare(`
      INSERT INTO classes(id,title,venue,location,starts_at,ends_at,price_pence,capacity,status,level,public_notes,poster_url,promo_poster_url,booking_format,social_only_enabled,social_only_price_pence,social_only_entry_time)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    `).bind(
      id,original.title,original.venue,original.location,start.toISOString(),end?end.toISOString():null,
      original.price_pence,original.capacity,'draft',original.level,original.public_notes,original.poster_url||'',original.promo_poster_url||'',original.booking_format||'STANDARD',original.social_only_enabled,original.social_only_price_pence,original.social_only_entry_time
    )];
    for(const row of products.results||[])statements.push(env.BOOKINGS_DB.prepare(`INSERT INTO class_ticket_products(id,class_id,product_code,enabled,price_pence,starts_at,ends_at,entry_at,class_pass_eligible,class_pass_credit_cost,display_order) VALUES(?,?,?,?,?,datetime(?,'+7 days'),datetime(?,'+7 days'),datetime(?,'+7 days'),?,?,?)`).bind(crypto.randomUUID(),id,row.product_code,row.enabled,row.price_pence,row.starts_at,row.ends_at,row.entry_at,row.class_pass_eligible,row.class_pass_credit_cost,row.display_order));
    await env.BOOKINGS_DB.batch(statements);
    return json({ok:true,id},201);
  }

  if(request.method==='PATCH' && action==='STATUS'){
    const id=clean(b.id,120);
    const status=clean(b.status,20);
    if(!['draft','open','closed','cancelled'].includes(status))return json({error:'Invalid class status.'},400);
    if(status==='cancelled'){
      const activeResult=await env.BOOKINGS_DB.prepare(`SELECT b.*,c.title class_title,c.starts_at,c.venue,c.location FROM bookings b JOIN classes c ON c.id=b.class_id WHERE b.class_id=? AND b.status IN ('PENDING','PAID')`).bind(id).all();
      const active=activeResult?.results||[];
      await env.BOOKINGS_DB.batch([
        env.BOOKINGS_DB.prepare(`UPDATE classes SET status='cancelled',sold=0,updated_at=CURRENT_TIMESTAMP WHERE id=?`).bind(id),
        env.BOOKINGS_DB.prepare(`UPDATE bookings SET status='CANCELLED',cancellation_requested_at=COALESCE(cancellation_requested_at,CURRENT_TIMESTAMP),refund_status=CASE WHEN payment_provider='SUMUP' AND paid_at IS NOT NULL THEN COALESCE(refund_status,'REFUND_DUE') ELSE COALESCE(refund_status,'NO_PAYMENT_TAKEN') END WHERE class_id=? AND status IN ('PENDING','PAID')`).bind(id),
        env.BOOKINGS_DB.prepare(`UPDATE booking_holds SET expires_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE class_id=?`).bind(id),
        env.BOOKINGS_DB.prepare(`INSERT INTO audit_log(actor,action,target_type,target_id,metadata_json) VALUES(?,?,?,?,?)`).bind(check.state.email,'CLASS_CANCELLED','class',id,JSON.stringify({affected_bookings:active.length}))
      ]);
      for(const original of active){
        await restoreAdmissionRewardForCancelledClass(env,original,check.state.email);
        const cancelled={...original,status:'CANCELLED'};
        await deliverBookingNotification(env,cancelled,'CLASS_CANCELLED');
      }
      return json({ok:true,id,status,notified:active.length});
    }
    await env.BOOKINGS_DB.prepare(`UPDATE classes SET status=?,updated_at=CURRENT_TIMESTAMP WHERE id=?`).bind(status,id).run();
    return json({ok:true,id,status});
  }

  if(request.method==='DELETE'){
    const id=clean(b.id,120);
    const linked=await env.BOOKINGS_DB.prepare(`
      SELECT
        (SELECT COUNT(*) FROM bookings WHERE class_id=?) +
        (SELECT COUNT(*) FROM waiting_list WHERE class_id=?) +
        (SELECT COUNT(*) FROM class_guest_list WHERE class_id=?) AS linked
    `).bind(id,id,id).first();
    if(Number(linked?.linked||0)>0){
      return json({error:'This class already has bookings, waiting-list or guest-list entries. Cancel it instead of deleting it.'},409);
    }
    await env.BOOKINGS_DB.prepare(`DELETE FROM classes WHERE id=?`).bind(id).run();
    return json({ok:true});
  }

  const id=clean(b.id,120)||crypto.randomUUID();
  const title=clean(b.title,160);
  const venue=clean(b.venue,160);
  const location=clean(b.location,240);
  let starts,ends;
  try{
    starts=parseClassDateTime(b.starts_at,'Start time');
    ends=b.ends_at?parseClassDateTime(b.ends_at,'Finish time'):null;
  }catch(error){
    return json({error:error.message},400);
  }

  if(!title || !venue || !location || Number.isNaN(starts.getTime())){
    return json({error:'Please complete the class title, venue, location and start time.'},400);
  }
  if(ends && (Number.isNaN(ends.getTime()) || ends<=starts)){
    return json({error:'The finish time must be after the start time.'},400);
  }

  const status=clean(b.status,20)||'draft';
  if(!['draft','open','closed','cancelled'].includes(status))return json({error:'Invalid class status.'},400);

  const publicNotes=String(b.public_notes??'');
  if(publicNotes.length>50000)return json({error:'The class description must be 50,000 characters or fewer.'},400);

  const socialOnlyEnabled=Number(Boolean(b.social_only_enabled));
  const socialOnlyPrice=b.social_only_price_pence==null||b.social_only_price_pence===''?null:Number(b.social_only_price_pence);
  const socialOnlyEntry=clean(b.social_only_entry_time,20);
  if(socialOnlyEnabled&&(!Number.isInteger(socialOnlyPrice)||socialOnlyPrice<=0||!/^([01]\d|2[0-3]):[0-5]\d$/.test(socialOnlyEntry)))return json({error:'Social Only requires a positive price and valid 24-hour entry time.'},400);
  const anniversaryClass=id?await env.BOOKINGS_DB.prepare(`SELECT id FROM anniversary_events WHERE class_id=? AND active=1`).bind(id).first().catch(()=>null):null;
  if(socialOnlyEnabled&&anniversaryClass)return json({error:'Social Only cannot be enabled for the Anniversary event.'},409);
  const bookingFormat=clean(b.booking_format,40)||'STANDARD';
  if(!['STANDARD','BEGINNER_IMPROVER'].includes(bookingFormat))return json({error:'Unsupported class booking format.'},400);
  if(bookingFormat==='BEGINNER_IMPROVER'&&anniversaryClass)return json({error:'Beginner + Improver tickets cannot be enabled for the Anniversary event.'},409);
  let ticketProducts=[];
  try{if(bookingFormat==='BEGINNER_IMPROVER')ticketProducts=normaliseClassTicketProducts(b.ticket_products);}catch(error){return json({error:error.message},400);}
  try{if(bookingFormat==='BEGINNER_IMPROVER')validateClassTicketSchedule(ticketProducts,starts,ends);}catch(error){return json({error:error.message},400);}
  const configuredSocial=ticketProducts.find(row=>row.product_code==='SOCIAL_ONLY');

  const vals=[
    title,venue,location,starts.toISOString(),ends?ends.toISOString():null,
    Math.max(0,Number(b.price_pence)||0),Math.max(1,Number(b.capacity)||1),
    status,clean(b.level,80)||'Beginner friendly',clean(publicNotes,50000),clean(b.poster_url,500),clean(b.promo_poster_url,500),
    bookingFormat,
    bookingFormat==='BEGINNER_IMPROVER'?Number(configuredSocial?.enabled||0):socialOnlyEnabled,
    bookingFormat==='BEGINNER_IMPROVER'?Number(configuredSocial?.price_pence||0):(socialOnlyEnabled?socialOnlyPrice:null),
    bookingFormat==='BEGINNER_IMPROVER'&&configuredSocial?.entry_at?new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/London',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date(configuredSocial.entry_at)):(socialOnlyEnabled?socialOnlyEntry:null)
  ];

  if(request.method==='POST'){
    const statements=[env.BOOKINGS_DB.prepare(`
      INSERT INTO classes(id,title,venue,location,starts_at,ends_at,price_pence,capacity,status,level,public_notes,poster_url,promo_poster_url,booking_format,social_only_enabled,social_only_price_pence,social_only_entry_time)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    `).bind(id,...vals)];
    for(const row of ticketProducts)statements.push(env.BOOKINGS_DB.prepare(`INSERT INTO class_ticket_products(id,class_id,product_code,enabled,price_pence,starts_at,ends_at,entry_at,class_pass_eligible,class_pass_credit_cost,display_order) VALUES(?,?,?,?,?,?,?,?,?,?,?)`).bind(crypto.randomUUID(),id,row.product_code,row.enabled,row.price_pence,row.starts_at,row.ends_at,row.entry_at,row.class_pass_eligible,row.class_pass_credit_cost,row.display_order));
    await env.BOOKINGS_DB.batch(statements);
    const created=await env.BOOKINGS_DB.prepare(`SELECT * FROM classes WHERE id=?`).bind(id).first();
    try{await createNewClassDraft(env,created,check.state.email||'hq');}catch(error){console.error('NEW_CLASS_DRAFT_FAILED',error?.message||error);}
    return json({ok:true,id,email_draft_created:true},201);
  }

  if(request.method==='PATCH'){
    const existing=await env.BOOKINGS_DB.prepare(`SELECT * FROM classes WHERE id=?`).bind(id).first();
    if(!existing)return json({error:'The class could not be found.'},404);
    const occupied=await env.BOOKINGS_DB.prepare(`SELECT
      COALESCE((SELECT SUM(quantity) FROM bookings WHERE class_id=? AND (status='PAID' OR (status='PENDING' AND payment_provider='MANUAL'))),0)
      +COALESCE((SELECT SUM(quantity) FROM booking_holds WHERE class_id=? AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')),0)
      +COALESCE((SELECT SUM(places) FROM class_guest_list WHERE class_id=? AND status='ACTIVE'),0) total`).bind(id,id,id).first();
    if(Number(b.capacity)<Number(occupied?.total||0)){
      return json({error:`Capacity cannot be lower than the ${occupied.total} occupied or held places.`},409);
    }
    const priorProducts=await classTicketProducts(env,existing,{includeDisabled:true});
    const previousConfig=JSON.stringify((existing.booking_format||'STANDARD')==='BEGINNER_IMPROVER'
      ?{booking_format:'BEGINNER_IMPROVER',products:priorProducts.map(row=>({product_code:row.code,enabled:Number(row.enabled),price_pence:Number(row.price_pence),starts_at:row.starts_at||null,ends_at:row.ends_at||null,entry_at:row.entry_at||null,class_pass_eligible:Number(Boolean(row.class_pass_eligible)),class_pass_credit_cost:Number(row.class_pass_credit_cost||1),display_order:Number(row.display_order||0)}))}
      :{booking_format:'STANDARD',social_only_enabled:Number(existing.social_only_enabled||0),social_only_price_pence:existing.social_only_price_pence==null?null:Number(existing.social_only_price_pence),social_only_entry_time:existing.social_only_entry_time||null});
    const nextConfig=JSON.stringify(bookingFormat==='BEGINNER_IMPROVER'
      ?{booking_format:'BEGINNER_IMPROVER',products:ticketProducts}
      :{booking_format:'STANDARD',social_only_enabled:socialOnlyEnabled,social_only_price_pence:socialOnlyEnabled?socialOnlyPrice:null,social_only_entry_time:socialOnlyEnabled?socialOnlyEntry:null});
    const configChanged=previousConfig!==nextConfig;
    const related=await env.BOOKINGS_DB.prepare(`SELECT (SELECT COUNT(*) FROM bookings WHERE class_id=?)+(SELECT COUNT(*) FROM waiting_list WHERE class_id=?) count`).bind(id,id).first();
    const configReason=clean(b.ticket_configuration_reason,500);
    if(configChanged&&Number(related?.count||0)>0&&!configReason)return json({error:'Enter a reason before changing ticket products for a class with bookings or waiting-list entries.'},400);
    const activeProductHolds=configChanged?await env.BOOKINGS_DB.prepare(`SELECT COUNT(*) count FROM booking_holds WHERE class_id=? AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')`).bind(id).first():null;
    if(Number(activeProductHolds?.count||0)>0)return json({error:'Ticket products cannot be changed while active booking holds exist. Wait for the holds to complete or expire, then try again.'},409);
    const statements=[env.BOOKINGS_DB.prepare(`
      UPDATE classes
      SET title=?,venue=?,location=?,starts_at=?,ends_at=?,price_pence=?,capacity=?,status=?,level=?,public_notes=?,poster_url=?,promo_poster_url=?,booking_format=?,social_only_enabled=?,social_only_price_pence=?,social_only_entry_time=?,updated_at=CURRENT_TIMESTAMP
      WHERE id=?
    `).bind(...vals,id)];
    for(const row of ticketProducts)statements.push(env.BOOKINGS_DB.prepare(`INSERT INTO class_ticket_products(id,class_id,product_code,enabled,price_pence,starts_at,ends_at,entry_at,class_pass_eligible,class_pass_credit_cost,display_order) VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(class_id,product_code) DO UPDATE SET enabled=excluded.enabled,price_pence=excluded.price_pence,starts_at=excluded.starts_at,ends_at=excluded.ends_at,entry_at=excluded.entry_at,class_pass_eligible=excluded.class_pass_eligible,class_pass_credit_cost=excluded.class_pass_credit_cost,display_order=excluded.display_order,updated_at=CURRENT_TIMESTAMP`).bind(crypto.randomUUID(),id,row.product_code,row.enabled,row.price_pence,row.starts_at,row.ends_at,row.entry_at,row.class_pass_eligible,row.class_pass_credit_cost,row.display_order));
    if(configChanged)statements.push(env.BOOKINGS_DB.prepare(`INSERT INTO class_ticket_product_audit(operation_id,class_id,actor,reason,previous_json,next_json) VALUES(?,?,?,?,?,?)`).bind(clean(b.ticket_configuration_operation_id,100)||crypto.randomUUID(),id,check.state.email||'hq',configReason||'Initial ticket configuration',previousConfig,nextConfig));
    await env.BOOKINGS_DB.batch(statements);
    await reconcileClassSold(env,id);
    const detailsChanged=existing && (existing.starts_at!==starts.toISOString() || String(existing.venue||'')!==venue || String(existing.location||'')!==location || String(existing.title||'')!==title);
    let notified=0;
    if(detailsChanged && await automationEnabled(env,'class_updates')){
      const active=await env.BOOKINGS_DB.prepare(`SELECT b.*,c.title class_title,c.starts_at,c.ends_at,c.venue,c.location FROM bookings b JOIN classes c ON c.id=b.class_id WHERE b.class_id=? AND b.status IN ('PENDING','PAID')`).bind(id).all();
      for(const booking of active.results||[]){await deliverBookingNotification(env,booking,'CLASS_UPDATED');notified++;}
    }
    return json({ok:true,id,notified});
  }

  return json({error:'Method not allowed.'},405);
}




async function adminBootstrap(request, env) {
  const admin = adminState(request, env);
  if (!admin.email) {
    return json({
      error: 'Cloudflare Access session could not be verified. Please sign in again or refresh your HQ session.',
      code: 'ACCESS_REQUIRED'
    }, 401);
  }
  if (!admin.authorised) {
    return json({ error: 'This email is not authorised to use Boot Scootin’ HQ.', code: 'ADMIN_NOT_AUTHORISED' }, 403);
  }
  const result = {
    mode: 'protected',
    admin_email: admin.email,
    authentication: {
      access_verified: true,
      authorised: true,
      admin_email_configured: Boolean(admin.configured)
    },
    configured: {
      access: true,
      admin_email: Boolean(admin.configured),
      database: Boolean(env.BOOKINGS_DB),
      media: Boolean(env.MEDIA_BUCKET),
      sumup: sumUpConfigured(env),
      special_event_checkout_disabled: String(env.SPECIAL_EVENT_CHECKOUT_DISABLED||'').toLowerCase()==='true',
      outbound_email_disabled: String(env.OUTBOUND_EMAIL_DISABLED||'').toLowerCase()==='true'
    },
    summary: {
      upcoming_classes: 0,
      places_booked: 0,
      paid_revenue: 0,
      class_revenue: 0,
      merch_revenue: 0,
      merch_profit: 0,
      media_files: 0,
      pending_payments: 0,
      waiting_guests: 0,
      refund_review: 0,
      private_event_count: 0
    },
    classes: [],
    activity: [],
    setup_steps: [],
    warnings: []
  };

  if (!env.BOOKINGS_DB) result.setup_steps.push('Create and bind a D1 database using the binding name BOOKINGS_DB.');
  if (!env.MEDIA_BUCKET) result.setup_steps.push('Create and bind an R2 bucket using the binding name MEDIA_BUCKET.');
  if (!admin.configured) result.setup_steps.push('Add ADMIN_EMAIL as an environment variable to restrict HQ to the configured administrator address as well as the Access policy.');
  if (!sumUpConfigured(env)) result.setup_steps.push('Connect SumUp Payments after D1 and Access checks pass.');

  if (env.BOOKINGS_DB) {
    try {
      await ensureBookingSchema(env);
    } catch (error) {
      result.database_error = String(error?.message || error || 'Database setup failed.');
      result.warnings.push(`Database setup: ${result.database_error}`);
    }

    // Payment reconciliation is deliberately isolated. A SumUp timeout or an
    // unexpected provider response must not blank all HQ summary cards.
    try {
      await syncPendingSumUpBookings(env, 20);
    } catch (error) {
      result.warnings.push(`Payment reconciliation: ${String(error?.message || error || 'temporarily unavailable')}`);
    }

    const currentInstant = new Date();
    const now = currentInstant.toISOString();
    const todayStart = londonTodayStartIso(currentInstant);

    try {
      const classesResult = await env.BOOKINGS_DB.prepare(`
        SELECT
          c.id,c.title,c.venue,c.location,c.starts_at,c.ends_at,c.price_pence,c.capacity,
          COALESCE((
            SELECT SUM(b.quantity)
            FROM bookings b
            WHERE b.class_id=c.id AND (b.status='PAID' OR (b.status='PENDING' AND b.payment_provider='MANUAL'))
          ),0) AS sold,
          COALESCE((SELECT SUM(h.quantity) FROM booking_holds h WHERE h.class_id=c.id AND h.expires_at>?),0) AS held,
          COALESCE((SELECT SUM(g.places) FROM class_guest_list g WHERE g.class_id=c.id AND g.status='ACTIVE'),0) AS guest_places,
          c.status,c.level,c.public_notes
        FROM classes c
        WHERE c.starts_at >= ? AND c.status IN ('open','draft')
        ORDER BY starts_at
        LIMIT 20
      `).bind(now,todayStart).all();
      const anniversary=await anniversaryInventory(env).catch(()=>null);
      result.classes = (Array.isArray(classesResult?.results) ? classesResult.results : []).map(row=>withClassCalendarStatus({
        ...row,
        spaces_remaining:anniversary?.event?.class_id===row.id
          ? Number(anniversary.remaining||0)
          : Math.max(0,Number(row.capacity||0)-Number(row.sold||0)-Number(row.held||0)-Number(row.guest_places||0))
      },currentInstant,true));
      result.summary.upcoming_classes = result.classes.filter(row => row.status === 'open').length;
    } catch (error) {
      result.warnings.push(`Upcoming classes: ${String(error?.message || error)}`);
    }

    try {
      const stats = await env.BOOKINGS_DB.prepare(`
        SELECT
          COALESCE(SUM(CASE WHEN status IN ('PENDING','PAID') THEN quantity ELSE 0 END),0) places_booked,
          COALESCE(SUM(CASE WHEN status='PAID' THEN amount_pence ELSE 0 END),0) paid_revenue,
          COALESCE(SUM(CASE WHEN status='PENDING' THEN 1 ELSE 0 END),0) pending_payments,
          COALESCE(SUM(CASE WHEN refund_status IN ('REFUND_DUE','CREDIT_DUE','REVIEW_IF_RESOLD','ADMIN_REVIEW') THEN 1 ELSE 0 END),0) refund_review
        FROM bookings
      `).first();
      result.summary.places_booked = Number(stats?.places_booked || 0);
      result.summary.class_revenue = Number(stats?.paid_revenue || 0);
      result.summary.paid_revenue = result.summary.class_revenue;
      result.summary.pending_payments = Number(stats?.pending_payments || 0);
      result.summary.refund_review = Number(stats?.refund_review || 0);
    } catch (error) {
      result.warnings.push(`Booking totals: ${String(error?.message || error)}`);
    }

    try {
      if (sumUpConfigured(env)) {
        const pendingMerch = await env.BOOKINGS_DB.prepare(`SELECT * FROM merch_orders WHERE status='PENDING' AND provider_checkout_id IS NOT NULL ORDER BY created_at DESC LIMIT 15`).all();
        for (const order of (pendingMerch.results || [])) {
          try {
            const checkout = await retrieveSumUpCheckout(env, order.provider_checkout_id);
            const status = String(checkout?.status || '').toUpperCase();
            if (status === 'PAID') {
              const transactionId = clean(checkoutTransactionId(checkout),180) || null;
              await env.BOOKINGS_DB.prepare(`UPDATE merch_orders SET status='PAID',paid_at=COALESCE(paid_at,CURRENT_TIMESTAMP),provider_transaction_id=COALESCE(provider_transaction_id,?) WHERE id=? AND status='PENDING' AND cancelled_at IS NULL`).bind(transactionId,order.id).run();
              try { await sendMerchConfirmation(env,{...order,status:'PAID',provider_transaction_id:transactionId}); } catch (_) {}
            } else if (['FAILED','EXPIRED'].includes(status)) {
              await env.BOOKINGS_DB.prepare(`UPDATE merch_orders SET status=? WHERE id=? AND status!='CANCELLED' AND cancelled_at IS NULL`).bind(status,order.id).run();
            }
          } catch (_) {}
        }
      }
    } catch (error) {
      result.warnings.push(`Merchandise reconciliation: ${String(error?.message || error)}`);
    }

    try {
      const merchStats = await env.BOOKINGS_DB.prepare(`
        SELECT
          COALESCE(SUM(CASE WHEN status='PAID' THEN amount_pence ELSE 0 END),0) merch_revenue,
          COALESCE(SUM(CASE WHEN status='PAID' THEN ((unit_price_pence - CASE WHEN fit='womens' THEN 1700 ELSE 1200 END) * quantity) ELSE 0 END),0) merch_profit
        FROM merch_orders
      `).first();
      result.summary.merch_revenue = Number(merchStats?.merch_revenue || 0);
      result.summary.merch_profit = Number(merchStats?.merch_profit || 0);
      result.summary.paid_revenue = Number(result.summary.class_revenue || 0) + result.summary.merch_revenue;
    } catch (error) {
      result.warnings.push(`Merchandise totals: ${String(error?.message || error)}`);
    }

    try {
      const waiting = await env.BOOKINGS_DB.prepare(`
        SELECT COALESCE(SUM(quantity),0) total FROM waiting_list WHERE status='WAITING'
      `).first();
      result.summary.waiting_guests = Number(waiting?.total || 0);
    } catch (error) {
      result.warnings.push(`Waiting list: ${String(error?.message || error)}`);
    }

    try {
      const privateResult = await env.BOOKINGS_DB.prepare(`SELECT COUNT(*) total FROM private_event_inquiries`).first();
      result.summary.private_event_count = Number(privateResult?.total || 0);
    } catch (error) {
      result.warnings.push(`Private events: ${String(error?.message || error)}`);
    }

    try {
      const activityResult = await env.BOOKINGS_DB.prepare(`
        SELECT action,target_type,created_at
        FROM audit_log
        ORDER BY created_at DESC
        LIMIT 10
      `).all();
      result.activity = (Array.isArray(activityResult?.results) ? activityResult.results : []).map(row => ({
        action: row.action,
        target_type: row.target_type,
        created_at: row.created_at
      }));
    } catch (error) {
      result.warnings.push(`Recent activity: ${String(error?.message || error)}`);
    }
  }

  if (env.MEDIA_BUCKET) {
    try {
      const items = await readIndex(env);
      result.summary.media_files = items.length;
    } catch (error) {
      result.media_error = String(error?.message || error || 'Media index unavailable.');
      result.warnings.push(`Media: ${result.media_error}`);
    }
  }

  try{result.payment_reconciliation=await reconciliationWarnings(env);}catch{result.payment_reconciliation=[{code:'PAYMENT_RECONCILIATION_STORAGE_UNAVAILABLE'}];}
  return json(result);
}

async function cleanupKnownAugustTestBookings(request, env) {
  if (!env.BOOKINGS_DB) return json({ error: 'Booking database is not connected.' }, 503);
  await ensureBookingSchema(env);

  const body = await request.json().catch(() => ({}));
  if (clean(body.confirmation, 80) !== 'DELETE 3 TEST BOOKINGS') {
    return json({ error: 'Type DELETE 3 TEST BOOKINGS exactly to confirm.' }, 400);
  }

  const { results } = await env.BOOKINGS_DB.prepare(`
    SELECT *
    FROM bookings
    WHERE class_id='low-2026-08-26'
      AND status='PENDING'
      AND payment_provider='MANUAL'
      AND date(created_at)='2026-08-03'
      AND paid_at IS NULL
      AND provider_transaction_id IS NULL
      AND refund_status IS NULL
    ORDER BY created_at
  `).all();

  if ((results || []).length !== 3) {
    return json({
      error: `The cleanup expected exactly 3 matching test bookings but found ${(results || []).length}. Nothing was deleted.`,
      matched: (results || []).length
    }, 409);
  }

  let deleted = 0;

  try {
    for (const booking of results) {
      const result = await deleteTestBooking(
        env,
        booking,
        'public-pilot-known-test-cleanup'
      );
      if (result.ok) deleted += 1;
    }
  } catch (error) {
    return json({
      error: 'The test-booking cleanup could not be completed.',
      detail: String(error && error.message ? error.message : error)
    }, 500);
  }

  return json({
    ok: true,
    deleted,
    message: `${deleted} known test bookings were deleted.`
  });
}


const DEFAULT_EMAIL_TEMPLATES = [
  ['next-class','Next class reminder','Your next Boot Scootin’ class — {{class_date}}',`Hi {{first_name}},\n\nJust a reminder that our next Boot Scootin’ class is {{class_name}} on {{class_date}} at {{class_time}}, at {{venue}}.\n\nBook your place here: {{booking_link}}\n\nSee you on the dance floor!\n\nNora\nBoot Scootin’ Line Dancing`],
  ['booking-open','Booking now open','Booking is open — {{class_name}}',`Hi {{first_name}},\n\nBooking is now open for {{class_name}} on {{class_date}} at {{class_time}}.\n\nBook here: {{booking_link}}\n\nNora\nBoot Scootin’ Line Dancing`],
  ['few-spaces','Only a few spaces remaining','Only {{places_remaining}} spaces left — {{class_name}}',`Hi {{first_name}},\n\nThere are only {{places_remaining}} spaces remaining for {{class_name}} on {{class_date}}.\n\nBook here: {{booking_link}}`],
  ['new-date','New class date added','New Boot Scootin’ date added',`Hi {{first_name}},\n\nA new Boot Scootin’ class has been added: {{class_name}}, {{class_date}} at {{class_time}}, at {{venue}}.\n\nBook here: {{booking_link}}`],
  ['venue-update','Venue update','Important venue update — {{class_name}}',`Hi {{first_name}},\n\nThere is an update to the venue for {{class_name}} on {{class_date}}. The class will now take place at {{venue}}.\n\nNora`],
  ['special-event','Special event announcement','A special Boot Scootin’ event is coming',`Hi {{first_name}},\n\nWe have a special Boot Scootin’ event coming up and would love you to join us.\n\n[Add your event details here]\n\nNora`],
  ['thank-you','Thank you for coming','Thank you for dancing with us',`Hi {{first_name}},\n\nThank you for coming to {{class_name}}. I hope you had a brilliant time and I would love to see you again soon.\n\nNora`],
  ['welcome-list','Mailing-list welcome','Welcome to the Boot Scootin’ mailing list',`Hi {{first_name}},

Welcome to the Boot Scootin’ mailing list. You’ll receive class dates, reminders, special events and the latest Boot Scootin’ news.

Nora`],
  ['booking-confirmation-marketing','Booking confirmation follow-up','Your Boot Scootin’ booking is confirmed',`Hi {{first_name}},

Your place for {{class_name}} on {{class_date}} at {{class_time}} is confirmed.

Venue: {{venue}}

We can’t wait to dance with you!

Nora
Boot Scootin’ Line Dancing`],
  ['cancellation-update','Class cancellation update','Important update about {{class_name}}',`Hi {{first_name}},

Unfortunately, {{class_name}} on {{class_date}} at {{class_time}} has been cancelled.

Please accept our apologies for the inconvenience. Any payment or credit arrangements will be confirmed separately.

Nora`],
  ['refund-confirmation-marketing','Refund confirmation','Your Boot Scootin’ refund update',`Hi {{first_name}},

Your refund for {{class_name}} has been processed. Please allow the usual card-provider processing time for it to appear in your account.

Nora
Boot Scootin’ Line Dancing`],
  ['waiting-list-place','Waiting-list place available','A place is available for {{class_name}}',`Hi {{first_name}},

Good news — a place has become available for {{class_name}} on {{class_date}} at {{class_time}}.

Book here: {{booking_link}}

Places may be offered on a first-come, first-served basis.

Nora`],
  ['birthday','Happy birthday','Happy birthday from Boot Scootin’',`Hi {{first_name}},

Happy birthday from everyone at Boot Scootin’ Line Dancing! We hope you have a brilliant day filled with music, dancing and good times.

Nora`],
  ['miss-you','We haven’t seen you for a while','We miss you at Boot Scootin’',`Hi {{first_name}},

We haven’t seen you on the dance floor for a little while and wanted to say hello. We would love to welcome you back at an upcoming class.

See the latest dates here: {{booking_link}}

Nora`],
  ['monthly-newsletter','Monthly newsletter','Boot Scootin’ news and upcoming dates',`Hi {{first_name}},

Here is your latest Boot Scootin’ update.

[Add this month’s news, upcoming dates, dances and special announcements here.]

Book upcoming classes: {{booking_link}}

Nora`],
  ['new-dance','New dance learned','This week’s Boot Scootin’ dance',`Hi {{first_name}},

This week we learned a new dance at Boot Scootin’: [add dance name here].

[Add a recap, song name or practice link here.]

Happy practising!

Nora`],
  ['instructor-announcement','Instructor announcement','A message from Nora at Boot Scootin’',`Hi {{first_name}},

[Add your announcement here.]

Nora
Boot Scootin’ Line Dancing`],
  ['holiday-closure','Holiday closure','Boot Scootin’ holiday dates',`Hi {{first_name}},

Boot Scootin’ classes will pause for the following holiday dates:

[Add closure dates here.]

Classes return on [add return date].

Nora`],
  ['weather-cancellation','Weather cancellation','Weather update for {{class_name}}',`Hi {{first_name}},

Due to unsafe weather conditions, {{class_name}} on {{class_date}} has been cancelled.

Please do not travel to the venue. We will contact affected customers separately about payment or credit arrangements.

Stay safe,
Nora`]
];

async function ensureEmailCentreSchema(env){
  if(!env.BOOKINGS_DB) throw new Error('D1 booking database is not connected.');
  const statements=[
    `CREATE TABLE IF NOT EXISTS email_templates (id TEXT PRIMARY KEY,name TEXT NOT NULL,subject TEXT NOT NULL,body_text TEXT NOT NULL,is_system INTEGER NOT NULL DEFAULT 0,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)`,
    `CREATE TABLE IF NOT EXISTS email_campaigns (id TEXT PRIMARY KEY,subject TEXT NOT NULL,body_text TEXT NOT NULL,audience_type TEXT NOT NULL,audience_json TEXT,recipient_count INTEGER NOT NULL DEFAULT 0,status TEXT NOT NULL DEFAULT 'DRAFT',scheduled_at TEXT,sent_at TEXT,created_by TEXT,provider_message TEXT,error_message TEXT,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)`,
    `CREATE TABLE IF NOT EXISTS email_campaign_recipients (id TEXT PRIMARY KEY,campaign_id TEXT NOT NULL,email TEXT NOT NULL,name TEXT,status TEXT NOT NULL DEFAULT 'PENDING',provider_id TEXT,error_message TEXT,sent_at TEXT,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,UNIQUE(campaign_id,email))`,
    `CREATE TABLE IF NOT EXISTS mailing_unsubscribes (email TEXT PRIMARY KEY,unsubscribed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,source TEXT)`,
    `CREATE TABLE IF NOT EXISTS mailing_subscribers (email TEXT PRIMARY KEY,name TEXT,source TEXT NOT NULL DEFAULT 'website',subscribed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)`,
    `CREATE TABLE IF NOT EXISTS email_automation_log (automation_key TEXT PRIMARY KEY,automation_type TEXT NOT NULL,email TEXT,class_id TEXT,booking_id TEXT,provider_id TEXT,status TEXT NOT NULL DEFAULT 'SENT',error_message TEXT,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)`,
    `CREATE TABLE IF NOT EXISTS email_automation_settings (setting_key TEXT PRIMARY KEY,enabled INTEGER NOT NULL DEFAULT 1,updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)`
  ];
  for(const sql of statements) await env.BOOKINGS_DB.prepare(sql).run();
  for(const [id,name,subject,body] of DEFAULT_EMAIL_TEMPLATES){
    await env.BOOKINGS_DB.prepare(`INSERT OR IGNORE INTO email_templates(id,name,subject,body_text,is_system) VALUES(?,?,?,?,1)`).bind(id,name,subject,body).run();
  }
  for(const key of ['welcome','reminder_48h','class_day_morning','birthday','thank_you','new_class_draft','class_updates']){
    await env.BOOKINGS_DB.prepare(`INSERT OR IGNORE INTO email_automation_settings(setting_key,enabled) VALUES(?,1)`).bind(key).run();
  }
}

function emailTokenSecret(env){return String(env.MAILING_LIST_SIGNING_SECRET||env.SUMUP_OAUTH_STATE_SECRET||env.SUMUP_OAUTH_CLIENT_SECRET||'').trim()}
async function mailingToken(env,email){
  const secret=emailTokenSecret(env); if(!secret)return '';
  const key=await crypto.subtle.importKey('raw',new TextEncoder().encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign']);
  const sig=await crypto.subtle.sign('HMAC',key,new TextEncoder().encode(String(email).toLowerCase()));
  return btoa(String.fromCharCode(...new Uint8Array(sig))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
}
async function validMailingToken(env,email,token){const expected=await mailingToken(env,email);return Boolean(expected&&token&&expected===token)}

function mergeEmailText(text,recipient,klass){
  const full=String(recipient.name||'').trim(); const first=full.split(/\s+/)[0]||'there';
  const date=klass?.starts_at?new Date(klass.starts_at).toLocaleDateString('en-GB',{weekday:'long',day:'numeric',month:'long',year:'numeric',timeZone:'Europe/London'}):'';
  const time=klass?.starts_at?londonDateParts(klass.starts_at).time:'';
  const replacements={first_name:first,full_name:full||first,class_name:klass?.title||'',class_date:date,class_time:time,venue:klass?.venue||'',booking_link:klass?.booking_url||'https://bootscootinlinedancing.co.uk/bookings.html',places_remaining:String(Math.max(0,Number(klass?.capacity||0)-Number(klass?.sold||0)))};
  return String(text||'').replace(/\{\{\s*([a-z_]+)\s*\}\}/gi,(_,key)=>replacements[key]??'');
}
function emailHtmlFromText(text,unsubscribeUrl){
  const lines=String(text||'').split(/\n{2,}/).map(part=>part.trim()).filter(Boolean);
  const heading=lines.shift()||'Boot Scootin’ Line Dancing';
  return brandedEmailHtml({heading,paragraphs:lines,buttons:[{label:'View upcoming classes',href:`${SITE_ORIGIN}/bookings.html`}],unsubscribeUrl});
}


async function automationEnabled(env,key){
  await ensureEmailCentreSchema(env);
  const row=await env.BOOKINGS_DB.prepare(`SELECT enabled FROM email_automation_settings WHERE setting_key=?`).bind(key).first();
  return row ? Number(row.enabled)!==0 : true;
}
async function automationAlreadySent(env,key){
  const row=await env.BOOKINGS_DB.prepare(`SELECT status FROM email_automation_log WHERE automation_key=?`).bind(key).first();
  return row?.status==='SENT';
}
async function recordAutomation(env,key,type,email,meta={},result=null,error=null){
  await env.BOOKINGS_DB.prepare(`INSERT OR REPLACE INTO email_automation_log(automation_key,automation_type,email,class_id,booking_id,provider_id,status,error_message,created_at) VALUES(?,?,?,?,?,?,?, ?,CURRENT_TIMESTAMP)`)
    .bind(key,type,String(email||'').toLowerCase(),meta.class_id||null,meta.booking_id||null,result?.id||null,error?'FAILED':'SENT',error?clean(error?.message||error,400):null).run();
}

function classPassEmailDate(value){
  const match=String(value||'').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if(!match)return '';
  const date=new Date(Date.UTC(Number(match[1]),Number(match[2])-1,Number(match[3])));
  return new Intl.DateTimeFormat('en-GB',{weekday:'long',day:'numeric',month:'long',year:'numeric',timeZone:'UTC'}).format(date);
}

async function classPassEmailContext(env,passId){
  const pass=await env.BOOKINGS_DB.prepare(`
    SELECT mp.*,p.name product_name,a.email member_email,c.email customer_email,c.name customer_name,
      COALESCE((SELECT SUM(l.amount) FROM class_pass_credit_ledger l WHERE l.pass_id=mp.id),0) remaining_credits
    FROM member_passes mp
    JOIN class_pass_products p ON p.id=mp.product_id
    JOIN member_accounts a ON a.id=mp.member_id
    LEFT JOIN customers c ON c.id=mp.customer_id
    WHERE mp.id=?
  `).bind(passId).first();
  if(!pass)return null;
  const email=emailOk(pass.member_email)?String(pass.member_email).trim().toLowerCase():
    (emailOk(pass.customer_email)?String(pass.customer_email).trim().toLowerCase():'');
  return {...pass,email,remaining_credits:Number(pass.remaining_credits||0)};
}

function classPassEmailCopy(type,pass,details={}){
  const remaining=Number(pass.remaining_credits||0);
  const validDate=classPassEmailDate(pass.valid_through);
  const common=`${pass.product_name}. Valid until ${validDate}. ${remaining} class credit${remaining===1?'':'s'} remaining.`;
  if(type==='CLASS_PASS_PURCHASED')return {subject:`Your ${pass.product_name} is ready`,heading:'Your class pass is ready',paragraphs:['Your secure one-off payment has been confirmed. This class pass is not a subscription.',common]};
  if(type==='CLASS_PASS_ONE_REMAINING')return {subject:'You have one class credit remaining',heading:'One class credit remaining',paragraphs:[common,'Book your next class whenever you are ready.']};
  if(type==='CLASS_PASS_FINAL_USED')return {subject:'Your final class-pass credit has been used',heading:'Your final credit has been used',paragraphs:[common,'Your existing class bookings remain safely confirmed.']};
  if(type==='CLASS_PASS_CREDIT_RETURNED')return {subject:'Your class credit has been returned',heading:'Class credit returned',paragraphs:[details.classSummary||'Your eligible cancellation has been recorded.',common,'The original pass expiry date has not changed.']};
  if(type==='CLASS_PASS_EXPIRY_7_DAYS')return {subject:`Your ${pass.product_name} expires in 7 days`,heading:'Seven days left on your class pass',paragraphs:[common,'Unused credits cannot be used after the valid-until date, so book soon if you would like to use them.']};
  return {subject:`Your ${pass.product_name} has expired`,heading:'Your class pass has expired',paragraphs:[`${pass.product_name} expired on ${validDate}.`,`${remaining} unused class credit${remaining===1?' was':'s were'} remaining when the pass expired. These credits are no longer spendable.`]};
}

async function sendClassPassEmailOnce(env,{key,type,passId,bookingId=null,details={}}){
  await ensureEmailCentreSchema(env);
  const pass=await classPassEmailContext(env,passId);
  if(!pass)return {skipped:true,reason:'Class pass not found.'};
  const existing=await env.BOOKINGS_DB.prepare(`SELECT status,created_at FROM email_automation_log WHERE automation_key=?`).bind(key).first();
  if(existing?.status==='SENT'||existing?.status==='SKIPPED')return {skipped:true,reason:'Already processed.'};
  const today=londonCalendarDate();
  const stillRelevant=type==='CLASS_PASS_PURCHASED'?pass.status==='ACTIVE':
    type==='CLASS_PASS_ONE_REMAINING'?pass.status==='ACTIVE'&&pass.remaining_credits===1:
    type==='CLASS_PASS_FINAL_USED'?pass.status==='ACTIVE'&&pass.remaining_credits===0:
    type==='CLASS_PASS_EXPIRY_7_DAYS'?pass.status==='ACTIVE'&&pass.remaining_credits>0&&pass.valid_through===addCalendarDays(today,7):
    type==='CLASS_PASS_EXPIRED'?pass.status==='ACTIVE'&&String(pass.valid_through||'')<today:true;
  if(!stillRelevant){
    if(existing)await env.BOOKINGS_DB.prepare(`UPDATE email_automation_log SET status='SKIPPED',error_message='Lifecycle event is no longer current.' WHERE automation_key=? AND status IN ('FAILED','PROCESSING')`).bind(key).run();
    return {skipped:true,reason:'Lifecycle event is no longer current.'};
  }
  if(!pass.email){
    await env.BOOKINGS_DB.prepare(`INSERT OR REPLACE INTO email_automation_log(automation_key,automation_type,email,booking_id,status,error_message,created_at) VALUES(?,?,?,?,'SKIPPED','Member email is unavailable.',CURRENT_TIMESTAMP)`).bind(key,type,'',bookingId).run();
    return {skipped:true,reason:'Member email is unavailable.'};
  }
  let claimed;
  if(existing?.status==='FAILED'){
    claimed=await env.BOOKINGS_DB.prepare(`UPDATE email_automation_log SET status='PROCESSING',error_message=NULL,created_at=CURRENT_TIMESTAMP WHERE automation_key=? AND status='FAILED'`).bind(key).run();
  }else if(existing?.status==='PROCESSING'&&Date.now()-new Date(`${String(existing.created_at||'').replace(' ','T')}Z`).getTime()>15*60*1000){
    claimed=await env.BOOKINGS_DB.prepare(`UPDATE email_automation_log SET created_at=CURRENT_TIMESTAMP WHERE automation_key=? AND status='PROCESSING' AND created_at=?`).bind(key,existing.created_at).run();
  }else{
    claimed=await env.BOOKINGS_DB.prepare(`INSERT OR IGNORE INTO email_automation_log(automation_key,automation_type,email,booking_id,status,created_at) VALUES(?,?,?,?, 'PROCESSING',CURRENT_TIMESTAMP)`).bind(key,type,pass.email,bookingId).run();
  }
  if(Number(claimed?.meta?.changes||0)!==1)return {skipped:true,reason:'Already processing.'};
  const copy=classPassEmailCopy(type,pass,details);
  const html=brandedEmailHtml({heading:copy.heading,greeting:`Hi ${String(pass.customer_name||'there').trim().split(/\s+/)[0]||'there'},`,paragraphs:copy.paragraphs,buttons:[{label:'View my class passes',href:`${SITE_ORIGIN}/member-hub.html#class-passes`},{label:'Book a class',href:`${SITE_ORIGIN}/bookings.html`,secondary:true}]});
  const text=[copy.heading,...copy.paragraphs,`View my class passes: ${SITE_ORIGIN}/member-hub.html#class-passes`,`Book a class: ${SITE_ORIGIN}/bookings.html`].join('\n\n');
  try{
    const result=await sendTransactionalEmail(env,pass.email,copy.subject,html,text,'members',{idempotencyKey:key});
    if(result?.skipped)throw new Error(result.reason||'Email provider is not configured.');
    await env.BOOKINGS_DB.prepare(`UPDATE email_automation_log SET status='SENT',provider_id=?,error_message=NULL WHERE automation_key=? AND status='PROCESSING'`).bind(result.id||null,key).run();
    return {sent:true,id:result.id||null};
  }catch(error){
    await env.BOOKINGS_DB.prepare(`UPDATE email_automation_log SET status='FAILED',error_message=? WHERE automation_key=? AND status='PROCESSING'`).bind(clean(error?.message||error,400),key).run();
    return {sent:false,error:clean(error?.message||error,400)};
  }
}

async function retryClassPassEmails(env){
  const rows=await env.BOOKINGS_DB.prepare(`
    SELECT automation_key,automation_type,booking_id FROM email_automation_log
    WHERE automation_type IN ('CLASS_PASS_PURCHASED','CLASS_PASS_ONE_REMAINING','CLASS_PASS_FINAL_USED','CLASS_PASS_CREDIT_RETURNED','CLASS_PASS_EXPIRY_7_DAYS','CLASS_PASS_EXPIRED')
      AND (status='FAILED' OR (status='PROCESSING' AND created_at<datetime('now','-15 minutes')))
    ORDER BY created_at LIMIT 100
  `).all();
  let sent=0,failed=0,skipped=0;
  for(const row of rows.results||[]){
    let passId=String(row.automation_key||'').slice(String(row.automation_type||'').length+1);
    if(row.automation_type==='CLASS_PASS_CREDIT_RETURNED'){
      const ledger=await env.BOOKINGS_DB.prepare(`SELECT pass_id,booking_id FROM class_pass_credit_ledger WHERE id=? AND event_type='CLASS_CREDIT_RETURN' AND amount>0`).bind(passId).first();
      passId=ledger?.pass_id||'';
      if(ledger?.booking_id)row.booking_id=ledger.booking_id;
    }
    const result=passId?await sendClassPassEmailOnce(env,{key:row.automation_key,type:row.automation_type,passId,bookingId:row.booking_id||null}):{skipped:true};
    if(result.sent)sent++;else if(result.error)failed++;else skipped++;
  }
  return {sent,failed,skipped,candidates:(rows.results||[]).length};
}

async function sendClassPassBalanceEmail(env,passId,bookingId,ledgerId){
  const pass=await classPassEmailContext(env,passId);
  if(!pass)return {skipped:true};
  if(pass.remaining_credits===1)return sendClassPassEmailOnce(env,{key:`CLASS_PASS_ONE_REMAINING:${passId}`,type:'CLASS_PASS_ONE_REMAINING',passId,bookingId});
  if(pass.remaining_credits===0)return sendClassPassEmailOnce(env,{key:`CLASS_PASS_FINAL_USED:${passId}`,type:'CLASS_PASS_FINAL_USED',passId,bookingId,details:{ledgerId}});
  return {skipped:true};
}

async function processClassPassAutomation(env){
  const retries=await retryClassPassEmails(env);
  const today=londonCalendarDate();
  const expiryTarget=addCalendarDays(today,7);
  const expiring=await env.BOOKINGS_DB.prepare(`
    SELECT mp.id FROM member_passes mp
    WHERE mp.status='ACTIVE' AND mp.valid_through=?
      AND COALESCE((SELECT SUM(l.amount) FROM class_pass_credit_ledger l WHERE l.pass_id=mp.id),0)>0
    LIMIT 250
  `).bind(expiryTarget).all();
  const expired=await env.BOOKINGS_DB.prepare(`
    SELECT mp.id FROM member_passes mp WHERE mp.status='ACTIVE' AND mp.valid_through<? LIMIT 250
  `).bind(today).all();
  let sent=0,failed=0,skipped=0;
  for(const row of expiring.results||[]){
    const result=await sendClassPassEmailOnce(env,{key:`CLASS_PASS_EXPIRY_7_DAYS:${row.id}`,type:'CLASS_PASS_EXPIRY_7_DAYS',passId:row.id});
    if(result.sent)sent++;else if(result.error)failed++;else skipped++;
  }
  for(const row of expired.results||[]){
    const result=await sendClassPassEmailOnce(env,{key:`CLASS_PASS_EXPIRED:${row.id}`,type:'CLASS_PASS_EXPIRED',passId:row.id});
    if(result.sent)sent++;else if(result.error)failed++;else skipped++;
  }
  return {sent,failed,skipped,retries,expiring_candidates:(expiring.results||[]).length,expired_candidates:(expired.results||[]).length};
}
async function marketingSuppression(env,email){
  if(!email)return null;
  return env.BOOKINGS_DB.prepare(`SELECT email,source FROM mailing_unsubscribes WHERE lower(email)=lower(?)`).bind(email).first();
}
function isOwnerAccountRemovalSuppression(row){
  return String(row?.source||'').trim().toUpperCase()==='OWNER_ACCOUNT_REMOVAL';
}
async function sendMarketingAutomation(env,{key,type,email,name,subject,text,senderType='general',klass=null,meta={}}){
  if(!email || await automationAlreadySent(env,key)) return {skipped:true,reason:'Already sent or missing email.'};
  const unsub=await marketingSuppression(env,email);
  if(unsub) return {skipped:true,reason:'Unsubscribed.'};
  const token=await mailingToken(env,email);
  const unsubscribeUrl=token?`${SITE_ORIGIN}/api/email/unsubscribe?email=${encodeURIComponent(email)}&token=${encodeURIComponent(token)}`:'';
  const recipient={email,name:name||'there'};
  const mergedSubject=mergeEmailText(subject,recipient,klass);
  const mergedText=mergeEmailText(text,recipient,klass);
  try{
    const result=await sendTransactionalEmail(env,email,mergedSubject,emailHtmlFromText(mergedText,unsubscribeUrl),mergedText,senderType);
    if(result?.skipped) return result;
    await recordAutomation(env,key,type,email,meta,result,null);
    return result;
  }catch(error){await recordAutomation(env,key,type,email,meta,null,error);throw error;}
}
async function sendMailingWelcome(env,email,name,promotionCode=''){
  if(!(await automationEnabled(env,'welcome'))) return {skipped:true};
  const key=`WELCOME:${String(email).toLowerCase()}`;
  const offer=promotionCode?`\n\nYour personal 10% welcome code is ${promotionCode}. It can be used once on your first eligible regular class booking.`:'';
  return sendMarketingAutomation(env,{key,type:'WELCOME',email,name,subject:'Welcome to the Boot Scootin’ mailing list',text:`Hi {{first_name}},\n\nWelcome to the Boot Scootin’ mailing list. You’ll receive class dates, reminders, special events and the latest Boot Scootin’ news.${offer}\n\nView upcoming classes: ${SITE_ORIGIN}/bookings.html\n\nNora\nBoot Scootin’ Line Dancing`});
}
function londonPartsNow(date=new Date()){
  const parts=new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/London',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',hour12:false}).formatToParts(date);
  return Object.fromEntries(parts.map(p=>[p.type,p.value]));
}
async function processBirthdayEmails(env){
  if(!(await automationEnabled(env,'birthday'))) return {processed:0};
  const nowParts=londonPartsNow();
  if(Number(nowParts.hour)<8 || Number(nowParts.hour)>10) return {processed:0};
  const md=`${nowParts.month}-${nowParts.day}`; const year=nowParts.year;
  const rows=await env.BOOKINGS_DB.prepare(`SELECT p.customer_key email,p.birthday,MAX(b.customer_name) name FROM customer_crm_profiles p JOIN bookings b ON lower(b.customer_email)=lower(p.customer_key) LEFT JOIN mailing_unsubscribes u ON lower(u.email)=lower(p.customer_key) WHERE p.birthday IS NOT NULL AND substr(p.birthday,6,5)=? AND b.marketing_consent=1 AND u.email IS NULL GROUP BY p.customer_key,p.birthday LIMIT 250`).bind(md).all();
  let processed=0;
  for(const row of rows.results||[]){
    const key=`BIRTHDAY:${year}:${String(row.email).toLowerCase()}`;
    const r=await sendMarketingAutomation(env,{key,type:'BIRTHDAY',email:row.email,name:row.name,subject:'Happy birthday from Boot Scootin’',text:`Hi {{first_name}},\n\nHappy birthday from everyone at Boot Scootin’ Line Dancing! We hope you have a brilliant day filled with music, dancing and good times.\n\nNora\nBoot Scootin’ Line Dancing`,senderType:'members'});
    if(!r?.skipped) processed++;
  }
  return {processed};
}
async function createNewClassDraft(env,klass,createdBy='hq'){
  if(!(await automationEnabled(env,'new_class_draft')) || !klass || klass.status==='cancelled') return;
  const exists=await env.BOOKINGS_DB.prepare(`SELECT id FROM email_campaigns WHERE audience_type='subscribers' AND json_extract(audience_json,'$.automation_class_id')=? AND status='DRAFT'`).bind(klass.id).first();
  if(exists) return;
  const id=crypto.randomUUID();
  await env.BOOKINGS_DB.prepare(`INSERT INTO email_campaigns(id,subject,body_text,audience_type,audience_json,status,created_by) VALUES(?,?,?,?,?,'DRAFT',?)`).bind(id,'New Boot Scootin’ class added — {{class_date}}',`Hi {{first_name}},\n\nA new Boot Scootin’ class has been added.\n\n{{class_name}}\n{{class_date}} at {{class_time}}\n{{venue}}\n\nBook here: {{booking_link}}\n\nNora\nBoot Scootin’ Line Dancing`,'subscribers',JSON.stringify({class_id:klass.id,automation_class_id:klass.id,sender_type:'bookings'}),createdBy).run();
}

async function resolveEmailAudience(env,type,payload={}){
  await ensureEmailCentreSchema(env);
  let rows=[]; let klass=null;
  const classId=String(payload.class_id||'').trim();
  if(type==='subscribers'){
    const r=await env.BOOKINGS_DB.prepare(`
      SELECT email,MAX(name) name FROM (
        SELECT lower(b.customer_email) email,MAX(b.customer_name) name
        FROM bookings b
        LEFT JOIN mailing_unsubscribes u ON lower(u.email)=lower(b.customer_email)
        WHERE b.marketing_consent=1 AND u.email IS NULL
        GROUP BY lower(b.customer_email)
        UNION ALL
        SELECT lower(s.email) email,MAX(s.name) name
        FROM mailing_subscribers s
        LEFT JOIN mailing_unsubscribes u ON lower(u.email)=lower(s.email)
        WHERE u.email IS NULL
        GROUP BY lower(s.email)
      ) GROUP BY email ORDER BY email
    `).all(); rows=r.results||[];
  }else if(type==='all_customers'){
    const r=await env.BOOKINGS_DB.prepare(`SELECT lower(customer_email) email,MAX(customer_name) name FROM bookings WHERE customer_email IS NOT NULL AND customer_email<>'' GROUP BY lower(customer_email) ORDER BY MAX(created_at) DESC`).all(); rows=r.results||[];
  }else if(type==='class_bookings'){
    if(!classId) throw new Error('Choose a class first.');
    const r=await env.BOOKINGS_DB.prepare(`SELECT lower(customer_email) email,MAX(customer_name) name FROM bookings WHERE class_id=? AND status IN ('PAID','PENDING') GROUP BY lower(customer_email)`).bind(classId).all(); rows=r.results||[];
  }else if(type==='class_attendees'){
    if(!classId) throw new Error('Choose a class first.');
    const r=await env.BOOKINGS_DB.prepare(`SELECT lower(b.customer_email) email,MAX(b.customer_name) name FROM attendance a JOIN bookings b ON b.id=a.booking_id WHERE b.class_id=? GROUP BY lower(b.customer_email)`).bind(classId).all(); rows=r.results||[];
  }else if(type==='waiting_list'){
    if(!classId) throw new Error('Choose a class first.');
    const r=await env.BOOKINGS_DB.prepare(`SELECT lower(customer_email) email,MAX(customer_name) name FROM waiting_list WHERE class_id=? AND status='WAITING' GROUP BY lower(customer_email)`).bind(classId).all(); rows=r.results||[];
  }else if(type==='selected_customers'){
    const selected=Array.isArray(payload.selected_emails)?payload.selected_emails:[];
    rows=selected.map(email=>({email:String(email||'').trim().toLowerCase(),name:''}));
    if(rows.length){
      const all=await env.BOOKINGS_DB.prepare(`SELECT lower(customer_email) email,MAX(customer_name) name FROM bookings GROUP BY lower(customer_email)`).all();
      const names=new Map((all.results||[]).map(r=>[r.email,r.name])); rows=rows.map(r=>({...r,name:names.get(r.email)||r.email.split('@')[0]}));
    }
  }else if(type==='selected'){
    rows=String(payload.emails||'').split(/[\s,;]+/).filter(Boolean).map(email=>({email:email.toLowerCase(),name:email.split('@')[0]}));
  }else{
    throw new Error('Choose a valid audience.');
  }
  if(classId){klass=await env.BOOKINGS_DB.prepare(`SELECT * FROM classes WHERE id=?`).bind(classId).first();}
  const unsub=await env.BOOKINGS_DB.prepare(`SELECT lower(email) email FROM mailing_unsubscribes`).all().catch(()=>({results:[]}));
  const blocked=new Set((unsub.results||[]).map(r=>r.email));
  const seen=new Set(); rows=rows.filter(r=>/^\S+@\S+\.\S+$/.test(String(r.email||''))&&!blocked.has(r.email)&&!seen.has(r.email)&&(seen.add(r.email),true));
  return {recipients:rows,klass};
}

async function sendCampaign(env,campaignId){
  await ensureEmailCentreSchema(env);
  const campaign=await env.BOOKINGS_DB.prepare(`SELECT * FROM email_campaigns WHERE id=?`).bind(campaignId).first();
  if(!campaign)throw new Error('Campaign not found.');
  if(campaign.status==='SENT')return {sent:campaign.recipient_count||0,already:true};
  const audience=JSON.parse(campaign.audience_json||'{}');
  const resolved=await resolveEmailAudience(env,campaign.audience_type,audience);
  if(!resolved.recipients.length)throw new Error('This audience has no eligible recipients.');
  await env.BOOKINGS_DB.prepare(`UPDATE email_campaigns SET status='SENDING',recipient_count=?,updated_at=CURRENT_TIMESTAMP WHERE id=?`).bind(resolved.recipients.length,campaignId).run();
  let sent=0,failed=0,suppressed=0;
  for(const recipient of resolved.recipients.slice(0,500)){
    const rid=crypto.randomUUID();
    if(await marketingSuppression(env,recipient.email)){
      await env.BOOKINGS_DB.prepare(`INSERT OR REPLACE INTO email_campaign_recipients(id,campaign_id,email,name,status,error_message) VALUES(?,?,?,?,?,?)`).bind(rid,campaignId,recipient.email,recipient.name||'','SUPPRESSED','Marketing suppression active').run();
      suppressed++;
      continue;
    }
    try{
      const subject=mergeEmailText(campaign.subject,recipient,resolved.klass);
      const body=mergeEmailText(campaign.body_text,recipient,resolved.klass);
      const token=campaign.audience_type==='subscribers'?await mailingToken(env,recipient.email):'';
      const unsubscribe=token?`https://bootscootinlinedancing.co.uk/api/email/unsubscribe?email=${encodeURIComponent(recipient.email)}&token=${encodeURIComponent(token)}`:'';
      const senderType=String(audience.sender_type||'general');
      const result=await sendTransactionalEmail(env,recipient.email,subject,emailHtmlFromText(body,unsubscribe),body,senderType);
      if(result.skipped)throw new Error(result.reason||'Email provider is not configured.');
      await env.BOOKINGS_DB.prepare(`INSERT OR REPLACE INTO email_campaign_recipients(id,campaign_id,email,name,status,provider_id,sent_at) VALUES(?,?,?,?,?,?,CURRENT_TIMESTAMP)`).bind(rid,campaignId,recipient.email,recipient.name||'', 'SENT',result.id||'').run(); sent++;
    }catch(error){
      await env.BOOKINGS_DB.prepare(`INSERT OR REPLACE INTO email_campaign_recipients(id,campaign_id,email,name,status,error_message) VALUES(?,?,?,?,?,?)`).bind(rid,campaignId,recipient.email,recipient.name||'','FAILED',clean(error.message||error,300)).run(); failed++;
    }
  }
  const finalStatus=sent>0?(failed?'PARTIAL':'SENT'):'FAILED';
  await env.BOOKINGS_DB.prepare(`UPDATE email_campaigns SET status=?,sent_at=CURRENT_TIMESTAMP,provider_message=?,error_message=?,updated_at=CURRENT_TIMESTAMP WHERE id=?`).bind(finalStatus,`${sent} sent`,failed?`${failed} failed`:null,campaignId).run();
  return {sent,failed,suppressed,status:finalStatus};
}

async function processAutomaticBookingNotifications(env){
  if(env.BOOKINGS_DB)await processBookingConfirmations(env);
  if(!env.BOOKINGS_DB || !notificationConfig(env).emailReady) return { skipped:true };
  await ensureBookingSchema(env); await ensureEmailCentreSchema(env);
  const now=Date.now(); let processed=0;
  if(await automationEnabled(env,'reminder_48h')){
    const from=new Date(now+47*3600000).toISOString(),to=new Date(now+49*3600000).toISOString();
    const rows=await env.BOOKINGS_DB.prepare(`SELECT b.*,c.title class_title,c.starts_at,c.ends_at,c.venue,c.location FROM bookings b JOIN classes c ON c.id=b.class_id WHERE b.status IN ('PAID','PENDING') AND c.status<>'cancelled' AND c.starts_at>=? AND c.starts_at<? LIMIT 250`).bind(from,to).all();
    for(const booking of rows.results||[]){await deliverBookingNotification(env,booking,'CLASS_REMINDER_48H');processed++;}
  }
  if(await automationEnabled(env,'class_day_morning')){
    const p=londonPartsNow();
    if(Number(p.hour)>=8 && Number(p.hour)<=10){
      const from=new Date(now).toISOString(),to=new Date(now+20*3600000).toISOString();
      const rows=await env.BOOKINGS_DB.prepare(`SELECT b.*,c.title class_title,c.starts_at,c.ends_at,c.venue,c.location FROM bookings b JOIN classes c ON c.id=b.class_id WHERE b.status IN ('PAID','PENDING') AND c.status<>'cancelled' AND c.starts_at>=? AND c.starts_at<? LIMIT 250`).bind(from,to).all();
      for(const booking of rows.results||[]){const cp=londonPartsNow(new Date(booking.starts_at));if(cp.year===p.year&&cp.month===p.month&&cp.day===p.day){await deliverBookingNotification(env,booking,'CLASS_DAY_MORNING');processed++;}}
    }
  }
  if(await automationEnabled(env,'thank_you')){
    const thankFrom=new Date(now-36*3600000).toISOString(),thankTo=new Date(now-2*3600000).toISOString();
    const attended=await env.BOOKINGS_DB.prepare(`SELECT DISTINCT b.*,c.title class_title,c.starts_at,c.ends_at,c.venue,c.location FROM attendance a JOIN bookings b ON b.id=a.booking_id JOIN classes c ON c.id=b.class_id WHERE c.starts_at>=? AND c.starts_at<? LIMIT 250`).bind(thankFrom,thankTo).all();
    for(const booking of attended.results||[]){await deliverBookingNotification(env,booking,'THANK_YOU_AFTER_CLASS');processed++;}
  }
  const birthdays=await processBirthdayEmails(env);
  const classPasses=await processClassPassAutomation(env);
  return {processed,birthdays:birthdays.processed||0,class_passes:classPasses};
}

async function processDueCampaigns(env){
  await ensureEmailCentreSchema(env);
  const r=await env.BOOKINGS_DB.prepare(`SELECT id FROM email_campaigns WHERE status='SCHEDULED' AND scheduled_at<=CURRENT_TIMESTAMP ORDER BY scheduled_at LIMIT 10`).all();
  const results=[]; for(const row of r.results||[]){try{results.push({id:row.id,...await sendCampaign(env,row.id)})}catch(error){await env.BOOKINGS_DB.prepare(`UPDATE email_campaigns SET status='FAILED',error_message=?,updated_at=CURRENT_TIMESTAMP WHERE id=?`).bind(clean(error.message||error,300),row.id).run();results.push({id:row.id,error:error.message});}}
  return results;
}

function automaticScheduleConfigured(env){
  return String(env.EMAIL_AUTOMATION_CRON_CONFIGURED||'').trim().toLowerCase()==='true';
}


async function sha256Hex(value) {
  const bytes = new TextEncoder().encode(String(value || ''));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

async function secureSecretMatch(provided, expected) {
  if (!provided || !expected) return false;
  const [left, right] = await Promise.all([sha256Hex(provided), sha256Hex(expected)]);
  if (left.length !== right.length) return false;
  let difference = 0;
  for (let index = 0; index < left.length; index += 1) {
    difference |= left.charCodeAt(index) ^ right.charCodeAt(index);
  }
  return difference === 0;
}

async function runPaymentReconciliation(request,env){
  if(request.method!=='POST')return json({error:'POST required.'},405);
  const expected=String(env.EMAIL_AUTOMATION_SECRET||'').trim();
  const provided=String(request.headers.get('authorization')||'').replace(/^Bearer /i,'');
  if(!expected||!await secureSecretMatch(provided,expected))return json({error:'Not authorised.'},401);
  try{
    const services={
      retrieve:(kind,id)=>retrieveSumUpCheckout(env,id,kind==='special'?'SUMUP_SPECIAL_EVENTS_API_KEY':'SUMUP_API_KEY'),
      regular:(booking,checkout)=>applySumUpCheckoutState(env,booking,checkout,'SUMUP_SCHEDULED_RECOVERY'),
      special:async(booking,checkout)=>{await applySpecialEventCheckoutState(env,booking,checkout);await processSpecialEventConfirmations(env,(to,subject,html,text,options)=>sendTransactionalEmail(env,to,subject,html,text,'events',options),1,{bookingId:booking.id});}
    };
    const result=await runBoundedReconciliation(env,services);
    await recoverWaitlistCheckout(env,{...services,list:async reference=>{
      const response=await specialEventSumUpFetch(env,`/v0.1/checkouts?checkout_reference=${encodeURIComponent(reference)}`);
      return response.ok?response.json():null;
    }}).catch(()=>console.warn('WAITLIST_CHECKOUT_REFERENCE_REVIEW'));
    await recoverComplimentaryCheckout(env,{...services,list:async reference=>{
      const response=await sumUpFetch(env,`/v0.1/checkouts?checkout_reference=${encodeURIComponent(reference)}`);
      return response.ok?response.json():null;
    }}).catch(()=>console.warn('COMPLIMENTARY_CHECKOUT_REFERENCE_REVIEW'));
    await expireRegularClassWaitlist(env).catch(()=>console.warn('REGULAR_WAITLIST_EXPIRY_REVIEW'));
    return json({ok:true,...result});
  }catch{return json({error:'Payment reconciliation unavailable; inspect HQ. No provider error is treated as failed payment.'},503);}
}

async function runProtectedEmailAutomations(request, env) {
  if (request.method !== 'POST') return json({ error: 'Method not allowed.' }, 405);
  const expected = String(env.EMAIL_AUTOMATION_SECRET || '').trim();
  if (!expected) return json({ error: 'EMAIL_AUTOMATION_SECRET is not configured on the main Pages project.', code: 'AUTOMATION_SECRET_MISSING' }, 503);
  const authorization = String(request.headers.get('authorization') || '');
  const provided = authorization.toLowerCase().startsWith('bearer ') ? authorization.slice(7).trim() : String(request.headers.get('x-automation-secret') || '').trim();
  if (!(await secureSecretMatch(provided, expected))) return json({ error: 'Not authorised.', code: 'AUTOMATION_NOT_AUTHORISED' }, 401);

  const startedAt = new Date().toISOString();
  try {
    const [campaigns, journeys, specialEventReconciliation, specialEventConfirmations] = await Promise.all([
      processDueCampaigns(env),
      processAutomaticBookingNotifications(env),
      Promise.resolve({delegated:true,enabled:reconciliationEnabled(env)}),
      processSpecialEventConfirmations(env,(to,subject,html,text,options)=>sendTransactionalEmail(env,to,subject,html,text,'events',options))
    ]);
    return json({
      ok: true,
      started_at: startedAt,
      finished_at: new Date().toISOString(),
      scheduled_campaigns: campaigns,
      automatic_journeys: journeys,
      special_event_reconciliation: specialEventReconciliation,
      special_event_confirmations: specialEventConfirmations
    });
  } catch (error) {
    console.error('PROTECTED_EMAIL_AUTOMATION_ERROR', error?.stack || error);
    return json({
      error: `Email automation failed: ${clean(error?.message || error, 500)}`,
      code: 'EMAIL_AUTOMATION_FAILED',
      started_at: startedAt
    }, 500);
  }
}

async function adminEmailCentre(request,env,ctx){
  try { return await adminEmailCentreInner(request,env,ctx); }
  catch(error){
    console.error('EMAIL_CENTRE_ERROR', error?.stack || error);
    return json({error:`Email Centre error: ${clean(error?.message || error, 500)}`,code:'EMAIL_CENTRE_ERROR'},500);
  }
}

async function adminEmailCentreInner(request,env,ctx){
  const check=requireAccessAdmin(request,env);if(check.response)return check.response;
  await ensureBookingSchema(env); await ensureEmailCentreSchema(env);
  if(request.method==='GET'){
    const [templates,campaigns,subscribers,classes]=await Promise.all([
      env.BOOKINGS_DB.prepare(`SELECT * FROM email_templates ORDER BY is_system DESC,name`).all(),
      env.BOOKINGS_DB.prepare(`SELECT ec.*,c.starts_at automation_class_starts_at FROM email_campaigns ec LEFT JOIN classes c ON c.id=COALESCE(json_extract(ec.audience_json,'$.automation_class_id'),json_extract(ec.audience_json,'$.class_id')) ORDER BY ec.created_at DESC LIMIT 50`).all(),
      env.BOOKINGS_DB.prepare(`
        SELECT email,MAX(name) name,MAX(phone) phone,MAX(last_booking_at) last_booking_at FROM (
          SELECT lower(b.customer_email) email,MAX(b.customer_name) name,MAX(b.customer_phone) phone,MAX(b.created_at) last_booking_at
          FROM bookings b
          LEFT JOIN mailing_unsubscribes u ON lower(u.email)=lower(b.customer_email)
          WHERE b.marketing_consent=1 AND u.email IS NULL
          GROUP BY lower(b.customer_email)
          UNION ALL
          SELECT lower(s.email) email,MAX(s.name) name,'' phone,MAX(s.subscribed_at) last_booking_at
          FROM mailing_subscribers s
          LEFT JOIN mailing_unsubscribes u ON lower(u.email)=lower(s.email)
          WHERE u.email IS NULL
          GROUP BY lower(s.email)
        ) GROUP BY email ORDER BY last_booking_at DESC
      `).all(),
      env.BOOKINGS_DB.prepare(`SELECT id,title,starts_at,venue,capacity,sold FROM classes ORDER BY starts_at DESC LIMIT 100`).all()
    ]);
    const customers=await env.BOOKINGS_DB.prepare(`SELECT lower(customer_email) email,MAX(customer_name) name,MAX(created_at) last_booking_at FROM bookings WHERE customer_email IS NOT NULL AND customer_email<>'' GROUP BY lower(customer_email) ORDER BY last_booking_at DESC LIMIT 1000`).all();
    const automations=await env.BOOKINGS_DB.prepare(`SELECT setting_key,enabled FROM email_automation_settings ORDER BY setting_key`).all();
    const automationHistory=await env.BOOKINGS_DB.prepare(`SELECT * FROM email_automation_log ORDER BY created_at DESC LIMIT 50`).all();
    const schedulingReady=automaticScheduleConfigured(env);
    return json({provider:{ready:notificationConfig(env).emailReady,from:emailSender(env,'general'),senders:{general:emailSender(env,'general'),bookings:emailSender(env,'bookings'),events:emailSender(env,'events'),members:emailSender(env,'members')},scheduling_ready:schedulingReady,cron_note:schedulingReady?'Automatic scheduled processing is configured.':'Automatic scheduled processing is not yet confirmed. Use “Process due emails now” until the separate Cron Worker is deployed and verified.'},templates:templates.results||[],campaigns:campaigns.results||[],subscribers:subscribers.results||[],customers:customers.results||[],classes:classes.results||[],automations:automations.results||[],automation_history:automationHistory.results||[]});
  }
  if(request.method!=='POST')return json({error:'Method not allowed.'},405);
  let body;try{body=await request.json()}catch{return json({error:'Invalid request.'},400)}
  const action=String(body.action||'');
  if(action==='SAVE_AUTOMATIONS'){
    const settings=body.settings||{};
    for(const key of ['welcome','reminder_48h','class_day_morning','birthday','thank_you','new_class_draft','class_updates']){
      await env.BOOKINGS_DB.prepare(`INSERT INTO email_automation_settings(setting_key,enabled,updated_at) VALUES(?,?,CURRENT_TIMESTAMP) ON CONFLICT(setting_key) DO UPDATE SET enabled=excluded.enabled,updated_at=CURRENT_TIMESTAMP`).bind(key,settings[key]===false?0:1).run();
    }
    return json({ok:true,message:'Email automation settings saved.'});
  }
  if(action==='AUDIENCE_PREVIEW'){
    const r=await resolveEmailAudience(env,body.audience_type,body.audience||{});return json({count:r.recipients.length,sample:r.recipients.slice(0,10)});
  }
  if(action==='SAVE_TEMPLATE'){
    const id=clean(body.id||crypto.randomUUID(),80),name=clean(body.name,80),subject=clean(body.subject,160),text=String(body.body_text||'').trim();
    if(!name||!subject||!text)return json({error:'Template name, subject and message are required.'},400);
    await env.BOOKINGS_DB.prepare(`INSERT INTO email_templates(id,name,subject,body_text,is_system,updated_at) VALUES(?,?,?,?,0,CURRENT_TIMESTAMP) ON CONFLICT(id) DO UPDATE SET name=excluded.name,subject=excluded.subject,body_text=excluded.body_text,updated_at=CURRENT_TIMESTAMP`).bind(id,name,subject,text).run();return json({ok:true,id});
  }
  if(action==='DELETE_TEMPLATE'){
    await env.BOOKINGS_DB.prepare(`DELETE FROM email_templates WHERE id=? AND is_system=0`).bind(body.id||'').run();return json({ok:true});
  }
  if(action==='SEND_TEST'){
    const email=check.state.email; if(!email)return json({error:'Your Cloudflare Access email is unavailable.'},400);
    const recipient={email,name:'Nora'};let klass=null;if(body.audience?.class_id)klass=await env.BOOKINGS_DB.prepare(`SELECT * FROM classes WHERE id=?`).bind(body.audience.class_id).first();
    const subject=mergeEmailText(body.subject,recipient,klass),text=mergeEmailText(body.body_text,recipient,klass);const senderType=String(body.audience?.sender_type||'general');const result=await sendTransactionalEmail(env,email,`TEST — ${subject}`,emailHtmlFromText(text,''),text,senderType);if(result.skipped)return json({error:result.reason},503);return json({ok:true,message:`Test sent to ${email} from ${result.from}.`});
  }
  if(['SEND_NOW','SCHEDULE'].includes(action)){
    const subject=clean(body.subject,160),text=String(body.body_text||'').trim(),type=clean(body.audience_type,40),audience=body.audience||{};
    if(!subject||!text)return json({error:'Subject and message are required.'},400);
    const preview=await resolveEmailAudience(env,type,audience);if(!preview.recipients.length)return json({error:'This audience has no eligible recipients.'},400);
    const id=crypto.randomUUID(); let scheduled=action==='SCHEDULE'?String(body.scheduled_at||''):null; if(scheduled){const parsed=new Date(scheduled);scheduled=Number.isNaN(parsed.getTime())?'':parsed.toISOString().slice(0,19).replace('T',' ');}
    if(action==='SCHEDULE'&&!scheduled)return json({error:'Choose a date and time.'},400);
    await env.BOOKINGS_DB.prepare(`INSERT INTO email_campaigns(id,subject,body_text,audience_type,audience_json,recipient_count,status,scheduled_at,created_by) VALUES(?,?,?,?,?,?,?,?,?)`).bind(id,subject,text,type,JSON.stringify(audience),preview.recipients.length,action==='SCHEDULE'?'SCHEDULED':'QUEUED',scheduled,check.state.email||'hq').run();
    if(action==='SEND_NOW'){
      if(ctx?.waitUntil){ctx.waitUntil(sendCampaign(env,id));return json({ok:true,id,message:`Campaign queued for ${preview.recipients.length} recipient${preview.recipients.length===1?'':'s'}.`},202)}
      return json({ok:true,id,...await sendCampaign(env,id)});
    }
    return json({ok:true,id,message:`Email scheduled for ${scheduled}.`});
  }
  if(action==='CANCEL_CAMPAIGN'){
    await env.BOOKINGS_DB.prepare(`UPDATE email_campaigns SET status='CANCELLED',updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='SCHEDULED'`).bind(body.id||'').run();return json({ok:true});
  }
  if(action==='PROCESS_DUE'){
    const [scheduledCampaigns,automaticJourneys]=await Promise.all([processDueCampaigns(env),processAutomaticBookingNotifications(env)]);
    return json({ok:true,scheduled_campaigns:scheduledCampaigns,automatic_journeys:automaticJourneys});
  }
  return json({error:'Unknown email action.'},400);
}


async function subscribeMailingList(request,env){
  await ensureEmailCentreSchema(env);
  await ensureBookingSchema(env);
  let body;
  try{ body=await request.json(); }catch{ return json({error:'Please enter your details again.'},400); }

  const name=clean(body?.name||'',80);
  const email=String(body?.email||'').trim().toLowerCase();
  const consent=body?.consent===true;

  if(!consent) return json({error:'Please tick the consent box to join the mailing list.'},400);
  if(!name) return json({error:'Please enter your first name.'},400);
  if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json({error:'Please enter a valid email address.'},400);

  const existingSuppression=await marketingSuppression(env,email);
  if(isOwnerAccountRemovalSuppression(existingSuppression)){
    return json({error:'This address cannot be subscribed to marketing. Please contact Boot Scootin’ if you believe this is an error.'},409);
  }
  await env.BOOKINGS_DB.prepare(`DELETE FROM mailing_unsubscribes WHERE lower(email)=lower(?)`).bind(email).run().catch(()=>{});
  await env.BOOKINGS_DB.prepare(`
    INSERT INTO mailing_subscribers(email,name,source,subscribed_at,updated_at)
    VALUES(?,?, 'website', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
    ON CONFLICT(email) DO UPDATE SET
      name=CASE WHEN excluded.name<>'' THEN excluded.name ELSE mailing_subscribers.name END,
      source='website',
      updated_at=CURRENT_TIMESTAMP
  `).bind(email,name).run();

  const welcomePromotion=await issueWelcomePromotion(env,email);
  try{ await sendMailingWelcome(env,email,name,welcomePromotion?.code||''); }catch(error){ console.error('MAILING_WELCOME_ERROR',error?.message||error); }

  return json({ok:true,message:'You’re on the list — welcome to the Boot Scootin’ Round-Up!',promotion_code:welcomePromotion?.code||null});
}

async function unsubscribeEmail(request,env,url){
  await ensureEmailCentreSchema(env);const email=String(url.searchParams.get('email')||'').toLowerCase(),token=String(url.searchParams.get('token')||'');
  if(!email||!(await validMailingToken(env,email,token)))return new Response('This unsubscribe link is invalid or has expired.',{status:400,headers:{'content-type':'text/plain;charset=UTF-8'}});
  await env.BOOKINGS_DB.prepare(`INSERT OR REPLACE INTO mailing_unsubscribes(email,source) VALUES(?,'email-link')`).bind(email).run();
  await env.BOOKINGS_DB.prepare(`UPDATE bookings SET marketing_consent=0 WHERE lower(customer_email)=?`).bind(email).run();
  return new Response(`<!doctype html><meta name="viewport" content="width=device-width"><title>Unsubscribed</title><body style="font-family:Arial;padding:40px;background:#fff8ed;color:#211515"><h1>You have been unsubscribed</h1><p>${htmlEscape(email)} will no longer receive Boot Scootin’ marketing emails. Essential messages about bookings you make may still be sent.</p></body>`,{headers:{'content-type':'text/html;charset=UTF-8'}});
}

async function adminOperations(request, env) {
  const check = requireAccessAdmin(request, env);
  if (check.response) return check.response;
  await ensureBookingSchema(env);

  const currentInstant=new Date();
  const todayStart=londonTodayStartIso(currentInstant);
  const [classesResult, bookingsResult, waitingResult, activityResult] = await Promise.all([
    env.BOOKINGS_DB.prepare(`
      SELECT c.*,
        COALESCE((SELECT SUM(quantity) FROM waiting_list w WHERE w.class_id=c.id AND w.status='WAITING'),0) waiting
      FROM classes c
      WHERE c.starts_at >= ?
      ORDER BY c.starts_at
      LIMIT 12
    `).bind(todayStart).all(),
    env.BOOKINGS_DB.prepare(`
      SELECT b.*,c.title class_title,c.starts_at,c.venue
      FROM bookings b
      JOIN classes c ON c.id=b.class_id
      ORDER BY b.created_at DESC
      LIMIT 100
    `).all(),
    env.BOOKINGS_DB.prepare(`
      SELECT w.*,c.title class_title,c.starts_at,c.venue
      FROM waiting_list w
      JOIN classes c ON c.id=w.class_id
      WHERE w.status='WAITING'
      ORDER BY w.created_at
      LIMIT 50
    `).all(),
    env.BOOKINGS_DB.prepare(`
      SELECT action,target_type,target_id,actor,metadata_json,created_at
      FROM audit_log
      ORDER BY created_at DESC
      LIMIT 20
    `).all()
  ]);

  const classes = (classesResult.results || []).map(row=>withClassCalendarStatus(row,currentInstant));
  const bookings = bookingsResult.results || [];
  const waiting = waitingResult.results || [];
  const today = londonCalendarDate(currentInstant);
  const todayClasses = classes.filter(c => c.class_local_date === today);
  const todayIds = new Set(todayClasses.map(c => c.id));
  const active = bookings.filter(b => ['PENDING','PAID'].includes(b.status));

  const reviewStates = new Set(['REFUND_DUE','CREDIT_DUE','REVIEW_IF_RESOLD','ADMIN_REVIEW']);
  const queue = [
    ...bookings.filter(b => b.status === 'PENDING').slice(0,6).map(b => ({
      type:'payment',
      title:`Payment awaiting confirmation — ${b.customer_name}`,
      detail:`${b.class_title} · ${b.reference}`,
      target:'bookings'
    })),
    ...bookings.filter(b => reviewStates.has(b.refund_status)).slice(0,6).map(b => ({
      type:'refund',
      title:`Refund or credit review — ${b.customer_name}`,
      detail:`${b.refund_status} · ${b.reference}`,
      target:'bookings'
    })),
    ...waiting.slice(0,6).map(w => ({
      type:'waiting',
      title:`Waiting list — ${w.customer_name}`,
      detail:`${w.class_title} · ${w.quantity} place${Number(w.quantity)===1?'':'s'}`,
      target:'bookings'
    }))
  ].slice(0,12);

  return json({
    summary:{
      today_classes:todayClasses.length,
      today_guests:active.filter(b => todayIds.has(b.class_id)).reduce((n,b)=>n+Number(b.quantity||0),0),
      paid_revenue:bookings.filter(b=>b.status==='PAID').reduce((n,b)=>n+Number(b.amount_pence||0),0),
      pending_payments:bookings.filter(b=>b.status==='PENDING').length,
      waiting_guests:waiting.reduce((n,w)=>n+Number(w.quantity||0),0),
      refund_review:bookings.filter(b=>reviewStates.has(b.refund_status)).length
    },
    classes,
    queue,
    activity:activityResult.results || []
  });
}

async function priorLifecycleOperation(env,operationId,requestJson){
  const prior=await env.BOOKINGS_DB.prepare(`SELECT request_json FROM admin_lifecycle_audit WHERE operation_id=?`).bind(operationId).first();
  if(!prior)return null;
  return prior.request_json===requestJson?json({ok:true,idempotent:true}):json({error:'Operation ID conflict.'},409);
}
async function adminMemberAccess(request,env){
  const check=requireAccessAdmin(request,env);if(check.response)return check.response;
  if(request.method!=='POST')return json({error:'Method not allowed.'},405);
  if(!request.headers.get('Origin')||!sameOriginWrite(request))return json({error:'Origin check failed.'},403);
  const body=await request.json().catch(()=>({}));
  const action=String(body.action||''),customerId=clean(body.customer_id,120),memberId=clean(body.member_account_id,120),
    reason=clean(body.reason,500),operationId=clean(body.operation_id,120);
  if(!['REVOKE','RESTORE'].includes(action)||!customerId||!memberId||!reason||!operationId||body.confirmed!==true)return json({error:'Confirm the account action and supply a reason and operation ID.'},400);
  const fingerprint=JSON.stringify({action,customerId,memberId,reason});
  const prior=await priorLifecycleOperation(env,operationId,fingerprint);if(prior)return prior;
  const member=await env.BOOKINGS_DB.prepare(`SELECT id,customer_id,access_state,auth_generation FROM member_accounts WHERE id=? AND customer_id=?`).bind(memberId,customerId).first();
  if(!member)return json({error:'Member account not found for this customer.'},404);
  const next=action==='REVOKE'?'REVOKED':'ACTIVE';
  if(member.access_state===next)return json({error:'Account is already in that state. Refresh before continuing.'},409);
  const after={...member,access_state:next,auth_generation:member.auth_generation+1};
  try{await env.BOOKINGS_DB.batch([
    env.BOOKINGS_DB.prepare(`INSERT INTO admin_lifecycle_audit(operation_id,actor,action,customer_id,member_account_id,reason,request_json,previous_json,next_json)
      SELECT ?,?,?,?,?,?,?,?,? FROM member_accounts WHERE id=? AND access_state=? AND auth_generation=?`)
      .bind(operationId,check.state.email,'MEMBER_'+action,customerId,memberId,reason,fingerprint,JSON.stringify(member),JSON.stringify(after),memberId,member.access_state,member.auth_generation),
    env.BOOKINGS_DB.prepare(`UPDATE member_accounts SET access_state=?,auth_generation=auth_generation+1,access_changed_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP
      WHERE id=? AND auth_generation=? AND EXISTS(SELECT 1 FROM admin_lifecycle_audit WHERE operation_id=?)`).bind(next,memberId,member.auth_generation,operationId),
    env.BOOKINGS_DB.prepare(`DELETE FROM member_sessions WHERE member_id=? AND EXISTS(SELECT 1 FROM admin_lifecycle_audit WHERE operation_id=?)`).bind(memberId,operationId),
    env.BOOKINGS_DB.prepare(`DELETE FROM member_email_tokens WHERE member_id=? AND EXISTS(SELECT 1 FROM admin_lifecycle_audit WHERE operation_id=?)`).bind(memberId,operationId)
  ]);}catch(error){const replay=await priorLifecycleOperation(env,operationId,fingerprint);if(replay)return replay;throw error;}
  const committed=await priorLifecycleOperation(env,operationId,fingerprint);
  return committed?json({ok:true,access_state:next}):json({error:'Account changed concurrently. Refresh and review.'},409);
}
async function cancelMerchExternallyRefunded(request,env,actor,body){
  if(!request.headers.get('Origin')||!sameOriginWrite(request))return json({error:'Origin check failed.'},403);
  const orderId=clean(body.id,120),reason=clean(body.reason,500),operationId=clean(body.operation_id,120),method=clean(body.refund_method,80),externalReference=clean(body.external_reference,160);
  const amount=Number(body.refund_amount_pence),date=String(body.refunded_at||'');
  if(!orderId||!reason||!operationId||!method||!Number.isSafeInteger(amount)||amount<=0||body.confirmed!==true||!/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/.test(date)||!Number.isFinite(Date.parse(date))||Date.parse(date)>Date.now())return json({error:'Confirm the cancellation, amount, actual refund date/time, method and reason.'},400);
  const refundedAt=new Date(date).toISOString();
  const fingerprint=JSON.stringify({action:'MERCH_CANCEL_EXTERNAL_REFUND',orderId,amount,refundedAt,method,externalReference,reason});
  const prior=await priorLifecycleOperation(env,operationId,fingerprint);if(prior)return prior;
  const order=await env.BOOKINGS_DB.prepare(`SELECT * FROM merch_orders WHERE id=?`).bind(orderId).first();
  if(!order)return json({error:'Order not found.'},404);
  if(order.status!=='PAID'||!order.paid_at||amount>order.amount_pence||Date.parse(refundedAt)<Date.parse(order.paid_at.replace(' ','T')+'Z'))return json({error:'Review the paid order and refund amount/date before cancelling.'},409);
  const after={status:'CANCELLED',fulfilment_status:'CANCELLED',external_refund_pence:amount,source:'EXTERNAL_MANUAL'};
  try{await env.BOOKINGS_DB.batch([
    env.BOOKINGS_DB.prepare(`INSERT INTO admin_lifecycle_audit(operation_id,actor,action,order_id,reason,request_json,previous_json,next_json)
      SELECT ?,?,'MERCH_CANCEL_EXTERNAL_REFUND',?,?,?,?,? FROM merch_orders WHERE id=? AND status='PAID'
        AND NOT EXISTS(SELECT 1 FROM merch_external_refunds WHERE order_id=?)`)
      .bind(operationId,actor,orderId,reason,fingerprint,JSON.stringify({status:order.status,fulfilment_status:order.fulfilment_status,amount_pence:order.amount_pence,paid_at:order.paid_at}),JSON.stringify(after),orderId,orderId),
    env.BOOKINGS_DB.prepare(`INSERT INTO merch_external_refunds(operation_id,order_id,amount_pence,method,source,refunded_at,external_reference,reason,actor)
      SELECT ?,?,?,?,'EXTERNAL_MANUAL',?,?,?,? WHERE EXISTS(SELECT 1 FROM admin_lifecycle_audit WHERE operation_id=?)`)
      .bind(operationId,orderId,amount,method,refundedAt,externalReference||null,reason,actor,operationId),
    env.BOOKINGS_DB.prepare(`UPDATE merch_orders SET status='CANCELLED',fulfilment_status='CANCELLED',cancelled_at=CURRENT_TIMESTAMP
      WHERE id=? AND EXISTS(SELECT 1 FROM merch_external_refunds WHERE operation_id=?)`).bind(orderId,operationId)
  ]);}catch(error){const replay=await priorLifecycleOperation(env,operationId,fingerprint);if(replay)return replay;throw error;}
  return await priorLifecycleOperation(env,operationId,fingerprint)||json({error:'Order changed concurrently; review before retrying.'},409);
}

async function adminCustomers(request, env) {
  const check = requireAccessAdmin(request, env);
  if (check.response) return check.response;
  // HQ setup and versioned migrations provision this schema. Re-running the
  // full bootstrap here adds 120+ database calls (and seed writes) to every
  // CRM read or audited action, exceeding the browser's request deadline.
  const url = new URL(request.url);
  const email = clean(url.searchParams.get('email') || '', 320).toLowerCase();

  if (request.method === 'POST') {
    const body = await request.json().catch(() => ({}));
    const action = String(body.action || '').toUpperCase();

    if (action === 'HISTORICAL_BOOKING_LINK') {
      const origin=request.headers.get('Origin');
      if(!origin||!sameOriginWrite(request))return json({error:'This HQ request could not be verified. Please refresh and try again.'},403);
      const bookingId=clean(body.booking_id||'',120),proposedCustomerId=clean(body.proposed_customer_id||'',120);
      const operationId=clean(body.operation_id||'',120),reason=clean(body.reason||'',500);
      if(!bookingId||!proposedCustomerId||!operationId)return json({error:'Booking, proposed customer and operation ID are required.'},400);
      if(!reason)return json({error:'An audit reason is required.'},400);
      if(!APPROVED_HISTORICAL_BOOKING_LINK_IDS.has(bookingId))return json({error:'This booking is not in the owner-approved historical reconciliation set.',code:'BOOKING_NOT_APPROVED_FOR_RECONCILIATION'},409);

      const auditId=`historical-booking-link:${operationId}`;
      const existingAudit=await env.BOOKINGS_DB.prepare(`SELECT * FROM customer_identity_audit WHERE id=?`).bind(auditId).first();
      if(existingAudit){
        let metadata={};try{metadata=JSON.parse(existingAudit.metadata_json||'{}');}catch(_){metadata={};}
        const exact=existingAudit.action==='HISTORICAL_BOOKING_LINKED'&&existingAudit.customer_id===proposedCustomerId
          &&existingAudit.reason===reason&&metadata.booking_id===bookingId&&metadata.operation_id===operationId
          &&metadata.proposed_customer_id===proposedCustomerId;
        if(!exact)return json({error:'That operation ID has already been used for a different reconciliation.',code:'OPERATION_ID_CONFLICT'},409);
        const linked=await env.BOOKINGS_DB.prepare(`SELECT id,customer_id FROM bookings WHERE id=?`).bind(bookingId).first();
        if(linked?.customer_id!==proposedCustomerId)return json({error:'The prior reconciliation audit does not match the current booking link. Stop and review.',code:'RECONCILIATION_STATE_MISMATCH'},409);
        return json({ok:true,idempotent:true,booking_id:bookingId,customer_id:proposedCustomerId,audit_id:auditId});
      }

      const booking=await env.BOOKINGS_DB.prepare(`
        SELECT b.id,b.customer_id,b.customer_name,b.customer_email,b.status,b.quantity,b.amount_pence,b.payment_provider,
          b.class_pass_id,b.class_pass_ledger_id,b.anniversary_release_id,c.title class_title,c.starts_at,c.venue,
          EXISTS(SELECT 1 FROM attendance a WHERE a.booking_id=b.id) attended,
          (SELECT COUNT(*) FROM loyalty_transactions t WHERE t.booking_id=b.id) loyalty_transaction_count
        FROM bookings b LEFT JOIN classes c ON c.id=b.class_id WHERE b.id=?
      `).bind(bookingId).first();
      if(!booking)return json({error:'Booking not found.'},404);
      if(booking.customer_id)return json({error:'That historical booking has already been linked.',code:'BOOKING_ALREADY_LINKED'},409);
      const normalized=normalizedCustomerEmail(booking.customer_email);
      if(!emailOk(normalized))return json({error:'The booking snapshot email is not valid enough for deterministic reconciliation.'},409);
      const matches=await env.BOOKINGS_DB.prepare(`SELECT id,name,email FROM customers WHERE lower(trim(email))=? ORDER BY id LIMIT 2`).bind(normalized).all();
      if((matches.results||[]).length!==1)return json({error:(matches.results||[]).length?'The booking email is ambiguous and cannot be linked automatically.':'No existing customer matches this booking email.',code:'CUSTOMER_MATCH_NOT_DETERMINISTIC'},409);
      const customer=matches.results[0];
      if(customer.id!==proposedCustomerId)return json({error:'The proposed customer does not match the deterministic email owner.',code:'PROPOSED_CUSTOMER_MISMATCH'},409);
      const identityConflict=await env.BOOKINGS_DB.prepare(`SELECT customer_id FROM customer_email_identities WHERE normalized_email=? AND status='ACTIVE' AND customer_id<>? LIMIT 1`).bind(normalized,customer.id).first();
      if(identityConflict)return json({error:'The booking email has a conflicting active customer identity.',code:'CUSTOMER_IDENTITY_CONFLICT'},409);
      const memberConflict=await env.BOOKINGS_DB.prepare(`SELECT customer_id FROM member_accounts WHERE lower(trim(email))=? AND customer_id<>? LIMIT 1`).bind(normalized,customer.id).first();
      if(memberConflict)return json({error:'The booking email has a conflicting member-account relationship.',code:'MEMBER_IDENTITY_CONFLICT'},409);

      const metadata={booking_id:bookingId,operation_id:operationId,prior_customer_id:null,proposed_customer_id:customer.id,
        evidence:{normalized_booking_email:normalized,customer_email_matches:1,conflicting_active_identities:0,conflicting_member_accounts:0},
        preserved:{status:booking.status,quantity:booking.quantity,amount_pence:booking.amount_pence,payment_provider:booking.payment_provider,
          class_pass_id:booking.class_pass_id,anniversary_release_id:booking.anniversary_release_id,attended:Boolean(booking.attended),loyalty_transaction_count:Number(booking.loyalty_transaction_count||0)}};
      await env.BOOKINGS_DB.batch([
        env.BOOKINGS_DB.prepare(`
          INSERT OR IGNORE INTO customer_identity_audit(id,customer_id,action,normalized_email,actor,reason,metadata_json)
          SELECT ?,?,'HISTORICAL_BOOKING_LINKED',?,?,?,?
          WHERE EXISTS(SELECT 1 FROM bookings b WHERE b.id=? AND b.customer_id IS NULL AND lower(trim(b.customer_email))=?)
            AND (SELECT COUNT(*) FROM customers c WHERE lower(trim(c.email))=?)=1
            AND EXISTS(SELECT 1 FROM customers c WHERE c.id=? AND lower(trim(c.email))=?)
            AND NOT EXISTS(SELECT 1 FROM customer_email_identities i WHERE i.normalized_email=? AND i.status='ACTIVE' AND i.customer_id<>?)
            AND NOT EXISTS(SELECT 1 FROM member_accounts m WHERE lower(trim(m.email))=? AND m.customer_id<>?)
        `).bind(auditId,customer.id,normalized,check.state.email||'hq',reason,JSON.stringify(metadata),bookingId,normalized,normalized,customer.id,normalized,normalized,customer.id,normalized,customer.id),
        env.BOOKINGS_DB.prepare(`
          UPDATE bookings SET customer_id=? WHERE id=? AND customer_id IS NULL
            AND EXISTS(SELECT 1 FROM customer_identity_audit a WHERE a.id=? AND a.action='HISTORICAL_BOOKING_LINKED' AND a.customer_id=?)
        `).bind(customer.id,bookingId,auditId,customer.id)
      ]);
      const [finalBooking,finalAudit]=await Promise.all([
        env.BOOKINGS_DB.prepare(`SELECT id,customer_id FROM bookings WHERE id=?`).bind(bookingId).first(),
        env.BOOKINGS_DB.prepare(`SELECT customer_id,action,reason,metadata_json FROM customer_identity_audit WHERE id=?`).bind(auditId).first()
      ]);
      if(finalAudit){
        let finalMetadata={};try{finalMetadata=JSON.parse(finalAudit.metadata_json||'{}');}catch(_){finalMetadata={};}
        if(finalAudit.customer_id!==customer.id||finalAudit.reason!==reason||finalMetadata.booking_id!==bookingId||finalMetadata.operation_id!==operationId){
          return json({error:'That operation ID conflicts with another reconciliation.',code:'OPERATION_ID_CONFLICT'},409);
        }
      }
      if(!finalAudit||finalBooking?.customer_id!==customer.id)return json({error:finalBooking?.customer_id?'That booking was linked by another operation.':'The booking no longer passes deterministic reconciliation checks.',code:'RECONCILIATION_CONFLICT'},409);
      return json({ok:true,idempotent:false,booking_id:bookingId,customer_id:customer.id,audit_id:auditId});
    }

    const customerKey = clean(body.customer_key || body.email || '', 320).toLowerCase();
    if (!customerKey || !customerKey.includes('@')) return json({ error: 'A valid customer email is required.' }, 400);

    if (action === 'RETROSPECTIVE_ATTENDANCE') {
      const bookingId=clean(body.booking_id||'',120);
      const booking=await env.BOOKINGS_DB.prepare(`
        SELECT b.*,c.title class_title,c.starts_at,c.venue,
          (SELECT id FROM customers WHERE lower(email)=lower(b.customer_email) LIMIT 1) stable_customer_id
        FROM bookings b JOIN classes c ON c.id=b.class_id
        WHERE b.id=? AND lower(b.customer_email)=lower(?)
      `).bind(bookingId,customerKey).first();
      if(!booking)return json({error:'That booking does not belong to this customer.'},404);
      if(await bookingUsesPersonAttendance(env,bookingId))return json({error:'This booking uses person-level attendance. Use the class register to check in each person.',code:'PERSON_ATTENDANCE_REQUIRED'},409);
      if(!['PAID','PENDING'].includes(booking.status))return json({error:'Only a genuine paid or pending historical booking can be marked attended.'},409);
      const classTime=new Date(booking.starts_at);
      if(Number.isNaN(classTime.getTime())||classTime>=new Date())return json({error:'Only a class that has already taken place can be marked retrospectively attended.'},409);
      const attendanceResult=await recordAttendance(env,{bookingId,checkedInBy:check.state.email,checkedInAt:booking.starts_at});
      const loyaltyResult=await attendanceLoyaltyCredit(env,{booking,attendance:attendanceResult.attendance,createdBy:check.state.email,reason:'Historical booking marked attended'});
      await env.BOOKINGS_DB.prepare(`INSERT INTO audit_log(actor,action,target_type,target_id,metadata_json) VALUES(?,?,?,?,?)`)
        .bind(check.state.email||'hq','RETROSPECTIVE_ATTENDANCE','booking',bookingId,JSON.stringify({attendance_id:attendanceResult.attendance?.id||null,class_id:booking.class_id,class_starts_at:booking.starts_at,created:attendanceResult.created,loyalty_credited:loyaltyResult.credited,reconciliation:loyaltyResult.reconciled_to})).run();
      return json({ok:true,created:attendanceResult.created,already_attended:!attendanceResult.created,attendance:attendanceResult.attendance,loyalty:loyaltyResult,balance:await loyaltyTransactionBalance(env,customerKey,booking.stable_customer_id||booking.customer_id)});
    }
    if (action === 'UNDO_RETROSPECTIVE_ATTENDANCE') {
      const bookingId=clean(body.booking_id||'',120),reason=clean(body.reason||'',500);
      if(!reason)return json({error:'An audit reason is required to undo attendance.'},400);
      const booking=await env.BOOKINGS_DB.prepare(`SELECT b.id,b.class_id,b.customer_id,b.customer_email,(SELECT id FROM customers WHERE lower(email)=lower(b.customer_email) LIMIT 1) stable_customer_id FROM bookings b WHERE b.id=? AND lower(b.customer_email)=lower(?)`).bind(bookingId,customerKey).first();
      if(!booking)return json({error:'That booking does not belong to this customer.'},404);
      if(await bookingUsesPersonAttendance(env,bookingId))return json({error:'This booking uses person-level attendance. Use person-level attendance corrections.',code:'PERSON_ATTENDANCE_REQUIRED'},409);
      const result=await undoAttendance(env,{booking,reason,createdBy:check.state.email,auditAction:'RETROSPECTIVE_ATTENDANCE_UNDONE'});
      return json({ok:true,...result,balance:await loyaltyTransactionBalance(env,customerKey,booking.stable_customer_id||booking.customer_id)});
    }
    if (action === 'ADD_LOYALTY_TRANSACTION') {
      const amount=Number(body.amount),reason=clean(body.reason||'',500);
      if(!Number.isInteger(amount)||amount===0||Math.abs(amount)>100)return json({error:'Enter a whole-number adjustment between -100 and 100, excluding zero.'},400);
      if(!reason)return json({error:'A reason is required for every manual loyalty adjustment.'},400);
      const customer=await env.BOOKINGS_DB.prepare(`SELECT id FROM customers WHERE lower(email)=lower(?)`).bind(customerKey).first();
      if(!customer)return json({error:'Customer not found.'},404);
      const member=await env.BOOKINGS_DB.prepare(`SELECT id FROM member_accounts WHERE lower(email)=lower(?)`).bind(customerKey).first();
      const id=crypto.randomUUID();
      await env.BOOKINGS_DB.batch([
        env.BOOKINGS_DB.prepare(`
          INSERT INTO loyalty_transactions(id,customer_id,customer_email,member_id,amount,transaction_type,reason,source_type,source_id,created_by)
          VALUES(?,?,?,?,?, 'MANUAL_MIGRATION',?,'MANUAL_MIGRATION',?,?)
        `).bind(id,customer.id,customerKey,member?.id||null,amount,reason,id,check.state.email),
        env.BOOKINGS_DB.prepare(`INSERT INTO audit_log(actor,action,target_type,target_id,metadata_json) VALUES(?,?,?,?,?)`)
          .bind(check.state.email||'hq','LOYALTY_MANUAL_MIGRATION','customer',customerKey,JSON.stringify({transaction_id:id,amount,reason}))
      ]);
      return json({ok:true,id,balance:await loyaltyTransactionBalance(env,customerKey,customer.id)});
    }
    if (action === 'SAVE_PROFILE') {
      const birthday = clean(body.birthday || '', 20) || null;
      const emergencyName = clean(body.emergency_contact_name || '', 120) || null;
      const emergencyPhone = clean(body.emergency_contact_phone || '', 80) || null;
      const emergencyRelationship = clean(body.emergency_contact_relationship || '', 80) || null;
      const medicalNotes = clean(body.medical_notes || '', 2000) || null;
      const summary = clean(body.instructor_notes_summary || '', 1200) || null;
      await env.BOOKINGS_DB.prepare(`
        INSERT INTO customer_crm_profiles(customer_key,birthday,emergency_contact_name,emergency_contact_phone,emergency_contact_relationship,medical_notes,instructor_notes_summary)
        VALUES(?,?,?,?,?,?,?)
        ON CONFLICT(customer_key) DO UPDATE SET birthday=excluded.birthday,emergency_contact_name=excluded.emergency_contact_name,
          emergency_contact_phone=excluded.emergency_contact_phone,emergency_contact_relationship=excluded.emergency_contact_relationship,
          medical_notes=excluded.medical_notes,instructor_notes_summary=excluded.instructor_notes_summary,updated_at=CURRENT_TIMESTAMP
      `).bind(customerKey,birthday,emergencyName,emergencyPhone,emergencyRelationship,medicalNotes,summary).run();
      await env.BOOKINGS_DB.prepare(`DELETE FROM customer_crm_tags WHERE customer_key=?`).bind(customerKey).run();
      const tags = [...new Set((Array.isArray(body.tags) ? body.tags : []).map(v => clean(v,40)).filter(Boolean))].slice(0,20);
      for (const tag of tags) await env.BOOKINGS_DB.prepare(`INSERT OR IGNORE INTO customer_crm_tags(customer_key,tag) VALUES(?,?)`).bind(customerKey,tag).run();
      await env.BOOKINGS_DB.prepare(`INSERT INTO audit_log(actor,action,target_type,target_id,metadata_json) VALUES(?,?,?,?,?)`).bind(check.state.email||'hq','CUSTOMER_PROFILE_UPDATED','customer',customerKey,JSON.stringify({tags})).run();
      return json({ ok:true, message:'Customer profile saved.' });
    }
    if (action === 'ADD_NOTE') {
      const note = clean(body.note_text || '', 2000);
      if (!note) return json({ error:'Write a note first.' },400);
      const id = crypto.randomUUID();
      await env.BOOKINGS_DB.prepare(`INSERT INTO customer_crm_notes(id,customer_key,note_text,created_by) VALUES(?,?,?,?)`).bind(id,customerKey,note,check.state.email||'hq').run();
      await env.BOOKINGS_DB.prepare(`INSERT INTO audit_log(actor,action,target_type,target_id,metadata_json) VALUES(?,?,?,?,?)`).bind(check.state.email||'hq','CUSTOMER_NOTE_ADDED','customer',customerKey,JSON.stringify({note_id:id})).run();
      return json({ok:true,id,message:'Note added.'});
    }
    if (action === 'DELETE_NOTE') {
      await env.BOOKINGS_DB.prepare(`DELETE FROM customer_crm_notes WHERE id=? AND customer_key=?`).bind(clean(body.note_id||'',80),customerKey).run();
      return json({ok:true,message:'Note deleted.'});
    }
    return json({error:'Unsupported customer action.'},400);
  }

  if (request.method !== 'GET') return json({error:'Method not allowed.'},405);

  const hasAttendeeSchema=await attendeeSchemaAvailable(env);
  const attendeeClassUnion=hasAttendeeSchema?`UNION SELECT ba.class_id FROM booking_attendees ba WHERE ba.customer_id=cu.id AND ba.attendance_status='ATTENDED'`:``;
  const attendeeLast=hasAttendeeSchema?`COALESCE((SELECT MAX(ba.checked_in_at) FROM booking_attendees ba WHERE ba.customer_id=cu.id AND ba.attendance_status='ATTENDED'),'')`:`''`;
  const customerMetricsSql = `
    SELECT
      cu.id customer_id,
      lower(cu.email) customer_key,
      cu.name customer_name,
      lower(cu.email) customer_email,
      NULLIF(cu.phone,'') customer_phone,
      (SELECT id FROM member_accounts WHERE customer_id=cu.id) member_account_id,
      (SELECT access_state FROM member_accounts WHERE customer_id=cu.id) member_access_state,
      CASE WHEN EXISTS(SELECT 1 FROM member_accounts ma WHERE ma.customer_id=cu.id AND ma.verified_at IS NOT NULL AND ma.access_state='ACTIVE') THEN 1 ELSE 0 END is_member,
      (SELECT COUNT(*) FROM bookings b WHERE b.customer_id=cu.id OR (b.customer_id IS NULL AND lower(b.customer_email)=lower(cu.email))) total_bookings,
      (SELECT COUNT(*) FROM bookings b WHERE (b.customer_id=cu.id OR (b.customer_id IS NULL AND lower(b.customer_email)=lower(cu.email))) AND b.status='PAID') paid_bookings,
      (SELECT COUNT(*) FROM bookings b WHERE lower(b.customer_email)=lower(cu.email) AND b.status='CANCELLED') cancelled_bookings,
      (SELECT COUNT(*) FROM bookings b WHERE lower(b.customer_email)=lower(cu.email) AND b.status='REFUNDED') refunded_bookings,
      (SELECT COUNT(DISTINCT class_id) FROM (
        SELECT b.class_id FROM attendance a JOIN bookings b ON b.id=a.booking_id WHERE b.customer_id=cu.id OR (b.customer_id IS NULL AND lower(b.customer_email)=lower(cu.email))
        ${attendeeClassUnion}
      )) attended_classes,
      MAX(
        COALESCE((SELECT MAX(a.checked_in_at) FROM attendance a JOIN bookings b ON b.id=a.booking_id WHERE b.customer_id=cu.id OR (b.customer_id IS NULL AND lower(b.customer_email)=lower(cu.email))),''),
        ${attendeeLast}
      ) last_attendance,
      CASE WHEN EXISTS(SELECT 1 FROM member_passes mp WHERE mp.customer_id=cu.id AND mp.status='ACTIVE' AND mp.valid_through>=date('now') AND COALESCE((SELECT SUM(l.amount) FROM class_pass_credit_ledger l WHERE l.pass_id=mp.id),0)>0) THEN 1 ELSE 0 END has_active_class_pass,
      COALESCE((SELECT SUM(l.stamp_delta) FROM loyalty_stamp_ledger l WHERE lower(l.customer_email)=lower(cu.email)),0)
        + COALESCE((SELECT SUM(t.amount) FROM loyalty_transactions t WHERE t.customer_id=cu.id OR (t.customer_id IS NULL AND lower(t.customer_email)=lower(cu.email))),0)
        + COALESCE((SELECT p.loyalty_adjustment FROM customer_crm_profiles p WHERE lower(p.customer_key)=lower(cu.email)),0) loyalty_balance,
      COALESCE((SELECT SUM(b.amount_pence) FROM bookings b WHERE lower(b.customer_email)=lower(cu.email) AND b.status='PAID'),0) gross_paid_pence,
      COALESCE((SELECT SUM(COALESCE(b.refund_amount_pence,b.amount_pence)) FROM bookings b WHERE lower(b.customer_email)=lower(cu.email) AND b.status='REFUNDED'),0) refunded_pence,
      CASE WHEN cu.marketing_consent=1 OR COALESCE((SELECT MAX(b.marketing_consent) FROM bookings b WHERE lower(b.customer_email)=lower(cu.email)),0)=1 THEN 1 ELSE 0 END marketing_consent,
      cu.created_at customer_since,
      COALESCE((SELECT MAX(b.created_at) FROM bookings b WHERE lower(b.customer_email)=lower(cu.email)),cu.created_at) last_booking_at,
      (SELECT COUNT(*) FROM bookings b JOIN classes cl ON cl.id=b.class_id WHERE (b.customer_id=cu.id OR (b.customer_id IS NULL AND lower(b.customer_email)=lower(cu.email))) AND b.status IN ('PAID','PENDING') AND cl.starts_at>=CURRENT_TIMESTAMP) upcoming_bookings
    FROM customers cu
  `;

  if (!email) {
    const { results } = await env.BOOKINGS_DB.prepare(customerMetricsSql + ` ORDER BY last_booking_at DESC`).all();
    const now = Date.now();
    return json({ customers:(results||[]).map(row => {
      const last = row.last_booking_at ? new Date(row.last_booking_at).getTime() : 0;
      const days = last ? Math.floor((now-last)/86400000) : 9999;
      const health_status = days <= 14 ? 'ACTIVE' : days <= 56 ? 'AT_RISK' : 'INACTIVE';
      const loyaltyBalance=Math.max(0,Number(row.loyalty_balance||0));
      return {...row, lifetime_spend_pence:Math.max(0,Number(row.gross_paid_pence||0)-Number(row.refunded_pence||0)), loyalty_balance:loyaltyBalance,loyalty_progress:loyaltyBalance===0?0:(loyaltyBalance%9===0?9:loyaltyBalance%9), reward_ready:loyaltyBalance>=9, health_status};
    })});
  }

  const customer = await env.BOOKINGS_DB.prepare(customerMetricsSql + ` WHERE lower(cu.email)=?`).bind(email).first();
  if (!customer) return json({error:'Customer not found.'},404);
  const personAttendanceStatement=hasAttendeeSchema
    ?env.BOOKINGS_DB.prepare(`SELECT * FROM (
      SELECT a.id,a.booking_id,a.checked_in_at,a.recorded_at,a.checked_in_by,b.reference,c.title class_title,c.starts_at,c.venue FROM attendance a JOIN bookings b ON b.id=a.booking_id LEFT JOIN classes c ON c.id=b.class_id WHERE lower(b.customer_email)=?
      UNION ALL
      SELECT ba.id,ba.booking_id,ba.checked_in_at,ba.checked_in_at recorded_at,ba.checked_in_by,b.reference,c.title class_title,c.starts_at,c.venue FROM booking_attendees ba LEFT JOIN bookings b ON b.id=ba.booking_id LEFT JOIN classes c ON c.id=ba.class_id WHERE ba.customer_id=? AND ba.attendance_status='ATTENDED'
    ) ORDER BY checked_in_at DESC,id DESC LIMIT 100`).bind(email,customer.customer_id)
    :env.BOOKINGS_DB.prepare(`SELECT a.id,a.booking_id,a.checked_in_at,a.recorded_at,a.checked_in_by,b.reference,c.title class_title,c.starts_at,c.venue FROM attendance a JOIN bookings b ON b.id=a.booking_id LEFT JOIN classes c ON c.id=b.class_id WHERE lower(b.customer_email)=? ORDER BY a.checked_in_at DESC,a.id DESC LIMIT 100`).bind(email);
  const [bookings, waiting, notes, tags, profile, notifications, campaigns, attendanceHistory, loyaltyHistory, lifecycleHistory] = await Promise.all([
    env.BOOKINGS_DB.prepare(`SELECT b.id,b.reference,b.customer_id,b.customer_name,b.customer_email,b.status,b.quantity,b.amount_pence,b.refund_status,b.refund_amount_pence,b.ticket_type,b.ticket_entry_time,b.ticket_product_code,b.ticket_product_label,b.ticket_unit_price_pence,b.ticket_starts_at,b.ticket_ends_at,b.ticket_entry_at,b.created_at,b.paid_at,c.title class_title,c.starts_at,c.venue,EXISTS(SELECT 1 FROM attendance a WHERE a.booking_id=b.id) attended,(SELECT a.id FROM attendance a WHERE a.booking_id=b.id LIMIT 1) attendance_id,(SELECT a.checked_in_at FROM attendance a WHERE a.booking_id=b.id LIMIT 1) checked_in_at,(SELECT a.recorded_at FROM attendance a WHERE a.booking_id=b.id LIMIT 1) attendance_recorded_at,(SELECT COUNT(*) FROM loyalty_transactions t WHERE t.booking_id=b.id) loyalty_transaction_count,(SELECT GROUP_CONCAT(DISTINCT t.source_type) FROM loyalty_transactions t WHERE t.booking_id=b.id) loyalty_sources FROM bookings b LEFT JOIN classes c ON c.id=b.class_id WHERE b.customer_id=? OR (b.customer_id IS NULL AND lower(trim(b.customer_email))=?) ORDER BY b.created_at DESC LIMIT 100`).bind(customer.customer_id,email).all(),
    env.BOOKINGS_DB.prepare(`SELECT w.*,c.title class_title,c.starts_at,c.venue FROM waiting_list w LEFT JOIN classes c ON c.id=w.class_id WHERE lower(w.customer_email)=? ORDER BY w.created_at DESC LIMIT 50`).bind(email).all(),
    env.BOOKINGS_DB.prepare(`SELECT * FROM customer_crm_notes WHERE customer_key=? ORDER BY created_at DESC LIMIT 100`).bind(email).all(),
    env.BOOKINGS_DB.prepare(`SELECT tag FROM customer_crm_tags WHERE customer_key=? ORDER BY tag`).bind(email).all(),
    env.BOOKINGS_DB.prepare(`SELECT * FROM customer_crm_profiles WHERE customer_key=?`).bind(email).first(),
    env.BOOKINGS_DB.prepare(`SELECT event_type,channel,status,created_at,sent_at,error_message FROM notification_log WHERE lower(recipient)=? ORDER BY created_at DESC LIMIT 50`).bind(email).all(),
    env.BOOKINGS_DB.prepare(`SELECT ec.subject,ec.status,ec.sent_at,ec.created_at,ecr.status recipient_status FROM email_campaign_recipients ecr JOIN email_campaigns ec ON ec.id=ecr.campaign_id WHERE lower(ecr.email)=? ORDER BY ec.created_at DESC LIMIT 50`).bind(email).all(),
    personAttendanceStatement.all(),
    env.BOOKINGS_DB.prepare(`SELECT id,booking_id,stamp_delta amount,reason,'LEGACY' source_type,event_key source_id,NULL created_by,created_at FROM loyalty_stamp_ledger WHERE lower(customer_email)=lower(?) UNION ALL SELECT id,booking_id,amount,reason,source_type,source_id,created_by,created_at FROM loyalty_transactions WHERE customer_id=? OR (customer_id IS NULL AND lower(customer_email)=lower(?)) ORDER BY created_at DESC LIMIT 200`).bind(email,customer.customer_id,email).all(),
    env.BOOKINGS_DB.prepare(`SELECT action,reason,actor,created_at FROM admin_lifecycle_audit WHERE customer_id=? ORDER BY created_at DESC LIMIT 50`).bind(customer.customer_id).all()
  ]);
  const loyaltyBalance=Math.max(0,Number(customer.loyalty_balance||0));
  const last = customer.last_booking_at ? new Date(customer.last_booking_at).getTime() : 0;
  const days = last ? Math.floor((Date.now()-last)/86400000) : 9999;
  const health_status = days <= 14 ? 'ACTIVE' : days <= 56 ? 'AT_RISK' : 'INACTIVE';
  const timeline = [
    ...(bookings.results||[]).map(b=>({type:'BOOKING',title:`${b.status}: ${b.class_title||'Class'}`,detail:b.reference,created_at:b.created_at})),
    ...(notes.results||[]).map(n=>({type:'NOTE',title:'Instructor note added',detail:n.note_text,created_at:n.created_at})),
    ...(notifications.results||[]).map(n=>({type:'COMMUNICATION',title:`${n.event_type} · ${n.status}`,detail:n.channel,created_at:n.sent_at||n.created_at})),
    ...(campaigns.results||[]).map(c=>({type:'EMAIL',title:c.subject,detail:c.recipient_status||c.status,created_at:c.sent_at||c.created_at})),
    ...(attendanceHistory.results||[]).map(a=>({type:'ATTENDANCE',title:`Attended: ${a.class_title||'Class'}`,detail:a.venue||'',created_at:a.recorded_at||a.checked_in_at})),
    ...(loyaltyHistory.results||[]).map(l=>({type:'LOYALTY',title:`${Number(l.amount)>0?'+':''}${Number(l.amount)||0} stamp${Math.abs(Number(l.amount)||0)===1?'':'s'}`,detail:l.reason||l.source_type,created_at:l.created_at})),
    ...(lifecycleHistory.results||[]).map(l=>({type:'ACCOUNT',title:l.action==='MEMBER_REVOKE'?'Website login revoked':'Website login restored',detail:`${l.reason} · ${l.actor}`,created_at:l.created_at}))
  ].sort((a,b)=>String(b.created_at||'').localeCompare(String(a.created_at||''))).slice(0,100);
  const currentInstant=new Date();
  return json({
    customer:{...customer,health_status,lifetime_spend_pence:Math.max(0,Number(customer.gross_paid_pence||0)-Number(customer.refunded_pence||0)),loyalty_balance:loyaltyBalance,loyalty_progress:loyaltyBalance===0?0:(loyaltyBalance%9===0?9:loyaltyBalance%9),reward_ready:loyaltyBalance>=9},
    profile:profile||{customer_key:email,loyalty_adjustment:0}, tags:(tags.results||[]).map(r=>r.tag), notes:notes.results||[], bookings:(bookings.results||[]).map(row=>withClassCalendarStatus({...row,historical_reconciliation_approved:APPROVED_HISTORICAL_BOOKING_LINK_IDS.has(row.id)},currentInstant)), attendance:attendanceHistory.results||[], loyalty_history:loyaltyHistory.results||[], waiting:waiting.results||[], communications:[...(notifications.results||[]),...(campaigns.results||[])], timeline
  });
}

function isTestBookingCandidate(booking) {
  return Boolean(
    booking &&
    booking.status === 'PENDING' &&
    booking.payment_provider === 'MANUAL' &&
    !booking.paid_at &&
    !booking.provider_transaction_id &&
    !booking.refund_status
  );
}

async function deleteTestBooking(env, booking, actor) {
  if (!isTestBookingCandidate(booking)) {
    return { ok: false, error: 'Only unpaid manual pending test bookings can be deleted.' };
  }

  const holdId = booking.hold_id || null;

  await env.BOOKINGS_DB.prepare(
    `DELETE FROM audit_log WHERE target_type='booking' AND target_id=?`
  ).bind(booking.id).run();

  // Delete the booking before its referenced booking hold.
  // This avoids a D1 foreign-key constraint failure.
  await env.BOOKINGS_DB.prepare(
    `DELETE FROM bookings WHERE id=?`
  ).bind(booking.id).run();

  if (holdId) {
    await env.BOOKINGS_DB.prepare(
      `DELETE FROM booking_holds WHERE id=? AND NOT EXISTS(SELECT 1 FROM bookings WHERE hold_id=booking_holds.id)`
    ).bind(holdId).run();
  }

  await reconcileClassSold(env,booking.class_id);

  await env.BOOKINGS_DB.prepare(`
    INSERT INTO audit_log(actor,action,target_type,target_id,metadata_json)
    VALUES(?,?,?,?,?)
  `).bind(
    actor || 'hq',
    'TEST_BOOKING_DELETED',
    'class',
    booking.class_id,
    JSON.stringify({
      reference: booking.reference,
      quantity: Number(booking.quantity || 0)
    })
  ).run();

  return { ok: true };
}

async function promoteSundayWaiting(request,env,actor,body){
  const waitingId=clean(body.id,120),operationId=clean(body.operation_id,120),reason=clean(body.reason,500);
  if(!waitingId||!reason||!/^[A-Za-z0-9_-]{12,120}$/.test(operationId))return json({error:'Waiting entry, audit reason and operation reference are required.'},400);
  const prior=await env.BOOKINGS_DB.prepare(`SELECT o.*,b.reference,b.secure_token,b.customer_token,b.status booking_status FROM sunday_session_waiting_offers o JOIN bookings b ON b.id=o.booking_id WHERE o.operation_id=?`).bind(operationId).first();
  if(prior)return json({ok:true,idempotent:true,booking_id:prior.booking_id,reference:prior.reference,status:prior.status,checkout_url:prior.status==='ACTIVE'?prior.checkout_url:null},200);
  if(!sumUpConfigured(env))return json({error:'SumUp checkout is unavailable. No waiting-list booking was created.'},503);
  const wait=await env.BOOKINGS_DB.prepare(`
    SELECT w.*,c.title class_title,c.starts_at,c.ends_at,c.status class_status,c.special_booking_format,
      d.selection_code,d.adult_count,d.child_10_17_count,d.child_5_9_count,d.under_5_count,d.total_people,d.calculated_amount_pence,d.price_breakdown_json
    FROM waiting_list w JOIN classes c ON c.id=w.class_id JOIN sunday_session_waiting_details d ON d.waiting_id=w.id
    WHERE w.id=?`).bind(waitingId).first();
  if(!wait)return json({error:'Sunday Sessions waiting entry not found.'},404);
  if(wait.status!=='WAITING')return json({error:'This waiting entry is already offered, converted or cancelled.'},409);
  if(wait.class_status!=='open'||wait.special_booking_format!=='SUNDAY_SESSIONS'||String(wait.starts_at)<=new Date().toISOString())return json({error:'This Sunday Sessions event is not open for promotion.'},409);
  const details={selection_code:wait.selection_code,adult_count:Number(wait.adult_count),child_10_17_count:Number(wait.child_10_17_count),child_5_9_count:Number(wait.child_5_9_count),under_5_count:Number(wait.under_5_count),total_people:Number(wait.total_people),calculated_amount_pence:Number(wait.calculated_amount_pence),price_breakdown:JSON.parse(wait.price_breakdown_json)};
  const customer=await resolveCustomerIdentity(env,{email:wait.customer_email,name:wait.customer_name,phone:'',marketingConsent:false,source:'BOOKING'}).catch(error=>{if(['CUSTOMER_IDENTITY_AMBIGUOUS','CUSTOMER_IDENTITY_CONFLICT'].includes(error?.code||error?.message))return null;throw error;});
  if(!customer)return json({error:'This waiting-list email does not resolve to one safe customer identity.'},409);
  const bookingId=crypto.randomUUID(),holdId=crypto.randomUUID(),offerId=crypto.randomUUID(),secureToken=crypto.randomUUID()+crypto.randomUUID().replaceAll('-',''),customerToken=crypto.randomUUID()+crypto.randomUUID().replaceAll('-','');
  const reference=`BS-${new Date().toISOString().slice(2,10).replaceAll('-','')}-${crypto.randomUUID().slice(0,6).toUpperCase()}`;
  const holdExpiry=new Date(Date.now()+15*60*1000).toISOString(),quantity=details.total_people,amount=details.calculated_amount_pence;
  const hold=await env.BOOKINGS_DB.prepare(`INSERT INTO booking_holds(id,class_id,quantity,expires_at,ticket_type,ticket_price_pence,ticket_product_code,ticket_product_label,ticket_starts_at,ticket_ends_at)
    SELECT ?,c.id,?,?,'CLASS_SOCIAL',?,'CLASS_SOCIAL',?,?,? FROM classes c WHERE c.id=? AND c.status='open' AND c.starts_at>?
      AND ?<=c.capacity
      -COALESCE((SELECT SUM(b.quantity) FROM bookings b WHERE b.class_id=c.id AND (b.status='PAID' OR (b.status='PENDING' AND b.payment_provider='MANUAL'))),0)
      -COALESCE((SELECT SUM(h.quantity) FROM booking_holds h WHERE h.class_id=c.id AND h.expires_at>?),0)
      -COALESCE((SELECT SUM(g.places) FROM class_guest_list g WHERE g.class_id=c.id AND g.status='ACTIVE'),0)`)
    .bind(holdId,quantity,holdExpiry,amount,wait.ticket_product_label||`Sunday Sessions — ${details.selection_code.replaceAll('_',' ')}`,wait.starts_at,wait.ends_at,wait.class_id,new Date().toISOString(),quantity,new Date().toISOString()).run();
  if(Number(hold?.meta?.changes||0)!==1)return json({error:'There is not enough capacity to promote this waiting entry.'},409);
  let attendeeRows=[];
  try{
    if(await attendeeSchemaAvailable(env)){
      attendeeRows=await bookingAttendeeRows(env,{bookingId,classId:wait.class_id,quantity,lead:{name:wait.customer_name,email:wait.customer_email,customerId:customer.id},guests:[]});
      attendeeRows=completeSundayAttendeeRows(attendeeRows,{bookingId,classId:wait.class_id,details});
    }
    const statements=[
      env.BOOKINGS_DB.prepare(`INSERT INTO bookings(id,reference,class_id,hold_id,customer_id,customer_name,customer_email,customer_phone,quantity,amount_pence,original_amount_pence,discount_pence,status,payment_provider,secure_token,customer_token,terms_accepted_at,marketing_consent,retention_delete_after,ticket_type,ticket_product_code,ticket_product_label,ticket_unit_price_pence,ticket_starts_at,ticket_ends_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,0,'PENDING','SUMUP',?,?,CURRENT_TIMESTAMP,0,datetime('now','+24 months'),'CLASS_SOCIAL','CLASS_SOCIAL',?,?,?,?)`)
        .bind(bookingId,reference,wait.class_id,holdId,customer.id,wait.customer_name,wait.customer_email,'',quantity,amount,amount,secureToken,customerToken,wait.ticket_product_label||`Sunday Sessions — ${details.selection_code.replaceAll('_',' ')}`,amount,wait.starts_at,wait.ends_at),
      sundaySessionDetailInsert(env,bookingId,wait.class_id,details),
      ...attendeeRows.map(row=>bookingAttendeeInsert(env,row)),
      env.BOOKINGS_DB.prepare(`INSERT INTO sunday_session_waiting_offers(id,waiting_id,booking_id,operation_id,created_by,reason) VALUES(?,?,?,?,?,?)`).bind(offerId,waitingId,bookingId,operationId,actor,reason),
      env.BOOKINGS_DB.prepare(`UPDATE waiting_list SET status='OFFERED' WHERE id=? AND status='WAITING'`).bind(waitingId),
      env.BOOKINGS_DB.prepare(`INSERT INTO audit_log(actor,action,target_type,target_id,metadata_json) VALUES(?,'SUNDAY_WAITLIST_PROMOTED','waiting_list',?,?)`).bind(actor,waitingId,JSON.stringify({booking_id:bookingId,operation_id:operationId,quantity,amount_pence:amount}))
    ];
    await env.BOOKINGS_DB.batch(statements);
  }catch(error){
    await env.BOOKINGS_DB.prepare(`UPDATE booking_holds SET expires_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?`).bind(holdId).run().catch(()=>{});
    if(String(error?.message||error).toLowerCase().includes('unique')||String(error?.message||error).includes('not available for promotion'))return json({error:'This waiting entry has already been promoted.'},409);
    throw error;
  }
  try{
    const origin=new URL(request.url).origin;
    const sumup=await sumUpFetch(env,'/v0.1/checkouts',{method:'POST',body:JSON.stringify({checkout_reference:reference,amount:Number((amount/100).toFixed(2)),currency:'GBP',merchant_code:String(env.SUMUP_MERCHANT_CODE),description:`${wait.class_title} — ${quantity} places`,redirect_url:`${origin}/booking-confirmation.html?reference=${encodeURIComponent(reference)}&token=${encodeURIComponent(secureToken)}&customer=${encodeURIComponent(customerToken)}`,return_url:`${origin}/api/sumup-webhook`,valid_until:holdExpiry,hosted_checkout:{enabled:true}})});
    const checkout=await sumup.json().catch(()=>({})),rawUrl=checkout.hosted_checkout_url||checkout.hosted_checkout?.url||'';
    let checkoutUrl='';try{const parsed=new URL(rawUrl);if(parsed.protocol==='https:')checkoutUrl=parsed.toString();}catch(_){}
    if(!sumup.ok||!checkout.id||!checkoutUrl)throw new Error('CHECKOUT_UNAVAILABLE');
    await env.BOOKINGS_DB.batch([
      env.BOOKINGS_DB.prepare(`UPDATE bookings SET provider_checkout_id=? WHERE id=? AND status='PENDING'`).bind(checkout.id,bookingId),
      env.BOOKINGS_DB.prepare(`UPDATE sunday_session_waiting_offers SET checkout_url=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='ACTIVE'`).bind(checkoutUrl,offerId)
    ]);
    return json({ok:true,idempotent:false,booking_id:bookingId,reference,status:'OFFERED',checkout_url:checkoutUrl,expires_at:holdExpiry},201);
  }catch(error){
    await env.BOOKINGS_DB.batch([
      env.BOOKINGS_DB.prepare(`UPDATE bookings SET status='FAILED',admin_notes='Waiting-list promotion checkout failed; no payment was taken.' WHERE id=? AND status='PENDING'`).bind(bookingId),
      env.BOOKINGS_DB.prepare(`UPDATE booking_holds SET expires_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?`).bind(holdId),
      env.BOOKINGS_DB.prepare(`UPDATE sunday_session_waiting_offers SET status='FAILED',updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='ACTIVE'`).bind(offerId),
      env.BOOKINGS_DB.prepare(`UPDATE waiting_list SET status='WAITING' WHERE id=? AND status='OFFERED'`).bind(waitingId)
    ]).catch(()=>{});
    return json({error:'SumUp could not create the payment offer. The waiting entry remains available and no payment was taken.'},502);
  }
}

// Recreate the same private link without storing the bearer token in D1.
async function regularInvitationToken(env,id,email){
  const secret=emailTokenSecret(env)||String(env.RESEND_API_KEY||env.EMAIL_API_KEY||'').trim();
  if(!secret)return '';
  return mailingToken({MAILING_LIST_SIGNING_SECRET:secret},'regular-invitation:'+id+':'+email);
}

async function approveRegularClassWaitlist(request,env,actor,body){
  const waitingId=clean(body.id,120),reference=clean(body.cancellation_reference,120),reason=clean(body.reason,500);
  const quantity=Number(body.quantity);
  if(!waitingId||!reference||!reason||!Number.isInteger(quantity)||quantity<1||quantity>4)return json({error:'Provide a cancelled booking reference, quantity and reason.'},400);
  await expireRegularClassWaitlist(env);
  const row=await env.BOOKINGS_DB.prepare(`SELECT w.*, b.id cancellation_id,c.starts_at class_starts_at,c.title FROM waiting_list w JOIN classes c ON c.id=w.class_id JOIN bookings b ON b.class_id=c.id AND b.reference=? WHERE w.id=?`).bind(reference,waitingId).first();
  if(!row||isChristmasHoedown({id:row.class_id}))return json({error:'No matching regular class cancellation was found.'},409);
  const offerId=crypto.randomUUID(),holdId='regular-wait-'+offerId,raw=await regularInvitationToken(env,offerId,row.customer_email);
  if(!raw||!emailSender(env,'bookings')||!String(env.RESEND_API_KEY||env.EMAIL_API_KEY||'').trim())return json({error:'Configure booking email before reserving a place.'},503);
  const expiresAt=new Date(Math.min(Date.now()+86400000,Date.parse(row.class_starts_at))).toISOString();
  try{
    await env.BOOKINGS_DB.batch([
      env.BOOKINGS_DB.prepare(`INSERT INTO booking_holds(id,class_id,quantity,expires_at,ticket_product_code) VALUES(?,?,?,?,?)`).bind(holdId,row.class_id,quantity,expiresAt,row.ticket_product_code||'CLASS_SOCIAL'),
      env.BOOKINGS_DB.prepare(`INSERT INTO regular_class_waitlist_offers(id,waiting_id,cancellation_booking_id,hold_id,quantity,token_hash,expires_at,actor,reason,status) VALUES(?,?,?,?,?,?,?,?,?,'APPROVED')`).bind(offerId,waitingId,row.cancellation_id,holdId,quantity,await memberSha256Hex(raw),expiresAt,actor,reason)
    ]);
  }catch(error){if(/REGULAR_WAITLIST|UNIQUE/.test(String(error?.message)))return json({error:'The cancellation, queue position, or class capacity cannot support this offer.'},409);throw error;}
  return dispatchRegularInvitation(request,env,offerId);
}

async function dispatchRegularInvitation(request,env,offerId){
  const row=await env.BOOKINGS_DB.prepare(`SELECT o.*,w.customer_name,w.customer_email,c.title
    FROM regular_class_waitlist_offers o JOIN waiting_list w ON w.id=o.waiting_id
    JOIN classes c ON c.id=w.class_id JOIN booking_holds h ON h.id=o.hold_id
    WHERE o.id=? AND o.status='APPROVED' AND w.status='OFFERED' AND c.status='open'
      AND h.class_id=w.class_id AND h.quantity=o.quantity AND h.expires_at=o.expires_at
      AND julianday(o.expires_at)>julianday('now') AND julianday(c.starts_at)>julianday('now')`).bind(offerId).first();
  if(!row)return json({error:'This invitation is no longer available to send.'},409);
  const raw=await regularInvitationToken(env,offerId,row.customer_email);
  if(!raw||await memberSha256Hex(raw)!==row.token_hash)return json({error:'The invitation details changed. Review the existing hold in HQ.'},409);
  const {quantity,expires_at:expiresAt}=row;
  const link=new URL('/bookings.html',request.url);link.searchParams.set('class_waitlist',raw);
  const deadline=new Intl.DateTimeFormat('en-GB',{dateStyle:'full',timeStyle:'short',timeZone:'Europe/London'}).format(new Date(expiresAt));
  try{const sent=await sendTransactionalEmail(env,row.customer_email,`Your private ${row.title} invitation`,brandedEmailHtml({heading:'Your class place is reserved',greeting:`Hi ${row.customer_name},`,paragraphs:[`${quantity} place(s) reserved until ${deadline} (UK time).`],buttons:[{label:'Book my reserved place',href:link.href}]}),`Book your reserved class places by ${deadline} (UK time): ${link.href}`,'bookings',{idempotencyKey:'regular-waitlist-'+offerId});
    if(!sent?.id)throw new Error('Missing delivery receipt');
  }
  catch{return json({error:'The place is still held, but email delivery could not be confirmed. Review in HQ.',offer_id:offerId},502);}
  const result=await env.BOOKINGS_DB.prepare(`UPDATE regular_class_waitlist_offers SET status='SENT'
    WHERE id=? AND status='APPROVED' AND julianday(expires_at)>julianday('now')`).bind(offerId).run();
  if(!result.meta.changes)return json({error:'Invitation status changed during dispatch. Refresh HQ.'},409);
  return json({ok:true,offer_id:offerId,expires_at:expiresAt},201);
}
async function expireRegularClassWaitlist(env){
  await env.BOOKINGS_DB.prepare(`UPDATE regular_class_waitlist_offers SET status='EXPIRED' WHERE status IN ('APPROVED','SENT') AND julianday(expires_at)<=julianday('now')`).run();
}
async function regularClassInvitation(request,env){
  const body=request.method==='POST'?await request.json().catch(()=>null):null;
  const token=clean(body?.token||new URL(request.url).searchParams.get('token'),128);
  if(!token)return json({error:'Invitation unavailable.'},410);
  const offer=await env.BOOKINGS_DB.prepare(`SELECT o.*,w.class_id,w.customer_email,w.customer_name,w.ticket_product_code,c.title,c.starts_at,c.venue
    FROM regular_class_waitlist_offers o JOIN waiting_list w ON w.id=o.waiting_id JOIN classes c ON c.id=w.class_id
    WHERE o.token_hash=? AND o.status='SENT' AND julianday(o.expires_at)>julianday('now')`).bind(await memberSha256Hex(token)).first();
  if(!offer)return json({error:'Invitation unavailable.'},410);
  if(request.method==='GET')return json({offer:{title:offer.title,starts_at:offer.starts_at,venue:offer.venue,quantity:offer.quantity,expires_at:offer.expires_at}});
  if(!sameOriginWrite(request)||clean(body?.email,160).toLowerCase()!==offer.customer_email.toLowerCase())return json({error:'Enter the email address used to join the waiting list.'},403);
  if(body.action==='DECLINE'){
    const result=await env.BOOKINGS_DB.prepare(`UPDATE regular_class_waitlist_offers SET status='DECLINED' WHERE id=? AND status='SENT'`).bind(offer.id).run();
    return Number(result.meta?.changes)?json({ok:true}):json({error:'Invitation unavailable.'},409);
  }
  if(!sumUpConfigured(env))return json({error:'Online checkout temporarily unavailable.'},503);
  const reserved=new Request(request.url,{method:'POST',headers:request.headers,body:JSON.stringify({classId:offer.class_id,quantity:offer.quantity,email:offer.customer_email,name:offer.customer_name,ticket_product_code:offer.ticket_product_code||'CLASS_SOCIAL',terms_accepted:body.terms_accepted===true})});
  return createClassReservation(reserved,env,offer);
}

async function adminBookings(request, env, ctx) {
  const check=requireAccessAdmin(request,env);if(check.response)return check.response;
  const body=request.method==='GET'?null:await request.json().catch(()=>null);
  const registerAction=request.method==='PATCH'&&['REGISTER_ATTENDEES_CHECK_IN','REGISTER_ATTENDEE_CHECK_IN','REGISTER_CHECK_IN','CLASS_QR_CHECK_IN'].includes(clean(body?.action,40));
  // Check-in uses the installed schema and retains the authentication, origin,
  // eligibility and transaction checks below. No DDL belongs on this hot path.
  if(!registerAction)await ensureBookingSchema(env);

  if(request.method==='GET'){
    const {results}=await env.BOOKINGS_DB.prepare(`
      SELECT b.*,c.title class_title,c.starts_at,c.venue,c.location,
      EXISTS(SELECT 1 FROM attendance a WHERE a.booking_id=b.id) checked_in
      FROM bookings b JOIN classes c ON c.id=b.class_id
      ORDER BY b.created_at DESC,b.id ASC
    `).all();
    const {results:waiting}=await env.BOOKINGS_DB.prepare(`
      SELECT w.*,c.title class_title,c.starts_at,c.venue,c.special_booking_format,
        d.selection_code sunday_selection_code,d.adult_count sunday_adult_count,d.child_10_17_count sunday_child_10_17_count,
        d.child_5_9_count sunday_child_5_9_count,d.under_5_count sunday_under_5_count,d.calculated_amount_pence sunday_calculated_amount_pence,
        o.booking_id promoted_booking_id,o.checkout_url promoted_checkout_url,o.status promotion_status,r.id retry_offer_id
      FROM waiting_list w JOIN classes c ON c.id=w.class_id
      LEFT JOIN regular_class_waitlist_offers r ON r.waiting_id=w.id AND r.status='APPROVED' AND julianday(r.expires_at)>julianday('now')
      LEFT JOIN sunday_session_waiting_details d ON d.waiting_id=w.id
      LEFT JOIN sunday_session_waiting_offers o ON o.waiting_id=w.id AND o.status='ACTIVE'
      ORDER BY c.starts_at,w.created_at
    `).all();
    const stats={
      guests:results.filter(b=>['PENDING','PAID'].includes(b.status)).reduce((n,b)=>n+Number(b.quantity||0),0),
      paid:results.filter(b=>b.status==='PAID').reduce((n,b)=>n+Number(b.amount_pence||0),0),
      refunds_due:results.filter(b=>['REFUND_DUE','REFUND_FAILED','REFUND_PROCESSING','CREDIT_DUE','REVIEW_IF_RESOLD'].includes(b.refund_status)).length,
      waiting:waiting.filter(w=>w.status==='WAITING').reduce((n,w)=>n+Number(w.quantity||0),0)
    };
    return json({
      bookings:(results||[]).map(booking=>({
        ...booking,
        is_test_candidate:isTestBookingCandidate(booking)
      })),
      waiting,
      stats,
      refund_connection: await sumUpOAuthStatus(env)
    });
  }

  if(!body)return json({error:'Invalid booking action.'},400);
  if(!request.headers.get('Origin')||!sameOriginWrite(request))return json({error:'This HQ request could not be verified.'},403);
  const id=clean(body.id,120),action=clean(body.action,40);
  if(action==='CLASS_QR_CHECK_IN'){
    const match=/^BSCLASS:([0-9a-f-]{36})$/i.exec(clean(body.qr,100)),classId=clean(body.class_id,120);
    if(!match||!classId)return json({error:'Scan a class ticket with the correct class register open.'},400);
    const ticket=await env.BOOKINGS_DB.prepare(`SELECT a.snapshot_name,a.attendance_status,a.class_id FROM booking_attendees a JOIN bookings b ON b.id=a.booking_id WHERE a.id=? AND b.class_id=a.class_id AND b.status='PAID' AND a.attendance_status<>'CANCELLED' AND a.place_number<=b.quantity`).bind(match[1]).first();
    if(!ticket)return json({error:'Ticket is invalid or cancelled.',code:'CLASS_QR_INVALID'},409);
    if(ticket.class_id!==classId)return json({error:'This ticket is for another class.',code:'CLASS_QR_WRONG_CLASS'},409);
    if(ticket.attendance_status==='ATTENDED')return json({error:`${ticket.snapshot_name} is already checked in.`,code:'CLASS_QR_ALREADY_CHECKED_IN'},409);
    const result=await checkInBookingAttendee(env,{attendeeId:match[1],actor:check.state.email,classId,operationId:crypto.randomUUID(),reason:'Class ticket QR scan'});
    if(result.error)return json({error:result.error,code:'CLASS_QR_INVALID'},result.status||409);
    if(result.idempotent)return json({error:`${ticket.snapshot_name} is already checked in.`,code:'CLASS_QR_ALREADY_CHECKED_IN'},409);
    return json({ok:true,attendee_name:ticket.snapshot_name});
  }

  if(action==='PROMOTE_SUNDAY_WAITING')return promoteSundayWaiting(request,env,check.state.email,body);
  if(action==='RETRY_REGULAR_WAITING')return dispatchRegularInvitation(request,env,id);
  if(action==='APPROVE_REGULAR_WAITING'){
    if(!sameOriginWrite(request))return json({error:'Invalid origin.'},403);
    return approveRegularClassWaitlist(request,env,check.state.email,body);
  }

  if(action==='REGISTER_ATTENDEES_CHECK_IN'){
    if(!await attendeeSchemaAvailable(env))return json({error:'Person-level attendance migration is required.'},503);
    const result=await bulkRegisterCheckIn(env,body,check.state.email);return json(result,result.error?result.status:200);
  }
  if(action==='REGISTER_ATTENDEE_CHECK_IN'){
    if(!await attendeeSchemaAvailable(env))return json({error:'Person-level attendance is not available until its database migration is complete.'},503);
    const operationId=clean(body.operation_id,120);if(!id||!operationId)return json({error:'Attendee and operation reference are required.'},400);
    const result=await checkInBookingAttendee(env,{attendeeId:id,actor:check.state.email,operationId,classId:clean(body.class_id,120)||null});
    return result.error?json({error:result.error},result.status||409):json(result);
  }
  if(action==='ADD_COMPLIMENTARY_ATTENDANCE'){
    if(!await attendeeSchemaAvailable(env))return json({error:'Person-level attendance is not available until its database migration is complete.'},503);
    const classId=clean(body.class_id,120),email=normalizedCustomerEmail(body.customer_email),reason=clean(body.reason,500),operationId=clean(body.operation_id,120);
    if(!classId||!emailOk(email)||!reason||!operationId)return json({error:'Class, exact customer email, reason and operation reference are required.'},400);
    const prior=await env.BOOKINGS_DB.prepare(`SELECT class_id,customer_id,reason,next_json FROM booking_attendee_audit WHERE operation_id=?`).bind(operationId).first();
    const customer=await deterministicAttendeeCustomer(env,email);
    if(!customer)return json({error:'That email does not resolve to exactly one existing customer. No attendance was recorded.'},409);
    if(prior){
      const same=prior.class_id===classId&&prior.customer_id===customer.id&&prior.reason===reason;
      if(!same)return json({error:'Operation ID conflict.'},409);
      const recorded=await env.BOOKINGS_DB.prepare(`SELECT attendee_id FROM booking_attendee_audit WHERE operation_id=?`).bind(operationId).first();
      const checked=recorded?.attendee_id?await checkInBookingAttendee(env,{attendeeId:recorded.attendee_id,actor:check.state.email,operationId:`${operationId}:check-in`,reason}):null;
      return json({ok:true,idempotent:true,attendee_id:recorded?.attendee_id||null,loyalty_credited:Boolean(checked?.loyalty_credited)});
    }
    const klass=await env.BOOKINGS_DB.prepare(`SELECT id FROM classes WHERE id=?`).bind(classId).first();if(!klass)return json({error:'Class not found.'},404);
    const existing=await env.BOOKINGS_DB.prepare(`SELECT id FROM booking_attendees WHERE class_id=? AND customer_id=? AND attendance_status<>'CANCELLED' LIMIT 1`).bind(classId,customer.id).first();
    if(existing)return json({error:'This person already has an attendee record for this class.'},409);
    const attendeeId=crypto.randomUUID();
    await env.BOOKINGS_DB.batch([
      env.BOOKINGS_DB.prepare(`INSERT INTO booking_attendees(id,class_id,role,snapshot_name,snapshot_email,normalized_email,customer_id) VALUES(?,?,'COMPLIMENTARY',?,?,?,?)`).bind(attendeeId,classId,customer.name,customer.email,normalizedCustomerEmail(customer.email),customer.id),
      env.BOOKINGS_DB.prepare(`INSERT INTO booking_attendee_audit(id,attendee_id,class_id,customer_id,action,actor,reason,operation_id,next_json) VALUES(?,?,?,?,'COMPLIMENTARY_ATTENDEE_ADDED',?,?,?,?)`).bind(crypto.randomUUID(),attendeeId,classId,customer.id,check.state.email,reason,operationId,JSON.stringify({role:'COMPLIMENTARY',customer_id:customer.id}))
    ]);
    const checked=await checkInBookingAttendee(env,{attendeeId,actor:check.state.email,operationId:`${operationId}:check-in`,reason});
    return checked.error?json({error:checked.error},checked.status||409):json({ok:true,idempotent:false,attendee_id:attendeeId,loyalty_credited:checked.loyalty_credited});
  }

  if(action==='DELETE_TEST_BOOKING'){
    const booking=await env.BOOKINGS_DB.prepare(`SELECT * FROM bookings WHERE id=?`).bind(id).first();
    if(!booking)return json({error:'Booking not found.'},404);
    const result=await deleteTestBooking(env,booking,check.state.email);
    if(!result.ok)return json({error:result.error},409);
    return json({ok:true,deleted:1});
  }

  if(action==='DELETE_ALL_TEST_BOOKINGS'){
    if(clean(body.confirmation,80)!=='DELETE TEST BOOKINGS'){
      return json({error:'Type DELETE TEST BOOKINGS exactly to confirm.'},400);
    }

    const {results:candidates}=await env.BOOKINGS_DB.prepare(`
      SELECT * FROM bookings
      WHERE status='PENDING'
        AND payment_provider='MANUAL'
        AND paid_at IS NULL
        AND provider_transaction_id IS NULL
        AND refund_status IS NULL
      ORDER BY created_at DESC
    `).all();

    let deleted=0;
    for(const booking of candidates||[]){
      const result=await deleteTestBooking(env,booking,check.state.email);
      if(result.ok)deleted++;
    }
    return json({ok:true,deleted});
  }
  const booking=await env.BOOKINGS_DB.prepare(`SELECT * FROM bookings WHERE id=?`).bind(id).first();
  if(!booking)return json({error:'Booking not found.'},404);

  if(action==='REFRESH_PAYMENT_DETAILS'){
    if(booking.payment_provider!=='SUMUP') return json({error:'This booking was not paid through SumUp.'},409);
    if(!booking.provider_checkout_id) return json({error:'No SumUp checkout ID is stored for this booking.'},409);
    try {
      const checkout=await retrieveSumUpCheckout(env,booking.provider_checkout_id);
      const transactionId=checkoutTransactionId(checkout) || booking.provider_transaction_id || '';
      const transactionCode=checkoutTransactionCode(checkout) || booking.provider_transaction_code || '';
      await env.BOOKINGS_DB.prepare(`UPDATE bookings SET provider_transaction_id=COALESCE(?,provider_transaction_id),provider_transaction_code=COALESCE(?,provider_transaction_code) WHERE id=?`)
        .bind(transactionId||null,transactionCode||null,id).run();
      return json({ok:true,payment:{checkout_id:booking.provider_checkout_id,transaction_id:transactionId,transaction_code:transactionCode,status:clean(checkout.status,40),amount:checkout.amount,currency:checkout.currency,date:checkout.date||checkout.timestamp||null}});
    } catch(error) {
      return json({error:`Could not refresh SumUp payment details: ${clean(error && error.message ? error.message : error,300)}`},502);
    }
  }

  if(action==='MARK_PAID'){
    if(!['PENDING','PAID'].includes(booking.status))return json({error:'Only pending bookings can be marked paid.'},409);
    if(booking.status!=='PAID'){
      await env.BOOKINGS_DB.batch([
        env.BOOKINGS_DB.prepare(`UPDATE bookings SET status='PAID',paid_at=COALESCE(paid_at,CURRENT_TIMESTAMP) WHERE id=? AND status='PENDING'`).bind(id),
        env.BOOKINGS_DB.prepare(`UPDATE booking_holds SET expires_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
          WHERE id=? AND EXISTS(SELECT 1 FROM bookings WHERE id=? AND status='PAID')`).bind(booking.hold_id,id),
        bookingConfirmationInsert(env,id)
      ]);
      await reconcileClassSold(env,booking.class_id);
      const confirmed=await bookingWithClass(env,id);if(confirmed)await deliverBookingNotification(env,confirmed,'BOOKING_CONFIRMED');
      await awardLoyaltyStampForBooking(env,id);
    }
    await safelyQueueBookingConfirmation(env,id);
  }else if(action==='CANCEL'){
    if(['PENDING','PAID'].includes(booking.status)){
      const refundStatus = booking.status === 'PAID' && booking.payment_provider === 'SUMUP' ? 'REFUND_DUE' : 'NO_PAYMENT_TAKEN';
      await env.BOOKINGS_DB.prepare(`UPDATE bookings SET status='CANCELLED',cancellation_requested_at=COALESCE(cancellation_requested_at,CURRENT_TIMESTAMP),refund_status=? WHERE id=?`)
        .bind(refundStatus,id).run();
      await reconcileClassSold(env,booking.class_id);
      const cancelled=await bookingWithClass(env,id);if(cancelled)await deliverBookingNotification(env,cancelled,'BOOKING_CANCELLED');
    }
  }else if(action==='REFUND_SUMUP'){
    if(!['PAID','CANCELLED'].includes(booking.status)) return json({error:'Only paid or cancelled paid bookings can be refunded.'},409);
    if(booking.refund_status==='REFUNDED' || booking.status==='REFUNDED') return json({error:'This booking has already been refunded.'},409);
    if(booking.payment_provider!=='SUMUP') return json({error:'This booking was not paid through SumUp.'},409);

    const fullAmount=Math.max(0,Number(booking.amount_pence||0));
    const requested=body.refund_amount_pence===undefined||body.refund_amount_pence===null?fullAmount:Number(body.refund_amount_pence);
    if(!Number.isFinite(requested)||requested<=0||requested>fullAmount){
      return json({error:'Enter a valid refund amount no greater than the original payment.'},400);
    }
    const isFull=requested===fullAmount;

    let transactionId='';
    try {
      transactionId=await resolveSumUpTransactionId(env,booking);
    } catch (error) {
      const message=clean(error && error.message ? error.message : error,360)||'The SumUp transaction could not be resolved.';
      return json({error:message,code:'SUMUP_TRANSACTION_NOT_FOUND'},409);
    }

    const refundTraceId = crypto.randomUUID();
    await env.BOOKINGS_DB.prepare(`UPDATE bookings SET refund_status='REFUND_PROCESSING',provider_transaction_id=?,admin_notes=? WHERE id=?`)
      .bind(transactionId,clean(`Refund processing (${refundTraceId}). ${body.admin_notes||''}`,600),id).run();
    await env.BOOKINGS_DB.prepare(`INSERT INTO audit_log(actor,action,target_type,target_id,metadata_json) VALUES(?,?,?,?,?)`)
      .bind(check.state.email,'REFUND_SUMUP_QUEUED','booking',id,JSON.stringify({trace_id:refundTraceId,requested_amount_pence:requested,transaction_id:transactionId,full_refund:isFull})).run().catch(()=>{});

    const runRefund = async () => {
      try {
        await refundSumUpTransaction(env,transactionId,isFull?null:requested);
        await env.BOOKINGS_DB.prepare(`UPDATE bookings SET status=?,refund_status='REFUNDED',refund_amount_pence=?,provider_transaction_id=?,cancellation_requested_at=COALESCE(cancellation_requested_at,CURRENT_TIMESTAMP),admin_notes=? WHERE id=?`)
          .bind(isFull?'REFUNDED':'CANCELLED',requested,transactionId,clean(`Refund confirmed by SumUp. Trace ${refundTraceId}. ${body.admin_notes||''}`,600),id).run();
        await reconcileClassSold(env,booking.class_id);
        if(isFull) await reverseLoyaltyStampForBooking(env,id);
        await env.BOOKINGS_DB.prepare(`INSERT INTO audit_log(actor,action,target_type,target_id,metadata_json) VALUES(?,?,?,?,?)`)
          .bind(check.state.email,'REFUND_SUMUP','booking',id,JSON.stringify({trace_id:refundTraceId,requested_amount_pence:requested,transaction_id:transactionId,full_refund:isFull})).run().catch(()=>{});
        try {
          const refunded=await bookingWithClass(env,id);
          if(refunded) await deliverBookingNotification(env,{...refunded,refund_amount_pence:requested},'REFUND_CONFIRMED');
        } catch (notificationError) {
          console.error('Refund notification failed',notificationError);
        }
      } catch (error) {
        const message=clean(error && error.message ? error.message : error,360)||'The refund could not be completed.';
        await env.BOOKINGS_DB.prepare(`UPDATE bookings SET refund_status='REFUND_FAILED',admin_notes=? WHERE id=?`)
          .bind(clean(`Refund failed (${refundTraceId}): ${message}`,600),id).run().catch(()=>{});
        await env.BOOKINGS_DB.prepare(`INSERT INTO audit_log(actor,action,target_type,target_id,metadata_json) VALUES(?,?,?,?,?)`)
          .bind(check.state.email,'REFUND_SUMUP_FAILED','booking',id,JSON.stringify({trace_id:refundTraceId,error:message,code:clean(error && error.code ? error.code : 'SUMUP_REFUND_REJECTED',80),status:Number(error && error.status)||0,transaction_id:transactionId,requested_amount_pence:requested})).run().catch(()=>{});
        console.error('SumUp refund failed', {trace_id:refundTraceId, message, code:error && error.code, status:error && error.status});
      }
    };

    if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(runRefund());
    else await runRefund();

    return json({ok:true,queued:true,status:'REFUND_PROCESSING',refund_amount_pence:requested,transaction_id:transactionId,trace_id:refundTraceId},202);
  }else if(action==='MARK_REFUNDED'){
    const refundAmount=Math.max(0,Number(body.refund_amount_pence)||booking.amount_pence);
    await env.BOOKINGS_DB.prepare(`UPDATE bookings SET status='REFUNDED',refund_status='REFUNDED',refund_amount_pence=?,admin_notes=? WHERE id=?`)
      .bind(refundAmount,clean(body.admin_notes,600),id).run();
    await reconcileClassSold(env,booking.class_id);
    await reverseLoyaltyStampForBooking(env,id); // MANUAL_LOYALTY_REFUND_REVERSAL
    const refunded=await bookingWithClass(env,id);if(refunded)await deliverBookingNotification(env,{...refunded,refund_amount_pence:refundAmount},'REFUND_CONFIRMED');
  }else if(action==='ISSUE_CREDIT'){
    await env.BOOKINGS_DB.prepare(`UPDATE bookings SET refund_status='CLASS_CREDIT_ISSUED',admin_notes=? WHERE id=?`).bind(clean(body.admin_notes,600),id).run();
  }else if(action==='CHECK_IN'){
    if(await bookingUsesPersonAttendance(env,id))return json({error:'This booking uses person-level attendance. Check in each person from the class register.',code:'PERSON_ATTENDANCE_REQUIRED'},409);
    const attendanceResult=await recordAttendance(env,{bookingId:id,checkedInBy:check.state.email});
    if(attendanceResult.created){
      const checked=await bookingWithClass(env,id); if(checked){const count=await uniqueAttendanceCountForEmail(env,checked.customer_email); if(count>0&&count%9===0){const reward=await issuePersonalPromotion(env,{email:checked.customer_email,name:checked.customer_name,type:'LOYALTY',days:90}); if(reward)await sendTransactionalEmail(env,checked.customer_email,'You earned a free Boot Scootin’ class',brandedEmailHtml({
      greeting:`Hi ${checked.customer_name},`,
      heading:'Your free class reward is ready',
      paragraphs:['You have completed nine loyalty stamps, so your tenth class is free.',`Your personal code: ${reward.code}`,'Use it within 90 days when booking your next class.']
      }),'You earned a free class. Code: '+reward.code,'members');}}
    }
    await env.BOOKINGS_DB.prepare(`INSERT INTO audit_log(actor,action,target_type,target_id,metadata_json) VALUES(?,?,?,?,?)`)
      .bind(check.state.email,action,'booking',id,JSON.stringify({...body,created:attendanceResult.created})).run();
    return json({ok:true,checked_in:true,already_checked_in:!attendanceResult.created});
  }else if(action==='REGISTER_CHECK_IN'){
    if(body.class_id&&booking.class_id!==clean(body.class_id,120))return json({error:'Booking is not allocated to this class.'},409);
    if(booking.status!=='PAID')return json({error:'Only a paid booking can be checked in.'},409);
    if(await bookingUsesPersonAttendance(env,id))return json({error:'This booking uses person-level attendance. Check in each person from the class register.',code:'PERSON_ATTENDANCE_REQUIRED'},409);
    const attendanceResult=await recordAttendance(env,{bookingId:id,checkedInBy:check.state.email,requirePaid:true});
    if(!attendanceResult.attendance)return json({error:'Booking or class is no longer eligible.'},409);
    const loyaltyResult=await attendanceLoyaltyCredit(env,{booking,attendance:attendanceResult.attendance,createdBy:check.state.email});
    await env.BOOKINGS_DB.prepare(`INSERT INTO audit_log(actor,action,target_type,target_id,metadata_json) VALUES(?,?,?,?,?)`)
      .bind(check.state.email,action,'booking',id,JSON.stringify({created:attendanceResult.created,loyalty_credited:loyaltyResult.credited,reconciliation:loyaltyResult.reconciled_to})).run();
    return json({ok:true,checked_in:true,already_checked_in:!attendanceResult.created,attendance:attendanceResult.attendance,loyalty:loyaltyResult});
  }else if(action==='UNDO_CHECK_IN'){
    if(await bookingUsesPersonAttendance(env,id))return json({error:'This booking uses person-level attendance. Use person-level attendance corrections.',code:'PERSON_ATTENDANCE_REQUIRED'},409);
    const reason=clean(body.reason||'',500);
    if(!reason)return json({error:'An audit reason is required to undo attendance.'},400);
    const result=await undoAttendance(env,{booking,reason,createdBy:check.state.email,auditAction:'CLASS_REGISTER_ATTENDANCE_UNDONE'});
    return json({ok:true,...result});
  }else if(action==='NO_SHOW'){
    await env.BOOKINGS_DB.prepare(`UPDATE bookings SET admin_notes=? WHERE id=?`).bind(`NO SHOW — ${clean(body.admin_notes,500)}`,id).run();
  }else{
    return json({error:'Unknown booking action.'},400);
  }
  await env.BOOKINGS_DB.prepare(`INSERT INTO audit_log(actor,action,target_type,target_id,metadata_json) VALUES(?,?,?,?,?)`)
    .bind(check.state.email,action,'booking',id,JSON.stringify(body)).run();
  return json({ok:true});
}



function merchOrderReference(){
  const stamp=new Date().toISOString().slice(2,10).replace(/-/g,'');
  const rand=Math.random().toString(36).slice(2,7).toUpperCase();
  return `BS-${stamp}-${rand}`;
}


function merchDeliveryLabel(order){
  return order.fulfilment_method==='delivery'?'UK delivery':'Collection from Boot Scootin’';
}
function merchOrderText(order,heading){
  const money=p=>`£${(Number(p||0)/100).toFixed(2)}`;
  const lines=[heading,`Order ${order.reference}`,`${order.design} — ${order.fit==='womens'?"Women’s premium":"Unisex"} — ${order.size} × ${order.quantity}`,`Items: ${money(Number(order.unit_price_pence||0)*Number(order.quantity||0))}`,`${merchDeliveryLabel(order)}: ${order.delivery_pence?money(order.delivery_pence):'FREE'}`,`Total: ${money(order.amount_pence)}`];
  if(order.fulfilment_method==='delivery'&&order.delivery_address) lines.push(`Delivery address: ${order.delivery_address}`);
  return lines.join('\n');
}
async function sendAdminMerchAlert(env,order){
  if(!order?.id)return;
  const adminEmail=clean(env.ADMIN_EMAIL || env.MERCH_NOTIFY_EMAIL || 'nora@bootscootinlinedancing.co.uk',254).toLowerCase();
  if(!emailOk(adminEmail))return;
  const marker=`ADMIN_MERCH_EMAIL:${order.id}`;
  const already=await env.BOOKINGS_DB.prepare(`SELECT id FROM audit_log WHERE action=? LIMIT 1`).bind(marker).first().catch(()=>null);
  if(already)return;
  const money=`£${(Number(order.amount_pence||0)/100).toFixed(2)}`;
  const text=`New paid Boot Scootin’ merchandise order.\n\nOrder: ${order.reference}\nCustomer: ${order.customer_name}\nEmail: ${order.customer_email}\nPhone: ${order.customer_phone||'Not supplied'}\nItem: ${order.design}\nFit/size: ${order.fit} / ${order.size}\nQuantity: ${order.quantity}\nFulfilment: ${merchDeliveryLabel(order)}\nTotal: ${money}\n\nOpen HQ: https://bootscootinlinedancing.co.uk/ranch`;
  const html=`<div style="font-family:Arial,sans-serif;line-height:1.6"><h2>New paid merch order</h2><p><strong>${order.reference}</strong><br>${order.customer_name}<br>${order.customer_email}</p><p>${order.design} · ${order.fit} · ${order.size} · Qty ${order.quantity}<br>${merchDeliveryLabel(order)} · <strong>${money}</strong></p><p><a href="https://bootscootinlinedancing.co.uk/ranch">Open HQ</a></p></div>`;
  const sent=await sendTransactionalEmail(env,adminEmail,`New merch order — ${order.reference}`,html,text,'general').catch(()=>null);
  if(sent&&!sent.skipped)await env.BOOKINGS_DB.prepare(`INSERT INTO audit_log(actor,action,target_type,target_id,metadata_json) VALUES(?,?,?,?,?)`).bind('SYSTEM',marker,'merch_order',order.id,JSON.stringify({recipient:adminEmail})).run().catch(()=>{});
}

async function sendMerchConfirmation(env,order){
  const current=await env.BOOKINGS_DB.prepare(`SELECT status,cancelled_at FROM merch_orders WHERE id=?`).bind(order.id).first();
  if(!current||current.status!=='PAID'||current.cancelled_at)return;
  if(order.confirmation_email_sent_at)return;
  const money=p=>`£${(Number(p||0)/100).toFixed(2)}`;
  const detail=`${order.design} · ${order.fit==='womens'?"Women’s premium":"Unisex"} · ${order.size} · Qty ${order.quantity} · ${merchDeliveryLabel(order)}${order.delivery_pence?` ${money(order.delivery_pence)}`:' FREE'} · Total ${money(order.amount_pence)}`;
  const paragraphs=[`Thanks for your order, ${order.customer_name}. Your payment has been received and your made-to-order Boot Scootin’ T-shirt is now in the queue.`,order.fulfilment_method==='delivery'?'We’ll email you again as soon as your order has been dispatched.':'We’ll email you again as soon as your order is ready to collect.'];
  const html=brandedEmailHtml({heading:'Yeehaw — your order’s in!',greeting:`Order ${order.reference}`,paragraphs,detail});
  const text=merchOrderText(order,'Your Boot Scootin’ order is confirmed.')+'\n\n'+paragraphs.join('\n\n');
  const sent=await sendTransactionalEmail(env,order.customer_email,`Boot Scootin’ order ${order.reference} confirmed`,html,text,'general').catch(()=>null);
  if(sent&&!sent.skipped)await env.BOOKINGS_DB.prepare(`UPDATE merch_orders SET confirmation_email_sent_at=CURRENT_TIMESTAMP WHERE id=?`).bind(order.id).run().catch(()=>{});
}
async function sendMerchFulfilmentEmail(env,order){
  const current=await env.BOOKINGS_DB.prepare(`SELECT status,cancelled_at FROM merch_orders WHERE id=?`).bind(order.id).first();
  if(!current||current.status!=='PAID'||current.cancelled_at)return;
  const delivery=order.fulfilment_method==='delivery';
  const heading=delivery?'Your Boot Scootin’ order is on its way!':'Your Boot Scootin’ order is ready!';
  const paragraphs=delivery
    ? [`Great news, ${order.customer_name}. Order ${order.reference} has been marked as dispatched.`,`It’s heading to the delivery address you gave us. Thank you for supporting Boot Scootin’!`]
    : [`Great news, ${order.customer_name}. Order ${order.reference} is ready to collect.`,`You can collect it from Nora at your next Boot Scootin’ class. Just quote your order number when you arrive.`];
  const html=brandedEmailHtml({heading,greeting:`Order ${order.reference}`,paragraphs});
  const text=heading+'\n\n'+paragraphs.join('\n\n');
  const sent=await sendTransactionalEmail(env,order.customer_email,`${heading} — ${order.reference}`,html,text,'general');
  if(!sent.skipped)await env.BOOKINGS_DB.prepare(`UPDATE merch_orders SET fulfilment_email_sent_at=CURRENT_TIMESTAMP WHERE id=?`).bind(order.id).run().catch(()=>{});
}

async function createMerchOrder(request,env){
  const contentType=String(request.headers.get('content-type')||'').toLowerCase();
  const formMode=contentType.includes('application/x-www-form-urlencoded')||contentType.includes('multipart/form-data');
  const backUrl=(params={})=>{
    const u=new URL('/community.html',request.url);
    u.hash='merchandise';
    Object.entries(params).forEach(([k,v])=>u.searchParams.set(k,String(v)));
    return u.toString();
  };
  const fail=(message,status=400,extra={})=> formMode
    ? Response.redirect(backUrl({merch_error:message,...extra}),303)
    : json({error:message,...extra},status);
  if(!env.BOOKINGS_DB)return fail('Ordering is temporarily unavailable. Please try again shortly.',503);
  await ensureBookingSchema(env);
  let b=null;
  if(formMode){
    const fd=await request.formData().catch(()=>null);
    if(fd){b=Object.fromEntries(fd.entries());b.terms=fd.get('terms')==='on';}
  }else{
    b=await request.json().catch(()=>null);
  }
  if(!b)return fail('The order form could not be read.',400);
  const name=clean(b.name,100),email=clean(b.email,160).toLowerCase(),phone=clean(b.phone,40),design=clean(b.design,100),fit=clean(b.fit,20),size=clean(b.size,30),quantity=Math.max(1,Math.min(4,Number(b.quantity)||1));
  const fulfilment=clean(b.fulfilment_method,20)==='delivery'?'delivery':'collection';
  const deliveryAddress=clean(b.delivery_address,500);
  if(!name||!emailOk(email))return fail('Please add your name and a valid email address.',400);
  if(!['Just One More Dance','No Mistakes, Just Variations'].includes(design))return fail('Please choose one of the available T-shirt designs.',400);
  if(!['unisex','womens'].includes(fit))return fail('Please choose a T-shirt fit.',400);
  const unisexSizes=new Set(['S','M','L','XL','2XL','3XL','4XL','5XL']);
  const womensSizes=new Set(['S (UK 10)','M (UK 12)','L (UK 14)','XL (UK 16)','2XL (UK 18)','3XL (UK 20)','4XL (UK 22)']);
  if(!(fit==='unisex'?unisexSizes:womensSizes).has(size))return fail('Please choose an available size.',400);
  if(!b.terms)return fail('Please confirm that you understand the made-to-order production time.',400);
  if(fulfilment==='delivery'&&!deliveryAddress)return fail('Please add the delivery address, including postcode.',400);
  const unit=fit==='womens'?2200:2000,deliveryPence=fulfilment==='delivery'?395:0,amount=(unit*quantity)+deliveryPence,id=crypto.randomUUID(),reference=merchOrderReference();
  await env.BOOKINGS_DB.prepare(`INSERT INTO merch_orders(id,reference,customer_name,customer_email,customer_phone,design,fit,size,quantity,unit_price_pence,amount_pence,status,fulfilment_method,delivery_address,delivery_pence,fulfilment_status,payment_method) VALUES(?,?,?,?,?,?,?,?,?,?,?,'PENDING',?,?,?,'NEW','SUMUP_LINK')`)
    .bind(id,reference,name,email,phone,design,fit,size,quantity,unit,amount,fulfilment,deliveryAddress||null,deliveryPence).run();
  await env.BOOKINGS_DB.prepare(`INSERT INTO audit_log(actor,action,target_type,target_id,metadata_json) VALUES(?,?,?,?,?)`)
    .bind(email,'MERCH_ORDER_CREATED','merch_order',id,JSON.stringify({reference,design,fit,size,quantity,amount_pence:amount,fulfilment_method:fulfilment,delivery_pence:deliveryPence})).run().catch(()=>{});

  if(!sumUpConfigured(env)){
    const message='Your order has been recorded. Nora will contact you about payment.';
    return formMode ? Response.redirect(backUrl({merch_order:reference,merch_message:message}),303) : json({ok:true,reference,status:'PENDING',payment_enabled:false,message},201);
  }
  try{
    const origin=new URL(request.url).origin;
    const payload={
      checkout_reference:reference,
      amount:Number((amount/100).toFixed(2)),currency:'GBP',merchant_code:String(env.SUMUP_MERCHANT_CODE),
      description:`Boot Scootin’ T-shirt — ${design} — ${fit==='womens'?"Women’s premium":"Unisex"} ${size} × ${quantity}`,
      redirect_url:`${origin}/community.html?merch_order=${encodeURIComponent(reference)}#merchandise`,
      hosted_checkout:{enabled:true}
    };
    const r=await sumUpFetch(env,'/v0.1/checkouts',{method:'POST',body:JSON.stringify(payload)});
    const checkout=await r.json().catch(()=>({}));
    const raw=checkout.hosted_checkout_url||checkout.hosted_checkout?.url||''; let checkoutUrl='';
    try{const u=new URL(raw);if(u.protocol==='https:')checkoutUrl=u.toString();}catch(_){}
    if(r.ok&&checkout.id&&checkoutUrl){
      await env.BOOKINGS_DB.prepare(`UPDATE merch_orders SET provider_checkout_id=?,payment_url=? WHERE id=?`).bind(checkout.id,checkoutUrl,id).run();
      return formMode ? Response.redirect(checkoutUrl,303) : json({ok:true,reference,status:'PENDING',payment_enabled:true,checkout_url:checkoutUrl},201);
    }
    const providerMessage=clean(checkout?.message||checkout?.error_message||checkout?.error||'',180);
    await env.BOOKINGS_DB.prepare(`UPDATE merch_orders SET status='PAYMENT_ERROR' WHERE id=?`).bind(id).run();
    return fail('SumUp could not open the secure payment page. Your order has been saved, but no payment has been taken.',502,{reference,detail:providerMessage});
  }catch(error){
    await env.BOOKINGS_DB.prepare(`UPDATE merch_orders SET status='PAYMENT_ERROR' WHERE id=?`).bind(id).run().catch(()=>{});
    return fail('The secure payment service is temporarily unavailable. Your order has been saved and no payment has been taken.',502,{reference});
  }
}

async function merchOrderStatus(request,env,url){
  if(!env.BOOKINGS_DB)return json({error:'Order lookup is unavailable.'},503);
  await ensureBookingSchema(env);
  const reference=clean(url.searchParams.get('reference'),80);
  if(!reference)return json({error:'Order reference required.'},400);
  let order=await env.BOOKINGS_DB.prepare(`SELECT * FROM merch_orders WHERE reference=?`).bind(reference).first();
  if(!order)return json({error:'Order not found.'},404);
  if(order.provider_checkout_id&&sumUpConfigured(env)&&order.status!=='PAID'&&order.status!=='CANCELLED'&&!order.cancelled_at){
    try{
      const checkout=await retrieveSumUpCheckout(env,order.provider_checkout_id);
      const cs=String(checkout?.status||'').toUpperCase();
      if(cs==='PAID'){
        const tid=clean(checkoutTransactionId(checkout),180)||null;
        await env.BOOKINGS_DB.prepare(`UPDATE merch_orders SET status='PAID',paid_at=CURRENT_TIMESTAMP,provider_transaction_id=? WHERE id=? AND status!='CANCELLED' AND cancelled_at IS NULL`).bind(tid,order.id).run();
        await env.BOOKINGS_DB.prepare(`INSERT INTO audit_log(actor,action,target_type,target_id,metadata_json) VALUES(?,?,?,?,?)`).bind(order.customer_email,'MERCH_ORDER_PAID','merch_order',order.id,JSON.stringify({reference,transaction_id:tid})).run().catch(()=>{});
        order.status='PAID';
        order.provider_transaction_id=tid;
        try{await sendMerchConfirmation(env,{...order,status:'PAID'});}catch(_){}
        try{await sendAdminMerchAlert(env,{...order,status:'PAID'});}catch(_){}
      } else if(['FAILED','EXPIRED'].includes(cs)) {
        await env.BOOKINGS_DB.prepare(`UPDATE merch_orders SET status=? WHERE id=? AND status!='CANCELLED' AND cancelled_at IS NULL`).bind(cs,order.id).run(); order.status=cs;
      }
    }catch(_){}
  }
  return json({ok:true,reference:order.reference,status:order.status,design:order.design,fit:order.fit,size:order.size,quantity:order.quantity,amount_pence:order.amount_pence,fulfilment_method:order.fulfilment_method,delivery_pence:order.delivery_pence,fulfilment_status:order.fulfilment_status});
}


async function adminMerchOrders(request,env){
  const check=requireAccessAdmin(request,env); if(check.response)return check.response;
  if(request.method==='GET'){
    const rows=await env.BOOKINGS_DB.prepare(`SELECT o.*,r.amount_pence external_refund_pence,r.refunded_at,r.method refund_method,r.source refund_source FROM merch_orders o LEFT JOIN merch_external_refunds r ON r.order_id=o.id ORDER BY o.created_at DESC LIMIT 250`).all();
    return json({items:rows.results||[]});
  }
  const body=await request.json().catch(()=>null); if(!body)return json({error:'Invalid merchandise order request.'},400);

  if(body.action==='CANCEL_EXTERNAL_REFUND')return cancelMerchExternallyRefunded(request,env,check.state.email,body);
  if(!request.headers.get('Origin')||!sameOriginWrite(request))return json({error:'Origin check failed.'},403);
  if(request.method==='POST' && clean(body.action,40)==='CREATE'){
    const customerName=clean(body.customer_name,120),email=clean(body.customer_email,254).toLowerCase(),phone=clean(body.customer_phone,60),design=clean(body.design,120),fit=clean(body.fit,20),size=clean(body.size,30),quantity=Math.max(1,Math.min(4,Number(body.quantity||1))),fulfilment=clean(body.fulfilment_method,20),address=clean(body.delivery_address,500),paymentOption=clean(body.payment_option,30)||'unpaid';
    if(!customerName||!emailOk(email)||!design||!['unisex','womens'].includes(fit)||!['collection','delivery'].includes(fulfilment)||!['sumup_link','sumup_card','cash','unpaid'].includes(paymentOption))return json({error:'Please complete all required order fields.'},400);
    if(fulfilment==='delivery'&&!address)return json({error:'Delivery address is required for delivery orders.'},400);
    const unit=fit==='womens'?2200:2000,deliveryPence=fulfilment==='delivery'?395:0,amount=(unit*quantity)+deliveryPence,id=crypto.randomUUID(),reference=merchOrderReference();
    const initialStatus=paymentOption==='cash'?'PAID':'PENDING';
    const paymentMethod=paymentOption==='cash'?'CASH':paymentOption==='sumup_card'?'SUMUP_CARD':paymentOption==='sumup_link'?'SUMUP_LINK':'UNASSIGNED';
    await env.BOOKINGS_DB.prepare(`INSERT INTO merch_orders(id,reference,customer_name,customer_email,customer_phone,design,fit,size,quantity,unit_price_pence,amount_pence,status,fulfilment_method,delivery_address,delivery_pence,fulfilment_status,paid_at,payment_method) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'NEW',CASE WHEN ?='PAID' THEN CURRENT_TIMESTAMP ELSE NULL END,?)`).bind(id,reference,customerName,email,phone,design,fit,size,quantity,unit,amount,initialStatus,fulfilment,fulfilment==='delivery'?address:'',deliveryPence,initialStatus,paymentMethod).run();

    let paymentUrl='';
    if(paymentOption==='sumup_link'){
      if(!sumUpConfigured(env))return json({error:'The order was created, but SumUp online payments are not configured yet.',id,reference},503);
      try{
        const origin=new URL(request.url).origin;
        const payload={checkout_reference:reference,amount:Number((amount/100).toFixed(2)),currency:'GBP',merchant_code:String(env.SUMUP_MERCHANT_CODE),description:`Boot Scootin’ T-shirt — ${design} — ${fit==='womens'?"Women’s premium":"Unisex"} ${size} × ${quantity}`,redirect_url:`${origin}/community.html?merch_order=${encodeURIComponent(reference)}#merchandise`,hosted_checkout:{enabled:true}};
        const r=await sumUpFetch(env,'/v0.1/checkouts',{method:'POST',body:JSON.stringify(payload)}); const checkout=await r.json().catch(()=>({}));
        const raw=checkout.hosted_checkout_url||checkout.hosted_checkout?.url||''; try{const u=new URL(raw);if(u.protocol==='https:')paymentUrl=u.toString();}catch(_){}
        if(!r.ok||!checkout.id||!paymentUrl)throw new Error(clean(checkout?.message||checkout?.error_message||checkout?.error||'SumUp did not return a payment link.',180));
        await env.BOOKINGS_DB.prepare(`UPDATE merch_orders SET provider_checkout_id=?,payment_url=? WHERE id=?`).bind(checkout.id,paymentUrl,id).run();
      }catch(error){
        await env.BOOKINGS_DB.prepare(`UPDATE merch_orders SET status='PAYMENT_ERROR' WHERE id=?`).bind(id).run().catch(()=>{});
        return json({error:`Order ${reference} was saved, but the SumUp payment link could not be created. ${clean(error?.message||'',180)}`,id,reference},502);
      }
    }
    let sumupAppUrl='';
    if(paymentOption==='sumup_card' && String(env.SUMUP_AFFILIATE_KEY||'').trim()){
      const u=new URL('sumupmerchant://pay/1.0');
      u.searchParams.set('amount',Number((amount/100).toFixed(2)).toFixed(2));u.searchParams.set('currency','GBP');u.searchParams.set('affiliate-key',String(env.SUMUP_AFFILIATE_KEY).trim());u.searchParams.set('title',`Boot Scootin’ ${reference}`);u.searchParams.set('foreign-tx-id',reference);if(email)u.searchParams.set('receipt-email',email);if(phone)u.searchParams.set('receipt-mobilephone',phone);sumupAppUrl=u.toString();
      await env.BOOKINGS_DB.prepare(`UPDATE merch_orders SET payment_url=? WHERE id=?`).bind(sumupAppUrl,id).run().catch(()=>{});
    }
    await env.BOOKINGS_DB.prepare(`INSERT INTO audit_log(actor,action,target_type,target_id,metadata_json) VALUES(?,?,?,?,?)`).bind(check.state.email,'MERCH_CREATE_MANUAL','merch_order',id,JSON.stringify({reference,status:initialStatus,payment_method:paymentMethod,amount_pence:amount})).run().catch(()=>{});
    return json({ok:true,id,reference,status:initialStatus,amount_pence:amount,payment_method:paymentMethod,payment_url:paymentUrl,sumup_app_url:sumupAppUrl},201);
  }

  const id=clean(body.id,120),action=clean(body.action,40);
  const order=await env.BOOKINGS_DB.prepare(`SELECT * FROM merch_orders WHERE id=?`).bind(id).first();
  if(!order)return json({error:'Merchandise order not found.'},404);
  if(order.status==='CANCELLED'||order.cancelled_at)return json({error:'Cancelled orders are retained and cannot be fulfilled or marked paid.'},409);
  if(action==='READY'){
    if(order.fulfilment_method!=='collection')return json({error:'This order is set for delivery.'},409);
    await env.BOOKINGS_DB.prepare(`UPDATE merch_orders SET fulfilment_status='READY_FOR_COLLECTION' WHERE id=? AND status!='CANCELLED' AND cancelled_at IS NULL`).bind(id).run();
    if(order.status==='PAID')await sendMerchFulfilmentEmail(env,{...order,fulfilment_status:'READY_FOR_COLLECTION'}).catch(()=>{});
  } else if(action==='DISPATCHED'){
    if(order.fulfilment_method!=='delivery')return json({error:'This order is set for collection.'},409);
    await env.BOOKINGS_DB.prepare(`UPDATE merch_orders SET fulfilment_status='DISPATCHED' WHERE id=? AND status!='CANCELLED' AND cancelled_at IS NULL`).bind(id).run();
    if(order.status==='PAID')await sendMerchFulfilmentEmail(env,{...order,fulfilment_status:'DISPATCHED'}).catch(()=>{});
  } else if(action==='COMPLETE'){
    await env.BOOKINGS_DB.prepare(`UPDATE merch_orders SET fulfilment_status='COMPLETED' WHERE id=? AND status!='CANCELLED' AND cancelled_at IS NULL`).bind(id).run();
  } else if(action==='MARK_PAID_CASH'){
    await env.BOOKINGS_DB.prepare(`UPDATE merch_orders SET status='PAID',paid_at=COALESCE(paid_at,CURRENT_TIMESTAMP),payment_method='CASH' WHERE id=? AND status!='CANCELLED' AND cancelled_at IS NULL`).bind(id).run();
  } else if(action==='MARK_PAID_SUMUP'){
    await env.BOOKINGS_DB.prepare(`UPDATE merch_orders SET status='PAID',paid_at=COALESCE(paid_at,CURRENT_TIMESTAMP),payment_method='SUMUP_CARD' WHERE id=? AND status!='CANCELLED' AND cancelled_at IS NULL`).bind(id).run();
  } else if(action==='DELETE'){
    if(order.status==='PAID'||order.paid_at)return json({error:'Paid orders are protected and cannot be deleted from HQ.'},409);
    await env.BOOKINGS_DB.prepare(`DELETE FROM merch_orders WHERE id=?`).bind(id).run();
  } else return json({error:'Unknown merchandise action.'},400);
  await env.BOOKINGS_DB.prepare(`INSERT INTO audit_log(actor,action,target_type,target_id,metadata_json) VALUES(?,?,?,?,?)`).bind(check.state.email,`MERCH_${action}`,'merch_order',id,JSON.stringify({reference:order.reference})).run().catch(()=>{});
  return json({ok:true});
}

async function adminPrivateEvents(request, env) {
  const check=requireAccessAdmin(request,env); if(check.response)return check.response; await ensureBookingSchema(env);
  if(request.method==='GET'){const {results}=await env.BOOKINGS_DB.prepare(`SELECT i.*,q.id quote_id,q.total_pence,q.deposit_pence,q.balance_due_pence,q.status quote_status,q.quote_expires_at, COALESCE((SELECT SUM(p.amount_pence) FROM private_event_payments p WHERE p.inquiry_id=i.id AND p.status='PAID'),0) paid_pence, (SELECT p.payment_kind FROM private_event_payments p WHERE p.inquiry_id=i.id ORDER BY p.created_at DESC LIMIT 1) latest_payment_kind, (SELECT p.status FROM private_event_payments p WHERE p.inquiry_id=i.id ORDER BY p.created_at DESC LIMIT 1) latest_payment_status, (SELECT p.provider_reference FROM private_event_payments p WHERE p.inquiry_id=i.id ORDER BY p.created_at DESC LIMIT 1) latest_payment_reference, (SELECT p.paid_at FROM private_event_payments p WHERE p.inquiry_id=i.id AND p.status='PAID' ORDER BY p.paid_at DESC LIMIT 1) latest_paid_at FROM private_event_inquiries i LEFT JOIN private_event_quotes q ON q.id=(SELECT id FROM private_event_quotes WHERE inquiry_id=i.id ORDER BY version DESC LIMIT 1) ORDER BY i.created_at DESC`).all();return json({items:results});}
  const b=await request.json().catch(()=>null);if(!b)return json({error:'Invalid private event request.'},400);
  if(request.method==='PATCH'&&b.action==='STATUS'){const status=clean(b.status,40);if(!privateStatuses.has(status))return json({error:'Invalid status.'},400);await env.BOOKINGS_DB.prepare(`UPDATE private_event_inquiries SET status=?,updated_at=CURRENT_TIMESTAMP WHERE id=?`).bind(status,clean(b.id,120)).run();return json({ok:true});}
  if(request.method==='DELETE'&&b.action==='DELETE'){
    const inquiryId=clean(b.id,120);
    const inquiry=await env.BOOKINGS_DB.prepare(`SELECT id,reference,customer_name,status FROM private_event_inquiries WHERE id=?`).bind(inquiryId).first();
    if(!inquiry)return json({error:'Private-event inquiry not found.'},404);
    // D1 foreign keys are ON DELETE CASCADE, so removing the inquiry also removes
    // its quote versions, payment rows and timeline entries.
    await env.BOOKINGS_DB.prepare(`DELETE FROM private_event_inquiries WHERE id=?`).bind(inquiryId).run();
    return json({ok:true,deleted_reference:inquiry.reference});
  }
  if(request.method==='POST'&&b.action==='QUOTE'){
    const inquiryId=clean(b.inquiry_id,120);
    const inquiry=await env.BOOKINGS_DB.prepare(`SELECT * FROM private_event_inquiries WHERE id=?`).bind(inquiryId).first();
    if(!inquiry)return json({error:'Private-event inquiry not found.'},404);
    const current=await env.BOOKINGS_DB.prepare(`SELECT COALESCE(MAX(version),0) v FROM private_event_quotes WHERE inquiry_id=?`).bind(inquiryId).first();const version=Number(current?.v||0)+1;
    const base=Math.max(0,Number(b.base_fee_pence)||0),travel=Math.max(0,Number(b.travel_fee_pence)||0),equipment=Math.max(0,Number(b.equipment_fee_pence)||0),extra=Math.max(0,Number(b.extra_fee_pence)||0),discount=Math.max(0,Number(b.discount_pence)||0),total=Math.max(0,base+travel+equipment+extra-discount),deposit=Math.min(total,Math.max(0,Number(b.deposit_pence)||0));
    if(base<=0||total<=0)return json({error:'Add a session/base fee before sending the quote.'},400);
    const quoteId=crypto.randomUUID();
    await env.BOOKINGS_DB.batch([
      env.BOOKINGS_DB.prepare(`INSERT INTO private_event_quotes(id,inquiry_id,version,agreed_date,agreed_start_time,agreed_end_time,agreed_venue,agreed_address,package_description,base_fee_pence,travel_fee_pence,equipment_fee_pence,extra_fee_pence,discount_pence,total_pence,deposit_pence,balance_due_pence,balance_due_date,quote_expires_at,cancellation_terms,customer_notes,internal_notes,status) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?, 'QUOTE_SENT')`).bind(quoteId,inquiryId,version,clean(b.agreed_date,10),clean(b.agreed_start_time,8),clean(b.agreed_end_time,8),clean(b.agreed_venue,160),clean(b.agreed_address,300),clean(b.package_description,1000),base,travel,equipment,extra,discount,total,deposit,total-deposit,clean(b.balance_due_date,10),clean(b.quote_expires_at,30),clean(b.cancellation_terms,1200),clean(b.customer_notes,1200),clean(b.internal_notes,1200)),
      env.BOOKINGS_DB.prepare(`UPDATE private_event_inquiries SET status='QUOTE_SENT',updated_at=CURRENT_TIMESTAMP WHERE id=?`).bind(inquiryId),
      env.BOOKINGS_DB.prepare(`INSERT INTO private_event_timeline(inquiry_id,actor_type,actor_label,action,details_json) VALUES(?,?,?,?,?)`).bind(inquiryId,'ADMIN',check.state.email,'QUOTE_SENT',JSON.stringify({quote_id:quoteId,total_pence:total,deposit_pence:deposit}))
    ]);
    let emailSent=false,emailWarning='';
    const customerEmail=clean(inquiry.customer_email,254);
    if(emailOk(customerEmail)){
      try{
        const origin=new URL(request.url).origin;
        const proposalUrl=`${origin}/private-quote.html?token=${encodeURIComponent(inquiry.secure_token)}`;
        const pounds=p=>new Intl.NumberFormat('en-GB',{style:'currency',currency:'GBP'}).format((Number(p)||0)/100);
        const subject=`Your Boot Scootin’ private event quote — ${clean(inquiry.reference,80)}`;
        const text=`Hi ${clean(inquiry.customer_name,120)||'there'},\n\nYour private event quote is ready.\n\nTotal: ${pounds(total)}\nDeposit: ${pounds(deposit)}\nBalance after deposit: ${pounds(total-deposit)}\n\nReview your secure proposal here:\n${proposalUrl}\n\nYou can review the details and request changes from that page.\n\nNora\nBoot Scootin’ Line Dancing`;
        const html=`<div style="font-family:Arial,sans-serif;line-height:1.6;color:#1a1111"><h2>Your Boot Scootin’ private event quote is ready</h2><p>Hi ${clean(inquiry.customer_name,120)||'there'},</p><p>Your private event proposal is ready to review.</p><p><strong>Total:</strong> ${pounds(total)}<br><strong>Deposit:</strong> ${pounds(deposit)}<br><strong>Balance after deposit:</strong> ${pounds(total-deposit)}</p><p><a href="${proposalUrl}" style="display:inline-block;padding:14px 20px;background:#c81924;color:white;text-decoration:none;font-weight:700">REVIEW YOUR PROPOSAL</a></p><p>You can review the details and request changes securely from that page.</p><p>Nora<br><strong>Boot Scootin’ Line Dancing</strong></p></div>`;
        const sent=await sendTransactionalEmail(env,customerEmail,subject,html,text,'events');
        emailSent=!sent?.skipped;
        if(sent?.skipped)emailWarning=sent.reason||'Email provider is not configured.';
      }catch(error){emailWarning=clean(error?.message||error,300);}
    }else emailWarning='The inquiry does not contain a valid customer email address.';
    await env.BOOKINGS_DB.prepare(`INSERT INTO private_event_timeline(inquiry_id,actor_type,actor_label,action,details_json) VALUES(?,?,?,?,?)`).bind(inquiryId,'SYSTEM','email','QUOTE_EMAIL',JSON.stringify({sent:emailSent,warning:emailWarning})).run().catch(()=>{});
    return json({ok:true,quote_id:quoteId,email_sent:emailSent,email_warning:emailWarning});
  }
  return json({error:'Method not allowed.'},405);
}

async function health(request, env) {
  return json({ status: 'ok', checked_at: new Date().toISOString() });
}

async function mediaStatus(request, env) {
  const admin = adminState(request, env);
  const checks = {
    website: { ready: true, message: 'HQ and the diagnostic endpoint are responding.' },
    access: { ready: Boolean(admin.email), message: admin.email ? `Cloudflare Access is active for ${admin.email}.` : 'Cloudflare Access is not yet protecting HQ. Uploads stay locked until it is enabled.' },
    adminEmail: { ready: !admin.configured || admin.authorised, message: admin.configured ? (admin.authorised ? 'The signed-in email matches ADMIN_EMAIL.' : 'The signed-in email does not match ADMIN_EMAIL.') : 'ADMIN_EMAIL is optional for the pilot; Cloudflare Access is still required.' },
    storage: { ready: Boolean(env.MEDIA_BUCKET), message: env.MEDIA_BUCKET ? 'MEDIA_BUCKET binding was detected.' : 'The binding named MEDIA_BUCKET was not detected in this deployment.' },
    database: { ready: true, message: 'The pilot media index is stored privately in R2; D1 is not required for uploads.' }
  };
  if (env.MEDIA_BUCKET) {
    try {
      await env.MEDIA_BUCKET.list({ limit: 1 });
      checks.storage = { ready: true, message: 'R2 connection is working.' };
    } catch (error) {
      checks.storage = { ready: false, message: `R2 was detected, but its test request failed: ${error.message}` };
    }
  }
  const ready = checks.access.ready && checks.adminEmail.ready && checks.storage.ready;
  const error = !checks.storage.ready
    ? 'The R2 storage connection still needs attention.'
    : !checks.access.ready
      ? 'R2 is connected. The remaining step is protecting HQ with Cloudflare Access.'
      : !checks.adminEmail.ready
        ? 'Cloudflare Access is active, but this email is not authorised.'
        : '';
  return json({ ready, authorised: admin.authorised, checks, error, version: 76 });
}


async function mediaMultipartStart(request, env) {
  const check = requireAdmin(request, env);
  if (check.response) return check.response;
  let body;
  try { body = await request.json(); } catch { return json({ error: 'Upload details could not be read.', code: 'UPLOAD_START_BODY' }, 400); }
  const name = String(body.name || 'upload.bin').slice(0, 220);
  const type = String(body.type || 'application/octet-stream');
  const size = Number(body.size || 0);
  if (!size || size > 500 * 1024 * 1024) return json({ error: 'Uploads must be between 1 byte and 500 MB.', code: 'FILE_TOO_LARGE' }, 413);
  if (!allowedTypes.has(type)) return json({ error: `Unsupported file type (${type || 'unknown'}). Use JPG, PNG, WebP, MP4, WebM, MOV or PDF.`, code: 'UNSUPPORTED_TYPE' }, 415);
  const id = crypto.randomUUID();
  const key = `uploads/${id}.${extension(name, type)}`;
  try {
    const upload = await env.MEDIA_BUCKET.createMultipartUpload(key, {
      httpMetadata: { contentType: type, cacheControl: 'public, max-age=3600' },
      customMetadata: {
        title: String(body.title || name).slice(0, 140),
        placement: String(body.placement || 'library').slice(0, 80),
        published: String(body.published === '1' || body.published === true)
      }
    });
    return json({ ok: true, uploadId: upload.uploadId, key, id }, 201);
  } catch (error) {
    return json({ error: `Could not start the R2 upload: ${error.message}`, code: 'R2_MULTIPART_START_FAILED' }, 502);
  }
}

async function mediaMultipartPart(request, env) {
  const check = requireAdmin(request, env);
  if (check.response) return check.response;
  const uploadId = String(request.headers.get('X-Upload-Id') || '');
  const key = String(request.headers.get('X-Upload-Key') || '');
  const partNumber = Number(request.headers.get('X-Part-Number') || 0);
  if (!uploadId || !key.startsWith('uploads/') || !partNumber) return json({ error: 'Upload part details are missing.', code: 'UPLOAD_PART_DETAILS' }, 400);
  try {
    const bytes = await request.arrayBuffer();
    if (!bytes.byteLength || bytes.byteLength > 12 * 1024 * 1024) return json({ error: 'Upload part must be 12 MB or smaller.', code: 'UPLOAD_PART_SIZE' }, 413);
    const multipart = env.MEDIA_BUCKET.resumeMultipartUpload(key, uploadId);
    const part = await multipart.uploadPart(partNumber, bytes);
    return json({ ok: true, part });
  } catch (error) {
    return json({ error: `Video upload part ${partNumber} failed: ${error.message}`, code: 'R2_MULTIPART_PART_FAILED' }, 502);
  }
}

async function mediaMultipartComplete(request, env) {
  const check = requireAdmin(request, env);
  if (check.response) return check.response;
  let body;
  try { body = await request.json(); } catch { return json({ error: 'Final upload details could not be read.', code: 'UPLOAD_COMPLETE_BODY' }, 400); }
  const uploadId = String(body.uploadId || '');
  const key = String(body.key || '');
  const parts = Array.isArray(body.parts) ? body.parts : [];
  if (!uploadId || !key.startsWith('uploads/') || !parts.length) return json({ error: 'The multipart upload is incomplete.', code: 'UPLOAD_COMPLETE_DETAILS' }, 400);
  try {
    const multipart = env.MEDIA_BUCKET.resumeMultipartUpload(key, uploadId);
    await multipart.complete(parts);
    const items = await readIndex(env);
    const createdAt = new Date().toISOString();
    const type = String(body.type || 'application/octet-stream');
    const name = String(body.name || key.split('/').pop() || 'upload');
    const id = key.split('/').pop().split('.')[0];
    items.unshift({
      id, storage_key:key, original_name:name,
      title:String(body.title || name).trim().slice(0,140),
      description:String(body.description || '').trim().slice(0,500),
      media_type:mediaType(type), mime_type:type, size_bytes:Number(body.size||0),
      placement:String(body.placement || 'library').trim().slice(0,80),
      published:(body.published === '1' || body.published === true) ? 1 : 0,
      uploaded_by:check.state.email, created_at:createdAt
    });
    await writeIndex(env, items.slice(0,1000));
    return json({ ok:true, id, key, url:`/media/${key}`, note:type==='video/quicktime'?'MOV uploaded successfully. MP4 is still recommended for the widest browser playback support.':'' }, 201);
  } catch (error) {
    return json({ error:`Could not finish the R2 upload: ${error.message}`, code:'R2_MULTIPART_COMPLETE_FAILED' }, 502);
  }
}

async function mediaCollection(request, env) {
  const check = requireAdmin(request, env);
  if (check.response) return check.response;

  if (request.method === 'GET') {
    const items = await readIndex(env);
    return json({ items: items.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at))) });
  }
  if (request.method === 'POST') {
    let data;
    try { data = await request.formData(); }
    catch { return json({ error: 'The upload request could not be read. Try again using Wi‑Fi or a smaller file.', code: 'FORM_DATA_ERROR' }, 400); }
    const file = data.get('file');
    if (!(file instanceof File) || !file.size) return json({ error: 'Please choose a file.', code: 'FILE_REQUIRED' }, 400);
    if (file.size > 80 * 1024 * 1024) return json({ error: 'Maximum upload size is 80 MB. Export or compress the video before uploading.', code: 'FILE_TOO_LARGE' }, 413);
    if (!allowedTypes.has(file.type)) return json({ error: `Unsupported file type (${file.type || 'unknown'}). Use JPG, PNG, WebP, MP4, WebM, MOV or PDF.`, code: 'UNSUPPORTED_TYPE' }, 415);

    const id = crypto.randomUUID();
    const key = `uploads/${id}.${extension(file.name, file.type)}`;
    const title = String(data.get('title') || file.name).trim().slice(0, 140);
    const description = String(data.get('description') || '').trim().slice(0, 500);
    const placement = String(data.get('placement') || 'library').trim().slice(0, 80);
    const published = data.get('published') === '1';
    const createdAt = new Date().toISOString();
    try {
      await env.MEDIA_BUCKET.put(key, file.stream(), {
        httpMetadata: { contentType: file.type, cacheControl: 'public, max-age=3600' },
        customMetadata: { title, placement, published: String(published) }
      });
      const items = await readIndex(env);
      items.unshift({
        id, storage_key: key, original_name: file.name, title, description,
        media_type: mediaType(file.type), mime_type: file.type, size_bytes: file.size,
        placement, published: published ? 1 : 0, uploaded_by: check.state.email,
        created_at: createdAt
      });
      await writeIndex(env, items.slice(0, 1000));
    } catch (error) {
      try { await env.MEDIA_BUCKET.delete(key); } catch {}
      return json({ error: `Cloudflare R2 could not save this upload: ${error.message}`, code: 'R2_UPLOAD_FAILED' }, 502);
    }
    return json({ ok: true, id, key, url: `/media/${key}`, placement, published, note: file.type === 'video/quicktime' ? 'MOV uploaded. MP4 is recommended for playback on every browser.' : '' }, 201);
  }
  if (request.method === 'PATCH') {
    let body;
    try { body = await request.json(); } catch { return json({ error: 'Invalid media update request.' }, 400); }
    const items = await readIndex(env);
    const index = items.findIndex(entry => entry.id === body.id);
    if (index < 0) return json({ error: 'Media file not found.' }, 404);
    const item = items[index];
    if (typeof body.title === 'string' && body.title.trim()) item.title = body.title.trim().slice(0, 140);
    if (typeof body.placement === 'string') item.placement = body.placement.trim().slice(0, 80) || 'library';
    if (body.published === true || body.published === false || body.published === 1 || body.published === 0) item.published = (body.published === true || body.published === 1) ? 1 : 0;
    items[index] = item;
    await writeIndex(env, items);
    return json({ ok: true, item });
  }
  if (request.method === 'DELETE') {
    let body;
    try { body = await request.json(); } catch { return json({ error: 'Invalid delete request.' }, 400); }
    const items = await readIndex(env);
    const item = items.find(entry => entry.id === body.id);
    if (!item) return json({ error: 'Media file not found.' }, 404);
    await env.MEDIA_BUCKET.delete(item.storage_key);
    await writeIndex(env, items.filter(entry => entry.id !== body.id));
    return json({ ok: true });
  }
  return json({ error: 'Method not allowed.' }, 405);
}


async function publicMedia(request, env, url) {
  if (request.method !== 'GET') return json({ error: 'Method not allowed.' }, 405);
  if (!env.MEDIA_BUCKET) return json({ items: [] });
  try {
    const placement = String(url.searchParams.get('placement') || '').trim().toLowerCase();
    const items = await readIndex(env);
    const filtered = items.filter(item => {
      if (Number(item.published || 0) !== 1) return false;
      if (!placement) return true;
      const placements = String(item.placement || '').toLowerCase().split(',').map(x => x.trim()).filter(Boolean);
      return placements.includes(placement);
    }).sort((a,b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
    return json({ items: filtered.map(item => ({
      id: item.id,
      title: item.title || 'Boot Scootin’ media',
      description: item.description || '',
      media_type: item.media_type || mediaType(item.mime_type || ''),
      mime_type: item.mime_type || '',
      url: `/media/${item.storage_key}`,
      created_at: item.created_at || ''
    })) });
  } catch (error) {
    return json({ items: [], error: 'Published media could not be loaded.' }, 200);
  }
}

const COMPLIMENTARY_CAMPAIGN_ID='complimentary-2026-12-11';
const COMPLIMENTARY_PROMOTION_ID='promo-complimentary-2026-12-11';
const COMPLIMENTARY_SOURCE_CLASS='class-social-2026-12-11-low-places';
const COMPLIMENTARY_SUBJECT='A little message from me and a thank you ❤️';
function complimentaryCode(){const bytes=crypto.getRandomValues(new Uint8Array(8));return `THANKYOU-${[...bytes].map(value=>value.toString(16).padStart(2,'0')).join('').toUpperCase()}`;}
function complimentaryFirstName(name){return String(name||'').trim().split(/\s+/)[0]||'there';}
export function complimentaryEmailPreview({name='there',codes=[],attendeeNames=[]}){
  const codeLines=codes.map((code,index)=>`<strong style="display:block;font-size:22px;letter-spacing:.08em;margin:6px 0">${attendeeNames[index]?htmlEscape(attendeeNames[index])+': ':''}${htmlEscape(code)}</strong>`).join('');
  const plural=codes.length>1;
  const body=`<p>Hey ${htmlEscape(complimentaryFirstName(name))},</p><p>I just wanted to personally reach out following Friday night's class.</p><p>I'm so sorry for how Friday evening ended. I'm home now and recovering, and I wanted to write to you myself.</p><p>I also want to say a massive thank you for all the lovely messages, kindness and support I've received since Friday. It genuinely means more to me than you probably realise. ❤️</p><p>Anyone who knows me knows how much our Friday nights mean to me, how much I love teaching you all and how much happiness our little Boot Scootin’ community brings me.</p><p>As a little apology and a thank you for your understanding, I'd love to invite you back for a complimentary regular Friday line dancing class during 2027, on me!</p><p>Your personal complimentary admission ${plural?'codes are':'code is'}:</p>${plural?'<p>Each code below entitles one person from your original booking to one complimentary regular line dancing class during 2027. You can use the codes independently.</p>':''}${plural?"<p>As you booked for more than one person on Friday, I've included a complimentary admission for each of you. ❤️</p><p>You can come back together or use your individual codes on different dates throughout 2027. Whatever works best for you!</p><p>I'd love to see you all back on the dance floor.</p><p>The codes in this email cover only the attendees listed with them. Attendees with their own email address may receive a separate message.</p>":''}${codeLines}<p>Choose an eligible regular Friday class and enter ${plural?'your codes':'your code'} at checkout. The offer is valid from 1 January to 31 December 2027 inclusive, subject to class availability. If you cancel at least 24 hours before class, you can use the code again; later cancellations don’t restore it.</p><p><a href="https://bootscootinlinedancing.co.uk/bookings.html" style="display:inline-block;background:#b31320;color:#fff;padding:12px 18px;text-decoration:none;font-weight:bold">BOOK YOUR FREE CLASS</a></p><p>Thank you for being part of something that means so much to me. When I started Boot Scootin’, I never imagined I would build such a wonderful little community, and I wouldn't change it for the world.</p><p>Hopefully, I'll be back on that dance floor with you all very soon!</p><p>Lots of love,<br>Nora x<br>Boot Scootin’ Line Dancing 🤠</p><p>Come for the steps, stay for the good times!</p>`;
  return `<!doctype html><html><body style="margin:0;background:#100707;font-family:Arial,sans-serif"><table role="presentation" width="100%" style="padding:24px"><tr><td align="center"><table role="presentation" width="100%" style="max-width:640px;background:#fff8e9;border:2px solid #d51f2b"><tr><td style="padding:28px;color:#2a1512"><p style="color:#b31320;font-weight:bold;letter-spacing:.12em">BOOT SCOOTIN’ LINE DANCING</p>${body}</td></tr></table></td></tr></table></body></html>`;
}
function complimentaryRecipientEmail(row){return [row.attendee_email,row.customer_email].map(value=>String(value||'').trim().toLowerCase()).find(emailOk)||'';}
async function dispatchComplimentaryCampaign(env,body,actor){
  if(String(env.COMPLIMENTARY_CAMPAIGN_SEND_ENABLED||'')!=='true')return json({error:'Complimentary campaign delivery is disabled.'},409);
  if(body.confirmation!=='APPROVE AND SEND 11 DECEMBER COMPLIMENTARY CAMPAIGN')return json({error:'Explicit campaign approval required.'},400);
  const db=env.BOOKINGS_DB, campaign=await db.prepare('SELECT * FROM complimentary_admission_campaigns WHERE id=?').bind(COMPLIMENTARY_CAMPAIGN_ID).first();
  if(!campaign||!['PREVIEW_ONLY','SENDING','APPROVED'].includes(campaign.email_status))return json({error:'Campaign is unavailable for sending.'},409);
  const items=(await db.prepare(`SELECT e.id,e.recipient_name,e.recipient_email,pc.code,b.customer_name purchaser_name,b.customer_email purchaser_email
    FROM complimentary_admission_entitlements e JOIN promotion_codes pc ON pc.id=e.promotion_code_id
    LEFT JOIN bookings b ON b.id=e.source_booking_id WHERE e.campaign_id=? AND e.status IN ('ISSUED','EMAILED')
    ORDER BY e.recipient_email,e.created_at,e.id`).bind(COMPLIMENTARY_CAMPAIGN_ID).all()).results||[];
  const groups=new Map();
  for(const item of items){
    const group=groups.get(item.recipient_email)||{name:item.purchaser_email?.trim().toLowerCase()===item.recipient_email?item.purchaser_name:item.recipient_name,codes:[],attendeeNames:[],ids:[]};
    group.codes.push(item.code);group.attendeeNames.push(item.recipient_name);group.ids.push(item.id);groups.set(item.recipient_email,group);
  }
  if(!items.length||Number(body.entitlement_count)!==items.length||Number(body.recipient_count)!==groups.size)return json({error:'The current recipient totals must be reviewed before approval.'},409);
  if(campaign.email_status==='PREVIEW_ONLY'){
    await db.batch([
      ...[...groups].map(([email,group])=>db.prepare(`INSERT OR IGNORE INTO complimentary_email_outbox(campaign_id,recipient_email,recipient_name,entitlement_ids_json,subject,html) VALUES(?,?,?,?,?,?)`).bind(campaign.id,email,group.name,JSON.stringify(group.ids),campaign.email_subject,complimentaryEmailPreview(group))),
      db.prepare("UPDATE complimentary_admission_campaigns SET email_status='SENDING' WHERE id=? AND email_status='PREVIEW_ONLY'").bind(campaign.id),
      db.prepare(`INSERT INTO complimentary_admission_audit(id,campaign_id,action,actor,reason) SELECT ?,?,'EMAIL_APPROVED',?,'Administrator approved reviewed recipient totals.' WHERE changes()=1`).bind(crypto.randomUUID(),campaign.id,actor)
    ]);
  }
  const jobs=(await db.prepare(`SELECT * FROM complimentary_email_outbox WHERE campaign_id=? AND state='READY' ORDER BY recipient_email LIMIT 20`).bind(campaign.id).all()).results||[];
  for(const job of jobs){
    const claimed=await db.prepare(`UPDATE complimentary_email_outbox SET state='SENDING',attempted_at=CURRENT_TIMESTAMP WHERE campaign_id=? AND recipient_email=? AND state='READY'`).bind(campaign.id,job.recipient_email).run();
    if(!Number(claimed.meta?.changes))continue;
    try{
      const ids=JSON.parse(job.entitlement_ids_json);
      const valid=(await db.prepare(`SELECT COUNT(*) n FROM complimentary_admission_entitlements WHERE campaign_id=? AND recipient_email=? AND status='ISSUED' AND id IN (${ids.map(()=>'?').join(',')})`).bind(campaign.id,job.recipient_email,...ids).first()).n;
      if(Number(valid)!==ids.length)throw new Error('Entitlements changed after approval.');
      const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(job.recipient_email))),b=>b.toString(16).padStart(2,'0')).join('');
      const sent=await sendTransactionalEmail(env,job.recipient_email,job.subject,job.html,'Your personal Boot Scootin’ complimentary admission details are included in this email.','general',{idempotencyKey:`complimentary:${campaign.id}:${digest}`});
      if(!sent.id)throw new Error('Provider acceptance unavailable.');
      await db.batch([
        db.prepare(`UPDATE complimentary_email_outbox SET state='ACCEPTED',provider_id=?,accepted_at=CURRENT_TIMESTAMP WHERE campaign_id=? AND recipient_email=? AND state='SENDING'`).bind(sent.id,campaign.id,job.recipient_email),
        ...ids.map(id=>db.prepare("UPDATE complimentary_admission_entitlements SET status='EMAILED',emailed_at=CURRENT_TIMESTAMP WHERE id=? AND status='ISSUED'").bind(id))
      ]);
    }catch{
      // A lost response is ambiguous. Never automatically resend it.
      await db.prepare(`UPDATE complimentary_email_outbox SET state='REVIEW' WHERE campaign_id=? AND recipient_email=? AND state='SENDING'`).bind(campaign.id,job.recipient_email).run();
    }
  }
  const counts=(await db.prepare('SELECT state,COUNT(*) count FROM complimentary_email_outbox WHERE campaign_id=? GROUP BY state').bind(campaign.id).all()).results||[];
  if(counts.length===1&&counts[0].state==='ACCEPTED')await db.prepare("UPDATE complimentary_admission_campaigns SET email_status='SENT' WHERE id=? AND email_status='SENDING'").bind(campaign.id).run();
  return json({ok:true,delivery_counts:counts});
}
async function adminComplimentaryCampaign(request,env){
  const check=requireAccessAdmin(request,env);if(check.response)return check.response;
  const actor=check.state.email||'hq';
  const sourceRows=await env.BOOKINGS_DB.prepare(`SELECT a.id attendee_id,a.booking_id,a.snapshot_name attendee_name,a.snapshot_email attendee_email,b.reference,b.customer_name,b.customer_email,b.quantity,b.payment_provider,b.amount_pence
    FROM booking_attendees a JOIN bookings b ON b.id=a.booking_id
    WHERE b.class_id=? AND b.status='PAID' AND COALESCE(b.refund_status,'')<>'REFUNDED' AND COALESCE(a.attendance_status,'EXPECTED')<>'CANCELLED'
    ORDER BY b.created_at,a.place_number,a.id`).bind(COMPLIMENTARY_SOURCE_CLASS).all();
  const source=sourceRows.results||[];
  const eligible=source.filter(row=>emailOk(complimentaryRecipientEmail(row)));
  const missing=source.filter(row=>!emailOk(complimentaryRecipientEmail(row)));
  const purchased=(await env.BOOKINGS_DB.prepare(`SELECT id,reference,quantity FROM bookings WHERE class_id=? AND status='PAID' AND COALESCE(refund_status,'')<>'REFUNDED' ORDER BY reference`).bind(COMPLIMENTARY_SOURCE_CLASS).all()).results||[];
  const reconciliation=purchased.map(booking=>{
    const attendees=source.filter(row=>row.booking_id===booking.id);
    const allocations=attendees.filter(row=>complimentaryRecipientEmail(row)).map(row=>({attendee:row.attendee_name||'(unnamed place)',recipient:complimentaryRecipientEmail(row),uses_purchaser_fallback:!emailOk(String(row.attendee_email||'').trim().toLowerCase())}));
    return {reference:booking.reference,original_quantity:Number(booking.quantity),eligible_attendees:attendees.length,allocated_admissions:allocations.length,allocations,requires_review:attendees.length!==Number(booking.quantity)||allocations.length!==attendees.length};
  });
  if(request.method==='POST'){
    if(!request.headers.get('Origin')||!sameOriginWrite(request))return json({error:'This HQ request could not be verified.'},403);
    const body=await request.json().catch(()=>null);
    if(body?.action==='DISPATCH')return dispatchComplimentaryCampaign(env,body,actor);
    if(body?.action==='REVOKE'){
      const entitlementId=clean(body.entitlement_id,120),reason=clean(body.reason,500);if(!entitlementId||!reason)return json({error:'Choose an entitlement and enter an audit reason.'},400);
      const results=await env.BOOKINGS_DB.batch([env.BOOKINGS_DB.prepare(`UPDATE complimentary_admission_entitlements SET status='REVOKED' WHERE id=? AND campaign_id=? AND status IN ('ISSUED','EMAILED') AND EXISTS(SELECT 1 FROM promotion_codes pc WHERE pc.id=promotion_code_id AND pc.active=1) AND NOT EXISTS(SELECT 1 FROM complimentary_admission_campaigns c WHERE c.id=campaign_id AND c.email_status='SENDING')`).bind(entitlementId,COMPLIMENTARY_CAMPAIGN_ID),env.BOOKINGS_DB.prepare(`INSERT INTO complimentary_admission_audit(id,campaign_id,entitlement_id,action,actor,reason) SELECT ?,?,?,'REVOKED',?,? WHERE changes()=1`).bind(crypto.randomUUID(),COMPLIMENTARY_CAMPAIGN_ID,entitlementId,actor,reason),env.BOOKINGS_DB.prepare(`UPDATE promotion_codes SET active=0 WHERE id=(SELECT promotion_code_id FROM complimentary_admission_entitlements WHERE id=? AND campaign_id=? AND status='REVOKED') AND active=1`).bind(entitlementId,COMPLIMENTARY_CAMPAIGN_ID)]);
      return Number(results?.[0]?.meta?.changes||0)?json({ok:true,status:'REVOKED'}):json({error:'That entitlement is already used, revoked or unavailable.'},409);
    }
    if(body?.action!=='PREPARE'||body?.confirmation!=='PREPARE 11 DECEMBER COMPLIMENTARY CAMPAIGN — DO NOT SEND')return json({error:'The preview-only preparation confirmation is invalid.'},400);
    if(reconciliation.some(row=>row.requires_review))return json({error:'Resolve register quantity or recipient exceptions before preparing any admissions.'},409);
    const existing=await env.BOOKINGS_DB.prepare(`SELECT id FROM complimentary_admission_campaigns WHERE id=?`).bind(COMPLIMENTARY_CAMPAIGN_ID).first();
    if(existing)return json({ok:true,idempotent:true,campaign_id:COMPLIMENTARY_CAMPAIGN_ID,email_status:'PREVIEW_ONLY'});
    const statements=[
      env.BOOKINGS_DB.prepare(`INSERT INTO promotions(id,name,code_prefix,discount_type,discount_value,starts_at,ends_at,max_uses,uses_per_customer,personal_only,active) VALUES(?,?,?,'FIXED',0,?,?,?,1,1,1)`).bind(COMPLIMENTARY_PROMOTION_ID,'Complimentary Class Admission','THANKYOU','2027-01-01T00:00:00Z','2027-12-31T23:59:59Z',eligible.length),
      env.BOOKINGS_DB.prepare(`INSERT INTO complimentary_admission_campaigns(id,promotion_id,name,source_class_id,valid_from,valid_until,email_subject,email_status,created_by) VALUES(?,?,?,?,?,?,?,'PREVIEW_ONLY',?)`).bind(COMPLIMENTARY_CAMPAIGN_ID,COMPLIMENTARY_PROMOTION_ID,'11 December 2026 — Complimentary Class Admission',COMPLIMENTARY_SOURCE_CLASS,'2027-01-01','2027-12-31',COMPLIMENTARY_SUBJECT,actor)
    ];
    for(const row of eligible){
      const entitlementId=crypto.randomUUID(),codeId=crypto.randomUUID(),code=complimentaryCode(),recipientEmail=complimentaryRecipientEmail(row),recipientName=clean(row.attendee_name||row.customer_name,120)||'Boot Scootin’ dancer';
      statements.push(
        env.BOOKINGS_DB.prepare(`INSERT INTO promotion_codes(id,promotion_id,code,customer_email,issued_reason,expires_at,max_uses,active) VALUES(?,?,?,?,?,'2027-12-31T23:59:59Z',1,1)`).bind(codeId,COMPLIMENTARY_PROMOTION_ID,code,recipientEmail,'COMPLIMENTARY_CLASS'),
        env.BOOKINGS_DB.prepare(`INSERT INTO complimentary_admission_entitlements(id,campaign_id,promotion_code_id,source_booking_id,source_attendee_id,recipient_name,recipient_email) VALUES(?,?,?,?,?,?,?)`).bind(entitlementId,COMPLIMENTARY_CAMPAIGN_ID,codeId,row.booking_id,row.attendee_id,recipientName,recipientEmail),
        env.BOOKINGS_DB.prepare(`INSERT INTO complimentary_admission_audit(id,campaign_id,entitlement_id,action,actor,reason,metadata_json) VALUES(?,?,?,'ISSUED',?,'Eligible paid attendee from the 11 December 2026 class register.',?)`).bind(crypto.randomUUID(),COMPLIMENTARY_CAMPAIGN_ID,entitlementId,actor,JSON.stringify({source_booking_reference:row.reference,email_status:'PREVIEW_ONLY'}))
      );
    }
    await env.BOOKINGS_DB.batch(statements);
  }else if(request.method!=='GET')return json({error:'Method not allowed.'},405);
  const campaign=await env.BOOKINGS_DB.prepare(`SELECT * FROM complimentary_admission_campaigns WHERE id=?`).bind(COMPLIMENTARY_CAMPAIGN_ID).first();
    const entitlements=campaign?(await env.BOOKINGS_DB.prepare(`SELECT e.id,e.recipient_name,e.recipient_email,e.status,e.created_at,e.emailed_at,pc.expires_at,rb.paid_at redemption_date,e.redemption_booking_id,pc.code,b.customer_name purchaser_name,b.customer_email purchaser_email,b.reference source_booking_reference,rb.reference redemption_booking_reference FROM complimentary_admission_entitlements e JOIN promotion_codes pc ON pc.id=e.promotion_code_id LEFT JOIN bookings b ON b.id=e.source_booking_id LEFT JOIN bookings rb ON rb.id=e.redemption_booking_id WHERE e.campaign_id=? ORDER BY e.recipient_email,e.created_at`).bind(COMPLIMENTARY_CAMPAIGN_ID).all()).results||[]:[];
  const delivery=campaign?(await env.BOOKINGS_DB.prepare(`SELECT recipient_email,state,attempted_at,accepted_at FROM complimentary_email_outbox WHERE campaign_id=? ORDER BY recipient_email`).bind(campaign.id).all()).results||[]:[];
  const byEmail=new Map();for(const item of entitlements.filter(item=>['ISSUED','EMAILED'].includes(item.status))){const group=byEmail.get(item.recipient_email)||{name:(String(item.purchaser_email||'').trim().toLowerCase()===item.recipient_email?item.purchaser_name:null)||item.recipient_name,email:item.recipient_email,codes:[],attendeeNames:[]};group.codes.push(item.code);group.attendeeNames.push(item.recipient_name);byEmail.set(item.recipient_email,group);}
  const uniqueSourceEmails=new Set(eligible.map(row=>complimentaryRecipientEmail(row)));
  const ticketPrice=await env.BOOKINGS_DB.prepare(`SELECT price_pence FROM class_ticket_products WHERE class_id=? AND product_code='CLASS_SOCIAL' LIMIT 1`).bind(COMPLIMENTARY_SOURCE_CLASS).first();
  return json({ok:true,campaign:campaign||{id:COMPLIMENTARY_CAMPAIGN_ID,name:'11 December 2026 — Complimentary Class Admission',email_status:'NOT_PREPARED'},summary:{registered_attendees:source.length,eligible_admissions:eligible.length,unique_recipient_emails:uniqueSourceEmails.size,group_bookings:[...new Set(source.filter(row=>Number(row.quantity)>1).map(row=>row.reference))],attendees_without_individual_email:source.filter(row=>!emailOk(String(row.attendee_email||'').trim().toLowerCase())).length,complimentary_source_attendees:source.filter(row=>row.payment_provider==='COMPLIMENTARY').length,missing_customer_details:missing.length,exclusions:source.length-eligible.length,potential_value_pence:eligible.length*Number(ticketPrice?.price_pence||0)},reconciliation,entitlements,recipients:[...byEmail.values()].map(group=>({...group,preview_html:complimentaryEmailPreview(group)})),individual_preview_html:complimentaryEmailPreview({name:'Dancer',codes:['THANKYOU-PRIVATE-PREVIEW']}),group_preview_html:complimentaryEmailPreview({name:'Group booker',codes:['THANKYOU-PRIVATE-ONE','THANKYOU-PRIVATE-TWO'],attendeeNames:['Alex Example','Sam Example']}),subject:COMPLIMENTARY_SUBJECT,delivery,send_enabled:String(env.COMPLIMENTARY_CAMPAIGN_SEND_ENABLED||'')==='true'});
}


async function adminAdmissionRewards(request,env){
  const check=requireAccessAdmin(request,env);if(check.response)return check.response;
  const actor=check.state.email||'hq';
  if(request.method==='GET'){
    const [programs,rewards,classes,members]=await Promise.all([
      env.BOOKINGS_DB.prepare(`SELECT * FROM admission_reward_programs ORDER BY active DESC,name`).all(),
      env.BOOKINGS_DB.prepare(`SELECT r.*,p.code program_code,p.name program_name,c.name customer_name,c.email customer_email,h.minimum_sessions,h.guaranteed_through,
        COALESCE((SELECT SUM(l.amount) FROM admission_reward_ledger l WHERE l.reward_id=r.id),0) remaining_admissions
        FROM customer_admission_rewards r JOIN admission_reward_programs p ON p.id=r.program_id JOIN customers c ON c.id=r.customer_id LEFT JOIN admission_reward_guarantee_horizon h ON h.reward_id=r.id
        ORDER BY r.assigned_at DESC LIMIT 500`).all(),
      env.BOOKINGS_DB.prepare(`SELECT c.id,c.title,c.venue,c.starts_at,c.status,p.id program_id,p.name program_name,COALESCE(e.eligible,0) eligible
        FROM classes c CROSS JOIN admission_reward_programs p LEFT JOIN admission_reward_class_eligibility e ON e.class_id=c.id AND e.program_id=p.id
        WHERE p.active=1 ORDER BY c.starts_at DESC LIMIT 600`).all(),
      env.BOOKINGS_DB.prepare(`SELECT c.id customer_id,c.name,c.email,m.id member_id FROM customers c JOIN member_accounts m ON m.customer_id=c.id WHERE m.access_state='ACTIVE' AND m.verified_at IS NOT NULL ORDER BY c.name LIMIT 1000`).all()
    ]);
    const today=londonCalendarDate();
    return json({programs:programs.results||[],rewards:(rewards.results||[]).map(r=>({...r,remaining_admissions:Number(r.remaining_admissions||0),derived_status:admissionRewardDerivedStatus(r,r.remaining_admissions,today)})),classes:classes.results||[],members:members.results||[]});
  }
  if(request.method!=='POST')return json({error:'Method not allowed.'},405);
  if(!sameOriginWrite(request))return json({error:'This HQ request could not be verified.'},403);
  const body=await request.json().catch(()=>null);if(!body)return json({error:'Reward request could not be read.'},400);
  const action=clean(body.action,40),operationId=classCreditOperationId(body.operation_id);
  if(!operationId||!clean(body.reason,300))return json({error:'A stable operation reference and audit reason are required.'},400);
  const reason=clean(body.reason,300),auditKey=`admission-admin:${operationId}`;
  const duplicate=await env.BOOKINGS_DB.prepare(`SELECT id FROM admission_reward_audit WHERE idempotency_key=?`).bind(auditKey).first();
  if(duplicate)return json({ok:true,idempotent:true});
  if(action==='CREATE_PROGRAM'){
    const code=clean(body.code,50).toUpperCase().replace(/[^A-Z0-9_]/g,'_'),name=clean(body.name,100),allocation=Math.max(1,Math.min(100,Number(body.default_admissions)||1));
    if(!code||!name)return json({error:'Programme name and code are required.'},400);
    const id=crypto.randomUUID();
    await env.BOOKINGS_DB.batch([
      env.BOOKINGS_DB.prepare(`INSERT INTO admission_reward_programs(id,code,name,description,default_admissions,active,notification_enabled) VALUES(?,?,?,?,?,1,0)`).bind(id,code,name,clean(body.description,500)||null,allocation),
      env.BOOKINGS_DB.prepare(`INSERT INTO admission_reward_audit(id,program_id,action,reason,actor,metadata_json,idempotency_key) VALUES(?,?,'PROGRAM_CREATED',?,?,?,?)`).bind(crypto.randomUUID(),id,reason,actor,JSON.stringify({code,name,default_admissions:allocation}),auditKey)
    ]);
    return json({ok:true,id},201);
  }
  if(action==='ASSIGN_REWARD'){
    const customerId=clean(body.customer_id,120),programId=clean(body.program_id,120),allocation=Math.max(1,Math.min(100,Number(body.admissions)||0));
    const activeFrom=clean(body.active_from,10),expiresOn=clean(body.expires_on,10);
    if(!customerId||!programId||!allocation||!/^\d{4}-\d{2}-\d{2}$/.test(activeFrom)||!/^\d{4}-\d{2}-\d{2}$/.test(expiresOn)||expiresOn<activeFrom)return json({error:'Choose a verified member, valid programme, allocation and date range.'},400);
    const identity=await env.BOOKINGS_DB.prepare(`SELECT c.id customer_id,m.id member_id FROM customers c JOIN member_accounts m ON m.customer_id=c.id AND m.access_state='ACTIVE' AND m.verified_at IS NOT NULL WHERE c.id=?`).bind(customerId).first();
    if(!identity)return json({error:'Rewards can only be assigned to a verified active Member Zone identity.'},409);
    const rewardId=crypto.randomUUID(),ledgerId=crypto.randomUUID();
    await env.BOOKINGS_DB.batch([
      env.BOOKINGS_DB.prepare(`INSERT INTO customer_admission_rewards(id,program_id,customer_id,member_id,original_allocation,active_from,original_expires_on,expires_on,source_type,source_reference,notes,assigned_by)
        SELECT ?,p.id,?,?,?,?,?,?,?, ?,?,? FROM admission_reward_programs p WHERE p.id=? AND p.active=1`).bind(rewardId,customerId,identity.member_id,allocation,activeFrom,expiresOn,expiresOn,['ADMIN','COMPETITION','GOODWILL','OTHER'].includes(body.source_type)?body.source_type:'ADMIN',clean(body.source_reference,160)||null,clean(body.notes,500)||null,actor,programId),
      env.BOOKINGS_DB.prepare(`INSERT INTO admission_reward_ledger(id,reward_id,amount,event_type,reason,actor_type,actor_id,idempotency_key)
        SELECT ?,id,?,'ALLOCATION',?,'ADMIN',?,? FROM customer_admission_rewards WHERE id=?`).bind(ledgerId,allocation,reason,actor,`allocation:${operationId}`,rewardId),
      env.BOOKINGS_DB.prepare(`INSERT INTO admission_reward_notifications(id,reward_id,notification_type,status,idempotency_key)
        SELECT ?,id,'REWARD_ASSIGNED','DISABLED',? FROM customer_admission_rewards WHERE id=?`).bind(crypto.randomUUID(),`reward-assigned:${rewardId}`,rewardId),
      env.BOOKINGS_DB.prepare(`INSERT INTO admission_reward_audit(id,reward_id,program_id,action,reason,actor,metadata_json,idempotency_key)
        SELECT ?,r.id,r.program_id,'ASSIGNED',?,?,json_object('admissions',?,'active_from',?,'expires_on',?),? FROM customer_admission_rewards r WHERE r.id=?`).bind(crypto.randomUUID(),reason,actor,allocation,activeFrom,expiresOn,auditKey,rewardId)
    ]);
    const created=await env.BOOKINGS_DB.prepare(`SELECT id FROM customer_admission_rewards WHERE id=?`).bind(rewardId).first();
    return created?json({ok:true,id:rewardId,notification_status:'DISABLED'},201):json({error:'The programme is no longer active.'},409);
  }
  if(action==='SET_CLASS_ELIGIBILITY'){
    const programId=clean(body.program_id,120),classId=clean(body.class_id,120),eligible=body.eligible===true?1:0;
    await env.BOOKINGS_DB.batch([
      env.BOOKINGS_DB.prepare(`INSERT INTO admission_reward_class_eligibility(program_id,class_id,eligible,reason,updated_by,updated_at) VALUES(?,?,?,?,?,CURRENT_TIMESTAMP)
        ON CONFLICT(program_id,class_id) DO UPDATE SET eligible=excluded.eligible,reason=excluded.reason,updated_by=excluded.updated_by,updated_at=CURRENT_TIMESTAMP`).bind(programId,classId,eligible,reason,actor),
      env.BOOKINGS_DB.prepare(`INSERT INTO admission_reward_audit(id,program_id,action,reason,actor,metadata_json,idempotency_key) VALUES(?,?,'CLASS_ELIGIBILITY_CHANGED',?,?,json_object('class_id',?,'eligible',?),?)`).bind(crypto.randomUUID(),programId,reason,actor,classId,eligible,auditKey)
    ]);
    return json({ok:true});
  }
  const rewardId=clean(body.reward_id,120);
  if(action==='SET_SESSION_GUARANTEE'){
    const minimum=Number(body.minimum_sessions);
    if(!Number.isInteger(minimum)||minimum<1||minimum>100)return json({error:'Enter a minimum of 1–100 approved Friday sessions.'},400);
    const reward=await env.BOOKINGS_DB.prepare("SELECT id,program_id FROM customer_admission_rewards WHERE id=? AND status='ACTIVE'").bind(rewardId).first();
    if(!reward)return json({error:'Active award not found.'},404);
    await env.BOOKINGS_DB.batch([
      env.BOOKINGS_DB.prepare(`INSERT INTO admission_reward_audit(id,reward_id,program_id,action,reason,actor,metadata_json,idempotency_key) VALUES(?,?,?,'SESSION_GUARANTEE_SET',?,?,json_object('minimum_sessions',?),?)`).bind(crypto.randomUUID(),reward.id,reward.program_id,reason,actor,minimum,auditKey),
      env.BOOKINGS_DB.prepare(`INSERT INTO admission_reward_session_guarantees(reward_id,minimum_sessions) VALUES(?,?) ON CONFLICT(reward_id) DO UPDATE SET minimum_sessions=excluded.minimum_sessions,updated_at=CURRENT_TIMESTAMP`).bind(reward.id,minimum)
    ]);
    await refreshAdmissionRewardGuarantees(env,actor);
    return json({ok:true});
  }
  if(action==='EXTEND_EXPIRY'){
    const expiresOn=clean(body.expires_on,10);
    const results=await env.BOOKINGS_DB.batch([
      env.BOOKINGS_DB.prepare(`UPDATE customer_admission_rewards SET expires_on=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND date(?)>=date(expires_on) AND date(?)>=date(active_from)`).bind(expiresOn,rewardId,expiresOn,expiresOn),
      env.BOOKINGS_DB.prepare(`INSERT OR IGNORE INTO admission_reward_audit(id,reward_id,program_id,action,reason,actor,metadata_json,idempotency_key)
        SELECT ?,r.id,r.program_id,'EXPIRY_EXTENDED',?,?,json_object('expires_on',?),? FROM customer_admission_rewards r WHERE r.id=? AND r.expires_on=?`).bind(crypto.randomUUID(),reason,actor,expiresOn,auditKey,rewardId,expiresOn)
    ]);
    return Number(results?.[0]?.meta?.changes||0)?json({ok:true}):json({error:'Expiry can only be extended to a valid later date.'},409);
  }
  if(action==='ADJUST_ADMISSIONS'){
    const amount=Number(body.amount);
    if(!Number.isInteger(amount)||!amount||Math.abs(amount)>100)return json({error:'Enter a non-zero whole admission adjustment.'},400);
    const ledgerId=crypto.randomUUID();
    const results=await env.BOOKINGS_DB.batch([
      env.BOOKINGS_DB.prepare(`INSERT INTO admission_reward_ledger(id,reward_id,amount,event_type,reason,actor_type,actor_id,idempotency_key)
        SELECT ?,r.id,?,'ADMIN_ADJUSTMENT',?,'ADMIN',?,? FROM customer_admission_rewards r
        WHERE r.id=? AND r.status='ACTIVE' AND COALESCE((SELECT SUM(l.amount) FROM admission_reward_ledger l WHERE l.reward_id=r.id),0)+?>=0`).bind(ledgerId,amount,reason,actor,`adjustment:${operationId}`,rewardId,amount),
      env.BOOKINGS_DB.prepare(`INSERT OR IGNORE INTO admission_reward_audit(id,reward_id,program_id,action,reason,actor,metadata_json,idempotency_key)
        SELECT ?,r.id,r.program_id,'ADMISSIONS_ADJUSTED',?,?,json_object('amount',?),? FROM customer_admission_rewards r JOIN admission_reward_ledger l ON l.reward_id=r.id AND l.id=?`).bind(crypto.randomUUID(),reason,actor,amount,auditKey,ledgerId)
    ]);
    return Number(results?.[0]?.meta?.changes||0)?json({ok:true}):json({error:'Adjustment would make the reward balance negative or the reward is inactive.'},409);
  }
  if(action==='REVOKE'){
    const results=await env.BOOKINGS_DB.batch([
      env.BOOKINGS_DB.prepare(`UPDATE customer_admission_rewards SET status='REVOKED',updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='ACTIVE'`).bind(rewardId),
      env.BOOKINGS_DB.prepare(`INSERT OR IGNORE INTO admission_reward_audit(id,reward_id,program_id,action,reason,actor,metadata_json,idempotency_key)
        SELECT ?,r.id,r.program_id,'REVOKED',?,?,json_object('remaining_admissions',COALESCE((SELECT SUM(l.amount) FROM admission_reward_ledger l WHERE l.reward_id=r.id),0)),? FROM customer_admission_rewards r WHERE r.id=? AND r.status='REVOKED'`).bind(crypto.randomUUID(),reason,actor,auditKey,rewardId)
    ]);
    return Number(results?.[0]?.meta?.changes||0)?json({ok:true}):json({error:'Reward is already inactive or could not be found.'},409);
  }
  return json({error:'Unsupported admission reward action.'},400);
}

async function adminPromotions(request,env){
  const check=requireAdmin(request,env); if(check.response)return check.response;
  if(request.method==='GET'){
    try{
      // A list request must be strictly read-only. Previously the full schema
      // bootstrap ran outside this error boundary before every GET, so any DDL
      // compatibility failure became an unhandled Worker exception. Derived
      // aggregates also keep all D1 aliases within an explicit query scope.
      const result=await env.BOOKINGS_DB.prepare(`
        SELECT p.*,
          COALESCE(code_totals.issued,0) issued,
          COALESCE(redemption_totals.redeemed,0) redeemed,
          COALESCE(redemption_totals.discounted_pence,0) discounted_pence
        FROM promotions p
        LEFT JOIN (
          SELECT promotion_id,COUNT(*) issued FROM promotion_codes GROUP BY promotion_id
        ) code_totals ON code_totals.promotion_id=p.id
        LEFT JOIN (
          SELECT pc.promotion_id,COUNT(pr.id) redeemed,COALESCE(SUM(pr.discount_pence),0) discounted_pence
          FROM promotion_codes pc LEFT JOIN promotion_redemptions pr ON pr.promotion_code_id=pc.id
          GROUP BY pc.promotion_id
        ) redemption_totals ON redemption_totals.promotion_id=p.id
        ORDER BY p.created_at DESC
      `).all();
      return json({promotions:result.results||[]});
    }catch(error){
      console.error('admin promotions GET failed',error);
      return json({error:'Promotions could not be loaded from D1. Run System Health and retry.',detail:String(error?.message||error)},500);
    }
  }
  try{await ensureBookingSchema(env);}catch(error){
    console.error('admin promotions schema check failed',error);
    return json({error:'Promotions are not ready in D1. Run System Health and review the database schema.',detail:String(error?.message||error)},503);
  }
  const body=await request.json().catch(()=>null); if(!body)return json({error:'Promotion request could not be read.'},400);
  if(body.action==='CREATE'){
    const id=crypto.randomUUID(), code=normalisePromoCode(body.code), type=clean(body.discount_type,12);
    if(!clean(body.name,100)||!code||!['PERCENT','FIXED','FREE'].includes(type))return json({error:'Add a name, code and valid discount type.'},400);
    const value=type==='PERCENT'?Math.min(100,Math.max(1,Number(body.discount_value)||0)):type==='FIXED'?Math.max(1,Math.round(Number(body.discount_value)||0)):100;
    await env.BOOKINGS_DB.prepare(`INSERT INTO promotions(id,name,code_prefix,discount_type,discount_value,starts_at,ends_at,max_uses,uses_per_customer,active) VALUES(?,?,?,?,?,?,?,?,?,1)`).bind(id,clean(body.name,100),code,type,value,clean(body.starts_at,30)||null,clean(body.ends_at,30)||null,body.max_uses?Number(body.max_uses):null,Math.max(1,Number(body.uses_per_customer)||1)).run();
    await env.BOOKINGS_DB.prepare(`INSERT INTO promotion_codes(id,promotion_id,code,max_uses,active) VALUES(?,?,?,?,1)`).bind(crypto.randomUUID(),id,code,body.max_uses?Number(body.max_uses):999999).run();
    return json({ok:true,id,code});
  }
  if(body.action==='TOGGLE'){await env.BOOKINGS_DB.prepare(`UPDATE promotions SET active=CASE active WHEN 1 THEN 0 ELSE 1 END WHERE id=?`).bind(clean(body.id,80)).run();return json({ok:true});}
  return json({error:'Unsupported promotion action.'},400);
}

async function serveMedia(request, env, pathname) {
  if (!env.MEDIA_BUCKET) return new Response('Media storage is not configured.', { status: 503 });
  const key = decodeURIComponent(pathname.slice('/media/'.length));
  if (!key || key.startsWith('__system/') || key.startsWith('private/')) return new Response('Not found', { status: 404 });
  const object = await env.MEDIA_BUCKET.get(key);
  if (!object) return new Response('Not found', { status: 404 });
  const headers = new Headers();
  object.writeHttpMetadata(headers);
  headers.set('etag', object.httpEtag);
  headers.set('cache-control', 'public, max-age=3600');
  headers.set('x-content-type-options', 'nosniff');
  return new Response(object.body, { headers });
}

export {sundaySessionSelection,sundaySessionProducts,announcementIsVisible,londonCalendarDate,CHRISTMAS_HOEDOWN,christmasHoedownProduct};
export default {
  async scheduled(event, env, ctx) { ctx.waitUntil(Promise.all([processDueCampaigns(env),processAutomaticBookingNotifications(env),Promise.resolve({delegated:true,enabled:reconciliationEnabled(env)}),processSpecialEventConfirmations(env,(to,subject,html,text,options)=>sendTransactionalEmail(env,to,subject,html,text,'events',options)),expireEventWaitlistOffers(env),expireRegularClassWaitlist(env),refreshAdmissionRewardGuarantees(env).catch(()=>{})])); },
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const incomingPath = url.pathname;
    const path = incomingPath.startsWith('/ranch/api/admin/')
      ? incomingPath.slice('/ranch'.length)
      : incomingPath;
    try {
      if (path === '/api/admin/health' && request.method === 'GET') return health(request, env);
      if (path === '/api/classes' && request.method === 'GET') return publicClasses(env,url.searchParams.get('calendar')==='1',request);
      if (path === '/api/special-events' && request.method === 'GET') {
        if (url.searchParams.has('reference') || url.searchParams.has('token')) await reconcileSpecialEventReturn(env, url);
        return publicSpecialEvents(request,env,url);
      }
      if (path === '/api/special-event-artwork' && request.method === 'GET') return specialEventArtwork(request,env,url);
      if (path === '/api/special-event-media' && request.method === 'GET') return specialEventMedia(request,env,url);
      if (path === '/api/special-event-reservations' && request.method === 'POST') {
        if (!specialEventSumUpConfigured(env)) return json({error:'Special Event payment setup is not complete. No booking or payment has been created.'},503);
        return createSpecialEventReservation(request,env,{sumUpFetch:specialEventSumUpFetch,resolveCustomerIdentity});
      }
      if (path === '/api/event-waiting-list' && ['GET','POST','DELETE'].includes(request.method)) {
        return publicEventWaitlist(request,env,(to,subject,html,text,options)=>sendTransactionalEmail(env,to,subject,html,text,'events',options),brandedEmailHtml);
      }
      if (path === '/api/event-waiting-list-offer' && ['GET','POST'].includes(request.method)) {
        return publicEventWaitlistOffer(request,env,{reserve:(reservedRequest,context,reservationOptions)=>createSpecialEventReservation(reservedRequest,context,{sumUpFetch:specialEventSumUpFetch,resolveCustomerIdentity},reservationOptions)});
      }
      if (path === '/api/event-announcements' && request.method === 'GET') return publicEventAnnouncements(env);
      if (path === '/api/class-pass-products' && request.method === 'GET') return publicClassPassProducts(env);
      if (path === '/api/anniversary' && request.method === 'GET') {
        const inventory=await anniversaryInventory(env);return inventory?json(inventory):json({error:'Anniversary tickets are not configured.'},404);
      }
      if (path === '/api/reviews' && request.method === 'GET') return publicReviews(request, env);
      if (path === '/api/reviews' && request.method === 'POST') return submitAnonymousReview(request, env);
      if (path === '/api/class-reservations' && request.method === 'POST') return createClassReservation(request, env);
      if (path === '/api/regular-class-invitation' && ['GET','POST'].includes(request.method)) return regularClassInvitation(request,env);
      if (path === '/api/promotions/validate' && request.method === 'POST') return publicPromoValidate(request, env);
      if (path === '/api/merch-orders' && request.method === 'POST') return createMerchOrder(request, env);
      if (path === '/api/merch-order-status' && request.method === 'GET') return merchOrderStatus(request, env, url);
      if (path === '/api/admin/merch-orders' && ['GET','POST','PATCH'].includes(request.method)) return adminMerchOrders(request, env);
      if (path === '/api/sumup-webhook' && request.method === 'POST') return sumUpWebhook(request, env);
      if (path === '/api/sumup/callback' && request.method === 'GET') return sumUpOAuthCallback(request, env, url);
      if (path === '/api/booking-status' && request.method === 'GET') return bookingStatus(request, env, url);
      if (path === '/api/booking-confirmed-claim' && request.method === 'POST') return claimBookingConfirmed(request,env);
      if (path === '/api/booking-cancel' && request.method === 'POST') return cancelBooking(request, env);
      if (path === '/api/admin/system-health' && request.method === 'GET') return systemHealth(request, env);
      if (path === '/api/admin/cleanup-known-august-tests' && request.method === 'POST') return cleanupKnownAugustTestBookings(request, env);
      if (path === '/api/admin/bootstrap' && request.method === 'GET') return adminBootstrap(request, env);
      if ((path === '/members' || path === '/members/' || path === '/member-login') && request.method === 'GET') {
        const target = new URL('/member-hub.html', request.url);
        return Response.redirect(target.toString(), 302);
      }
      if (path === '/api/member/register' && request.method === 'POST') return memberRegister(request, env);
      if (path === '/api/member/verify' && request.method === 'POST') return memberVerify(request, env);
      if (path === '/api/member/login' && request.method === 'POST') return memberLogin(request, env);
      if (path === '/api/member/logout' && request.method === 'POST') return memberLogout(request, env);
      if (path === '/api/member/forgot' && request.method === 'POST') return memberForgot(request, env);
      if (path === '/api/member/reset' && request.method === 'POST') return memberReset(request, env);
      if (path === '/api/member/me' && request.method === 'GET') return memberMe(request, env);
      if (path === '/api/member/review' && ['GET','POST','PATCH'].includes(request.method)) return memberReview(request, env);
      if (path === '/api/member/review/archive' && request.method === 'POST') return archiveMemberReview(request, env);
      if (path === '/api/member/class-passes' && request.method === 'GET') return memberClassPassList(request, env);
      if (path === '/api/member/class-pass-checkout' && request.method === 'POST') return createClassPassCheckout(request, env);
      if (path === '/api/member/class-pass-purchase-status' && request.method === 'GET') return classPassPurchaseStatus(request, env, url);
      if (path === '/api/member/class-credit-options' && request.method === 'GET') return classCreditOptions(request, env, url);
      if (path === '/api/member/class-credit-booking' && request.method === 'POST') return createClassCreditBooking(request, env);
      if (path === '/api/member/admission-rewards' && request.method === 'GET') return memberAdmissionRewardList(request, env);
      if (path === '/api/member/admission-reward-booking' && request.method === 'POST') return createAdmissionRewardBooking(request, env);
      if (path === '/api/member/profile' && request.method === 'POST') return memberProfileUpdate(request, env);
      if (path === '/api/member/export' && request.method === 'GET') return memberExport(request, env);
      if (path === '/api/member/pause' && request.method === 'POST') return memberPause(request, env);
      if (path === '/api/customer-portal-link' && request.method === 'POST') return customerPortalLink(request, env);
      if (path === '/api/customer-portal' && request.method === 'GET') return customerPortal(request, env, url);
      if (path === '/api/booking-calendar' && request.method === 'GET') return bookingCalendar(request, env, url);
      if (path === '/api/moonshine-join-request') return await moonshineJoinRequest(request, env);
      if (path === '/api/private-events/inquiries' && request.method === 'POST') return privateEventInquiry(request, env);
      if (path === '/api/private-events/quote' && request.method === 'GET') return publicPrivateQuote(request, env, url);
      if (path === '/api/private-events/respond' && request.method === 'POST') return privateEventRespond(request, env);
      // Private-event payment compatibility route. Safari/Pages may preserve a trailing slash
      // or an older payment alias from a cached proposal page, so accept all known variants.
      if ((path === '/api/private-events/pay' || path === '/api/private-events/pay/' || path === '/api/private-event-pay' || path === '/api/private-events/payment') && (request.method === 'POST' || request.method === 'GET')) return privateEventPay(request, env);
      if (path === '/api/admin/classes') return adminClasses(request, env);
      if (path === '/api/admin/special-events') {
        const check=requireAccessAdmin(request,env);if(check.response)return check.response;
        return adminSpecialEvents(request,env,check.state,{sendEmail:(to,subject,html,text,options)=>sendTransactionalEmail(env,to,subject,html,text,'events',options)});
      }
      if (path === '/api/admin/event-waiting-list') {
        const check=requireAccessAdmin(request,env);if(check.response)return check.response;
        if(request.method==='POST'&&(!request.headers.get('Origin')||!sameOriginWrite(request)))return json({error:'This HQ request could not be verified.'},403);
        return adminEventWaitlist(request,env,check.state,{renderEmail:brandedEmailHtml,sendEmail:(to,subject,html,text,options)=>sendTransactionalEmail(env,to,subject,html,text,'events',options)});
      }
      if (path === '/api/admin/special-event-owner-payment-test' && request.method === 'POST') {
        const check=requireAccessAdmin(request,env);if(check.response)return check.response;
        if(!request.headers.get('Origin')||!sameOriginWrite(request))return json({error:'This HQ request could not be verified.'},403);
        if(!specialEventSumUpConfigured(env))return json({error:'The dedicated Special Events payment connection is unavailable.'},503);
        const confirmation=clean((await request.json().catch(()=>({}))).confirmation,100);
        if(confirmation!=='CREATE £15 OWNER PAYMENT TEST')return json({error:'Type CREATE £15 OWNER PAYMENT TEST to continue.'},400);
        const existing=await env.BOOKINGS_DB.prepare(`SELECT b.reference,b.status FROM special_event_bookings b JOIN special_event_holds h ON h.id=b.hold_id WHERE h.idempotency_key='johnny-owner-payment-test-v1' AND b.status IN ('PENDING','PAID') LIMIT 1`).first();
        if(existing)return json({error:`The controlled payment test already exists (${existing.reference}, ${existing.status}). Do not create another.`,reference:existing.reference,status:existing.status},409);
        const ownerEmail='nora@bootscootinlinedancing.co.uk';
        const ownerCustomers=await env.BOOKINGS_DB.prepare(`SELECT id,name,email,phone FROM customers WHERE lower(trim(email))=? ORDER BY created_at,id`).bind(ownerEmail).all();
        if((ownerCustomers.results||[]).length!==1)return json({error:'The verified owner customer could not be resolved uniquely. No checkout was created.'},409);
        const ownerCustomer=ownerCustomers.results[0];
        const fixedRequest=new Request(request.url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({slug:'johnny-rossato',product_code:'SATURDAY_SOCIAL',name:'Nora — Owner Payment Test',email:'nora@bootscootinlinedancing.co.uk',phone:'',quantity:1,terms_accepted:true,attendees:[{name:'Nora — Owner Payment Test',age:18}],idempotency_key:'johnny-owner-payment-test-v1'})});
        const resolveVerifiedOwner=async()=>({...ownerCustomer,customer_id:ownerCustomer.id,normalized_email:ownerEmail});
        return createSpecialEventReservation(fixedRequest,env,{sumUpFetch:specialEventSumUpFetch,resolveCustomerIdentity:resolveVerifiedOwner},{ownerPaymentTest:true,actor:check.state.email});
      }
      if (path === '/api/admin/special-event-owner-payment-test/reconcile' && request.method === 'POST') {
        const check=requireAccessAdmin(request,env);if(check.response)return check.response;
        if(!request.headers.get('Origin')||!sameOriginWrite(request))return json({error:'This HQ request could not be verified.'},403);
        const confirmation=clean((await request.json().catch(()=>({}))).confirmation,100);
        if(confirmation!=='RECONCILE £15 OWNER PAYMENT TEST')return json({error:'The reconciliation confirmation is invalid.'},400);
        const booking=await env.BOOKINGS_DB.prepare(`SELECT b.* FROM special_event_bookings b JOIN special_event_activity a ON a.target_type='BOOKING' AND a.target_id=b.id AND a.action='OWNER_PAYMENT_TEST_CREATED' WHERE b.event_id='special-event-johnny-rossato-2027' ORDER BY b.created_at DESC LIMIT 1`).first();
        if(!booking||!booking.provider_checkout_id)return json({error:'The controlled payment checkout was not found.'},404);
        const checkout=await retrieveSumUpCheckout(env,booking.provider_checkout_id,'SUMUP_SPECIAL_EVENTS_API_KEY');
        if(!checkout)return json({error:'SumUp could not verify the controlled checkout. No booking changes were made.'},502);
        const verification=verifySpecialEventCheckout(booking,checkout,env.SUMUP_MERCHANT_CODE);
        if(!verification.ok)return json({error:'The checkout did not match the controlled booking. No booking changes were made.',code:verification.code},409);
        if(verification.status!=='PAID')return json({error:`SumUp reports ${verification.status||'UNKNOWN'}, not PAID. No booking changes were made.`,status:verification.status||'UNKNOWN'},409);
        await applySpecialEventCheckoutState(env,booking,checkout);
        const delivery=await processSpecialEventConfirmations(env,(to,subject,html,text,options)=>sendTransactionalEmail(env,to,subject,html,text,'events',options),1);
        const result=await env.BOOKINGS_DB.prepare(`SELECT b.reference,b.status,b.amount_pence,b.paid_at,b.provider_transaction_id,h.status hold_status,(SELECT COUNT(*) FROM special_event_attendees a WHERE a.booking_id=b.id AND a.status='ACTIVE') attendee_count,(SELECT status FROM special_event_confirmation_outbox o WHERE o.booking_id=b.id LIMIT 1) confirmation_status FROM special_event_bookings b JOIN special_event_holds h ON h.id=b.hold_id WHERE b.id=?`).bind(booking.id).first();
        return json({ok:true,booking:result,delivery});
      }
      if (path === '/api/admin/special-event-reconcile-pending' && request.method === 'POST') {
        const check=requireAccessAdmin(request,env);if(check.response)return check.response;
        if(!request.headers.get('Origin')||!sameOriginWrite(request))return json({error:'This HQ request could not be verified.'},403);
        const confirmation=clean((await request.json().catch(()=>({}))).confirmation,100);
        if(confirmation!=='RECONCILE PENDING SPECIAL EVENT PAYMENTS')return json({error:'The reconciliation confirmation is invalid.'},400);
        if(!specialEventSumUpConfigured(env))return json({error:'The dedicated Special Events payment connection is unavailable.'},503);
        const result=await reconcilePendingSpecialEventBookings(env);
        return json({ok:true,...result});
      }
      if(path==='/api/admin/payment-verification')return readOnlyPaymentVerification(request,env);
      if(path==='/api/admin/special-event-recover-approved'&&request.method==='POST'){
        const check=requireAccessAdmin(request,env);if(check.response)return check.response;
        if(!request.headers.get('Origin')||!sameOriginWrite(request))return json({error:'This HQ request could not be verified.'},403);
        const body=await request.json().catch(()=>({})),reference=clean(body.reference,120);
        if(body.confirmation!==`RECOVER APPROVED JOHNNY BOOKING ${reference}`)return json({error:'The recovery confirmation is invalid.'},400);
        const result=await recoverApprovedJohnnyBooking(env,reference,check.state.email);
        if(result.error)return json({error:result.error,code:result.code||null,blockers:result.blockers||[]},result.status||500);
        return json(result);
      }
      if (path === '/api/admin/special-event-payment-email-audit' && ['GET','POST'].includes(request.method)) {
        const check=requireAccessAdmin(request,env);if(check.response)return check.response;
        if(!specialEventSumUpConfigured(env))return json({error:'The dedicated Special Events payment connection is unavailable.'},503);
        if(request.method==='POST'){
          if(!request.headers.get('Origin')||!sameOriginWrite(request))return json({error:'This HQ request could not be verified.'},403);
          const confirmation=clean((await request.json().catch(()=>({}))).confirmation,120);
          if(confirmation!=='AUDIT AND RECOVER VERIFIED JOHNNY PAYMENTS')return json({error:'The recovery confirmation is invalid.'},400);
        }
        const reference=url.searchParams.get('reference');
        const pendingOnly=url.searchParams.get('pending_only')==='1';
        if(request.method==='POST'&&(reference||pendingOnly))return json({error:'Audit filters are read-only.'},400);
        if(reference&&!/^BSE-[A-Z0-9-]{1,115}$/.test(reference))return json({error:'Invalid booking reference.'},400);
        const result=await auditAllSpecialEventPayments(env,{repair:request.method==='POST',reference,pendingOnly});
        return json({ok:true,mode:request.method==='POST'?'RECOVERY':'READ_ONLY',...result});
      }
      if(path==='/api/admin/special-event-record-external-refund'&&request.method==='POST'){
        const check=requireAccessAdmin(request,env);if(check.response)return check.response;
        if(!request.headers.get('Origin')||!sameOriginWrite(request))return json({error:'This HQ request could not be verified.'},403);
        const body=await request.json().catch(()=>null),reference=clean(body?.reference,120);
        if(!reference||body.confirmation!==`RECORD EXTERNAL REFUND ${reference}`)
          return json({error:'The booking-specific confirmation is required.'},400);
        const booking=await env.BOOKINGS_DB.prepare(`SELECT id,status,amount_pence,payment_provider,provider_transaction_id
          FROM special_event_bookings WHERE reference=?`).bind(reference).first();
        if(!booking)return json({error:'Booking not found.'},404);
        if(booking.payment_provider!=='SUMUP'||!looksLikeSumUpTransactionId(booking.provider_transaction_id)||!specialEventSumUpConfigured(env))
          return json({error:'SumUp verification is unavailable. Nothing was recorded.'},409);
        let evidence;
        try{
          const merchant=encodeURIComponent(String(env.SUMUP_MERCHANT_CODE).trim());
          const query=new URLSearchParams({id:booking.provider_transaction_id});
          const provider=await specialEventSumUpFetch(env,`/v2.1/merchants/${merchant}/transactions?${query}`,{method:'GET'});
          if(provider.ok)evidence=specialEventRefundEvidence(booking,await provider.json());
        }catch{/* Fail closed on an unavailable provider. */}
        if(!evidence?.full_refund)return json({error:'A completed full refund could not be verified. Nothing was recorded.',code:evidence?.reason||'FULL_REFUND_NOT_VERIFIED'},409);
        const result=await recordVerifiedSpecialEventFullRefund(env.BOOKINGS_DB,booking,evidence,check.state.email);
        return json(result,result.ok?200:409);
      }
      if(path==='/api/admin/special-event-refund-preview'&&request.method==='GET'){
        const check=requireAccessAdmin(request,env);if(check.response)return check.response;
        const reference=clean(url.searchParams.get('reference'),120);
        const booking=await env.BOOKINGS_DB.prepare(`SELECT b.id,b.reference,b.event_id,b.status,b.payment_provider,b.amount_pence,b.quantity,b.provider_checkout_id,b.provider_transaction_id,e.title,p.name product,p.includes_saturday_evening FROM special_event_bookings b JOIN special_events e ON e.id=b.event_id JOIN special_event_ticket_products p ON p.id=b.product_id WHERE b.reference=?`).bind(reference).first();
        if(!booking)return json({error:'Booking not found.'},404);
        const {id,provider_checkout_id,provider_transaction_id,...summary}=booking;
        const [tickets,days]=await Promise.all([
          env.BOOKINGS_DB.prepare(`SELECT id,name,ticket_number,status FROM special_event_attendees WHERE booking_id=? ORDER BY ticket_number`).bind(id).all(),
          env.BOOKINGS_DB.prepare(`SELECT d.label,d.capacity,bd.places FROM special_event_booking_days bd JOIN special_event_days d ON d.id=bd.day_id WHERE bd.booking_id=? ORDER BY d.event_date`).bind(id).all()
        ]);
        let evidence={refund_amount_verified:false,reason:'PROVIDER_LOOKUP_NOT_REQUESTED'};
        if(url.searchParams.get('verify_provider')==='1'){
          evidence={refund_amount_verified:false,reason:'PROVIDER_VERIFICATION_UNAVAILABLE'};
          if(booking.payment_provider==='SUMUP'&&looksLikeSumUpTransactionId(provider_transaction_id)&&specialEventSumUpConfigured(env)){
            try{
              const merchant=encodeURIComponent(String(env.SUMUP_MERCHANT_CODE).trim());
              const query=new URLSearchParams({id:provider_transaction_id});
              const response=await specialEventSumUpFetch(env,`/v2.1/merchants/${merchant}/transactions?${query}`,{method:'GET'});
              evidence=response.ok?specialEventRefundEvidence(booking,await response.json()):{refund_amount_verified:false,reason:'PROVIDER_LOOKUP_FAILED',provider_http_status:response.status};
            }catch{/* Leave verification unavailable; never return provider payload or attempt a write. */}
          }
        }
        return json({booking:summary,tickets:tickets.results||[],days:days.results||[],payment_reference_present:Boolean(provider_checkout_id&&provider_transaction_id),...evidence,actions_enabled:false});
      }
      if (path === '/api/admin/special-event-owner-test-refund' && request.method === 'POST') {
        const check=requireAccessAdmin(request,env);if(check.response)return check.response;
        if(!request.headers.get('Origin')||!sameOriginWrite(request))return json({error:'This HQ request could not be verified.'},403);
        const body=await request.json().catch(()=>({})),reference=clean(body.reference,120);
        if(body.confirmation!==`REFUND ${reference}`)return json({error:`Type REFUND ${reference} to continue.`},400);
        const result=await refundApprovedSpecialEventOwnerTest(env,reference,check.state.email);
        if(result.error)return json({error:result.error,code:result.code||null},result.status||500);
        return json(result);
      }
      if (path === '/api/admin/special-event-confirmation-delivery-test' && request.method === 'POST') {
        const check=requireAccessAdmin(request,env);if(check.response)return check.response;
        if(!request.headers.get('Origin')||!sameOriginWrite(request))return json({error:'This HQ request could not be verified.'},403);
        return sendSpecialEventConfirmationDeliveryTest(request,env,check.state,(to,subject,html,text,options)=>sendTransactionalEmail(env,to,subject,html,text,'events',options));
      }
      if (path === '/api/admin/special-event-documents/upload' && request.method === 'POST') {
        const check=requireAdmin(request,env);if(check.response)return check.response;
        return specialEventDocumentUpload(request,env,check.state);
      }
      if (path === '/api/admin/special-event-artwork/upload' && request.method === 'POST') {
        const check=requireAdmin(request,env);if(check.response)return check.response;
        return specialEventArtworkUpload(request,env,check.state);
      }
      if (path === '/api/admin/special-event-media/upload' && request.method === 'POST') {
        const check=requireAdmin(request,env);if(check.response)return check.response;
        return specialEventMediaUpload(request,env,check.state);
      }
      if (path === '/api/admin/special-event-media' && request.method === 'GET') {
        const check=requireAdmin(request,env);if(check.response)return check.response;
        return specialEventMedia(request,env,url);
      }
      if (path === '/api/admin/special-event-media/multipart/start' && request.method === 'POST') {
        const check=requireAdmin(request,env);if(check.response)return check.response;
        return specialEventMediaMultipartStart(request,env,check.state);
      }
      if (path === '/api/admin/special-event-media/multipart/part' && request.method === 'POST') {
        const check=requireAdmin(request,env);if(check.response)return check.response;
        return specialEventMediaMultipartPart(request,env,check.state);
      }
      if (path === '/api/admin/special-event-media/multipart/complete' && request.method === 'POST') {
        const check=requireAdmin(request,env);if(check.response)return check.response;
        return specialEventMediaMultipartComplete(request,env,check.state);
      }
      if (path === '/api/admin/special-event-documents/download' && request.method === 'GET') {
        const check=requireAdmin(request,env);if(check.response)return check.response;
        return specialEventDocumentDownload(request,env,url);
      }
      if (path === '/api/admin/event-announcements') return adminEventAnnouncements(request, env);
      if (path === '/api/admin/class-guests') return adminClassGuests(request, env);
      if (path === '/api/admin/anniversary') return adminAnniversary(request, env);
      if (path === '/api/admin/class-passes') return adminClassPasses(request, env);
      if (path === '/api/admin/reviews') return adminReviews(request, env);
      if (path === '/api/admin/sumup-oauth/connect' && request.method === 'GET') return sumUpOAuthStart(request, env);
      if (path === '/api/admin/sumup-oauth') return sumUpOAuthAdmin(request, env);
      if (path === '/api/admin/bookings') return adminBookings(request, env, ctx);
      if (path === '/api/admin/booking-confirmation-delivery-test') return adminBookingConfirmationDeliveryTest(request,env);
      if (path === '/api/admin/member-access') return await adminMemberAccess(request,env);
      if (path === '/api/admin/customers') return await adminCustomers(request, env);
      if (path === '/api/admin/promotions') return adminPromotions(request, env);
      if (path === '/api/admin/admission-rewards') return adminAdmissionRewards(request, env);
      if (path === '/api/admin/complimentary-admission-campaign') return adminComplimentaryCampaign(request,env);
      if (path === '/api/admin/emails') return adminEmailCentre(request, env, ctx);
      if (path === '/api/mailing-list/subscribe' && request.method === 'POST') return subscribeMailingList(request, env);
      if (path === '/api/email/unsubscribe' && request.method === 'GET') return unsubscribeEmail(request, env, url);
      if(path==='/api/automation/reconcile-payments')return runPaymentReconciliation(request,env);
      if (path === '/api/automation/run') return runProtectedEmailAutomations(request, env);
      if (path === '/api/admin/operations' && request.method === 'GET') return adminOperations(request, env);
      if (path === '/api/admin/private-events') return adminPrivateEvents(request, env);
      if (path === '/api/admin/media-status' && request.method === 'GET') return mediaStatus(request, env);
      if (path === '/api/admin/media-upload/start' && request.method === 'POST') return mediaMultipartStart(request, env);
      if (path === '/api/admin/media-upload/part' && request.method === 'POST') return mediaMultipartPart(request, env);
      if (path === '/api/admin/media-upload/complete' && request.method === 'POST') return mediaMultipartComplete(request, env);
      if (path === '/api/admin/media') return mediaCollection(request, env);
      if (path === '/api/public/media' && request.method === 'GET') return publicMedia(request, env, url);
      if (path.startsWith('/media/')) return serveMedia(request, env, path);
      if (path.startsWith('/api/')) return json({ error: 'This API feature is not connected in the free pilot yet.' }, 404);
      if (path === '/ranch.html' && request.method === 'GET') {
        const target=new URL('/ranch',request.url);target.search=url.search;
        return Response.redirect(target.toString(),302);
      }
      if ((path === '/ranch' || path === '/ranch/') && request.method === 'GET') {
        const assetUrl=new URL('/ranch.html',request.url);
        return servePublicAssetWithRepairs(new Request(assetUrl,{method:'GET',headers:request.headers}),env);
      }
      if (path === '/booking-confirmed' && request.method === 'GET') return serveBookingConfirmed(request,env);
      if (path === '/booking-confirmed.html' && request.method === 'GET') return Response.redirect(new URL('/booking-confirmed',request.url).toString(),302);
      if ((path === '/ranch/special-events/preview' || path === '/ranch/special-events/preview/' || path === '/special-event-preview.html') && request.method === 'GET') {
        const check=requireAccessAdmin(request,env);if(check.response)return check.response;
        return servePublicAssetWithRepairs(new Request(new URL('/special-event-preview.html',request.url),{method:'GET',headers:request.headers}),env);
      }
      if ((path === '/ranch/special-events/preview-listing' || path === '/ranch/special-events/preview-listing/') && request.method === 'GET') {
        const check=requireAccessAdmin(request,env);if(check.response)return check.response;
        return servePublicAssetWithRepairs(new Request(new URL('/workshops-events.html',request.url),{method:'GET',headers:request.headers}),env);
      }
      if ((path === '/johnny-rossato' || path === '/johnny-rossato/') && request.method === 'GET') {
        return servePublicAssetWithRepairs(new Request(new URL('/johnny-rossato.html',request.url),{method:'GET',headers:request.headers}),env);
      }
      return servePublicAssetWithRepairs(request, env);
    } catch (error) {
      if(path==='/api/class-reservations'&&request.method==='POST'){
        console.error('PUBLIC_BOOKING_ERROR',{context:'class-reservation',stage:'unhandled',
          code:clean(error?.code||error?.name||'ERROR',80),message:clean(error?.message||'Unexpected error',240)});
        return json({error:'Your booking could not be completed. No payment has been taken. Please try again or contact Boot Scootin’.',code:'BOOKING_FAILED'},500);
      }
      if (path.startsWith('/api/') || incomingPath.startsWith('/ranch/api/')) return json({ error: 'Server error', detail: clean(error && error.message ? error.message : error, 500), code: 'UNHANDLED_API_ERROR' }, 500);
      return new Response('Boot Scootin’ is temporarily unavailable.', { status: 500 });
    }
  }
};
