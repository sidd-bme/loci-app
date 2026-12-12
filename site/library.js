/* Enhance the static directories and docs utilities. All chapters and model records also work without JavaScript. */
(() => {
  'use strict';

  function normalize(text) {
    return text.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
      .replace(/μ/g, 'µ').replace(/[^\p{L}\p{N}]+/gu, ' ').replace(/\s+/g, ' ').trim();
  }

  function initDirectory() {
    const controls = document.querySelector('[data-catalog-tools]');
    if (!controls) return;
    const search = document.getElementById('model-search');
    const task = document.getElementById('model-task');
    const route = document.getElementById('model-route');
    const count = document.getElementById('model-count');
    const empty = document.getElementById('model-empty');
    const entries = [...document.querySelectorAll('.model-entry')].map(element => ({
      element,
      text: normalize([element.querySelector('h2').textContent, element.querySelector('.model-summary').textContent,
        element.querySelector('img').alt, element.querySelector('dd').textContent, element.id].join(' ')),
    }));
    for (const name of [...new Set(entries.map(row => row.element.dataset.task))].sort()) {
      task.add(new Option(name, name));
    }
    window.lociEnhanceSelect?.(task, { block: true });
    window.lociEnhanceSelect?.(route, { block: true });

    function filter() {
      const terms = normalize(search.value).split(' ').filter(Boolean);
      let visible = 0;
      for (const { element, text } of entries) {
        const matches = (!task.value || element.dataset.task === task.value) &&
          (!route.value || element.dataset.route === route.value) && terms.every(term => text.includes(term));
        element.hidden = !matches;
        if (matches) visible++;
      }
      count.textContent = visible === entries.length ? visible + ' models' : visible + ' of ' + entries.length + ' models';
      empty.hidden = visible > 0;
    }
    controls.addEventListener('input', filter);
    controls.addEventListener('change', filter);
    empty.querySelector('button').addEventListener('click', () => {
      search.value = task.value = route.value = '';
      task._lociSyncDropdown?.();
      route._lociSyncDropdown?.();
      filter();
      search.focus();
    });
    controls.hidden = false;
    filter();
  }

  function serializeGuideToMarkdown(root) {
    const lines = ['# Loci User Guide', ''];
    const lead = document.querySelector('.reader-head > p');
    if (lead) lines.push(lead.textContent.trim(), '');

    const inlineText = el => {
      let out = '';
      for (const node of el.childNodes) {
        if (node.nodeType === Node.TEXT_NODE) {
          out += node.textContent;
        } else if (node.nodeType === Node.ELEMENT_NODE) {
          const tag = node.tagName;
          if (tag === 'STRONG' || tag === 'B') out += `**${inlineText(node)}**`;
          else if (tag === 'EM' || tag === 'I') out += `*${inlineText(node)}*`;
          else if (tag === 'CODE' || tag === 'KBD') out += '`' + node.textContent.trim() + '`';
          else if (tag === 'A') {
            const href = node.getAttribute('href') || '';
            const full = href.startsWith('http') ? href : new URL(href, 'https://sidd-bme.github.io/loci-app/guide.html').href;
            out += `[${inlineText(node)}](${full})`;
          } else {
            out += inlineText(node);
          }
        }
      }
      return out.replace(/\s+/g, ' ');
    };

    for (const chapter of root.querySelectorAll('.manual-chapter')) {
      const h2 = chapter.querySelector(':scope > h2');
      if (h2) lines.push(`## ${h2.textContent.trim()}`, '');
      for (const topic of chapter.querySelectorAll('.guide-topic')) {
        const h3 = topic.querySelector(':scope > h3');
        if (h3) lines.push(`### ${h3.textContent.trim()}`, '');
        for (const child of topic.children) {
          if (child.tagName === 'H3') continue;
          if (child.tagName === 'P') {
            lines.push(inlineText(child).trim(), '');
          } else if (child.tagName === 'DIV' && child.classList.contains('guide-callout')) {
            for (const p of child.querySelectorAll('p')) {
              lines.push(`> ${inlineText(p).trim()}`);
            }
            lines.push('');
          } else if (child.tagName === 'PRE') {
            lines.push('```', child.textContent.trim(), '```', '');
          } else if (child.tagName === 'OL') {
            [...child.children].forEach((li, idx) => lines.push(`${idx + 1}. ${inlineText(li).trim()}`));
            lines.push('');
          } else if (child.tagName === 'UL') {
            [...child.children].forEach(li => lines.push(`- ${inlineText(li).trim()}`));
            lines.push('');
          } else if (child.tagName === 'TABLE') {
            const cap = child.querySelector('caption');
            if (cap) lines.push(`**${cap.textContent.trim()}**`, '');
            const headers = [...child.querySelectorAll('thead th')].map(th => th.textContent.trim());
            if (headers.length) {
              lines.push(`| ${headers.join(' | ')} |`);
              lines.push(`| ${headers.map(() => '---').join(' | ')} |`);
            }
            for (const tr of child.querySelectorAll('tbody tr')) {
              const cells = [...tr.children].map(cell => cell.textContent.trim());
              lines.push(`| ${cells.join(' | ')} |`);
            }
            lines.push('');
          }
        }
      }
    }
    return lines.join('\n').trim() + '\n';
  }

  function initDocsUtilities(body) {
    const canonical = document.querySelector('link[rel="canonical"]')?.href || 'https://sidd-bme.github.io/loci-app/guide.html';
    const rawPrompt = `Read ${canonical} so I can ask you questions about this page.`;
    const promptText = encodeURIComponent(rawPrompt);
    const providers = {
      chatgpt: `https://chatgpt.com/?hints=search&prompt=${promptText}`,
      claude: `https://claude.ai/new?q=${promptText}`,
      gemini: `https://gemini.google.com/app?q=${promptText}`,
      scira: `https://scira.ai/?q=${promptText}`,
    };

    const copyStatus = document.getElementById('docs-copy-status');
    let geminiToastTimer;
    function showGeminiPromptHint() {
      if (copyStatus) copyStatus.textContent = 'Prompt copied for Gemini. Paste into Gemini if it does not pre-fill automatically.';
      let toast = document.getElementById('docs-chat-toast');
      if (!toast) {
        toast = document.createElement('div');
        toast.id = 'docs-chat-toast';
        toast.className = 'docs-chat-toast';
        toast.setAttribute('role', 'status');
        document.body.appendChild(toast);
      }
      toast.textContent = 'Prompt copied for Gemini — press ⌘V / Ctrl+V if Gemini opens blank.';
      toast.dataset.visible = 'true';
      clearTimeout(geminiToastTimer);
      geminiToastTimer = setTimeout(() => {
        toast.dataset.visible = 'false';
      }, 4200);
    }

    document.querySelectorAll('[data-open-in]').forEach(link => {
      const provider = link.dataset.openIn;
      const target = providers[provider];
      if (target) link.href = target;
      if (provider === 'gemini') {
        link.addEventListener('click', () => {
          if (navigator.clipboard?.writeText) {
            navigator.clipboard.writeText(rawPrompt).then(showGeminiPromptHint).catch(() => {});
          }
        });
      }
    });

    document.querySelectorAll('[data-docs-scroll-top]').forEach(btn => {
      btn.addEventListener('click', () => {
        const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
        window.scrollTo({ top: 0, behavior: reduced ? 'auto' : 'smooth' });
      });
    });

    document.querySelectorAll('[data-docs-copy-md]').forEach(btn => {
      const label = btn.querySelector('[data-copy-label]');
      const original = label?.textContent || 'Copy as Markdown';
      let timer;
      function flash(text, copied) {
        if (copied) btn.dataset.copied = 'true';
        else delete btn.dataset.copied;
        if (label) label.textContent = text;
        if (copyStatus) copyStatus.textContent = text === 'Copied' ? 'Copied guide as Markdown.' : 'Could not copy to clipboard.';
        clearTimeout(timer);
        timer = setTimeout(() => {
          delete btn.dataset.copied;
          if (label) label.textContent = original;
          if (copyStatus) copyStatus.textContent = '';
        }, 2000);
      }
      btn.addEventListener('click', () => {
        if (!navigator.clipboard?.writeText) {
          flash('Copy failed', false);
          return;
        }
        const markdown = serializeGuideToMarkdown(body);
        navigator.clipboard.writeText(markdown).then(() => flash('Copied', true)).catch(() => flash('Copy failed', false));
      });
    });

    // Fluid "Open in chat" custom dropdowns
    const chatDropdowns = [...document.querySelectorAll('[data-docs-chat-dd]')];
    chatDropdowns.forEach(dd => {
      const trigger = dd.querySelector('[data-docs-chat-trigger]');
      const menu = dd.querySelector('.docs-chat-menu');
      if (!trigger || !menu) return;
      const items = [...menu.querySelectorAll('a')];

      function setOpen(next, restoreFocus = false) {
        if (next) {
          chatDropdowns.forEach(other => {
            if (other !== dd) {
              other.dataset.open = 'false';
              other.querySelector('[data-docs-chat-trigger]')?.setAttribute('aria-expanded', 'false');
            }
          });
        }
        dd.dataset.open = String(next);
        trigger.setAttribute('aria-expanded', String(next));
        if (!next && restoreFocus) trigger.focus();
      }

      trigger.addEventListener('click', event => {
        event.stopPropagation();
        setOpen(dd.dataset.open !== 'true');
      });

      trigger.addEventListener('keydown', event => {
        if (event.key === 'ArrowDown') {
          event.preventDefault();
          setOpen(true);
          items[0]?.focus();
        } else if (event.key === 'Escape') {
          setOpen(false, true);
        }
      });

      menu.addEventListener('keydown', event => {
        const idx = items.indexOf(document.activeElement);
        if (event.key === 'Escape') {
          event.preventDefault();
          setOpen(false, true);
        } else if (event.key === 'ArrowDown') {
          event.preventDefault();
          items[(idx + 1) % items.length]?.focus();
        } else if (event.key === 'ArrowUp') {
          event.preventDefault();
          items[(idx - 1 + items.length) % items.length]?.focus();
        }
      });

      items.forEach(item => item.addEventListener('click', () => setOpen(false)));
      document.addEventListener('click', event => {
        if (!dd.contains(event.target)) setOpen(false);
      });
    });

    // Scroll spy: highlight active topic in sidebar, update mobile Contents label,
    // and populate the right-hand "In this chapter" rail with only the active chapter's topics.
    const sections = [...body.querySelectorAll('.guide-topic[id]')];
    const sidebarLinks = [...document.querySelectorAll('.docs-sidebar a[href^="#"]')];
    const chapterToc = document.getElementById('docs-chapter-toc');
    const chapterTitleEl = document.getElementById('docs-chapter-title');
    const mobileNav = document.querySelector('.docs-mobile-nav');
    const mobileCurrent = document.querySelector('.docs-mobile-current');
    const labelById = new Map(sidebarLinks.map(a => [a.getAttribute('href').slice(1), a.textContent.trim()]));

    function syncMobileNavState() {
      if (!mobileNav) return;
      mobileNav.open = !window.matchMedia('(max-width: 780px)').matches;
    }
    syncMobileNavState();
    window.matchMedia('(max-width: 780px)').addEventListener?.('change', syncMobileNavState);
    if (mobileNav) {
      mobileNav.querySelectorAll('a').forEach(link => {
        link.addEventListener('click', () => {
          if (window.matchMedia('(max-width: 780px)').matches) mobileNav.open = false;
        });
      });
    }

    if (sections.length) {
      let activeChapterId = '';
      const renderChapterToc = (chapter, activeId) => {
        if (!chapterToc || !chapter) return;
        const heading = chapter.querySelector(':scope > h2');
        const chapId = heading?.id || '';
        if (chapId !== activeChapterId) {
          activeChapterId = chapId;
          if (chapterTitleEl && heading) chapterTitleEl.textContent = heading.textContent.trim();
          chapterToc.replaceChildren();
          for (const topic of chapter.querySelectorAll('.guide-topic[id]')) {
            const li = document.createElement('li');
            const a = document.createElement('a');
            a.href = '#' + topic.id;
            a.textContent = labelById.get(topic.id) || topic.querySelector('h3')?.textContent.trim() || topic.id;
            li.appendChild(a);
            chapterToc.appendChild(li);
          }
        }
        for (const a of chapterToc.querySelectorAll('a')) {
          if (a.getAttribute('href') === '#' + activeId) a.setAttribute('aria-current', 'location');
          else a.removeAttribute('aria-current');
        }
      };

      const markActive = id => {
        for (const link of sidebarLinks) {
          if (link.getAttribute('href') === '#' + id) link.setAttribute('aria-current', 'location');
          else link.removeAttribute('aria-current');
        }
        if (mobileCurrent) mobileCurrent.textContent = labelById.get(id) || '';
        const topicEl = document.getElementById(id);
        renderChapterToc(topicEl?.closest('.manual-chapter'), id);
      };

      markActive(sections[0].id);
      if ('IntersectionObserver' in window) {
        const observer = new IntersectionObserver(entries => {
          const visible = entries.filter(e => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
          if (visible.length) markActive(visible[0].target.id);
        }, { rootMargin: '-14% 0px -68% 0px', threshold: 0 });
        sections.forEach(sec => observer.observe(sec));
      }
    }
  }

  function initGuide() {
    const controls = document.querySelector('[data-guide-search]');
    const body = document.getElementById('guide-reading');
    if (body) initDocsUtilities(body);
    if (!controls || !body) return;
    const field = controls.querySelector('input');
    const clear = controls.querySelector('button');
    const results = document.getElementById('guide-results');
    const list = results.querySelector('ol');
    const status = results.querySelector('[role="status"]');
    const topics = [...body.querySelectorAll('.guide-topic')].map(element => {
      const title = element.querySelector('h3').textContent;
      const paragraphs = [...element.querySelectorAll('p, li, caption')].map(node => node.textContent.trim());
      return { element, title, heading: normalize(title), keywords: normalize(element.dataset.terms || ''),
        paragraphs, content: normalize(paragraphs.join(' ')) };
    });

    const filler = new Set(['a', 'an', 'the', 'how', 'do', 'i', 'can', 'in', 'to', 'my', 'is', 'add', 'loci']);
    function search() {
      const query = normalize(field.value);
      const terms = query.split(' ').filter(term => term && !filler.has(term));
      list.replaceChildren();
      clear.hidden = !query;
      results.hidden = !query;
      body.hidden = Boolean(query);
      if (!query) return;
      const matches = [];
      for (const topic of topics) {
        let score = 0;
        for (const term of terms) {
          const points = topic.heading.includes(term) ? 8 : topic.keywords.includes(term) ? 4 : topic.content.includes(term) ? 1 : 0;
          if (!points) { score = 0; break; }
          score += points;
        }
        if (score) matches.push({ topic, score: score + (topic.heading.includes(query) ? 12 : 0) });
      }
      matches.sort((a, b) => b.score - a.score);
      status.textContent = matches.length ? matches.length + (matches.length === 1 ? ' matching topic' : ' matching topics') :
        'No matching topics. Try a tool name, file format or a shorter phrase.';
      for (const { topic } of matches) {
        const item = document.createElement('li');
        const link = document.createElement('a');
        link.href = '#' + topic.element.id;
        link.textContent = topic.title;
        const paragraph = document.createElement('p');
        const excerpts = topic.paragraphs.flatMap(text => text.match(/[^.!?]+(?:[.!?]+(?=\s|$)|$)/g) || [text]);
        const excerpt = excerpts.find(text => terms.some(term => normalize(text).includes(term))) || topic.paragraphs[0];
        paragraph.textContent = excerpt.trim();
        item.append(link, paragraph);
        list.append(item);
      }
    }

    controls.hidden = false;
    field.addEventListener('input', search);
    clear.addEventListener('click', () => { field.value = ''; search(); field.focus(); });
    list.addEventListener('click', event => {
      const link = event.target.closest('a');
      if (!link || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      const target = document.getElementById(link.hash.slice(1));
      field.value = '';
      search();
      target.tabIndex = -1;
      target.focus({ preventScroll: true });
      // Browsers keep the old scroll position when the same fragment is reselected.
      target.scrollIntoView({ block: 'start', behavior: 'instant' });
    });
    field.addEventListener('keydown', event => {
      if (event.key === 'Enter') list.querySelector('a')?.click();
      if (event.key === 'Escape') { field.value = ''; search(); }
    });
    search();
  }
  function initWorkbenchStudio() {
    const deck = document.getElementById('wb-stage-deck');
    if (!deck) return;

    const modeBtns = [...document.querySelectorAll('[data-wb-mode-btn]')];
    const modeSummary = document.getElementById('wb-mode-summary');
    const tourBtn = document.getElementById('wb-tour-toggle');
    const tourLabel = tourBtn?.querySelector('[data-wb-tour-label]');
    const statusRight = document.getElementById('wb-status-right');
    const activeFileEl = document.getElementById('wb-active-file');
    const stageImg = document.getElementById('wb-stage-img');
    const stageDims = document.getElementById('wb-stage-dims');
    const stage = deck.querySelector('.wb-specimen-stage');
    const stack = deck.querySelector('.wb-stack');
    const detachedStage = deck.querySelector('[data-wb-view="view-1"] .wb-detached-img-wrap');
    const specimen = document.getElementById('specimen');
    const captureNote = document.getElementById('wb-capture-note');
    const displayControls = deck.querySelector('.wb-display-controls');
    const dock = deck.querySelector('.wb-insp-standard');
    const floating = deck.querySelector('.wb-float-body');
    const tabView = document.getElementById('wb-tab-view');
    const tabResults = document.getElementById('wb-tab-results');
    const pinBtn = document.getElementById('wb-pin-toggle');
    const targetViewId = document.getElementById('wb-target-view-id');
    const targetName = document.getElementById('wb-target-name');
    const detachedViews = [...deck.querySelectorAll('.wb-detached-view')];
    const themeButtons = [...document.querySelectorAll('[data-wb-theme-pick]')];
    const themeCaption = document.getElementById('wb-theme-caption');
    const bodyGrid = document.getElementById('wb-body');

    const MODES = ['docked', 'detach-display', 'multi-window', 'focus'];
    const MODE_COPY = {
      docked: 'Drag the dividers, change the optical section or toggle a channel. The viewer uses display images from a human stem-cell colony.',
      'detach-display': 'Move the display controls into a separate panel. For the fluorescence example, try changing the section or hiding a channel.',
      'multi-window': 'Select a view to follow it in the control panel. Pin the controls to keep the same target when you switch views.',
      focus: 'Expand a results table to review a separate example. Here, six masks from a crop of a human stem-cell colony define where to measure β-actin.',
    };

    const SOURCES = {
      ipsc: {
        file: 'Human iPSC colony.ome.tif',
        dims: '1,024 × 1,024 px',
      },
      mri: {
        file: 'ICBM152 T1 0.5 mm.nii',
        src: 'media/volume-tour/mri.jpg',
        alt: 'Linked orthogonal slices and 3D view of the ICBM152 anatomical MRI template',
        dims: '394 × 466 × 378',
        caption: 'Desktop capture of the ICBM152 T1 template in four linked views. The source spacing is 0.5 mm along each axis.',
      },
      slide: {
        file: 'CMU-1.svs',
        src: 'media/whole-slide.webp',
        alt: 'Aperio whole-slide histology tissue section in the Loci desktop app',
        dims: '46,000 × 32,914 px',
        caption: 'Desktop capture of an Aperio H&E slide. The navigator locates the current field within the full tissue section.',
      },
    };

    let leftPct = 21;
    let rightPct = 29;
    let pinned = false;
    let currentSource = 'ipsc';
    let tourTimer = null;
    let tourActive = false;

    function updateStatusReadout() {
      if (!statusRight) return;
      const mode = deck.dataset.wbMode || 'docked';
      const dims = SOURCES[currentSource]?.dims || '1,024 × 1,024 px';
      if (mode === 'focus') {
        statusRight.textContent = 'Example crop · 6 predicted masks';
      } else if (mode === 'multi-window') {
        const activeId = targetViewId?.textContent || 'View 1';
        statusRight.textContent = `2 detached views · ${pinned ? 'Pinned to' : 'Following'} ${activeId}`;
      } else if (mode === 'detach-display') {
        statusRight.textContent = `Display floating · ${dims}`;
      } else {
        const stagePct = Math.round(100 - leftPct - rightPct);
        statusRight.textContent = `Stage ${stagePct}% · ${dims} · No active agent`;
      }
    }

    function applySplits() {
      deck.style.setProperty('--wb-left-w', `${leftPct.toFixed(1)}%`);
      deck.style.setProperty('--wb-right-w', `${rightPct.toFixed(1)}%`);
      const leftSplit = deck.querySelector('[data-wb-splitter="left"]');
      const rightSplit = deck.querySelector('[data-wb-splitter="right"]');
      leftSplit?.setAttribute('aria-valuenow', String(Math.round(leftPct)));
      rightSplit?.setAttribute('aria-valuenow', String(Math.round(rightPct)));
      updateStatusReadout();
    }

    function stopTour() {
      tourActive = false;
      clearInterval(tourTimer);
      tourTimer = null;
      if (tourBtn) tourBtn.setAttribute('aria-pressed', 'false');
      if (tourLabel) tourLabel.textContent = 'Play tour';
    }

    // Reparent the same optical stack and controls to preserve its decoded
    // section and channel selection. Other sources are static app captures.
    function syncPreview() {
      const mode = deck.dataset.wbMode;
      const multi = mode === 'multi-window';
      const target = multi ? targetViewId.dataset.source : currentSource;
      const source = SOURCES[target];
      const imageHost = multi ? detachedStage : stage;
      const controlHost = mode === 'detach-display' ? floating : dock;
      if (stack.parentElement !== imageHost) imageHost.append(stack);
      if (displayControls.parentElement !== controlHost) controlHost.append(displayControls);
      stack.hidden = !multi && target !== 'ipsc';
      specimen.hidden = target !== 'ipsc';
      stageImg.hidden = multi || target === 'ipsc';
      captureNote.hidden = target === 'ipsc';
      captureNote.textContent = source.caption || '';
      if (!stageImg.hidden) {
        stageImg.src = source.src;
        stageImg.alt = source.alt;
      }
      stageDims.textContent = source.dims;
      document.getElementById('wb-source-kind').textContent = source.caption ? 'Desktop capture' : 'Optical section';
      document.getElementById('wb-display-title').textContent = 'Display · ' + source.file;
      activeFileEl.textContent = multi ? 'Control panel' : mode === 'focus' ? 'Example measurements' : source.file;
      updateStatusReadout();
    }

    deck.addEventListener('focusin', () => stopTour());
    deck.addEventListener('pointerdown', () => stopTour());

    function setMode(next, byUser = false) {
      if (!MODES.includes(next)) return;
      if (byUser) stopTour();
      deck.dataset.wbMode = next;
      modeBtns.forEach(btn => btn.setAttribute('aria-pressed', String(btn.dataset.wbModeBtn === next)));
      if (modeSummary && MODE_COPY[next]) modeSummary.textContent = MODE_COPY[next];
      if (tabView && tabResults) {
        tabView.classList.toggle('is-active', next !== 'focus');
        tabResults.classList.toggle('is-active', next === 'focus');
      }
      syncPreview();
    }

    function startTour() {
      stopTour();
      tourActive = true;
      if (tourBtn) tourBtn.setAttribute('aria-pressed', 'true');
      if (tourLabel) tourLabel.textContent = 'Pause tour';
      tourTimer = setInterval(() => {
        const idx = MODES.indexOf(deck.dataset.wbMode || 'docked');
        setMode(MODES[(idx + 1) % MODES.length], false);
      }, 3600);
    }

    modeBtns.forEach((btn, idx) => {
      btn.addEventListener('click', () => setMode(btn.dataset.wbModeBtn, true));
      btn.addEventListener('keydown', event => {
        let nextIdx = idx;
        if (event.key === 'ArrowRight') nextIdx = (idx + 1) % modeBtns.length;
        else if (event.key === 'ArrowLeft') nextIdx = (idx - 1 + modeBtns.length) % modeBtns.length;
        else if (event.key === 'Home') nextIdx = 0;
        else if (event.key === 'End') nextIdx = modeBtns.length - 1;
        else return;
        event.preventDefault();
        modeBtns[nextIdx].focus();
        setMode(modeBtns[nextIdx].dataset.wbModeBtn, true);
      });
    });

    deck.querySelectorAll('[data-wb-action]').forEach(btn => {
      btn.addEventListener('click', () => setMode(btn.dataset.wbAction, true));
    });

    tourBtn?.addEventListener('click', () => {
      if (tourActive) stopTour();
      else startTour();
    });

    // Source selection inside the left Images rail
    const sourceBtns = [...deck.querySelectorAll('[data-wb-source]')];
    sourceBtns.forEach(btn => {
      btn.addEventListener('click', () => {
        stopTour();
        const key = btn.dataset.wbSource;
        const info = SOURCES[key];
        if (!info) return;
        currentSource = key;
        sourceBtns.forEach(other => other.setAttribute('aria-current', String(other === btn)));
        syncPreview();
      });
    });

    // Multi-window Follow / Pin interaction
    pinBtn?.addEventListener('click', () => {
      stopTour();
      pinned = !pinned;
      pinBtn.setAttribute('aria-pressed', String(pinned));
      pinBtn.textContent = pinned ? 'Pinned' : 'Following';
      if (pinned) updateStatusReadout();
      else focusDetachedView(detachedViews.find(view => view.classList.contains('is-focused')));
    });

    function focusDetachedView(card) {
      stopTour();
      detachedViews.forEach(view => {
        const isActive = view === card;
        view.classList.toggle('is-focused', isActive);
        view.setAttribute('aria-pressed', String(isActive));
        const dot = view.querySelector('.wb-focus-dot');
        if (dot) dot.textContent = isActive ? 'Active' : 'Click to focus';
      });
      if (!pinned) {
        targetViewId.textContent = card.dataset.wbViewLabel;
        targetViewId.dataset.source = card.dataset.wbViewSource;
        if (targetName) targetName.textContent = card.dataset.wbViewName || '';
      }
      syncPreview();
    }

    detachedViews.forEach(card => {
      card.addEventListener('click', () => focusDetachedView(card));
      card.addEventListener('keydown', event => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          focusDetachedView(card);
        }
      });
    });

    // Draggable splitters (pointer + keyboard)
    deck.querySelectorAll('[data-wb-splitter]').forEach(splitter => {
      const side = splitter.dataset.wbSplitter;
      splitter.addEventListener('pointerdown', event => {
        if (!bodyGrid || deck.dataset.wbMode !== 'docked') return;
        stopTour();
        event.preventDefault();
        splitter.setPointerCapture(event.pointerId);
        splitter.dataset.active = 'true';
        deck.dataset.wbDragging = 'true';
        const rect = bodyGrid.getBoundingClientRect();

        function onMove(moveEvent) {
          const relX = ((moveEvent.clientX - rect.left) / rect.width) * 100;
          if (side === 'left') leftPct = Math.max(15, Math.min(29, relX));
          else rightPct = Math.max(22, Math.min(38, 100 - relX));
          applySplits();
        }
        function onUp() {
          delete splitter.dataset.active;
          delete deck.dataset.wbDragging;
          splitter.removeEventListener('pointermove', onMove);
          splitter.removeEventListener('pointerup', onUp);
          splitter.removeEventListener('pointercancel', onUp);
        }
        splitter.addEventListener('pointermove', onMove);
        splitter.addEventListener('pointerup', onUp);
        splitter.addEventListener('pointercancel', onUp);
      });

      splitter.addEventListener('keydown', event => {
        if (deck.dataset.wbMode !== 'docked') return;
        const delta = event.key === 'ArrowRight' ? 2 : event.key === 'ArrowLeft' ? -2 : 0;
        if (!delta) return;
        event.preventDefault();
        stopTour();
        if (side === 'left') leftPct = Math.max(15, Math.min(29, leftPct + delta));
        else rightPct = Math.max(22, Math.min(38, rightPct - delta));
        applySplits();
      });
    });

    // Live 8-Theme Switcher
    function setWbTheme(btn) {
      const theme = btn.dataset.wbThemePick;
      if (!theme) return;
      deck.dataset.wbTheme = theme;
      themeButtons.forEach(item => item.setAttribute('aria-checked', String(item === btn)));
      if (themeCaption) {
        const name = btn.querySelector('.wb-swatch-name')?.textContent || theme;
        const note = btn.dataset.note || '';
        themeCaption.innerHTML = '';
        const strong = document.createElement('strong');
        strong.textContent = name;
        themeCaption.append(strong, ` — ${note}`);
      }
    }

    themeButtons.forEach((btn, idx) => {
      btn.addEventListener('click', () => setWbTheme(btn));
      btn.addEventListener('keydown', event => {
        let nextIdx = idx;
        if (event.key === 'ArrowRight' || event.key === 'ArrowDown') nextIdx = (idx + 1) % themeButtons.length;
        else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') nextIdx = (idx - 1 + themeButtons.length) % themeButtons.length;
        else if (event.key === 'Home') nextIdx = 0;
        else if (event.key === 'End') nextIdx = themeButtons.length - 1;
        else return;
        event.preventDefault();
        themeButtons[nextIdx].focus();
        setWbTheme(themeButtons[nextIdx]);
      });
    });

    // Real 4-pane volume capture toggle (Confocal vs MRI)
    const volPills = [...document.querySelectorAll('[data-wb-vol-src]')];
    const volImg = document.getElementById('wb-vol-img');
    const volLink = document.getElementById('wb-vol-link');
    volPills.forEach(pill => {
      pill.addEventListener('click', () => {
        volPills.forEach(other => other.setAttribute('aria-pressed', String(other === pill)));
        if (volImg) {
          volImg.src = pill.dataset.wbVolSrc;
          volImg.alt = pill.dataset.wbVolAlt || volImg.alt;
        }
        if (volLink) {
          volLink.href = pill.dataset.wbVolSrc;
          volLink.dataset.title = pill.dataset.wbVolTitle || volLink.dataset.title;
        }
      });
    });

    // Keep the layout stable until the reader explicitly plays the tour.
    syncPreview();
    applySplits();
    if ('IntersectionObserver' in window) {
      const observer = new IntersectionObserver(entries => {
        if (tourActive && entries.every(entry => !entry.isIntersecting)) stopTour();
      });
      observer.observe(deck);
    }
  }

  function initCompareFilter() {
    const buttons = [...document.querySelectorAll('[data-cmp-filter]')];
    const items = [...document.querySelectorAll('[data-cmp-tool]')];
    if (!buttons.length || !items.length) return;

    function select(filter) {
      buttons.forEach(btn => btn.setAttribute('aria-pressed', String(btn.dataset.cmpFilter === filter)));
      items.forEach(item => {
        item.hidden = filter !== 'all' && item.dataset.cmpTool !== filter;
      });
    }

    buttons.forEach((btn, idx) => {
      btn.addEventListener('click', () => select(btn.dataset.cmpFilter));
      btn.addEventListener('keydown', event => {
        let nextIdx = idx;
        if (event.key === 'ArrowRight') nextIdx = (idx + 1) % buttons.length;
        else if (event.key === 'ArrowLeft') nextIdx = (idx - 1 + buttons.length) % buttons.length;
        else if (event.key === 'Home') nextIdx = 0;
        else if (event.key === 'End') nextIdx = buttons.length - 1;
        else return;
        event.preventDefault();
        buttons[nextIdx].focus();
        select(buttons[nextIdx].dataset.cmpFilter);
      });
    });
  }

  initDirectory();
  initGuide();
  initWorkbenchStudio();
  initCompareFilter();
})();
