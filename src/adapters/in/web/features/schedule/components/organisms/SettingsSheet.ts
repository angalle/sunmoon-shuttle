/**
 * 유기체: 설정 시트 (features/schedule/components/organisms) — 2026-11-23 사용자 결정
 * "테마를 바꿀 수 있게 · 모바일이니 설정 버튼이 따로".
 *
 * 내용: 화면 테마(자동·라이트·다크) 한 가지. 고른 값은 이 기기에만 저장된다(shared/lib/theme.ts).
 *
 * 계약(이용 안내 시트와 같은 틀)
 * - **DOM 에 항상 있다**(열림/닫힘은 `hidden`). 열림/닫힘·포커스는 페이지가 관리한다.
 * - 선택지는 WAI-ARIA radiogroup — 선택된 것만 tabindex=0(roving), ←/→ 로 옮기며 고른다.
 */
import { el, svgIcon } from '../../../../shared/lib/dom';
import { THEME_PREFERENCES, type ThemePreference } from '../../../../shared/lib/theme';
import { iconButton } from '../../../../shared/ui/atoms/IconButton';
import { UI_TEXT } from '../../types/texts';

export interface SettingsSheetProps {
  readonly headingId: string;
  readonly theme: ThemePreference;
  readonly onThemeChange: (theme: ThemePreference) => void;
  readonly onClose: () => void;
}

const THEME_LABEL: Readonly<Record<ThemePreference, string>> = {
  auto: UI_TEXT.themeAuto,
  light: UI_TEXT.themeLight,
  dark: UI_TEXT.themeDark,
};

export function settingsSheet(props: SettingsSheetProps): HTMLElement {
  const legendId = `${props.headingId}-theme`;
  const group = el('div', {
    class: 'shuttle-segment',
    attrs: { role: 'radiogroup', 'aria-labelledby': legendId },
    dataset: { testid: 'theme-options' },
  });

  const select = (index: number): void => {
    const count = THEME_PREFERENCES.length;
    const next = THEME_PREFERENCES[(index + count) % count];
    if (next === undefined) return;
    // 시트는 다시 그리지 않고 선택 표시만 바꾼다(포커스가 그대로 남는다).
    group.querySelectorAll<HTMLButtonElement>('[data-theme-value]').forEach((option) => {
      const on = option.dataset.themeValue === next;
      option.setAttribute('aria-checked', String(on));
      option.tabIndex = on ? 0 : -1;
    });
    props.onThemeChange(next);
    group.querySelector<HTMLButtonElement>(`[data-theme-value="${next}"]`)?.focus();
  };

  THEME_PREFERENCES.forEach((value, index) => {
    const checked = value === props.theme;
    group.appendChild(
      el(
        'button',
        {
          class: 'shuttle-tab',
          attrs: { type: 'button', role: 'radio', 'aria-checked': String(checked), tabindex: checked ? '0' : '-1' },
          dataset: { testid: `theme-${value}`, themeValue: value },
          on: {
            click: () => {
              select(index);
            },
            keydown: (event: Event) => {
              const key = (event as KeyboardEvent).key;
              if (key === 'ArrowRight' || key === 'ArrowDown') select(index + 1);
              else if (key === 'ArrowLeft' || key === 'ArrowUp') select(index - 1);
              else return;
              event.preventDefault();
            },
          },
        },
        [el('span', { class: 'shuttle-tab__label', text: THEME_LABEL[value] })],
      ),
    );
  });

  return el(
    'div',
    {
      class: 'shuttle-sheet',
      attrs: { role: 'dialog', 'aria-modal': 'false', 'aria-labelledby': props.headingId, hidden: '' },
      dataset: { testid: 'settings-sheet' },
    },
    [
      el('div', { class: 'shuttle-sheet__panel' }, [
        el('div', { class: 'shuttle-sheet__head' }, [
          el('h2', { class: 'shuttle-card__title', attrs: { id: props.headingId }, text: UI_TEXT.settingsTitle }),
          closeButton(props.onClose),
        ]),
        el('section', { class: 'shuttle-card shuttle-settings__group' }, [
          el('h3', { class: 'shuttle-card__title', attrs: { id: legendId }, text: UI_TEXT.themeLegend }),
          group,
          el('p', { class: 'shuttle-settings__hint', text: UI_TEXT.themeAutoHint }),
        ]),
      ]),
    ],
  );
}

function closeButton(onClose: () => void): HTMLButtonElement {
  const node = iconButton({
    label: UI_TEXT.guideClose,
    icon: svgIcon([{ kind: 'path', d: 'M6 6l12 12M18 6L6 18' }], { size: '20' }),
    testid: 'settings-close',
    onClick: onClose,
  });
  node.classList.add('shuttle-sheet__close');
  return node;
}
