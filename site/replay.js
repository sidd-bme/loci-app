/* The transcript is the timeline. A cue always refers to the edited clip clock. */
(() => {
  'use strict';
  const player = document.querySelector('.replay');
  if (!player) return;
  const host = player.parentElement;
  const modal = document.querySelector('.replay-modal');
  const find = s => player.querySelector(s);
  const list = [...document.querySelectorAll('.replay-transcript li')];
  const steps = list.map(li => ({
    time: Number(li.dataset.ms),
    channel: li.dataset.channel,
    actor: li.querySelector('.transcript-author').textContent,
    title: li.querySelector('strong').textContent,
    caption: li.querySelector('p').textContent,
    tool: li.querySelector('code')?.textContent,
    output: li.querySelector('div > span:last-child')?.textContent,
    point: li.dataset.focus ? li.dataset.focus.split(' ').map(Number) : null
  }));
  const chapters = [...player.querySelectorAll('[data-chapter]')];
  const stage = find('.replay-screen');
  const clip = find('video');
  const range = find('.replay-scrub input');
  const clock = find('.replay-clock');
  const actor = find('.replay-byline strong');
  const context = find('.replay-byline span');
  const zoom = find('.replay-zoom');
  const lines = find('.replay-lines');
  const first = find('.replay-line');
  const cues = steps.map((step, i) => {
    const el = i ? first.cloneNode(true) : first;
    el.querySelector('h3').textContent = step.title;
    el.querySelector('p').textContent = step.caption;
    const tool = el.querySelector('.replay-tool');
    const machine = step.tool?.includes('_');
    tool.textContent = machine ? step.tool : step.output || step.tool || '';
    tool.toggleAttribute('data-result', !machine);
    if (step.channel) el.dataset.channel = step.channel;
    if (i) {
      el.classList.remove('replay-line');
      lines.append(el);
    }
    return el;
  });
  const pin = find('.guide-pin');
  const showGuide = find('.replay-guide');
  const toggle = find('.replay-state');
  const controls = find('.replay-controls');
  const navigation = find('.replay-nav');
  const announcement = find('.replay-announcement');
  const duration = Number(range.max);
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const forced = matchMedia('(forced-colors: active)');
  const data = navigator.connection;
  const still = () => reduced.matches || forced.matches;
  const manual = () => still() || data?.saveData;
  const fit = Number(clip.width) / Number(clip.height);
  player.style.setProperty('--ratio', fit);
  let active = -1, group = -1, visible = false, wanted = !manual(), valid = false;
  let inspecting = false, failed = false, moving, tick, pendingSeek = null, dragging = false;
  let lastClock, time = 0;
  const stamp = ms => Math.floor(ms / 60000) + ':' + String(Math.floor(ms / 1000) % 60).padStart(2, '0');

  // A single transform maps source pixels into the viewport. Keep the guide
  // at screen size and apply the same map to its tip, including near the edges.
  let lens;
  function position(point, glide, zooming = false) {
    for (const anim of pin.getAnimations({subtree:true})) {
      if (anim !== moving) anim.cancel();
    }
    const {width, height} = stage.getBoundingClientRect();
    const close = point && valid && zoom.getAttribute('aria-pressed') === 'true';
    const scale = close ? Math.min(3.4, Math.max(1.65, clip.width / width)) : 1;
    const [x,y] = point || [.5,.5];
    stage.toggleAttribute('data-low', x > .75 && y > .74);
    const shift = fraction => Math.max(1 - scale, Math.min(0, .5 - fraction * scale));
    const dx = shift(x) * width, dy = shift(y) * height;
    const travel = glide && !still() && !clip.seeking;
    const timing = {duration: zooming ? 260 : 385, easing:'cubic-bezier(.22,.7,.23,1)'};
    const translate = (left,top) => 'translate3d(' + left + 'px,' + top + 'px,0)';
    const crop = scale === 1 ? 'none' : translate(dx,dy) + ' scale(' + scale + ')';
    if (lens || close || clip.style.transform !== 'none') {
      const from = travel ? getComputedStyle(clip).transform : '';
      lens?.cancel();
      lens = null;
      clip.style.transform = crop;
      if (travel) lens = clip.animate([{transform:from}, {transform:crop}], timing);
    } else clip.style.transform = crop;
    if (!point || showGuide.getAttribute('aria-pressed') !== 'true' || !valid) {
      moving?.cancel();
      pin.hidden = true;
      return;
    }
    const tx = x * width * scale + dx, ty = y * height * scale + dy;
    const to = translate(tx, ty);
    const from = travel && !pin.hidden ? getComputedStyle(pin).transform : '';
    moving?.cancel();
    pin.style.transform = to;
    pin.style.setProperty('--face', x > .65 ? -1 : 1);
    pin.style.setProperty('--tilt', y < .26 ? -1 : 1);
    pin.hidden = false;
    if (!from || from === 'none') return;
    // A zoom holds the same source point. Its tip must interpolate with
    // the movie, without the arc used to fly between different controls.
    if (zooming) {
      moving = pin.animate([{transform:from}, {transform:to}], timing);
      return;
    }
    // Trace a shallow arc between controls. The samples share a single
    // clock, so even a long flight lands before the next recorded cue.
    const start = new DOMMatrixReadOnly(from);
    const lift = Math.min(40, Math.hypot(start.e - tx, start.f - ty) * .16, Math.max(0, Math.min(ty,start.f) - 9));
    const path = Array.from({length:15}, (_, i) => {
      const t = i / 14;
      return { transform:translate(start.e + (tx - start.e) * t, start.f + (ty - start.f) * t - lift * 4 * t * (1 - t)) };
    });
    moving = pin.animate(path, {duration:418,easing:'cubic-bezier(.26,.06,.18,1)'});
    // Only the body leans in on landing, keeping the contact ring fixed.
    const body = pin.querySelector('.guide-body');
    const touch = pin.querySelector('.guide-touch');
    body.animate([{transform:'none'}, {transform:'translate(-1.5px,1.5px) rotate(-7deg) scale(.94)'}, {transform:'none'}],
      {delay:235,duration:370,easing:'ease-out'});
    // Blink on contact. Keep the same orientation at the top edge.
    for (const eye of body.querySelectorAll('.guide-eye')) {
      eye.animate([{transform:'none'}, {transform:'scaleY(.07)'}, {transform:'none'}],
        {delay:365,duration:158,easing:'ease-in-out'});
    }
    touch.animate([{opacity:.85,transform:'scale(1)'}, {opacity:0,transform:'scale(2.6)'}],
      {delay:320,duration:520,easing:'ease-out'});
  }

  function show(at, advance = false, announce = false) {
    time = Math.max(0, Math.min(duration, Math.round(at)));
    const i = Math.max(0, steps.findLastIndex(step => step.time <= time));
    if (!dragging) range.value = time;
    range.style.setProperty('--played', (100 * time / duration).toFixed(3) + '%');
    const display = stamp(time) + ' / ' + stamp(Math.round(duration / 1000) * 1000);
    if (lastClock !== display || i !== active) {
      clock.textContent = lastClock = display;
      range.setAttribute('aria-valuetext', display + ', ' + steps[i].title);
    }
    const entry = steps[i];
    if (announce) announcement.textContent = entry.actor + '. ' + entry.title + '. ' + entry.caption;
    if (i === active) return;
    cues[active]?.classList.remove('replay-line');
    list[active]?.removeAttribute('aria-current');
    list[i].setAttribute('aria-current','step');
    active = i;
    const text = cues[i];
    text.classList.add('replay-line');
    actor.textContent = entry.actor;
    context.textContent = entry.tool === 'submit_action' ? 'CPU wait shortened' : 'Scripted replay';
    find('.step-number').textContent = (i + 1) + ' / ' + steps.length;
    if (advance && !still()) {
      text.getAnimations().forEach(a => a.cancel());
      text.animate([{opacity:.4, transform:'translateY(5px)'}, {opacity:1, transform:'none'}],
        {duration:185, easing:'cubic-bezier(.17,.71,.24,1)'});
    }
    position(entry.point, advance);
    const k = chapters.findLastIndex(b => Number(b.dataset.chapter) <= i);
    if (k === group || k < 0) return;
    group = k;
    chapters.forEach((c,j) => j === k ? c.setAttribute('aria-current','step') : c.removeAttribute('aria-current'));
    const tab = chapters[k], bar = tab.parentElement;
    if (bar.scrollWidth > bar.clientWidth) {
      const distance = tab.getBoundingClientRect().left - bar.getBoundingClientRect().left
        + (tab.offsetWidth - bar.clientWidth) / 2;
      bar.scrollBy({left:distance,behavior:still() || !advance ? 'instant' : 'smooth'});
    }
  }
  function stopClock() {
    if (tick == null) return;
    if (clip.cancelVideoFrameCallback) clip.cancelVideoFrameCallback(tick);
    else cancelAnimationFrame(tick);
    tick = null;
  }
  function render(_, metadata) {
    tick = null;
    if (clip.paused || failed || !valid || dragging) return;
    if (!clip.seeking) show((metadata?.mediaTime ?? clip.currentTime) * 1000, true);
    tick = clip.requestVideoFrameCallback ? clip.requestVideoFrameCallback(render) : requestAnimationFrame(render);
  }
  function reflect() {
    const live = !clip.paused && !clip.ended;
    if (!live && active !== -1 && valid) position(steps[active].point, false);
    player.toggleAttribute('data-running', live);
    toggle.setAttribute('aria-label', live ? 'Pause guided replay' : 'Play guided replay');
    stopClock();
    if (live) render();
  }
  function fail() {
    failed = true;
    wanted = valid = false;
    clip.pause();
    player.removeAttribute('data-frame');
    show(0);
    find('.replay-error').hidden = false;
    pin.hidden = controls.hidden = navigation.hidden = find('.replay-chapters').hidden = true;
    list.forEach(li => { li.querySelector('button').disabled = true; });
  }
  function allowed() {
    return wanted && (visible || inspecting) && !failed && !document.hidden && !dragging &&
      !document.querySelector('#image-dialog[open], .mix-dialog[open]');
  }
  function sync() {
    if (!allowed()) {
      clip.pause();
      return;
    }
    if (!clip.getAttribute('src')) clip.src = clip.dataset.src;
    if (!clip.paused) return;
    clip.play().catch(error => {
      if (error.name === 'AbortError') return;
      wanted = false;
      reflect();
    });
  }
  function seek(ms, announce = true) {
    if (failed) return;
    show(ms, false, announce);
    // Cue times are rounded to milliseconds in the 30 fps edit. Seeking to
    // 8433 ms can land on frame 252, just before the change at 8433⅓ ms.
    // Seek into the middle of the intended frame on exact cue jumps.
    const target = time && time === steps[active].time
      ? (Math.round(time * 30 / 1000) + .5) * 1000 / 30 : time;
    if (!valid || !clip.readyState) {
      pendingSeek = target;
      if (!clip.getAttribute('src')) clip.src = clip.dataset.src;
      clip.preload = 'auto';
    } else {
      window.lociMotion.seekRecording(clip, target/1000);
    }
    position(steps[active].point, false);
  }
  function choose(index) {
    // Step-by-step inspection stays on the chosen frame until explicitly resumed.
    wanted = false;
    clip.pause();
    seek(steps[(index + steps.length) % steps.length].time);
  }
  // A replaced source can stall before the browser reports its dimensions.
  // Never display the previous pointer over a different recording. A local
  // blob can come from seekRecording and still needs the metadata checks.
  const recording = new URL(clip.dataset.src, document.baseURI).href;
  clip.addEventListener('emptied', () => {
    valid = false;
    player.removeAttribute('data-frame');
    pin.hidden = true;
  });
  clip.addEventListener('loadstart', () => {
    const src = clip.currentSrc || clip.src;
    if (src !== recording && !src.startsWith('blob:')) fail();
  });
  clip.addEventListener('error', fail);
  clip.addEventListener('loadedmetadata', () => {
    if (failed) return;
    if (!Number.isFinite(clip.duration) || Math.abs(clip.duration * 1000 - duration) > 100 ||
        clip.videoWidth !== clip.width || clip.videoHeight !== clip.height) {
      fail();
      return;
    }
    valid = true;
    if (pendingSeek !== null) {
      // A full-file response can expose metadata before it supports seeking.
      // Use the same buffered fallback for the first jump as for scrubbing.
      window.lociMotion.seekRecording(clip, pendingSeek / 1000);
      pendingSeek = null;
    }
  });
  clip.addEventListener('loadeddata', () => {
    if (!valid) return;
    player.setAttribute('data-frame','');
    position(steps[active].point, false);
  });
  clip.addEventListener('playing', () => { if (!allowed()) clip.pause(); reflect(); });
  clip.addEventListener('pause', reflect);
  clip.addEventListener('seeked', () => { if (valid && !dragging) show(clip.currentTime*1000); });
  clip.addEventListener('ended', () => {
    if (allowed() && !manual()) { seek(0, false); sync(); }
    else { wanted = false; reflect(); }
  });
  toggle.addEventListener('click', () => {
    wanted = clip.paused;
    if (wanted && (clip.ended || time >= duration)) seek(0);
    sync();
  });
  find('.replay-reset').addEventListener('click', () => {
    wanted = true;
    seek(0);
    sync();
  });
  zoom.addEventListener('click', () => {
    zoom.setAttribute('aria-pressed', String(zoom.getAttribute('aria-pressed') !== 'true'));
    position(steps[active].point, true, true);
  });
  showGuide.addEventListener('click', () => {
    showGuide.setAttribute('aria-pressed', String(showGuide.getAttribute('aria-pressed') !== 'true'));
    position(steps[active].point,false);
  });
  document.querySelector('.show-request').addEventListener('click', event => {
    if (event.ctrlKey || event.altKey || event.shiftKey || event.metaKey) return;
    const notes = document.getElementById('recorded-steps');
    notes.open = true;
    notes.querySelector('summary').focus({preventScroll:true});
  });
  for (const btn of navigation.querySelectorAll('button')) btn.addEventListener('click', () => choose(active + Number(btn.dataset.cue)));
  for (const tab of chapters) tab.addEventListener('click', () => choose(Number(tab.dataset.chapter)));
  list.forEach((li,i) => {
    const link = li.querySelector('button');
    link.disabled = false;
    link.addEventListener('click', () => {
      choose(i);
      host.scrollIntoView({block:'center',behavior:'instant'});
      toggle.focus({preventScroll:true});
    });
  });
  range.addEventListener('pointerdown', () => { dragging = true; clip.pause(); });
  function drop() {
    if (!dragging) return;
    dragging = false;
    seek(Number(range.value));
    sync();
  }
  for (const event of ['pointerup','pointercancel','lostpointercapture','blur']) range.addEventListener(event,drop);
  range.addEventListener('input', () => { if (!dragging) { wanted = false; clip.pause(); } seek(Number(range.value), false); });
  range.addEventListener('keydown', e => {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    const dir = {ArrowRight:1, ArrowUp:1, ArrowLeft:-1, ArrowDown:-1}[e.key];
    if (!dir) return;
    e.preventDefault();
    choose(active + dir);
  });

  // Preserve the current frame when moving the same player into a native dialog.
  function move(container) {
    if (container.moveBefore) container.moveBefore(player, null);
    else {
      const previous = time;
      container.append(player);
      if (clip.getAttribute('src')) seek(previous,false);
    }
    position(steps[active].point,false);
    sync();
  }
  stage.addEventListener('click', e => {
    if (e.ctrlKey || e.altKey || e.shiftKey || e.metaKey || failed) return;
    e.preventDefault();
    if (modal.open) return modal.close();
    host.style.height = host.offsetHeight + 'px';
    inspecting = true;
    modal.showModal();
    move(modal);
    stage.setAttribute('aria-label','Close expanded replay');
  });
  modal.querySelector('button').addEventListener('click', () => modal.close());
  modal.addEventListener('close', () => {
    inspecting = false;
    move(host);
    host.style.removeProperty('height');
    stage.setAttribute('aria-label','Expand the guided replay');
    stage.focus({preventScroll:true});
  });
  const visibility = new IntersectionObserver(entries => {
    const entry = entries.at(-1);
    visible = entry.isIntersecting && entry.intersectionRatio >= .18;
    sync();
  }, {threshold:[0,.18]});
  new ResizeObserver(() => position(steps[active].point,false)).observe(stage);
  // On a short landscape screen the captions can be taller than the film.
  // Watch the visible movie independently of the length of the transcript.
  visibility.observe(stage);
  function preference() {
    if (manual()) {
      wanted = false;
      player.getAnimations({subtree:true}).forEach(a => a.cancel());
      position(steps[active].point,false);
    }
    sync();
  }
  [forced,reduced,data].forEach(query => query?.addEventListener('change',preference));
  document.addEventListener('visibilitychange', sync);
  for (const dialog of document.querySelectorAll('#image-dialog, .mix-dialog')) dialog.addEventListener('close', sync);
  document.addEventListener('click', e => { if (e.target.closest('.open-image, .mix-field')) sync(); });
  controls.hidden = navigation.hidden = find('.replay-chapters').hidden = false;
  show(0);
})();
