/* 两个 main.js 共用的界面事件。只在 DOMContentLoaded 初始化完成后访问播放实例。 */
// 存储被禁用或配额不足时，当前页仍可播放；不把会话项写入持久存储。
function playerStorage(key) {
  const fallback = new Map();
  let notified = false;
  function write(name, value) {
    try {
      if (value === null) window[key].removeItem(name);
      else window[key].setItem(name, value);
      fallback.delete(name);
    } catch {
      fallback.set(name, value);
      if (!notified) window.uiToast('浏览器存储不可用，本次更改仅在当前页面生效');
      notified = true;
    }
  }
  return {
    getItem(name) {
      if (fallback.has(name)) return fallback.get(name);
      try { return window[key].getItem(name); } catch { return null; }
    },
    setItem(name,value) { write(name, String(value)); },
    removeItem(name) { write(name, null); }
  };
}
const playerPrefs = playerStorage('localStorage');
const playerSession = playerStorage('sessionStorage');

// FLV/MKV 才按需加载原有的 XGPlayer 依赖；普通视频和首页不再等待外部 CDN。
let playbackGeneration = 0;
const extensionLoads = new Map();
function loadExtension(asset) {
  if (extensionLoads.has(asset)) return extensionLoads.get(asset);
  const task = new Promise((resolve,reject) => {
    const css = asset.endsWith('.css');
    const tag = document.createElement(css ? 'link' : 'script');
    const url = 'https://unpkg.byted-static.com/' + asset;
    if (css) { tag.rel = 'stylesheet'; tag.href = url; }
    else tag.src = url;
    const timer = setTimeout(fail,10000);
    function fail() {
      clearTimeout(timer); tag.onerror = tag.onload = null;
      tag.remove(); extensionLoads.delete(asset); reject(new Error('播放组件加载超时或失败'));
    }
    tag.onerror = fail;
    tag.onload = () => { clearTimeout(timer); resolve(); };
    document.head.appendChild(tag);
  });
  extensionLoads.set(asset,task);
  return task;
}
async function startExtendedPlayback(url, file, flv, resume = null) {
  const generation = playbackGeneration;
  updateStatus('loading','正在加载播放组件…');
  try {
    await Promise.all([loadExtension('xgplayer/3.0.21/dist/index.min.css'), loadExtension('xgplayer/3.0.21/dist/index.min.js')]);
    if (generation !== playbackGeneration) return;
    if (flv) await loadExtension('xgplayer-flv/3.0.21/dist/index.min.js');
    if (generation !== playbackGeneration) return;
    if (typeof Player !== 'function' || (flv && typeof FlvPlayer === 'undefined')) throw new Error();
    playWithXGPlayer(url, file, resume);
  } catch {
    if (generation !== playbackGeneration) return;
    if (flv) showPlayError('format','FLV 播放组件无法加载，请检查网络后重试',url);
    else playWithNativePlayer(url, false, file, resume);
  }
}

