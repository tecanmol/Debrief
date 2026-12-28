(function () {
  const CONFIG_KEY = 'reel-supabase-config';
  const DEBRIEF_CONFIG_KEY = 'debrief-supabase-config';

  let sb = null;
  let allClips = [];
  let playlist = [];
  let signedUrls = {};
  let currentIndex = 0;
  let activeRange = 'all';
  let isPlaying = false;
  let isMuted = false;
  let selectedFile = null;

  // Double-buffered video elements for seamless transitions
  const vidA = document.getElementById('vidA');
  const vidB = document.getElementById('vidB');
  let activeVid = vidA;
  let standbyVid = vidB;

  const stageEmpty = document.getElementById('stageEmpty');
  const stageOverlay = document.getElementById('stageOverlay');
  const stageDate = document.getElementById('stageDate');
  const stageCaption = document.getElementById('stageCaption');
  const reelProgressFill = document.getElementById('reelProgressFill');
  const playBtn = document.getElementById('playBtn');
  const playIcon = document.getElementById('playIcon');
  const prevBtn = document.getElementById('prevBtn');
  const nextBtn = document.getElementById('nextBtn');
  const muteBtn = document.getElementById('muteBtn');
  const muteIcon = document.getElementById('muteIcon');
  const clipCounter = document.getElementById('clipCounter');
  const clipsList = document.getElementById('clipsList');
  const clipsHeading = document.getElementById('clipsHeading');
  const heroStats = document.getElementById('heroStats');
  const filterDateFrom = document.getElementById('filterDateFrom');
  const filterDateTo = document.getElementById('filterDateTo');
  const clearDateFilterBtn = document.getElementById('clearDateFilterBtn');

  const clipDateInput = document.getElementById('clipDateInput');
  const clipCaptionInput = document.getElementById('clipCaptionInput');
  const cameraInput = document.getElementById('cameraInput');
  const fileInput = document.getElementById('fileInput');
  const selectedFileEl = document.getElementById('selectedFile');
  const selectedFileName = document.getElementById('selectedFileName');
  const clearFileBtn = document.getElementById('clearFileBtn');
  const uploadProgress = document.getElementById('uploadProgress');
  const uploadProgressFill = document.getElementById('uploadProgressFill');
  const uploadStatus = document.getElementById('uploadStatus');
  const uploadBtn = document.getElementById('uploadBtn');

  const connectBanner = document.getElementById('connectBanner');
  const overlay = document.getElementById('overlay');
  const sbUrlInput = document.getElementById('sbUrl');
  const sbKeyInput = document.getElementById('sbKey');
  const modalStatus = document.getElementById('modalStatus');

  clipDateInput.value = new Date().toLocaleDateString('en-CA');

  // ---------- Config modal ----------
  function openModal() {
    overlay.classList.add('open');
    modalStatus.textContent = '';
    modalStatus.className = 'modal-status';
  }
  function closeModal() {
    overlay.classList.remove('open');
  }
  document.getElementById('settingsBtn').addEventListener('click', openModal);
  document.getElementById('connectBannerBtn').addEventListener('click', openModal);
  document.getElementById('closeModal').addEventListener('click', closeModal);
  overlay.addEventListener('click', e => { if (e.target === overlay) closeModal(); });

  function initClient(url, key) {
    try {
      sb = window.supabase.createClient(url, key);
      return true;
    } catch {
      return false;
    }
  }

  function loadConfig() {
    try {
      const raw = localStorage.getItem(CONFIG_KEY) || localStorage.getItem(DEBRIEF_CONFIG_KEY);
      if (raw) {
        const cfg = JSON.parse(raw);
        if (cfg.url && cfg.key) {
          sbUrlInput.value = cfg.url;
          sbKeyInput.value = cfg.key;
          initClient(cfg.url, cfg.key);
          loadClips();
        }
      }
    } catch {}
    connectBanner.hidden = !!sb;
  }

  document.getElementById('saveConfig').addEventListener('click', async () => {
    const url = sbUrlInput.value.trim();
    const key = sbKeyInput.value.trim();
    if (!url || !key) {
      modalStatus.textContent = 'Both fields are required.';
      modalStatus.className = 'modal-status bad';
      return;
    }
    if (!initClient(url, key)) {
      modalStatus.textContent = 'Could not create client — check URL.';
      modalStatus.className = 'modal-status bad';
      return;
    }
    const { error } = await sb.from('daily_clips').select('id').limit(1);
    if (error) {
      modalStatus.textContent = 'Connected, but query failed: ' + error.message;
      modalStatus.className = 'modal-status bad';
      return;
    }
    localStorage.setItem(CONFIG_KEY, JSON.stringify({ url, key }));
    modalStatus.textContent = 'Connected.';
    modalStatus.className = 'modal-status ok';
    connectBanner.hidden = true;
    loadClips();
    setTimeout(closeModal, 600);
  });

  // ---------- Load & sign clips from R2 ----------
  async function loadClips() {
    if (!sb) return;
    const { data, error } = await sb
      .from('daily_clips')
      .select('*')
      .order('clip_date', { ascending: true })
      .order('created_at', { ascending: true });

    if (error) {
      console.error('Failed to load clips:', error);
      clipsList.innerHTML = `<p style="color:var(--coral)">Could not load clips: ${escapeHtml(error.message)}</p>`;
      return;
    }

    allClips = data || [];
    const s3Keys = allClips
      .filter(c => c.storage_provider === 'r2' || c.storage_provider === 'b2')
      .map(c => c.storage_key);
    signedUrls = {};
    if (s3Keys.length) {
      const { data: signed, error: signErr } = await sb.functions.invoke('reel-r2', {
        body: { action: 'sign-read', keys: s3Keys },
      });
      if (signErr) console.error('Storage signing failed:', signErr);
      else signedUrls = signed?.urls || {};
    }

    applyFilter();
  }

  function applyFilter() {
    const now = new Date();
    const yearPrefix = String(now.getFullYear());
    const monthPrefix = `${yearPrefix}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    const fromVal = filterDateFrom ? filterDateFrom.value : '';
    const toVal = filterDateTo ? filterDateTo.value : '';

    if (clearDateFilterBtn) clearDateFilterBtn.hidden = !(fromVal || toVal);

    playlist = allClips.filter(c => {
      if (activeRange === 'custom') {
        if (fromVal && c.clip_date < fromVal) return false;
        if (toVal && c.clip_date > toVal) return false;
        return true;
      }
      if (activeRange === 'year') return c.clip_date.startsWith(yearPrefix);
      if (activeRange === 'month') return c.clip_date.startsWith(monthPrefix);
      return true;
    });

    if (activeRange === 'custom') {
      if (fromVal && toVal) clipsHeading.textContent = `${fromVal} → ${toVal}`;
      else if (fromVal) clipsHeading.textContent = `From ${fromVal}`;
      else if (toVal) clipsHeading.textContent = `Until ${toVal}`;
      else clipsHeading.textContent = 'All moments';
    } else {
      clipsHeading.textContent =
        activeRange === 'year' ? `${yearPrefix} movie` :
        activeRange === 'month' ? now.toLocaleDateString(undefined, { month: 'long', year: 'numeric' }) :
        'All moments';
    }

    currentIndex = 0;
    if (heroStats) {
      const totalSec = playlist.reduce((sum, c) => sum + (Number(c.duration_sec) || 0), 0);
      const mins = Math.floor(totalSec / 60);
      const secs = Math.round(totalSec % 60);
      const durText = mins > 0 ? `${mins}m ${secs}s` : `${secs}s`;
      heroStats.textContent = playlist.length
        ? `${playlist.length} clip${playlist.length === 1 ? '' : 's'} · ${durText} total runtime`
        : 'Short daily clips that grow into a full movie.';
    }
    renderClipsList();
    updateStageEmpty();
    if (playlist.length) {
      cueClip(0, false);
    } else {
      activeVid.pause();
      activeVid.removeAttribute('src');
      stageOverlay.hidden = true;
      clipCounter.textContent = '0 / 0';
      reelProgressFill.style.width = '0%';
    }
  }

  function updateStageEmpty() {
    stageEmpty.hidden = playlist.length > 0;
  }

  function renderClipsList() {
    if (!playlist.length) {
      clipsList.innerHTML = '<p style="color:var(--muted);font-size:14px">No clips in this range yet.</p>';
      return;
    }
    clipsList.innerHTML = playlist.map((c, idx) => {
      const sizeMb = c.size_bytes ? `${(c.size_bytes / (1024 * 1024)).toFixed(1)} MB` : '';
      const dur = c.duration_sec ? `${Number(c.duration_sec).toFixed(1)}s` : '';
      const meta = [dur, sizeMb].filter(Boolean).join(' · ');
      return `<div class="clip-item${idx === currentIndex ? ' playing' : ''}" data-idx="${idx}">
        <div>
          <div class="clip-item-top">
            <span class="clip-idx">#${String(idx + 1).padStart(2, '0')}</span>
            <span class="clip-item-date">${c.clip_date}</span>
          </div>
          ${c.caption ? `<div class="clip-item-cap">${escapeHtml(c.caption)}</div>` : ''}
          ${meta ? `<div class="clip-item-meta">${meta}</div>` : ''}
        </div>
        <button type="button" class="clip-del" data-del="${c.id}" data-key="${escapeHtml(c.storage_key)}" title="Delete clip">×</button>
      </div>`;
    }).join('');

    clipsList.querySelectorAll('.clip-item').forEach(el => {
      el.addEventListener('click', e => {
        if (e.target.closest('.clip-del')) return;
        const idx = Number(el.dataset.idx);
        cueClip(idx, true);
      });
    });

    clipsList.querySelectorAll('.clip-del').forEach(btn => {
      btn.addEventListener('click', async e => {
        e.stopPropagation();
        if (!confirm('Delete this clip permanently?')) return;
        btn.disabled = true;
        await sb.functions.invoke('reel-r2', {
          body: { action: 'delete', key: btn.dataset.key },
        }).catch(console.warn);
        await sb.from('daily_clips').delete().eq('id', btn.dataset.del);
        loadClips();
      });
    });
  }

  // ---------- Double-buffered Movie Player ----------
  function urlFor(clip) {
    return signedUrls[clip.storage_key] || '';
  }

  function preloadNext(idx) {
    const nextIdx = (idx + 1) % playlist.length;
    if (!playlist.length || nextIdx === idx) return;
    const nextUrl = urlFor(playlist[nextIdx]);
    if (nextUrl && standbyVid.src !== nextUrl) {
      standbyVid.src = nextUrl;
      standbyVid.load();
    }
  }

  function updateOverlay(clip) {
    const d = new Date(clip.clip_date + 'T12:00:00');
    stageDate.textContent = d.toLocaleDateString(undefined, { weekday: 'short', month: 'long', day: 'numeric', year: 'numeric' });
    stageCaption.textContent = clip.caption || '';
    stageOverlay.hidden = false;
    clipCounter.textContent = `${currentIndex + 1} / ${playlist.length}`;
    document.querySelectorAll('.clip-item').forEach((el, i) => el.classList.toggle('playing', i === currentIndex));
  }

  function cueClip(idx, autoplay) {
    if (!playlist.length) return;
    currentIndex = (idx + playlist.length) % playlist.length;
    const clip = playlist[currentIndex];
    const url = urlFor(clip);
    if (!url) return;

    // If standby already preloaded this exact clip, swap cleanly
    if (standbyVid.src === url && standbyVid.readyState >= 2) {
      const old = activeVid;
      activeVid = standbyVid;
      standbyVid = old;
      standbyVid.pause();
      activeVid.currentTime = 0;
      activeVid.muted = isMuted;
      activeVid.classList.add('active');
      standbyVid.classList.remove('active');
    } else {
      activeVid.src = url;
      activeVid.muted = isMuted;
      activeVid.classList.add('active');
      standbyVid.classList.remove('active');
      activeVid.load();
    }

    updateOverlay(clip);
    preloadNext(currentIndex);

    if (autoplay) {
      isPlaying = true;
      playIcon.textContent = 'pause';
      activeVid.play().catch(console.warn);
    } else {
      isPlaying = false;
      playIcon.textContent = 'play_arrow';
    }
  }

  function handleEnded(e) {
    if (e.target !== activeVid) return;
    if (playlist.length > 1) {
      cueClip(currentIndex + 1, true);
    } else {
      isPlaying = false;
      playIcon.textContent = 'play_arrow';
      reelProgressFill.style.width = '100%';
    }
  }

  function handleTimeUpdate(e) {
    if (e.target !== activeVid || !playlist.length) return;
    const clipFrac = activeVid.duration ? activeVid.currentTime / activeVid.duration : 0;
    const totalPct = ((currentIndex + clipFrac) / playlist.length) * 100;
    reelProgressFill.style.width = `${Math.min(100, totalPct)}%`;
  }

  [vidA, vidB].forEach(v => {
    v.addEventListener('ended', handleEnded);
    v.addEventListener('timeupdate', handleTimeUpdate);
  });

  playBtn.addEventListener('click', () => {
    if (!playlist.length) return;
    if (isPlaying) {
      activeVid.pause();
      isPlaying = false;
      playIcon.textContent = 'play_arrow';
    } else {
      isPlaying = true;
      playIcon.textContent = 'pause';
      activeVid.muted = isMuted;
      activeVid.play().catch(console.warn);
    }
  });
  prevBtn.addEventListener('click', () => cueClip(currentIndex - 1, isPlaying));
  nextBtn.addEventListener('click', () => cueClip(currentIndex + 1, isPlaying));
  muteBtn.addEventListener('click', () => {
    isMuted = !isMuted;
    vidA.muted = isMuted;
    vidB.muted = isMuted;
    muteIcon.textContent = isMuted ? 'volume_off' : 'volume_up';
  });

  document.getElementById('rangeFilters').addEventListener('click', e => {
    const btn = e.target.closest('button');
    if (!btn) return;
    document.querySelectorAll('#rangeFilters button').forEach(b => b.classList.toggle('active', b === btn));
    activeRange = btn.dataset.range;
    if (filterDateFrom) filterDateFrom.value = '';
    if (filterDateTo) filterDateTo.value = '';
    applyFilter();
  });

  function onCustomDateChange() {
    if (!filterDateFrom.value && !filterDateTo.value) {
      activeRange = 'all';
      document.querySelectorAll('#rangeFilters button').forEach(b => b.classList.toggle('active', b.dataset.range === 'all'));
    } else {
      activeRange = 'custom';
      document.querySelectorAll('#rangeFilters button').forEach(b => b.classList.remove('active'));
    }
    applyFilter();
  }
  filterDateFrom?.addEventListener('change', onCustomDateChange);
  filterDateTo?.addEventListener('change', onCustomDateChange);
  clearDateFilterBtn?.addEventListener('click', () => {
    filterDateFrom.value = '';
    filterDateTo.value = '';
    onCustomDateChange();
  });

  // ---------- Direct-to-R2 Upload ----------
  function setSelected(file) {
    selectedFile = file || null;
    if (selectedFile) {
      const mb = (selectedFile.size / (1024 * 1024)).toFixed(1);
      selectedFileName.textContent = `${selectedFile.name} (${mb} MB)`;
      selectedFileEl.hidden = false;
      uploadBtn.disabled = false;
    } else {
      selectedFileEl.hidden = true;
      uploadBtn.disabled = true;
    }
  }

  cameraInput.addEventListener('change', () => { setSelected(cameraInput.files[0]); cameraInput.value = ''; });
  fileInput.addEventListener('change', () => { setSelected(fileInput.files[0]); fileInput.value = ''; });
  clearFileBtn.addEventListener('click', () => setSelected(null));

  // Instagram Reels-inspired camera studio with selectable auto-stop duration (1s / 3s / 5s / 10s)
  const recordClipBtn = document.getElementById('recordClipBtn');
  const camOverlay = document.getElementById('camOverlay');
  const camVideo = document.getElementById('camVideo');
  const camTimer = document.getElementById('camTimer');
  const camProgressFill = document.getElementById('camProgressFill');
  const camRingFill = document.getElementById('camRingFill');
  const camStatus = document.getElementById('camStatus');
  const camCancelBtn = document.getElementById('camCancelBtn');
  const camFlipBtn = document.getElementById('camFlipBtn');
  const camGalleryBtn = document.getElementById('camGalleryBtn');
  const camRecordBtn = document.getElementById('camRecordBtn');
  const RING_CIRC = 2 * Math.PI * 40; // ~251.33
  let targetDurationSec = 3;
  let camFacing = 'user';
  let camStream = null;
  let camRecorder = null;
  let camChunks = [];
  let camTimerId = null;
  let camAutoStopId = null;
  let camStartedAt = 0;

  function setTargetDuration(sec) {
    if (camRecorder && camRecorder.state === 'recording') return;
    targetDurationSec = sec;
    document.querySelectorAll('#durationPills button, #modalDurationPills button').forEach(btn => {
      btn.classList.toggle('active', Number(btn.dataset.sec) === sec);
    });
    camTimer.textContent = `${sec}s`;
  }

  document.querySelectorAll('#durationPills button, #modalDurationPills button').forEach(btn => {
    btn.addEventListener('click', () => setTargetDuration(Number(btn.dataset.sec)));
  });

  function resetProgressUI() {
    camTimer.textContent = `${targetDurationSec}s`;
    camTimer.classList.remove('live');
    if (camProgressFill) camProgressFill.style.width = '0%';
    if (camRingFill) camRingFill.style.strokeDashoffset = String(RING_CIRC);
    camRecordBtn.classList.remove('recording');
    camRecordBtn.setAttribute('aria-label', 'Start recording');
  }

  function closeCamModal() {
    if (camAutoStopId) { clearTimeout(camAutoStopId); camAutoStopId = null; }
    if (camRecorder && camRecorder.state !== 'inactive') {
      camRecorder.onstop = null;
      camRecorder.stop();
    }
    camRecorder = null;
    if (camTimerId) { clearInterval(camTimerId); camTimerId = null; }
    if (camStream) { camStream.getTracks().forEach(t => t.stop()); camStream = null; }
    camVideo.srcObject = null;
    resetProgressUI();
    camRecordBtn.disabled = false;
    camOverlay.classList.remove('open');
    camOverlay.setAttribute('aria-hidden', 'true');
  }

  async function startCameraStream() {
    if (camStream) {
      camStream.getTracks().forEach(t => t.stop());
      camStream = null;
    }
    camStatus.textContent = '';
    camStatus.className = 'ig-status';
    camRecordBtn.disabled = true;
    try {
      camStream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: camFacing },
        audio: true,
      });
      camVideo.srcObject = camStream;
      camRecordBtn.disabled = false;
    } catch (e) {
      camStatus.textContent = 'Camera/mic access denied — tap Gallery instead.';
      camStatus.className = 'ig-status bad';
    }
  }

  recordClipBtn.addEventListener('click', async () => {
    const isMobile = window.matchMedia('(max-width: 720px), (pointer: coarse)').matches;
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      cameraInput.click();
      return;
    }
    camFacing = isMobile ? 'environment' : 'user';
    resetProgressUI();
    camOverlay.classList.add('open');
    camOverlay.setAttribute('aria-hidden', 'false');
    await startCameraStream();
  });

  camFlipBtn?.addEventListener('click', async () => {
    if (camRecorder && camRecorder.state === 'recording') return;
    camFacing = camFacing === 'user' ? 'environment' : 'user';
    await startCameraStream();
  });

  camGalleryBtn?.addEventListener('click', () => {
    closeCamModal();
    fileInput.click();
  });

  camRecordBtn.addEventListener('click', () => {
    if (camRecorder && camRecorder.state === 'recording') {
      camRecorder.stop();
      return;
    }
    if (!camStream) return;
    const limitMs = targetDurationSec * 1000;
    camChunks = [];
    const mimeType = MediaRecorder.isTypeSupported('video/webm;codecs=vp9,opus')
      ? 'video/webm;codecs=vp9,opus'
      : MediaRecorder.isTypeSupported('video/webm')
        ? 'video/webm'
        : '';
    camRecorder = mimeType ? new MediaRecorder(camStream, { mimeType }) : new MediaRecorder(camStream);
    camRecorder.ondataavailable = e => { if (e.data.size > 0) camChunks.push(e.data); };
    camRecorder.onstop = () => {
      if (camAutoStopId) { clearTimeout(camAutoStopId); camAutoStopId = null; }
      const type = camRecorder?.mimeType?.split(';')[0] || 'video/webm';
      const ext = type.includes('mp4') ? 'mp4' : 'webm';
      const blob = new Blob(camChunks, { type });
      const file = new File([blob], `clip-${Date.now()}.${ext}`, { type });
      setSelected(file);
      closeCamModal();
    };
    camRecorder.start();
    camStartedAt = Date.now();
    camTimer.classList.add('live');
    camTimerId = setInterval(() => {
      const elapsed = Math.min(limitMs, Date.now() - camStartedAt);
      const frac = elapsed / limitMs;
      camTimer.textContent = `${(elapsed / 1000).toFixed(1)}s / ${targetDurationSec}s`;
      if (camProgressFill) camProgressFill.style.width = `${frac * 100}%`;
      if (camRingFill) camRingFill.style.strokeDashoffset = String(RING_CIRC * (1 - frac));
    }, 50);
    camAutoStopId = setTimeout(() => {
      if (camRecorder && camRecorder.state === 'recording') camRecorder.stop();
    }, limitMs);
    camRecordBtn.classList.add('recording');
    camRecordBtn.setAttribute('aria-label', 'Stop recording');
  });

  camCancelBtn.addEventListener('click', closeCamModal);
  camOverlay.addEventListener('click', e => { if (e.target === camOverlay) closeCamModal(); });

  function readVideoDuration(file) {
    return new Promise(resolve => {
      const v = document.createElement('video');
      v.preload = 'metadata';
      const url = URL.createObjectURL(file);
      v.onloadedmetadata = () => {
        URL.revokeObjectURL(url);
        resolve(Number.isFinite(v.duration) ? Number(v.duration.toFixed(2)) : null);
      };
      v.onerror = () => { URL.revokeObjectURL(url); resolve(null); };
      v.src = url;
    });
  }

  function putWithProgress(url, file, onProgress) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('PUT', url);
      xhr.setRequestHeader('Content-Type', file.type || 'video/mp4');
      xhr.upload.onprogress = e => {
        if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 100));
      };
      xhr.onload = () => (xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new Error(`Upload failed (${xhr.status})`)));
      xhr.onerror = () => reject(new Error('Network error during upload'));
      xhr.send(file);
    });
  }

  uploadBtn.addEventListener('click', async () => {
    if (!sb) { openModal(); return; }
    if (!selectedFile) return;

    const clipDate = clipDateInput.value || new Date().toLocaleDateString('en-CA');
    const caption = clipCaptionInput.value.trim() || null;
    const ext = selectedFile.name.split('.').pop().toLowerCase() || 'mp4';

    uploadBtn.disabled = true;
    uploadProgress.hidden = false;
    uploadProgressFill.style.width = '0%';
    uploadStatus.textContent = 'Preparing upload…';

    try {
      const durationSec = await readVideoDuration(selectedFile);
      const { data: signed, error: signErr } = await sb.functions.invoke('reel-r2', {
        body: { action: 'sign-upload', clip_date: clipDate, ext },
      });
      if (signErr) throw signErr;

      uploadStatus.textContent = 'Uploading…';
      await putWithProgress(signed.uploadUrl, selectedFile, pct => {
        uploadProgressFill.style.width = `${pct}%`;
        uploadStatus.textContent = `Uploading… ${pct}%`;
      });

      const { error: insErr } = await sb.from('daily_clips').insert({
        clip_date: clipDate,
        storage_provider: signed.provider || 'b2',
        storage_key: signed.storageKey,
        mime_type: selectedFile.type || 'video/mp4',
        size_bytes: selectedFile.size,
        duration_sec: durationSec,
        caption,
      });
      if (insErr) throw insErr;

      uploadStatus.textContent = 'Added to your movie!';
      clipCaptionInput.value = '';
      setSelected(null);
      setTimeout(() => { uploadProgress.hidden = true; uploadStatus.textContent = ''; }, 2000);
      loadClips();
    } catch (e) {
      console.error('Upload failed:', e);
      uploadStatus.textContent = 'Upload failed: ' + (e.message || e);
      uploadBtn.disabled = false;
    }
  });

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  loadConfig();
})();
