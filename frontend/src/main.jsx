import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App.jsx';
import { AuthProvider } from './context/AuthContext.jsx';
import { UIProvider } from './context/UIContext.jsx';
import './index.css';

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <AuthProvider>
      <UIProvider>
        <App />
      </UIProvider>
    </AuthProvider>
  </React.StrictMode>
);

// Drop the first-paint splash once React controls the screen. The skeleton
// components take over from here, so the hand-off stays seamless.
requestAnimationFrame(() => {
  document.getElementById('boot-splash')?.remove();
});