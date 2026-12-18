/** CSS variables that panel-theme.ts reads. An unset one falls back to the built-in theme. */
export const APPEARANCE_VARIABLE = {
  fontFamily: '--lsai-user-font',
  fontSize: '--lsai-user-size',
  lightBackground: '--lsai-user-light-bg',
  lightText: '--lsai-user-light-fg',
  darkBackground: '--lsai-user-dark-bg',
  darkText: '--lsai-user-dark-fg',
} as const;

/** Present while the user has their own colour, so the theme can derive its related shades. */
export const APPEARANCE_ATTRIBUTE = {
  lightBackground: 'data-lsai-light-bg',
  lightText: 'data-lsai-light-fg',
  darkBackground: 'data-lsai-dark-bg',
  darkText: 'data-lsai-dark-fg',
} as const;
