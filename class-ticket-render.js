function renderClassTickets(container,tickets){
  container.replaceChildren();
  if(!tickets?.length)return;
  const title=document.createElement('h2');title.textContent='Your admission tickets';container.append(title);
  for(const ticket of tickets){
    const card=document.createElement('figure'),caption=document.createElement('figcaption');
    caption.textContent=`Ticket ${ticket.place} · ${ticket.name}`;
    const qr=qrcode(0,'M');qr.addData(ticket.qr);qr.make();
    const img=document.createElement('img');img.src=qr.createDataURL(5,20);img.alt=`Check-in QR for ticket ${ticket.place}`;img.style.maxWidth='100%';
    const code=document.createElement('code');code.textContent=ticket.qr;code.style.overflowWrap='anywhere';
    card.append(caption,img,document.createElement('br'),code);container.append(card);
  }
}
