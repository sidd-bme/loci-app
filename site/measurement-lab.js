/* Loci Verified Measurement Lab
 * Powers two buildless, binary-backed scientific proofs from BBBC034v1 Z40:
 *   A. Display contrast vs. raw 16-bit measurement invariance (#cross-channel)
 *   B. Parent (6 masks) vs. child (5 masks) revision diff (#revision-diff)
 * All binary buffers are length- and SHA-256-verified before controls enable.
 */
(() => {
  'use strict';

  const DIM = 256;
  const PIXELS = DIM * DIM;
  const SVG_NS = 'http://www.w3.org/2000/svg';

  async function sha256Hex(buffer) {
    if (!globalThis.crypto?.subtle) return null;
    const digest = await crypto.subtle.digest('SHA-256', buffer);
    return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
  }

  function hexToRgb(hex) {
    const clean = String(hex || '#5fc2b1').replace(/^#/, '');
    if (!/^[0-9a-fA-F]{6}$/.test(clean)) return [95, 194, 177];
    return [
      parseInt(clean.slice(0, 2), 16),
      parseInt(clean.slice(2, 4), 16),
      parseInt(clean.slice(4, 6), 16),
    ];
  }

  function linearWindowByte(rawValue, low, high) {
    if (high <= low) return rawValue >= high ? 255 : 0;
    const t = Math.max(0, Math.min(1, (rawValue - low) / (high - low)));
    return Math.round(t * 255);
  }

  function isInnerBoundary(labels, x, y, targetId) {
    const idx = y * DIM + x;
    if (labels[idx] !== targetId) return false;
    if (x === 0 || y === 0 || x === DIM - 1 || y === DIM - 1) return true;
    return (
      labels[idx - 1] !== targetId ||
      labels[idx + 1] !== targetId ||
      labels[idx - DIM] !== targetId ||
      labels[idx + DIM] !== targetId
    );
  }

  let studyPromise = null;
  function loadVerifiedStudy() {
    if (studyPromise) return studyPromise;
    studyPromise = (async () => {
      const manifestUrl = new URL('media/measurement/revision-study.json', document.baseURI).href;
      const res = await fetch(manifestUrl);
      if (!res.ok) throw new Error(`Manifest HTTP ${res.status}`);
      const manifest = await res.json();
      if (manifest.schema !== 'loci.showcase-revision-study/v1') {
        throw new Error('Unexpected revision-study schema');
      }

      const fetchBinary = async meta => {
        const url = new URL(meta.src, document.baseURI).href;
        const r = await fetch(url);
        if (!r.ok) throw new Error(`Binary HTTP ${r.status}`);
        const buf = await r.arrayBuffer();
        if (buf.byteLength !== meta.bytes) throw new Error(`Unexpected length for ${meta.src}`);
        const actualHash = await sha256Hex(buf);
        if (actualHash && actualHash !== meta.sha256) {
          throw new Error(`Checksum mismatch for ${meta.src}`);
        }
        return buf;
      };

      const [actinBuf, parentBuf, childBuf] = await Promise.all([
        fetchBinary(manifest.assets.actin_raw_u16),
        fetchBinary(manifest.assets.labels_parent_u8),
        fetchBinary(manifest.assets.labels_child_u8),
      ]);

      // Explicit little-endian uint16 decode via DataView
      const view = new DataView(actinBuf);
      const rawActin = new Uint16Array(PIXELS);
      for (let i = 0; i < PIXELS; i++) {
        rawActin[i] = view.getUint16(i * 2, true);
      }

      const parentLabels = new Uint8Array(parentBuf);
      const childLabels = new Uint8Array(childBuf);

      // Independently verify exact parent -> child delta (2,000 pixels, all 1 -> 0)
      let changed = 0;
      for (let i = 0; i < PIXELS; i++) {
        if (parentLabels[i] !== childLabels[i]) {
          if (parentLabels[i] !== 1 || childLabels[i] !== 0) {
            throw new Error('Unexpected revision pixel mutation');
          }
          changed++;
        }
      }
      if (changed !== manifest.revisions.child.changed_pixels) {
        throw new Error('Changed pixel count differs from manifest');
      }

      // Compute exact raw mask statistics directly from the uint16 source array
      function computeStats(labelArr, expectedList) {
        const map = new Map();
        for (const item of expectedList) {
          let count = 0;
          let sum = 0;
          for (let i = 0; i < PIXELS; i++) {
            if (labelArr[i] === item.label) {
              count++;
              sum += rawActin[i];
            }
          }
          if (count !== item.pixels || sum !== item.sum_raw) {
            throw new Error(`Raw verification mismatch on object ${item.label}`);
          }
          map.set(item.label, {
            ...item,
            verifiedPixels: count,
            verifiedSum: sum,
            verifiedMean: sum / count,
          });
        }
        return map;
      }

      const parentStats = computeStats(parentLabels, manifest.revisions.parent.objects);
      const childStats = computeStats(childLabels, manifest.revisions.child.objects);

      return {
        manifest,
        rawActin,
        parentLabels,
        childLabels,
        parentStats,
        childStats,
      };
    })();
    return studyPromise;
  }

  /* -----------------------------------------------------------------------
   * Interactive A: Display Contrast vs. Raw 16-bit Measurement Invariance
   * ----------------------------------------------------------------------- */
  function initRawMeasurementLab() {
    const root = document.getElementById('cross-channel');
    const canvas = document.getElementById('raw-actin-canvas');
    const fallbackImg = document.getElementById('measurement-actin-fallback');
    const overlayFallback = document.getElementById('measurement-mask');
    const hoverOverlay = document.getElementById('measurement-hover-mask');
    const labelsSelected = document.getElementById('labels-selected-mask');
    const labelsHover = document.getElementById('labels-hover-mask');
    const labelsWell = document.getElementById('measurement-labels-well');
    const actinWell = document.getElementById('measurement-actin-well');
    const pillsHost = document.getElementById('measurement-pills');
    const lowSlider = document.getElementById('raw-win-low');
    const highSlider = document.getElementById('raw-win-high');
    const lowOut = document.getElementById('raw-win-low-val');
    const highOut = document.getElementById('raw-win-high-val');
    const resetBtn = document.getElementById('raw-win-reset');
    const probeCoordEl = document.getElementById('raw-probe-coord');
    const probeDisplayEl = document.getElementById('raw-probe-display');
    const probeRawEl = document.getElementById('raw-probe-raw');
    const maskMeanEl = document.getElementById('raw-mask-mean');
    const readoutEl = document.getElementById('measurement-readout');
    const probeRing = document.getElementById('raw-probe-ring');
    const controlsWrap = document.getElementById('raw-window-controls');

    if (!root || !canvas || !pillsHost || !readoutEl) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let activated = false;
    async function boot() {
      if (activated) return;
      activated = true;
      try {
        const { manifest, rawActin, parentLabels, parentStats } = await loadVerifiedStudy();
        const observations = manifest.revisions.parent.objects;
        const [defLow, defHigh] = manifest.source.default_display_window;

        let winLow = defLow;
        let winHigh = defHigh;
        let selectedId = 4;
        let hoverId = 0;
        let probeX = 128;
        let probeY = 128;

        // Place initial probe inside object 4 centroid
        const obj4 = parentStats.get(4);
        if (obj4) {
          probeX = Math.max(0, Math.min(255, Math.round(obj4.centroid_px[0])));
          probeY = Math.max(0, Math.min(255, Math.round(obj4.centroid_px[1])));
        }

        const maskImages = new Map();
        await Promise.all(
          observations.map(async row => {
            const img = new Image();
            img.src = `media/measurement/object-${row.label}.png`;
            await img.decode();
            maskImages.set(row.label, img);
          })
        );

        const imgData = ctx.createImageData(DIM, DIM);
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
          btn.setAttribute('aria-label', `Cell ${row.label}`);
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

        function paintActin() {
          const out = imgData.data;
          const selectedRow = parentStats.get(selectedId);
          const [sr, sg, sb] = hexToRgb(selectedRow?.color || '#66cbb9');

          for (let y = 0; y < DIM; y++) {
            const rowOff = y * DIM;
            for (let x = 0; x < DIM; x++) {
              const i = rowOff + x;
              const p = i * 4;
              const byte = linearWindowByte(rawActin[i], winLow, winHigh);
              let r = byte;
              let g = byte;
              let b = byte;

              if (parentLabels[i] === selectedId) {
                if (isInnerBoundary(parentLabels, x, y, selectedId)) {
                  r = 130;
                  g = 255;
                  b = 210;
                } else {
                  r = Math.round(byte * 0.84 + sr * 0.16);
                  g = Math.round(byte * 0.84 + sg * 0.16);
                  b = Math.round(byte * 0.84 + sb * 0.16);
                }
              } else if (hoverId && hoverId !== selectedId && parentLabels[i] === hoverId && isInnerBoundary(parentLabels, x, y, hoverId)) {
                r = 255;
                g = 255;
                b = 255;
              }
              out[p] = r;
              out[p + 1] = g;
              out[p + 2] = b;
              out[p + 3] = 255;
            }
          }
          ctx.putImageData(imgData, 0, 0);
        }

        function updateReadouts() {
          const row = parentStats.get(selectedId);
          const idx = probeY * DIM + probeX;
          const rawVal = rawActin[idx];
          const dispVal = linearWindowByte(rawVal, winLow, winHigh);

          if (lowOut) lowOut.textContent = String(winLow);
          if (highOut) highOut.textContent = String(winHigh);
          if (probeCoordEl) probeCoordEl.textContent = `X ${probeX}, Y ${probeY}`;
          if (probeDisplayEl) probeDisplayEl.textContent = `${dispVal} / 255`;
          if (probeRawEl) probeRawEl.textContent = `${rawVal.toLocaleString('en-US')} counts`;
          if (maskMeanEl && row) maskMeanEl.textContent = `${row.verifiedMean.toFixed(2)} counts`;

          if (probeRing) {
            probeRing.hidden = false;
            probeRing.style.left = `${((probeX + 0.5) / DIM) * 100}%`;
            probeRing.style.top = `${((probeY + 0.5) / DIM) * 100}%`;
          }

          if (row) {
            const strong = document.createElement('strong');
            strong.textContent = `Cell ${row.label}`;
            readoutEl.replaceChildren(
              strong,
              ` averages ${row.verifiedMean.toFixed(2)} raw intensity counts across ${row.verifiedPixels.toLocaleString('en-US')} pixels.`,
              row.touches_crop_edge ? ' This cell touches the edge of the crop.' : ' This cell sits fully inside the crop.'
            );
          }

          if (labelsSelected && maskImages.has(selectedId)) {
            labelsSelected.src = maskImages.get(selectedId).src;
          }
          if (overlayFallback && maskImages.has(selectedId)) {
            overlayFallback.src = maskImages.get(selectedId).src;
            overlayFallback.alt = `Object ${selectedId} overlaid on the measurement channel`;
          }
          for (const btn of pillButtons) {
            const isActive = Number(btn.dataset.maskId) === selectedId;
            btn.setAttribute('aria-checked', String(isActive));
            btn.tabIndex = isActive ? 0 : -1;
          }
        }

        function setHover(labelId) {
          hoverId = labelId;
          const show = labelId && labelId !== selectedId && maskImages.has(labelId);
          if (labelsHover) {
            if (show) {
              labelsHover.src = maskImages.get(labelId).src;
              labelsHover.classList.add('is-visible');
            } else {
              labelsHover.classList.remove('is-visible');
            }
          }
          if (hoverOverlay) {
            hoverOverlay.classList.remove('is-visible');
          }
          paintActin();
        }

        function selectMask(labelId) {
          if (!parentStats.has(labelId)) return;
          selectedId = labelId;
          const row = parentStats.get(labelId);
          probeX = Math.max(0, Math.min(255, Math.round(row.centroid_px[0])));
          probeY = Math.max(0, Math.min(255, Math.round(row.centroid_px[1])));
          paintActin();
          updateReadouts();
        }

        function coordFromEvent(el, event) {
          const rect = el.getBoundingClientRect();
          const x = Math.max(0, Math.min(DIM - 1, Math.floor(((event.clientX - rect.left) / rect.width) * DIM)));
          const y = Math.max(0, Math.min(DIM - 1, Math.floor(((event.clientY - rect.top) / rect.height) * DIM)));
          return [x, y];
        }

        if (lowSlider) {
          lowSlider.disabled = false;
          lowSlider.value = String(winLow);
          lowSlider.addEventListener('input', () => {
            winLow = Number(lowSlider.value);
            if (winLow >= winHigh - 20) {
              winHigh = Math.min(1494, winLow + 20);
              if (highSlider) highSlider.value = String(winHigh);
            }
            paintActin();
            updateReadouts();
          });
        }
        if (highSlider) {
          highSlider.disabled = false;
          highSlider.value = String(winHigh);
          highSlider.addEventListener('input', () => {
            winHigh = Number(highSlider.value);
            if (winHigh <= winLow + 20) {
              winLow = Math.max(450, winHigh - 20);
              if (lowSlider) lowSlider.value = String(winLow);
            }
            paintActin();
            updateReadouts();
          });
        }
        if (resetBtn) {
          resetBtn.disabled = false;
          resetBtn.addEventListener('click', () => {
            winLow = defLow;
            winHigh = defHigh;
            if (lowSlider) lowSlider.value = String(winLow);
            if (highSlider) highSlider.value = String(winHigh);
            paintActin();
            updateReadouts();
          });
        }

        if (labelsWell) {
          labelsWell.classList.add('is-interactive');
          labelsWell.addEventListener('pointermove', event => {
            const [x, y] = coordFromEvent(labelsWell, event);
            const hit = parentLabels[y * DIM + x];
            labelsWell.style.cursor = hit ? 'pointer' : 'default';
            setHover(hit);
          });
          labelsWell.addEventListener('pointerleave', () => setHover(0));
          labelsWell.addEventListener('click', event => {
            const [x, y] = coordFromEvent(labelsWell, event);
            const hit = parentLabels[y * DIM + x];
            if (hit) selectMask(hit);
          });
        }

        if (actinWell) {
          actinWell.classList.add('is-interactive');
          actinWell.addEventListener('pointermove', event => {
            const [x, y] = coordFromEvent(actinWell, event);
            probeX = x;
            probeY = y;
            const hit = parentLabels[y * DIM + x];
            setHover(hit);
            updateReadouts();
          });
          actinWell.addEventListener('pointerleave', () => setHover(0));
          actinWell.addEventListener('click', event => {
            const [x, y] = coordFromEvent(actinWell, event);
            probeX = x;
            probeY = y;
            const hit = parentLabels[y * DIM + x];
            if (hit) selectMask(hit);
            else updateReadouts();
          });
          actinWell.addEventListener('keydown', event => {
            const step = event.shiftKey ? 10 : 1;
            if (event.key === 'ArrowRight') probeX = Math.min(DIM - 1, probeX + step);
            else if (event.key === 'ArrowLeft') probeX = Math.max(0, probeX - step);
            else if (event.key === 'ArrowDown') probeY = Math.min(DIM - 1, probeY + step);
            else if (event.key === 'ArrowUp') probeY = Math.max(0, probeY - step);
            else return;
            event.preventDefault();
            updateReadouts();
          });
        }

        // Reveal verified live canvas and hide static fallback overlays
        if (fallbackImg) fallbackImg.hidden = true;
        if (overlayFallback) overlayFallback.hidden = true;
        canvas.hidden = false;
        if (controlsWrap) controlsWrap.hidden = false;
        root.dataset.rawState = 'ready';
        paintActin();
        updateReadouts();
      } catch {
        root.dataset.rawState = 'fallback';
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
        { rootMargin: '260px 0px' }
      );
      obs.observe(root);
    } else {
      boot();
    }
  }

  /* -----------------------------------------------------------------------
   * Interactive B: Parent (6 masks) vs. Edited Child (5 masks) Revision Diff
   * ----------------------------------------------------------------------- */
  function initRevisionDiffLab() {
    const root = document.getElementById('revision-diff');
    const canvas = document.getElementById('rev-canvas');
    const overlaySvg = document.getElementById('rev-svg');
    const buttons = Array.from(document.querySelectorAll('[data-rev-mode]'));
    const countCell = document.getElementById('rev-stat-count');
    const meanCell = document.getElementById('rev-stat-mean');
    const nnCell = document.getElementById('rev-stat-nn');
    const distCell = document.getElementById('rev-stat-dist');
    const deltaCell = document.getElementById('rev-stat-delta');
    const statusLine = document.getElementById('rev-status-line');

    if (!root || !canvas || !overlaySvg || !buttons.length) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let activated = false;
    async function boot() {
      if (activated) return;
      activated = true;
      try {
        const { manifest, parentLabels, childLabels, parentStats, childStats } = await loadVerifiedStudy();
        const bgImg = new Image();
        bgImg.src = 'media/measurement/membrane.webp';
        await bgImg.decode();

        const bgCanvas = document.createElement('canvas');
        bgCanvas.width = DIM;
        bgCanvas.height = DIM;
        const bgCtx = bgCanvas.getContext('2d', { willReadFrequently: true });
        bgCtx.drawImage(bgImg, 0, 0, DIM, DIM);
        const bgPixels = bgCtx.getImageData(0, 0, DIM, DIM).data;

        const outData = ctx.createImageData(DIM, DIM);
        const colorLut = new Map();
        for (const obj of manifest.revisions.parent.objects) {
          colorLut.set(obj.label, hexToRgb(obj.color));
        }

        let mode = 'parent';

        function drawMode() {
          const out = outData.data;
          const activeLabels = mode === 'child' ? childLabels : parentLabels;

          for (let y = 0; y < DIM; y++) {
            const rowOff = y * DIM;
            for (let x = 0; x < DIM; x++) {
              const i = rowOff + x;
              const p = i * 4;
              const br = bgPixels[p];
              const bg = bgPixels[p + 1];
              const bb = bgPixels[p + 2];

              if (mode === 'diff') {
                if (parentLabels[i] !== childLabels[i]) {
                  // Highlight the exact 2,000 pixels removed (Label 1 -> background)
                  const edge = isInnerBoundary(parentLabels, x, y, 1);
                  out[p] = edge ? 255 : Math.round(br * 0.35 + 230 * 0.65);
                  out[p + 1] = edge ? 185 : Math.round(bg * 0.35 + 95 * 0.65);
                  out[p + 2] = edge ? 140 : Math.round(bb * 0.35 + 65 * 0.65);
                } else if (childLabels[i] > 0 && isInnerBoundary(childLabels, x, y, childLabels[i])) {
                  out[p] = Math.round(br * 0.6 + 150 * 0.4);
                  out[p + 1] = Math.round(bg * 0.6 + 170 * 0.4);
                  out[p + 2] = Math.round(bb * 0.6 + 165 * 0.4);
                } else {
                  out[p] = Math.round(br * 0.72);
                  out[p + 1] = Math.round(bg * 0.72);
                  out[p + 2] = Math.round(bb * 0.72);
                }
              } else {
                const id = activeLabels[i];
                if (id > 0) {
                  const [cr, cg, cb] = colorLut.get(id) || [95, 194, 177];
                  const edge = isInnerBoundary(activeLabels, x, y, id);
                  const alpha = edge ? 0.92 : id === 2 ? 0.34 : 0.24;
                  out[p] = Math.round(br * (1 - alpha) + cr * alpha);
                  out[p + 1] = Math.round(bg * (1 - alpha) + cg * alpha);
                  out[p + 2] = Math.round(bb * (1 - alpha) + cb * alpha);
                } else {
                  out[p] = br;
                  out[p + 1] = bg;
                  out[p + 2] = bb;
                }
              }
              out[p + 3] = 255;
            }
          }
          ctx.putImageData(outData, 0, 0);

          // Draw registered SVG nearest-neighbor vector for Object 2
          overlaySvg.replaceChildren();
          const stats = mode === 'child' ? childStats : parentStats;
          const obj2 = stats.get(2);
          const nnObj = obj2 ? stats.get(obj2.nearest_neighbor) : null;

          if (mode !== 'diff' && obj2 && nnObj) {
            const line = document.createElementNS(SVG_NS, 'line');
            line.setAttribute('x1', String(obj2.centroid_px[0]));
            line.setAttribute('y1', String(obj2.centroid_px[1]));
            line.setAttribute('x2', String(nnObj.centroid_px[0]));
            line.setAttribute('y2', String(nnObj.centroid_px[1]));
            line.setAttribute('stroke', '#ffffff');
            line.setAttribute('stroke-width', '2.2');
            line.setAttribute('stroke-dasharray', '4 3');
            overlaySvg.appendChild(line);

            for (const pt of [obj2, nnObj]) {
              const dot = document.createElementNS(SVG_NS, 'circle');
              dot.setAttribute('cx', String(pt.centroid_px[0]));
              dot.setAttribute('cy', String(pt.centroid_px[1]));
              dot.setAttribute('r', '4.2');
              dot.setAttribute('fill', '#ffffff');
              dot.setAttribute('stroke', '#090b0d');
              dot.setAttribute('stroke-width', '1.6');
              overlaySvg.appendChild(dot);
            }
          }

          const obj2Parent = parentStats.get(2);
          const obj2Child = childStats.get(2);
          if (mode === 'parent') {
            if (countCell) countCell.textContent = '6 cells';
            if (meanCell) meanCell.textContent = `${obj2Parent.verifiedMean.toFixed(2)} counts`;
            if (nnCell) nnCell.textContent = `Cell ${obj2Parent.nearest_neighbor}`;
            if (distCell) distCell.textContent = `${obj2Parent.nearest_distance_um.toFixed(2)} µm`;
            if (deltaCell) deltaCell.textContent = 'Original model output';
            if (statusLine) statusLine.textContent = 'Original segmentation (6 cells). Cell 2 is closest to partial Cell 1 at the edge (8.90 µm away).';
          } else if (mode === 'child') {
            if (countCell) countCell.textContent = '5 cells';
            if (meanCell) meanCell.textContent = `${obj2Child.verifiedMean.toFixed(2)} counts`;
            if (nnCell) nnCell.textContent = `Cell ${obj2Child.nearest_neighbor}`;
            if (distCell) distCell.textContent = `${obj2Child.nearest_distance_um.toFixed(2)} µm`;
            if (deltaCell) deltaCell.textContent = '2,000 pixels removed (Cell 1)';
            if (statusLine) statusLine.textContent = 'After removing edge Cell 1 (5 cells left). Cell 2 keeps its exact 736.60 raw intensity average, while its closest neighbor becomes Cell 3 at 11.81 µm.';
          } else {
            if (countCell) countCell.textContent = '6 → 5 cells';
            if (meanCell) meanCell.textContent = '736.60 (unchanged)';
            if (nnCell) nnCell.textContent = 'Cell 1 → Cell 3';
            if (distCell) distCell.textContent = '8.90 → 11.81 µm';
            if (deltaCell) deltaCell.textContent = '2,000 edited pixels';
            if (statusLine) statusLine.textContent = 'Highlighted in warm coral: the exact 2,000 pixels removed from the edge cell between the original and edited versions.';
          }

          buttons.forEach(btn => {
            btn.setAttribute('aria-pressed', String(btn.dataset.revMode === mode));
          });
        }

        buttons.forEach(btn => {
          btn.disabled = false;
          btn.addEventListener('click', () => {
            mode = btn.dataset.revMode || 'parent';
            drawMode();
          });
        });

        canvas.hidden = false;
        const revFallback = document.getElementById('rev-fallback-img');
        if (revFallback) revFallback.hidden = true;
        root.dataset.revisionState = 'ready';
        drawMode();
      } catch {
        root.dataset.revisionState = 'fallback';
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
        { rootMargin: '260px 0px' }
      );
      obs.observe(root);
    } else {
      boot();
    }
  }

  document.addEventListener('DOMContentLoaded', () => {
    initRawMeasurementLab();
    initRevisionDiffLab();
  });
})();
