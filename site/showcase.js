(() => {
  'use strict';

  const COMPONENT_OFFSET = { r: 0, g: 1, b: 2 };
  const MAX_DECODED_CACHE = 4;
  const THEME_STORAGE_KEY = 'loci-theme';

  function initThemeToggle() {
    const toggle = document.getElementById('theme-toggle');
    if (!toggle) return;
    const root = document.documentElement;
    const themeColorMeta = document.querySelector('meta[name="theme-color"]');

    function sync() {
      const dark = root.dataset.theme !== 'light';
      toggle.setAttribute('aria-checked', String(dark));
      toggle.title = dark ? 'Switch to light theme' : 'Switch to dark theme';
      if (themeColorMeta) themeColorMeta.setAttribute('content', dark ? '#0b0d0f' : '#f3f1ec');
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
        // The explicit choice still applies to this page when storage is unavailable.
      }
    });
    window.addEventListener('storage', event => {
      if (event.key !== THEME_STORAGE_KEY && event.key !== null) return;
      root.dataset.theme = event.newValue === 'light' ? 'light' : 'dark';
      sync();
    });
  }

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
    const sign = value > 0 ? '+' : '';
    return `${sign}${value.toFixed(2)}`;
  }

  function resolveRelativeUrl(relPath, baseUrl) {
    return new URL(relPath, baseUrl).href;
  }

  function isValidManifest(data) {
    if (!data || typeof data !== 'object') return false;
    if (data.schemaVersion !== 1) return false;
    if (!Number.isInteger(data.width) || data.width <= 0) return false;
    if (!Number.isInteger(data.height) || data.height <= 0) return false;
    if (!Array.isArray(data.sections) || data.sections.length === 0) return false;
    if (!Array.isArray(data.channels) || data.channels.length === 0) return false;
    return true;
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
    const zMidEl = document.getElementById('specimen-z-mid');
    const spacingEl = document.getElementById('specimen-spacing');
    const scaleBarEl = document.getElementById('specimen-scale-bar');
    const channelListEl = document.getElementById('specimen-channel-list');
    const resetBtn = document.getElementById('specimen-reset');
    const probeEl = document.getElementById('specimen-probe');
    const crosshairEl = document.getElementById('specimen-crosshair');
    const gainSlider = document.getElementById('specimen-gain');
    const gainValEl = document.getElementById('specimen-gain-val');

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
    let usingHeroFallback = false;
    let displayGain = 1.0;
    let lastProbeCoord = null;

    function setExplorerState(state) {
      sectionEl.dataset.specimenState = state;
    }

    function syncSliderFill() {
      const min = Number.parseFloat(slider.min) || 0;
      const max = Number.parseFloat(slider.max) || 8;
      const val = Number.parseFloat(slider.value) || 0;
      const pct = max > min ? ((val - min) / (max - min)) * 100 : 0;
      slider.style.setProperty('--slider-pct', `${Math.max(0, Math.min(100, pct)).toFixed(2)}%`);
    }

    function setControlsDisabled(disabled) {
      slider.disabled = disabled;
      channelListEl.querySelectorAll('input[type="checkbox"]').forEach((input) => {
        input.disabled = disabled;
      });
    }

    function applyHeroProjectionFallback() {
      if (usingHeroFallback || displayedSectionIndex >= 0) return;
      usingHeroFallback = true;
      fallbackImg.src = 'media/hero.webp';
      if (pendingEl && sectionEl.dataset.specimenState === 'fallback') {
        pendingEl.textContent = 'Interactive controls unavailable; showing Z15–20 projection fallback.';
      }
      fallbackImg.alt =
        'Maximum-intensity fluorescence projection across native sections Z15 to Z20 of a human iPSC colony';
      if (displayedZEl) displayedZEl.textContent = 'Z15–20';
      if (displayedUmEl) displayedUmEl.textContent = 'Projection';
      if (captionEl) {
        captionEl.textContent =
          'Displayed: Z15–20 maximum-intensity projection fallback, 1024 × 1024 px (66.56 × 66.56 µm).';
      }
    }

    fallbackImg.addEventListener('error', () => {
      if (!usingHeroFallback) {
        applyHeroProjectionFallback();
      }
    });

    // Keep controls accurately unavailable until the specimen manifest and initial section are ready.
    setControlsDisabled(true);
    setExplorerState('idle');
    syncSliderFill();
    if (pendingEl) {
      pendingEl.textContent = 'Interactive controls enable when the optical stack loads.';
    }

    function setFallbackState(message) {
      setExplorerState('fallback');
      canvas.hidden = true;
      fallbackImg.hidden = false;
      setControlsDisabled(true);
      if (pendingEl) {
        pendingEl.textContent = message;
      }
    }

    function getCache(url) {
      if (!pixelCache.has(url)) return null;
      const entry = pixelCache.get(url);
      pixelCache.delete(url);
      pixelCache.set(url, entry);
      return entry;
    }

    function putCache(url, pixels) {
      if (pixelCache.has(url)) {
        pixelCache.delete(url);
      } else if (pixelCache.size >= MAX_DECODED_CACHE) {
        const oldestKey = pixelCache.keys().next().value;
        pixelCache.delete(oldestKey);
      }
      pixelCache.set(url, pixels);
    }

    async function decodeImageUrl(url, expectedWidth, expectedHeight) {
      const cached = getCache(url);
      if (cached) return cached;

      if (inFlight.has(url)) {
        return inFlight.get(url);
      }

      const promise = (async () => {
        let sourceBitmap = null;
        let sourceImg = null;

        try {
          if (typeof createImageBitmap === 'function') {
            const response = await fetch(url);
            if (!response.ok) {
              throw new Error(`HTTP ${response.status}`);
            }
            const blob = await response.blob();
            try {
              sourceBitmap = await createImageBitmap(blob, {
                colorSpaceConversion: 'none',
                premultiplyAlpha: 'none',
              });
            } catch {
              sourceBitmap = await createImageBitmap(blob);
            }
          } else {
            sourceImg = new Image();
            sourceImg.decoding = 'async';
            sourceImg.src = url;
            await sourceImg.decode();
          }

          const drawable = sourceBitmap || sourceImg;
          const width = drawable.width;
          const height = drawable.height;
          if (width !== expectedWidth || height !== expectedHeight) {
            throw new Error('The section dimensions differ from the specimen grid.');
          }

          if (decodeCanvas.width !== width || decodeCanvas.height !== height) {
            decodeCanvas.width = width;
            decodeCanvas.height = height;
          }

          decodeCtx.clearRect(0, 0, width, height);
          decodeCtx.drawImage(drawable, 0, 0, width, height);

          const imageData = decodeCtx.getImageData(0, 0, width, height);
          const entry = { data: imageData.data, width, height };
          putCache(url, entry);
          return entry;
        } finally {
          if (sourceBitmap) sourceBitmap.close();
          inFlight.delete(url);
        }
      })();

      inFlight.set(url, promise);
      return promise;
    }

    function updateDisplayedCaption() {
      if (!manifest || displayedSectionIndex < 0) return;
      const section = manifest.sections[displayedSectionIndex];
      if (!section) return;

      const zLabel = `Z${section.zIndex}`;
      const umLabel = `${formatUm(section.zUm)} µm`;
      const activeCount = enabledIds.size;
      const totalChannels = channels.length;

      if (displayedZEl) displayedZEl.textContent = zLabel;
      if (displayedUmEl) displayedUmEl.textContent = umLabel;

      const fieldWidthUm =
        manifest.spacingUm && Number.isFinite(manifest.spacingUm.x)
          ? (manifest.width * manifest.spacingUm.x).toFixed(2)
          : null;
      const fieldHeightUm =
        manifest.spacingUm && Number.isFinite(manifest.spacingUm.y)
          ? (manifest.height * manifest.spacingUm.y).toFixed(2)
          : null;

      const extentText =
        fieldWidthUm && fieldHeightUm
          ? `${manifest.width} × ${manifest.height} px (${fieldWidthUm} × ${fieldHeightUm} µm)`
          : `${manifest.width} × ${manifest.height} px`;

      if (captionEl) {
        captionEl.textContent = `Displayed: native ${zLabel} (${umLabel} relative to Z0), ${extentText}, ${activeCount} of ${totalChannels} channels visible.`;
      }

      const activeNames = channels
        .filter((ch) => enabledIds.has(ch.id))
        .map((ch) => ch.label);
      const channelSummary =
        activeNames.length > 0 ? activeNames.join(', ') : 'no channels visible';
      canvas.setAttribute(
        'aria-label',
        `Human iPSC colony at native ${zLabel} (${umLabel}), showing ${channelSummary}`
      );
    }

    function updatePendingStatus() {
      if (!manifest || !pendingEl) return;
      const pendingSection = manifest.sections[pendingSectionIndex];
      if (!pendingSection) return;

      slider.setAttribute(
        'aria-valuetext',
        `Native Z${pendingSection.zIndex}, ${formatUm(pendingSection.zUm)} micrometres`
      );

      if (pendingSectionIndex !== displayedSectionIndex) {
        pendingEl.textContent = `Loading Z${pendingSection.zIndex} (${formatUm(pendingSection.zUm)} µm)...`;
      } else {
        pendingEl.textContent = '';
      }
    }

    function updateResetVisibility() {
      if (!resetBtn) return;
      resetBtn.hidden = enabledIds.size === channels.length;
    }

    function paintDisplayed() {
      if (!displayedPixels) return;

      const { data: src, width, height } = displayedPixels;
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
        outputImageData = null;
      }

      if (!outputImageData || outputImageData.width !== width || outputImageData.height !== height) {
        outputImageData = displayCtx.createImageData(width, height);
      }

      // Each RGB byte in the texture stores one scalar channel. Mix enabled
      // channels with their declared display colors before rounding to RGB8.
      const mix = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
      for (const channel of channels) {
        if (enabledIds.has(channel.id)) mix[channel.offset] = channel.rgb;
      }
      const [fromRed, fromGreen, fromBlue] = mix;
      const out = outputImageData.data;
      const gain = displayGain;
      if (gain === 1) {
        for (let pixel = 0; pixel < src.length; pixel += 4) {
          const red = src[pixel];
          const green = src[pixel + 1];
          const blue = src[pixel + 2];
          for (let component = 0; component < 3; component += 1) {
            const sum = red * fromRed[component] + green * fromGreen[component] + blue * fromBlue[component];
            out[pixel + component] = Math.round(sum / 255);
          }
          out[pixel + 3] = 255;
        }
      } else {
        for (let pixel = 0; pixel < src.length; pixel += 4) {
          const red = src[pixel];
          const green = src[pixel + 1];
          const blue = src[pixel + 2];
          for (let component = 0; component < 3; component += 1) {
            const sum = red * fromRed[component] + green * fromGreen[component] + blue * fromBlue[component];
            out[pixel + component] = Math.min(255, Math.round((sum * gain) / 255));
          }
          out[pixel + 3] = 255;
        }
      }

      displayCtx.putImageData(outputImageData, 0, 0);
      canvas.hidden = false;
      fallbackImg.hidden = true;
      updateDisplayedCaption();
      if (lastProbeCoord) renderProbeAt(lastProbeCoord.x, lastProbeCoord.y);
    }

    function renderProbeAt(px, py) {
      if (!probeEl || !displayedPixels || !manifest) return;
      const { data, width, height } = displayedPixels;
      const x = Math.max(0, Math.min(width - 1, Math.floor(px)));
      const y = Math.max(0, Math.min(height - 1, Math.floor(py)));
      const idx = (y * width + x) * 4;
      const umX = manifest.spacingUm?.x ? (x * manifest.spacingUm.x).toFixed(1) : null;
      const umY = manifest.spacingUm?.y ? (y * manifest.spacingUm.y).toFixed(1) : null;
      const posText = umX && umY ? `X ${x}, Y ${y} (${umX}, ${umY} µm)` : `X ${x}, Y ${y} px`;

      const coordsSpan = document.createElement('span');
      coordsSpan.textContent = posText;

      const valsWrap = document.createElement('span');
      valsWrap.className = 'probe-vals';
      for (const ch of channels) {
        const byte = data[idx + ch.offset];
        const item = document.createElement('span');
        item.className = 'probe-ch';
        const dot = document.createElement('span');
        dot.className = 'probe-dot';
        dot.style.setProperty('--dot', ch.color);
        item.appendChild(dot);
        item.appendChild(document.createTextNode(`${ch.id === 'membrane' ? 'Mem' : ch.id === 'tubulin' ? 'Tub' : 'DNA'} ${byte}/255`));
        valsWrap.appendChild(item);
      }
      probeEl.replaceChildren(coordsSpan, valsWrap);
    }

    canvas.addEventListener('pointermove', (event) => {
      if (!displayedPixels || !manifest) return;
      const rect = canvas.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const rx = (event.clientX - rect.left) / rect.width;
      const ry = (event.clientY - rect.top) / rect.height;
      const px = rx * displayedPixels.width;
      const py = ry * displayedPixels.height;
      lastProbeCoord = { x: px, y: py };
      if (crosshairEl) {
        crosshairEl.hidden = false;
        crosshairEl.style.setProperty('--px', `${(rx * 100).toFixed(2)}%`);
        crosshairEl.style.setProperty('--py', `${(ry * 100).toFixed(2)}%`);
      }
      renderProbeAt(px, py);
    });

    canvas.addEventListener('pointerleave', () => {
      lastProbeCoord = null;
      if (crosshairEl) crosshairEl.hidden = true;
      if (probeEl) {
        const hint = document.createElement('span');
        hint.className = 'probe-hint';
        hint.textContent = 'Move cursor over specimen to inspect coordinates and windowed channel values (0–255)';
        probeEl.replaceChildren(hint);
      }
    });

    if (gainSlider) {
      const syncGainFill = () => {
        const min = parseFloat(gainSlider.min) || 0.5;
        const max = parseFloat(gainSlider.max) || 2.2;
        const val = parseFloat(gainSlider.value) || 1.0;
        const pct = ((val - min) / (max - min)) * 100;
        gainSlider.style.setProperty('--slider-pct', `${Math.max(0, Math.min(100, pct)).toFixed(2)}%`);
      };
      syncGainFill();
      gainSlider.addEventListener('input', () => {
        displayGain = parseFloat(gainSlider.value) || 1.0;
        if (gainValEl) gainValEl.textContent = `${displayGain.toFixed(1)}×`;
        syncGainFill();
        paintDisplayed();
      });
    }

    sectionEl.addEventListener('keydown', (event) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.target.matches('input, textarea, select')) return;
      const num = Number.parseInt(event.key, 10);
      if (num >= 1 && num <= channels.length) {
        const cb = channelListEl.querySelectorAll('input[type="checkbox"]')[num - 1];
        if (cb && !cb.disabled) {
          cb.checked = !cb.checked;
          cb.dispatchEvent(new Event('change'));
        }
      }
    });

    function showManifestFallbackOrHero(message) {
      if (manifest && typeof manifest.fallback === 'string' && manifest.fallback.length > 0) {
        const resolvedFallback = resolveRelativeUrl(manifest.fallback, manifestUrl);
        if (fallbackImg.src !== resolvedFallback && !usingHeroFallback) {
          fallbackImg.src = resolvedFallback;
        }
      }
      setFallbackState(message);
    }

    async function selectSection(index) {
      if (!manifest) return;
      const clamped = Math.max(0, Math.min(manifest.sections.length - 1, index));
      pendingSectionIndex = clamped;
      syncSliderFill();
      const token = ++requestToken;
      updatePendingStatus();

      const section = manifest.sections[clamped];
      const url = resolveRelativeUrl(section.src, manifestUrl);

      try {
        const decoded = await decodeImageUrl(url, manifest.width, manifest.height);
        if (token !== requestToken) return;

        displayedSectionIndex = clamped;
        displayedPixels = decoded;
        setExplorerState('ready');
        setControlsDisabled(false);
        paintDisplayed();
        updatePendingStatus();
      } catch {
        if (token !== requestToken) return;
        if (displayedSectionIndex >= 0 && manifest.sections[displayedSectionIndex]) {
          const current = manifest.sections[displayedSectionIndex];
          if (pendingEl) {
            pendingEl.textContent = `Could not load Z${section.zIndex}; showing Z${current.zIndex}.`;
          }
        } else {
          const fallbackNote = usingHeroFallback
            ? 'Interactive controls unavailable; showing Z15–20 projection fallback.'
            : 'Interactive controls unavailable; showing static native Z16.';
          showManifestFallbackOrHero(fallbackNote);
        }
      }
    }

    function renderChannelControls() {
      const fragment = document.createDocumentFragment();
      const extraMetaById = {
        membrane: 'CellMask Deep Red',
        tubulin: 'mEGFP-tagged TUBA1B',
      };

      channels.forEach((ch) => {
        const label = document.createElement('label');
        label.className = 'channel-toggle';

        const input = document.createElement('input');
        input.type = 'checkbox';
        input.checked = enabledIds.has(ch.id);
        input.dataset.channelId = ch.id;
        input.addEventListener('change', () => {
          if (input.checked) {
            enabledIds.add(ch.id);
          } else {
            enabledIds.delete(ch.id);
          }
          updateResetVisibility();
          paintDisplayed();
        });

        const swatch = document.createElement('span');
        swatch.className = 'channel-swatch';
        swatch.style.setProperty('--swatch', ch.color);
        swatch.setAttribute('aria-hidden', 'true');

        const meta = document.createElement('span');
        meta.className = 'channel-meta';

        const name = document.createElement('span');
        name.className = 'channel-name';
        name.textContent = ch.label;

        const detail = document.createElement('span');
        detail.className = 'channel-detail tabular';
        const windowText =
          Array.isArray(ch.window) && ch.window.length === 2
            ? `${ch.window[0]}–${ch.window[1]}`
            : '';
        const marker = ch.marker || extraMetaById[ch.id] || '';
        if (marker && windowText) {
          detail.textContent = `${marker}, ${windowText}`;
        } else if (windowText) {
          detail.textContent = `Window ${windowText}`;
        } else {
          detail.textContent = marker;
        }

        meta.appendChild(name);
        if (detail.textContent) {
          meta.appendChild(detail);
        }

        label.appendChild(input);
        label.appendChild(swatch);
        label.appendChild(meta);
        fragment.appendChild(label);
      });

      channelListEl.replaceChildren(fragment);
      updateResetVisibility();
    }

    function activateExplorer(requestedIndex = null) {
      if (activated) {
        if (requestedIndex !== null && manifest) {
          selectSection(requestedIndex);
        }
        return;
      }
      activated = true;
      setExplorerState('loading');
      if (pendingEl) {
        pendingEl.textContent = 'Loading optical section stack...';
      }

      fetch(manifestUrl)
        .then((response) => {
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          return response.json();
        })
        .then((data) => {
          if (!isValidManifest(data)) {
            throw new Error('Invalid specimen manifest');
          }

          manifest = data;
          channels = data.channels
            .map((ch) => ({
              id: String(ch.id),
              label: String(ch.label || ch.id),
              component: String(ch.component || '').toLowerCase(),
              offset: COMPONENT_OFFSET[String(ch.component || '').toLowerCase()],
              color: String(ch.color || '#FFFFFF'),
              rgb: parseHexColor(ch.color),
              window: ch.window,
              marker: ch.marker || ch.stain || '',
              sourceChannelIndex: ch.sourceChannelIndex,
            }))
            .filter((ch) => ch.offset !== undefined);

          if (channels.length === 0) {
            throw new Error('No valid channels in specimen manifest');
          }

          enabledIds = new Set(channels.map((ch) => ch.id));

          if (
            scaleBarEl &&
            data.spacingUm &&
            Number.isFinite(data.spacingUm.x) &&
            data.spacingUm.x > 0
          ) {
            const widthPct = (10 / (data.width * data.spacingUm.x)) * 100;
            if (widthPct > 2 && widthPct < 60) {
              scaleBarEl.style.width = `${widthPct.toFixed(3)}%`;
            }
          }

          if (
            spacingEl &&
            data.spacingUm &&
            Number.isFinite(data.spacingUm.x) &&
            Number.isFinite(data.spacingUm.y) &&
            Number.isFinite(data.spacingUm.z)
          ) {
            spacingEl.textContent = `${data.spacingUm.x} × ${data.spacingUm.y} × ${data.spacingUm.z} µm`;
          }

          const defaultIndex = Number.isInteger(data.initialSectionIndex)
            ? Math.max(0, Math.min(data.sections.length - 1, data.initialSectionIndex))
            : 0;

          const startIndex =
            requestedIndex !== null
              ? Math.max(0, Math.min(data.sections.length - 1, requestedIndex))
              : defaultIndex;

          slider.min = '0';
          slider.max = String(data.sections.length - 1);
          slider.step = '1';
          slider.value = String(startIndex);
          syncSliderFill();

          if (zMinEl) zMinEl.textContent = `Z${data.sections[0].zIndex}`;
          if (zMaxEl) zMaxEl.textContent = `Z${data.sections[data.sections.length - 1].zIndex}`;
          if (zMidEl && data.source && Array.isArray(data.source.shape) && Number.isInteger(data.source.shape[1])) {
            zMidEl.textContent = `${data.source.shape[1]} native sections`;
          }

          renderChannelControls();
          // Keep controls disabled until the initial section finishes decoding and paints.
          setControlsDisabled(true);
          selectSection(startIndex);
        })
        .catch(() => {
          const fallbackNote = usingHeroFallback
            ? 'Interactive controls unavailable; showing Z15–20 projection fallback.'
            : 'Interactive controls unavailable; showing static native Z16.';
          setFallbackState(fallbackNote);
        });
    }

    slider.addEventListener('input', () => {
      const idx = Number.parseInt(slider.value, 10);
      if (!Number.isFinite(idx)) return;
      pendingSectionIndex = idx;
      syncSliderFill();
      if (!activated) {
        activateExplorer(idx);
      } else {
        selectSection(idx);
      }
    });

    if (resetBtn) {
      resetBtn.addEventListener('click', () => {
        channels.forEach((ch) => enabledIds.add(ch.id));
        channelListEl.querySelectorAll('input[type="checkbox"]').forEach((input) => {
          input.checked = true;
        });
        updateResetVisibility();
        paintDisplayed();
      });
    }

    // Load specimen manifest and textures only when the explorer approaches view or is targeted.
    if (window.location.hash === '#specimen') {
      activateExplorer();
    } else if (typeof IntersectionObserver === 'function') {
      const observer = new IntersectionObserver(
        (entries) => {
          if (entries.some((entry) => entry.isIntersecting)) {
            observer.disconnect();
            activateExplorer();
          }
        },
        { rootMargin: '240px 0px' }
      );
      observer.observe(sectionEl);
    } else {
      activateExplorer();
    }
  }

  function initModeExplorer() {
    const tabList = document.getElementById('mode-tabs');
    const panelsWrap = document.getElementById('mode-panels');
    if (!tabList || !panelsWrap) return;

    const tabs = Array.from(tabList.querySelectorAll('.mode-tab'));
    const panels = Array.from(panelsWrap.querySelectorAll('.mode-panel'));
    if (tabs.length === 0 || panels.length === 0) return;

    const panelByMode = new Map();
    panels.forEach((panel) => {
      const mode = panel.dataset.modePanel;
      if (mode) panelByMode.set(mode, panel);
    });

    tabList.setAttribute('role', 'tablist');
    panelsWrap.classList.add('is-enhanced');

    tabs.forEach((tab) => {
      const mode = tab.dataset.mode;
      const panel = panelByMode.get(mode);
      if (!panel) return;

      const tabId = `tab-${mode}`;
      tab.id = tabId;
      tab.setAttribute('role', 'tab');
      tab.setAttribute('aria-controls', panel.id);
      panel.setAttribute('role', 'tabpanel');
      panel.setAttribute('aria-labelledby', tabId);
      panel.setAttribute('tabindex', '0');
    });

    function activateMode(mode, { updateHash = false, focusTab = false } = {}) {
      let matched = false;
      tabs.forEach((tab) => {
        const isSelected = tab.dataset.mode === mode;
        if (isSelected) matched = true;
        tab.setAttribute('aria-selected', String(isSelected));
        tab.setAttribute('tabindex', isSelected ? '0' : '-1');
        const panel = panelByMode.get(tab.dataset.mode);
        if (panel) {
          panel.hidden = !isSelected;
          panel.inert = !isSelected;
        }
        if (isSelected) {
          if (focusTab) tab.focus({ preventScroll: true });
          const strip = tabList.getBoundingClientRect();
          const button = tab.getBoundingClientRect();
          if (button.left < strip.left) tabList.scrollLeft += button.left - strip.left;
          if (button.right > strip.right) tabList.scrollLeft += button.right - strip.right;
        }
      });

      if (!matched) {
        activateMode(tabs[0].dataset.mode, { updateHash: false, focusTab: false });
        return;
      }

      if (updateHash && window.history && typeof window.history.replaceState === 'function') {
        const targetHash = `#mode-${mode}`;
        if (window.location.hash !== targetHash) {
          window.history.replaceState(null, '', targetHash);
        }
      }
    }

    function modeFromHash() {
      const hash = window.location.hash.replace(/^#/, '');
      if (!hash.startsWith('mode-')) return null;
      const candidate = hash.slice('mode-'.length);
      return panelByMode.has(candidate) ? candidate : null;
    }

    tabs.forEach((tab, index) => {
      tab.addEventListener('click', (event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        activateMode(tab.dataset.mode, { updateHash: true, focusTab: false });
      });

      tab.addEventListener('keydown', (event) => {
        let nextIndex = null;
        if (event.key === 'ArrowRight') {
          nextIndex = (index + 1) % tabs.length;
        } else if (event.key === 'ArrowLeft') {
          nextIndex = (index - 1 + tabs.length) % tabs.length;
        } else if (event.key === 'Home') {
          nextIndex = 0;
        } else if (event.key === 'End') {
          nextIndex = tabs.length - 1;
        }

        if (nextIndex !== null) {
          event.preventDefault();
          activateMode(tabs[nextIndex].dataset.mode, { updateHash: true, focusTab: true });
        }
      });
    });

    // Let the browser handle vertical scrolling and pinching. Only a deliberate
    // single-finger horizontal gesture changes the selected view.
    for (const surface of [tabList, panelsWrap]) {
      let touchStart = null;
      surface.addEventListener('touchstart', event => {
        const touch = event.touches[0];
        touchStart = event.touches.length === 1
          ? { id: touch.identifier, x: touch.clientX, y: touch.clientY }
          : null;
      }, { passive: true });
      surface.addEventListener('touchcancel', () => { touchStart = null; });
      surface.addEventListener('touchend', event => {
        const start = touchStart;
        touchStart = null;
        const end = event.changedTouches[0];
        if (!start || !end || end.identifier !== start.id || event.touches.length) return;
        const dx = end.clientX - start.x;
        const dy = end.clientY - start.y;
        if (Math.abs(dx) < 44 || Math.abs(dx) < 1.6 * Math.abs(dy)) return;
        // Suppress the compatibility click on the screenshot's enlargement link.
        if (event.cancelable) event.preventDefault();
        const index = tabs.findIndex(tab => tab.getAttribute('aria-selected') === 'true');
        const next = tabs[index + (dx < 0 ? 1 : -1)];
        if (next) activateMode(next.dataset.mode, { updateHash: true });
      }, { passive: false });
    }

    window.addEventListener('hashchange', () => {
      const hashMode = modeFromHash();
      if (hashMode) {
        activateMode(hashMode, { updateHash: false, focusTab: false });
      }
    });

    const initialMode = modeFromHash() || tabs[0].dataset.mode;
    activateMode(initialMode, { updateHash: false, focusTab: false });
  }

  const mobileMenu = document.querySelector('.mobile-menu');
  if (mobileMenu) {
    mobileMenu.addEventListener('click', event => {
      if (event.target.closest('a')) mobileMenu.open = false;
    });
    document.addEventListener('pointerdown', event => {
      if (mobileMenu.open && !mobileMenu.contains(event.target)) mobileMenu.open = false;
    });
    mobileMenu.addEventListener('keydown', event => {
      if (event.key === 'Escape' && mobileMenu.open) {
        mobileMenu.open = false;
        mobileMenu.querySelector('summary').focus();
      }
    });
  }

  function initFullWindowView() {
    const dialog = document.getElementById('image-dialog');
    if (!dialog || typeof dialog.showModal !== 'function') return;
    const title = dialog.querySelector('#dialog-title');
    const image = dialog.querySelector('.dialog-stage img');
    const original = dialog.querySelector('.original-image');
    const close = dialog.querySelector('.close-image');
    const zoom = dialog.querySelector('.zoom-image');
    const stage = image.parentElement;
    function setActualPixels(enabled) {
      zoom.setAttribute('aria-pressed', String(enabled));
      stage.classList.toggle('actual-pixels', enabled);
      stage.tabIndex = enabled ? 0 : -1;
      stage.scrollLeft = enabled ? (stage.scrollWidth - stage.clientWidth) / 2 : 0;
      stage.scrollTop = enabled ? (stage.scrollHeight - stage.clientHeight) / 2 : 0;
    }
    zoom.addEventListener('click', () => setActualPixels(!stage.classList.contains('actual-pixels')));
    let trigger;
    document.querySelectorAll('a.open-image, a.expand-control').forEach(link => {
      link.addEventListener('click', event => {
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        trigger = link;
        setActualPixels(false);
        const figureLink = link.classList.contains('open-image')
          ? link
          : link.closest('figure')?.querySelector('.open-image') || link;
        title.textContent = figureLink.dataset.title || 'Workbench view';
        const imgEl = figureLink.querySelector('img');
        image.alt = imgEl ? imgEl.alt : title.textContent;
        image.src = imgEl?.classList.contains('volume-loop') ? imgEl.src : link.href;
        original.href = image.src;
        dialog.showModal();
        close.focus({ preventScroll: true });
      });
    });
    close.addEventListener('click', () => dialog.close());
    dialog.addEventListener('click', event => {
      if (event.target !== dialog) return;
      const rect = dialog.getBoundingClientRect();
      if (event.clientX < rect.left || event.clientX > rect.right ||
          event.clientY < rect.top || event.clientY > rect.bottom) dialog.close();
    });
    dialog.addEventListener('close', () => {
      image.removeAttribute('src');
      trigger?.focus({ preventScroll: true });
    });
  }

  function initVolumeTour() {
    const images = [...document.querySelectorAll('img.volume-loop')];
    const toggle = document.getElementById('volume-motion');
    if (!images.length || !toggle) return;
    const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
    let useStills = reducedMotion.matches || navigator.connection?.saveData === true;
    const visible = new Set();
    images.forEach(img => { img.dataset.poster = img.getAttribute('src'); });

    function update() {
      for (const img of images) {
        const animate = visible.has(img) && !useStills && !document.hidden;
        const src = animate ? img.dataset.animation : img.dataset.poster;
        if (img.getAttribute('src') !== src) img.setAttribute('src', src);
      }
      toggle.textContent = useStills ? 'Show moving views' : 'Show still images';
    }

    if ('IntersectionObserver' in window) {
      const observer = new IntersectionObserver(entries => {
        for (const entry of entries) {
          if (entry.isIntersecting) visible.add(entry.target);
          else visible.delete(entry.target);
        }
        update();
      });
      images.forEach(img => observer.observe(img));
    } else {
      images.forEach(img => visible.add(img));
    }
    toggle.addEventListener('click', () => { useStills = !useStills; update(); });
    reducedMotion.addEventListener('change', () => {
      useStills = reducedMotion.matches || navigator.connection?.saveData === true;
      update();
    });
    document.addEventListener('visibilitychange', update);
    toggle.hidden = false;
    update();
  }

  function enhanceSelect(select, config = {}) {
    if (!select || select.dataset.ddEnhanced === 'true') {
      select?._lociRefreshDropdown?.();
      return;
    }
    select.dataset.ddEnhanced = 'true';
    const wrapper = document.createElement('div');
    wrapper.className = 'loci-dd' + (config.block ? ' is-block' : '');
    if (config.align) wrapper.dataset.align = config.align;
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
    if (config.ariaLabel) trigger.setAttribute('aria-label', config.ariaLabel);
    else if (label?.id) trigger.setAttribute('aria-labelledby', label.id);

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

    if (label && !label.contains(select)) {
      label.addEventListener('click', event => {
        event.preventDefault();
        trigger.focus();
        toggle();
      });
    } else if (label) {
      label.addEventListener('click', event => {
        if (wrapper.contains(event.target)) return;
        event.preventDefault();
        trigger.focus();
      });
    }

    let options = [];
    let activeIndex = -1;

    function swatchFor(option) {
      return config.swatch?.(option.value) || option.dataset.swatch || '';
    }

    function syncTrigger() {
      const selected = select.options[select.selectedIndex] || select.options[0];
      valueWrap.replaceChildren();
      if (selected) {
        const swatch = swatchFor(selected);
        if (swatch) {
          const dot = document.createElement('span');
          dot.className = 'loci-dd-swatch';
          dot.style.setProperty('--swatch', swatch);
          valueWrap.appendChild(dot);
        }
        const text = document.createElement('span');
        text.textContent = selected.textContent;
        valueWrap.appendChild(text);
      }
      options.forEach(item => {
        const isSelected = item.dataset.value === select.value;
        item.setAttribute('aria-selected', String(isSelected));
      });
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
        const main = document.createElement('span');
        main.className = 'loci-dd-option-main';
        const swatch = swatchFor(opt);
        if (swatch) {
          const dot = document.createElement('span');
          dot.className = 'loci-dd-swatch';
          dot.style.setProperty('--swatch', swatch);
          main.appendChild(dot);
        }
        const labelSpan = document.createElement('span');
        labelSpan.textContent = opt.textContent;
        main.appendChild(labelSpan);
        const check = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        check.setAttribute('viewBox', '0 0 16 16');
        check.setAttribute('aria-hidden', 'true');
        check.classList.add('loci-dd-check');
        check.innerHTML = '<path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M3.5 8.5 6.5 11.5 12.5 5"/>';
        btn.append(main, check);
        btn.addEventListener('click', event => {
          event.stopPropagation();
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
      if (wrapper.dataset.open === 'true') return;
      document.querySelectorAll('.loci-dd[data-open="true"]').forEach(el => {
        if (el !== wrapper) el._lociClose?.();
      });
      const rect = trigger.getBoundingClientRect();
      const spaceBelow = window.innerHeight - rect.bottom;
      wrapper.dataset.flip = spaceBelow < 220 && rect.top > spaceBelow ? 'up' : 'down';
      wrapper.dataset.open = 'true';
      trigger.setAttribute('aria-expanded', 'true');
      const idx = Math.max(0, options.findIndex(btn => btn.dataset.value === select.value));
      setActive(idx);
    }

    function close(restoreFocus = false) {
      if (wrapper.dataset.open !== 'true') return;
      wrapper.dataset.open = 'false';
      trigger.setAttribute('aria-expanded', 'false');
      setActive(-1);
      if (restoreFocus) trigger.focus();
    }

    function toggle() {
      if (wrapper.dataset.open === 'true') close();
      else open();
    }

    function choose(value) {
      const changed = select.value !== value;
      select.value = value;
      syncTrigger();
      close(true);
      if (changed) {
        select.dispatchEvent(new Event('change', { bubbles: true }));
      }
    }

    wrapper._lociClose = () => close(false);
    select._lociRefreshDropdown = () => buildMenu();
    select._lociSyncDropdown = () => syncTrigger();

    trigger.addEventListener('click', event => {
      event.stopPropagation();
      toggle();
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
      } else if (event.key === 'Home' && isOpen) {
        event.preventDefault();
        setActive(0);
      } else if (event.key === 'End' && isOpen) {
        event.preventDefault();
        setActive(options.length - 1);
      } else if ((event.key === 'Enter' || event.key === ' ') && isOpen) {
        event.preventDefault();
        if (activeIndex >= 0 && options[activeIndex]) choose(options[activeIndex].dataset.value);
        else close(true);
      } else if (event.key === 'Escape' && isOpen) {
        event.preventDefault();
        close(true);
      } else if (event.key === 'Tab' && isOpen) {
        close(false);
      } else if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
        const ch = event.key.toLowerCase();
        const start = isOpen ? activeIndex + 1 : select.selectedIndex + 1;
        for (let offset = 0; offset < options.length; offset++) {
          const idx = (start + offset) % options.length;
          if (options[idx].textContent.trim().toLowerCase().startsWith(ch)) {
            if (isOpen) setActive(idx);
            else choose(options[idx].dataset.value);
            break;
          }
        }
      }
    });

    select.addEventListener('change', syncTrigger);
    document.addEventListener('click', event => {
      if (!wrapper.contains(event.target)) close(false);
    });
    buildMenu();
  }
  window.lociEnhanceSelect = enhanceSelect;

  async function initMaskMeasurement() {
    const overlay = document.getElementById('measurement-mask');
    const hoverOverlay = document.getElementById('measurement-hover-mask');
    const labelsSelected = document.getElementById('labels-selected-mask');
    const labelsHover = document.getElementById('labels-hover-mask');
    const pillsHost = document.getElementById('measurement-pills');
    const readout = document.getElementById('measurement-readout');
    const labelsWell = document.getElementById('measurement-labels-well');
    const actinWell = document.getElementById('measurement-actin-well');
    if (!overlay || !readout || !pillsHost) return;
    try {
      const response = await fetch('media/measurement/facts.json');
      if (!response.ok) return;
      const { observations } = await response.json();
      const images = new Map();
      const hitMap = new Uint8Array(256 * 256);
      const hitCanvas = document.createElement('canvas');
      hitCanvas.width = 256;
      hitCanvas.height = 256;
      const hitCtx = hitCanvas.getContext('2d', { willReadFrequently: true });

      await Promise.all(observations.map(async row => {
        const image = new Image();
        image.src = `media/measurement/object-${row.label}.png`;
        await image.decode();
        images.set(row.label, image);
      }));

      for (const row of observations) {
        if (hitCtx) {
          hitCtx.clearRect(0, 0, 256, 256);
          hitCtx.drawImage(images.get(row.label), 0, 0, 256, 256);
          const { data } = hitCtx.getImageData(0, 0, 256, 256);
          for (let i = 0; i < 256 * 256; i++) {
            if (data[i * 4 + 3] > 20) hitMap[i] = row.label;
          }
        }
      }

      let selectedId = 4;
      const pillButtons = [];
      pillsHost.replaceChildren();
      for (const [idx, row] of observations.entries()) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'mask-pill';
        btn.setAttribute('role', 'radio');
        btn.dataset.maskId = String(row.label);
        btn.style.setProperty('--pill-ink', row.color);
        btn.setAttribute('aria-checked', 'false');
        btn.setAttribute('aria-label', `Object ${row.label}`);
        btn.tabIndex = -1;
        const dot = document.createElement('span');
        dot.className = 'mask-pill-dot';
        dot.setAttribute('aria-hidden', 'true');
        btn.append(dot, document.createTextNode(String(row.label)));
        btn.addEventListener('click', () => selectMask(row.label));
        btn.addEventListener('pointerenter', () => setHover(row.label));
        btn.addEventListener('pointerleave', () => setHover(0));
        btn.addEventListener('keydown', event => {
          const map = {
            ArrowRight: (idx + 1) % observations.length,
            ArrowDown: (idx + 1) % observations.length,
            ArrowLeft: (idx - 1 + observations.length) % observations.length,
            ArrowUp: (idx - 1 + observations.length) % observations.length,
            Home: 0,
            End: observations.length - 1,
          };
          if (!Object.hasOwn(map, event.key)) return;
          event.preventDefault();
          const next = observations[map[event.key]];
          selectMask(next.label);
          pillButtons[map[event.key]].focus();
        });
        pillsHost.appendChild(btn);
        pillButtons.push(btn);
      }
      pillsHost.hidden = false;

      function setHover(labelId) {
        const show = labelId && labelId !== selectedId && images.has(labelId);
        if (hoverOverlay) {
          if (show) {
            hoverOverlay.src = images.get(labelId).src;
            hoverOverlay.classList.add('is-visible');
          } else {
            hoverOverlay.classList.remove('is-visible');
          }
        }
        if (labelsHover) {
          if (show) {
            labelsHover.src = images.get(labelId).src;
            labelsHover.classList.add('is-visible');
          } else {
            labelsHover.classList.remove('is-visible');
          }
        }
      }

      function display() {
        const row = observations.find(item => item.label === selectedId) || observations[3] || observations[0];
        const src = images.get(row.label).src;
        overlay.src = src;
        overlay.alt = `Object ${row.label} overlaid on the measurement channel`;
        if (labelsSelected) {
          labelsSelected.src = src;
          labelsWell?.classList.add('has-selection');
        }
        const name = document.createElement('strong');
        name.textContent = `Object ${row.label}`;
        readout.replaceChildren(
          name,
          ` averages ${row.mean_raw.toFixed(2)} raw counts across ${row.pixels.toLocaleString('en-US')} pixels.`,
          row.touches_crop_edge ? ' The mask touches the crop edge.' : '',
        );
        for (const btn of pillButtons) {
          const isActive = Number(btn.dataset.maskId) === row.label;
          btn.setAttribute('aria-checked', String(isActive));
          btn.tabIndex = isActive ? 0 : -1;
        }
        setHover(0);
      }

      function selectMask(labelId) {
        if (!images.has(labelId) || selectedId === labelId) return;
        selectedId = labelId;
        display();
      }

      function labelAtEvent(well, event) {
        const rect = well.getBoundingClientRect();
        const x = Math.floor(((event.clientX - rect.left) / rect.width) * 256);
        const y = Math.floor(((event.clientY - rect.top) / rect.height) * 256);
        if (x < 0 || x >= 256 || y < 0 || y >= 256) return 0;
        return hitMap[y * 256 + x] || 0;
      }

      for (const well of [labelsWell, actinWell].filter(Boolean)) {
        well.classList.add('is-interactive');
        well.addEventListener('pointermove', event => {
          const hit = labelAtEvent(well, event);
          well.style.cursor = hit ? 'pointer' : 'default';
          setHover(hit);
        });
        well.addEventListener('pointerleave', () => {
          well.style.cursor = '';
          setHover(0);
        });
        well.addEventListener('click', event => {
          const hit = labelAtEvent(well, event);
          if (hit) selectMask(hit);
        });
      }

      display();
    } catch {
      // The default mask and measured mean remain visible offline.
    }
  }

  function initFilms() {
    const films = Array.from(document.querySelectorAll('video[data-tour-film]'));
    for (const film of films) {
      const toggle = film.closest('.clip').querySelector('.film-toggle');
      const title = film.getAttribute('aria-label');
      function syncToggle() {
        const label = film.ended ? 'Replay' : film.paused ? 'Play' : 'Pause';
        toggle.textContent = label;
        toggle.setAttribute('aria-label', label + ' film: ' + title);
      }
      toggle.hidden = false;
      toggle.addEventListener('click', () => {
        if (film.paused || film.ended) film.play().catch(syncToggle);
        else film.pause();
      });
      for (const event of ['play', 'pause', 'ended', 'error']) film.addEventListener(event, syncToggle);
      film.addEventListener('play', () => {
        for (const other of films) if (film !== other && !other.paused) other.pause();
      });
    }
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) films.forEach(film => film.pause());
    });
  }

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

      // The gate limits selection only. Distances always refer to the full field.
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
        countEl.textContent = activeFilter === 'all' ? `${cells.length} cells` : `${available.length} of ${cells.length} in gate`;
      }
      updateReceipt(selected);
    }

    // Keep a single tab stop in each view. Clicking or using the keyboard pins
    // the selection so it stays put while the pointer moves to the readout.
    function bindMark(mark, cell, view) {
      mark.dataset.cellId = String(cell.id);
      mark.setAttribute('role', 'button');
      mark.setAttribute('aria-label', `Cell ${cell.id}, ${cell.areaUm2.toFixed(2)} µm², ${cell.nearestUm.toFixed(2)} µm to cell ${cell.nearestId}`);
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
          case 'ArrowDown': next = (index + 1) % available.length; break;
          case 'ArrowLeft':
          case 'ArrowUp': next = (index + available.length - 1) % available.length; break;
          case 'Home': next = 0; break;
          case 'End': next = available.length - 1; break;
          case 'Enter':
          case ' ': next = index; break;
          default: return;
        }
        event.preventDefault();
        if (index < 0) return;
        selectedId = available[next].id;
        syncVisualState();
        view.querySelector('[aria-pressed="true"]').focus({ preventScroll: true });
      });
    }

    function render(data) {
      cells = data.cells;
      byId = new Map(cells.map(cell => [cell.id, cell]));
      // These fixed axes and image dimensions belong to this particular field.
      const maxX = 360;
      const minY = 6;
      const maxY = 17;
      const validCell = cell => {
        const neighbor = byId.get(cell.nearestId);
        return Number.isSafeInteger(cell.id) && cell.id > 0 && neighbor && neighbor !== cell &&
          Number.isSafeInteger(cell.pixels) && cell.pixels > 0 && typeof cell.path === 'string' && cell.path &&
          Number.isFinite(cell.cx) && cell.cx >= 0 && cell.cx < data.width &&
          Number.isFinite(cell.cy) && cell.cy >= 0 && cell.cy < data.height &&
          Number.isFinite(cell.areaUm2) && cell.areaUm2 > 0 && cell.areaUm2 <= maxX &&
          Number.isFinite(cell.nearestUm) && cell.nearestUm >= minY && cell.nearestUm <= maxY;
      };
      if (data.dataset !== 'BBBC034v1' || data.zIndex !== 40 || data.width !== 924 || data.height !== 624 ||
          cells.length !== 38 || byId.size !== cells.length || !byId.has(selectedId) || !cells.every(validCell) || !cells.some(inGate)) {
        throw new Error('Incomplete or mismatched colony example');
      }

      // The saved contours and centroids use integer pixel centers. An SVG
      // image starts at the upper-left edge of its first pixel.
      const outlines = document.createElementNS(SVG_NS, 'g');
      outlines.setAttribute('transform', 'translate(0.5 0.5)');
      for (const cell of cells) {
        const path = document.createElementNS(SVG_NS, 'path');
        path.setAttribute('d', cell.path);
        path.setAttribute('class', 'cell-poly');
        bindMark(path, cell, overlay);
        outlines.appendChild(path);
      }
      outlines.append(distance, ...centers);

      // Draw interactive scatter plot (Area vs Nearest Centroid Distance)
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
      plotFrag.appendChild(mk('text', { x: 12, y: pad.t + ph / 2, 'text-anchor': 'middle', transform: `rotate(-90 12 ${pad.t + ph / 2})`, class: 'plot-label' }, 'Spacing (µm)'));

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
      root.querySelector('.trace-filters').hidden = false;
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
      const records = fetch(new URL('media/measurement/colony-cells.json', document.baseURI).href)
        .then(r => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))));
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
      const obs = new IntersectionObserver(entries => {
        if (entries.some(e => e.isIntersecting)) {
          obs.disconnect();
          load();
        }
      }, { rootMargin: '280px 0px' });
      obs.observe(root);
    } else {
      load();
    }
  }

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
        caption: 'The PUMA tissue model outlines predicted epidermis on this H&E section.',
        altBefore: 'Original H&E primary melanoma histopathology tile before tissue segmentation',
        altAfter: 'H&E primary melanoma histopathology tile with PUMA nnU-Net predicted epidermis overlay',
      },
      stardist: {
        before: 'media/models/stardist-2d-versatile-fluo/original.webp',
        after: 'media/models/stardist-2d-versatile-fluo/overlay.webp',
        label: 'StarDist 2D',
        caption: 'StarDist predicted 48 nuclei in this fluorescence field.',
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
        // Decode the registered pair before changing either side or its caption.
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
          if (request === selection) captionEl.textContent = 'This comparison could not be loaded. Select the example to try again.';
          return;
        }
        stage.style.aspectRatio = `${pair[0].naturalWidth} / ${pair[0].naturalHeight}`;
        tabs.forEach(other => {
          const active = other === tab;
          other.classList.toggle('is-active', active);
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

  function initAutoTabs() {
    const deck = document.getElementById('auto-deck');
    if (!deck) return;
    const tabs = Array.from(deck.querySelectorAll('.auto-tab'));
    const activate = target => {
      tabs.forEach(tab => {
        const active = tab === target;
        tab.classList.toggle('is-active', active);
        tab.setAttribute('aria-pressed', String(active));
        const panel = document.getElementById(tab.getAttribute('aria-controls'));
        if (panel) panel.hidden = !active;
      });
    };
    tabs.forEach((tab, idx) => {
      tab.addEventListener('click', () => activate(tab));
      tab.addEventListener('keydown', e => {
        if (e.key === 'ArrowRight') {
          e.preventDefault();
          const next = tabs[(idx + 1) % tabs.length];
          activate(next);
          next.focus();
        } else if (e.key === 'ArrowLeft') {
          e.preventDefault();
          const prev = tabs[(idx - 1 + tabs.length) % tabs.length];
          activate(prev);
          prev.focus();
        }
      });
    });
  }

  function initCopyButtons() {
    document.querySelectorAll('.copy-btn[data-copy]').forEach(btn => {
      const originalLabel = btn.textContent;
      let timer;
      btn.addEventListener('click', () => {
        const text = btn.dataset.copy || '';
        if (!navigator.clipboard?.writeText) return;
        navigator.clipboard.writeText(text).then(() => {
          btn.textContent = 'Copied';
          clearTimeout(timer);
          timer = setTimeout(() => { btn.textContent = originalLabel; }, 1800);
        }).catch(() => {});
      });
    });
  }

  function initScrollReveals() {
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
    if (reduced || typeof IntersectionObserver !== 'function') return;
    const targets = document.querySelectorAll('.evidence-card, .choose-card, .spatial-card, .disagreement-card');
    if (!targets.length) return;
    document.documentElement.classList.add('reveal-ready');
    targets.forEach(el => el.setAttribute('data-reveal', ''));
    const obs = new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (entry.isIntersecting) {
          entry.target.classList.add('is-visible');
          obs.unobserve(entry.target);
        }
      }
    }, { threshold: 0.08, rootMargin: '0px 0px -30px 0px' });
    targets.forEach(el => obs.observe(el));
  }

  initFullWindowView();
  initVolumeTour();
  initMaskMeasurement();
  initFilms();
  initThemeToggle();
  initSpecimenExplorer();
  initModeExplorer();
  initTraceWorkbench();
  initModelWipe();
  initAutoTabs();
  initCopyButtons();
  initScrollReveals();
})();
