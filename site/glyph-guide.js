/* Homepage Margin-Rail Sentinel Companion
 * Follows scroll progress along Loci's outer-right optical registration ticks,
 * surfaces brief contextual notes per section, and expands practical details on hover/focus.
 */
(() => {
  'use strict';

  if (!document.body.classList.contains('home')) return;

  const reduced = window.lociMotion?.reduced || matchMedia('(prefers-reduced-motion: reduce)');
  const forced = matchMedia('(forced-colors: active)');
  const finePointer = matchMedia('(hover: hover) and (pointer: fine)');
  const narrowQuery = matchMedia('(max-width: 72.5rem)');

  const motionOff = () => reduced.matches || forced.matches;

  const ZONES = [
    {
      id: 'film',
      selector: '#film',
      index: '01',
      tag: 'TOUR',
      tone: 'dark',
      brief: () => {
        const active = document.querySelector('#film .tour-choices a[aria-selected="true"] span:last-child');
        const name = active?.textContent?.trim();
        return name || '6 workflows';
      },
      title: 'Interactive workbench tour',
      body: () => {
        const zVal = document.querySelector('#wing-focus')?.value;
        const active = document.querySelector('#film .tour-choices a[aria-selected="true"]')?.getAttribute('href');
        if (active === '#imaging' && zVal) {
          return `Currently at optical section Z${String(zVal).padStart(2, '0')} of 62. Use ← / → arrows or the scale below the frame to step through all six workflows.`;
        }
        return 'Use ← / → keys or click any tab above the frame to inspect stacks, linked plots, 3D volumes, spatial spots, models, and plate curves.';
      },
      links: [
        { label: 'Skip tour', href: '#workspace', dir: 'down' },
        { label: 'Workbench', href: 'workbench.html', dir: 'out' },
      ],
    },
    {
      id: 'workspace',
      selector: '#workspace',
      index: '02',
      tag: 'WORKSPACE',
      tone: 'light',
      brief: () => {
        const skin = document.querySelector('#workspace [data-skin][aria-pressed="true"]')?.dataset.skin || 'Black';
        const detached = document.querySelector('#workspace .desk-separate')?.getAttribute('aria-pressed') === 'true';
        return detached ? `${skin} · detached` : `${skin} · 8 themes`;
      },
      title: 'Non-destructive display shell',
      body: () => 'Switching between Black and Paper or detaching the Display inspector never modifies underlying pixel intensities or saved measurements. Eight themes ship in desktop Loci.',
      links: [
        { label: 'All 8 themes', href: 'workbench.html', dir: 'out' },
      ],
    },
    {
      id: 'automation',
      selector: '#automation',
      index: '03',
      tag: 'MCP AGENT',
      tone: 'light',
      brief: () => {
        const step = document.querySelector('.replay .step-number')?.textContent?.trim();
        return step ? `MCP · ${step}` : 'MCP · 17 steps';
      },
      title: 'Human-approved local MCP',
      body: () => 'Recorded from build 176 over local STDIO MCP. Model inference pauses for one-time researcher approval before masks commit, and you can click any point on the plot below to trace its cell.',
      links: [
        { label: 'Full prompt', href: '#recorded-steps', dir: 'down' },
        { label: 'Channel mixer', href: '#cross-channel', dir: 'down' },
      ],
    },
    {
      id: 'nuclei',
      selector: '#nuclei',
      index: '04',
      tag: 'NUCLEI',
      tone: 'dark',
      brief: () => {
        const field = document.querySelector('#nuclei [data-field][aria-pressed="true"]')?.dataset.field || '01';
        const layer = document.querySelector('#nuclei [data-view][aria-pressed="true"]')?.textContent?.trim() || 'Focus';
        return `Field ${field} · ${layer}`;
      },
      title: 'Pixel-matched model probe',
      body: () => 'Focus the probe and press ← / → to step through U2OS Hoechst nuclei. Both thumbnails sample the exact same raw pixel coordinate under Focus and Compact models (in development).',
      links: [
        { label: 'Credits & metrics', href: 'media/credits.html#native-nuclei', dir: 'out' },
      ],
    },
    {
      id: 'workflows',
      selector: '#workflows',
      index: '05',
      tag: 'PROVENANCE',
      tone: 'light',
      brief: () => {
        const cell = document.getElementById('receipt-cell-id')?.textContent?.trim() || 'Cell #18';
        return `${cell} · 0.108 µm/px`;
      },
      title: 'Calibrated native-grid measurements',
      body: () => {
        const area = document.getElementById('receipt-area')?.textContent?.trim();
        const prefix = area ? `Selected: ${area}. ` : '';
        return `${prefix}Computed on the unaltered 924 × 624 Z40 grid (BBBC034v1). Press ← / → or Home / End to step through all 38 cells.`;
      },
      links: [
        { label: 'Raw JSON data', href: 'media/measurement/colony-cells.json', dir: 'out' },
      ],
    },
    {
      id: 'models-overview',
      selector: '#models-overview',
      index: '06',
      tag: 'MODEL ZOO',
      tone: 'light',
      brief: () => {
        const model = document.getElementById('wipe-label-right')?.textContent?.trim() || '45 models';
        return `${model} · local`;
      },
      title: 'Audited local model catalog',
      body: () => 'Drag the divider or press ← / → to compare raw input against predictions. Coverage: 15 profiles in Mac beta 3, 17 in Windows standalone beta 5 and Mac build 99, and 91 choices across 45 groups in Mac build 177, Store 1.0.177.0 and development. Weights download separately and runtimes vary.',
      links: [
        { label: 'Browse Model Zoo', href: 'models.html', dir: 'out' },
      ],
    },
    {
      id: 'study',
      selector: '#study',
      index: '07',
      tag: 'EXPORTS',
      tone: 'light',
      brief: () => 'PNG · CSV · OME',
      title: 'Synchronized export inspection',
      body: () => 'Hover across the wing-disc print to magnify matched channels simultaneously. Exports keep calibrated scale bars, measurements, and study provenance intact.',
      links: [
        { label: 'Export guide', href: 'guide.html#exports', dir: 'out' },
      ],
    },
    {
      id: 'compare',
      selector: '#compare',
      index: '08',
      tag: 'COMPARE',
      tone: 'light',
      brief: () => '5 tools compared',
      title: 'Architecture & interoperability',
      body: () => 'Compares isolated worker execution, verified weights, and MCP automation against Fiji, QuPath, napari, CellProfiler, and Imaris—including where each excels.',
      links: [
        { label: 'Full comparison', href: 'compare.html', dir: 'out' },
      ],
    },
    {
      id: 'download',
      selector: '#download',
      index: '09',
      tag: 'DOWNLOAD',
      tone: 'dark',
      brief: () => 'Apache-2.0 · Free',
      title: 'Verified local installers',
      body: () => 'Mac Preview 0.2.0-beta.6 (Apple silicon, unnotarized) and Windows Microsoft Store 1.0.177.0 (x64). Expand Cite Loci for release-specific BibTeX or Verify a download for SHA-256 checksums.',
      links: [
        { label: 'Cite Loci', href: '#citation', dir: 'down' },
        { label: 'Back to top', href: '#top', dir: 'up' },
      ],
    },
  ];

  // Build companion DOM
  const host = document.createElement('aside');
  host.id = 'loci-companion';
  host.className = 'loci-companion';
  host.setAttribute('aria-label', 'Page field guide');
  host.dataset.visible = 'false';
  host.dataset.expanded = 'false';
  host.dataset.whisper = 'false';
  host.dataset.tone = 'light';
  host.dataset.moving = 'false';

  host.innerHTML = `
    <div class="companion-panel" id="loci-companion-panel" role="region" aria-label="Section context">
      <div class="companion-head">
        <span class="companion-index mono tabular" id="companion-index">02 / 09</span>
        <span class="companion-tag mono" id="companion-tag">WORKSPACE</span>
      </div>
      <p class="companion-title" id="companion-title"></p>
      <p class="companion-body" id="companion-body"></p>
      <div class="companion-foot">
        <div class="companion-links" id="companion-links"></div>
        <div class="companion-step" aria-label="Jump between sections">
          <button type="button" class="companion-nav-btn" data-comp-step="-1" aria-label="Previous section" title="Previous section">↑</button>
          <button type="button" class="companion-nav-btn" data-comp-step="1" aria-label="Next section" title="Next section">↓</button>
        </div>
      </div>
    </div>
    <span class="companion-leader" aria-hidden="true"></span>
    <span class="companion-whisper mono" id="companion-whisper"></span>
    <button type="button" class="companion-trigger" id="companion-trigger" aria-expanded="false" aria-controls="loci-companion-panel" aria-label="Section field guide">
      <span class="companion-wake mono" aria-hidden="true"><span>..+</span><span>.+</span></span>
      <svg class="companion-svg" viewBox="0 0 100 100" width="38" height="38" aria-hidden="true">
        <use href="#loci-sentinel-plate"/>
        <use class="sentinel-brackets" href="#loci-sentinel-brackets"/>
        <use href="#loci-sentinel-contour"/>
        <use class="sentinel-dots" href="#loci-sentinel-dots"/>
        <g class="companion-eye-g">
          <use class="guide-eye" href="#loci-sentinel-eye"/>
        </g>
      </svg>
      <span class="companion-code mono tabular" id="companion-code" aria-hidden="true">02/09</span>
    </button>
  `;

  document.body.appendChild(host);

  const trigger = host.querySelector('#companion-trigger');
  const indexEl = host.querySelector('#companion-index');
  const tagEl = host.querySelector('#companion-tag');
  const titleEl = host.querySelector('#companion-title');
  const bodyEl = host.querySelector('#companion-body');
  const linksEl = host.querySelector('#companion-links');
  const whisperEl = host.querySelector('#companion-whisper');
  const codeEl = host.querySelector('#companion-code');
  const eyeGroup = host.querySelector('.companion-eye-g');
  const svgEl = host.querySelector('.companion-svg');
  const prevStepBtn = host.querySelector('[data-comp-step="-1"]');
  const nextStepBtn = host.querySelector('[data-comp-step="1"]');

  const hero = document.getElementById('top');
  const mixerRoot = document.querySelector('.mix');
  const mobileMenu = document.querySelector('.mobile-menu');

  const resolvedZones = ZONES
    .map(z => ({ ...z, el: document.querySelector(z.selector) }))
    .filter(z => z.el);

  let activeIdx = -1;
  let renderedLinksIdx = -1;
  let hoverInside = false;
  let suppressFocusOpen = false;
  let hoverTimer = 0;
  let whisperTimer = 0;
  let scrollIdleTimer = 0;
  let lastScrollY = window.scrollY;
  let scrollRaf = 0;
  let gazeRaf = 0;
  let pendingPointer = null;

  function renderZoneContent(idx, announceWhisper = false) {
    const z = resolvedZones[idx];
    if (!z) return;
    const total = String(resolvedZones.length).padStart(2, '0');
    const briefText = z.brief();
    const nextIndex = `${z.index} / ${total}`;
    const nextCode = `${z.index}/${total}`;
    const nextBody = z.body();
    if (indexEl.textContent !== nextIndex) indexEl.textContent = nextIndex;
    if (codeEl.textContent !== nextCode) codeEl.textContent = nextCode;
    if (tagEl.textContent !== z.tag) tagEl.textContent = z.tag;
    if (titleEl.textContent !== z.title) titleEl.textContent = z.title;
    if (bodyEl.textContent !== nextBody) bodyEl.textContent = nextBody;
    if (whisperEl.textContent !== briefText) whisperEl.textContent = briefText;
    const nextLabel = `Section field guide: ${z.title} — ${briefText}`;
    if (trigger.getAttribute('aria-label') !== nextLabel) trigger.setAttribute('aria-label', nextLabel);
    prevStepBtn.disabled = idx <= 0;
    nextStepBtn.disabled = idx >= resolvedZones.length - 1;

    if (renderedLinksIdx !== idx) {
      renderedLinksIdx = idx;
      linksEl.replaceChildren(...z.links.map(item => {
        const a = document.createElement('a');
        a.href = item.href;
        a.textContent = item.label;
        if (item.dir === 'out') a.dataset.arrow = '↗';
        else if (item.dir === 'up') a.dataset.arrow = '↑';
        else a.dataset.arrow = '↓';
        a.addEventListener('click', () => {
          setExpanded(false);
          if (item.href === '#citation') {
            const det = document.getElementById('citation');
            if (det) det.open = true;
          }
          if (item.href === '#recorded-steps') {
            const det = document.getElementById('recorded-steps');
            if (det) det.open = true;
          }
        });
        return a;
      }));
    }

    const darkRoot = document.documentElement.dataset.theme === 'dark';
    const nextTone = (darkRoot || z.tone === 'dark') ? 'dark' : 'light';
    if (host.dataset.tone !== nextTone) host.dataset.tone = nextTone;

    if (announceWhisper && !narrowQuery.matches && host.dataset.expanded !== 'true') {
      showWhisper();
    }
  }

  function showWhisper() {
    clearTimeout(whisperTimer);
    host.dataset.whisper = 'true';
    whisperTimer = window.setTimeout(() => {
      if (!hoverInside && host.dataset.expanded !== 'true') {
        host.dataset.whisper = 'false';
      }
    }, 3400);
  }

  function setExpanded(next) {
    host.dataset.expanded = String(next);
    trigger.setAttribute('aria-expanded', String(next));
    if (next) {
      clearTimeout(whisperTimer);
      host.dataset.whisper = 'false';
      renderZoneContent(activeIdx, false);
    }
  }

  function shouldHideCompanion() {
    if (document.querySelector('dialog[open]')) return true;
    if (mobileMenu?.open) return true;
    if (mixerRoot?.hasAttribute('data-directing')) return true;
    // Stay completely out of the opening cover so "Scroll to explore" stands alone.
    if (window.scrollY < 80) return true;
    if (hero?.hasAttribute('data-cropped') && window.scrollY < 120) return true;
    return false;
  }

  function findActiveZoneIndex() {
    const probeY = window.innerHeight * 0.42;
    let chosen = 0;
    for (let i = 0; i < resolvedZones.length; i++) {
      const r = resolvedZones[i].el.getBoundingClientRect();
      if (r.top <= probeY) chosen = i;
    }
    return chosen;
  }

  function updatePositionAndState() {
    scrollRaf = 0;
    const hidden = shouldHideCompanion();
    host.dataset.visible = String(!hidden);
    if (hidden) {
      if (host.dataset.expanded === 'true') setExpanded(false);
      return;
    }

    const nextIdx = findActiveZoneIndex();
    const changed = nextIdx !== activeIdx;
    activeIdx = nextIdx;
    renderZoneContent(activeIdx, changed);

    if (!narrowQuery.matches) {
      const docMax = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
      const progress = Math.max(0, Math.min(1, window.scrollY / docMax));
      const minTop = 168;
      const maxTop = Math.max(minTop, window.innerHeight - 154);
      const targetY = Math.round(minTop + progress * (maxTop - minTop));
      host.style.setProperty('--comp-y', `${targetY}px`);
    } else {
      host.style.removeProperty('--comp-y');
    }

    // Subtle velocity bank while scrolling
    const dy = window.scrollY - lastScrollY;
    lastScrollY = window.scrollY;
    if (Math.abs(dy) > 2 && !motionOff() && !narrowQuery.matches) {
      const bank = Math.max(-4.5, Math.min(4.5, dy * 0.08));
      svgEl.style.transform = `rotate(${bank.toFixed(2)}deg)`;
      host.dataset.moving = 'true';
      clearTimeout(scrollIdleTimer);
      scrollIdleTimer = window.setTimeout(() => {
        svgEl.style.transform = '';
        host.dataset.moving = 'false';
      }, 210);
    }
  }

  function scheduleUpdate() {
    if (!scrollRaf) scrollRaf = requestAnimationFrame(updatePositionAndState);
  }

  window.addEventListener('scroll', scheduleUpdate, { passive: true });
  window.addEventListener('resize', scheduleUpdate, { passive: true });

  // Refresh live telemetry when user interacts with tour, workspace, nuclei, trace, wipe, theme, or dialogs
  const mutObs = new MutationObserver(scheduleUpdate);
  mutObs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  if (hero) mutObs.observe(hero, { attributes: true, attributeFilter: ['data-cropped', 'data-cover'] });
  if (mixerRoot) mutObs.observe(mixerRoot, { attributes: true, attributeFilter: ['data-directing'] });
  document.querySelectorAll('dialog').forEach(d => {
    mutObs.observe(d, { attributes: true, attributeFilter: ['open'] });
  });
  document.addEventListener('click', () => {
    if (host.dataset.visible === 'true') requestAnimationFrame(() => renderZoneContent(activeIdx, false));
  }, true);
  document.addEventListener('input', () => {
    if (host.dataset.visible === 'true') renderZoneContent(activeIdx, false);
  }, true);

  // Subtle eye/aperture gaze toward pointer on desktop fine pointers
  window.addEventListener('pointermove', event => {
    if (!finePointer.matches || motionOff() || host.dataset.visible !== 'true') return;
    pendingPointer = { x: event.clientX, y: event.clientY };
    if (!gazeRaf) {
      gazeRaf = requestAnimationFrame(() => {
        gazeRaf = 0;
        if (!pendingPointer) return;
        const rect = trigger.getBoundingClientRect();
        const dx = pendingPointer.x - (rect.left + rect.width / 2);
        const dy = pendingPointer.y - (rect.top + rect.height / 2);
        const dist = Math.hypot(dx, dy) || 1;
        const cap = Math.min(1, dist / 240);
        const gx = (dx / dist) * 3.1 * cap;
        const gy = (dy / dist) * 2.8 * cap;
        eyeGroup.style.transform = `translate(${gx.toFixed(2)}px, ${gy.toFixed(2)}px)`;
      });
    }
  }, { passive: true });

  // Passive hover expand (desktop) + click toggle (touch & keyboard)
  host.addEventListener('pointerenter', () => {
    if (!finePointer.matches || narrowQuery.matches) return;
    hoverInside = true;
    clearTimeout(hoverTimer);
    hoverTimer = window.setTimeout(() => {
      if (hoverInside) setExpanded(true);
    }, 95);
  });
  host.addEventListener('pointerleave', () => {
    if (!finePointer.matches || narrowQuery.matches) return;
    hoverInside = false;
    clearTimeout(hoverTimer);
    hoverTimer = window.setTimeout(() => {
      if (!hoverInside && !host.contains(document.activeElement)) {
        setExpanded(false);
      }
    }, 180);
  });

  trigger.addEventListener('click', event => {
    event.stopPropagation();
    setExpanded(host.dataset.expanded !== 'true');
  });

  host.addEventListener('focusin', () => {
    if (!suppressFocusOpen && !narrowQuery.matches && host.dataset.visible === 'true' && trigger.matches(':focus-visible')) {
      setExpanded(true);
    }
  });
  host.addEventListener('focusout', event => {
    if (!host.contains(event.relatedTarget) && !hoverInside) {
      setExpanded(false);
    }
  });

  document.addEventListener('click', event => {
    if (host.dataset.expanded === 'true' && !host.contains(event.target)) {
      setExpanded(false);
    }
  });

  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && host.dataset.expanded === 'true') {
      event.preventDefault();
      suppressFocusOpen = true;
      setExpanded(false);
      trigger.focus({ preventScroll: true });
      suppressFocusOpen = false;
    }
  });

  host.querySelectorAll('[data-comp-step]').forEach(btn => {
    btn.addEventListener('click', () => {
      const delta = Number(btn.dataset.compStep);
      const next = resolvedZones[activeIdx + delta];
      if (!next) return;
      setExpanded(false);
      next.el.scrollIntoView({ behavior: motionOff() ? 'instant' : 'smooth', block: 'start' });
    });
  });

  // Initial sync
  updatePositionAndState();
})();
