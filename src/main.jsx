import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import './styles.css';

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);

if (typeof window !== 'undefined' && typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
  window.addEventListener('pointerdown', (e) => {
    if (e.target && typeof e.target.closest === 'function' && e.target.closest('button:not(:disabled), [role="button"]')) {
      try { navigator.vibrate(12); } catch {}
    }
  }, { passive: true });
}
