(function () {
  const CONFIG_KEY = 'reel-supabase-config';
  const DEBRIEF_CONFIG_KEY = 'debrief-supabase-config';
  const RING_CIRC = 2 * Math.PI * 40;

  let sb = null;
  let allClips = [];
  let playlist = [];
  let signedUrls = {};
  let currentIndex = 0;
  let activeRange = 'all';
  let isPlaying = false;
  let isMuted = false;
  let mode = 'watch'; // 'watch' | 'camera' | 'review'

  // Camera state
  let targetDurationSec = 3;
  let camFacing = 'user';
  let camStream = null;
  let camAudioTrack = null;
  let camDevices = { user: null, environment: null };
  let isSwitchingCam = false;
  let camRecorder = null;
  let camChunks = [];
  let camRafId = null;
  let camLastTenths = -1;
  let camAutoStopId = null;
  let camStartedAt = 0;
  let pendingFile = null;
  let reviewObjectUrl = null;

  const studio = document.getElementById('studio');
  const vidA = document.getElementById('vidA');
  const vidB = document.getElementById('vidB');
  let activeVid = vidA;
  let standbyVid = vidB;

  const stageEmpty = document.getElementById('stageEmpty');
  const emptySub = document.getElementById('emptySub');
  const emptyConnectBtn = document.getElementById('emptyConnectBtn');
  const stageOverlay = document.getElementById('stageOverlay');
  const stageDate = document.getElementById('stageDate');
  const stageCaption = document.getElementById('stageCaption');
  const reelSegments = document.getElementById('reelSegments');
  const recTopBar = document.getElementById('recTopBar');
  const camProgressFill = document.getElementById('camProgressFill');
  const camRingFill = document.getElementById('camRingFill');
  const playFlash = document.getElementById('playFlash');
  const playFlashIcon = document.getElementById('playFlashIcon');
  const clipCounter = document.getElementById('clipCounter');

  const backLink = document.getElementById('backLink');
  const camCloseBtn = document.getElementById('camCloseBtn');
  const muteBtn = document.getElementById('muteBtn');
  const muteIcon = document.getElementById('muteIcon');
  const camFlipBtn = document.getElementById('camFlipBtn');
  const settingsBtn = document.getElementById('settingsBtn');
  const camTimer = document.getElementById('camTimer');
  const camStatus = document.getElementById('camStatus');
  const camVideo = document.getElementById('camVideo');

  const galleryBtn = document.getElementById('galleryBtn');
  const shutterBtn = document.getElementById('shutterBtn');
  const drawerBtn = document.getElementById('drawerBtn');
  const fileInput = document.getElementById('fileInput');
  const cameraInput = document.getElementById('cameraInput');

  const reviewVideo = document.getElementById('reviewVideo');
  const clipDateInput = document.getElementById('clipDateInput');
  const clipCaptionInput = document.getElementById('clipCaptionInput');
  const uploadProgress = document.getElementById('uploadProgress');
  const uploadProgressFill = document.getElementById('uploadProgressFill');
  const uploadStatus = document.getElementById('uploadStatus');
  const retakeBtn = document.getElementById('retakeBtn');
  const uploadBtn = document.getElementById('uploadBtn');

  const drawer = document.getElementById('drawer');
  const drawerBackdrop = document.getElementById('drawerBackdrop');
  const drawerCloseBtn = document.getElementById('drawerCloseBtn');
  const clipsHeading = document.getElementById('clipsHeading');
  const heroStats = document.getElementById('heroStats');
  const clipsList = document.getElementById('clipsList');
  const filterDateFrom = document.getElementById('filterDateFrom');
  const filterDateTo = document.getElementById('filterDateTo');
  const clearDateFilterBtn = document.getElementById('clearDateFilterBtn');

  const overlay = document.getElementById('overlay');
  const sbUrlInput = document.getElementById('sbUrl');
  const sbKeyInput = document.getElementById('sbKey');
  const modalStatus = document.getElementById('modalStatus');

  clipDateInput.value = new Date().toLocaleDateString('en-CA');

  // ---------- Unified mode switching ----------
  function setMode(next) {
    mode = next;
    studio.dataset.mode = next;
    const inWatch = next === 'watch';
    const inCam = next === 'camera';
    const inReview = next === 'review';

    backLink.hidden = !inWatch;
    camCloseBtn.hidden = inWatch;
    muteBtn.hidden = !inWatch;
    settingsBtn.hidden = !inWatch;
    camFlipBtn.hidden = !inCam;
    camTimer.hidden = !inCam;
    recTopBar.hidden = !inCam;

    if (!inWatch) {
      activeVid.pause();
      isPlaying = false;
    }
    if (!inCam) stopCamera();
    if (!inReview && reviewObjectUrl) {
      reviewVideo.pause();
      reviewVideo.removeAttribute('src');
      URL.revokeObjectURL(reviewObjectUrl);
      reviewObjectUrl = null;
    }
  }

  function flashPlayIcon(icon) {
    playFlashIcon.textContent = icon;
    playFlash.classList.add('show');
    setTimeout(() => playFlash.classList.remove('show'), 380);
  }

  // ---------- Drawer ----------
  function openDrawer() {
    drawer.classList.add('open');
    drawer.setAttribute('aria-hidden', 'false');
    drawerBackdrop.hidden = false;
  }
  function closeDrawer() {
    drawer.classList.remove('open');
    drawer.setAttribute('aria-hidden', 'true');
    drawerBackdrop.hidden = true;
  }
  drawerBtn.addEventListener('click', openDrawer);
  drawerCloseBtn.addEventListener('click', closeDrawer);
  drawerBackdrop.addEventListener('click', closeDrawer);

  // ---------- Config ----------
  function openModal() {
    overlay.classList.add('open');
    modalStatus.textContent = '';
    modalStatus.className = 'modal-status';
  }
  function closeModal() { overlay.classList.remove('open'); }
  settingsBtn.addEventListener('click', openModal);
  emptyConnectBtn.addEventListener('click', openModal);
  document.getElementById('closeModal').addEventListener('click', closeModal);
  overlay.addEventListener('click', e => { if (e.target === overlay) closeModal(); });

  function initClient(url, key) {
    try { sb = window.supabase.createClient(url, key); return true; }
    catch { return false; }
  }

  function updateEmptyState() {
    if (!sb) {
      stageEmpty.hidden = false;
      emptySub.textContent = 'Connect your Supabase project to record and watch your daily movie.';
      emptyConnectBtn.hidden = false;
      return;
    }
    emptyConnectBtn.hidden = true;
    stageEmpty.hidden = playlist.length > 0;
    emptySub.textContent = allClips.length
      ? 'No clips match this date range.'
      : 'Tap the amber button below to capture your first moment.';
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
    updateEmptyState();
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
      modalStatus.textContent = 'Query failed: ' + error.message;
      modalStatus.className = 'modal-status bad';
      return;
    }
    localStorage.setItem(CONFIG_KEY, JSON.stringify({ url, key }));
    modalStatus.textContent = 'Connected.';
    modalStatus.className = 'modal-status ok';
    updateEmptyState();
    loadClips();
    setTimeout(closeModal, 500);
  });

  // ---------- Load & sign clips ----------
  async function loadClips() {
    if (!sb) return;
    const { data, error } = await sb
      .from('daily_clips')
      .select('*')
      .order('clip_date', { ascending: true })
      .order('created_at', { ascending: true });
    if (error) { console.error('Failed to load clips:', error); return; }

    allClips = data || [];
    const keys = allClips
      .filter(c => c.storage_provider === 'r2' || c.storage_provider === 'b2')
      .map(c => c.storage_key);
    signedUrls = {};
    if (keys.length) {
      const { data: signed, error: signErr } = await sb.functions.invoke('reel-r2', {
        body: { action: 'sign-read', keys },
      });
      if (signErr) console.error('Signing failed:', signErr);
      else signedUrls = signed?.urls || {};
    }
    applyFilter();
  }

  function applyFilter() {
    const now = new Date();
    const yearPrefix = String(now.getFullYear());
    const monthPrefix = `${yearPrefix}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    const fromVal = filterDateFrom.value;
    const toVal = filterDateTo.value;

    clearDateFilterBtn.hidden = !(fromVal || toVal);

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

    const totalSec = playlist.reduce((s, c) => s + (Number(c.duration_sec) || 0), 0);
    const mins = Math.floor(totalSec / 60);
    const secs = Math.round(totalSec % 60);
    heroStats.textContent = playlist.length
      ? `${playlist.length} clip${playlist.length === 1 ? '' : 's'} · ${mins ? `${mins}m ${secs}s` : `${secs}s`}`
      : 'No clips in this range.';

    currentIndex = 0;
    updateEmptyState();
    renderSegmentsAndList();

    if (playlist.length) {
      cueClip(0, false);
    } else {
      activeVid.pause();
      activeVid.removeAttribute('src');
      stageOverlay.hidden = true;
      clipCounter.textContent = '0';
    }
  }

  function renderSegmentsAndList() {
    if (!playlist.length) {
      reelSegments.innerHTML = '';
      clipsList.innerHTML = '<p style="color:var(--muted);font-size:13px;margin:8px 0">No clips found.</p>';
      return;
    }

    reelSegments.innerHTML = playlist.map((_, idx) =>
      `<button type="button" class="reel-seg${idx < currentIndex ? ' done' : ''}" data-seg="${idx}" aria-label="Clip ${idx + 1}"><span class="reel-seg-fill"></span></button>`
    ).join('');
    reelSegments.querySelectorAll('.reel-seg').forEach(seg => {
      seg.addEventListener('click', () => cueClip(Number(seg.dataset.seg), true));
    });

    clipsList.innerHTML = playlist.map((c, idx) => {
      const dObj = new Date(c.clip_date + 'T12:00:00');
      const dd = String(dObj.getDate()).padStart(2, '0');
      const mon = dObj.toLocaleDateString(undefined, { month: 'short' });
      const dur = c.duration_sec ? `${Number(c.duration_sec).toFixed(1)}s` : '';
      const mb = c.size_bytes ? `${(c.size_bytes / (1024 * 1024)).toFixed(1)} MB` : '';
      const meta = [dur, mb].filter(Boolean).join(' · ');
      return `<div class="clip-item${idx === currentIndex ? ' playing' : ''}" data-idx="${idx}">
        <div class="clip-day-badge">
          <span class="clip-day-num">${dd}</span>
          <span class="clip-day-mon">${mon}</span>
        </div>
        <div class="clip-item-body">
          <div class="clip-item-cap">${escapeHtml(c.caption || c.clip_date)}</div>
          ${meta ? `<div class="clip-item-meta">${meta}</div>` : ''}
        </div>
        <button type="button" class="clip-del" data-del="${c.id}" data-key="${escapeHtml(c.storage_key)}" title="Delete">×</button>
      </div>`;
    }).join('');

    clipsList.querySelectorAll('.clip-item').forEach(el => {
      el.addEventListener('click', e => {
        if (e.target.closest('.clip-del')) return;
        closeDrawer();
        setMode('watch');
        cueClip(Number(el.dataset.idx), true);
      });
    });
    clipsList.querySelectorAll('.clip-del').forEach(btn => {
      btn.addEventListener('click', async e => {
        e.stopPropagation();
        if (!confirm('Delete this clip permanently?')) return;
        btn.disabled = true;
        await sb.functions.invoke('reel-r2', { body: { action: 'delete', key: btn.dataset.key } }).catch(console.warn);
        await sb.from('daily_clips').delete().eq('id', btn.dataset.del);
        loadClips();
      });
    });
  }

  // ---------- Seamless double-buffered playback ----------
  function urlFor(clip) { return signedUrls[clip.storage_key] || ''; }

  function preloadNext(idx) {
    if (playlist.length <= 1) return;
    const nextUrl = urlFor(playlist[(idx + 1) % playlist.length]);
    if (nextUrl && standbyVid.src !== nextUrl) {
      standbyVid.src = nextUrl;
      standbyVid.load();
    }
  }

  function updateOverlay(clip) {
    const d = new Date(clip.clip_date + 'T12:00:00');
    stageDate.textContent = d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
    stageCaption.textContent = clip.caption || '';
    stageOverlay.hidden = false;
    clipCounter.textContent = `${currentIndex + 1}/${playlist.length}`;
    clipsList.querySelectorAll('.clip-item').forEach((el, i) => el.classList.toggle('playing', i === currentIndex));
    reelSegments.querySelectorAll('.reel-seg').forEach((seg, i) => {
      seg.classList.toggle('done', i < currentIndex);
      const fill = seg.querySelector('.reel-seg-fill');
      if (fill) fill.style.transform = i < currentIndex ? 'scaleX(1)' : 'scaleX(0)';
    });
  }

  function cueClip(idx, autoplay) {
    if (!playlist.length) return;
    currentIndex = (idx + playlist.length) % playlist.length;
    const clip = playlist[currentIndex];
    const url = urlFor(clip);
    if (!url) return;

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
      activeVid.play().catch(console.warn);
    } else {
      isPlaying = false;
    }
  }

  [vidA, vidB].forEach(v => {
    v.addEventListener('ended', e => {
      if (e.target !== activeVid) return;
      if (playlist.length > 1) cueClip(currentIndex + 1, true);
      else { isPlaying = false; flashPlayIcon('replay'); }
    });
    v.addEventListener('timeupdate', e => {
      if (e.target !== activeVid || !playlist.length) return;
      const frac = activeVid.duration ? activeVid.currentTime / activeVid.duration : 0;
      const seg = reelSegments.children[currentIndex];
      const fill = seg?.querySelector('.reel-seg-fill');
      if (fill) fill.style.transform = `scaleX(${Math.min(1, frac)})`;
    });
  });

  document.getElementById('playBtn').addEventListener('click', () => {
    if (!playlist.length) return;
    if (isPlaying) {
      activeVid.pause();
      isPlaying = false;
      flashPlayIcon('pause');
    } else {
      isPlaying = true;
      activeVid.muted = isMuted;
      activeVid.play().catch(console.warn);
      flashPlayIcon('play_arrow');
    }
  });
  document.getElementById('prevBtn').addEventListener('click', () => { if (playlist.length) cueClip(currentIndex - 1, true); });
  document.getElementById('nextBtn').addEventListener('click', () => { if (playlist.length) cueClip(currentIndex + 1, true); });
  muteBtn.addEventListener('click', () => {
    isMuted = !isMuted;
    vidA.muted = isMuted;
    vidB.muted = isMuted;
    muteIcon.textContent = isMuted ? 'volume_off' : 'volume_up';
  });

  // Range & date filters
  document.getElementById('rangeFilters').addEventListener('click', e => {
    const btn = e.target.closest('button');
    if (!btn) return;
    document.querySelectorAll('#rangeFilters button').forEach(b => b.classList.toggle('active', b === btn));
    activeRange = btn.dataset.range;
    filterDateFrom.value = '';
    filterDateTo.value = '';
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
  filterDateFrom.addEventListener('change', onCustomDateChange);
  filterDateTo.addEventListener('change', onCustomDateChange);
  clearDateFilterBtn.addEventListener('click', () => {
    filterDateFrom.value = '';
    filterDateTo.value = '';
    onCustomDateChange();
  });

  // ---------- Camera studio (inside same frame) ----------
  function resetRecUI() {
    camTimer.textContent = `${targetDurationSec}s`;
    camTimer.classList.remove('live');
    camProgressFill.style.transform = 'scaleX(0)';
    camRingFill.style.strokeDashoffset = String(RING_CIRC);
    camLastTenths = -1;
    shutterBtn.classList.remove('recording');
    shutterBtn.setAttribute('aria-label', mode === 'camera' ? 'Start recording' : 'Open camera');
  }

  function stopCamera() {
    if (camAutoStopId) { clearTimeout(camAutoStopId); camAutoStopId = null; }
    if (camRafId) { cancelAnimationFrame(camRafId); camRafId = null; }
    if (camRecorder && camRecorder.state !== 'inactive') {
      camRecorder.onstop = null;
      camRecorder.stop();
    }
    camRecorder = null;
    if (camStream) { camStream.getTracks().forEach(t => t.stop()); camStream = null; }
    if (camAudioTrack) { camAudioTrack.stop(); camAudioTrack = null; }
    camVideo.srcObject = null;
    camVideo.classList.remove('flipping');
    resetRecUI();
  }

  async function cacheCameraDevices() {
    try {
      const list = await navigator.mediaDevices.enumerateDevices();
      const videos = list.filter(d => d.kind === 'videoinput');
      for (const d of videos) {
        const lbl = (d.label || '').toLowerCase();
        if (lbl.includes('front') || lbl.includes('user')) camDevices.user ||= d.deviceId;
        else if (lbl.includes('back') || lbl.includes('rear') || lbl.includes('environment')) camDevices.environment ||= d.deviceId;
      }
      // Fallback if labels are generic on a 2-camera device
      if (videos.length >= 2 && (!camDevices.user || !camDevices.environment)) {
        camDevices.user ||= videos[0].deviceId;
        camDevices.environment ||= videos[videos.length - 1].deviceId;
      }
    } catch {}
  }

  async function openCamera() {
    if (!sb) { openModal(); return; }
    const isMobile = window.matchMedia('(max-width: 720px), (pointer: coarse)').matches;
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      cameraInput.click();
      return;
    }
    camFacing = isMobile ? 'environment' : 'user';
    setMode('camera');
    await startStream(false);
  }

  async function startStream(isFlip) {
    if (isSwitchingCam) return;
    isSwitchingCam = true;
    shutterBtn.disabled = true;

    if (isFlip) {
      camVideo.classList.add('flipping');
      camFlipBtn.classList.add('spinning');
      camStatus.textContent = '';
    } else {
      camStatus.textContent = 'Starting camera…';
      camStatus.className = 'studio-toast';
    }

    try {
      // Stop only old video track; keep microphone track alive for faster flips
      if (camStream) {
        camStream.getVideoTracks().forEach(t => t.stop());
      }

      const cachedId = camDevices[camFacing];
      const videoConstraint = cachedId
        ? { deviceId: { exact: cachedId }, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30, max: 30 } }
        : { facingMode: camFacing, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30, max: 30 } };

      const needsAudio = !camAudioTrack || camAudioTrack.readyState !== 'live';
      const nextStream = await navigator.mediaDevices.getUserMedia({
        video: videoConstraint,
        audio: needsAudio,
      });

      if (needsAudio) {
        camAudioTrack = nextStream.getAudioTracks()[0] || null;
      }
      const tracks = [...nextStream.getVideoTracks()];
      if (camAudioTrack) tracks.push(camAudioTrack);
      camStream = new MediaStream(tracks);

      camVideo.srcObject = camStream;
      await camVideo.play().catch(() => {});
      if (!camDevices.user || !camDevices.environment) cacheCameraDevices();

      camStatus.textContent = '';
      shutterBtn.disabled = false;
    } catch {
      camStatus.textContent = 'Camera/mic blocked — tap Gallery below.';
      camStatus.className = 'studio-toast bad';
    } finally {
      camVideo.classList.remove('flipping');
      setTimeout(() => camFlipBtn.classList.remove('spinning'), 280);
      isSwitchingCam = false;
    }
  }

  function startRecording() {
    if (!camStream) return;
    const limitMs = targetDurationSec * 1000;
    camChunks = [];
    const mimeType = MediaRecorder.isTypeSupported('video/webm;codecs=vp8,opus')
      ? 'video/webm;codecs=vp8,opus'
      : MediaRecorder.isTypeSupported('video/webm') ? 'video/webm' : '';
    camRecorder = mimeType ? new MediaRecorder(camStream, { mimeType, videoBitsPerSecond: 2_500_000 }) : new MediaRecorder(camStream);
    camRecorder.ondataavailable = e => { if (e.data.size > 0) camChunks.push(e.data); };
    camRecorder.onstop = () => {
      if (camAutoStopId) { clearTimeout(camAutoStopId); camAutoStopId = null; }
      if (camRafId) { cancelAnimationFrame(camRafId); camRafId = null; }
      const type = camRecorder?.mimeType?.split(';')[0] || 'video/webm';
      const ext = type.includes('mp4') ? 'mp4' : 'webm';
      const blob = new Blob(camChunks, { type });
      const file = new File([blob], `clip-${Date.now()}.${ext}`, { type });
      enterReview(file);
    };
    camRecorder.start();
    camStartedAt = performance.now();
    camLastTenths = -1;
    camTimer.classList.add('live');
    shutterBtn.classList.add('recording');
    shutterBtn.setAttribute('aria-label', 'Stop recording');

    const tick = () => {
      if (!camRecorder || camRecorder.state !== 'recording') return;
      const elapsed = Math.min(limitMs, performance.now() - camStartedAt);
      const frac = elapsed / limitMs;
      camProgressFill.style.transform = `scaleX(${frac})`;
      camRingFill.style.strokeDashoffset = String(RING_CIRC * (1 - frac));
      const tenths = Math.floor(elapsed / 100);
      if (tenths !== camLastTenths) {
        camLastTenths = tenths;
        camTimer.textContent = `${(tenths / 10).toFixed(1)}s / ${targetDurationSec}s`;
      }
      if (elapsed < limitMs) {
        camRafId = requestAnimationFrame(tick);
      }
    };
    camRafId = requestAnimationFrame(tick);

    camAutoStopId = setTimeout(() => {
      if (camRecorder && camRecorder.state === 'recording') camRecorder.stop();
    }, limitMs);
  }

  // Shutter button acts seamlessly across modes:
  // watch -> open camera | camera -> start/stop recording
  shutterBtn.addEventListener('click', () => {
    if (mode === 'watch') openCamera();
    else if (mode === 'camera') {
      if (camRecorder && camRecorder.state === 'recording') camRecorder.stop();
      else startRecording();
    }
  });

  camCloseBtn.addEventListener('click', () => setMode('watch'));
  camFlipBtn.addEventListener('click', async () => {
    if (isSwitchingCam || (camRecorder && camRecorder.state === 'recording')) return;
    camFacing = camFacing === 'user' ? 'environment' : 'user';
    await startStream(true);
  });

  document.querySelectorAll('#durationPills button').forEach(btn => {
    btn.addEventListener('click', () => {
      if (camRecorder && camRecorder.state === 'recording') return;
      targetDurationSec = Number(btn.dataset.sec);
      document.querySelectorAll('#durationPills button').forEach(b => b.classList.toggle('active', b === btn));
      camTimer.textContent = `${targetDurationSec}s`;
    });
  });

  galleryBtn.addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', () => {
    if (fileInput.files[0]) enterReview(fileInput.files[0]);
    fileInput.value = '';
  });
  cameraInput.addEventListener('change', () => {
    if (cameraInput.files[0]) enterReview(cameraInput.files[0]);
    cameraInput.value = '';
  });

  // ---------- Review & direct-to-B2 upload ----------
  function enterReview(file) {
    pendingFile = file;
    clipDateInput.value = new Date().toLocaleDateString('en-CA');
    clipCaptionInput.value = '';
    uploadProgress.hidden = true;
    uploadProgressFill.style.width = '0%';
    uploadStatus.textContent = '';
    uploadBtn.disabled = false;
    setMode('review');
    reviewObjectUrl = URL.createObjectURL(file);
    reviewVideo.src = reviewObjectUrl;
    reviewVideo.play().catch(() => {});
  }

  retakeBtn.addEventListener('click', () => openCamera());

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
    if (!pendingFile) return;

    const clipDate = clipDateInput.value || new Date().toLocaleDateString('en-CA');
    const caption = clipCaptionInput.value.trim() || null;
    const ext = pendingFile.name.split('.').pop().toLowerCase() || 'mp4';

    uploadBtn.disabled = true;
    retakeBtn.disabled = true;
    uploadProgress.hidden = false;
    uploadProgressFill.style.width = '0%';
    uploadStatus.textContent = 'Preparing…';

    try {
      const durationSec = await readVideoDuration(pendingFile);
      const { data: signed, error: signErr } = await sb.functions.invoke('reel-r2', {
        body: { action: 'sign-upload', clip_date: clipDate, ext },
      });
      if (signErr) throw signErr;

      await putWithProgress(signed.uploadUrl, pendingFile, pct => {
        uploadProgressFill.style.width = `${pct}%`;
        uploadStatus.textContent = `Uploading… ${pct}%`;
      });

      const { error: insErr } = await sb.from('daily_clips').insert({
        clip_date: clipDate,
        storage_provider: signed.provider || 'b2',
        storage_key: signed.storageKey,
        mime_type: pendingFile.type || 'video/mp4',
        size_bytes: pendingFile.size,
        duration_sec: durationSec,
        caption,
      });
      if (insErr) throw insErr;

      pendingFile = null;
      setMode('watch');
      await loadClips();
      if (playlist.length) cueClip(playlist.length - 1, true);
    } catch (e) {
      console.error('Upload failed:', e);
      uploadStatus.textContent = 'Upload failed: ' + (e.message || e);
      uploadBtn.disabled = false;
    } finally {
      retakeBtn.disabled = false;
    }
  });

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  loadConfig();
})();
