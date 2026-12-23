(function(){
  const todayLabelEl = document.getElementById('todayLabel');
  const today = new Date();
  todayLabelEl.textContent = today.toLocaleDateString(undefined,{weekday:'long', month:'long', day:'numeric', year:'numeric'});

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
      loadHeatmap();
      markGraphDirty();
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
  const imagePreview = document.getElementById('imagePreview');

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
  }

  imageInput.addEventListener('change', () => {
    pendingImages.push(...imageInput.files);
    imageInput.value = '';
    renderImagePreviews();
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
      saveBtn.disabled = transcriptEl.value.trim().length===0 && !audioBlob;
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
      recognition.lang = 'en-US';
      recognition.onresult = (e)=>{
        let interim = '', final = '';
        for(let i=e.resultIndex;i<e.results.length;i++){
          const t = e.results[i][0].transcript;
          if(e.results[i].isFinal) final += t;
          else interim += t;
        }
        if(final) baseTranscript += final;
        transcriptEl.value = (baseTranscript + interim).trim();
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
    if(recognition){ recognizing = false; recognition.stop(); }
    if(rafId) cancelAnimationFrame(rafId);
    if(audioCtx) audioCtx.close();
    setIdleUI();
    saveBtn.disabled = transcriptEl.value.trim().length===0;
  }

  recBtn.addEventListener('click', ()=>{
    if(recBtn.classList.contains('active')) stopRecording();
    else startRecording();
  });

  transcriptEl.addEventListener('input', ()=>{
    saveBtn.disabled = transcriptEl.value.trim().length===0;
  });

  discardBtn.addEventListener('click', ()=>{
    if(recBtn.classList.contains('active')) stopRecording();
    transcriptEl.value = '';
    audioBlob = null;
    saveBtn.disabled = true;
  });

  // ---------- Save to Supabase ----------
  saveBtn.addEventListener('click', async ()=>{
    if(!sb){ openModal(); return; }
    const transcript = transcriptEl.value.trim();
    if(!transcript && !audioBlob) return;

    saveBtn.disabled = true;
    saveBtn.textContent = 'Saving…';

    let audio_url = null;
    if(audioBlob){
      const filename = `${new Date().toISOString().replace(/[:.]/g,'-')}.webm`;
      const { data: upData, error: upErr } = await sb.storage
        .from('voice-notes')
        .upload(filename, audioBlob, { contentType:'audio/webm' });
      if(!upErr){
        audio_url = filename;
      }
    }

    const { data: entry, error } = await sb.from('journal_entries').insert({
      entry_date: new Date().toISOString().slice(0,10),
      transcript: transcript || null,
      audio_url
    }).select('id').single();

    saveBtn.textContent = 'Save entry';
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
          loadHeatmap();
          markGraphDirty();
        });
      transcriptEl.value = '';
      audioBlob = null;
      fetchEntries();
    }
    saveBtn.disabled = true;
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

    logEl.innerHTML = data.map(row=>{
      const d = new Date(row.entry_date + 'T00:00:00');
      const dateStr = d.toLocaleDateString(undefined,{weekday:'short', month:'short', day:'numeric', year:'numeric'});
      const displayText = row.audio_transcript || row.transcript;
      const text = displayText ? `<div class="entry-text">${escapeHtml(displayText)}</div>` : '';
      const audioSrc = row.audio_url ? signedAudioByPath.get(parseAudioPath(row.audio_url)) : null;
      const audio = audioSrc ? `<audio controls src="${audioSrc}"></audio>` : '';
      const imgsList = (imagesByEntry[row.id] || [])
        .map(url => `<img class="entry-img" src="${url}" loading="lazy" alt="Entry photo">`)
        .join('');
      const imgs = imgsList ? `<div class="entry-images">${imgsList}</div>` : '';
      const x = extractionByEntry[row.id];
      const chips = x ? [...(x.people||[]), ...(x.places||[]), ...(x.topics||[])]
        .map(c => `<span class="chip">${escapeHtml(c)}</span>`).join('') : '';
      const loops = x && x.open_loops?.length
        ? `<div class="loops">↻ ${x.open_loops.map(escapeHtml).join(' · ')}</div>` : '';
      const meta = x ? `<div class="entry-meta">${escapeHtml(x.summary || '')}</div>
        <div class="chips">${chips}</div>${loops}` : '';
      return `<div class="entry" id="entry-${row.id}" data-entry-date="${row.entry_date}">
        <div class="entry-date">${dateStr}</div>
        ${text}
        ${audio}
        ${imgs}
        ${meta}
      </div>`;
    }).join('');

    renderRecentEntries(data, extractionByEntry);
    applyLogFilter();
  }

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

  const logFilterEl = document.getElementById('logFilter');
  function applyLogFilter(){
    if (!logFilterEl) return;
    const q = logFilterEl.value.trim().toLowerCase();
    document.querySelectorAll('#log .entry').forEach(el => {
      if (!q) { el.hidden = false; return; }
      const hay = ((el.textContent || '') + ' ' + (el.dataset.entryDate || '')).toLowerCase();
      el.hidden = !hay.includes(q);
    });
  }
  if (logFilterEl) logFilterEl.addEventListener('input', applyLogFilter);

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
        groupImgs = Array.from(document.querySelectorAll(`.entry[data-entry-date="${entryDate}"] .entry-img`));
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
  const VALID_VIEWS = ['today', 'ask', 'map', 'log'];
  const appWrap = document.getElementById('appWrap');
  const tabButtons = document.querySelectorAll('.tab[data-view]');
  const viewPanels = document.querySelectorAll('.view[data-view-panel]');
  let currentView = 'today';
  let graphDirty = true;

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
    if (appWrap) appWrap.classList.toggle('wide', name === 'map');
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
    return escapeHtml(text)
      .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
      .replace(/^\* /gm, '• ')
      .replace(/\n/g, '<br>');
  }

  async function askDebrief() {
    if (!sb) { openModal(); return; }
    const question = askInput.value.trim();
    if (!question) return;
    askBtn.disabled = true;
    askBtn.textContent = 'Thinking…';
    askAnswer.innerHTML = '';
    askSources.innerHTML = '';
    if (askPrompts) askPrompts.hidden = true;
    try {
      const { data, error } = await sb.functions.invoke('ask-debrief', {
        body: { question },
      });
      if (error) throw error;
      askAnswer.innerHTML = renderAnswer(data.answer);
      askSources.innerHTML = (data.sources || []).map(s =>
        `<button class="chip source-chip" data-entry="${s.entry_id}" title="${escapeHtml(s.summary || '')}">${s.entry_date}</button>`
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
      askBtn.textContent = 'Ask';
    }
  }

  askBtn.addEventListener('click', askDebrief);
  askInput.addEventListener('keydown', e => { if (e.key === 'Enter') askDebrief(); });
  if (askPrompts) {
    askPrompts.querySelectorAll('.ask-prompt-chip').forEach(chip => {
      chip.addEventListener('click', () => {
        askInput.value = chip.textContent;
        askDebrief();
      });
    });
  }

  // ---------- Map of my days ----------
  const TYPE_COLORS = {
    people: '#e07a5f', places: '#81b29a',
    projects: '#f2cc8f', topics: '#6d8ea0',
  };
  let graphNetwork = null;

  function scrollToEntry(entryId) {
    setView('log');
    requestAnimationFrame(() => {
      let target = document.getElementById('entry-' + entryId);
      if (target && target.hidden && logFilterEl) {
        logFilterEl.value = '';
        applyLogFilter();
      }
      target = document.getElementById('entry-' + entryId);
      if (!target) return;
      target.scrollIntoView({ behavior: 'smooth', block: 'center' });
      target.classList.remove('entry-highlight');
      void target.offsetWidth;
      target.classList.add('entry-highlight');
      setTimeout(() => target.classList.remove('entry-highlight'), 1600);
    });
  }

  async function loadGraph() {
    if (!sb || typeof vis === 'undefined') return;
    const container = document.getElementById('graph');
    if (!container) return;
    graphDirty = false;

    const { data, error } = await sb
      .from('extractions')
      .select('entry_id, summary, people, places, projects, topics, journal_entries(entry_date)');
    if (error) { console.error('graph load failed', error); return; }

    const nodes = new Map();   // key -> {id, label, type, count, entries:[]}
    const edgeCounts = new Map();

    for (const row of data || []) {
      const seen = [];
      for (const type of Object.keys(TYPE_COLORS)) {
        for (const raw of row[type] || []) {
          const label = raw.trim();
          if (!label) continue;
          const key = type + ':' + label.toLowerCase();
          if (!nodes.has(key)) nodes.set(key, { id: key, label, type, count: 0, entries: [] });
          const n = nodes.get(key);
          if (!seen.includes(key)) {
            n.count++;
            n.entries.push({ id: row.entry_id, date: row.journal_entries?.entry_date, summary: row.summary });
            seen.push(key);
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

    // keep the 80 most-mentioned entities — full set is a hairball
    const kept = [...nodes.values()].sort((a, b) => b.count - a.count).slice(0, 80);
    const keptIds = new Set(kept.map(n => n.id));

    const visNodes = new vis.DataSet(kept.map(n => ({
      id: n.id,
      label: n.label,
      value: n.count,
      color: TYPE_COLORS[n.type],
      title: `${n.type} · mentioned ${n.count}×`,
    })));
    const visEdges = new vis.DataSet(
      [...edgeCounts.entries()]
        .filter(([k]) => { const [a, b] = k.split('|'); return keptIds.has(a) && keptIds.has(b); })
        .map(([k, w]) => { const [a, b] = k.split('|'); return { from: a, to: b, value: w }; })
    );

    if (graphNetwork) graphNetwork.destroy();
    graphNetwork = new vis.Network(
      container,
      { nodes: visNodes, edges: visEdges },
      {
        nodes: {
          shape: 'dot',
          scaling: { min: 6, max: 28 },
          font: { size: 13, color: '#f3efe6', face: 'Inter, sans-serif' },
          borderWidth: 1.5,
        },
        edges: {
          color: { color: '#f3efe6', opacity: 0.22 },
          scaling: { min: 1, max: 5 },
          smooth: { type: 'continuous' },
        },
        interaction: { hover: true, tooltipDelay: 120 },
        physics: { solver: 'forceAtlas2Based', stabilization: { iterations: 150 } },
      }
    );

    const byId = new Map(kept.map(n => [n.id, n]));
    graphNetwork.on('click', params => {
      const detail = document.getElementById('graphDetail');
      if (!params.nodes.length) { detail.innerHTML = ''; return; }
      const n = byId.get(params.nodes[0]);
      detail.innerHTML =
        `<div><strong>${escapeHtml(n.label)}</strong><span class="graph-meta">${n.type} · ${n.count}×</span></div>` +
        n.entries.map(e =>
          `<div class="graph-entry"><a href="#" data-entry="${e.id}">[${e.date}]</a>${escapeHtml(e.summary || '')}</div>`
        ).join('');
      detail.querySelectorAll('a[data-entry]').forEach(a =>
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

  setIdleUI();
  loadConfig();
  loadLoops();
  loadHeatmap();
  const initialHash = location.hash.replace('#', '');
  setView(VALID_VIEWS.includes(initialHash) ? initialHash : 'today', false);

  if (new URLSearchParams(location.search).get('action') === 'record') {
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
