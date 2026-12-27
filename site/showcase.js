/* Loci Core Showcase Script
 * Light-default theme switch, native-pixel lightbox, trace workbench, wipe comparison,
 * optical stack explorer (examples.html), tour films, version-aware citation, and dropdowns.
 */
(() => {
  'use strict';

  const COMPONENT_OFFSET = { r: 0, g: 1, b: 2 };
  const MAX_DECODED_CACHE = 4;
  const THEME_STORAGE_KEY = 'loci-theme';
  const reducedMotionQuery = matchMedia('(prefers-reduced-motion: reduce)');
  const forcedColorsQuery = matchMedia('(forced-colors: active)');

  function prefersReducedMotion() {
    return reducedMotionQuery.matches || forcedColorsQuery.matches;
  }

  // Reusable inert background crossfade over an optical frame (zero extra <img> nodes).
  function crossfadeFrame(container, outgoingSrc) {
    if (!container || !outgoingSrc || prefersReducedMotion()) return;
    container.querySelectorAll(':scope > .crossfade-out').forEach(el => el.remove());
    const ghost = document.createElement('span');
    ghost.className = 'crossfade-out';
    ghost.setAttribute('aria-hidden', 'true');
    ghost.style.backgroundImage = `url("${outgoingSrc.replace(/"/g, '\\"')}")`;
    container.append(ghost);
    void ghost.offsetWidth;
    ghost.classList.add('is-fading');
    const cleanup = () => ghost.remove();
    ghost.addEventListener('transitionend', cleanup, { once: true });
    window.setTimeout(cleanup, 240);
  }

  // Shared gliding selection surface for tabs, chapter bars, mode toggles and filter pills.
  function attachGlider(container, itemSelector, isActiveFn) {
    if (!container) return { update() {}, destroy() {} };
    container.style.position = container.style.position || 'relative';
    container.style.isolation = 'isolate';
    const glider = document.createElement('span');
    glider.className = 'pill-glider is-instant';
    glider.setAttribute('aria-hidden', 'true');
    container.prepend(glider);

    function measure(instant = false) {
      const items = [...container.querySelectorAll(itemSelector)];
      const active = items.find(el => isActiveFn(el));
      if (!active || !active.offsetWidth || !active.offsetHeight || forcedColorsQuery.matches) {
        container.classList.remove('has-glider');
        glider.classList.remove('is-positioned');
        return;
      }
      container.classList.add('has-glider');
      const snap = instant || prefersReducedMotion() || !glider.classList.contains('is-positioned');
      glider.classList.toggle('is-instant', snap);
      glider.style.width = `${active.offsetWidth}px`;
      glider.style.height = `${active.offsetHeight}px`;
      glider.style.transform = `translate3d(${active.offsetLeft}px, ${active.offsetTop}px, 0)`;
      if (snap) {
        void glider.offsetWidth;
        glider.classList.add('is-positioned');
        glider.classList.remove('is-instant');
      } else {
        glider.classList.add('is-positioned');
      }
    }

    const onReflow = () => measure(true);
    let ro = null;
    if (typeof ResizeObserver === 'function') {
      ro = new ResizeObserver(onReflow);
      ro.observe(container);
    } else {
      window.addEventListener('resize', onReflow);
    }
    document.fonts?.ready.then(onReflow);
    forcedColorsQuery.addEventListener('change', onReflow);
    measure(true);
    return {
      update(instant = false) { measure(instant); },
      destroy() {
        ro?.disconnect();
        glider.remove();
        container.classList.remove('has-glider');
      },
    };
  }

  // Single-active ambient product recording coordinator shared across Homepage and Workbench.
  const previewManager = (() => {
    const ratios = new Map();
    let observer = null;
    let activeFrame = null;

    function isEligible(frame) {
      const video = frame?.querySelector('[data-preview-video]');
      const src = video?.dataset.src;
      const tourFilmPlaying = [...document.querySelectorAll('video[data-tour-film]')].some(v => !v.paused && !v.ended);
      return Boolean(
        frame &&
        video &&
        src &&
        !document.hidden &&
        !prefersReducedMotion() &&
        !navigator.connection?.saveData &&
        !frame.closest('[hidden], .magnifying') &&
        !document.querySelector('#image-dialog[open]') &&
        !tourFilmPlaying &&
        !frame.hasAttribute('data-user-paused')
      );
    }

    function visibleRatio(frame) {
      const rect = frame.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return 0;
      const top = Math.max(0, rect.top);
      const bottom = Math.min(window.innerHeight, rect.bottom);
      const left = Math.max(0, rect.left);
      const right = Math.min(window.innerWidth, rect.right);
      const visibleH = Math.max(0, bottom - top);
      const visibleW = Math.max(0, right - left);
      if (!visibleH || !visibleW) return 0;
      return (visibleH * visibleW) / (rect.width * rect.height);
    }

    function stopFrame(frame, clearPlaying = true) {
      if (!frame) return;
      frame._previewRev = (frame._previewRev || 0) + 1;
      const video = frame.querySelector('[data-preview-video]');
      if (video && !video.paused) video.pause();
      if (clearPlaying) frame.removeAttribute('data-playing');
      if (activeFrame === frame) activeFrame = null;
    }

    async function startFrame(frame) {
      const video = frame.querySelector('[data-preview-video]');
      if (!video || !video.dataset.src) return;
      const ticket = (frame._previewRev = (frame._previewRev || 0) + 1);
      video.muted = true;
      if (video.getAttribute('src') !== video.dataset.src) {
        video.setAttribute('src', video.dataset.src);
      }
      try {
        await video.play();
        if (ticket !== frame._previewRev || !isEligible(frame)) {
          video.pause();
          return;
        }
        const reveal = () => {
          if (ticket === frame._previewRev && isEligible(frame) && !video.paused) {
            frame.setAttribute('data-playing', '');
            frame.dispatchEvent(new CustomEvent('previewstate', { bubbles: true, detail: { playing: true } }));
          }
        };
        if (typeof video.requestVideoFrameCallback === 'function') {
          video.requestVideoFrameCallback(reveal);
        } else {
          requestAnimationFrame(reveal);
        }
      } catch {
        if (ticket === frame._previewRev) frame.removeAttribute('data-playing');
      }
    }

    function sync() {
      const frames = [...document.querySelectorAll('[data-preview]')];
      let best = null;
      let bestRatio = 0;

      for (const frame of frames) {
        if (!isEligible(frame)) {
          stopFrame(frame, true);
          continue;
        }
        const ratio = visibleRatio(frame);
        ratios.set(frame, ratio);
        const threshold = frame === activeFrame ? 0.06 : 0.16;
        if (ratio >= threshold && ratio > bestRatio) {
          best = frame;
          bestRatio = ratio;
        }
      }

      if (activeFrame && activeFrame !== best) {
        stopFrame(activeFrame, true);
      }
      if (best && best !== activeFrame) {
        activeFrame = best;
        startFrame(best);
      }
    }

    function pauseAll() {
      for (const frame of document.querySelectorAll('[data-preview]')) {
        stopFrame(frame, true);
      }
    }

    function toggleUserPause(frame) {
      if (!frame) return false;
      const paused = frame.hasAttribute('data-user-paused');
      if (paused) {
        frame.removeAttribute('data-user-paused');
        sync();
        return false;
      }
      frame.setAttribute('data-user-paused', '');
      stopFrame(frame, true);
      frame.dispatchEvent(new CustomEvent('previewstate', { bubbles: true, detail: { playing: false } }));
      return true;
    }

    function observe() {
      const frames = [...document.querySelectorAll('[data-preview]')];
      if (!frames.length || typeof IntersectionObserver !== 'function') return;
      observer?.disconnect();
      observer = new IntersectionObserver(
        entries => {
          for (const entry of entries) {
            ratios.set(entry.target, entry.isIntersecting ? entry.intersectionRatio : 0);
          }
          sync();
        },
        { threshold: [0, 0.06, 0.16, 0.35, 0.6, 1] }
      );
      for (const frame of frames) observer.observe(frame);
      document.addEventListener('visibilitychange', sync);
      reducedMotionQuery.addEventListener('change', () => {
        if (prefersReducedMotion()) pauseAll();
        else sync();
      });
      sync();
    }

    return { observe, sync, pauseAll, toggleUserPause };
  })();

  window.lociMotion = {
    reduced: reducedMotionQuery,
    prefersReducedMotion,
    crossfadeFrame,
    attachGlider,
    previews: previewManager,
  };

  function initCardLight() {
    const finePointer = matchMedia('(hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference) and (forced-colors: none)');
    let raf = 0;
    let activeCard = null;
    let px = 0;
    let py = 0;

    function paint() {
      raf = 0;
      if (!activeCard) return;
      const rect = activeCard.getBoundingClientRect();
      activeCard.style.setProperty('--mx', `${(px - rect.left).toFixed(1)}px`);
      activeCard.style.setProperty('--my', `${(py - rect.top).toFixed(1)}px`);
    }

    document.addEventListener('pointermove', event => {
      if (!finePointer.matches || event.pointerType !== 'mouse') return;
      const card = event.target?.closest?.('[data-light]');
      if (!card) {
        activeCard = null;
        return;
      }
      activeCard = card;
      px = event.clientX;
      py = event.clientY;
      if (!raf) raf = requestAnimationFrame(paint);
    }, { passive: true });
  }

  function initHeaderScroll() {
    const header = document.getElementById('site-header');
    const root = document.documentElement;
    const nativeScrollTimeline = CSS?.supports?.('animation-timeline', 'scroll(root block)');
    const heroBacking = document.querySelector('[data-hero-backing]');
    if (!header && !heroBacking) return;
    let frame = 0;
    let scrolled = false;

    function sync() {
      frame = 0;
      const y = window.scrollY;
      if (header) {
        if (!scrolled && y > 12) {
          scrolled = true;
          header.classList.add('is-scrolled');
        } else if (scrolled && y < 6) {
          scrolled = false;
          header.classList.remove('is-scrolled');
        }
      }
      if (!nativeScrollTimeline && !prefersReducedMotion()) {
        const max = Math.max(1, root.scrollHeight - window.innerHeight);
        root.style.setProperty('--page-progress', String(Math.max(0, Math.min(1, y / max))));
      }
      if (heroBacking && !prefersReducedMotion()) {
        const d = Math.max(0, Math.min(1, y / 280));
        heroBacking.style.setProperty('--hero-depth', d.toFixed(3));
      }
    }
    function schedule() {
      if (!frame) frame = requestAnimationFrame(sync);
    }
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule, { passive: true });
    sync();
  }

  function initPageMotion() {
    document.documentElement.classList.add('js');
    const items = Array.from(document.querySelectorAll('[data-rise]'));
    if (!items.length) return;
    const navType = performance.getEntriesByType?.('navigation')?.[0]?.type;
    if (prefersReducedMotion() || location.hash || document.hidden || navType === 'back_forward') {
      return;
    }
    if (typeof IntersectionObserver !== 'function') return;

    const observer = new IntersectionObserver(
      entries => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          entry.target.classList.add('is-in');
          observer.unobserve(entry.target);
        }
      },
      { threshold: 0.08, rootMargin: '0px 0px -5% 0px' }
    );
    for (const el of items) observer.observe(el);
    reducedMotionQuery.addEventListener('change', () => {
      if (prefersReducedMotion()) observer.disconnect();
    });
  }

  function initMarginGrid() {
    const enabled = matchMedia('(hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference) and (forced-colors: none)');
    const grid = document.createElement('div');
    grid.className = 'page-grid';
    grid.setAttribute('aria-hidden', 'true');
    let frame, x, y;

    function move(event) {
      if (event.pointerType !== 'mouse') return;
      x = (event.clientX / innerWidth - 0.5) * 12;
      y = (event.clientY / innerHeight - 0.5) * 12;
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = null;
        grid.style.transform = `translate3d(${x}px, ${y}px, 0)`;
      });
    }

    function reset() {
      cancelAnimationFrame(frame);
      frame = null;
      grid.style.removeProperty('transform');
    }

    function sync() {
      if (enabled.matches) {
        document.body.prepend(grid);
        document.addEventListener('pointermove', move, { passive: true });
        document.documentElement.addEventListener('pointerleave', reset);
        window.addEventListener('blur', reset);
      } else {
        reset();
        grid.remove();
        document.removeEventListener('pointermove', move);
        document.documentElement.removeEventListener('pointerleave', reset);
        window.removeEventListener('blur', reset);
      }
    }
    enabled.addEventListener('change', sync);
    sync();
  }

  function initVolumeOrbit() {
    const orbit = document.querySelector('.volume-orbit');
    const video = orbit?.querySelector('video');
    if (!video || typeof IntersectionObserver !== 'function') return;

    let visible = false;
    let revision = 0;

    function allowed() {
      return visible && !document.hidden && !reducedMotionQuery.matches && !video.error;
    }

    function syncPlayback() {
      const ticket = ++revision;
      if (!allowed()) {
        video.pause();
        if (reducedMotionQuery.matches || video.error) {
          video.hidden = true;
        }
        return;
      }
      video.play().catch(() => {
        if (ticket === revision) video.hidden = true;
      });
    }

    video.addEventListener('playing', () => {
      if (allowed()) video.hidden = false;
      else {
        video.pause();
        video.hidden = true;
      }
    });
    video.addEventListener('error', syncPlayback);
    reducedMotionQuery.addEventListener('change', syncPlayback);
    document.addEventListener('visibilitychange', syncPlayback);
    new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      syncPlayback();
    }).observe(orbit);
  }

  /* 1. Light-Default Theme Toggle (Archival Paper <-> Obsidian Optics) */
  function initThemeToggle() {
    const toggle = document.getElementById('theme-toggle');
    if (!toggle) return;
    const root = document.documentElement;
    const themeColorMeta = document.querySelector('meta[name="theme-color"]');

    function sync() {
      const dark = root.dataset.theme === 'dark';
      toggle.setAttribute('aria-checked', String(dark));
      toggle.title = dark ? 'Switch to light theme' : 'Switch to dark theme';
      if (themeColorMeta) themeColorMeta.setAttribute('content', dark ? '#0c0e10' : '#f6f5f0');
    }
    sync();
    toggle.dataset.ready = '';
    toggle.addEventListener('click', () => {
      const next = toggle.getAttribute('aria-checked') === 'true' ? 'light' : 'dark';
      toggle.dataset.animated = '';
      root.dataset.theme = next;
      sync();
      try {
        localStorage.setItem(THEME_STORAGE_KEY, next);
      } catch {
        // Explicit theme still applies when storage is blocked.
      }
    });
    window.addEventListener('storage', event => {
      if (event.key !== THEME_STORAGE_KEY && event.key !== null) return;
      root.dataset.theme = event.newValue === 'dark' ? 'dark' : 'light';
      sync();
    });
  }

  /* 2. Mobile Menu Keyboard Escape */
  function initMobileMenu() {
    const menu = document.querySelector('.mobile-menu');
    if (!menu) return;
    const summary = menu.querySelector('summary');
    menu.addEventListener('keydown', event => {
      if (event.key === 'Escape' && menu.open) {
        event.preventDefault();
        menu.open = false;
        summary?.focus();
      }
    });
    menu.querySelectorAll('nav a').forEach(link => {
      link.addEventListener('click', () => {
        menu.open = false;
      });
    });
    document.addEventListener('click', event => {
      if (menu.open && !menu.contains(event.target)) menu.open = false;
    });
  }

  /* 3. Native-Pixel Lightbox Modal (#image-dialog) */
  function initLightbox() {
    const dialog = document.getElementById('image-dialog');
    if (!dialog) return;
    const titleEl = document.getElementById('dialog-title');
    const stage = document.getElementById('dialog-stage');
    const img = stage?.querySelector('img');
    const zoomBtn = dialog.querySelector('button.zoom-image');
    const originalLink = dialog.querySelector('a.original-image');
    const closeBtn = dialog.querySelector('button.close-image');
    if (!stage || !img || !zoomBtn || !closeBtn) return;

    let triggerEl = null;
    let loadTicket = 0;
    let closing = false;
    let closeTimer = 0;

    function setActual(actual) {
      zoomBtn.setAttribute('aria-pressed', String(actual));
      stage.classList.toggle('is-actual', actual);
      if (actual) {
        stage.setAttribute('tabindex', '0');
      } else {
        stage.removeAttribute('tabindex');
        stage.scrollLeft = 0;
        stage.scrollTop = 0;
      }
    }

    function finishClose() {
      clearTimeout(closeTimer);
      closeTimer = 0;
      closing = false;
      dialog.classList.remove('is-closing');
      if (dialog.open) dialog.close();
    }

    function requestClose() {
      if (!dialog.open || closing) return;
      if (prefersReducedMotion()) {
        finishClose();
        return;
      }
      closing = true;
      dialog.classList.add('is-closing');
      dialog.addEventListener('transitionend', event => {
        if (event.target === dialog) finishClose();
      }, { once: true });
      closeTimer = window.setTimeout(finishClose, 160);
    }

    function openImage(anchor) {
      clearTimeout(closeTimer);
      closing = false;
      dialog.classList.remove('is-closing');
      triggerEl = anchor;
      const ticket = ++loadTicket;
      const thumbImg = anchor.querySelector('img');
      const href = anchor.getAttribute('href') || thumbImg?.src || '';
      const thumbSrc = thumbImg?.currentSrc || thumbImg?.src || '';
      const title = anchor.dataset.title || thumbImg?.alt || 'Workbench view';
      const alt = thumbImg?.alt || title;
      if (titleEl) titleEl.textContent = title;
      img.alt = alt;
      if (originalLink) {
        originalLink.href = href;
        originalLink.target = '_blank';
        originalLink.rel = 'noreferrer';
      }
      const targetUrl = new URL(href, document.baseURI).href;
      if (thumbSrc && thumbSrc !== targetUrl) {
        img.src = thumbSrc;
        const pre = new Image();
        pre.src = targetUrl;
        pre.decode().then(() => {
          if (ticket === loadTicket && dialog.open) img.src = href;
        }).catch(() => {
          if (ticket === loadTicket && dialog.open) img.src = href;
        });
      } else {
        img.src = href;
      }
      setActual(false);
      if (typeof dialog.showModal === 'function') dialog.showModal();
      else dialog.setAttribute('open', '');
      closeBtn.focus();
    }

    document.addEventListener('click', event => {
      const opener = event.target.closest('a.open-image');
      if (!opener || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      openImage(opener);
    });

    zoomBtn.addEventListener('click', () => {
      const next = zoomBtn.getAttribute('aria-pressed') !== 'true';
      setActual(next);
    });

    closeBtn.addEventListener('click', requestClose);
    dialog.addEventListener('cancel', event => {
      if (!prefersReducedMotion()) {
        event.preventDefault();
        requestClose();
      }
    });
    dialog.addEventListener('click', event => {
      if (event.target === dialog) requestClose();
    });
    dialog.addEventListener('close', () => {
      clearTimeout(closeTimer);
      closing = false;
      dialog.classList.remove('is-closing');
      setActual(false);
      triggerEl?.focus?.();
    });
    stage.addEventListener('keydown', event => {
      if (!stage.classList.contains('is-actual')) return;
      if (event.key === 'Home') {
        event.preventDefault();
        stage.scrollTo({ top: 0, left: 0, behavior: 'instant' });
      }
    });
  }

  /* 4. Trace Workbench (BBBC034v1 38-Cell Plot <-> Contour Sync) */
  function initTraceWorkbench() {
    const root = document.getElementById('trace-workbench');
    const overlay = document.getElementById('trace-overlay');
    const scatter = document.getElementById('trace-scatter');
    if (!root || !overlay || !scatter) return;

    const countEl = document.getElementById('trace-count');
    const cellIdEl = document.getElementById('receipt-cell-id');
    const areaEl = document.getElementById('receipt-area');
    const nearestEl = document.getElementById('receipt-nearest');
    const centroidEl = document.getElementById('receipt-centroid');
    const filterBtns = Array.from(root.querySelectorAll('.filter-chip'));
    const SVG_NS = 'http://www.w3.org/2000/svg';

    let cells = [];
    let byId;
    const distance = document.createElementNS(SVG_NS, 'line');
    distance.setAttribute('class', 'trace-distance');
    distance.setAttribute('aria-hidden', 'true');
    const centers = [0, 1].map(() => {
      const point = document.createElementNS(SVG_NS, 'circle');
      point.setAttribute('class', 'trace-centroid');
      point.setAttribute('aria-hidden', 'true');
      point.setAttribute('r', '5');
      return point;
    });
    let selectedId = 18;
    let activeFilter = 'all';
    let loaded = false;

    const inGate = cell => cell.areaUm2 >= 120 && cell.areaUm2 <= 350 && cell.nearestUm >= 10 && cell.nearestUm <= 40;
    const inFilter = cell => activeFilter === 'all' || inGate(cell);

    function updateReceipt(cell) {
      if (!cell) return;
      if (cellIdEl) cellIdEl.textContent = `Cell #${cell.id}`;
      if (areaEl) areaEl.textContent = `${cell.areaUm2.toFixed(2)} µm² (${cell.pixels.toLocaleString('en-US')} px)`;
      if (nearestEl) nearestEl.textContent = `${cell.nearestUm.toFixed(2)} µm (Cell #${cell.nearestId})`;
      if (centroidEl) centroidEl.textContent = `X ${cell.cx.toFixed(1)}, Y ${cell.cy.toFixed(1)} px`;
    }

    function syncVisualState() {
      const available = cells.filter(inFilter);
      if (!inFilter(byId.get(selectedId))) selectedId = available[0].id;
      const selected = byId.get(selectedId);
      const neighbor = byId.get(selected.nearestId);

      root.querySelectorAll('[data-cell-id]').forEach(mark => {
        const cell = byId.get(Number(mark.dataset.cellId));
        const active = cell === selected;
        const enabled = inFilter(cell);
        mark.classList.toggle('is-selected', active);
        mark.classList.toggle('is-muted', !enabled);
        mark.setAttribute('aria-pressed', String(active));
        mark.setAttribute('aria-disabled', String(!enabled));
        mark.setAttribute('tabindex', active ? '0' : '-1');
        if (mark.classList.contains('plot-dot')) mark.setAttribute('r', active ? '6' : '4.2');
      });

      distance.setAttribute('x1', selected.cx);
      distance.setAttribute('y1', selected.cy);
      distance.setAttribute('x2', neighbor.cx);
      distance.setAttribute('y2', neighbor.cy);
      [selected, neighbor].forEach((cell, index) => {
        centers[index].setAttribute('cx', cell.cx);
        centers[index].setAttribute('cy', cell.cy);
      });
      if (countEl) {
        countEl.textContent =
          activeFilter === 'all' ? `${cells.length} predictions` : `${available.length} of ${cells.length} in gate`;
      }
      updateReceipt(selected);
    }

    function bindMark(mark, cell, view) {
      mark.dataset.cellId = String(cell.id);
      mark.setAttribute('role', 'button');
      mark.setAttribute(
        'aria-label',
        `Cell ${cell.id}, ${cell.areaUm2.toFixed(2)} µm², ${cell.nearestUm.toFixed(2)} µm to cell ${cell.nearestId}`
      );
      const linkedView = view === overlay ? scatter : overlay;
      const highlightPeer = active => {
        linkedView.querySelector(`[data-cell-id="${cell.id}"]`)?.classList.toggle('is-linked', active);
      };
      mark.addEventListener('pointerenter', () => highlightPeer(true));
      mark.addEventListener('pointerleave', () => highlightPeer(false));
      mark.addEventListener('click', () => {
        if (!inFilter(cell)) return;
        selectedId = cell.id;
        syncVisualState();
      });
      mark.addEventListener('keydown', event => {
        const available = cells.filter(inFilter);
        const index = available.indexOf(cell);
        let next;
        switch (event.key) {
          case 'ArrowRight':
          case 'ArrowDown':
            next = (index + 1) % available.length;
            break;
          case 'ArrowLeft':
          case 'ArrowUp':
            next = (index - 1 + available.length) % available.length;
            break;
          case 'Home':
            next = 0;
            break;
          case 'End':
            next = available.length - 1;
            break;
          case 'Enter':
          case ' ':
            next = index;
            break;
          default:
            return;
        }
        event.preventDefault();
        if (index < 0) return;
        selectedId = available[next].id;
        syncVisualState();
        view.querySelector('[aria-pressed="true"]')?.focus({ preventScroll: true });
      });
    }

    function render(data) {
      cells = data.cells;
      byId = new Map(cells.map(cell => [cell.id, cell]));
      const maxX = 360;
      const minY = 6;
      const maxY = 17;
      const validCell = cell => {
        const neighbor = byId.get(cell.nearestId);
        return (
          Number.isSafeInteger(cell.id) &&
          cell.id > 0 &&
          neighbor &&
          neighbor !== cell &&
          Number.isSafeInteger(cell.pixels) &&
          cell.pixels > 0 &&
          typeof cell.path === 'string' &&
          cell.path &&
          Number.isFinite(cell.cx) &&
          cell.cx >= 0 &&
          cell.cx < data.width &&
          Number.isFinite(cell.cy) &&
          cell.cy >= 0 &&
          cell.cy < data.height &&
          Number.isFinite(cell.areaUm2) &&
          cell.areaUm2 > 0 &&
          cell.areaUm2 <= maxX &&
          Number.isFinite(cell.nearestUm) &&
          cell.nearestUm >= minY &&
          cell.nearestUm <= maxY
        );
      };
      if (
        data.dataset !== 'BBBC034v1' ||
        data.zIndex !== 40 ||
        data.width !== 924 ||
        data.height !== 624 ||
        cells.length !== 38 ||
        byId.size !== cells.length ||
        !byId.has(selectedId) ||
        !cells.every(validCell) ||
        !cells.some(inGate)
      ) {
        throw new Error('Incomplete or mismatched colony example');
      }

      const outlines = document.createElementNS(SVG_NS, 'g');
      outlines.setAttribute('transform', 'translate(0.5 0.5)');
      for (const cell of cells) {
        const p = document.createElementNS(SVG_NS, 'path');
        p.setAttribute('d', cell.path);
        p.setAttribute('class', 'cell-poly');
        bindMark(p, cell, overlay);
        outlines.appendChild(p);
      }
      outlines.append(distance, ...centers);

      const W = 420;
      const H = 215;
      const pad = { l: 42, r: 16, t: 14, b: 34 };
      const pw = W - pad.l - pad.r;
      const ph = H - pad.t - pad.b;
      const mapX = v => pad.l + (v / maxX) * pw;
      const mapY = v => pad.t + ph - ((v - minY) / (maxY - minY)) * ph;

      const plotFrag = document.createDocumentFragment();
      const mk = (tag, attrs, text) => {
        const el = document.createElementNS(SVG_NS, tag);
        for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
        if (text !== undefined) el.textContent = text;
        return el;
      };

      for (const tick of [0, 120, 240, 360]) {
        const x = mapX(tick);
        plotFrag.appendChild(mk('line', { x1: x, y1: pad.t, x2: x, y2: pad.t + ph, class: 'plot-grid' }));
        plotFrag.appendChild(mk('text', { x, y: H - 14, 'text-anchor': 'middle', class: 'plot-label' }, String(tick)));
      }
      for (const tick of [8, 12, 16]) {
        const y = mapY(tick);
        plotFrag.appendChild(mk('line', { x1: pad.l, y1: y, x2: pad.l + pw, y2: y, class: 'plot-grid' }));
        plotFrag.appendChild(mk('text', { x: pad.l - 8, y: y + 3, 'text-anchor': 'end', class: 'plot-label' }, `${tick}`));
      }
      plotFrag.appendChild(mk('line', { x1: pad.l, y1: pad.t + ph, x2: pad.l + pw, y2: pad.t + ph, class: 'plot-axis' }));
      plotFrag.appendChild(mk('line', { x1: pad.l, y1: pad.t, x2: pad.l, y2: pad.t + ph, class: 'plot-axis' }));
      plotFrag.appendChild(mk('text', { x: pad.l + pw / 2, y: H - 1, 'text-anchor': 'middle', class: 'plot-label' }, 'Area (µm²)'));
      plotFrag.appendChild(
        mk('text', { x: 12, y: pad.t + ph / 2, 'text-anchor': 'middle', transform: `rotate(-90 12 ${pad.t + ph / 2})`, class: 'plot-label' }, 'Spacing (µm)')
      );

      for (const cell of cells) {
        const dot = mk('circle', {
          cx: mapX(cell.areaUm2).toFixed(1),
          cy: mapY(cell.nearestUm).toFixed(1),
          r: '4.2',
          class: 'plot-dot',
        });
        bindMark(dot, cell, scatter);
        plotFrag.appendChild(dot);
      }
      overlay.replaceChildren(outlines);
      scatter.replaceChildren(plotFrag);
      syncVisualState();
      root.dataset.traceState = 'ready';
      const filtersEl = root.querySelector('.trace-filters');
      if (filtersEl) filtersEl.hidden = false;
    }

    filterBtns.forEach(btn => {
      btn.addEventListener('click', () => {
        activeFilter = btn.dataset.filter || 'all';
        filterBtns.forEach(other => {
          const active = other === btn;
          other.classList.toggle('is-active', active);
          other.setAttribute('aria-pressed', String(active));
        });
        syncVisualState();
      });
    });

    function load() {
      if (loaded) return;
      loaded = true;
      const image = root.querySelector('.trace-image-well img');
      const records = fetch(new URL('media/measurement/colony-cells.json', document.baseURI).href).then(r =>
        r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))
      );
      Promise.all([records, image.decode()])
        .then(([data]) => {
          if (image.naturalWidth !== data.width || image.naturalHeight !== data.height) {
            throw new Error('Image and outline dimensions differ');
          }
          render(data);
        })
        .catch(() => {
          overlay.replaceChildren();
          scatter.replaceChildren();
          root.dataset.traceState = 'fallback';
        });
    }

    if (typeof IntersectionObserver === 'function') {
      const obs = new IntersectionObserver(
        entries => {
          if (entries.some(e => e.isIntersecting)) {
            obs.disconnect();
            load();
          }
        },
        { rootMargin: '280px 0px' }
      );
      obs.observe(root);
    } else {
      load();
    }
  }

  /* 5. Segmentation Comparison Wipe */
  function initModelWipe() {
    const stage = document.getElementById('wipe-stage');
    const range = document.getElementById('wipe-range');
    const beforeImg = document.getElementById('wipe-before');
    const afterImg = document.getElementById('wipe-after');
    const rightLabel = document.getElementById('wipe-label-right');
    const captionEl = document.getElementById('wipe-caption');
    const tabs = Array.from(document.querySelectorAll('.wipe-tab'));
    if (!stage || !range || !beforeImg || !afterImg) return;

    const MODELS = {
      dense: {
        before: 'media/cell-field/raw.webp',
        after: 'media/cell-field/labels.webp',
        label: 'Cellpose-SAM',
        caption: 'Cellpose-SAM predicted 710 objects in this 1,024 × 704 pixel field.',
        altBefore: 'Dense field of cultured mammalian cells before segmentation',
        altAfter: 'Same field with 710 Cellpose-SAM predictions shown in color',
      },
      cellpose: {
        before: 'media/models/cellpose-sam-v2/original.webp',
        after: 'media/models/cellpose-sam-v2/overlay.webp',
        label: 'Cellpose-SAM v2',
        caption: 'Cellpose-SAM v2 predicted 38 cell contours in this human iPSC colony.',
        altBefore: 'Original human iPSC fluorescence microscopy plane before segmentation overlay',
        altAfter: 'Human iPSC fluorescence microscopy plane with 38 Cellpose-SAM v2 cell contours',
      },
      puma: {
        before: 'media/models/puma-tissue-cpu/original.webp',
        after: 'media/models/puma-tissue-cpu/overlay.webp',
        label: 'PUMA nnU-Net',
        caption: 'PUMA nnU-Net fold 4 predicts epidermis in this primary melanoma H&E region (042). Mint outlines mark the predicted boundary.',
        altBefore: 'Original H&E primary melanoma histopathology tile (PUMA training region 042) before tissue segmentation',
        altAfter: 'Primary melanoma H&E histopathology tile (region 042) with PUMA nnU-Net mint epidermis outline and teal fill',
      },
      stardist: {
        before: 'media/models/stardist-2d-versatile-fluo/original.webp',
        after: 'media/models/stardist-2d-versatile-fluo/overlay.webp',
        label: 'StarDist 2D',
        caption: 'StarDist 2D predicted 48 nuclear polygons in this fluorescence field.',
        altBefore: 'Original fluorescence nuclei field before StarDist segmentation overlay',
        altAfter: 'Fluorescence nuclei field with 48 StarDist 2D predicted nuclear outlines',
      },
    };

    const setPos = val => {
      const pct = Math.max(0, Math.min(100, Number(val)));
      stage.style.setProperty('--wipe-pos', `${pct}%`);
    };

    range.addEventListener('input', () => setPos(range.value));

    let selection = 0;
    tabs.forEach(tab => {
      tab.addEventListener('click', async () => {
        const entry = MODELS[tab.dataset.wipeId];
        if (!entry) return;
        const request = ++selection;
        const pair = [entry.before, entry.after].map(src => {
          const image = new Image();
          image.src = src;
          return image;
        });
        try {
          await Promise.all(pair.map(img => img.decode()));
          if (request !== selection) return;
          if (pair[0].naturalWidth !== pair[1].naturalWidth || pair[0].naturalHeight !== pair[1].naturalHeight) {
            throw new Error('Unregistered comparison images');
          }
        } catch {
          if (request === selection && captionEl) {
            captionEl.textContent = 'This comparison could not be loaded. Select the example to try again.';
          }
          return;
        }
        stage.style.aspectRatio = `${pair[0].naturalWidth} / ${pair[0].naturalHeight}`;
        tabs.forEach(other => {
          const active = other === tab;
          other.setAttribute('aria-pressed', String(active));
        });
        beforeImg.src = entry.before;
        beforeImg.alt = entry.altBefore;
        afterImg.src = entry.after;
        afterImg.alt = entry.altAfter;
        if (rightLabel) rightLabel.textContent = entry.label;
        if (captionEl) captionEl.textContent = entry.caption;
      });
    });
  }

  /* 6. Optical Stack Explorer (examples.html) */
  function parseHexColor(hex) {
    if (typeof hex !== 'string') return [255, 255, 255];
    const clean = hex.trim().replace(/^#/, '');
    if (!/^[0-9a-fA-F]{6}$/.test(clean)) return [255, 255, 255];
    return [
      parseInt(clean.slice(0, 2), 16),
      parseInt(clean.slice(2, 4), 16),
      parseInt(clean.slice(4, 6), 16),
    ];
  }

  function formatUm(value) {
    if (typeof value !== 'number' || !Number.isFinite(value)) return '0.00';
    return `${value > 0 ? '+' : ''}${value.toFixed(2)}`;
  }

  function initSpecimenExplorer() {
    const sectionEl = document.getElementById('specimen');
    const canvas = document.getElementById('specimen-canvas');
    const fallbackImg = document.getElementById('specimen-fallback');
    const slider = document.getElementById('specimen-z');
    const displayedZEl = document.getElementById('specimen-displayed-z');
    const displayedUmEl = document.getElementById('specimen-displayed-um');
    const pendingEl = document.getElementById('specimen-pending');
    const captionEl = document.getElementById('specimen-caption');
    const zMinEl = document.getElementById('specimen-z-min');
    const zMaxEl = document.getElementById('specimen-z-max');
    const spacingEl = document.getElementById('specimen-spacing');
    const channelListEl = document.getElementById('specimen-channel-list');
    const resetBtn = document.getElementById('specimen-reset');
    const probeEl = document.getElementById('specimen-probe');
    const crosshairEl = document.getElementById('specimen-crosshair');
    const gainSlider = document.getElementById('specimen-gain');
    const gainValEl = document.getElementById('specimen-gain-val');
    const scaleBarEl = document.getElementById('specimen-scale-bar');
    const sweepBtn = document.getElementById('specimen-sweep-btn');

    if (!sectionEl || !canvas || !fallbackImg || !slider || !channelListEl) return;
    const displayCtx = canvas.getContext('2d');
    if (!displayCtx) return;
    const decodeCanvas = document.createElement('canvas');
    const decodeCtx = decodeCanvas.getContext('2d', { willReadFrequently: true });
    if (!decodeCtx) return;

    const manifestUrl = new URL('media/specimen.json', document.baseURI).href;
    const pixelCache = new Map();
    const inFlight = new Map();

    let activated = false;
    let manifest = null;
    let channels = [];
    let enabledIds = new Set(['membrane', 'tubulin', 'dna']);
    let requestToken = 0;
    let pendingSectionIndex = Number.parseInt(slider.value, 10) || 2;
    let displayedSectionIndex = -1;
    let displayedPixels = null;
    let outputImageData = null;
    let displayGain = 1.0;
    let lastProbeCoord = null;
    let usingHeroFallback = false;

    function setControlsDisabled(disabled) {
      slider.disabled = disabled;
      if (sweepBtn) sweepBtn.disabled = disabled;
      channelListEl.querySelectorAll('input[type="checkbox"]').forEach(input => {
        input.disabled = disabled;
      });
    }

    function applyHeroProjectionFallback() {
      if (usingHeroFallback || displayedSectionIndex >= 0) return;
      usingHeroFallback = true;
      fallbackImg.src = 'media/hero.webp';
      if (displayedZEl) displayedZEl.textContent = 'Z15–20';
      if (displayedUmEl) displayedUmEl.textContent = 'Projection';
      if (captionEl) captionEl.textContent = 'Displayed: Z15–20 maximum-intensity projection fallback, 1024 × 1024 px (66.56 × 66.56 µm).';
    }

    fallbackImg.addEventListener('error', () => {
      if (!usingHeroFallback) applyHeroProjectionFallback();
    });

    setControlsDisabled(true);
    sectionEl.dataset.specimenState = 'idle';

    async function decodeImageUrl(url, expectedWidth, expectedHeight) {
      if (pixelCache.has(url)) {
        const entry = pixelCache.get(url);
        pixelCache.delete(url);
        pixelCache.set(url, entry);
        return entry;
      }
      if (inFlight.has(url)) return inFlight.get(url);

      const promise = (async () => {
        let bmp = null;
        let img = null;
        try {
          if (typeof createImageBitmap === 'function') {
            const response = await fetch(url);
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            const blob = await response.blob();
            try {
              bmp = await createImageBitmap(blob, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
            } catch {
              bmp = await createImageBitmap(blob);
            }
          } else {
            img = new Image();
            img.decoding = 'async';
            img.src = url;
            await img.decode();
          }
          const drawable = bmp || img;
          if (drawable.width !== expectedWidth || drawable.height !== expectedHeight) {
            throw new Error('Section dimensions differ from specimen grid');
          }
          decodeCanvas.width = drawable.width;
          decodeCanvas.height = drawable.height;
          decodeCtx.clearRect(0, 0, drawable.width, drawable.height);
          decodeCtx.drawImage(drawable, 0, 0);
          const data = decodeCtx.getImageData(0, 0, drawable.width, drawable.height).data;
          const entry = { data, width: drawable.width, height: drawable.height };
          if (pixelCache.size >= MAX_DECODED_CACHE) pixelCache.delete(pixelCache.keys().next().value);
          pixelCache.set(url, entry);
          return entry;
        } finally {
          bmp?.close();
          inFlight.delete(url);
        }
      })();
      inFlight.set(url, promise);
      return promise;
    }

    function updateCaption() {
      if (!manifest || displayedSectionIndex < 0) return;
      const sec = manifest.sections[displayedSectionIndex];
      if (!sec) return;
      const zLabel = `Z${sec.zIndex}`;
      const umLabel = `${formatUm(sec.zUm)} µm`;
      if (displayedZEl) displayedZEl.textContent = zLabel;
      if (displayedUmEl) displayedUmEl.textContent = umLabel;
      if (captionEl) {
        captionEl.textContent = `Displayed: native ${zLabel} (${umLabel} relative to Z0), ${manifest.width} × ${manifest.height} px (66.56 × 66.56 µm), ${enabledIds.size} of ${channels.length} channels visible.`;
      }
      const names = channels.filter(c => enabledIds.has(c.id)).map(c => c.label);
      canvas.setAttribute('aria-label', `Human iPSC colony at native ${zLabel} (${umLabel}), showing ${names.length ? names.join(', ') : 'no channels visible'}`);
    }

    function paintDisplayed() {
      if (!displayedPixels) return;
      const { data: src, width, height } = displayedPixels;
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
        outputImageData = null;
      }
      if (!outputImageData) outputImageData = displayCtx.createImageData(width, height);
      const mix = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
      for (const ch of channels) {
        if (enabledIds.has(ch.id)) mix[ch.offset] = ch.rgb;
      }
      const [cR, cG, cB] = mix;
      const out = outputImageData.data;
      const g = displayGain;
      for (let i = 0; i < src.length; i += 4) {
        const r = src[i];
        const gr = src[i + 1];
        const b = src[i + 2];
        const scale = g / 255;
        out[i] = Math.min(255, Math.round((r * cR[0] + gr * cG[0] + b * cB[0]) * scale));
        out[i + 1] = Math.min(255, Math.round((r * cR[1] + gr * cG[1] + b * cB[1]) * scale));
        out[i + 2] = Math.min(255, Math.round((r * cR[2] + gr * cG[2] + b * cB[2]) * scale));
        out[i + 3] = 255;
      }
      displayCtx.putImageData(outputImageData, 0, 0);
      if (lastProbeCoord) updateProbe(lastProbeCoord.x, lastProbeCoord.y);
    }

    function updateProbe(x, y) {
      if (!displayedPixels || !manifest || !probeEl) return;
      const px = Math.max(0, Math.min(displayedPixels.width - 1, x));
      const py = Math.max(0, Math.min(displayedPixels.height - 1, y));
      const off = (py * displayedPixels.width + px) * 4;
      const r = displayedPixels.data[off];
      const g = displayedPixels.data[off + 1];
      const b = displayedPixels.data[off + 2];
      const ux = (px * manifest.spacingUm.x).toFixed(2);
      const uy = (py * manifest.spacingUm.y).toFixed(2);
      probeEl.textContent = `X ${px} px (${ux} µm), Y ${py} px (${uy} µm) | Display: Mem ${r}, Tub ${g}, DNA ${b}`;
    }

    async function loadSection(index) {
      if (!manifest) return;
      const sec = manifest.sections[index];
      if (!sec) return;
      const token = ++requestToken;
      pendingSectionIndex = index;
      slider.setAttribute('aria-valuetext', `Native Z${sec.zIndex}, ${formatUm(sec.zUm)} micrometres`);
      if (pendingEl && index !== displayedSectionIndex) {
        pendingEl.textContent = `Loading Z${sec.zIndex} (${formatUm(sec.zUm)} µm)...`;
      }
      try {
        const url = new URL(sec.src, manifestUrl).href;
        const pixels = await decodeImageUrl(url, manifest.width, manifest.height);
        if (token !== requestToken) return;
        displayedPixels = pixels;
        displayedSectionIndex = index;
        fallbackImg.hidden = true;
        canvas.hidden = false;
        paintDisplayed();
        updateCaption();
        if (pendingEl) pendingEl.textContent = '';
        sectionEl.dataset.specimenState = 'ready';
      } catch {
        if (token !== requestToken) return;
        if (displayedSectionIndex < 0) {
          sectionEl.dataset.specimenState = 'fallback';
          setControlsDisabled(true);
          if (pendingEl) pendingEl.textContent = 'Interactive section could not be decoded.';
        } else if (pendingEl) {
          const shown = manifest.sections[displayedSectionIndex];
          pendingEl.textContent = `Could not load Z${sec.zIndex}; still showing Z${shown.zIndex}.`;
        }
      }
    }

    async function boot() {
      if (activated) return;
      activated = true;
      try {
        const res = await fetch(manifestUrl);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        if (data.schemaVersion !== 1 || !Array.isArray(data.sections) || !data.sections.length) {
          throw new Error('Invalid specimen manifest');
        }
        manifest = data;
        channels = data.channels.map(ch => ({
          ...ch,
          offset: COMPONENT_OFFSET[ch.component] ?? 0,
          rgb: parseHexColor(ch.color),
        }));
        enabledIds = new Set(channels.map(c => c.id));
        slider.min = '0';
        slider.max = String(data.sections.length - 1);
        slider.value = String(data.initialSectionIndex);
        if (zMinEl) zMinEl.textContent = `Z${data.sections[0].zIndex}`;
        if (zMaxEl) zMaxEl.textContent = `Z${data.sections[data.sections.length - 1].zIndex}`;
        if (spacingEl) spacingEl.textContent = `${data.spacingUm.x} × ${data.spacingUm.y} × ${data.spacingUm.z} µm`;
        if (scaleBarEl && data.fieldSizeUm?.width > 0) {
          scaleBarEl.style.width = `${(1000 / data.fieldSizeUm.width).toFixed(4)}%`;
        }

        // Progressive Z-sweep across the 9 acquired optical sections (explicit Play only; initial stays Z16).
        let sweeping = false;
        let sweepTimer = 0;
        function stopSweep(announce = false) {
          if (!sweeping) return;
          sweeping = false;
          window.clearTimeout(sweepTimer);
          sweepTimer = 0;
          if (sweepBtn) {
            sweepBtn.setAttribute('aria-pressed', 'false');
            sweepBtn.textContent = displayedSectionIndex === data.sections.length - 1 ? 'Replay Z-sweep' : 'Play Z-sweep';
          }
          if (announce && pendingEl && displayedSectionIndex >= 0) {
            pendingEl.textContent = `Paused at Z${data.sections[displayedSectionIndex].zIndex}.`;
          }
        }

        async function stepSweep(nextIndex) {
          if (!sweeping || nextIndex >= data.sections.length) {
            const finished = sweeping && nextIndex >= data.sections.length;
            stopSweep(false);
            if (finished && pendingEl) pendingEl.textContent = `Reached Z${data.sections[data.sections.length - 1].zIndex}.`;
            return;
          }
          slider.value = String(nextIndex);
          await loadSection(nextIndex);
          if (!sweeping || displayedSectionIndex !== nextIndex) {
            stopSweep(false);
            return;
          }
          // Speculatively warm at most one upcoming section inside the existing 4-entry cache.
          if (nextIndex + 1 < data.sections.length) {
            const aheadUrl = new URL(data.sections[nextIndex + 1].src, manifestUrl).href;
            decodeImageUrl(aheadUrl, manifest.width, manifest.height).catch(() => {});
          }
          sweepTimer = window.setTimeout(() => stepSweep(nextIndex + 1), 620);
        }

        sweepBtn?.addEventListener('click', () => {
          if (sweeping) {
            stopSweep(true);
            return;
          }
          if (prefersReducedMotion()) {
            const next = (displayedSectionIndex + 1) % data.sections.length;
            slider.value = String(next);
            loadSection(next);
            return;
          }
          sweeping = true;
          sweepBtn.setAttribute('aria-pressed', 'true');
          sweepBtn.textContent = 'Pause Z-sweep';
          const startAt = displayedSectionIndex === data.sections.length - 1 || displayedSectionIndex === data.initialSectionIndex
            ? 0
            : displayedSectionIndex + 1;
          stepSweep(startAt);
        });

        document.addEventListener('visibilitychange', () => { if (document.hidden) stopSweep(false); });
        reducedMotionQuery.addEventListener('change', () => { if (prefersReducedMotion()) stopSweep(false); });

        channelListEl.querySelectorAll('input[type="checkbox"]').forEach(input => {
          input.addEventListener('change', () => {
            stopSweep(false);
            const id = input.dataset.channelId;
            if (!id) return;
            if (input.checked) enabledIds.add(id);
            else enabledIds.delete(id);
            if (resetBtn) resetBtn.hidden = enabledIds.size === channels.length;
            paintDisplayed();
            updateCaption();
          });
        });

        resetBtn?.addEventListener('click', () => {
          stopSweep(false);
          enabledIds = new Set(channels.map(c => c.id));
          channelListEl.querySelectorAll('input[type="checkbox"]').forEach(input => {
            input.checked = true;
          });
          resetBtn.hidden = true;
          paintDisplayed();
          updateCaption();
        });

        slider.addEventListener('input', () => {
          stopSweep(false);
          loadSection(Number.parseInt(slider.value, 10));
        });

        gainSlider?.addEventListener('input', () => {
          stopSweep(false);
          displayGain = Number.parseFloat(gainSlider.value) || 1.0;
          if (gainValEl) gainValEl.textContent = `${displayGain.toFixed(1)}×`;
          paintDisplayed();
        });

        canvas.addEventListener('pointermove', event => {
          const rect = canvas.getBoundingClientRect();
          const x = Math.floor(((event.clientX - rect.left) / rect.width) * canvas.width);
          const y = Math.floor(((event.clientY - rect.top) / rect.height) * canvas.height);
          lastProbeCoord = { x, y };
          if (crosshairEl) {
            crosshairEl.hidden = false;
            crosshairEl.style.left = `${((x + 0.5) / canvas.width) * 100}%`;
            crosshairEl.style.top = `${((y + 0.5) / canvas.height) * 100}%`;
          }
          updateProbe(x, y);
        });
        canvas.addEventListener('pointerleave', () => {
          lastProbeCoord = null;
          if (crosshairEl) crosshairEl.hidden = true;
        });

        document.addEventListener('keydown', event => {
          if (event.metaKey || event.ctrlKey || event.altKey) return;
          const tag = event.target?.tagName;
          if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
          if (event.key === '1' || event.key === '2' || event.key === '3') {
            const idx = Number(event.key) - 1;
            const boxes = channelListEl.querySelectorAll('input[type="checkbox"]');
            const box = boxes[idx];
            if (box && !box.disabled) {
              box.checked = !box.checked;
              box.dispatchEvent(new Event('change'));
            }
          } else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
            const cur = Number.parseInt(slider.value, 10);
            const delta = event.key === 'ArrowRight' ? 1 : -1;
            const next = Math.max(0, Math.min(data.sections.length - 1, cur + delta));
            if (next !== cur) {
              slider.value = String(next);
              loadSection(next);
            }
          }
        });

        setControlsDisabled(false);
        await loadSection(data.initialSectionIndex);
      } catch {
        sectionEl.dataset.specimenState = 'fallback';
        setControlsDisabled(true);
      }
    }

    if (typeof IntersectionObserver === 'function') {
      const obs = new IntersectionObserver(
        entries => {
          if (entries.some(e => e.isIntersecting)) {
            obs.disconnect();
            boot();
          }
        },
        { rootMargin: '250px 0px' }
      );
      obs.observe(sectionEl);
    } else {
      boot();
    }
  }

  /* 7. Click-to-Play Tour Films */
  function initFilms() {
    const films = Array.from(document.querySelectorAll('video[data-tour-film]'));
    for (const film of films) {
      const toggle = film.closest('.clip')?.querySelector('.film-toggle');
      if (!toggle) continue;
      const title = film.getAttribute('aria-label') || 'film';
      function syncToggle() {
        const label = film.ended ? 'Replay' : film.paused ? 'Play' : 'Pause';
        toggle.textContent = label;
        toggle.setAttribute('aria-label', `${label} film: ${title}`);
      }
      toggle.hidden = false;
      toggle.addEventListener('click', () => {
        if (film.paused || film.ended) film.play().catch(syncToggle);
        else film.pause();
      });
      for (const evt of ['play', 'pause', 'ended', 'error']) film.addEventListener(evt, syncToggle);
      film.addEventListener('play', () => {
        for (const other of films) if (film !== other && !other.paused) other.pause();
      });
    }
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) films.forEach(film => film.pause());
    });
  }

  /* 8. Version-Aware BibTeX Citation + Copy Buttons */
  function initCitation() {
    const select = document.getElementById('cite-version');
    const pre = document.getElementById('cite-bibtex');
    const copyBtn = document.getElementById('cite-copy-btn');
    if (!select || !pre || !copyBtn) return;

    const RECORDS = {
      'store-124': `@software{loci_imaging_store_124,
  title   = {Loci Imaging: Local-first Biomedical Imaging Workbench},
  version = {1.0.124.0 (Microsoft Store, Windows x64)},
  year    = {2026},
  url     = {https://sidd-bme.github.io/loci-app/},
  license = {Apache-2.0}
}`,
      'win-116': `@software{loci_workbench_beta5,
  title   = {Loci: Local-first Biomedical Imaging Workbench},
  version = {0.2.0-beta.5 (build 116, Windows x64)},
  year    = {2026},
  url     = {https://sidd-bme.github.io/loci-app/},
  license = {Apache-2.0}
}`,
      'mac-96': `@software{loci_workbench_beta3,
  title   = {Loci: Local-first Biomedical Imaging Workbench},
  version = {0.2.0-beta.3 (build 96, macOS Apple silicon)},
  year    = {2026},
  url     = {https://sidd-bme.github.io/loci-app/},
  license = {Apache-2.0}
}`,
    };

    function sync() {
      const text = RECORDS[select.value] || RECORDS['mac-96'];
      pre.textContent = text;
      copyBtn.dataset.copy = text;
    }
    select.addEventListener('change', sync);
    sync();
  }

  function initCopyButtons() {
    document.querySelectorAll('.copy-btn[data-copy]').forEach(btn => {
      const originalLabel = btn.textContent;
      let timer;
      btn.addEventListener('click', () => {
        const text = btn.dataset.copy || '';
        const flash = msg => {
          btn.textContent = msg;
          clearTimeout(timer);
          timer = setTimeout(() => {
            btn.textContent = originalLabel;
          }, 1800);
        };
        if (navigator.clipboard?.writeText) {
          navigator.clipboard
            .writeText(text)
            .then(() => flash('Copied'))
            .catch(() => flash('Select text'));
        } else {
          flash('Select text');
        }
      });
    });
  }

  /* 9. Custom Accessible Select Enhancement (shared with library.js) */
  function enhanceSelect(select, config = {}) {
    if (!select || select.dataset.ddEnhanced === 'true') {
      select?._lociRefreshDropdown?.();
      return;
    }
    select.dataset.ddEnhanced = 'true';
    const wrapper = document.createElement('div');
    wrapper.className = 'loci-dd' + (config.block ? ' is-block' : '');
    wrapper.dataset.open = 'false';
    select.parentNode.insertBefore(wrapper, select);
    wrapper.appendChild(select);
    select.classList.add('loci-dd-native');
    select.tabIndex = -1;
    select.setAttribute('aria-hidden', 'true');

    const menuId = (select.id || 'loci-select') + '-menu';
    const label = select.id ? document.querySelector(`label[for="${select.id}"]`) : null;
    if (label && !label.id) label.id = select.id + '-label';

    const trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.className = 'loci-dd-trigger';
    trigger.setAttribute('role', 'combobox');
    trigger.setAttribute('aria-haspopup', 'listbox');
    trigger.setAttribute('aria-expanded', 'false');
    trigger.setAttribute('aria-controls', menuId);
    if (label?.id) trigger.setAttribute('aria-labelledby', label.id);

    const valueWrap = document.createElement('span');
    valueWrap.className = 'loci-dd-value';
    const chevron = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    chevron.setAttribute('viewBox', '0 0 16 16');
    chevron.setAttribute('aria-hidden', 'true');
    chevron.classList.add('loci-dd-chevron');
    chevron.innerHTML = '<path fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" d="M4 6.25 8 10.25l4-4"/>';
    trigger.append(valueWrap, chevron);

    const menu = document.createElement('div');
    menu.id = menuId;
    menu.className = 'loci-dd-menu';
    menu.setAttribute('role', 'listbox');
    if (label?.id) menu.setAttribute('aria-labelledby', label.id);
    wrapper.append(trigger, menu);

    let options = [];
    let activeIndex = -1;

    function syncTrigger() {
      const selected = select.options[select.selectedIndex] || select.options[0];
      valueWrap.textContent = selected ? selected.textContent : '';
      options.forEach(item => item.setAttribute('aria-selected', String(item.dataset.value === select.value)));
    }

    function buildMenu() {
      menu.replaceChildren();
      options = Array.from(select.options).map((opt, idx) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'loci-dd-option';
        btn.setAttribute('role', 'option');
        btn.id = `${menuId}-opt-${idx}`;
        btn.dataset.value = opt.value;
        btn.tabIndex = -1;
        const txt = document.createElement('span');
        txt.textContent = opt.textContent;
        const check = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        check.setAttribute('viewBox', '0 0 16 16');
        check.setAttribute('aria-hidden', 'true');
        check.classList.add('loci-dd-check');
        check.innerHTML = '<path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M3.5 8.5 6.5 11.5 12.5 5"/>';
        btn.append(txt, check);
        btn.addEventListener('click', e => {
          e.stopPropagation();
          choose(opt.value);
        });
        btn.addEventListener('pointerenter', () => setActive(idx));
        menu.appendChild(btn);
        return btn;
      });
      syncTrigger();
    }

    function setActive(index) {
      activeIndex = index;
      options.forEach((btn, idx) => btn.classList.toggle('is-active', idx === index));
      if (index >= 0 && options[index]) {
        trigger.setAttribute('aria-activedescendant', options[index].id);
        options[index].scrollIntoView({ block: 'nearest' });
      } else {
        trigger.removeAttribute('aria-activedescendant');
      }
    }

    function open() {
      document.querySelectorAll('.loci-dd[data-open="true"]').forEach(el => {
        if (el !== wrapper) el._lociClose?.();
      });
      wrapper.dataset.open = 'true';
      trigger.setAttribute('aria-expanded', 'true');
      setActive(Math.max(0, options.findIndex(b => b.dataset.value === select.value)));
    }

    function close(restoreFocus = false) {
      if (wrapper.dataset.open !== 'true') return;
      wrapper.dataset.open = 'false';
      trigger.setAttribute('aria-expanded', 'false');
      setActive(-1);
      if (restoreFocus) trigger.focus();
    }

    function choose(value) {
      const changed = select.value !== value;
      select.value = value;
      syncTrigger();
      close(true);
      if (changed) select.dispatchEvent(new Event('change', { bubbles: true }));
    }

    wrapper._lociClose = () => close(false);
    select._lociRefreshDropdown = () => buildMenu();
    select._lociSyncDropdown = () => syncTrigger();

    trigger.addEventListener('click', e => {
      e.stopPropagation();
      if (wrapper.dataset.open === 'true') close();
      else open();
    });
    trigger.addEventListener('keydown', event => {
      const isOpen = wrapper.dataset.open === 'true';
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        if (!isOpen) open();
        else setActive((activeIndex + 1) % options.length);
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        if (!isOpen) open();
        else setActive((activeIndex - 1 + options.length) % options.length);
      } else if ((event.key === 'Enter' || event.key === ' ') && isOpen) {
        event.preventDefault();
        if (activeIndex >= 0 && options[activeIndex]) choose(options[activeIndex].dataset.value);
        else close(true);
      } else if (event.key === 'Escape' && isOpen) {
        event.preventDefault();
        close(true);
      }
    });
    select.addEventListener('change', syncTrigger);
    document.addEventListener('click', e => {
      if (!wrapper.contains(e.target)) close(false);
    });
    buildMenu();
  }
  window.lociEnhanceSelect = enhanceSelect;

  document.addEventListener('DOMContentLoaded', () => {
    initHeaderScroll();
    initPageMotion();
    initCardLight();
    initThemeToggle();
    initMarginGrid();
    initMobileMenu();
    initLightbox();
    initTraceWorkbench();
    initModelWipe();
    initSpecimenExplorer();
    initFilms();
    initVolumeOrbit();
    initCitation();
    initCopyButtons();
    previewManager.observe();
  });
})();
