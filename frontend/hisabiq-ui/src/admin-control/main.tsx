import './admin.css';
import '../motion/buttonFeedback.css';
import ReactDOM from 'react-dom/client';
import { AdminThemeProvider } from './AdminTheme';
import { AdminControlApp } from './AdminControlApp';

// Apply initial Light/Dark theme class externally (zero inline <script> and zero element.style mutation).
(() => {
  let theme = 'system';
  try {
    const saved = window.localStorage.getItem('hisabiq-theme');
    if (saved === 'light' || saved === 'dark' || saved === 'system') theme = saved;
  } catch {
    // ignore storage errors
  }
  const dark =
    theme === 'dark' ||
    (theme === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  const root = document.documentElement;
  root.classList.toggle('dark', dark);
  root.dataset.theme = dark ? 'dark' : 'light';
})();

const rootEl = document.getElementById('root');
if (rootEl) {
  ReactDOM.createRoot(rootEl).render(
    <AdminThemeProvider>
      <AdminControlApp />
    </AdminThemeProvider>,
  );
}
