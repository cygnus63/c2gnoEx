import { element } from './dom.js';

let toastTimer = null;

export function showToast(text, type = 'success') {
  let toast = document.querySelector('#admin-toast');
  if (!toast) {
    toast = element('div', { id: 'admin-toast' });
    toast.setAttribute('role', 'status');
    document.body.append(toast);
  }
  toast.textContent = text;
  toast.classList.toggle('is-error', type === 'error');
  requestAnimationFrame(() => toast.classList.add('is-visible'));
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('is-visible'), 2800);
}
