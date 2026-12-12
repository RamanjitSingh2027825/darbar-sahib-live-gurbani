import React from 'react';
import ReactDOM from 'react-dom/client';
import './index.css';
import App from './App';
import { installTvNavigation, closeTopPanel } from './services/tvNavigation';
import { App as CapApp } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';

// Height fallback for WebViews without `dvh` support.
const setAppHeight = () => document.documentElement.style.setProperty('--app-h', `${window.innerHeight}px`);
setAppHeight();
window.addEventListener('resize', setAppHeight);

// Android TV / D-pad devices: arrow-key focus navigation + strong focus outlines.
installTvNavigation();

// Android Back / TV remote Back: close the open panel; otherwise go to the home screen
// without stopping playback (it used to exit the app).
if (Capacitor.isNativePlatform()) {
  CapApp.addListener('backButton', () => {
    if (!closeTopPanel()) CapApp.minimizeApp();
  });
}
if (window.matchMedia?.('(pointer: none)').matches || /\bTV\b|AFT|BRAVIA|GoogleTV|Android TV/i.test(navigator.userAgent)) {
  document.body.classList.add('tv-mode');
}

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error("Could not find root element to mount to");
}

ReactDOM.createRoot(rootElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
