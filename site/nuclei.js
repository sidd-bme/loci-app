/* Saved native predictions. The link between models is one image pixel, never an object ID. */
(() => {
  'use strict';
  const lab = document.querySelector('.nucleus-lab');
  if (!lab) return;
  const find = s => lab.querySelector(s);
  const width = 696, height = 520, side = 92;
  const names = ['focus', 'compact'];
  const colours = [[115,237,213], [255,188,147]];
  const probe = find('.probe');
  const frame = find('.sample-frame');
  const status = find('.probe-error');
  const image = find('.nucleus-stage img');
  const overlay = find('.nucleus-stage canvas').getContext('2d');
  const crops = [...lab.querySelectorAll('.probe-result canvas')].map(c => c.getContext('2d'));
  const rows = find('tbody').rows;
  const presets = { '01': [349,300], '24': [240,418] };
  const cache = new Map();
  let field, x, y, request = 0;

  function loadImage(src) {
    const img = new Image();
    img.src = src;
    return img.decode().then(() => {
      if (img.naturalWidth !== width || img.naturalHeight !== height) throw Error('Different image grid');
      return img;
    });
  }

  async function loadModel(prefix, i, fieldCode) {
    const response = await fetch(prefix + '.json');
    if (!response.ok) throw Error('Prediction unavailable');
    const record = await response.json();
    const {objects} = record;
    if (record.field !== fieldCode || record.width !== width || record.height !== height ||
        record.model.toLowerCase() !== 'loci nuclei ' + names[i]) throw Error('Different model or grid');
    const layer = document.createElement('canvas');
    layer.width = width;
    layer.height = height;
    const ctx = layer.getContext('2d');
    const raw = ctx.createImageData(width, height);
    const pixels = raw.data;
    // Use the saved label grid directly. Canvas colour conversions and privacy
    // rounding can alter IDs read back from a greyscale display image.
    const ids = new Uint8Array(width * height);
    const anchor = new Map();
    if (!Array.isArray(objects) || !objects.length || objects.length > 255) throw Error('Invalid label count');
    objects.forEach(({id, area, sum, cx, cy, runs}, index) => {
      if (id !== index + 1 || !Number.isSafeInteger(sum) || sum < 0 || sum > area * 65535 ||
          !Number.isFinite(cx) || cx < 0 || cx >= width || !Number.isFinite(cy) || cy < 0 || cy >= height ||
          !Array.isArray(runs) || !runs.length || runs.length % 2)
        throw Error('Inconsistent measurement');
      let size = 0, nearest = Infinity;
      // Pairs of start offset and length on the row-major, original 696 × 520 grid.
      for (let j = 0; j < runs.length; j += 2) {
        const from = runs[j], length = runs[j+1];
        if (!Number.isInteger(from) || from < 0 || !Number.isInteger(length) ||
            length < 1 || from + length > ids.length) throw Error('Invalid outline');
        for (let p = from; p < from + length; p++) {
          if (ids[p]) throw Error('Overlapping labels');
          ids[p] = id;
          // Use the nearest member pixel if a centroid falls outside a concave object.
          const distance = (p % width + .5 - cx) ** 2 + (Math.floor(p / width) + .5 - cy) ** 2;
          if (distance < nearest) { nearest = distance; anchor.set(id, p); }
        }
        size += length;
      }
      if (size !== area || !anchor.has(id)) throw Error('Inconsistent area');
    });
    for (let p = 0; p < ids.length; p++) {
      const id = ids[p];
      if (!id) continue;
      const edge = p % width === 0 || (p+1) % width === 0 || ids[p-1] !== id ||
        ids[p+1] !== id || ids[p-width] !== id || ids[p+width] !== id;
      if (edge) {
        pixels.set(colours[i], p * 4);
        pixels[p * 4 + 3] = 255;
      }
    }
    ctx.putImageData(raw, 0, 0);
    return {objects, ids, layer, anchor};
  }

  // Split any run that crosses a row boundary before drawing it. The
  // canvas clips the same geometry to the field and each registered crop.
  function shade(ctx, obj, index, left, top, opacity) {
    ctx.fillStyle = 'rgba(' + colours[index].join(',') + ',' + opacity + ')';
    for (let j = 0; j < obj.runs.length; j += 2) {
      let start = obj.runs[j];
      const end = start + obj.runs[j+1];
      while (start < end) {
        const col = start % width;
        const n = Math.min(width - col, end - start);
        ctx.fillRect(col - left, Math.floor(start / width) - top, n, 1);
        start += n;
      }
    }
  }

  function display(px, py, instant = false) {
    x = Math.max(0, Math.min(width-1, Math.floor(px)));
    y = Math.max(0, Math.min(height-1, Math.floor(py)));
    const left = x - side / 2, top = y - side / 2;
    const i = lab.dataset.layer === 'compact' ? 1 : 0;
    const model = field.models[i];
    const p = y * width + x;
    const selected = model.ids[p];
    const count = model.objects.length;
    overlay.clearRect(0, 0, width, height);
    if (lab.dataset.layer !== 'image') {
      overlay.drawImage(model.layer, 0, 0);
      if (selected) shade(overlay, model.objects[selected-1], i, 0, 0, .27);
    }
    const desc = [];
    crops[0].clearRect(0, 0, side, side);
    crops[0].drawImage(field.source, -left, -top);
    field.models.forEach(({objects, ids, layer}, n) => {
      const obj = objects[ids[p]-1];
      const ctx = crops[n+1];
      ctx.clearRect(0, 0, side, side);
      ctx.drawImage(field.source, -left, -top);
      ctx.drawImage(layer, -left, -top);
      if (obj) shade(ctx, obj, n, left, top, .32);
      const mean = obj && (obj.sum / obj.area).toFixed(2);
      rows[0].cells[n+1].textContent = obj ? obj.area.toLocaleString('en-US') : '—';
      rows[1].cells[n+1].textContent = mean ?? '—';
      desc.push((n ? 'Compact' : 'Focus') + (obj ? ', area ' + obj.area + ' square pixels, mean signal ' + mean : ', no prediction here'));
    });
    frame.style.transitionDuration = instant ? '0s' : '';
    frame.style.transform = 'translate(' + left / side * 100 + '%, ' + top / side * 100 + '%)';
    probe.setAttribute('aria-valuenow', selected);
    probe.setAttribute('aria-valuemax', count);
    probe.setAttribute('aria-valuetext', selected ? 'Prediction ' + selected + ' of ' + count : 'No prediction here');
    const summary = find('#probe-total');
    summary.textContent = '';
    const total = document.createElement('strong');
    total.textContent = lab.dataset.layer === 'image' ? 'U2OS' : (i ? 'Compact' : 'Focus');
    const description = selected ? count + ' predicted nuclei' : 'No outline here';
    summary.append(total, ' / ', lab.dataset.layer === 'image' ? 'Hoechst' : description);
    find('#probe-description').textContent = 'Field ' + field.code + '. ' + desc.join('. ');
  }

  async function choose(code) {
    const ticket = ++request;
    const path = 'media/nuclei/' + code + '-';
    status.hidden = true;
    lab.setAttribute('aria-busy', 'true');
    if (!cache.has(code)) cache.set(code, Promise.all([
      loadImage(path+'input.png'), ...names.map((name, i) => loadModel(path+name, i, code))
    ]));
    try {
      const [source,...models] = await cache.get(code);
      if (ticket !== request) return;
      field = {code, source, models};
      image.src = source.src;
      image.alt = 'Field ' + code + ' of Hoechst-stained U2OS nuclei in fluorescence microscopy.';
      for (const button of lab.querySelectorAll('[data-field]')) {
        button.setAttribute('aria-pressed', button.dataset.field === code);
      }
      lab.removeAttribute('data-failed');
      for (const item of lab.querySelectorAll('[inert]')) item.inert = false;
      probe.hidden = frame.hidden = false;
      find('.probe-compare').firstChild.nodeValue = code === '01' ? 'Compare a cluster ' : 'Return to the pair ';
      display(...presets[code], true);
    } catch {
      cache.delete(code);
      if (ticket !== request) return;
      if (!field) lab.setAttribute('data-failed', '');
      status.hidden = false;
      status.textContent = field ? 'That field couldn’t load. The previous image and results are still shown.' :
        'Only the original image is available. Reload to try the comparison again.';
    } finally {
      if (ticket === request) lab.removeAttribute('aria-busy');
    }
  }

  function step(by) {
    const model = field.models[lab.dataset.layer === 'compact' ? 1 : 0];
    const id = model.ids[y*width+x];
    const last = model.objects.length;
    const target = by === 'Home' ? 1 : by === 'End' ? last :
      ((id || (by > 0 ? 0 : 1)) - 1 + by + last) % last + 1;
    const p = model.anchor.get(target);
    display(p % width, Math.floor(p / width));
  }
  probe.addEventListener('keydown', e => {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    const by = {ArrowUp:1,ArrowRight:1,ArrowLeft:-1,ArrowDown:-1,Home:'Home',End:'End'}[e.key];
    if (!by) return;
    e.preventDefault();
    step(by);
  });
  for (const button of lab.querySelectorAll('[data-step]')) {
    button.addEventListener('click', () => step(Number(button.dataset.step)));
  }
  for (const button of lab.querySelectorAll('[data-field]')) {
    button.addEventListener('click', () => choose(button.dataset.field));
  }
  for (const button of lab.querySelectorAll('[data-view]')) {
    button.addEventListener('click', () => {
      lab.dataset.layer = button.dataset.view;
      for (const choice of lab.querySelectorAll('[data-view]')) choice.setAttribute('aria-pressed', choice === button);
      display(x, y);
    });
  }
  find('.probe-compare').addEventListener('click', () => choose(field.code === '01' ? '24' : '01'));
  const place = (e, drag) => {
    const box = probe.getBoundingClientRect();
    display((e.clientX-box.left)/box.width*width, (e.clientY-box.top)/box.height*height, drag);
  };
  let pointer;
  probe.addEventListener('pointerdown', e => {
    if (!e.isPrimary || e.button !== 0) return;
    pointer = e.pointerId;
    probe.setPointerCapture(pointer);
  });
  probe.addEventListener('pointermove', e => { if (e.pointerId === pointer) place(e, true); });
  probe.addEventListener('pointerup', e => {
    if (e.pointerId === pointer) place(e, false);
    pointer = null;
  });
  probe.addEventListener('lostpointercapture', () => { pointer = null; });
  probe.addEventListener('pointercancel', () => { pointer = null; });
  const observer = new IntersectionObserver(entries => {
    if (!entries.some(entry => entry.isIntersecting)) return;
    observer.disconnect();
    choose('01');
  }, {rootMargin: '650px'});
  observer.observe(lab);
})();
