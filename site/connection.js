(() => {
  const STEP_INTERVAL_MS = 1800;

  const stages = [
    {
      title: 'Agent Host',
      sub: 'MCP client',
      description: 'An external AI host sends typed tool requests over local standard I/O without direct access to study files.',
      field: 'Transport',
      value: 'MCP over local stdio (JSON-RPC 2.0)',
      box: { x: 26, y: 112, w: 162, h: 100 },
      wireIn: 'w-return-gate',
      icon: '<rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M7 9l3 3-3 3m5 0h5"/>',
    },
    {
      title: 'Policy Gate',
      sub: 'Pinned policy',
      description: 'Before every call, Loci verifies the pinned policy file hash, study identity and export boundary, failing closed on any change.',
      field: 'Enforcement',
      value: 'Pinned SHA-256 policy & instant revoke',
      box: { x: 248, y: 112, w: 166, h: 100 },
      wireIn: 'w-host-gate',
      icon: '<path d="M12 3l7 3v5c0 4.6-3 8.5-7 10-4-1.5-7-5.4-7-10V6l7-3Z"/><path d="M9.5 12.2l1.8 1.8 3.6-3.8"/>',
    },
    {
      title: 'MCP Bridge',
      sub: 'Scoped tools',
      description: 'The local server exposes only granted tools, view state and metadata disclosures allowed for the active session.',
      field: 'Surface',
      value: 'Scoped catalog & explicit disclosures',
      box: { x: 478, y: 48, w: 170, h: 94 },
      wireIn: 'w-gate-bridge',
      icon: '<circle cx="6" cy="7" r="2.2"/><circle cx="18" cy="7" r="2.2"/><circle cx="12" cy="17" r="2.2"/><path d="M8.2 7h7.6M7.2 8.9l3.7 6.1M16.8 8.9l-3.7 6.1"/>',
    },
    {
      title: 'Engine Worker',
      sub: 'Frozen worker',
      description: 'The frozen Python engine runs verified models and classical recipes on immutable source arrays inside isolated preview jobs.',
      field: 'Execution',
      value: 'Read-only sources, frozen local worker',
      box: { x: 478, y: 190, w: 170, h: 94 },
      wireIn: 'w-bridge-engine',
      icon: '<path d="M12 3l8 4.5-8 4.5-8-4.5L12 3Z"/><path d="M4 12l8 4.5 8-4.5"/><path d="M4 16.5l8 4.5 8-4.5"/>',
    },
    {
      title: 'Review Gate',
      sub: 'Human review',
      description: 'Every prediction remains a content-addressed preview until the researcher inspects the overlay and explicitly approves adoption.',
      field: 'Boundary',
      value: 'Visual inspection & explicit approval',
      box: { x: 716, y: 48, w: 170, h: 94 },
      wireIn: 'w-engine-review',
      icon: '<path d="M2.5 12s3.6-6 9.5-6 9.5 6 9.5 6-3.6 6-9.5 6-9.5-6-9.5-6Z"/><circle cx="12" cy="12" r="2.8"/>',
    },
    {
      title: 'Study Store',
      sub: 'Atomic SQLite',
      description: 'Approved revisions commit atomically to the SQLite study ledger with source fingerprints, settings and review history.',
      field: 'Persistence',
      value: 'Atomic SQLite provenance ledger',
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
      this.motion = matchMedia('(prefers-reduced-motion: reduce)');
      const captionId = `mcp-detail-${++sequence}`;

      const svgWires = `
        <svg class="lc-wires" viewBox="0 0 920 344" aria-hidden="true" focusable="false">
          <rect x="12" y="16" width="190" height="314" rx="12" class="lc-zone-ext"/>
          <text x="26" y="37" class="lc-zone-label">External host</text>
          <rect x="226" y="16" width="682" height="314" rx="12" class="lc-zone-local"/>
          <text x="242" y="37" class="lc-zone-label lc-zone-label-local">Local workstation (Loci trust boundary)</text>
          ${wires.map(w => `
            <path data-wire="${w.id}" d="${w.d}" class="lc-wire-base${w.isReturn ? ' lc-wire-return' : ''}"/>
            <path data-pulse="${w.id}" d="${w.d}" class="lc-wire-pulse"/>
            <polygon data-arrow="${w.id}" points="${w.arrow}" class="lc-arrow"/>
          `).join('')}
          <text x="218" y="165" text-anchor="middle" class="lc-bus-label">stdio</text>
          <text x="566" y="316" text-anchor="middle" class="lc-bus-label">gated read-back</text>
        </svg>`;

      const nodesHtml = stages.map((stage, i) => {
        const style = `--nx:${(stage.box.x / 920 * 100).toFixed(3)}%;--ny:${(stage.box.y / 344 * 100).toFixed(3)}%;--nw:${(stage.box.w / 920 * 100).toFixed(3)}%;--nh:${(stage.box.h / 344 * 100).toFixed(3)}%;`;
        return `<button type="button" class="lc-node" data-stage="${i}" style="${style}" aria-controls="${captionId}">
          <span class="lc-node-icon" aria-hidden="true"><svg viewBox="0 0 24 24">${stage.icon}</svg></span>
          <span class="lc-node-copy">
            <span class="lc-node-title">${stage.title}</span>
            <span class="lc-node-sub">${stage.sub}</span>
          </span>
        </button>`;
      }).join('');

      this.innerHTML = `<figure class="lc-figure">
        <div class="lc-stage-shell">
          <div class="lc-schematic">
            ${svgWires}
            <div class="lc-stages" role="group" aria-label="Loci MCP architecture stages">${nodesHtml}</div>
          </div>
        </div>
        <figcaption id="${captionId}" class="lc-detail">
          <p></p><dl><dt></dt><dd></dd></dl>
        </figcaption>
      </figure>`;

      this.buttons = [...this.querySelectorAll('.lc-node')];
      this.caption = this.querySelector('figcaption');
      this.wireBases = new Map([...this.querySelectorAll('[data-wire]')].map(el => [el.dataset.wire, el]));
      this.wirePulses = new Map([...this.querySelectorAll('[data-pulse]')].map(el => [el.dataset.pulse, el]));
      this.wireArrows = new Map([...this.querySelectorAll('[data-arrow]')].map(el => [el.dataset.arrow, el]));

      // Measure real wire lengths so every packet has a uniform 18-unit dash length.
      for (const el of this.wirePulses.values()) {
        const len = Math.max(40, Math.round(el.getTotalLength?.() || 120));
        el.style.setProperty('--wire-len', String(len));
        el.style.setProperty('--wire-gap', String(len + 24));
      }

      this.hovered = false;
      this.focusInside = false;
      this.inView = false;

      this.buttons.forEach((button, i) => {
        button.addEventListener('click', () => this.select(i, true, true), { signal });
        button.addEventListener('focus', () => this.select(i, true, true), { signal });
        button.addEventListener('pointerenter', event => {
          if (event.pointerType === 'touch') return;
          this.select(i, true, false);
        }, { signal });
        button.addEventListener('keydown', event => {
          const keys = {
            ArrowRight: (i + 1) % stages.length,
            ArrowLeft: (i + stages.length - 1) % stages.length,
            Home: 0,
            End: stages.length - 1,
          };
          if (!Object.hasOwn(keys, event.key)) return;
          event.preventDefault();
          this.buttons[keys[event.key]].focus();
        }, { signal });
      });

      this.addEventListener('pointerenter', event => {
        if (event.pointerType === 'touch') return;
        this.hovered = true;
        this.schedule();
      }, { signal });
      this.addEventListener('pointerleave', () => {
        this.hovered = false;
        this.schedule();
      }, { signal });
      this.addEventListener('focusin', () => {
        this.focusInside = true;
        this.schedule();
      }, { signal });
      this.addEventListener('focusout', event => {
        this.focusInside = this.contains(event.relatedTarget);
        this.schedule();
      }, { signal });

      this.motion.addEventListener('change', () => this.schedule(), { signal });
      document.addEventListener('visibilitychange', () => this.schedule(), { signal });
      this.select(0, false, false);

      if ('IntersectionObserver' in window) {
        this.observer = new IntersectionObserver(([entry]) => {
          this.inView = entry.isIntersecting;
          this.schedule();
        }, { threshold: 0.2 });
        this.observer.observe(this);
      }
    }

    select(index, firePulse = true, userInitiated = false) {
      this.index = index;
      this.buttons.forEach((button, i) => {
        if (i === index) button.setAttribute('aria-current', 'step');
        else button.removeAttribute('aria-current');
        button.tabIndex = i === index ? 0 : -1;
      });

      const stage = stages[index];
      const activeWire = stage.wireIn;
      for (const [id, el] of this.wireBases) {
        el.classList.toggle('is-lit', id === activeWire);
      }
      for (const [id, el] of this.wireArrows) {
        el.classList.toggle('is-lit', id === activeWire);
      }
      for (const [id, el] of this.wirePulses) {
        el.classList.remove('is-firing');
        if (firePulse && !this.motion.matches && id === activeWire) {
          void el.getBoundingClientRect();
          el.classList.add('is-firing');
        }
      }

      if (userInitiated) this.caption.setAttribute('aria-live', 'polite');
      else this.caption.removeAttribute('aria-live');

      this.caption.querySelector('p').textContent = stage.description;
      this.caption.querySelector('dt').textContent = stage.field;
      this.caption.querySelector('dd').textContent = stage.value;
      this.schedule();
    }

    schedule() {
      clearTimeout(this.timer);
      const animate = this.inView && !document.hidden && !this.motion.matches && !this.hovered && !this.focusInside;
      this.toggleAttribute('data-running', animate);
      if (animate) {
        this.timer = setTimeout(() => this.select((this.index + 1) % stages.length, true, false), STEP_INTERVAL_MS);
      }
    }

    disconnectedCallback() {
      this.listeners.abort();
      this.observer?.disconnect();
      clearTimeout(this.timer);
    }
  }

  if (!customElements.get('loci-connection')) customElements.define('loci-connection', LociConnection);
})();
