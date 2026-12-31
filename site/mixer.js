// Three registered display panels from the published Loci figure. All work
// is on display bytes. The recorded fluorescence measurements stay separate.
(() => {
  'use strict';
  const root = document.querySelector('.mix');
  const find = selector => root.querySelector(selector);
  const bench = find('.mix-panel');
  const tracks = find('.mix-tracks');
  const pet = find('.mix-pet');
  const run = find('.mix-run');
  const reset = find('.mix-restore');
  const image = find('.mix-field');
  const canvas = image.querySelector('canvas');
  const ctx = canvas.getContext('2d', {alpha:false});
  const dialog = find('dialog');
  const quiet = matchMedia('(prefers-reduced-motion: reduce), (forced-colors: active)');
  const save = navigator.connection?.saveData;
  const rows = Array.from(tracks.children, el => {
    const swatch = el.querySelector('[type=color]');
    return {el, swatch, hex:el.querySelector('[type=text]'), slider:el.querySelector('[type=range]'),
      percent:el.querySelector('.mix-percent'), tint:swatch.defaultValue};
  });
  let auto = !save && !quiet.matches;
  let layers, frame = 0, elapsed = 0, previous = 0, visible = false, running = false;
  const wash = ['#ffa453','#2bdfff','#ae64ff'];
  const opacity = [67,68,82];
  const step = 4000;

  function recolour(row, colour) {
    row.swatch.value = colour;
    row.hex.value = colour.slice(1).toUpperCase();
    row.el.style.setProperty('--tone', colour);
    const layer = row.layer;
    layer.globalCompositeOperation = 'copy';
    layer.drawImage(row.source,0,0);
    layer.globalCompositeOperation = 'multiply';
    layer.fillStyle = colour;
    layer.fillRect(0,0,canvas.width,canvas.height);
  }
  function fade(row, value) {
    row.slider.value = value;
    row.el.style.setProperty('--pct', value / 100);
    row.percent.textContent = value + '%';
    row.slider.setAttribute('aria-valuetext', row.percent.textContent);
  }
  function paint() {
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'copy';
    if (rows.every(r => r.swatch.value === r.tint && r.slider.value === '100')) {
      ctx.drawImage(layers[3],0,0);
      return;
    }
    ctx.fillStyle = 'black';
    ctx.fillRect(0,0,canvas.width,canvas.height);
    ctx.globalCompositeOperation = 'lighter';
    for (const row of rows) {
      ctx.globalAlpha = Number(row.slider.value) / 100;
      ctx.drawImage(row.layer.canvas,0,0);
    }
  }
  function stop() {
    auto = running = false;
    previous = 0;
    cancelAnimationFrame(frame);
    frame = 0;
    pet.hidden = true;
    root.removeAttribute('data-directing');
    for (const row of rows) {
      delete row.el.dataset.act;
      row.hex.value = row.swatch.value.slice(1).toUpperCase();
    }
    run.querySelector('span').textContent = 'Watch again';
  }
  function restore() {
    stop();
    for (const row of rows) {
      recolour(row, row.tint);
      fade(row, 100);
    }
    paint();
  }

  // Use the actual control rectangles. Re-measure only when the panel is
  // resized, so a colour change or a frame of travel never forces layout.
  let route;
  function measure() {
    const bounds = bench.getBoundingClientRect();
    const knob = parseFloat(getComputedStyle(bench).getPropertyValue('--knob'));
    const position = (element, t = .5, inset = 0) => {
      const {left,top,width,height} = element.getBoundingClientRect();
      return [left - bounds.left + inset + (width - 2 * inset) * t, top - bounds.top + height / 2];
    };
    route = rows.map((r,i) => ({
      pick: position(r.swatch), type: position(r.hex.parentElement,.02),
      start: position(r.slider,opacity[i]/100,knob/2), end: position(r.slider,1,knob/2),
    }));
    route.width = bounds.width;
    route.origin = position(find('.mix-head strong'));
  }
  new ResizeObserver(measure).observe(bench);

  const limit = t => Math.min(1, Math.max(0, t));
  const ease = t => (1 - Math.cos(Math.PI * limit(t))) / 2;
  const stems = pet.querySelectorAll('svg > path');
  const body = pet.querySelector('.guide-body');
  const tap = pet.querySelector('.guide-touch');
  let lastPhase, lastX;
  function fly(from, to, t, arch = 0) {
    const f = ease(t);
    const x = from[0] + (to[0] - from[0]) * f;
    const y = from[1] + (to[1] - from[1]) * f - arch * Math.sin(f * Math.PI);
    const shift = -37 * ease((x / route.width - .1) / .8);
    const bob = Math.sin(elapsed / 237);
    const bank = Math.max(-15,Math.min(15,(x - lastX) * .95));
    pet.style.transform = 'translate3d(' + x + 'px,' + y + 'px,0)';
    body.style.transform = 'translate(' + shift + 'px,' + bob + 'px) rotate(' + bank + 'deg)';
    for (const path of stems) path.setAttribute('d', 'M0 -4L' + (shift + 18.5) + ' -12');
    lastX = x;
  }
  function action(row, name) {
    if (lastPhase === name) return;
    lastPhase = name;
    for (const r of rows) delete r.el.dataset.act;
    row.el.dataset.act = name;
    if (name === 'pick' || name === 'slide' || name === 'type') {
      tap.animate([{opacity:.9,transform:'scale(.9)'},{opacity:0,transform:'scale(2.25)'}],
        {duration:410,easing:'ease-out'});
    }
  }
  function perform(now) {
    frame = 0;
    if (previous) elapsed += Math.min(80, now - previous);
    previous = now;
    if (elapsed >= step * rows.length) return restore();
    const i = Math.floor(elapsed / step), row = rows[i], t = elapsed % step;
    const p = route[i];
    if (t < 710) {
      fly(i ? route[i-1].end : route.origin, p.pick, t/610, 21);
      action(row,t < 560 ? 'approach' : 'pick');
    } else if (t < 1320) {
      fly(p.pick,p.type,(t-760)/520,19);
      action(row,t < 760 ? 'pick' : 'reach');
    } else if (t < 2200) {
      action(row,'type');
      fly(p.type,p.type,1);
      const code = row.tint.slice(1).toUpperCase();
      const typed = code.slice(0, Math.floor((t-1320)/112));
      if (row.hex.value !== typed) row.hex.value = typed;
      if (typed === code && row.swatch.value !== row.tint) {
        recolour(row,row.tint);
        paint();
      }
    } else if (t < 2830) {
      action(row,'reach');
      fly(p.type,p.start,(t-2200)/600,12);
    } else {
      action(row,'slide');
      const value = Math.round(opacity[i] + (100-opacity[i]) * ease((t-2970)/810));
      if (value !== Number(row.slider.value)) {
        fade(row,value);
        paint();
      }
      // Match native range rounding even when the track is only 180px wide.
      const x = p.start[0] + (p.end[0]-p.start[0]) * (value-opacity[i]) / (100-opacity[i]);
      fly([x,p.end[1]],[x,p.end[1]],1);
    }
    frame = requestAnimationFrame(perform);
  }
  function sync() {
    if (!running) return;
    if (quiet.matches) return restore();
    pet.hidden = !visible || document.hidden || !!document.querySelector('dialog[open]');
    if (pet.hidden) {
      cancelAnimationFrame(frame);
      frame = previous = 0;
    } else if (!frame) {
      measure();
      frame = requestAnimationFrame(perform);
    }
  }
  function start() {
    elapsed = previous = 0;
    auto = false;
    running = true;
    lastX = route.origin[0];
    lastPhase = '';
    root.setAttribute('data-directing','');
    run.querySelector('span').textContent = 'Take over';
    rows.forEach((r,i) => { recolour(r,wash[i]); fade(r,opacity[i]); });
    paint();
    sync();
  }
  const takeOver = () => { auto = false; if (running) stop(); };
  tracks.addEventListener('pointerdown', takeOver, {capture:true});
  tracks.addEventListener('focusin', takeOver);
  for (const row of rows) {
    row.slider.addEventListener('input', () => {
      takeOver();
      fade(row,Number(row.slider.value));
      paint();
    });
    row.swatch.addEventListener('input', () => {
      takeOver();
      recolour(row,row.swatch.value);
      paint();
    });
    const revert = () => { row.hex.value = row.swatch.value.slice(1).toUpperCase(); };
    row.hex.addEventListener('input', () => {
      const value = row.hex.value.trim().replace(/^#/,'');
      takeOver();
      if (/^[0-9a-f]{6}$/i.test(value)) {
        recolour(row,'#'+value);
        paint();
      }
    });
    row.hex.addEventListener('focus', () => row.hex.select());
    row.hex.addEventListener('blur', revert);
    row.hex.addEventListener('keydown', e => {
      if (e.key === 'Escape' || e.key === 'Enter') { revert(); row.hex.select(); }
    });
  }
  reset.addEventListener('click', restore);
  run.addEventListener('click', () => running ? stop() : start());
  image.addEventListener('click', () => {
    takeOver();
    dialog.querySelector('canvas').getContext('2d').drawImage(canvas,0,0);
    dialog.showModal();
  });
  dialog.addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => {
    // A late close event must not steal focus from the next keyboard action.
    if (!dialog.open && (document.activeElement === document.body || dialog.contains(document.activeElement))) {
      image.focus({preventScroll:true});
    }
  });
  quiet.addEventListener('change', () => { run.hidden = quiet.matches; sync(); });
  document.addEventListener('visibilitychange',sync);
  new MutationObserver(sync).observe(document.body, {attributes:true, subtree:true, attributeFilter:['open']});

  async function load() {
    const source = await fetch('media/motion/colony.svg');
    if (!source.ok || !ctx) throw Error('No registered display layers');
    const bytes = await source.arrayBuffer();
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    if (Array.from(hash, n => n.toString(16).padStart(2,'0')).join('') !==
        '195a162da4f6fc4a5463d0b3a9ad5bcfdae5c1c81ee9587eb3b3630009e09791') throw Error('Different figure');
    const xml = new DOMParser().parseFromString(new TextDecoder().decode(bytes),'image/svg+xml');
    // Accept only embedded PNGs, never insert the SVG into the document.
    layers = await Promise.all(['a','b','c','d'].map(async letter => {
      const png = xml.querySelector('#panel-' + letter + ' image')?.getAttribute('xlink:href');
      if (!png?.startsWith('data:image/png;base64,')) throw Error('Missing figure panel');
      const layer = new Image();
      layer.src = png;
      await layer.decode();
      if (layer.naturalWidth !== canvas.width || layer.naturalHeight !== canvas.height) throw Error('Channel grid mismatch');
      return layer;
    }));
    rows.forEach((row,i) => {
      row.source = layers[i];
      row.layer = canvas.cloneNode().getContext('2d',{alpha:false});
      recolour(row,row.tint);
    });
    paint();
    measure();
    canvas.hidden = false;
    image.querySelector('img').hidden = true;
    root.querySelectorAll('[disabled]').forEach(control => { control.disabled = false; });
    root.setAttribute('data-loaded','');
    run.hidden = quiet.matches;
    new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting && entry.intersectionRatio >= .18;
      if (visible && entry.intersectionRatio >= .68 && auto) {
        auto = false;
        if (!quiet.matches && !root.contains(document.activeElement)) start();
      }
      sync();
    }, {threshold:[0,.18,.68]}).observe(tracks);
  }
  function fallback() {
    bench.hidden = true;
    find('.mix-fallback').hidden = false;
    root.setAttribute('data-unavailable','');
  }
  const preload = new IntersectionObserver(([entry]) => {
    if (!entry.isIntersecting) return;
    preload.disconnect();
    load().catch(fallback);
  }, {rootMargin:save ? '0px' : '430px 0px'});
  preload.observe(root);
})();
