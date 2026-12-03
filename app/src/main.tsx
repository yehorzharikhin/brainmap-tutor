import '@fontsource-variable/hanken-grotesk';
import '@fontsource/ibm-plex-mono/400.css';
import '@fontsource/ibm-plex-mono/500.css';
import '@fontsource-variable/newsreader';
import '@fontsource-variable/caveat';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import './styles/tokens.css';
import './styles/base.css';
import './styles/app.css';
import './styles/atlas.css';
import './styles/learn.css';
import './styles/mapedit.css';
import './styles/visuals.css';
import './styles/shell.css';
import './styles/map.css';
import './styles/learn2.css';
import './styles/settings.css';
import './styles/first.css';
import './styles/today.css';
import './styles/learn3.css';
import './styles/add.css';
import './styles/settings6c.css';
import './styles/phone.css';
import './styles/extra.css';
import './styles/themes.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
