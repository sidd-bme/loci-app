(() => {
  const stages = [
    {
      title: "Grant",
      description: "Choose the image region, the model and which channels your agent may analyze or measure.",
      field: "Scope",
      value: "Source, region and channel grants",
      art: `<path d="M14 31h15l10 10m-25 5h22m-22 15h15l10-10M106 31H91L81 41m25 5H84m22 15H91L81 51" class="lc-fine"/>
        <path d="M43 20h34l12 12v28L77 72H43L31 60V32Z" class="lc-plate"/>
        <path d="M47 38h6m14 0h6m-26 8h26m-26 8h6m14 0h6" class="lc-fine"/>
        <circle cx="53" cy="38" r="2" class="lc-junction"/><circle cx="67" cy="54" r="2" class="lc-junction"/>
        <path d="m55 46 5-5 5 5-5 5Z" class="lc-bright"/>`,
    },
    {
      title: "Connect",
      description: "Your agent connects to a local Loci worker and discovers which actions the study allows.",
      field: "Transport",
      value: "MCP over local stdio",
      art: `<rect x="14" y="17" width="92" height="58" rx="8" class="lc-plate"/>
        <path d="M14 33h92M25 25h2m5 0h2m5 0h2" class="lc-fine"/>
        <path d="m37 44 9 7-9 7m17 0h16" class="lc-bright"/>
        <path d="M84 48h9m-9 7h5" class="lc-fine"/>`,
    },
    {
      title: "Predict",
      description: "The worker verifies the installed Cellpose checkpoint and runs a preview on membrane fluorescence.",
      field: "Action",
      value: "cellpose_preview",
      art: `<path d="m14 61 57 18 35-19-57-18Z" class="lc-plate"/>
        <path d="m14 49 57 18 35-19-57-18Z" class="lc-plate"/>
        <path d="m14 37 57 18 35-19-57-18Z" class="lc-plate lc-specimen"/>
        <path d="m27 41 34-19m-20 23 34-19m-20 23 34-19m-20 23 34-19M25 31l57 18M37 25l57 18" class="lc-fine lc-plane-grid"/>
        <path d="m35 39 15-8 11 3 13-2 10 4-8 6-14 3-11-3-6 1Z" class="lc-bright"/>
        <path d="m48 18 57 18" class="lc-sweep lc-bright"/>`,
    },
    {
      title: "Inspect",
      description: "The agent can adjust the settings and request another preview, each with its own fingerprint.",
      field: "Identity",
      value: "Preview ID and SHA-256",
      art: `<rect x="16" y="13" width="88" height="66" rx="6" class="lc-plate lc-specimen"/>
        <path d="M21 29v-9h9m60 0h9v9M21 63v9h9m60 0h9v-9" class="lc-fine"/>
        <path d="M27 38c11-12 18-10 24 1s9 11 19 1 13-8 21-2m-64 8c15-12 23 6 29 9s18-7 33-9M33 55c12-12 16 10 30 8s14-12 25-12" class="lc-fine lc-filaments"/>
        <path d="M28 36c4-6 13-8 19-5s4 12-2 16-12 5-16-1c-2-3-3-6-1-10Z
                 M54 30c3-6 13-7 20-5s7 7 3 11-10 6-16 5-10-7-7-11Z
                 M79 43c5-7 13-6 16-1s0 12-5 16-11 1-13-4c-2-4-1-8 2-11Z
                 M45 53c6-6 14-8 21-5s7 11-1 16-17 2-21-1c-3-2-2-7 1-10Z" class="lc-bright lc-contours"/>`,
    },
    {
      title: "Approve",
      description: "Inspect the overlay in Loci and approve the exact prediction you want to keep.",
      field: "Decision",
      value: "Human approval of the exact preview",
      art: `<path d="M36 21H21v15m63-15h15v15M21 56v15h15m63-15v15H84" class="lc-fine"/>
        <path d="M28 46c9-12 20-18 32-18s23 6 32 18c-9 12-20 18-32 18s-23-6-32-18Z" class="lc-plate"/>
        <circle cx="60" cy="46" r="17" class="lc-review-ring"/>
        <circle cx="60" cy="46" r="10" class="lc-bright"/>
        <circle cx="60" cy="46" r="3" class="lc-junction"/>
        <circle cx="90" cy="64" r="12" class="lc-plate lc-seal"/>
        <path d="m86 64 3 3 5-6" class="lc-bright lc-seal"/>`,
    },
    {
      title: "Measure",
      description: "Loci measures the original β-actin channel inside each saved mask.",
      field: "Result",
      value: "Object 6 averaged 827.16 counts over 1,298 pixels",
      art: `<rect x="22" y="14" width="76" height="64" rx="7" class="lc-plate"/>
        <path d="M22 32h76M22 47h76m-76 15h76m-53-30v46" class="lc-fine"/>
        <path d="M31 23h25m8 0h17" class="lc-bright"/>
        <path d="M31 40h5m-5 15h5m-5 15h5" class="lc-fine"/>
        <path d="M55 40h30m-30 15h20m-20 15h26" class="lc-bright lc-result-bars"/>
        <path d="M55 40h30" pathLength="1" class="lc-result-row"/>
        <path d="M55 55h20" pathLength="1" class="lc-result-row"/>
        <path d="M55 70h26" pathLength="1" class="lc-result-row"/>`,
    },
  ];

  let sequence = 0;
  class LociConnection extends HTMLElement {
    connectedCallback() {
      this.listeners = new AbortController();
      const { signal } = this.listeners;
      this.motion = matchMedia('(prefers-reduced-motion: reduce)');
      const captionId = `mcp-detail-${++sequence}`;
      this.innerHTML = `<figure class="lc-figure">
        <div class="lc-stages" role="group" aria-label="Steps in a scoped model run">
          ${stages.map((stage, i) => `<button type="button" class="lc-node" data-stage="${i}" aria-controls="${captionId}">
            <svg viewBox="0 0 120 92" aria-hidden="true">${stage.art}</svg>
            <span>${stage.title}</span></button>`).join('')}
        </div>
        <figcaption id="${captionId}" class="lc-detail">
          <p></p><dl><dt></dt><dd></dd></dl>
        </figcaption>
      </figure>`;
      this.buttons = [...this.querySelectorAll('button')];
      this.caption = this.querySelector('figcaption');
      this.hovered = false;
      this.focusInside = false;
      this.inView = false;

      this.buttons.forEach((button, i) => {
        button.addEventListener('click', () => this.select(i), { signal });
        button.addEventListener('focus', () => this.select(i), { signal });
        button.addEventListener('keydown', event => {
          const keys = {
            ArrowRight: (i + 1) % stages.length, ArrowLeft: (i + stages.length - 1) % stages.length,
            Home: 0, End: stages.length - 1,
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
      this.select(0);
      if ('IntersectionObserver' in window) {
        this.observer = new IntersectionObserver(([entry]) => {
          this.inView = entry.isIntersecting;
          this.schedule();
        }, { threshold: 0.2 });
        this.observer.observe(this);
      }
    }

    select(index) {
      this.index = index;
      this.buttons.forEach((button, i) => {
        if (i === index) button.setAttribute('aria-current', 'step');
        else button.removeAttribute('aria-current');
        button.tabIndex = i === index ? 0 : -1;
      });
      const stage = stages[index];
      this.caption.querySelector('p').textContent = stage.description;
      this.caption.querySelector('dt').textContent = stage.field;
      this.caption.querySelector('dd').textContent = stage.value;
      this.schedule();
    }

    schedule() {
      clearTimeout(this.timer);
      const animate = this.inView && !document.hidden && !this.motion.matches && !this.hovered && !this.focusInside;
      this.toggleAttribute('data-running', animate);
      if (animate) this.timer = setTimeout(() => this.select((this.index + 1) % stages.length), 4300);
    }

    disconnectedCallback() {
      this.listeners.abort();
      this.observer?.disconnect();
      clearTimeout(this.timer);
    }
  }

  if (!customElements.get('loci-connection')) customElements.define('loci-connection', LociConnection);
})();