function readPlayerSettings(value) {
  try { return JSON.parse(value) || {}; } catch { return {}; }
}
function storedVolume() {
  const n = Number(playerPrefs.getItem('volumePercentage') ?? 100);
  return Number.isFinite(n) && n >= 0 && n <= 100 ? n : 100;
}
function setupVolumeSync() {
  const mute = document.getElementById('muteControl');
  const saved = Number(playerPrefs.getItem('savedVolumeBeforeMute'));
  if (saved > 0 && saved <= 1) savedVolumeBeforeMute = saved;
  const setVolume = percent => {
    if (!activePlayer) return;
    const value = percent / 100;
    // iOS 系统音量可能只读，静音使用媒体元素的 muted 属性。
    activePlayer.muted = value === 0;
    activePlayer.volume = value;
    for (const slider of [volumeSlider, inVideoVolumeSlider]) slider.value = percent;
    for (const label of [volumePercentageDisplay, inVideoVolumePercentageDisplay]) label.textContent = `${percent}%`;
    const icon = value === 0 ? 'off' : value < 0.5 ? 'down' : 'up';
    volumeIcon.className = inVideoVolumeIcon.className = `fas fa-volume-${icon}`;
    mute.setAttribute('aria-pressed', String(value === 0));
    if (value > 0) savedVolumeBeforeMute = value;
  };
  function save(value) {
    setVolume(value);
    playerPrefs.setItem('volumePercentage', String(value));
    if (value > 0) playerPrefs.setItem('savedVolumeBeforeMute', String(value / 100));
    showControls();
  }
  for (const slider of [volumeSlider, inVideoVolumeSlider]) slider.addEventListener('input', () => save(+slider.value));
  mute.addEventListener('click', () => save(+volumeSlider.value ? 0 : Math.round(savedVolumeBeforeMute * 100) || 100));
  setVolume(storedVolume());
  activePlayer.defaultPlaybackRate = activePlayer.playbackRate = storedRate();
}
function storedRate() {
  const rate = Number(playerPrefs.getItem('playbackRate'));
  return [0.5,0.75,1,1.25,1.5,2].includes(rate) ? rate : 1;
}
function setupSpeedDropdown() {
  const button = document.getElementById('speedBtn');
  const dropdown = document.getElementById('speedDropdown');
  button.setAttribute('aria-controls','speedMenu');
  button.setAttribute('aria-expanded','false');
  function select(rate) {
    button.textContent = `${rate}×`;
    button.setAttribute('aria-label', `播放速度 ${rate} 倍`);
    for (const option of dropdown.querySelectorAll('[data-speed]')) {
      const active = +option.dataset.speed === rate;
      option.classList.toggle('active-speed-btn',active);
      option.setAttribute('aria-pressed', String(active));
    }
  }
  select(storedRate());
  function setOpen(open) {
    dropdown.classList.toggle('open',open);
    button.setAttribute('aria-expanded',String(open));
    showControls();
  }
  button.addEventListener('click', () => setOpen(!dropdown.classList.contains('open')));
  for (const option of dropdown.querySelectorAll('[data-speed]')) {
    option.addEventListener('click', () => {
      changeSpeed(+option.dataset.speed, option);
      select(+option.dataset.speed);
      setOpen(false);
      button.focus({preventScroll:true});
    });
  }
  document.addEventListener('click', e => {
    if (dropdown.classList.contains('open') && !dropdown.contains(e.target)) setOpen(false);
  });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && dropdown.classList.contains('open')) { setOpen(false); button.focus(); }
  });
  dropdown.addEventListener('focusout', e => { if (e.relatedTarget && !dropdown.contains(e.relatedTarget)) setOpen(false); });
}

