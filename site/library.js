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
    const promptText = encodeURIComponent(`Read ${canonical} so I can ask you questions about this page.`);
    const providers = {
      chatgpt: `https://chatgpt.com/?hints=search&prompt=${promptText}`,
      claude: `https://claude.ai/new?q=${promptText}`,
      t3: `https://t3.chat/new?q=${promptText}`,
      scira: `https://scira.ai/?q=${promptText}`,
    };

    document.querySelectorAll('[data-open-in]').forEach(link => {
      const target = providers[link.dataset.openIn];
      if (target) link.href = target;
    });

    document.querySelectorAll('[data-docs-scroll-top]').forEach(btn => {
      btn.addEventListener('click', () => {
        const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
        window.scrollTo({ top: 0, behavior: reduced ? 'auto' : 'smooth' });
      });
    });

    const copyStatus = document.getElementById('docs-copy-status');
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
  initDirectory();
  initGuide();
})();
