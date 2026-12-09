import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import '../styles/tokens.css';
import '../styles/globals.css';

const el = document.getElementById('root');
if (!el) throw new Error('root element ausente');
createRoot(el).render(
  <StrictMode>
    <App />
  </StrictMode>
);
