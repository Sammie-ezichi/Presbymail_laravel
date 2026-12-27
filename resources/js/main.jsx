
import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App.jsx';
import InstallApp from './InstallApp.jsx';
import '../css/app.css';

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <App />
    <InstallApp />
  </React.StrictMode>
);

if (import.meta.env.PROD && 'serviceWorker' in navigator && window.isSecureContext) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }).catch(error => {
      console.warn('PresbyMail offline support could not start.', error);
    });
  });
}
