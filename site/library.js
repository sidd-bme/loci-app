/* Enhance reader pages: release-aware Model Zoo, searchable User Guide,
 * workbench volume capture switcher, and interoperability tool filter.
 */
(() => {
  'use strict';

  function normalize(text) {
    return text
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/μ/g, 'µ')
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim();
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
      rail.scrollTo({ left: snaps[targetIdx], behavior: window.lociMotion.prefersReducedMotion() ? 'instant' : 'smooth' });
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
        rail.scrollTo({ left: 0, behavior: window.lociMotion.prefersReducedMotion() ? 'instant' : 'smooth' });
      } else if (event.key === 'End') {
        event.preventDefault();
        rail.scrollTo({ left: rail.scrollWidth, behavior: window.lociMotion.prefersReducedMotion() ? 'instant' : 'smooth' });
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
          rail.scrollTo({ left: target, behavior: window.lociMotion.prefersReducedMotion() ? 'instant' : 'smooth' });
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

  /* 1. Release-Aware Model Zoo (models.html) */
  function initDirectory() {
    const controls = document.querySelector('[data-catalog-tools]');
    if (!controls) return;
    const search = document.getElementById('model-search');
    const release = document.getElementById('model-release');
    const task = document.getElementById('model-task');
    const route = document.getElementById('model-route');
    const count = document.getElementById('model-count');
    const empty = document.getElementById('model-empty');

    const entries = [...document.querySelectorAll('.model-entry')].map(element => ({
      element,
      badge: element.querySelector('.execution'),
      text: normalize(
        [
          element.querySelector('h2')?.textContent || '',
          element.querySelector('.model-summary')?.textContent || '',
          element.querySelector('img')?.alt || '',
          element.dataset.family || '',
          element.dataset.family === 'µSAM' ? 'usam' : '',
          element.dataset.search,
          element.id,
        ].join(' ')
      ),
    }));

    for (const name of [...new Set(entries.map(row => row.element.dataset.task))].sort()) {
      task.add(new Option(name, name));
    }

    if (release) window.lociEnhanceSelect?.(release, { block: true });
    window.lociEnhanceSelect?.(task, { block: true });
    window.lociEnhanceSelect?.(route, { block: true });

    // On hover, sweep across a registered input/result pair once. The
    // explicit switch also works with touch, the keyboard and reduced motion.
    for (const {element} of entries) {
      const link = element.querySelector('[data-input]');
      if (!link) continue;
      const button = element.querySelector('.reveal-source');
      const label = element.querySelector('h2').textContent;
      const img = link.querySelector('img');
      const resultTitle = link.dataset.title;
      const resultAlt = img.alt;
      let layer, result, timer, preview, serial = 0;
      let selected = false;
      // Thumbnails may have an editorial crop. Load both full-size images
      // before revealing either side so the specimen stays registered.
      async function pair() {
        if (!layer) {
          layer = new Image();
          layer.className = 'raw-image';
          layer.alt = '';
          layer.src = link.dataset.input;
          result = new Image();
          result.src = link.dataset.result;
        }
        await Promise.all([layer.decode(), result.decode()]);
        if (result.naturalWidth !== layer.naturalWidth || result.naturalHeight !== layer.naturalHeight) {
          throw new Error('Preview dimensions differ');
        }
        if (img.src !== result.src) img.src = result.src;
        if (!layer.parentNode) link.append(layer);
        return layer;
      }
      function end() {
        serial++;
        clearTimeout(timer);
        preview?.cancel();
        preview = null;
      }
      link.addEventListener('pointerenter', event => {
        if (selected || event.pointerType !== 'mouse' || !window.lociMotion.previews.motionAllowed()) return;
        const ticket = ++serial;
        timer = setTimeout(async () => {
          let raw;
          try { raw = await pair(); } catch { return; }
          if (ticket !== serial || selected || !link.matches(':hover') || !window.lociMotion.previews.motionAllowed()) return;
          preview = raw.animate([
            {clipPath: 'inset(0 100% 0 0)'},
            {clipPath: 'inset(0 0 0 0)', offset: 0.42},
            {clipPath: 'inset(0 0 0 0)', offset: 0.58},
            {clipPath: 'inset(0 0 0 100%)'},
          ], {duration: 1950, easing: 'ease-in-out'});
        }, 170);
      });
      link.addEventListener('pointerleave', end);
      link.addEventListener('pointerdown', end);
      function selectInput(useInput, caption) {
        selected = useInput;
        link.classList.toggle('show-input', selected);
        link.href = selected ? link.dataset.input : link.dataset.result;
        link.dataset.title = selected ? label + ' — Input' : resultTitle;
        img.alt = selected ? 'Original image. ' + resultAlt.slice(resultAlt.indexOf('. ') + 2) : resultAlt;
        button.setAttribute('aria-pressed', String(selected));
        button.textContent = caption;
        button.setAttribute('aria-label', caption + ' for ' + label);
      }
      button.addEventListener('click', async () => {
        if (button.hasAttribute('aria-busy')) return;
        end();
        if (selected) {
          selectInput(false, 'Show input');
          return;
        }
        // A second tap can open the viewer before both requests finish.
        // Point it at the input now, but mount the comparison only after
        // the two images have decoded and their dimensions match.
        button.setAttribute('aria-busy', 'true');
        selectInput(true, 'Loading…');
        try {
          await pair();
          selectInput(true, 'Show result');
        } catch {
          layer?.remove();
          layer = result = null;
          selectInput(false, 'Retry input');
        } finally {
          button.removeAttribute('aria-busy');
        }
      });
    }

    function routeForRelease(element, rel) {
      if (rel === 'development') return element.dataset.setup;
      if (rel === 'beta3') return element.dataset.routeBeta3;
      return element.dataset.route;
    }

    // Each variant keeps its own stable link, comparison pair, release
    // coverage and terms in the source HTML. Group only the matching rows.
    const directory = document.getElementById('model-directory');
    const groups = new Map();
    for (const row of entries) {
      const {element} = row;
      const name = element.dataset.family || element.id;
      if (!groups.has(name)) {
        const tile = document.createElement('div');
        tile.className = 'model-family';
        element.before(tile);
        groups.set(name, {tile, rows: []});
      }
      const group = groups.get(name);
      group.tile.append(element);
      group.rows.push(row);
      row.label = element.querySelector('h2').textContent;
    }

    function show(group, row) {
      for (const item of group.rows) item.element.hidden = item !== row;
      if (!row) return;
      if (group.select) {
        const hadFocus = group.label.contains(document.activeElement);
        group.select.value = row.element.id;
        const slot = row.element.querySelector('.model-route');
        if (slot && group.label.parentNode !== slot) slot.prepend(group.label);
        group.select._lociSyncDropdown?.();
        if (hadFocus) group.select._lociFocusTrigger?.();
      }
      group.active = row;
    }

    for (const [name, group] of groups) {
      if (group.rows.length === 1) continue;
      const label = document.createElement('div');
      label.className = 'model-picker';
      const select = document.createElement('select');
      select.setAttribute('aria-label', 'Choose a variant of ' + name);
      label.append(select);
      group.tile.prepend(label);
      window.lociEnhanceSelect?.(select, {
        variant: 'inline',
        getLabel: sel => `${sel.options.length} ${sel.options.length === 1 ? 'variant' : 'variants'}`,
      });
      Object.assign(group, {label, select});

      select.addEventListener('change', () => {
        const row = group.rows.find(item => item.element.id === select.value && item.matches);
        if (!row || row === group.active) return;
        const previous = group.active.element;
        const wasOpen = previous.querySelector('details').open;
        const incoming = row.element;
        incoming.querySelector('details').open = wasOpen;
        group.preferred = row;
        show(group, row);
        if (!window.lociMotion.reduced.matches) {
          incoming.animate([{opacity: 0.45}, {opacity: 1}], {duration: 220, easing: 'ease-out'});
        }
        try { history.replaceState(history.state, '', '#' + incoming.id); } catch { /* file URL */ }
      });
    }

    const layouts = [...document.querySelectorAll('.library-views button')];
    const layoutMarker = window.lociMotion.attachGlider(
      document.querySelector('.library-views'), 'button', button => button.getAttribute('aria-pressed') === 'true'
    );
    function layout(mode) {
      directory.dataset.layout = mode === 'list' ? 'list' : 'grid';
      for (const button of layouts) {
        button.setAttribute('aria-pressed', String(button.dataset.layout === directory.dataset.layout));
      }
      layoutMarker.update();
    }
    try { layout(localStorage.getItem('loci-zoo-layout')); } catch { layout('grid'); }
    for (const button of layouts) {
      button.addEventListener('click', () => {
        if (directory.dataset.layout === button.dataset.layout) return;
        const visible = [...groups.values()].filter(({tile}) => !tile.hidden).slice(0, 6);
        layout(button.dataset.layout);
        if (window.lociMotion.previews.motionAllowed()) {
          visible.forEach(({tile}, i) => {
            tile.animate([{opacity: 0.35, transform: 'translateY(9px)'}, {opacity: 1, transform: 'none'}],
              {duration: 250, delay: i * 32, easing: 'cubic-bezier(.22,.8,.35,1)', fill: 'backwards'});
          });
        }
        try { localStorage.setItem('loci-zoo-layout', directory.dataset.layout); } catch { /* optional */ }
      });
    }

    function filter() {
      const rel = release.value;
      const terms = normalize(search.value).split(' ').filter(Boolean);
      let visible = 0;
      let total = 0;
      let families = 0;
      for (const group of groups.values()) {
        const matches = [];
        for (const row of group.rows) {
          const {element, badge, text} = row;
          const setup = routeForRelease(element, rel);
          if (setup !== 'absent') {
            total++;
            badge.textContent = {local: 'Runs locally', study: 'Study only', external: 'Import results'}[setup];
            badge.dataset.route = setup;
          }
          row.matches = setup !== 'absent'
            && (!task.value || element.dataset.task === task.value)
            && (!route.value || setup === route.value)
            && terms.every(term => text.includes(term));
          if (row.matches) matches.push(row);
        }
        const size = matches.length;
        group.tile.hidden = !size;
        if (group.select) {
          group.label.hidden = size < 2;
          group.select.replaceChildren(...matches.map(row => new Option(row.label, row.element.id)));
          group.select._lociCloseDropdown?.();
          group.select._lociRefreshDropdown?.();
        }
        show(group, group.preferred?.matches ? group.preferred : matches[0]);
        visible += size;
        if (size) families++;
      }
      const noun = rel === 'development' ? (visible === 1 ? 'variant' : 'variants') : (visible === 1 ? 'profile' : 'profiles');
      count.textContent = families && families !== visible
        ? `${families} ${families === 1 ? 'model' : 'models'}, ${visible === total ? total : visible + ' of ' + total} ${noun}`
        : `${visible === total ? total : visible + ' of ' + total} ${noun}`;
      empty.hidden = visible > 0;
    }

    function linkedChoice() {
      const row = entries.find(item => item.element.id === location.hash.slice(1));
      if (!row) return;
      const group = groups.get(row.element.dataset.family || row.element.id);
      if (!row.matches) {
        search.value = task.value = route.value = '';
        release.value = 'development';
        for (const select of [task, route, release]) select._lociSyncDropdown?.();
        filter();
      }
      group.preferred = row;
      show(group, row);
      row.element.scrollIntoView({block: 'start', behavior: 'instant'});
    }
    window.addEventListener('hashchange', linkedChoice);


    controls.addEventListener('input', filter);
    controls.addEventListener('change', filter);
    empty.querySelector('button')?.addEventListener('click', () => {
      search.value = task.value = route.value = '';
      task._lociSyncDropdown?.();
      route._lociSyncDropdown?.();
      filter();
      search.focus();
    });
    controls.hidden = false;
    filter();
    linkedChoice();

    // Keep a path back to the filters on a long list, including deep links.
    const back = document.querySelector('.return-to-filters');
    if (back && 'IntersectionObserver' in window) {
      const start = document.querySelector('.catalog-status');
      new IntersectionObserver(([entry]) => {
        back.hidden = entry.boundingClientRect.bottom >= 0;
      }).observe(start);
      back.addEventListener('click', event => {
        event.preventDefault();
        controls.scrollIntoView({block: 'start', behavior: 'instant'});
        search.focus({preventScroll: true});
      });
    }

    // Model Inspector Sheet: flush-right on desktop, bottom sheet on mobile.
    // Keeps grid rows locked while inspecting details; falls back to <details> without JS.
    const inspector = document.getElementById('model-inspector');
    if (inspector) {
      const metaEl = document.getElementById('inspector-meta');
      const titleEl = document.getElementById('inspector-title');
      const posEl = document.getElementById('inspector-position');
      const prevBtn = document.getElementById('inspector-prev');
      const nextBtn = document.getElementById('inspector-next');
      const closeBtn = document.getElementById('inspector-close');
      const scrollBox = document.getElementById('inspector-scroll');
      const mediaBox = document.getElementById('inspector-media');
      const mainImg = document.getElementById('inspector-img');
      const rawImg = document.getElementById('inspector-raw-img');
      const pairToggle = document.getElementById('inspector-pair-toggle');
      const layerBtns = [...pairToggle.querySelectorAll('[data-inspector-layer]')];
      const unpairedNote = document.getElementById('inspector-unpaired-note');
      const compareBtn = document.getElementById('inspector-compare-btn');
      const compareLabel = document.getElementById('inspector-compare-label');
      const summaryEl = document.getElementById('inspector-summary');
      const variantsWrap = document.getElementById('inspector-variants');
      const variantSelect = document.getElementById('inspector-variant-select');
      window.lociEnhanceSelect?.(variantSelect, { block: true, className: 'inspector-variant-dd' });
      const specsList = document.getElementById('inspector-specs');
      const creditsLink = document.getElementById('inspector-credits-link');
      const copyBtn = document.getElementById('inspector-copy-link');
      const grabber = inspector.querySelector('.inspector-grab');
      const headBar = inspector.querySelector('.inspector-head');

      let activeRow = null;
      let triggerSummary = null;
      let closing = false;
      let closeTimer = 0;
      let copyTimer = 0;

      function visibleRows() {
        return [...groups.values()]
          .filter(group => !group.tile.hidden && group.active)
          .map(group => group.active);
      }

      function clearInspecting() {
        for (const group of groups.values()) group.tile.classList.remove('is-inspecting');
      }

      function setLayer(layer) {
        const showInput = layer === 'input' && !rawImg.hidden;
        mediaBox.classList.toggle('showing-input', showInput);
        for (const btn of layerBtns) {
          btn.setAttribute('aria-pressed', String(btn.dataset.inspectorLayer === (showInput ? 'input' : 'result')));
        }
      }

      function populate(row) {
        activeRow = row;
        const el = row.element;
        const group = groups.get(el.dataset.family || el.id);
        clearInspecting();
        group?.tile.classList.add('is-inspecting');

        const rel = release ? release.value : 'development';
        const setup = routeForRelease(el, rel);
        const routeText = {local: '', study: 'Study only', external: 'Import results'}[setup] || '';
        const termsText = el.querySelector('.terms')?.textContent.trim() || '';
        metaEl.textContent = [el.dataset.task || '', routeText, termsText].filter(Boolean).join(' · ');
        titleEl.textContent = row.label;

        const list = visibleRows();
        const idx = list.indexOf(row);
        posEl.textContent = idx >= 0 && list.length > 1 ? `${idx + 1} / ${list.length}` : '';
        prevBtn.disabled = idx <= 0;
        nextBtn.disabled = idx < 0 || idx >= list.length - 1;

        const openLink = el.querySelector('a.open-image');
        const thumb = openLink?.querySelector('img');
        const resultSrc = openLink?.dataset.result || openLink?.getAttribute('href') || thumb?.getAttribute('src') || '';
        const inputSrc = openLink?.dataset.input || '';

        mediaBox.classList.remove('showing-input');
        mainImg.src = resultSrc;
        mainImg.alt = thumb?.alt || row.label;
        if (inputSrc) {
          rawImg.hidden = false;
          rawImg.src = inputSrc;
          pairToggle.hidden = false;
          unpairedNote.hidden = true;
          compareLabel.textContent = 'Compare images';
          setLayer('result');
        } else {
          rawImg.hidden = true;
          rawImg.removeAttribute('src');
          pairToggle.hidden = true;
          unpairedNote.hidden = false;
          compareLabel.textContent = 'Open full image';
        }

        summaryEl.textContent = el.querySelector('.model-summary > p')?.textContent.trim() || '';

        const familyMatches = group ? group.rows.filter(item => item.matches) : [];
        if (familyMatches.length > 1) {
          variantsWrap.hidden = false;
          variantSelect.replaceChildren(...familyMatches.map(item => new Option(item.label, item.element.id)));
          variantSelect.value = el.id;
          variantSelect._lociCloseDropdown?.();
          variantSelect._lociRefreshDropdown?.();
        } else {
          variantsWrap.hidden = true;
          variantSelect._lociCloseDropdown?.();
        }

        const dl = el.querySelector('details dl');
        const dts = dl ? [...dl.querySelectorAll('dt')] : [];
        const rows = [];
        for (const dt of dts) {
          const dd = dt.nextElementSibling;
          if (!dd || dd.tagName !== 'DD') continue;
          rows.push({ label: dt.textContent.trim(), html: dd.innerHTML });
        }
        // Surface workbench path first in the plain specification list.
        rows.sort((a, b) => (b.label === 'In the workbench') - (a.label === 'In the workbench'));
        const frag = document.createDocumentFragment();
        for (const item of rows) {
          const wrap = document.createElement('div');
          wrap.className = 'inspector-spec-row' + (item.label === 'In the workbench' ? ' is-workbench' : '');
          const dtNode = document.createElement('dt');
          dtNode.textContent = item.label;
          const ddNode = document.createElement('dd');
          ddNode.innerHTML = item.html;
          wrap.append(dtNode, ddNode);
          frag.append(wrap);
        }
        specsList.replaceChildren(frag);

        const sourceLink = el.querySelector('details > a');
        if (sourceLink) {
          creditsLink.hidden = false;
          creditsLink.href = sourceLink.getAttribute('href');
        } else {
          creditsLink.hidden = true;
        }
        scrollBox.scrollTop = 0;
      }

      function finishInspectorClose({ restoreFocus = true } = {}) {
        variantSelect._lociCloseDropdown?.();
        clearTimeout(closeTimer);
        closeTimer = 0;
        closing = false;
        inspector.classList.remove('is-open', 'is-closing', 'is-dragging');
        inspector.style.removeProperty('transform');
        clearInspecting();
        if (inspector.open) inspector.close();
        if (restoreFocus && triggerSummary && !triggerSummary.closest('[hidden]')) {
          triggerSummary.focus({preventScroll: true});
        }
        activeRow = null;
      }

      function closeInspector({ instant = false, restoreFocus = true } = {}) {
        if (!inspector.open || closing) return;
        if (instant || window.lociMotion.prefersReducedMotion()) {
          finishInspectorClose({ restoreFocus });
          return;
        }
        closing = true;
        inspector.classList.remove('is-open');
        inspector.classList.add('is-closing');
        closeTimer = window.setTimeout(() => finishInspectorClose({ restoreFocus }), 160);
      }

      function openInspector(row, summaryNode) {
        clearTimeout(closeTimer);
        closing = false;
        inspector.classList.remove('is-closing', 'is-dragging');
        inspector.style.removeProperty('transform');
        triggerSummary = summaryNode || row.element.querySelector('summary');
        populate(row);
        if (!inspector.open) {
          if (typeof inspector.showModal === 'function') inspector.showModal();
          else inspector.setAttribute('open', '');
        }
        if (window.lociMotion.prefersReducedMotion()) {
          inspector.classList.add('is-open');
        } else {
          requestAnimationFrame(() => {
            if (inspector.open && !closing) inspector.classList.add('is-open');
          });
        }
        closeBtn.focus({preventScroll: true});
      }

      for (const row of entries) {
        const summary = row.element.querySelector('details > summary');
        const heading = row.element.querySelector('.model-summary h2');
        if (summary) {
          summary.setAttribute('aria-haspopup', 'dialog');
          summary.setAttribute('aria-controls', 'model-inspector');
          summary.addEventListener('click', event => {
            event.preventDefault();
            openInspector(row, summary);
          });
        }
        if (heading) {
          heading.addEventListener('click', () => openInspector(row, summary));
        }
      }

      variantSelect.addEventListener('change', () => {
        if (!activeRow) return;
        const group = groups.get(activeRow.element.dataset.family || activeRow.element.id);
        const nextRow = group?.rows.find(item => item.element.id === variantSelect.value && item.matches);
        if (!nextRow || nextRow === activeRow) return;
        group.preferred = nextRow;
        show(group, nextRow);
        triggerSummary = nextRow.element.querySelector('summary');
        populate(nextRow);
        variantSelect._lociFocusTrigger?.();
        try { history.replaceState(history.state, '', '#' + nextRow.element.id); } catch { /* file URL */ }
      });

      for (const btn of layerBtns) {
        btn.addEventListener('click', () => setLayer(btn.dataset.inspectorLayer));
      }

      compareBtn.addEventListener('click', () => {
        if (!activeRow) return;
        const anchor = activeRow.element.querySelector('a.open-image');
        const hasPair = Boolean(anchor?.dataset.input);
        closeInspector({ instant: true, restoreFocus: false });
        if (!anchor) return;
        anchor.click();
        if (hasPair) {
          document.querySelector('#image-dialog .compare-pair:not([hidden])')?.click();
        }
      });

      function stepModel(delta) {
        if (!activeRow) return;
        const list = visibleRows();
        const nextIdx = list.indexOf(activeRow) + delta;
        if (nextIdx < 0 || nextIdx >= list.length) return;
        const target = list[nextIdx];
        triggerSummary = target.element.querySelector('summary');
        target.element.scrollIntoView({ block: 'nearest', behavior: 'instant' });
        populate(target);
      }
      prevBtn.addEventListener('click', () => stepModel(-1));
      nextBtn.addEventListener('click', () => stepModel(1));

      copyBtn.addEventListener('click', () => {
        if (!activeRow) return;
        const url = new URL('#' + activeRow.element.id, location.href).href;
        const label = copyBtn.querySelector('span');
        navigator.clipboard?.writeText(url).then(() => {
          clearTimeout(copyTimer);
          if (label) label.textContent = 'Copied';
          copyTimer = window.setTimeout(() => {
            if (label) label.textContent = 'Copy link';
          }, 1800);
        }).catch(() => {});
      });

      closeBtn.addEventListener('click', () => closeInspector());
      inspector.addEventListener('cancel', event => {
        event.preventDefault();
        const openDd = inspector.querySelector('.loci-dd[data-open="true"]');
        if (openDd) {
          openDd._lociClose?.(true);
          return;
        }
        closeInspector();
      });
      inspector.addEventListener('click', event => {
        if (event.target === inspector) closeInspector();
      });
      inspector.addEventListener('keydown', event => {
        if (event.altKey && event.key === 'ArrowLeft') {
          event.preventDefault();
          stepModel(-1);
        } else if (event.altKey && event.key === 'ArrowRight') {
          event.preventDefault();
          stepModel(1);
        }
      });

      let sheetDrag = null;
      const mobileSheetQuery = matchMedia('(max-width: 40rem)');
      function startSheetDrag(event) {
        if (!mobileSheetQuery.matches || !event.isPrimary || event.target.closest('button, a, select, .loci-dd')) return;
        sheetDrag = { id: event.pointerId, startY: event.clientY, startT: performance.now(), dy: 0 };
        inspector.classList.add('is-dragging');
        event.currentTarget.setPointerCapture?.(event.pointerId);
      }
      function moveSheetDrag(event) {
        if (!sheetDrag || event.pointerId !== sheetDrag.id) return;
        const dy = Math.max(0, event.clientY - sheetDrag.startY);
        sheetDrag.dy = dy;
        inspector.style.transform = `translate3d(0, ${dy}px, 0)`;
      }
      function endSheetDrag(event) {
        if (!sheetDrag || event.pointerId !== sheetDrag.id) return;
        const { dy, startT } = sheetDrag;
        const velocity = dy / Math.max(16, performance.now() - startT);
        sheetDrag = null;
        inspector.classList.remove('is-dragging');
        if (dy > 96 || (dy > 32 && velocity > 0.45)) {
          closeInspector();
        } else {
          inspector.style.removeProperty('transform');
        }
      }
      for (const handle of [grabber, headBar]) {
        if (!handle) continue;
        handle.addEventListener('pointerdown', startSheetDrag);
        handle.addEventListener('pointermove', moveSheetDrag);
        handle.addEventListener('pointerup', endSheetDrag);
        handle.addEventListener('pointercancel', endSheetDrag);
      }
    }
  }

  /* 2. Workbench Volume Capture Switcher (workbench.html) */
  function initWorkbenchSwitcher() {
    const buttons = Array.from(document.querySelectorAll('[data-wb-vol-src]'));
    const link = document.getElementById('wb-vol-link');
    const img = document.getElementById('wb-vol-img');
    if (!buttons.length || !link || !img) return;

    let switchToken = 0;

    buttons.forEach(btn => {
      btn.addEventListener('click', () => {
        const src = btn.dataset.wbVolSrc;
        const title = btn.dataset.wbVolTitle || '';
        const alt = btn.dataset.wbVolAlt || '';
        if (!src) return;
        const outgoing = img.currentSrc || img.src;
        const targetUrl = new URL(src, document.baseURI).href;
        const changed = outgoing && outgoing !== targetUrl;
        const token = ++switchToken;

        // Assign attributes synchronously so immediate readers & tests see updated src/pressed state.
        img.src = src;
        img.alt = alt;
        link.href = src;
        link.dataset.title = title;
        buttons.forEach(other => other.setAttribute('aria-pressed', String(other === btn)));

        if (changed && window.lociMotion && !window.lociMotion.prefersReducedMotion()) {
          link.querySelectorAll(':scope > .crossfade-out').forEach(el => el.remove());
          const ghost = document.createElement('span');
          ghost.className = 'crossfade-out';
          ghost.setAttribute('aria-hidden', 'true');
          ghost.style.backgroundImage = `url("${outgoing.replace(/"/g, '\\"')}")`;
          link.append(ghost);
          const fadeOut = () => {
            if (token !== switchToken) { ghost.remove(); return; }
            void ghost.offsetWidth;
            ghost.classList.add('is-fading');
            const cleanup = () => ghost.remove();
            ghost.addEventListener('transitionend', cleanup, { once: true });
            window.setTimeout(cleanup, 240);
          };
          img.decode().then(fadeOut, fadeOut);
        }
      });
    });
  }

  /* 2b. Dynamic Workbench Stage (Watch Loci + Explore the workspace) & Live 8-Theme Preview */
  function initWorkbenchHero() {
    const shell = document.getElementById('wb-stage-shell');
    if (!shell) return;
    const modeBar = shell.querySelector('.wb-mode-toggle');
    const modeBtns = [...shell.querySelectorAll('[data-wb-mode]')];
    const stageLink = document.getElementById('wb-stage-link');
    const stageImg = document.getElementById('wb-stage-img');
    const stageVideo = document.getElementById('wb-stage-video');
    const pinsLayer = document.getElementById('wb-pins');
    const chaptersWrap = document.getElementById('wb-chapters');
    const zonesWrap = document.getElementById('wb-zones');
    const chapterBtns = [...shell.querySelectorAll('[data-wb-chapter]')];
    const pinBtns = [...shell.querySelectorAll('.wb-pin')];
    const zoneCards = [...shell.querySelectorAll('.wb-zone-card')];
    if (!stageLink || !stageImg || !stageVideo) return;

    const modeGlider = window.lociMotion?.attachGlider(
      modeBar,
      '[data-wb-mode]',
      el => el.getAttribute('aria-pressed') === 'true'
    );

    const EXPLORE_SRC = 'media/gallery/enteric.png';
    const EXPLORE_TITLE = 'Enteric neurons in Loci';
    const EXPLORE_ALT = 'Fluorescent enteric neurons in the Black Loci workspace showing images rail, layers, zoom bar and channel controls.';

    let mode = 'watch';
    let activeChapter = chapterBtns[0];
    let pinnedZone = 'images';

    function applyChapter(btn, animate = true) {
      if (!btn) return;
      activeChapter = btn;
      chapterBtns.forEach(other => other.setAttribute('aria-pressed', String(other === btn)));
      const poster = btn.dataset.poster;
      const videoSrc = btn.dataset.video || '';
      const title = btn.dataset.title || '';
      const alt = btn.dataset.alt || '';
      const outgoing = stageImg.currentSrc || stageImg.getAttribute('src');

      window.lociMotion?.previews?.pauseAll();
      stageLink.removeAttribute('data-playing');
      stageVideo.removeAttribute('src');
      stageVideo.dataset.src = videoSrc;
      stageLink.dataset.recording = btn.dataset.recording || '';
      stageImg.src = poster;
      stageImg.alt = alt;
      stageLink.href = poster;
      stageLink.dataset.title = title;

      if (animate && outgoing && outgoing !== poster) {
        window.lociMotion?.crossfadeFrame(stageLink, outgoing);
      }
      if (mode === 'watch') {
        window.lociMotion?.previews?.sync();
      }
    }

    function setZone(zoneId) {
      pinnedZone = zoneId;
      pinBtns.forEach(btn => btn.setAttribute('aria-pressed', String(btn.dataset.zone === zoneId)));
      zoneCards.forEach(card => {
        const active = card.dataset.zone === zoneId;
        card.setAttribute('aria-pressed', String(active));
        card.classList.toggle('is-active', active);
      });
    }

    function setMode(nextMode, instant = false) {
      mode = nextMode;
      modeBtns.forEach(btn => btn.setAttribute('aria-pressed', String(btn.dataset.wbMode === mode)));
      modeGlider?.update(instant);
      const isExplore = mode === 'explore';
      if (pinsLayer) pinsLayer.hidden = !isExplore;
      if (chaptersWrap) chaptersWrap.hidden = isExplore;
      if (zonesWrap) zonesWrap.hidden = !isExplore;

      if (isExplore) {
        window.lociMotion?.previews?.pauseAll();
        stageLink.removeAttribute('data-playing');
        stageVideo.removeAttribute('src');
        stageVideo.dataset.src = '';
        delete stageLink.dataset.recording;
        stageImg.src = EXPLORE_SRC;
        stageImg.alt = EXPLORE_ALT;
        stageLink.href = EXPLORE_SRC;
        stageLink.dataset.title = EXPLORE_TITLE;
        setZone(pinnedZone || 'images');
        window.lociMotion?.previews?.sync();
      } else {
        applyChapter(activeChapter, false);
      }
    }

    modeBtns.forEach(btn => {
      btn.addEventListener('click', () => setMode(btn.dataset.wbMode || 'watch', false));
    });

    chapterBtns.forEach(btn => {
      btn.addEventListener('click', () => {
        if (mode !== 'watch') setMode('watch', false);
        applyChapter(btn, true);
      });
    });

    pinBtns.forEach(btn => {
      btn.addEventListener('mouseenter', () => setZone(btn.dataset.zone));
      btn.addEventListener('focus', () => setZone(btn.dataset.zone));
      btn.addEventListener('click', () => setZone(btn.dataset.zone));
    });

    zoneCards.forEach(card => {
      card.addEventListener('mouseenter', () => setZone(card.dataset.zone));
      card.addEventListener('click', () => setZone(card.dataset.zone));
    });

    shell.addEventListener('keydown', event => {
      if (event.key === 'Escape' && mode === 'explore') {
        pinBtns.forEach(btn => btn.setAttribute('aria-pressed', 'false'));
        zoneCards.forEach(card => { card.setAttribute('aria-pressed', 'false'); card.classList.remove('is-active'); });
      }
    });

    setMode('watch', true);
  }

  function initThemePreview() {
    const studio = document.getElementById('wb-theme-studio');
    const preview = document.getElementById('theme-capture');
    if (!studio || !preview) return;
    const img = preview.querySelector('img');
    let ticket = 0;
    studio.addEventListener('change', async event => {
      const radio = event.target;
      if (!radio.matches('input[name="preview-theme"]')) return;
      const current = ++ticket;
      const next = new Image();
      next.src = 'media/themes/' + radio.value + '.png';
      try { await next.decode(); } catch { return; }
      if (ticket !== current) return;
      const prior = img.currentSrc;
      img.src = preview.href = next.src;
      img.alt = 'Mouse kidney section in the ' + radio.dataset.themeLabel + ' theme.';
      preview.dataset.title = 'Loci in ' + radio.dataset.themeLabel;
      window.lociMotion?.crossfadeFrame(preview, prior);
    });
  }

  /* 3. Compare / Why Loci Interactions (compare.html) */
  function initCompareFilter() {
    const filterBar = document.querySelector('.cmp-filter-bar');
    const buttons = Array.from(document.querySelectorAll('[data-cmp-filter]'));
    const cards = Array.from(document.querySelectorAll('[data-cmp-tool]'));

    if (buttons.length && cards.length) {
      const glider = window.lociMotion?.attachGlider(
        filterBar,
        '[data-cmp-filter]',
        el => el.getAttribute('aria-pressed') === 'true'
      );

      function applyFilter(target, instant = false) {
        buttons.forEach(other => other.setAttribute('aria-pressed', String((other.dataset.cmpFilter || 'all') === target)));
        cards.forEach(card => {
          card.hidden = target !== 'all' && card.dataset.cmpTool !== target;
        });
        glider?.update(instant);
      }

      buttons.forEach(btn => {
        btn.addEventListener('click', () => applyFilter(btn.dataset.cmpFilter || 'all', false));
      });

      const revealHash = () => {
        const id = location.hash.slice(1);
        const match = cards.find(c => c.id === id);
        if (match && match.hidden) applyFilter('all', true);
      };
      revealHash();
      window.addEventListener('hashchange', revealHash);
    }

    // Opening 3-action researcher stage on compare.html
    const stageActions = [...document.querySelectorAll('[data-cmp-action]')];
    const stageCta = document.getElementById('cmp-stage-cta');
    const stageImg = document.getElementById('cmp-stage-img');
    const stageVideo = document.getElementById('cmp-stage-video');
    const stageLink = document.getElementById('cmp-stage-link');
    if (stageActions.length && stageImg && stageLink) {
      stageActions.forEach(btn => {
        btn.addEventListener('click', () => {
          stageActions.forEach(b => b.setAttribute('aria-pressed', String(b === btn)));
          const poster = btn.dataset.poster;
          const videoSrc = btn.dataset.video || '';
          const title = btn.dataset.title || '';
          const alt = btn.dataset.alt || '';
          const href = btn.dataset.ctaHref;
          const label = btn.dataset.ctaLabel;
          window.lociMotion?.previews?.pauseAll();
          stageLink.removeAttribute('data-playing');
          if (stageVideo) {
            stageVideo.removeAttribute('src');
            stageVideo.dataset.src = videoSrc;
          }
          if (poster) {
            stageImg.src = poster;
            stageLink.href = poster;
          }
          if (alt) stageImg.alt = alt;
          if (title) stageLink.dataset.title = title;
          if (stageCta && href && label) {
            stageCta.href = href;
            stageCta.innerHTML = `${label} <span aria-hidden="true">→</span>`;
          }
          window.lociMotion?.previews?.sync();
        });
      });
    }

    // Matrix category filter tabs (#matrix)
    const catBar = document.querySelector('.cmp-cat-bar');
    const catBtns = [...document.querySelectorAll('[data-matrix-cat]')];
    const matrixRows = [...document.querySelectorAll('.cmp-matrix tbody tr[data-cat]')];
    if (catBtns.length && matrixRows.length) {
      const catGlider = window.lociMotion?.attachGlider(
        catBar,
        '[data-matrix-cat]',
        el => el.getAttribute('aria-pressed') === 'true'
      );
      function applyCat(cat, instant = false) {
        catBtns.forEach(btn => btn.setAttribute('aria-pressed', String((btn.dataset.matrixCat || 'all') === cat)));
        matrixRows.forEach(row => {
          row.hidden = cat !== 'all' && row.dataset.cat !== cat;
        });
        catGlider?.update(instant);
      }
      catBtns.forEach(btn => {
        btn.addEventListener('click', () => applyCat(btn.dataset.matrixCat || 'all', false));
      });
    }
  }

  /* 3b. Narrow-screen spatial section switcher (examples.html) */
  function initSpatialMobileTabs() {
    const pair = document.querySelector('.section-pair[data-spatial-view]');
    const btns = [...document.querySelectorAll('[data-spatial-tab]')];
    if (!pair || !btns.length) return;
    btns.forEach(btn => {
      btn.addEventListener('click', () => {
        const view = btn.dataset.spatialTab || 'both';
        pair.dataset.spatialView = view;
        btns.forEach(b => b.setAttribute('aria-pressed', String(b === btn)));
      });
    });
  }

  /* 4. User Guide Search, TOC Scroll Spy, Copy as Markdown & Open in Chat (guide.html) */
  function serializeGuideToMarkdown(root) {
    const lines = ['# Loci User Guide', ''];
    const lead = document.querySelector('.reader-head > p');
    if (lead) lines.push(lead.textContent.trim(), '');

    const inlineText = el => {
      let out = '';
      for (const node of el.childNodes) {
        if (node.nodeType === Node.TEXT_NODE) {
          out += node.textContent;
        } else if (node.nodeType === Node.ELEMENT_NODE) {
          const tag = node.tagName;
          if (tag === 'STRONG' || tag === 'B') out += `**${inlineText(node)}**`;
          else if (tag === 'EM' || tag === 'I') out += `*${inlineText(node)}*`;
          else if (tag === 'CODE' || tag === 'KBD') out += '`' + node.textContent.trim() + '`';
          else if (tag === 'A') {
            const href = node.getAttribute('href') || '';
            const full = href.startsWith('http') ? href : new URL(href, 'https://sidd-bme.github.io/loci-app/guide.html').href;
            out += `[${inlineText(node)}](${full})`;
          } else {
            out += inlineText(node);
          }
        }
      }
      return out.replace(/\s+/g, ' ');
    };

    for (const chapter of root.querySelectorAll('.manual-chapter')) {
      const h2 = chapter.querySelector(':scope > h2');
      if (h2) lines.push(`## ${h2.textContent.trim()}`, '');
      for (const topic of chapter.querySelectorAll('.guide-topic')) {
        const h3 = topic.querySelector(':scope > h3');
        if (h3) lines.push(`### ${h3.textContent.trim()}`, '');
        for (const child of topic.children) {
          if (child.tagName === 'H3') continue;
          if (child.tagName === 'P') {
            lines.push(inlineText(child).trim(), '');
          } else if (child.tagName === 'DIV' && child.classList.contains('guide-callout')) {
            for (const p of child.querySelectorAll('p')) lines.push(`> ${inlineText(p).trim()}`);
            lines.push('');
          } else if (child.tagName === 'PRE') {
            lines.push('```', child.textContent.trim(), '```', '');
          } else if (child.tagName === 'OL') {
            [...child.children].forEach((li, idx) => lines.push(`${idx + 1}. ${inlineText(li).trim()}`));
            lines.push('');
          } else if (child.tagName === 'UL') {
            [...child.children].forEach(li => lines.push(`- ${inlineText(li).trim()}`));
            lines.push('');
          } else if (child.tagName === 'TABLE') {
            const cap = child.querySelector('caption');
            if (cap) lines.push(`**${cap.textContent.trim()}**`, '');
            const headers = [...child.querySelectorAll('thead th')].map(th => th.textContent.trim());
            if (headers.length) {
              lines.push(`| ${headers.join(' | ')} |`);
              lines.push(`| ${headers.map(() => '---').join(' | ')} |`);
            }
            for (const tr of child.querySelectorAll('tbody tr')) {
              const cells = [...tr.children].map(cell => cell.textContent.trim());
              lines.push(`| ${cells.join(' | ')} |`);
            }
            lines.push('');
          }
        }
      }
    }
    return lines.join('\n').trim() + '\n';
  }

  function initDocsUtilities(body) {
    const canonical = document.querySelector('link[rel="canonical"]')?.href || 'https://sidd-bme.github.io/loci-app/guide.html';
    const rawPrompt = `Read ${canonical} so I can ask you questions about this page.`;
    const promptText = encodeURIComponent(rawPrompt);
    const providers = {
      chatgpt: `https://chatgpt.com/?hints=search&prompt=${promptText}`,
      claude: `https://claude.ai/new?q=${promptText}`,
      gemini: `https://gemini.google.com/app?q=${promptText}`,
      scira: `https://scira.ai/?q=${promptText}`,
    };

    const copyStatus = document.getElementById('docs-copy-status');
    let toastTimer;

    document.querySelectorAll('[data-open-in]').forEach(link => {
      const target = providers[link.dataset.openIn];
      if (target) link.href = target;
      if (link.dataset.openIn === 'gemini') {
        link.addEventListener('click', () => {
          navigator.clipboard?.writeText(rawPrompt).then(() => {
            let toast = document.getElementById('docs-chat-toast');
            if (!toast) {
              toast = document.createElement('div');
              toast.id = 'docs-chat-toast';
              toast.className = 'docs-chat-toast';
              toast.setAttribute('role', 'status');
              document.body.appendChild(toast);
            }
            toast.textContent = 'Prompt copied for Gemini.';
            toast.dataset.visible = 'true';
            clearTimeout(toastTimer);
            toastTimer = setTimeout(() => {
              toast.dataset.visible = 'false';
            }, 3500);
          }).catch(() => {});
        });
      }
    });

    document.querySelectorAll('[data-docs-scroll-top]').forEach(btn => {
      btn.addEventListener('click', () => {
        const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
        window.scrollTo({ top: 0, behavior: reduced ? 'auto' : 'smooth' });
      });
    });

    document.querySelectorAll('[data-docs-copy-md]').forEach(btn => {
      const label = btn.querySelector('[data-copy-label]');
      const original = label?.textContent || 'Copy as Markdown';
      let timer;
      btn.addEventListener('click', () => {
        if (!navigator.clipboard?.writeText) return;
        navigator.clipboard
          .writeText(serializeGuideToMarkdown(body))
          .then(() => {
            if (label) label.textContent = 'Copied';
            if (copyStatus) copyStatus.textContent = 'Copied guide as Markdown.';
            clearTimeout(timer);
            timer = setTimeout(() => {
              if (label) label.textContent = original;
            }, 2000);
          })
          .catch(() => {});
      });
    });

    const chatDropdowns = [...document.querySelectorAll('[data-docs-chat-dd]')];
    chatDropdowns.forEach(dd => {
      const trigger = dd.querySelector('[data-docs-chat-trigger]');
      const menu = dd.querySelector('.docs-chat-menu');
      if (!trigger || !menu) return;
      const items = [...menu.querySelectorAll('a')];
      function setOpen(next, restore = false) {
        if (next) {
          chatDropdowns.forEach(other => {
            if (other !== dd) {
              other.dataset.open = 'false';
              other.querySelector('[data-docs-chat-trigger]')?.setAttribute('aria-expanded', 'false');
            }
          });
        }
        dd.dataset.open = String(next);
        trigger.setAttribute('aria-expanded', String(next));
        if (!next && restore) trigger.focus();
      }
      trigger.addEventListener('click', e => {
        e.stopPropagation();
        setOpen(dd.dataset.open !== 'true');
      });
      trigger.addEventListener('keydown', e => {
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          setOpen(true);
          items[0]?.focus();
        } else if (e.key === 'Escape') {
          setOpen(false, true);
        }
      });
      menu.addEventListener('keydown', e => {
        const idx = items.indexOf(document.activeElement);
        if (e.key === 'Escape') {
          e.preventDefault();
          setOpen(false, true);
        } else if (e.key === 'ArrowDown') {
          e.preventDefault();
          items[(idx + 1) % items.length]?.focus();
        } else if (e.key === 'ArrowUp') {
          e.preventDefault();
          items[(idx - 1 + items.length) % items.length]?.focus();
        }
      });
      items.forEach(item => item.addEventListener('click', () => setOpen(false)));
      document.addEventListener('click', e => {
        if (!dd.contains(e.target)) setOpen(false);
      });
    });

    const sections = [...body.querySelectorAll('.guide-topic[id]')];
    const sidebarLinks = [...document.querySelectorAll('.docs-sidebar a[href^="#"]')];
    const chapterToc = document.getElementById('docs-chapter-toc');
    const chapterTitleEl = document.getElementById('docs-chapter-title');
    const mobileNav = document.querySelector('.docs-mobile-nav');
    const mobileCurrent = document.querySelector('.docs-mobile-current');
    const labelById = new Map(sidebarLinks.map(a => [a.getAttribute('href').slice(1), a.textContent.trim()]));

    function syncMobileNav() {
      if (!mobileNav) return;
      mobileNav.open = !window.matchMedia('(max-width: 820px)').matches;
    }
    syncMobileNav();
    window.matchMedia('(max-width: 820px)').addEventListener?.('change', syncMobileNav);
    mobileNav?.querySelectorAll('a').forEach(link => {
      link.addEventListener('click', () => {
        if (window.matchMedia('(max-width: 820px)').matches) mobileNav.open = false;
      });
    });

    if (sections.length) {
      let activeChapterId = '';
      const markActive = id => {
        for (const link of sidebarLinks) {
          if (link.getAttribute('href') === '#' + id) link.setAttribute('aria-current', 'location');
          else link.removeAttribute('aria-current');
        }
        if (mobileCurrent) mobileCurrent.textContent = labelById.get(id) || '';
        const topicEl = document.getElementById(id);
        const chapter = topicEl?.closest('.manual-chapter');
        if (chapterToc && chapter) {
          const heading = chapter.querySelector(':scope > h2');
          const chapId = heading?.id || '';
          if (chapId !== activeChapterId) {
            activeChapterId = chapId;
            if (chapterTitleEl && heading) chapterTitleEl.textContent = heading.textContent.trim();
            chapterToc.replaceChildren();
            for (const topic of chapter.querySelectorAll('.guide-topic[id]')) {
              const li = document.createElement('li');
              const a = document.createElement('a');
              a.href = '#' + topic.id;
              a.textContent = labelById.get(topic.id) || topic.querySelector('h3')?.textContent.trim() || topic.id;
              li.appendChild(a);
              chapterToc.appendChild(li);
            }
          }
          for (const a of chapterToc.querySelectorAll('a')) {
            if (a.getAttribute('href') === '#' + id) a.setAttribute('aria-current', 'location');
            else a.removeAttribute('aria-current');
          }
        }
      };

      markActive(sections[0].id);
      if ('IntersectionObserver' in window) {
        const observer = new IntersectionObserver(
          entries => {
            const visible = entries.filter(e => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
            if (visible.length) markActive(visible[0].target.id);
          },
          { rootMargin: '-14% 0px -68% 0px', threshold: 0 }
        );
        sections.forEach(sec => observer.observe(sec));
      }
    }
  }

  function initGuide() {
    const controls = document.querySelector('[data-guide-search]');
    const body = document.getElementById('guide-reading');
    if (body) initDocsUtilities(body);
    if (!controls || !body) return;
    const field = controls.querySelector('input');
    const clear = controls.querySelector('button');
    const results = document.getElementById('guide-results');
    const list = results.querySelector('ol');
    const status = results.querySelector('[role="status"]');
    const topics = [...body.querySelectorAll('.guide-topic')].map(element => {
      const title = element.querySelector('h3').textContent;
      const paragraphs = [...element.querySelectorAll('p, li, caption')].map(node => node.textContent.trim());
      return {
        element,
        title,
        heading: normalize(title),
        keywords: normalize(element.dataset.terms || ''),
        paragraphs,
        content: normalize(paragraphs.join(' ')),
      };
    });

    const filler = new Set(['a', 'an', 'the', 'how', 'do', 'i', 'can', 'in', 'to', 'my', 'is', 'add', 'loci']);
    function search() {
      const query = normalize(field.value);
      const terms = query.split(' ').filter(term => term && !filler.has(term));
      list.replaceChildren();
      clear.hidden = !query;
      results.hidden = !query;
      body.hidden = Boolean(query);
      if (!query) return;
      const matches = [];
      for (const topic of topics) {
        let score = 0;
        for (const term of terms) {
          const points = topic.heading.includes(term) ? 8 : topic.keywords.includes(term) ? 4 : topic.content.includes(term) ? 1 : 0;
          if (!points) {
            score = 0;
            break;
          }
          score += points;
        }
        if (score) matches.push({ topic, score: score + (topic.heading.includes(query) ? 12 : 0) });
      }
      matches.sort((a, b) => b.score - a.score);
      status.textContent = matches.length
        ? `${matches.length} ${matches.length === 1 ? 'matching topic' : 'matching topics'}`
        : 'No matching topics. Try a tool name, file format or a shorter phrase.';
      for (const { topic } of matches) {
        const item = document.createElement('li');
        const link = document.createElement('a');
        link.href = '#' + topic.element.id;
        link.textContent = topic.title;
        const paragraph = document.createElement('p');
        const excerpts = topic.paragraphs.flatMap(text => text.match(/[^.!?]+(?:[.!?]+(?=\s|$)|$)/g) || [text]);
        const excerpt = excerpts.find(text => terms.some(term => normalize(text).includes(term))) || topic.paragraphs[0];
        paragraph.textContent = excerpt.trim();
        item.append(link, paragraph);
        list.append(item);
      }
    }

    controls.hidden = false;
    field.addEventListener('input', search);
    clear.addEventListener('click', () => {
      field.value = '';
      search();
      field.focus();
    });
    list.addEventListener('click', event => {
      const link = event.target.closest('a');
      if (!link || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      const target = document.getElementById(link.hash.slice(1));
      if (!target) return;
      field.value = '';
      search();
      target.tabIndex = -1;
      target.focus({ preventScroll: true });
      target.scrollIntoView({ block: 'start', behavior: 'instant' });
    });
    field.addEventListener('keydown', event => {
      if (event.key === 'Enter') list.querySelector('a')?.click();
      if (event.key === 'Escape') {
        field.value = '';
        search();
      }
    });
    // Clear active search cleanly when clicking quick-start pathway cards or task chips.
    document.querySelectorAll('.guide-pathway-card, .guide-quick-jump').forEach(link => {
      link.addEventListener('click', () => {
        if (field.value) {
          field.value = '';
          search();
        }
      });
    });

    search();
  }

  document.addEventListener('DOMContentLoaded', () => {
    sampleRail(document.getElementById('sample-rail'));
    const study = document.querySelector('.agent-example');
    if (study) cellPainting(study);
    initDirectory();
    initWorkbenchHero();
    initThemePreview();
    initWorkbenchSwitcher();
    initCompareFilter();
    initSpatialMobileTabs();
    initGuide();
  });
})();
