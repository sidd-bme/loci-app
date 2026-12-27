/* Homepage enhancements. The shared showcase still owns the data, lightbox and release controls. */
(() => {
  'use strict';

  const reduced = matchMedia('(prefers-reduced-motion: reduce)');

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
    window.setTimeout(settle, 900);
  }

  // Links and whole sections work without JS. Only then turn each group into tabs.
  function views(group) {
    const list = group.querySelector('[data-choices]');
    const tabs = [...list.querySelectorAll('a')];
    const panels = tabs.map(tab => document.getElementById(tab.hash.slice(1)));
    const picker = group.querySelector('.tour-picker');
    const select = picker?.querySelector('select');
    let current = -1;

    function syncOrientation() {
      if (tabs.length < 2) return;
      const vertical = tabs[1].offsetTop !== tabs[0].offsetTop;
      list.setAttribute('aria-orientation', vertical ? 'vertical' : 'horizontal');
    }

    list.setAttribute('role', 'tablist');
    if (picker) {
      window.addEventListener('resize', syncOrientation);
      document.fonts?.ready.then(syncOrientation);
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

    function show(index, fromLink = false) {
      const target = (index + tabs.length) % tabs.length;
      if (target === current) return;
      const previous = current;
      current = target;
      tabs.forEach((tab, i) => {
        const active = i === current;
        tab.tabIndex = active ? 0 : -1;
        tab.setAttribute('aria-selected', String(active));
        panels[i].hidden = !active;
      });
      if (select) select.selectedIndex = target;
      syncOrientation();
      if (previous >= 0) {
        if (picker) {
          const name = panels[target].querySelector('h2').textContent;
          picker.querySelector('[role="status"]').textContent = `${name}, ${target + 1} of ${tabs.length}`;
        }
        group.dispatchEvent(new Event('viewchange'));
        if (!fromLink && !reduced.matches) {
          const caption = panels[target].querySelector('.tour-caption');
          caption?.animate?.([{ opacity: 0, transform: 'translateY(4px)' }, { opacity: 1, transform: 'none' }],
            { duration: 180, easing: 'ease-out' });
        }
        // Keep a copied address useful without adding a history entry per arrow press.
        if (!fromLink && location.protocol !== 'about:') {
          try { history.replaceState(history.state, '', tabs[target].hash); } catch { /* Local file preview. */ }
        }
      }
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
        if (list.getAttribute('aria-orientation') === 'vertical') Object.assign(actions, { ArrowDown: i + 1, ArrowUp: i - 1 });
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
    const toggle = tour.querySelector('.loupe-toggle');
    const expand = tour.querySelector('.tour-expand');
    const screen = () => tour.querySelector('.tour-view:not([hidden]) .tour-screen');
    const lens = document.createElement('span');
    lens.className = 'image-loupe';
    lens.setAttribute('aria-hidden', 'true');
    let x = 0.5, y = 0.5;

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
      const frame = screen();
      x = y = 0.5;
      lens.style.backgroundImage = `url("${frame.querySelector('img').src}")`;
      frame.append(lens);
      toggle.setAttribute('aria-pressed', 'true');
      tour.classList.add('magnifying');
      position();
    });
    expand.addEventListener('click', () => {
      stop();
      screen().click();
      const dialog = document.getElementById('image-dialog');
      if (dialog.open) {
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
    for (const button of root.querySelectorAll('[data-cell-step]')) {
      button.addEventListener('click', () => {
        const marks = [...root.querySelectorAll('.cell-poly[aria-disabled="false"]')];
        const i = marks.findIndex(mark => mark.getAttribute('aria-pressed') === 'true');
        if (i < 0) return;
        const next = (i + marks.length + Number(button.dataset.cellStep)) % marks.length;
        marks[next].dispatchEvent(new MouseEvent('click', { bubbles: true }));
      });
    }
    root.querySelector('.step-reset').addEventListener('click', () => {
      if (root.dataset.traceState !== 'ready') return;
      root.querySelector('[data-filter="all"]').click();
      root.querySelector('.cell-poly[data-cell-id="18"]').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
  }

  function sampleRail(rail) {
    const controls = document.querySelector('.strip-controls');
    const [previous, next] = controls.querySelectorAll('button');
    const items = [...rail.children];
    function sync() {
      controls.hidden = rail.scrollWidth <= rail.clientWidth + 1;
      previous.disabled = rail.scrollLeft < 1;
      next.disabled = rail.scrollLeft + rail.clientWidth >= rail.scrollWidth - 1;
    }
    for (const button of [previous, next]) {
      button.addEventListener('click', () => {
        const distance = items[1].offsetLeft - items[0].offsetLeft;
        rail.scrollBy({ left: distance * Number(button.dataset.scroll), behavior: reduced.matches ? 'instant' : 'smooth' });
      });
    }
    rail.addEventListener('scroll', sync, { passive: true });
    window.addEventListener('resize', sync);
    sync();
  }

  // An illustration is optional. Never request an absent asset or substitute it for the workbench capture.
  function atlas(figure) {
    const art = figure.querySelector('.atlas-art');
    if (!art.dataset.illustration) return;
    const toggle = figure.querySelector('.depth-toggle');
    const view = figure.querySelector('.atlas-view');
    const caption = figure.querySelector('.art-caption');
    const image = new Image();
    image.alt = art.dataset.alt;
    let showing = false;

    function display(next) {
      showing = next;
      art.classList.toggle('is-visible', next);
      view.inert = next;
      art.inert = !next;
      caption.hidden = !next;
      figure.querySelector('.atlas-caption').hidden = next;
      toggle.setAttribute('aria-pressed', String(next));
      toggle.textContent = next ? 'Return to Loci' : 'Reveal depth illustration';
    }

    toggle.addEventListener('click', async () => {
      if (toggle.hasAttribute('aria-busy')) return;
      if (!image.isConnected) {
        // Retain keyboard focus while the separate illustration loads.
        toggle.setAttribute('aria-busy', 'true');
        toggle.textContent = 'Loading illustration…';
        try {
          image.src = art.dataset.illustration;
          await image.decode();
          art.href = image.src;
          art.append(image);
          art.hidden = false;
          art.getBoundingClientRect();
        } catch {
          toggle.textContent = 'Retry depth illustration';
          return;
        } finally {
          toggle.removeAttribute('aria-busy');
        }
      }
      display(!showing);
    });
    figure.addEventListener('keydown', event => {
      if (event.key === 'Escape' && showing) {
        display(false);
        toggle.focus();
      }
    });
    toggle.hidden = false;
  }

  for (const group of document.querySelectorAll('[data-tabs]')) views(group);
  inspect(document.querySelector('.workbench-tour'));
  stepCells(document.getElementById('trace-workbench'));
  sampleRail(document.getElementById('sample-rail'));
  atlas(document.querySelector('.atlas-figure'));
  function openCredit() {
    if (location.hash === '#capture-credits') document.getElementById('capture-credits').open = true;
  }
  openCredit();
  window.addEventListener('hashchange', openCredit);
})();