// 直播没有可拖动的总时长，不向 range 写入 Infinity。
function syncProgress(time = activePlayer?.currentTime) {
  const duration = activePlayer?.duration;
  const canSeek = Number.isFinite(duration) && duration > 0;
  const current = Number.isFinite(time) ? Math.max(0,time) : 0;
  const max = canSeek ? duration : 0;
  for (const slider of [seekSlider,inVideoSeekSlider]) {
    if (+slider.max !== max) slider.max = max;
    slider.disabled = !canSeek;
    slider.value = canSeek ? current : 0;
  }
  const total = duration === Infinity ? '直播' : formatTime(max);
  const elapsed = formatTime(current);
  if (durationDisplay.textContent !== total) durationDisplay.textContent = inVideoDurationDisplay.textContent = total;
  if (currentTimeDisplay.textContent !== elapsed) currentTimeDisplay.textContent = inVideoCurrentTimeDisplay.textContent = elapsed;
  inVideoSeekSlider.style.setProperty('--seek-pct', `${canSeek ? Math.min(100,100*current/max) : 0}%`);
}
function startProgressBarUpdate() {
  stopProgressBarUpdate();
  let last = -Infinity;
  function tick(now) {
    if (!activePlayer || activePlayer.paused || isSeeking || isKeyboardSeeking) return;
    if (now-last >= 125) { syncProgress(); last = now; }
    animationFrameId = requestAnimationFrame(tick);
  }
  animationFrameId = requestAnimationFrame(tick);
}
function stopProgressBarUpdate() {
  cancelAnimationFrame(animationFrameId);
  animationFrameId = null;
}
function globalSeekedHandler() {
  if (!activePlayer || !currentVideoUrl) return;
  if (isSeeking && pendingSeekTime == null) return;
  if (isKeyboardSeeking && pendingSeekTime == null) return;
  const resume = wasPlayingBeforeSeek;
  isSeeking = isKeyboardSeeking = wasPlayingBeforeSeek = false;
  pendingSeekTime = null;
  syncProgress();
  if (resume && activePlayer.paused) togglePlayPause();
  if (!activePlayer.paused) startProgressBarUpdate();
}
function beginSeek() {
  clearTimeout(keyboardSeekTimeout);
  if (!isSeeking && !isKeyboardSeeking) wasPlayingBeforeSeek = !activePlayer.paused;
  pendingSeekTime = null;
  stopProgressBarUpdate();
  activePlayer.pause();
  showControls();
}
function commitSeek(value) {
  if (!activePlayer || !Number.isFinite(activePlayer.duration)) return globalSeekedHandler();
  pendingSeekTime = value;
  if (Math.abs(activePlayer.currentTime - value) < .01) globalSeekedHandler();
  else activePlayer.currentTime = value;
}
function setupSeekEvents() {
  for (const slider of [seekSlider,inVideoSeekSlider]) {
    slider.disabled = true;
    slider.addEventListener('pointerdown',e => {
      if (!e.isPrimary || e.button !== 0) return;
      beginSeek(); isKeyboardSeeking = false; isSeeking = true;
      slider.setPointerCapture(e.pointerId);
    });
    slider.addEventListener('input',() => syncProgress(+slider.value));
    slider.addEventListener('change',() => {
      if (!isSeeking && pendingSeekTime == null) commitSeek(+slider.value);
    });
    slider.addEventListener('lostpointercapture',() => { if (isSeeking && pendingSeekTime == null) commitSeek(+slider.value); });
  }
}
function markPlaybackEnded() {
  stopProgressBarUpdate();
  clearTimeout(waitingTimer);
  syncProgress();
  for (const icon of [playPauseIcon, inVideoPlayPauseIcon]) {
    if (icon) icon.className = 'fas fa-play';
  }
  showControls();
  updateStatus('stopped', '播放已结束');
}
function resetPlaybackUI(switchingSource) {
  // 线路切换时保留全屏；停止或报错时退出，避免只剩空的视频容器。
  if (!switchingSource && (document.fullscreenElement || document.webkitFullscreenElement) === videoContainerElement) {
    toggleFullscreen();
  }
  playbackGeneration++;
  clearTimeout(keyboardSeekTimeout);
  clearTimeout(controlsHideTimeout);
  wasPlayingBeforeSeek = isKeyboardSeeking = isSeeking = false;
  pendingSeekTime = null;
  document.getElementById('speedDropdown').classList.remove('open');
  document.getElementById('speedBtn').setAttribute('aria-expanded','false');
  document.getElementById('stopPlaybackBtn').disabled = true;
  inVideoSeekSlider.disabled = true;
  inVideoSeekSlider.style.setProperty('--seek-pct','0%');
}
async function togglePlayPause() {
  if (!currentVideoUrl || !activePlayer) return;
  const generation = playbackGeneration;
  try {
    if (activePlayer.paused) await activePlayer.play();
    else activePlayer.pause();
  } catch (e) {
    if (generation === playbackGeneration && e.name !== 'AbortError') updateStatus('error','无法继续播放，请重新加载视频');
  }
}
async function toggleFullscreen() {
  if (!videoContainerElement || !currentVideoUrl) return;
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else if (document.webkitFullscreenElement) document.webkitExitFullscreen();
    else if (videoContainerElement.requestFullscreen && document.fullscreenEnabled !== false) await videoContainerElement.requestFullscreen();
    else if (videoContainerElement.webkitRequestFullscreen) videoContainerElement.webkitRequestFullscreen();
    else {
      const video = activePlayer.video || activePlayer;
      if (!video.webkitEnterFullscreen) throw new Error();
      video.webkitEnterFullscreen();
    }
  } catch { window.uiToast('浏览器未允许全屏，请使用系统全屏功能'); }
}
function setupKeyboardEvents() {
  const url = document.getElementById('videoURL');
  url.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.isComposing) document.getElementById('loadVideoBtn').click(); });
  document.addEventListener('keydown', e => {
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.isComposing || !currentVideoUrl || !activePlayer) return;
    if (e.target.closest('input,textarea,select,button,a,[contenteditable],.drawer-panel,.ui-dialog')) return;
    if (e.key === ' ') { e.preventDefault(); if (!e.repeat) togglePlayPause(); }
    if (!['ArrowLeft','ArrowRight'].includes(e.key) || !Number.isFinite(activePlayer.duration) || isSeeking) return;
    e.preventDefault();
    if (!isKeyboardSeeking) keyboardSeekCurrentTime = activePlayer.currentTime;
    beginSeek(); isKeyboardSeeking = true;
    keyboardSeekCurrentTime = Math.max(0,Math.min(activePlayer.duration,keyboardSeekCurrentTime + (e.key === 'ArrowRight' ? 5 : -5)));
    syncProgress(keyboardSeekCurrentTime);
    keyboardSeekTimeout = setTimeout(() => commitSeek(keyboardSeekCurrentTime),200);
  });
}
function setupPlayerUI() {
  const byId = id => document.getElementById(id);
  const app = byId('app-container');
  const shade = document.createElement('div');
  shade.className = 'drawer-shade'; shade.hidden = true; document.body.appendChild(shade);
  const theme = byId('themeToggle');
  const syncTheme = () => {
    const dark = document.body.classList.contains('dark-mode');
    theme.title = dark ? '切换到浅色模式' : '切换到深色模式';
    theme.setAttribute('aria-label',theme.title);
  };
  theme.addEventListener('click', () => {
    playerPrefs.setItem('darkMode',document.body.classList.toggle('dark-mode'));
    syncTheme();
  });
  syncTheme();
  // 恢复设置时，数值和滑块使用同一个来源。
  for (const slider of document.querySelectorAll('#settingsPanel input[type="range"]')) {
    const label = byId(slider.id.replace(/Slider$/, 'Value'));
    const unit = slider.id === 'backgroundBlurSlider' ? 'px' : slider.id === 'sharpenSlider' ? '' : '%';
    if (label) label.textContent = slider.value + unit;
  }
  nativeVideoPlayer.addEventListener('playing', () => {
    if (activePlayer !== nativeVideoPlayer || !currentVideoUrl || nativeVideoPlayer.paused) return;
    clearTimeout(waitingTimer);
    updateStatus('playing', '正在播放 (' + activePlayer.playbackRate + 'x)');
  });
  nativeVideoPlayer.addEventListener('error', () => {
    if (activePlayer !== nativeVideoPlayer || currentPlayingMethod !== 'native' || !currentVideoUrl || !nativeVideoPlayer.error) return;
    showPlayError('format','无法播放，请检查视频地址或格式',currentVideoUrl);
  });
  let current = null;
  function close() {
    if (!current) return;
    const {panel,trigger} = current;
    panel.classList.remove('open'); panel.inert = true; app.inert = false;
    trigger.setAttribute('aria-expanded','false'); shade.hidden = true; current = null;
    trigger.focus({preventScroll:true});
  }
  shade.addEventListener('click',close);
  for (const [key,title] of [['Settings','设置'],['Playlist','播放列表'],['History','播放历史']]) {
    const trigger = byId(`header${key}ToggleBtn`);
    if (!trigger) continue;
    const panel = byId(key.toLowerCase()+'Panel');
    const exit = byId(`close${key}Btn`);
    trigger.setAttribute('aria-expanded','false'); trigger.setAttribute('aria-controls',panel.id);
    panel.inert = true; panel.setAttribute('role','dialog'); panel.setAttribute('aria-modal','true'); panel.setAttribute('aria-label',title);
    trigger.addEventListener('click',() => {
      close(); current = {panel,trigger}; app.inert = true; panel.inert = false; shade.hidden = false;
      trigger.setAttribute('aria-expanded','true'); panel.classList.add('open'); exit.focus({preventScroll:true});
    });
    exit.addEventListener('click',close);
    panel.addEventListener('click',e => {
      if (e.target.closest('.channel-play-btn,.epg-replay-btn,.history-item [onclick*="playFromHistory"]')) close();
    },true);
  }
  document.addEventListener('keydown',e => {
    if (!current || document.querySelector('.ui-dialog-backdrop')) return;
    if (e.key === 'Escape') { e.preventDefault(); close(); }
    if (e.key === 'Tab') {
      const controls = [...current.panel.querySelectorAll('button:enabled,input:enabled,[tabindex="0"]')].filter(el=>el.getClientRects().length);
      const first = controls[0], last = controls.at(-1);
      if (document.activeElement === (e.shiftKey ? first : last)) { e.preventDefault(); (e.shiftKey ? last : first).focus(); }
    }
  });
  for (const b of document.querySelectorAll('.header .btn')) b.title = b.getAttribute('aria-label');
  inVideoControls.addEventListener('focusin',showControls);
  inVideoControls.addEventListener('pointerup',showControls);
  inVideoControls.addEventListener('focusout',() => { if (currentVideoUrl) showControls(); });
  videoContainerElement.addEventListener('pointermove', e => { if (e.pointerType === 'mouse') showControls(); });
  videoContainerElement.addEventListener('click', e => {
    if (!inVideoControls.contains(e.target)) togglePlayPause();
  });
  function fullscreenChanged() {
    const full = (document.fullscreenElement || document.webkitFullscreenElement) === videoContainerElement;
    videoContainerElement.classList.toggle('fullscreen-active',full);
    inVideoFullscreenBtn.setAttribute('aria-label',full?'退出全屏':'全屏');
    inVideoFullscreenBtn.querySelector('i').className = full?'fas fa-compress':'fas fa-expand';
    showControls();
  }
  document.addEventListener('fullscreenchange',fullscreenChanged);
  document.addEventListener('webkitfullscreenchange',fullscreenChanged);
}
