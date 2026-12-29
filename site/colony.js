/* A plot point and all four panels use the same 924 × 624 detector grid. */
(() => {
  'use strict';
  const chart = document.querySelector('.colony-chart');
  if (!chart) return;
  const study = chart.closest('.colony-study');
  const plot = chart.querySelector('svg');
  const points = [...plot.querySelectorAll('circle[data-x]')];
  const locator = study.querySelector('.colony-locations');
  const mark = locator.querySelector('.colony-centres');
  const panels = [...locator.querySelectorAll('.colony-paths g')];
  const previous = chart.querySelector('[data-point="-1"]');
  const next = chart.querySelector('[data-point="1"]');
  const bar = chart.querySelector('.colony-readout');
  const read = chart.querySelector('output');
  const instructions = document.getElementById('signal-help');
  const cross = document.createElementNS(plot.namespaceURI,'path');
  cross.setAttribute('class','colony-axis');
  plot.insertBefore(cross,points[0]);
  let active = -1, outlines;
  function draw() {
    if (!outlines) return;
    const d = outlines[active].path;
    for (const path of locator.querySelectorAll('path')) path.setAttribute('d', d);
  }
  function select(index) {
    if (index < 0 || index >= points.length || active === index) return;
    points[active]?.removeAttribute('data-active');
    const point = points[index];
    active = index;
    point.setAttribute('data-active','');
    const {x,y,label,area,mean,edge} = point.dataset;
    // These centroids are relative to the top left edge, with pixel 0 centred at 0.5.
    mark.setAttribute('transform', 'translate(' + x * 435 / 924 + ' ' + y * 435 / 924 + ')');
    draw();
    cross.setAttribute('d','M49 ' + point.cy.baseVal.value + 'H' + point.cx.baseVal.value + 'V187');
    read.textContent = 'Mask ' + label + '  /  ' + area + ' µm²  /  ' + mean;
    read.dataset.edge = edge;
    plot.setAttribute('aria-valuenow', index + 1);
    plot.setAttribute('aria-valuetext', 'Mask ' + label + ', area ' + area + ' square micrometres, mean signal ' +
      mean + (edge === '1' ? ', touches edge' : ', inside frame'));
    previous.disabled = index === 0;
    next.disabled = index === points.length - 1;
  }

  // Leave the centroid markers and measurements usable if the outline file is unavailable.
  async function loadOutlines() {
    const response = await fetch('media/motion/colony-outlines.json');
    if (!response.ok) return;
    const {width,height,regions} = await response.json();
    if (width !== 924 || height !== 624 || regions.length !== points.length) return;
    const shapes = points.map(point => regions[Number(point.dataset.label)-1]);
    if (!shapes.every((shape,i) => shape?.label === Number(points[i].dataset.label) &&
      shape.pixels === Number(points[i].dataset.pixels) && /^M[MHVZ 0-9]+Z$/.test(shape.path))) return;
    outlines = shapes;
    draw();
    locator.setAttribute('data-outlines','');

    // Use the same native contours for reverse lookup. A click still enlarges the print.
    const surface = document.createElement('canvas').getContext('2d');
    const tests = shapes.map(shape => new Path2D(shape.path));
    study.querySelector('.colony-full').addEventListener('pointermove', e => {
      if (e.pointerType !== 'mouse') return;
      for (const panel of panels) {
        const matrix = panel.getScreenCTM();
        if (!matrix) continue;
        const p = new DOMPoint(e.clientX,e.clientY).matrixTransform(matrix.inverse());
        if (p.x < 0 || p.y < 0 || p.x >= width || p.y >= height) continue;
        const x = Math.floor(p.x) + .5, y = Math.floor(p.y) + .5;
        select(tests.findIndex(path => surface.isPointInPath(path,x,y,'evenodd')));
        return;
      }
    });
  }
  function locate(event) {
    const matrix = plot.getScreenCTM();
    if (!matrix) return;
    const pixel = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
    let best = Infinity, index = -1;
    for (const [i,point] of points.entries()) {
      const d = (point.cx.baseVal.value - pixel.x) ** 2 + (point.cy.baseVal.value - pixel.y) ** 2;
      if (d < best) { best = d; index = i; }
    }
    const threshold = event.pointerType === 'mouse' ? 24 : 36;
    if (best * matrix.a * matrix.a < threshold * threshold) select(index);
  }
  plot.addEventListener('pointermove', event => {
    if (event.pointerType === 'mouse' || event.buttons === 1) locate(event);
  });
  plot.addEventListener('pointerup', locate);
  plot.addEventListener('keydown', event => {
    if (event.ctrlKey || event.altKey || event.metaKey) return;
    const keys = {ArrowLeft:active-1, ArrowRight:active+1, ArrowUp:active+1, ArrowDown:active-1, Home:0, End:points.length-1};
    if (!Object.hasOwn(keys,event.key)) return;
    event.preventDefault();
    select(keys[event.key]);
  });
  previous.addEventListener('click', () => select(active-1));
  next.addEventListener('click', () => select(active+1));
  plot.setAttribute('role','slider');
  plot.setAttribute('tabindex','0');
  plot.setAttribute('aria-valuemin','1');
  plot.setAttribute('aria-valuemax',points.length);
  plot.setAttribute('aria-describedby',instructions.id);
  select(Number(chart.dataset.start));
  bar.hidden = false;
  locator.removeAttribute('hidden');
  instructions.hidden = false;
  const near = new IntersectionObserver(entries => {
    if (!entries.some(entry => entry.isIntersecting)) return;
    near.disconnect();
    loadOutlines().catch(() => { /* The HTML contains the full plot and centroids. */ });
  }, {rootMargin:'360px'});
  near.observe(study);
})();
