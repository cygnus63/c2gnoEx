// Shared constants for the admin SPA: labels, option maps, limits and message names.

// Editor option maps (label text shown in the UI).
export const stepNames = { title: '제목 벽과 전시 스타일', statement: '작가의 말', artwork: '전시실', credits: '크레딧' };
export const titleStyles = { '': '기본', coastal: '해안', water: '물결', 'light-section': '건축', nocturne: '야간' };
export const DEFAULT_WALL_THEME = 'warm-gallery';
export const wallThemes = { [DEFAULT_WALL_THEME]: '밝은 벽면', 'dark-gallery': '어두운 벽면' };
export const DEFAULT_ACCENT_COLOR = '#796358';
export const photoTypes = 'image/jpeg,image/png,.jpg,.jpeg,.png';

// Limits (keep in sync with the backend).
export const MAX_PHOTO_BYTES = 20 * 1024 * 1024;
export const MAX_BACKUP_BYTES = 1024 ** 3;
export const MAX_STATIONS = 30;
export const MAX_PANELS_PER_STATION = 12;
export const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const SLUG_MAX_LENGTH = 80;
export const TEXT_MAX_LENGTH = 4000;
export const LINES_MAX_LENGTH = 12000;

// User-facing labels and messages used in more than one place.
export const PUBLISHED_LABEL = '공개 중';
export const DRAFT_LABEL = '비공개';
export const DIRTY_LABEL = '저장되지 않은 변경';
export const UNTITLED_EXHIBITION = '제목 없는 전시';
export const PHOTO_TOO_LARGE_MESSAGE = '사진은 20 MiB까지 업로드할 수 있습니다.';
export const BACKUP_TOO_LARGE_MESSAGE = '백업 파일은 1 GiB까지 업로드할 수 있습니다.';

// Event and postMessage names (the preview messages are shared with js/main.js).
export const MEDIA_EVENT = 'archive:media';
export const DRAFT_PREVIEW_MESSAGE = 'archive:draft-preview';
export const CLOSE_PREVIEW_MESSAGE = 'archive:close-preview';
export const REQUEST_DRAFT_PREVIEW_MESSAGE = 'archive:request-draft-preview';
