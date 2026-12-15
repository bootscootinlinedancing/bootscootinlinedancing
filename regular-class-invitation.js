(() => {
  const url=new URL(location.href),token=url.searchParams.get('class_waitlist');
  if(!token)return;
  url.searchParams.delete('class_waitlist');
  history.replaceState(null,'',url);
  const dialog=document.querySelector('#regularInvitation'),form=document.querySelector('#regularInvitationForm');
  const message=document.querySelector('#regularInvitationMessage');
  const api='/api/regular-class-invitation';
  dialog.showModal();
  const date=value=>new Intl.DateTimeFormat('en-GB',{dateStyle:'long',timeStyle:'short',timeZone:'Europe/London'}).format(new Date(value));
  async function run(action){
    if(!form.elements.email.reportValidity()||action==='BOOK'&&!form.elements.terms.checked){message.textContent='Enter your email and accept the terms to book.';return;}
    if(action==='DECLINE'&&!confirm('Decline this reserved place?'))return;
    const buttons=[...form.querySelectorAll('button')];
    buttons.forEach(button=>button.disabled=true);
    try{
      const response=await fetch(api,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({token,email:form.elements.email.value,terms_accepted:form.elements.terms.checked,action})});
      const result=await response.json();
      if(!response.ok)throw Error(result.error||'Invitation unavailable.');
      if(action==='DECLINE'){form.hidden=true;message.textContent='Your invitation has been declined.';return;}
      if(!result.checkout_url)throw Error('Checkout could not be opened.');
      location.assign(result.checkout_url);
    }catch(error){message.textContent=error.message;}
    finally{buttons.forEach(button=>button.disabled=false);}
  }
  form.addEventListener('submit',event=>{event.preventDefault();run('BOOK');});
  document.querySelector('#declineRegularInvitation').onclick=()=>run('DECLINE');
  fetch(api+'?token='+encodeURIComponent(token),{referrerPolicy:'no-referrer'}).then(async response=>{
    if(!response.ok)throw Error('This invitation is no longer available.');
    const {offer}=await response.json();
    document.querySelector('#regularInvitationDetails').textContent=`${offer.title} · ${offer.venue} · ${date(offer.starts_at)} · ${offer.quantity} place(s). Book by ${date(offer.expires_at)} (UK time).`;
    form.hidden=false;
  }).catch(error=>{message.textContent=error.message;});
})();
