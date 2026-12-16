/* Camera frames are decoded locally and are never uploaded. */
window.mountClassCameraScanner=function(form,submit){
  const open=document.createElement('button'),dialog=document.createElement('dialog');
  open.type='button';open.className='button secondary';open.textContent='Scan Ticket';
  dialog.className='booking-dialog waitlist-card';
  dialog.innerHTML='<h2>Scan class ticket</h2><div class="class-camera-frame"><video playsinline muted aria-label="Live camera preview"></video></div><p role="status" aria-live="polite">Starting camera…</p><button type="button" class="button secondary">Stop camera</button>';
  form.append(open,dialog);
  const video=dialog.querySelector('video'),status=dialog.querySelector('[role=status]');
  const canvas=document.createElement('canvas'),ctx=canvas.getContext('2d',{willReadFrequently:true});
  let stream,timer,epoch=0,last='',absent=0,busy=false;
  const show=(kind,message)=>{status.dataset.scanResult=kind;status.textContent=message;};
  function stop(){
    epoch++;clearInterval(timer);stream?.getTracks().forEach(track=>track.stop());
    stream=null;video.srcObject=null;last='';absent=0;
  }
  dialog.addEventListener('close',stop);
  dialog.querySelector('button').onclick=()=>dialog.close();
  const observer=new MutationObserver(()=>{if(!dialog.isConnected){stop();observer.disconnect();}else if(dialog.open&&!form.getClientRects().length){stop();dialog.close();}});
  observer.observe(document.body,{subtree:true,childList:true,attributes:true,attributeFilter:['class','hidden']});
  window.addEventListener('pagehide',stop,{once:true});
  open.onclick=async()=>{
    if(dialog.open)return;
    dialog.showModal();show('','Starting camera…');
    const run=++epoch;
    try{
      if(!navigator.mediaDevices?.getUserMedia||typeof window.jsQR!=='function')throw Error('Camera scanning is unavailable.');
      const media=await navigator.mediaDevices.getUserMedia({audio:false,video:{facingMode:{ideal:'environment'},width:{ideal:960}}});
      if(run!==epoch||!dialog.open){media.getTracks().forEach(track=>track.stop());return;}
      stream=media;video.srcObject=media;await video.play();
      if(run!==epoch)return;
      show('','Place a ticket QR inside the frame.');
      timer=setInterval(async()=>{
        if(busy||!video.videoWidth)return;
        canvas.width=Math.min(640,video.videoWidth);canvas.height=Math.round(video.videoHeight*canvas.width/video.videoWidth);
        ctx.drawImage(video,0,0,canvas.width,canvas.height);
        const pixels=ctx.getImageData(0,0,canvas.width,canvas.height);
        const code=window.jsQR(pixels.data,pixels.width,pixels.height,{inversionAttempts:'dontInvert'})?.data;
        if(!code){if(++absent>=4)last='';return;}
        absent=0;if(code===last)return;last=code;busy=true;
        try{const result=await submit(code);if(run===epoch)show('ok',`Checked in: ${result.attendee_name}`);}
        catch(error){if(run===epoch)show(error.code==='CLASS_QR_ALREADY_CHECKED_IN'?'duplicate':'invalid',error.message);}
        finally{busy=false;}
      },200);
    }catch(error){
      if(run!==epoch)return;
      stop();show('invalid','Camera unavailable. Check camera permission, or close this window and enter the ticket code manually.');
    }
  };
};
