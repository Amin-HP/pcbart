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
  const live = []; // functions that restyle rows from state (card swatches)
  const sections = []; // [section element, its rows]: a section with no visible row hides

  for (const section of schema) {
    const body = el('div', { class: 'section-body' });
    const rows = section.params.map(build);
    body.append(...rows);
    const sec = el('details', { class: 'section', open: true }, el('summary', {}, section.title), body);
    sections.push([sec, rows.filter((r) => !r.classList.contains('note'))]);
    rootFor(section).append(sec);
  }
  refresh();

  function build(p) {
    const r = row(p);
    if (p.visibleIf) conditional.push([r, p.visibleIf]);
    return r;
  }

  function refresh() {
    for (const [r, visibleIf] of conditional) r.hidden = !visibleIf(state);
    for (const fn of live) fn();
    for (const [sec, rows] of sections) sec.hidden = rows.length > 0 && rows.every((r) => r.hidden);
  }

  function commit(p, value) {
    state[p.key] = value;
    if (p.type === 'partlist') syncers[p.key]();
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
      // `groups` = [[group label, options]] shows the options under headings.
      const options = p.groups ? p.groups.flatMap(([, o]) => o) : p.options;
      const input = el(
        'select',
        {},
        ...(p.groups
          ? p.groups.map(([label, o]) => el('optgroup', { label }, ...o.map(([v, l]) => el('option', { value: v }, l))))
          : options.map(([v, l]) => el('option', { value: v }, l))),
      );
      syncers[p.key] = () => (input.value = state[p.key]);
      syncers[p.key]();
      const numeric = typeof options[0][0] === 'number';
      input.addEventListener('change', () => commit(p, numeric ? Number(input.value) : input.value));
      return el('label', { class: 'row select' + (p.groups ? ' wide' : '') }, el('span', {}, p.label), input);
    }
    if (p.type === 'card') {
      // A framed group (one tone): a colour swatch that follows state, then its rows.
      const swatch = el('i', { class: 'swatch' });
      live.push(() => {
        const c = p.swatch?.(state);
        swatch.style.background = c ? `rgb(${c.join(',')})` : 'transparent';
      });
      return el('div', { class: 'card' }, el('div', { class: 'card-head' }, swatch, el('span', {}, p.title)), ...p.params.map(build));
    }
    if (p.type === 'text') {
      const input = el('input', { type: 'text', spellcheck: 'false' });
      syncers[p.key] = () => (input.value = state[p.key]);
      syncers[p.key]();
      input.addEventListener('input', () => commit(p, input.value));
      return el('label', { class: 'row select' }, el('span', {}, p.label), input);
    }
    if (p.type === 'partlist') return partList(p);
    if (p.type === 'note') return el('p', { class: 'note' }, p.text);
    if (p.type === 'color') {
      // A colour, plus a button that asks onChange to pick one from the image
      // (onChange gets { ...p, pick: true }).
      const input = el('input', { type: 'color' });
      syncers[p.key] = () => (input.value = state[p.key]);
      syncers[p.key]();
      input.addEventListener('input', () => commit(p, input.value));
      const pick = el('button', { type: 'button', class: 'btn small', title: 'Click, then click the original image', onclick: () => onChange({ ...p, pick: true }) }, 'Pick');
      return el('div', { class: 'row select color' }, el('span', {}, p.label), el('span', { class: 'color-input' }, input, pick));
    }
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

  // A list of { footprint, count } rows: a footprint menu, a count and a remove button
  // per row, and "Add component". Every edit commits a new array (undo keeps old ones).
  function partList(p) {
    const rows = el('div', { class: 'part-rows' });
    const total = el('span', { class: 'part-total' });
    const update = (list) => commit(p, list);
    const render = () => {
      const list = state[p.key];
      rows.replaceChildren(
        ...list.map((row, i) => {
          const select = el(
            'select',
            { 'aria-label': 'Part', onchange: () => update(state[p.key].map((r, j) => (j === i ? { ...r, footprint: select.value } : r))) },
            ...p.groups.map(([group, options]) => el('optgroup', { label: group }, ...options.map(([v, l]) => el('option', { value: v }, l)))),
          );
          select.value = row.footprint;
          const count = el('input', {
            type: 'number',
            min: 0,
            max: p.max,
            step: 1,
            value: row.count,
            'aria-label': 'How many',
            oninput: () => {
              const n = Math.max(0, Math.min(p.max, Math.floor(Number(count.value) || 0)));
              update(state[p.key].map((r, j) => (j === i ? { ...r, count: n } : r)));
            },
          });
          const remove = el('button', { type: 'button', class: 'btn small icon-only', title: 'Remove', 'aria-label': 'Remove', onclick: () => update(state[p.key].filter((_, j) => j !== i)) }, '×');
          return el('div', { class: 'part-row' }, select, count, remove);
        }),
      );
      const n = list.reduce((s, r) => s + r.count, 0);
      total.textContent = `${n} part${n === 1 ? '' : 's'}`;
    };
    const add = el('button', { type: 'button', class: 'btn small', onclick: () => update([...state[p.key], { footprint: 'R0603', count: 1 }]) }, '+ Add component');
    // Typing a count keeps the field: only re-render when rows were added or removed.
    syncers[p.key] = () => {
      const focused = rows.contains(document.activeElement) && document.activeElement.type === 'number';
      if (!focused || rows.children.length !== state[p.key].length) render();
      else {
        const n = state[p.key].reduce((s, r) => s + r.count, 0);
        total.textContent = `${n} part${n === 1 ? '' : 's'}`;
      }
    };
    render();
    return el('div', { class: 'row parts' }, el('span', { class: 'row-head' }, el('span', {}, p.label), total), rows, add);
  }

  return {
    set(key, value) {
      state[key] = value;
      syncers[key]?.();
      refresh();
    },
  };
}
