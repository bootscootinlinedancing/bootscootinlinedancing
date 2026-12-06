(() => {
  const form = document.getElementById('privateEventForm');
  const message = document.getElementById('privateEventMessage');
  const equipment = document.querySelectorAll('[data-equipment]');
  const agreed = document.getElementById('privateEventConsent');
  if (!form) return;

  const address = form.elements.venue_address;
  const postcode = form.elements.venue_postcode;
  const eventType = form.elements.event_type;
  const otherType = form.elements.event_type_other;
  const syncLocation = () => {
    address.setCustomValidity(address.value.trim() || postcode.value.trim() ? '' : 'Enter a town, area or venue postcode.');
  };
  const syncEventType = () => {
    const other = eventType.value === 'Other';
    otherType.closest('label').hidden = !other;
    otherType.disabled = !other;
  };
  address.addEventListener('input', syncLocation);
  postcode.addEventListener('input', syncLocation);
  eventType.addEventListener('change', syncEventType);
  syncEventType();

  equipment.forEach(box => box.addEventListener('change', () => {
    box.closest('.equipment-option')?.classList.toggle('selected', box.checked);
  }));

  form.addEventListener('submit', async event => {
    event.preventDefault();
    syncLocation();
    if (!form.reportValidity() || !agreed?.checked) return;
    const button = form.querySelector('button[type="submit"]');
    button.disabled = true;
    message.className = 'form-message';
    message.textContent = 'Sending your enquiry…';
    const data = Object.fromEntries(new FormData(form));
    for (const key of ['sound_system_provided','microphone_provided','dance_floor_confirmed','power_available','parking_loading_available']) {
      data[key] = form.elements[key]?.checked ? 1 : 0;
    }
    data.guest_count = Number(data.guest_count);
    data.website = String(data.website || ''); // honeypot
    try {
      const response = await fetch('/api/private-events/inquiries', {
        method: 'POST',
        headers: {'Content-Type':'application/json','Accept':'application/json'},
        body: JSON.stringify(data)
      });
      const output = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(output.error || 'Your enquiry could not be sent.');
      form.hidden = true;
      const success = document.getElementById('privateEventSuccess');
      success.hidden = false;
      success.querySelector('[data-reference]').textContent = output.reference;
      const statusLink = success.querySelector('[data-status-link]');
      if (output.status_url) statusLink.href = output.status_url;
      else statusLink.hidden = true;
      const heading = success.querySelector('h2');
      heading.tabIndex = -1;
      heading.focus({preventScroll:true});
      success.scrollIntoView({behavior:'smooth',block:'start'});
    } catch (error) {
      message.classList.add('error');
      message.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  });
})();
