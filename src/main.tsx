import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import { installClientErrorReporting } from './lib/clientLogs';
import App from './App';
import { SharedChatView } from './components/SharedChatView';
import { ImageLightboxProvider } from './components/ImageLightbox';

installClientErrorReporting();

const shareMatch = window.location.pathname.match(/^\/share\/([^/]+)\/?$/);
const sharedToken = shareMatch ? decodeURIComponent(shareMatch[1]) : null;

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ImageLightboxProvider>
      {sharedToken ? <SharedChatView token={sharedToken} /> : <App />}
    </ImageLightboxProvider>
  </StrictMode>
);
