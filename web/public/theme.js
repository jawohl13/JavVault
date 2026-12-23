// Runs before the first paint, so no theme starts with a flash of another. A file of its own
// because the app allows no inline scripts. useDocumentPrefs (src/lib/hooks.ts) takes over.
(() => {
  // The same names as in src/lib/themes.ts. Each has an icon of its own.
  const named = ['yotsuba', 'yotsuba-b', 'futaba', 'burichan', 'tomorrow', 'photon'];
  let theme = 'dark';
  try {
    theme = JSON.parse(localStorage.getItem('jav-vr-prefs') ?? '{}').state?.theme ?? theme;
  } catch {
    // damaged or blocked: dark
  }
  if (theme === 'system')
    theme = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  const own = named.includes(theme);
  document.documentElement.dataset.theme = own || theme === 'light' ? theme : 'dark';
  if (own) document.querySelector('link[rel="icon"]')?.setAttribute('href', `/icon-${theme}.svg`);
})();
