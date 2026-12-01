import { BACKUP_TOO_LARGE_MESSAGE, PHOTO_TOO_LARGE_MESSAGE } from './constants.js';

// Turns an admin API error body into a readable message.
export function parseApiError(result, status, path) {
  const detail = result?.detail;
  const readable = Array.isArray(detail) ? detail.map((item) => {
    if (typeof item === 'string') return item;
    return (item.loc || []).slice(1).join(' / ') + ' · ' + item.msg;
  }).join('\n') : detail;
  if (readable) return readable;
  if (status === 413 && path === '/restore') return BACKUP_TOO_LARGE_MESSAGE;
  if (status === 413 && path === '/media') return PHOTO_TOO_LARGE_MESSAGE;
  return '요청을 처리하지 못했습니다.';
}
