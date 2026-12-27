/* Homepage enhancements. The shared showcase owns measurements, lightbox, theme and motion helpers. */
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
    window.setTimeout(settle, 560);
  }

  // Links and whole sections work without JS. Only then turn each group into tabs with gliding selection.
  function views(group) {
    const list = group.querySelector('[data-choices]');
    if (!list) return;
    const tabs = [...list.querySelectorAll('a')];
    const panels = tabs.map(tab => document.getElementById(tab.hash.slice(1)));
    const picker = group.querySelector('.tour-picker');
    const select = picker?.querySelector('select');
    const isTour = group.classList.contains('workbench-tour');
    let current = -1;
    let switchToken = 0;

    // Single gliding selection surface shared by the workbench tour rail and measurement tab bar.
    const glider = document.createElement('span');
    glider.className = 'tour-selection is-instant';
    glider.setAttribute('aria-hidden', 'true');
    list.prepend(glider);

    function positionGlider(index, instant = false) {
      const tab = tabs[index];
      if (!tab || !tab.offsetWidth || !tab.offsetHeight || forcedColors.matches) {
        list.classList.remove('has-glider');
        glider.classList.remove('is-positioned');
        return;
      }
      list.classList.add('has-glider');
      const snap = instant || motionOff() || !glider.classList.contains('is-positioned');
      glider.classList.toggle('is-instant', snap);
      glider.style.width = `${tab.offsetWidth}px`;
      glider.style.height = `${tab.offsetHeight}px`;
      glider.style.transform = `translate3d(${tab.offsetLeft}px, ${tab.offsetTop}px, 0)`;
      if (snap) {
        void glider.offsetWidth;
        glider.classList.add('is-positioned');
        glider.classList.remove('is-instant');
      } else {
        glider.classList.add('is-positioned');
      }
    }

    function syncOrientation() {
      if (tabs.length >= 2) {
        const vertical = tabs[1].offsetTop !== tabs[0].offsetTop && tabs[1].offsetLeft === tabs[0].offsetLeft;
        list.setAttribute('aria-orientation', vertical ? 'vertical' : 'horizontal');
      }
      if (current >= 0) positionGlider(current, true);
    }

    list.setAttribute('role', 'tablist');
    if (typeof ResizeObserver === 'function') {
      new ResizeObserver(syncOrientation).observe(list);
    } else {
      window.addEventListener('resize', syncOrientation);
    }
    document.fonts?.ready.then(syncOrientation);
    forcedColors.addEventListener('change', syncOrientation);

    if (picker) {
      picker.hidden = false;
      for (const tab of tabs) {
        const label = tab.querySelector('.tab-label')?.textContent.trim() || tab.textContent.trim();
        const isDev = Boolean(tab.querySelector('.tab-status.is-dev'));
        select.add(new Option(isDev ? `${label} (in dev)` : label));
      }
      select.addEventListener('change', () => show(select.selectedIndex));
      for (const arrow of picker.querySelectorAll('button')) {
        arrow.addEventListener('click', () => show(current + Number(arrow.dataset.viewStep)));
      }

      // A horizontal touch gesture changes views. Leave vertical scroll and pinch zoom to the browser.
      let touch, swiped = false;
      group.addEventListener('pointerdown', event => {
        swiped = false;
        touch = event.isPrimary && event.pointerType === 'touch' && event.target.closest('.tour-screen')
          && !group.classList.contains('magnifying') ? event : null;
      });
      group.addEventListener('pointercancel', () => { touch = null; });
      group.addEventListener('pointerup', event => {
        if (!touch || touch.pointerId !== event.pointerId) return;
        const dx = event.clientX - touch.clientX, dy = event.clientY - touch.clientY;
        touch = null;
        if (Math.abs(dx) < Math.max(44, 1.5 * Math.abs(dy))) return;
        swiped = true;
        show(current - Math.sign(dx));
      });
      group.addEventListener('click', event => {
        if (!swiped || !event.detail) return;
        swiped = false;
        event.preventDefault();
        event.stopPropagation();
      }, true);
    }

    // Warm sibling hero captures on idle so first tab switches never flash an undecoded frame.
    if (isTour) {
      const warm = () => {
        for (let i = 1; i < panels.length; i++) {
          const img = panels[i]?.querySelector('.tour-screen img');
          if (img && img.loading === 'lazy') img.loading = 'eager';
        }
      };
      if (typeof window.requestIdleCallback === 'function') {
        window.requestIdleCallback(warm, { timeout: 1400 });
      } else {
        window.setTimeout(warm, 900);
      }
    }

    function commitPanel(target, previous, outgoingSrc, fromLink) {
      panels.forEach((panel, i) => {
        panel.hidden = i !== target;
      });
      if (previous >= 0) {
        if (picker) {
          const name = panels[target].querySelector('h2')?.textContent || '';
          picker.querySelector('[role="status"]').textContent = `${name}, ${target + 1} of ${tabs.length}`;
        }
        group.dispatchEvent(new Event('viewchange'));
        if (isTour && outgoingSrc && !fromLink && !motionOff() && !group.classList.contains('magnifying')) {
          const screen = panels[target].querySelector('.tour-screen');
          window.lociMotion?.crossfadeFrame(screen, outgoingSrc);
        }
        if (!fromLink && !motionOff()) {
          const caption = panels[target].querySelector('.tour-caption');
          caption?.animate?.(
            [{ opacity: 0, transform: 'translateY(4px)' }, { opacity: 1, transform: 'none' }],
            { duration: 160, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' }
          );
        }
        // Keep a copied address useful without adding a history entry per arrow press.
        if (!fromLink && location.protocol !== 'about:') {
          try { history.replaceState(history.state, '', tabs[target].hash); } catch { /* Local file preview. */ }
        }
      }
    }

    function show(index, fromLink = false) {
      const target = (index + tabs.length) % tabs.length;
      if (target === current) return;
      const previous = current;
      const token = ++switchToken;
      const prevImg = previous >= 0 ? panels[previous]?.querySelector('.tour-screen img') : null;
      const outgoingSrc = prevImg ? (prevImg.currentSrc || prevImg.getAttribute('src')) : '';
      current = target;

      // Update selection state and glider immediately for responsive feedback.
      tabs.forEach((tab, i) => {
        const active = i === current;
        tab.tabIndex = active ? 0 : -1;
        tab.setAttribute('aria-selected', String(active));
      });
      if (select) select.selectedIndex = target;
      positionGlider(current, previous < 0 || fromLink);
      syncOrientation();

      if (!isTour || previous < 0 || fromLink || motionOff()) {
        commitPanel(target, previous, outgoingSrc, fromLink);
        return;
      }

      const nextImg = panels[target]?.querySelector('.tour-screen img');
      if (!nextImg || (nextImg.complete && nextImg.naturalWidth > 0)) {
        commitPanel(target, previous, outgoingSrc, fromLink);
        return;
      }

      nextImg.loading = 'eager';
      const decodePromise = typeof nextImg.decode === 'function' ? nextImg.decode().catch(() => {}) : Promise.resolve();
      const timeout = new Promise(resolve => window.setTimeout(resolve, 260));
      Promise.race([decodePromise, timeout]).then(() => {
        if (token !== switchToken) return;
        commitPanel(target, previous, outgoingSrc, fromLink);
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
        show(i);
      });
      tab.addEventListener('keydown', event => {
        const actions = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: tabs.length - 1, ' ': i };
        if (list.getAttribute('aria-orientation') === 'vertical') {
          Object.assign(actions, { ArrowDown: i + 1, ArrowUp: i - 1 });
        }
        if (!Object.hasOwn(actions, event.key)) return;
        event.preventDefault();
        show(actions[event.key]);
        tabs[current].focus({ preventScroll: true });
      });
    });

    function followLocation() {
      const target = document.getElementById(location.hash.slice(1));
      const index = panels.findIndex(panel => panel.contains(target));
      if (target?.id === group.dataset.tabs || current < 0) {
        show(Math.max(0, index), true);
      } else if (index >= 0 && index !== current) {
        show(index, true);
        target.scrollIntoView({ block: 'start' });
      }
    }
    group.classList.add('is-ready');
    followLocation();
    window.addEventListener('hashchange', followLocation);
  }

  // Enlarge exactly the displayed sample, including the aspect-fit margins around narrower windows.
  function inspect(tour) {
    if (!tour) return;
    const toggle = tour.querySelector('.loupe-toggle');
    const expand = tour.querySelector('.tour-expand');
    const screen = () => tour.querySelector('.tour-view:not([hidden]) .tour-screen');
    const lens = document.createElement('span');
    lens.className = 'image-loupe';
    lens.setAttribute('aria-hidden', 'true');
    let x = 0.5, y = 0.5;

    function clearGhosts() {
      tour.querySelectorAll('.tour-screen > .crossfade-out').forEach(el => el.remove());
    }

    function position() {
      if (!lens.isConnected) return;
      const frame = lens.parentElement;
      const image = frame.querySelector('img');
      if (!image.naturalWidth || !frame.clientWidth) return;
      const width = frame.clientWidth, height = frame.clientHeight;
      const scale = Math.min(width / image.naturalWidth, height / image.naturalHeight);
      const zoom = width < 550 ? 3 : 2;
      const size = lens.offsetWidth;
      const w = image.naturalWidth * scale, h = image.naturalHeight * scale;
      const px = x * width, py = y * height;
      lens.style.backgroundSize = `${w * zoom}px ${h * zoom}px`;
      lens.style.backgroundPosition =
        `${size / 2 - (px - (width - w) / 2) * zoom}px ${size / 2 - (py - (height - h) / 2) * zoom}px`;
      lens.style.transform = `translate3d(${px - size / 2}px, ${py - size / 2}px, 0)`;
    }

    function stop() {
      lens.remove();
      toggle.setAttribute('aria-pressed', 'false');
      tour.classList.remove('magnifying');
    }

    function atPointer(event) {
      const box = lens.parentElement.getBoundingClientRect();
      x = Math.min(1, Math.max(0, (event.clientX - box.left) / box.width));
      y = Math.min(1, Math.max(0, (event.clientY - box.top) / box.height));
      position();
    }

    toggle.addEventListener('click', () => {
      if (lens.isConnected) return stop();
      clearGhosts();
      const frame = screen();
      x = y = 0.5;
      lens.style.backgroundImage = `url("${frame.querySelector('img').currentSrc || frame.querySelector('img').src}")`;
      frame.append(lens);
      toggle.setAttribute('aria-pressed', 'true');
      tour.classList.add('magnifying');
      position();
    });
    expand.addEventListener('click', () => {
      stop();
      clearGhosts();
      screen().click();
      const dialog = document.getElementById('image-dialog');
      if (dialog?.open) {
        dialog.addEventListener('close', () => expand.focus({ preventScroll: true }), { once: true });
      }
    });
    for (const frame of tour.querySelectorAll('.tour-screen')) {
      frame.querySelector('img').addEventListener('load', position);
      frame.addEventListener('pointerdown', event => {
        if (!lens.isConnected || !event.isPrimary) return;
        frame.setPointerCapture(event.pointerId);
        atPointer(event);
      });
      frame.addEventListener('pointermove', event => {
        if (lens.isConnected && event.isPrimary) atPointer(event);
      });
      frame.addEventListener('dragstart', event => { if (lens.isConnected) event.preventDefault(); });
      frame.addEventListener('click', event => {
        if (!lens.isConnected) return;
        event.preventDefault();
        event.stopPropagation();
        if (event.detail === 0) expand.click();
      });
    }
    tour.addEventListener('keydown', event => {
      if (!lens.isConnected) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        stop();
        toggle.focus({ preventScroll: true });
        return;
      }
      if (event.target !== toggle && !event.target.closest('.tour-screen')) return;
      const step = event.shiftKey ? 0.1 : 0.035;
      switch (event.key) {
        case 'ArrowRight': x = Math.min(1, x + step); break;
        case 'ArrowLeft': x = Math.max(0, x - step); break;
        case 'ArrowUp': y = Math.max(0, y - step); break;
        case 'ArrowDown': y = Math.min(1, y + step); break;
        case 'Home': x = y = 0.5; break;
        default: return;
      }
      event.preventDefault();
      position();
    });
    tour.addEventListener('viewchange', stop);
    window.addEventListener('resize', position);
    tour.querySelector('.inspect-tools').hidden = false;
  }

  // Use only validated, enabled marks produced by showcase.js. Never recompute or duplicate the measurements.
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

  // Horizontal sample gallery with range counter, progress bar, edge fades, keyboard stepping and mouse drag.
  function sampleRail(rail) {
    if (!rail) return;
    const viewport = rail.closest('.sample-viewport');
    const controls = document.querySelector('.strip-controls');
    const [previous, next] = controls.querySelectorAll('button');
    const rangeLabel = document.getElementById('sample-range');
    const progressTrack = document.getElementById('sample-progress');
    const progressThumb = progressTrack?.querySelector('.sample-progress-thumb');
    const items = [...rail.children];
    let rafId = 0;

    function getSnapPoints() {
      const max = Math.max(0, rail.scrollWidth - rail.clientWidth);
      if (max <= 1 || !items.length) return [0];
      const origin = items[0].offsetLeft;
      const raw = items.map(el => Math.min(max, Math.max(0, el.offsetLeft - origin)));
      raw.push(max);
      const unique = [];
      for (const pos of raw.sort((a, b) => a - b)) {
        if (!unique.length || pos - unique[unique.length - 1] > 2) unique.push(pos);
      }
      return unique;
    }

    function updateRange() {
      if (!rangeLabel || !items.length) return;
      const railBox = rail.getBoundingClientRect();
      const visible = [];
      items.forEach((item, index) => {
        const box = item.getBoundingClientRect();
        const overlap = Math.min(box.right, railBox.right) - Math.max(box.left, railBox.left);
        if (box.width > 0 && overlap / box.width >= 0.55) visible.push(index);
      });
      if (!visible.length) {
        let best = 0;
        let bestDist = Infinity;
        const origin = items[0].offsetLeft;
        items.forEach((item, index) => {
          const dist = Math.abs((item.offsetLeft - origin) - rail.scrollLeft);
          if (dist < bestDist) {
            bestDist = dist;
            best = index;
          }
        });
        visible.push(best);
      }
      const first = visible[0] + 1;
      const last = visible[visible.length - 1] + 1;
      rangeLabel.textContent = first === last
        ? `${first} of ${items.length}`
        : `${first}–${last} of ${items.length}`;
    }

    function sync() {
      rafId = 0;
      const max = Math.max(0, rail.scrollWidth - rail.clientWidth);
      const hasOverflow = max > 1;
      controls.hidden = !hasOverflow;
      if (progressTrack) progressTrack.hidden = !hasOverflow;

      const canPrev = rail.scrollLeft > 2;
      const canNext = rail.scrollLeft < max - 2;
      previous.disabled = !canPrev;
      next.disabled = !canNext;
      if (viewport) {
        viewport.dataset.canPrev = String(canPrev);
        viewport.dataset.canNext = String(canNext);
      }

      if (progressTrack && progressThumb && hasOverflow) {
        const fraction = rail.scrollWidth > 0 ? Math.min(1, rail.clientWidth / rail.scrollWidth) : 1;
        const progress = max > 0 ? Math.max(0, Math.min(1, rail.scrollLeft / max)) : 0;
        const trackW = progressTrack.clientWidth;
        const thumbW = Math.max(24, trackW * fraction);
        const offset = progress * Math.max(0, trackW - thumbW);
        progressThumb.style.width = `${thumbW.toFixed(1)}px`;
        progressThumb.style.transform = `translate3d(${offset.toFixed(1)}px, 0, 0)`;
      }

      updateRange();
    }

    function scheduleSync() {
      if (!rafId) rafId = requestAnimationFrame(sync);
    }

    function stepBy(delta) {
      const snaps = getSnapPoints();
      let nearest = 0;
      let bestDist = Infinity;
      snaps.forEach((pos, idx) => {
        const dist = Math.abs(pos - rail.scrollLeft);
        if (dist < bestDist) {
          bestDist = dist;
          nearest = idx;
        }
      });
      const targetIdx = Math.max(0, Math.min(snaps.length - 1, nearest + delta));
      rail.scrollTo({ left: snaps[targetIdx], behavior: reduced.matches ? 'instant' : 'smooth' });
    }

    for (const button of [previous, next]) {
      button.addEventListener('click', () => stepBy(Number(button.dataset.scroll)));
    }

    rail.addEventListener('keydown', event => {
      if (event.target !== rail) return;
      if (event.key === 'ArrowRight') {
        event.preventDefault();
        stepBy(1);
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault();
        stepBy(-1);
      } else if (event.key === 'Home') {
        event.preventDefault();
        rail.scrollTo({ left: 0, behavior: reduced.matches ? 'instant' : 'smooth' });
      } else if (event.key === 'End') {
        event.preventDefault();
        rail.scrollTo({ left: rail.scrollWidth, behavior: reduced.matches ? 'instant' : 'smooth' });
      }
    });

    // Pointer mouse drag (touch and trackpad remain native).
    let drag = null;
    let suppressClick = false;

    function finishDrag(snapToNearest) {
      if (!drag) return;
      const wasDragging = drag.active;
      const pointerId = drag.pointerId;
      drag = null;
      if (wasDragging) {
        if (rail.hasPointerCapture(pointerId)) rail.releasePointerCapture(pointerId);
        rail.classList.remove('is-dragging');
        suppressClick = true;
        window.setTimeout(() => { suppressClick = false; }, 0);
        if (snapToNearest) {
          const snaps = getSnapPoints();
          let target = snaps[0];
          let best = Infinity;
          for (const pos of snaps) {
            const dist = Math.abs(pos - rail.scrollLeft);
            if (dist < best) {
              best = dist;
              target = pos;
            }
          }
          rail.scrollTo({ left: target, behavior: reduced.matches ? 'instant' : 'smooth' });
        }
      }
    }

    rail.addEventListener('pointerdown', event => {
      if (!event.isPrimary || event.pointerType !== 'mouse' || event.button !== 0) return;
      drag = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        startScroll: rail.scrollLeft,
        active: false,
      };
    });

    rail.addEventListener('pointermove', event => {
      if (!drag || event.pointerId !== drag.pointerId) return;
      const dx = event.clientX - drag.startX;
      const dy = event.clientY - drag.startY;
      if (!drag.active) {
        if (Math.abs(dx) < 6 || Math.abs(dx) <= 1.5 * Math.abs(dy)) return;
        drag.active = true;
        rail.setPointerCapture(event.pointerId);
        rail.classList.add('is-dragging');
      }
      event.preventDefault();
      rail.scrollLeft = drag.startScroll - dx;
    });

    rail.addEventListener('pointerup', event => {
      if (drag && event.pointerId === drag.pointerId) finishDrag(true);
    });
    rail.addEventListener('pointercancel', () => finishDrag(false));
    rail.addEventListener('lostpointercapture', () => finishDrag(true));
    window.addEventListener('blur', () => finishDrag(false));
    window.addEventListener('keydown', event => {
      if (event.key === 'Escape' && drag?.active) finishDrag(false);
    });

    // Suppress only clicks caused by a completed mouse drag; ordinary clicks enlarge the capture.
    rail.addEventListener('click', event => {
      if (!suppressClick) return;
      suppressClick = false;
      event.preventDefault();
      event.stopPropagation();
    }, true);
    rail.addEventListener('dragstart', event => {
      if (drag) event.preventDefault();
    });

    rail.addEventListener('scroll', scheduleSync, { passive: true });
    if (typeof ResizeObserver === 'function') {
      new ResizeObserver(scheduleSync).observe(rail);
    } else {
      window.addEventListener('resize', scheduleSync);
    }
    sync();
  }

  // CLI animated GIF preview: respect reduced motion live and allow explicit Replay.
  function initCliPreview() {
    const img = document.getElementById('cli-preview-img');
    const replayBtn = document.getElementById('cli-replay-btn');
    if (!img) return;
    let replayCount = 0;

    function sync() {
      const stillMode = reduced.matches;
      if (replayBtn) replayBtn.hidden = stillMode;
      const nextSrc = stillMode ? img.dataset.still : img.dataset.gif;
      if (nextSrc && img.getAttribute('src') !== nextSrc) {
        img.setAttribute('src', nextSrc);
      }
    }

    replayBtn?.addEventListener('click', () => {
      if (reduced.matches || !img.dataset.gif) return;
      replayCount += 1;
      img.setAttribute('src', `${img.dataset.gif}?r=${replayCount}`);
    });

    reduced.addEventListener('change', sync);
    sync();
  }

  for (const group of document.querySelectorAll('[data-tabs]')) views(group);
  inspect(document.querySelector('.workbench-tour'));
  stepCells(document.getElementById('trace-workbench'));
  sampleRail(document.getElementById('sample-rail'));
  initCliPreview();

  function openCredit() {
    if (location.hash === '#capture-credits') {
      const details = document.getElementById('capture-credits');
      if (details) details.open = true;
    }
  }
  openCredit();
  window.addEventListener('hashchange', openCredit);
})();
