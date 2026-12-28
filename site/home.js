/* Homepage enhancements. Shared showcase owns measurements, lightbox, theme, gliders and ambient video playback. */
(() => {
  'use strict';

  const reduced = window.lociMotion?.reduced || matchMedia('(prefers-reduced-motion: reduce)');
  const forcedColors = matchMedia('(forced-colors: active)');

  function motionOff() {
    return reduced.matches || forcedColors.matches;
  }

  if (document.documentElement.hasAttribute('data-arrival')) {
    const life = new AbortController();
    function settle() {
      delete document.documentElement.dataset.arrival;
      life.abort();
    }
    for (const type of ['pointerdown', 'keydown', 'scroll', 'hashchange', 'pagehide']) {
      window.addEventListener(type, settle, { signal: life.signal, passive: true });
    }
    reduced.addEventListener('change', settle, { signal: life.signal });
    window.setTimeout(settle, 580);
  }

  // The section numbers were read from the Z control of the 30 fps
  // recording. Repeated frames at the ends give the focus sweep its ease.
  function focusStack(hero) {
    const strip = hero.querySelector('.focus-strip');
    const range = strip.querySelector('input');
    const value = strip.querySelector('b');
    const video = hero.querySelector('#imaging video');
    const rail = strip.querySelector('.optical-ticks');
    // One major or minor mark for each of the 39 recorded sections.
    const ticks = Array.from({length: 39}, () => rail.appendChild(document.createElement('i')));
    function indicate(section) {
      const current = section - 9;
      for (let i = 0; i < ticks.length; i++) {
        const d = Math.abs(i - current);
        const grade = d < 4 ? String(d) : '';
        if (ticks[i].dataset.distance !== grade) ticks[i].dataset.distance = grade;
      }
      value.textContent = String(section).padStart(2, '0');
      range.setAttribute('aria-valuetext', 'Section ' + Number(section) + ' of 62');
    }
    indicate(9);

    const starts = [0, 16, 20, 24, ...Array.from({length: 33}, (_, i) => 28 + i * 2), 96, 100];
    const reflection = 216; // The reverse run returns to Z46 at frame 117 and Z9 at 201.
    let pending, resume, held = false;
    function read(time) {
      if (held || !Number.isFinite(time)) return;
      const frame = Math.floor(time * 30 + 0.001);
      const forward = Math.min(frame, reflection - frame);
      let index = starts.length - 1;
      while (index > 0 && starts[index] > forward) index--;
      const z = String(index + 9);
      if (range.value !== z) {
        range.value = z;
        indicate(z);
      }
    }
    function update(_, metadata) {
      pending = 0;
      read(metadata?.mediaTime ?? video.currentTime);
      if (video.paused || !hero.hasAttribute('data-cropped') || motionOff()) return;
      if (video.requestVideoFrameCallback) pending = video.requestVideoFrameCallback(update);
    }
    function start() {
      if (!pending) update();
    }
    function release() {
      clearTimeout(resume);
      held = false;
      if (hero.querySelector('#imaging [data-playing]') && window.lociMotion.previews.motionAllowed() &&
          !document.hidden && !document.querySelector('dialog[open]')) {
        video.play().catch(() => {});
      }
    }
    range.addEventListener('input', () => {
      if (!Number.isFinite(video.duration)) return;
      held = true;
      video.pause();
      indicate(range.value);
      const frame = starts[Number(range.value) - 9];
      window.lociMotion.seekRecording(video, (frame + 0.5) / 30);
      clearTimeout(resume);
      resume = setTimeout(release, 1950);
    });
    video.addEventListener('playing', () => {
      strip.hidden = false;
      start();
    });
    if (!video.requestVideoFrameCallback) video.addEventListener('timeupdate', start);
    if (!video.paused) strip.hidden = false;
    return cropped => {
      if (cropped) start();
      else if (held) release();
    };
  }

  // Use a single recording throughout. Opening the field reveals the actual
  // Loci controls around the same optical section, without a second decoder.
  function openingField(hero, group) {
    const intro = hero.querySelector('.home-intro');
    const lens = intro.querySelector('.lens-field');
    const stage = group.querySelector('.tour-stage-wrap');
    const header = document.getElementById('site-header');
    const watch = focusStack(hero);
    let covering = false;
    // Match the surface directly under the sticky navigation. Watching
    // a narrow strip avoids reading layout during wheel and touch events.
    const downloads = document.getElementById('download');
    const dark = new Set();
    let edge;
    function watchHeader() {
      edge?.disconnect();
      const height = header.offsetHeight;
      edge = new IntersectionObserver(entries => {
        for (const {target, isIntersecting} of entries) {
          if (isIntersecting) dark.add(target);
          else dark.delete(target);
        }
        header.classList.toggle('over-field', dark.size > 0);
        header.classList.toggle('over-download', dark.has(downloads));
      }, {rootMargin: '-' + (height - 1) + 'px 0px -' + Math.max(0, innerHeight - height - 1) + 'px 0px'});
      edge.observe(hero);
      edge.observe(downloads);
    }
    watchHeader();
    window.addEventListener('resize', watchHeader);
    function prepare(enable) {
      covering = enable && innerHeight >= 555 && (innerWidth > 800 || innerHeight > innerWidth);
      hero.toggleAttribute('data-cover', covering);
      if (!covering) {
        for (const name of ['data-cropped', 'data-inside']) hero.removeAttribute(name);
        hero.style.removeProperty('--intro');
        watch(false);
      }
    }
    function align(pin) {
      if (!covering) return;
      const field = lens.getBoundingClientRect();
      const frame = stage.getBoundingClientRect();
      const y = frame.top - group.getBoundingClientRect().top + pin;
      const dx = field.left + field.width / 2 - (frame.left + frame.width * 0.457);
      const fieldY = field.top - intro.getBoundingClientRect().top + parseFloat(getComputedStyle(intro).top);
      const dy = fieldY + field.height / 2 - (y + frame.width * 900 / 1366 * 0.49);
      const zoom = Math.min(field.width, field.height) / (0.506 * frame.width);
      hero.style.setProperty('--dx', dx + 'px');
      hero.style.setProperty('--dy', dy + 'px');
      hero.style.setProperty('--grow', zoom - 1);
    }
    function paint(y, blend) {
      if (!covering) return;
      // Layout can end on a fractional pixel while scrollY is integral.
      const progress = blend ?? (y < -1 ? Math.min(1, -y / Math.max(1, scrollY - y)) : 0);
      const cropped = progress > 0;
      const changed = cropped !== hero.hasAttribute('data-cropped');
      hero.style.setProperty('--intro', (progress * progress * (3 - 2 * progress)).toFixed(5));
      hero.style.setProperty('--shift', Math.min(0, y) + 'px');
      hero.toggleAttribute('data-inside', progress <= 0.5);
      hero.toggleAttribute('data-cropped', cropped);
      if (changed) watch(cropped);
    }
    return {prepare, align, paint};
  }


  // Each stop has a real scroll position. Navigation links, the scrollbar
  // and keyboard can jump directly to any part of the page.
  function tourStops(group, tabs, select) {
    const track = group.parentElement;
    const hero = track.closest('.hero');
    const opening = openingField(hero, group);
    const last = tabs.length - 1;
    const index = group.querySelector('.tour-index');
    const scale = group.querySelector('.tour-scale');
    const arrows = group.querySelectorAll('[data-stop]');
    for (const arrow of arrows) {
      arrow.addEventListener('click', () => select(Number(scale.value) + Number(arrow.dataset.stop)));
    }
    let stride = 0, pin = 0, position = 0;
    let lastMove = -Infinity, lastStep = -Infinity, direction = 0, peak = 0, previousDelta = 0;
    let quietUntil = 0, frame = 0;
    function offset() {
      return pin - track.getBoundingClientRect().top;
    }
    // Put the document on its destination immediately. Only the lens
    // animates. A second input can never strand it between two sections.
    let moving = 0, settleTimer;
    function finishMove() {
      if (!moving) return;
      cancelAnimationFrame(moving);
      moving = 0;
      opening.paint(offset());
    }
    function approachStop(back) {
      const start = performance.now();
      const y = offset();
      const from = y < -1 ? Math.min(1, -y / Math.max(1, scrollY - y)) : 0;
      const to = back ? 1 : 0;
      window.scrollTo({ top: back ? 0 : Math.ceil(scrollY - y), behavior: 'instant' });
      const end = offset();
      function advance(now) {
        const t = Math.max(0, Math.min(1, (now - start) / 390));
        if (t >= 1 || !stride || motionOff() || document.querySelector('dialog[open]')) {
          moving = 0;
          opening.paint(offset());
          return;
        }
        opening.paint(end, from + (to - from) * (1 - (1 - t) ** 1.65));
        moving = requestAnimationFrame(advance);
      }
      advance(start);
    }
    for (const type of ['pointerdown', 'keydown', 'hashchange', 'pagehide']) {
      window.addEventListener(type, finishMove, { passive: true });
    }
    function place(i, approach = false) {
      if (!stride) return;
      clearTimeout(settleTimer);
      finishMove();
      position = Math.min(last, Math.max(0, i));
      quietUntil = performance.now() + 265;
      if (approach && hero.hasAttribute('data-cover') && offset() < -1) return approachStop(false);
      window.scrollBy({top: Math.ceil(position * stride - offset()), behavior: 'instant'});
      opening.paint(offset());
    }
    function measure() {
      const available = innerHeight - group.offsetHeight;
      const enable = !motionOff() && !navigator.connection?.saveData && available >= 72;
      const previous = stride;
      const y = offset();
      opening.prepare(enable);
      const top = scrollY + track.getBoundingClientRect().top;
      pin = Math.round(Math.min(top - 82, Math.max(66, available / 2 + 29)));
      stride = enable ? Math.round(innerHeight * 0.76) : 0;
      track.toggleAttribute('data-follow', enable);
      track.style.setProperty('--travel', stride * last + 'px');
      track.style.setProperty('--pin', pin + 'px');
      opening.align(pin);
      if (!moving) opening.paint(offset());
      if (previous && y >= -1 && y <= last * previous + 1 && previous !== stride) {
        place(position);
      }
    }
    function scrub() {
      frame = 0;
      if (!stride || moving || document.querySelector('dialog[open]')) return;
      const y = offset();
      opening.paint(y);
      // A scrollbar drag or browser-initiated scroll can bypass wheel
      // and touch handling. Finish a partial reveal after it comes to rest.
      clearTimeout(settleTimer);
      if (hero.hasAttribute('data-cover') && y < -1 && scrollY > 1) {
        settleTimer = setTimeout(() => {
          if (!moving && stride && offset() < -1 && scrollY > 1 && !document.querySelector('dialog[open]')) {
            approachStop(scrollY < -offset());
          }
        }, 110);
      }
      const step = Math.min(last, Math.max(0, Math.round(y / stride)));
      if (y < -1 && !position && tabs[0].getAttribute('aria-selected') !== 'true') {
        select(0, 'scroll');
      }
      if (step === position) return;
      position = step;
      select(step, 'scroll');
    }

    // Respond to the first tick. Trackpad inertia tapers off after a
    // flick, whereas another stroke accelerates again or changes direction.
    function wheel(event) {
      if (!stride || event.defaultPrevented || !event.cancelable || event.ctrlKey ||
          event.metaKey || event.altKey || event.shiftKey || Math.abs(event.deltaX) >= Math.abs(event.deltaY) ||
          document.querySelector('dialog[open], .mobile-menu[open]')) return;
      const now = performance.now();
      const sign = Math.sign(event.deltaY);
      const delta = Math.abs(event.deltaY) * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? innerHeight : 1);
      const y = offset();
      const end = last * stride;
      const cover = hero.hasAttribute('data-cover');
      if (y > end + 1 && (sign > 0 || y - delta > end)) return;
      if (!cover && y < -1 && (sign < 0 || y + delta < 0)) return;
      const gap = now - lastMove;
      const renewed = now - lastStep > 95 && (event.deltaMode !== 0 ||
        (previousDelta < peak * 0.55 && delta >= Math.max(3, previousDelta * 1.65)) ||
        (delta >= 40 && delta === previousDelta && gap > 30));
      const fresh = sign !== direction || gap > 88 || renewed;
      lastMove = now;
      previousDelta = delta;
      peak = fresh ? delta : Math.max(peak, delta);
      direction = sign;
      if (!fresh) {
        event.preventDefault();
        return;
      }
      if ((sign > 0 && y >= end - 1) || (sign < 0 && (scrollY < 1 || (!cover && y <= 1)))) {
        direction = 0;
        return;
      }
      event.preventDefault();
      lastStep = now;
      clearTimeout(settleTimer);
      finishMove();
      if (cover && sign < 0 && y <= 1) {
        approachStop(true);
        return;
      }
      const next = y < -1 ? 0 : y > end + 1 ? last : position + sign;
      place(next, y < -1);
      select(position, 'scroll');
    }
    // A vertical finger stroke belongs to the tour only while the first
    // screen or a pinned stop is visible. Leave pinch, horizontal swipes,
    // controls and both exits to the browser.
    let finger;
    hero.addEventListener('touchstart', event => {
      finger = null;
      if (!stride || event.touches.length !== 1 || event.target.closest('button, #wing-focus')) return;
      const y = offset();
      if (y > stride * last + 1) return;
      const {clientX, clientY} = event.touches[0];
      finger = {clientX, clientY, y, handled: false};
    }, {passive: true});
    hero.addEventListener('touchmove', event => {
      if (!finger || event.touches.length !== 1 || !stride || !event.cancelable) return;
      const dx = finger.clientX - event.touches[0].clientX;
      const dy = finger.clientY - event.touches[0].clientY;
      if (!finger.handled && (Math.abs(dx) > Math.abs(dy) ||
          (dy < 0 && finger.y <= 1 && (!hero.hasAttribute('data-cover') || scrollY < 1)) || (dy > 0 && finger.y >= stride * last - 1))) {
        finger = null;
        return;
      }
      event.preventDefault();
      if (finger.handled || Math.abs(dy) < 16) return;
      finger.handled = true;
      if (dy < 0 && finger.y <= 1) {
        approachStop(true);
        return;
      }
      place(finger.y < -1 ? 0 : position + Math.sign(dy), finger.y < -1);
      select(position, 'scroll');
    }, {passive: false});

    measure();
    const observer = new ResizeObserver(() => requestAnimationFrame(measure));
    observer.observe(group);
    observer.observe(hero.querySelector('.home-intro'));
    document.fonts.ready.then(measure);
    window.addEventListener('resize', measure);
    reduced.addEventListener('change', measure);
    forcedColors.addEventListener('change', measure);
    window.addEventListener('scroll', () => {
      quietUntil = performance.now() + 230;
      if (stride && !frame && !moving) frame = requestAnimationFrame(scrub);
    }, { passive: true });
    window.addEventListener('wheel', wheel, { passive: false });
    scale.max = last;
    scale.addEventListener('input', () => select(Number(scale.value)));
    scale.parentElement.addEventListener('click', event => {
      if (event.target === scale || !event.detail) return;
      event.preventDefault();
      const box = scale.getBoundingClientRect();
      select(Math.round(last * (event.clientX - box.left) / box.width));
    });
    return {
      hoverable: () => performance.now() > quietUntil && (!stride || (offset() >= -1 && offset() <= last * stride + 1)),
      go(i, cause) {
        if (cause === 'hover') {
          if (i !== position && stride) place(i);
          return;
        }
        if (cause === 'start') {
          place(0, true);
          return;
        }
        if (cause === 'link' && (!location.hash || location.hash === '#top')) return;
        if (cause === 'manual' || cause === 'link') {
          if (stride) place(i);
          else if (cause === 'link' || group.getBoundingClientRect().top < 54) {
            group.scrollIntoView({block: 'start', behavior: 'instant'});
          }
        }
      },
      update(i) {
        index.textContent = String(i + 1).padStart(2, '0');
        scale.value = i;
        arrows[0].disabled = i === 0;
        arrows[1].disabled = i === last;
        scale.setAttribute('aria-valuetext', tabs[i].textContent.trim());
        group.style.setProperty('--position', i / last);
      },
    };
  }


  // Static links work without scripts. Only explicit choices change the URL.
  function views(group) {
    const list = group.querySelector('[data-choices]');
    const tabs = [...list.querySelectorAll('a')];
    const panels = tabs.map(tab => document.getElementById(tab.hash.slice(1)));
    const tour = group.classList.contains('workbench-tour');
    const glider = !tour && window.lociMotion.attachGlider(list, 'a',
      el => el.getAttribute('aria-selected') === 'true');
    let active = -1;
    let request = 0;
    let hover;
    let stops;

    list.setAttribute('role', 'tablist');
    list.setAttribute('aria-orientation', tour ? 'vertical' : 'horizontal');

    function select(index, cause = 'manual') {
      clearTimeout(hover);
      hover = 0;
      const ticket = ++request;
      index = (index + tabs.length) % tabs.length;
      const next = panels[index];
      if (cause === 'manual') {
        try { history.replaceState(history.state, '', tabs[index].hash); } catch { /* file URL */ }
      }
      stops?.go(index, cause);
      if (active === index) return;
      const image = next.querySelector('.tour-screen img');
      function swap() {
        if (ticket !== request || (tour && document.querySelector('dialog[open]'))) return;
        const last = panels[active];
        const previous = last?.querySelector('.tour-screen img')?.currentSrc;
        active = index;
        stops?.update(index);
        tabs.forEach((tab, i) => {
          tab.tabIndex = i === index ? 0 : -1;
          tab.setAttribute('aria-selected', String(i === index));
          panels[i].hidden = i !== index;
        });
        if (glider) glider.update(!last || cause === 'link');
        if (last) group.dispatchEvent(new Event('viewchange'));
        if (!motionOff() && cause !== 'link' && previous) {
          window.lociMotion.crossfadeFrame(image.parentElement, previous);
          next.querySelector('.tour-caption').animate(
            [{ opacity: 0, transform: 'translateY(5px)' }, { opacity: 1, transform: 'none' }],
            { duration: 250, easing: 'cubic-bezier(.2,.7,.25,1)' });
        }
        if (tour) window.lociMotion.previews.sync();
      }
      if (tour && image) image.loading = 'eager';
      if (tour || !image || cause === 'link' || (image.complete && image.naturalWidth)) return swap();
      image.loading = 'eager';
      image.decode().then(swap, () => {
        if (ticket === request) swap();
      });
    }

    tabs.forEach((tab, i) => {
      tab.setAttribute('role', 'tab');
      tab.setAttribute('aria-controls', panels[i].id);
      panels[i].setAttribute('role', 'tabpanel');
      panels[i].setAttribute('aria-labelledby', tab.id);
      tab.addEventListener('click', event => {
        if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        select(i);
      });
      tab.addEventListener('keydown', event => {
        const keys = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: tabs.length - 1, ' ': i };
        if (tour) Object.assign(keys, { ArrowDown: i + 1, ArrowUp: i - 1 });
        if (!Object.hasOwn(keys, event.key)) return;
        event.preventDefault();
        const index = (keys[event.key] + tabs.length) % tabs.length;
        select(index);
        tabs[index].focus({ preventScroll: true });
        tabs[index].scrollIntoView({block: 'nearest', behavior: 'instant'});
      });
      if (!tour) return;
      const img = panels[i].querySelector('.tour-screen img');
      tab.style.setProperty('--row', i);
      tab.addEventListener('pointermove', event => {
        if (event.pointerType !== 'mouse' || motionOff() || navigator.connection?.saveData ||
            group.matches(':focus-within') || !stops.hoverable() || hover) return;
        hover = setTimeout(() => {
          hover = 0;
          if (stops.hoverable()) select(i, 'hover');
        }, 110);
      });
      tab.addEventListener('pointerleave', () => {
        clearTimeout(hover);
        hover = 0;
      });
      // The index chip uses the same image as its screen.
      const updateThumb = () => tab.style.setProperty('--thumb', 'url("' + img.currentSrc + '")');
      if (img.complete && img.naturalWidth) updateThumb();
      img.addEventListener('load', updateThumb);
    });

    function followLocation() {
      const target = document.getElementById(location.hash.slice(1));
      const index = panels.findIndex(p => p.contains(target));
      if (index >= 0 || target?.id === group.dataset.tabs || active < 0) {
        select(Math.max(0, index), 'link');
        if (!tour && index >= 0 && target) target.scrollIntoView({block: 'start', behavior: 'instant'});
      }
    }
    if (tour) stops = tourStops(group, tabs, select);
    followLocation();
    group.classList.add('is-ready');
    if (tour) {
      // Decode the stills while the first recording is in view. Playback
      // stays on one recording and the full-size film remains on demand.
      const warm = () => {
        if (motionOff() || navigator.connection?.saveData || document.hidden) return;
        for (const panel of panels) {
          const photo = panel.querySelector('.tour-screen img');
          if (photo.loading !== 'lazy') continue;
          photo.fetchPriority = 'low';
          photo.loading = 'eager';
          photo.decode().catch(() => {});
        }
      };
      const landing = heroOnScreen => {
        if (!heroOnScreen.some(event => event.isIntersecting)) return;
        warm();
        observer.disconnect();
      };
      const observer = new IntersectionObserver(landing);
      observer.observe(group.closest('.hero'));
      document.querySelector('.start-tour').addEventListener('click', event => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        stops.go(0, 'start');
        select(0, 'scroll');
      });
    }
    window.addEventListener('hashchange', followLocation);
    if (!tour) return;

    let start, swiped = false;
    group.addEventListener('pointerdown', event => {
      swiped = false;
      start = event.pointerType === 'touch' && event.isPrimary &&
        event.target.closest('.tour-screen') ? event : null;
    });
    group.addEventListener('pointercancel', () => { start = null; });
    group.addEventListener('pointerup', event => {
      if (!start || event.pointerId !== start.pointerId) return;
      const dx = event.clientX - start.clientX;
      const dy = event.clientY - start.clientY;
      start = null;
      if (Math.abs(dx) < Math.max(44, Math.abs(dy) * 1.5)) return;
      swiped = true;
      select(active - Math.sign(dx));
    });
    group.addEventListener('click', event => {
      if (!swiped || !event.detail) return;
      swiped = false;
      event.preventDefault();
      event.stopPropagation();
    }, true);
  }


  // Show the whole window first. Bring the control and its effect
  // into the same crop, then pull back. The full-window player stays uncropped.
  function frameDetails() {
    const phone = matchMedia('(max-width: 47rem)');
    const shots = {
      measurements: [0.57, 0.44, 1.33, 1.09],
      volumes: [0.5, 0.5, 1.55, 1.24],
      spatial: [0.65, 0.52, 1.46, 1.12],
      kinetics: [0.39, 0.65, 1.42, 1.1],
      automation: [0.85, 0.42, 1.7, 1.32],
    };
    for (const [id, [x, y, narrow, wide]] of Object.entries(shots)) {
      const video = document.getElementById(id)?.querySelector('video');
      if (!video) continue;
      video.style.transformOrigin = (100 * x) + '% ' + (100 * y) + '%';
      let frame = 0;
      const ease = t => t < 0 ? 0 : t > 1 ? 1 : t * t * (3 - 2 * t);
      function update() {
        frame = 0;
        if (motionOff() || video.paused || !Number.isFinite(video.duration)) {
          video.style.removeProperty('transform');
          return;
        }
        const t = video.currentTime;
        const scale = phone.matches ? narrow : wide;
        const end = id === 'automation' ? 12.6 : video.duration - 0.35;
        const amount = ease((t - 0.75) / 1.05) * ease((end - t) / 0.95);
        video.style.transform = 'scale(' + (1 + amount * (scale - 1)).toFixed(4) + ')';
        frame = requestAnimationFrame(update);
      }
      function reset() {
        cancelAnimationFrame(frame);
        update();
      }
      video.addEventListener('playing', reset);
      video.addEventListener('pause', reset);
      phone.addEventListener('change', reset);
    }
  }
  frameDetails();


  // Step through validated cell outlines produced by showcase.js.
  function stepCells(root) {
    if (!root) return;
    for (const button of root.querySelectorAll('[data-cell-step]')) {
      button.addEventListener('click', () => {
        const marks = [...root.querySelectorAll('.cell-poly[aria-disabled="false"]')];
        const i = marks.findIndex(mark => mark.getAttribute('aria-pressed') === 'true');
        if (i < 0) return;
        const next = (i + marks.length + Number(button.dataset.cellStep)) % marks.length;
        marks[next].dispatchEvent(new MouseEvent('click', { bubbles: true }));
      });
    }
    root.querySelector('.step-reset')?.addEventListener('click', () => {
      if (root.dataset.traceState !== 'ready') return;
      root.querySelector('[data-filter="all"]')?.click();
      root.querySelector('.cell-poly[data-cell-id="18"]')?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
  }

  // The marks on the two lists are clip times in ms, from the recorded
  // MCP trace and the operator's subsequent inspection (motion/agent.json).
  function agentSession(section) {
    const video = section.querySelector('video');
    const steps = [...section.querySelectorAll('[data-at]')];
    const handoff = section.querySelector('.session-phase:last-child li');
    const manualStart = steps.indexOf(handoff);
    const phases = [...section.querySelectorAll('.session-phase')];
    const pulse = section.querySelector('.signal');
    const tracks = [...section.querySelectorAll('#request-lines path')];
    tracks.forEach((path, i) => { path.id = 'call-path-' + i; });
    const actor = section.querySelector('.session-header strong');
    const timeline = section.querySelector('.session-chapters');
    const chapters = [...timeline.querySelectorAll('button')];
    let chapter = -1;
    for (const button of chapters) {
      button.addEventListener('click', () => {
        if (!video.closest('[data-playing]') || motionOff()) return;
        window.lociMotion.seekRecording(video, Number(button.dataset.jump) / 1000);
      });
    }
    function trackTime(t) {
      const next = chapters.findLastIndex(button => t >= Number(button.dataset.jump));
      if (next < 0) return;
      if (chapter !== next) {
        chapter = next;
        chapters.forEach((button, i) => {
          if (i === chapter) button.setAttribute('aria-current', 'step');
          else button.removeAttribute('aria-current');
          button.style.setProperty('--elapsed', i < chapter ? 1 : 0);
        });
      }
      const a = Number(chapters[next].dataset.jump);
      const b = Number(chapters[next + 1]?.dataset.jump ?? video.duration * 1000);
      chapters[next].style.setProperty('--elapsed', ((t - a) / (b - a)).toFixed(4));
    }
    let frame = 0;
    let current = -1;
    function mark(active) {
      if (active === current) return;
      current = active;
      const manual = active >= manualStart;
      section.toggleAttribute('data-manual', manual);
      phases[0].setAttribute('aria-hidden', String(manual));
      phases[1].setAttribute('aria-hidden', String(!manual));
      if (!manual && active >= 0) pulse.setAttribute('href', '#' + tracks[active].id);
      actor.textContent = manual ? 'Researcher' : 'Agent';
      steps.forEach((step, i) => {
        step.classList.toggle('is-current', active === i);
        step.classList.toggle('is-past', i < active);
      });
    }
    function sync() {
      if (video.paused || motionOff()) return;
      const t = video.currentTime * 1000;
      trackTime(t);
      let active = -1;
      while (active + 1 < steps.length && t >= Number(steps[active + 1].dataset.at)) active++;
      mark(active);
      if (active >= 0 && t < Number(handoff.dataset.at)) {
        const a = Number(steps[active].dataset.at);
        const b = Number(steps[active + 1].dataset.at);
        const progress = (t - a) / (b - a);
        const returning = steps[active + 1] === handoff;
        pulse.style.strokeDashoffset = (returning ? progress : -progress).toFixed(3);
        pulse.style.opacity = Math.sin(Math.PI * progress).toFixed(3);
      } else pulse.style.opacity = 0;
      frame = requestAnimationFrame(sync);
    }
    function start() {
      cancelAnimationFrame(frame);
      timeline.hidden = false;
      sync();
    }
    video.addEventListener('playing', start);
    video.addEventListener('pause', () => {
      cancelAnimationFrame(frame);
      pulse.style.opacity = 0;
      if (motionOff()) {
        mark(-1);
        timeline.hidden = true;
      }
    });
    if (!video.paused) start();
  }
  agentSession(document.querySelector('.agent-session'));


  // This exported PNG contains three registered 1024 px panels at the
  // same Y origin. Use only the displayed figure, never inferred channels.
  function inspectFigure(link) {
    const picture = link.querySelector('img');
    const starts = [24, 1072, 2120];
    const top = 274, size = 1024, zoom = 2.5;
    const lenses = starts.map(() => {
      const lens = document.createElement('span');
      lens.className = 'channel-lens';
      lens.setAttribute('aria-hidden', 'true');
      link.append(lens);
      return lens;
    });
    const clamp = (v, margin) => Math.max(margin, Math.min(size - margin, v));
    let x = 495, y = 508;
    function display() {
      if (picture.naturalWidth !== 3168 || picture.naturalHeight !== 1718) return;
      const unit = picture.getBoundingClientRect().width / picture.naturalWidth;
      const diameter = Math.min(152, Math.max(58, size * unit * 0.56), size * unit);
      const radius = diameter / (2 * unit);
      if (!unit) return;
      const px = clamp(x, radius / zoom), py = clamp(y, radius / zoom);
      for (const [i, lens] of lenses.entries()) {
        lens.style.backgroundImage = 'url("' + picture.currentSrc + '")';
        lens.style.width = lens.style.height = diameter + 'px';
        lens.style.backgroundSize = picture.naturalWidth * unit * zoom + 'px auto';
        const fromX = diameter / 2 - (starts[i] + px) * unit * zoom;
        const fromY = diameter / 2 - (top + py) * unit * zoom;
        lens.style.backgroundPosition = fromX + 'px ' + fromY + 'px';
        const left = picture.offsetLeft + (starts[i] + clamp(x, radius) - radius) * unit;
        const up = picture.offsetTop + (top + clamp(y, radius) - radius) * unit;
        lens.style.translate = left + 'px ' + up + 'px';
      }
      link.setAttribute('data-inspect', '');
    }
    const hide = () => link.removeAttribute('data-inspect');
    let origin, dragged = false;
    function inspect(event) {
      const rect = picture.getBoundingClientRect();
      const px = (event.clientX - rect.left) * 3168 / rect.width;
      const py = (event.clientY - rect.top) * 1718 / rect.height;
      const index = Math.max(0, Math.min(2, Math.floor((px - 12) / 1048)));
      x = clamp(px - starts[index], 0);
      y = clamp(py - top, 0);
      if (py < top || py > top + size || px < starts[0] || px > starts[2] + size) hide();
      else display();
    }
    link.addEventListener('pointerdown', event => {
      if (!event.isPrimary) return;
      dragged = false;
      origin = event.clientX;
    });
    link.addEventListener('dragstart', event => event.preventDefault());
    link.addEventListener('pointermove', event => {
      if (!event.isPrimary) return;
      if (origin != null && Math.abs(event.clientX - origin) > 6) dragged = true;
      if (event.pointerType !== 'touch' || dragged) inspect(event);
    });
    link.addEventListener('pointerup', () => { origin = null; });
    link.addEventListener('pointerleave', event => {
      if (!dragged || event.pointerType !== 'touch') hide();
    });
    link.addEventListener('pointercancel', () => { origin = null; hide(); });
    link.addEventListener('click', event => {
      if (dragged && event.detail) {
        event.preventDefault();
        event.stopPropagation();
      } else hide();
      dragged = false;
    });
    link.addEventListener('focus', () => { if (link.matches(':focus-visible')) display(); });
    link.addEventListener('blur', hide);
    link.addEventListener('keydown', event => {
      if (event.key === 'Escape') return hide();
      const delta = { ArrowLeft: [-1,0], ArrowRight: [1,0], ArrowUp: [0,-1], ArrowDown: [0,1] }[event.key];
      if (!delta || event.metaKey || event.altKey || event.ctrlKey) return;
      event.preventDefault();
      x = clamp(x + delta[0] * 32, 0);
      y = clamp(y + delta[1] * 32, 0);
      display();
    });
    new ResizeObserver(hide).observe(picture);
  }
  inspectFigure(document.querySelector('.study-print'));

  // Keep native summary semantics, including keyboard activation and
  // deep links. Reverse from the current height on a second click.
  function fold(details) {
    const summary = details.querySelector(':scope > summary');
    let animation;
    summary.addEventListener('click', event => {
      if (motionOff() || !details.animate || event.defaultPrevented) return;
      event.preventDefault();
      const expand = !details.open || details.hasAttribute('data-folding');
      const from = details.getBoundingClientRect().height;
      animation?.cancel();
      details.toggleAttribute('data-folding', !expand);
      details.open = expand;
      const full = details.getBoundingClientRect().height;
      const inset = parseFloat(getComputedStyle(details).borderTopWidth) || 0;
      const collapsed = summary.getBoundingClientRect().height + inset;
      const to = expand ? full : collapsed;
      details.style.overflow = 'clip';
      animation = details.animate([{height: from + 'px'}, {height: to + 'px'}], {
        duration: expand ? 320 : 225,
        easing: 'cubic-bezier(.2,.75,.2,1)'
      });
      animation.onfinish = () => {
        details.open = expand;
        details.removeAttribute('data-folding');
        details.style.removeProperty('overflow');
        animation = null;
      };
    });
  }
  document.querySelectorAll('.download-row').forEach(fold);

  // A long smooth scroll through the pinned tour can be interrupted by
  // a resize as media loads. Use native jumps across sections and animate
  // the destination in place. Keep short, local moves smooth.
  document.addEventListener('click', event => {
    const link = event.target.closest('a[href^="#"]');
    if (!link || event.defaultPrevented || motionOff()) return;
    const target = document.getElementById(link.hash.slice(1));
    if (!target || target.closest('.hero, #download') || link.closest('.hero, #site-header') ||
        Math.abs(target.getBoundingClientRect().top) > innerHeight) return;
    const root = document.documentElement;
    root.style.scrollBehavior = 'smooth';
    requestAnimationFrame(() => root.style.removeProperty('scroll-behavior'));
  });

  const access = document.getElementById('assistant');
  access.open = location.hash === '#assistant';
  function openNotes() {
    const node = document.getElementById(location.hash.slice(1));
    // Preserve incoming bookmarks after the sample gallery moved.
    if (node?.closest('.study-more')) {
      location.replace('examples.html' + location.hash);
      return;
    }
    const disclosure = node?.closest('details');
    if (disclosure) disclosure.open = true;
  }
  openNotes();
  window.addEventListener('hashchange', openNotes);
  for (const group of document.querySelectorAll('[data-tabs]')) views(group);
  stepCells(document.getElementById('trace-workbench'));
})();
