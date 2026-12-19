import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { resyncPush } from './lib/push';
import './styles.css';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);

if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register('/sw.js')
      .then(() => resyncPush())
      .catch(() => {
        // Service worker is optional; failures should not block the app.
      });
  });
}
