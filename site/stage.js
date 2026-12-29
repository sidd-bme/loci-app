// Physical feedback for the workbench. Measurement canvases, the wipe and
// the guided replay stay flat so pointer coordinates stay in their image grid.
(() => {
  'use strict';
  const still = matchMedia('(prefers-reduced-motion: reduce), (forced-colors: active)');
  const mouse = matchMedia('(hover: hover) and (pointer: fine)');
  const bench = document.querySelector('.desk-photo');
  const work = bench.querySelector('.desk-window');
  const split = bench.querySelector('.desk-separate');
  const skins = bench.querySelectorAll('[data-skin]');
  const problem = bench.querySelector('.desk-error');
  const hero = document.querySelector('.hero');

  split.addEventListener('click', () => {
    const on = bench.toggleAttribute('data-detached');
    split.setAttribute('aria-pressed', String(on));
    split.querySelector('span').textContent = on ? 'Dock panel' : 'Detach panel';
  });

  let request = 0;
  for (const button of skins) {
    button.addEventListener('click', async () => {
      const id = ++request;
      problem.hidden = true;
      bench.removeAttribute('aria-busy');
      if (button.getAttribute('aria-pressed') === 'true') return;
      const name = button.dataset.skin;
      const next = new Image();
      next.src = 'media/themes/' + name.toLowerCase() + '.png';
      bench.setAttribute('aria-busy','true');
      try {
        await next.decode();
      } catch {
        if (id === request) {
          bench.removeAttribute('aria-busy');
          problem.hidden = false;
        }
        return;
      }
      if (id !== request) return;
      bench.removeAttribute('aria-busy');
      // Both frames use exactly the same viewport, sample and section.
      for (const img of work.querySelectorAll('img')) img.src = next.src;
      work.href = next.src;
      work.dataset.title = 'Loci in ' + name;
      work.setAttribute('aria-label', 'Enlarge ' + work.dataset.title);
      for (const other of skins) other.setAttribute('aria-pressed', String(other === button));
      if (!still.matches) {
        work.animate([{opacity:.75}, {opacity:1}], {duration:230, easing:'ease-out'});
      }
    });
  }

  function addTilt(surface, isTour) {
    let x = 0, y = 0, targetX = 0, targetY = 0;
    let frame = 0, lastTime = 0;
    const enabled = () => mouse.matches && !still.matches && !document.hidden &&
      !(isTour && (hero.hasAttribute('data-cropped') || surface.hidden));
    const variables = ['--rx','--ry','--pan-x','--pan-y'];
    function reset() {
      cancelAnimationFrame(frame);
      x = y = targetX = targetY = frame = lastTime = 0;
      surface.removeAttribute('data-tilt');
      for (const key of variables) surface.style.removeProperty(key);
    }
    function paint(now) {
      if (!enabled()) return reset();
      // A time-based response keeps the same feel on high refresh rate panels.
      const blend = 1 - Math.exp(-Math.min(64, now - (lastTime || now - 16)) / 88);
      lastTime = now;
      x += (targetX - x) * blend;
      y += (targetY - y) * blend;
      const resting = Math.abs(x - targetX) + Math.abs(y - targetY) < .002;
      if (resting && !targetX && !targetY) return reset();
      surface.setAttribute('data-tilt','');
      surface.style.setProperty('--rx', (-y * (isTour ? 1.7 : 3.8)).toFixed(3) + 'deg');
      surface.style.setProperty('--ry', (x * (isTour ? 2.1 : 4.8)).toFixed(3) + 'deg');
      if (!isTour) {
        surface.style.setProperty('--pan-x', (-x * 10).toFixed(2) + 'px');
        surface.style.setProperty('--pan-y', (-y * 8).toFixed(2) + 'px');
      }
      frame = resting ? 0 : requestAnimationFrame(paint);
    }
    const queue = () => { if (!frame) frame = requestAnimationFrame(paint); };
    const leave = () => { if (x || y || frame) { targetX = targetY = 0; queue(); } };
    surface.addEventListener('pointermove', event => {
      if (event.pointerType !== 'mouse' || event.buttons || !enabled()) return;
      const rect = surface.getBoundingClientRect();
      targetX = (event.clientX - rect.left) / rect.width * 2 - 1;
      targetY = (event.clientY - rect.top) / rect.height * 2 - 1;
      queue();
    }, {passive:true});
    surface.addEventListener('pointerleave', leave);
    surface.addEventListener('pointercancel', leave);
    surface.addEventListener('click', leave);
    window.addEventListener('blur', reset);
    still.addEventListener('change', reset);
    mouse.addEventListener('change', reset);
  }
  bench.setAttribute('data-ready', '');
  addTilt(bench, false);
  for (const view of document.querySelectorAll('.tour-view')) addTilt(view, true);
})();
