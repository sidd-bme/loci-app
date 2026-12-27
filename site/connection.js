/* Manual 6-stage MCP permission-boundary schematic.
 * Keyboard-accessible roving focus; never auto-advances or interrupts reading.
 */
(() => {
  'use strict';

  const stages = [
    {
      title: 'Assistant',
      sub: 'Desktop client',
      description: 'Your assistant asks Loci to run a tool through a local MCP connection.',
      field: 'Transport',
      value: 'Local stdio (no cloud relay from Loci)',
      box: { x: 26, y: 112, w: 162, h: 100 },
      wireIn: 'w-host-gate',
      icon: '<rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M7 9l3 3-3 3m5 0h5"/>',
    },
    {
      title: 'Permissions',
      sub: 'Study access',
      description: 'Loci checks that the assistant has permission to use this tool in the selected study.',
      field: 'Verification',
      value: 'Study and permissions',
      box: { x: 248, y: 112, w: 166, h: 100 },
      wireIn: 'w-host-gate',
      icon: '<path d="M12 3l7 3v5c0 4.6-3 8.5-7 10-4-1.5-7-5.4-7-10V6l7-3Z"/><path d="M9.5 12.2l1.8 1.8 3.6-3.8"/>',
    },
    {
      title: 'Image access',
      sub: 'Allowed channels',
      description: 'You control which region the assistant can use and which channels it can segment or measure.',
      field: 'Scope',
      value: 'Image, region and channels',
      box: { x: 478, y: 48, w: 170, h: 94 },
      wireIn: 'w-gate-bridge',
      icon: '<circle cx="6" cy="7" r="2.2"/><circle cx="18" cy="7" r="2.2"/><circle cx="12" cy="17" r="2.2"/><path d="M8.2 7h7.6M7.2 8.9l3.7 6.1M16.8 8.9l-3.7 6.1"/>',
    },
    {
      title: 'Analysis',
      sub: 'CPU / CUDA',
      description: 'Loci runs the installed model on your computer and leaves the original image unchanged.',
      field: 'Inputs',
      value: 'Original image data',
      box: { x: 478, y: 190, w: 170, h: 94 },
      wireIn: 'w-bridge-engine',
      icon: '<path d="M12 3l8 4.5-8 4.5-8-4.5L12 3Z"/><path d="M4 12l8 4.5 8-4.5"/><path d="M4 16.5l8 4.5 8-4.5"/>',
    },
    {
      title: 'Your review',
      sub: 'Inspect masks',
      description: 'Check the outlines on your image. Choose Approve once to save the result or deny the request.',
      field: 'Decision',
      value: 'Approve or decline',
      box: { x: 716, y: 48, w: 170, h: 94 },
      wireIn: 'w-engine-review',
      icon: '<path d="M2.5 12s3.6-6 9.5-6 9.5 6 9.5 6-3.6 6-9.5 6-9.5-6-9.5-6Z"/><circle cx="12" cy="12" r="2.8"/>',
    },
    {
      title: 'Study record',
      sub: 'Saved revision',
      description: 'Loci saves the result with a record of the source image, model, settings and who made the change.',
      field: 'Next step',
      value: 'Review the saved result',
      box: { x: 716, y: 190, w: 170, h: 94 },
      wireIn: 'w-review-store',
      icon: '<ellipse cx="12" cy="6" rx="7.5" ry="3"/><path d="M4.5 6v6c0 1.66 3.36 3 7.5 3s7.5-1.34 7.5-3V6"/><path d="M4.5 12v6c0 1.66 3.36 3 7.5 3s7.5-1.34 7.5-3v-6"/>',
    },
  ];

  const wires = [
    { id: 'w-host-gate', d: 'M 188 162 H 248', arrow: '248,162 241,158 241,166' },
    { id: 'w-gate-bridge', d: 'M 414 162 H 446 V 95 H 478', arrow: '478,95 471,91 471,99' },
    { id: 'w-bridge-engine', d: 'M 563 142 V 190', arrow: '563,190 559,183 567,183' },
    { id: 'w-engine-review', d: 'M 648 237 H 682 V 95 H 716', arrow: '716,95 709,91 709,99' },
    { id: 'w-review-store', d: 'M 801 142 V 190', arrow: '801,190 797,183 805,183' },
    { id: 'w-return-gate', d: 'M 801 284 V 312 H 331 V 212', arrow: '331,212 327,219 335,219', isReturn: true },
  ];

  let sequence = 0;

  class LociConnection extends HTMLElement {
    connectedCallback() {
      this.listeners = new AbortController();
      const { signal } = this.listeners;
      const captionId = `mcp-detail-${++sequence}`;

      const svgWires = `
        <svg class="lc-wires" viewBox="0 0 920 344" aria-hidden="true" focusable="false">
          <rect x="12" y="16" width="190" height="314" rx="8" class="lc-zone-ext"/>
          <text x="26" y="37" class="lc-zone-label">External host</text>
          <rect x="226" y="16" width="682" height="314" rx="8" class="lc-zone-local"/>
          <text x="242" y="37" class="lc-zone-label lc-zone-label-local">Your computer (Loci)</text>
          ${wires
            .map(
              w => `
            <path data-wire="${w.id}" d="${w.d}" class="lc-wire-base${w.isReturn ? ' lc-wire-return' : ''}"/>
            <path data-signal="${w.id}" d="${w.d}" pathLength="1" class="lc-wire-signal"/>
            <polygon data-arrow="${w.id}" points="${w.arrow}" class="lc-arrow"/>
          `
            )
            .join('')}
          <text x="218" y="155" text-anchor="middle" class="lc-bus-label">stdio</text>
          <text x="566" y="324" text-anchor="middle" class="lc-bus-label">permitted outputs only</text>
        </svg>`;

      const nodesHtml = stages
        .map((stage, i) => {
          const style = `--nx:${((stage.box.x / 920) * 100).toFixed(3)}%;--ny:${((stage.box.y / 344) * 100).toFixed(3)}%;--nw:${((stage.box.w / 920) * 100).toFixed(3)}%;--nh:${((stage.box.h / 344) * 100).toFixed(3)}%;`;
          return `<button type="button" class="lc-node" data-stage="${i}" style="${style}" aria-controls="${captionId}">
          <span class="lc-node-icon" aria-hidden="true"><svg viewBox="0 0 24 24">${stage.icon}</svg></span>
          <span class="lc-node-copy">
            <span class="lc-node-title">${stage.title}</span>
            <span class="lc-node-sub">${stage.sub}</span>
          </span>
        </button>`;
        })
        .join('');

      this.innerHTML = `<figure class="lc-figure">
        <div class="lc-stage-shell">
          <div class="lc-schematic">
            ${svgWires}
            <div class="lc-stages" role="group" aria-label="Six stages of a permission-scoped MCP request">${nodesHtml}</div>
          </div>
        </div>
        <figcaption id="${captionId}" class="lc-detail">
          <p></p><dl><dt></dt><dd></dd></dl>
        </figcaption>
      </figure>`;

      this.buttons = [...this.querySelectorAll('.lc-node')];
      this.caption = this.querySelector('figcaption');
      this.wireBases = new Map([...this.querySelectorAll('[data-wire]')].map(el => [el.dataset.wire, el]));
      this.wireSignals = new Map([...this.querySelectorAll('[data-signal]')].map(el => [el.dataset.signal, el]));
      this.wireArrows = new Map([...this.querySelectorAll('[data-arrow]')].map(el => [el.dataset.arrow, el]));
      this.index = -1;

      this.buttons.forEach((button, i) => {
        button.addEventListener('click', () => this.select(i, true), { signal });
        button.addEventListener('focus', () => this.select(i, true), { signal });
        button.addEventListener(
          'keydown',
          event => {
            const keys = {
              ArrowRight: (i + 1) % stages.length,
              ArrowDown: (i + 1) % stages.length,
              ArrowLeft: (i + stages.length - 1) % stages.length,
              ArrowUp: (i + stages.length - 1) % stages.length,
              Home: 0,
              End: stages.length - 1,
            };
            if (!Object.hasOwn(keys, event.key)) return;
            event.preventDefault();
            this.buttons[keys[event.key]].focus();
          },
          { signal }
        );
      });

      this.select(0, false);
    }

    select(index, userInitiated = false) {
      const changed = this.index !== index;
      this.index = index;
      this.buttons.forEach((button, i) => {
        if (i === index) button.setAttribute('aria-current', 'step');
        else button.removeAttribute('aria-current');
        button.tabIndex = i === index ? 0 : -1;
      });

      const stage = stages[index];
      const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
      for (const [id, el] of this.wireBases) {
        el.classList.toggle('is-lit', id === stage.wireIn);
      }
      for (const [id, el] of this.wireSignals) {
        const isCurrent = id === stage.wireIn;
        el.classList.toggle('is-current', isCurrent);
        if (isCurrent && changed && userInitiated && !reduced) {
          el.classList.remove('is-entering');
          void el.getBoundingClientRect();
          el.classList.add('is-entering');
        } else if (!isCurrent) {
          el.classList.remove('is-entering');
        }
      }
      for (const [id, el] of this.wireArrows) {
        el.classList.toggle('is-lit', id === stage.wireIn);
      }

      if (userInitiated) this.caption.setAttribute('aria-live', 'polite');
      else this.caption.removeAttribute('aria-live');

      this.caption.querySelector('p').textContent = stage.description;
      this.caption.querySelector('dt').textContent = stage.field;
      this.caption.querySelector('dd').textContent = stage.value;
    }

    disconnectedCallback() {
      this.listeners?.abort();
    }
  }

  if (!customElements.get('loci-connection')) {
    customElements.define('loci-connection', LociConnection);
  }
})();
