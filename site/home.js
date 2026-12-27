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

    list.setAttribute('role', 'tablist');
    list.setAttribute('aria-orientation', tour ? 'vertical' : 'horizontal');

    function select(index, cause = 'manual') {
      clearTimeout(hover);
      const ticket = ++request;
      index = (index + tabs.length) % tabs.length;
      const next = panels[index];
      if (cause === 'manual') {
        if (tour && innerWidth < 752 && group.getBoundingClientRect().top < 58) {
          group.scrollIntoView({block: 'start', behavior: motionOff() ? 'instant' : 'smooth'});
        }
        try { history.replaceState(history.state, '', tabs[index].hash); } catch { /* file URL */ }
      }
      if (tour && cause === 'manual' && group.parentElement.hasAttribute('data-follow')) {
        // End scroll-driven selection without moving the view under the pointer.
        const top = group.getBoundingClientRect().top;
        group.parentElement.removeAttribute('data-follow');
        const dy = group.getBoundingClientRect().top - top;
        if (dy) window.scrollBy({top: dy, behavior: 'instant'});
      }
      if (active === index) return;
      const image = next.querySelector('.tour-screen img');
      function swap() {
        if (ticket !== request || (tour && document.querySelector('dialog[open]'))) return;
        const last = panels[active];
        const previous = last?.querySelector('.tour-screen img')?.currentSrc;
        active = index;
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
      if (!image || cause === 'link' || (image.complete && image.naturalWidth)) return swap();
      image.loading = 'eager';
      image.decode().then(swap, () => {
        if (ticket === request && cause === 'manual') swap();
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
            group.matches(':focus-within') || hover) return;
        hover = setTimeout(() => select(i, 'hover'), 95);
      });
      tab.addEventListener('pointerleave', () => {
        clearTimeout(hover);
        hover = 0;
      });
      // Decode only the chosen photograph. One file supplies both the chip and the screen.
      const updateThumb = () => tab.style.setProperty('--thumb', 'url("' + img.currentSrc + '")');
      if (img.complete && img.naturalWidth) updateThumb();
      img.addEventListener('load', updateThumb);
    });

    function followLocation() {
      const target = document.getElementById(location.hash.slice(1));
      const index = panels.findIndex(p => p.contains(target));
      if (index >= 0 || target?.id === group.dataset.tabs || active < 0) {
        select(Math.max(0, index), 'link');
        if (index >= 0 && target) (tour ? group.parentElement : target).scrollIntoView({block: 'start', behavior: 'instant'});
      }
    }
    group.classList.add('is-ready');
    followLocation();
    window.addEventListener('hashchange', followLocation);
    if (!tour) return;

    // A short stretch of natural scroll plays the index on a full-height screen.
    // Keep native scrolling, focus and link navigation in charge at all times.
    const track = group.parentElement;
    let distance = 0, pin = 0, lastStep = 0, frame = 0;
    function measure() {
      const available = innerHeight - group.offsetHeight;
      const enabled = !location.hash && !motionOff() && !navigator.connection?.saveData && innerWidth >= 960 && available >= 112 && available < innerHeight * 0.5;
      track.toggleAttribute('data-follow', enabled);
      distance = enabled ? Math.round(Math.min(innerHeight * 0.56, 520)) : 0;
      pin = Math.min(180, Math.max(88, available / 2 + 22));
      track.style.setProperty('--travel', distance + 'px');
      track.style.setProperty('--pin', pin + 'px');
    }
    function scrub() {
      frame = 0;
      if (!distance || !track.hasAttribute('data-follow')) return;
      const y = pin - track.getBoundingClientRect().top;
      const step = Math.round(Math.min(1, Math.max(0, y / distance)) * (tabs.length - 1));
      if (step === lastStep) return;
      lastStep = step;
      if (y < -40 || y > distance + 40 || group.matches(':focus-within') ||
          document.querySelector('dialog[open]') || location.hash) return;
      select(step, 'scroll');
    }
    measure();
    new ResizeObserver(measure).observe(group);
    window.addEventListener('resize', measure);
    reduced.addEventListener('change', measure);
    forcedColors.addEventListener('change', measure);
    window.addEventListener('scroll', () => {
      if (distance && !frame) frame = requestAnimationFrame(scrub);
    }, { passive: true });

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


  // Show the whole window first. On phones, bring the control and its effect
  // into the same crop, then pull back. The full-window player stays uncropped.
  function frameDetails() {
    const phone = matchMedia('(max-width: 47rem)');
    const shots = {
      imaging: [0.96, 0.31, 1.98],
      measurements: [0.43, 0.61, 1.72],
      volumes: [0.72, 0.79, 2.05],
      analysis: [0.82, 0.68, 1.58],
    };
    for (const [id, [x, y, scale]] of Object.entries(shots)) {
      const video = document.getElementById(id)?.querySelector('video');
      if (!video) continue;
      video.style.transformOrigin = (100 * x) + '% ' + (100 * y) + '%';
      let frame = 0;
      const ease = t => t < 0 ? 0 : t > 1 ? 1 : t * t * (3 - 2 * t);
      function update() {
        frame = 0;
        if (!phone.matches || motionOff() || video.paused) {
          video.style.removeProperty('transform');
          return;
        }
        const t = video.currentTime;
        const amount = ease((t - 0.75) / 1.05) * ease((video.duration - t - 0.35) / 0.95);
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

  // Cell Painting is a replay of saved views. A row selects a real desktop
  // capture; only replace the image, score and description as a unit.
  function cellPainting(study) {
    const entries = [...study.querySelectorAll('[data-cell]')];
    const frame = study.querySelector('.agent-frame');
    const img = frame.querySelector('img');
    const note = study.querySelector('.cell-note');
    const descriptions = {
      31: 'Cell 31 is the reference. Loci compared the image around its nucleus with the other 43 regions.',
      25: note.textContent,
      34: 'Cell 34 is the closest match with a crop that shares no pixels with the reference.',
      30: 'Cell 30 ranks third. Its crop also has no overlap with the reference.',
    };
    let ticket = 0;

    async function choose(entry) {
      const key = entry.dataset.cell;
      const current = ++ticket;
      const source = entry.querySelector('img');
      source.loading = 'eager';
      try { await source.decode(); } catch {
        if (ticket === current) note.textContent = 'Could not load this view. Select the cell to try again.';
        return;
      }
      if (ticket !== current) return;
      const old = img.currentSrc;
      img.src = frame.href = entry.getAttribute('href');
      frame.dataset.title = 'Cell ' + key + ' in Loci';
      img.alt = 'Cell ' + key + ' centred in the Cell Painting field beside the list of matches.';
      note.textContent = descriptions[key];
      for (const link of entries) link.setAttribute('aria-pressed', String(entry === link));
      if (old && old !== img.src) window.lociMotion.crossfadeFrame(frame, old);
    }
    entries.forEach((entry, index) => {
      entry.setAttribute('role', 'button');
      entry.setAttribute('aria-pressed', String(entry.href === frame.href));
      entry.addEventListener('click', event => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        choose(entry);
      });
      entry.addEventListener('keydown', event => {
        const keys = { ArrowDown: index + 1, ArrowUp: index - 1, ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: entries.length - 1, ' ': index };
        if (!Object.hasOwn(keys, event.key)) return;
        event.preventDefault();
        const next = entries[(keys[event.key] + entries.length) % entries.length];
        next.focus();
        choose(next);
      });
    });
  }

  const access = document.getElementById('assistant');
  access.open = location.hash === '#assistant';
  function openNotes() {
    const node = document.getElementById(location.hash.slice(1));
    const disclosure = node?.closest('details');
    if (disclosure) disclosure.open = true;
  }
  openNotes();
  window.addEventListener('hashchange', openNotes);
  for (const group of document.querySelectorAll('[data-tabs]')) views(group);
  cellPainting(document.querySelector('.agent-example'));
  stepCells(document.getElementById('trace-workbench'));
  sampleRail(document.getElementById('sample-rail'));
})();
