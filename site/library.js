/* Enhance the static directories. All chapters and model records also work without JavaScript. */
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
      filter();
      search.focus();
    });
    controls.hidden = false;
    filter();
  }

  function initGuide() {
    const controls = document.querySelector('[data-guide-search]');
    if (!controls) return;
    const field = controls.querySelector('input');
    const clear = controls.querySelector('button');
    const body = document.getElementById('guide-reading');
    const results = document.getElementById('guide-results');
    const list = results.querySelector('ol');
    const status = results.querySelector('[role="status"]');
    const topics = [...body.querySelectorAll('.guide-topic')].map(element => {
      const title = element.querySelector('h3').textContent;
      const paragraphs = [...element.querySelectorAll('p, li, caption')].map(node => node.textContent.trim());
      return { element, title, heading: normalize(title), keywords: normalize(element.dataset.terms),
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
