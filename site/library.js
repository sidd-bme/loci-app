/* Enhance reader pages: release-aware 17-profile Model Zoo, searchable User Guide,
 * workbench volume capture switcher, and interoperability tool filter.
 */
(() => {
  'use strict';

  function normalize(text) {
    return text
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/μ/g, 'µ')
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  /* 1. Release-Aware 17-Profile Model Zoo (models.html) */
  function initDirectory() {
    const controls = document.querySelector('[data-catalog-tools]');
    if (!controls) return;
    const search = document.getElementById('model-search');
    const release = document.getElementById('model-release');
    const task = document.getElementById('model-task');
    const route = document.getElementById('model-route');
    const count = document.getElementById('model-count');
    const empty = document.getElementById('model-empty');

    const entries = [...document.querySelectorAll('.model-entry')].map(element => ({
      element,
      badge: element.querySelector('.execution'),
      text: normalize(
        [
          element.querySelector('h2')?.textContent || '',
          element.querySelector('.model-summary')?.textContent || '',
          element.querySelector('img')?.alt || '',
          element.querySelector('dl')?.textContent || '',
          element.id,
        ].join(' ')
      ),
    }));

    for (const name of [...new Set(entries.map(row => row.element.dataset.task))].sort()) {
      task.add(new Option(name, name));
    }

    if (release) window.lociEnhanceSelect?.(release, { block: true });
    window.lociEnhanceSelect?.(task, { block: true });
    window.lociEnhanceSelect?.(route, { block: true });

    function routeForRelease(element, rel) {
      if (rel === 'beta3') return element.dataset.routeBeta3 || 'absent';
      return element.dataset.route || 'local';
    }

    function filter() {
      const rel = release ? release.value : 'current';
      const terms = normalize(search.value).split(' ').filter(Boolean);
      let visible = 0;
      let totalInRelease = 0;
      let localInRelease = 0;

      for (const { element, badge, text } of entries) {
        const effRoute = routeForRelease(element, rel);
        const available = effRoute !== 'absent';
        if (available) {
          totalInRelease++;
          if (effRoute === 'local') localInRelease++;
        }
        if (badge && available) {
          badge.textContent = effRoute === 'local' ? 'Run in Loci' : 'Import results';
          badge.classList.toggle('is-external', effRoute === 'external');
        }
        const matches =
          available &&
          (!task.value || element.dataset.task === task.value) &&
          (!route.value || effRoute === route.value) &&
          terms.every(term => text.includes(term));
        element.hidden = !matches;
        if (matches) visible++;
      }

      const versions = rel === 'beta3' ? 'Mac beta 3 (build 96)' : 'Mac Preview, Windows beta 5 and Store 1.0.124.0';
      count.textContent = visible === totalInRelease
        ? `${totalInRelease} models for ${versions}. ${localInRelease} run locally after setup.`
        : `Showing ${visible} of ${totalInRelease} models for ${versions}.`;
      empty.hidden = visible > 0;
    }

    controls.addEventListener('input', filter);
    controls.addEventListener('change', filter);
    empty.querySelector('button')?.addEventListener('click', () => {
      search.value = task.value = route.value = '';
      task._lociSyncDropdown?.();
      route._lociSyncDropdown?.();
      filter();
      search.focus();
    });
    controls.hidden = false;
    filter();
  }

  /* 2. Workbench Volume Capture Switcher (workbench.html) */
  function initWorkbenchSwitcher() {
    const buttons = Array.from(document.querySelectorAll('[data-wb-vol-src]'));
    const link = document.getElementById('wb-vol-link');
    const img = document.getElementById('wb-vol-img');
    if (!buttons.length || !link || !img) return;

    let switchToken = 0;

    buttons.forEach(btn => {
      btn.addEventListener('click', () => {
        const src = btn.dataset.wbVolSrc;
        const title = btn.dataset.wbVolTitle || '';
        const alt = btn.dataset.wbVolAlt || '';
        if (!src) return;
        const outgoing = img.currentSrc || img.src;
        const targetUrl = new URL(src, document.baseURI).href;
        const changed = outgoing && outgoing !== targetUrl;
        const token = ++switchToken;

        // Assign attributes synchronously so immediate readers & tests see updated src/pressed state.
        img.src = src;
        img.alt = alt;
        link.href = src;
        link.dataset.title = title;
        buttons.forEach(other => other.setAttribute('aria-pressed', String(other === btn)));

        if (changed && window.lociMotion && !window.lociMotion.prefersReducedMotion()) {
          link.querySelectorAll(':scope > .crossfade-out').forEach(el => el.remove());
          const ghost = document.createElement('span');
          ghost.className = 'crossfade-out';
          ghost.setAttribute('aria-hidden', 'true');
          ghost.style.backgroundImage = `url("${outgoing.replace(/"/g, '\\"')}")`;
          link.append(ghost);
          const fadeOut = () => {
            if (token !== switchToken) { ghost.remove(); return; }
            void ghost.offsetWidth;
            ghost.classList.add('is-fading');
            const cleanup = () => ghost.remove();
            ghost.addEventListener('transitionend', cleanup, { once: true });
            window.setTimeout(cleanup, 240);
          };
          img.decode().then(fadeOut, fadeOut);
        }
      });
    });
  }

  /* 3. Compare / Interoperability Tool Filter (compare.html) */
  function initCompareFilter() {
    const buttons = Array.from(document.querySelectorAll('[data-cmp-filter]'));
    const cards = Array.from(document.querySelectorAll('[data-cmp-tool]'));
    if (!buttons.length || !cards.length) return;

    buttons.forEach(btn => {
      btn.addEventListener('click', () => {
        const target = btn.dataset.cmpFilter || 'all';
        buttons.forEach(other => other.setAttribute('aria-pressed', String(other === btn)));
        cards.forEach(card => {
          card.hidden = target !== 'all' && card.dataset.cmpTool !== target;
        });
      });
    });
  }

  /* 4. User Guide Search, TOC Scroll Spy, Copy as Markdown & Open in Chat (guide.html) */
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
            for (const p of child.querySelectorAll('p')) lines.push(`> ${inlineText(p).trim()}`);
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
    let toastTimer;

    document.querySelectorAll('[data-open-in]').forEach(link => {
      const target = providers[link.dataset.openIn];
      if (target) link.href = target;
      if (link.dataset.openIn === 'gemini') {
        link.addEventListener('click', () => {
          navigator.clipboard?.writeText(rawPrompt).then(() => {
            let toast = document.getElementById('docs-chat-toast');
            if (!toast) {
              toast = document.createElement('div');
              toast.id = 'docs-chat-toast';
              toast.className = 'docs-chat-toast';
              toast.setAttribute('role', 'status');
              document.body.appendChild(toast);
            }
            toast.textContent = 'Prompt copied for Gemini.';
            toast.dataset.visible = 'true';
            clearTimeout(toastTimer);
            toastTimer = setTimeout(() => {
              toast.dataset.visible = 'false';
            }, 3500);
          }).catch(() => {});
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
      btn.addEventListener('click', () => {
        if (!navigator.clipboard?.writeText) return;
        navigator.clipboard
          .writeText(serializeGuideToMarkdown(body))
          .then(() => {
            if (label) label.textContent = 'Copied';
            if (copyStatus) copyStatus.textContent = 'Copied guide as Markdown.';
            clearTimeout(timer);
            timer = setTimeout(() => {
              if (label) label.textContent = original;
            }, 2000);
          })
          .catch(() => {});
      });
    });

    const chatDropdowns = [...document.querySelectorAll('[data-docs-chat-dd]')];
    chatDropdowns.forEach(dd => {
      const trigger = dd.querySelector('[data-docs-chat-trigger]');
      const menu = dd.querySelector('.docs-chat-menu');
      if (!trigger || !menu) return;
      const items = [...menu.querySelectorAll('a')];
      function setOpen(next, restore = false) {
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
        if (!next && restore) trigger.focus();
      }
      trigger.addEventListener('click', e => {
        e.stopPropagation();
        setOpen(dd.dataset.open !== 'true');
      });
      trigger.addEventListener('keydown', e => {
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          setOpen(true);
          items[0]?.focus();
        } else if (e.key === 'Escape') {
          setOpen(false, true);
        }
      });
      menu.addEventListener('keydown', e => {
        const idx = items.indexOf(document.activeElement);
        if (e.key === 'Escape') {
          e.preventDefault();
          setOpen(false, true);
        } else if (e.key === 'ArrowDown') {
          e.preventDefault();
          items[(idx + 1) % items.length]?.focus();
        } else if (e.key === 'ArrowUp') {
          e.preventDefault();
          items[(idx - 1 + items.length) % items.length]?.focus();
        }
      });
      items.forEach(item => item.addEventListener('click', () => setOpen(false)));
      document.addEventListener('click', e => {
        if (!dd.contains(e.target)) setOpen(false);
      });
    });

    const sections = [...body.querySelectorAll('.guide-topic[id]')];
    const sidebarLinks = [...document.querySelectorAll('.docs-sidebar a[href^="#"]')];
    const chapterToc = document.getElementById('docs-chapter-toc');
    const chapterTitleEl = document.getElementById('docs-chapter-title');
    const mobileNav = document.querySelector('.docs-mobile-nav');
    const mobileCurrent = document.querySelector('.docs-mobile-current');
    const labelById = new Map(sidebarLinks.map(a => [a.getAttribute('href').slice(1), a.textContent.trim()]));

    function syncMobileNav() {
      if (!mobileNav) return;
      mobileNav.open = !window.matchMedia('(max-width: 820px)').matches;
    }
    syncMobileNav();
    window.matchMedia('(max-width: 820px)').addEventListener?.('change', syncMobileNav);
    mobileNav?.querySelectorAll('a').forEach(link => {
      link.addEventListener('click', () => {
        if (window.matchMedia('(max-width: 820px)').matches) mobileNav.open = false;
      });
    });

    if (sections.length) {
      let activeChapterId = '';
      const markActive = id => {
        for (const link of sidebarLinks) {
          if (link.getAttribute('href') === '#' + id) link.setAttribute('aria-current', 'location');
          else link.removeAttribute('aria-current');
        }
        if (mobileCurrent) mobileCurrent.textContent = labelById.get(id) || '';
        const topicEl = document.getElementById(id);
        const chapter = topicEl?.closest('.manual-chapter');
        if (chapterToc && chapter) {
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
            if (a.getAttribute('href') === '#' + id) a.setAttribute('aria-current', 'location');
            else a.removeAttribute('aria-current');
          }
        }
      };

      markActive(sections[0].id);
      if ('IntersectionObserver' in window) {
        const observer = new IntersectionObserver(
          entries => {
            const visible = entries.filter(e => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
            if (visible.length) markActive(visible[0].target.id);
          },
          { rootMargin: '-14% 0px -68% 0px', threshold: 0 }
        );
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
      return {
        element,
        title,
        heading: normalize(title),
        keywords: normalize(element.dataset.terms || ''),
        paragraphs,
        content: normalize(paragraphs.join(' ')),
      };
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
          if (!points) {
            score = 0;
            break;
          }
          score += points;
        }
        if (score) matches.push({ topic, score: score + (topic.heading.includes(query) ? 12 : 0) });
      }
      matches.sort((a, b) => b.score - a.score);
      status.textContent = matches.length
        ? `${matches.length} ${matches.length === 1 ? 'matching topic' : 'matching topics'}`
        : 'No matching topics. Try a tool name, file format or a shorter phrase.';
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
    clear.addEventListener('click', () => {
      field.value = '';
      search();
      field.focus();
    });
    list.addEventListener('click', event => {
      const link = event.target.closest('a');
      if (!link || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      const target = document.getElementById(link.hash.slice(1));
      if (!target) return;
      field.value = '';
      search();
      target.tabIndex = -1;
      target.focus({ preventScroll: true });
      target.scrollIntoView({ block: 'start', behavior: 'instant' });
    });
    field.addEventListener('keydown', event => {
      if (event.key === 'Enter') list.querySelector('a')?.click();
      if (event.key === 'Escape') {
        field.value = '';
        search();
      }
    });
    search();
  }

  document.addEventListener('DOMContentLoaded', () => {
    initDirectory();
    initWorkbenchSwitcher();
    initCompareFilter();
    initGuide();
  });
})();
