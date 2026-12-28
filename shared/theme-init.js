// Synchronous classic script loaded in <head> before CSS paint so a saved light/dark theme
// applies immediately with zero flash of the opposite OS scheme (MV3 CSP forbids inline scripts).
try {
  const saved = localStorage.getItem('diario.theme');
  if (saved === 'light' || saved === 'dark') {
    document.documentElement.dataset.theme = saved;
  }
} catch {
  // Ignore when storage is blocked.
}
