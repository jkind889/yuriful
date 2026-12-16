import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App.tsx'
import './styles.css'
import './styles/themes/switcher.css'
import './styles/themes/darkroom.css'
import './styles/themes/nocturne.css'
import './styles/themes/studio-dock.css'
import './styles/themes/drafting.css'
import './styles/themes/folio.css'
import './styles/themes/workspace-layout.css'
import { applyStudioThemeToDom, studioTheme } from './persistence/themeStore.ts'

// Before the first paint, so a chosen theme never flashes another one.
applyStudioThemeToDom(studioTheme.get().resolved)

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
