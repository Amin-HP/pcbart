// Builds the sidebar controls from the parameter schema and keeps `state` in sync.

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') node.className = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (v === true) node.setAttribute(k, '');
    else if (v !== false && v != null) node.setAttribute(k, v);
  }
  node.append(...children);
  return node;
}

const fmt = (v, step) => {
  const decimals = Math.max(0, -Math.floor(Math.log10(step)));
  return Number(v).toFixed(decimals);
};

// `rootFor(section)` returns the element a section is added to.
export function buildControls(rootFor, schema, state, onChange) {
  const syncers = {};
  const conditional = []; // [row element, visibleIf]

  for (const section of schema) {
    const body = el('div', { class: 'section-body' });
    for (const p of section.params) {
      const r = row(p);
      if (p.visibleIf) conditional.push([r, p.visibleIf]);
      body.append(r);
    }
    rootFor(section).append(el('details', { class: 'section', open: true }, el('summary', {}, section.title), body));
  }
  refresh();

  function refresh() {
    for (const [r, visibleIf] of conditional) r.hidden = !visibleIf(state);
  }

  function commit(p, value) {
    state[p.key] = value;
    refresh();
    onChange(p);
  }

  function row(p) {
    if (p.type === 'range') {
      const out = el('output');
      const input = el('input', { type: 'range', min: p.min, max: p.max, step: p.step });
      const sync = () => {
        input.value = state[p.key];
        out.textContent = fmt(state[p.key], p.step) + (p.unit ? ` ${p.unit}` : '');
      };
      input.addEventListener('input', () => {
        state[p.key] = Number(input.value);
        sync();
        commit(p, Number(input.value));
      });
      syncers[p.key] = sync;
      sync();
      return el('label', { class: 'row range' }, el('span', { class: 'row-head' }, el('span', {}, p.label), out), input);
    }
    if (p.type === 'checkbox') {
      const input = el('input', { type: 'checkbox' });
      syncers[p.key] = () => (input.checked = state[p.key]);
      syncers[p.key]();
      input.addEventListener('change', () => commit(p, input.checked));
      return el('label', { class: 'row check' }, input, el('span', {}, p.label));
    }
    if (p.type === 'select') {
      const input = el('select', {}, ...p.options.map(([v, l]) => el('option', { value: v }, l)));
      syncers[p.key] = () => (input.value = state[p.key]);
      syncers[p.key]();
      const numeric = typeof p.options[0][0] === 'number';
      input.addEventListener('change', () => commit(p, numeric ? Number(input.value) : input.value));
      return el('label', { class: 'row select' }, el('span', {}, p.label), input);
    }
    if (p.type === 'text') {
      const input = el('input', { type: 'text', spellcheck: 'false' });
      syncers[p.key] = () => (input.value = state[p.key]);
      syncers[p.key]();
      input.addEventListener('input', () => commit(p, input.value));
      return el('label', { class: 'row select' }, el('span', {}, p.label), input);
    }
    if (p.type === 'note') return el('p', { class: 'note' }, p.text);
    if (p.type === 'button') {
      return el('button', { type: 'button', class: 'btn small', onclick: () => onChange(p) }, p.label);
    }
    if (p.type === 'seed') {
      const input = el('input', { type: 'number', min: 1, max: 999999, step: 1 });
      syncers[p.key] = () => (input.value = state[p.key]);
      syncers[p.key]();
      input.addEventListener('input', () => commit(p, Math.max(1, Math.floor(Number(input.value) || 1))));
      const dice = el('button', {
        type: 'button',
        class: 'btn small',
        title: 'Random seed',
        onclick: () => {
          state[p.key] = 1 + Math.floor(Math.random() * 999999);
          syncers[p.key]();
          commit(p, state[p.key]);
        },
      }, 'Shuffle');
      return el('label', { class: 'row select' }, el('span', {}, p.label), el('span', { class: 'seed' }, input, dice));
    }
    throw new Error(`Unknown control type ${p.type}`);
  }

  return {
    set(key, value) {
      state[key] = value;
      syncers[key]?.();
      refresh();
    },
  };
}
