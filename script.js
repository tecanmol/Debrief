(function(){
  const todayLabelEl = document.getElementById('todayLabel');
  const today = new Date();
  const baseDateLabel = today.toLocaleDateString(undefined,{weekday:'long', month:'long', day:'numeric', year:'numeric'});
  todayLabelEl.textContent = baseDateLabel;

  // ---------- Supabase config ----------
  // No credentials are hardcoded here on purpose — this file is deployed publicly on GitHub Pages.
  // Enter your Project URL + key once via the gear icon on each device; they're saved in this
  // browser's localStorage (private to this device/browser, never sent anywhere but Supabase).
  let sb = null;
  let sbUrl = '', sbKey = '';

  const overlay = document.getElementById('overlay');
  const settingsBtn = document.getElementById('settingsBtn');
  const closeModal = document.getElementById('closeModal');
  const saveConfigBtn = document.getElementById('saveConfig');
  const modalStatus = document.getElementById('modalStatus');
  const sbUrlInput = document.getElementById('sbUrl');
  const sbKeyInput = document.getElementById('sbKey');

  function openModal(){ overlay.classList.add('open'); modalStatus.textContent=''; modalStatus.className='modal-status'; }
  function closeModalFn(){ overlay.classList.remove('open'); }
  settingsBtn.addEventListener('click', openModal);
  closeModal.addEventListener('click', closeModalFn);
  overlay.addEventListener('click', (e)=>{ if(e.target===overlay) closeModalFn(); });

  function initClient(url, key){
    try{
      sb = window.supabase.createClient(url, key);
      sbUrl = url; sbKey = key;
      return true;
    }catch(e){ return false; }
  }

  const connectBanner = document.getElementById('connectBanner');
  const connectBannerBtn = document.getElementById('connectBannerBtn');
  if (connectBannerBtn) connectBannerBtn.addEventListener('click', openModal);

  function updateConnectBanner(){
    if (connectBanner) connectBanner.hidden = !!sb;
  }

  function loadConfig(){
    try{
      const raw = localStorage.getItem('debrief-supabase-config');
      if(raw){
        const cfg = JSON.parse(raw);
        if(cfg.url && cfg.key){
          sbUrlInput.value = cfg.url;
          sbKeyInput.value = cfg.key;
          initClient(cfg.url, cfg.key);
          fetchEntries();
        }
      }
    }catch(e){ /* no config yet, or storage unavailable */ }
    updateConnectBanner();
  }

  saveConfigBtn.addEventListener('click', async ()=>{
    const url = sbUrlInput.value.trim();
    const key = sbKeyInput.value.trim();
    if(!url || !key){
      modalStatus.textContent = 'Both fields are required.';
      modalStatus.className = 'modal-status bad';
      return;
    }
    if(!initClient(url, key)){
      modalStatus.textContent = 'Could not create client — check the URL.';
      modalStatus.className = 'modal-status bad';
      return;
    }
    // test connection
    const { error } = await sb.from('journal_entries').select('id').limit(1);
    if(error){
      modalStatus.textContent = 'Connected, but query failed: ' + error.message;
      modalStatus.className = 'modal-status bad';
    }else{
      modalStatus.textContent = 'Connected.';
      modalStatus.className = 'modal-status ok';
      try{
        localStorage.setItem('debrief-supabase-config', JSON.stringify({url, key}));
      }catch(e){}
      fetchEntries();
      updateConnectBanner();
      loadLoops();
      loadTodayRail();
      loadMonthMoments();
      loadHeatmap();
      markGraphDirty();
      if (currentView === 'month') loadMonth(); else monthLoaded = false;
      setTimeout(closeModalFn, 700);
    }
  });

  // ---------- Recording ----------
  const recBtn = document.getElementById('recBtn');
  const recStatus = document.getElementById('recStatus');
  const recHint = document.getElementById('recHint');
  const transcriptEl = document.getElementById('transcript');
  const saveBtn = document.getElementById('saveBtn');
  const discardBtn = document.getElementById('discardBtn');
  const meterEl = document.getElementById('meter');
  const meterBars = meterEl.querySelectorAll('span');

  let mediaRecorder = null;
  let audioChunks = [];
  let audioBlob = null;
  let stream = null;
  let recognizing = false;
  let recognition = null;
  let audioCtx, analyser, rafId;
  let baseTranscript = '';
  let pendingImages = [];
  const imageInput = document.getElementById('imageInput');
  const cameraInput = document.getElementById('cameraInput');
  const imagePreview = document.getElementById('imagePreview');

  function updateSaveState(){
    saveBtn.disabled = !(transcriptEl.value.trim() || audioBlob || pendingImages.length);
  }

  function renderImagePreviews(){
    imagePreview.innerHTML = '';
    pendingImages.forEach((file, index)=>{
      const thumb = document.createElement('div');
      thumb.className = 'thumb';

      const img = document.createElement('img');
      img.src = URL.createObjectURL(file);

      const removeBtn = document.createElement('button');
      removeBtn.className = 'remove';
      removeBtn.textContent = '×';
      removeBtn.title = 'Remove this image';
      removeBtn.addEventListener('click', ()=>{
        pendingImages.splice(index, 1);
        renderImagePreviews();
      });
      thumb.appendChild(img);
      thumb.appendChild(removeBtn);
      imagePreview.appendChild(thumb);
    });
    updateSaveState();
  }

  function handleImageSelect(input) {
    pendingImages.push(...input.files);
    input.value = '';
    renderImagePreviews();
  }

  imageInput.addEventListener('change', () => handleImageSelect(imageInput));
  if (cameraInput) cameraInput.addEventListener('change', () => handleImageSelect(cameraInput));

  const cameraBtn = document.getElementById('cameraBtn');
  const cameraOverlay = document.getElementById('cameraOverlay');
  const cameraVideo = document.getElementById('cameraVideo');
  const cameraStatus = document.getElementById('cameraStatus');
  const cameraCancelBtn = document.getElementById('cameraCancelBtn');
  const cameraSnapBtn = document.getElementById('cameraSnapBtn');
  let cameraStream = null;

  function stopCameraModal() {
    if (cameraStream) {
      cameraStream.getTracks().forEach(t => t.stop());
      cameraStream = null;
    }
    if (cameraVideo) cameraVideo.srcObject = null;
    if (cameraOverlay) {
      cameraOverlay.classList.remove('open');
      cameraOverlay.setAttribute('aria-hidden', 'true');
    }
  }

  if (cameraBtn) {
    cameraBtn.addEventListener('click', async () => {
      const isMobile = window.matchMedia('(max-width: 720px), (pointer: coarse)').matches;
      if (isMobile || !navigator.mediaDevices?.getUserMedia) {
        cameraInput?.click();
        return;
      }
      cameraStatus.textContent = '';
      cameraStatus.className = 'modal-status';
      cameraOverlay.classList.add('open');
      cameraOverlay.setAttribute('aria-hidden', 'false');
      try {
        cameraStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
        cameraVideo.srcObject = cameraStream;
      } catch (e) {
        cameraStatus.textContent = 'Camera access denied — use Gallery / Files instead.';
        cameraStatus.className = 'modal-status bad';
      }
    });
  }

  cameraCancelBtn?.addEventListener('click', stopCameraModal);
  cameraOverlay?.addEventListener('click', e => { if (e.target === cameraOverlay) stopCameraModal(); });
  cameraSnapBtn?.addEventListener('click', () => {
    if (!cameraVideo.videoWidth) return;
    const canvas = document.createElement('canvas');
    canvas.width = cameraVideo.videoWidth;
    canvas.height = cameraVideo.videoHeight;
    canvas.getContext('2d').drawImage(cameraVideo, 0, 0);
    canvas.toBlob(blob => {
      if (!blob) return;
      const file = new File([blob], `photo-${Date.now()}.jpg`, { type: 'image/jpeg' });
      pendingImages.push(file);
      renderImagePreviews();
      stopCameraModal();
    }, 'image/jpeg', 0.9);
  });

  async function compressImage(file, maxSize = 1600, quality = 0.82) {
    const bitmap = await createImageBitmap(file);
    try {
      const scale = Math.min(1, maxSize / Math.max(bitmap.width, bitmap.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(bitmap.width * scale);
      canvas.height = Math.round(bitmap.height * scale);
      const ctx = canvas.getContext('2d');
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
      if (!blob) throw new Error('canvas.toBlob returned null');
      return blob;
    } finally {
      bitmap.close();
    }
  }

  async function uploadPendingImages(entryId){
    for (const file of pendingImages){
      let uploadFile = file;
      let ext = file.name.split('.').pop().toLowerCase();
      try {
        uploadFile = await compressImage(file);
        ext = 'jpg';
      } catch (e) {
        console.warn('compression failed, uploading original', e);
      }
      console.log(file.name, file.size, '->', uploadFile.size);
      const path = `${entryId}/${crypto.randomUUID()}.${ext}`;

      const {error: upErr} = await sb.storage
        .from('entry-images')
        .upload(path, uploadFile, { contentType: uploadFile.type || file.type });
      if(upErr){
        console.error('Image upload failed:', upErr);
        continue;
      }

      const {error: rowErr} = await sb.from('entry_images')
        .insert({
          entry_id: entryId,
          storage_path: path
        });

      if(rowErr){
        console.error('Failed to insert image record:', rowErr);
      }
    }
    pendingImages = [];
    renderImagePreviews();
  }

  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;

  function setIdleUI(){
    recBtn.classList.remove('active');
    recBtn.setAttribute('aria-label','Start recording');
    recStatus.textContent = 'Ready when you are';
    recHint.textContent = SpeechRecognition ? 'Tap to talk through your day' : 'Tap to record — type your notes below';
    meterEl.classList.remove('live');
    meterBars.forEach(b=>b.style.height='4px');
  }

  function setActiveUI(){
    recBtn.classList.add('active');
    recBtn.setAttribute('aria-label','Stop recording');
    recStatus.textContent = 'Listening…';
    recHint.textContent = 'Tap again to stop';
    meterEl.classList.add('live');
  }

  async function startRecording(){
    try{
      stream = await navigator.mediaDevices.getUserMedia({audio:true});
    }catch(e){
      recStatus.textContent = 'Microphone access denied';
      return;
    }

    audioChunks = [];
    mediaRecorder = new MediaRecorder(stream);
    mediaRecorder.ondataavailable = (e)=> audioChunks.push(e.data);
    mediaRecorder.onstop = ()=>{
      audioBlob = new Blob(audioChunks, {type:'audio/webm'});
      updateSaveState();
    };
    mediaRecorder.start();

    // waveform meter
    audioCtx = new (window.AudioContext||window.webkitAudioContext)();
    const src = audioCtx.createMediaStreamSource(stream);
    analyser = audioCtx.createAnalyser();
    analyser.fftSize = 64;
    src.connect(analyser);
    const data = new Uint8Array(analyser.frequencyBinCount);
    function draw(){
      analyser.getByteFrequencyData(data);
      meterBars.forEach((bar,i)=>{
        const v = data[i*3] || 0;
        bar.style.height = Math.max(4, (v/255)*28) + 'px';
      });
      rafId = requestAnimationFrame(draw);
    }
    draw();

    // speech-to-text
    baseTranscript = transcriptEl.value ? transcriptEl.value + ' ' : '';
    if(SpeechRecognition){
      recognition = new SpeechRecognition();
      recognition.continuous = true;
      recognition.interimResults = true;
      recognition.lang = 'en-IN';
      recognition.onresult = (e)=>{
        let interim = '', final = '';
        for(let i=e.resultIndex;i<e.results.length;i++){
          const t = e.results[i][0].transcript;
          if(e.results[i].isFinal) final += t;
          else interim += t;
        }
        if(final) baseTranscript = (baseTranscript + ' ' + final).replace(/\s+/g, ' ').trimStart();
        transcriptEl.value = (baseTranscript + (interim ? ' ' + interim : '')).replace(/\s+/g, ' ').trim();
      };
      recognition.onerror = ()=>{};
      recognition.onend = ()=>{ if(recognizing){ try{ recognition.start(); }catch(e){} } };
      recognition.start();
      recognizing = true;
    }

    setActiveUI();
  }

  function stopRecording(){
    if(mediaRecorder && mediaRecorder.state !== 'inactive') mediaRecorder.stop();
    if(stream) stream.getTracks().forEach(t=>t.stop());
    if(recognition){ recognizing = false; try{ recognition.stop(); }catch(e){} }
    if(rafId) cancelAnimationFrame(rafId);
    if(audioCtx) audioCtx.close();
    setIdleUI();
    updateSaveState();
  }

  recBtn.addEventListener('click', ()=>{
    if(recBtn.classList.contains('active')) stopRecording();
    else startRecording();
  });

  transcriptEl.addEventListener('input', updateSaveState);

  discardBtn.addEventListener('click', ()=>{
    if(recBtn.classList.contains('active')) stopRecording();
    transcriptEl.value = '';
    audioBlob = null;
    pendingImages = [];
    renderImagePreviews();
    updateSaveState();
  });

  // ---------- Offline queue (IndexedDB) ----------
  function showToast(msg) {
    const t = document.createElement('div');
    t.className = 'toast';
    t.textContent = msg;
    document.body.appendChild(t);
    setTimeout(() => t.remove(), 3400);
  }

  function openPendingDB() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open('debrief-offline', 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains('pending')) {
          req.result.createObjectStore('pending', { keyPath: 'id', autoIncrement: true });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function queuePendingEntry(item) {
    const db = await openPendingDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('pending', 'readwrite');
      tx.objectStore('pending').add(item);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  async function replayPendingQueue() {
    if (!sb || !navigator.onLine) return;
    let db;
    try { db = await openPendingDB(); } catch { return; }
    const items = await new Promise((resolve, reject) => {
      const tx = db.transaction('pending', 'readonly');
      const req = tx.objectStore('pending').getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });
    if (!items.length) return;

    let synced = 0;
    for (const item of items) {
      try {
        let audio_url = null;
        if (item.audioBlob) {
          const filename = `${new Date().toISOString().replace(/[:.]/g,'-')}.webm`;
          const { error: upErr } = await sb.storage
            .from('voice-notes')
            .upload(filename, item.audioBlob, { contentType: 'audio/webm' });
          if (upErr) throw upErr;
          audio_url = filename;
        }
        const { data: entry, error } = await sb.from('journal_entries').insert({
          entry_date: item.entry_date,
          transcript: item.transcript || null,
          audio_url
        }).select('id').single();
        if (error) throw error;
        for (const p of item.photos || []) {
          const res = await fetch(p.dataUrl);
          const blob = await res.blob();
          const path = `${entry.id}/${crypto.randomUUID()}.${p.ext || 'jpg'}`;
          const { error: pErr } = await sb.storage
            .from('entry-images')
            .upload(path, blob, { contentType: p.type || 'image/jpeg' });
          if (!pErr) {
            await sb.from('entry_images').insert({ entry_id: entry.id, storage_path: path });
          }
        }
        sb.functions.invoke('extract-entry', { body: { entry_id: entry.id } })
          .then(() => { fetchEntries(); loadLoops(); loadHeatmap(); markGraphDirty(); })
          .catch(console.warn);
        await new Promise((resolve, reject) => {
          const tx = db.transaction('pending', 'readwrite');
          tx.objectStore('pending').delete(item.id);
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
        });
        synced++;
      } catch (e) {
        console.warn('offline replay failed for item', item.id, e);
        break;
      }
    }
    if (synced > 0) {
      showToast(`Synced ${synced} queued entr${synced === 1 ? 'y' : 'ies'}`);
      fetchEntries();
      loadLoops();
      loadTodayRail();
      loadHeatmap();
    }
  }

  function fileToDataUrl(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(file);
    });
  }

  window.addEventListener('online', replayPendingQueue);

  // ---------- Save to Supabase ----------
  saveBtn.addEventListener('click', async ()=>{
    if(!sb){ openModal(); return; }
    const transcript = transcriptEl.value.trim();
    if(!transcript && !audioBlob && !pendingImages.length) return;

    const entryDate = new Date().toLocaleDateString('en-CA');
    saveBtn.disabled = true;
    saveBtn.textContent = 'Saving…';

    try {
      if (!navigator.onLine) throw new TypeError('Offline');
      let audio_url = null;
      if(audioBlob){
        const filename = `${new Date().toISOString().replace(/[:.]/g,'-')}.webm`;
        const { error: upErr } = await sb.storage
          .from('voice-notes')
          .upload(filename, audioBlob, { contentType:'audio/webm' });
        if(!upErr){
          audio_url = filename;
        }
      }

      const { data: entry, error } = await sb.from('journal_entries').insert({
        entry_date: entryDate,
        transcript: transcript || null,
        audio_url
      }).select('id').single();

      if(error){
        recStatus.textContent = 'Save failed: ' + error.message;
      }else{
        await uploadPendingImages(entry.id);
        sb.functions.invoke('extract-entry', { body: { entry_id: entry.id } })
          .then(({ data, error }) => {
            if (error) console.error('extraction failed', error);
            else console.log('extraction done', data);
            fetchEntries();
            loadLoops();
            loadTodayRail();
            loadHeatmap();
            markGraphDirty();
          });
        transcriptEl.value = '';
        audioBlob = null;
        fetchEntries();
        loadTodayRail();
      }
    } catch (e) {
      try {
        const photos = await Promise.all(pendingImages.map(async f => ({
          dataUrl: await fileToDataUrl(f),
          type: f.type,
          ext: f.name.split('.').pop().toLowerCase() || 'jpg',
        })));
        await queuePendingEntry({
          transcript,
          entry_date: entryDate,
          audioBlob: audioBlob || null,
          photos,
        });
        transcriptEl.value = '';
        audioBlob = null;
        pendingImages = [];
        renderImagePreviews();
        showToast('Queued — will sync when back online');
      } catch (qErr) {
        recStatus.textContent = 'Save failed: ' + (e.message || e);
      }
    } finally {
      saveBtn.textContent = 'Save entry';
      updateSaveState();
    }
  });

  // ---------- Load & render log ----------
  const logEl = document.getElementById('log');
  const logCountEl = document.getElementById('logCount');

  async function fetchEntries(){
    if(!sb) return;
    const { data, error } = await sb
      .from('journal_entries')
      .select('*')
      .order('created_at', {ascending:false})
      .limit(100);

    if(error){
      logEl.innerHTML = `<p class="load-err">Could not load entries: ${error.message}</p>`;
      return;
    }
    if(!data || data.length===0){
      logEl.innerHTML = `<p class="empty">No entries yet. Hit record and tell today what happened.</p>`;
      logCountEl.textContent = '';
      return;
    }
    logCountEl.textContent = `${data.length} entr${data.length===1?'y':'ies'}`;
    const entryIds = data.map(row=>row.id);
    // fetch images for these entries
    const { data: imageRows, error: imgErr } = await sb
      .from('entry_images')
      .select('entry_id, storage_path')
      .in('entry_id', entryIds);

    if(imgErr) console.error('Could not load entry images:', imgErr);

    const paths = (imageRows || []).map(r=>r.storage_path);
    const signedByPath = {};
    if(paths.length){
      const {data: signed} = await sb.storage.from('entry-images')
      .createSignedUrls(paths, 3600);
      (signed || []).forEach(s=>{
        if (s.signedUrl) signedByPath[s.path] = s.signedUrl;
      });
    }

    const imagesByEntry = {};
    (imageRows || []).forEach(r=>{
      const url = signedByPath[r.storage_path];
      if(!url) return;
      (imagesByEntry[r.entry_id] ||= []).push(url);
    });

    const { data: extractionRows } = await sb
      .from('extractions')
      .select('*')
      .in('entry_id', entryIds);
    const extractionByEntry = {};
    (extractionRows || []).forEach(r => { extractionByEntry[r.entry_id] = r; });

    const parseAudioPath = (u) => u.includes('/voice-notes/')
      ? decodeURIComponent(u.split('/voice-notes/')[1])
      : u;
    const audioPaths = data
      .map(e => e.audio_url)
      .filter(Boolean)
      .map(parseAudioPath);
    const signedAudioByPath = new Map();
    if (audioPaths.length) {
      const { data: signedAudio } = await sb.storage
        .from('voice-notes').createSignedUrls(audioPaths, 3600);
      (signedAudio || []).forEach(s => {
        if (s.signedUrl) signedAudioByPath.set(s.path, s.signedUrl);
      });
    }

    const audioByEntry = {};
    for (const row of data) {
      if (row.audio_url) {
        audioByEntry[row.id] = signedAudioByPath.get(parseAudioPath(row.audio_url)) || null;
      }
    }

    window._logCache = { entries: data, extractionByEntry, imagesByEntry, audioByEntry };
    renderLog();
    renderRecentEntries(data, extractionByEntry);
  }

  const ENERGY_LABEL = ['', 'Drained', 'Low', 'Steady', 'Good', 'Flying'];
  const CHIP_COLORS = { people: '#e07a5f', places: '#81b29a', projects: '#f2cc8f', topics: '#6d8ea0' };
  let activeLogFilter = 'all';

  function entryCard(row, ex, imgs, audioSrc) {
    const chips = [];
    if (ex) for (const type of ['people', 'places', 'projects', 'topics'])
      for (const label of ex[type] || [])
        chips.push(`<span class="chip"><span class="chip-dot" style="background:${CHIP_COLORS[type]}"></span>${escapeHtml(label)}</span>`);

    const meta = [
      row.audio_url ? '<span class="meta-item">🎙 voice</span>' : '',
      imgs.length ? `<span class="meta-item">🖼 ${imgs.length} photo${imgs.length > 1 ? 's' : ''}</span>` : '',
      ex?.open_loops?.length ? `<span class="meta-item amber">↻ ${ex.open_loops.length} open loop${ex.open_loops.length > 1 ? 's' : ''}</span>` : '',
    ].filter(Boolean).join('');

    const moodPart = ex?.mood ? ` · ${escapeHtml(ex.mood)}` : '';
    const energyPart = ex?.energy && ENERGY_LABEL[ex.energy] ? ` · ${ENERGY_LABEL[ex.energy]} energy` : '';
    const titleText = ex?.summary || row.audio_transcript || row.transcript || '(no transcript)';
    const bodyText = row.audio_transcript || row.transcript || '';
    const imgsHtml = imgs.length
      ? `<div class="entry-images">${imgs.map(u => `<img class="entry-img" loading="lazy" src="${u}" alt="Entry photo">`).join('')}</div>`
      : '';

    return `
    <article class="entry-card" id="entry-${row.id}" data-entry-date="${row.entry_date}">
      <button class="entry-head" type="button" onclick="this.parentElement.classList.toggle('open')">
        <span class="entry-meta-line">${row.entry_date}${moodPart}${energyPart}</span>
        <span class="entry-title">${escapeHtml(titleText)}</span>
        ${chips.length ? `<span class="chip-row">${chips.join('')}</span>` : ''}
        ${meta ? `<span class="meta-row">${meta}</span>` : ''}
      </button>
      <div class="entry-body">
        ${bodyText ? `<p>${escapeHtml(bodyText)}</p>` : ''}
        ${audioSrc ? `<audio controls preload="none" src="${audioSrc}"></audio>` : ''}
        ${imgsHtml}
      </div>
    </article>`;
  }

  const logFilterEl = document.getElementById('logFilter');
  const logFiltersEl = document.getElementById('logFilters');

  function renderLog() {
    if (!window._logCache) return;
    const { entries, extractionByEntry, imagesByEntry, audioByEntry } = window._logCache;
    const q = logFilterEl ? logFilterEl.value.trim().toLowerCase() : '';

    const visible = entries.filter(row => {
      const ex = extractionByEntry[row.id];
      const imgs = imagesByEntry[row.id] || [];
      if (activeLogFilter === 'voice' && !row.audio_url) return false;
      if (activeLogFilter === 'photos' && !imgs.length) return false;
      if (activeLogFilter === 'loops' && !ex?.open_loops?.length) return false;
      if (!q) return true;
      const hay = [
        row.entry_date, row.transcript, row.audio_transcript,
        ex?.summary, ...(ex?.people || []), ...(ex?.places || []),
        ...(ex?.projects || []), ...(ex?.topics || [])
      ].filter(Boolean).join(' ').toLowerCase();
      return hay.includes(q);
    });

    let html = '', lastMonth = '';
    for (const row of visible) {
      const month = new Date(row.entry_date + 'T12:00')
        .toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
      if (month !== lastMonth) { html += `<h3 class="month-head">${month}</h3>`; lastMonth = month; }
      html += entryCard(row, extractionByEntry[row.id], imagesByEntry[row.id] || [], audioByEntry[row.id] || null);
    }
    logEl.innerHTML = html || '<p class="empty-note">No entries match.</p>';
    logCountEl.textContent = visible.length === entries.length
      ? `${entries.length} entr${entries.length === 1 ? 'y' : 'ies'}`
      : `${visible.length} of ${entries.length}`;
  }

  if (logFiltersEl) {
    logFiltersEl.addEventListener('click', e => {
      const btn = e.target.closest('button');
      if (!btn) return;
      logFiltersEl.querySelectorAll('button').forEach(b => b.classList.toggle('active', b === btn));
      activeLogFilter = btn.dataset.filter;
      renderLog();
    });
  }
  if (logFilterEl) logFilterEl.addEventListener('input', renderLog);

  function renderRecentEntries(data, extractionByEntry){
    const section = document.getElementById('recentSection');
    const container = document.getElementById('recentEntries');
    if (!section || !container) return;
    const recent = (data || []).slice(0, 3);
    if (!recent.length) {
      section.hidden = true;
      return;
    }
    section.hidden = false;
    container.innerHTML = recent.map(row => {
      const x = extractionByEntry[row.id];
      const preview = x?.summary || row.audio_transcript || row.transcript || '(voice / photo entry)';
      return `<button type="button" class="recent-item" data-entry="${row.id}">
        <span class="recent-date">${row.entry_date}</span>
        <span class="recent-text">${escapeHtml(preview)}</span>
      </button>`;
    }).join('');
    container.querySelectorAll('.recent-item').forEach(btn => {
      btn.addEventListener('click', () => scrollToEntry(btn.dataset.entry));
    });
  }

  function escapeHtml(s){
    return s.replace(/[&<>"']/g, c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  }

  // ---------- Lightbox ----------
  const lightbox = document.getElementById('lightbox');
  const lightboxImg = document.getElementById('lightboxImg');
  const lightboxClose = document.getElementById('lightboxClose');
  const lightboxPrev = document.getElementById('lightboxPrev');
  const lightboxNext = document.getElementById('lightboxNext');
  const lightboxCounter = document.getElementById('lightboxCounter');

  let lightboxImages = [];
  let lightboxIndex = 0;

  function renderLightbox(){
    if(!lightboxImages.length) return;
    lightboxImg.src = lightboxImages[lightboxIndex];
    const hasMultiple = lightboxImages.length > 1;
    lightboxPrev.hidden = !hasMultiple;
    lightboxNext.hidden = !hasMultiple;
    lightboxCounter.hidden = !hasMultiple;
    if(hasMultiple){
      lightboxCounter.textContent = `${lightboxIndex + 1} / ${lightboxImages.length}`;
    }
  }

  function openLightbox(images, index){
    lightboxImages = images;
    lightboxIndex = index;
    renderLightbox();
    lightbox.classList.add('open');
    lightbox.setAttribute('aria-hidden', 'false');
  }

  function stepLightbox(delta){
    if(lightboxImages.length <= 1) return;
    lightboxIndex = (lightboxIndex + delta + lightboxImages.length) % lightboxImages.length;
    renderLightbox();
  }

  function closeLightbox(){
    lightbox.classList.remove('open');
    lightbox.setAttribute('aria-hidden', 'true');
    lightboxImg.src = '';
    lightboxImages = [];
    lightboxIndex = 0;
  }

  document.addEventListener('click', (e)=>{
    const img = e.target.closest('.entry-img, #imagePreview img');
    if(!img || !img.src) return;

    let groupImgs;
    if(img.closest('#imagePreview')){
      groupImgs = Array.from(document.querySelectorAll('#imagePreview img'));
    }else{
      const entryDate = img.closest('.entry')?.dataset.entryDate;
      if(entryDate){
        groupImgs = Array.from(document.querySelectorAll(`[data-entry-date="${entryDate}"] .entry-img`));
      }else{
        groupImgs = [img];
      }
    }
    const urls = groupImgs.map(el => el.src);
    const startIndex = Math.max(0, groupImgs.indexOf(img));
    openLightbox(urls, startIndex);
  });

  lightboxPrev.addEventListener('click', (e)=>{ e.stopPropagation(); stepLightbox(-1); });
  lightboxNext.addEventListener('click', (e)=>{ e.stopPropagation(); stepLightbox(1); });
  lightboxClose.addEventListener('click', closeLightbox);
  lightbox.addEventListener('click', (e)=>{
    if(e.target === lightbox) closeLightbox();
  });
  document.addEventListener('keydown', (e)=>{
    if(!lightbox.classList.contains('open')) return;
    if(e.key === 'Escape') closeLightbox();
    else if(e.key === 'ArrowLeft') stepLightbox(-1);
    else if(e.key === 'ArrowRight') stepLightbox(1);
  });

  // ---------- View / tab navigation ----------
  const VALID_VIEWS = ['today', 'ask', 'map', 'log', 'month'];
  const appWrap = document.getElementById('appWrap');
  const tabButtons = document.querySelectorAll('.tab[data-view]');
  const viewPanels = document.querySelectorAll('.view[data-view-panel]');
  let currentView = 'today';
  let graphDirty = true;
  let monthLoaded = false;

  function markGraphDirty(){
    graphDirty = true;
    if (currentView === 'map') {
      loadGraph();
    }
  }

  function setView(name, updateHash = true){
    if (!VALID_VIEWS.includes(name)) name = 'today';
    currentView = name;
    tabButtons.forEach(btn => {
      const active = btn.dataset.view === name;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    viewPanels.forEach(panel => {
      panel.classList.toggle('active', panel.dataset.viewPanel === name);
    });
    if (appWrap) appWrap.classList.toggle('wide', name === 'map' || name === 'today' || name === 'month');
    if (updateHash && location.hash !== '#' + name) {
      history.replaceState(null, '', '#' + name);
    }
    if (name === 'map') {
      requestAnimationFrame(() => {
        if (graphDirty) {
          loadGraph();
        } else if (graphNetwork) {
          graphNetwork.redraw();
          graphNetwork.fit({ animation: false });
        }
      });
    }
    if (name === 'month' && !monthLoaded) {
      monthLoaded = true;
      loadMonth();
    }
  }

  tabButtons.forEach(btn => {
    btn.addEventListener('click', () => setView(btn.dataset.view));
  });
  const viewAllLogBtn = document.getElementById('viewAllLogBtn');
  if (viewAllLogBtn) viewAllLogBtn.addEventListener('click', () => setView('log'));
  window.addEventListener('hashchange', () => {
    const hashView = location.hash.replace('#', '');
    if (VALID_VIEWS.includes(hashView)) setView(hashView, false);
  });

  // ---------- Ask Debrief ----------
  const askInput = document.getElementById('askInput');
  const askBtn = document.getElementById('askBtn');
  const askAnswer = document.getElementById('askAnswer');
  const askSources = document.getElementById('askSources');
  const askPrompts = document.getElementById('askPrompts');

  function renderAnswer(text) {
    // escape first, then apply the little markdown Gemini emits
    const lines = escapeHtml(text).split('\n').map(line => {
      const trimmed = line.trim();
      const heading = trimmed.match(/^\*\*(.+?)\*\*$/);
      if (heading) return `<h3>${heading[1]}</h3>`;
      return line
        .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
        .replace(/^\* /, '• ');
    });
    return lines.join('<br>').replace(/(<\/h3>)<br>|<br>(<h3>)/g, '$1$2');
  }

  let lastAsk = null; // { question, answer }

  async function askDebrief() {
    if (!sb) { openModal(); return; }
    const question = askInput.value.trim();
    if (!question) return;
    askBtn.disabled = true;
    askBtn.innerHTML = '<span class="material-symbols-outlined" aria-hidden="true">hourglass_top</span>';
    askAnswer.innerHTML = '';
    askSources.innerHTML = '';
    if (askPrompts) askPrompts.hidden = true;
    try {
      const { data, error } = await sb.functions.invoke('ask-debrief', {
        body: { question, previous: lastAsk },
      });
      if (error) throw error;
      lastAsk = { question, answer: data.answer };
      askAnswer.innerHTML = renderAnswer(data.answer);
      askSources.innerHTML = (data.sources || []).map(s =>
        `<button type="button" class="chip source-chip" data-entry="${s.entry_id}" title="${escapeHtml(s.summary || '')}"><span class="material-symbols-outlined" aria-hidden="true">calendar_today</span>${s.entry_date}</button>`
      ).join('');
      askSources.querySelectorAll('.source-chip').forEach(chip => {
        chip.addEventListener('click', () => scrollToEntry(chip.dataset.entry));
      });
    } catch (e) {
      console.error('ask failed', e);
      askAnswer.textContent = 'Something went wrong — check the console.';
      if (askPrompts) askPrompts.hidden = false;
    } finally {
      askBtn.disabled = false;
      askBtn.innerHTML = '<span class="material-symbols-outlined" aria-hidden="true">arrow_upward</span>';
    }
  }

  askBtn.addEventListener('click', askDebrief);
  askInput.addEventListener('keydown', e => { if (e.key === 'Enter') askDebrief(); });
  document.querySelectorAll('.suggest').forEach(btn => {
    btn.addEventListener('click', () => {
      askInput.value = btn.textContent;
      askDebrief();
    });
  });

  // ---------- Map of my days ----------
  const TYPE_COLORS = {
    people: '#e07a5f', places: '#81b29a',
    projects: '#f2cc8f', topics: '#6d8ea0',
  };
  let graphNetwork = null;
  let graphMode = 'readable';
  let graphRows = null;
  let nodeRank = new Map();   // id -> rank index
  let labelBucket = -1;
  let nodesDS = null;
  let nodeLabelById = new Map();
  const hiddenTypes = new Set();

  function focusNode(id) {
    if (!graphNetwork || !nodesDS) return;
    const keep = new Set([id, ...graphNetwork.getConnectedNodes(id)]);
    nodesDS.update([...nodeRank.keys()].map(nid => ({
      id: nid,
      opacity: keep.has(nid) ? 1 : 0.15,
    })));
  }

  function clearFocus() {
    if (!nodesDS) return;
    nodesDS.update([...nodeRank.keys()].map(nid => ({ id: nid, opacity: 1 })));
  }

  document.querySelectorAll('#mapLegend .legend-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const type = btn.dataset.type;
      if (hiddenTypes.has(type)) hiddenTypes.delete(type);
      else hiddenTypes.add(type);
      btn.classList.toggle('is-hidden', hiddenTypes.has(type));
      buildGraph();
    });
  });

  const graphSearchEl = document.getElementById('graphSearch');
  if (graphSearchEl) {
    graphSearchEl.addEventListener('keydown', e => {
      if (e.key !== 'Enter') return;
      const q = graphSearchEl.value.trim().toLowerCase();
      if (!q || !graphNetwork) return;
      let matchId = null;
      for (const [id, label] of nodeLabelById.entries()) {
        if (label.toLowerCase().includes(q)) { matchId = id; break; }
      }
      if (!matchId) return;
      graphNetwork.focus(matchId, { scale: 1.2, animation: { duration: 600, easingFunction: 'easeInOutQuad' } });
      graphNetwork.selectNodes([matchId]);
      focusNode(matchId);
    });
  }

  function applyLabelBucket(scale) {
    if (!nodesDS) return;
    const bucket = scale < 0.55 ? 0 : scale < 0.9 ? 1 : 2;
    if (bucket === labelBucket) return;
    labelBucket = bucket;

    const updates = [];
    nodeRank.forEach((rank, id) => {
      let size = 0, alpha = 0;
      if (bucket === 2)      { size = rank < 15 ? 14 : rank < 40 ? 11 : 9;  alpha = rank < 15 ? 1 : rank < 40 ? 0.7 : 0.5; }
      else if (bucket === 1) { size = rank < 15 ? 14 : rank < 40 ? 11 : 0;  alpha = rank < 15 ? 1 : 0.7; }
      else                   { size = rank < 12 ? 13 : 0;                    alpha = 1; }

      updates.push({
        id,
        font: {
          size,
          color: `rgba(237,228,211,${alpha})`,
          strokeWidth: 3,
          strokeColor: graphMode === 'cosmos' ? '#050607' : '#0d0f14',
          face: 'Inter, system-ui, sans-serif',
        },
      });
    });
    nodesDS.update(updates);
  }

  const modeReadableBtn = document.getElementById('modeReadable');
  const modeCosmosBtn = document.getElementById('modeCosmos');

  function setGraphMode(mode) {
    graphMode = mode;
    if (modeReadableBtn) modeReadableBtn.classList.toggle('active', mode === 'readable');
    if (modeCosmosBtn) modeCosmosBtn.classList.toggle('active', mode === 'cosmos');
    const container = document.getElementById('graph');
    if (container) container.classList.toggle('cosmos', mode === 'cosmos');
    buildGraph();
  }

  if (modeReadableBtn) modeReadableBtn.addEventListener('click', () => setGraphMode('readable'));
  if (modeCosmosBtn) modeCosmosBtn.addEventListener('click', () => setGraphMode('cosmos'));

  function scrollToEntry(entryId) {
    setView('log');
    requestAnimationFrame(() => {
      let target = document.getElementById('entry-' + entryId);
      if (!target && window._logCache) {
        activeLogFilter = 'all';
        if (logFiltersEl) {
          logFiltersEl.querySelectorAll('button').forEach(b =>
            b.classList.toggle('active', b.dataset.filter === 'all'));
        }
        if (logFilterEl) logFilterEl.value = '';
        renderLog();
        target = document.getElementById('entry-' + entryId);
      }
      if (!target) return;
      target.classList.add('open', 'highlight');
      target.scrollIntoView({ behavior: 'smooth', block: 'center' });
      target.classList.remove('entry-highlight');
      void target.offsetWidth;
      target.classList.add('entry-highlight');
      setTimeout(() => target.classList.remove('entry-highlight', 'highlight'), 2400);
    });
  }

  async function loadGraph() {
    if (!sb || typeof vis === 'undefined') return;
    graphDirty = false;

    const { data, error } = await sb
      .from('extractions')
      .select('entry_id, summary, people, places, projects, topics, journal_entries(entry_date)');
    if (error) { console.error('graph load failed', error); return; }

    graphRows = data || [];
    buildGraph();
  }

  function buildGraph() {
    if (!graphRows || typeof vis === 'undefined') return;
    const container = document.getElementById('graph');
    if (!container) return;

    const isCosmos = graphMode === 'cosmos';
    const detail = document.getElementById('graphDetail');
    if (detail) detail.innerHTML = '';

    const nodes = new Map();   // key -> {id, label, type, count, entries:[]}
    const edgeCounts = new Map();
    const entryById = new Map();
    const entryLinks = [];

    const ALIASES = {
      'krish': 'Krish Patil',
      'anmol': null,
      'anmol pandey': null,   // never a node
    };
    const TYPE_ORDER = ['people', 'places', 'topics', 'projects']; // topics before projects so LangChain lands as topic
    function canonical(raw) {
      const trimmed = raw.trim();
      if (!trimmed) return null;
      const key = trimmed.toLowerCase();
      return key in ALIASES ? ALIASES[key] : trimmed;
    }

    for (const row of graphRows) {
      const seen = [];
      const entryDate = row.journal_entries?.entry_date || '';
      entryById.set('entry:' + row.entry_id, {
        id: row.entry_id,
        date: entryDate,
        summary: row.summary || '',
      });

      for (const type of TYPE_ORDER) {
        if (hiddenTypes.has(type)) continue;
        for (const raw of row[type] || []) {
          const name = canonical(raw);
          if (!name) continue;
          const key = name.toLowerCase();
          if (!nodes.has(key)) nodes.set(key, { id: key, label: name, type, count: 0, entries: [] });
          const n = nodes.get(key);
          if (!seen.includes(key)) {
            n.count++;
            n.entries.push({ id: row.entry_id, date: entryDate, summary: row.summary });
            seen.push(key);
            entryLinks.push({ entityId: key, entryId: 'entry:' + row.entry_id, type: n.type });
          }
        }
      }
      // co-occurrence edges: every pair in the same entry
      for (let i = 0; i < seen.length; i++)
        for (let j = i + 1; j < seen.length; j++) {
          const k = [seen[i], seen[j]].sort().join('|');
          edgeCounts.set(k, (edgeCounts.get(k) || 0) + 1);
        }
    }

    const sorted = [...nodes.values()].sort((a, b) => b.count - a.count);
    const kept = isCosmos ? sorted : sorted.slice(0, 80);
    const keptIds = new Set(kept.map(n => n.id));
    const maxCount = Math.max(1, ...kept.map(n => n.count));
    nodeRank.clear();
    nodeLabelById.clear();

    const nodeItems = kept.map((n, i) => {
      nodeRank.set(n.id, i);
      nodeLabelById.set(n.id, n.label);
      const entityColor = TYPE_COLORS[n.type];
      if (isCosmos) {
        return {
          id: n.id,
          label: n.label,
          size: 2 + 7 * Math.sqrt(n.count / maxCount),
          borderWidth: 0,
          color: {
            background: entityColor,
            border: 'transparent',
            highlight: { background: entityColor, border: '#f3efe6' },
            hover: { background: entityColor, border: '#f3efe6' },
          },
          shadow: { enabled: true, color: entityColor, size: 22, x: 0, y: 0 },
          font: {
            size: i < 12 ? 12 : 0,
            color: '#ede4d3',
            strokeWidth: 4,
            strokeColor: '#050607',
            face: 'Inter, system-ui, sans-serif',
          },
          title: `${n.type} · mentioned ${n.count}×`,
        };
      }
      const tier = i < 15 ? 1 : i < 40 ? 2 : 3;
      return {
        id: n.id,
        label: n.label,
        size: 6 + 16 * Math.sqrt(n.count / maxCount),
        color: {
          background: entityColor,
          border: '#0d0f14',
          highlight: { background: entityColor, border: '#f3efe6' },
          hover: { background: entityColor, border: '#f3efe6' },
        },
        font: {
          size: tier === 1 ? 14 : tier === 2 ? 11 : 9,
          color: tier === 1 ? '#ede4d3'
               : tier === 2 ? 'rgba(237,228,211,0.7)'
               : 'rgba(237,228,211,0.45)',
          strokeWidth: 3,
          strokeColor: '#0d0f14',
          face: 'Inter, system-ui, sans-serif',
        },
        title: `${n.type} · mentioned ${n.count}×`,
      };
    });

    const edgeItems = [];
    if (isCosmos) {
      for (const [starId, info] of entryById.entries()) {
        nodeItems.push({
          id: starId,
          label: '',
          shape: 'dot',
          size: 3.5,
          borderWidth: 0,
          color: { background: 'rgba(237,228,211,0.55)', border: 'transparent' },
          shadow: { enabled: true, color: 'rgba(237,228,211,0.35)', size: 8, x: 0, y: 0 },
          title: `[${info.date}] ${info.summary}`.slice(0, 120),
        });
      }
      for (const link of entryLinks) {
        edgeItems.push({
          from: link.entityId,
          to: link.entryId,
          width: 0.5,
          color: { color: TYPE_COLORS[link.type], opacity: 0.22 },
          smooth: { type: 'curvedCW', roundness: 0.25 },
        });
      }
      for (const [k] of edgeCounts.entries()) {
        const [a, b] = k.split('|');
        if (!keptIds.has(a) || !keptIds.has(b)) continue;
        edgeItems.push({
          from: a,
          to: b,
          width: 0.4,
          color: { color: '#d6c7b2', opacity: 0.08 },
          smooth: { type: 'curvedCW', roundness: 0.15 },
        });
      }
    } else {
      let filteredEdges = [...edgeCounts.entries()]
        .filter(([k]) => { const [a, b] = k.split('|'); return keptIds.has(a) && keptIds.has(b); });
      if (filteredEdges.length > 250) {
        filteredEdges = filteredEdges.filter(([, w]) => w > 1);
      }
      const maxWeight = Math.max(1, ...filteredEdges.map(([, w]) => w));
      for (const [k, w] of filteredEdges) {
        const [a, b] = k.split('|');
        edgeItems.push({
          from: a,
          to: b,
          width: 0.5 + 2 * (w / maxWeight),
          color: { color: '#d6c7b2', opacity: 0.08 + 0.37 * (w / maxWeight) },
          smooth: { type: 'curvedCW', roundness: 0.15 },
        });
      }
    }

    if (graphNetwork) graphNetwork.destroy();
    nodesDS = new vis.DataSet(nodeItems);
    graphNetwork = new vis.Network(
      container,
      { nodes: nodesDS, edges: new vis.DataSet(edgeItems) },
      {
        nodes: {
          shape: 'dot',
          borderWidth: isCosmos ? 0 : 1.5,
        },
        edges: {
          smooth: { type: 'curvedCW', roundness: isCosmos ? 0.25 : 0.15 },
        },
        interaction: { hover: true, tooltipDelay: 120 },
        physics: {
          solver: 'forceAtlas2Based',
          forceAtlas2Based: {
            gravitationalConstant: isCosmos ? -35 : -60,
            springLength: isCosmos ? 90 : 140,
            springConstant: 0.04,
            damping: 0.5,
          },
          stabilization: { iterations: 250 },
        },
      }
    );

    graphNetwork.on('zoom', params => applyLabelBucket(params.scale));
    graphNetwork.on('hoverNode', ({ node }) => {
      if (nodeRank.has(node)) focusNode(node);
    });
    graphNetwork.on('blurNode', () => clearFocus());
    labelBucket = -1;
    applyLabelBucket(graphNetwork.getScale());

    graphNetwork.once('stabilizationIterationsDone', () => {
      graphNetwork.setOptions({ physics: false });
      applyLabelBucket(graphNetwork.getScale());
    });

    const byId = new Map(kept.map(n => [n.id, n]));
    graphNetwork.on('click', params => {
      const detailEl = document.getElementById('graphDetail');
      if (!params.nodes.length) { detailEl.innerHTML = ''; clearFocus(); return; }
      const clickedId = params.nodes[0];
      if (clickedId.startsWith('entry:')) {
        const info = entryById.get(clickedId);
        if (!info) return;
        detailEl.innerHTML = `<div class="graph-entry"><a href="#" data-entry="${info.id}">[${info.date}]</a>${escapeHtml(info.summary)}</div>`;
      } else {
        const n = byId.get(clickedId);
        if (!n) return;
        detailEl.innerHTML =
          `<div><strong>${escapeHtml(n.label)}</strong><span class="graph-meta">${n.type} · ${n.count}×</span></div>` +
          n.entries.map(e =>
            `<div class="graph-entry"><a href="#" data-entry="${e.id}">[${e.date}]</a>${escapeHtml(e.summary || '')}</div>`
          ).join('');
      }
      detailEl.querySelectorAll('a[data-entry]').forEach(a =>
        a.addEventListener('click', ev => {
          ev.preventDefault();
          scrollToEntry(a.dataset.entry);
        }));
    });
  }

  // ---------- Timeline heatmap ----------
  const ENERGY_COLORS = ['rgba(243,239,230,0.08)', '#f4a261', '#e9c46a', '#a7c957', '#6a994e', '#386641'];

  async function loadHeatmap() {
    if (!sb) return;
    const heatmap = document.getElementById('heatmap');
    const detail = document.getElementById('heatmapDetail');
    if (!heatmap) return;

    const { data, error } = await sb
      .from('extractions')
      .select('entry_id, energy, mood, summary, journal_entries(entry_date)');
    if (error) { console.error('heatmap failed', error); return; }

    const cutoff = new Date(Date.now() - 182 * 864e5).toISOString().slice(0, 10);
    const recent = (data || []).filter(r => r.journal_entries?.entry_date && r.journal_entries.entry_date >= cutoff);
    const subEl = document.getElementById('heatmapSub');
    if (subEl) {
      subEl.textContent = `${recent.length} reflections in the last 26 weeks`;
    }

    const byDate = new Map();
    for (const row of data || []) {
      const d = row.journal_entries?.entry_date;
      if (d) byDate.set(d, row);
    }

    const today = new Date(); today.setHours(0, 0, 0, 0);
    const todayIso = today.toLocaleDateString('en-CA');
    const start = new Date(today);
    start.setDate(start.getDate() - start.getDay() - 25 * 7); // Sunday, 26 weeks back

    heatmap.innerHTML = '';

    for (let d = new Date(start); d <= today; d.setDate(d.getDate() + 1)) {
      const iso = d.toLocaleDateString('en-CA'); // YYYY-MM-DD local
      const row = byDate.get(iso);
      const cell = document.createElement('div');
      cell.className = 'hm-cell' + (row ? ' has-entry' : '') + (iso === todayIso ? ' today' : '');
      if (row) {
        cell.style.background = ENERGY_COLORS[row.energy ?? 3];
        cell.title = `${iso} · energy ${row.energy ?? '?'}/5 · ${row.mood ?? ''}`;
        cell.addEventListener('click', () => {
          detail.innerHTML = `<strong>[${iso}]</strong>${escapeHtml(row.summary || '')}`;
          scrollToEntry(row.entry_id);
        });
      } else {
        cell.title = iso + ' · no entry';
      }
      heatmap.appendChild(cell);
    }
  }

  // ---------- Today "Month in review" moments card ----------
  async function loadMonthMoments() {
    if (!sb) return;
    const mCard = document.getElementById('monthMomentsCard');
    const mTitle = document.getElementById('monthMomentsTitle');
    const mList = document.getElementById('monthMomentsList');
    if (mCard && mList) {
      const now = new Date();
      const y = now.getFullYear(), m = now.getMonth();
      const lastDay = new Date(y, m + 1, 0).getDate();
      const inLastWeek = now.getDate() > lastDay - 7;
      mCard.hidden = !inLastWeek;
      if (inLastWeek) {
        const monthName = now.toLocaleDateString('en-IN', { month: 'long' });
        if (mTitle) mTitle.textContent = `Memorable moments — ${monthName}`;
        const first = `${y}-${String(m + 1).padStart(2, '0')}-01`;
        const last = `${y}-${String(m + 1).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
        const [metaRes, entRes, imgRes] = await Promise.all([
          sb.from('day_meta').select('log_date, memorable_moment').gte('log_date', first).lte('log_date', last),
          sb.from('journal_entries').select('id, entry_date, transcript, audio_transcript').gte('entry_date', first).lte('entry_date', last),
          sb.from('entry_images').select('entry_id, caption, journal_entries!inner(entry_date)')
            .gte('journal_entries.entry_date', first).lte('journal_entries.entry_date', last).not('caption', 'is', null),
        ]);
        const byDay = new Map();
        const firstSentence = (t) => {
          const clean = t.replace(/\s+/g, ' ').trim();
          const s = clean.split(/(?<=[.!?])\s/)[0];
          return s.length > 90 ? s.slice(0, 90) + '…' : s;
        };
        for (const img of imgRes.data || []) {
          const d = img.journal_entries?.entry_date;
          if (d && img.caption && !byDay.has(d)) {
            byDay.set(d, { entryId: img.entry_id, text: `📷 ${img.caption}` });
          }
        }
        for (const e of entRes.data || []) {
          const raw = (e.audio_transcript || e.transcript || '').trim();
          if (raw) byDay.set(e.entry_date, { entryId: e.id, text: firstSentence(raw) });
        }
        for (const dm of metaRes.data || []) {
          if (dm.memorable_moment && dm.log_date) {
            const existing = byDay.get(dm.log_date);
            byDay.set(dm.log_date, { entryId: existing?.entryId || null, text: dm.memorable_moment });
          }
        }
        const sortedDays = [...byDay.entries()].sort((a, b) => a[0].localeCompare(b[0]));
        mList.innerHTML = sortedDays.length
          ? sortedDays.map(([d, info]) => {
              const dd = d.slice(8, 10);
              return `<button type="button" class="moment-row" ${info.entryId ? `data-entry="${info.entryId}"` : ''}>
                <b>${dd}</b><span>${escapeHtml(info.text)}</span></button>`;
            }).join('')
          : '<p class="memory-empty">No moments logged this month yet.</p>';
        mList.querySelectorAll('button[data-entry]').forEach(btn => {
          btn.addEventListener('click', () => scrollToEntry(btn.dataset.entry));
        });
      }
    }
  }

  // ---------- Month view (habit tracker) ----------
  let monthState = { habits: [], logs: new Map() };
  let monthCursor = new Date();
  monthCursor.setDate(1);

  document.getElementById('monthPrev')?.addEventListener('click', () => {
    monthCursor.setMonth(monthCursor.getMonth() - 1);
    loadMonth();
  });
  document.getElementById('monthNext')?.addEventListener('click', () => {
    monthCursor.setMonth(monthCursor.getMonth() + 1);
    loadMonth();
  });
  document.getElementById('monthToday')?.addEventListener('click', () => {
    monthCursor = new Date();
    monthCursor.setDate(1);
    loadMonth();
  });

  async function loadMonth() {
    if (!sb) { monthLoaded = false; return; }
    const y = monthCursor.getFullYear();
    const m = monthCursor.getMonth();
    const first = `${y}-${String(m + 1).padStart(2, '0')}-01`;
    const lastDay = new Date(y, m + 1, 0).getDate();
    const last = `${y}-${String(m + 1).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;

    const [habitsRes, logsRes] = await Promise.all([
      sb.from('habits').select('*').eq('active', true).order('sort'),
      sb.from('habit_logs').select('*').gte('log_date', first).lte('log_date', last),
    ]);

    monthState.habits = habitsRes.data || [];
    monthState.logs = new Map((logsRes.data || []).map(l => [`${l.habit_id}|${l.log_date}`, l.status]));

    const monthLabel = monthCursor.toLocaleDateString('en-IN', { month: 'long', year: 'numeric' });
    const titleEl = document.getElementById('monthTitle');
    if (titleEl) titleEl.textContent = monthLabel;

    renderHabitChips();
    renderMonthGrid(y, m, lastDay);
    renderReview(y, m);
  }

  function renderHabitChips() {
    const chipsEl = document.getElementById('habitChips');
    if (!chipsEl) return;
    chipsEl.innerHTML = monthState.habits.map(h =>
      `<span class="habit-chip ${h.kind || 'positive'}">${escapeHtml(h.name)}
         <button type="button" data-remove="${h.id}" title="Remove">×</button></span>`).join('');
    chipsEl.querySelectorAll('[data-remove]').forEach(b =>
      b.addEventListener('click', () => removeHabit(b.dataset.remove)));
  }

  function renderMonthGrid(y, m, lastDay) {
    const grid = document.getElementById('monthGrid');
    if (!grid) return;
    const todayStr = new Date().toLocaleDateString('en-CA');

    const head = `<div class="mg-head mg-date">Date</div>` +
      monthState.habits.map(h =>
        `<div class="mg-head mg-habit ${h.kind || 'positive'}" title="${escapeHtml(h.name)}">${escapeHtml(h.name)}</div>`
      ).join('');

    let rows = '';
    for (let d = 1; d <= lastDay; d++) {
      const dateStr = `${y}-${String(m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
      const isToday = dateStr === todayStr;
      const isFuture = dateStr > todayStr;

      const cells = monthState.habits.map(h => {
        const st = monthState.logs.get(`${h.id}|${dateStr}`) || '';
        const kind = h.kind || 'positive';
        return `<button type="button" class="mg-cell ${st} ${kind}${isToday ? ' today-row' : ''}${isFuture ? ' future' : ''}"
          data-habit="${h.id}" data-date="${dateStr}" ${isFuture ? 'disabled' : ''}
          aria-label="${escapeHtml(h.name)} ${dateStr} ${st || 'blank'}">
          ${st === 'done' ? '✓' : st === 'missed' ? '✕' : ''}</button>`;
      }).join('');
      rows += `<div class="mg-date ${isToday ? 'today' : ''}">${d}</div>${cells}`;
    }

    grid.style.setProperty('--habits', monthState.habits.length);
    grid.innerHTML = head + rows;
    grid.querySelectorAll('.mg-cell:not(:disabled)').forEach(c =>
      c.addEventListener('click', () => toggleHabit(c.dataset.habit, c.dataset.date)));
  }

  function renderReview(y, m) {
    const strip = document.getElementById('reviewStrip');
    const textEl = document.getElementById('reviewText');
    if (!strip || !textEl) return;
    const realNow = new Date();
    const isCurrentMonth = y === realNow.getFullYear() && m === realNow.getMonth();
    strip.hidden = !isCurrentMonth;
    if (!isCurrentMonth) return;

    const yest = new Date(); yest.setDate(yest.getDate() - 1);
    const yStr = yest.toLocaleDateString('en-CA');
    const pos = monthState.habits.filter(h => (h.kind || 'positive') === 'positive');
    const neg = monthState.habits.filter(h => h.kind === 'negative');
    const done = pos.filter(h => monthState.logs.get(`${h.id}|${yStr}`) === 'done').length;
    const slips = neg.filter(h => monthState.logs.get(`${h.id}|${yStr}`) === 'missed').length;

    let worst = null, worstScore = 1.1;
    for (const h of pos) {
      let c = 0;
      for (let i = 1; i <= 7; i++) {
        const d = new Date(); d.setDate(d.getDate() - i);
        if (monthState.logs.get(`${h.id}|${d.toLocaleDateString('en-CA')}`) === 'done') c++;
      }
      if (c / 7 < worstScore) { worstScore = c / 7; worst = h; }
    }
    textEl.innerHTML =
      `Yesterday: <b>${done} of ${pos.length} done · ${slips} slip${slips === 1 ? '' : 's'}</b>` +
      (worst ? ` · Neglected this week: <b>${escapeHtml(worst.name)}</b>` : '');
  }

  document.getElementById('reviewBtn')?.addEventListener('click', () => {
    const yest = new Date(); yest.setDate(yest.getDate() - 1);
    const yStr = yest.toLocaleDateString('en-CA');
    const first = document.querySelector(`.mg-cell[data-date="${yStr}"]`);
    first?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    document.querySelectorAll(`.mg-cell[data-date="${yStr}"]`)
      .forEach(c => {
        c.classList.add('today-row');
        setTimeout(() => c.classList.remove('today-row'), 2400);
      });
  });

  async function addHabit() {
    if (!sb) { openModal(); return; }
    const input = document.getElementById('newHabitName');
    const name = input.value.trim();
    if (!name) return;
    const kind = document.getElementById('newHabitKind').value;
    const maxSort = monthState.habits.reduce((mx, h) => Math.max(mx, h.sort || 0), 0);
    await sb.from('habits').insert({
      name,
      kind,
      icon: kind === 'negative' ? 'block' : 'check_circle',
      sort: maxSort + 1,
    });
    input.value = '';
    loadMonth();
  }

  document.getElementById('addHabitBtn')?.addEventListener('click', addHabit);
  document.getElementById('newHabitName')?.addEventListener('keydown', e => {
    if (e.key === 'Enter') addHabit();
  });

  async function removeHabit(id) {
    if (!sb) return;
    // soft delete: history stays, column disappears
    await sb.from('habits').update({ active: false }).eq('id', id);
    loadMonth();
  }

  async function toggleHabit(habitId, dateStr) {
    if (dateStr > new Date().toLocaleDateString('en-CA')) return;
    const habit = monthState.habits.find(h => h.id === habitId);
    const mark = habit?.kind === 'negative' ? 'missed' : 'done';
    const key = `${habitId}|${dateStr}`;
    if (monthState.logs.get(key) === mark) {
      monthState.logs.delete(key);
      await sb.from('habit_logs').delete().eq('habit_id', habitId).eq('log_date', dateStr);
    } else {
      monthState.logs.set(key, mark);
      await sb.from('habit_logs').upsert({ habit_id: habitId, log_date: dateStr, status: mark });
    }
    loadMonth();
  }

  // ---------- Open loops ----------
  async function loadLoops() {
    if (!sb) return;
    const list = document.getElementById('loopsList');
    const countEl = document.getElementById('loopsCount');
    if (!list) return;

    const { data, error } = await sb
      .from('open_loops')
      .select('id, entry_id, text, created_at, journal_entries(entry_date)')
      .eq('status', 'open')
      .order('created_at', { ascending: true });
    if (error) { console.error('loops failed', error); return; }

    const tabBadge = document.getElementById('loopsTabBadge');
    if (tabBadge) {
      tabBadge.textContent = data.length ? String(data.length) : '';
      tabBadge.hidden = !data.length;
    }

    countEl.textContent = data.length ? `(${data.length})` : '';
    list.innerHTML = data.length ? '' : '<p class="loop-empty">All clear. 🎉</p>';

    for (const loop of data) {
      const age = Math.floor((Date.now() - new Date(loop.created_at)) / 86400000);
      const dateLabel = `${loop.journal_entries?.entry_date ?? ''}${age > 0 ? ` · ${age}d old` : ''}`;
      const row = document.createElement('div');
      row.className = 'loop-row';
      row.innerHTML = `
        <span class="loop-text">↻ ${escapeHtml(loop.text)}
          <button type="button" class="loop-date-link" data-entry="${loop.entry_id}">[${dateLabel}]</button>
        </span>
        <span class="loop-actions">
          <button type="button" data-act="done">Done</button>
          <button type="button" data-act="dismissed">Dismiss</button>
        </span>`;
      row.querySelector('.loop-date-link')?.addEventListener('click', () => {
        scrollToEntry(loop.entry_id);
      });
      row.querySelectorAll('.loop-actions button').forEach(btn =>
        btn.addEventListener('click', async () => {
          btn.disabled = true;
          await sb.from('open_loops')
            .update({ status: btn.dataset.act, resolved_at: new Date().toISOString() })
            .eq('id', loop.id);
          loadLoops();
        }));
      list.appendChild(row);
    }
  }

  // ---------- Today rail ----------
  async function loadTodayRail() {
    if (!sb) return;

    // streak (with 1 freeze day per rolling 7) + count from real entry dates
    const { data: entries } = await sb.from('journal_entries')
      .select('entry_date').order('entry_date', { ascending: false });
    if (entries) {
      const days = new Set(entries.map(e => e.entry_date));
      let streak = 0;
      let freezesUsed = 0;
      const d = new Date();
      if (!days.has(d.toLocaleDateString('en-CA'))) d.setDate(d.getDate() - 1);
      while (true) {
        const key = d.toLocaleDateString('en-CA');
        if (days.has(key)) {
          streak++;
          d.setDate(d.getDate() - 1);
        } else if (freezesUsed < 1 && streak > 0) {
          freezesUsed++;
          d.setDate(d.getDate() - 1);
          if (!days.has(d.toLocaleDateString('en-CA'))) break;
        } else {
          break;
        }
      }
      const freezeNote = freezesUsed ? ` · ${freezesUsed} freeze` : '';
      todayLabelEl.textContent = `${baseDateLabel} · ${streak}-day streak${freezeNote} · ${entries.length} entries`;
    }

    // memory: On this day (30 / 100 / 365 days ago), else random older than 14 days
    const body = document.getElementById('memoryBody');
    const eyebrowEl = document.querySelector('#memoryCard .eyebrow');
    if (body) {
      let pick = null;
      let label = 'From your journal';
      for (const daysAgo of [30, 100, 365]) {
        const dt = new Date();
        dt.setDate(dt.getDate() - daysAgo);
        const targetDate = dt.toLocaleDateString('en-CA');
        const { data: match } = await sb.from('extractions')
          .select('entry_id, summary, journal_entries!inner(entry_date)')
          .eq('journal_entries.entry_date', targetDate)
          .limit(1);
        if (match?.length && match[0].summary) {
          pick = match[0];
          label = `${daysAgo} days ago`;
          break;
        }
      }
      if (!pick) {
        const cutoff = new Date(Date.now() - 14 * 864e5).toISOString().slice(0, 10);
        const { data: old } = await sb.from('extractions')
          .select('entry_id, summary, journal_entries!inner(entry_date)')
          .lt('journal_entries.entry_date', cutoff);
        const validOld = (old || []).filter(r => r.summary && r.journal_entries?.entry_date);
        if (validOld.length) {
          pick = validOld[Math.floor(Math.random() * validOld.length)];
        }
      }
      if (eyebrowEl) eyebrowEl.textContent = label;
      if (pick) {
        body.className = '';
        body.innerHTML =
          `<p class="memory-quote">“${escapeHtml(pick.summary)}”</p>
           <button type="button" class="loop-date-link memory-date" style="margin-left:0" data-entry="${pick.entry_id}">${pick.journal_entries.entry_date}</button>`;
        body.querySelector('button[data-entry]')?.addEventListener('click', () => {
          scrollToEntry(pick.entry_id);
        });
      } else {
        body.className = 'memory-empty';
        body.textContent = 'Older entries will resurface here.';
      }
    }

    // mini heatmap: reuse ENERGY_COLORS, 12 weeks
    const hm = document.getElementById('miniHeatmap');
    if (hm) {
      const { data: ex } = await sb.from('extractions')
        .select('energy, journal_entries(entry_date)');
      const byDate = {};
      (ex || []).forEach(r => {
        const d = r.journal_entries?.entry_date;
        if (d) byDate[d] = r.energy;
      });
      hm.innerHTML = '';
      const now = new Date(); now.setHours(0, 0, 0, 0);
      const start = new Date(now);
      start.setDate(start.getDate() - 83 - start.getDay());
      for (let day = new Date(start); day <= now; day.setDate(day.getDate() + 1)) {
        const key = day.toLocaleDateString('en-CA');
        const cell = document.createElement('div');
        cell.className = 'hm-cell';
        cell.style.background = byDate[key] ? ENERGY_COLORS[byDate[key]] : 'rgba(255,255,255,0.06)';
        cell.title = `${key}${byDate[key] ? ` · energy ${byDate[key]}/5` : ''}`;
        hm.appendChild(cell);
      }
    }
  }

  setIdleUI();
  loadConfig();
  loadLoops();
  loadTodayRail();
  loadMonthMoments();
  loadHeatmap();
  const initialHash = location.hash.replace('#', '');
  setView(VALID_VIEWS.includes(initialHash) ? initialHash : 'today', false);

  const urlParams = new URLSearchParams(location.search);
  if (urlParams.get('shared') === '1') {
    const sharedText = [urlParams.get('title'), urlParams.get('text'), urlParams.get('url')]
      .filter(Boolean).join('\n');
    if (sharedText) {
      transcriptEl.value = sharedText;
      updateSaveState();
      setView('today');
      saveBtn.focus();
    }
  }

  replayPendingQueue();

  if (urlParams.get('action') === 'record') {
    setView('today');
    recBtn.scrollIntoView({ block: 'center' });
    recBtn.classList.add('pulse');
    recBtn.focus();
    recBtn.addEventListener('click', () => recBtn.classList.remove('pulse'), { once: true });
  }

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(console.warn);
  }
})();
