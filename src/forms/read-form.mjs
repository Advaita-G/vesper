import { cleanText } from '../profile/resume.mjs';

const REQUIRED_MARKS = ['*', '\u2731', '(required)'];
const GROUPED = new Set(['radio', 'checkbox']);

/**
 * Runs inside the page, so it can use nothing from this file. Lists every control a person can see
 * and numbers it with a data attribute, so filling can find the same control again.
 */
function collectControls() {
  const SKIPPED = new Set(['hidden', 'submit', 'button', 'reset', 'image', 'password', 'search']);
  const HIDDEN_BY_DESIGN = new Set(['file', 'radio', 'checkbox']); // often replaced by a drawn control

  const textOf = (node) => {
    const copy = node.cloneNode(true);
    copy.querySelectorAll('input, select, textarea, button, script, style').forEach((item) => item.remove());
    return copy.textContent;
  };
  const ariaLabel = (node) => {
    const ids = (node.getAttribute('aria-labelledby') ?? '').split(' ').filter(Boolean);
    const named = ids.map((id) => document.getElementById(id)).filter(Boolean).map(textOf).join(' ');
    return named.trim() || node.getAttribute('aria-label') || '';
  };
  const ownLabel = (control) => ariaLabel(control)
    || [...(control.labels ?? [])].map(textOf).join(' ').trim()
    || control.getAttribute('title') || control.getAttribute('placeholder') || '';
  const groupOf = (control) => {
    let group = control.parentElement?.closest('fieldset, [role="group"], [role="radiogroup"]');
    while (group) {
      const legend = group.querySelector(':scope > legend');
      const label = legend ? textOf(legend) : ariaLabel(group);
      if (label.trim()) return { label, required: group.getAttribute('aria-required') === 'true' };
      group = group.parentElement?.closest('fieldset, [role="group"], [role="radiogroup"]');
    }
    return { label: '', required: false };
  };

  // A field nobody can see is a trap for bots or not in use. Neither may be filled.
  const isShown = (node) => {
    const box = node.getBoundingClientRect();
    const isOnPage = box.right + window.scrollX > 0 && box.bottom + window.scrollY > 0;
    return isOnPage && box.width > 1 && box.height > 1 && node.checkVisibility({ opacityProperty: true, visibilityProperty: true });
  };
  const isUsable = (control) => {
    if (control.closest('footer, [role="contentinfo"]')) return false;
    if (SKIPPED.has(control.type) || control.matches(':disabled, [readonly]')) return false;
    if (control.type === 'file') return true;
    if (isShown(control) && !control.closest('[aria-hidden="true"]')) return true;
    return HIDDEN_BY_DESIGN.has(control.type) && [...control.labels].some(isShown);
  };

  const typeOf = (control) => {
    const isCombobox = control.getAttribute('role') === 'combobox';
    if (!control.matches('input, select, textarea')) return 'custom';
    return isCombobox && control.matches('input') ? 'combobox' : control.type;
  };
  const optionsOf = (control) => [...(control.matches('select') ? control.options : [])]
    .filter((option) => !option.disabled && option.value !== '').map((option) => option.label);

  document.querySelectorAll('[data-vesper-control]').forEach((node) => node.removeAttribute('data-vesper-control'));
  return [...document.querySelectorAll('input, select, textarea, [role="combobox"]')].filter(isUsable).map((control, index) => {
    control.setAttribute('data-vesper-control', String(index));
    return {
      index,
      name: control.getAttribute('name') || control.id || '',
      type: typeOf(control),
      label: ownLabel(control),
      group: groupOf(control),
      required: control.required === true || control.getAttribute('aria-required') === 'true',
      options: optionsOf(control),
    };
  });
}

/** Take marks such as "*" off a label and say if there were any. */
function readLabel(raw) {
  let label = cleanText(raw);
  let required = false;
  let mark = '';
  while (mark !== undefined) {
    label = label.slice(0, label.length - mark.length).trim();
    required ||= mark !== '';
    mark = REQUIRED_MARKS.find((item) => label.toLowerCase().endsWith(item));
  }
  return { label, required };
}

const joinLabels = (group, own) => (group && own && group !== own ? `${group}: ${own}` : own || group);

function toField(field, controls) {
  const [first] = controls;
  const group = readLabel(first.group.label);
  const own = controls.map((control) => readLabel(control.label));
  const isChoice = first.type === 'radio' || controls.length > 1;
  // The mark of a mixed group, such as "Your details *", says nothing about one text field in it.
  const isGroupRequired = GROUPED.has(first.type) && (group.required || first.group.required);
  return {
    field,
    label: isChoice ? group.label : joinLabels(group.label, own[0].label),
    type: first.type,
    required: isGroupRequired || controls.some((control, at) => control.required || (!isChoice && own[at].required)),
    options: isChoice ? own.map((item) => item.label) : first.options.map(cleanText).filter(Boolean),
    controls: controls.map(({ index }, at) => ({ index, option: own[at].label })),
  };
}

/** Radio buttons and checkboxes that share a name are one field. Any other repeated name gets a number. */
function groupControls(controls) {
  const groups = new Map();
  for (const control of controls) {
    const name = control.name || `field_${control.index + 1}`;
    const known = groups.get(name);
    const isSameGroup = known && GROUPED.has(control.type) && known[0].type === control.type;
    if (isSameGroup) known.push(control);
    else groups.set(known ? `${name}#${control.index + 1}` : name, [control]);
  }
  return groups;
}

/** The fields plus the controls behind each one. Only fill.mjs needs the controls. */
export async function readControls(page) {
  const groups = groupControls(await page.evaluate(collectControls));
  return [...groups].map(([field, controls]) => toField(field, controls));
}

/**
 * List the fields of a public application form as { field, label, type, required, options }.
 * A label under a fieldset legend reads "Legend: Label". A label the page does not give is empty.
 * type is the HTML type, "combobox" for a text box with a list, or "custom" for a control that is not a form element.
 */
export async function readForm(page) {
  const fields = await readControls(page);
  return fields.map(({ controls, ...field }) => field);
}
